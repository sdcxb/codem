/**
 * 从「当前设置 + 已登记的供应商」算出这次该用哪个模型 / 哪个供应商（纯计算）。
 *
 * 这是原有实现中与供应商无关的决策部分：显式 provider 优先、不可用就 fail-closed，
 * 只有 `auto` / 未设置时才按模型名做归属启发式。它曾和已移除的 Our Free Model 插件
 * 共用一个模块；插件删除后留在 LLM 层，行为保持不变。
 */
export interface ModelSelection {
  providerId: string;
  modelId: string;
  /** true = 这次选择不可用；调用方必须抛 `error`，不得继续发请求 */
  unavailable?: true;
  /** 给用户看的可执行原因（调用方直接作为 Error.message） */
  error?: string;
}

/**
 * @param model 设置里的模型 id
 * @param providers 已登记的供应商 id 列表
 * @param fallback 设置里没有模型、也没有显式 provider 时的兜底
 * @param explicitProvider 设置里显式记录的供应商 id
 * @param providerDefaults providerId → 该 provider 的默认模型 id
 */
export function resolveModelSelection(
  model: string | null | undefined,
  providers: readonly string[],
  fallback: { providerId: string; modelId: string },
  explicitProvider?: string | null,
  providerDefaults?: Readonly<Record<string, string | null | undefined>>,
): ModelSelection {
  const explicit = typeof explicitProvider === "string" ? explicitProvider.trim() : "";
  const explicitRequested = explicit.length > 0 && explicit.toLowerCase() !== "auto";

  const unavailable = (reason: "unregistered" | "no-default-model"): ModelSelection => ({
    providerId: explicit,
    modelId: typeof model === "string" ? model : "",
    unavailable: true,
    error:
      reason === "unregistered"
        ? `provider ${explicit} 未注册，请在设置里重选`
        : `provider ${explicit} 没有默认模型，请在设置里选择模型`,
  });

  /* 模型为空时也要先尊重显式 provider；没有该供应商的默认模型就报错。 */
  if (typeof model !== "string" || !model) {
    if (explicitRequested) {
      if (!providers.includes(explicit)) return unavailable("unregistered");
      const defaultModel = String(providerDefaults?.[explicit] ?? "");
      if (!defaultModel) return unavailable("no-default-model");
      return { providerId: explicit, modelId: defaultModel };
    }
    return fallback;
  }

  /* 显式 provider 优先；与已登记清单对不上就 fail-closed，绝不悄悄换一家发请求。 */
  if (explicitRequested) {
    if (providers.includes(explicit)) {
      return { providerId: explicit, modelId: model };
    }
    return unavailable("unregistered");
  }

  /* 未显式指定供应商时，才按「哪个已登记供应商认得这个模型」做归属启发式。 */
  const owned = providers.find((p) => model.startsWith(`${p}-`) || model.includes(p));
  return { providerId: owned ?? fallback.providerId, modelId: model };
}
