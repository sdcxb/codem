/**
 * 完整历史面板：用户能看到压缩前的旧消息，且面板只读。
 *
 * ## WS3：数据源是**分页**入口（`readContextHistoryPage`），不是整会话快照
 *
 * 所以 mock 也按页给：默认一次给全（便于断言渲染），FH-8/FH-9 再切到"按 limit 分页"，
 * 用来钉住「按游标翻页 / 没了就说没了 / 读不到 ≠ 没有」三条语义。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { createElement } from "react";

const confirmMock = vi.hoisted(() => vi.fn(async () => true));

/** 分页 mock 的可控状态（`vi.hoisted` 才能被提升后的 `vi.mock` 工厂读到） */
const pageState = vi.hoisted(() => ({
  /** true = 一次返回全部（hasMore=false），便于渲染断言；false = 按 limit 分页 */
  loadAll: true,
  /** 下一次 `readContextHistoryPage` 直接抛错（读不到三态） */
  failNext: false,
  /** 每次调用的参数（翻页游标断言用） */
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../core/ui/native-dialog", () => ({
  confirmDialog: confirmMock,
  alertDialog: vi.fn(async () => undefined),
}));

const timeline = [
  { id: "old", role: "user", content: "压缩前的提问", timestamp: 1, status: "done" },
  { id: "old-a", role: "assistant", content: "压缩前的回答", timestamp: 2, status: "done", reasoning: "旧思考" },
  { id: "compact-1-1", role: "user", content: "[上下文已自动压缩]\n摘要", timestamp: 3, status: "done" },
  { id: "new", role: "user", content: "最近消息", timestamp: 4, status: "done" },
] as const;

type AnyRow = { id: string; role: string; content: string; timestamp: number; status: string; reasoning?: string };

vi.mock("../core/storage/context-history", () => ({
  readContextHistoryPage: vi.fn(async (_sid: string, opts: { limit?: number; beforeTimestamp?: number; beforeId?: string } = {}) => {
    pageState.calls.push({ ...opts });
    if (pageState.failNext) {
      pageState.failNext = false;
      throw new Error("port unavailable");
    }
    const all = timeline as unknown as AnyRow[];
    const modelAll = all.slice(2);
    const hasCursor = opts.beforeTimestamp !== undefined && opts.beforeId !== undefined;
    const before = (rows: AnyRow[]) => (hasCursor
      ? rows.filter((m) => Number(m.timestamp) < Number(opts.beforeTimestamp)
        || (Number(m.timestamp) === Number(opts.beforeTimestamp) && m.id < String(opts.beforeId)))
      : rows);
    const t = before(all);
    const m = before(modelAll);
    const limit = pageState.loadAll ? Number.MAX_SAFE_INTEGER : Math.min(500, Math.max(1, Number(opts.limit ?? 100)));
    return {
      timeline: t.slice(-limit),
      model: m.slice(-limit),
      timelineTotal: all.length,
      modelTotal: modelAll.length,
      timelineHasMore: t.length > limit,
      modelHasMore: m.length > limit,
      oldestTimestamp: t.length > 0 ? Number(t[0].timestamp) : null,
    };
  }),
  readContextHistoryCounts: vi.fn(async () => ({ total: timeline.length, visible: timeline.length - 2, hidden: 0 })),
}));

vi.mock("../core/storage/context-migration", () => ({
  migrateSessionLegacyHistory: vi.fn(async () => ({ hiddenRows: 0, alreadyDurable: 0, appended: 0, failed: 0, dryRun: false })),
}));

vi.mock("../core/storage/context-rollback", () => ({
  rollbackSessionToClassicHidden: vi.fn(async (_sid: string, opts?: { dryRun?: boolean }) => (
    opts?.dryRun
      ? { epochId: "epoch-1", cutoffMessageId: "m3", candidates: 2, hidden: 0, failed: 0, sessionId: _sid, dryRun: true }
      : { epochId: "epoch-1", cutoffMessageId: "m3", candidates: 2, hidden: 2, failed: 0, sessionId: _sid, dryRun: false }
  )),
}));

import { FullHistoryPanel } from "../components/FullHistoryPanel";

afterEach(() => {
  cleanup();
  pageState.loadAll = true;
  pageState.failNext = false;
  pageState.calls.length = 0;
});

