/**
 * 流式消息写入缓冲（P0 存储止血）的判据。
 *
 * 守的缺陷：`executor.ts` 曾在每个 text/reasoning delta 上调用 updateMessage，
 * 每次追加完整 JSONL 快照 + 更新索引 + 重写 FTS。新实现必须在窗口内合并，
 * 且工具/定稿边界能强制 flush。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { updateMessage } = vi.hoisted(() => ({ updateMessage: vi.fn() }));

vi.mock("../core/storage/message", () => ({ updateMessage }));

const {
  STREAMING_MESSAGE_FLUSH_MS,
  bufferStreamingMessageUpdate,
  flushStreamingMessageUpdate,
  flushAllStreamingMessageUpdates,
  __pendingStreamingMessageCount,
  __resetStreamingMessageBufferForTests,
} = await import("../core/storage/message-write-buffer");

describe("streaming message write buffer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    updateMessage.mockReset();
    __resetStreamingMessageBufferForTests();
  });

  afterEach(() => {
    __resetStreamingMessageBufferForTests();
    vi.useRealTimers();
  });

  it("BUF-1: 窗口内多次 delta 合并成一次写入，保留最后一次 content/reasoning", () => {
    bufferStreamingMessageUpdate("m1", { content: "你" });
    bufferStreamingMessageUpdate("m1", { reasoning: "想" });
    bufferStreamingMessageUpdate("m1", { content: "你好" });

    expect(updateMessage).not.toHaveBeenCalled();
    expect(__pendingStreamingMessageCount()).toBe(1);

    vi.advanceTimersByTime(STREAMING_MESSAGE_FLUSH_MS);

    expect(updateMessage).toHaveBeenCalledTimes(1);
    expect(updateMessage).toHaveBeenCalledWith("m1", { content: "你好", reasoning: "想" });
    expect(__pendingStreamingMessageCount()).toBe(0);
  });

  it("BUF-2: 持续输出也按固定上限落盘，不会因每个 delta 重置窗口而一直不写", () => {
    bufferStreamingMessageUpdate("m2", { content: "a" });
    vi.advanceTimersByTime(STREAMING_MESSAGE_FLUSH_MS - 1);
    bufferStreamingMessageUpdate("m2", { content: "ab" });
    vi.advanceTimersByTime(1);

    expect(updateMessage, "第一个窗口到点就必须落最新内容").toHaveBeenCalledWith("m2", { content: "ab" });
  });

  it("BUF-3: 显式 flush 立即写入并取消定时器，不会重复写", () => {
    bufferStreamingMessageUpdate("m3", { content: "final" });
    flushStreamingMessageUpdate("m3");

    expect(updateMessage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(STREAMING_MESSAGE_FLUSH_MS);
    expect(updateMessage).toHaveBeenCalledTimes(1);
  });

  it("BUF-4: flushAll 覆盖多个并发后台会话", () => {
    bufferStreamingMessageUpdate("a", { content: "A" });
    bufferStreamingMessageUpdate("b", { content: "B" });

    flushAllStreamingMessageUpdates();

    expect(updateMessage).toHaveBeenCalledTimes(2);
    expect(updateMessage.mock.calls.map((c) => c[0]).sort()).toEqual(["a", "b"]);
    expect(__pendingStreamingMessageCount()).toBe(0);
  });

  it("BUF-5: flushSessionLogWrites(sessionId) 会先排空消息缓冲，避免退出/压缩漏最后一个窗口", async () => {
    bufferStreamingMessageUpdate("m5", { content: "半截正文" });
    const { flushSessionLogWrites } = await import("../core/storage/session-jsonl");

    // 真实调用点传的是 sessionId，不是 messageId —— 这里必须按真实形状钉住。
    await flushSessionLogWrites("sess-1");

    expect(updateMessage).toHaveBeenCalledWith("m5", { content: "半截正文" });
    expect(__pendingStreamingMessageCount()).toBe(0);
  });
});
