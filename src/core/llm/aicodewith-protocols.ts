/**
 * AI Code With 的三套协议适配（只服务 `AICodeWithProvider`）。
 *
 * 平台文档：Claude 走 Anthropic Messages，GPT / DeepSeek / GLM / Kimi 走 OpenAI
 * Chat Completions，Gemini 走 Google Gemini；三套 Base URL 不同，不能混用。
 * 本文件只做「Codem 的 LLMRequest/LLMResponse ↔ 各家 wire 格式」的转换，
 * 不碰 provider 注册与路由。
 */
import type {
  ContentBlock,
  LLMMessage,
  LLMRequest,
  LLMResponse,
  ModelConfig,
  StreamEvent,
  ToolDefinition,
  ToolCallResult,
  TokenUsage,
} from "./types";
import { parseProviderUsage, toTokenUsage } from "./usage-normalize";
import { resolveRequestMaxTokens } from "./model-output-limit";
import {
  anthropicSystemWithCache,
  isPromptCacheEnabled,
  placeAnthropicMessageBreakpoint,
} from "./prompt-cache";

export type AICodeWithProtocol = "openai" | "anthropic" | "gemini";

export interface AICodeWithModelInfo {
  protocol: AICodeWithProtocol;
  inputModalities: Array<"text" | "image">;
}

/**
 * 平台 `/v1/models` 没有协议/模态字段，按家族判定。
 * 图像/视频生成模型不是聊天模型，不进聊天选择器。
 */
export function classifyAICodeWithModel(modelId: string): AICodeWithModelInfo | null {
  const id = (modelId || "").trim().toLowerCase();
  if (!id) return null;
  if (id.startsWith("gpt-image-") || id.startsWith("nano-banana") || id.startsWith("seedance") ||
      id.startsWith("veo-") || id.startsWith("wan-") || id.startsWith("minimax-h3")) {
    return null;
  }
  if (id.startsWith("claude-")) return { protocol: "anthropic", inputModalities: ["text", "image"] };
  if (id.startsWith("gemini-")) return { protocol: "gemini", inputModalities: ["text", "image"] };
  if (id.startsWith("gpt-")) {
    return { protocol: "openai", inputModalities: ["text", "image"] };
  }
  if (id.startsWith("grok-")) return { protocol: "openai", inputModalities: ["text", "image"] };
  if (id.startsWith("deepseek-flash") || id.startsWith("deepseek-v4")) {
    return { protocol: "openai", inputModalities: ["text", "image"] };
  }
  if (id.startsWith("deepseek-")) return { protocol: "openai", inputModalities: ["text"] };
  if (id.startsWith("glm-") || id.startsWith("kimi-") || id.startsWith("minimax-") || id.startsWith("jev-")) {
    return { protocol: "openai", inputModalities: ["text"] };
  }
  return null;
}

export function isAICodeWithChatModel(modelId: string): boolean {
  return classifyAICodeWithModel(modelId) !== null;
}

export function decorateAICodeWithModel(model: ModelConfig): ModelConfig {
  const info = classifyAICodeWithModel(model.id);
  return info ? { ...model, inputModalities: info.inputModalities } : model;
}

/**
 * AI Code With 的 **原生 Anthropic 端点**在省略 `max_tokens` 时会默认按 8192 截断
 * （实测：返回 `stop_reason: max_tokens`、`output_tokens: 8192`）。
 * 这是协议行为，不是「用户配置的输出上限」；为了让默认设置下仍能拿到模型自身能力，
 * 对已知 Claude 发送模型允许的最大输出值。数值来自 2026-12-16 对
 * `/v1/messages` 的实际最大值探测（超限会返回明确的 maximum allowed 错误）。
 * 未知 Claude 在 provider 路由层改走 OpenAI 兼容端点，避免静默 8192 截断。
 */
