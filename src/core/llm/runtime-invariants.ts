/**
 * Runtime Invariants — 运行时不变量
 *
 * 设计对标 DSH `runtime-diagnostics/invariants`。
 *
 * R3-3.6: "模型可见即已记录" 断言
 *
 * 核心不变量：任何出现在模型上下文中的消息必须在事件日志中有对应事件。
 * 如果违反（如消息被直接插入 DB 而未写事件日志），说明有 bug。
 *
 * 这是一个调试/开发工具 — 在生产环境中可以关闭（通过环境变量）。
 *
 * ## 2026-12（P3 分页）：不再整会话读
 *
 * 旧实现对每个会话 `MessageStorage.listMessages(sid)` 拿**整份消息数组**，再逐条比对；
 * 几十万条的会话上调试路径本身就会 OOM。现在逐页（`messages.page`，≤500/页）扫描，
 * 只保留**id 集合**（比对必需的最小状态），正文逐页即弃。函数因此是 async 的。
 *
 * ## 2026-12 终局：**事件侧也逐页**
 *
 * 事件侧原来 `getEventLog().readAll(sid)` 把整份事件语料读进内存（payload 里可能装着
 * 数百 KB 的工具输出）。现在改走 `events.page`（`after_seq` keyset，≤500/页），
 * 只需要 `seq` / `type` / `payload.messageId` / `payload.toolCallId`，逐页即弃；
 * 两条不变量（可见即已记录、工具调用配对）共用同一个分页遍历。
 * 注入数据（维护自检的 `port.queryEvents`）仍然优先 —— 那条路径零分页 IPC。
 */

import { getEventLog } from "../storage/event-log";
import * as MessageStorage from "../storage/message";
import type { MirrorEvent } from "../storage/rust-port";

// ========== Invariant Checking ==========

interface InvariantViolation {
  type: string;
  message: string;
  sessionId?: string;
  messageId?: string;
  seq?: number;
}

export interface InvariantCheckResult {
  passed: boolean;
  violations: InvariantViolation[];
}

/** 分页读的页大小（与 `messages.page` 硬上限一致） */
const INVARIANT_PAGE_LIMIT = 500;

/**
 * 事件分页的页大小（与 `events.page` 硬上限一致）。
 *
 * 事件 payload 可能很大，但引擎侧还有 16 MiB 字节预算兜底（`cap_by_bytes`）——
 * 500 只是行数上限，实际每页字节量由引擎截断并置 `has_more=true`。
 */
const INVARIANT_EVENT_PAGE_LIMIT = 500;

/** 不变量只需要事件的最小投影（不驻留整份 payload 之外的任何东西） */
type ProjectedEvent = { seq: number; type: string; payload: unknown };

/**
 * **逐页**遍历一个会话的事件 —— 不变量读的唯一边界（**绝不整会话读**）。
 *
 * - `injected.events` 给了就直接遍历（维护自检从 `port.queryEvents` 取数后注入）；
 * - 否则走 `EventLog.readPage`（`events.page`，引擎侧 keyset 分页，不碰镜像）；
 * - 测试替身 / 旧实现没有 `readPage` 能力时按"没有事件"处理（与 `readAll` 的空结果同义，
 *   既有 mock 的 `readAll: () => []` 行为不变）。
 *
 * 游标不推进必须**抛**：静默 break 会把"引擎坏了"渲染成"没有缺口"。
 */
async function forEachEventPage(
  sessionId: string,
  injected: { events?: readonly MirrorEvent[] } | undefined,
  visit: (evt: ProjectedEvent) => void,
): Promise<void> {
  if (injected?.events) {
    for (const evt of injected.events) visit(evt as unknown as ProjectedEvent);
    return;
  }
  const log = getEventLog() as unknown as {
    readPage?: (
      sid: string,
      opts: { limit: number; afterSeq?: number },
    ) => Promise<{ items: ProjectedEvent[]; hasMore: boolean; nextAfterSeq: number | null }>;
  };
  if (typeof log.readPage !== "function") return;
  let afterSeq: number | undefined;
  for (;;) {
    const page = await log.readPage(sessionId, {
      limit: INVARIANT_EVENT_PAGE_LIMIT,
      ...(afterSeq === undefined ? {} : { afterSeq }),
    });
    for (const evt of page.items) visit(evt);
    if (!page.hasMore || page.items.length === 0) break;
    const next = page.nextAfterSeq ?? page.items[page.items.length - 1].seq;
    if (
      typeof next !== "number" ||
      !Number.isFinite(next) ||
      (afterSeq !== undefined && next <= afterSeq)
    ) {
      throw new Error(
        `不变量审计：events.page 游标没有推进（afterSeq=${String(afterSeq)}，next=${String(next)}）`,
      );
    }
    afterSeq = next;
  }
}

