/**
 * Event Projection — Derive LLM-facing messages from the event log
 *
 * Design (对标 DeepSeek Harness projection):
 * - Pure function: events → LLM messages
 * - Supports incremental projection (only process new events)
 * - Handles compaction: when a compaction event is encountered,
 *   old messages are replaced with the summary
 *
 * ## 第 84 波（功能上下文审计 P1/P2/P5）：这个模块**不是**消息的权威，也不供 LLM 使用
 *
 * 原头注释只写了"events → LLM messages，可以喂给 LLM API"，读者会据此以为
 * 「投影 = 模型看到的上下文」。**实现相反**：
 * - **消息权威**是 `messages` 表 + 其权威副本 JSONL 追加日志
 *   （`agentic-loop.ts:2853-2862`：`buildMessages()` 读的是
 *   `getMessageStorage().listMessages()`，注释原文 "DB CRUD is the single source of
 *   truth for LLM messages … NOT for message projection"；`session-jsonl.ts:10-19`
 *   说明 JSONL 才是权威、SQLite 只是可重建索引）。
 * - **事件日志**（`session_events`）供 telemetry / audit，另加本文件的**派生读**。
 *
 * 本模块今天真正活着的生产消费者只有两条，且都不承载消息权威：
 * 1. `projectSurface()` ← `surface-manager.ts:48` ← `agentic-loop.ts:1277-1285`
 *    （只取一行"上下文状态"进系统提示词，不用它拼消息）；
 * 2. `validateReplay()` ← `maintenance.ts:1254`（会话级结构自检）。
 *
 * 其余能力（`projectAll` / `projectIncremental` / `getActiveGenerations` /
 * `replaceGeneration`）**零生产调用者**，
 * 只被测试驱动；逐条状态写在各方法自己的注释上。删/留的取舍登记在
 * `docs/AUDIT-ZERO-GAP.md` 第 3 节。
 */

import type { LLMMessage, LLMMessageRole, ContentBlock } from "../llm/types";
import type {
  SessionEvent,
  UserMessagePayload,
  AssistantTextPayload,
  AssistantReasoningPayload,
  ToolCallPayload,
  ToolResultPayload,
  CompactionPayload,
} from "./event-types";
// 值导入（不是 type）：`validateReplay` 的类型判据要用它
import { isValidEventType } from "./event-types";
import { getEventLog } from "./event-log";
import { forEachEventPage } from "./event-page-reader";

/**
 * **不产生任何上下文体量的事件类型** ✓（第 309 波 ✓）—— 见 `projectSurface` 里 `totalEvents`
 * 那段说明 ✓。它们只记录"这一轮怎么走的"✓，**不进任何消息** ✓。
 */
const CONTEXT_NEUTRAL_EVENT_TYPES = new Set<string>(["loop_stopped", "turn_end"]);
import type { MirrorEvent } from "./rust-port";
// 载荷形状不合契约时如实上报（第 60 轮：不许静默容忍，也不许抛）
import { reportAdvisory, reportPersistFailure } from "./persist-failure";

// ========== Projection State ==========

interface ProjectionState {
  /** Messages accumulated so far */
  messages: LLMMessage[];
  /** Map from toolCallId → message index (for linking tool results) */
  toolCallIndex: Map<string, number>;
  /** The last compaction summary (replaces all previous messages) */
  compactionSummary: string | null;
  /** Set of message IDs removed by compaction */
  removedMessageIds: Set<string>;
  /** Last processed sequence number */
  lastSeq: number;
}

// ========== Projection Implementation ==========

/**
 * ## 第 84 波登记：本类里的**零生产调用者**能力（功能上下文审计 P1/P2/P3/P4）
 *
 * 判定口径（沿用 `docs/DEAD-CODE-TRIAGE.md`）：生产调用者 = `src/` 下非
 * `src/test/`、非 `*.test.ts(x)` 的调用点。全仓 grep 的结论如下（复核命令见
 * `docs/AUDIT-ZERO-GAP.md` 第 3 节新增行）：
 *
 * | 能力 | 定义（行号取自第 84 波收尾时的文件状态） | 生产调用者 | 谁在驱动它 | 保留 / 该删 |
 * | --- | --- | --- | --- | --- |
 * | `projectAll` | 本文件 `:93` | **零**（导出壳 `deriveMessagesFromEvents` 也零调用者） | `event-sourcing.test.ts:168,193,221,241,266`、`dsh-integration-full.test.ts:593`、`extended-test-methods.test.ts:402`、`functional-chain-closed-loop.test.ts:88,123` | 保留（`projectSurface` 与它是同一套 `applyEvent` 语义，删了等于让活路径失去对照样例；且它是最省事的"投影等价性"参照物） |
 * | `projectIncremental` | 本文件 `:111` | **零** | `event-sourcing.test.ts:249,277` | 保留（唯一可能的消费者 `buildMessages()` 早已改用**消息表指纹缓存**做增量，`agentic-loop.ts:2864-2932`——增量投影这条路在生产里被另一套机制取代了。**但删它会连带删掉"压缩必须全量重建"这条语义的唯一表达**，而那条语义与 `applyCompaction` 同源，所以留；谁要接增量投影，先读 `agentic-loop.ts:2864-2932` 确认不是重复造轮子） |
 * | `getActiveGenerations` | 本文件 `:614` | **零** | `replay-validation.test.ts:307`（**只断言"不抛"**，不断言任何世代语义） | 保留但**不算活能力**：它是 R3-3.2"世代追踪 + 压缩取代"设计的一半，另一半 `replaceGeneration` 也没人用；`maintenance.ts` 里那段"事件表不能压缩"的论据也如实写明它零调用者 |
 * | `replaceGeneration` | 本文件 `:701` | **零**（连测试都没有） | 无 | **见方法上的红字**：它是只读投影模块里唯一带**写副作用**的方法 |
 *
 * 结论一句话：**本类今天只有一个活消费者 `projectSurface`**（+ 供维护自检的
 * `validateReplay`）。上表四项都是"实现完整、看起来在用、实际零生产调用者"，
 * 因此在这里显式登记，避免下一个人以为 `buildMessages()` 还在走投影。
 */
