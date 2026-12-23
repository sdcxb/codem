import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useImperativeHandle } from "react";
import { useAppStore, MessageAttachment, type Message } from "../store";
import { useProjectStore } from "../core/store";
import { mergeAssistantGroup } from "./assistant-group-merge";
/* 第 215 波：模型选择器要能标出「当前不可用」的免费模型（判定与文案都在 model-index / service 里） */
import { isFreeModelId } from "../core/free-model-plugin/model-index";
import { modelModalityLabel as modalityLabelForModel } from "../core/llm/model-modality";
import { freeModelPlugin } from "../core/free-model-plugin/service";
/*
 * 第 2 步：`./MessageBubble` 现在是**入口 + 桌面平台适配器**，
 * 气泡骨架由共享实现 `packages/ui/src/message-bubble.tsx` 渲染（默认路径已切换，没有第二份）。
 */
import { MessageBubble } from "./MessageBubble";
import { SegmentDivider } from "./SegmentDivider";
import { getContextManager } from "../core/context/context";
import { segmentDividerAnchors, segmentDiagnostics } from "../core/storage/thread-history";
import { useStableMessageHandlers } from "./useStableMessageHandlers";
import { computeHasAssistantAfter } from "../core/ui/message-suffix";
import { computeVirtualWindow, estimateMessageHeight, captureScrollAnchor, computeOffsets, scrollTopForAnchor, type ScrollAnchor, type VirtualWindow } from "../core/ui/virtual-window";
import { isMachineInjectedMessage } from "../core/storage/session";
import { ContinueBar } from "./ContinueBar";
import { GoalModeBar } from "./GoalModeBar";
import { useGoalView } from "./useGoalView";
import { InputArea } from "./InputArea";
import { SelectionTooltip } from "./SelectionTooltip";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";
import type { CollaborationMode } from "../core/agent/agent";
import { AgentPanel } from "./AgentPanel";
import { AgentDetail } from "./AgentDetail";
import { SnapshotPanel } from "./SnapshotPanel";
import { ContextMonitor } from "./ContextMonitor";
import { FullHistoryPanel } from "./FullHistoryPanel";
import { warmSessionMessageCounts } from "../core/storage/message";
import { WaterLevelBanner } from "./WaterLevelBanner";
import { SandboxAllowPrompt } from "./SandboxAllowPrompt";
import { SideSessionPanel } from "./SideSessionPanel";
import { GitInfoPanel } from "./GitInfoPanel";
import { SubagentTask } from "../core/subagent/subagent";
import { getSubagentRuntime } from "../core/subagent/index";
import { useLang, S } from "../core/i18n/lang";
import { MIMO_MODELS, getConfiguredApiModels } from "../core/model-config";
import { groupModelsByFamily, isUnknownModelName, modelRoleSlots, type ModelFamily } from "./model-menu-groups";
import { getModelProfileManager, type TaskSlot } from "../core/llm/model-profile";
import { ScrollbarMarkers } from "./ScrollbarMarkers";
import { listPinnedIds, togglePin, subscribePins } from "../core/nav-pins";
import { ScrollToBottomIndicator } from "./ScrollToBottomIndicator";
import { useScrollState, useUnreadMessagesTracker } from "../hooks/useScrollState";
import { markSessionRead } from "../core/session/session-read-state";
import { getSession as getStoredSession } from "../core/storage/session";
import { latestTodoListForSession } from "../core/llm/tools/show-todo";
import { useDomainReady } from "../hooks/use-domain-ready";
// Lucide icons — replacing all emoji icons with professional vector icons
import {
  PanelLeftClose, PanelLeftOpen, ChevronDown, Brain, Bot, Camera, BarChart3, LayoutGrid,
  Search, X, GitFork, RotateCcw, Check, AlertTriangle, Hammer, ClipboardList, Zap,
  Activity, Pencil, Paperclip, Clock, History,
} from "lucide-react";
import { HeaderViewActions, type HeaderViewAction } from "./chat/HeaderViewActions";
// P2 #38: framer-motion for smooth list animations
import { motion, AnimatePresence } from "framer-motion";
// P1: 高级功能组件
import { CorrectionModeToggle } from "./CorrectionModeToggle";
import { StreamingWaitIndicator } from "./StreamingWaitIndicator";
import { TodoListDisplay } from "./TodoListDisplay";
import { PanelSidebar } from "./PanelSidebar";
// P2: 体验提升组件
import { QuickPhraseSelector } from "./QuickPhraseSelector";
import { PromptDraftPicker } from "./PromptDraftPicker";
import { QuickAccessCards } from "./QuickAccessCards";
import { RunStatusBar } from "./RunStatusBar";
import { NewChatPage } from "./NewChatPage";
import type { RunPhase } from "../core/llm/run-status-tracker";
// P2: 存储
import { loadQuickPhrases, type QuickPhrase } from "../core/storage/settings";
import { loadPromptDrafts, type PromptDraft } from "../core/storage/prompt-draft";
import { getAgentRegistry } from "../core/agent/agent";
import { getSettingJSON, setSettingJSON } from "../core/storage/settings";
import { SlotBridge, SlotListBridge } from "../core/slots/SlotBridge";
import { JobsBadge, type JobView } from "./JobsBadge";
import { DeliverableFiles } from "./DeliverableFiles";
import { TrajectoryPanel } from "./TrajectoryPanel";
/** 第 184 波（F5）：删除失败不许抹记录 —— 两条面板路径共用同一份实现 */
import { deleteGeneratedFiles } from "../core/ui/generated-files-cleanup";
import { decideAutoScroll } from "../core/ui/scroll-pinning";
import { useEdgeFade } from "./EdgeFade";
import { playSoundCue } from "../core/ui/sound-cues";
import { useShallow } from "zustand/react/shallow";

interface ChatPanelProps {
  onSend: (message: string, attachments?: MessageAttachment[], selectedSkills?: string[]) => void;
  onCancel: () => void;
  /**
   * Send a guidance message to the currently running agentic loop.
   *
   * 2026-10-18：**必须带附件** —— 旧签名只有文本，流式期间追加的图片在
   * 这里就被丢掉（真机报"模型说没看到图片"）。判据 `GUIDE-ATT-2`。
   */
  onSendGuidance?: (message: string, attachments?: MessageAttachment[]) => void;
  onToggleSidebar: () => void;
  /** 侧边栏当前是否展开（决定收起/展开图标） */
  sidebarOpen?: boolean;
  onFork?: (messageIndex: number) => void;
  onRegenerate?: (messageIndex: number) => void;
  /** P0: Edit a message and resend from that point */
  onEditAndResend?: (messageId: string, newContent: string) => void;
  /** P0 (message-rewind 对标): Edit a user message and resend it in a new
   *  forked session (original session kept untouched). */
  onEditAndRewind?: (messageId: string, newContent: string) => void;
  /** P0: Restore message content to input box — handled internally by ChatPanel */
  onReEdit?: (content: string) => void;
  /** P0: Session ID for DB persistence */
  sessionId?: string;
  connected: boolean;
  model: string;
  onModelChange: (model: string, providerId?: string) => void;
  mode?: "cli" | "api";
  providerId?: string;
collaborationMode?: CollaborationMode;
onModeChange?: (mode: CollaborationMode) => void;
projectPath?: string;
/** Current session ID for per-session streaming state */
currentSessionId?: string;
/**
 * 关键自动压缩提示（由 App 的会话级计数在下发节拍触发）。
 * 普通压缩不传任何 UI 状态；这里只在“压过多次”时出现一次。
 */
criticalCompactionNotice?: { sessionId?: string; compactions: number } | null;
onDismissCriticalCompactionNotice?: () => void;
/** Called when user clicks a citation in notebook mode */
onCitationClick?: (sourceName: string) => void;
/** Called when user clicks a source in the metadata-driven sources panel */
onSourceClick?: (sourceId: string, chunkIndex?: number) => void;
/** P3/P4: Active notebook ID for source selector in InputArea */
notebookId?: string;
}

const MODEL_SLOT_LABELS: Record<TaskSlot, { zh: string; en: string }> = {
  chat: { zh: "主对话", en: "Chat" },
  subagent: { zh: "子智能体", en: "Sub-agent" },
  memory: { zh: "记忆", en: "Memory" },
  compaction: { zh: "压缩", en: "Compaction" },
  vision: { zh: "视觉", en: "Vision" },
  tts: { zh: "语音", en: "TTS" },
  imageGen: { zh: "生图", en: "Image" },
  embedding: { zh: "嵌入", en: "Embedding" },
};

const MODEL_FAMILY_LABELS: Record<ModelFamily, { zh: string; en: string }> = {
  free: { zh: "免费模型", en: "Free models" },
  deepseek: { zh: "DeepSeek", en: "DeepSeek" },
  anthropic: { zh: "Anthropic", en: "Anthropic" },
  openai: { zh: "OpenAI", en: "OpenAI" },
  gemini: { zh: "Gemini", en: "Gemini" },
  moonshot: { zh: "Moonshot", en: "Moonshot" },
  mimo: { zh: "MiMo", en: "MiMo" },
  other: { zh: "其它模型", en: "Other models" },
};

/**
 * 段式上下文开关（P0-4 / D11）：只在**渲染时**现读，避免把面板刚改的值缓存住。
 * 读不到一律当"关"—— 界面不该因为配置读取失败而多画一条分隔线。
 */
function segmentEpochsOn(): boolean {
  try {
    return getContextManager().getConfig().segmentEpochs === true;
  } catch {
    return false;
  }
}

/**
 * 一条可见渲染块（单条消息，或 unified 模式下合并后的 assistant 组）。
 *
 * 所有渲染标记在 `chatBlocks` 里**一次算完**（见 ChatPanel 内的 useMemo）：
 * 虚拟列表每滚一下只切片 + 渲染可视区，不再回算回合边界。
 */
interface ChatBlock {
  msg: Message;
  /** 在 displayMessages（已过滤机器提醒）里的下标：MessageBubble 的 `index` 用它 */
  origIndex: number;
  /** 合并组最后一员在 displayMessages 里的下标（未合并 = undefined） */
  groupLastIdx?: number;
  /** 本回合最后一条 assistant */
  isLastInTurn: boolean;
  /** 整列里还有没有更晚的 assistant（最新一条不折叠） */
  isLatestMessage: boolean;
  /** 本条结束了一个 Q&A 回合（下一条是用户消息，或整列到头） */
  isTurnEnd: boolean;
  /** 本回合里有 assistant 回应（"任务完成"徽章的前提） */
  isTurnWithResponse: boolean;
  /** 本回合末尾停在未验证提醒且没有回应 ⇒ 显示"待验证" */
  turnHasUnverifiedNudge: boolean;
  /** 是不是整列最后一块（入场动画只给它） */
  isLatestBlock: boolean;
  /** 在 store 的**有界窗口**里的下标（分叉/重发/编辑用它；App 侧同口径） */
  storeIndex: number;
}

interface VirtualChatListHandle {
  /**
   * 把一个（可能**还没挂载**的）块滚进视口；返回 `false` = 它不在这段窗口里
   * （调用方据此退回 DOM 查找，绝不假装"跳转成功"）。
   */
  scrollToBlockId: (messageId: string) => boolean;
}

/** 少于这个块数就整列渲染：小会话不值得为虚拟化引入留白（也让组件测试保持原样） */
const CHAT_VIRTUALIZE_THRESHOLD = 30;
/** 可视区上下各多挂几块，滚动/测量时不至于露出空白 */
const CHAT_VIRTUALIZE_OVERSCAN = 6;

interface VirtualChatListProps {
  blocks: ChatBlock[];
  /** `.chat-body`（真正的滚动容器）：可视窗口按它的 clientHeight 计算 */
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  /** 会话切换：高度缓存与锚点必须重置，否则会拿上一个会话的高度算留白 */
  sessionKey: string;
  renderBlock: (block: ChatBlock) => React.ReactNode;
}

/**
 * 有界窗口内的虚拟列表。
 *
 * ## 为什么滚动状态住在这里（而不是 ChatPanel）
 *
 * 改前 `chatScrollTop` 是 ChatPanel 的 state：每滚一下整列（最多上百条消息、
 * 每条都要重算回合边界/合并组）跟着重渲染。现在滚动 → 本组件 setState →
 * 只重建**可视区附近**这几十块；ChatPanel 与 `chatBlocks` 都不参与。
 *
 * 高度 = 已测量（wrapper `offsetHeight`）+ 容器的行间距（`gap`，一次测量）。
 * 留白、偏移、锚点全部从这一份 `heights` 算出来 —— 三者同源，滚到哪都不会出现"空窗"。
 */
