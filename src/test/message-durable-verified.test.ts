/**
 * 整会话耐久标记的**摘要核验**路径（2026-12，500k soak 的 IPC 税）。
 *
 * ## 缺陷形态（真机）
 *
 * `message_log_durable` 是**写路径的副产品**；外部生成的 500k 行 JSONL / 迁移库
 * 没有任何标记。自举把"日志里已经有的 id"补成耐久事实，但旧实现只能
 * `messages.mark_log_durable` 每批 500 个 ⇒ 38 万条 = **766 次 IPC / 360 s**。
 *
 * ## 现在守的契约
 *
 * 1. 调用方手里是**整份日志的活 id 集合**时（`fullSet`），先算 `(count, xor, sum)`，
 *    引擎在同一写事务里重算并比对；一致 ⇒ **一条 SQL** 落全部标记（1 次写 IPC）；
 * 2. 不匹配 / 老引擎不认识新命令 ⇒ 退回逐批标记（慢但正确，只标交集），
 *    **绝不**在没有摘要一致的前提下写核验标记；
 * 3. 摘要**顺序无关**，且与 Rust `repo.rs::id_set_digest` 用同一组固定向量
 *    （TS 侧常量独立钉住，不是自己和自己比）；
 * 4. 老库（没有任何标记）在核验前仍然"推迟"，核验后裁剪照常（闸门没放宽）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  __resetTrimRotationForTests,
  bootstrapSessionLogDurability,
  clearSessionLogCache,
  logIdSetDigest,
  markSessionLogDurableIds,
  trimIndexedMessages,
} from "../core/storage/message";
import {
  __resetJsonlCache,
  sessionLogIdState,
  sessionLogPath,
} from "../core/storage/session-jsonl";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const files = new Map<string, string>();

function installFsStub(): void {
  files.clear();
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: any) => {
        if (cmd === "get_app_data_dir") return "C:\\appdata\\";
        if (cmd === "write_file") {
          files.set(args.path, args.content);
          return undefined;
        }
        if (cmd === "append_file") {
          files.set(args.path, (files.get(args.path) ?? "") + args.content + "\n");
          return undefined;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          if (!files.has(args.path)) throw new Error("no such file");
          return files.get(args.path);
        }
        if (cmd === "list_directory") {
          const dir = String(args.path);
          const sep = dir.endsWith("\\") ? "" : "\\";
          const out: Array<{ name: string; path: string; isDirectory: boolean }> = [];
          for (const key of files.keys()) {
            if (!key.startsWith(dir + sep)) continue;
            const rest = key.slice(dir.length + sep.length);
            if (rest.includes("\\")) continue;
            out.push({ name: rest, path: key, isDirectory: false });
          }
          return out;
        }
        if (cmd === "delete_file") {
          files.delete(args.path);
          return undefined;
        }
        return undefined;
      },
    },
  };
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

const SESSION_ROWS: Array<Record<string, unknown>> = [];
const SESSION_META: Array<Record<string, unknown>> = [];

function messageRow(sid: string, index: number): Record<string, unknown> {
  return {
    id: `${sid}-m${index}`,
    session_id: sid,
    role: "user",
    content: `正文 ${sid}-${index}`,
    reasoning: null,
    timestamp: 1_700_000_000_000 + index,
    model: null,
    status: "done",
    hidden: 0,
    trimmed: 0,
  };
}

/**
 * soak 形态：索引里有 N 行、JSONL 同 id，但 `message_log_durable` **空**。
 * `logIds` 可覆盖（默认与索引同 id）—— 用来构造"日志有、索引没有"的不匹配形态。
 */
async function seedSoakShape(
  sid: string,
  count: number,
  opts: { logIds?: string[] } = {},
): Promise<FakeStoragePort> {
  SESSION_META.push({
    id: sid,
    project_id: "",
    title: `会话 ${sid}`,
    created_at: 1,
    last_message_at: count,
    message_count: count,
    pinned: 0,
  });
  const logIds = opts.logIds ?? Array.from({ length: count }, (_, i) => `${sid}-m${i}`);
  for (let i = 0; i < count; i++) SESSION_ROWS.push(messageRow(sid, i));
  const lines = logIds.map((id, i) =>
    JSON.stringify({
      v: 1,
      id,
      sessionId: sid,
      role: "user",
      content: "x",
      timestamp: 1_700_000_000_000 + i,
    }),
  );
  files.set(await sessionLogPath(sid), lines.join("\n") + "\n");
  return createFakeStoragePort({ seed: { sessions: SESSION_META, messages: SESSION_ROWS } });
}

function markWrites(
  port: FakeStoragePort,
): Array<{ command: string; params?: Record<string, unknown> }> {
  return port.__writes().filter((w) => w.command.startsWith("messages.mark_log_durable"));
}

/** 直接调引擎命令（假端口的 `data.command` 要求接收者是端口对象本身） */
async function engineCommand<R>(
  port: FakeStoragePort,
  cmd: string,
  params?: Record<string, unknown>,
): Promise<R> {
  const data = port.data as unknown as {
    command: (c: string, p?: Record<string, unknown>) => Promise<R>;
  };
  return data.command.call(data, cmd, params);
}

async function candidateTotal(port: FakeStoragePort, sid: string): Promise<number> {
  const page = await engineCommand<{ total: number }>(port, "messages.trim_candidates", {
    session_id: sid,
    keep: 0,
    limit: 10,
  });
  return page.total;
}

