/**
 * 维护入口（完整历史面板「回滚到旧版」，二次确认）：一次性回滚迁移。
 *
 * 一次性回滚迁移：检查点 → 旧版 `hidden` 视图。
 *
 * 只在需要退回旧版本时由维护动作显式调用；**不是日常开关**。
 * 规则：
 * - 取该会话最新 epoch 的 `cutoffMessageId`；
 * - cutoff 之前的消息写 `hidden=1`（保留 marker 与 cutoff 之后）；
 * - 不写墓碑、不删正文；旧版本按可见视图运行，新版本仍按 cutoff 运行；
 * - `dryRun` 只统计，不写。
 *
 * ## 2026-12（R3，无界会话收尾）：整份时间线 → keyset 分页
 *
 * 旧实现 `const timeline = listTimelineMessages(sessionId)` 把**整条时间线**
 * 读进内存（日志镜像合并 + 全量排序 + cutoff 投影），只为了拿三样东西：
 * 「最新 epoch」「cutoff 在时间线上的位置」「cutoff 之前的行」。20k 行的会话
 * 在回滚维护里因此常驻整份正文。
 *
 * 现在分两趟、每趟最多一页（≤ `MAX_MESSAGE_PAGE_LIMIT` 条）：
 * 1. 从新到旧分页扫一遍，只收 **marker 行**（带 `metadata.contextEpoch` 的行，
 *    数量与压缩次数同阶，极小）；非 marker 页读完即丢；
 * 2. 从新到旧再扫一遍找 cutoff：命中后**同页更旧的行 + 更旧的页**逐行写
 *    `hidden=1`，不再物化。
 *
 * `candidates` / `hidden` 与旧 `slice(0, cutoffIndex)` 同一集合（见下面的并列说明）。
 *
 * ⚠️ **同毫秒并列**：旧实现按「消息在合并数组里的插入顺序」切，分页读按
 * `(timestamp, id)` keyset 切 —— 两者只在「与 cutoff 精确同毫秒」的极少数行上
 * 可能有先后差异（消息时间戳来自毫秒时钟，且回滚只改可见性、不改数据）。
 * 这是为「不物化整条时间线」付出的已知代价，记录在此，不假装等价。
 */
import { MAX_MESSAGE_PAGE_LIMIT, listTimelinePage, updateMessage } from "./message";
import {
  readContextEpochOf,
  readLatestContextEpoch,
  type ContextEpochMessageLike,
} from "../context/context-view";

const ROLLBACK_PAGE_LIMIT = MAX_MESSAGE_PAGE_LIMIT;

interface TimelineRow {
  id: string;
  timestamp: number;
  hidden?: number | null;
}

export interface ContextRollbackReport {
  sessionId: string;
  epochId: string | null;
  cutoffMessageId: string | null;
  /** cutoff 之前、需要隐藏的消息数 */
  candidates: number;
  /** 实际写入 hidden=1 的条数 */
  hidden: number;
  /** 写入失败条数 */
  failed: number;
  dryRun: boolean;
}

/** 从一页里取「更旧」的游标（页内时间升序，首行即本页最旧）。 */
function olderCursorOf(page: { items: TimelineRow[] }): { beforeTimestamp: number; beforeId: string } | null {
  const oldest = page.items[0];
  if (!oldest) return null;
  return { beforeTimestamp: oldest.timestamp, beforeId: oldest.id };
}

/**
 * 分页扫整条时间线，只留 **marker 行**（带 `metadata.contextEpoch` 的行）。
 *
 * 只收 marker：`selectLatestContextEpoch` 的判据只看这些行，其它行的正文
 * 整页读完即丢。`markerBlocks` 按「旧→新」拼回，保证数组顺序与
 * `listTimelineMessages` 一致（createdAt/seq 并列时才会用到位置）。
 */
async function collectEpochMarkers(sessionId: string): Promise<ContextEpochMessageLike[]> {
  const markerBlocks: ContextEpochMessageLike[][] = [];
  let cursor: { beforeTimestamp?: number; beforeId?: string } = {};
  for (;;) {
    const page = await listTimelinePage(sessionId, { limit: ROLLBACK_PAGE_LIMIT, ...cursor });
    const block: ContextEpochMessageLike[] = [];
    for (const message of page.items) {
      // `readContextEpochOf` 与生产读侧同一个解析器：id 前缀 + metadata 同时成立才算
      if (readContextEpochOf(message as ContextEpochMessageLike)) {
        block.push(message as ContextEpochMessageLike);
      }
    }
    if (block.length > 0) markerBlocks.push(block);
    if (!page.hasMore) break;
    const next = olderCursorOf(page);
    if (!next) break;
    cursor = next;
  }
  // 分页从新到旧 ⇒ 反过来拼才是数组顺序（旧→新）
  return markerBlocks.reverse().flat();
}

export async function rollbackSessionToClassicHidden(
  sessionId: string,
  opts: { dryRun?: boolean } = {},
): Promise<ContextRollbackReport> {
  const dryRun = opts.dryRun === true;
  const report: ContextRollbackReport = {
    sessionId,
    epochId: null,
    cutoffMessageId: null,
    candidates: 0,
    hidden: 0,
    failed: 0,
    dryRun,
  };
  if (!sessionId) return report;

  // 第 1 趟：只收 marker 行（小）。没有 epoch 就结束 —— 一行正文都不必留。
  const markers = await collectEpochMarkers(sessionId);
  const epoch = readLatestContextEpoch(markers as ContextEpochMessageLike[]);
  if (!epoch) return report;
  report.epochId = epoch.epochId;
  report.cutoffMessageId = epoch.cutoffMessageId;

  /**
   * 第 2 趟：从新到旧找 cutoff。命中后：
   * - 同一页里**更旧**的行先处理（页内升序：命中行之前的都早于 cutoff）；
   * - 之后每一页整页都早于 cutoff，逐行处理。
   *
   * 不命中（cutoff 不在时间线里）⇒ 与旧实现一样 candidates=0、不写任何一行。
   */
  const hide = (message: TimelineRow): void => {
    if (message.id === epoch.epochId) return; // marker 自己永远不隐藏（旧语义）
    report.candidates += 1;
    if (dryRun) return;
    if (Number(message.hidden ?? 0) === 1) return;
    try {
      updateMessage(message.id, { hidden: 1 } as never);
      report.hidden += 1;
    } catch {
      report.failed += 1;
    }
  };

  let cursor: { beforeTimestamp?: number; beforeId?: string } = {};
  let found = false;
  for (;;) {
    const page = await listTimelinePage(sessionId, { limit: ROLLBACK_PAGE_LIMIT, ...cursor });
    const rows = page.items as TimelineRow[];
    if (!found) {
      const at = rows.findIndex((row) => row.id === epoch.cutoffMessageId);
      if (at < 0) {
        if (!page.hasMore) return report; // 扫到最旧也没找到：cutoff 不在时间线里
        const next = olderCursorOf(page);
        if (!next) return report;
        cursor = next;
        continue;
      }
      found = true;
      for (let i = 0; i < at; i += 1) hide(rows[i]);
    } else {
      for (const row of rows) hide(row);
    }
    if (!page.hasMore) return report;
    const next = olderCursorOf(page);
    if (!next) return report;
    cursor = next;
  }
}