describe("FullHistoryPanel", () => {
  it("FH-1: 渲染完整历史、检查点与「模型可见」计数", async () => {
    render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
    expect(await screen.findByText("压缩前的提问")).toBeTruthy();
    expect(screen.getByText("压缩前的回答")).toBeTruthy();
    expect(screen.getByTestId("history-checkpoint")).toBeTruthy();
    expect(screen.getByText(/历史 4 条 · 模型可见 2 条/)).toBeTruthy();
    expect(screen.getByText("只读")).toBeTruthy();
    // 首屏只取一页（`limit`），不请求"整会话"
    expect(pageState.calls[0]?.limit).toBe(100);
    expect(pageState.calls[0]?.beforeTimestamp).toBeUndefined();
  });

  it("FH-2: Esc 关闭", async () => {
    const onClose = vi.fn();
    render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose }));
    await screen.findByText("压缩前的提问");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("FH-3: 切到模型视图只显示 cutoff 之后的集合", async () => {
    render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
    await screen.findByText("压缩前的提问");
    fireEvent.click(screen.getByText("模型"));
    expect(screen.getByText("模型视图")).toBeTruthy();
    expect(screen.queryByText("压缩前的提问")).toBeNull();
    expect(screen.getByText("最近消息")).toBeTruthy();
  });

  it("FH-4: 回滚按钮先 dry-run 预览，确认后执行并显示报告", async () => {
    confirmMock.mockClear();
    const { rollbackSessionToClassicHidden } = await import("../core/storage/context-rollback");
    render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
    await screen.findByText("压缩前的提问");
    fireEvent.click(screen.getByText("回滚到旧版"));
    expect(await screen.findByText(/回滚完成：2 条/)).toBeTruthy();
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rollbackSessionToClassicHidden)).toHaveBeenNthCalledWith(1, "s1", { dryRun: true });
    expect(vi.mocked(rollbackSessionToClassicHidden)).toHaveBeenNthCalledWith(2, "s1");
  });

  it("FH-5: jsdom 视口未知时 fail-open 全量渲染，不出现载入按钮", async () => {
    const original = timeline.slice();
    try {
      for (let i = 0; i < 130; i++) {
        (timeline as unknown as AnyRow[]).push({ id: `bulk-${i}`, role: "user", content: `批量消息 ${i}`, timestamp: 100 + i, status: "done" });
      }
      render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
      // 视口未知（clientHeight=0）⇒ 不裁可视区，最老一条也必须真的挂载
      expect(await screen.findByText("批量消息 0")).toBeTruthy();
      expect(screen.queryByText(/载入更早/)).toBeNull();
    } finally {
      (timeline as unknown as AnyRow[]).length = 0;
      for (const row of original) (timeline as unknown as AnyRow[]).push(row as AnyRow);
    }
  });

  it("FH-8: 按游标向上翻页 —— 追加更早的行、不重复、计数来自 total", async () => {
    pageState.loadAll = false;
    const original = timeline.slice();
    try {
      for (let i = 0; i < 150; i++) {
        (timeline as unknown as AnyRow[]).push({ id: `page-${String(i).padStart(3, "0")}`, role: "user", content: `分页消息 ${i}`, timestamp: 1000 + i, status: "done" });
      }
      render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
      // 首屏是最新一页（100 条）：最老的 50 条还没加载
      expect(await screen.findByText("分页消息 149")).toBeTruthy();
      expect(screen.queryByText("分页消息 0")).toBeNull();
      expect(screen.getByText(/历史 154 条/)).toBeTruthy();

      fireEvent.click(screen.getByTestId("history-load-older"));
      expect(await screen.findByText("分页消息 0")).toBeTruthy();
      // 游标 = 已加载页里最旧的一条（keyset：timestamp+id），不是 offset
      expect(pageState.calls[1]?.beforeTimestamp).toBe(1050);
      expect(pageState.calls[1]?.beforeId).toBe("page-050");
      // 去重：边界那条只出现一次
      expect(screen.getAllByText("分页消息 50")).toHaveLength(1);
    } finally {
      (timeline as unknown as AnyRow[]).length = 0;
      for (const row of original) (timeline as unknown as AnyRow[]).push(row as AnyRow);
    }
  });

  it("FH-9: 读不到时显示「失败 + 这不代表历史不存在」，不冒充空会话", async () => {
    pageState.failNext = true;
    render(createElement(FullHistoryPanel, { open: true, sessionId: "s1", onClose: () => {} }));
    expect(await screen.findByTestId("history-unavailable")).toBeTruthy();
    expect(screen.getByText(/这不代表历史不存在/)).toBeTruthy();
    expect(screen.queryByText("这个会话还没有历史消息。")).toBeNull();
  });
});
