/**
 * 段切换的**写入侧**（P0-3 / D1 / D3）—— 数据层实现。
 *
 * ## 为什么住在 `storage/`
 *
 * 它必须读**整个会话的时间线**才能算出 cutoff（新段保留哪几条），并且要一次写
 * 两条持久事实：epoch marker 消息 + `context_steward_decision` 事件。
 * 这两件事都属于数据层；决策规则（`decideEpochAction`）与 handoff 文本
 * （`buildSwitchHandoff`）是**纯函数**，留在 `core/context/segment-switch.ts`。
 *
 * ## 2026-12（P3 分页）：整份时间线 → keyset 流
 *
 * 旧实现 `listTimelineMessages(sessionId)` 把整条时间线读成数组，只为算三个数：
 * 总条数、最大段号、最近 keepCount 条。超大会话上这就是 OOM 根因。
 * 现在逐页（≤500）倒序扫描，只保留有界状态：
 * - 最近 `keepCount` 条（cutoff 与 handoff 需要）；
 * - 最近 `HANDOFF_RECENT_MAX` 条非 marker 消息（handoff 的"用户最近原话"）；
 * - 最早 8 条路径（handoff 的 Facts；分页前插，保持时间顺序）。
 *
 * 大会话上 handoff 的「本段共 N 条」仍用**真实总数**（`buildSwitchHandoff` 新增
 * `totalCount`），不把窗口长度冒充总数。
 */
import { createMessage } from "./message";
import * as MessageStorage from "./message";
import { getEventLog } from "./event-log";
import { nextCompactionMarkerId } from "../llm/compaction-budget";
import {
  buildContextEpochMetadata,
  readContextEpochOf,
  type ContextEpochMessageLike,
} from "../context/context-view";
import { buildSwitchHandoff, extractPathsFrom } from "../context/segment-switch";
import { buildThreadNotesDigest, latestThreadNoteId } from "../context/thread-notes";
import { markSessionSwitchFact } from "./display-state";

export interface SegmentSwitchResult {
  switched: boolean;
  epochId?: string;
  segmentSeq?: number;
  removed?: number;
  kept?: number;
  reason?: string;
}

export interface SegmentSwitchOptions {
  /** 换段后模型还看得到多少条最近消息（默认 20，与 compact 的保留数一致） */
  keepCount?: number;
  /** 注入 now（判据用） */
  now?: number;
  /** 记录决策事件（默认 true；判据可关） */
  recordEvent?: boolean;
}

/** 分页读的页大小（与 `messages.page` 硬上限一致） */
const TIMELINE_PAGE_LIMIT = 500;
/** handoff 只需要"用户最近原话"与少量路径：保留的最近消息窗口（有界） */
const HANDOFF_RECENT_MAX = 200;

type TimelineMessage = {
  id: string;
  role?: string;
  content?: unknown;
  timestamp?: number;
  metadata?: unknown;
};
const readEpoch = (m: TimelineMessage) => readContextEpochOf(m as unknown as ContextEpochMessageLike);

/**
 * 写入一个 `kind="switch"` 的 epoch（**不新建 Session、不删任何消息**）。
 *
 * 分页读是 async 的，因此本函数也是 async。调用方（loop）在压力触发点串行
 * `await`，仍然是"一次只切一个段"。
 */