const VirtualChatList = React.forwardRef<VirtualChatListHandle, VirtualChatListProps>(
  function VirtualChatList({ blocks, scrollerRef, sessionKey, renderBlock }, ref) {
    /** 已测量的块高度（不含容器行间距；model 高度在下面统一 + gapPx） */
    const heightsRef = useRef(new Map<string, number>());
    const [measureTick, setMeasureTick] = useState(0);
    const [scrollTick, setScrollTick] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    /** `.messages-container` 的 row-gap：flex 间距不在 wrapper 高度里，必须计入 model */
    const [gapPx, setGapPx] = useState(0);
    const scrollTopRef = useRef(Number.MAX_SAFE_INTEGER);
    const heightsMirrorRef = useRef<number[]>([]);
    const indexByIdRef = useRef(new Map<string, number>());
    const virtualWindowRef = useRef<VirtualWindow | null>(null);
    const anchorRef = useRef<ScrollAnchor | null>(null);
    const prevFirstIdRef = useRef<string | null>(null);
    const prevLenRef = useRef(0);
    const measureRefs = useRef(new Map<string, (el: HTMLElement | null) => void>());
    const observersRef = useRef(new Map<string, ResizeObserver>());

    const estimates = useMemo(() => blocks.map((b) => estimateMessageHeight(b.msg)), [blocks]);
    const heights = useMemo(() => {
      void measureTick;
      return blocks.map((b, i) => {
        const measured = heightsRef.current.get(b.msg.id);
        return (measured && measured > 0 ? measured : estimates[i]) + gapPx;
      });
    }, [blocks, estimates, measureTick, gapPx]);
    const virtualize = blocks.length > CHAT_VIRTUALIZE_THRESHOLD;
    const virt: VirtualWindow = virtualize
      ? computeVirtualWindow(heights, scrollTopRef.current, viewportHeight, CHAT_VIRTUALIZE_OVERSCAN)
      : { start: 0, end: blocks.length, top: 0, bottom: 0, totalHeight: 0 };
    virtualWindowRef.current = virt;

    /** 视口上方那块被测量修正时，把它相对估算的差值补回 scrollTop（否则可见内容会跳） */
    const applyHeight = (id: string, next: number) => {
      if (!Number.isFinite(next) || next <= 0) return;
      const prev = heightsRef.current.get(id) ?? 0;
      if (Math.abs(prev - next) <= 1) return;
      heightsRef.current.set(id, next);
      const idx = indexByIdRef.current.get(id);
      const win = virtualWindowRef.current;
      const el = scrollerRef.current;
      if (idx !== undefined && win && el && idx < win.start && prev > 0) {
        el.scrollTop += next - prev;
        scrollTopRef.current = el.scrollTop;
      }
      setMeasureTick((v) => v + 1);
    };

    const measureBlock = (id: string): ((el: HTMLElement | null) => void) => {
      let cb = measureRefs.current.get(id);
      if (cb) return cb;
      cb = (el: HTMLElement | null) => {
        if (!el) {
          const ro = observersRef.current.get(id);
          ro?.disconnect();
          observersRef.current.delete(id);
          return;
        }
        applyHeight(id, el.offsetHeight);
        if (typeof ResizeObserver === "undefined" || observersRef.current.has(id)) return;
        const ro = new ResizeObserver(() => applyHeight(id, el.offsetHeight));
        ro.observe(el);
        observersRef.current.set(id, ro);
      };
      measureRefs.current.set(id, cb);
      return cb;
    };

    useImperativeHandle(ref, () => ({
      scrollToBlockId(messageId: string) {
        const index = indexByIdRef.current.get(messageId) ?? -1;
        const el = scrollerRef.current;
        if (index < 0 || !el) return false;
        const top = Math.max(0, computeOffsets(heights)[index] - 12);
        el.scrollTop = top;
        scrollTopRef.current = el.scrollTop;
        setScrollTick((t) => t + 1);
        return true;
      },
    }));

    // 会话切换：高度缓存/锚点清零，并回到"最新"（窗口是尾部一页，用户进来先看最新）
    useLayoutEffect(() => {
      heightsRef.current.clear();
      anchorRef.current = null;
      prevFirstIdRef.current = null;
      prevLenRef.current = 0;
      const el = scrollerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        scrollTopRef.current = el.scrollTop > 0 ? el.scrollTop : Number.MAX_SAFE_INTEGER;
      } else {
        scrollTopRef.current = Number.MAX_SAFE_INTEGER;
      }
      setMeasureTick((v) => v + 1);
      setScrollTick((v) => v + 1);
    }, [sessionKey, scrollerRef]);

    // 视口高度（`.chat-body` 的 clientHeight）——隐藏面板/未布局时是 0 ⇒ 虚拟窗口 fail-open
    useEffect(() => {
      const el = scrollerRef.current;
      if (!el) return;
      const update = () => setViewportHeight(el.clientHeight || 0);
      update();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, [scrollerRef, sessionKey]);

    // 容器行间距：只在会话切换/挂载时量一次（`getComputedStyle` 不便宜，别放进滚动路径）
    useLayoutEffect(() => {
      const container = scrollerRef.current?.querySelector<HTMLElement>(".messages-container")
        ?? scrollerRef.current?.firstElementChild as HTMLElement | null;
      let next = 0;
      try {
        const style = container ? getComputedStyle(container) : null;
        const raw = style?.rowGap || style?.gap || "";
        const parsed = Number.parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 0) next = parsed;
      } catch {
        next = 0;
      }
      setGapPx((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
    }, [sessionKey, scrollerRef]);

    // 滚动：rAF 合并成一次重渲染。滚动状态只活在本组件里，ChatPanel 不参与。
    useEffect(() => {
      const el = scrollerRef.current;
      if (!el) return;
      let raf = 0;
      const onScroll = () => {
        scrollTopRef.current = el.scrollTop;
        anchorRef.current = captureScrollAnchor(heightsMirrorRef.current, el.scrollTop, el.clientHeight);
        if (raf) return;
        const run = () => { raf = 0; setScrollTick((t) => t + 1); };
        raf = typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(run)
          : (setTimeout(run, 16) as unknown as number);
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        el.removeEventListener("scroll", onScroll);
        if (!raf) return;
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
        else clearTimeout(raf as unknown as ReturnType<typeof setTimeout>);
      };
    }, [scrollerRef, sessionKey]);

    /**
     * 前插锚点 + 首块/高度镜像维护。
     *
     * ⚠️ 刻意**没有依赖数组**：每次提交（滚动、测量、折叠状态、新消息）都要维护锚点。
     * 代价是一次 ≤200 项的扫描；收益是这些事一件都不需要 ChatPanel 重渲染。
     */
    useLayoutEffect(() => {
      const el = scrollerRef.current;
      if (!el) return;
      const ids = blocks.map((b) => b.msg.id);
      const firstId = ids[0] ?? null;
      const prevFirst = prevFirstIdRef.current;
      const prevLen = prevLenRef.current;
      const indexOfPrevFirst = prevFirst ? ids.indexOf(prevFirst) : -1;
      /**
       * "首块换了、原首块还在" = 向上翻页**前插**。
       * 翻页前捕获的锚点（index+delta）在旧下标里；前插了 `shift` 块后，
       * 同一条内容的新位置 = 新 heights 坐标里的 `index + shift`。
       */
      const prepended = virtualize && firstId !== null && prevFirst !== null && firstId !== prevFirst;
      const anchor = anchorRef.current;
      if (prepended && anchor) {
        const shift = indexOfPrevFirst >= 0 ? indexOfPrevFirst : Math.max(0, blocks.length - prevLen);
        const top = scrollTopForAnchor(heights, { index: anchor.index + shift, delta: anchor.delta });
        if (Math.abs(top - el.scrollTop) > 1) {
          el.scrollTop = top;
          scrollTopRef.current = el.scrollTop;
          setScrollTick((t) => t + 1);
        }
      }
      prevFirstIdRef.current = firstId;
      prevLenRef.current = blocks.length;
      heightsMirrorRef.current = heights;
      indexByIdRef.current = new Map(ids.map((id, i) => [id, i]));
      anchorRef.current = el.clientHeight > 0
        ? captureScrollAnchor(heights, scrollTopRef.current, el.clientHeight)
        : null;
    });

    if (!virtualize) {
      return <>{blocks.map((block) => renderBlock(block))}</>;
    }
    /**
     * 下留白还要补一个行间距：model 高度按"每块 + 一个 gap"计，而列表**末尾**
     * 没有"最后一块之后的 gap"；不补的话滚到底会差 10px（最后一点内容够不到）。
     */
    const bottomSpacer = virt.bottom + (virt.end >= blocks.length ? gapPx : 0);
    return (
      <>
        {/* 上留白 = 已滚过去的块高度（含行间距；首块时没有"块+间距"之前的间距） */}
        {virt.top > 0 && <div aria-hidden="true" style={{ height: Math.max(0, virt.top - gapPx) }} />}
        {blocks.slice(virt.start, virt.end).map((block) => (
          <div
            key={block.msg.id}
            ref={measureBlock(block.msg.id)}
            data-virtual-block="true"
            data-block-id={block.msg.id}
            style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", flex: "0 0 auto", minWidth: 0 }}
          >
            {renderBlock(block)}
          </div>
        ))}
        {bottomSpacer > 0 && <div aria-hidden="true" style={{ height: bottomSpacer }} />}
      </>
    );
  },
);

export function ChatPanel({ onSend, onCancel, onSendGuidance, onToggleSidebar, sidebarOpen = true, onFork, onRegenerate, onEditAndResend, onEditAndRewind, onReEdit, sessionId, connected, model, onModelChange, mode = "cli", providerId = "mimo", collaborationMode = "default", onModeChange, projectPath, currentSessionId, criticalCompactionNotice, onDismissCriticalCompactionNotice, onCitationClick, onSourceClick, notebookId }: ChatPanelProps) {

  const lang = useLang();
  /*
   * 第 6 轮：**逐字段选择**，不再 `useAppStore()` 整店订阅。
   *
   * 整店订阅等于「任何一次 `set()` 都重渲染本组件」—— 包括它根本不读的字段
   * （反馈、持久化告警、其他会话的活跃标记…）。`useShallow` 一次挑出真正用到的字段：
   * 语义等价（任一字段变 ⇒ 重渲染），但无关字段变 ⇒ 不重渲染。
   * 判据：`src/test/store-subscription-baseline.test.tsx`（无关字段变化不得增加 commit 数）。
   */
  const {
    messages, isStreaming, activeSessions, removeGeneratedFiles, hasMoreMessages, isLoadingMore,
    loadMoreMessages, stepProgress, streamStartTime, llmStatus, displayMode, setDisplayMode,
    guidanceMessages, removeGuidanceMessage, messagesReadUnavailable, messagesLoading, loadMoreReadUnavailable,
    loadMoreUnavailableReason, historyTotal, historyWindowTruncated,
    turnOutline, turnOutlineStatus, jumpToTurn, returnToLatest, loadTurnOutline, windowAt,
    jumpUnavailableReason,
  } = useAppStore(
    useShallow((s) => ({
      messages: s.messages,
      isStreaming: s.isStreaming,
      activeSessions: s.activeSessions,
      removeGeneratedFiles: s.removeGeneratedFiles,
      hasMoreMessages: s.hasMoreMessages,
      isLoadingMore: s.isLoadingMore,
      loadMoreMessages: s.loadMoreMessages,
      stepProgress: s.stepProgress,
      streamStartTime: s.streamStartTime,
      llmStatus: s.llmStatus,
      displayMode: s.displayMode,
      setDisplayMode: s.setDisplayMode,
      guidanceMessages: s.guidanceMessages,
      removeGuidanceMessage: s.removeGuidanceMessage,
      messagesReadUnavailable: s.messagesReadUnavailable,
      messagesLoading: s.messagesLoading,
      loadMoreReadUnavailable: s.loadMoreReadUnavailable,
      /** 具体解释：索引不可用 / 日志尾部只有最近 N 条；不能只给一个布尔 */
      loadMoreUnavailableReason: s.loadMoreUnavailableReason,
      /** 会话真实条数（`messages.page` 的 total；`null` = 这次没读到，未知）——不是窗口长度 */
      historyTotal: s.historyTotal,
      /** 窗口因上限丢过历史 ⇒ 界面必须如实说明"只保留最近 N 条" */
      historyWindowTruncated: s.historyWindowTruncated,
      /** 完整会话轮次大纲：轨道画的是**整个会话**，不只是 200 条窗口（`SBM-7`） */
      turnOutline: s.turnOutline,
      turnOutlineStatus: s.turnOutlineStatus,
      jumpToTurn: s.jumpToTurn,
      returnToLatest: s.returnToLatest,
      loadTurnOutline: s.loadTurnOutline,
      windowAt: s.windowAt,
      jumpUnavailableReason: s.jumpUnavailableReason,
    })),
  );
  const { currentSession, currentProject } = useProjectStore(
    useShallow((s) => ({ currentSession: s.currentSession, currentProject: s.currentProject })),
  );
  const [showModelPicker, setShowModelPicker] = useState(false);
  /*
   * 用户实报：暂停免费模型插件后，模型菜单没有刷新，仍能选已经停掉的免费模型。
   * 菜单的 `models` 在 render 时计算；插件暂停只写设置、不触发本组件重渲染。
   * 这里监听与其它设置写入一致的变更事件，强制重算一次（开关恢复后同理）。
   */
  const [, setModelSettingsTick] = useState(0);
  useEffect(() => {
    const handler = () => setModelSettingsTick((n) => n + 1);
    window.addEventListener("codem-settings-changed", handler);
    return () => window.removeEventListener("codem-settings-changed", handler);
  }, []);
  const [showEffortPicker, setShowEffortPicker] = useState(false);
  const [showReasoning, setShowReasoning] = useState(true);
  const [stepTooltipLocked, setStepTooltipLocked] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  /** 真正的滚动容器（`.chat-body`）：虚拟列表要按它的 clientHeight 算可视区 */
  const chatBodyRef = useRef<HTMLDivElement>(null);
  /** 虚拟列表的 imperatives：搜索/跳转到**未挂载**的消息时按块的模型高度滚过去 */
  const virtualListRef = useRef<VirtualChatListHandle | null>(null);

  // P0 (dsh-navbar 精选 pin): 会话变化时加载该会话精选列表
  const activeSessionId = sessionId || currentSession?.id || "";
  /**
   * ## WS3：主对话只渲染**有界窗口**（store 的 `messages`）
   *
   * 改前这里在每个 `messages` 变化时都调 `readContextHistory(activeSessionId)` ——
   * 数据层把「时间线 + 模型视图」各读一遍（同步、整会话投影）。大会话（2 万条）
   * 光这一条就足以把渲染进程推到 GB 级；这是 4.1GB OOM 的数据层根因之一。
   *
   * 现在：
   * - `sourceMessages` 就是 store 用 `messages.page` 取的**尾部窗口**（首屏 50、上限 200），
   *   向上翻页走 `loadMoreMessages` 的 keyset 游标（与完整历史同一个引擎契约）；
   * - 完整历史（含被压缩的 hidden / 被索引裁剪的 trimmed 行）**只**在
   *   `FullHistoryPanel` 里按页查看 —— 主对话不再持有一份"全量时间线"；
   * - `historyTotal` / `historyWindowTruncated` 是"窗口不是全部"的**如实标记**，
   *   界面据此说明"内存里只保留最近 N 条"，绝不把窗口长度冒充历史条数。
   */
  const sourceMessages = messages;
  const lastMessage = sourceMessages[sourceMessages.length - 1];
  /** 窗口下标 → 消息：分叉/重发/编辑都用它（App 侧按 `useAppStore().messages` 解释下标） */
  const storeIndexById = useMemo(
    () => new Map(sourceMessages.map((m, i) => [m.id, i])),
    [sourceMessages],
  );
  const [showFullHistory, setShowFullHistory] = useState(false);

  /**
   * 会话切换/新建时预热它的**消息计数**（`messages.count`，O(1)，不读正文）。
   *
   * ## 为什么不是预热消息镜像（WS3/WS4 残余）
   *
   * 旧实现是 `warmSessionMessageMirror(activeSessionId)` → `RustMessageMirror.ensureLoaded`
   * ——**每切一个会话就把该会话的整份索引（所有消息正文）读进渲染进程**。
   * 大会话（真机 669 个会话 / 942 MB 库）光切换就能把渲染进程推到 GB 级，这正是 WS3/WS4
   * 要消灭的 OOM 形态；而它当初存在的唯一理由是让 `isHiddenStateAuthoritative`/水位
   * 知道隐藏状态 —— 那件事一次 `messages.count` 就够了。
   *
   * 现在：
   * - 打开/切换会话**只**发一条 O(1) 的计数命令，整份正文只由**显式全量读者**
   *   （分叉/导出/模型建上下文）按需读取；
   * - `isHiddenStateAuthoritative` 由计数回答，水位读数再用计数当"集合是否完整"的校验和；
   * - 计数读失败 ⇒ 状态 `failed`（未知），水位/压缩按未知处理，绝不退回"预热镜像"。
   */
  useEffect(() => {
    void warmSessionMessageCounts(activeSessionId);
  }, [activeSessionId]);
  useEffect(() => {
    if (!activeSessionId) { setPinnedIds(new Set()); return; }
    setPinnedIds(new Set(listPinnedIds(activeSessionId)));
    const unsub = subscribePins(activeSessionId, (ids) => setPinnedIds(new Set(ids)));
    return unsub;
  }, [activeSessionId]);

  const handleTogglePin = useCallback((messageId: string) => {
    if (!activeSessionId) return;
    togglePin(activeSessionId, messageId);
    setPinnedIds(new Set(listPinnedIds(activeSessionId)));
  }, [activeSessionId]);

  // P0: Scroll state tracking
  useScrollState(messagesContainerRef, [messages.length]);
  useUnreadMessagesTracker(messages.length, isStreaming);

  /**
   * 第 72 轮审计：**正在看的会话 = 已读**（侧栏未读徽标的写入点）。
   *
   * 侧栏那个徽标原来是死代码（读一个从没人写的 `session.unreadCount`）。现在它按
   * "已读水位"算，而水位必须有人推进 —— 就是这个 effect：只要你在这个会话里，
   * 水位就跟着消息条数走（未读恒为 0）；你切走之后它才会重新累积。
   *
   * 条数取三者**最大**：库里刚读到的计数（权威）、store 里的计数、界面上已加载的条数 ——
   * 取最大是为了绝不把真实条数估小（估小会凭空多出未读徽标）。
   */
  useEffect(() => {
    if (!activeSessionId) return;
    const mark = () => {
      let fresh: number | undefined;
      try { fresh = getStoredSession(activeSessionId)?.messageCount; } catch { fresh = undefined; }
      markSessionRead(
        activeSessionId,
        Math.max(Number(fresh ?? 0), Number(currentSession?.messageCount ?? 0), messages.length),
      );
    };
    mark();
    /*
     * 5 秒兜一次：`message_count` 由消息写入路径维护，最后一条消息落库可能**晚于**这次 effect
     * 的触发时刻（真机核对时就是这样：水位停在 4、库里已是 5 ⇒ 正在看的会话反而挂着 1 条未读）。
     * `markSessionRead` 只前进、不写重复值 ⇒ 这个轮询不会造成写风暴。
     */
    const timer = setInterval(mark, 5000);
    return () => clearInterval(timer);
  }, [activeSessionId, messages.length, currentSession?.messageCount]);

  /**
   * 第 72 轮审计：把聊天里的待办面板接上**真实数据**。
   *
   * 这个面板（`TodoListDisplay`）原来是**死代码**：`activeTodoId` / `activeTodos`
   * 全仓没有任何 setter 调用点，渲染条件恒假 ⇒ 永不出现；而 `show_todo` 工具一直在往
   * `todo_lists` 写数据（本机库里就有两条）—— "库里有、界面上永远看不到"。
   *
   * 现在：切会话 / 消息变化（工具在回合里写）时取**该会话最近一份**待办清单；
   * 读不到（镜像未就绪）时**保持原状**并等"就绪后重读"，绝不把它当成"没有待办"清空界面。
   */
  const reloadTodoList = useCallback(() => {
    if (!activeSessionId) {
      setActiveTodoId(null);
      setActiveTodos([]);
      return;
    }
    const found = latestTodoListForSession(activeSessionId);
    if (found.status === "unavailable") return; // 保持原状，等就绪后重读
    setActiveTodoId(found.list?.id ?? null);
    setActiveTodos(found.list?.todos ?? []);
  }, [activeSessionId, messages.length]);

  useEffect(() => {
    reloadTodoList();
  }, [reloadTodoList]);

  // `todo_lists` 故意不在首屏预取清单里（行数会随 show_todo 次数增长）⇒ 读侧自己补一次
  useDomainReady("todo_lists", reloadTodoList);

  /**
   * ## 完整会话轮次大纲（`P0-1`）
   *
   * 轨道要能导航**整个会话**，不只是主对话那 200 条窗口。切会话 / 回合结束后读一次：
   * - 回合结束时重读：这一轮新产生了 user turn，大纲必须跟上（否则"最新一轮没有刻度"）；
   * - 读失败只标 `unavailable`（轨道退回只画窗口），**不**弹横幅 ——
   *   用户在这里没有可采取的动作（对齐「不可操作错误只进日志」）。
   */
  useEffect(() => {
    if (!activeSessionId) return;
    if (messages.length === 0) return;
    void loadTurnOutline(activeSessionId);
  }, [activeSessionId, messages.length > 0, isStreaming, loadTurnOutline]);

  /**
   * 按 turn 跳转：轨道上**未加载**的刻度走这条（`SBM-8`）。
   *
   * 取回窗口后把目标行滚到视口顶部；取不到时 store 已经写好 `jumpUnavailableReason`，
   * 界面负责说出来（不过期成"点了没反应"）。
   *
   * ⚠️ 用 ref 转调 `jumpToMessage`：它在下面才定义（依赖 `messages`），
   * 而这里若直接引用会命中 TDZ（`tsc` TS2448 已挡过一次）。
   */
  const jumpToMessageRef = useRef<((id: string) => boolean) | null>(null);
  const handleTurnJump = useCallback(
    (entry: { id: string; timestamp: number }) => {
      if (!activeSessionId) return;
      void jumpToTurn(activeSessionId, entry).then((ok) => {
        if (!ok) return;
        // 两拍：一帧让新窗口挂载，一帧再定位（虚拟列表先要看到块才能滚到它）
        requestAnimationFrame(() => {
          requestAnimationFrame(() => jumpToMessageRef.current?.(entry.id));
        });
      });
    },
    [activeSessionId, jumpToTurn],
  );

  /** 从历史窗口回到最新：重取尾部一页并滚到底 */
  const handleReturnToLatest = useCallback(() => {
    if (!activeSessionId) return;
    void returnToLatest(activeSessionId).then(() => {
      requestAnimationFrame(() => messagesEndRef.current?.scrollIntoView({ behavior: "smooth" }));
    });
  }, [activeSessionId, returnToLatest]);

  /*
   * 第 72 轮审计：附件域（`attachments`）就绪后，把**已加载消息**的附件补上。
   *
   * 与 `message_feedback` 同一成因：附件来自 `attachments` 域的镜像，镜像没就绪时
   * `withMirrorAttachments` 原样返回 ⇒ 那条消息**看起来没有附件**；而消息列表只读一次
   * （翻页/切会话才重读）⇒ "有附件却看不见"会一直持续。
   * （那一轮的另一半修法是把 `attachments` 加进首屏预取清单；这里补读侧重读，两道都要有。）
   */
  useDomainReady("attachments", () => {
    try {
      useAppStore.getState().refreshMessageAttachments();
    } catch (e) {
      console.warn("[ChatPanel] 附件补读失败（消息本身不受影响）:", e);
    }
  });

  // Measure chat-body bounds and set CSS vars for floating panel positioning
  useEffect(() => {
    const updateBounds = () => {
      const header = document.querySelector('.chat-header');
      const inputArea = document.querySelector('.input-area');
      if (header) {
        const rect = header.getBoundingClientRect();
        document.documentElement.style.setProperty('--chat-body-top', `${rect.bottom}px`);
      }
      if (inputArea) {
        const rect = inputArea.getBoundingClientRect();
        document.documentElement.style.setProperty('--chat-body-bottom', `${window.innerHeight - rect.top}px`);
      }
    };
    updateBounds();
    window.addEventListener('resize', updateBounds);
    const observer = new MutationObserver(updateBounds);
    const inputArea = document.querySelector('.input-area');
    if (inputArea) observer.observe(inputArea, { attributes: true, subtree: true });
    return () => {
      window.removeEventListener('resize', updateBounds);
      observer.disconnect();
    };
  }, []);

  const models = mode === "cli" ? MIMO_MODELS : getConfiguredApiModels();
  /**
   * 模态标注：免费模型用插件自己的三态口径；普通供应商（含 AICodeWith）用
   * provider `/models` 带回的 `inputModalities`。没有依据就不标，绝不按名字猜。
   */
  const modelModalityLabel = (m: { id: string; inputModalities?: Array<"text" | "image"> }) => {
    if (isFreeModelId(m.id)) return freeModelPlugin.models.modalityLabel(m.id, lang === "zh" ? "zh" : "en");
    return modalityLabelForModel(m.id, m.inputModalities, lang === "zh" ? "zh" : "en");
  };
  /* P1-2：模型本身没有 role 字段，按名字猜 Default/Fast/Thinking 会贴错标签；
     但**当前档案的槽位分配**是真实数据，作为角色徽标展示，不参与分组。 */
  const menuModels = models.filter((m) => m.id === model || !freeModelPlugin.models.isUnavailable(m.id));
  const menuKnown = menuModels.filter((m) => m.id === model || !isUnknownModelName(m.name));
  const menuUnknown = menuModels.filter((m) => m.id !== model && isUnknownModelName(m.name));
  const menuGroups = groupModelsByFamily(menuKnown, isFreeModelId);
  const activeProfile = getModelProfileManager().getActiveProfile();

  const renderModelRoles = (modelId: string) => {
    const slots = modelRoleSlots(activeProfile, modelId).filter((slot) => slot !== "vision");
    if (slots.length === 0) return null;
    const labels = slots.map((slot) => MODEL_SLOT_LABELS[slot][lang === "zh" ? "zh" : "en"]);
    return (
      <span className="model-role-badges" title={labels.join(" / ")}>
        {labels.slice(0, 2).map((label) => (
          <span className="model-role-badge" key={label}>{label}</span>
        ))}
      </span>
    );
  };
  // Whether the current session is actively streaming (running an agentic loop)
  const isSessionStreaming = !currentSessionId ? isStreaming : activeSessions.has(currentSessionId);
  /**
   * 长程目标模式（ADR-0006）：该会话有目标时，**默认的每轮「继续」一律不出现**。
   *
   * 为什么：目标模式的推进是**系统动作**（阶段完成自动进入下一阶段；阶段内验收不过
   * 自动继续）。若此时还摆一个「继续」按钮，用户会以为"必须点它任务才会往下走"，
   * 甚至点出一轮新的普通回合（把目标模式搅成两个执行者）。
   * 暂停/阻塞后的「继续目标」在 GoalModeBar 里（语义不同：它恢复的是目标，不是发一句话）。
   */
  const goalView = useGoalView(currentSessionId);
  /**
   * 「继续」只在一轮**正常结束**且最后一条是助手正文时出现：
   * 失败/取消/空正文/流式中都不出现（避免把"重试"伪装成"继续"）。
   */
  const canContinue =
    Boolean(currentSessionId) &&
    !goalView &&
    !isSessionStreaming &&
    lastMessage?.role === "assistant" &&
    (lastMessage.status ?? "done") === "done" &&
    /**
     * 已验证完成 ⇒ 不再显示「继续」。
     *
     * `status === "done"` 只说明气泡收尾；`metadata.turnOutcome === "completed"`
     * 才是引擎根据完成门（含回归红判据）落下的结构化终态。
     * 旧消息没有该字段时也按"已完成历史"处理：新版本不应对旧会话继续显示
     * 一个会让人误以为任务没做完的入口；用户仍可直接在输入框发下一句。
     */
    lastMessage.metadata?.turnOutcome !== "completed" &&
    lastMessage.metadata?.turnOutcome !== undefined &&
    String(lastMessage.content ?? "").trim().length > 0;
  /* 引导栏是纯内容滚动区（max-height 168px）：边缘 7 档渐隐，判据 EDGEFADE-* */
  const guidanceFade = useEdgeFade<HTMLDivElement>();

  // Derive RunPhase from llmStatus for RunStatusBar
  const runPhase: RunPhase = isSessionStreaming
    ? llmStatus === "connecting" ? "thinking"
      : llmStatus === "executing_tools" ? "working"
      : llmStatus === "streaming" ? "presenting"
      : "thinking"
    : "idle";
  const [showAgentPanel, setShowAgentPanel] = useState(false);
  const [showSideSession, setShowSideSession] = useState(false);
  const [showSnapshotPanel, setShowSnapshotPanel] = useState(false);
  const [showContextMonitor, setShowContextMonitor] = useState(false);
  const [showTrajectoryPanel, setShowTrajectoryPanel] = useState(false);
  const [showGitPanel, setShowGitPanel] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agents, setAgents] = useState<SubagentTask[]>([]);
  const [quoteContext, setQuoteContext] = useState<string | null>(null);
  // Bug9: 建议卡片直接设置输入框内容
  const [suggestionPrompt, setSuggestionPrompt] = useState<string | null>(null);
  // P0: Re-edit content is managed internally so onClearQuote can clear it immediately
  const handleReEditInternal = useCallback((content: string) => {
    setQuoteContext(content);
    onReEdit?.(content);
  }, [onReEdit]);
  // P2 #31: Listen for paragraph-level quote events from RichContent
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.text) {
        setQuoteContext(`> ${detail.text}\n\n`);
      }
    };
    window.addEventListener("rich-content-quote", handler);
    return () => window.removeEventListener("rich-content-quote", handler);
  }, []);
  // A9: Chat history search
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // 第 49 波：会话消失（切到主页/新建会话）时，把这两个"会话内动作"的面板一并收起 ——
  // 否则会留下一个浮在主页上的空面板（按钮已禁用，但面板还开着）。
  useEffect(() => {
    if (!currentSessionId) {
      setShowSearch(false);
      setSearchQuery('');
      setShowSideSession(false);
    }
  }, [currentSessionId]);

  /**
   * 第 223 波（用户实报：「这个列表展开的时候，点设置或者点其他按钮弹出窗口，这个列表不自动收起来」）：
   *
   * 只处理「切会话」是不够的 —— 用户点设置/其它面板时，模型列表还挂在那儿、盖住新开的面板 ✗。
   * 通用修法：**点在任何非本下拉的地方就收起**（pointerdown 捕获阶段，先于按钮自己的 onClick），
   * 于是「点设置」天然就把列表收掉了，不必给每个按钮都加一行「记得关列表」。
   */
  useEffect(() => {
    if (!showModelPicker) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".model-picker") || target.closest(".model-selector")) return;
      setShowModelPicker(false);
    };
    /* pointerdown 捕获阶段就能收起（真实鼠标）；再挂一个 click 兜住"程序化点击/键盘触发"的情况 */
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onPointerDown, true);
    };
  }, [showModelPicker]);

  /**
   * ★ 第 213 波（用户实报）：
   * > 对话里模型列表打开的时候，切换对话没自动关闭列表，导致新切换打开的对话顶上去了。
   *
   * 根因：这些浮层（模型列表 / 推理强度 / 各种面板）都是**组件内的布尔状态**，
   * 而它们只在"点自己那个按钮"时才切换 —— **切换会话不是它们关心的事件** ⇒ 旧会话的浮层
   * 会原样"贴"到刚切过来的新会话上面（截图里就是模型列表盖住了新对话）。
   *
   * 修法：会话/笔记本一变，**把所有"瞬时浮层"一次性收起**。
   * 为什么一次收全部而不是只收模型列表：它们是同一类东西（同一次点击打开、同一次切换该消失），
   * 只修一个，下次就会以"面板也浮上来了"再报一次 ✗。
   * 注意**不碰** `showRightSidebar` / `showQuickAccess` / `showReasoning` 这类**持久偏好**：
   * 它们是用户显式设置的常驻状态，切换会话时收起来反而是 bug。
   */
  useEffect(() => {
    setShowModelPicker(false);
    setShowEffortPicker(false);
    setShowAgentPanel(false);
    setShowSideSession(false);
    setShowSnapshotPanel(false);
    setShowContextMonitor(false);
    setShowTrajectoryPanel(false);
    setShowGitPanel(false);
    setShowSearch(false);
    setShowFullHistory(false);
    setShowQuickPhrase(false);
    setShowDraftPicker(false);
    setShowTitleDropdown(false);
  }, [currentSessionId, notebookId]);
  // P1: Correction mode toggle
  // Correction/Clarification removed from main UI — correction config moved to Settings, clarification auto-triggers
  // P1: RightSidebar (Git + Workbench per benchmark layer 4)
  const [showRightSidebar, setShowRightSidebar] = useState(false);
  // P1: Todo list display
  const [activeTodoId, setActiveTodoId] = useState<string | null>(null);
  const [activeTodos, setActiveTodos] = useState<any[]>([]);
  // P2: Quick phrase selector
  const [showQuickPhrase, setShowQuickPhrase] = useState(false);
  const [quickPhrases, setQuickPhrases] = useState<QuickPhrase[]>([]);
  // P2: Prompt draft picker
  const [showDraftPicker, setShowDraftPicker] = useState(false);
  const [promptDrafts, setPromptDrafts] = useState<PromptDraft[]>([]);
  // P2: Quick access cards
  const [showQuickAccess, setShowQuickAccess] = useState(true);
  // P2 #37: Task title dropdown
  const [showTitleDropdown, setShowTitleDropdown] = useState(false);
  const [quickAccessFavorites, setQuickAccessFavorites] = useState<Set<string>>(() => {
    try { return new Set(getSettingJSON<string[]>("codem-quick-access-favorites", [])); } catch { return new Set(); }
  });

  // Auto-scroll to bottom only on initial load or new messages (not when loading older pages)
  const prevMessagesLenRef = useRef(0);
  const prevFirstMessageIdRef = useRef<string | null>(null);
  const prevLastMessageIdRef = useRef<string | null>(null);
  const isInitialLoadRef = useRef(true);
  /*
   * 流式滚动的两个标记（2026-10-18，对标滚动物理学）：
   * - `lastUserScrollAtRef`：用户**主动**滚动/按键的时间点。流式追加时若距它 ≤150ms 就不抢视口，
   *   否则会出现"我刚滚上去又被弹回底部"。
   * - `programmaticScrollRef`：下一次 scroll 事件是**我们自己**触发的，分类逻辑要忽略它
   *   （否则"程序滚动"会被记成"用户在看底部"，把用户的选择覆盖掉）。
   */
  const lastUserScrollAtRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  useEffect(() => {
    const container = (messagesContainerRef.current?.parentElement ?? null) as HTMLElement | null;
    if (!container) return;
    const markUserScroll = () => {
      if (programmaticScrollRef.current) {
        // 自己触发的滚动：不算"用户输入"，也不覆盖用户的贴底状态
        programmaticScrollRef.current = false;
        return;
      }
      lastUserScrollAtRef.current = performance.now();
    };
    container.addEventListener("wheel", markUserScroll, { passive: true });
    container.addEventListener("touchstart", markUserScroll, { passive: true });
    container.addEventListener("keydown", markUserScroll);
    container.addEventListener("scroll", markUserScroll, { passive: true });
    return () => {
      container.removeEventListener("wheel", markUserScroll);
      container.removeEventListener("touchstart", markUserScroll);
      container.removeEventListener("keydown", markUserScroll);
      container.removeEventListener("scroll", markUserScroll);
    };
  }, []);

  useEffect(() => {
    const firstId = messages[0]?.id ?? null;
    const lastId = messages[messages.length - 1]?.id ?? null;
    const prevFirstId = prevFirstMessageIdRef.current;
    const prevLastId = prevLastMessageIdRef.current;
    const prevLen = prevMessagesLenRef.current;
    /**
     * 「向上翻页**前插**」与「流式**追加**」必须分开：
     * - 前插（首条变了、原首条还在）⇒ 阅读位置由虚拟列表用锚点保住，这里绝不抢视口；
     * - 追加（末条变了、原末条还在）⇒ 只有用户在看最新时才跟到底。
     *
     * 用"旧末条是否还在"判追加（而不是 `length > prevLen`）：窗口到上限后会
     * 一边加新行一边丢最旧行，长度不再增长，但用户仍需要跟到底。
     */
    const appended =
      lastId !== null && prevLastId !== null && lastId !== prevLastId &&
      messages.some((m) => m.id === prevLastId);
    const prepended =
      firstId !== null && prevFirstId !== null && firstId !== prevFirstId &&
      messages.some((m) => m.id === prevFirstId);

    if (isInitialLoadRef.current && messages.length > 0) {
      isInitialLoadRef.current = false;
      prevMessagesLenRef.current = messages.length;
      prevFirstMessageIdRef.current = firstId;
      prevLastMessageIdRef.current = lastId;
      setTimeout(() => messagesEndRef.current?.scrollIntoView(), 100);
      return;
    }

    if (appended && !prepended && messages.length >= prevLen - 1) {
      // 只在"用户在看最新"时自动跟到底；用户滚开就让未读提示条去提示。
      // 额外两条（2026-10-18）：① 用户刚滚过（≤150ms）不抢视口；② 流式期用 auto 瞬时对齐，
      // 避免 smooth 动画与 token 追加互相拉扯。判定逻辑在 `core/ui/scroll-pinning.ts`（判据 SCROLLPIN-*）。
      const container = (messagesContainerRef.current?.parentElement ?? null) as HTMLElement | null;
      const scrollPos = useAppStore.getState().scrollPosition;
      const distanceFromBottom = container
        ? container.scrollHeight - container.scrollTop - container.clientHeight
        : 0;
      const decision = decideAutoScroll({
        distanceFromBottom,
        msSinceUserInput: performance.now() - lastUserScrollAtRef.current,
        streaming: useAppStore.getState().isStreaming,
        isPinned: scrollPos === "bottom" || scrollPos === "near-bottom",
      });
      if (decision.scroll) {
        if (container) {
          programmaticScrollRef.current = true;
          container.scrollTo({ top: container.scrollHeight, behavior: decision.behavior });
        } else {
          messagesEndRef.current?.scrollIntoView();
        }
      }
    }
    prevMessagesLenRef.current = messages.length;
    prevFirstMessageIdRef.current = firstId;
    prevLastMessageIdRef.current = lastId;
  }, [messages, isStreaming]);

  // When streaming ends (task complete), scroll to the latest assistant answer
  // so the user sees the conclusion immediately. The answer content is ABOVE the
  // reasoning and tool calls in our layout, so we scroll the answer into view at
  // the top of the viewport — not to the bottom of the message list.
  const prevStreamingRef = useRef(false);
  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = isSessionStreaming;