export class EventProjection {
  /**
   * Project all events for a session into LLM messages.
   * This is the full projection — reads all events from the log.
   *
   * 第 84 波：**零生产调用者**（类头登记表第 1 行）。它的唯一导出壳
   * `deriveMessagesFromEvents` 也是零调用者 —— 而那个壳上原来写着
   * "primary function used by buildMessages()"，是实现侧的假陈述（已改）。
   * 今天只有测试驱动它，**不要**据此认为 `buildMessages()` 走投影。
   */
  async projectAll(sessionId: string): Promise<LLMMessage[]> {
    const state = this.createState(0);
    await forEachEventPage(sessionId, (items) => {
      for (const event of items) this.applyEvent(state, event);
    });
    return this.finish(state);
  }

  /** 新建一个投影累加器（内存里只有投影结果，不含事件数组） */
  private createState(lastSeq: number): ProjectionState {
    return {
      messages: [],
      toolCallIndex: new Map(),
      compactionSummary: null,
      removedMessageIds: new Set(),
      lastSeq,
    };
  }

  /** 收尾：压缩摘要排在最前（`projectAll` / `projectSurface` 共用一套语义） */
  private finish(state: ProjectionState): LLMMessage[] {
    if (!state.compactionSummary) return state.messages;
    const summaryMsg: LLMMessage = {
      id: "compaction-summary",
      role: "system",
      content: `[Previous conversation summary]\n\n${state.compactionSummary}`,
    };
    return [summaryMsg, ...state.messages];
  }

  /**
   * Project events from a specific sequence number onward.
   * Used for incremental projection after the initial build.
   *
   * Note: Compaction events invalidate the previous state, so
   * incremental projection after a compaction requires a full rebuild.
   *
   * 第 84 波：**零生产调用者**（类头登记表第 2 行）。
   * "Used for incremental projection after the initial build" 这句曾经指的是
   * `buildMessages()` 的增量投影；那条路**已不存在** —— `buildMessages()` 现在用
   * 消息表指纹缓存做增量（`agentic-loop.ts:2864-2932`），与事件无关。
   * 今天只有 `event-sourcing.test.ts` 驱动它。保留理由见类头登记表。
   */
  async projectIncremental(
    sessionId: string,
    fromSeq: number,
    previousMessages: LLMMessage[],
    previousToolCallIndex: Map<string, number>,
  ): Promise<LLMMessage[]> {
    const state: ProjectionState = {
      messages: [...previousMessages],
      toolCallIndex: new Map(previousToolCallIndex),
      compactionSummary: null,
      removedMessageIds: new Set(),
      lastSeq: fromSeq - 1,
    };

    // `readFrom(fromSeq)` 是闭区间（seq >= fromSeq）；`events.page` 的游标是开区间。
    let hasCompaction = false;
    await forEachEventPage(
      sessionId,
      (items) => {
        for (const event of items) {
          if (event.type === "compaction") hasCompaction = true;
          this.applyEvent(state, event);
        }
      },
      { afterSeq: Math.max(0, fromSeq - 1) },
    );

    // If any compaction event exists in the new events, do a full rebuild
    if (hasCompaction) return this.projectAll(sessionId);
    return state.messages;
  }

  /**
   * Project from a pre-loaded array of events.
   * Useful for testing and replay scenarios.
   */
  projectFromEvents(events: SessionEvent[]): LLMMessage[] {
    const state: ProjectionState = {
      messages: [],
      toolCallIndex: new Map(),
      compactionSummary: null,
      removedMessageIds: new Set(),
      lastSeq: 0,
    };

    for (const event of events) {
      this.applyEvent(state, event);
    }

    // If there was a compaction, prepend the summary as the first message
    if (state.compactionSummary) {
      const summaryMsg: LLMMessage = {
        id: "compaction-summary",
        role: "system",
        content: `[Previous conversation summary]\n\n${state.compactionSummary}`,
      };
      return [summaryMsg, ...state.messages];
    }

    return state.messages;
  }

