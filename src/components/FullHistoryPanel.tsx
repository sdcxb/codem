/**
 * 完整历史面板（检查点模式的第一步 UI）。
 *
 * 数据源是**分页的完整历史投影**（`readContextHistoryPage`）：时间线视图**含**旧压缩
 * hidden / 索引裁剪 trimmed 行，不应用模型 cutoff；模型视图与主对话一致（不含 hidden/trimmed）。
 *
 * ## WS3：这里不再读"整会话快照"
 *
 * 改前每次打开都 `readContextHistory()`（同步整会话投影）并把整份 `timeline` / `model`
 * 放进 state —— 对 2 万条会话，打开一次就等于把整份历史搬进渲染进程。
 * 现在：
 * - 打开/切换只取**最新一页**（`readContextHistoryPage`，页大小 100）；
 * - "载入更早"按 `(timestamp,id)` 游标向上翻一页，**合并去重**后仍按时间升序；
 * - 内存里最多保留 `PANEL_WINDOW_LIMIT` 行；超出时**丢最旧方向之外的那一头**（更新的行），
 *   并显式给出"回到最新"入口 —— 不许把"被窗口释放"渲染成"历史只有这么多"；
 * - 顶部计数来自 `page.total` / `messages.count`，**不是**数组长度；
 * - 旧压缩 hidden 行数、检查点索引都来自数据层（按已加载页投影），不为了统计再读全量。
 *
 * 面板只读：编辑/重发/删除产出文件等动作仍只在模型视图里做，避免用时间线下标
 * 误操作主消息数组。三个写入口（回填旧历史 / 回滚到旧版）仍与既有语义一致。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDismissableLayer } from "../hooks/useDismissableLayer";
import {
  readContextHistoryCounts,
  readContextHistoryPage,
  type ContextHistoryCounts,
} from "../core/storage/context-history";
import { MessagePageError } from "../core/storage/message";
import { migrateSessionLegacyHistory } from "../core/storage/context-migration";
import { rollbackSessionToClassicHidden } from "../core/storage/context-rollback";
import { syncContextEpochs, listContextEpochs, type ContextEpochRow } from "../core/storage/context-epochs";
import { hasStoragePort } from "../core/storage/port";
import { confirmDialog } from "../core/ui/native-dialog";
import { isCompactionMarker } from "../core/llm/compaction-budget";
import {
  captureScrollAnchor,
  computeVirtualWindow,
  estimateMessageHeight,
  scrollTopForPrepend,
  type ScrollAnchor,
} from "../core/ui/virtual-window";
import type { Message } from "../store";

interface FullHistoryPanelProps {
  open: boolean;
  sessionId: string;
  onClose: () => void;
}

/** 一页多少条（`messages.page` 的合法区间 1..500；100 是"一屏多一点"的观感） */
const PAGE_SIZE = 100;
/**
 * 内存窗口上限（**不是**历史总数）。
 *
 * 用户一直往上翻时，越新的行被释放、内存里只留正在读的这一段；"回到最新"重新取最新一页。
 * 这个上限与主对话 store 的窗口上限（200）同一量级：面板不该比主界面占得更多。
 */
const PANEL_WINDOW_LIMIT = 200;

type HistoryView = "timeline" | "model";

function roleLabel(role: Message["role"]): string {
  if (role === "user") return "用户";
  if (role === "assistant") return "助手";
  return "系统";
}

function timeLabel(ts: number): string {
  try {
    return new Date(ts).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return String(ts);
  }
}

function errorText(e: unknown): string {
  if (e instanceof MessagePageError) return `${e.message}（${e.code}）`;
  return e instanceof Error ? e.message : String(e);
}