if (wasStreaming && !isSessionStreaming) {
      /* 合成提示音（默认关；设置 → 外观 里打开，判据 SOUND-*） */
      playSoundCue("done");
// Reset step tooltip lock when streaming ends
setStepTooltipLocked(false);
      // Streaming just ended — scroll to the "task complete" badge so the user
      // sees the completion footer (产出物位置不固定，锚定到标签最稳定).
      // Use retry mechanism because React re-render + framer-motion animation
      // may delay the footer appearing in the DOM.
      const scrollToFooter = (attempt: number) => {
        const container = messagesContainerRef.current;
        if (!container) return;
        // Find the last qa-turn-footer (task complete badge) in the DOM
        const footers = container.querySelectorAll('.qa-turn-footer');
        const lastFooter = footers.length > 0 ? footers[footers.length - 1] as HTMLElement : null;
        if (lastFooter) {
          lastFooter.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (attempt < 10) {
          // Retry: footer not yet rendered (animation delay), try again after 150ms
          setTimeout(() => scrollToFooter(attempt + 1), 150);
        } else {
          // Final fallback: scroll to bottom
          messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
      };
      setTimeout(() => scrollToFooter(0), 150);
    }
  }, [isSessionStreaming]);

  // Reset initial load flag when session changes
  useEffect(() => {
    isInitialLoadRef.current = true;
    prevMessagesLenRef.current = 0;
    prevFirstMessageIdRef.current = null;
    prevLastMessageIdRef.current = null;
  }, [currentSession?.id]);

  // P2: Load quick phrases on mount
  useEffect(() => {
    setQuickPhrases(loadQuickPhrases());
  }, []);

  // P2: Load prompt drafts when session changes
  useEffect(() => {
    if (currentSession?.id) {
      setPromptDrafts(loadPromptDrafts(currentSession.id));
    }
  }, [currentSession?.id]);

  // P2: Handle quick phrase selection
  const handleQuickPhraseSelect = useCallback((content: string) => {
    setQuoteContext(content);
    setShowQuickPhrase(false);
  }, []);

  // P2: Handle prompt draft selection
  const handleDraftSelect = useCallback((draft: PromptDraft) => {
    setQuoteContext(draft.content);
    setShowDraftPicker(false);
  }, []);

  // Scroll detection for loading more messages
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    // .chat-body 是真正的滚动容器（overflow-y: auto），.messages-container 不滚动
    const scrollContainer = container.parentElement as HTMLElement | null;
    if (!scrollContainer) return;

    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    const handleScroll = () => {
      // Replace previous timer (debounce) instead of ignoring the event
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        // Use larger threshold (200px) so user can keep scrolling up to trigger
        // consecutive loads without needing to scroll back down first.
        if (
          scrollContainer.scrollTop < 200 &&
          hasMoreMessages &&
          !isLoadingMore &&
          // 上次翻页"读不到"时不自动重试（会在滚动里刷失败）；重试由提示条的按钮触发
          !loadMoreReadUnavailable
        ) {
          loadMoreMessages(activeSessionId, 20);
        }
      }, 150);
    };

    scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      scrollContainer.removeEventListener("scroll", handleScroll);
      if (scrollTimer) clearTimeout(scrollTimer);
    };
  }, [activeSessionId, hasMoreMessages, isLoadingMore, loadMoreReadUnavailable, loadMoreMessages]);

  // Subscribe to SubagentRuntime updates — DSH-style 事件驱动
  // 对标 DSH ctx.subagents — 替代旧 SubagentManager
  useEffect(() => {
    const runtime = getSubagentRuntime();

    const updateAgents = () => {
      if (runtime) {
        setAgents(runtime.getAllTasks());
      } else {
        setAgents([]);
      }
    };

    // Initial load
    updateAgents();

    // DSH-style: 订阅事件而非轮询
    const unsubscribe = runtime?.subscribe(updateAgents);

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  /**
   * 「清理过程文件」（第 184 波 F5）。
   *
   * 修前：逐个 `delete_file`，失败只 `console.warn`，随后**无条件**
   * `removeGeneratedFiles(messageId, files)` —— 文件还在磁盘上，条目却没了。
   * 现在只对**真的删掉**的条目抹记录，失败项保留并如实提示。
   */
  const [cleanupFailed, setCleanupFailed] = useState<string | null>(null);
  const handleDeleteFiles = async (messageId: string, files: string[]) => {
    const { deleted, failed } = await deleteGeneratedFiles({ files, area: "chatPanel.deleteFiles" });
    if (deleted.length > 0) removeGeneratedFiles(messageId, deleted);
    setCleanupFailed(
      failed.length === 0
        ? null
        : `${lang === "zh" ? "有 " : ""}${failed.length}${lang === "zh" ? " 个文件没能删除（文件仍在磁盘上，清单条目已保留）：" : " file(s) could not be deleted (still on disk, kept in the list): "}${failed.map((f) => f.file).join("、")}`,
    );
  };

  /**
   * ★ 第 233 轮审计：每行消息要有**稳定引用**的 `onDeleteFiles`。
   *
   * 原来传的是 `(files) => handleDeleteFiles(msg.id, files)` —— 每次渲染都是新引用，
   * 于是 `MessageBubble`（`memo()`）的浅比较永远不等 ⇒ 流式期间每 100ms **整列**重渲染，
   * 而实际只有最后一行在变。`useStableMessageHandlers` 按 id 缓存同一个函数引用，
   * 内部通过 ref 调最新实现（handler 换了闭包也不会让引用失效）。
   */
  const messageIds = useMemo(() => messages.map((m) => m.id), [messages]);
  /**
   * 段分隔锚点（P0-4 / FAIL 9）：由数据层按**时间线**算「这一段的第一条可见消息」。
   *
   * 不用消息自己的 metadata：渲染列表是 ContextView，只保留**最新**一个 epoch marker；
   * "换段之后又压缩过一次"时 switch marker 不在视图里 ⇒ 那种写法会让分隔卡静默消失。
   */
  const [segmentAnchorSeq, setSegmentAnchorSeq] = useState<Map<string, number>>(() => new Map());
  useEffect(() => {
    const sid = sessionId || currentSession?.id || "";
    if (!sid) {
      setSegmentAnchorSeq(new Map());
      return;
    }
    let cancelled = false;
    void (async () => {
      const map = new Map<string, number>();
      try {
        for (const anchor of await segmentDividerAnchors(sid)) {
          map.set(anchor.anchorMessageId, anchor.segmentSeq);
        }
      } catch {
        /* 读不到就不画分隔：界面不许凭空多一条假边界 */
      }
      if (!cancelled) setSegmentAnchorSeq(map);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, currentSession?.id, messages.length]);
  /**
   * C13：用户可见的**只有"整理"状态**（不暴露"压缩/换段/水位"术语）。
   * 数据来自数据层的段诊断；开关关着时不显示（默认安静）。
   */
  const [segmentCount, setSegmentCount] = useState(0);
  useEffect(() => {
    const sid = sessionId || currentSession?.id || "";
    if (!sid) {
      setSegmentCount(0);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const diagnostics = await segmentDiagnostics(sid);
        if (!cancelled) setSegmentCount(diagnostics.segments);
      } catch {
        if (!cancelled) setSegmentCount(0);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, currentSession?.id, messages.length]);
  const getDeleteFilesHandler = useStableMessageHandlers<string[]>(
    useCallback((messageId: string, files: string[]) => {
      void handleDeleteFiles(messageId, files);
    }, []),
    messageIds,
  );


  const selectedAgent = selectedAgentId ? agents.find((a) => a.id === selectedAgentId) : null;
  const runningCount = agents.filter((a) => a.status === "running").length;

  const handleSelectAgent = (taskId: string) => {
    setSelectedAgentId(taskId);
  };

  const handleBackToList = () => {
    setSelectedAgentId(null);
  };

  // A9 (revived): 「搜索当前会话」— modal-only search. Matching runs over the raw
  // message list; the chat body itself is never filtered, so every result keeps its
  // DOM node and can be jumped to by data-message-id.
  const searchMatches = showSearch && searchQuery.trim()
    ? messages.filter((m) => (m.content || "").toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : [];

  /** Scroll a message into view. Same geometry as ScrollbarMarkers.jumpTo:
   *  .messages-container does not scroll — the real scroller is its parent (.chat-body),
   *  so scroll to (elTop − scrollerTop + scrollTop − 12px). */
  const jumpToMessage = useCallback((messageId: string): boolean => {
    const container = messagesContainerRef.current;
    if (!container) return false;
    const scroller = container.parentElement as HTMLElement | null;
    if (!scroller) return false;
    /** Unified mode 把连续 assistant 合成一个气泡，气泡的 data-message-id 是**组首** */
    const groupRootId = (id: string): string | null => {
      const idx = messages.findIndex((m) => m.id === id);
      if (idx < 0) return null;
      let rootIdx = idx;
      while (rootIdx > 0 && messages[rootIdx - 1].role === "assistant") rootIdx -= 1;
      return messages[rootIdx].id;
    };
    let el = container.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!el) {
      // 合并组里的后续成员：跳到组首那个气泡（它才真正包含命中的文字）
      const rootId = groupRootId(messageId);
      if (rootId) el = container.querySelector<HTMLElement>(`[data-message-id="${rootId}"]`);
      /**
       * 虚拟窗口之外的行压根没有 DOM 节点（窗口按模型高度只挂可视区附近）。
       * 这时按块下标滚到它的模型位置；下一拍它进入可视区后才会挂载 ——
       * 不做这一步的话，"搜索结果点进去没反应"会被当成找不到。
       */
      if (!el && rootId && virtualListRef.current?.scrollToBlockId(rootId)) return true;
    }
    if (!el) return false;
    const target = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
    scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    return true;
  }, [messages]);
  // 按 turn 跳转在窗口换完之后要用**最新的** jumpToMessage（闭包里的 messages 是新窗口）
  jumpToMessageRef.current = jumpToMessage;

  /* 头部溢出菜单的项（Batch 1B）：每一项都保留迁移前那个按钮的**同一个 handler**，
     只是把入口从七个图标收成一个菜单；顺带让每项都有文字名（可访问性）。
     「现在哪个是开的」靠 aria-checked 表达，不再靠图标染色 + title。 */
  const headerMenuItems: HeaderViewAction[] = [
    {
      id: "history",
      label: lang === "zh" ? "完整历史" : "Full history",
      icon: <History size={16} />,
      /**
       * WS3：主对话只持有**有界窗口**，所以"完整历史"不再是一个"把整会话时间线
       * 塞进主对话"的开关 —— 它打开独立面板（按页读、含 hidden/trimmed 行）。
       */
      active: showFullHistory,
      disabled: !activeSessionId,
      onSelect: () => setShowFullHistory((v) => !v),
    },
    {
      id: "reasoning",
      label: lang === "zh" ? "思考过程" : "Reasoning",
      icon: <Brain size={16} />,
      active: showReasoning,
      onSelect: () => setShowReasoning(!showReasoning),
    },
    {
      id: "agents",
      label:
        runningCount > 0
          ? lang === "zh"
            ? `智能体与团队（${runningCount} 运行中）`
            : `Agents & Teams (${runningCount} running)`
          : lang === "zh"
            ? "智能体与团队"
            : "Agents & Teams",
      icon: <Bot size={16} />,
      active: showAgentPanel,
      onSelect: () => {
        setShowAgentPanel(!showAgentPanel);
        setShowSnapshotPanel(false);
        setShowContextMonitor(false);
        setShowTrajectoryPanel(false);
        setSelectedAgentId(null);
      },
    },
    {
      id: "snapshot",
      label: lang === "zh" ? "文件快照" : "File snapshots",
      icon: <Camera size={16} />,
      active: showSnapshotPanel,
      onSelect: () => {
        setShowSnapshotPanel(!showSnapshotPanel);
        setShowAgentPanel(false);
        setShowContextMonitor(false);
        setShowTrajectoryPanel(false);
        setSelectedAgentId(null);
      },
    },
    {
      id: "context",
      label: lang === "zh" ? "上下文" : "Context",
      icon: <BarChart3 size={16} />,
      active: showContextMonitor,
      onSelect: () => {
        setShowContextMonitor(!showContextMonitor);
        setShowAgentPanel(false);
        setShowSnapshotPanel(false);
        setShowTrajectoryPanel(false);
        setSelectedAgentId(null);
      },
    },
    {
      id: "trajectory",
      label: lang === "zh" ? "执行轨迹" : "Trajectory",
      icon: <Activity size={16} />,
      active: showTrajectoryPanel,
      onSelect: () => {
        setShowTrajectoryPanel(!showTrajectoryPanel);
        setShowAgentPanel(false);
        setShowSnapshotPanel(false);
        setShowContextMonitor(false);
        setSelectedAgentId(null);
      },
    },
    {
      id: "sidePanel",
      label: lang === "zh" ? "侧边面板" : "Side panel",
      icon: <LayoutGrid size={16} />,
      active: showRightSidebar,
      onSelect: () => setShowRightSidebar(!showRightSidebar),
    },
  ];

  /**
   * 渲染块（消息 / 合并后的 assistant 组 + 回合边界标记）。
   *
   * ## 为什么必须是 `useMemo`
   *
   * 改前这段（过滤机器提醒 → 合并连续 assistant → 逐条算回合边界）写在 JSX 的 IIFE 里，
   * **每次渲染都重算整列**；而渲染每滚一下就发生一次（`chatScrollTop` 是 ChatPanel 的 state）。
   * 现在滚动状态搬进虚拟列表组件，这段只在「消息数组 / 显示模式 / 窗口下标映射」变化时重建 ——
   * 滚动、测量、锚点修正都不再碰它。
   */
  const chatBlocks = useMemo<ChatBlock[]>(() => {
    const isUnified = displayMode === "unified";
    /**
     * 引擎注入的 verify/completion 提醒是给模型的，不是用户对话；
     * 连同紧随其后的那次"补验证"回复一起从可见时间线移除，
     * 否则用户会看到第二次 Codem 思考，像同一问题跑了两轮。
     */
    const displayMessages: Message[] = [];
    let skipAssistantAfterNudge = false;
    for (const message of sourceMessages) {
      if (
        message.role === "user" &&
        isMachineInjectedMessage(message) &&
        /^(verify-nudge-|completion-nudges-)/.test(String(message.id))
      ) {
        skipAssistantAfterNudge = true;
        continue;
      }
      if (skipAssistantAfterNudge && message.role === "assistant") {
        skipAssistantAfterNudge = false;
        continue;
      }
      skipAssistantAfterNudge = false;
      displayMessages.push(message);
    }
    /**
     * 第 233 轮审计：先做**一次**后缀扫描，「i 之后还有没有 assistant」变成 O(1) 查询。
     * 原来对每条 assistant 行都 `slice(i+1).some(...)` ⇒ 整列 O(n²)，而且跑在渲染体里。
     */
    const hasAssistantAfter = computeHasAssistantAfter(displayMessages);
    type Entry = { msg: Message; origIndex: number; groupLastIdx?: number };
    const entries: Entry[] = [];
    for (let i = 0; i < displayMessages.length; i++) {
      const msg = displayMessages[i];
      if (!isUnified || msg.role !== "assistant") {
        entries.push({ msg, origIndex: i });
        continue;
      }
      // 组内后续成员：由组首统一渲染（原来会写一条 skip=true 的占位，等价）
      const prevMsg = displayMessages[i - 1];
      if (prevMsg && prevMsg.role === "assistant") continue;
      const group: Message[] = [msg];
      let lastIdx = i;
      for (let j = i + 1; j < displayMessages.length; j++) {
        if (displayMessages[j].role !== "assistant") break;
        group.push(displayMessages[j]);
        lastIdx = j;
      }
      /* 合并气泡按内容缓存（见 components/assistant-group-merge.ts 的注释）：
         内容不变时复用同一个 Message 引用，否则 MessageBubble 的 memo 每次渲染都失效。 */
      entries.push({ msg: mergeAssistantGroup(group), origIndex: i, groupLastIdx: lastIdx });
      i = lastIdx;
    }

    return entries.map((entry) => {
      // 合并组用组内最后一员的下标做回合边界判断，未合并就用自身下标
      const effectiveIdx = entry.groupLastIdx ?? entry.origIndex;
      // 本回合最后一条 assistant（后面没有同回合的 assistant）
      let isLastInTurn = false;
      if (entry.msg.role === "assistant") {
        isLastInTurn = true;
        for (let i = effectiveIdx + 1; i < displayMessages.length; i++) {
          if (displayMessages[i].role === "user" && !isMachineInjectedMessage(displayMessages[i])) break;
          if (displayMessages[i].role === "assistant") {
            isLastInTurn = false;
            break;
          }
        }
      }
      // 最新一条 assistant 在重开会话时也不折叠，保持可读（O(1) 后缀查询）
      const isLatestMessage = entry.msg.role === "assistant" && !hasAssistantAfter[effectiveIdx];
      /**
       * 回合边界：新回合从 user 消息开始；"任务完成"徽章只出现在回合最后一条之后
       * （下一条是用户消息，或整列到头）。
       */
      let isTurnEnd = false;
      if (effectiveIdx === displayMessages.length - 1) {
        isTurnEnd = true;
      } else if (displayMessages[effectiveIdx + 1]?.role === "user" && !isMachineInjectedMessage(displayMessages[effectiveIdx + 1])) {
        /* 轮次边界必须排除机器注入的提醒（SYSINJ-5）：提醒不算"新的用户回合" */
        isTurnEnd = true;
      }
      // 本回合末尾若停在机器提醒（verify-nudge / completion-nudges）且后面没有 assistant 回应，
      // 就不能显示“任务完成”。
      let turnHasUnverifiedNudge = false;
      for (let i = effectiveIdx + 1; i < displayMessages.length; i++) {
        const nextMsg = displayMessages[i];
        if (nextMsg.role === "user" && !isMachineInjectedMessage(nextMsg)) break;
        if (nextMsg.role === "assistant") {
          turnHasUnverifiedNudge = false;
          continue;
        }
        if (
          nextMsg.role === "user" &&
          isMachineInjectedMessage(nextMsg) &&
          /^(verify-nudge-|completion-nudges-)/.test(String(nextMsg.id))
        ) {
          turnHasUnverifiedNudge = true;
        }
      }
      // 本回合有没有 assistant 回应（往回找到本回合的 user 起点）
      let isTurnWithResponse = false;
      if (isTurnEnd) {
        for (let j = effectiveIdx; j >= 0; j--) {
          if (displayMessages[j].role === "user" && !isMachineInjectedMessage(displayMessages[j])) break;
          if (displayMessages[j].role === "assistant") { isTurnWithResponse = true; break; }
        }
      }
      return {
        msg: entry.msg,
        origIndex: entry.origIndex,
        groupLastIdx: entry.groupLastIdx,
        isLastInTurn,
        isLatestMessage,
        isTurnEnd,
        isTurnWithResponse,
        turnHasUnverifiedNudge,
        // 入场动画只给整列最后一块：滚动加载时全列跑 framer-motion 会一次创建大量动画帧
        isLatestBlock: effectiveIdx === displayMessages.length - 1,
        // 分叉/重发/编辑的下标必须是**store 窗口**下标（App 侧同口径）
        storeIndex: storeIndexById.get(entry.msg.id) ?? -1,
      } satisfies ChatBlock;
    });
  }, [sourceMessages, displayMode, storeIndexById]);

  /** 单块的 JSX（稳定引用）：虚拟列表每滚一下只重建**可见**这几十块 */
  const renderChatBlock = useCallback((block: ChatBlock) => {
    const {
      msg,
      isLastInTurn,
      isLatestMessage,
      isTurnEnd,
      isTurnWithResponse,
      turnHasUnverifiedNudge,
      isLatestBlock,
    } = block;
    const modelIdx = block.storeIndex;
    const editable = !isSessionStreaming && modelIdx >= 0;
    return (
      <React.Fragment key={msg.id}>
        {/* P0-4：换段处的淡色分隔（开关关着时组件直接返回 null） */}
        <SegmentDivider
          segmentSeq={segmentAnchorSeq.get(msg.id)}
          enabled={segmentEpochsOn()}
        />
        {isLatestBlock ? (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            <MessageBubble
              message={msg}
              index={block.origIndex}
              showReasoning={showReasoning}
              onDeleteFiles={getDeleteFilesHandler(msg.id)}
              isLastInTurn={isLastInTurn}
              isLatestMessage={isLatestMessage}
              onCitationClick={onCitationClick}
              onSourceClick={onSourceClick}
              onEditAndResend={onEditAndResend}
              onEditAndRewind={onEditAndRewind}
              pinned={pinnedIds.has(msg.id)}
              onTogglePin={handleTogglePin}
              onReEdit={handleReEditInternal}
              sessionId={sessionId || currentSession?.id}
              canEdit={editable}
            />
          </motion.div>
        ) : (
          <MessageBubble
            message={msg}
            index={block.origIndex}
            showReasoning={showReasoning}
            onDeleteFiles={getDeleteFilesHandler(msg.id)}
            isLastInTurn={isLastInTurn}
            isLatestMessage={isLatestMessage}
            onCitationClick={onCitationClick}
            onSourceClick={onSourceClick}
            onEditAndResend={onEditAndResend}
            onEditAndRewind={onEditAndRewind}
            pinned={pinnedIds.has(msg.id)}
            onTogglePin={handleTogglePin}
            onReEdit={handleReEditInternal}
            sessionId={sessionId || currentSession?.id}
            canEdit={editable}
          />
        )}
        {/* 对标 HTML：turn foot 只放元信息，不放“任务完成”徽章。
            未验证是状态线的语义，放在 footer 上方，避免把未完成说成完成。 */}
        {isTurnEnd && isTurnWithResponse && !isSessionStreaming && turnHasUnverifiedNudge && (
          <div className="qa-turn-status-line is-warning">
            <AlertTriangle className="icon-sm" />
            <span>{lang === "zh" ? "待验证 · 最后一步后没有运行验证" : "Needs verification · no run after the last edit"}</span>
          </div>
        )}
        {/* Task complete badge — rendered when turn has ended with assistant response. */}
        {isTurnEnd && isTurnWithResponse && !isSessionStreaming && (
          <div className="qa-turn-footer">
            <span className={`task-complete-badge${turnHasUnverifiedNudge ? " is-warning" : ""}`}>
              {turnHasUnverifiedNudge ? <AlertTriangle className="icon-sm" /> : <Check size={16} />}
              {turnHasUnverifiedNudge
                ? (lang === "zh" ? "待验证" : "Needs verification")
                : (lang === "zh" ? "任务完成" : "Done")}
            </span>
            {onFork && modelIdx >= 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    aria-label={S.bubble.fork[lang]}
                    title={S.bubble.fork[lang]} className="qa-turn-btn" onClick={() => onFork(modelIdx)}>
                    <GitFork size={16} />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{S.bubble.fork[lang]}</TooltipContent>
              </Tooltip>
            )}
            {onRegenerate && isTurnWithResponse && modelIdx >= 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    aria-label={S.bubble.regenerate[lang]}
                    title={S.bubble.regenerate[lang]} className="qa-turn-btn" onClick={() => onRegenerate(modelIdx)}>
                    <RotateCcw size={16} />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{S.bubble.regenerate[lang]}</TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </React.Fragment>
    );
  }, [
    showReasoning,
    getDeleteFilesHandler,
    pinnedIds,
    handleTogglePin,
    onCitationClick,
    onSourceClick,
    onEditAndResend,
    onEditAndRewind,
    handleReEditInternal,
    sessionId,
    currentSession?.id,
    isSessionStreaming,
    segmentAnchorSeq,
    onFork,
    onRegenerate,
    lang,
  ]);

  return (
    <div className="chat-panel">
      {cleanupFailed && (
        <div className="chat-cleanup-failed" data-testid="chat-cleanup-failed" role="alert">
          <span>{cleanupFailed}</span>
          <button type="button" className="chat-cleanup-failed-dismiss" onClick={() => setCleanupFailed(null)}>
            {lang === "zh" ? "知道了" : "Dismiss"}
          </button>
        </div>
      )}
      <div className="chat-header">
        <button
          className="sidebar-toggle"
          onClick={onToggleSidebar}
          title={sidebarOpen ? (lang === "zh" ? "收起侧边栏" : "Collapse sidebar") : (lang === "zh" ? "展开侧边栏" : "Expand sidebar")}
          aria-label={sidebarOpen ? (lang === "zh" ? "收起侧边栏" : "Collapse sidebar") : (lang === "zh" ? "展开侧边栏" : "Expand sidebar")}
        >
          {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
        {/* P2 #37: Task title dropdown */}
        <div className="chat-relative-anchor">
          <button className="chat-title-dropdown-btn" aria-haspopup="menu" aria-expanded={showTitleDropdown} onClick={() => setShowTitleDropdown(!showTitleDropdown)}
            title={currentSession?.title || "Codem"}
          >
            <span className="chat-title">{currentSession?.title || "Codem"}</span>
            <ChevronDown size={16} className="icon-dim" />
          </button>
          {showTitleDropdown && (
            <>
              <div className="popover-shield" style={{ zIndex: 99 }} onClick={() => setShowTitleDropdown(false)} />
              <div className="bottom-bar-dropdown popover-shell chat-dropdown--sessions" style={{ zIndex: "var(--z-chrome)" }}>
                <div className="bottom-bar-dropdown-header">{lang === "zh" ? "切换会话" : "Switch Session"}</div>
                {(() => {
                  const sessions = currentProject
                    ? useProjectStore.getState().getProjectSessions(currentProject.id)
                    : [];
                  if (sessions.length === 0) return <div className="empty-hint is-compact">{lang === "zh" ? "无会话" : "No sessions"}</div>;
                  return sessions.slice(0, 15).map(s => (
                    <button
                      key={s.id}
                      className={`bottom-bar-dropdown-item ${currentSession?.id === s.id ? "active" : ""}`}
                      onClick={() => { useProjectStore.getState().switchSession(s.id); setShowTitleDropdown(false); }}
                    >
                      <span className="chat-session-title">{s.title || (lang === "zh" ? "新对话" : "New Chat")}</span>
                    </button>
                  ));
                })()}
              </div>
            </>
          )}
        </div>
        {/* C13：只显示"已整理到第几段"这一件事（不暴露压缩/换段术语，默认安静） */}
        {segmentEpochsOn() && segmentCount > 1 && (
          <span
            className="chat-history-btn"
            data-segment-count={segmentCount}
            title={lang === "zh" ? "上下文已在后台整理成多段；旧消息仍完整保留在历史里" : "Context was auto-organized into segments; old messages remain in full history"}
            style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "default", opacity: 0.85 }}
          >
            {lang === "zh" ? `已整理 · 第 ${segmentCount} 段` : `Organized · segment ${segmentCount}`}
          </span>
        )}
        <SlotBridge
          name="app.jobs-badge"
          fallback={null}
          jobs={agents.map((a): JobView => ({
            id: a.id,
            kind: a.agentId || 'subagent',
            label: a.name || a.prompt?.slice(0, 40) || a.id,
            status: a.status === 'running' ? 'running' : a.status === 'completed' ? 'completed' : a.status === 'failed' ? 'failed' : 'cancelled',
            startedAt: a.startedAt || a.createdAt || Date.now(),
            finishedAt: a.completedAt,
            detail: a.error,
          }))}
          onSelectJob={(jobId: string) => {
            setSelectedAgentId(jobId)
            setShowAgentPanel(true)
          }}
        />
        {/* press-layer-host：这个可点元素内部渲染了浮层（下拉 + 推理强度菜单）。
            没有它，按下时全局按压反馈的 transform 会把浮层压进"局部层叠上下文"，
            被聊天正文盖住 → 按下瞬间浮层消失（闪烁）、且选项的 click 落在共同祖先上点不中。
            见 styles.css 顶部 D-3 与 tools/ui-audit/scan-ui.mjs 的 press-transform-hosts-layer。 */}
        <div className="model-selector press-layer-host" role="button" tabIndex={0} aria-haspopup="listbox" aria-expanded={showModelPicker} onClick={() => setShowModelPicker(!showModelPicker)}>
          <span className="model-badge">{models.find(m => m.id === model)?.name || model}</span>
          <span className="model-arrow"><ChevronDown size={16} /></span>
          {showModelPicker && (
            <div className="model-picker" onClick={(e) => e.stopPropagation()}>
              {/* 第 218 波（用户实报）：已知不可用的免费模型**不列出来**
                  （当前选中的那个除外 —— 否则用户不知道自己在用哪个）。
                  P1-2：按来源分组；选中项用 check，不用整行紫底。 */}
              {menuGroups.map((group) => (
                <div className="model-group" key={group.family}>
                  <div className="model-group-title">
                    {MODEL_FAMILY_LABELS[group.family][lang === "zh" ? "zh" : "en"]}
                  </div>
                  {group.models.map((m) => (
                    <div
                      key={`${m.providerId ?? ""}:${m.id}`}
                      className={`model-option ${model === m.id && (!providerId || !m.providerId || m.providerId === providerId) ? "active" : ""}`}
                      role="option"
                      aria-selected={model === m.id && (!providerId || !m.providerId || m.providerId === providerId)}
                      onClick={() => { onModelChange(m.id, m.providerId); setShowModelPicker(false); }}
                    >
                      {/* 第 224 波：名字过长由 CSS 截断，这里把全称放进 title ⇒ 悬停显示完整模型名 */}
                      <span className="model-option-name" title={m.name}>
                        {m.name}
                      </span>
                      {renderModelRoles(m.id)}
                      {m.providerName && (
                        <span className="model-option-note" title={lang === "zh" ? "模型来源" : "Provider"}>{m.providerName}</span>
                      )}
                      {/* 模态标注：免费模型三态；AICodeWith 等动态目录按 inputModalities 标「多模态/文本」 */}
                      {modelModalityLabel(m) && (
                        <span className="model-option-note">{modelModalityLabel(m)}</span>
                      )}
                      {/* 第 215 波（用户实报：刷出来的模型一调就报"上游不可用"）：
                          对话里的模型选择器也要标出**已知不可用**的免费模型 ——
                          否则用户只能靠"选一次、报一次错"来发现。结论带时间戳，过期不标。 */}
                      {isFreeModelId(m.id) && freeModelPlugin.models.unavailableSuffix(m.id, lang === "zh" ? "zh" : "en") ? (
                        <span className="model-option-note">
                          {freeModelPlugin.models.unavailableSuffix(m.id, lang === "zh" ? "zh" : "en")}
                        </span>
                      ) : null}
                      {model === m.id && (!providerId || !m.providerId || m.providerId === providerId) && <Check size={16} className="model-option-check" aria-label={lang === "zh" ? "当前模型" : "Current model"} />}
                    </div>
                  ))}
                </div>
              ))}
              {menuUnknown.length > 0 && (
                <details className="model-unknown-group">
                  <summary>
                    {lang === "zh" ? `更多模型（${menuUnknown.length}）` : `More models (${menuUnknown.length})`}
                  </summary>
                  {menuUnknown.map((m) => (
                    <div
                      key={`${m.providerId ?? ""}:${m.id}`}
                      className={`model-option ${model === m.id && (!providerId || !m.providerId || m.providerId === providerId) ? "active" : ""}`}
                      role="option"
                      aria-selected={model === m.id && (!providerId || !m.providerId || m.providerId === providerId)}
                      onClick={() => { onModelChange(m.id, m.providerId); setShowModelPicker(false); }}
                    >
                      <span className="model-option-name" title={m.name}>{m.name}</span>
                      {m.providerName && (
                        <span className="model-option-note" title={lang === "zh" ? "模型来源" : "Provider"}>{m.providerName}</span>
                      )}
                      {renderModelRoles(m.id)}
                      {modelModalityLabel(m) && (
                        <span className="model-option-note">{modelModalityLabel(m)}</span>
                      )}
                    </div>
                  ))}
                </details>
              )}
              {/* Reasoning effort divider + selector */}
              <div className="menu-divider" />
              <div className="chat-effort-row press-layer-host" role="button" tabIndex={0} aria-expanded={showEffortPicker} onClick={(e) => { e.stopPropagation(); setShowEffortPicker(!showEffortPicker); }}
              >
                <span className="hint-sm">{lang === "zh" ? "推理强度" : "Reasoning Effort"}</span>
                <span className="chat-effort-value">
                  {(() => {
                    const effort = getSettingJSON<string>("codem-reasoning-effort", "high");
                    const labels: Record<string, { zh: string; en: string }> = {
                      low: { zh: "低", en: "Low" },
                      medium: { zh: "中", en: "Medium" },
                      high: { zh: "高", en: "High" },
                      ultra: { zh: "超高", en: "Ultra" },
                    };
                    return (labels[effort]?.[lang] || labels.high[lang]);
                  })()}
                </span>
                {showEffortPicker && (
                  <>
                    <div className="popover-shield" style={{ zIndex: 99 }} onClick={(e) => { e.stopPropagation(); setShowEffortPicker(false); }} />
                    <div className="chat-effort-menu popover-shell" style={{ zIndex: "var(--z-chrome)" }}>
                      {([
                        { id: "low", zh: "低", en: "Low" },
                        { id: "medium", zh: "中", en: "Medium" },
                        { id: "high", zh: "高", en: "High" },
                        { id: "ultra", zh: "超高", en: "Ultra" },
                      ] as const).map(opt => {
                        const currentEffort = getSettingJSON<string>("codem-reasoning-effort", "high");
                        return (
                          <div key={opt.id}
                            className={`model-option chat-effort-option ${currentEffort === opt.id ? "active" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSettingJSON("codem-reasoning-effort", opt.id);
                              setShowEffortPicker(false);
                              setShowModelPicker(false);
                            }}
                          >
                            <span className="model-option-name">{lang === "zh" ? opt.zh : opt.en}</span>
                            {opt.id === "ultra" && <span className="chat-effort-hint">max tokens</span>}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        {/* 高频视图开关常显为图标，不再收进「更多操作」菜单。 */}
        <HeaderViewActions
          label={lang === "zh" ? "视图与面板" : "Views and panels"}
          items={headerMenuItems}
        />
        <span className="header-spacer" />
        <span className={`status-dot ${connected ? "connected" : "disconnected"}`}>
          
        </span>
      </div>

      {/* A9: 搜索当前会话 — modal dialog (opened by the header search button).
          Clicking a result (or pressing Enter) dismisses the dialog and smooth-scrolls
          the chat body to the matching message. The message list behind is never
          filtered, so jumping always finds the target by data-message-id. */}
      {showSearch && (
        <>
          <div className="modal-overlay" style={{ zIndex: "var(--z-modal)" }} onClick={() => { setShowSearch(false); setSearchQuery(''); }}>
            <div className="modal-panel chat-search-panel" role="dialog" aria-modal="true" aria-label="搜索会话">
            <div className="chat-search-row">
              <Search size={16} className="chat-search-icon" />
              <input
                type="text"
                autoFocus
                placeholder={lang === 'zh' ? '搜索当前会话...' : 'Search this session...'}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Enter jumps straight to the first match (same as clicking its row)
                  if (e.key === 'Enter' && searchMatches.length > 0) {
                    e.preventDefault();
                    const first = searchMatches[0];
                    setShowSearch(false);
                    setSearchQuery('');
                    jumpToMessage(first.id);
                  }
                }}
                className="chat-search-input"
              />
              <button aria-label="关闭" title="关闭" onClick={() => { setShowSearch(false); setSearchQuery(''); }} className="chat-search-close"><X size={16} /></button>
            </div>
            {searchQuery.trim() && (
              <div className="chat-search-count">
                {searchMatches.length} / {messages.length} {lang === 'zh' ? '条匹配' : 'matches'}
              </div>
            )}
            {searchQuery.trim() && searchMatches.length === 0 && (
              <div className="empty-hint is-compact">
                {lang === 'zh' ? '无匹配消息' : 'No matching messages'}
              </div>
            )}
            {searchQuery.trim() && searchMatches.slice(0, 10).map(m => (
              <div
                key={m.id}
                className="chat-search-result"
                onClick={() => {
                  // Dismiss the dialog and jump to the matching message in the chat body
                  setShowSearch(false);
                  setSearchQuery('');
                  jumpToMessage(m.id);
                }}
                title={lang === 'zh' ? '跳转到该消息' : 'Jump to message'}
              >
                <span className="chat-search-role">{m.role}</span>
                <div className="chat-search-text">
                  {(m.content || '').substring(0, 80) || (lang === 'zh' ? '(无文本内容)' : '(no text)')}
                </div>
              </div>
            ))}
            </div>
          </div>
        </>
      )}

      {/* Connection lost banner */}
      {!connected && messages.length > 0 && (
        <div className="connection-lost-banner">
          <span className="connection-lost-dot" />
          <span>{lang === "zh" ? "连接已断开，正在重新连接..." : "Connection lost, reconnecting..."}</span>
        </div>
      )}

      {/*
        ## 第 122 轮：上下文水位**常驻**提示条

        两件事必须一起成立，缺一个用户就看不到风险：
        ① 水位计算与告警文案本仓早就有了（`PRESSURE_THRESHOLDS` + ContextMonitor 里那两句）；
        ② 但它们只渲染在 `ContextMonitor` 内，而那个面板挂在 `showContextMonitor`
           （**默认 false**）后面 —— 不主动点开就永远看不到。

        这里把它放到消息区上方、与"连接已断开"同一层：**不需要打开任何面板**。
        真实机制是 `agentic-loop.ts::buildMessages` 在超预算时静默丢弃最早的消息与
        无结果的 `tool_calls`，用户感觉到的只是"回答变差了" —— 提示条负责把这件事说出来。
      */}
      <WaterLevelBanner
        sessionId={currentSession?.id || ""}
        mode="compaction-notice"
        criticalNotice={criticalCompactionNotice ?? null}
        onDismissCriticalNotice={onDismissCriticalCompactionNotice}
        onOpenDetail={() => {
          setShowContextMonitor(true);
          setShowAgentPanel(false);
          setShowSnapshotPanel(false);
          setShowTrajectoryPanel(false);
          setSelectedAgentId(null);
        }}
      />

      {/* 交接正文里有工作区外绝对路径时出现（只提示，不自动放行） */}
      <SandboxAllowPrompt />

      {/*
        `.chat-body` 是真正的滚动容器：虚拟列表按它的 clientHeight 算可视区。
        滚动事件不再挂在这里改 ChatPanel 的 state（那会让整列历史每滚一下就重渲染一次）。
      */}
      <div className="chat-body" ref={chatBodyRef}>
        <div className="messages-container" ref={messagesContainerRef}>
          <RunStatusBar
            phase={runPhase}
            startedAt={streamStartTime}
            isRunning={isSessionStreaming}
            onClick={() => messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })}
          />
          <SelectionTooltip containerRef={messagesContainerRef} onQuote={(text) => setQuoteContext(text)} />
          {/*
            ## 第 48 轮：翻页读不到时**必须说出来**，而且不能关掉重试入口

            上面那条（首屏"读不到"）修完之后，同一个缺陷在**翻页**这条路上还在：
            `loadMoreMessages` 拿不到更早的消息就把 `hasMoreMessages` 置 false，
            而那个标记同时控制着这条提示条与"滚动到底自动翻页"——
            于是一次失败的读之后，用户**永远**拿不回更早的历史，没有任何提示、没有重试入口，
            界面上看起来只是"这个会话本来就不长"。

            现在按"读不到"如实渲染：`hasMoreMessages` 保持 true（读不到不是没有的证据），
            这里给说明 + 重试按钮。重试就是再调一次翻页。
          */}
          {loadMoreReadUnavailable && (
            <div className="load-more-indicator is-unavailable" data-testid="load-more-unavailable">
              <span className="load-more-unavailable-text">
                {loadMoreUnavailableReason ??
                  (lang === "zh"
                    ? "暂时读不到更早的消息（这不代表没有历史）"
                    : "Can't read earlier messages right now (this doesn't mean there are none)")}
              </span>
              <button
                type="button"
                className="load-more-retry"
                onClick={() => currentSession?.id && loadMoreMessages(currentSession.id, 20)}
                disabled={isLoadingMore}
              >
                {isLoadingMore
                  ? (lang === "zh" ? "重试中…" : "Retrying…")
                  : (lang === "zh" ? "重试" : "Retry")}
              </button>
            </div>
          )}
          {hasMoreMessages && !loadMoreReadUnavailable && (
            <div className="load-more-indicator">
              {isLoadingMore ? (
                <span className="load-more-loading">{S.chat.loading[lang]}</span>
              ) : (
                <span>{S.chat.loadMore[lang]}</span>
              )}
            </div>
          )}
          {/*
            ## WS3：**窗口不是全部**时必须说出来（不许静默截断）

            store 的内存窗口上限是 200 条（超出时丢最旧的行，行仍在引擎里）。
            旧界面把 `messages.length` 当历史条数 ⇒ 用户会以为"这个会话只有这么多"。
            这里用 store 的 `historyWindowTruncated`（窗口真的丢过行）来说清楚，
            数字用 `historyTotal`（`messages.page` 的 total）；完整历史按页看。
          */}
          {historyWindowTruncated && (
            <div className="load-more-indicator is-truncated" data-testid="history-window-truncated">
              <span>
                {lang === "zh"
                  ? `内存里只保留最近 ${messages.length} 条${historyTotal !== null ? `（本会话共 ${historyTotal} 条）` : ""}，更早的历史不会丢 —— 可在「完整历史」里按页查看。`
                  : `Only the latest ${messages.length} messages are kept in memory${historyTotal !== null ? ` (session total: ${historyTotal})` : ""}. Nothing is lost — page through it in Full history.`}
              </span>
              <button
                type="button"
                className="load-more-retry"
                onClick={() => setShowFullHistory(true)}
              >
                {lang === "zh" ? "完整历史" : "Full history"}
              </button>
            </div>
          )}
          {/*
            ## ⚠️ 第 47 轮补（UI/UX 审计 P1）：**"读不到历史"不能渲染成"开始新对话"**

            原来只有 `messages.length === 0` 一个判据，于是"这次读没有真的拿到数据"
            （端口未注册 / 镜像还没接手 / 读路径抛错）与"这个会话确实没有消息"
            渲染成**同一个**欢迎页。用户看到"开始新对话"会以为**对话被清空了**，
            接着输入的每句话都追加进这个他以为"空"的会话 —— 仓库自己记过一次真机事故：
            一个**确实有 27 条消息**的会话点开是空白，且无任何报错。

            现在分成两支：读不到 → 说明情况 + 给重试入口；真的空 → 原来的欢迎页。
            判据由 store 给出（`messagesReadUnavailable`），它按"`listMessages` 会合并
            权威 JSONL 日志，所以返回空只可能是'真没有'或'读没发生'"来判定。
          */}
          {/*
            ## 第 49 轮：**"还没到"不许被渲染成"读不到"**

            真机实测（打包版，277 条消息的会话）：启动后第 225~379ms，界面渲染的是下面
            这支「暂时读不到这个会话的历史消息」—— 而那一刻只是启动时按会话**惰性加载**
            的正常过程（154ms 后消息就出来了）。每次启动对着一条真有 277 条的会话说一次
            "读不到"，用户会以为存储坏了；而"狼来了"喊多了，真正的"读不到"就没人信了。

            所以先判 `messagesLoading`（镜像在途）→ 显示"正在读取历史消息…"，
            只有加载**已定论且仍不可用**才走下面那支告警 + 重试。
          */}
          {messages.length === 0 && messagesLoading && !messagesReadUnavailable && (
            <div className="empty-state" data-testid="messages-loading" role="status" aria-label={lang === "zh" ? "正在读取历史消息" : "Loading message history"}>
              <div className="chat-unavailable-inner">
                <p className="chat-unavailable-title">
                  {lang === "zh" ? "正在读取历史消息…" : "Loading message history…"}
                </p>
                <p className="chat-unavailable-hint">
                  {lang === "zh"
                    ? "这个会话的消息索引正在按会话加载，通常一瞬间就好。"
                    : "This session's message index is loading on demand — usually instant."}
                </p>
              </div>
            </div>
          )}
          {messages.length === 0 && messagesReadUnavailable && (
            <div className="empty-state" data-testid="messages-unavailable">
              <div className="chat-unavailable-inner">
                <p className="chat-unavailable-title">
                  {lang === "zh" ? "暂时读不到这个会话的历史消息" : "Can't read this session's history right now"}
                </p>
                <p className="chat-unavailable-hint">
                  {lang === "zh"
                    ? "这不代表消息丢了 —— 历史正文保存在追加日志里。可能是存储引擎还在启动或暂时不可用。"
                    : "Your messages are not lost — the authoritative log still has them. The storage engine may still be starting or temporarily unavailable."}
                </p>
                <button
                  type="button"
                  className="chat-unavailable-retry"
                  onClick={() => {
                    if (currentSessionId) {
                      useAppStore.getState().loadMessages(currentSessionId);
                    }
                  }}
                >
                  {lang === "zh" ? "重新读取" : "Retry"}
                </button>
              </div>
            </div>
          )}
          {/* 欢迎页只在"读到了、确实空"时出现：加载中与读不到都不算（第 48/49 轮） */}
          {messages.length === 0 && !messagesReadUnavailable && !messagesLoading && (
            <div className="empty-state">
              <NewChatPage
                appName="Codem"
                connected={connected}
                onSuggestionClick={(prompt) => setSuggestionPrompt(prompt)}
              />
              {/* P2: Quick access cards + quick phrases in empty state */}
              {showQuickAccess && connected && !isSessionStreaming && (
                <div className="chat-empty-inner">
                  <QuickAccessCards
                    agents={getAgentRegistry().getPrimary().map(a => ({
                      id: a.id,
                      name: a.name,
                      description: a.description,
                      icon: a.id === 'build' ? <Hammer className="icon-lg" /> : a.id === 'plan' ? <ClipboardList className="icon-lg" /> : a.id === 'explore' ? <Search className="icon-lg" /> : <Bot className="icon-lg" />,
                    }))}
                    favoriteIds={quickAccessFavorites}
                    onSelect={(agentId) => {
                      const agent = getAgentRegistry().get(agentId);
                      if (agent) {
                        // Switch collaboration mode based on agent's config
                        if (agent.collaborationMode === "plan") {
                          onModeChange?.("plan");
                        } else {
                          onModeChange?.("default");
                        }
                        // Per benchmark: fill input box instead of auto-send
                        const prompt = lang === 'zh'
                          ? `使用${agent.name}模式：${agent.description}`
                          : `Use ${agent.name} mode: ${agent.description}`;
                        setQuoteContext(prompt);
                      }
                      setShowQuickAccess(false);
                    }}
                    onToggleFavorite={(agentId) => {
                      setQuickAccessFavorites(prev => {
                        const next = new Set(prev);
                        if (next.has(agentId)) next.delete(agentId);
                        else next.add(agentId);
                        setSettingJSON("codem-quick-access-favorites", Array.from(next));
                        return next;
                      });
                    }}
                  />
                  {/* Quick phrase list in empty state (per benchmark plan) */}
                  {quickPhrases.length > 0 && (
                    <div className="chat-empty-suggestions">
                      {quickPhrases.slice(0, 6).map((p, i) => (
                        <button
                          key={i}
                          onClick={() => {
                            setQuoteContext(p.content);
                            setShowQuickAccess(false);
                          }}
                          className="chat-suggestion-btn"
                        >
                          {p.title || p.content.substring(0, 20)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {/*
            虚拟列表：**只挂可视区附近**的块。

            WS3：滚动状态（scrollTop / 高度测量 / 前插锚点）全部收在子组件里 —— 每滚一下
            只重渲染它自己；ChatPanel 与上面 memoized 的整段历史都不重建。
            主对话只持有 store 的**有界窗口**（首屏 50、上限 200），完整历史走 FullHistoryPanel。
          */}
          <VirtualChatList
            ref={virtualListRef}
            blocks={chatBlocks}
            scrollerRef={chatBodyRef}
            sessionKey={activeSessionId}
            renderBlock={renderChatBlock}
          />
          {isStreaming && (
            <StreamingTimer startTime={streamStartTime} lang={lang} llmStatus={llmStatus} />
          )}
          {/* SlotListBridge 消费 conversation.messages slot — 允许插件注入额外消息渲染器 */}
          <SlotListBridge name="conversation.messages" />
          {/* SlotBridge 消费 conversation.details.tool slot — 工具调用详情 */}
          <SlotBridge name="conversation.details.tool" fallback={null} />
          {/* SlotBridge 消费 app.deliverable-files — 消息流末尾的工作证据 rail
              （文件变更 + 最近验证；全局只挂一次，不放进每轮 footer） */}
          <SlotBridge
            name="app.deliverable-files"
            fallback={null}
            sessionId={sessionId || currentSession?.id || ''}
            workspace={projectPath || currentProject?.path || ''}
            streaming={isSessionStreaming}
            onOpenFile={(path: string) => {
              // 打开文件 — 复用 App.tsx 的事件机制
              window.dispatchEvent(new CustomEvent('codem-open-file', { detail: { path } }))
            }}
            onViewDiff={(record: any, file: any) => {
              // 触发 diff review — 复用 App.tsx 的事件机制
              window.dispatchEvent(new CustomEvent('codem-view-diff', { detail: { record, file } }))
            }}
          />
          <div ref={messagesEndRef} />
          {/* P0: Scrollbar markers for message navigation */}
          <ScrollbarMarkers
            messages={messages}
            containerRef={messagesContainerRef}
            pinnedIds={pinnedIds}
            onPinClick={(mid) => { /* jump handled inside markers */ }}
            onJump={jumpToMessage}
            /* 完整大纲：轨道画整个会话，不只是 200 条窗口（`SBM-7`） */
            outline={turnOutline}
            /* 未加载刻度：按 turn 取那一段历史（`SBM-8`）；大纲不可用时退回窗口内跳转 */
            onTurnJump={turnOutlineStatus === "ready" ? handleTurnJump : undefined}
          />

          {/* P1: Streaming wait indicator — inside message flow */}
          {isSessionStreaming && !stepProgress && (
            <StreamingWaitIndicator
              phase={llmStatus === "connecting" ? "thinking" : "coding"}
            />
          )}
        </div>

        {/* P0: Scroll-to-bottom indicator */}
        <ScrollToBottomIndicator
          containerRef={messagesContainerRef}
          messagesEndRef={messagesEndRef}
        />

        {/*
          ## 「回到最新」（`JT-5`）
          按 turn 跳转过之后，窗口是会话**中段**的一段 —— 这时底部已没有新消息可追，
          `ScrollToBottomIndicator` 也不会出现（它要求用户"滚上去了"）。没有这个入口，
          用户会以为"这个会话就到这里为止了"。
        */}
        {windowAt === "history" && (
          <div className="chat-history-window-bar" data-testid="history-window-bar">
            <span className="chat-history-window-text">
              {lang === "zh"
                ? "正在查看历史窗口（不是最新）"
                : "Viewing a history window (not the latest)"}
            </span>
            <button
              type="button"
              className="chat-history-window-return"
              onClick={handleReturnToLatest}
            >
              {lang === "zh" ? "回到最新" : "Back to latest"}
            </button>
          </div>
        )}
        {jumpUnavailableReason && (
          <div className="chat-history-window-bar is-unavailable" data-testid="jump-unavailable">
            <span className="chat-history-window-text">{jumpUnavailableReason}</span>
          </div>
        )}

        {/* P1: Todo list display — stays in message flow */}
        {activeTodoId && activeTodos.length > 0 && (
          <TodoListDisplay
            todoId={activeTodoId}
            todos={activeTodos}
          />
        )}
      </div>

      {/* TrajectoryPanel — floating overlay */}
      {showTrajectoryPanel && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--narrow chat-float-panel--trajectory">
          <TrajectoryPanel
            messages={messages}
            sessionId={currentSession?.id || sessionId || null}
            defaultExpanded={true}
          />
        </div>
      )}

      {/* AgentPanel — floating overlay outside chat-body */}
      {showAgentPanel && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--narrow">
          {selectedAgent ? (
            <AgentDetail task={selectedAgent} onBack={handleBackToList} />
          ) : (
            <AgentPanel
              agents={agents}
              onClose={() => setShowAgentPanel(false)}
              onSelectAgent={handleSelectAgent}
            />
          )}
        </div>
      )}

      {/* SnapshotPanel — floating overlay */}
      {showSnapshotPanel && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--narrow">
          <SnapshotPanel
            cwd={currentProject?.path || ""}
            onClose={() => setShowSnapshotPanel(false)}
          />
        </div>
      )}

      {/* ContextMonitor — floating overlay */}
      {showContextMonitor && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--narrow">
          <ContextMonitor
            sessionId={currentSession?.id || ""}
            visible={showContextMonitor}
            onClose={() => setShowContextMonitor(false)}
          />
        </div>
      )}

      {/*
        WS3：**完整历史只在这里**（按页读，含 hidden/trimmed 行）。
        面板自己取页、自己管窗口与计数；主对话不再持有全量时间线。
      */}
      <FullHistoryPanel
        open={showFullHistory}
        sessionId={activeSessionId}
        onClose={() => setShowFullHistory(false)}
      />

      {/* B1 side-session 临时会话悬浮窗 */}
      {showSideSession && (
        <SideSessionPanel onClose={() => setShowSideSession(false)} open />
      )}

      {/* 团队活动主视图已收敛到 TaskCenter「团队」Tab（见 App 端 codem:open-task-center） */}

      {/* RightSidebar — per benchmark plan layer 4: Git + Workbench tabs */}
      <PanelSidebar open={showRightSidebar} onClose={() => setShowRightSidebar(false)} />

      {showQuickPhrase && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--w300">
          <QuickPhraseSelector
            phrases={quickPhrases}
            onSelect={handleQuickPhraseSelect}
            onClose={() => setShowQuickPhrase(false)}
          />
        </div>
      )}

      {showDraftPicker && (
        <div className="floating-overlay-panel chat-float-panel chat-float-panel--w360">
          <PromptDraftPicker
            drafts={promptDrafts}
            onSelect={handleDraftSelect}
            onClose={() => setShowDraftPicker(false)}
          />
        </div>
      )}

      {/* Step progress — standalone indicator */}
      {stepProgress && isStreaming && (
        <div className={`step-progress-container ${stepTooltipLocked ? "tooltip-locked" : ""}`}>
          <div
            className="step-progress-pill"
            onClick={() => setStepTooltipLocked(v => !v)}
          >
            {/* Mini circular indicator */}
            <svg className="step-progress-ring" width="16" height="16" viewBox="0 0 16 16">
              <circle cx="8" cy="8" r="6" fill="none" className="step-ring-track" strokeWidth="2" />
              {stepProgress.total > 0 ? (
                <circle
                  cx="8" cy="8" r="6" fill="none" strokeWidth="2"
                  strokeDasharray={`${2 * Math.PI * 6}`}
                  strokeDashoffset={`${2 * Math.PI * 6 * (1 - stepProgress.current / stepProgress.total)}`}
                  strokeLinecap="round"
                  transform="rotate(-90 8 8)"
                  className="step-ring-progress"
                />
              ) : (
                <circle
                  cx="8" cy="8" r="6" fill="none" strokeWidth="2"
                  strokeDasharray={`${2 * Math.PI * 6 * 0.3}`}
                  strokeLinecap="round"
                  transform="rotate(-90 8 8)"
                  className="step-ring-indeterminate"
                />
              )}
            </svg>
            <span className="step-progress-text">
              {stepProgress.total > 0
                ? (lang === "zh"
                    ? `第${stepProgress.current}/${stepProgress.total}步`
                    : `Step ${stepProgress.current}/${stepProgress.total}`)
                : (lang === "zh"
                    ? `第${stepProgress.current}步`
                    : `Step ${stepProgress.current}`)}
            </span>
            {stepProgress.title && (
              <span className="step-progress-sep">·</span>
            )}
            {stepProgress.title && (
              <span className="step-progress-detail">{stepProgress.title}</span>
            )}
          </div>

          {/* Hover tooltip with full step plan — pure CSS hover, immune to re-renders */}
          {stepProgress.steps && stepProgress.steps.length > 0 && (
            <div className="step-tooltip">
              <div className="step-tooltip-header">
                {lang === "zh" ? "执行计划" : "Execution Plan"}
              </div>
              <div className="step-tooltip-list">
                {stepProgress.steps.map((s, i) => {
                  const stepNum = i + 1;
                  const isCompleted = stepNum < stepProgress.current;
                  const isCurrent = stepNum === stepProgress.current;
                  const isPending = stepNum > stepProgress.current;
                  return (
                    <div key={i} className={`step-tooltip-item ${isCompleted ? "done" : ""} ${isCurrent ? "active" : ""} ${isPending ? "pending" : ""}`}>
                      <svg className="step-tooltip-ring" width="20" height="20" viewBox="0 0 20 20">
                        {isCompleted && (
                          <g>
                            <circle cx="10" cy="10" r="8" fill="none" className="step-ring-ok" strokeWidth="2.5" />
                            <path d="M6 10 L9 13 L14 7" fill="none" className="step-ring-ok" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                          </g>
                        )}
                        {isCurrent && (
                          <g>
                            <circle cx="10" cy="10" r="8" fill="none" className="step-ring-track" strokeWidth="2.5" />
                            <path d="M10 2 A 8 8 0 0 1 10 18" fill="none" className="step-ring-active" strokeWidth="2.5" strokeLinecap="round" />
                            <circle cx="10" cy="10" r="3" className="step-ring-dot" />
                          </g>
                        )}
                        {isPending && (
                          <circle cx="10" cy="10" r="8" fill="none" className="step-ring-track" strokeWidth="2.5" />
                        )}
                      </svg>
                      <span className={`step-tooltip-title ${isCurrent ? "active" : ""} ${isPending ? "pending" : ""}`}>
                        {s.title}
                      </span>
                      {isCurrent && <span className="step-tooltip-badge">{lang === "zh" ? "进行中" : "running"}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Guidance messages display — shown when agent is running */}
      {isSessionStreaming && guidanceMessages.length > 0 && (
        <div className="guidance-messages-bar" ref={guidanceFade.ref} style={guidanceFade.style}>
          {guidanceMessages.map((g) => (
            <div key={g.id} className={`guidance-item ${g.consumed ? 'consumed' : 'pending'}`}>
              <span className="guidance-item-icon"><Clock className="icon-sm" /></span>
              <div className="guidance-item-body">
                <div className="guidance-item-line">
                  <span className="guidance-status-label">
                    {g.consumed
                      ? (lang === "zh" ? "已接收" : "Applied")
                      : (lang === "zh"
                        ? `已排队 ${guidanceMessages.filter((m) => !m.consumed).length} 条`
                        : `${guidanceMessages.filter((m) => !m.consumed).length} queued`)}
                  </span>
                  {g.message ? <p className="guidance-item-text">{g.message}</p> : null}
                </div>
                {g.attachments && g.attachments.length > 0 && (
                  <div className="guidance-item-attachments">
                    {g.attachments.map((att) => (
                      <span key={att.id} className="guidance-attachment" title={att.name}>
                        {att.type === "image" && (att.content || att.preview) ? (
                          <img
                            className="guidance-attachment-thumb"
                            src={att.content || att.preview}
                            alt={att.name}
                          />
                        ) : (
                          <Paperclip className="icon-xs" />
                        )}
                        <span className="guidance-attachment-name">{att.name}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {!g.consumed && (
                <div className="guidance-item-actions">
                  <button
                    type="button"
                    className="guidance-action-btn guidance-action-primary"
                    onClick={() => {
                      // "Guide now" — interrupt the current reply and inject this guidance immediately
                      window.dispatchEvent(new CustomEvent('codem-guidance-immediate', { detail: { message: g.message, guidanceId: g.id } }));
                    }}
                    title={lang === "zh" ? "立刻引导（马上注入当前对话）" : "Guide now (inject immediately)"}
                  >
                    <Zap size={16} />
                    {lang === "zh" ? "立刻引导" : "Guide"}
                  </button>
                  <button
                    type="button"
                    className="guidance-action-btn"
                    onClick={() => {
                      // Edit: cancel the queued guidance and put its content back into the input box
                      setSuggestionPrompt(g.message);
                      removeGuidanceMessage(g.id);
                    }}
                    title={lang === "zh" ? "编辑" : "Edit"}
                  >
                    <Pencil size={16} />
                    {lang === "zh" ? "编辑" : "Edit"}
                  </button>
                  <button
                    type="button"
                    className="guidance-action-btn guidance-action-close"
                    onClick={() => removeGuidanceMessage(g.id)}
                    title={lang === "zh" ? "取消" : "Cancel"}
                    aria-label={lang === "zh" ? "取消引导" : "Cancel guidance"}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <GoalModeBar sessionId={currentSessionId} />

      {canContinue ? (
        <ContinueBar
          onContinue={() => {
            playSoundCue("sent");
            onSend("继续", [], []);
          }}
        />
      ) : null}
      <InputArea sessionKey={currentSessionId} onSend={(msg, atts, skills) => { playSoundCue("sent"); if (isSessionStreaming && onSendGuidance) { onSendGuidance(msg, atts); } else { onSend(msg, atts, skills); } setQuoteContext(null); }} onSendGuidance={isSessionStreaming ? onSendGuidance : undefined} onCancel={onCancel} disabled={!connected} isStreaming={!currentSessionId ? isStreaming : activeSessions.has(currentSessionId)} noSession={!currentSessionId} collaborationMode={collaborationMode} onModeChange={onModeChange} projectPath={projectPath} quoteContext={quoteContext} onClearQuote={() => { setQuoteContext(null); }} suggestionPrompt={suggestionPrompt} onSuggestionConsumed={() => setSuggestionPrompt(null)} notebookId={notebookId} onToggleRightSidebar={() => setShowRightSidebar(!showRightSidebar)} onToggleQuickPhrase={() => setShowQuickPhrase(!showQuickPhrase)} onToggleDraftPicker={() => setShowDraftPicker(!showDraftPicker)} hasDrafts={promptDrafts.length > 0} model={model} providerId={providerId} onModelChange={onModelChange} mode={mode}
        /* 第 46 波：这两个动作从会话头部移到编辑器底部工具行（见 InputArea 的注释） */
        searchOpen={showSearch}
        onToggleSearch={() => {
          const next = !showSearch;
          setShowSearch(next);
          if (next) setSearchQuery('');
          // 与头部浮层互斥（智能体/快照/上下文/轨迹面板）
          setShowAgentPanel(false);
          setShowSnapshotPanel(false);
          setShowContextMonitor(false);
          setShowTrajectoryPanel(false);
          setSelectedAgentId(null);
        }}
        sideSessionOpen={showSideSession}
        onToggleSideSession={() => {
          setShowSideSession(!showSideSession);
          setShowAgentPanel(false);
          setShowSnapshotPanel(false);
          setShowContextMonitor(false);
          setShowTrajectoryPanel(false);
        }}
      />
    </div>
  );
}

/** Format duration in ms to compact human-readable string */
function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}

/** State-based streaming indicator — shows current LLM connection state + elapsed time.
 *  Instead of time-based timeouts, we track state transitions:
 *    connecting → streaming → executing_tools → (next iteration or done)
 *  The user can cancel at any time via the ■ button. */
function StreamingTimer({ startTime, lang, llmStatus }: {
  startTime: number | null;
  lang: "zh" | "en";
  llmStatus: string;
}) {
  const zh = lang === "zh";
  const textRef = useRef<HTMLSpanElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);

  // Status labels — state-driven, not time-driven
  const statusLabels: Record<string, { zh: string; en: string }> = {
    connecting: { zh: "正在连接 AI 服务器", en: "Connecting to AI server" },
    streaming: { zh: "正在接收 AI 响应", en: "Receiving AI response" },
    executing_tools: { zh: "正在执行工具", en: "Executing tools" },
    idle: { zh: "处理中", en: "Processing" },
  };

  useEffect(() => {
    if (!startTime) return;
    let rafId: number;
    const update = () => {
      if (textRef.current) {
        const elapsed = Date.now() - startTime;
        textRef.current.textContent = formatElapsed(elapsed);
      }
      rafId = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(rafId);
  }, [startTime]);

  // Update status text when llmStatus changes
  useEffect(() => {
    if (statusRef.current) {
      const label = statusLabels[llmStatus] || statusLabels.idle;
      statusRef.current.textContent = zh ? label.zh : label.en;
    }
  }, [llmStatus, zh]);

  if (!startTime) return null;

  const label = statusLabels[llmStatus] || statusLabels.idle;

  return (
    <div className="streaming-timer">
      <span className="streaming-timer-spinner" />
      <span className="streaming-timer-status" ref={statusRef}>
        {zh ? label.zh : label.en}
      </span>
      <span className="streaming-timer-sep">·</span>
      <span className="streaming-timer-text" ref={textRef}>
        0s
      </span>
    </div>
  );
}
