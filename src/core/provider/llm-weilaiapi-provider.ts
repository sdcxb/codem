// @ts-nocheck
/**
 * @codem/llm-weilaiapi — Weilai API（weilaiapi.xyz）LLM Provider 插件。
 *
 * Weilai 的 Key 按服务商分组且互不通用；本插件为 OpenAI / Anthropic /
 * DeepSeek / Kimi / 智谱 GLM / MiniMax 各注册一个 provider，每组从
 * Codem 设置页对应卡片读取自己的 Key（走现有凭据封存路径），不在插件里内置。
 * 每个分组都走网关的 OpenAI 兼容 Chat Completions（实测 Anthropic 组也接受）。
 *
 * 静态目录只放实测可调用的模型；用户可在设置里「刷新模型列表」，
 * `/v1/models` 是当前账号可用模型的权威来源。官方 OpenCode 说明中的
 * 完整模型元数据在 `llm/weilaiapi-catalog.ts`，用于给线上目录补齐
 * 上下文上限、输出上限与名称。
 */
import type { Plugin } from '../cordis/src/index.ts'
import { OpenAICompatibleProvider } from '../llm/provider'
import { WEILAIAPI_CHANNELS, isWeilaiApiChatModel, weilaiapiInputModalities, weilaiapiModelMetadata } from '../llm/weilaiapi-catalog'
import { installWeilaiFetchShim } from '../llm/weilai-transport'

/**
 * OpenAI-compatible provider with one extra pass: live /models replies lack
 * context/output metadata, so known ids get the official OpenCode limits.
 */
export class WeilaiApiProvider extends OpenAICompatibleProvider {
  override async listModels(): Promise<import('../llm/types').ModelConfig[]> {
    // After refresh /v1/models is authoritative for this provider (don't keep
    // advertising bundled models that this key's account no longer offers).
    if (this.dynamicModels && this.dynamicModels.length > 0) return this.dynamicModels
    return this.config.models
  }

  override async fetchModelsFromServer(): Promise<import('../llm/types').ModelConfig[]> {
    const models = (await super.fetchModelsFromServer()).filter((model) => isWeilaiApiChatModel(model.id))
    const decorated = models.map((model) => {
      const meta = weilaiapiModelMetadata(model.id)
      if (!meta) return model
      return {
        ...model,
        name: meta.name,
        contextWindow: meta.contextWindow,
        maxOutputTokens: meta.maxOutputTokens,
        supportsTools: model.supportsTools ?? true,
        supportsStreaming: model.supportsStreaming ?? true,
        ...(weilaiapiInputModalities(model.id) ? { inputModalities: weilaiapiInputModalities(model.id) } : {}),
      }
    })
    this.dynamicModels = decorated
    return decorated
  }
}

export const llmWeilaiapiProvider: Plugin = (ctx: any) => {
  const providers = WEILAIAPI_CHANNELS.map((channel) => ({
    id: channel.id,
    provider: new WeilaiApiProvider({
      id: channel.id,
      name: channel.label,
      baseUrl: 'https://weilaiapi.xyz/v1',
      apiKey: '', // 由设置页对应分组的卡片输入，configureEngine 调用 setProviderConfig 注入
      models: channel.models,
    }),
  }))

  const llm = ctx.get('llm')
  const uninstallFetchShim = installWeilaiFetchShim()
  const disposers: Array<(() => void) | undefined> = []
  if (llm && llm.registerProvider) {
    for (const entry of providers) {
      disposers.push(llm.registerProvider(entry.id, entry.provider))
    }
  } else {
    ctx.provide('llmWeilaiapi', providers[0]?.provider)
  }

  return () => {
    uninstallFetchShim()
    for (const dispose of disposers) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
