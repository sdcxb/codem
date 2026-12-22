/**
 * 最终回答里的文件提及解析：
 * - Codem 的 write/edit/multi_edit 参数是 `path`（不是 `file_path`）；
 * - 成功的 present 交付物也能解析；
 * - 基线匹配仍然要求 basename 唯一，避免同名文件乱点。
 */
import { describe, it, expect, vi } from "vitest";
import { createFileMentions } from "../utils/file-mentions";

describe("FILE-MENTIONS：Codem 参数名与 present 交付物", () => {
  it("write/edit/multi_edit 的 path + present deliverables 都能解析", () => {
    const open = vi.fn();
    const mentions = createFileMentions(
      [
        { tool: "write", args: { path: "C:\\repo\\out\\report.md" }, status: "done" },
        {
          tool: "present",
          args: {},
          status: "done",
          metadata: {
            deliverables: [
              { path: "C:\\repo\\out\\slides.pptx", name: "slides.pptx", relativePath: "out\\slides.pptx" },
            ],
          },
        },
        { tool: "multi_edit", args: { path: "C:\\repo\\src\\a.ts", edits: [] }, status: "done" },
      ],
      open,
    );
    expect(mentions).not.toBeNull();
    expect(mentions!.resolve("report.md")?.title).toBe("C:\\repo\\out\\report.md");
    expect(mentions!.resolve("slides.pptx")?.title).toBe("C:\\repo\\out\\slides.pptx");
    expect(mentions!.resolve("a.ts")?.title).toBe("C:\\repo\\src\\a.ts");

    mentions!.resolve("report.md")!.open();
    expect(open).toHaveBeenCalledWith("C:\\repo\\out\\report.md");
  });

  it("失败的 present / error 写工具不进列表；同名文件保持歧义（不猜）", () => {
    const mentions = createFileMentions(
      [
        {
          tool: "present",
          args: {},
          status: "error",
          metadata: { deliverables: [{ path: "C:\\repo\\out\\bad.md" }] },
        },
        { tool: "write", args: { path: "C:\\repo\\a\\same.md" }, status: "done" },
        { tool: "write", args: { path: "C:\\repo\\b\\same.md" }, status: "done" },
      ],
      () => {},
    );
    expect(mentions).not.toBeNull();
    expect(mentions!.resolve("bad.md")).toBeUndefined();
    expect(mentions!.resolve("same.md"), "basename 不唯一时不猜").toBeUndefined();
  });

  it("没有可用路径返回 null", () => {
    expect(createFileMentions(undefined, () => {})).toBeNull();
    expect(createFileMentions([{ tool: "write", args: {}, status: "done" }], () => {})).toBeNull();
  });
});
