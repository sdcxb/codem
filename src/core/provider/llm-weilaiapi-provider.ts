// @ts-nocheck
/**
 * @codem/llm-weilaiapi — Weilai API（weilaiapi.xyz）LLM Provider 插件。
 *
 * 一个用户自己的 API Key 调用 Weilai API 上可用的 GPT / Codex 模型；
 * 请求使用 OpenAI 兼容 Chat Completions。API Key 从 Codem 设置页的
 * 「模型与 API Key」卡片输入（走现有凭据封存路径），不在插件里内置。
 *
 * 静态目录只放实测可调用的模型；用户可在设置里「刷新模型列表」，
 * `/v1/models` 是当前账号可用模型的权威来源。官方 OpenCode 说明中的
 * 完整模型元数据在 `llm/weilaiapi-catalog.ts`，用于给线上目录补齐
 * 上下文上限、输出上限与名称。
 */
import type { Plugin } from '../cordis/src/index.ts'
import { OpenAICompatibleProvider } from '../llm/provider'
import { WEILAIAPI_MODELS, isWeilaiApiChatModel, weilaiapiModelMetadata } from '../llm/weilaiapi-catalog'
import { installWeilaiFetchShim } from '../llm/weilai-transport'

const WEILAIAPI_PROVIDER_ID = 'weilaiapi'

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
        inputModalities: ['text'] as Array<'text' | 'image'>,
      }
    })
    this.dynamicModels = decorated
    return decorated
  }
}

export const llmWeilaiapiProvider: Plugin = (ctx: any) => {
  const provider = new WeilaiApiProvider({
    id: WEILAIAPI_PROVIDER_ID,
    name: 'Weilai API',
    baseUrl: 'https://weilaiapi.xyz/v1',
    apiKey: '', // 由设置页输入，configureEngine 调用 setProviderConfig 注入
    models: WEILAIAPI_MODELS,
  })

  const llm = ctx.get('llm')
  const uninstallFetchShim = installWeilaiFetchShim()
  let disposeProvider: (() => void) | null = null
  if (llm && llm.registerProvider) {
    disposeProvider = llm.registerProvider(WEILAIAPI_PROVIDER_ID, provider)
  } else {
    ctx.provide('llmWeilaiapi', provider)
  }

  return () => {
    uninstallFetchShim()
    if (disposeProvider) disposeProvider()
  }
}
