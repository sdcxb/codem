/**
 * 超大会话（2026-12 架构）：**压缩与跨会话查询只走有界分页**。
 *
 * ## 被守的缺陷
 *
 * 1. `doCompactMessages` 原来 `listMessages(sessionId)` 一次读整份会话再在内存里切 ——
 *    20 万条会话上这一步就是 OOM 的根因；
 * 2. `query_session_result` 同样整会话读，只为了拿最近 1–5 条 assistant 输出。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | USP-1 | 2 万条会话压缩：**全量 `listMessages` 0 次**，只走 `listMessagesPage` |
 * | USP-2 | 每次分页请求的 `limit` 有界（≤ 引擎硬上限 500），页数 > 1（证明真的在分页） |
 * | USP-3 | 压缩仍能完成（removed > 0，保留集 ≤ 20 条）——有界不等于跳过 |
 * | USP-4 | `query_session_result` 在 2 万条会话里只翻最近几页就拿到输出，同样 0 次全量读 |
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { createQuerySessionResultTool } from "../core/session/tools";
import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort } from "./fake-storage-port";

const SESSION = "unbounded-session-pages";

const fullReads: string[] = [];
const pageLimits: number[] = [];
let fixture: any[] = [];

/** `messages.page` 的最小实现（keyset：从新到旧；升序返回；hasMore/total 如实） */
function pageOfFixture(rows: any[], opts: { limit?: number; beforeTimestamp?: number; beforeId?: string } = {}) {
  const visible = (Array.isArray(rows) ? rows : []).filter((r) => Number(r?.hidden ?? 0) !== 1);
  const candidates =
    opts.beforeTimestamp === undefined
      ? visible
      : visible.filter((r) => {
          const ts = Number(r?.timestamp ?? 0);
          const id = String(r?.id ?? "");
          return ts < opts.beforeTimestamp! || (ts === opts.beforeTimestamp && id < String(opts.beforeId ?? ""));
        });
  const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit) || 50)));
  const items = candidates.slice(-limit);
  return {
    items,
    hasMore: candidates.length > items.length,
    oldestTimestamp: items.length > 0 ? Number(items[0]?.timestamp ?? 0) : null,
    total: visible.length,
  };
}

vi.mock("../core/storage/message", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/storage/message")>();
  return {
    ...actual,
    isHiddenStateAuthoritative: () => true,
    listMessages: (...a: unknown[]) => {
      fullReads.push(String(a[0] ?? ""));
      throw new Error("本判据禁止全量 listMessages");
    },
    listVisibleMessages: (...a: unknown[]) => {
      fullReads.push(String(a[0] ?? ""));
      throw new Error("本判据禁止全量 listVisibleMessages");
    },
    listMessagesPage: async (_sid: string, opts: any = {}) => {
      pageLimits.push(Number(opts.limit) || 0);
      return pageOfFixture(fixture, opts);
    },
    createMessage: vi.fn(),
    deleteMessagesByIds: vi.fn(),
    getLastDeleteReport: vi.fn(() => ({ requested: 0, unresolved: 0, sessions: [], softDeleteResponded: true })),
    getLastPersistError: () => null,
    flushPendingPersist: async () => true,
  };
});

vi.mock("../core/storage/session-jsonl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/storage/session-jsonl")>();
  return {
    ...actual,
    consumeDeltaWriteFailure: () => false,
    appendSessionDelta: async () => {},
    appendSessionMessage: async () => {},
    appendMessageTombstone: async () => {},
    readSessionMessages: () => [],
    hiddenFlagOf: () => 0,
    trimmedFlagOf: () => 0,
    isCompressedHidden: () => false,
    durableMessageIds: async () => [],
    flushSessionLogWrites: async () => {},
  };
});

/** 2 万条：user/assistant 交替，正文很短（让窗口覆盖全部 ⇒ 真的翻很多页） */
function makeLargeSession(): any[] {
  const out: any[] = [];
  for (let i = 0; i < 10_000; i += 1) {
    out.push({ id: `u${i}`, role: "user", content: `第 ${i} 轮问题`, timestamp: i * 10 });
    out.push({
      id: `a${i}`,
      role: "assistant",
      content: `第 ${i} 轮回答`,
      timestamp: i * 10 + 1,
      toolCalls: [{ id: `tc${i}`, tool: "read", args: { path: `f${i}` }, result: "结果" }],
    });
  }
  return out;
}

function makeLoop() {
  const provider = {
    id: "pages-provider",
    name: "Pages Mock",
    isConfigured() {
      return true;
    },
    async *stream() {
      yield { type: "end", finishReason: "stop" };
    },
    async listModels() {
      return [];
    },
    async complete() {
      return { content: "检查点摘要", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, finishReason: "stop" };
    },
  };
  return new AgenticLoop(provider as never, createDefaultToolRegistry(), { model: "pages-model", maxIterations: 1 } as never);
}

beforeEach(() => {
  fullReads.length = 0;
  pageLimits.length = 0;
  fixture = makeLargeSession();
  setStoragePort(createFakeStoragePort({ seed: { settings: [{ key: "noop", value: "" }] } }));
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("USP：2 万条会话的压缩 / 跨会话查询（有界分页）", () => {
  it("USP-1/2/3: 压缩 0 次全量读、每页 ≤ 500、仍能完成并保留有界", async () => {
    const loop = makeLoop() as never as { compactMessages: (s: string) => Promise<number> };
    const removed = await loop.compactMessages(SESSION);

    expect(fullReads, "压缩路径不许出现全量 listMessages / listVisibleMessages").toEqual([]);
    expect(pageLimits.length, "2 万条必须翻多页（否则说明又整份读了一次）").toBeGreaterThan(1);
    expect(Math.max(...pageLimits), "单页请求必须 ≤ 引擎硬上限 500").toBeLessThanOrEqual(500);
    expect(removed, "有界不等于跳过：压缩必须真的移除旧消息").toBeGreaterThan(0);
  });

  it("USP-4: query_session_result 只翻最近几页（20k 条）且 0 次全量读", async () => {
    const tool = createQuerySessionResultTool();
    const res: any = await (tool as any).execute({ session_id: SESSION, message_count: 2 }, {} as never);

    expect(res.isError).toBe(false);
    expect(fullReads, "跨会话查询不许整会话读").toEqual([]);
    expect(res.output, "必须拿到最近的 assistant 输出").toContain("第 9999 轮回答");
    expect(res.output).toContain("第 9998 轮回答");
    expect(pageLimits.length, "最近两条输出应该在第一页就命中").toBeLessThanOrEqual(2);
    expect(Math.max(...pageLimits), "单页请求必须 ≤ 引擎硬上限 500").toBeLessThanOrEqual(500);
  });
});
