/** 交接命令必须可运行，并使用当前文档和源码版本。 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

describe("交接提示词命令", () => {
  it("从当前交接文档生成提示词并读取实时版本", () => {
    const root = process.cwd();
    const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const output = execFileSync(process.execPath, [path.join(root, "tools/handoff/prompt.mjs")], { encoding: "utf8" });
    expect(output).toContain(`当前源码版本 ${version}`);
    expect(output).toContain("docs/project-guide/09-CURRENT-STATE.md");
    expect(output).toContain("docs/project-guide/00-AGENT-HANDBOOK.md");
    expect(output).not.toContain("2026-12-15");
    expect(output).not.toContain("已知超基线但未处理");
  });

  it("status读取当前源码版本并导航到当前状态", () => {
    const root = process.cwd();
    const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const output = execFileSync(process.execPath, [path.join(root, "tools/handoff/handoff.mjs"), "status"], { encoding: "utf8" });
    expect(output).toContain(`当前源码版本 ${version}`);
    expect(output).toContain("docs/project-guide/09-CURRENT-STATE.md");
    expect(output).not.toContain("当前工作区有未提交改动（P0-1");
    expect(output).not.toContain("Codem_1.18.27_x64-setup.exe");
  });
});