  /**
   * Apply a single event to the projection state.
   */
  private applyEvent(state: ProjectionState, event: SessionEvent): void {
    state.lastSeq = event.seq;

    switch (event.type) {
      // 第 77 波：快照事件 —— 让"裁剪事件日志"变成**安全**操作。
      //
      // 背景：事件日志被投影当状态读取，所以按 seq 截断会让投影缺段（上一波审计因此把
      // 事件裁剪默认关掉了）。正确做法是先把投影状态**固化成一个事件**，再丢掉它之前的
      // 事件：回放 = 快照 + 其后的事件，结果与完整回放一致（有 replay 等价性用例守着）。
      case "session_snapshot":
        this.applySnapshot(state, event);
        break;
      case "user_message":
        this.applyUserMessage(state, event);
        break;
      case "assistant_text":
        this.applyAssistantText(state, event);
        break;
      case "assistant_reasoning":
        this.applyAssistantReasoning(state, event);
        break;
      case "tool_call":
        this.applyToolCall(state, event);
        break;
      case "tool_result":
        this.applyToolResult(state, event);
        break;
      case "compaction":
        this.applyCompaction(state, event);
        break;
      case "turn_start":
      case "turn_end":
      case "memory_update":
      case "session_meta":
      case "permission_granted":
      case "permission_denied":
      case "error":
      case "abort":
        // These event types don't produce messages in the projection
        // They are metadata events used for replay, telemetry, etc.
        //
        // 第 84 波（审计 P6）：`session_meta` 落在这一串 `break` 里 =
        // **在投影这条读路上被读到但什么都不产生**。它今天是一条"只写不读"的通道：
        // - 生产写方只有 `feedback.ts::recordSessionFeedback`（由 App 的 `/feedback` 调用）；
        // - 另一个写方 `preset-discovery.ts::selectPresetForSession` 零调用者；
        // - 两个真正的读函数 `listSessionFeedback`（`feedback.ts`）与
        //   `getSessionPreset`（`preset-discovery.ts`）都**零生产调用者**；
        // - `maintenance.ts` 里那段"事件表不能压缩"的论据已如实写着
        //   "今天没有任何生产读取者"，`docs/AUDIT-ZERO-GAP.md` 第 3 节也挂着这一项。
        // 所以这里不是"待实现的投影分支"，而是"今天没有消费者的载荷"：
        // 谁要给会话级 meta 加语义，先定写入侧的产品设计，再动这里。
        break;
    }
  }

  /**
   * 应用快照事件：用快照里的状态**替换**当前投影状态。
   *
   * 为什么是"替换"而不是"合并"：快照是 compaction 之前所有事件的压缩结果，
   * 它出现在日志中就意味着那些事件**已经被删除**；回放 = 快照 + 其后的事件。
   * 若此处做合并，被删事件留下的残留会与快照叠加，出现重复消息。
   */
  private applySnapshot(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as {
      messages?: LLMMessage[];
      compactionSummary?: string | null;
      removedMessageIds?: string[];
      atSeq?: number;
    };
    state.messages = Array.isArray(payload.messages) ? payload.messages.map((m) => ({ ...m })) : [];
    state.compactionSummary = payload.compactionSummary ?? null;
    state.removedMessageIds = new Set(payload.removedMessageIds ?? []);
    // 重建工具调用索引，保证后续 tool_result 仍能挂到对应的 assistant 消息上
    state.toolCallIndex = new Map();
    state.messages.forEach((m, idx) => {
      const calls = (m as any).tool_calls;
      if (Array.isArray(calls)) {
        for (const tc of calls) {
          if (tc?.id) state.toolCallIndex.set(tc.id, idx);
        }
      }
    });
  }

  private applyUserMessage(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as UserMessagePayload;

    // Skip if this message was removed by compaction
    if (state.removedMessageIds.has(payload.messageId)) return;

    // Dedup: skip if a message with the same ID was already projected
    // (defensive guard against duplicate events in the log)
    if (state.messages.some(m => m.id === payload.messageId)) return;

    state.messages.push({
      id: payload.messageId,
      role: "user",
      content: payload.content,
    });
  }

  private applyAssistantText(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as AssistantTextPayload;

    // Skip if removed by compaction
    if (state.removedMessageIds.has(payload.messageId)) return;

    // Try to find an existing assistant message with the same ID (for streaming updates)
    const existing = state.messages.find(m => m.id === payload.messageId);
    if (existing) {
      // Update content (streaming append)
      if (typeof existing.content === "string") {
        existing.content = payload.content;
      }
    } else {
      state.messages.push({
        id: payload.messageId,
        role: "assistant",
        content: payload.content,
      });
    }
  }

  private applyAssistantReasoning(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as AssistantReasoningPayload;

    if (state.removedMessageIds.has(payload.messageId)) return;

    // Find the assistant message and attach reasoning
    const existing = state.messages.find(m => m.id === payload.messageId);
    if (existing && typeof existing.content === "string") {
      // Convert to content blocks if needed
      const blocks: ContentBlock[] = [
        { type: "text", text: existing.content },
        { type: "text", text: `[Reasoning]\n${payload.content}` },
      ];
      existing.content = blocks as any;
    }
  }

