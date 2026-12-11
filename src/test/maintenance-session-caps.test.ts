/**
 * 2026-12：**索引裁剪 / 日志回填都不许整会话载入**（超大会话也不例外）。
 *
 * ## 历史与现状
 *
 * - 裁剪原先一次**并发**发起最多 20 个会话的 `ensureLoaded`；回填原先一次并发发起最多
 *   `maxSessions`（默认 8）个会话的 `ensureLoaded`，随后对每个 `listMessages(sessionId)`
 *   **整份**读。当时的补救是"`message_count` 超上限就跳过"。
 * - 后来用户否掉了"按大小跳过"：权威日志是索引损坏后的唯一输入，跳过大会话 =
 *   让最需要保护的那批会话永远没有权威副本。
 * - 现在两个方向都**按页读**（裁剪由引擎给候选页，回填走 `messages.page`），
 *   超大会话只是批数更多；`skippedOversized` 字段已删除。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | MAINT-CAP-1 | 裁剪：`message_count=6000` 的会话照常被检查/裁剪（不再跳过） |
 * | MAINT-CAP-2 | 裁剪：一次 `ensureLoaded` 都不发（候选按页给，正文零载入） |
 * | MAINT-CAP-3 | 回填：6000 条会话**必须完整**进权威日志（不再按大小跳过） |
 * | MAINT-CAP-4 | 回填：`messages.page` 分页 ⇒ 一次 `ensureLoaded` 都不发 |
 * | MAINT-CAP-5 | 反向对照：`skippedOversized` 彻底消失（没有"按大小跳过"这个出口） |
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const files = new Map<string, string>();

/** 与 `backfill-sweep-bounded.test.ts` 逐条对齐的 Tauri 文件桩（回填写 JSONL 需要） */
function installTauri(): void {
  const stub = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return "C:\\appdata\\";
        if (cmd === "storage_info") {
          return { engine: "rust", path: "C:\\appdata\\codem-db-rust.bin", exists: true, standard: true, reason: null };
        }
        if (cmd === "write_file") {
          files.set(args.path as string, args.content as string);
          return undefined;
        }
        if (cmd === "append_file") {
          files.set(args.path as string, (files.get(args.path as string) ?? "") + (args.content as string) + "\n");
          return undefined;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          if (!files.has(args.path as string)) throw new Error("no such file");
          return files.get(args.path as string);
        }
        if (cmd === "exists" || cmd === "path_exists") return files.has(args.path as string);
        if (cmd === "list_directory") {
          const prefix = String(args.path ?? "");
          const norm = (s: string) => s.replace(/[\\/]+$/, "");
          const want = norm(prefix);
          const seen = new Set<string>();
          const out: Array<{ name: string; path: string; isDirectory: boolean }> = [];
          for (const key of files.keys()) {
            const idx = Math.max(key.lastIndexOf("\\"), key.lastIndexOf("/"));
            if (idx < 0) continue;
            if (norm(key.slice(0, idx)) !== want) continue;
            const name = key.slice(idx + 1);
            if (seen.has(name)) continue;
            seen.add(name);
            out.push({ name, path: key, isDirectory: false });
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

/** 等 `sessions` 域镜像就绪（清单从 `domainReadMany("sessions")` 来） */
async function waitForSessionsDomain(): Promise<void> {
  const { domainEnsureLoaded } = await import("../core/storage/domain-store");
  await new Promise<void>((resolve) => {
    domainEnsureLoaded("sessions", () => resolve());
    setTimeout(resolve, 50);
  });
}

/** 记录 ensureLoaded 的**并发峰值**与被加载的会话（证明串行 + 超大会话未被触发） */
function instrumentMirror(port: any): { loaded: string[]; loadedUnique: () => string[]; maxInFlight: () => number } {
  const mirror = port.messages;
  const original = mirror.ensureLoaded.bind(mirror);
  const loaded: string[] = [];
  /**
   * ⚠️ 按**会话 id 集合**算并发，而不是按调用次数：
   * `waitForMessageMirrors` 会先 `ensureLoaded(sid)` 触发、`waitForSessionMirror` 再对同一
   * sid 挂回调（同一会话的两次调用），按次数算会恒等于 2 —— 那是帮助函数的结构，不是并发。
   */
  const inFlightSessions = new Set<string>();
  let maxInFlight = 0;
  mirror.ensureLoaded = (sid: string, cb?: () => void) => {
    loaded.push(sid);
    inFlightSessions.add(sid);
    maxInFlight = Math.max(maxInFlight, inFlightSessions.size);
    original(sid, () => {
      inFlightSessions.delete(sid);
      cb?.();
    });
  };
  return {
    loaded,
    loadedUnique: () => [...new Set(loaded)],
    maxInFlight: () => maxInFlight,
  };
}

function seedSessions() {
  return [
    { id: "huge", project_id: "", title: "超大会话", created_at: 1, last_message_at: 2, message_count: 6000, pinned: 0 },
    { id: "s1", project_id: "", title: "小1", created_at: 2, last_message_at: 3, message_count: 10, pinned: 0 },
    { id: "s2", project_id: "", title: "小2", created_at: 3, last_message_at: 4, message_count: 10, pinned: 0 },
  ];
}

function seedMessages() {
  return ["s1", "s2"].flatMap((sid) => [
    { id: `${sid}-m1`, session_id: sid, role: "user", content: "第一条", timestamp: 100, hidden: 0, trimmed: 0 },
    { id: `${sid}-m2`, session_id: sid, role: "assistant", content: "第二条", timestamp: 200, hidden: 0, trimmed: 0 },
  ]);
}

let logged: string[] = [];

beforeEach(() => {
  files.clear();
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    logged.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    logged.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("索引裁剪（2026-12 重写）：超大会话**不再跳过**，也不整会话载入", () => {
  it("MAINT-CAP-1/2/5: 超大会话照常被检查/裁剪，且一次 ensureLoaded 都不发", async () => {
    installTauri();
    const { createFakeStoragePort } = await import("./fake-storage-port");
    const { setStoragePort } = await import("../core/storage/port");
    const { appendSessionMessage, flushSessionLogWrites } = await import("../core/storage/session-jsonl");

    /**
     * 三个会话都造出"确实可裁"的行（同时写进索引与权威日志）。
     *
     * `huge` 的 `message_count` 是 6000（上一版会因此**在载入前跳过**它）——
     * 现在它必须与其它会话一样被检查：候选由引擎按页给，超大会话只是批数更多。
     */
    const rows = [
      { id: "s1-m1", session_id: "s1", timestamp: 1 },
      { id: "s1-m2", session_id: "s1", timestamp: 2 },
      { id: "s2-m1", session_id: "s2", timestamp: 3 },
      { id: "s2-m2", session_id: "s2", timestamp: 4 },
      { id: "huge-m1", session_id: "huge", timestamp: 5 },
      { id: "huge-m2", session_id: "huge", timestamp: 6 },
      { id: "huge-m3", session_id: "huge", timestamp: 7 },
    ].map((r) => ({
      ...r,
      role: "user",
      content: `内容 ${r.id}`,
      hidden: 0,
      trimmed: 0,
    }));
    const port = createFakeStoragePort({
      seed: { sessions: seedSessions(), messages: rows },
    });
    setStoragePort(port);
    for (const row of rows) {
      await appendSessionMessage(row.session_id, {
        id: row.id,
        role: "user",
        content: row.content,
        timestamp: row.timestamp,
      } as never);
    }
    await flushSessionLogWrites();
    await waitForSessionsDomain();

    const probe = instrumentMirror(port);
    const { trimIndexedMessages } = await import("../core/storage/message");
    const out = await trimIndexedMessages({ keepPerSession: 1 });

    // s1/s2 各 2 行保留 1 条 ⇒ 各裁 1；huge 3 行 ⇒ 裁 2。合计 4
    expect(out.deletedMessages, "三个会话都必须被处理（包括 message_count=6000 的那个）").toBe(4);
    expect(out.examinedSessions, "轮转预算足够时，三个会话都应被检查").toBe(3);
    expect(
      (out as unknown as Record<string, unknown>).skippedOversized,
      "skippedOversized 必须彻底消失（跳过策略已被推翻）",
    ).toBeUndefined();
    expect(probe.loaded, "裁剪不许再调用消息镜像的 ensureLoaded（正文零载入）").toEqual([]);
    expect(probe.maxInFlight(), "没有任何在途的整会话加载").toBe(0);
    expect(
      logged.some((l) => l.includes("超大会话")),
      "不许再出现『超大会话跳过』日志（那是有损兜底）",
    ).toBe(false);
  });
});

/**
 * 超大会话（`message_count = 6000`，**超过旧上限 5000**）的语料。
 *
 * 2026-12：回填改成**分页流式**之后，"超大会话"不再是跳过对象 ——
 * 它必须被分页读完、写进权威日志（按大小跳过这个取舍已被推翻）。
 * 6000 条 = 30 页（默认页大小 200），足以证明"页大小与总条数无关"。
 */
function seedHugeMessages() {
  return Array.from({ length: 6000 }, (_, i) => ({
    id: `huge-m${i}`,
    session_id: "huge",
    role: i % 2 === 0 ? "user" : "assistant",
    content: `超大会话第 ${i} 条`,
    timestamp: 100 + i,
    hidden: 0,
    trimmed: 0,
  }));
}

describe("日志回填：**不按大小跳过**，超大会话也必须分页回填（2026-12）", () => {
  it("MAINT-CAP-3/4/5: 6000 条会话照常回填；分页读不需要消息镜像（零 ensureLoaded）", async () => {
    installTauri();
    const { createFakeStoragePort } = await import("./fake-storage-port");
    const { setStoragePort } = await import("../core/storage/port");
    const port = createFakeStoragePort({
      asyncLoad: true,
      seed: { sessions: seedSessions(), messages: [...seedMessages(), ...seedHugeMessages()] },
    });
    setStoragePort(port);
    await waitForSessionsDomain();

    const probe = instrumentMirror(port);
    const { backfillAllSessions, __resetBackfillSweepCursorForTests } = await import(
      "../core/storage/session-log-bridge"
    );
    __resetBackfillSweepCursorForTests();
    const out = await backfillAllSessions({ pageLimit: 200 });

    expect("skippedOversized" in out, "按大小跳过的字段必须从返回值里删除").toBe(false);
    expect(out.backfilled, "两个小会话 4 条 + 超大会话 6000 条 ⇒ 一条都不许省").toBe(6004);
    expect(out.deferredSessions, "没有名额推迟").toBe(0);
    expect(out.skippedUnreadable, "超大会话分页读必须成功").toBe(0);
    expect(probe.loaded, "分页回填走 messages.page，**不需要**消息镜像：一次 ensureLoaded 都不发").toEqual([]);
    expect(probe.maxInFlight(), "没有镜像加载 ⇒ 并发恒为 0").toBe(0);
    expect(
      logged.some((l) => l.includes("超大会话")),
      "不许再出现『超大会话跳过』日志（跳过策略已被推翻）",
    ).toBe(false);
    const logFiles = [...files.keys()].filter((k) => k.endsWith(".jsonl"));
    expect(logFiles, "三个会话的日志都要被建出来（超大会话不再被跳过）").toHaveLength(3);
    const hugeLog = logFiles.find((k) => k.includes("huge"))!;
    const hugeLines = (files.get(hugeLog) ?? "").split("\n").filter((l) => l.trim());
    expect(hugeLines, "6000 条必须全部落进权威日志").toHaveLength(6000);
    expect(files.get(hugeLog), "首尾两条都要在（不是只写了一个尾部窗口）").toContain("huge-m0");
    expect(files.get(hugeLog)).toContain("huge-m5999");
  }, 60000);
});
