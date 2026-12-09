/**
 * 流式消息写入缓冲（P0 存储止血）。
 *
 * ## 为什么需要它
 *
 * `executor.ts` 曾在每个 `text_delta` / `reasoning_delta` 上调用
 * `MessageStorage.updateMessage()`。而 `updateMessage` 会：
 * 1. 追加一条**完整消息快照**到权威 JSONL；
 * 2. 更新 SQLite 消息索引；
 * 3. 在正文变化时重写 FTS。
 *
 * 一条长回复因此产生 O(n²) 的日志写入和大量索引/FTS 写。后台会话、委派、
 * Goal 阶段都会走这条路径，最终把 Rust 存储的单写者队列堵满，连
 * `settings.set` / `events.append` 都开始 60 秒超时。
 *
 * ## 这里的语义
 *
 * - 同一消息的 `content` / `reasoning` 在 {@link STREAMING_MESSAGE_FLUSH_MS}
 *   窗口内合并，只落**最后一次**；
 * - flush 时仍然走 `updateMessage()`，所以 JSONL 权威、索引、事件等既有语义不变；
 * - 工具边界、迭代定稿、回合结束必须显式 `flush`，不能只依赖定时器；
 * - 最终 `status:"done"` 由调用方直接写，不经过本缓冲。
 *
 * ## 为什么放在独立模块
 *
 * 调用方只需要知道“流式内容先缓冲、边界再 flush”，不需要知道底层是 JSONL、
 * SQLite 还是未来的 projector。后续 P1 换成日志/投影实现时，这个 API 不变。
 */

import type { Message } from "../../store";
import { updateMessage } from "./message";
import { reportPersistFailure } from "./persist-failure";
import { registerSessionLogDrainHook } from "./session-jsonl";

/** 流式正文合并窗口。足够小，崩溃最多丢一个窗口；足够大，避免逐 chunk 写盘。 */
export const STREAMING_MESSAGE_FLUSH_MS = 300;

interface PendingMessageUpdate {
  update: Partial<Message>;
  timer: ReturnType<typeof setTimeout> | null;
}

const pending = new Map<string, PendingMessageUpdate>();

function writeNow(id: string, update: Partial<Message>): void {
  try {
    updateMessage(id, update);
  } catch (e) {
    reportPersistFailure(
      "message.streamingBuffer",
      e,
      `会话消息 ${id} 的流式内容未写入（下一次 flush 或定稿会再试）`,
    );
  }
}

function armTimer(id: string): void {
  const entry = pending.get(id);
  if (!entry) return;
  // 固定上限等待：持续输出时也必须每 STREAMING_MESSAGE_FLUSH_MS 落一次，
  // 不能每来一个 delta 就重置定时器（否则连续流式会一直不落盘）。
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    const latest = pending.get(id);
    if (!latest) return;
    pending.delete(id);
    writeNow(id, latest.update);
  }, STREAMING_MESSAGE_FLUSH_MS);
  // Node 测试/关闭流程不应被一个待 flush 的定时器无限挂住。
  (entry.timer as { unref?: () => void }).unref?.();
}

/**
 * 合并一次流式更新。只用于 `content` / `reasoning` 这类高频字段；
 * `status:"done"` 等定稿写入必须直接走 `updateMessage`。
 */
export function bufferStreamingMessageUpdate(id: string, update: Partial<Message>): void {
  if (!id) return;
  const existing = pending.get(id);
  if (existing) {
    existing.update = { ...existing.update, ...update };
  } else {
    pending.set(id, { update: { ...update }, timer: null });
  }
  armTimer(id);
}

/** 立即落盘一条消息的待写内容；不存在待写项时是 no-op。 */
export function flushStreamingMessageUpdate(id: string | null | undefined): void {
  if (!id) return;
  const entry = pending.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  pending.delete(id);
  writeNow(id, entry.update);
}

/** 落盘所有待写消息（回合收尾/异常兜底用）。 */
export function flushAllStreamingMessageUpdates(): void {
  for (const id of [...pending.keys()]) flushStreamingMessageUpdate(id);
}

/** 仅测试用：当前待写消息数。 */
export function __pendingStreamingMessageCount(): number {
  return pending.size;
}

/** 仅测试用：清空待写队列且不写盘。 */
export function __resetStreamingMessageBufferForTests(): void {
  for (const entry of pending.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  pending.clear();
}

/**
 * 任何 `flushSessionLogWrites(sessionId?)` 都先排空本缓冲。
 * 这样退出、压缩、裁剪、上下文迁移不需要各自记得“还有一个消息 buffer”。
 */
registerSessionLogDrainHook(() => {
  // buffer 的 key 是 messageId，而调用方传的是 sessionId；不能把 sessionId 当 messageId。
  // 缓冲只保存极短窗口，统一排空所有待写项，保证按会话 flush 也不会漏。
  flushAllStreamingMessageUpdates();
});