const ANTHROPIC_NATIVE_MAX_OUTPUT: Record<string, number> = {
  "claude-haiku-4-5-20251001": 64_000,
  "claude-opus-4-6": 128_000,
  "claude-sonnet-4-6": 128_000,
  "claude-opus-4-7": 128_000,
  "claude-opus-4-8": 128_000,
  "claude-fable-5": 128_000,
  "claude-sonnet-5": 128_000,
  "claude-opus-5": 128_000,
  "claude-fable-5-1": 128_000,
  "claude-opus-5-5": 128_000,
  "claude-sonnet-5-5": 128_000,
  "claude-haiku-5-5": 128_000,
  "claude-fable-5-2": 128_000,
  // 仍可能留在内置静态目录里的旧模型
  "claude-sonnet-4-20250514": 64_000,
  "claude-opus-4-20250514": 32_000,
  "claude-3-5-sonnet-20241022": 8_192,
  "claude-3-5-haiku-20241022": 8_192,
  "claude-3-opus-20240229": 4_096,
};

export function anthropicNativeMaxOutputTokens(modelId: string): number | undefined {
  return ANTHROPIC_NATIVE_MAX_OUTPUT[String(modelId || "").trim().toLowerCase()];
}

// ---------------------------------------------------------------------------
// Anthropic Messages
// ---------------------------------------------------------------------------

function rootOf(baseUrl: string): string {
  return (baseUrl || "https://api.aicodewith.ai").replace(/\/+$/, "").replace(/\/v1$/, "");
}

function textOf(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function anthropicContent(blocks: ContentBlock[]): any[] {
  const out: any[] = [];
  for (const b of blocks) {
    if (b.type === "text") out.push({ type: "text", text: b.text });
    else if (b.type === "image") {
      out.push({ type: "image", source: { type: "base64", media_type: b.mediaType, data: b.data } });
    } else if (b.type === "tool_use") {
      out.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
    } else if (b.type === "tool_result") {
      out.push({ type: "tool_result", tool_use_id: b.toolCallId, content: b.content });
    }
  }
  return out;
}

/**
 * 把 Codem 的 `LLMMessage[]` 转成 Anthropic Messages 的 wire 形状。
 *
 * ## 为什么要返回 `anchor`
 *
 * 提示缓存断点 2 必须落在「**锚点消息的最后一个 content block**」上，而不是
 * 「所在 wire 消息的最后一块」：下面 `push` 会把连续同角色的消息**合并**，
 * 于是易变尾部（时间上下文等）经常和稳定前缀的最后一条 message 落在同一个
 * wire 消息里。只有在这里（还看得到原始 message 的 id 与 block 边界）才量得准
 * 那个 block 下标。见 `prompt-cache.ts` 文件头。
 */
function toAnthropicMessages(
  messages: LLMMessage[],
  anchorId?: string,
): {
  system: string;
  messages: any[];
  anchor: { messageIndex: number; blockIndex: number } | null;
} {
  const systemParts: string[] = [];
  const out: any[] = [];
  let anchor: { messageIndex: number; blockIndex: number } | null = null;
  /** 返回真正落到的 wire 下标；空内容返回 -1（没有东西可挂断点） */
  const push = (role: "user" | "assistant", content: any[]): number => {
    if (content.length === 0) return -1;
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content.push(...content);
      return out.length - 1;
    }
    out.push({ role, content });
    return out.length - 1;
  };
  for (const m of messages) {
    if (m.role === "system") {
      systemParts.push(textOf(m.content));
      continue;
    }
    let wireIndex = -1;
    if (m.role === "tool") {
      wireIndex = push("user", [{
        type: "tool_result",
        tool_use_id: m.toolCallId || m.name || "tool",
        content: textOf(m.content),
      }]);
    } else {
      /**
       * ★ 真机边界（2026-11）：历史 assistant 消息可能是**OpenAI 形状**的
       * `tool_calls`（`messagesToLLMMessages` 从消息表重建时用的就是它，
       * `Bot/子智能体` 的工具调用落库也走这条）。Anthropic Messages 要求
       * assistant 里必须是 `tool_use` block，否则下一条 `tool_result` 会变成
       * **孤立引用** —— 模型看不到自己调用过工具，会重复同一个调用。
       *
       * 这里把 `tool_calls` 一并转成 `tool_use`（与 content 里已有的 block 合并，
       * 不覆盖），保证 tool_result 的 `tool_use_id` 有对应来源。
       */
      const blocks: any[] = typeof m.content === "string"
        ? (m.content ? [{ type: "text" as const, text: m.content }] : [])
        : [...m.content];
      const legacyCalls = (m as unknown as { tool_calls?: unknown }).tool_calls;
      if (m.role === "assistant" && Array.isArray(legacyCalls) && legacyCalls.length > 0) {
        for (const raw of legacyCalls) {
          const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
          const fn = call.function ?? {};
          let input: unknown = {};
          if (typeof fn.arguments === "string") {
            try {
              input = JSON.parse(fn.arguments);
            } catch {
              input = {};
            }
          } else if (fn.arguments !== undefined) {
            input = fn.arguments;
          }
          blocks.push({
            type: "tool_use",
            id: String(call.id ?? ""),
            name: String(fn.name ?? ""),
            input,
          });
        }
      }
      wireIndex = push(m.role === "assistant" ? "assistant" : "user", anthropicContent(blocks));
    }
    /**
     * 锚点用「此刻」的最后一个 block 下标：后续消息若被合并进来，它们的 block
     * 排在它**之后**，所以这个下标依然精确指向锚点消息的最后一块。
     * 同一个 id 出现多次时取最后一次（与「稳定前缀到这一条为止」的语义一致）。
     */
    if (anchorId && m.id === anchorId && wireIndex >= 0) {
      const content = out[wireIndex]?.content;
      if (Array.isArray(content) && content.length > 0) {
        anchor = { messageIndex: wireIndex, blockIndex: content.length - 1 };
      }
    }
  }
  return { system: systemParts.join("\n\n"), messages: out, anchor };
}

