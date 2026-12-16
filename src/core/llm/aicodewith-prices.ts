/**
 * AI Code With 模型参考价（USD / 1M tokens）。
 *
 * 来源：2026-12-16 抓取的 AI Code With 模型详情页「Cost calculator」中的
 * 「cheapest live channel」价格（https://aicodewith.ai/en/<model-id>）。
 * 该平台按渠道折扣计费且会调价，所以这里是**估算参考价**，不是最终账单；
 * 用户仍可在平台账单里看到实际扣费。若渠道价变化，更新本表即可（测试会检查口径，
 * 不会把「表里没有」当成免费）。
 *
 * 口径：
 * - input / output / cacheRead / cacheWrite 都是 USD / 1M tokens；
 * - cost-tracker 内部按每 1K 计价，因此这里除以 1000；
 * - Gemini 的 cacheWrite 为 0，Anthropic 的 cacheWrite 是写缓存单价。
 */
import type { ModelCost } from "./cost-tracker";

export const AICODEWITH_PRICES_AS_OF = "2026-12-16";

type PriceRow = {
  modelId: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
};

const PRICE_ROWS: PriceRow[] = [
  // Claude（AI Code With 当前对话模型）
  { modelId: "claude-haiku-4-5-20251001", inputPerM: 0.19, outputPerM: 0.95, cacheReadPerM: 0.019, cacheWritePerM: 0.2375 },
  { modelId: "claude-sonnet-4-6", inputPerM: 0.57, outputPerM: 2.85, cacheReadPerM: 0.057, cacheWritePerM: 0.7125 },
  { modelId: "claude-opus-4-6", inputPerM: 0.95, outputPerM: 4.75, cacheReadPerM: 0.095, cacheWritePerM: 1.19 },
  { modelId: "claude-opus-4-7", inputPerM: 0.95, outputPerM: 4.75, cacheReadPerM: 0.095, cacheWritePerM: 1.19 },
  { modelId: "claude-opus-4-8", inputPerM: 0.95, outputPerM: 4.75, cacheReadPerM: 0.095, cacheWritePerM: 1.19 },
  { modelId: "claude-fable-5", inputPerM: 3.9, outputPerM: 19.5, cacheReadPerM: 0.39, cacheWritePerM: 4.88 },
  { modelId: "claude-sonnet-5", inputPerM: 0.38, outputPerM: 1.9, cacheReadPerM: 0.038, cacheWritePerM: 0.475 },
  { modelId: "claude-opus-5", inputPerM: 0.95, outputPerM: 4.75, cacheReadPerM: 0.095, cacheWritePerM: 1.19 },
  { modelId: "claude-fable-5-1", inputPerM: 3.9, outputPerM: 19.5, cacheReadPerM: 0.0975, cacheWritePerM: 4.88 },
  { modelId: "claude-opus-5-5", inputPerM: 0.76, outputPerM: 3.8, cacheReadPerM: 0.038, cacheWritePerM: 0.95 },
  { modelId: "claude-sonnet-5-5", inputPerM: 0.38, outputPerM: 1.9, cacheReadPerM: 0.019, cacheWritePerM: 0.475 },
  { modelId: "claude-haiku-5-5", inputPerM: 0.019, outputPerM: 0.095, cacheReadPerM: 0.0019, cacheWritePerM: 0.0238 },
  { modelId: "claude-fable-5-2", inputPerM: 3.12, outputPerM: 15.6, cacheReadPerM: 0.078, cacheWritePerM: 3.9 },
  // Gemini
  { modelId: "gemini-3-flash-preview", inputPerM: 0.095, outputPerM: 0.57, cacheReadPerM: 0.0095, cacheWritePerM: 0 },
  { modelId: "gemini-3.8-flash", inputPerM: 0.1425, outputPerM: 0.7125, cacheReadPerM: 0.01425, cacheWritePerM: 0 },
  { modelId: "gemini-4-argon", inputPerM: 0.98, outputPerM: 4.9, cacheReadPerM: 0.049, cacheWritePerM: 0 },
  { modelId: "gemini-4-carbon", inputPerM: 0.38, outputPerM: 1.9, cacheReadPerM: 0.019, cacheWritePerM: 0 },
  { modelId: "gemini-4-hydrogen", inputPerM: 0.285, outputPerM: 1.43, cacheReadPerM: 0.0142, cacheWritePerM: 0 },
  { modelId: "gemini-4-neon", inputPerM: 0.57, outputPerM: 2.85, cacheReadPerM: 0.057, cacheWritePerM: 0 },
  // OpenAI
  { modelId: "gpt-5.6-sol", inputPerM: 0.5, outputPerM: 3.0, cacheReadPerM: 0.05, cacheWritePerM: 0.625 },
  { modelId: "gpt-5.6-terra", inputPerM: 0.2, outputPerM: 1.2, cacheReadPerM: 0.02, cacheWritePerM: 0.25 },
  { modelId: "gpt-6-astra", inputPerM: 1.0, outputPerM: 5.0, cacheReadPerM: 0.1, cacheWritePerM: 1.25 },
  { modelId: "gpt-6-sol", inputPerM: 0.2, outputPerM: 1.0, cacheReadPerM: 0.02, cacheWritePerM: 0.25 },
  { modelId: "gpt-6.1-sol", inputPerM: 0.2, outputPerM: 1.0, cacheReadPerM: 0.01, cacheWritePerM: 0.25 },
  { modelId: "gpt-6.1-terra", inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.005, cacheWritePerM: 0.125 },
  { modelId: "gpt-6.2-astra", inputPerM: 0.8, outputPerM: 4.0, cacheReadPerM: 0.04, cacheWritePerM: 1.0 },
  { modelId: "gpt-6.2-sol", inputPerM: 0.2, outputPerM: 1.0, cacheReadPerM: 0.01, cacheWritePerM: 0.25 },
  { modelId: "gpt-6.3-astra", inputPerM: 0.8, outputPerM: 4.0, cacheReadPerM: 0.04, cacheWritePerM: 1.0 },
  // Grok
  { modelId: "grok-4.5", inputPerM: 0.4, outputPerM: 1.2, cacheReadPerM: 0.06, cacheWritePerM: 0 },
  { modelId: "grok-4.6", inputPerM: 0.4, outputPerM: 1.2, cacheReadPerM: 0.1, cacheWritePerM: 0 },
  { modelId: "grok-4.7", inputPerM: 0.4, outputPerM: 1.2, cacheReadPerM: 0.1, cacheWritePerM: 0 },
  { modelId: "grok-4.7-build-fast", inputPerM: 0.8, outputPerM: 2.4, cacheReadPerM: 0.2, cacheWritePerM: 0 },
];

export const AICODEWITH_MODEL_COSTS: Record<string, ModelCost> = Object.fromEntries(
  PRICE_ROWS.map((row) => [
    row.modelId,
    {
      modelId: row.modelId,
      provider: "aicodewith",
      inputCostPer1k: row.inputPerM / 1000,
      outputCostPer1k: row.outputPerM / 1000,
      cacheCostPer1k: row.cacheReadPerM / 1000,
      cacheWriteCostPer1k: row.cacheWritePerM / 1000,
    } satisfies ModelCost,
  ]),
);
