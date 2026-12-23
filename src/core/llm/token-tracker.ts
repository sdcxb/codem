/**
 * TokenTracker — 令牌计量精度提升
 *
 * 设计对标 DSH 的 token accounting 机制。
 *
 * 问题：当前 `estimateContextPressure` 用粗略启发式（CJK 0.8, 其他 0.25）
 * 估算上下文压力，且不区分工具定义开销。累积 usage 只做简单加法，
 * 不跟踪每轮的 prompt/completion 分解。
 *
 * 改进：
 * 1. 更精确的 token 估算：区分 CJK/Latin/数字/符号，考虑 JSON 结构开销
 * 2. 工具定义开销按实际 schema 大小估算（而非固定 100 tokens/tool）
 * 3. 每轮 usage 累积 + 压力计算使用实际 usage（当可用时）
 * 4. 缓存命中率跟踪（prefix cache hit detection）
 */

import type { TokenUsage } from "./types";

// ========== Token Estimation ==========

/**
 * 更精确的 token 估算器。
 *
 * 分词规则（基于 BPE 分词器的经验值）：
 * - CJK 字符：~0.6 tokens/char（比之前 0.8 更准 — BPE 经常将 CJK 合并）
 * - Latin/ASCII：~0.25 tokens/char
 * - 数字串：~0.33 tokens/char（数字经常被分成 2-3 位 token）
 * - 空白/标点：~0.5 tokens/char
 * - JSON 结构开销：{} [], : " 等约 0.5 tokens/char
 */
/** ASCII 标点查表（旧实现每字符两次正则，是长工具输出估算慢的主因）。 */
const PUNCT_ASCII = (() => {
  const table = new Uint8Array(128);
  for (const ch of "{}[],:\"'<>/\\(){}.;,!?@#$%^&*+=|~`") {
    const code = ch.charCodeAt(0);
    if (code < 128) table[code] = 1;
  }
  return table;
})();

export function estimateTokens(text: string): number {
  if (!text || text.length === 0) return 0;

  /**
   * 单条 7 MB 工具输出会走几十万/几百万次逐字符分类；旧实现每个字符还跑两次正则，
   * 真机一次水位/压缩估算就能占住主线程 ~585ms（水位每 3 秒还会再算一次）。
   *
   * 两个改动：
   * 1. 小于 128 KB：逐 charCodeAt 分类，标点用 128 项查表，不再每字符跑正则；
   * 2. 大于 128 KB：等距抽样 64K 字符后按比例放大。对上下文压力这种**估算**足够，
   *    但把 O(7M) 的逐字符扫描压到 O(64K)。
   */
  const SAMPLE_THRESHOLD = 64 * 1024;
  const SAMPLE_TARGET = 16 * 1024;
  const sampled = text.length > SAMPLE_THRESHOLD;
  const step = sampled ? Math.max(1, Math.floor(text.length / SAMPLE_TARGET)) : 1;

  let cjkChars = 0;
  let digitChars = 0;
  let whitespaceChars = 0;
  let punctChars = 0;
  let otherChars = 0;
  let counted = 0;

  for (let i = 0; i < text.length; i += step) {
    const code = text.charCodeAt(i);
    counted++;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkChars++;
    } else if (code >= 48 && code <= 57) {
      digitChars++;
    } else if (
      code === 32 || code === 9 || code === 10 || code === 13 ||
      code === 11 || code === 12 || code === 0xa0 || code === 0x3000
    ) {
      whitespaceChars++;
    } else if (code < 128 && PUNCT_ASCII[code]) {
      punctChars++;
    } else {
      otherChars++;
    }
  }

  const weighted =
    cjkChars * 0.6 +
    digitChars * 0.33 +
    whitespaceChars * 0.25 +
    punctChars * 0.5 +
    otherChars * 0.25;

  return sampled && counted > 0 ? (weighted * text.length) / counted : weighted;
}

/**
 * 估算工具定义的 token 开销。
 * 不是固定 100 tokens/tool，而是按 JSON schema 大小估算。
 */
/**
 * **单条消息的 token 估算（带记忆化 ✓，第 183 波 ✓）** —— 目标②的修复点 ✓。
 *
 * 键 = `id + 内容长度` ✓（见 `estimateMessagesTokens` 里的长注释 ✓：长度变了就重算 ✓）。
 * 有界：超过 `MESSAGE_TOKEN_CACHE_MAX` 条就整表清空 ✓（这里只是**估算** ✓，
 * 清了只是重算一遍 ✓，不会算错 ✓ —— 比做 LRU 简单且不引入"悄悄错"的风险 ✓）。
 *
 * 导出的统计只为判据服务 ✓（`__messageTokenCacheStats` ✓）：判据**不靠计时** ✗
 * （计时在 CI 上抖 ✓），而是断言"第二遍**不再重复计算**" ✓ —— 确定性的 ✓、变异可证 ✓。
 */
