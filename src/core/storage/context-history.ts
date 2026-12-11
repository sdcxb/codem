/**
 * 完整历史的数据层投影（UI 不再整会话读）。
 *
 * ## WS3 之后的分工
 *
 * | 入口 | 形态 | 谁用 |
 * |---|---|---|
 * | `readContextHistoryPage` / `readContextHistoryCounts` | **异步、有界分页** | 完整历史面板 / 历史计数（U2 接线） |
 * | `readContextHistory` | 同步**兼容窗口**（默认 200 条，不再是整会话） | 仅过渡期兼容；`ChatPanel` 切到分页后应删除 |
 *
 * 改前这里 `listTimelineMessages(sessionId)` + `listMessages(sessionId)` **各读一遍整会话**，
 * 而 `ChatPanel` 在每个 messages 变化时都会调它 —— 大会话的 OOM 有一半来自这条路径。
 * 现在任何读法都不返回"整会话"：分页入口只取一页，兼容入口最多取一个固定窗口，
 * 并把 `windowed` 标出来，调用方不许再把 `timeline.length` 当成历史总数。
 *
 * ## 分页读**不做**任何自动回填（2026-12-12 审计修正）
 *
 * 改前 `readContextHistoryPage` 每读一页都会调 `scheduleLegacyBackfill`：只要这一页里
 * 出现 `hidden=1, trimmed≠1` 的旧压缩行，就在后台自动跑 `migrateSessionLegacyHistory`。
 * 于是「打开完整历史 / 向上滚一页」这种纯读动作会**自动扫描整份索引并读整份旧日志**，
 * 大会话上是一次用户没请求、界面上也看不见的全量读 —— 与 WS3/WS4 要消灭的形态同类。
 * 现在：
 * - 分页读只读页，不迁移、不读日志；
 * - 旧历史回填只能由用户在完整历史面板里**显式点击**（面板会先确认并说明成本）；
 * - 索引为空但权威日志里还有内容时，本模块会给出**有界**的日志尾部投影并标
 *   `readUnavailable`，让调用方说「读不到 ≠ 没有」，而不是自动去修索引/日志。
 */
import { getStoragePort } from "./port";
import {
  listMessages,
  listMessagesPage,
  listLogMirrorTail,
  listTimelineMessages,
  listTimelinePage,
  logLiveMessageCount,
  MessagePageError,
  sessionLogCachePartial,
  sessionLogReadState,
  type MessagePage,
} from "./message";
import type { Message } from "../../store";

/** 兼容入口的窗口上限（不是历史总数；只是"一次最多投影多少条"） */
export const CONTEXT_HISTORY_COMPAT_WINDOW = 200;

/** 分页入口的默认页大小 */
export const CONTEXT_HISTORY_PAGE_SIZE = 100;

export interface ContextHistorySnapshot {
  /** 含旧压缩 hidden / 索引裁剪 trimmed 的完整时间线（**有界窗口**，见 `windowed`） */
  timeline: Message[];
  /** 模型当前可见集合（检查点 cutoff 之后；同样有界） */
  model: Message[];
  /** 本次窗口内的模型可见条数（不是整会话计数；整会话计数用 `readContextHistoryCounts`） */
  modelCount: number;
  /** 本次窗口内的时间线条数 */
  timelineCount?: number;
  /** `true` = 这是一段有界窗口，不承诺整会话 */
  windowed?: boolean;
}

/** 一页完整历史投影（时间线 + 模型视图 + 两边总数/是否还有更早） */
export interface ContextHistoryPage {
  timeline: Message[];
  model: Message[];
  /** 时间线（含 hidden/trimmed）在当前过滤条件下的总行数 */
  timelineTotal: number;
  /** 模型视图（不含 hidden/trimmed）的总行数（不是 cutoff 之后的精确值） */
  modelTotal: number;
  timelineHasMore: boolean;
  modelHasMore: boolean;
  /** 两页最旧一条的 timestamp（下一页 `beforeTimestamp` 游标；空页 → null） */
  oldestTimestamp: number | null;
  /**
   * 本次分页读是否**没能覆盖已知的权威历史**。
   *
   * 两种来源（都不是"没有历史"）：
   * - 索引为空/落后，但权威日志镜像里有内容 → `timeline`/`model` 是**有界日志尾部**；
   * - 索引为空且日志还没读/读失败 → `timeline` 为空，但**不能**下"空会话"结论。
   */
  readUnavailable: boolean;
  /** 给人看的解释（`readUnavailable` 时必有；正常时 `null`） */
  readUnavailableReason: string | null;
  /** 索引为空时从日志尾部投影出来的条数（诊断/文案；正常为 0） */
  logTailCount: number;
  /** 日志镜像报告的权威条数（含 hidden；`null` = 未知） */
  logTotal: number | null;
}

