/**
 * TAIL-COUNT —— 大日志的 `hydrateSessionLog` 不整扫：总数改由 **O(1) 索引计数**回答。
 *
 * ## 为什么单独一个文件（并且 mock 掉日志读取）
 *
 * 这里要钉的是"**日志总数未知时** hydrate 用什么回答调用方"：
 * - `readSessionLogTail` 返回 `totalCount: null`（只读了尾部，没整扫）；
 * - hydrate 必须去问 `messages.count`（一次 IPC、不读正文），并把结果写进缓存；
 * - 同时 entry 必须**强制 partial** —— 即使索引计数恰好等于窗口条数，也不能说"完整"。
 *
 * 用 201 MB 的真实虚拟文件去测这段逻辑很慢（且不必要）：真正的"只读尾部"由
 * `session-log-tail-eof.test.ts` 的 TAIL-1/TAIL-5 量字节数。这里只替换日志读取这一层。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";

const readSessionLogTail = vi.fn();
const forEachSessionMessageBatch = vi.fn();

vi.mock("../core/storage/session-jsonl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/storage/session-jsonl")>();
  return {
    ...actual,
    readSessionLogTail: (...args: unknown[]) => readSessionLogTail(...args),
    forEachSessionMessageBatch: (...args: unknown[]) => forEachSessionMessageBatch(...args),
  };
});

const MB = 1024 * 1024;
const IDX_TOTAL = 500_000;

function message(id: string, ts: number) {
  return { v: 1, id, sessionId: "big", role: "user", content: id, timestamp: ts };
}

function tailResult(over: Record<string, unknown> = {}) {
  return {
    readable: true,
    error: null,
    messages: Array.from({ length: 500 }, (_, i) => message(`t${i}`, i)),
    totalCount: null,
    liveIds: null,
    truncated: true,
    complete: false,
    unresolvedDeltas: 0,
    bytesRead: 1024 * 1024,
    tailStart: 200 * MB,
    size: 201 * MB,
    lines: 2600,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
    ...over,
  };
}

function batchResult() {
  return {
    readable: true,
    error: null,
    totalCount: 0,
    batches: 0,
    delivered: 0,
    tombstones: 0,
    lines: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
    size: 0,
  };
}

interface CountPort {
  total: number;
  countCalls: number;
}

function installCountPort(total: number): CountPort {
  const state: CountPort = { total, countCalls: 0 };
  setStoragePort({
    data: {
      command: async (cmd: string) => {
        if (cmd === "messages.count") {
          state.countCalls++;
          return { total: state.total, visible: state.total, hidden: 0 };
        }
        throw new Error(`意外的命令：${cmd}`);
      },
      execute: async () => ({ written: 0 }),
    },
    messages: { isLoaded: () => false },
  } as never);
  return state;
}

beforeEach(() => {
  readSessionLogTail.mockReset();
  forEachSessionMessageBatch.mockReset();
  forEachSessionMessageBatch.mockResolvedValue(batchResult());
  setStoragePort(null);
});

afterEach(async () => {
  const mod = await import("../core/storage/message");
  mod.clearSessionLogCache();
  setStoragePort(null);
});

describe("TAIL-COUNT —— 日志总数未知时 hydrate 用索引计数回答", () => {
  it("TC-1: totalCount=null ⇒ 问一次 messages.count；返回真实总数、entry 强制 partial", async () => {
    readSessionLogTail.mockResolvedValue(tailResult());
    const port = installCountPort(IDX_TOTAL);
    const mod = await import("../core/storage/message");
    mod.clearSessionLogCache();

    expect(await mod.hydrateSessionLog("big")).toBe(IDX_TOTAL);
    expect(port.countCalls, "只问一次 O(1) 计数，不读正文").toBe(1);
    expect(mod.sessionLogReadState("big")).toBe("hydrated");
    expect(mod.sessionLogCachePartial("big"), "窗口只有尾部 ⇒ 必须 partial").toBe(true);
    expect(mod.logLiveMessageCount("big")).toBe(IDX_TOTAL);
    expect(mod.logCacheStats().messagesRetained).toBe(500);

    // 大日志顺手后台重建索引（不阻塞 hydrate 的返回）
    await Promise.resolve();
    await Promise.resolve();
    expect(forEachSessionMessageBatch).toHaveBeenCalled();
  });

  it("TC-2: 索引计数与窗口条数相同也**不许**说「完整」（forcePartial）", async () => {
    readSessionLogTail.mockResolvedValue(tailResult());
    installCountPort(500);
    const mod = await import("../core/storage/message");
    mod.clearSessionLogCache();

    expect(await mod.hydrateSessionLog("big")).toBe(500);
    expect(
      mod.sessionLogCachePartial("big"),
      "计数恰好等于窗口条数 ≠ 覆盖整份日志：partial 必须由 complete 决定",
    ).toBe(true);
  });

  it("TC-3: 索引也读不到 ⇒ 退化为窗口条数这个**下界**，并显式 partial（不编总数）", async () => {
    readSessionLogTail.mockResolvedValue(tailResult());
    // 端口没有 command 能力（极简端口）：warmSessionMessageCounts 返回 null
    setStoragePort({ data: {}, messages: { isLoaded: () => false } } as never);
    const mod = await import("../core/storage/message");
    mod.clearSessionLogCache();

    expect(await mod.hydrateSessionLog("big")).toBe(500);
    expect(mod.sessionLogCachePartial("big")).toBe(true);
    expect(mod.logLiveMessageCount("big")).toBe(500);
  });
});
