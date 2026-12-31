/**
 * 完整历史面板从 marker 投影 context_epochs，并显示“检查点索引 N”。
 *
 * WS3：数据源改成**分页**入口，mock 也按页给（`readContextHistoryPage` + 计数）。
 */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { readContextHistoryCounts, readContextHistoryPage } from "../core/storage/context-history";
import { listContextEpochs } from "../core/storage/context-epochs";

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
  expect(await listContextEpochs("s2"), "旧会话的 marker 不得被投影写入空会话").toHaveLength(0);
});

it("FH-7b：旧会话迟到的隐藏计数不许给空会话显示回填入口", async () => {
  let release!: () => void;
  vi.mocked(readContextHistoryCounts).mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve({ total: 25, visible: 1, hidden: 24 });
  }));
  const { rerender } = render(<FullHistoryPanel open sessionId="s1" onClose={() => {}} />);
  await screen.findByText(/历史 1 条/);
  rerender(<FullHistoryPanel open sessionId="s2" onClose={() => {}} />);
  await screen.findByText("这个会话还没有历史消息。");
  await act(async () => release());
  expect(screen.queryByText(/旧压缩隐藏 24 条/)).toBeNull();
});

it("FH-7c：旧会话迟到的分页错误不许覆盖新会话的空态", async () => {
  let rejectOld!: (error: Error) => void;
  vi.mocked(readContextHistoryPage).mockImplementationOnce(() => new Promise((_resolve, reject) => {
    rejectOld = reject;
  }));
  const { rerender } = render(<FullHistoryPanel open sessionId="s1" onClose={() => {}} />);
  rerender(<FullHistoryPanel open sessionId="s2" onClose={() => {}} />);
  await screen.findByText("这个会话还没有历史消息。");
  await act(async () => rejectOld(new Error("old session failed")));
  expect(screen.queryByTestId("history-unavailable")).toBeNull();
  expect(screen.getByText("这个会话还没有历史消息。")).toBeTruthy();
});