export async function performSegmentSwitch(
  sessionId: string,
  options: SegmentSwitchOptions = {},
): Promise<SegmentSwitchResult> {
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const requestedKeep = Math.max(Math.floor(Number(options.keepCount) || 20), 1);

  let total = 0;
  let pages = 0;
  let maxSegmentSeq = 1;
  /** 最近 keepCount 条（倒序扫描 → 收集到的是新→旧，最后 reverse） */
  let keep: TimelineMessage[] = [];
  /** 最近非 marker 消息（handoff 用；有界窗口） */
  const humanRecent: TimelineMessage[] = [];
  /** 完整时间线里最早的 8 条路径（倒序扫描时逐页前插） */
  let paths: string[] = [];
  let keepNeed = requestedKeep;

  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  for (;;) {
    const page = await MessageStorage.listTimelinePage(sessionId, {
      limit: TIMELINE_PAGE_LIMIT,
      ...cursor,
    });
    if (pages === 0) {
      total = page.total;
      if (total === 0) return { switched: false, reason: "empty session" };
      keepNeed = Math.min(requestedKeep, total);
      /**
       * 没有可切的内容就不该写 marker：`timeline.length <= keepCount` 时"移出视图"是 0 条。
       * 回退压缩是正确处置（D3 的段边界必须真的切开）。
       */
      if (total <= keepNeed) return { switched: false, reason: "nothing to cut" };
    }
    pages += 1;
    const items = page.items as unknown as TimelineMessage[];
    /* 页内从新到旧：keep 只要最近 keepNeed 条 */
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const m = items[i];
      if (keep.length < keepNeed) keep.push(m);
      const epoch = readEpoch(m);
      if (epoch) {
        if (epoch.segmentSeq > maxSegmentSeq) maxSegmentSeq = epoch.segmentSeq;
        /* handoff 的"用户最近原话"要排除 marker 自己（见旧注释） */
        continue;
      }
      if (humanRecent.length < HANDOFF_RECENT_MAX) humanRecent.push(m);
    }
    /* 路径：本页时间升序抽，前插到更早页面之前（最终 = 最早 8 条） */
    if (paths.length < 8) {
      const pagePaths = extractPathsFrom(items as unknown as Array<{ content?: unknown }>);
      paths = [...pagePaths, ...paths].slice(0, 8);
    }
    if (!page.hasMore || items.length === 0) break;
    const first = items[0];
    const next = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
    if (cursor && cursor.beforeTimestamp === next.beforeTimestamp && cursor.beforeId === next.beforeId) {
      throw new Error("segment-switch: 时间线分页游标没有前进（分页契约异常）");
    }
    cursor = next;
  }

  keep = keep.slice().reverse();
  humanRecent.reverse();
  const cutoffMessageId = keep[0]?.id;
  if (!cutoffMessageId) return { switched: false, reason: "no cutoff message" };

  const segmentSeq = Math.max(1, maxSegmentSeq) + 1;

  const epochId = nextCompactionMarkerId("auto");
  /**
   * P1-1：把会话笔记摘要拼进 handoff **尾部**（untrusted）。
   *
   * 失败/没有笔记都必须**不阻断换段**：catch 后按空串继续，handoff 与旧版逐字一致
   * （"notes 不可用回退现有摘要"）。摘要上限见 `THREAD_NOTES_DIGEST_MAX_CHARS`（8KB）。
   */
  let notesDigest = "";
  try {
    notesDigest = buildThreadNotesDigest(sessionId);
  } catch (e) {
    console.warn("[segment-switch] 会话笔记摘要读取失败（handoff 回退为旧版内容）:", e);
  }
  const handoff = buildSwitchHandoff(
    humanRecent as unknown as Array<{ id: string; role?: string; content?: unknown; timestamp?: number }>,
    keep as unknown as Array<{ id: string; content?: unknown }>,
    segmentSeq,
    notesDigest,
    { totalCount: total, paths },
  );
  const metadata = buildContextEpochMetadata({
    epochId,
    cutoffMessageId,
    createdAt: now,
    removedCount: total - keep.length,
    keptCount: keep.length,
    trigger: "switch",
    kind: "switch",
    /* 显式给 seq：不要让 `compact-<ts>-<n>` 的尾号（进程内计数器）决定 epoch 新旧 */
    seq: segmentSeq,
    segmentSeq,
    /**
     * P1-2（24 §P1-2）：`handoffRef` / `notesRef` 只在**真的有对应内容**时写。
     *
     * - `handoffRef`：handoff 正文就写在这条 marker 里 ⇒ 指向它自己的 id；
     * - `notesRef`：本会话最新一条笔记的 id（`notes_read id=<id>` 可回读全文）。
     *   没有笔记 ⇒ 不写（契约是「缺省 = 没有这个引用」，不是空串占位）。
     */
    handoffRef: epochId,
    notesRef: latestThreadNoteId(sessionId),
  });
  if (!metadata) return { switched: false, reason: "epoch metadata rejected" };

  /**
   * ## 先写「换过段 = yes」，再写 marker（2026-12）
   *
   * 两次持久化不可能原子。如果先写 marker 再写 yes，崩溃窗口是：
   * marker 已落盘、yes 没落盘，而库里原本是 `no` ⇒ 下次读按模型投影 ⇒ **旧段静默消失**。
   * 反过来先写 yes 的窗口是：yes 已落盘、marker 没落盘 ⇒ 读完整时间线（多看到、不丢段）。
   * 两个方向代价不对称，所以 yes 必须先落。
   *
   * - `unsupported`（旧引擎没有 display_state 命令）：读侧同样是 unknown ⇒ 扫描兜底，
   *   不会误判成 no，**允许继续换段**；
   * - `failed`：放弃写 marker（没有 marker 的 yes 只是"多看到"，写 marker 却可能留下
   *   无法证明的 no）—— 让调用方重试，而不是制造一个可能丢段的窗口。
   */
  const switchEpoch = readContextEpochOf({
    id: epochId,
    metadata,
  } as unknown as ContextEpochMessageLike);
  if (switchEpoch) {
    const state = await markSessionSwitchFact(sessionId, switchEpoch);
    if (state === "failed") {
      return { switched: false, reason: "display state write failed" };
    }
  }

  createMessage(
    { id: epochId, role: "user", content: handoff, timestamp: now - 1, status: "done", metadata },
    sessionId,
  );

  if (options.recordEvent !== false) {
    try {
      getEventLog().append(sessionId, "context_steward_decision", {
        action: "switch",
        epochId,
        segmentSeq,
        cutoffMessageId,
        removedCount: total - keep.length,
        keptCount: keep.length,
        at: now,
      });
    } catch (e) {
      /* 事件是诊断面：写不进去不影响切换本身，但必须留痕（不静默） */
      console.warn("[segment-switch] steward_decision 事件未写入:", e);
    }
  }

  return {
    switched: true,
    epochId,
    segmentSeq,
    removed: total - keep.length,
    kept: keep.length,
  };
}
