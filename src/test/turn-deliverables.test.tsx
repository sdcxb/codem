/**
 * DSH 风格逐轮交付卡片：
 * - 数据只来自成功的 `present` 工具 metadata；
 * - 同路径去重、保留首次顺序、说明取最新；
 * - 失败的工具调用/普通写工具不产生卡片；
 * - 超过 4 个默认折叠，点击打开预览、点击文件夹按钮定位。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../core/i18n/lang", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/i18n/lang")>();
  return { ...actual, useLang: () => "zh" };
});

import { deliverablesFromToolCalls } from "../utils/deliverables";
import { TurnDeliverables } from "../components/TurnDeliverables";
import { MessageBubble } from "../components/MessageBubble";
import { TooltipProvider } from "../components/ui/tooltip";
import type { Message } from "../store";
import type { PresentedDeliverable } from "../utils/deliverables";

function file(i: number, description?: string): PresentedDeliverable {
  return {
    path: `C:\\repo\\out\\f${i}.md`,
    name: `f${i}.md`,
    relativePath: `out/f${i}.md`,
    ...(description ? { description } : {}),
  };
}

beforeEach(() => {
  cleanup();
});

afterEach(() => {
  cleanup();
});

describe("DELIVERABLE-DATA：只认成功的 present", () => {
  it("跨多个 present 调用合并、去重、保留顺序并更新说明", () => {
    const result = deliverablesFromToolCalls([
      {
        tool: "present",
        status: "error",
        metadata: { deliverables: [{ path: "C:\\repo\\bad.md", name: "bad.md", relativePath: "bad.md" }] },
      },
      {
        tool: "present",
        status: "done",
        metadata: {
          deliverables: [
            { path: "C:\\repo\\out\\a.md", name: "a.md", relativePath: "out/a.md", description: "A v1" },
            { path: "C:\\repo\\out\\b.pdf", name: "b.pdf", relativePath: "out/b.pdf" },
          ],
        },
      },
      {
        tool: "present",
        status: "done",
        metadata: {
          deliverables: [
            { path: "c:/repo/out/a.md", name: "a.md", relativePath: "out/a.md", description: "A v2" },
          ],
        },
      },
      { tool: "write", status: "done", metadata: { deliverables: [{ path: "nope" }] } },
    ]);

    expect(result.map((d) => d.name)).toEqual(["a.md", "b.pdf"]);
    expect(result[0].description).toBe("A v2");
    expect(result[1].description).toBeUndefined();
  });

  it("没有 present / 不是 done / metadata 坏形状 ⇒ 空", () => {
    expect(deliverablesFromToolCalls(undefined)).toEqual([]);
    expect(deliverablesFromToolCalls([{ tool: "write", status: "done" }])).toEqual([]);
    expect(
      deliverablesFromToolCalls([
        { tool: "present", status: "running", metadata: { deliverables: [{ path: "a" }] } },
      ]),
    ).toEqual([]);
    expect(
      deliverablesFromToolCalls([{ tool: "present", status: "done", metadata: { deliverables: "bad" } }]),
    ).toEqual([]);
  });
});

describe("DELIVERABLE-CARD：DSH 风格卡片交互", () => {
  it("超过 4 个默认折叠；展开后显示全部；主按钮打开预览，文件夹按钮定位", () => {
    const onOpen = vi.fn();
    const onReveal = vi.fn();
    const files = Array.from({ length: 5 }, (_, i) => file(i + 1, i === 0 ? "最终报告" : undefined));
    render(
      <TurnDeliverables deliverables={files} onOpenFile={onOpen} onRevealFile={onReveal} />,
    );

    expect(screen.getByTestId("turn-deliverables")).toBeInTheDocument();
    expect(screen.getAllByTestId("deliverable-card")).toHaveLength(4);
    expect(screen.getByText("最终报告")).toBeInTheDocument();
    expect(screen.getByText("out/f2.md"), "无说明时回退到相对路径").toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /显示全部/ }));
    expect(screen.getAllByTestId("deliverable-card")).toHaveLength(5);
    expect(screen.getByRole("button", { name: /收起/ })).toBeInTheDocument();

    const first = screen.getAllByTestId("deliverable-card")[0];
    fireEvent.click(first.querySelector(".deliverable-main")!);
    expect(onOpen).toHaveBeenCalledWith("C:\\repo\\out\\f1.md");

    fireEvent.click(first.querySelector(".deliverable-reveal")!);
    expect(onReveal).toHaveBeenCalledWith("C:\\repo\\out\\f1.md");
  });

  it("空交付物不渲染空壳", () => {
    const { container } = render(<TurnDeliverables deliverables={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("DELIVERABLE-INTEGRATION：MessageBubble 里出现，且只在回合结束后出现", () => {
  function presentMessage(status: Message["status"]): Message {
    return {
      id: "a-deliver",
      role: "assistant",
      content: "已完成。",
      timestamp: 1,
      status,
      toolCalls: [
        {
          id: "call-present-1",
          tool: "present",
          args: { files: [{ path: "out/report.md", description: "最终报告" }] },
          status: "done",
          metadata: {
            deliverables: [
              {
                path: "C:\\repo\\out\\report.md",
                name: "report.md",
                relativePath: "out\\report.md",
                description: "最终报告",
              },
            ],
          },
        },
      ],
    };
  }

  it("done 时渲染卡片；streaming 时暂不出现", () => {
    const view = render(
      <TooltipProvider>
        <MessageBubble message={presentMessage("streaming")} />
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("turn-deliverables")).toBeNull();

    view.rerender(
      <TooltipProvider>
        <MessageBubble message={presentMessage("done")} />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("turn-deliverables")).toBeInTheDocument();
    expect(screen.getByTestId("deliverable-card")).toBeInTheDocument();
    expect(screen.getByText("最终报告")).toBeInTheDocument();
  });
});