  private applyToolCall(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as ToolCallPayload;

    if (state.removedMessageIds.has(payload.messageId)) return;

    // Find or create the assistant message that contains this tool call
    let assistantMsg = state.messages.find(m => m.id === payload.messageId);
    if (!assistantMsg) {
      assistantMsg = {
        id: payload.messageId,
        role: "assistant",
        content: "",
      };
      state.messages.push(assistantMsg);
    }

    // Add tool_use content block to the assistant message
    if (typeof assistantMsg.content === "string") {
      assistantMsg.content = [{ type: "text", text: assistantMsg.content }];
    }
    const blocks = Array.isArray(assistantMsg.content) ? assistantMsg.content : [];
    // Check if this tool call already exists (dedup)
    const existingTc = blocks.find(b => b.type === "tool_use" && b.id === payload.toolCallId);
    /**
     * ★ 第 185 波（复审 I-3）：`tool_call` 事件里的 `duration` 要还原到投影结果上
     * （改前只搬 `{type,id,name,input}` ⇒ 权威日志里写了、重建路径照样丢）。
     */
    const duration = typeof payload.duration === "number" && Number.isFinite(payload.duration)
      ? payload.duration
      : undefined;
    if (!existingTc) {
      blocks.push({
        type: "tool_use",
        id: payload.toolCallId,
        name: payload.tool,
        input: payload.args as Record<string, unknown>,
        ...(duration !== undefined ? { duration } : {}),
      });
    } else if (duration !== undefined) {
      // 同一条调用后来又补了耗时（例如 `tool_call` 事件的 status 更新）⇒ 以较新的为准
      (existingTc as { duration?: number }).duration = duration;
    }
    assistantMsg.content = blocks;

    // Track the index for linking tool results
    state.toolCallIndex.set(payload.toolCallId, state.messages.indexOf(assistantMsg));
  }

  private applyToolResult(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as ToolResultPayload;

    if (state.removedMessageIds.has(payload.messageId)) return;

    // Dedup: skip if a tool result with the same toolCallId was already projected
    const toolResultId = `tool-result-${payload.toolCallId}`;
    if (state.messages.some(m => m.id === toolResultId)) return;

    // Create a tool message with the result
    /**
     * ★ 第 185 波（复审 I-3）：`tool_result` 事件的**结构化诊断**还原到 `metadata` 上
     * （改前整条丢掉 ⇒ 重建后的会话看不到"这次结果被截断/分页"这类事实）。
     * 放进 `metadata` 而不是 `content`：诊断是元信息，不是模型该看到的正文。
     */
    const diagnostics = Array.isArray(payload.diagnostics) && payload.diagnostics.length > 0
      ? payload.diagnostics
      : undefined;
    const toolMessage: LLMMessage = {
      id: toolResultId,
      role: "tool",
      toolCallId: payload.toolCallId,
      content: payload.result || payload.error || "",
      ...(diagnostics ? { metadata: { diagnostics } } : {}),
    };

    state.messages.push(toolMessage);
  }

  private applyCompaction(state: ProjectionState, event: SessionEvent): void {
    const payload = event.payload as unknown as CompactionPayload;

    /**
     * ## 第 60 轮：**载荷形状不对时不许抛**（真机数据逼出来的）
     *
     * 真机取证：用第 60 轮刚接上的结构自检扫用户真实库，报出
     *
     * ```text
     * 1788268497135-31x6vdt97: compaction at seq 2230 has invalid removedMessageIds
     * ```
     *
     * 读那一行：`{"markerId":"compact-…-repair47","reason":"…","summary":"…"}`
     * —— 它是**第 47 轮审计修复脚本**补写的一条汇总 marker（生产写入方
     * `agentic-loop.ts:3417` 写的是规范的 `{removedMessageIds, summary, messagesBefore, messagesAfter}`），
     * 也就是**历史遗留的另一种形状**。
     *
     * 而这里原来直接 `for (const id of payload.removedMessageIds)` ——
     * 对 `undefined` 做 `for…of` 会 **TypeError**。这条投影路径接在
     * `agentic-loop.ts:1279`（每轮拼 surface notice）、`surface-manager`、
     * `validateReplay` 上，且**外面没有 try/catch**：
     * 于是"库里有一条形状不认识的历史 compaction 行"就等于
     * **那个会话一开口就抛**。用户库里正好有这么一条，这条修复是把潜在故障拆掉，
     * 而不是把判据放宽 —— `validateReplay` 依然会如实报出这行不合契约。
     *
     * 判据用 `Array.isArray`（而不是 `?? []`）：`null` / 字符串 / 对象都拦得住，
     * `?? []` 只挡 `undefined`/`null`。
     */
    const removed = Array.isArray(payload?.removedMessageIds) ? payload.removedMessageIds : [];
    if (!Array.isArray(payload?.removedMessageIds)) {
      /*
       * 第 104 轮分诊：这里原来走 `reportPersistFailure`（= 提示条印「写盘失败……本次改动只存在于内存」），
       * 而事实恰好相反 —— **投影没有失败**：它按"不删除任何消息"降级处理、函数继续跑完，
       * 存储自检会在维护里报出这一行。所以这是一条**发现**（数据形状不合契约），不是写盘失败。
       */
      reportAdvisory(
        "eventProjection.compaction",
        `compaction 事件载荷缺少 removedMessageIds 数组（seq=${event.seq}）`,
        {
          title: "压缩事件的形状不合契约",
          nextStep:
            "本次按「不删除任何消息」处理以免投影整体抛错（历史遗留 / 修复脚本写过别的形状）；存储自检会在维护里报出这一行",
          sample: "eventProjection.replay",
        },
      );
    }

    // Mark all removed messages
    for (const id of removed) {
      state.removedMessageIds.add(id);
    }

    // Set the compaction summary
    if (typeof payload?.summary === "string") {
      state.compactionSummary = payload.summary;
    }

    // Filter out removed messages from the current state
    state.messages = state.messages.filter(m => !state.removedMessageIds.has(m.id));

    // Clear tool call index for removed messages
    const newToolCallIndex = new Map<string, number>();
    for (const [tcId, idx] of state.toolCallIndex) {
      if (idx < state.messages.length) {
        newToolCallIndex.set(tcId, idx);
      }
    }
    state.toolCallIndex = newToolCallIndex;
  }

