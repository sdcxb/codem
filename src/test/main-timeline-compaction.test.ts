/**
 * 「一个对话窗格连续聊」的读侧契约：
 *
 * - 模型视图（`listMessages`）应用 checkpoint cutoff，旧轮次从模型视野中退出；
 * - 主聊天的分页读（`listMessagesPage`，UI store 的实际数据源）**不应用 cutoff**，
 *   压缩前消息仍在聊天时间线里可见（原文不删除；完整历史也仍可查）。
 *
 * 这条判据防止以后为了省 token 把 cutoff 误接到 UI 读路径上，让用户看到“聊天记录突然消失”。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import { createMessage, listMessages, listMessagesPage } from "../core/storage/message";
import { buildContextEpochMetadata } from "../core/context/context-view";

const S = "sess-main-timeline";

beforeEach(() => {
  setStoragePort(createFakeStoragePort({
    seed: { sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }] },
  }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("压缩后主聊天时间线", () => {
  it("MT-1: UI 分页读保留压缩前消息；模型视图才应用 cutoff", async () => {
    createMessage({ id: "old-user", role: "user", content: "压缩前的原话", timestamp: 1, status: "done" }, S);
    createMessage({ id: "old-assistant", role: "assistant", content: "压缩前的回答", timestamp: 2, status: "done" }, S);
    createMessage({
      id: "compact-marker",
      role: "user",
      content: "[上下文已自动压缩]\n摘要",
      timestamp: 3,
      status: "done",
      metadata: buildContextEpochMetadata({
        epochId: "compact-marker",
        cutoffMessageId: "new-user",
        createdAt: 3,
        removedCount: 2,
        keptCount: 2,
        trigger: "auto",
      }) ?? undefined,
    }, S);
    createMessage({ id: "new-user", role: "user", content: "压缩后的新问题", timestamp: 4, status: "done" }, S);

    const page = await listMessagesPage(S, { limit: 50, includeHidden: false });
    const uiIds = page.items.map((m) => m.id);
    expect(uiIds, "主聊天分页读必须保留压缩前旧消息").toContain("old-user");
    expect(uiIds).toContain("old-assistant");
    expect(uiIds).toContain("new-user");

    const modelIds = listMessages(S).map((m) => m.id);
    expect(modelIds, "模型视图应用 checkpoint cutoff").not.toContain("old-user");
    expect(modelIds).toContain("new-user");
  });
});
