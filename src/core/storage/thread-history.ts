/**
 * Thread History 的**数据层实现**（P0-2）：检索 / 回读 / 分段 / 分隔锚点 / 诊断。
 *
 * ## 为什么住在 `storage/`（而不是工具里）
 *
 * 这些操作都必须读**整个会话的时间线**。`no-sync-mirror-reads` 的边界是
 * 「整会话同步读只许出现在数据层」—— 之前的写法是让工具直接调 `listTimelineMessages`，
 * 再给那个调用点起一个"语义别名"来躲开门禁的名字匹配。那是**改名逃出统计**，
 * 不是架构：业务层照样拿着整份时间线。
 *
 * ## 2026-12（超大会话架构 P3）：整份数组 → 分页流
 *
 * 本文件原来每个出口都先 `listTimelineMessages(sessionId)` 把**整条时间线**读成数组，
 * 再交给纯函数。几十万条的会话上这一步就是渲染进程 OOM 的根因。
 *
 * 现在所有出口都只经 `MessageStorage.listTimelinePage` / `listMessagesPage` 的
 * keyset 分页（页大小 ≤ 500），**内存 O(页 + 出口本身)**：
 *
 * - 分段/诊断：单趟倒序扫描，只保留「每段的边界与计数」（段数是输出本身要的）；
 * - 检索：两趟（先数 switch 标记、再检索），命中只保留最早 `limit` 条（窗口有界）；
 * - 按 id / 按段回读：扫描时只保留 before/after/段内上限大小的滚动窗口；
 * - 分隔锚点：分页收集可见 id（只留 id）+ 倒序扫描时间线；
 * - `currentSegmentInfo`：完整分页扫描后按 `createdAt/seq` 选最新 epoch（与
 *   `readLatestContextEpoch` 同一口径），不再要求整份数组。
 *
 * 导出函数因此**全部是 async**（调用方必须 await）。纯函数仍在
 * `core/context/thread-history.ts`，不在这里重复实现。
 */
import * as MessageStorage from "./message";
import { getStoragePort, hasStoragePort } from "./port";
import { readContextEpochOf, type ContextEpochMessageLike } from "../context/context-view";
import {
  searchThreadHistory,
  type ThreadHistoryHit,
  type ThreadHistoryMessageLike,
  type ThreadSegment,
  type ThreadHistoryWindow,
} from "../context/thread-history";

/**
 * 时间线消息 = 纯函数层声明的形状（含 `toolCalls`）。
 *
 * 为什么直接别名而不是再抄一份：抄一份就等于"工具结果在哪"有两处定义 —— 只要一份漂移，
 * 检索/回读就会悄悄退回"只搜 content"（正是这轮要补的高优先级缺口）。
 */
type TimelineMessage = ThreadHistoryMessageLike;

const readEpoch = (m: TimelineMessage) => readContextEpochOf(m as unknown as ContextEpochMessageLike);

/** 时间线分页读的页大小（引擎硬上限 500；显式写死，避免"漏传 = 全量"） */
export const TIMELINE_PAGE_LIMIT = 500;

/**
 * 倒序逐页扫过完整时间线（**唯一**的整会话读入口）。
 *
 * 引擎分页是 keyset「从新到旧」：首次调用返回最新一页（页内时间升序），之后用本页
 * 最旧一条 `(timestamp,id)` 作游标取更早一页。`page.total` 是完整时间线行数
 * （`include_hidden=true`），调用方不需要自己数就能拿到真实总数。
 *
 * 内存：每次只持有一页；`visit` 只应保留出口需要的有界状态。
 */
