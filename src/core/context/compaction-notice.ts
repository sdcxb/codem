/**
 * 自动压缩的“用户可见提醒”节拍器。
 *
 * ## 用户要求（2026-12-23）
 *
 * 普通压缩应当**无感**：它只是内部维护上下文的动作，不应该每次压缩都弹横幅、
 * 打断当前任务。只有压缩已经发生多次、较早细节被摘要替代得足够多时，才提醒一次；
 * 提醒之后重新计数，后续普通压缩继续静默，直到下一次“关键压缩”。
 *
 * ## 为什么用**每 5 次成功压缩**作为关键点
 *
 * - 单次压缩是正常生命周期，提醒只会制造噪声；
 * - 连续多次后，模型丢失的原始细节已经具有累积性，用户应该知道“回答可能开始漏上下文”；
 * - 每 5 次是一个容易理解、频率足够低的固定节拍。记录按**会话**隔离，并持久化到
 *   settings，进程重启后不会从 0 重新计数、导致提醒提前出现。
 *
 * ⚠️ 只数**成功移除了消息的自动压缩**（`compaction_end` 且 `removed > 0`）。
 * 被跳过、手动压缩（用户自己点的，已有面板反馈）、压缩失败都不计入。
 */

import { getSettingJSON, setSettingJSON } from "../storage/settings";

export const COMPACTION_NOTICE_EVERY = 5;
const COUNTS_KEY = "codem-compaction-notice-counts";
const MAX_TRACKED_SESSIONS = 64;

export interface CompactionNoticeDecision {
  /** 是否到了“关键压缩”节拍（此次应提示一次） */
  critical: boolean;
  /** 下一次计数起点（critical 时为 0，否则为当前累计） */
  nextCount: number;
  /** 若 critical，表示刚刚累计到第几次 */
  reached: number;
  every: number;
}

/**
 * 纯计数推进：输入“上次提醒后已成功压缩的次数”，输出下一步。
 * 不读写存储，方便独立判据。
 */
export function advanceCompactionNotice(
  current: number,
  every: number = COMPACTION_NOTICE_EVERY,
): CompactionNoticeDecision {
  const safeEvery = Math.max(1, Math.floor(Number(every) || COMPACTION_NOTICE_EVERY));
  const safeCurrent = Math.max(0, Math.floor(Number(current) || 0));
  const reached = safeCurrent + 1;
  if (reached >= safeEvery) {
    return { critical: true, nextCount: 0, reached, every: safeEvery };
  }
  return { critical: false, nextCount: reached, reached, every: safeEvery };
}

type Counts = Record<string, number>;

function readCounts(): Counts {
  try {
    const raw = getSettingJSON<Counts>(COUNTS_KEY, {});
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Counts = {};
    for (const [sessionId, value] of Object.entries(raw)) {
      const n = Math.floor(Number(value));
      if (sessionId && Number.isFinite(n) && n > 0) out[sessionId] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function writeCounts(counts: Counts): void {
  try {
    setSettingJSON(COUNTS_KEY, counts);
  } catch {
    // 计数写失败不能影响压缩本身；最坏情况是下次提醒提前一点。
  }
}

/** 读取某会话当前累计（诊断/判据用）。 */
export function readCompactionNoticeCount(sessionId: string): number {
  if (!sessionId) return 0;
  return readCounts()[sessionId] ?? 0;
}

/**
 * 记录一次成功自动压缩。到达节拍时返回 `critical=true` 并清零该会话的计数，
 * 实现“提示一次 → 后续再次无感 → 下一次关键压缩再提示”。
 */
export function recordAutomaticCompaction(
  sessionId: string,
  every: number = COMPACTION_NOTICE_EVERY,
): CompactionNoticeDecision {
  if (!sessionId) {
    return { critical: false, nextCount: 0, reached: 0, every };
  }
  const counts = readCounts();
  const current = counts[sessionId] ?? 0;
  const decision = advanceCompactionNotice(current, every);

  if (decision.critical) {
    delete counts[sessionId];
  } else {
    counts[sessionId] = decision.nextCount;
  }

  // 防止跨会话条目无限增长：只保留最近写入的若干会话（JS Map 保持插入顺序）。
  const entries = Object.entries(counts);
  if (entries.length > MAX_TRACKED_SESSIONS) {
    for (const [key] of entries.slice(0, entries.length - MAX_TRACKED_SESSIONS)) {
      delete counts[key];
    }
  }
  writeCounts(counts);
  return decision;
}

/** 清空一个会话的计数（会话删除/测试隔离用）。 */
export function resetCompactionNoticeCount(sessionId: string): void {
  if (!sessionId) return;
  const counts = readCounts();
  if (!(sessionId in counts)) return;
  delete counts[sessionId];
  writeCounts(counts);
}
