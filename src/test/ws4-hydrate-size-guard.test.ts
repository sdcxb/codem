/**
 * WS4 峰值护栏：>64MB 日志不在渲染进程整份 readSessionMessages。
 * 过大会话正文走 messages.page；这里只守“不解析全文、不伪装成空”。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionMessages = vi.fn();
const sessionLogSize = vi.fn();

vi.mock("../core/storage/session-jsonl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/storage/session-jsonl")>();
  return {
    ...actual,
    readSessionMessages: (...args: unknown[]) => readSessionMessages(...args),
    sessionLogSize: (...args: unknown[]) => sessionLogSize(...args),
  };
});

describe("WS4 超大日志 hydrate 护栏", () => {
  beforeEach(() => {
    readSessionMessages.mockReset();
    sessionLogSize.mockReset();
  });

  it(">64MB 不调用 readSessionMessages，状态为 failed（不是空会话）", async () => {
    sessionLogSize.mockResolvedValue(65 * 1024 * 1024);
    const { hydrateSessionLog, sessionLogReadState } = await import("../core/storage/message");
    expect(await hydrateSessionLog("oversize-log")).toBe(0);
    expect(readSessionMessages).not.toHaveBeenCalled();
    expect(sessionLogReadState("oversize-log")).toBe("failed");
  });

  it("小日志仍走原有 hydrate", async () => {
    sessionLogSize.mockResolvedValue(1024);
    readSessionMessages.mockResolvedValue({ messages: [] });
    const { hydrateSessionLog, sessionLogReadState } = await import("../core/storage/message");
    expect(await hydrateSessionLog("small-log")).toBe(0);
    expect(readSessionMessages).toHaveBeenCalledTimes(1);
    expect(sessionLogReadState("small-log")).toBe("hydrated");
  });
});