/**
 * R3-3.6: 检查"模型可见即已记录"不变量。
 *
 * 遍历所有会话，对每个会话：
 * 1. 从事件日志投影出消息列表
 * 2. 从消息存储（**逐页**）读取消息
 * 3. 比较两者 — 任何差异都是违规
 *
 * 这个检查开销大，只在调试模式或 CI 中运行。
 *
 * ## 第 45 轮（功能上下文审计 §"未做"）：口径差必须消掉，否则这个断言**永远红**
 *
 * 原实现拿 `listMessages(sid)` 的**全部** id 去要求"每个 id 都有对应事件"，
 * 而事件写入点（`message.ts::appendMessageTextEvent`）**刻意**不写两种消息：
 *
 * 1. **纯工具轮的助手消息**（`content === ""`）：它的"事实"在 `tool_call` /
 *    `tool_result` 事件里；
 * 2. **流式中间态**（`status === "streaming"`）：不是定稿，等定稿那次落库才写事件。
 *
 * 于是"口径差"的形态是：这两类消息**合法地**没有文本事件。现在的判据（收窄到
 * "真的有正文的消息"）：
 * - 有正文的用户/助手消息：必须能对上 `user_message` / `assistant_text` /
 *   `assistant_reasoning` 三种事件之一 —— 对不上就是**真违规**；
 * - **无正文的助手消息**：它的记录形式是工具事件（`checkToolCallPairingInvariant`）；
 * - 无正文的用户消息：仍然**必须**有 `user_message`；
 * - `system` 行：不在本判据范围内（写/重建/投影三条路径都不把它当一等公民，见旧审计）。
 *
 * ## `sessionIds` 参数（生产接线用）
 *
 * 原签名的 `sessionId?: string` 在**不给**参数时把 `sessions` 设成空数组
 * （"我们没有一个直接列出所有会话的方法"），也就是 `runAllInvariants()` 无参调用
 * **什么都检查不到却返回 passed: true**。生产侧（启动维护的 `auditInvariantsForSessions`）
 * 已经有会话列表，所以这里补一个显式入参：**给了就用，没给才回退**。
 *
 * @param injected **注入数据**（第 143 波，B2）：给了就用它，**不碰镜像、不发分页 IPC**。
 *   维护自检本来就该"按需读"（调用方用 `port.queryEvents/queryMessages` 取数后传进来）。
 */
