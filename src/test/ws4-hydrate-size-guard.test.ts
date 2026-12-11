/**
 * WS4 / STR —— 超大日志 hydrate 的**新**语义（2026-12，Agent L 改写）
 *
 * ## 这条文件原来守的是"太大就说读不到"
 *
 * 旧契约：`size > 64MiB` ⇒ 不调用 `readSessionMessages`、状态 `failed`、返回 0。
 * 那条契约的动机（整份解析的峰值）是真的，但后果被用户明确否决：
 * **索引缺失/落后时，这个会话永久显示"读不到"，而权威副本完好无损**。
 *
 * ## 现在守什么
 *
 * 1. hydrate **没有任何尺寸上限**：它走 `readSessionLogTail`（流式尾部窗口）；
 * 2. >64MiB 时要**顺手后台重建索引**（`forEachSessionMessageBatch` 被调用）——
 *    于是"索引缺失"从"永久读不到"变成"等一次重建就好"；
 * 3. 返回值是**日志真实条数**（不是窗口条数，也不是 0）；
 * 4. 读失败仍然如实 `failed` + 返回 0（"读不到 ≠ 没有消息"这条一个字都没松）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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

/** 流式扫描的返回体默认值（`forEachSessionMessageBatch` 的形状） */
function emptyBatchResult(over: Record<string, unknown> = {}) {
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
    ...over,
  };
}

function tailResult(over: Record<string, unknown> = {}) {
  return {
    readable: true,
    error: null,
    messages: [],
    totalCount: 0,
    liveIds: [],
    truncated: false,
    size: 0,
    lines: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
    ...over,
  };
}

const msg = (id: string, ts: number) => ({
  v: 1,
  id,
  sessionId: "s",
  role: "user",
  content: id,
  timestamp: ts,
});

describe("超大日志 hydrate：无尺寸上限 + 尾部窗口 + 后台重建", () => {
  beforeEach(() => {
    readSessionLogTail.mockReset();
    forEachSessionMessageBatch.mockReset();
    forEachSessionMessageBatch.mockResolvedValue(emptyBatchResult());
  });

  it(">64MB 照样 hydrate：返回真实条数、写尾部窗口、并触发后台重建（绝不 failed）", async () => {
    const { hydrateSessionLog, sessionLogReadState, sessionLogCachePartial, logCacheStats, clearSessionLogCache } =
      await import("../core/storage/message");
    clearSessionLogCache();
    readSessionLogTail.mockResolvedValue(
      tailResult({
        messages: [msg("t1", 1), msg("t2", 2)],
        totalCount: 700,
        liveIds: ["t1", "t2"],
        truncated: true,
        size: 200 * MB,
      }),
    );

    expect(await hydrateSessionLog("oversize-log"), "返回日志真实条数，不是 0、也不是窗口条数").toBe(700);
    expect(sessionLogReadState("oversize-log"), "不许再说「读不到」").toBe("hydrated");
    expect(sessionLogCachePartial("oversize-log"), "尾部窗口要显式标 partial").toBe(true);
    expect(logCacheStats().messagesRetained).toBeLessThanOrEqual(500);

    // 后台重建必须被踢起来（这是"索引缺失可自愈"的那一步）
    await Promise.resolve();
    await Promise.resolve();
    expect(forEachSessionMessageBatch, ">64MB 必须顺手重建索引（流式、有界）").toHaveBeenCalled();
  });

  it("小日志仍走同一条流式路径（尺寸只是「要不要重建」的阈值，不是「读不读」的闸门）", async () => {
    const { hydrateSessionLog, sessionLogReadState, clearSessionLogCache } = await import(
      "../core/storage/message"
    );
    clearSessionLogCache();
    readSessionLogTail.mockResolvedValue(
      tailResult({ messages: [msg("a", 1)], totalCount: 1, liveIds: ["a"], size: 1024 }),
    );
    expect(await hydrateSessionLog("small-log")).toBe(1);
    expect(sessionLogReadState("small-log")).toBe("hydrated");
    expect(readSessionLogTail).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(forEachSessionMessageBatch, "小日志不必重建索引").not.toHaveBeenCalled();
  });

  it("读失败仍然如实 failed + 0（「读不到」不等于「没有消息」）", async () => {
    const { hydrateSessionLog, sessionLogReadState, clearSessionLogCache } = await import(
      "../core/storage/message"
    );
    clearSessionLogCache();
    const err = new Error("IPC 读文件失败");
    readSessionLogTail.mockResolvedValue(tailResult({ readable: false, error: err }));
    expect(await hydrateSessionLog("broken-log")).toBe(0);
    expect(sessionLogReadState("broken-log")).toBe("failed");
  });

  it("没有日志文件 = 空是**定论**（hydrated，不是 failed）", async () => {
    const { hydrateSessionLog, sessionLogReadState, clearSessionLogCache } = await import(
      "../core/storage/message"
    );
    clearSessionLogCache();
    readSessionLogTail.mockResolvedValue(tailResult());
    expect(await hydrateSessionLog("empty-log")).toBe(0);
    expect(sessionLogReadState("empty-log")).toBe("hydrated");
  });

  it("后台重建幂等去重：同一会话并发只发一次扫描", async () => {
    const { ensureSessionIndexRebuiltFromLog, __resetSessionIndexRebuildStateForTests } = await import(
      "../core/storage/message"
    );
    __resetSessionIndexRebuildStateForTests();
    readSessionLogTail.mockResolvedValue(tailResult());
    forEachSessionMessageBatch.mockResolvedValue(emptyBatchResult({ totalCount: 2 }));
    const [a, b] = await Promise.all([
      ensureSessionIndexRebuiltFromLog("same"),
      ensureSessionIndexRebuiltFromLog("same"),
    ]);
    expect(a).toBe(b);
    expect(forEachSessionMessageBatch).toHaveBeenCalledTimes(1);
  });
});