/** 会话的历史计数（来自 `messages.count` 的一行查询；不读任何消息正文） */
export interface ContextHistoryCounts {
  total: number;
  visible: number;
  /** `null` = 这次没拿到 hidden 数（不编造 0） */
  hidden: number | null;
}

const syncedEpochSignature = new Map<string, string>();

/** 时间线里是否还有旧版压缩留下的 hidden 行（`trimmed` 是索引裁剪，不算） */
export function needsLegacyBackfill(timeline: Message[]): boolean {
  return timeline.some(
    (m) => Number((m as unknown as { hidden?: number }).hidden ?? 0) === 1
      && Number((m as unknown as { trimmed?: number }).trimmed ?? 0) !== 1,
  );
}

/**
 * 派生索引：marker 集合变化时才重新投影，避免每次读历史都写表。
 * 只处理**已加载的这段**（分页入口每次带一页；不再拿整会话喂它）。
 */
function scheduleEpochSync(sessionId: string, timeline: Message[]): void {
  const epochSignature = timeline
    .filter((m) => /^compact(?:-manual)?-/.test(m.id))
    .map((m) => m.id)
    .join("|");
  if (
    epochSignature &&
    import.meta.env?.MODE !== "test" &&
    syncedEpochSignature.get(sessionId) !== epochSignature
  ) {
    syncedEpochSignature.set(sessionId, epochSignature);
    void import("./context-epochs")
      .then((m) => m.syncContextEpochs(sessionId, timeline))
      .catch(() => {});
  }
}

function normalizeWindow(size: number | undefined): number {
  if (size === undefined) return CONTEXT_HISTORY_COMPAT_WINDOW;
  const n = Math.floor(Number(size));
  if (!Number.isFinite(n) || n <= 0) return CONTEXT_HISTORY_COMPAT_WINDOW;
  return Math.min(n, 500);
}

/**
 * **同步兼容入口（过渡期）** —— 只返回一个固定窗口，不返回整会话。
 *
 * 迁移完成前 `ChatPanel` 还调它；U2 切到 `readContextHistoryPage` 后应删除。
 * `windowed: true` + `timelineCount` 让调用方有机会发现"这不是全部"，
 * 而不是继续把数组长度当历史总数。
 *
 * ⚠️ 这里**不做**旧历史回填（回填会扫描完整索引并可能读整份日志，只能显式触发）。
 */
export function readContextHistory(
  sessionId: string,
  opts: { window?: number } = {},
): ContextHistorySnapshot {
  const window = normalizeWindow(opts.window);
  const timeline = listTimelineMessages(sessionId, window);
  const model = listMessages(sessionId, window);
  scheduleEpochSync(sessionId, timeline);
  return {
    timeline,
    model,
    modelCount: model.length,
    timelineCount: timeline.length,
    windowed: true,
  };
}

/** 索引为空时，从**已 hydrate 的权威日志镜像**取一页有界尾部（不发起任何 IO） */
interface LogTailFallback {
  timeline: Message[];
  model: Message[];
  total: number | null;
  tailCount: number;
  reason: string | null;
}

/**
 * 分页读撞上"索引为空"时的**有界**兜底与解释。
 *
 * 三态（与 `sessionLogReadState` 同口径，不许含糊）：
 * - `pending`：日志还没读 → 不能下"空会话"结论；
 * - `failed`：日志读失败 → 读不到 ≠ 没有；
 * - `hydrated`：日志里有/没有内容是定论。有内容时只投影尾部 `limit` 条，
 *   并明确告诉调用方"索引不可用，只显示了最近 N 条"。
 */
function readLogTailFallback(sessionId: string, limit: number): LogTailFallback {
  const state = sessionLogReadState(sessionId);
  if (state === "pending") {
    return {
      timeline: [],
      model: [],
      total: null,
      tailCount: 0,
      reason: "索引暂时不可用，权威日志还没有读取；这不代表没有历史（可重试）",
    };
  }
  if (state === "failed") {
    return {
      timeline: [],
      model: [],
      total: null,
      tailCount: 0,
      reason: "索引不可用，权威日志也读取失败；这不代表没有历史（可重试）",
    };
  }
  const total = logLiveMessageCount(sessionId);
  const timeline = listLogMirrorTail(sessionId, limit, { includeHidden: true }) ?? [];
  const model = listLogMirrorTail(sessionId, limit) ?? [];
  if ((total ?? 0) <= 0) {
    // 日志读过且确实没有活着的消息 —— 真·空会话（不是"读不到"）
    return { timeline: [], model: [], total: 0, tailCount: 0, reason: null };
  }
  /**
   * `sessionLogCachePartial` 是**第二个维度**：hydrated 也可能只有尾部。
   * 这里把它写进解释，避免"最近 N 条"被误读成"日志只有 N 条"。
   */
  const cachePartial = sessionLogCachePartial(sessionId);
  const tailCount = timeline.length;
  const shown = tailCount > 0 ? `最近 ${tailCount} 条` : "当前缓存里的尾部正文";
  const reason =
    `索引不可用，日志尾部只能显示${shown}（日志共 ${total} 条` +
    `${cachePartial ? "，日志缓存只保留尾部" : ""}）；可重试或重建索引`;
  return { timeline, model, total, tailCount, reason };
}