async function scanTimelineDesc(
  sessionId: string,
  visit: (items: TimelineMessage[], ctx: { offsetFromEndStart: number; total: number; pageIndex: number }) => void,
  opts: { includeToolCalls?: boolean } = {},
): Promise<{ total: number; pages: number; scanned: number }> {
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let total = 0;
  let pages = 0;
  let scanned = 0;
  for (;;) {
    const page = await MessageStorage.listTimelinePage(sessionId, {
      limit: TIMELINE_PAGE_LIMIT,
      includeToolCalls: opts.includeToolCalls === true,
      ...cursor,
    });
    if (pages === 0) total = page.total;
    const items = page.items as unknown as TimelineMessage[];
    pages += 1;
    visit(items, { offsetFromEndStart: scanned, total, pageIndex: pages });
    scanned += items.length;
    if (!page.hasMore || items.length === 0) break;
    const first = items[0];
    const next = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
    if (cursor && cursor.beforeTimestamp === next.beforeTimestamp && cursor.beforeId === next.beforeId) {
      /* 游标不前进会死循环；宁可报错也不静默截断 */
      throw new Error("thread-history: 时间线分页游标没有前进（分页契约异常）");
    }
    cursor = next;
  }
  return { total, pages, scanned };
}

/** 倒序扫描，只数 switch 标记（检索/按段回读的第一趟；不保留正文） */
async function countSwitches(sessionId: string): Promise<{ total: number; switches: number }> {
  let switches = 0;
  const { total } = await scanTimelineDesc(sessionId, (items) => {
    for (const m of items) {
      if (readEpoch(m)?.kind === "switch") switches += 1;
    }
  });
  return { total, switches };
}

/**
 * 用同一个查询问 SQLite FTS（Rust 侧有 CJK 切分；只读）。
 *
 * 不接管/不支持/查询失败时返回空集合 —— 调用方仍会走逐字检索，绝不因为索引不可用
 * 就宣称“历史里没有”。FTS 只覆盖正文；工具结果/参数不在索引里，所以逐字扫描保留。
 */
async function ftsMatchedMessageIds(
  sessionId: string,
  query: string,
  max: number,
): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    if (!hasStoragePort()) return ids;
    const data = getStoragePort().data as unknown as {
      query?: <T>(
        cmd: string,
        params?: Record<string, unknown>,
        opts?: { limit?: number },
      ) => Promise<T>;
    };
    if (typeof data.query !== "function") return ids;
    const cap = Math.min(200, Math.max(50, max * 4));
    const page = await data.query<{ items?: Array<{ message_id?: unknown }> }>(
      "fts.search",
      { session_id: sessionId, query, limit: cap },
      { limit: cap },
    );
    for (const item of page?.items ?? []) {
      const id = String(item?.message_id ?? "");
      if (id) ids.add(id);
    }
  } catch {
    /* 索引不可用/降级：保留逐字检索，不能让检索工具本身报错 */
  }
  return ids;
}

/**
 * 检索命中（有界；`limit` 已由调用方夹取）。
 *
 * 检索面 = 正文 + 工具结果 + 工具请求侧（见 `context/thread-history.ts::searchThreadHistory`）；
 * `segmentSeq` 传了就只搜那一段（25 号文 §4.5 的 `segment?` 参数）。
 *
 * ## 为什么两趟
 *
 * 命中要标出 `segmentSeq`（= 前面出现过几个 switch + 1）。倒序扫描时"前面"是还没
 * 扫到的部分，所以第一趟只数 switch（不保留正文），第二趟才知道每条消息的段号：
 * `seq = totalSwitches - switchesNewerThan(this) - (自己是否 switch) + 1`。
 *
 * 内存 O(页 + limit)；命中按时间顺序保留**最早** `limit` 条（与旧的整数组实现一致）。
 */