  // ========== R3-2.3: Replay Validation ==========

  /**
   * R3-2.3: Validate that an event log replays without structural errors.
   *
   * Checks (与实现逐条对齐 —— 原注释有三条对不上，见下面的修正):
   * - Every tool_result has a preceding tool_call with matching toolCallId
   * - No duplicate seq numbers
   * - Compaction events carry a `removedMessageIds` array
   * - Event types are known (authoritative set, see below)
   *
   * ## 第 60 轮的修正（三处，都是"注释比实现说得多"）
   *
   * 1. **类型判据改用权威集合**（原来是硬编码 switch，而且已经漂了）。
   *    原实现列了一串 `case "user_message": case "assistant_text": …` 当"已知类型"，
   *    而那份清单**缺 `session_snapshot`** —— 引擎把它字面写在
   *    `repo.rs::events_compact` 的 INSERT 里（见 `event-types.ts` 的说明），
   *    投影也真的 `case` 它。也就是说：这份校验只要被调用，就会把**合法快照**
   *    报成 `Unknown event type "session_snapshot"` —— 一个"假报警机器"。
   *    现在判据来自 `isValidEventType()`（内建集合 + 已注册自定义类型，唯一真源）；
   *    它自己的漂移由 `event-type-set-consistency.test.ts` 守着
   *    （解析 `event-types.ts` 的联合类型与内建集合，断言两者一致）。
   *
   * 2. **快照边界上的工具配对**：快照意味着"它之前的事件已被删除、状态固化在这条事件里"，
   *    所以配对集合必须**按快照重建**（和 `applySnapshot` 重建 `toolCallIndex` 同一个道理）。
   *    不重建的话，`tool_call` 在快照里、`tool_result` 在快照之后的**正常日志**
   *    会被报成 `references unknown toolCallId` —— 又一处假报警。
   *
   * 3. **原注释说"Compaction events don't reference non-existent messages"，实现里没有这条**。
   *    这里**不补**成错误判据，而是把话说准：`removedMessageIds` 里的 id
   *    完全可能**在事件日志里从来找不到** —— 那正是压缩的语义（那些事件已被删掉），
   *    加上维护删行留下的永久 seq 空洞（实测生产库 3112 条事件、364 个空洞）。
   *    把它当错误就是把正常库判成坏库，所以只校验载荷形状。
   *    （对照：`repo.rs::events_compact` 在**写入**侧才要求锚点事件真实存在。）
   */
  /**
   * @param injected 第 143 波（B2 ✓）：**注入事件** ⇒ 不依赖镜像驻留 ✓。
   *
   * 为什么不注入就危险 ✗：不给数据时 `getEventLog().readAll()` 在"镜像没驻留"时返回**空** ✓
   * ⇒ 这个函数会看到 0 条事件 ⇒ **报 0 处结构异常** ✗ ——
   * 而汇总行写着"含事件库结构自检" ✗ ⇒ 印出来的不是真的（文件头第 2 条就是这个教训 ✓）。
   * 维护自检现在用 `port.queryEvents` 取数后注入 ✓，所以"没数据"与"没有异常"不再混在一起 ✓。
   */
  async validateReplay(sessionId: string, injected?: readonly MirrorEvent[]): Promise<string[]> {
    /**
     * 2026-12 事件读收口：不再 `readAll`（注入路径本来就不读）。
     *
     * 单遍流式扫描只累积**校验状态**（seq 集合 / 待配对待调用 / 已知调用 id），
     * 孤儿结果先记录、扫描结束后统一按"整个日志里是否存在该调用"裁定 ——
     * 与原来的两遍 `events.some` 口径等价，但内存 O(异常数)，不是 O(事件数)。
     */
    const errors: Array<{ order: number; text: string }> = [];
    let errorOrder = 0;
    const pushError = (text: string): void => {
      errors.push({ order: errorOrder++, text });
    };
    const orphanResults: Array<{ order: number; seq: number; toolCallId: string }> = [];
    const seenSeqs = new Set<number>();
    const pendingToolCalls = new Set<string>();
    const knownToolCalls = new Set<string>();

    const visit = (event: MirrorEvent): void => {
      // Check for duplicate seq
      if (seenSeqs.has(event.seq)) {
        pushError(`Duplicate seq: ${event.seq}`);
      }
      seenSeqs.add(event.seq);

      switch (event.type) {
        case "session_snapshot": {
          /*
           * 快照 = "之前的事件已经没有了，状态在这条里"。配对待挂集合按快照重建
           * （先清空再装载），与 `applySnapshot` 重建 `toolCallIndex` 的语义一致。
           */
          pendingToolCalls.clear();
          const payload = event.payload as unknown as {
            messages?: Array<{ tool_calls?: Array<{ id?: string }> }>;
          };
          if (Array.isArray(payload.messages)) {
            for (const m of payload.messages) {
              if (!Array.isArray(m?.tool_calls)) continue;
              for (const tc of m.tool_calls) {
                if (tc?.id) pendingToolCalls.add(tc.id);
              }
            }
          }
          break;
        }
        case "tool_call": {
          const payload = event.payload as unknown as ToolCallPayload;
          knownToolCalls.add(String(payload.toolCallId));
          pendingToolCalls.add(payload.toolCallId);
          break;
        }
        case "tool_result": {
          const payload = event.payload as unknown as ToolResultPayload;
          if (!pendingToolCalls.has(payload.toolCallId)) {
            /**
             * ## 第 170 波：**先看"整个日志里有没有这条调用"，再决定报不报** ✗→✓
             *
             * 原来的口径是"**到这一刻为止**没出现过 ⇒ 孤儿"✗（顺序敏感 ✓），
             * 而报错文案写的却是"**references unknown toolCallId**"✓ ——
             * 也就是"日志里没有这条调用"✓。两者在**被修复过的日志**上会分叉 ✗：
             *
             * 用户报的那处存量 ✓（`seq 13835` 的孤儿结果 ✗）现在由
             * `repairCrashedSession` 补一条**标记 `recovered`** 的 `tool_call` ✓ ——
             * 而事件只能**追加** ✓ ⇒ 补出来的调用必然排在结果**之后** ✗
             * ⇒ 顺序敏感的口径下，**补了也照样报** ✓（真机实测正是如此 ✓，判据 ORPH-2 当场抓到 ✗）。
             *
             * 所以这里补一次**全日志扫描** ✓：只要这个 id 在日志里**存在过**（任何位置 ✓）
             * 就不算"unknown" ✓。代价只在**已经发现异常**时付 ✓（罕见路径 ✓）。
             *
             * 取舍说清 ✓：这样就不再检查"结果排在调用之前"这种**顺序**异常 ✗ ——
             * 而正常写入路径（`tool-pipeline.ts` ✓）是在**同一处**先写调用、再写结果 ✓，
             * 唯一会破坏顺序的就是这条修复 ✓ ⇒ 为了"修复能让自检真正恢复干净"✓，这个取舍是对的 ✓。
             *
             * 2026-12：全日志存在性改为流式扫描时累积的 `knownToolCalls`，
             * 孤儿先记录、扫描结束后再裁定（内存 O(异常数)）。
             */
            orphanResults.push({
              order: errorOrder++,
              seq: event.seq,
              toolCallId: String(payload.toolCallId ?? ""),
            });
          }
          // Remove from pending (a call can have only one result)
          pendingToolCalls.delete(payload.toolCallId);
          break;
        }
        case "compaction": {
          const payload = event.payload as unknown as CompactionPayload;
          // 只校验载荷形状（为什么不校验"引用的消息是否存在"见上面第 3 条）
          if (!Array.isArray(payload.removedMessageIds)) {
            pushError(
              `compaction at seq ${event.seq} has invalid removedMessageIds`,
            );
          }
          break;
        }
        default:
          /*
           * 类型判据来自**权威集合**（内建 + 已注册自定义类型），不再维护第二份清单：
           * 原来这里是一串硬编码 `case`，而且已经漂了 —— 缺 `session_snapshot`
           * （引擎字面写入、投影也 `case` 的类型），于是会把合法快照报成未知类型。
           */
          if (!isValidEventType(String(event.type))) {
            pushError(`Unknown event type "${event.type}" at seq ${event.seq}`);
          }
      }
    };

    if (injected) {
      for (const event of injected) visit(event);
    } else {
      await forEachEventPage(sessionId, (items) => {
        for (const evt of items) visit(evt as unknown as MirrorEvent);
      });
    }

    // 孤儿结果：只报"整个日志里确实没有这条调用"的（与原来两遍扫描同义）
    for (const orphan of orphanResults) {
      if (!knownToolCalls.has(orphan.toolCallId)) {
        errors.push({
          order: orphan.order,
          text: `tool_result at seq ${orphan.seq} references unknown toolCallId: ${orphan.toolCallId}`,
        });
      }
    }
    errors.sort((a, b) => a.order - b.order);

    // Unresolved tool calls (call without result) are a warning, not error
    if (pendingToolCalls.size > 0) {
      // This is OK during an active session — the call is still in progress
    }

    return errors.map((e) => e.text);
  }