/** 与引擎 keyset 分页一致的排序口径：先 timestamp 再 id（升序） */
function compareMessageOrder(a: Message, b: Message): number {
  const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
  if (dt !== 0) return dt;
  const ai = String(a.id ?? "");
  const bi = String(b.id ?? "");
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

/**
 * 合并两段升序消息（按 id 去重）。
 *
 * 分页读可能与前一段**有重叠**（两个视图共用一个游标时代价更小），所以去重是必须的：
 * 重复行会让"历史 N 条"与列表对不上，也会让滚动锚点算错下标。
 */
function mergeAscending(prev: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((m) => m.id));
  const fresh = incoming.filter((m) => !seen.has(m.id));
  if (fresh.length === 0) return prev;
  return [...prev, ...fresh].sort(compareMessageOrder);
}

/** 只保留**最旧**的 `limit` 行（向上翻页时释放更新的行，并如实报告释放了多少） */
function capOldestWindow(items: Message[], limit: number): { items: Message[]; released: number } {
  if (items.length <= limit) return { items, released: 0 };
  return { items: items.slice(0, limit), released: items.length - limit };
}

export function FullHistoryPanel(props: FullHistoryPanelProps) {
  // 时间线、计数和分页锁属于同一次会话打开。只在 effect 里清空会晚一拍：
  // 同一轮的检查点投影会先拿新 sessionId 和旧 timeline 写入错误的会话。
  return props.open ? <SessionHistory key={props.sessionId} {...props} /> : null;
}