const MESSAGE_TOKEN_CACHE_MAX = 4096;
const messageTokenCache = new Map<string, number>();
let messageTokenCacheHits = 0;
let messageTokenCacheMisses = 0;

/** 仅判据使用 ✓：读缓存计数（并清零 ✓）。 */
export function __messageTokenCacheStats(): { hits: number; misses: number; size: number } {
  const out = { hits: messageTokenCacheHits, misses: messageTokenCacheMisses, size: messageTokenCache.size };
  messageTokenCacheHits = 0;
  messageTokenCacheMisses = 0;
  return out;
}

/** 仅判据使用 ✓：清空缓存（避免用例之间互相影响 ✓）。 */
export function __resetMessageTokenCache(): void {
  messageTokenCache.clear();
  messageTokenCacheHits = 0;
  messageTokenCacheMisses = 0;
}

function messageTokens(m: { id?: string; content?: unknown }): number {
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content || "");
  const key = `${String(m.id ?? "?")}#${content.length}`;
  const hit = messageTokenCache.get(key);
  if (hit !== undefined) {
    messageTokenCacheHits++;
    return hit;
  }
  messageTokenCacheMisses++;
  const value = estimateTokens(content);
  if (messageTokenCache.size >= MESSAGE_TOKEN_CACHE_MAX) messageTokenCache.clear();
  messageTokenCache.set(key, value);
  return value;
}

export function estimateToolDefinitionTokens(tools: unknown[]): number {
  if (!tools || tools.length === 0) return 0;
  let totalChars = 0;
  for (const tool of tools) {
    // JSON schema 大小是 token 开销的主要来源
    const jsonStr = JSON.stringify(tool);
    totalChars += jsonStr.length;
  }
  // 工具定义的 JSON 结构密集，用 0.35 tokens/char
  return Math.ceil(totalChars * 0.35);
}

// ========== Per-Turn Token Tracking ==========

export interface TurnTokenUsage {
  /** 本轮 prompt tokens（实际 usage 或估算） */
  promptTokens: number;
  /** 本轮 completion tokens */
  completionTokens: number;
  /** 本轮总 tokens */
  totalTokens: number;
  /** 是否为实际 usage（true）还是估算（false） */
  isActual: boolean;
  /** 本轮工具定义开销（估算） */
  toolDefTokens: number;
  /**
   * 缓存命中（prefix cache hit）token —— **只承载 provider 实际上报的值**。
   *
   * 为什么是可选：对标 DSH `token-meter/turn-usage` 的口径，
   * 「provider 没上报」与「provider 上报了 0」是两件不同的事实。
   * 旧实现把前者猜成 `floor(promptTokens * 0.3)`（同一 header 指纹时）
   * 或 `0`（否则）—— 那是**编造的数字**，会让命中率与成本看起来比实际好，
   * 而且永远无法从数据里看出"这个 provider 根本不报缓存"。
   * 现在 provider 没报就是 `undefined`，消费方自行决定"未知"怎么显示
   * （例如 `StatsLine` 的 `cacheReported` 判据）。
   */
  cacheHitTokens?: number;
  /**
   * 本轮「读缓存」token（`cacheReadTokens` 的会话级口径）。
   * 缺失时按 0 记 —— 但必须同时看 `cacheReported`，否则「未上报」会被读成「确定 0」。
   */
  cacheReadTokens: number;
  /** 本轮「写缓存」token（Anthropic `cache_creation_input_tokens`；OpenAI 没有 ⇒ 0） */
  cacheWriteTokens: number;
  /** 本轮 provider 是否上报过缓存字段（false ⇒ 上面的 0 是「未知」而不是「确定未命中」） */
  cacheReported: boolean;
}

/**
 * 会话级 token 跟踪器。
 * 累积每轮 usage，提供上下文压力计算。
 */