/**
 * **分页读完整历史**（U2 的 `FullHistoryPanel` 用这个，不再一次取整份 timeline）。
 *
 * 两个视图各取一页（同一 `before_*` 游标），并按**页**做 epoch 同步（不读日志、不回填）。
 * 失败会抛 `MessagePageError`（`readContextHistory` 的同步窗口不会抛）——
 * 面板必须把"读不到"与"没有更多"分开渲染。
 *
 * **不做自动回填**：旧压缩历史的回填只能由用户在面板里显式点击触发。
 * 索引页为空但权威日志里有内容时，这里返回**有界日志尾部** + `readUnavailable`
 * （理由见 `readLogTailFallback`），绝不返回空页冒充"没有历史"。
 */
export async function readContextHistoryPage(
  sessionId: string,
  opts: { limit?: number; beforeTimestamp?: number; beforeId?: string } = {},
): Promise<ContextHistoryPage> {
  const limit = opts.limit ?? CONTEXT_HISTORY_PAGE_SIZE;
  const before =
    opts.beforeTimestamp !== undefined && opts.beforeId !== undefined
      ? { beforeTimestamp: opts.beforeTimestamp, beforeId: opts.beforeId }
      : {};
  const [timelinePage, modelPage]: [MessagePage, MessagePage] = await Promise.all([
    listTimelinePage(sessionId, { ...before, limit }),
    listMessagesPage(sessionId, { ...before, limit }),
  ]);
  scheduleEpochSync(sessionId, timelinePage.items);
  const oldest =
    modelPage.oldestTimestamp ?? timelinePage.oldestTimestamp ?? null;

  if (timelinePage.items.length === 0 && modelPage.items.length === 0) {
    const fallback = readLogTailFallback(sessionId, limit);
    if (fallback.reason !== null) {
      scheduleEpochSync(sessionId, fallback.timeline);
      return {
        timeline: fallback.timeline,
        model: fallback.model,
        timelineTotal: fallback.total ?? 0,
        modelTotal: fallback.model.length,
        timelineHasMore: (fallback.total ?? 0) > fallback.timeline.length,
        modelHasMore: (fallback.total ?? 0) > fallback.model.length,
        oldestTimestamp:
          fallback.timeline[0]?.timestamp ?? fallback.model[0]?.timestamp ?? oldest,
        readUnavailable: true,
        readUnavailableReason: fallback.reason,
        logTailCount: fallback.tailCount,
        logTotal: fallback.total,
      };
    }
    // 日志读过且确实为空 → 真正的空会话
    return {
      timeline: [],
      model: [],
      timelineTotal: 0,
      modelTotal: 0,
      timelineHasMore: false,
      modelHasMore: false,
      oldestTimestamp: oldest,
      readUnavailable: false,
      readUnavailableReason: null,
      logTailCount: 0,
      logTotal: 0,
    };
  }

  return {
    timeline: timelinePage.items,
    model: modelPage.items,
    timelineTotal: timelinePage.total,
    modelTotal: modelPage.total,
    timelineHasMore: timelinePage.hasMore,
    modelHasMore: modelPage.hasMore,
    oldestTimestamp: oldest,
    readUnavailable: false,
    readUnavailableReason: null,
    logTailCount: 0,
    logTotal: null,
  };
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * **历史计数**（顶部"N 条历史 / 模型 M"用）：一条 `messages.count`，不读消息正文。
 *
 * 失败时的兜底是**一页**的 `total`（`limit: 1`），而不是整会话读；
 * `hidden` 拿不到就给 `null`（不编造 0）。端口都没有时抛 `MessagePageError("no-port")`。
 */
export async function readContextHistoryCounts(sessionId: string): Promise<ContextHistoryCounts> {
  if (!sessionId) throw new MessagePageError("contract", "readContextHistoryCounts 需要非空 sessionId");
  try {
    const port = getStoragePort();
    const data = port.data as unknown as {
      command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
    };
    if (typeof data.command === "function") {
      const raw = await data.command<Record<string, unknown>>("messages.count", {
        session_id: sessionId,
      });
      const total = numeric(raw?.total ?? raw?.count);
      const visible = numeric(raw?.visible);
      if (total !== null && visible !== null) {
        const hidden = numeric(raw?.hidden);
        return {
          total,
          visible,
          hidden: hidden ?? Math.max(0, total - visible),
        };
      }
    }
  } catch {
    // 计数命令不可用 → 下面用一页的 total 兜底（仍不读正文）
  }
  const page = await listMessagesPage(sessionId, { limit: 1 });
  return { total: page.total, visible: page.total, hidden: null };
}