  /**
   * R3-2.3: Project the "surface" — the current visible state of the session.
   *
   * The surface is the set of messages the model would see right now,
   * after applying all events including compaction.
   * This is the same as projectAll, but also returns metadata about
   * what was compacted/removed.
   */
  async projectSurface(sessionId: string): Promise<{
    messages: LLMMessage[];
    totalEvents: number;
    compactedMessageIds: string[];
    lastSeq: number;
  }> {
    /**
     * 2026-12 事件读收口：逐页应用事件，**不**把整会话事件装进数组。
     * 输出本身就是聚合（可见消息 + 计数），内存 O(投影状态)，不是 O(events)。
     */
    const state = this.createState(0);
    let totalEvents = 0;
    await forEachEventPage(sessionId, (items) => {
      for (const event of items) {
        this.applyEvent(state, event);
        if (!CONTEXT_NEUTRAL_EVENT_TYPES.has(event.type)) totalEvents += 1;
      }
    });

    const messages = this.finish(state);

    return {
      messages,
      /**
       * ## 第 309 波：`totalEvents` **只数"有上下文体量的事件"** ✓（不算诊断类）
       *
       * ## 为什么（真机 + 一次真实的回归换来的 ✓，归档 §13.210）
       *
       * 这个数被 `surface-manager.ts::buildSurfaceNotice` 拼进系统提示词 ✓：
       * `[Context: N visible messages, M total events]` ✓（N 是可见消息数 ✓、M 就是本字段 ✓）。
       * 而 M **每轮都进上下文** ✗ ⇒ 只要这一轮比上一轮**多写一条事件** ✓，
       * M 就变了 ✓ ⇒ **第二轮的上下文不再以第一轮的为前缀** ✗
       * ⇒ **provider 前缀缓存整段失效** ✓（而缓存正是**目标②**在读的东西 ✓：
       * DSH 的 `cacheReadTokens` 占它输入的 97.7% ✓）。
       *
       * **这不是理论** ✓：我为"回合出口留痕"加过两次事件 ✓，
       * **两次都把 `dsh-d5-prefix-cache-stability` 打红** ✗
       * （第一次是 `turn_end` ✓、第二次是"回合心跳" ✓，机制逐字相同 ✓）。
       * ⇒ 结论 ✓：**`totalEvents` 没排除诊断类之前，任何新事件都会破坏前缀缓存** ✗ ——
       * 这是一个**结构性约束** ✓，必须先解它 ✓，再谈加事件 ✓。
       *
       * ## 口径（**为什么这也更正确** ✓）
       *
       * `loop_stopped` / `turn_end` 这类**不产生任何消息** ✓（`applyEvent` 对它们是 no-op ✓）
       * —— 它们不是"上下文里的事件" ✓，而是**关于这一轮的诊断** ✓。
       * 把诊断算进"context 里有多少事件"**本来就是错的** ✓：
       * 一轮里停下来提醒过几次，与"模型手上握着多少上下文"**没有关系** ✗。
       * ⇒ 改成只数**会进上下文的那几类** ✓ 之后：
       * ① 语义对了 ✓；② 加诊断事件**不再破坏前缀缓存** ✓（M 不变 ✓）。
       *
       * ⚠️ **诊断类名单要与"消息投影真的会用它"这件事对齐** ✗：
       * 这里只排除**明确不产生消息**的两类 ✓；其余一律照数 ✓
       * （宁可多算 ✗，也不要漏算一条**真的进了上下文**的事件 ✗ —— 那会让 M 变成假读数 ✓）。
       */
      totalEvents,
      compactedMessageIds: Array.from(state.removedMessageIds),
      lastSeq: state.lastSeq,
    };
  }

