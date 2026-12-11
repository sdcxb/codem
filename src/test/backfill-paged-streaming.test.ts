/**
 * 回填必须**分页流式**：任何大小的会话都要进权威日志，渲染进程只驻留一页（2026-12）。
 *
 * ## 守的缺陷（用户拒绝了"超大会话跳过"这个取舍）
 *
 * 旧实现是 `listMessages(sessionId)` 拿整份消息再写 JSONL，于是给大会话加了
 * `MAX_BACKFILL_SESSION_MESSAGES = 5000` + `skippedOversized`：**按大小跳过**。
 * 权威日志是"索引坏了能重建"的唯一输入 —— 跳过大会话等于让最需要保护的那批会话
 * 永远没有权威副本。
 *
 * 现在每个会话都走 `messages.page` 的 keyset 分页（引擎只有 `before` 方向）：
 * 从最新一页往最旧翻，每页 ≤ `pageLimit`（默认 200），每页一次批量 `append_file`。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | `PAGE-1` | 20k 条会话**完整回填**：每页 ≤ pageLimit、每次批追加 ≤ pageLimit 条、不调用消息镜像 |
 * | `PAGE-2` | `skippedOversized` / `MAX_BACKFILL_SESSION_MESSAGES` **彻底消失**（没有"按大小跳过"这个出口） |
 * | `PAGE-3` | 幂等：第二次回填 0 条、日志一个字节都不变 |
 * | `PAGE-4` | 中途失败后重试：已写的页被跳过，最终仍是 20k 条**唯一 id**（不重复、不丢） |
 * | `PAGE-5` | 墓碑优先于索引：日志里已删的 id **绝不被回填复活** |
 * | `PAGE-6` | `hidden` / `trimmed` 行也要进日志（重建时可还原，读路径自己会过滤） |
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";
import { __resetJsonlCache, readSessionMessages } from "../core/storage/session-jsonl";
import { clearSessionLogCache, sessionLogReadState } from "../core/storage/message";

const SID = "paged-session";
const APP_DIR = "C:\\appdata\\";
const LOG_PATH = `${APP_DIR}sessions\\${SID}.jsonl`;

const files = new Map<string, string>();

/** 与其它日志用例逐条对齐的 Tauri 文件桩（`append_file` 的换行语义必须一致） */
function installTauri(): void {
  const stub = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") {
          return { engine: "rust", path: "C:\\appdata\\codem-db-rust.bin", exists: true, standard: true, reason: null };
        }
        if (cmd === "write_file") {
          files.set(String(args.path), String(args.content ?? ""));
          return undefined;
        }
        if (cmd === "append_file") {
          // 真 Rust 侧 `append_file` 会补一个换行（JSONL 的行分隔）——桩必须一样
          const p = String(args.path);
          files.set(p, (files.get(p) ?? "") + String(args.content ?? "") + "\n");
          return undefined;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          if (!files.has(String(args.path))) throw new Error("no such file");
          return files.get(String(args.path));
        }
        if (cmd === "exists" || cmd === "path_exists") return files.has(String(args.path));
        if (cmd === "list_directory") {
          const prefix = String(args.path ?? "").replace(/[\\/]+$/, "");
          const out: Array<{ name: string; path: string; isDirectory: boolean }> = [];
          for (const key of files.keys()) {
            const idx = Math.max(key.lastIndexOf("\\"), key.lastIndexOf("/"));
            if (idx < 0) continue;
            if (key.slice(0, idx).replace(/[\\/]+$/, "") !== prefix) continue;
            out.push({ name: key.slice(idx + 1), path: key, isDirectory: false });
          }
          return out;
        }
        return undefined;
      },
    },
  };
  (window as any).__TAURI__ = stub;
  (globalThis as any).__TAURI__ = stub;
}

interface Row {
  id: string;
  session_id: string;
  role: string;
  content: string;
  timestamp: number;
  hidden: number;
  trimmed: number;
}

