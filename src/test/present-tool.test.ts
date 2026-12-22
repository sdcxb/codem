/**
 * `present` 工具（DSH 风格交付卡片的唯一数据源）。
 *
 * 判据：
 * - 成功结果必须带 metadata.deliverables（UI 只认这个，不猜正文）；
 * - 只接受存在的普通文件；目录/缺失文件显式失败；
 * - 相对路径按会话 cwd 展开，同路径去重、保留首次顺序、说明取最新非空值；
 * - 一次最多 8 个；输出/结构化 value/metadata 三处一致；
 * - 沙箱路径守卫也要看到 `files[].path`（与 read/write 同一条边界）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const existsMock = vi.fn();
const listDirectoryMock = vi.fn();
vi.mock("../core/file-api", () => ({
  exists: (...args: unknown[]) => existsMock(...args),
  listDirectory: (...args: unknown[]) => listDirectoryMock(...args),
}));

import {
  createPresentTool,
  MAX_PRESENT_FILES,
  parsePresentInput,
  PRESENT_OUTPUT_SCHEMA,
  renderPresentOutput,
} from "../core/llm/tools/present";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { getPromptTemplates } from "../core/prompt/i18n-templates";
import { findOutOfWorkspacePath } from "../core/llm/tool-pipeline";

const CWD = "C:\\repo";

function ctx() {
  return {
    sessionId: "s-present",
    messageId: "m-present",
    cwd: CWD,
    abort: new AbortController().signal,
    messages: [],
    metadata: () => {},
  } as never;
}

beforeEach(() => {
  existsMock.mockReset();
  listDirectoryMock.mockReset();
  existsMock.mockResolvedValue(true);
});

describe("PRESENT-1：输入归一与去重", () => {
  it("相对路径展开到 cwd，绝对路径保留；同路径去重且不丢首次顺序", () => {
    const parsed = parsePresentInput(
      {
        files: [
          { path: "out/report.md", description: "第一版" },
          { path: "C:\\repo\\out\\report.md", description: "最终版" },
          { path: "out\\deck.pptx" },
        ],
      },
      CWD,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.files.map((f) => f.path)).toEqual([
      "C:\\repo\\out\\report.md",
      "C:\\repo\\out\\deck.pptx",
    ]);
    expect(parsed.files[0].description).toBe("最终版");
    expect(parsed.files[1].name).toBe("deck.pptx");
    expect(parsed.files[1].relativePath).toBe("out\\deck.pptx");
  });

  it("也接受裸字符串路径；超过 8 个不同文件时拒绝", () => {
    const strings = parsePresentInput({ files: ["out/a.md", "out/b.md"] }, CWD);
    expect(strings.ok).toBe(true);
    if (strings.ok) expect(strings.files).toHaveLength(2);

    const tooMany = parsePresentInput(
      { files: Array.from({ length: MAX_PRESENT_FILES + 1 }, (_, i) => `out/${i}.md`) },
      CWD,
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toContain(String(MAX_PRESENT_FILES));
  });

  it("空 files / 缺少 path 给出可行动错误", () => {
    expect(parsePresentInput({}, CWD).ok).toBe(false);
    expect(parsePresentInput({ files: [] }, CWD).ok).toBe(false);
    const bad = parsePresentInput({ files: [{ description: "no path" }] }, CWD);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("path");
  });
});

describe("PRESENT-2：真实文件校验与结果形状", () => {
  it("成功时 metadata.deliverables / value.files / 输出一致，且不读取正文", async () => {
    listDirectoryMock.mockResolvedValue([
      { name: "report.md", path: "C:\\repo\\out\\report.md", isDirectory: false, size: 10 },
      { name: "data.csv", path: "C:\\repo\\out\\data.csv", isDirectory: false, size: 10 },
    ]);
    const tool = createPresentTool();
    const result = await tool.execute(
      {
        files: [
          { path: "out/report.md", description: " 最终报告 \n 第二行 " },
          { path: "out/data.csv" },
        ],
      },
      ctx(),
    );
    expect(result.isError).toBe(false);
    expect(result.title).toContain("present");
    expect(result.metadata?.deliverables).toHaveLength(2);
    expect(result.metadata?.deliverables[0]).toMatchObject({
      path: "C:\\repo\\out\\report.md",
      name: "report.md",
      relativePath: "out\\report.md",
      description: "最终报告 第二行",
    });
    expect((result.value as any).files).toEqual(result.metadata?.deliverables);
    expect(renderPresentOutput(result.value as any)).toBe(result.output);
    expect(result.output).toContain("C:\\repo\\out\\report.md");
  });

  it("文件不存在或路径是目录时失败，不产生 deliverables", async () => {
    const tool = createPresentTool();
    existsMock.mockResolvedValue(false);
    const missing = await tool.execute({ files: [{ path: "out/missing.md" }] }, ctx());
    expect(missing.isError).toBe(true);
    expect(missing.output).toContain("File not found");
    expect(missing.metadata).toBeUndefined();

    existsMock.mockResolvedValue(true);
    listDirectoryMock.mockResolvedValue([
      { name: "folder", path: "C:\\repo\\out\\folder", isDirectory: true, size: 0 },
    ]);
    const dir = await tool.execute({ files: [{ path: "out/folder" }] }, ctx());
    expect(dir.isError).toBe(true);
    expect(dir.output).toContain("directory");
  });

  it("输出契约声明存在，且默认 registry 已注册 present", () => {
    const tool = createPresentTool();
    expect(tool.contract?.outputSchema).toBe(PRESENT_OUTPUT_SCHEMA);
    expect(tool.contract?.readOnly).toBe(true);
    expect(tool.contract?.accessScope).toBe("workspace");
    expect(createDefaultToolRegistry().get("present")?.id).toBe("present");
  });
});

describe("PRESENT-3：与提示词和沙箱的接线", () => {
  it("系统提示要求模型对最终交付物调用 present（中英两版）", () => {
    expect(getPromptTemplates("zh").finalAnswer).toContain("`present`");
    expect(getPromptTemplates("en").finalAnswer).toContain("`present`");
  });

  it("沙箱守卫扫描 files[].path，工作区外路径被拒绝", () => {
    expect(
      findOutOfWorkspacePath(
        { files: [{ path: "C:\\outside\\secret.md" }] },
        "C:\\repo",
        () => false,
      ),
    ).toBe("C:\\outside\\secret.md");
    const withinWorkspace = (p: string, cwd: string) =>
      p.toLowerCase().startsWith(cwd.replace(/\\/g, "/").toLowerCase());
    expect(
      findOutOfWorkspacePath(
        { files: [{ path: "out/report.md" }] },
        "C:\\repo",
        withinWorkspace,
      ),
    ).toBeNull();
  });
});
