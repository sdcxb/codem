/**
 * ChatPanel 的「有界窗口」判据（WS3）。
 *
 * 钉四件事：
 * 1. **结构**：主对话不再整会话读历史（没有 `readContextHistory` 调用），数据源是 store 窗口；
 * 2. **虚拟化**：窗口内也只挂可视区附近 —— 滚动 120 条时 DOM 块数远小于消息数；
 * 3. **前插锚点**：旧页前插后 `scrollTop` 必须补上"前插高度"，正在看的那条不许跳；
 * 4. **不静默**：窗口丢过历史要如实说明；"读不到"不许渲染成空会话。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ChatPanel } from "../components/ChatPanel";
import { TooltipProvider } from "../components/ui/tooltip";
import { useAppStore, type Message } from "../store";

vi.mock("../core/storage/context-history", () => ({
  readContextHistoryPage: vi.fn(async () => ({
    timeline: [],
    model: [],
    timelineTotal: 0,
    modelTotal: 0,
    timelineHasMore: false,
    modelHasMore: false,
    oldestTimestamp: null,
  })),
  readContextHistoryCounts: vi.fn(async () => ({ total: 0, visible: 0, hidden: 0 })),
}));

const SESSION = "sess-chat-window";

function makeMessages(count: number, startIndex = 0, startTs = 1_000): Message[] {
  const list: Message[] = [];
  for (let i = 0; i < count; i++) {
    const n = startIndex + i;
    list.push({
      id: `m-${String(n).padStart(4, "0")}`,
      role: n % 2 === 0 ? "user" : "assistant",
      content: `第 ${n} 条消息正文`,
      timestamp: startTs + n,
      status: "done",
    } as Message);
  }
  return list;
}

function renderPanel() {
  return render(
    <TooltipProvider>
      <ChatPanel
        onSend={() => undefined}
        onCancel={() => undefined}
        onToggleSidebar={() => undefined}
        connected
        model="m"
        onModelChange={() => undefined}
        sessionId={SESSION}
      />
    </TooltipProvider>,
  );
}

/** 让滚动监听器的 rAF / 布局 effect 都跑完 */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

beforeEach(() => {
  /**
   * jsdom 没有布局：`clientHeight` 恒 0 ⇒ 虚拟窗口 fail-open（全量渲染）。
   * 这里只给 `.chat-body` 一个可信视口，其余元素保持 0 —— 正是真实布局里的形态。
   * ⚠️ 必须定义在 `HTMLElement.prototype`（jsdom 的同名属性就在这一层；
   * 定义到 `Element.prototype` 会被它遮住，判据会假绿）。
   */
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList?.contains("chat-body") ? 600 : 0;
    },
  });
  useAppStore.setState({
    messages: [],
    loadedSessionId: null,
    messagesLoading: false,
    messagesReadUnavailable: false,
    loadMoreReadUnavailable: false,
    hasMoreMessages: false,
    historyTotal: null,
    historyWindowTruncated: false,
    isStreaming: false,
    scrollPosition: "scrolled-up",
    displayMode: "unified",
  });
});

afterEach(() => {
  cleanup();
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", originalClientHeight);
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
  useAppStore.setState({
    messages: [],
    loadedSessionId: null,
    messagesLoading: false,
    messagesReadUnavailable: false,
    historyWindowTruncated: false,
    historyTotal: null,
  });
});

