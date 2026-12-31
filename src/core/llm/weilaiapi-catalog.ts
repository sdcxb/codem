/**
 * Weilai API (weilaiapi.xyz) model metadata.
 *
 * Source: the official OpenCode provider snippet the user supplied on
 * 2026-12-31. It lists context/output limits for the models. The live
 * `/v1/models` endpoint is authoritative for what the user's key can call:
 * The OpenAI group's key returned the nine models in `WEILAIAPI_MODELS`; a
 * domestic (DeepSeek) group key returned the five `deepseek-*` chat models
 * below. The key chooses the group, so /v1/models is the authoritative list
 * and `WEILAIAPI_MODELS` is only the fallback before a key is configured.
 *
 * No credential belongs in this file. Users enter their own API key in the
 * Codem settings provider card (stored through the normal sealed-secret path).
 */

import type { ModelConfig } from "./types";

export interface WeilaiApiModelMetadata {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  /** Level names from the official OpenCode `variants` block. */
  efforts?: string[];
}

const BASIC_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const EFFORTS_WITHOUT_MAX = ["low", "medium", "high", "xhigh"];
const EFFORTS_WITH_NONE = ["none", "low", "medium", "high", "xhigh", "max"];

/** All model metadata declared by the official OpenCode instructions. */
const WEILAIAPI_OFFICIAL_MODELS: WeilaiApiModelMetadata[] = [
  { id: "gpt-6", name: "GPT-6 (Astra)", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6-astra", name: "GPT-6 Astra", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-5.2", name: "GPT-5.2", contextWindow: 400000, maxOutputTokens: 128000, efforts: EFFORTS_WITHOUT_MAX },
  { id: "gpt-5.6", name: "GPT-5.6 (Sol)", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", contextWindow: 1050000, maxOutputTokens: 128000, efforts: EFFORTS_WITH_NONE },
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6-sol", name: "GPT-6 Sol", contextWindow: 1050000, maxOutputTokens: 128000, efforts: EFFORTS_WITH_NONE },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-6-luna", name: "GPT-6 Luna", contextWindow: 1050000, maxOutputTokens: 128000, efforts: EFFORTS_WITH_NONE },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", contextWindow: 1050000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "gpt-5.5", name: "GPT-5.5", contextWindow: 1050000, maxOutputTokens: 128000, efforts: EFFORTS_WITHOUT_MAX },
  { id: "gpt-5.4", name: "GPT-5.4", contextWindow: 1050000, maxOutputTokens: 128000, efforts: EFFORTS_WITHOUT_MAX },
  { id: "gpt-5.4-mini", name: "GPT-5.4 Mini", contextWindow: 400000, maxOutputTokens: 128000, efforts: EFFORTS_WITHOUT_MAX },
  { id: "gpt-5.3-codex-spark", name: "GPT-5.3 Codex Spark", contextWindow: 128000, maxOutputTokens: 32000, efforts: EFFORTS_WITHOUT_MAX },
  { id: "codex-mini-latest", name: "Codex Mini", contextWindow: 200000, maxOutputTokens: 100000, efforts: ["low", "medium", "high"] },
];

/** Extra model present in the live /v1/models reply but not in the OpenCode file. */
const CODEX_AUTO_REVIEW: WeilaiApiModelMetadata = {
  id: "codex-auto-review",
  name: "Codex Auto Review",
  contextWindow: 200000,
  maxOutputTokens: 128000,
};

const DOMESTIC_OPENAI_COMPATIBLE_MODELS: WeilaiApiModelMetadata[] = [
  { id: "deepseek-flash", name: "DeepSeek Flash", contextWindow: 1048576, maxOutputTokens: 384000 },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1048576, maxOutputTokens: 384000 },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1048576, maxOutputTokens: 384000 },
  { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash (1017)", contextWindow: 1048576, maxOutputTokens: 384000 },
  { id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash (1214)", contextWindow: 1048576, maxOutputTokens: 384000 },
];

/** Claude models from the Anthropic-key OpenCode instructions (same OpenAI-compatible endpoint). */
const ANTHROPIC_CLAUDE_MODELS: WeilaiApiModelMetadata[] = [
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "claude-mythos-5-2", name: "Claude Mythos 5.2", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 1000000, maxOutputTokens: 128000, efforts: BASIC_EFFORTS },
];

export const WEILAIAPI_MODEL_METADATA: ReadonlyMap<string, WeilaiApiModelMetadata> = new Map([
  ...WEILAIAPI_OFFICIAL_MODELS.map((m) => [m.id, m] as const),
  ...DOMESTIC_OPENAI_COMPATIBLE_MODELS.map((m) => [m.id, m] as const),
  ...ANTHROPIC_CLAUDE_MODELS.map((m) => [m.id, m] as const),
  [CODEX_AUTO_REVIEW.id, CODEX_AUTO_REVIEW] as const,
]);

/**
 * /v1/models exposes the chat models offered by the key's group. DeepSeek's
 * list also includes two tool pseudo-models (`deepseek-search` and
 * `deepseek-fetch`) that return 502 on /chat/completions; keep only chat models.
 */
export function isWeilaiApiChatModel(id: string): boolean {
  if (typeof id !== "string" || id.trim().length === 0) return false;
  if (/^deepseek-(search|fetch)$/i.test(id)) return false;
  return !/(?:^|[-_.])(?:search|fetch|embedding|embed|tts|whisper|audio|image|images|video|moderation|rerank)(?:[-_.]|$)/i.test(id);
}

/** Static, callable fallback catalog (the live /v1/models list as of implementation). */
export const WEILAIAPI_MODELS: ModelConfig[] = [
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-5.6-terra",
  "codex-auto-review",
].flatMap((id) => {
  const meta = WEILAIAPI_MODEL_METADATA.get(id);
  if (!meta) return [];
  return [{
    id: meta.id,
    name: meta.name,
    contextWindow: meta.contextWindow,
    maxOutputTokens: meta.maxOutputTokens,
    supportsTools: true,
    supportsStreaming: true,
    inputModalities: ["text"] as Array<"text" | "image">,
  }];
});

export const WEILAIAPI_DEFAULT_MODEL = "gpt-6.3-astra";

export function weilaiapiModelMetadata(id: string): WeilaiApiModelMetadata | undefined {
  return WEILAIAPI_MODEL_METADATA.get(id);
}
