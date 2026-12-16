/**
 * 输出上限的唯一口径。
 *
 * 默认**不发送任何 `max_tokens` / `maxOutputTokens`**，交由各模型自身的服务端上限决定；
 * 只有用户在设置里显式配置 `codem-settings.maxTokens`，或某个智能体/槽位显式设置上限时，
 * 才把该值发给 provider。模型目录里的 `maxOutputTokens` 仍可作为展示/能力元数据保留，
 * 但不再自动转化为请求参数（旧版 16k/8k 兜底会截断长回答并放大重试成本）。
 */

import { getSettingJSON } from "../storage/settings";

/** 设置键与 `LLMEngineConfig.maxTokens` 对应：留空 / 0 / 非法值 = 不限制 */
export const CODEM_SETTINGS_KEY = "codem-settings";

/**
 * 只接受正整数；空、0、负数、NaN、字符串小数等一律视为“未配置”。
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function normalizeMaxOutputTokens(value: unknown): number | undefined {
  const numberValue = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim().length > 0
      ? Number(value)
      : Number.NaN;
  return Number.isSafeInteger(numberValue) && numberValue > 0 ? numberValue : undefined;
}

/**
 * 读取用户全局输出上限（`codem-settings.maxTokens`）；未配置时返回 undefined。
 * 读取失败按“未配置”处理，不能因为配置存储异常给请求加上意外上限。
 * @returns {number | undefined}
 */
export function getConfiguredMaxOutputTokens(): number | undefined {
  try {
    const settings = getSettingJSON<{ maxTokens?: unknown } | null>(CODEM_SETTINGS_KEY, null);
    return normalizeMaxOutputTokens(settings?.maxTokens);
  } catch {
    return undefined;
  }
}

/**
 * provider 请求层的统一入口：显式上限优先，否则取用户全局设置，否则不限制。
 * 内部完成/TTS 等直接调用 provider 的路径也必须走这里，避免绕过设置。
 * @param {unknown} explicit 调用方/智能体/槽位显式给的上限
 * @returns {number | undefined}
 */
export function resolveRequestMaxTokens(explicit?: unknown): number | undefined {
  return normalizeMaxOutputTokens(explicit) ?? getConfiguredMaxOutputTokens();
}

export interface ResolvedOutputLimit {
  /** 要发给 API 的 max_tokens；undefined = 不发送（由 provider 自己的默认上限决定） */
  maxTokens: number | undefined;
  /** 这个值是怎么来的（只可能是用户/调用方明确配置，或未配置） */
  source: "explicit" | "unset";
}

/**
 * 解析智能体循环创建时的输出上限。只认显式配置；模型目录、族规则、兜底值都不再参与。
 * @param {{ explicit?: unknown }} opts
 * @returns {ResolvedOutputLimit}
 */
export function resolveMaxOutputTokens(opts: { explicit?: unknown }): ResolvedOutputLimit {
  const maxTokens = normalizeMaxOutputTokens(opts.explicit);
  return maxTokens === undefined
    ? { maxTokens: undefined, source: "unset" }
    : { maxTokens, source: "explicit" };
}