describe("CPW：ChatPanel 只渲染有界窗口", () => {
  it("CPW-1: 结构上不再整会话读历史，数据源是 store 窗口 + 完整历史面板", () => {
    const src = readFileSync(join(process.cwd(), "src/components/ChatPanel.tsx"), "utf8")
      // 注释里会解释"改前调 readContextHistory"，判据只看代码
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    expect(src, "主对话又整会话读历史了 ⇒ 大会话会被整份搬进渲染进程").not.toContain("readContextHistory");
    expect(src, "数据源必须是有界窗口").toContain("const sourceMessages = messages;");
    expect(src, "完整历史只能走分页面板").toContain("<FullHistoryPanel");
  });

  it("CPW-2: 小会话整列渲染（不需要虚拟化、也不留白）", async () => {
    const messages = makeMessages(3);
    useAppStore.setState({ messages, loadedSessionId: SESSION });
    const { container } = renderPanel();
    await settle();
    expect(container.querySelectorAll(".message.message-bubble")).toHaveLength(3);
    expect(container.querySelectorAll('[data-virtual-block="true"]')).toHaveLength(0);
  });

  it("CPW-3: 大会话只挂可视区附近（DOM 块数 ≪ 消息数）", async () => {
    const messages = makeMessages(120);
    useAppStore.setState({ messages, loadedSessionId: SESSION });
    const { container } = renderPanel();
    await settle();
    const bodies = container.querySelectorAll<HTMLElement>(".chat-body");
    expect(bodies.length).toBe(1);
    const body = bodies[0];
    expect(body, "假视口没生效，后面就测不到虚拟化了").toBeTruthy();

    const blocksNow = container.querySelectorAll('[data-virtual-block="true"]');
    expect(blocksNow.length, "120 条不许全挂").toBeLessThan(120);
    expect(blocksNow.length, "可视区 600px + overscan 的 DOM 上限").toBeLessThanOrEqual(50);

    // 滚到中间：窗口跟着换，但仍受上限约束
    await act(async () => {
      body.scrollTop = 6_000;
      fireEvent.scroll(body);
    });
    await settle();
    const blocksMid = [...container.querySelectorAll<HTMLElement>('[data-virtual-block="true"]')];
    expect(blocksMid.length).toBeLessThanOrEqual(50);
    expect(blocksMid.length).toBeGreaterThan(0);
    const ids = blocksMid.map((el) => el.getAttribute("data-block-id"));
    expect(ids, "换窗之后第一条不再是最新那条").not.toContain("m-0119");
  });

  it("CPW-4: 旧页前插 —— scrollTop 补上前插高度，阅读位置不跳", async () => {
    const messages = makeMessages(120);
    useAppStore.setState({ messages, loadedSessionId: SESSION });
    const { container } = renderPanel();
    await settle();
    const body = container.querySelector<HTMLElement>(".chat-body")!;

    // 先滚到中部，让滚动监听器记下锚点
    await act(async () => {
      body.scrollTop = 6_000;
      fireEvent.scroll(body);
    });
    await settle();
    const before = body.scrollTop;
    expect(before).toBeGreaterThan(0);

    // 前插 20 条更早的消息（模拟 loadMoreMessages 成功）
    const older = makeMessages(20, 0, 500).map((m) => ({ ...m, id: `old-${m.id}` }));
    await act(async () => {
      useAppStore.setState({ messages: [...older, ...useAppStore.getState().messages] });
    });
    await settle();

    expect(
      body.scrollTop,
      "前插之后 scrollTop 没补高度 ⇒ 正在读的内容会整体往下跳",
    ).toBeGreaterThan(before);
  });

  it("CPW-5: 窗口丢过历史时如实说明条数，并能打开完整历史面板", async () => {
    useAppStore.setState({
      messages: makeMessages(10),
      loadedSessionId: SESSION,
      historyWindowTruncated: true,
      historyTotal: 5_000,
    });
    renderPanel();
    await settle();
    const note = screen.getByTestId("history-window-truncated");
    expect(note.textContent).toContain("5000");
    expect(note.textContent).toContain("完整历史");
    fireEvent.click(screen.getByText("完整历史", { selector: ".load-more-retry" }));
    await settle();
    expect(await screen.findByRole("dialog", { name: "完整历史" })).toBeTruthy();
  });

  it("CPW-6: 「读不到」不许渲染成空会话（三态保留）", async () => {
    useAppStore.setState({ messages: [], loadedSessionId: SESSION, messagesReadUnavailable: true });
    renderPanel();
    await settle();
    expect(screen.getByTestId("messages-unavailable")).toBeTruthy();
    expect(screen.queryByText("开始新对话")).toBeNull();
  });

  /**
   * CPW-7：按 turn 跳转之后窗口在会话**中段** ⇒ 必须有「回到最新」入口，且点了真的会调 store。
   *
   * 守的缺陷：跳转后底部已没有新消息可追，`ScrollToBottomIndicator` 也不出现（它要求
   * "用户滚上去了"）⇒ 没有这个入口，用户会以为"这个会话就到这里为止了"。
   */
  it("CPW-7: 历史窗口显示「回到最新」，点击调用 returnToLatest(当前会话)", async () => {
    const returnToLatest = vi.fn(async () => undefined);
    useAppStore.setState({
      messages: makeMessages(10),
      loadedSessionId: SESSION,
      windowAt: "history",
      returnToLatest,
    });
    renderPanel();
    await settle();
    expect(screen.getByTestId("history-window-bar")).toBeTruthy();
    fireEvent.click(screen.getByText("回到最新"));
    expect(returnToLatest).toHaveBeenCalledWith(SESSION);
  });

  it("CPW-7b（反向对照）: 贴着最新时不显示「回到最新」条", async () => {
    useAppStore.setState({ messages: makeMessages(10), loadedSessionId: SESSION, windowAt: "latest" });
    renderPanel();
    await settle();
    expect(screen.queryByTestId("history-window-bar")).toBeNull();
  });

  /**
   * CPW-8：ChatPanel 必须把大纲与按 turn 跳转**真的接给**轨道（接线判据）。
   *
   * 守的缺陷形态：组件支持 `outline` / `onTurnJump`、store 也有大纲 —— 但宿主没传，
   * 判据全绿、真机轨道仍只有 200 条窗口（"注册 ≠ 生效"的同类）。
   */
  it("CPW-8: 打开会话即读大纲，并把大纲 + onTurnJump 传给轨道", async () => {
    const loadTurnOutline = vi.fn(async () => undefined);
    useAppStore.setState({
      messages: makeMessages(10),
      loadedSessionId: SESSION,
      loadTurnOutline,
      turnOutline: [],
      turnOutlineStatus: "idle",
    });
    renderPanel();
    await settle();
    expect(loadTurnOutline, "打开会话后必须读完整大纲").toHaveBeenCalledWith(SESSION);

    const src = readFileSync(join(process.cwd(), "src/components/ChatPanel.tsx"), "utf8");
    expect(src, "轨道必须拿到完整大纲").toMatch(/<ScrollbarMarkers[\s\S]{0,600}outline=\{turnOutline\}/);
    expect(src, "轨道的未加载刻度必须能跳转").toMatch(/<ScrollbarMarkers[\s\S]{0,800}onTurnJump=\{/);
  });
});
