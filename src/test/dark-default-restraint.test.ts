/**
 * 默认暗色皮肤的两处“粉色噪点”：
 * - 停止按钮（.cancel-btn）原来整块使用 --error（深色下是高饱和粉红）；
 * - 文档索引的“失败 N”胶囊原来用 --error-content 做描边和文字（深色下是浅粉）。
 *
 * 停止不是错误：按钮改为中性深色面 + 白色方块，悬停才出现危险边界；
 * 失败状态保留语义，但收成中性胶囊 + 红点，不再铺粉色描边。
 * 判据直接守默认皮肤（data-skin 缺失）的暗色覆盖，避免被后续样式重演。
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const CSS = fs.readFileSync(path.join(__dirname, "../styles.css"), "utf8");

function blockOf(source: string, selector: string): string {
  const start = source.indexOf(selector);
  if (start < 0) return "";
  const open = source.indexOf("{", start);
  const close = source.indexOf("}", open);
  if (open < 0 || close < 0) return "";
  return source.slice(open + 1, close);
}

describe("DARK-RESTRAINT：默认暗色皮肤的克制配色", () => {
  it("停止按钮不再整块使用 --error，改成中性深色面", () => {
    const stop = blockOf(
      CSS,
      ':root[data-theme="dark"]:not([data-skin]) .cancel-btn {',
    );
    expect(stop, "默认暗色必须显式覆盖停止键").not.toBe("");
    expect(stop).toContain("background: var(--bg-tertiary) !important;");
    expect(stop).toContain("color: var(--text-primary) !important;");
    expect(stop, "停止键底色不能再是状态红").not.toContain("var(--error)");

    const hover = blockOf(
      CSS,
      ':root[data-theme="dark"]:not([data-skin]) .cancel-btn:is(:hover, :focus-visible) {',
    );
    expect(hover).toContain("background: var(--bg-hover) !important;");
    expect(hover, "悬停只提示危险边界，仍不铺红/pink 实心底").not.toContain("background: var(--error");
    expect(hover).toContain("var(--error-border)");
  });

  it("文档索引的失败胶囊改成中性胶囊 + 红点，不再粉色描边/文字", () => {
    const chip = blockOf(
      CSS,
      ':root[data-theme="dark"]:not([data-skin]) .doc-index-chip.doc-index-bad {',
    );
    expect(chip).not.toBe("");
    expect(chip).toContain("color: var(--text-secondary);");
    expect(chip).toContain("background: var(--bg-secondary);");
    expect(chip).toContain("border-color: var(--border-primary);");
    expect(chip, "失败胶囊不再用粉色 error-content 画描边/文字").not.toContain("--error-content");

    const dot = blockOf(
      CSS,
      ':root[data-theme="dark"]:not([data-skin]) .doc-index-chip.doc-index-bad::before {',
    );
    expect(dot, "失败语义仍保留：小圆点为状态红").toContain("background: var(--error);");
    expect(dot).toContain("border-radius: var(--radius-full);");
  });
});