export async function searchHistoryFor(
  sessionId: string,
  query: string,
  limit: number,
  segmentSeq?: number,
): Promise<ThreadHistoryHit[]> {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (!query.trim() || max === 0) return [];
  const [{ switches: totalSwitches }, ftsMatchedIds] = await Promise.all([
    countSwitches(sessionId),
    ftsMatchedMessageIds(sessionId, query, max),
  ]);
  const onlySegment =
    typeof segmentSeq === "number" && Number.isFinite(segmentSeq) ? Math.floor(segmentSeq) : null;
  /** 命中（时间升序）；倒序扫描 ⇒ 每页命中**前插**，保持"最早 limit 条" */
  let hits: ThreadHistoryHit[] = [];
  let switchesSeenNewer = 0;
  await scanTimelineDesc(
    sessionId,
    (items) => {
      const pageHits: ThreadHistoryHit[] = [];
      /* 页内从新到旧：先算新消息的 seq，再算旧的 */
      const seqs = new Array<number>(items.length).fill(1);
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const isSwitch = readEpoch(items[i])?.kind === "switch";
        const switchesBefore = totalSwitches - switchesSeenNewer - (isSwitch ? 1 : 0);
        seqs[i] = switchesBefore + 1;
        if (isSwitch) switchesSeenNewer += 1;
      }
      for (let i = 0; i < items.length; i += 1) {
        if (onlySegment !== null && seqs[i] !== onlySegment) continue;
        const hit = searchThreadHistory([items[i]], query, 1, readEpoch, { ftsMatchedIds })[0];
        if (!hit) continue;
        pageHits.push({ ...hit, segmentSeq: seqs[i] });
      }
      hits = [...pageHits, ...hits].slice(0, max);
    },
    { includeToolCalls: true },
  );
  return hits;
}

/** 按 id 回读一条消息及其邻域；`null` = 不在时间线里 */
export async function readHistoryFor(
  sessionId: string,
  id: string,
  before: number,
  after: number,
): Promise<ThreadHistoryWindow | null> {
  const beforeCount = Math.max(0, Math.floor(Number(before) || 0));
  const afterCount = Math.max(0, Math.floor(Number(after) || 0));
  let total = 0;
  let index = -1;
  let targetFound = false;
  /** 目标消息本身（窗口必须包含它，不能只给邻域） */
  let targetMessage: TimelineMessage | null = null;
  let switchesOlderThanTarget = 0;
  /** 目标**之后**（更新）的滚动窗口：越晚遇到的越靠近目标 */
  const newer: TimelineMessage[] = [];
  /** 目标**之前**（更旧）的消息：按遇到顺序（从近到远） */
  const older: TimelineMessage[] = [];

  await scanTimelineDesc(
    sessionId,
    (items, { offsetFromEndStart, total: pageTotal }) => {
      total = pageTotal;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const m = items[i];
        if (!targetFound) {
          const epoch = readEpoch(m);
          const isTarget =
            String(m.id) === id ||
            (typeof (epoch as { epochId?: unknown } | null)?.epochId === "string" &&
              (epoch as { epochId?: string }).epochId === id);
          if (isTarget) {
            targetFound = true;
            targetMessage = m;
            const offset = offsetFromEndStart + (items.length - 1 - i);
            index = total - 1 - offset;
            continue;
          }
          if (afterCount > 0) {
            newer.push(m);
            /* 只留离目标最近的 afterCount 条（丢弃更早/更新的） */
            if (newer.length > afterCount) newer.shift();
          }
          continue;
        }
        const epoch = readEpoch(m);
        if (epoch?.kind === "switch") switchesOlderThanTarget += 1;
        if (older.length < beforeCount) older.push(m);
      }
    },
    { includeToolCalls: true },
  );
  if (!targetFound || targetMessage === null) return null;
  return {
    index,
    segmentSeq: switchesOlderThanTarget + 1,
    /* older 是"从近到远"收集的；newer 是"从新到旧"收集的 —— 两侧都翻正，目标夹在中间 */
    messages: [...older.reverse(), targetMessage, ...newer.reverse()],
    truncatedBefore: index < beforeCount,
    truncatedAfter: total - index - 1 < afterCount,
  };
}

/**
 * 按段读取整段原文（`segmentSeq` 从 1 开始）。
 *
 * 上限由调用方夹取并**如实披露**（`truncatedAfter`）；`null` = 没有这一段。
 *
 * 两趟：第一趟数 switch 得到段总数（段号从 1 = 最旧开始），第二趟倒序扫到目标段，
 * 用**定长滚动缓冲**留下该段最早的 `maxMessages` 条（内存 O(maxMessages)）。
 */
