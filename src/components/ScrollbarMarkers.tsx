import { memo, useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "./ui/portal";
import type { Message } from "../store";
import { isMachineInjectedMessage } from "../core/storage/session";

interface ScrollbarMarkersProps {
  /** All messages in the current view */
  messages: Message[];
  /** Ref to the (non-scrolling) messages container. The real scroll container
   *  is its parent element (`.chat-body`, overflow-y:auto). */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Pinned assistant message ids — highlighted as gold discs (dsh-navbar 精选 pin 对标) */
  pinnedIds?: Set<string>;
  /** Called when a pinned marker is clicked (jump + optional focus) */
  onPinClick?: (messageId: string) => void;
  /**
   * 点击/滚轮跳转的**真实实现**由 ChatPanel 提供：虚拟窗口外的消息没有 DOM，
   * 组件自己 querySelector 会静默找不到（右侧圆点点了没反应的真机根因）。
   */
  onJump?: (messageId: string) => boolean | void;
  /**
   * **完整会话的轮次大纲**（时间升序，含未加载的 turn）。
   *
   * 有它的时候，轨道画的是**整个会话**的每一轮（DSH `turnOutline` 的等价物）；
   * 没有它的时候退回"只用已加载窗口" —— 与改前逐字一致（`SBM-7b` 反向对照）。
   *
   * why 不能从 `messages` 推：主对话只保留 200 条窗口，窗口外的 turn 在
   * `messages` 里**不存在**，轨道上自然也画不出来。
   */
  outline?: Array<{ id: string; timestamp: number; prompt: string }>;
  /**
   * 点击**未加载**刻度：交给宿主按 turn 取那一段历史再落位。
   *
   * 为什么不复用 `onJump`：那是"在已加载窗口里找 DOM / 让虚拟列表滚过去"，
   * 对窗口外的 turn 它找不到任何东西（点了没反应）。两条路径必须分开。
   */
  onTurnJump?: (entry: { id: string; timestamp: number }) => void;
}

interface MarkerPosition {
  messageId: string;
  /** Visual top percent within the scroll viewport (0-100, clamped) */
  topPercent: number;
  /** Whether this message is currently inside the visible viewport */
  inViewport: boolean;
  /** Whether this marker represents a pinned (精选) assistant message */
  pinned: boolean;
  /** 这一轮是否已经加载进主对话窗口（false ⇒ 点击要先取历史） */
  loaded: boolean;
  /** 悬停预览用的正文（大纲条目自带 prompt；窗口内的行取 messages 的 content） */
  preview: string;
  /** 阶梯模式下按序号的等间距位置（px；非阶梯模式为 undefined） */
  ladderTop?: number;
  /** 这一轮在轨道上的序号（`data-turn-index`；钉选标记没有序号） */
  turnIndex?: number;
}

/** Marker rail visual width (matches .scrollbar-marker active size) */
const RAIL_GAP = 10;
/** 相邻消息点的最小中心间距（px）—— 历史密集时避免点完全重叠，保证可读可点 */
const MIN_GAP_PX = 10;

/**
 * Scrollbar markers — right-edge node rail for message navigation.
 *
 * v2 (对标 dsh-navbar / Gemini):
 * - Fixes the geometry bug: the old version bound scroll to `.messages-container`
 *   which does NOT scroll — the real scroller is its parent `.chat-body`.
 * - Rendered through a portal into document.body with fixed positioning, so
 *   ancestor transforms (framer-motion) cannot break marker placement.
 * - Click jumps; hover shows a preview card; wheel cycles through user turns.
 */
export const ScrollbarMarkers = memo(function ScrollbarMarkers({
  messages,
  containerRef,
  pinnedIds,
  onPinClick,
  onJump,
  outline,
  onTurnJump,
}: ScrollbarMarkersProps) {
  const [markers, setMarkers] = useState<MarkerPosition[]>([]);
  /** 阶梯模式下的内容高度（0 = 非阶梯模式，按百分比铺开） */
  const [ladderHeight, setLadderHeight] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [railRect, setRailRect] = useState<{ top: number; bottom: number; left: number; right: number } | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const scrollElRef = useRef<HTMLElement | null>(null);

  // Resolve the real scroll container: parent of .messages-container (.chat-body).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scroller = container.parentElement as HTMLElement | null;
    scrollElRef.current = scroller;

    const measure = () => {
      if (!scroller) return;
      const r = scroller.getBoundingClientRect();
      setRailRect({ top: r.top + 2, bottom: r.bottom - 2, left: r.right - RAIL_GAP - 6, right: r.right - 4 });
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = new ResizeObserver(measure);
    if (scroller) ro.observe(scroller);
    return () => {
      window.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, [containerRef]);

  /**
   * 第 233 轮审计：**内容坐标缓存**（px，相对于内容顶部）。
   *
   * 为什么能省掉流式期间的整列布局：流式是**追加**（`scrollHeight` 变大），
   * 而某条消息的内容坐标 `contentTop` 只有在"它上面的内容变高/变矮"时才变。
   * 于是"id 序列没变"时只需用 `contentTop / totalHeight` 重算百分比 —— **零布局读取**。
   * 只有集合变了（新回合/删除/换 pinned）或 resize 才真的去量（并刷新缓存）。
   *
   * `signatureRef` 是"我上次量的是哪一批"：`userIds|pinnedIds` 的有序拼接。
   */
  const contentTopCacheRef = useRef(new Map<string, number>());
  const viewportCacheRef = useRef(new Map<string, boolean>());
  const signatureRef = useRef<string>("");
  const measureNow = useCallback(() => {
    const container = containerRef.current;
    const scroller = scrollElRef.current;
    if (!container || !scroller) return;

    const scrollTop = scroller.scrollTop;
    const viewportHeight = scroller.clientHeight;
    const totalHeight = scroller.scrollHeight;

    if (totalHeight <= viewportHeight) {
      setMarkers([]);
      setActiveId(null);
      return;
    }

    /* 第 198 波：系统提醒（`verify-nudge-…` 等）也是 user 角色，但它们不是用户打的话 —— */
    /* 把它们当用户消息会在滚动条上多出一串假的「User」标记（真机缺陷同源）。 */
    const windowUserIds = messages
      .filter((m) => m.role === "user" && !isMachineInjectedMessage(m))
      .map((m) => m.id);
    /**
     * ## 轨道的 turn 来源（`SBM-7`）
     *
     * - 有 `outline`（宿主读到了完整大纲）⇒ 用**大纲的全部 turn**，每个一轮一个刻度；
     *   其中不在窗口里的标 `unloaded`，点击走 `onTurnJump` 去取那一段历史。
     * - 没有 `outline` ⇒ 退回只用窗口（`SBM-7b` 反向对照：与改前逐字一致）。
     */
    const outlineList = outline && outline.length > 0 ? outline : null;
    const windowIdSet = new Set(windowUserIds);
    const outlineById = new Map<string, { id: string; timestamp: number; prompt: string }>();
    if (outlineList) for (const e of outlineList) outlineById.set(e.id, e);
    const userIds = outlineList
      ? outlineList.map((e) => e.id)
      : windowUserIds;
    const isLoadedTurn = (id: string): boolean => windowIdSet.has(id);
    const pinnedList = pinnedIds ? [...pinnedIds] : [];
    const signature = `${userIds.join("\u0000")}|${pinnedList.join("\u0000")}`;
    /** 集合没变 ⇒ 复用缓存的内容坐标（不读任何布局）；变了就重量这一批 */
    const reuse = signature === signatureRef.current && contentTopCacheRef.current.size > 0;
    if (!reuse) {
      /** 轨道矩形**只在真去量的时候**读（流式增长那条路径一次 layout 都不碰） */
      const scrollerRect = scroller.getBoundingClientRect();
      contentTopCacheRef.current.clear();
      /*
       * 一次 rect 同时拿到"位置"与"是否在视口"两件事：原来每条消息读**两次**
       * `getBoundingClientRect()`（`toContentPercent` 一次、`isInViewport` 一次），
       * 现在只读一次 —— 布局读取减半，语义不变。
       */
      for (const id of [...userIds, ...pinnedList]) {
        if (contentTopCacheRef.current.has(id)) continue;
        const el = container.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        // 折叠/display:none 的节点 rect 为 0：交给 fallbackPercent，不能缓存成 0
        if (rect.height <= 0) continue;
        contentTopCacheRef.current.set(id, rect.top - scrollerRect.top + scrollTop);
        viewportCacheRef.current.set(id, rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom);
      }
      signatureRef.current = signature;
    }

    const viewportCache = viewportCacheRef.current;
    /**
     * DOM 缺失/折叠（`display:none`、高度 0、虚拟窗口未挂载）时的**稳定位置**：
     * 用消息在完整数组里的顺序按比例铺开。不能跳过 —— 跳过会让折叠的旧 turn
     * 从导航里消失，剩下的点又因为 contentTop≈0 全挤到顶部。
     * 这是 DSH `turnOutline` 的最小等价物：mark 的存在不依赖当前 DOM。
     */
    const fallbackIndex = new Map<string, number>();
    let fallbackCount = 0;
    for (const m of messages) fallbackIndex.set(m.id, fallbackCount++);
    for (const pid of pinnedList) {
      if (!fallbackIndex.has(pid)) fallbackIndex.set(pid, fallbackCount++);
    }
    /** 轨道顺序（= 大纲顺序，没有大纲时 = 窗口顺序）；`data-turn-index` 用它 */
    const turnIndexOf = new Map<string, number>();
    userIds.forEach((id, i) => turnIndexOf.set(id, i));
    /**
     * 未加载 turn 的位置：在**大纲顺序**上，用相邻两侧已量到的内容坐标做线性插值。
     *
     * 为什么不能直接给个比例下标：窗口内那 200 条已经有真实内容坐标，窗口外的若按
     * 下标比例铺开，同一个会话里两套坐标系会在接缝处错位（刻度一半按内容、一半按条数，
     * 相邻两轮的间距会突变）。插值让两套坐标系在这条轨道上可比较、且单调。
     */
    const measuredPercent = (id: string): number | null => {
      const contentTop = contentTopCacheRef.current.get(id);
      if (contentTop === undefined) return null;
      return Math.max(0, Math.min(100, (contentTop / totalHeight) * 100));
    };
    const interpolatedPercent = (index: number): number | null => {
      let before: number | null = null;
      for (let i = index - 1; i >= 0; i--) {
        const p = measuredPercent(userIds[i]);
        if (p !== null) {
          before = p;
          break;
        }
      }
      let after: number | null = null;
      for (let i = index + 1; i < userIds.length; i++) {
        const p = measuredPercent(userIds[i]);
        if (p !== null) {
          after = p;
          break;
        }
      }
      if (before !== null && after !== null) return (before + after) / 2;
      if (before !== null) return before;
      if (after !== null) return after;
      // 一个都没量到（整窗都卸了）：只能按顺序铺开
      return userIds.length > 0 ? (index / userIds.length) * 100 : null;
    };
    const fallbackPercent = (id: string): number | null => {
      const idx = turnIndexOf.get(id);
      if (idx !== undefined) return interpolatedPercent(idx);
      const old = fallbackIndex.get(id);
      if (old === undefined || fallbackCount <= 0) return null;
      return ((old + 0.5) / fallbackCount) * 100;
    };
    const toPercent = (id: string): number | null => {
      const measured = measuredPercent(id);
      return measured !== null ? measured : fallbackPercent(id);
    };

    const newMarkers: MarkerPosition[] = [];
    for (const msgId of userIds) {
      const percent = toPercent(msgId);
      if (percent === null) continue;
      const windowRow = isLoadedTurn(msgId) ? messages.find((m) => m.id === msgId) : undefined;
      newMarkers.push({
        messageId: msgId,
        topPercent: percent,
        inViewport: viewportCache.get(msgId) ?? false,
        pinned: false,
        loaded: isLoadedTurn(msgId),
        preview: windowRow?.content ?? outlineById.get(msgId)?.prompt ?? "",
        turnIndex: turnIndexOf.get(msgId),
      });
    }
    for (const pid of pinnedList) {
      const percent = toPercent(pid);
      if (percent === null) continue;
      const windowRow = messages.find((m) => m.id === pid);
      newMarkers.push({
        messageId: pid,
        topPercent: percent,
        inViewport: viewportCache.get(pid) ?? false,
        pinned: true,
        loaded: true,
        preview: windowRow?.content ?? "",
      });
    }

    newMarkers.sort((a, b) => a.topPercent - b.topPercent);

    // 最小间距避让：历史消息密集（或轨道较矮）时相邻点可能完全重叠。
    // 正反两遍扫描把冲突点推开，保证相邻点至少相距 MIN_GAP_PX；
    // 轨道两端放不下时由下方越界保护收拢，仅端点允许少量压缩。
    const minGapPct = (MIN_GAP_PX / Math.max(1, viewportHeight)) * 100;
    if (newMarkers.length > 1 && minGapPct > 0) {
      for (let i = 1; i < newMarkers.length; i++) {
        const minTop = newMarkers[i - 1].topPercent + minGapPct;
        if (newMarkers[i].topPercent < minTop) {
          newMarkers[i] = { ...newMarkers[i], topPercent: minTop };
        }
      }
      for (let i = newMarkers.length - 2; i >= 0; i--) {
        const maxTop = newMarkers[i + 1].topPercent - minGapPct;
        if (newMarkers[i].topPercent > maxTop) {
          newMarkers[i] = { ...newMarkers[i], topPercent: maxTop };
        }
      }
      // 越界保护（端点少量重叠优于溢出 rail）
      for (const m of newMarkers) {
        m.topPercent = Math.max(0, Math.min(100, m.topPercent));
      }
    }

    /*
     * 刻度太密时切换成**可滚动的阶梯**（对照 DSH：「阶梯高于外框时在框内滚动并以渐变
     * 淡出标示可滚方向」）。1000 轮塞进 800px 轨道，若仍按百分比铺开，最小间距避让会把
     * 它们全压到同一处 —— 看起来有刻度、实际点不准（等于没有导航）。
     * 判定：刻度数 × 最小间距 > 轨道高度。
     */
    const ladder = newMarkers.length * MIN_GAP_PX > viewportHeight;
    if (ladder) {
      // 阶梯模式：位置改成"按序号的等间距 px"，顺序即 turn 顺序
      newMarkers.sort((a, b) => (turnIndexOf.get(a.messageId) ?? 0) - (turnIndexOf.get(b.messageId) ?? 0));
      newMarkers.forEach((m, i) => {
        m.ladderTop = i * MIN_GAP_PX;
      });
    }

    setLadderHeight(ladder ? newMarkers.length * MIN_GAP_PX : 0);
    setMarkers(newMarkers);
    const firstInViewport = newMarkers.find((m) => m.inViewport && !m.pinned);
    setActiveId(firstInViewport?.messageId || null);
  }, [messages, containerRef, pinnedIds, outline]);

  /**
   * 合并成"一帧最多一次"（第 233 轮审计）：
   * 流式 flush（100ms）+ 滚动 + resize 可能在同一帧里各要一次重算 —— 原来每次都真跑一遍。
   */
  const frameRef = useRef(0);
  const scheduleMeasure = useCallback(() => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      measureNow();
    });
  }, [measureNow]);
  useEffect(() => () => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
  }, []);

  // Recalculate on content / pinned changes (after DOM settles).
  useEffect(() => {
    scheduleMeasure();
    const t1 = setTimeout(scheduleMeasure, 60);
    const t2 = setTimeout(scheduleMeasure, 250);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [messages, pinnedIds, scheduleMeasure]);

  // Listen to the REAL scroller.
  useEffect(() => {
    const scroller = scrollElRef.current;
    if (!scroller) return;
    // P2-10: 滚动回调里的 rAF 句柄必须保存 —— 原实现每帧新建一个 requestAnimationFrame，
    // 卸载后仍然会执行（对已卸载组件 setState + 一堆 DOM 查询），且在快速滚动时
    // 叠加多个待执行帧。这里合并为「最多一个待执行帧」，并在清理中取消。
    let raf = 0;
    const onScroll = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        measureNow();
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
  }, [measureNow, railRect]);

  const jumpTo = useCallback((messageId: string, topPercent?: number) => {
    /** 父组件统一处理：DOM 命中 + 虚拟列表 fallback（隐藏行没有 DOM） */
    const handled = onJump?.(messageId);
    if (handled === true) return;
    const container = containerRef.current;
    const scroller = scrollElRef.current;
    if (container) {
      const el = container.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
      if (el) {
        if (scroller) {
          const target = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
          scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
        } else {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }
    }
    /**
     * 最后兜底：按标记的百分比滚到目标附近，虚拟列表下一拍会把它挂出来。
     * 有的会话 DOM 索引失效 / 目标正好被虚拟窗口卸掉时，这条保证点击一定有位移。
     */
    if (scroller && typeof topPercent === "number" && Number.isFinite(topPercent)) {
      scroller.scrollTo({ top: Math.max(0, (topPercent / 100) * scroller.scrollHeight - 24), behavior: "smooth" });
    }
  }, [containerRef, onJump]);

  /**
   * 激活一个刻度：已加载 ⇒ 窗口内跳转（`jumpTo`）；未加载 ⇒ 交给宿主按 turn 取历史（`SBM-8`）。
   *
   * 未加载刻度**不许**落回 `jumpTo` 的百分比兜底：那会滚到当前窗口里一个无关的位置，
   * 让人以为跳到了目标（比"点了没反应"更难发现）。宿主没给 `onTurnJump` 时什么都不做。
   */
  const activate = useCallback((marker: MarkerPosition) => {
    if (!marker.loaded && !marker.pinned) {
      const entry = outline?.find((e) => e.id === marker.messageId);
      if (entry && onTurnJump) onTurnJump({ id: entry.id, timestamp: entry.timestamp });
      return;
    }
    jumpTo(marker.messageId, marker.topPercent);
  }, [jumpTo, onTurnJump, outline]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    // Wheel over the rail cycles to the next/previous user marker.
    e.preventDefault();
    e.stopPropagation();
    const userMarkers = markers.filter((m) => !m.pinned);
    if (userMarkers.length === 0) return;
    const activeIdx = userMarkers.findIndex((m) => m.messageId === activeId);
    const delta = e.deltaY > 0 ? 1 : -1;
    const next = userMarkers[(activeIdx + delta + userMarkers.length) % userMarkers.length];
    activate(next);
    setActiveId(next.messageId);
  }, [markers, activeId, activate]);

  const hoveredMarker = hoverId ? markers.find((m) => m.messageId === hoverId) : null;
  if (markers.length === 0 || !railRect) return null;

  /**
   * 阶梯模式（刻度太密）时，每个刻度按 `ladderTop` 绝对定位，容器可滚。
   * 非阶梯模式保持原来的百分比轨道（`SBM-4` 钉住的"按内容比例"语义不变）。
   */
  const railInnerStyle: React.CSSProperties | null =
    ladderHeight > 0 ? { position: "relative", height: ladderHeight } : null;

  const rail = (
    <div
      className={`scrollbar-markers-rail ${ladderHeight > 0 ? "is-ladder" : ""}`}
      style={{ top: railRect.top, bottom: undefined, height: railRect.bottom - railRect.top, left: railRect.left, right: undefined }}
      onWheel={handleWheel}
    >
      <div
        className={ladderHeight > 0 ? "scrollbar-markers-ladder" : "scrollbar-markers-ladder is-static"}
        style={railInnerStyle ?? undefined}
      >
      {markers.map((marker) => (
        <div
          key={marker.messageId}
          data-message-id={marker.messageId}
          data-turn-index={marker.pinned ? undefined : marker.turnIndex}
          className={`scrollbar-marker ${marker.inViewport ? "in-viewport" : ""} ${
            activeId === marker.messageId && !marker.pinned ? "active" : ""
          } ${marker.pinned ? "pinned" : ""} ${marker.loaded ? "" : "unloaded"}`}
          style={{
            top: marker.ladderTop !== undefined ? `${marker.ladderTop}px` : `calc(${marker.topPercent}% - 3px)`,
          }}
          onClick={() => {
            if (marker.pinned) onPinClick?.(marker.messageId);
            activate(marker);
          }}
          onMouseEnter={() => setHoverId(marker.messageId)}
          onMouseLeave={() => setHoverId(null)}
          title=""
        />
      ))}
      </div>
      {hoveredMarker && (
        <div
          className="scrollbar-marker-preview"
          style={{
            top: hoveredMarker.ladderTop !== undefined
              ? `calc(${Math.min(100, (hoveredMarker.ladderTop / Math.max(1, railRect.bottom - railRect.top)) * 100)}%)`
              : `calc(${hoveredMarker.topPercent}% )`,
            transform: hoveredMarker.topPercent > 65
              ? "translateY(calc(-100% - 14px))"
              : "translateY(14px)",
          }}
        >
          <div className="scrollbar-marker-preview-role">
            {hoveredMarker.loaded ? "User" : "Not loaded"}
          </div>
          <div className="scrollbar-marker-preview-text">
            {(hoveredMarker.preview || "").slice(0, 240) || "(no text)"}
          </div>
        </div>
      )}
    </div>
  );

  return createPortal(rail);
});
