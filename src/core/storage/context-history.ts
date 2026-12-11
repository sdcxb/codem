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
 */
import { getStoragePort } from "./port";
import {
  listMessages,
  listMessagesPage,
  listTimelineMessages,
  listTimelinePage,
  MessagePageError,
  type MessagePage,
} from "./message";
import { reportAdvisory } from "./persist-failure";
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
}

/** 会话的历史计数（来自 `messages.count` 的一行查询；不读任何消息正文） */
export interface ContextHistoryCounts {
  total: number;
  visible: number;
  /** `null` = 这次没拿到 hidden 数（不编造 0） */
  hidden: number | null;
}

const autoMigrated = new Set<string>();
const syncedEpochSignature = new Map<string, string>();

/** 时间线里是否还有旧版压缩留下的 hidden 行（`trimmed` 是索引裁剪，不算） */
export function needsLegacyBackfill(timeline: Message[]): boolean {
  return timeline.some(
    (m) => Number((m as unknown as { hidden?: number }).hidden ?? 0) === 1
      && Number((m as unknown as { trimmed?: number }).trimmed ?? 0) !== 1,
  );
}

/**
 * 打开会话时自动做一次 best-effort 回填：旧 hidden 行只留在索引里，
 * 索引重建前不落日志就会丢。失败上报 advisory，不阻塞界面；用户仍可手动重试。
 *
 * 生产路径才自动跑（测试里由 `migrateSessionLegacyHistory` 判据覆盖），
 * 避免单测因为读取历史而异步写盘。
 *
 * 入参现在是**有界窗口**：只检查已加载的这段，不为了回填再读整会话。
 * 更早的行由完整历史面板按页翻到时再检查（U2 接分页后自然覆盖）。
 */
function scheduleLegacyBackfill(sessionId: string, timeline: Message[]): void {
  if (!sessionId || autoMigrated.has(sessionId) || !needsLegacyBackfill(timeline)) return;
  if (import.meta.env?.MODE === "test") return;
  autoMigrated.add(sessionId);
  void (async () => {
    try {
      const { migrateSessionLegacyHistory } = await import("./context-migration");
      const report = await migrateSessionLegacyHistory(sessionId);
      if (report.appended > 0) {
        console.info(`[ContextHistory] 旧压缩历史自动回填 ${report.appended} 条（${sessionId}）`);
      }
      if (report.failed > 0) {
        reportAdvisory(
          "context.legacyBackfill",
          `旧压缩历史自动回填失败 ${report.failed} 条（会话 ${sessionId}）`,
          { nextStep: "仍可在完整历史面板点「回填旧历史」重试；失败条目在索引重建后可能丢失。" },
        );
      }
    } catch (e) {
      reportAdvisory(
        "context.legacyBackfill",
        `旧压缩历史自动回填异常：${e instanceof Error ? e.message : String(e)}`,
        { nextStep: "仍可在完整历史面板点「回填旧历史」重试。" },
      );
    }
  })();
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
 */
export function readContextHistory(
  sessionId: string,
  opts: { window?: number } = {},
): ContextHistorySnapshot {
  const window = normalizeWindow(opts.window);
  const timeline = listTimelineMessages(sessionId, window);
  const model = listMessages(sessionId, window);
  scheduleLegacyBackfill(sessionId, timeline);
  scheduleEpochSync(sessionId, timeline);
  return {
    timeline,
    model,
    modelCount: model.length,
    timelineCount: timeline.length,
    windowed: true,
  };
}

/**
 * **分页读完整历史**（U2 的 `FullHistoryPanel` 用这个，不再一次取整份 timeline）。
 *
 * 两个视图各取一页（同一 `before_*` 游标），并按**页**做旧历史回填/epoch 同步。
 * 失败会抛 `MessagePageError`（`readContextHistory` 的同步窗口不会抛）——
 * 面板必须把"读不到"与"没有更多"分开渲染。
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
  scheduleLegacyBackfill(sessionId, timelinePage.items);
  scheduleEpochSync(sessionId, timelinePage.items);
  const oldest =
    modelPage.oldestTimestamp ?? timelinePage.oldestTimestamp ?? null;
  return {
    timeline: timelinePage.items,
    model: modelPage.items,
    timelineTotal: timelinePage.total,
    modelTotal: modelPage.total,
    timelineHasMore: timelinePage.hasMore,
    modelHasMore: modelPage.hasMore,
    oldestTimestamp: oldest,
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