export async function readSegmentFor(
  sessionId: string,
  segmentSeq: number,
  maxMessages: number,
): Promise<ThreadHistoryWindow | null> {
  const target = Number.isFinite(segmentSeq) ? Math.floor(segmentSeq) : 0;
  if (target < 1) return null;
  const cap = Number.isFinite(maxMessages) ? Math.max(1, Math.floor(maxMessages)) : 1;
  const { total, switches } = await countSwitches(sessionId);
  const totalSegments = switches + 1;
  if (target > totalSegments) return null;
  /** 倒序下目标段是第几段（1 = 最新段） */
  const segmentsFromNewest = totalSegments - target + 1;

  let currentSegmentFromNewest = 1;
  let buffer: TimelineMessage[] = [];
  let segmentMessageCount = 0;
  let startOffset = -1;
  let result: ThreadHistoryWindow | null = null;

  const finishSegment = (): void => {
    result = {
      index: total - 1 - startOffset,
      segmentSeq: target,
      messages: buffer,
      truncatedBefore: false,
      truncatedAfter: segmentMessageCount > cap,
    };
  };

  await scanTimelineDesc(
    sessionId,
    (items, { offsetFromEndStart }) => {
      if (result) return;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const m = items[i];
        const offset = offsetFromEndStart + (items.length - 1 - i);
        const isSwitch = readEpoch(m)?.kind === "switch";
        if (currentSegmentFromNewest === segmentsFromNewest) {
          segmentMessageCount += 1;
          if (isSwitch) {
            /* marker 是目标段的第一条（最旧），窗口必须包含它 */
            startOffset = offset;
            buffer = [m, ...buffer].slice(0, cap);
            finishSegment();
            return;
          }
          buffer = [m, ...buffer].slice(0, cap);
          continue;
        }
        /* 更新段：遇到 switch 即进入下一（更旧）段 */
        if (isSwitch) currentSegmentFromNewest += 1;
      }
    },
    { includeToolCalls: true },
  );

  if (result) return result;
  /* 目标是最旧的段：它没有更旧的 switch marker 作边界 */
  if (currentSegmentFromNewest === segmentsFromNewest && segmentMessageCount > 0) {
    startOffset = total - 1;
    return {
      index: 0,
      segmentSeq: target,
      messages: buffer,
      truncatedBefore: false,
      truncatedAfter: segmentMessageCount > cap,
    };
  }
  return null;
}

