/**
 * 完整历史面板从 marker 投影 context_epochs，并显示“检查点索引 N”。
 *
 * WS3：数据源改成**分页**入口，mock 也按页给（`readContextHistoryPage` + 计数）。
 */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";

const marker = {
  id: "compact-100-1",
  role: "user",
  content: "摘要",
  timestamp: 10,
  status: "done",
  metadata: { contextEpoch: { epochId: "compact-100-1", seq: 1, cutoffMessageId: "m3", createdAt: 100 } },
};

vi.mock("../core/storage/context-history", () => ({
  readContextHistoryPage: vi.fn(async (sid: string) => ({
    timeline: sid === "s1" ? [marker] : [],
    model: sid === "s1" ? [marker] : [],
    timelineTotal: sid === "s1" ? 1 : 0,
    modelTotal: sid === "s1" ? 1 : 0,
    timelineHasMore: false,
    modelHasMore: false,
    oldestTimestamp: sid === "s1" ? 10 : null,
  })),
  readContextHistoryCounts: vi.fn(async (sid: string) => ({
    total: sid === "s1" ? 1 : 0,
    visible: sid === "s1" ? 1 : 0,
    hidden: 0,
  })),
}));

import { FullHistoryPanel } from "../components/FullHistoryPanel";

afterEach(() => {
  cleanup();
  setStoragePort(null);
});

it("FH-6: 派生表有行时显示检查点索引", async () => {
  setStoragePort(createFakeStoragePort({
    seed: { sessions: [{ id: "s1", project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }] },
  }));
  render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
  expect(await screen.findByText(/检查点索引 1/)).toBeTruthy();
});

it("FH-7: 切到空会话后不残留上一个会话的检查点索引", async () => {
  setStoragePort(createFakeStoragePort({
    seed: { sessions: [
      { id: "s1", project_id: "", title: "t1", created_at: 0, last_message_at: 0, message_count: 0 },
      { id: "s2", project_id: "", title: "t2", created_at: 0, last_message_at: 0, message_count: 0 },
    ] },
  }));
  const { rerender } = render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
  expect(await screen.findByText(/检查点索引 1/)).toBeTruthy();
  rerender(createElement(FullHistoryPanel, { open: true, sessionId: "s2", onClose: () => {} }));
  await screen.findByText("这个会话还没有历史消息。");
  await waitFor(() => expect(screen.queryByText(/检查点索引/)).toBeNull());
});