  // ========== R3-3.2: Generation Tracking + replaceGeneration ==========
  //
  // 第 84 波：这一整段（`getActiveGenerations` + `replaceGeneration`）是
  // **零生产调用者**的"半成品设计"（类头登记表第 3、4 行）。两者互相配合才成立：
  // 一个负责读世代、一个负责把某世代标记为被取代，而**没有任何生产代码**
  // 调其中任何一个。要不要接、接到哪条产品路径上（"重新生成回答"？"编辑并回退"？）
  // 是**产品决策**，本轮不动行为，只登记。

  /**
   * R3-3.2: Track "generations" — each assistant message is a generation.
   *
   * A generation = one assistant response (may contain text + tool calls).
   * When a generation is replaced (e.g. by compaction or user edit),
   * its events remain in the log but are marked as superseded.
   *
   * This method returns the current active generation's seq range.
   *
   * 第 84 波：**零生产调用者**。唯一调用点是 `replay-validation.test.ts`，
   * 而且它只断言"形状不合契约的 compaction 行不会让它抛" —— **没有任何用例
   * 断言过世代语义本身**（startSeq/endSeq/isSuperseded 取值的正确性无判据）。
   * 所以它今天既不是活能力，也不是被测试钉住的能力。
   */
  async getActiveGenerations(sessionId: string): Promise<Array<{
    messageId: string;
    startSeq: number;
    endSeq: number;
    isSuperseded: boolean;
  }>> {
    const generations: Array<{
      messageId: string;
      startSeq: number;
      endSeq: number;
      isSuperseded: boolean;
    }> = [];

    let currentGen: { messageId: string; startSeq: number } | null = null;
    let lastSeq: number | null = null;
    const supersededMessages = new Set<string>();

    const visit = (event: SessionEvent): void => {
      lastSeq = event.seq;
      // Track compaction to mark superseded messages
      if (event.type === "compaction") {
        const payload = event.payload as unknown as CompactionPayload;
        // 形状不对时按"没有删除任何消息"处理（理由见 `applyCompaction`：真机库里
        // 存在历史遗留的 compaction 形状，抛错会让整个投影调用失败）
        const removed = Array.isArray(payload?.removedMessageIds) ? payload.removedMessageIds : [];
        for (const id of removed) {
          supersededMessages.add(id);
        }
      }

      if (event.type === "assistant_text" || event.type === "assistant_reasoning") {
        const payload = event.payload as unknown as AssistantTextPayload;
        if (!currentGen || currentGen.messageId !== payload.messageId) {
          if (currentGen) {
            generations.push({
              ...currentGen,
              endSeq: event.seq - 1,
              isSuperseded: supersededMessages.has(currentGen.messageId),
            });
          }
          currentGen = { messageId: payload.messageId, startSeq: event.seq };
        }
      }
    };

    await forEachEventPage(sessionId, (items) => {
      for (const event of items) visit(event);
    });

    // Close last generation
    const lastGen = currentGen as { messageId: string; startSeq: number } | null;
    if (lastGen) {
      generations.push({
        ...lastGen,
        endSeq: lastSeq ?? lastGen.startSeq,
        isSuperseded: supersededMessages.has(lastGen.messageId),
      });
    }

    return generations;
  }

