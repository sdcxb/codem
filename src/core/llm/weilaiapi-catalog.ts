/**
 * Weilai API (weilaiapi.xyz) model metadata.
 *
 * Source: the official OpenCode provider snippet the user supplied on
 * 2026-12-31. It lists context/output limits for the models. The live
 * `/v1/models` endpoint is authoritative for what the user's key can call:
 * at the time of implementation it returned the nine models in
 * `WEILAIAPI_MODELS` (the eight GPT models below plus codex-auto-review),
 * while some older ids from the OpenCode snippet returned HTTP 404.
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

export const WEILAIAPI_MODEL_METADATA: ReadonlyMap<string, WeilaiApiModelMetadata> = new Map([
  ...WEILAIAPI_OFFICIAL_MODELS.map((m) => [m.id, m] as const),
  [CODEX_AUTO_REVIEW.id, CODEX_AUTO_REVIEW] as const,
]);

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