function trimmedCount(port: FakeStoragePort, sid: string): number {
  const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
  return rows.filter(
    (r) => r.session_id === sid && Number(r.hidden ?? 0) === 1 && Number(r.trimmed ?? 0) === 1,
  ).length;
}

describe("耐久标记的摘要核验（整会话 · 一条 SQL）", () => {
  beforeEach(() => {
    installFsStub();
    __resetJsonlCache();
    clearSessionLogCache();
    __resetTrimRotationForTests();
    SESSION_ROWS.length = 0;
    SESSION_META.length = 0;
  });

  afterEach(() => {
    setStoragePort(null);
  });

  it("DGV-1: 100k 条摘要一致 ⇒ 一次写 IPC 标记全部（不再 200 批 × 500）", async () => {
    const TOTAL = 100_000;
    const port = await seedSoakShape("bulk", TOTAL);
    setStoragePort(port);
    expect(await candidateTotal(port, "bulk")).toBe(0); // 老库：一条候选都没有

    const out = await bootstrapSessionLogDurability("bulk");

    expect(out.ok).toBe(true);
    expect(out.verified).toBe(true);
    expect(out.marked).toBe(TOTAL);
    // 唯一的写命令就是核验命令本身；没有任何逐批（ids 数组）标记
    expect(markWrites(port).map((w) => w.command)).toEqual(["messages.mark_log_durable_verified"]);
    for (const write of markWrites(port)) {
      expect(Array.isArray((write.params as { ids?: unknown } | undefined)?.ids)).toBe(false);
    }
    // 标记真的落地：全部成为裁剪候选
    expect(await candidateTotal(port, "bulk")).toBe(TOTAL);
  }, 60_000);

  it("DGV-2: 摘要不匹配 ⇒ 逐批退路（不误标没有的 id），且绝不写核验标记", async () => {
    // 日志比索引多两条（索引丢行/日志是外部追加过的形态）：摘要必然不同
    const port = await seedSoakShape("drift", 20, {
      logIds: Array.from({ length: 22 }, (_, i) => `drift-m${i}`),
    });
    setStoragePort(port);

    const state = await sessionLogIdState("drift");
    const out = await markSessionLogDurableIds("drift", state.live, { fullSet: true });

    expect(out.verified).toBe(false);
    expect(out.marked).toBe(20); // 只有索引里真实存在的 20 条被标
    expect(markWrites(port).some((w) => w.command === "messages.mark_log_durable_verified")).toBe(
      false,
    );
    // 退路只发逐批命令（假端口的逐批命令与真端口一样会记两次写日志，数量不做断言）
    expect(markWrites(port).length).toBeGreaterThan(0);
    expect(markWrites(port).every((w) => w.command === "messages.mark_log_durable")).toBe(true);
  });

  it("DGV-3: 摘要完全不匹配且索引为空 ⇒ 标记 0（不拿日志 id 凭空造标记）", async () => {
    const port = await seedSoakShape("empty-index", 0, {
      logIds: ["ghost-1", "ghost-2", "ghost-3"],
    });
    setStoragePort(port);

    const state = await sessionLogIdState("empty-index");
    const out = await markSessionLogDurableIds("empty-index", state.live, { fullSet: true });

    expect(out.verified).toBe(false);
    expect(out.marked).toBe(0);
    expect(await candidateTotal(port, "empty-index")).toBe(0);
  });

  it("DGV-4: 摘要顺序无关，且与 Rust 侧同一组固定向量", () => {
    const sorted = ["a", "abc", "m0", "m1"];
    const shuffled = ["m1", "a", "m0", "abc"];
    const reversed = [...sorted].reverse();

    const base = logIdSetDigest(sorted);
    expect(base).toEqual(logIdSetDigest(shuffled));
    expect(base).toEqual(logIdSetDigest(reversed));
    expect(base.count).toBe(4);
    // 与 codem-db/tests/messages_durable.rs 的期望常量**逐字相同**
    expect(base.xor).toBe("487c7f558340b914");
    expect(base.sum).toBe("a7d69374f5e478fa");
  });

  it("DGV-5: 老库（无标记）核验前仍推迟；核验后裁剪照常（闸门不放宽）", async () => {
    const TOTAL = 2_000;
    const port = await seedSoakShape("soak", TOTAL);
    setStoragePort(port);

    // 核验前（引擎闸门）：没有任何标记 ⇒ 候选为空 + has_unmarked，trim 一条都不裁
    const page = await engineCommand<{ items: unknown[]; has_unmarked: boolean }>(
      port,
      "messages.trim_candidates",
      { session_id: "soak", keep: 500, limit: 10 },
    );
    expect(page.items).toEqual([]);
    expect(page.has_unmarked).toBe(true);
    const refused = await engineCommand<{ hidden: number; unmarked: number }>(
      port,
      "messages.trim",
      { session_id: "soak", ids: ["soak-m0"] },
    );
    expect(refused.hidden).toBe(0);
    expect(refused.unmarked).toBe(1);

    // 自举（整会话摘要核验）→ 标记落地
    const boot = await bootstrapSessionLogDurability("soak");
    expect(boot.verified).toBe(true);
    expect(boot.marked).toBe(TOTAL);

    // 核验后：裁剪照常（2000 - 500 = 1500 行软删）
    const out = await trimIndexedMessages({ keepPerSession: 500 });
    expect(out.deletedMessages).toBe(TOTAL - 500);
    expect(trimmedCount(port, "soak")).toBe(TOTAL - 500);
  }, 60_000);
});