  /**
   * R3-3.2: Replace a generation — mark an assistant message as superseded
   * by appending a compaction event that removes it.
   *
   * This doesn't delete events from the log (append-only), but marks the
   * generation as no longer active in the surface projection.
   *
   * ## ⚠️ 第 84 波：零调用者（连测试都没有），而且它是**只读模块里的写路径**
   *
   * 三条都要说清，否则下一个人一定会踩：
   *
   * 1. **一个生产调用者都没有，也零测试**：全仓 grep `replaceGeneration`
   *    只命中这个定义；`replay-validation.test.ts` 只碰了它的邻居
   *    `getActiveGenerations`。所以下面这几行**从未被执行过**。
   * 2. **它是写路径**：本模块其余部分是纯派生读（`projectAll` / `projectSurface` /
   *    `validateReplay` 都不写任何东西），只有这里 `append` 一条 `compaction` 事件。
   * 3. **直接调用它会毁数据一致性**：它只写了事件、**没有**做真实压缩那四件事 ——
   *    没有软删消息（`agentic-loop.ts:3404` 的 `deleteMessagesByIds` → `message.ts` 里
   *    `UPDATE messages SET hidden = 1`）、没有插摘要标记消息（`agentic-loop.ts:3407-3413`）、
   *    没有并发闸门（`compaction-state.ts` 的 `setCompactionInProgress`，
   *    真实路径见 `agentic-loop.ts:3401-3428`）、也不校验边界是否落在整轮上
   *    （`agentic-loop.ts:3191` 的 `alignKeepToRoundBoundary`）。
   *    结果是：投影侧永久把这条消息当"已删"（`applyCompaction` 把它记进
   *    `removedMessageIds`），而消息表里那一行**仍然可见** —— 投影与真实可见集
   *    **永久劈开**，且 `validateReplay` 不会报错（那正是压缩的语义）。
   *
   * 处置（本轮）：**不删、不改行为，只登记**。真正该做的是让"替换某代回答"这条
   * 产品路径复用 `agentic-loop.ts:3169-3429` 的压缩实现（软删 + 标记 + 闸门 +
   * 事件一起做），而不是在这里单独发一条事件 —— 那是**产品决策**，不在本轮范围。
   * 在它被接上之前，看到这个函数的人请先读上面第 3 条。
   */
  replaceGeneration(
    sessionId: string,
    messageId: string,
    replacementSummary?: string,
  ): void {
    getEventLog().append(sessionId, "compaction", {
      removedMessageIds: [messageId],
      summary: replacementSummary || "(generation replaced)",
      messagesBefore: 1,
      messagesAfter: 0,
    });
  }
}

// ========== Singleton Access ==========

let projectionInstance: EventProjection | null = null;

export function getEventProjection(): EventProjection {
  if (!projectionInstance) {
    projectionInstance = new EventProjection();
  }
  return projectionInstance;
}

// ========== Convenience Functions ==========

/**
 * Derive LLM messages from the event log for a session.
 *
 * ## ⚠️ 第 84 波（功能上下文审计 P1）：这个函数**零生产调用者**，与 `buildMessages()` 无关
 *
 * 这里原来写着 "This is the primary function used by buildMessages() in agentic-loop."
 * —— 那是**假陈述**（上游说有人用、下游说不用了）。逐条对照实现：
 *
 * - `agentic-loop.ts` 侧：**导入行已被删除**，只留一行墓碑
 *   `// deriveMessagesFromEvents removed — DB CRUD is the single source of truth for
 *   LLM messages`；`buildMessages()` 读的是消息表
 *   （`agentic-loop.ts:2853-2862`：`getMessageStorage().listMessages()`，注释原文
 *   "DB CRUD is the single source of truth for LLM messages. The event log … is used for
 *   telemetry and audit only, **NOT** for message projection"）。
 * - 全仓 grep `deriveMessagesFromEvents`：**只有这个定义**，加 `agentic-loop.ts` 里那行
 *   墓碑注释。生产调用者 0，测试调用者 0。
 * - 唯一会经过这个壳的路径是测试直接调 `getEventProjection().projectAll(...)`
 *   （`event-sourcing.test.ts` / `dsh-integration-full.test.ts` /
 *   `extended-test-methods.test.ts` / `functional-chain-closed-loop.test.ts`），
 *   也就是**纯粹被测试驱动的导出**。
 * - 另有一处**追认**：`scripts/verify-package-invariants.ts` 把本导出列进
 *   `core/storage` 的期望导出清单，等于给这条已经不存在的引用关系加了第二处背书；
 *   那边是"导出还在不在"的契约，不代表有人在用，两件事不要混。
 *
 * 于是这个函数今天的真实地位是：**投影能力的测试入口 / 手工诊断入口**，
 * 不是模型上下文的来源。保留它是因为类头登记表里那些测试需要它；
 * 谁来用它拼消息，请先读 `agentic-loop.ts:2853-2862`。
 */