export async function checkVisibleRecordedInvariant(
  sessionId?: string,
  sessionIds?: readonly string[],
  injected?: { events?: readonly MirrorEvent[]; messages?: readonly unknown[] },
): Promise<InvariantCheckResult> {
  const violations: InvariantViolation[] = [];

  // 获取要检查的会话列表
  let sessions: string[];
  if (sessionId) {
    sessions = [sessionId];
  } else if (sessionIds && sessionIds.length > 0) {
    /* 显式给了一批会话（生产接线走这条）：去重 + 去掉空串 */
    sessions = [...new Set(sessionIds.filter((s) => typeof s === "string" && s.length > 0))];
  } else {
    sessions = [];
  }

  for (const sid of sessions) {
    /**
     * 从事件日志投影（第 143 波：允许注入 ⇒ 不依赖镜像驻留；2026-12：逐页 ⇒ 不整会话读）。
     *
     * 只需要 `messageId` / `toolCallId` 两个最小组装键，正文与其它字段逐页即弃。
     */
    const projectedMessageIds = new Set<string>();
    /** 有 `tool_call` / `tool_result` 事件的消息 id（**纯工具轮助手消息的合法记录形式**） */
    const toolEventMessageIds = new Set<string>();
    await forEachEventPage(sid, injected, (evt) => {
      if (evt.type === "tool_call" || evt.type === "tool_result") {
        const mid = (evt.payload as any)?.messageId;
        if (mid) toolEventMessageIds.add(String(mid));
      }
      if (evt.type === "user_message" || evt.type === "assistant_text" || evt.type === "assistant_reasoning") {
        const messageId = (evt.payload as any)?.messageId;
        if (messageId) projectedMessageIds.add(messageId);
      }
    });

    /**
     * 消息存储逐条检查（第 143 波注入 / 2026-12 分页）。
     *
     * `storedMessageIds` 只留 id（比对必需）；正文逐条判完即弃 —— 不再构造整份数组。
     */
    const storedMessageIds = new Set<string>();
    const checkStoredMessage = (msg: {
      id: string;
      role?: string;
      content?: string | null;
      status?: string | null;
    }): void => {
      const msgId = String(msg.id);
      storedMessageIds.add(msgId);
      if (projectedMessageIds.has(msgId)) return;
      /**
       * **流式中间态**：`status === "streaming"` **不是缺口**（第 159 波）——
       * 真机取证是"回合被中断"（应用被强杀）留下的语义，不是写入路径漏了一条。
       * 反向对照：`status='done'` 的正文消息仍然必须**有事件**。
       */
      if (String(msg.status ?? "") === "streaming") return;
      /** 第三条口径收窄：`system` 行不在本判据范围内（三条路径一致不写系统行事件） */
      if (msg.role === "system") return;
      /*
       * 无正文的助手消息**合法地**没有文本事件 —— 它的事实是工具事件。**只有当那条
       * 工具事件也在**时才跳过；两者都没有仍然算违规（投影重建时这一行会消失）。
       */
      const hasText = typeof msg.content === "string" && msg.content.length > 0;
      if (!hasText && msg.role === "assistant") {
        if (toolEventMessageIds.has(msgId)) return;
        violations.push({
          type: "VISIBLE_BUT_NOT_RECORDED",
          message:
            `Message ${msgId} 是无正文的 assistant 行，且事件日志里既没有文本事件也没有 tool_call/tool_result` +
            `（投影重建时这一行会消失）`,
          sessionId: sid,
          messageId: msgId,
        });
        return;
      }
      violations.push({
        type: "VISIBLE_BUT_NOT_RECORDED",
        message: `Message ${msgId} exists in message storage but has no event in the event log`,
        sessionId: sid,
        messageId: msgId,
      });
    };

    if (injected?.messages) {
      for (const msg of injected.messages) checkStoredMessage(msg as any);
    } else {
      /*
       * 逐页读（从新到旧；**不**回退整会话读）。失败向上抛：维护自检必须知道
       * "这次没读到"，不能把读失败当成"没有缺口"。
       */
      let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
      for (;;) {
        const page = await MessageStorage.listMessagesPage(sid, {
          limit: INVARIANT_PAGE_LIMIT,
          ...cursor,
        });
        for (const msg of page.items) checkStoredMessage(msg as any);
        if (!page.hasMore || page.items.length === 0) break;
        const first = page.items[0];
        cursor = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
      }
    }

    // 检查：事件日志中有但消息存储中没有的（更宽松 — 可能是尚未投影）
    for (const msgId of projectedMessageIds) {
      if (!storedMessageIds.has(msgId as string)) {
        violations.push({
          type: "RECORDED_BUT_NOT_VISIBLE",
          message: `Message ${msgId} has an event in the log but is not in message storage (may be pending projection)`,
          sessionId: sid,
          messageId: msgId,
        });
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

/**
 * R3-3.6: 检查工具调用配对完整性。
 *
 * 每个 tool_call 事件都应该有对应的 tool_result 事件。
 * 没有结果的 tool_call 是未完成的会话状态。
 *
 * 2026-12：改走**逐页**事件遍历（与 `checkVisibleRecordedInvariant` 同一个
 * `forEachEventPage`）：只需要 `toolCallId` 与 `seq`，逐页即弃，不再整会话读。
 */
async function checkToolCallPairingInvariant(
  sessionId: string,
  /** **注入数据**（第 143 波，B2）：理由同 `checkVisibleRecordedInvariant`。 */
  injected?: { events?: readonly MirrorEvent[] },
): Promise<InvariantCheckResult> {
  const violations: InvariantViolation[] = [];

  const pendingToolCalls = new Map<string, number>();

  await forEachEventPage(sessionId, injected, (evt) => {
    if (evt.type === "tool_call") {
      const toolCallId = (evt.payload as any)?.toolCallId;
      if (toolCallId) {
        pendingToolCalls.set(toolCallId, evt.seq);
      }
    }
    if (evt.type === "tool_result") {
      const toolCallId = (evt.payload as any)?.toolCallId;
      if (toolCallId) {
        pendingToolCalls.delete(toolCallId);
      }
    }
  });

  for (const [toolCallId, seq] of pendingToolCalls) {
    violations.push({
      type: "UNPAIRED_TOOL_CALL",
      message: `tool_call ${toolCallId} at seq ${seq} has no corresponding tool_result`,
      sessionId,
      seq,
    });
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

/**
 * 运行所有不变量检查（async：消息侧是分页读）。
 */
export async function runAllInvariants(
  sessionId?: string,
  /** **注入数据**（第 143 波，B2）：维护自检用它摆脱"必须先加载镜像"。 */
  injected?: { events?: readonly MirrorEvent[]; messages?: readonly unknown[] },
): Promise<InvariantCheckResult> {
  const violations: InvariantViolation[] = [];

  const visibleResult = await checkVisibleRecordedInvariant(sessionId, undefined, injected);
  violations.push(...visibleResult.violations);

  if (sessionId) {
    const pairingResult = await checkToolCallPairingInvariant(sessionId, injected);
    violations.push(...pairingResult.violations);
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