function SessionHistory({ open, sessionId, onClose }: FullHistoryPanelProps) {
  const [timeline, setTimeline] = useState<Message[]>([]);
  const [modelMessages, setModelMessages] = useState<Message[]>([]);
  const [totals, setTotals] = useState<{ timeline: number | null; model: number | null }>({
    timeline: null,
    model: null,
  });
  const [hasMore, setHasMore] = useState<{ timeline: boolean; model: boolean }>({
    timeline: false,
    model: false,
  });
  const [counts, setCounts] = useState<ContextHistoryCounts | null>(null);
  const [view, setView] = useState<HistoryView>("timeline");
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  /**
   * 分页读**没能覆盖已知权威历史**时的解释（索引为空/落后、日志还没读/读失败）。
   *
   * 与 `error` 分开：`error` 是"这次读抛错了"；这里是"读成功了一页，但这一页可能
   * 不是全部历史"。界面必须说「这不代表没有历史」，且**不许**自动去迁移/修复。
   */
  const [readUnavailableReason, setReadUnavailableReason] = useState<string | null>(null);
  /** 日志镜像报告的权威条数（`null` = 未知）；只用于把顶部计数说诚实 */
  const [logTotal, setLogTotal] = useState<number | null>(null);
  /** 窗口为了控制内存释放过"更新"的行 ⇒ 必须给出「回到最新」 */
  const [newerReleased, setNewerReleased] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [epochRows, setEpochRows] = useState<ContextEpochRow[]>([]);
  const [repairText, setRepairText] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [measureTick, setMeasureTick] = useState(0);
  /** 每次"重新取最新一页"自增：用它触发**贴底**，而不是盯着数组长度（长度会因翻页变化） */
  const [loadStamp, setLoadStamp] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const heightsRef = useRef(new Map<string, number>());
  const observedRef = useRef(new Set<string>());
  const observersRef = useRef(new Map<string, ResizeObserver>());
  const itemRefsRef = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const closeRef = useRef<HTMLButtonElement | null>(null);
  /** 请求代号：会话/视图切换后，迟到的分页结果必须丢弃（否则会把旧会话的行合并进来） */
  const requestRef = useRef(0);
  const olderInFlightRef = useRef(false);
  /** 向上翻页前捕获的阅读锚点：新页前插后把用户正在看的那条钉回原位 */
  const pendingAnchorRef = useRef<{
    anchor: ScrollAnchor;
    view: HistoryView;
    prevOldestId: string | null;
    prevLen: number;
  } | null>(null);

  const refreshCounts = useCallback(async () => {
    try {
      setCounts(await readContextHistoryCounts(sessionId));
    } catch {
      // 计数拿不到就显示已加载窗口的下界（`≥N`），绝不编造 0
      setCounts(null);
    }
  }, [sessionId]);

  /** 取**最新一页**（打开面板 / 回填或回滚之后 / 点「回到最新」都走这里） */
  const loadNewest = useCallback(async () => {
    if (!sessionId) return;
    const req = ++requestRef.current;
    setLoading(true);
    setError(null);
    setOlderError(null);
    try {
      const page = await readContextHistoryPage(sessionId, { limit: PAGE_SIZE });
      if (requestRef.current !== req) return;
      setTimeline(page.timeline);
      setModelMessages(page.model);
      setTotals({ timeline: page.timelineTotal, model: page.modelTotal });
      setHasMore({ timeline: page.timelineHasMore, model: page.modelHasMore });
      setReadUnavailableReason(page.readUnavailable ? page.readUnavailableReason ?? "完整历史暂时读不到（这不代表没有历史）" : null);
      setLogTotal(page.logTotal ?? null);
      setNewerReleased(false);
      pendingAnchorRef.current = null;
      setLoadStamp((v) => v + 1);
      void refreshCounts();
    } catch (e) {
      if (requestRef.current !== req) return;
      setError(errorText(e));
      setTimeline([]);
      setModelMessages([]);
      setTotals({ timeline: null, model: null });
      setHasMore({ timeline: false, model: false });
      setReadUnavailableReason(null);
      setLogTotal(null);
      setNewerReleased(false);
    } finally {
      if (requestRef.current === req) setLoading(false);
    }
  }, [sessionId, refreshCounts]);

  useEffect(() => {
    if (!open) return;
    void loadNewest();
    return () => {
      // 关闭/切会话：让在途请求的结果失效（下一次打开重新取）
      requestRef.current += 1;
    };
  }, [open, sessionId, loadNewest]);

  useDismissableLayer({ open, onDismiss: onClose });

  const messages = view === "model" ? modelMessages : timeline;
  const viewHasMore = hasMore[view];
  const viewTotal = totals[view];

  /** 向上翻一页（显式按钮触发；不自动翻页 —— 面板是"按需看历史"，不是无限滚动） */
  const loadOlder = useCallback(async () => {
    if (!sessionId || olderInFlightRef.current) return;
    const activeList = view === "model" ? modelMessages : timeline;
    const oldest = activeList[0];
    if (!oldest) return;

    const req = requestRef.current;
    olderInFlightRef.current = true;
    setLoadingOlder(true);
    setOlderError(null);
    // 先记锚点：await 之后 DOM 已经换成"前插了旧页"的新内容
    const el = scrollRef.current;
    const heightsAtCapture = activeList.map(
      (m) => heightsRef.current.get(m.id) ?? estimateMessageHeight(m),
    );
    if (el) {
      const anchor = captureScrollAnchor(heightsAtCapture, el.scrollTop, el.clientHeight);
      pendingAnchorRef.current = anchor
        ? { anchor, view, prevOldestId: oldest.id, prevLen: activeList.length }
        : null;
    } else {
      pendingAnchorRef.current = null;
    }

    try {
      const page = await readContextHistoryPage(sessionId, {
        limit: PAGE_SIZE,
        beforeTimestamp: Number(oldest.timestamp ?? 0),
        beforeId: oldest.id,
      });
      if (requestRef.current !== req) {
        // 会话已切换/被更新的请求取代：这条迟到的结果必须整条丢弃（含它记的锚点）
        pendingAnchorRef.current = null;
        return;
      }
      const nextTimeline = capOldestWindow(mergeAscending(timeline, page.timeline), PANEL_WINDOW_LIMIT);
      const nextModel = capOldestWindow(mergeAscending(modelMessages, page.model), PANEL_WINDOW_LIMIT);
      setTimeline(nextTimeline.items);
      setModelMessages(nextModel.items);
      setTotals({ timeline: page.timelineTotal, model: page.modelTotal });
      setHasMore({ timeline: page.timelineHasMore, model: page.modelHasMore });
      setReadUnavailableReason(
        page.readUnavailable ? page.readUnavailableReason ?? "完整历史暂时读不到（这不代表没有历史）" : null,
      );
      setLogTotal(page.logTotal ?? null);
      if (nextTimeline.released > 0 || nextModel.released > 0) setNewerReleased(true);

      /**
       * "空页/整页都是已加载的重复行"不是"到头了"：
       * 只要引擎还说 `has_more`，就必须显示"读不到（这不代表没有）"+ 重试，
       * 与主对话的 `loadMoreReadUnavailable` 同一条语义。
       */
      const activeHasMore = view === "model" ? page.modelHasMore : page.timelineHasMore;
      const oldestAfter = (view === "model" ? nextModel.items : nextTimeline.items)[0]?.id ?? null;
      if (oldestAfter === oldest.id) {
        if (activeHasMore) {
          setOlderError(
            "这次没有读到更早的消息（这不代表没有历史）；可以点重试，或稍后再试。",
          );
        }
      }
    } catch (e) {
      if (requestRef.current !== req) {
        pendingAnchorRef.current = null;
        return;
      }
      pendingAnchorRef.current = null;
      setOlderError(`读取更早的历史失败：${errorText(e)}（这不代表没有更多历史）`);
    } finally {
      olderInFlightRef.current = false;
      setLoadingOlder(false);
    }
  }, [sessionId, view, timeline, modelMessages]);

  // 会话切换时把上一个会话的派生计数清掉（避免空会话显示别人的「检查点索引 N」）
  useEffect(() => {
    if (!open) return;
    setEpochRows((prev) => (prev.length === 0 ? prev : []));
    setRepairText(null);
    setOlderError(null);
    setReadUnavailableReason(null);
    setLogTotal(null);
    setNewerReleased(false);
    pendingAnchorRef.current = null;
  }, [open, sessionId]);

  /**
   * `context_epochs` 是派生索引：从**已加载的这页时间线**投影（不再把整会话喂给它），
   * 再读回来显示；表写失败不影响时间线/模型视图。
   */
  useEffect(() => {
    if (!open || timeline.length === 0 || !hasStoragePort()) {
      setEpochRows((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    let cancelled = false;
    void (async () => {
      await syncContextEpochs(sessionId, timeline);
      const rows = await listContextEpochs(sessionId);
      if (!cancelled) {
        setEpochRows((prev) => {
          if (prev.length === 0 && rows.length === 0) return prev;
          return prev.length === rows.length && prev.every((r, i) => r.id === rows[i]?.id && r.cutoff_message_id === rows[i]?.cutoff_message_id)
            ? prev
            : rows;
        });
      }
    })();
    return () => { cancelled = true; };
  }, [open, sessionId, timeline]);

  useEffect(() => {
    if (!open) return;
    // 焦点放到关闭按钮；Esc/遮罩关闭与焦点归还由 useDismissableLayer 统一处理。
    const t = setTimeout(() => closeRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  useEffect(() => {
    return () => {
      for (const ro of observersRef.current.values()) ro.disconnect();
      observersRef.current.clear();
      observedRef.current.clear();
      itemRefsRef.current.clear();
      heightsRef.current.clear();
    };
  }, [open]);

  /** 高度：已测量优先，未测量用估算（同一口径同时决定留白与锚点） */
  const heights = useMemo(() => {
    void measureTick;
    return messages.map((m) => {
      const measured = heightsRef.current.get(m.id);
      return measured && measured > 0 ? measured : estimateMessageHeight(m);
    });
  }, [messages, measureTick]);

  /**
   * 打开 / 切换视图 / 重新取最新页之后**贴到底部**（最新消息）。
   *
   * ⚠️ 依赖里刻意**没有** `messages.length`：向上翻页会让长度变化，
   * 那时必须保持阅读位置（见下面的锚点 effect），绝不能弹回底部。
   */
  useLayoutEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    const h = el.clientHeight;
    if (h > 0 && h !== viewportHeight) setViewportHeight(h);
    el.scrollTop = el.scrollHeight;
    setScrollTop(el.scrollTop);
  }, [open, sessionId, view, loadStamp]);

  /** 旧页前插：把翻页前正在看的那条消息钉回原来的视觉位置 */
  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!pending || pending.view !== view) return;
    pendingAnchorRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    const indexOfPrevOldest = pending.prevOldestId
      ? messages.findIndex((m) => m.id === pending.prevOldestId)
      : -1;
    const shift = indexOfPrevOldest >= 0
      ? indexOfPrevOldest
      : Math.max(0, messages.length - pending.prevLen);
    const top = scrollTopForPrepend(heights, pending.anchor, shift);
    el.scrollTop = top;
    setScrollTop(el.scrollTop);
  }, [messages, view, heights]);

  /**
   * 显式回填旧压缩历史（**只有用户点按钮才会执行**）。
   *
   * 成本必须说清：`migrateSessionLegacyHistory` 会扫描该会话的**完整索引**，并且为了
   * 幂等会读**整份权威日志**（大会话上可能很慢、瞬时占用较多内存）。分页读不会再
   * 自动触发它（见 `context-history.ts` 的说明），所以这里是唯一入口，先确认再跑。
   */
  const repair = async () => {
    const ok = await confirmDialog(
      "回填会扫描本会话的完整索引，并可能读取整份旧日志（大会话可能较慢、占用较多内存），" +
        "把旧压缩 hidden 行以正常记录写回权威日志。只会在你点击后执行。继续？",
    );
    if (!ok) return;
    setRepairing(true);
    setRepairText(null);
    try {
      const report = await migrateSessionLegacyHistory(sessionId);
      setRepairText(
        report.hiddenRows === 0
          ? "没有需要回填的旧压缩消息。"
          : `回填完成：${report.appended} 条已写入权威日志，${report.alreadyDurable} 条已存在，${report.failed} 条失败。`,
      );
      await loadNewest();
    } catch (e) {
      setRepairText(`回填失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRepairing(false);
    }
  };

  const rollback = async () => {
    setRollingBack(true);
    setRepairText(null);
    try {
      const preview = await rollbackSessionToClassicHidden(sessionId, { dryRun: true });
      if (!preview.epochId || preview.candidates === 0) {
        setRepairText("当前会话没有可回滚的检查点（或 cutoff 之前没有消息）。");
        return;
      }
      const ok = await confirmDialog(
        `回滚会把 cutoff 之前的 ${preview.candidates} 条消息写回 hidden（不删正文、不写墓碑），让旧版本按压缩后视图运行。继续？`,
      );
      if (!ok) return;
      const report = await rollbackSessionToClassicHidden(sessionId);
      setRepairText(`回滚完成：${report.hidden} 条已写回 hidden，${report.failed} 条失败。`);
      await loadNewest();
    } catch (e) {
      setRepairText(`回滚失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRollingBack(false);
    }
  };

  if (!open) return null;

  const virt = computeVirtualWindow(heights, scrollTop, viewportHeight, 4);
  const visibleMessages = messages.slice(virt.start, virt.end);
  /** 已加载页里的旧压缩 hidden 行（`trimmed` 是索引裁剪，不算） */
  const legacyHiddenInWindow = timeline.filter(
    (m) => Number((m as unknown as { hidden?: number }).hidden ?? 0) === 1
      && Number((m as unknown as { trimmed?: number }).trimmed ?? 0) !== 1,
  ).length;
  /** 会话级 hidden 计数（`messages.count`）；拿不到时退回"已加载页里数到的"（不编造 0） */
  const hiddenCount = Math.max(counts?.hidden ?? 0, legacyHiddenInWindow);
  /**
   * 顶部计数**不许拿数组长度冒充历史总数**：分页读不可用时 `totals` 可能是未知的
   * （日志还没读/读失败），这时用 `≥已加载`/`?`，而不是把窗口长度印成总数。
   */
  const timelineTotalLabel =
    readUnavailableReason !== null && logTotal === null
      ? "?"
      : totals.timeline === null
        ? `≥${timeline.length}`
        : String(totals.timeline);
  const modelTotalLabel =
    readUnavailableReason !== null || totals.model === null
      ? `≥${modelMessages.length}`
      : String(totals.model);
  const measureItem = (id: string) => {
    let cb = itemRefsRef.current.get(id);
    if (cb) return cb;
    cb = (el: HTMLElement | null) => {
      if (!el) {
        const ro = observersRef.current.get(id);
        ro?.disconnect();
        observersRef.current.delete(id);
        observedRef.current.delete(id);
        return;
      }
      const h = el.offsetHeight;
      if (h > 0 && Math.abs((heightsRef.current.get(id) ?? 0) - h) > 1) {
        heightsRef.current.set(id, h);
        setMeasureTick((v) => v + 1);
      }
      if (!observedRef.current.has(id)) {
        observedRef.current.add(id);
        if (typeof ResizeObserver !== "undefined") {
          const ro = new ResizeObserver(() => {
            const next = el.offsetHeight;
            if (next > 0 && Math.abs((heightsRef.current.get(id) ?? 0) - next) > 1) {
              heightsRef.current.set(id, next);
              setMeasureTick((v) => v + 1);
            }
          });
          ro.observe(el);
          observersRef.current.set(id, ro);
        }
      }
    };
    itemRefsRef.current.set(id, cb);
    return cb;
  };

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal-editor context-history-panel"
        role="dialog"
        aria-modal="true"
        aria-label="完整历史"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(920px, 94vw)", maxHeight: "88vh", display: "flex", flexDirection: "column" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: "1px solid var(--border-primary)", flexWrap: "wrap" }}>
          <strong>{view === "model" ? "模型视图" : "完整历史"}</strong>
          <span style={{ color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>
            历史 {timelineTotalLabel} 条 · 模型可见 {modelTotalLabel} 条（不计入水位）
            {epochRows.length > 0 ? ` · 检查点索引 ${epochRows.length}` : ""}
            {hiddenCount > 0 ? ` · 旧压缩隐藏 ${hiddenCount} 条` : ""}
            {` · 已加载 ${messages.length} 条`}
          </span>
          <span style={{ flex: 1 }} />
          <button
            className="context-history-close"
            aria-pressed={view === "timeline"}
            onClick={() => setView("timeline")}
            title="包含被压缩的旧消息"
          >
            完整
          </button>
          <button
            className="context-history-close"
            aria-pressed={view === "model"}
            onClick={() => setView("model")}
            title="模型/Agent 实际看到的集合"
          >
            模型
          </button>
          {hiddenCount > 0 && (
            <button
              className="context-history-close"
              disabled={repairing}
              onClick={repair}
              data-testid="history-backfill-legacy"
              title="把旧压缩 hidden 行以正常记录回填到权威日志，防止索引重建后丢失。会扫描完整索引，并可能读取整份旧日志（大会话可能较慢/占用较多内存）；点击后会先确认。"
            >
              {repairing ? "回填中…" : "回填旧历史"}
            </button>
          )}
          <button
            className="context-history-close"
            disabled={rollingBack}
            onClick={rollback}
            title="一次性回滚：把 cutoff 之前的消息写回 hidden，供旧版本按压缩后视图运行"
          >
            {rollingBack ? "回滚中…" : "回滚到旧版"}
          </button>
          <span style={{ color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>只读</span>
          <button ref={closeRef} className="context-history-close" onClick={onClose} aria-label="关闭完整历史">
            关闭
          </button>
        </div>

        <div
          ref={scrollRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          style={{ overflow: "auto", padding: "12px 16px" }}
          data-history-view={view}
          data-history-total={viewTotal ?? undefined}
          data-history-loaded={messages.length}
          data-virtual-total={messages.length}
          data-virtual-start={virt.start}
          data-virtual-end={virt.end}
        >
          {repairText && <div className="context-history-state">{repairText}</div>}
          {loading && <div className="context-history-state">正在读取完整历史…</div>}
          {!loading && error && (
            <div className="context-history-state" role="alert" data-testid="history-unavailable">
              {/* 读不到 ≠ 没有：文案与主对话的"读不到"三态同一口径 */}
              读取完整历史失败：{error}（这不代表历史不存在）
              <button type="button" className="context-history-close" onClick={() => void loadNewest()} style={{ marginLeft: 8 }}>
                重试
              </button>
            </div>
          )}
          {!loading && !error && readUnavailableReason && (
            <div className="context-history-state" role="alert" data-testid="history-read-unavailable">
              {/* 分页读没覆盖已知权威历史：绝不能说"这个会话还没有历史消息" */}
              {readUnavailableReason}（这不代表历史不存在）
              <button type="button" className="context-history-close" onClick={() => void loadNewest()} style={{ marginLeft: 8 }}>
                重试
              </button>
            </div>
          )}
          {!loading && !error && !readUnavailableReason && messages.length === 0 && (
            <div className="context-history-state">这个会话还没有历史消息。</div>
          )}
          {!loading && !error && !readUnavailableReason && viewHasMore && (
            <div className="context-history-state">
              <button
                type="button"
                className="context-history-close"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
                data-testid="history-load-older"
              >
                {loadingOlder ? "载入中…" : "载入更早的消息"}
              </button>
            </div>
          )}
          {!loading && !error && olderError && (
            <div className="context-history-state" role="alert" data-testid="history-older-unavailable">
              {olderError}
              <button
                type="button"
                className="context-history-close"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
                style={{ marginLeft: 8 }}
              >
                重试
              </button>
            </div>
          )}
          {!loading && !error && newerReleased && (
            <div className="context-history-state" data-testid="history-newer-released">
              {`内存里只保留最近 ${PANEL_WINDOW_LIMIT} 条历史；更新的行已从内存移除，可重新载入。`}
              <button
                type="button"
                className="context-history-close"
                disabled={loading}
                onClick={() => void loadNewest()}
                style={{ marginLeft: 8 }}
              >
                回到最新
              </button>
            </div>
          )}
          {!loading && !error && virt.top > 0 && (
            <div aria-hidden="true" style={{ height: virt.top }} />
          )}
          {!loading && !error && visibleMessages.map((m) => {
            const marker = isCompactionMarker(m as never);
            return (
              <article
                key={m.id}
                ref={measureItem(m.id)}
                className={marker ? "context-history-item context-history-checkpoint" : "context-history-item"}
                data-testid={marker ? "history-checkpoint" : "history-message"}
              >
                <header style={{ display: "flex", gap: 8, alignItems: "baseline", marginBottom: 4 }}>
                  <strong>{marker ? "上下文检查点" : roleLabel(m.role)}</strong>
                  <span style={{ color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>{timeLabel(m.timestamp)}</span>
                  {marker && <span style={{ color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>模型从这里开始看</span>}
                </header>
                {m.reasoning && (
                  <details style={{ marginBottom: 6 }}>
                    <summary style={{ cursor: "pointer", color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>思考过程</summary>
                    <pre style={{ whiteSpace: "pre-wrap", margin: "4px 0 0", fontSize: "var(--fs-xs)" }}>{m.reasoning}</pre>
                  </details>
                )}
                <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: "var(--fs-sm)" }}>{m.content}</div>
                {m.toolCalls && m.toolCalls.length > 0 && (
                  <details style={{ marginTop: 6 }}>
                    <summary style={{ cursor: "pointer", color: "var(--text-secondary)", fontSize: "var(--fs-xs)" }}>
                      工具调用 {m.toolCalls.length} 次
                    </summary>
                    {m.toolCalls.map((tc) => (
                      <div key={tc.id} style={{ marginTop: 4, fontSize: "var(--fs-xs)" }}>
                        <code>{tc.tool}</code>
                        <span style={{ color: "var(--text-secondary)" }}> · {tc.status}</span>
                        {tc.result && (
                          <pre style={{ whiteSpace: "pre-wrap", maxHeight: 180, overflow: "auto", margin: "2px 0 0" }}>
                            {tc.result}
                          </pre>
                        )}
                      </div>
                    ))}
                  </details>
                )}
              </article>
            );
          })}
          {!loading && !error && virt.bottom > 0 && (
            <div aria-hidden="true" style={{ height: virt.bottom }} />
          )}
        </div>
      </div>
    </div>
  );
}