export class TokenTracker {
  /** 累积 usage（缓存桶按「缺失=0 + cacheReported=false」的聚合口径累计） */
  private cumulative: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheReported: false,
  };

  /** 每轮 usage 历史（最近 N 轮） */
  private history: TurnTokenUsage[] = [];
  private maxHistory = 20;

  /** 模型上下文窗口大小 */
  private contextWindow: number;
  /**
   * 每会话的模型窗口。
   *
   * 全局 `contextWindow` 会被别的会话/子代理的 loop 覆盖；水位与上下文面板
   * 读它就会把 1M 模型显示成上一个会话的 128k，进而出现「已经 140%，但这次
   * 请求清单只有 10%」的自相矛盾。写侧在创建 loop / 运行 loop 时按 sessionId
   * 记住真实窗口；读侧优先取该会话自己的值，拿不到才回退全局。
   */
  private sessionContextWindows = new Map<string, number>();

  constructor(contextWindow: number = 128000) {
    this.contextWindow = contextWindow;
  }

  /**
   * 记录一轮 LLM usage。
   *
   * @param usage LLM 返回的实际 usage
   * @param toolDefTokens 工具定义开销估算
   * @param headerFingerprint 请求 header 指纹（历史上用于缓存命中的**猜测**，现已不再猜）
   */
  recordActualUsage(
    usage: TokenUsage,
    toolDefTokens: number,
    _headerFingerprint: string,
  ): TurnTokenUsage {
    /**
     * 缓存命中：**只用 provider 上报的真实值**（DeepSeek 的
     * `prompt_cache_hit_tokens` / OpenAI 的 `cache_read_input_tokens`，
     * 经 `usage-normalize.ts` 归一化）。
     *
     * 这里原来有一段"回退指纹估算"：`cacheHitTokens === undefined &&
     * lastHeaderFingerprint === headerFingerprint` 时把命中量**猜成
     * `promptTokens * 0.3`**，否则填 `0`。那是一个凭空的数字 ——
     * 既让"未上报"与"上报 0"再无法区分（`ollama-provider` 这类完全不报
     * 缓存字段的 provider 会被显示成有 30% 命中），也让按缓存价计的成本
     * 系统性偏低。DSH 的规则相反：缺报就是缺报，绝不猜
     * （`.deepseek-harness-ref/packages/llm/token-meter/src/turn-usage.ts`
     * 只在每一次尝试都报了该 bucket 时才给出合计）。
     */
    const cacheHitTokens = usage.cacheHitTokens;

    /**
     * 缓存读 / 写与「是否上报」三个字段：**读优先新字段**（`cacheReadTokens`），
     * 旧名 `cacheHitTokens` 兜底；缺报时数值记 0，但 `cacheReported=false`。
     * 这样「会话累计」既有稳定数字（0），又不会把「未知」伪装成「确定未命中」。
     *
     * ⚠️ 上报与否**优先信显式布尔**：聚合形状（如 `LoopState.totalUsage`）永远带
     * `cacheReadTokens: 0`，按「键存在」判会把「未上报」读成「已上报」。
     */
    const cacheReported =
      typeof usage.cacheReported === "boolean"
        ? usage.cacheReported
        : usage.cacheReadTokens !== undefined ||
          usage.cacheHitTokens !== undefined ||
          usage.cacheWriteTokens !== undefined;
    const cacheReadTokens = cacheReported ? (usage.cacheReadTokens ?? usage.cacheHitTokens ?? 0) : 0;
    const cacheWriteTokens = cacheReported ? (usage.cacheWriteTokens ?? 0) : 0;

    const turn: TurnTokenUsage = {
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      isActual: true,
      toolDefTokens,
      cacheHitTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheReported,
    };

    this.history.push(turn);
    if (this.history.length > this.maxHistory) this.history.shift();

    // 累积
    this.cumulative.promptTokens += usage.promptTokens;
    this.cumulative.completionTokens += usage.completionTokens;
    this.cumulative.totalTokens =
      this.cumulative.promptTokens + this.cumulative.completionTokens;
    // 缓存桶：数值缺报按 0 累计；`cacheReported` 一旦为 true 就保持（会话里报过一次即可显示）
    this.cumulative.cacheReadTokens = (this.cumulative.cacheReadTokens ?? 0) + cacheReadTokens;
    this.cumulative.cacheWriteTokens = (this.cumulative.cacheWriteTokens ?? 0) + cacheWriteTokens;
    this.cumulative.cacheHitTokens = (this.cumulative.cacheHitTokens ?? 0) + cacheReadTokens;
    if (cacheReported) this.cumulative.cacheReported = true;

    if (usage.cost) {
      this.cumulative.cost = (this.cumulative.cost || 0) + usage.cost;
    }

    return turn;
  }

  /**
   * 最近一次 `estimatePressure()` 走的是哪条路（CMP-P-1 的读数）。
   *
   * - `actual`：有真实 promptTokens 作基准 ⇒ system + tools **已含在基准里**，不再加一次；
   * - `estimate`：纯估算 ⇒ 本轮必须显式把 system 与 tools 加进去。
   */
  private lastPressureMode: "actual" | "estimate" = "estimate";

  /**
   * 估算当前消息列表的上下文压力（0-1）。
   *
   * 当有实际 usage 时，使用最近一轮的 promptTokens 作为基准；
   * 否则用 estimateTokens 估算。
   *
   * ## CMP-P-1：**纯估算路径必须计入 system 提示词**
   *
   * 被守的缺陷（24 §P0-5）：首轮（还没有任何真实 usage）时压力只算了消息 + 工具定义，
   * **系统提示词一个字都没算** —— 而系统提示词往往是数万字符（工具表 + 技能目录 + 记忆索引）。
   * 后果是首轮压力系统性偏低 ⇒ 第一次压缩偏晚 ⇒ 溢出后才发现。
   *
   * 为什么只在纯估算路径加：真实基准（`promptTokens`）是 provider 量的**整份请求**，
   * 已经包含系统提示与工具定义；在那条路上再加一次就是双算（CW-06 钉的就是它）。
   *
   * @param messages 消息列表
   * @param tools 工具定义列表（**本轮真实发送集合**；拿不到时调用方必须显式传空数组并留痕）
   * @param systemPrompt 系统提示词正文（纯估算路径计入；actual 路径忽略）
   * @returns 0-1 的压力值
   */
  estimatePressure(messages: any[], tools: unknown[], systemPrompt: string = ""): number {
    // 如果有最近的实际 usage，用它作为基准 + 新增消息估算
    const lastActual = [...this.history].reverse().find((h) => h.isActual);

    let estimatedTokens: number;
    if (lastActual) {
      this.lastPressureMode = "actual";
      // 基准 = 上次实际 promptTokens（已含系统提示 + 工具定义），
      // estimateMessagesTokens 在此基础上叠加当前消息的有符号估算差值；
      // 不再重复加 toolDefTokens / systemPrompt（避免双算）。
      estimatedTokens = this.estimateMessagesTokens(
        messages,
        lastActual.promptTokens,
      );
    } else {
      this.lastPressureMode = "estimate";
      // 无实际 usage — 纯估算（消息 + 工具定义 + 系统提示词）
      estimatedTokens = this.estimateMessagesTokens(messages, 0) +
        estimateToolDefinitionTokens(tools) +
        estimateTokens(systemPrompt);
    }

    return Math.min(1, estimatedTokens / this.contextWindow);
  }

  /** 最近一次压力估算的模式（`actual` = 用真实 promptTokens 作基准；`estimate` = 纯估算）。 */
  getLastPressureMode(): "actual" | "estimate" {
    return this.lastPressureMode;
  }

  /**
   * 估算消息列表的 token 数。
   * 如果有基准（上次实际 promptTokens），用基准作为下限，
   * 再叠加当前消息的实际估算——避免忽略消息增长，也防止低估。
   */
  private estimateMessagesTokens(messages: any[], baseline: number): number {
    /**
     * ## 第 183 波：**按消息记忆化** ✗→✓（目标②的实锤修复 ✓）
     *
     * 为什么它值得改 ✗：真机分段计时（1.16.275 ✓）显示每轮 `prep=`（`buildMessages` 返回
     * → 发请求 ✓）稳定在 **1.5–2.4s** ✗，而这条链正是 `prep` 窗口里的头号嫌疑 ✓：
     *
     * ```
     * estimateContextPressure(apiMessages)            // 每轮一次
     *   ⇒ tracker.estimatePressure(messages, tools)
     *      ⇒ estimateMessagesTokens(messages, …)      // 对**全部**消息逐条估算 ✗
     * ```
     *
     * 一轮 30–49 次迭代 ⇒ 每轮把**同样那些**历史消息重算一遍 ✗ ⇒ 合计 60–90s ✗
     * —— 这是整轮里**唯一**由我们自己的代码造成的大头 ✓。
     *
     * 口径 ✓：键 = **消息 id + 内容长度** ✓。长度变了就重算 ✓（流式增长 ✓、
     * 工具结果回填 ✓ 都会改长度 ✓）；同长度不同内容这种极端情形按"旧值"算 ✓ ——
     * 代价只是**压力估算**略有偏差 ✓（它本来就只是估算 ✓），换来的是**不随历史线性增长** ✓。
     */
    let rawEstimate = 0;
    for (const m of messages) {
      rawEstimate += messageTokens(m as { id?: string; content?: unknown });
      // 每条消息的角色标记开销
      rawEstimate += 4;
    }

    if (baseline > 0) {
      // 基准（上次实际 promptTokens）是真实测量值，用于防止估算器系统性低估。
      // 但不能作为硬性下限：压缩/剪枝后消息变短，rawEstimate
      // 必须允许回落，否则压缩后压力不降会立即再次触发压缩
      // （“3 次对话 2 次压缩”的直接原因）。
      // 取当前估算为主，baseline 仅作为最多 1.5x 的校准上限（防低估）。
      /**
       * ⚠️ 全量审计（2026-10）的权衡：审计建议「真实 usage 当下限」（系统提示 + 工具 schema 不在消息里，
       * 纯估算会低估）——**但它与既有判据冲突**：压缩后消息集变小、而「上一次真实 usage」还是压缩前那个数，
       * 把真实值当硬下限会让压力降不下来 ⇒ 立刻再次压缩（判据 `消息被压缩/剪枝后估算压力下降` 守的正是它）。
       * 所以维持原口径：真实值只在 **1.5×** 以内向上修正，同时给出下限保护（raw 本身）。
       */
      return Math.max(rawEstimate, Math.min(baseline, rawEstimate * 1.5));
    }

    return rawEstimate;
  }

  /** 获取累积 usage */
  getCumulative(): TokenUsage {
    return { ...this.cumulative };
  }

  /** 获取最近 N 轮历史 */
  getHistory(): TurnTokenUsage[] {
    return [...this.history];
  }

  /** 重置（新会话开始时） */
  reset(): void {
    this.cumulative = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheHitTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheReported: false,
    };
    this.history = [];
    this.sessionContextWindows.clear();
  }

  /** 设置上下文窗口大小 */
  setContextWindow(size: number): void {
    this.contextWindow = size;
  }

  /**
   * 记录某个会话当前模型窗口。每个会话一份，避免多个 loop 互相覆盖。
   * 只接受有限正数；非法值不污染已有记录。
   */
  setSessionContextWindow(sessionId: string, size: number): void {
    if (!sessionId) return;
    const n = Math.floor(Number(size));
    if (!Number.isFinite(n) || n <= 0) return;
    this.sessionContextWindows.set(sessionId, n);
    if (this.sessionContextWindows.size > 256) {
      const oldest = this.sessionContextWindows.keys().next().value as string | undefined;
      if (oldest) this.sessionContextWindows.delete(oldest);
    }
  }

  /** 某会话记住的模型窗口；没有记录返回 0（让调用方决定回退）。 */
  getSessionContextWindow(sessionId: string): number {
    if (!sessionId) return 0;
    return this.sessionContextWindows.get(sessionId) ?? 0;
  }

  /** 测试隔离：清空所有会话级窗口记录。 */
  clearSessionContextWindows(): void {
    this.sessionContextWindows.clear();
  }

  /** 当前生效的模型上下文窗口（token）。 */
  getContextWindow(): number {
    return this.contextWindow;
  }

  /**
   * R3-1.6: 估算下一轮 LLM 调用的投影 token 数。
   *
   * 基于当前累积 usage + 消息列表增量 + 工具定义开销，
   * 预测下一轮请求的总 token 数。用于提前判断是否需要压缩。
   *
   * @param messages 当前消息列表
   * @param tools 工具定义列表
   * @returns 投影 token 数
   */
  projectedTokens(messages: any[], tools: unknown[]): number {
    const lastActual = [...this.history].reverse().find((h) => h.isActual);
    let estimated: number;

    if (lastActual) {
      // 基准 = 上次实际 promptTokens（已含工具定义），
      // estimateMessagesTokens 在此基础上叠加当前消息估算差值；
      // 加入上次 completion 作为下一轮 prompt 的一部分。
      estimated = this.estimateMessagesTokens(messages, lastActual.promptTokens) + lastActual.completionTokens;
    } else {
      // 无实际 usage — 纯估算（消息 + 工具定义）
      estimated = this.estimateMessagesTokens(messages, 0) + estimateToolDefinitionTokens(tools);
    }

    return estimated;
  }

  /**
   * R3-1.6: 判断是否需要微压缩（基于投影 token 数）。
   *
   * @param messages 消息列表
   * @param tools 工具定义列表
   * @param threshold 压缩阈值（默认 0.8 = 80% 上下文窗口）
   * @returns 是否需要压缩
   */
  shouldMicroCompact(messages: any[], tools: unknown[], threshold: number = 0.8): boolean {
    const projected = this.projectedTokens(messages, tools);
    return projected > this.contextWindow * threshold;
  }
}

// ========== Singleton ==========

let trackerInstance: TokenTracker | null = null;

export function getTokenTracker(): TokenTracker {
  if (!trackerInstance) {
    trackerInstance = new TokenTracker();
  }
  return trackerInstance;
}