function anthropicTools(tools: ToolDefinition[] | undefined): any[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
}

function mapAnthropicFinish(reason: string | null | undefined): LLMResponse["finishReason"] {
  if (reason === "end_turn" || reason === "stop_sequence") return "stop";
  if (reason === "tool_use") return "tool_use";
  if (reason === "max_tokens") return "length";
  return reason ? "error" : "stop";
}

interface SseFrame {
  event?: string;
  data: string;
}

async function* sseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (chunk: string): SseFrame => {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    return { event, data: data.join("\n") };
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let idx = buffer.indexOf("\n\n");
      while (idx >= 0) {
        const chunk = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 2);
        if (chunk) yield parse(chunk);
        idx = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) yield parse(buffer.trim());
  } finally {
    reader.releaseLock();
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const error = new Error(`API error ${response.status}: ${text.slice(0, 2000)}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return response;
}

export async function* streamAnthropic(
  config: { apiKey: string; baseUrl?: string },
  request: LLMRequest,
): AsyncGenerator<StreamEvent, void, unknown> {
  /**
   * ## 提示缓存断点（`cache_control`）—— 这里也是**唯一**的注入点
   *
   * 开关 `codem-context-config.promptCache`（默认开，显式 false ⇒ 一个都不发）
   * 只影响本函数。`AICodeWithProvider.complete()` 的非流式路径是把本条流
   * `aggregateStream` 起来的（见 `provider.ts`），所以两条路径共用同一份断点，
   * 不存在「流式带断点、非流式不带」的第二套实现。
   *
   * 两个断点：
   * 1. system（字符串 ⇒ block 数组并挂元数据）；
   * 2. 稳定前缀最后一条消息 —— 锚点由 `agentic-loop` 给
   *    （`request.promptCache.stablePrefixLastMessageId`），断点落在该消息的
   *    最后一个 content block 上；拿不到锚点时退化为「倒数第 2 条 wire 消息」，
   *    日志里如实标 `source=fallback`。
   *
   * 易变尾部（时间上下文 / 工作集索引 / 计划上下文 / 目标摘要）**不加断点**：
   * 它们每轮都变，加上等于每轮都 miss。只加元数据，消息文本/顺序/角色不变。
   */
  const cacheEnabled = isPromptCacheEnabled();
  const requestMaxTokens = resolveRequestMaxTokens(request.maxTokens)
    ?? anthropicNativeMaxOutputTokens(request.model);
  const { system, messages, anchor } = toAnthropicMessages(
    request.messages,
    request.promptCache?.stablePrefixLastMessageId,
  );
  /**
   * 拿不到锚点时的**降级**位置：倒数第 2 条 wire 消息的最后一个 block。
   * 为什么不用「最后一条」：最后一条通常就是易变尾部（时间上下文等），
   * 给它加断点等于每轮都 miss（还要为写缓存付钱）。消息不足两条 ⇒ 干脆不加。
   */
  const fallbackBreakpoint = (): { messageIndex: number; blockIndex: number } | null => {
    if (messages.length < 2) return null;
    const messageIndex = messages.length - 2;
    const content = messages[messageIndex]?.content;
    if (!Array.isArray(content) || content.length === 0) return null;
    return { messageIndex, blockIndex: content.length - 1 };
  };
  const body: any = {
    model: request.model,
    ...(requestMaxTokens !== undefined ? { max_tokens: requestMaxTokens } : {}),
    /* 关闭时保留旧的字符串形态（与改前逐字节一致）；打开时才变成 block 数组 */
    system: cacheEnabled ? anthropicSystemWithCache(system) : system || undefined,
    messages,
    tools: anthropicTools(request.tools),
    stream: true,
  };
  if (cacheEnabled) {
    const breakpoint = anchor ?? fallbackBreakpoint();
    const placed = placeAnthropicMessageBreakpoint(messages, breakpoint);
    /**
     * 真机取证的锚点日志（与 usage 那行 `[prompt-cache] hit=…` 同一前缀，便于 grep）：
     * 只写「断点落在哪、来源是锚点还是降级」，**不写任何消息正文**。
     */
    console.log(
      `[prompt-cache] 断点注入 system=${body.system ? 1 : 0} message=${placed ? 1 : 0} ` +
        `source=${anchor ? "anchor" : breakpoint ? "fallback" : "none"}`,
    );
  } else {
    console.log("[prompt-cache] 已关闭（codem-context-config.promptCache=false）：不发 cache_control");
  }
  const response = await postJson(
    `${rootOf(config.baseUrl || "")}/v1/messages`,
    {
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body,
    request.abortSignal,
  );
  if (!response.body) throw new Error("Anthropic 返回空响应体");

  let started = false;
  let outputTokens = 0;
  /**
   * 原始 usage 快照（Anthropic wire 形状）。
   *
   * 为什么不能只留 `input_tokens` / `output_tokens`：Anthropic 的缓存桶
   * （`cache_read_input_tokens` / `cache_creation_input_tokens`）是**独立字段**，
   * 旧实现只读 input/output ⇒ 真实回合里缓存命中被整段丢掉，UI 只能自报 0%。
   * 这里把 message_start / message_delta 的 usage 原样合并，最后统一交给
   * `parseProviderUsage` 归一化（与 OpenAI 兼容路径共用同一套口径）。
   */
  const rawUsage: Record<string, unknown> = {};
  const mergeUsage = (usage: unknown): void => {
    if (usage && typeof usage === "object") Object.assign(rawUsage, usage as Record<string, unknown>);
  };
  let finishReason: string | null = null;
  const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();

  for await (const frame of sseFrames(response.body)) {
    if (!frame.data || frame.data === "[DONE]") continue;
    let obj: any;
    try { obj = JSON.parse(frame.data); } catch { continue; }
    if (obj.type === "error") {
      yield { type: "error", error: String(obj.error?.message || "Anthropic 流错误") };
      return;
    }
    if (obj.type === "message_start") {
      if (!started) {
        started = true;
        yield { type: "start", id: obj.message?.id || `anthropic_${Date.now()}`, model: obj.message?.model || request.model };
      }
      mergeUsage(obj.message?.usage);
      continue;
    }
    if (obj.type === "content_block_start") {
      const block = obj.content_block || {};
      const index = Number(obj.index ?? 0);
      if (block.type === "tool_use") {
        const id = String(block.id || `tool_${index}`);
        blocks.set(index, { type: "tool_use", id, name: String(block.name || "tool"), json: "" });
        yield { type: "tool_use_start", id, name: String(block.name || "tool") };
      } else {
        blocks.set(index, { type: "text", json: "" });
      }
      continue;
    }
    if (obj.type === "content_block_delta") {
      const index = Number(obj.index ?? 0);
      const block = blocks.get(index);
      const delta = obj.delta || {};
      if (delta.type === "text_delta" && delta.text) {
        yield { type: "text_delta", text: String(delta.text) };
      } else if (delta.type === "input_json_delta" && block?.type === "tool_use") {
        block.json += String(delta.partial_json || "");
        yield { type: "tool_use_delta", id: block.id!, input: String(delta.partial_json || "") };
      }
      continue;
    }
    if (obj.type === "content_block_stop") {
      const index = Number(obj.index ?? 0);
      const block = blocks.get(index);
      if (block?.type === "tool_use" && block.id) {
        let input: Record<string, unknown> = {};
        let argsParseError: string | undefined;
        try { input = block.json ? JSON.parse(block.json) : {}; }
        catch (e) { argsParseError = e instanceof Error ? e.message : String(e); }
        yield {
          type: "tool_use_end",
          id: block.id,
          name: block.name,
          input,
          ...(argsParseError ? { argsParseError, rawLength: block.json.length } : {}),
        };
      }
      continue;
    }
    if (obj.type === "message_delta") {
      finishReason = obj.delta?.stop_reason ?? finishReason;
      outputTokens = Number(obj.usage?.output_tokens ?? outputTokens) || 0;
      mergeUsage(obj.usage);
      continue;
    }
    if (obj.type === "message_stop") {
      /**
       * 缓存桶走共享归一化（见 `rawUsage` 的说明）：Anthropic 在 message_start
       * 里给 `input_tokens` + 两个 cache 桶，在 message_delta 里给 `output_tokens`。
       * `completion_tokens` 显式以累计值覆盖，避免旧帧把新值顶掉。
       */
      const nu = parseProviderUsage({ ...rawUsage, completion_tokens: outputTokens });
      if (outputTokens || nu.promptTokens > 0 || nu.cacheReported === true) {
        yield { type: "usage", usage: toTokenUsage(nu) };
      }
      yield { type: "end", finishReason: mapAnthropicFinish(finishReason) };
      return;
    }
  }
  yield { type: "end", finishReason: mapAnthropicFinish(finishReason) };
}

// ---------------------------------------------------------------------------
// Google Gemini
// ---------------------------------------------------------------------------

function geminiParts(content: string | ContentBlock[]): any[] {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  const out: any[] = [];
  for (const b of content) {
    if (b.type === "text") out.push({ text: b.text });
    else if (b.type === "image") out.push({ inlineData: { mimeType: b.mediaType, data: b.data } });
    else if (b.type === "tool_use") out.push({ functionCall: { name: b.name, args: b.input } });
    else if (b.type === "tool_result") out.push({ functionResponse: { name: b.toolCallId || "tool", response: { result: b.content } } });
  }
  return out;
}

function toGeminiContents(messages: LLMMessage[]): { system: string; contents: any[] } {
  const systemParts: string[] = [];
  const contents: any[] = [];
  const push = (role: "user" | "model", parts: any[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  const toolNames = new Map<string, string>();
  for (const m of messages) {
    if (m.role === "system") { systemParts.push(textOf(m.content)); continue; }
    if (m.role === "tool") {
      const name = m.name || (m.toolCallId ? toolNames.get(m.toolCallId) : undefined) || "tool";
      push("user", [{ functionResponse: { name, response: { result: textOf(m.content) } } }]);
      continue;
    }
    if (typeof m.content !== "string") {
      for (const b of m.content) if (b.type === "tool_use") toolNames.set(b.id, b.name);
    }
    push(m.role === "assistant" ? "model" : "user", geminiParts(m.content));
  }
  return { system: systemParts.join("\n\n"), contents };
}

function geminiTools(tools: ToolDefinition[] | undefined): any[] | undefined {
  if (!tools?.length) return undefined;
  return [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
}

/** AI Code With 的 Gemini 4 网关实测忽略 `systemInstruction`（流式/非流式都一样）。 */
function isGemini4Model(modelId: string): boolean {
  return /^gemini-4(?:[.-]|$)/i.test(String(modelId || "").trim());
}

/**
 * 把系统指令内联到首条 user content 的开头。
 *
 * 不用 `system` role：Gemini 的 contents 只接受 user/model，且网关对 Gemini 4 的
 * systemInstruction 也不生效。前缀明确标出这是系统指令，避免模型把它当普通用户问题。
 */
function geminiContentsWithInlineSystem(contents: any[], system: string): any[] {
  const prefix = {
    text: `[System instructions for this conversation — follow them for every reply]\n${system}\n[/System instructions]`,
  };
  const userIndex = contents.findIndex((c) => c?.role === "user");
  if (userIndex < 0) {
    return [{ role: "user", parts: [prefix] }, ...contents];
  }
  return contents.map((content, index) =>
    index === userIndex
      ? { ...content, parts: [prefix, ...(Array.isArray(content.parts) ? content.parts : [])] }
      : content,
  );
}

function mapGeminiFinish(reason: string | undefined): LLMResponse["finishReason"] {
  if (reason === "STOP") return "stop";
  if (reason === "MAX_TOKENS") return "length";
  if (reason === "SAFETY" || reason === "RECITATION") return "content_filter";
  return reason ? "error" : "stop";
}

export async function* streamGemini(
  config: { apiKey: string; baseUrl?: string },
  request: LLMRequest,
): AsyncGenerator<StreamEvent, void, unknown> {
  const { system, contents } = toGeminiContents(request.messages);
  const requestMaxTokens = resolveRequestMaxTokens(request.maxTokens);
  const inlineSystem = Boolean(system) && isGemini4Model(request.model);
  const requestContents = inlineSystem ? geminiContentsWithInlineSystem(contents, system) : contents;
  const url = `${rootOf(config.baseUrl || "")}/gemini_cli/v1beta/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`;
  const response = await postJson(
    url,
    { Authorization: `Bearer ${config.apiKey}` },
    {
      contents: requestContents,
      systemInstruction: !inlineSystem && system ? { parts: [{ text: system }] } : undefined,
      tools: geminiTools(request.tools),
      generationConfig: {
        temperature: request.temperature ?? 0.7,
        ...(requestMaxTokens !== undefined ? { maxOutputTokens: requestMaxTokens } : {}),
      },
    },
    request.abortSignal,
  );
  if (!response.body) throw new Error("Gemini 返回空响应体");

  let started = false;
  let usage: TokenUsage | null = null;
  let finishReason: string | undefined;
  let toolSeq = 0;
  for await (const frame of sseFrames(response.body)) {
    if (!frame.data || frame.data === "[DONE]") continue;
    let obj: any;
    try { obj = JSON.parse(frame.data); } catch { continue; }
    if (obj.error) {
      yield { type: "error", error: String(obj.error.message || "Gemini 流错误") };
      return;
    }
    if (!started) {
      started = true;
      yield { type: "start", id: `gemini_${Date.now()}`, model: request.model };
    }
    const u = obj.usageMetadata;
    if (u) {
      usage = toTokenUsage(parseProviderUsage(u));
    }
    const candidate = obj.candidates?.[0];
    if (candidate?.finishReason) finishReason = String(candidate.finishReason);
    const parts = candidate?.content?.parts || [];
    for (const part of parts) {
      if (typeof part.text === "string" && part.text) {
        yield { type: "text_delta", text: part.text };
      } else if (part.functionCall) {
        const id = `gemini_tool_${++toolSeq}`;
        const name = String(part.functionCall.name || "tool");
        const args = part.functionCall.args ?? {};
        yield { type: "tool_use_start", id, name };
        yield { type: "tool_use_delta", id, input: JSON.stringify(args) };
        yield { type: "tool_use_end", id, name, input: args };
        finishReason = finishReason || "STOP";
      }
    }
  }
  if (usage) yield { type: "usage", usage };
  yield { type: "end", finishReason: mapGeminiFinish(finishReason) };
}

// ---------------------------------------------------------------------------
// Aggregate a stream into a non-stream response（compaction / plan 路径用）
// ---------------------------------------------------------------------------

export async function aggregateStream(stream: AsyncGenerator<StreamEvent, void, unknown>): Promise<LLMResponse> {
  let id = "";
  let model = "";
  let content = "";
  const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const toolCalls: ToolCallResult[] = [];
  let finishReason: LLMResponse["finishReason"] = "stop";
  for await (const event of stream) {
    if (event.type === "start") { id = event.id; model = event.model; }
    else if (event.type === "text_delta") content += event.text;
    else if (event.type === "tool_use_end") {
      toolCalls.push({ id: event.id, name: event.name || "tool", input: event.input || {}, status: "pending" });
    } else if (event.type === "usage") Object.assign(usage, event.usage);
    else if (event.type === "end") {
      const fr = event.finishReason;
      finishReason = fr === "tool_use" || fr === "length" || fr === "content_filter" ? fr : "stop";
    } else if (event.type === "error") throw new Error(event.error);
  }
  return {
    id: id || `acw_${Date.now()}`,
    content,
    ...(toolCalls.length ? { toolCalls } : {}),
    usage,
    finishReason,
    model,
  };
}