function makeRows(count: number, prefix = "big"): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-m${i}`,
    session_id: SID,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `第 ${i} 条消息 ${"x".repeat(20)}`,
    timestamp: 1_000 + i,
    hidden: 0,
    trimmed: 0,
  }));
}

interface PagedPortProbe {
  /** 每次请求的页大小 */
  pageLimits: number[];
  /** 每页返回的行数 */
  itemsPerPage: number[];
  /** 每次请求的游标（undefined = 第一页） */
  cursors: Array<{ t: number; id: string } | undefined>;
  /** 消息镜像 `ensureLoaded` 调用次数（分页回填必须为 0） */
  ensureLoaded: number;
  /** 分页命令被调用了几次 */
  pageCalls: number;
}

/**
 * 轻量端口：只实现 `messages.page`（回填路径唯一需要的命令）。
 *
 * 与 `fake-storage-port` 的区别：这里**不做全表 clone/sort**，于是 20k 条的用例
 * 仍能在秒级跑完；分页语义（keyset、升序返回、`has_more`、`total`）与 Rust 逐条对齐。
 */
function installPagedPort(rows: Row[], opts: { failOnPage?: number } = {}): PagedPortProbe {
  const probe: PagedPortProbe = { pageLimits: [], itemsPerPage: [], cursors: [], ensureLoaded: 0, pageCalls: 0 };
  const sorted = [...rows].sort((a, b) =>
    a.timestamp !== b.timestamp ? a.timestamp - b.timestamp : a.id < b.id ? -1 : 1,
  );
  let failOnPage = opts.failOnPage ?? -1;
  let failed = false;
  const visible = (includeHidden: boolean) => sorted.filter((r) => includeHidden || r.hidden === 0);

  const data = {
    async command<T>(cmd: string, params: Record<string, unknown> = {}): Promise<T> {
      if (cmd !== "messages.page") throw new Error(`paged-port: 未实现的命令 ${cmd}`);
      probe.pageCalls += 1;
      const limit = Number(params.limit);
      probe.pageLimits.push(limit);
      const cursor =
        params.before_timestamp !== undefined && params.before_id !== undefined
          ? { t: Number(params.before_timestamp), id: String(params.before_id) }
          : undefined;
      probe.cursors.push(cursor);
      if (!failed && failOnPage > 0 && probe.pageCalls === failOnPage) {
        failed = true;
        throw new Error("IPC 分页读失败（模拟）");
      }
      const includeHidden = params.include_hidden === true;
      const all = visible(includeHidden);
      const candidates = cursor
        ? all.filter((r) => r.timestamp < cursor.t || (r.timestamp === cursor.t && r.id < cursor.id))
        : all;
      const items = candidates.slice(-limit);
      probe.itemsPerPage.push(items.length);
      return {
        items,
        has_more: candidates.length > limit,
        oldest_timestamp: items.length > 0 ? items[0].timestamp : null,
        total: all.length,
      } as unknown as T;
    },
    async execute() {
      return { written: 0 };
    },
  };

  const port = {
    data,
    messages: {
      isLoaded: () => false,
      isLoading: () => false,
      isTruncated: () => false,
      ensureLoaded: () => {
        probe.ensureLoaded += 1;
      },
    },
  };
  setStoragePort(port as never);
  return probe;
}

function logLines(): string[] {
  return (files.get(LOG_PATH) ?? "").split("\n").filter((l) => l.trim().length > 0);
}

function logIds(): string[] {
  return logLines().map((l) => String((JSON.parse(l) as { id?: unknown }).id ?? ""));
}

beforeEach(() => {
  files.clear();
  installTauri();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  __resetJsonlCache();
  clearSessionLogCache();
});

afterEach(() => {
  setStoragePort(null);
  __resetJsonlCache();
  clearSessionLogCache();
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("PAGE：回填必须分页流式（20k 条也一样）", () => {
  it("PAGE-1: 20k 条完整回填；每页/每批都 ≤ pageLimit；不碰消息镜像", async () => {
    const rows = makeRows(20_000);
    const probe = installPagedPort(rows);
    const { backfillSessionLogFromIndex } = await import("../core/storage/session-log-bridge");

    const progress: Array<{ fetched: number; appended: number; maxItems: number }> = [];
    let prevFetched = 0;
    const result = await backfillSessionLogFromIndex(SID, {
      pageLimit: 200,
      onProgress: (p) => {
        progress.push({ fetched: p.fetched, appended: p.appended, maxItems: p.fetched - prevFetched });
        prevFetched = p.fetched;
      },
    });

    expect(result.appended, "20k 条一条都不许省").toBe(20_000);
    expect(result.fetched).toBe(20_000);
    expect(result.pages, "20k / 200 = 100 页").toBe(100);
    expect(result.total).toBe(20_000);
    expect(probe.pageLimits.every((n) => n === 200), "每页都按 pageLimit 请求").toBe(true);
    expect(Math.max(...probe.itemsPerPage), "引擎返回的每页行数不得超过 pageLimit").toBeLessThanOrEqual(200);
    expect(probe.ensureLoaded, "分页回填**不调用**消息镜像 ensureLoaded").toBe(0);
    expect(Math.max(...progress.map((p) => p.maxItems)), "进度里每页新增行数 ≤ pageLimit").toBeLessThanOrEqual(200);
    expect(progress).toHaveLength(100);

    const ids = logIds();
    expect(ids).toHaveLength(20_000);
    expect(new Set(ids).size, "id 必须唯一（没有重复行）").toBe(20_000);
    expect(ids[0], "第一次请求的是**最新**一页").toBe("big-m19800");

    /** 读路径按 timestamp 排序 ⇒ 物理上的倒序追加不影响语义 */
    const { messages } = await readSessionMessages(SID);
    expect(messages).toHaveLength(20_000);
    expect(messages[0].id).toBe("big-m0");
    expect(messages[messages.length - 1].id).toBe("big-m19999");

    expect(sessionLogReadState(SID), "从未被读者打开过 ⇒ 回填不许顺手 hydrate").toBe("pending");
  }, 60_000);

  it("PAGE-2: 按大小跳过的字段/常量必须彻底消失", async () => {
    const mod = await import("../core/storage/session-log-bridge");
    expect("MAX_BACKFILL_SESSION_MESSAGES" in mod, "旧的按大小跳过常量必须删除").toBe(false);
    expect("skippedOversized" in mod, "返回值类型里不许再有 skippedOversized（运行时看字段）").toBe(false);
    const rows = makeRows(3, "small");
    installPagedPort(rows);
    const result = await mod.backfillSessionLogFromIndex(SID);
    expect("skippedOversized" in result).toBe(false);
  });

  it("PAGE-3: 幂等 —— 第二次回填 0 条，日志一个字节都不变", async () => {
    const rows = makeRows(1_200);
    installPagedPort(rows);
    const { backfillSessionLogFromIndex } = await import("../core/storage/session-log-bridge");

    const first = await backfillSessionLogFromIndex(SID, { pageLimit: 100 });
    expect(first.appended).toBe(1_200);
    const snapshot = files.get(LOG_PATH);

    const second = await backfillSessionLogFromIndex(SID, { pageLimit: 100 });
    expect(second.appended, "第二次不该重复写").toBe(0);
    expect(second.skippedExisting, "已写的 1200 条全部按'已有'跳过").toBe(1_200);
    expect(second.pages, "仍然要翻完（否则无法证明没有更旧的缺口）").toBe(12);
    expect(files.get(LOG_PATH), "日志内容一个字都不该变").toBe(snapshot);
  }, 30_000);

  it("PAGE-4: 中途失败后重试 —— 已写的页被跳过，最终 20k 条唯一 id（不重不丢）", async () => {
    const rows = makeRows(20_000);
    installPagedPort(rows, { failOnPage: 7 });
    const { backfillSessionLogFromIndex } = await import("../core/storage/session-log-bridge");

    await expect(
      backfillSessionLogFromIndex(SID, { pageLimit: 200 }),
      "分页读失败必须**抛**（调用方据此计数），不许当成'到头了'",
    ).rejects.toThrow(/分页读失败/);

    const afterFailure = logIds();
    expect(afterFailure.length, "失败前已写完 6 页").toBe(1_200);
    expect(new Set(afterFailure).size).toBe(1_200);

    /** 重试：前缀 6 页会被重新读到（全部 skippedExisting），然后继续往更旧翻 */
    const retry = await backfillSessionLogFromIndex(SID, { pageLimit: 200 });
    expect(retry.appended, "只补剩下的 18800 条").toBe(18_800);
    expect(retry.skippedExisting, "已写的 1200 条必须被识别为已有（不是重写）").toBe(1_200);

    const ids = logIds();
    expect(ids).toHaveLength(20_000);
    expect(new Set(ids).size, "重试之后仍然没有重复 id").toBe(20_000);
    expect((await readSessionMessages(SID)).messages).toHaveLength(20_000);
  }, 60_000);

  it("PAGE-5: 墓碑优先于索引 —— 日志里已删的 id 绝不被回填复活", async () => {
    const rows = makeRows(10, "tomb");
    installPagedPort(rows);
    const { appendMessageTombstone } = await import("../core/storage/session-jsonl");
    const { backfillSessionLogFromIndex } = await import("../core/storage/session-log-bridge");

    await appendMessageTombstone(SID, "tomb-m3");
    const result = await backfillSessionLogFromIndex(SID);
    expect(result.appended, "9 条活的要回填，墓碑那条不许写").toBe(9);
    expect(result.skippedExisting, "墓碑也是'已经有结论'").toBe(1);

    const { messages } = await readSessionMessages(SID);
    expect(messages.map((m) => m.id)).not.toContain("tomb-m3");
    expect(messages).toHaveLength(9);
    /** 日志里也不许出现一条**非墓碑**的 tomb-m3（那会在重建时复活它） */
    const live = logLines()
      .map((l) => JSON.parse(l) as { id?: string; deleted?: boolean })
      .filter((r) => r.id === "tomb-m3" && !r.deleted);
    expect(live).toHaveLength(0);
  });

  it("PAGE-6: hidden / trimmed 行也进权威日志（重建时可还原，读路径自己过滤）", async () => {
    const rows = makeRows(6, "hid").map((r, i) => ({
      ...r,
      // 0: 可见；1: 压缩隐藏；2: 索引裁剪（hidden=1, trimmed=1）
      hidden: i === 1 || i === 2 ? 1 : 0,
      trimmed: i === 2 ? 1 : 0,
    }));
    installPagedPort(rows);
    const { backfillSessionLogFromIndex } = await import("../core/storage/session-log-bridge");

    const result = await backfillSessionLogFromIndex(SID);
    expect(result.appended, "隐藏/裁剪行也是索引历史的一部分，必须进日志").toBe(6);
    const records = logLines().map(
      (l) => JSON.parse(l) as { id: string; hidden?: number; trimmed?: number },
    );
    const byId = new Map(records.map((r) => [r.id, r]));
    expect(byId.get("hid-m1")?.hidden, "压缩隐藏标记必须写进日志（否则重建后复活）").toBe(1);
    expect(byId.get("hid-m2")?.hidden).toBe(1);
    expect(byId.get("hid-m2")?.trimmed, "裁剪标记也必须写进日志").toBe(1);
    const { messages } = await readSessionMessages(SID);
    expect(messages).toHaveLength(6);
  });
});
