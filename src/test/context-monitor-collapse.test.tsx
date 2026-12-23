import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ContextMonitor } from "../components/ContextMonitor";
import { getContextManager } from "../core/context/context";

const SESSION = "sess-context-collapse";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  getContextManager().updateConfig({ segmentEpochs: true });
  vi.restoreAllMocks();
});

describe("上下文面板顶部收起按钮", () => {
  it("CM-CLOSE-1: 有 onClose 时，头部提供可见的「收起」按钮并调用关闭", () => {
    const onClose = vi.fn();
    render(<ContextMonitor sessionId={SESSION} visible={true} onClose={onClose} />);
    const button = screen.getByTestId("context-monitor-collapse");
    expect(button.tagName).toBe("BUTTON");
    expect(button.textContent).toContain("收起");
    expect(button.getAttribute("aria-label")).toContain("收起");
    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("CM-CLOSE-2: 没有 onClose 的旧调用不改变既有头部结构", () => {
    render(<ContextMonitor sessionId={SESSION} visible={true} />);
    expect(screen.queryByTestId("context-monitor-collapse")).toBeNull();
  });

  it("CM-CLOSE-3: ChatPanel 把这个按钮接到自己的面板开关", () => {
    const src = readFileSync(resolve(__dirname, "../components/ChatPanel.tsx"), "utf8");
    expect(src).toContain("onClose={() => setShowContextMonitor(false)}");
  });
});
