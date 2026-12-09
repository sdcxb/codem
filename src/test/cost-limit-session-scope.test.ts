/**
 * 费用硬停必须按「当前会话」计算，不能拿「今日累计」当代理。
 *
 * 旧实现：`agentic-loop` 用 `getTodayCost()` 与 `perSession` 比较，
 * 导致今天任意一个旧会话花超 $5 后，新会话也会立刻被 `cost_limit` 终止
 * （错误文案却是“会话费用”）。
 *
 * 这里用源码结构判据钉住出口：只允许读 `getSessionCost(sessionId)`。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
  join(__dirname, "..", "..", "src", "core", "llm", "agentic-loop.ts"),
  "utf8",
);

describe("cost limit scope", () => {
  it("COST-SCOPE-1: 费用硬停读取当前会话费用，不读取今日累计", () => {
    expect(SRC).toContain("getSessionCost(sessionId)");
    expect(SRC).not.toContain("getTodayCost()");
  });
});