/** 分段（switch 换段、compact 不换段） */
export async function segmentsFor(sessionId: string): Promise<{ segments: ThreadSegment[]; messageCount: number }> {
  type RevSegment = {
    epochs: ThreadSegment["epochs"];
    /** 段内最旧一条的倒序偏移 */
    startOffset: number;
    /** 段内最新一条的倒序偏移（-1 = 空段） */
    endOffset: number;
    messageCount: number;
    toolResultCount: number;
  };
  /** 倒序收集的段（newest → oldest） */
  const rev: RevSegment[] = [];
  let current: RevSegment = { epochs: [], startOffset: -1, endOffset: -1, messageCount: 0, toolResultCount: 0 };
  let total = 0;

  await scanTimelineDesc(
    sessionId,
    (items, { offsetFromEndStart, total: pageTotal }) => {
      total = pageTotal;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const m = items[i];
        const offset = offsetFromEndStart + (items.length - 1 - i);
        const epoch = readEpoch(m);
        if (epoch?.kind === "switch") {
          /*
           * marker 自己属于**新段**的第一条：先计入当前段，再结算当前段。
           * 倒序扫描下先遇到的段是较新的段，最后整体反转。
           */
          current.startOffset = offset;
          current.messageCount += 1;
          current.toolResultCount += toolResultCountOf(m);
          current.epochs.push({ ...(epoch as NonNullable<typeof epoch>) });
          rev.push(current);
          current = {
            epochs: [],
            startOffset: -1,
            /* 更旧段的最新一条在 marker 的下一条（offset + 1） */
            endOffset: offset + 1,
            messageCount: 0,
            toolResultCount: 0,
          };
          continue;
        }
        if (current.endOffset < 0) current.endOffset = offset;
        current.messageCount += 1;
        if (epoch) current.epochs.push({ ...(epoch as NonNullable<typeof epoch>) });
        current.toolResultCount += toolResultCountOf(m);
      }
    },
    { includeToolCalls: true },
  );
  if (current.messageCount > 0 && current.startOffset < 0) {
    /* 最旧的段没有更旧的 switch marker 作边界：它的起点就是时间线最旧一条 */
    current.startOffset = total - 1;
  }
  rev.push(current);
  /*
   * 空段只会出现在「时间线第一条就是 switch marker」的情形（段号 1 没有消息）。
   * 纯函数层给的坐标是 startIndex=0 / endIndex=-1。
   */
  const segments: ThreadSegment[] = rev
    .reverse()
    .map((s, i) => {
      const empty = s.messageCount === 0;
      return {
        segmentSeq: i + 1,
        /* 倒序收集时 epoch 是新→旧，翻正成时间升序 */
        epochs: s.epochs.reverse(),
        startIndex: empty ? 0 : total - 1 - s.startOffset,
        endIndex: empty ? -1 : total - 1 - s.endOffset,
        messageCount: s.messageCount,
        toolResultCount: s.toolResultCount,
      };
    });
  return { segments, messageCount: total };
}

/**
 * **段分隔卡的锚点**（P0-4 / FAIL 9）。
 *
 * 对每个 switch marker，在时间线上向后找**第一条仍然在 ContextView 里的消息**。
 *
 * 超大会话：可见 id 用分页收集（**只留 id**，不留正文）；时间线倒序扫描时，
 * 每遇到一个 switch marker，就用"目前见过的最近可见候选"作锚点（倒序扫描下，
 * 最后见到的可见消息就是 marker 之后**最早**的那条）。
 */
export async function segmentDividerAnchors(
  sessionId: string,
): Promise<Array<{ segmentSeq: number; anchorMessageId: string }>> {
  /**
   * ContextView 的可见性 = `applyContextCutoff` 的结果：
   * 「最新 marker + cutoff 起的后缀（去掉 marker 自身）」且不含 compressed-hidden。
   *
   * 分页口径下要两件事：① 最新 epoch（拿到 marker / cutoff id）；② 非 hidden 的行 id。
   * 两者都用有界分页拿（`visible` 只留 id）。
   */
  let latest: { epochId: string; cutoffMessageId: string; createdAt: number; seq: number } | null = null;
  await scanTimelineDesc(sessionId, (items) => {
    for (const m of items) {
      const epoch = readEpoch(m);
      if (!epoch) continue;
      if (
        !latest ||
        epoch.createdAt > latest.createdAt ||
        (epoch.createdAt === latest.createdAt && epoch.seq > latest.seq)
      ) {
        latest = {
          epochId: epoch.epochId,
          cutoffMessageId: epoch.cutoffMessageId,
          createdAt: epoch.createdAt,
          seq: epoch.seq,
        };
      }
    }
  });
  const visible = new Set<string>();
  {
    let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
    for (;;) {
      const page = await MessageStorage.listMessagesPage(sessionId, {
        limit: TIMELINE_PAGE_LIMIT,
        ...cursor,
      });
      for (const m of page.items) visible.add(String(m.id));
      if (!page.hasMore || page.items.length === 0) break;
      const first = page.items[0];
      cursor = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
    }
  }
  if (visible.size === 0) return [];
  /** TypeScript 对闭包赋值不做流分析，用 holder 保留 latest 的收窄 */
  const latestEpoch = latest as { epochId: string; cutoffMessageId: string } | null;

  const anchors: Array<{ segmentSeq: number; anchorMessageId: string }> = [];
  /** 当前（更新）段里 marker 之后最早的可见消息 */
  let candidate: string | null = null;
  /** 倒序扫描：越过 cutoff（更旧）之后的行不再进 ContextView */
  let cutoffPassed = latestEpoch === null;
  await scanTimelineDesc(sessionId, (items) => {
    const pageAnchors: Array<{ segmentSeq: number; anchorMessageId: string }> = [];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const m = items[i];
      const id = String(m.id);
      /* 最新 marker 自己永远在视图里；cutoff 起的后缀也可见；更旧的不可见 */
      const inView =
        latestEpoch !== null && id === latestEpoch.epochId
          ? true
          : visible.has(id) && !cutoffPassed;
      if (inView) candidate = id;
      if (latestEpoch !== null && id === latestEpoch.cutoffMessageId) cutoffPassed = true;
      const epoch = readEpoch(m);
      if (!epoch || epoch.kind !== "switch") continue;
      if (candidate) pageAnchors.push({ segmentSeq: epoch.segmentSeq, anchorMessageId: candidate });
    }
    anchors.unshift(...pageAnchors);
  });
  return anchors;
}

