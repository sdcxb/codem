/**
 * AI Code With 参考价与更细预算判据。
 *
 * 两个问题一起守：
 *  1. AI Code With 模型不能因为「通用 MODEL_COSTS 里没有」被记成费用未知；
 *     同时缓存写 token（Anthropic cache_creation）必须单独计价，不能被当成免费。
 *  2. 预算控制从只有会话级扩大到 会话 / 每日 / 总额 / 单模型每日 / 供应商每日；
 *     全部在 CostTracker 里算，AgenticLoop 每轮请求前统一检查。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort } from "./fake-storage-port";
import { CostTracker } from "../core/llm/cost-tracker";

beforeEach(() => {
  setStoragePort(createFakeStoragePort());
});
afterEach(() => {
  setStoragePort(null);
});

describe("AI Code With 价格表与缓存写计价", () => {
  it("AICW-1: 已知模型按 provider 使用渠道参考价，不再 costUnknown", () => {
    const t = new CostTracker({ persist: false });
    const usage = { promptTokens: 1000, completionTokens: 1000 };
    const cost = t.calculateCost("gemini-4-carbon", usage, "aicodewith");
    // $0.38/1M input + $1.90/1M output ≈ 各 1000 token
    expect(cost).toBeCloseTo(0.00038 + 0.0019, 12);
    expect(t.isCostKnown("gemini-4-carbon", "aicodewith")).toBe(true);
    expect(t.isCostKnown("gemini-4-carbon", "other-provider"), "通用表里没有这个模型").toBe(false);

    const rec = t.recordUsage({
      sessionId: "s-aicw",
      model: "gemini-4-carbon",
      provider: "aicodewith",
      usage: usage as never,
      duration: 1,
      toolCalls: 0,
    });
    expect(rec.cost).toBeGreaterThan(0);
    expect((rec as any).costUnknown).toBeUndefined();
  });

  it("AICW-2: cacheWrite 单独按写缓存价计入成本（不再免费）", () => {
    const t = new CostTracker({ persist: false });
    const cost = t.calculateCost(
      "claude-opus-5-5",
      {
        promptTokens: 1000, // 未命中输入
        completionTokens: 0,
        cacheWriteTokens: 1000,
      } as never,
      "aicodewith",
    );
    // Opus 5.5 参考价：$0.76/1M input、$0.95/1M cache write
    expect(cost).toBeCloseTo(0.00076 + 0.00095, 12);
  });

  it("AICW-3: reasoningTokens 会进入 record/total，但 completionTokens 不重复相加", () => {
    const t = new CostTracker({ persist: false });
    const rec = t.recordUsage({
      sessionId: "s-reason",
      model: "gemini-4-carbon",
      provider: "aicodewith",
      usage: {
        promptTokens: 1000,
        completionTokens: 1103,
        totalTokens: 2103,
        reasoningTokens: 49,
      } as never,
      duration: 1,
      toolCalls: 0,
    });
    expect(rec.outputTokens).toBe(1103);
    expect(rec.reasoningTokens).toBe(49);
    expect(t.getStats().totalReasoningTokens).toBe(49);
    expect(t.getSessionCost("s-reason")?.totalReasoningTokens).toBe(49);
  });
});

describe("更细预算：单模型 / 供应商每日限额", () => {
  function seedUsage(t: CostTracker, sessionId: string, model = "gemini-4-carbon", provider = "aicodewith") {
    // 1000 输入 + 1000 输出 ≈ $0.00228；便于用小额限额触发判定
    t.recordUsage({
      sessionId,
      model,
      provider,
      usage: { promptTokens: 1000, completionTokens: 1000 } as never,
      duration: 1,
      toolCalls: 0,
    });
  }

  it("BUDGET-1: 今日模型/供应商累计可读，且按模型/供应商每日限额触发", () => {
    const t = new CostTracker({ persist: false });
    seedUsage(t, "s-budget");
    expect(t.getTodayCostByModel("gemini-4-carbon")).toBeGreaterThan(0);
    expect(t.getTodayCostByProvider("aicodewith")).toBeGreaterThan(0);
    expect(t.getTodayCostByModel("other-model")).toBe(0);

    t.setLimits({ perModelDaily: { "gemini-4-carbon": 0.001 } });
    expect(t.getBudgetExceeded("s-budget", "gemini-4-carbon", "aicodewith")?.scope).toBe("perModelDaily");

    t.setLimits({ perModelDaily: {}, perProviderDaily: { aicodewith: 0.001 } });
    expect(t.getBudgetExceeded("s-budget", "gemini-4-carbon", "aicodewith")?.scope).toBe("perProviderDaily");
  });

  it("BUDGET-2: 会话 / 每日 / 总额限额都能被统一判定；清空为 null = 不限", () => {
    const t = new CostTracker({ persist: false });
    seedUsage(t, "s-budget-2");
    const cost = t.getSessionCost("s-budget-2")!.totalCost;

    t.setLimits({
      perSession: cost - 0.0001,
      perDay: null,
      total: null,
      perModelDaily: {},
      perProviderDaily: {},
    });
    expect(t.getBudgetExceeded("s-budget-2", "gemini-4-carbon", "aicodewith")?.scope).toBe("perSession");

    t.setLimits({ perSession: null, perDay: cost - 0.0001, total: null });
    expect(t.getBudgetExceeded("s-budget-2", "gemini-4-carbon", "aicodewith")?.scope).toBe("perDay");

    t.setLimits({ perSession: null, perDay: null, total: cost - 0.0001 });
    expect(t.getBudgetExceeded("s-budget-2", "gemini-4-carbon", "aicodewith")?.scope).toBe("total");

    t.setLimits({ perSession: null, perDay: null, total: null });
    expect(t.getBudgetExceeded("s-budget-2", "gemini-4-carbon", "aicodewith")).toBeNull();
  });

  it("BUDGET-3: 更细限额能跨实例读回，且 AgenticLoop 每轮请求前统一调用预算判定", () => {
    const t = new CostTracker({ persist: false });
    t.setLimits({ perModelDaily: { "gemini-4-carbon": 2.5 }, perProviderDaily: { aicodewith: 10 } });
    const reloaded = new CostTracker({ persist: false });
    expect(reloaded.getLimits().perModelDaily?.["gemini-4-carbon"]).toBe(2.5);
    expect(reloaded.getLimits().perProviderDaily?.aicodewith).toBe(10);

    const loopSource = readFileSync(
      join(__dirname, "..", "..", "src", "core", "llm", "agentic-loop.ts"),
      "utf8",
    );
    expect(loopSource, "预算判定必须统一走 CostTracker.getBudgetExceeded").toContain(
      "getBudgetExceeded(sessionId, budgetModel, budgetProvider)",
    );
  });
});