/** 当前生效的段信息（C03/C04 的 manifest 用它说明"为什么只看到这些"） */
export async function currentSegmentInfo(sessionId: string): Promise<{
  segmentSeq: number;
  epochId?: string;
  cutoffMessageId?: string;
}> {
  type BestEpoch = {
    createdAt: number;
    seq: number;
    index: number;
    epoch: NonNullable<ReturnType<typeof readEpoch>>;
  };
  /**
   * 用 holder 而不是裸 `let`：赋值发生在回调里，TS 对闭包写入不做流分析，
   * 裸 `let` 会在回调后仍被判成 `null`。
   */
  const state: { best: BestEpoch | null } = { best: null };
  await scanTimelineDesc(sessionId, (items, { offsetFromEndStart }) => {
    for (let i = 0; i < items.length; i += 1) {
      const epoch = readEpoch(items[i]);
      if (!epoch) continue;
      /* 倒序序号只用于同 createdAt/seq 时判断"更靠后" */
      const index = offsetFromEndStart + i;
      const candidate: BestEpoch = { createdAt: epoch.createdAt, seq: epoch.seq, index, epoch };
      const best = state.best;
      if (
        !best ||
        candidate.createdAt > best.createdAt ||
        (candidate.createdAt === best.createdAt && candidate.seq > best.seq) ||
        (candidate.createdAt === best.createdAt && candidate.seq === best.seq && candidate.index > best.index)
      ) {
        state.best = candidate;
      }
    }
  });
  const best = state.best;
  if (!best) return { segmentSeq: 1 };
  return {
    segmentSeq: Math.max(1, Number(best.epoch.segmentSeq) || 1),
    epochId: best.epoch.epochId,
    cutoffMessageId: best.epoch.cutoffMessageId,
  };
}

/** 诊断面（P0-4）：段数 / 两种 epoch 计数 / 时间线规模 */
export async function segmentDiagnostics(sessionId: string): Promise<{
  segments: number;
  switches: number;
  compacts: number;
  messages: number;
}> {
  let switches = 0;
  let compacts = 0;
  const { total } = await scanTimelineDesc(sessionId, (items) => {
    for (const m of items) {
      const epoch = readEpoch(m);
      if (!epoch) continue;
      if (epoch.kind === "switch") switches += 1;
      else compacts += 1;
    }
  });
  return { segments: switches + 1, switches, compacts, messages: total };
}

/** 计数一条消息里"有正文"的工具结果（与纯函数层同一口径） */
function toolResultCountOf(message: TimelineMessage): number {
  const calls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
  let count = 0;
  for (const call of calls) {
    const result = call?.result;
    if (typeof result === "string" ? result.trim() : result !== undefined && result !== null) count += 1;
  }
  return count;
}
