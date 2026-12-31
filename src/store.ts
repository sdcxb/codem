import { create } from "zustand";
import * as MessageStorage from "./core/storage/message";
import type { FeedbackType } from "./core/storage/message";
import { putMessageFeedback } from "./core/llm/feedback";
import { isCompactionInProgress } from "./core/storage/compaction-state";
import { storageUnavailable } from "./core/storage/health";
import { reportActionFailure, reportPersistFailure, writeLostError } from "./core/storage/persist-failure";
/** ★ 第 45 波：`saveMessages` 的成本账（只记不判 ✓，目标② 归因用 ✓） */
import { noteSaveBatch } from "./core/storage/persist-stats";
import {
  listTurnOutline,
  type TurnOutlineEntry,
} from "./core/storage/turn-outline";

/** 第 90 波：致命状态只上报一次（否则 AutoSave 每几秒刷一条） */
let warnedSaveMessagesFatal = false;

// ========== 消息窗口（WS3：UI 只持有有界窗口，不再整会话读） ==========

/**
 * 首屏页大小（= `DEFAULT_MESSAGE_PAGE_LIMIT`）。
 *
 * 单独写一份而不是 import 那个常量，是为了让"窗口大小"这一层的取舍（多少条够一屏）
 * 与"分页 API 的缺省值"解耦：将来调窗口不需要动存储层契约。
 */
export const INITIAL_MESSAGE_WINDOW = 50;
/** 内存窗口硬上限：超过就丢**最旧**的行（保留滚动锚点，见 `historyWindowTruncated`） */
export const MESSAGE_WINDOW_LIMIT = 200;
// Monotonic ownership tokens invalidate replies after A→B→A and overlapping reads.
let messageReadGeneration = 0;
let loadMoreGeneration = 0;
let windowGeneration = 0;
let outlineGeneration = 0;
/** 翻页的观感延迟（既有行为：让"加载中"可见；不承担任何数据语义） */
const LOAD_MORE_DELAY_MS = 300;
/** 一次翻页最多补多少（同时受窗口上限约束） */
const LOAD_MORE_MAX = 100;
/**
 * 按 turn 跳转时取的窗口大小（= 窗口硬上限）。
 *
 * 为什么就是上限而不是更小：用户跳到某一轮，是想"从这里往下读"，取满一窗才能立刻
 * 看到目标之后的内容；取太小（比如 50）会让人一到目标就撞上"加载更多"。
 * 为什么不超过上限：上限存在的理由（OOM / 5M 会话）在这里同样成立。
 */
const JUMP_WINDOW = MESSAGE_WINDOW_LIMIT;

/** 索引不可用、只能用日志尾部时，给用户看的具体解释（不要只说"读不到"） */
function logTailUnavailableReason(
  tailCount: number,
  total: number | null,
  cachePartial = false,
): string {
  const totalText = total !== null ? `日志共 ${total} 条` : "日志里还有更多";
  return (
    `索引不可用，日志尾部只能显示最近 ${tailCount} 条` +
    `${cachePartial ? "（日志缓存只保留尾部）" : ""}（${totalText}）；可重试或重建索引`
  );
}

/** 当前窗口的数据来源：分页索引 / 权威日志尾部兜底 */
export type HistoryReadSource = "page" | "log-tail";

/** 窗口最旧一条的定位信息（向上翻页游标 + 滚动锚点） */
export interface MessageAnchor {
  id: string;
  timestamp: number;
}

function anchorOf(messages: readonly Message[]): MessageAnchor | null {
  const first = messages[0];
  if (!first || typeof first.id !== "string" || first.id.length === 0) return null;
  return { id: first.id, timestamp: Number(first.timestamp ?? 0) };
}

/** 时间升序（同毫秒按 id 稳定排序：与引擎 `ORDER BY timestamp, id` 同口径） */
function sortMessagesAsc(messages: Message[]): Message[] {
  return messages.slice().sort((a, b) => {
    const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
    if (dt !== 0) return dt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 合并一页与当前窗口：**按 id 去重**，当前窗口那侧的同 id 行优先
 * （它可能带着本轮刚写入的流式正文，不能被库里稍旧的快照盖掉）。
 */
function mergeIntoWindow(pageItems: readonly Message[], current: readonly Message[]): Message[] {
  const seen = new Set(pageItems.map((m) => m.id));
  const extras = current.filter((m) => !seen.has(m.id));
  return sortMessagesAsc([...pageItems, ...extras] as Message[]);
}

/**
 * 首屏页与**本次读开始之后新加的行**合并：页里有的以页为准，页里没有的只保留
 * `knownBefore` 里没有的 id（= 加载期间新加的流式/用户消息）。
 *
 * 为什么不保留页外的其它行：`loadMessages` 的语义是"重置到尾页"（压缩/删除后
 * 旧行必须消失）；保留全部旧窗口会让已压缩的消息复活（本仓库最贵的一类缺陷）。
 * 但加载开始之后才出现的行还没落进这次快照，丢掉它等于把用户刚发的消息或
 * 正在看的回答吞掉（`status` 判断不够：用户消息一进来就是 done）。
 */
function mergePageKeepingNewRows(
  pageItems: readonly Message[],
  current: readonly Message[],
  knownBefore: ReadonlySet<string>,
): Message[] {
  const seen = new Set(pageItems.map((m) => m.id));
  const addedDuringLoad = current.filter(
    (m) =>
      !seen.has(m.id) &&
      // 加载开始后才出现的行（用户刚发 / 刚投递）—— 页里还没有它们
      (!knownBefore.has(m.id) ||
        // 或者本来就在窗口里、但仍在流式/等待中 —— 正文还在长，不能被旧快照盖掉
        m.status === "streaming" ||
        m.status === "pending"),
  );
  return sortMessagesAsc([...pageItems, ...addedDuringLoad] as Message[]);
}

/** 窗口上限：默认丢最旧的行；返回被丢掉的行数（不许静默） */
function capMessageWindow(
  messages: Message[],
  drop: "oldest" | "newest" = "oldest",
): { messages: Message[]; evicted: number } {
  if (messages.length <= MESSAGE_WINDOW_LIMIT) return { messages, evicted: 0 };
  const evicted = messages.length - MESSAGE_WINDOW_LIMIT;
  return {
    messages: drop === "newest" ? messages.slice(0, MESSAGE_WINDOW_LIMIT) : messages.slice(evicted),
    evicted,
  };
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 第 91 波（存储压力）：每条消息上次写库时的"内容指纹"。
 *
 * 为什么需要：`saveMessages` 会把**整份消息列表**逐条 `createMessage` 写一遍，
 * 而长会话（用户现场 113 条、内容是大文档）每次自动保存都要做上百条 UPDATE +
 * 每条工具调用先删后插 —— 这些写入都要经过 WASM 里的 SQLite，是"内存访问越界"
 * 最现实的压力来源之一。
 *
 * 指纹 = 长度 + 首尾采样 + 字符码累加（O(n) 纯算术，比一次 SQL 写入便宜两个数量级）。
 * 只有指纹变了才写；跳过的是"自上次保存以来没变过"的消息（绝大多数）。
 */
const persistedFingerprints = new Map<string, Map<string, string>>();

function messageFingerprint(m: Message): string {
  const content = typeof m.content === "string" ? m.content : "";
  const len = content.length;
  const head = content.slice(0, 24);
  const tail = len > 24 ? content.slice(-24) : "";
  let sum = 0;
  for (let i = 0; i < content.length; i++) sum = (sum + content.charCodeAt(i)) % 2147483647;
  const tools = (m.toolCalls ?? []).map((tc) => `${tc.id}:${tc.status ?? ""}:${(tc.result ?? "").length}`).join(",");
  return [
    len,
    sum,
    head,
    tail,
    m.status ?? "",
    m.reasoning?.length ?? 0,
    tools,
    m.generatedFiles?.length ?? 0,
    m.model ?? "",
  ].join("|");
}

/** 测试/会话切换用：清空指纹缓存 */
export function __resetSaveFingerprints(sessionId?: string): void {
  if (sessionId) persistedFingerprints.delete(sessionId);
  else persistedFingerprints.clear();
}

/** Auto-retrieved knowledge source (from notebook RAG, not from tool calls) */
export interface RetrievedSource {
  sourceId: string;
  sourceName: string;
  chunkIndex: number;
  snippet: string;
  score: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string;
  timestamp: number;
  model?: string;
  toolCalls?: ToolCall[];
  attachments?: MessageAttachment[];
  status?: "pending" | "streaming" | "done" | "error";
  generatedFiles?: string[];
  /** Sources auto-retrieved from notebook knowledge base (not from tool calls) */
  retrievedSources?: RetrievedSource[];
  /** Structured metadata (e.g. RAG source references, tool results) */
  metadata?: Record<string, any>;
}

export interface MessageAttachment {
  id: string;
  name: string;
  type: "file" | "image" | "code" | "url" | "video" | "audio";
  content?: string;
  preview?: string;
  mimeType?: string;
  size?: number;
  /** Sandbox file path — when the attachment is synced to the workspace, this is the
   * relative path (from workspace root) where the file can be read/grep'd by file tools. */
  sandboxPath?: string;
}

export interface ToolCall {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result?: string;
  status: "pending" | "running" | "done" | "error";
  /** Structured metadata from tool result (e.g. search_notebook source citations) */
  metadata?: Record<string, any>;
}

export interface StepItem {
  title: string;
}

export interface AgentActivity {
  id: string;
  type: "thinking" | "tool";
  label: string;
  status: "running" | "done";
  startedAt: number;
  completedAt?: number;
}

export interface StepProgress {
  current: number;
  total: number; // 0 means unknown (indeterminate progress)
  title: string;
  steps: StepItem[] | null; // Full step plan for hover tooltip
}

export type LLMStatus = "idle" | "connecting" | "streaming" | "executing_tools";

/** A guidance message sent by the user during an active agent run */
export interface GuidanceMessage {
  id: string;
  message: string;
  timestamp: number;
  /** Whether the guidance has been consumed by the agentic loop */
  consumed: boolean;
  /**
   * 随引导一起发送的附件（图片/文件）。
   *
   * 界面上要显示它们（否则用户以为没发出去），引擎消费时会写进落库消息。
   * 判据 `GUIDE-ATT-2`。
   */
  attachments?: MessageAttachment[];
}

/**
 * 写盘/操作失败的**常驻提示**（第 47 轮补）。
 *
 * ⚠️ 与 `GuidanceMessage` **刻意分开**：后者的语义是"用户对正在跑的回合的引导"，
 * 只在流式期间渲染、且其按钮会**中断**正在生成的回复。
 * 把"出错了"塞进那条队列，结果是**空闲时完全不可见**、流式时又长得像一个会打断回答的操作。
 */
export interface PersistAlert {
  id: string;
  /** 失败发生的区域（`reportPersistFailure` 的 `area`），用来去重与显示定位 */
  area: string;
  /**
   * `persist` = 数据没写进去（重启会丢）；`action` = 这次操作没生效；
   * `advisory` = 自检/普查的**发现**（第 88 轮）—— 没有东西失败，别用失败语气渲染
   */
  kind: "persist" | "action" | "advisory";
  /** 已经面向用户准备好的整句文案 */
  message: string;
  /** 可选的技术详情：默认折叠，只有用户点「详情」才显示（诊断/崩溃记录用） */
  detail?: string;
  timestamp: number;
  /** 同一区域累计失败次数（去重合并时递增） */
  count: number;
}

/** Scroll position state for chat panel */
export type ScrollPosition = "bottom" | "near-bottom" | "scrolled-up";

/** Feedback state map: messageId -> 'like' | 'dislike' */
type FeedbackMap = Record<string, FeedbackType>;

interface AppState {
  messages: Message[];
  /**
   * **`messages` 这份列表属于哪个会话**（P0-1，跨会话污染）。
   *
   * ## 为什么必须把这件事变成状态
   *
   * `saveMessages(sessionId)` 原来写的是 `get().messages` —— 也就是
   * "**当前加载的那个会话**"的列表，与传进来的 `sessionId` **没有任何一致性校验**，
   * 然后逐条按调用方给的 sessionId 落库。而落库去向
   * （`MessageStorage.createMessage` → `appendSessionMessage` 的 JSONL 文件名 /
   * FTS / `eventLog.append`）**全部按 sessionId 决定归属、对消息本身零校验**。
   *
   * 于是真机上这个形态就成立了：会话 A 正在流式时切到会话 B，A 的后台
   * `runAgenticLoop` 还在跑，之后每次 `start`/`tool_start`/`tool_complete`/
   * `tool_error`/`finally` 都调 `saveMessages(A)`，而 store 里的 `messages`
   * 已经是 **B 的消息** → B 的每条消息被追加进 **A 的权威日志**。
   * 读路径 `listMessagesMerged` 会把日志合并回结果，所以污染**会真的显示出来**，
   * 而且那是权威副本，不会被索引修正。
   *
   * 所以这里把"列表的归属"记成一个**事实**，让 `saveMessages` 能按事实拒绝
   * （见它的实现：拒绝必须上报，绝不静默、也绝不照写）。
   */
  loadedSessionId: string | null;
  isStreaming: boolean;
  /** Map of sessionId → true for sessions currently running an agentic loop */
  activeSessions: Map<string, boolean>;
  currentModel: string;
  cwd: string;
  streamingMsgId: string | null;
  hasMoreMessages: boolean;
  isLoadingMore: boolean;
  /**
   * 第 47 轮补（UI/UX 审计 P1）：**"读不到历史"与"这个会话没有历史"是两件事**。
   *
   * `true` = 这次读**没有真的拿到数据**（端口未注册 / 镜像还没接手 / 读路径抛错），
   * 界面必须说"暂时读不到你的历史"并给重试入口，
   * **绝不能**渲染成"开始新对话"欢迎页（那会让用户以为对话被清空了）。
   */
  messagesReadUnavailable: boolean;
  /**
   * 第 49 轮：**"还没到"**（镜像在途）—— 与上面的"读不到"互斥。
   *
   * `true` = 这次读返回空，但消息镜像**正在加载**（惰性加载的正常过程）。
   * 界面显示"正在读取历史消息…"，**不能**显示"暂时读不到"
   * （那是在报告一个不存在的故障），也**不能**显示欢迎页。
   */
  messagesLoading: boolean;
  /**
   * 第 48 轮：**"翻页读不到"不许被写成"没有更多历史"**。
   *
   * `loadMoreMessages` 原来只有一个结局：拿不到更早的消息就把 `hasMoreMessages`
   * 置 false。于是"读失败"与"真的到开头了"合并成同一件事 ——
   * 而且后果比 `messagesReadUnavailable` 更重：`hasMoreMessages=false` 会让
   * **滚动到底的自动翻页与"加载更多"入口一起消失**，用户不仅看不到更早的消息，
   * 而且**再没有任何重试的机会**，界面上一切正常、没有任何错误。
   * 一个真有 800 条历史的会话被渲染成"就这么多"。
   *
   * `true` = 这次翻页没有真的读到数据（读路径不可用 / 抛错）。
   * 界面必须说清"读不到更早的消息（这不代表没有）"并给重试入口；
   * `hasMoreMessages` **保持为 true**，因为"读不到"不构成"没有"的证据。
   */
  loadMoreReadUnavailable: boolean;
  /**
   * `loadMoreReadUnavailable` 的**具体解释**（索引不可用 / 日志尾部只显示最近 N 条 /
   * 可重试或重建索引）。`null` = 没有异常。
   *
   * 为什么不能只给一个布尔：同样是"读不到"，"索引暂时没接上"与"索引为空、只能看
   * 权威日志尾部 50 条"对用户该做的事完全不同（前者等/重试，后者重试或重建索引）。
   */
  loadMoreUnavailableReason: string | null;
  /**
   * 当前消息窗口的**数据来源**。
   *
   * `"log-tail"` = 分页索引读不到（空页），窗口来自权威日志的**有界尾部**。
   * 这个事实决定了两件事：① 空页不能被当成"翻到开头了"（引擎索引不可用，
   * 它说 0 条不代表历史只有 0 条）；② 之后的翻页/重试要按"索引恢复没有"来判。
   * 正常分页读成功后回到 `"page"`；读失败/清空时为 `null`。
   */
  historyReadSource: HistoryReadSource | null;
  /**
   * 会话的真实消息总数（正常来自 `messages.page` 的 `total`；索引不可用、退回权威
   * 日志尾部时来自 `logLiveMessageCount`，含 hidden）。`null` = 这次没读到，未知。
   *
   * 不许用 `messages.length` 冒充：窗口是有界的（≤200），数组长度不是历史条数。
   * 完整历史面板/历史计数必须读这个值。
   */
  historyTotal: number | null;
  /**
   * 当前窗口**最旧一条**的定位（id + timestamp）。
   *
   * 用途有两个：① 向上翻页的 `before_*` 游标；② 滚动锚点 —— 窗口丢最旧行时
   * 界面据它决定是否调整滚动位置，而不是让历史"悄悄换掉"。
   */
  historyWindowAnchor: MessageAnchor | null;
  /**
   * 已加载过的**最旧位置**（单调向更早推进）。
   *
   * 与 `historyWindowAnchor` 分开：窗口会因为上限丢掉最旧行，若游标跟着窗口走，
   * 下一次翻页会反复取同一段（读了又被丢 = 死循环）。游标只前进，不因窗口裁剪回退。
   */
  historyLoadCursor: MessageAnchor | null;
  /**
   * 窗口是否**丢过历史**（超出上限被裁掉，或本次加载合并时发生过逐出）。
   *
   * `true` 时界面必须如实说明"窗口只保留最近 N 条"，不许把 `messages.length`
   * 当成全部历史；`hasMoreMessages` 只表示"引擎那边还有更早的"。
   */
  historyWindowTruncated: boolean;
  stepProgress: StepProgress | null;
  agentActivities: AgentActivity[];
  streamStartTime: number | null;
  llmStatus: LLMStatus;
  displayMode: "segmented" | "unified";
  /** Guidance messages sent during the current active run */
  guidanceMessages: GuidanceMessage[];
  /**
   * ## 写盘/操作失败的**常驻提示**（第 47 轮补，UI/UX 审计 P1）
   *
   * ## 为什么不能继续塞进 `guidanceMessages`
   *
   * `reportPersistFailure` 的可见出口原来只有一条：`App.tsx` 的 `onPersistFail` 把消息
   * `addGuidanceMessage(...)`，而 `guidanceMessages` 在界面上**唯一**的渲染点带着
   * `isSessionStreaming` 前置条件 —— 于是用户**空闲时**改会话标题失败、删项目失败、
   * 保存权限规则失败，**界面什么都不显示**；而"失败必须可见"恰恰是仓库级契约
   * （`persist-failure.ts` 与 `App.tsx` 的注释都写着这一条）。
   *
   * 更糟的是那条通道的语义是"**用户引导**"：它被渲染成一条待接收的引导条，
   * 主按钮是"立刻引导" → `interruptForGuidance` → **中断正在生成的回复**，
   * 而这条告警从来没进过引导队列，点下去只是把 AI 的回答打断、什么都不注入。
   * 把"出错了"渲染成"引导"是范畴错误。
   *
   * 所以失败提示有自己的通道：**与流式状态无关、常驻可见、可关闭**，
   * 且同一区域只保留一条（累计次数），避免磁盘满时刷屏。
   */
  persistAlerts: PersistAlert[];
  /** 加一条失败提示（同一 `area` 只保留一条，累计 `count`） */
  addPersistAlert: (alert: Omit<PersistAlert, "id" | "count" | "timestamp"> & { timestamp?: number }) => void;
  /** 关掉一条失败提示 */
  dismissPersistAlert: (id: string) => void;
  /** 撤回某个区域的全部提示（系统自恢复；例如启动期暂时性的 `memory.load` 失败） */
  withdrawPersistAlert: (area: string) => void;
  /** P0: Message feedback map (messageId -> 'like' | 'dislike') */
  feedback: FeedbackMap;
  /** P0: Whether the user has scrolled up from the bottom of the chat */
  scrollPosition: ScrollPosition;
  /** P0: Whether there are new messages the user hasn't seen (because they scrolled up) */
  hasUnreadMessages: boolean;

  addMessage: (msg: Message) => void;
  updateMessage: (id: string, update: Partial<Message>) => void;
  appendToMessage: (id: string, content: string) => void;
  addToolCall: (messageId: string, toolCall: ToolCall) => void;
  updateToolCall: (messageId: string, toolId: string, update: Partial<ToolCall>) => void;
  setStreaming: (v: boolean) => void;
  /** Mark a session as active (running) or inactive */
  setSessionActive: (sessionId: string, active: boolean) => void;
  /** Check if any session is currently active */
  hasActiveSessions: () => boolean;
  setCurrentModel: (m: string) => void;
  setCwd: (d: string) => void;
  clearMessages: () => void;
  /**
   * 打开会话：只读**尾部一页**（`INITIAL_MESSAGE_WINDOW` 条），不再整会话读。
   *
   * 返回 `Promise` 供用例/调用方等待落定；UI 调用点可以忽略（不 await），
   * 期间 `messagesLoading` 为真，界面显示"正在读取历史消息…"。
   */
  loadMessages: (sessionId: string) => Promise<void>;
  /**
   * 向上翻页：用 `before_timestamp/before_id` 取上一页；**不再** `listMessages(sessionId)`。
   */
  loadMoreMessages: (sessionId: string, count?: number) => Promise<void>;
  /**
   * 把消息写进持久层。
   *
   * @param sessionId 落库归属（日志文件名 / FTS / 事件日志都按它决定）
   * @param explicit  **明确要写的那一份消息**。后台会话（`runAgenticLoop` 正在跑的
   *                  会话，而用户已经切走）**只能走这条**：此时 `get().messages`
   *                  已经属于别的会话，写它就等于把别的会话的消息写进 `sessionId`。
   *                  给了 `explicit` 就**以它为准**，不做归属校验（调用方已经声明了归属）。
   *
   *                  不给 `explicit` = "写当前加载的那份列表"，此时**必须**归属一致：
   *                  `loadedSessionId` 存在且 `!== sessionId` 时**拒绝**并如实上报
   *                  （不静默、也不照写）。
   */
  saveMessages: (sessionId: string, explicit?: Message[]) => void;
  removeGeneratedFiles: (messageId: string, files: string[]) => void;
  setStepProgress: (progress: StepProgress | null) => void;
  setAgentActivities: (activities: AgentActivity[]) => void;
  addAgentActivity: (activity: AgentActivity) => void;
  updateAgentActivity: (id: string, update: Partial<AgentActivity>) => void;
  clearAgentActivities: () => void;
  setStreamStartTime: (time: number | null) => void;
  setLLMStatus: (status: LLMStatus) => void;
  setDisplayMode: (mode: "segmented" | "unified") => void;
  /** Add a guidance message to the current run */
  addGuidanceMessage: (msg: GuidanceMessage) => void;
  /** Mark a guidance message as consumed by the loop */
  markGuidanceConsumed: (id: string) => void;
  /** Remove a guidance message once it has been injected into the loop (it no longer stays in the status bar) */
  removeGuidanceMessage: (id: string) => void;
  /** Clear all guidance messages (called when run ends) */
  clearGuidanceMessages: () => void;
  /** P0: Set feedback for a message (persists to DB). sessionId is needed for DB persistence. */
  setFeedback: (messageId: string, feedback: FeedbackType | null, sessionId?: string) => void;
  /** P0: Load feedback for a message from DB */
  loadFeedback: (messageId: string) => void;
  /**
   * 给已加载的消息补上镜像里的附件（第 72 轮审计：附件域就绪后重读一次）。
   * @returns 补了几条消息
   */
  refreshMessageAttachments: () => number;
  /** P0: Remove messages after a given message (for inline edit) */
  removeMessagesAfter: (messageId: string, includeSelf?: boolean) => void;
  /** P0: Update scroll position state */
  setScrollPosition: (pos: ScrollPosition) => void;
  /** P0: Mark that there are unread messages */
  setHasUnreadMessages: (v: boolean) => void;
  /**
   * 窗口在会话的哪个位置。
   *
   * - `latest`：贴着最新（首屏、发消息后、回到最新之后）；
   * - `history`：按 turn 跳转过，窗口是**会话中段**的一段 ⇒ 界面必须给「回到最新」入口，
   *   否则用户会以为"这个会话就到这里为止了"（`hasMoreMessages` 只表示更早的方向）。
   */
  windowAt: "latest" | "history";
  /** 上一次 `jumpToTurn` 失败的可读原因（成功时清空；`null` = 没有失败） */
  jumpUnavailableReason: string | null;
  /** 完整会话轮次大纲（时间升序；含**未加载**的 turn） */
  turnOutline: TurnOutlineEntry[];
  /** 大纲的读取状态。`unavailable` 时轨道必须退回「只用已加载窗口」并如实说明 */
  turnOutlineStatus: "idle" | "loading" | "ready" | "unavailable";
  /** 大纲读失败的原因（`unavailable` 时给用户看） */
  turnOutlineReason: string | null;
  /**
   * 按 turn 跳转：目标是当前窗口里就只发跳转信号；不在窗口里就**以目标为起点取一窗**
   * 并替换窗口（不是一路往前追加 —— 见 `jump-to-turn` 判据文件顶部的说明）。
   *
   * @returns 目标是否已进入窗口（`false` 时 `jumpUnavailableReason` 说明原因）
   */
  jumpToTurn: (sessionId: string, target: { id: string; timestamp: number }) => Promise<boolean>;
  /** 从历史窗口回到最新（重取尾部一页并清 `windowAt`） */
  returnToLatest: (sessionId: string) => Promise<void>;
  /** 读完整轮次大纲（失败只标状态，不影响主对话窗口与窗口内的刻度） */
  loadTurnOutline: (sessionId: string) => Promise<void>;
}

/**
 * ★ 全量审计（2026-10）**撤销**：这里原来有一套「压缩期间的延迟落库队列」。
 *
 * 撤销理由（审计实测）：压缩标志只在**全同步**的原子提交块里为 true
 * （`agentic-loop` 的 DB COMMIT 段与面板的手动压缩段里都没有 await）⇒ 事件回调不可能排进那个窗口
 * ⇒ 队列在生产里**不可达**；而它一旦被触发就带着两个真缺陷：只存 attempts、不存调用方的 explicit
 * 消息数组（flush 时若已切会话会被归属守卫拒绝且不留重试），以及 5 秒（20×250ms）后直接丢弃。
 * 「看着安全、实际会咬人」的死代码不如没有：压缩期间仍然不写（sql.js/WASM 安全），
 * 但由调用点**如实上报**这件事（不再有「已排队，不丢」的假承诺）。
 */
export const useAppStore = create<AppState>((set, get) => ({
  messages: [],
  loadedSessionId: null,
  isStreaming: false,
  activeSessions: new Map<string, boolean>(),
  currentModel: "codem-auto",
  cwd: "",
  streamingMsgId: null,
  hasMoreMessages: false,
  isLoadingMore: false,
  messagesReadUnavailable: false,
  messagesLoading: false,
  loadMoreReadUnavailable: false,
  loadMoreUnavailableReason: null,
  historyReadSource: null,
  historyTotal: null,
  historyWindowAnchor: null,
  historyLoadCursor: null,
  historyWindowTruncated: false,
  stepProgress: null,
  agentActivities: [],
  streamStartTime: null,
  llmStatus: "idle" as LLMStatus,
  displayMode: "unified" as "segmented" | "unified",
  guidanceMessages: [],
  persistAlerts: [],
  feedback: {},
  scrollPosition: "bottom",
  hasUnreadMessages: false,
  windowAt: "latest" as const,
  jumpUnavailableReason: null,
  turnOutline: [],
  turnOutlineStatus: "idle" as const,
  turnOutlineReason: null,

  addMessage: (msg) => {
    set((s) => {
      if (s.messages.some((m) => m.id === msg.id)) return s;
      /**
       * 流式/回合消息从**底部**长出来：超出窗口上限时丢最旧的行。
       *
       * 这是"窗口上限"真正的用武之地（`loadMore` 是从顶部补更早的，两边的裁剪方向
       * 见 `loadMoreMessages` 的注释）。丢掉的行仍在库里，`hasMoreMessages` 不会被
       * 这次裁剪改写；`historyWindowTruncated` 如实标记"窗口不完整"。
       */
      const grown = [...s.messages, msg];
      const { messages, evicted } = capMessageWindow(grown);
      return {
        messages,
        historyWindowAnchor: anchorOf(messages),
        historyWindowTruncated: s.historyWindowTruncated || evicted > 0,
        // 被挤出窗口的行仍在库里：`hasMoreMessages` 是真事实（可再翻回来），不许被裁剪改写
        hasMoreMessages: s.hasMoreMessages || evicted > 0,
        // 新消息落库后总数 +1（`null` = 未知，继续未知，不编造）
        historyTotal: s.historyTotal === null ? null : s.historyTotal + 1,
      };
    });
  },

  updateMessage: (id, update) => set((s) => {
    // Only create a new object for the updated message; keep all other
    // message references identical so React.memo on MessageBubble can skip
    // re-rendering unchanged rows. This is critical for streaming performance
    // — without it, every text_delta/reasoning_delta token causes ALL
    // MessageBubbles to re-render (O(n) per token).
    let found = false;
    const messages = s.messages.map((m) => {
      if (m.id === id) { found = true; return { ...m, ...update }; }
      return m;
    });
    if (!found) return s;
    return { messages };
  }),

  appendToMessage: (id, content) => set((s) => {
    let found = false;
    const messages = s.messages.map((m) => {
      if (m.id === id && content) { found = true; return { ...m, content: m.content + content }; }
      return m;
    });
    if (!found) return s;
    return { messages };
  }),

  addToolCall: (messageId, toolCall) => set((s) => {
    const msg = s.messages.find((m) => m.id === messageId);
    if (!msg) return s;
    if ((msg.toolCalls || []).some((t) => t.id === toolCall.id)) {
      return { messages: s.messages.map((m) => m.id === messageId ? { ...m, toolCalls: (m.toolCalls || []).map((t) => t.id === toolCall.id ? { ...t, ...toolCall } : t) } : m) };
    }
    return { messages: s.messages.map((m) => m.id === messageId ? { ...m, toolCalls: [...(m.toolCalls || []), toolCall] } : m) };
  }),

  updateToolCall: (messageId, toolId, update) => set((s) => ({
    messages: s.messages.map((m) => m.id === messageId ? { ...m, toolCalls: (m.toolCalls || []).map((t) => t.id === toolId ? { ...t, ...update } : t) } : m),
  })),

  setStreaming: (v) => set((s) => {
    // Only clear global streaming UI state, not per-session activeSessions
    if (!v) {
      return { isStreaming: s.activeSessions.size > 0, streamingMsgId: null, stepProgress: null, agentActivities: [], streamStartTime: null, llmStatus: "idle" as LLMStatus };
    }
    return { isStreaming: true };
  }),
  /**
   * ## ★★ 第 46 波修的真缺陷：会话结束时**只清了 2 样，留下 4 样脏 UI 状态** ✗→✓
   *
   * 症状（用户可见 ✓）：在**会话视图**里（`activeSessions.has(sessionId)` ✓ —— 评测跑的就是这种 ✓），
   * 回合结束后界面上仍挂着 **「处理中 · Ns 第X/Y步」** ✗、流式光标 ✗、活动面板 ✗、已用时 ✗。
   *
   * 实测证据（`1.16.295` 批 ✓，两处独立 ✓）：
   *  - 评测器探针认的是**整页文本**里的 `处理中|正在执行|…` ✓（`.preview-shot/_codem-repo-eval.mjs:323` ✓）
   *    ⇒ 这句话残留 ⇒ `busy=true` **永不回落** ✗ ⇒ 它只能等"引擎静默 120s"兜底 ✓
   *    ⇒ ★ 每格白等 **120s** ✗（8 格里 4 格中招 ✓，均值 **60s/格** ✓），且长工具会被**截断** ✗；
   *  - `busySamples.tail` 留档里，**最后一刻**的界面原文仍是
   *    「处理中 · 4s 第1/5步 · … ＋ 完全访问 搜索 临时会话」✓，而同屏已经写着「任务完成」✗。
   *
   * 对照 `setStreaming(false)`（:396-402 ✓）——它**清 6 样** ✓；这里原来**只动 2 样** ✗。
   * ⇒ 现在**只在"最后一个活跃会话也结束了"时**清那批 UI 状态 ✓
   *   （⚠️ **不能无条件清** ✗ —— 并发会话还在跑时清掉，会把那个会话的进度条/光标一起抹掉 ✗）。
   */
  setSessionActive: (sessionId, active) => {
    const next = new Map(get().activeSessions);
    if (active) {
      next.set(sessionId, true);
      set({ activeSessions: next, isStreaming: true });
      return;
    }
    next.delete(sessionId);
    // isStreaming = true if any session is active
    if (next.size > 0) {
      set({ activeSessions: next, isStreaming: true });
      return;
    }
    // ★ 最后一个会话也结束了 ⇒ 与 `setStreaming(false)` 同口径地清干净 ✓
    set({
      activeSessions: next,
      isStreaming: false,
      streamingMsgId: null,
      stepProgress: null,
      agentActivities: [],
      streamStartTime: null,
      llmStatus: "idle" as LLMStatus,
    });
  },
  hasActiveSessions: () => get().activeSessions.size > 0,
  setCurrentModel: (m) => set({ currentModel: m }),
  setCwd: (d) => set({ cwd: d }),
  clearMessages: () => {
    messageReadGeneration += 1;
    loadMoreGeneration += 1;
    windowGeneration += 1;
    outlineGeneration += 1;
    set({
    messages: [],
    loadedSessionId: null,
    messagesReadUnavailable: false,
    messagesLoading: false,
    loadMoreReadUnavailable: false,
    loadMoreUnavailableReason: null,
    historyReadSource: null,
    hasMoreMessages: false,
    isLoadingMore: false,
    historyTotal: null,
    historyWindowAnchor: null,
    historyLoadCursor: null,
    historyWindowTruncated: false,
    streamingMsgId: null,
    stepProgress: null,
    agentActivities: [],
    streamStartTime: null,
    windowAt: "latest",
    jumpUnavailableReason: null,
    turnOutline: [],
    turnOutlineStatus: "idle",
    turnOutlineReason: null,
    });
  },

  loadMessages: async (sessionId) => {
    const generation = ++messageReadGeneration;
    loadMoreGeneration += 1;
    windowGeneration += 1;
    outlineGeneration += 1;
    /**
     * ## WS3：首屏只取**尾部一页**（50 条），不再整会话读
     *
     * 改前：`MessageStorage.listMessages(sessionId)` 同步读全量（镜像 + 日志合并），
     * 再 `slice(-10)`。对 2 万条会话，这一步就把整份历史搬进了渲染进程 ——
     * 正是 4.1GB OOM 的数据层根因。现在：
     *
     * - 同步只落定"归属 + 空窗口 + 加载态"（归属与列表必须在同一次 set 里，
     *   `saveMessages` 的跨会话守卫按它判定，见 P0-1）；
     * - 数据由 `listMessagesPage` 的**一页**填进来，`hasMoreMessages` 来自 `page.hasMore`；
     * - 页读失败**不**回退整会话读：如实进入"读不到"三态（`messagesReadUnavailable`），
     *   或者（能力缺失且日志已 hydrate 时）用**有界日志尾部**兜底，绝不给全量。
     */
    /**
     * 切会话才清窗口；**同一会话重读**（压缩回执 / 手动重试）保留当前列表，
     * 避免整屏闪空、也避免把正在流式的行吞掉（页应用时只保留在途行，见
     * `mergePageKeepingNewRows` —— 已落库的旧行仍以页为准，压缩不会复活）。
     */
    const switching = get().loadedSessionId !== sessionId;
    /** 本次读开始前就在窗口里的 id（页外旧行一律以页为准，不许被“合并”回来） */
    const knownAtStart = new Set(get().messages.map((m) => m.id));
    set({
      ...(switching ? { messages: [] as Message[] } : {}),
      loadedSessionId: sessionId,
      hasMoreMessages: false,
      isLoadingMore: false,
      messagesLoading: true,
      messagesReadUnavailable: false,
      loadMoreReadUnavailable: false,
      loadMoreUnavailableReason: null,
      historyReadSource: null,
      historyTotal: null,
      historyWindowAnchor: null,
      historyLoadCursor: null,
      historyWindowTruncated: false,
      windowAt: "latest",
      jumpUnavailableReason: null,
      ...(switching
        ? { turnOutline: [] as TurnOutlineEntry[], turnOutlineStatus: "idle" as const, turnOutlineReason: null }
        : {}),
    });

    /** 应用一页（首屏/重试共用）：只保留在途行、按上限裁剪、落锚点 */
    const applyPage = (page: MessageStorage.MessagePage): void => {
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      const merged = mergePageKeepingNewRows(page.items, get().messages, knownAtStart);
      const { messages, evicted } = capMessageWindow(merged);
      set({
        messages,
        hasMoreMessages: page.hasMore,
        isLoadingMore: false,
        messagesLoading: false,
        messagesReadUnavailable: false,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: "page",
        historyTotal: page.total,
        historyWindowAnchor: anchorOf(messages),
        // 游标取**这一页的最旧一条**（单调向更早）；窗口裁剪不回退游标
        historyLoadCursor: anchorOf(page.items) ?? get().historyLoadCursor,
        historyWindowTruncated: get().historyWindowTruncated || evicted > 0,
      });
    };

    /**
     * 索引页为空时的**有界日志兜底**：
     * 只取已 hydrate 日志镜像的最后 50 条（`listLogMirrorTail` 不做 IO、不复制整份数组）。
     *
     * ⚠️ 关键（2026-12-12 审计）：日志镜像可能是 **partial**（只保留最后 500 条正文），
     * 而这里又只投影 50 条 —— 绝不能把"只看到 50 条"渲染成"历史只有 50 条"。
     * 因此：
     * - `hasMoreMessages` 用日志**真实条数**（`logLiveMessageCount`，不是尾部条数）判断；
     * - 还有更早的行时立刻标 `loadMoreReadUnavailable` + 具体解释，并保留重试入口；
     * - `historyWindowTruncated` 如实标记窗口不完整，`historyTotal` 给真实总数。
     */
    const applyLogTailFallback = (tail: Message[]): void => {
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      const merged = mergePageKeepingNewRows(tail, get().messages, knownAtStart);
      const { messages, evicted } = capMessageWindow(merged);
      const live = MessageStorage.logLiveMessageCount(sessionId);
      const total = live ?? tail.length;
      const visibleFacts = MessageStorage.getSessionMessageCountFacts(sessionId);
      /**
       * `logLiveMessageCount` **含 hidden**（压缩/裁剪行），而主对话的翻页只看可见行。
       * 有权威 `visible` 计数时用它判断"还有没有更早的可见行"；没有时退回总数——
       * 两者都只回答"可见窗口是否完整"，完整历史面板另有 hidden 视图。
       */
      const hasEarlier = visibleFacts !== null
        ? visibleFacts.visible > tail.length
        : total > tail.length;
      const historyIncomplete = total > tail.length;
      const cachePartial = MessageStorage.sessionLogCachePartial(sessionId);
      const reason = hasEarlier
        ? logTailUnavailableReason(tail.length, total, cachePartial)
        : null;
      if (hasEarlier) {
        console.warn(
          `[Store] 索引页为空，改用权威日志尾部（${tail.length}/${total} 条，sessionId=${sessionId}）` +
            (cachePartial ? "；日志缓存是 partial" : ""),
        );
      }
      set({
        messages,
        hasMoreMessages: hasEarlier,
        isLoadingMore: false,
        messagesLoading: false,
        messagesReadUnavailable: false,
        loadMoreReadUnavailable: hasEarlier,
        loadMoreUnavailableReason: reason,
        // 只有"还有更早的可见行"时才算索引不可用；完整的小会话不算
        historyReadSource: hasEarlier ? "log-tail" : "page",
        historyTotal: total,
        historyWindowAnchor: anchorOf(messages),
        historyLoadCursor: anchorOf(tail) ?? get().historyLoadCursor,
        historyWindowTruncated: get().historyWindowTruncated || evicted > 0 || historyIncomplete,
      });
    };

    /** 页读**失败**的定论（不伪装成"空会话"，也不退回全量读） */
    const settleFailure = (e: unknown): void => {
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      const logTail = MessageStorage.listLogMirrorTail(sessionId, INITIAL_MESSAGE_WINDOW);
      if (logTail && logTail.length > 0) {
        console.warn(
          `[Store] 消息分页读不可用 → 使用权威日志尾部窗口（${logTail.length} 条，sessionId=${sessionId}）:`,
          e,
        );
        applyLogTailFallback(logTail);
        return;
      }
      const isCapabilityGap =
        e instanceof MessageStorage.MessagePageError &&
        (e.code === "unsupported" || e.code === "no-port");
      if (isCapabilityGap && MessageStorage.sessionLogReadState(sessionId) === "pending") {
        // 还没读过日志：先让它有定论，再看日志里是否真有内容（仍然只取尾部 50 条）
        set({ messagesLoading: true, messagesReadUnavailable: false });
        MessageStorage.ensureSessionLogHydrated(sessionId, () => {
          if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
          const tail = MessageStorage.listLogMirrorTail(sessionId, INITIAL_MESSAGE_WINDOW);
          if (tail && tail.length > 0) {
            console.warn(
              `[Store] 分页能力缺失 → 使用权威日志尾部窗口（${tail.length} 条，sessionId=${sessionId}）:`,
              e,
            );
            applyLogTailFallback(tail);
            return;
          }
          finalizeFailure(e);
        });
        return;
      }
      finalizeFailure(e);
    };

    /** 设置"读不到"状态；`messages` 清空（归属保留，`saveMessages` 守卫不受影响） */
    const finalizeFailure = (e: unknown): void => {
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      console.error("[Store] loadMessages failed:", e);
      set({
        messages: [],
        hasMoreMessages: false,
        isLoadingMore: false,
        messagesLoading: false,
        messagesReadUnavailable: true,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: null,
        historyTotal: null,
        historyWindowAnchor: null,
        historyLoadCursor: null,
        historyWindowTruncated: false,
      });
    };

    /** 索引页为空：先看日志尾部，其次等日志 hydrate（"还没到"≠"读不到"），最后才判空 */
    const settleEmpty = (page: MessageStorage.MessagePage): void => {
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      const logTail = MessageStorage.listLogMirrorTail(sessionId, INITIAL_MESSAGE_WINDOW);
      if (logTail && logTail.length > 0) {
        applyLogTailFallback(logTail);
        return;
      }
      const logState = MessageStorage.sessionLogReadState(sessionId);
      /**
       * 注意判据的顺序：**先看日志三态，再看镜像在途**。
       *
       * 若只按 `isMessagesReadPending` 判，会出现一个微任务死循环：日志已经 hydrated
       * 但镜像还在加载时，`ensureSessionLogHydrated` 的回调**立即**执行 → 重读仍是空页
       * → 又进来 → 又立即回调……刷新率 100% 的假"加载中"。
       * 分页读本来就不依赖镜像，正确的等待对象是**日志**；镜像只在日志也 pending 时
       * 顺带作为"还没到"的旁证。
       */
      const logPending = logState === "pending";
      const mirrorPending = logPending && MessageStorage.isMessagesReadPending(sessionId);
      if (logPending || mirrorPending) {
        // 第 49/50 轮语义：镜像/日志"在途" → 加载中，不许渲染成"读不到"，更不许欢迎页
        set({
          messagesLoading: true,
          messagesReadUnavailable: false,
          loadMoreReadUnavailable: false,
          loadMoreUnavailableReason: null,
          historyReadSource: null,
          historyTotal: page.total,
        });
        MessageStorage.ensureSessionLogHydrated(sessionId, () => {
          void retryTail();
        });
        return;
      }
      if (logState === "failed") {
        // 读日志失败 → "读不到"（不许谎报成"这个会话没有消息"）
        set({
          messages: [],
          hasMoreMessages: false,
          isLoadingMore: false,
          messagesLoading: false,
          messagesReadUnavailable: true,
          loadMoreReadUnavailable: false,
          loadMoreUnavailableReason: null,
          historyReadSource: null,
          historyTotal: page.total,
          historyWindowAnchor: null,
          historyLoadCursor: null,
          historyWindowTruncated: false,
        });
        return;
      }
      // 日志已读过、确实没有可见消息 → 真·空会话（欢迎页是对的）
      set({
        messages: [],
        hasMoreMessages: false,
        isLoadingMore: false,
        messagesLoading: false,
        messagesReadUnavailable: false,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: "page",
        historyTotal: page.total,
        historyWindowAnchor: null,
        historyLoadCursor: null,
        historyWindowTruncated: false,
      });
    };

    /** 重读尾部一页（日志 hydrate 完成 / 内容恢复之后；不是整会话读） */
    const retryTail = async (): Promise<void> => {
      try {
        const page = await MessageStorage.listMessagesPage(sessionId, {
          limit: INITIAL_MESSAGE_WINDOW,
        });
        if (get().loadedSessionId !== sessionId) return;
        if (page.items.length > 0) applyPage(page);
        else settleEmpty(page);
      } catch (e) {
        settleFailure(e);
      }
    };

    try {
      const page = await MessageStorage.listMessagesPage(sessionId, {
        limit: INITIAL_MESSAGE_WINDOW,
      });
      if (get().loadedSessionId !== sessionId || generation !== messageReadGeneration) return;
      if (page.items.length > 0) {
        applyPage(page);
      } else {
        settleEmpty(page);
        /**
         * 运行期守护（第 37 轮）：内容被清空时先尝试恢复。
         *
         * 恢复之后**只重读这一页** —— 不再 `reloadSessionMessages` + `listMessages`：
         * 分页读直接读引擎，镜像是不是旧的与它无关，整会话读在这里没有任何理由。
         */
        void (async () => {
          try {
            const [{ guardContentBeforeSessionOpen }, { legacyDbPath }] = await Promise.all([
              import("./core/storage/self-heal"),
              import("./core/storage/bootstrap"),
            ]);
            const heal = await guardContentBeforeSessionOpen(await legacyDbPath());
            if (heal.kind === "restored") {
              console.warn(
                `[Store] 内容被清空后已恢复并重读尾部窗口（上次水位 ${heal.previous?.messages} 条）`,
              );
              await retryTail();
              // 清空时被删掉的会话此刻才回来，项目/会话列表要重新读一遍
              void import("./core/store").then(({ useProjectStore }) => {
                useProjectStore.getState().loadFromDB();
              });
            }
          } catch (e) {
            console.warn("[Store] 运行期内容核对未完成（不影响使用）:", e);
          }
        })();
      }
    } catch (e) {
      settleFailure(e);
    }
  },

  loadMoreMessages: async (sessionId, count = 10) => {
    if (get().loadedSessionId !== sessionId) return;
    if (get().isLoadingMore) return;
    const generation = ++loadMoreGeneration;
    const windowOwner = ++windowGeneration;

    const limit = Math.min(
      Math.max(1, Math.floor(Number.isFinite(Number(count)) ? Number(count) : 10)),
      LOAD_MORE_MAX,
    );
    set({ isLoadingMore: true });

    // 既有行为：300ms 的观感延迟（让"加载中"看得见；不承担数据语义）
    await delayMs(LOAD_MORE_DELAY_MS);

    /**
     * **P0-2：迟到回调必须先校验归属。** 触发点是 ChatPanel 的滚动到底，
     * 300ms + 一次 IPC 之后用户完全可能已切到别的会话。
     * 不一致就丢弃，但**必须**把 `isLoadingMore` 归位，否则翻页永久卡住。
     */
    if (get().loadedSessionId !== sessionId || generation !== loadMoreGeneration || windowOwner !== windowGeneration) {
      if (generation === loadMoreGeneration) set({ isLoadingMore: false });
      return;
    }
    if (get().messages.length === 0) {
      set({ isLoadingMore: false });
      return;
    }
    /**
     * 主对话窗口已到硬上限：不再取更早页（取回来也会被裁掉，形成“加载中但永远是同一屏”）。
     * 更早历史仍可经 FullHistoryPanel 的分页 API 查看；这里把 hasMore 关掉并保留
     * historyWindowTruncated，界面据此给出“去完整历史”的入口，而不是静默 no-op。
     */
    if (get().messages.length >= MESSAGE_WINDOW_LIMIT) {
      set({
        isLoadingMore: false,
        hasMoreMessages: false,
        historyWindowTruncated: true,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
      });
      return;
    }

    /**
     * 游标用 `historyLoadCursor`（**已加载过的最旧位置**），不是 `messages[0]`：
     * 窗口超上限会丢最旧行，若游标跟着窗口走就会反复取同一段（读了又被丢）。
     */
    const cursor = get().historyLoadCursor ?? get().historyWindowAnchor ?? anchorOf(get().messages);
    if (!cursor) {
      set({ isLoadingMore: false });
      return;
    }

    try {
      const page = await MessageStorage.listMessagesPage(sessionId, {
        limit,
        beforeTimestamp: cursor.timestamp,
        beforeId: cursor.id,
      });
      if (get().loadedSessionId !== sessionId || generation !== loadMoreGeneration || windowOwner !== windowGeneration) {
        if (generation === loadMoreGeneration) set({ isLoadingMore: false });
        return;
      }
      /**
       * 当前会话是否正**只靠权威日志尾部**在显示（分页索引读不到）。
       *
       * 只在 `historyReadSource === "log-tail"` 时才有意义：此时索引的空页/小总数
       * **不能**当成"翻到开头了"，否则 520 条的会话会被一条 `total:0` 的空页
       * 渲染成"就这 50 条"（`hasMoreMessages=false` 后连重试入口都没了）。
       *
       * ⚠️ 比较口径要一致：`historyTotal` 来自日志（**含** hidden），而 `messages.page`
       * 的 `total` 默认**不含** hidden。所以有隐藏行时不能直接比大小；优先用
       * `messages.count` 的 `visible`（O(1) 的权威计数，若已 warm 过），否则只在
       * "索引总数为 0"这种明确形态上判丢。
       */
      const knownTotal = get().historyTotal;
      const logTailSource = get().historyReadSource === "log-tail";
      const visibleFacts = MessageStorage.getSessionMessageCountFacts(sessionId);
      const indexBehind =
        logTailSource &&
        (page.total === 0
          ? (knownTotal ?? 0) > 0
          : visibleFacts !== null && page.total < visibleFacts.visible);
      const indexLooksLost =
        indexBehind || (page.total === 0 && get().messages.length > 0);

      if (page.items.length === 0 && page.hasMore) {
        /**
         * 空页 + has_more=true：引擎没有推进（例如整页都超字节预算且未保留一行）。
         * 这**不是**"到头了"：保持 `hasMoreMessages` 原值、标"读不到"、给重试入口，
         * 否则用户会以为历史只有这么多（与第 48 轮同一条语义）。
         */
        const reason = "更早的消息这次没有读出来（这不代表没有历史）；可点「重试」或稍后再试";
        set({
          isLoadingMore: false,
          loadMoreReadUnavailable: true,
          loadMoreUnavailableReason: reason,
        });
        reportActionFailure(
          "store.loadMoreMessages",
          new Error(`会话 ${sessionId} 的分页返回空页但仍声明 has_more=true`),
          reason,
        );
        return;
      }
      if (page.items.length === 0) {
        /**
         * ## 空页只有在"索引与已知总数一致"时才是走到底了
         *
         * 索引为空/落后而窗口来自日志尾部时，`total:0`（或小于日志真实条数）
         * 是**索引不可用**，不是"前面没有历史"：
         * - `hasMoreMessages` **保持 true**（读不到不构成"没有"的证据）；
         * - `loadMoreReadUnavailable=true` + 具体解释（可重试/重建索引）；
         * - `historyWindowTruncated=true`，总数保留日志真实条数。
         */
        if (indexLooksLost) {
          const shownCount =
            knownTotal !== null && knownTotal > 0
              ? Math.min(get().messages.length, knownTotal)
              : get().messages.length;
          const reason = logTailUnavailableReason(
            shownCount,
            knownTotal,
            MessageStorage.sessionLogCachePartial(sessionId),
          );
          set({
            isLoadingMore: false,
            loadMoreReadUnavailable: true,
            loadMoreUnavailableReason: reason,
            historyWindowTruncated: true,
            historyReadSource: "log-tail",
          });
          reportActionFailure(
            "store.loadMoreMessages",
            new Error(
              `会话 ${sessionId} 的分页索引为空/落后（索引 ${page.total} 条，已知 ${knownTotal ?? "?"} 条）`,
            ),
            reason,
          );
          return;
        }
        // 读可用且确实翻到开头了 → 才允许收掉入口
        set({
          isLoadingMore: false,
          hasMoreMessages: false,
          loadMoreReadUnavailable: false,
          loadMoreUnavailableReason: null,
          historyReadSource: "page",
          historyTotal: page.total,
        });
        return;
      }
      const merged = mergeIntoWindow(page.items, get().messages);
      const { messages, evicted } = capMessageWindow(merged);
      /**
       * 索引落后于已知日志总数时，不能因为这一页的 `has_more=false` 就把入口收掉：
       * 更早的行可能还在日志里，只是索引还没追上。标记"窗口不完整"并保留翻页入口，
       * 下一次空页会走上面的"索引不可用"分支给出解释与重试。
       */
      const nextTotal = indexBehind && knownTotal !== null ? knownTotal : page.total;
      set({
        messages,
        hasMoreMessages:
          page.hasMore || (indexBehind && nextTotal > messages.length),
        isLoadingMore: false,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: indexBehind ? "log-tail" : "page",
        historyTotal: nextTotal,
        historyWindowAnchor: anchorOf(messages),
        historyLoadCursor: anchorOf(page.items) ?? cursor,
        /**
         * 窗口超上限 ⇒ 丢最旧的行。`hasMoreMessages` 只来自引擎（"那边还有没有"），
         * 裁剪**不**改写它；`historyWindowTruncated` 负责如实说"窗口不完整"，
         * 界面不许拿 `messages.length` 当历史总数。
         * 恰好达到上限但引擎仍 has_more 时也算不完整（否则 200 条会被误报成全部）。
         */
        historyWindowTruncated:
          get().historyWindowTruncated ||
          evicted > 0 ||
          indexBehind ||
          (messages.length >= MESSAGE_WINDOW_LIMIT && page.hasMore),
      });
    } catch (e) {
      if (get().loadedSessionId !== sessionId || generation !== loadMoreGeneration || windowOwner !== windowGeneration) {
        if (generation === loadMoreGeneration) set({ isLoadingMore: false });
        return;
      }
      /**
       * 抛错同样是"读不到"，不是"没有更多"：保持 `hasMoreMessages` 原值
       * （让重试入口还在），并把失败上报到可见通道。
       */
      const reason = "更早的消息没有读出来（这不代表没有历史）；可重试或重建索引";
      set({
        isLoadingMore: false,
        loadMoreReadUnavailable: true,
        loadMoreUnavailableReason: reason,
      });
      reportActionFailure("store.loadMoreMessages", e, reason);
    }
  },

  jumpToTurn: async (sessionId, target) => {
    if (get().loadedSessionId !== sessionId) return false;
    const generation = ++windowGeneration;
    /** 目标已在窗口里：不重载（避免闪屏/丢滚动位置），只让调用方去滚 */
    if (get().messages.some((m) => m.id === target.id)) {
      set({ jumpUnavailableReason: null });
      return true;
    }
    try {
      const page = await MessageStorage.listMessagesPageAfter(sessionId, {
        after: target,
        limit: JUMP_WINDOW,
        inclusive: true,
      });
      if (get().loadedSessionId !== sessionId || generation !== windowGeneration) return false;
      if (!page.items.some((m) => m.id === target.id)) {
        /**
         * 目标行不在结果里：被压缩隐藏/删除了，或大纲比库旧。
         * **不**静默落到附近（那会让用户以为跳对了），如实说出来。
         */
        set({ jumpUnavailableReason: "这一轮已不在当前历史里（可能被压缩或删除）；可在「完整历史」里查看" });
        return false;
      }
      /**
       * 替换窗口（不是合并）：合并会把尾部窗口与目标段拼成一份不连续的列表，
       * 虚拟列表/轨道都会把中间的空洞当成"相邻"。
       * 在途（流式/等待）的行例外：它们属于正在进行的回合，替换掉会让用户看不到回复。
       */
      const live = get().messages.filter((m) => m.status === "streaming" || m.status === "pending");
      const merged = live.length > 0 ? mergeIntoWindow(page.items, live) : page.items;
      const { messages } = capMessageWindow(merged, "newest");
      set({
        messages,
        windowAt: page.hasMoreNewer ? "history" : "latest",
        jumpUnavailableReason: null,
        // 目标之前仍有更早的历史（目标不是第一行时由引擎证明；这里按"目标不是会话首轮"保守给 true）
        hasMoreMessages: true,
        isLoadingMore: false,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: "page",
        historyWindowAnchor: anchorOf(messages),
        historyLoadCursor: anchorOf(messages),
        historyWindowTruncated: true,
      });
      return true;
    } catch (e) {
      if (get().loadedSessionId !== sessionId || generation !== windowGeneration) return false;
      const reason = "这一轮的历史这次没有读出来（这不代表它不存在）；可重试或在「完整历史」里查看";
      set({ jumpUnavailableReason: reason });
      reportActionFailure("store.jumpToTurn", e, reason);
      return false;
    }
  },

  returnToLatest: async (sessionId) => {
    if (get().loadedSessionId !== sessionId) return;
    const generation = ++windowGeneration;
    try {
      const page = await MessageStorage.listMessagesPage(sessionId, { limit: INITIAL_MESSAGE_WINDOW });
      if (get().loadedSessionId !== sessionId || generation !== windowGeneration) return;
      const live = get().messages.filter((m) => m.status === "streaming" || m.status === "pending");
      const merged = live.length > 0 ? mergeIntoWindow(page.items, live) : page.items;
      const { messages } = capMessageWindow(merged);
      set({
        messages,
        windowAt: "latest",
        jumpUnavailableReason: null,
        hasMoreMessages: page.hasMore,
        isLoadingMore: false,
        loadMoreReadUnavailable: false,
        loadMoreUnavailableReason: null,
        historyReadSource: "page",
        historyTotal: page.total,
        historyWindowAnchor: anchorOf(messages),
        historyLoadCursor: anchorOf(page.items),
        // 跳转过的窗口已经不完整；回到最新后仍只是尾部一页 ⇒ 维持"窗口不是全部"的如实标记
        historyWindowTruncated: get().historyWindowTruncated || page.hasMore,
      });
    } catch (e) {
      if (get().loadedSessionId !== sessionId || generation !== windowGeneration) return;
      const reason = "最新消息这次没有读出来；可再点一次「回到最新」";
      set({ jumpUnavailableReason: reason });
      reportActionFailure("store.returnToLatest", e, reason);
    }
  },

  loadTurnOutline: async (sessionId) => {
    if (get().loadedSessionId !== sessionId) return;
    const generation = ++outlineGeneration;
    set({ turnOutlineStatus: "loading", turnOutlineReason: null });
    try {
      const entries = await listTurnOutline(sessionId);
      if (get().loadedSessionId !== sessionId || generation !== outlineGeneration) return;
      set({ turnOutline: entries, turnOutlineStatus: "ready", turnOutlineReason: null });
    } catch (e) {
      if (get().loadedSessionId !== sessionId || generation !== outlineGeneration) return;
      /**
       * 大纲失败**只标状态**：轨道退回「只画已加载窗口」。不上报成失败横幅 ——
       * 用户在这里没有可采取的动作（对齐 1.18.24 的"不可操作错误只进日志"）。
       */
      console.warn("[Store] 轮次大纲读取失败，导航轨道退回只显示已加载窗口:", e);
      set({
        turnOutlineStatus: "unavailable",
        turnOutlineReason: e instanceof Error ? e.message : String(e),
      });
    }
  },

  saveMessages: (sessionId, explicit) => {
    // Defense-in-depth: skip auto-save while compaction is mutating the DB.
    // The agentic-loop sets this flag during its synchronous DB commit block
    // to prevent UI auto-save from interleaving db.run calls that corrupt
    // sql.js state ("bad parameter or other API misuse").
    if (isCompactionInProgress(sessionId)) {
      /**
       * ★ 全量审计（2026-10）：这里是**同步窗口**，所以"跳过"不会真的丢东西。
       *
       * 压缩标志只在**全同步**的原子提交块里为 true（`agentic-loop` 的 DB COMMIT 段与面板的
       * 手动压缩段里都没有 await）⇒ 事件循环不可能把"用户发消息"这类回调排进这个窗口
       * ⇒ 这条分支在正常事件序列下不可达。
       *
       * 之所以不再"排队补写"（上一版我加过）：那套队列在生产里不可达，而一旦被触发就会
       * 丢 explicit 消息数组、并在 5 秒后放弃 —— 看着安全、实际会咬人。现在改成**如实上报**，
       * 既不写库（sql.js/WASM 安全），也不假装"已排队不丢"。
       */
      reportPersistFailure(
        "store.saveMessagesDuringCompaction",
        new Error("压缩窗口内收到写入请求"),
        `压缩进行中：这次消息保存被跳过（会话 ${sessionId}）—— 压缩是同步窗口，正常不会发生；若反复出现请反馈`,
      );
      console.warn("[Store] saveMessages 在压缩窗口内被跳过（已上报）");
      return;
    }
    /**
     * 第 90 波（用户现场）：`saveMessages` 原来把失败只打成一行 `[Store] saveMessages failed:`
     * 就结束 —— 而数据库已经崩了（`RuntimeError: memory access out of bounds`）时，
     * 这段代码会被 AutoSave / 每轮循环反复调用，每次都在已崩的 WASM 堆上再撞一次：
     * 日志刷屏 + 不知道"消息到底存没存下来"。
     * 现在：致命状态直接跳过并**走统一失败上报**（界面能看见），普通失败也如实上报。
     */
    if (storageUnavailable()) {
      if (!warnedSaveMessagesFatal) {
        warnedSaveMessagesFatal = true;
        /**
         * ★ P2-1：这次保存**没有落地、也不会重试**（本进程内后续 saveMessages 直接返回）。
         * 旧文案「本进程没有可用存储（端口未注册）」会被 quiet-log 归成可重试的
         * `STORAGE_UNAVAILABLE` 并静默 —— 只能靠 App 的全局横幅兜底，而那条横幅
         * 既可能不在、也可能早已被用户关掉。写丢失必须由**这条**上报自己说清楚。
         */
        reportPersistFailure(
          "store.saveMessages",
          writeLostError("本进程没有可用存储（端口未注册；本次消息未保存且不会重试）"),
          "本次运行内不再尝试写入（请重启应用，界面已尝试抢救当前会话）",
        );
      }
      return;
    }
    /**
     * ===== P0-1：**选哪一份消息来写**（跨会话污染的入口就是这一步） =====
     *
     * - 给了 `explicit`：以它为准，不碰 `get().messages`。
     *   这是**后台会话唯一正确的落库入口** —— `runAgenticLoop` 正在跑的会话用户已经切走时，
     *   `get().messages` 属于**别的**会话，写它就是把别的会话的消息写进 `sessionId`。
     * - 没给：写 `get().messages`，但**先校验归属**（见下）。
     */
    let msgs: Message[];
    if (explicit) {
      msgs = explicit;
    } else {
      /**
       * 归属校验：`loadedSessionId` 是"当前这份 `messages` 属于谁"的**事实**。
       *
       * 不一致时**拒绝**，并且是"拒绝 + 如实上报"两条一起 ——
       * 静默拒绝会让"消息没保存"这件事完全不可见（用户切回来发现这轮对话没了，
       * 日志里一片安静），照写则正是那个 P0 缺陷本身（把 A 的消息追加进 B 的权威日志，
       * 读路径还会把它显示出来）。
       *
       * `loadedSessionId === null` 时**不拒绝**：那表示"当前加载的列表未知"
       * （尚未 loadMessages / 已被 clearMessages 清空）。既有调用点里
       * `saveMessages(x)` 的语义就是"当前列表"，此时无从判定串号，按原语义照写；
       * 真正会出事的形态（已加载 A 却写 B）一定会命中上面的不等分支。
       */
      const loaded = get().loadedSessionId;
      if (loaded !== null && loaded !== sessionId) {
        reportPersistFailure(
          "store.saveMessages",
          new Error(
            `消息列表归属不一致：当前加载的是会话 ${loaded} 的消息，却被要求写入会话 ${sessionId}`,
          ),
          `已拒绝把会话 ${loaded} 的消息写进会话 ${sessionId}（跨会话写入已拦截，消息未保存）；后台会话请传 explicit 消息列表`,
        );
        return;
      }
      msgs = get().messages;
    }
    try {
      /**
       * ★ 第 45 波：**这一批落库的账** ✓（只记不判 ✓，见 `core/storage/persist-stats.ts` 的长注释 ✓）。
       * 位置：**包住整个写循环** ✓ —— 包括 `createMessage` 那次落库 ✓
       * （"写了 ≠ 执行了"：账要记在**真正做事的那一段**上 ✓，交接 §6 第 1 条 ✓）。
       */
      const __saveT0 = performance.now();
      /**
       * 第 91 波：**只写变化过的消息**（见 messageFingerprint 的说明）。
       * `skipped` 数量进诊断日志 —— 长会话下它应该是绝大多数。
       */
      let seen = persistedFingerprints.get(sessionId);
      if (!seen) {
        seen = new Map<string, string>();
        persistedFingerprints.set(sessionId, seen);
      }
      let written = 0;
      let skipped = 0;
      for (const msg of msgs) {
        const fp = messageFingerprint(msg);
        if (seen.get(msg.id) === fp) {
          skipped++;
          continue;
        }
        /*
         * `createMessage` 内部自己去重：新消息 INSERT，已有消息只 UPDATE。
         *
         * 第 45 轮修正：**事件的去重与"新/旧"无关** —— 事件写入在
         * `MessageStorage.appendMessageTextEvent` 里按"会话+类型+消息 id + 正文指纹"判重
         * （流式中间态一律不写）。所以这条注释不再声称"已有消息不会产生事件"：
         * 正文被改写时**会**补一条（投影对同一 messageId 后写者胜）。
         */
        MessageStorage.createMessage(msg, sessionId);
        seen.set(msg.id, fp);
        written++;
      }
      noteSaveBatch(written, performance.now() - __saveT0);
      if (skipped > 0) {
        console.debug(`[Store] saveMessages: 写入 ${written} 条，跳过未变化 ${skipped} 条（会话 ${sessionId}）`);
      }
    } catch (e) {
      // 第 18 轮：`noteDatabaseError` 的"是否致命"分类随旧引擎删除；
      // 一次性提示 / 限流的职责由上面的 storageUnavailable() 守卫承担。
      console.error("[Store] saveMessages failed:", e);
      reportPersistFailure("store.saveMessages", e, "消息未能保存");
    }
  },

  removeGeneratedFiles: (messageId, files) => {
    set((s) => ({
      messages: s.messages.map((m) =>
        m.id === messageId
          ? { ...m, generatedFiles: (m.generatedFiles || []).filter((f) => !files.includes(f)) }
          : m
      ),
    }));
  },

  setStepProgress: (progress) => set({ stepProgress: progress }),
  setAgentActivities: (activities) => set({ agentActivities: activities }),
  addAgentActivity: (activity) => set((s) => ({ agentActivities: [...s.agentActivities, activity] })),
  updateAgentActivity: (id, update) => set((s) => ({ agentActivities: s.agentActivities.map((a) => a.id === id ? { ...a, ...update } : a) })),
  clearAgentActivities: () => set({ agentActivities: [], streamStartTime: null }),
  setStreamStartTime: (time) => set({ streamStartTime: time }),
  setLLMStatus: (status) => set({ llmStatus: status }),
  setDisplayMode: (mode) => set({ displayMode: mode }),
  addGuidanceMessage: (msg) => set((s) => ({ guidanceMessages: [...s.guidanceMessages, msg] })),
  markGuidanceConsumed: (id) => set((s) => ({
    guidanceMessages: s.guidanceMessages.map((g) => g.id === id ? { ...g, consumed: true } : g),
  })),
  removeGuidanceMessage: (id) => set((s) => ({
    guidanceMessages: s.guidanceMessages.filter((g) => g.id !== id),
  })),
  clearGuidanceMessages: () => set({ guidanceMessages: [] }),

  /**
   * 加一条失败提示（第 47 轮补）。
   *
   * 去重规则：**同一 `area` 只保留一条**，重复失败只累加 `count`（磁盘满时不要刷屏）。
   * 文案在调用方拼好（它才知道 `kind` 该怎么说），这里只负责"同区域合并 + 更新时间"。
   */
  addPersistAlert: (alert) => set((s) => {
    const existing = s.persistAlerts.find((a) => a.area === alert.area);
    if (existing) {
      return {
        persistAlerts: s.persistAlerts.map((a) =>
          a.area === alert.area
            ? { ...a, message: alert.message, detail: alert.detail ?? a.detail, kind: alert.kind, count: a.count + 1, timestamp: Date.now() }
            : a,
        ),
      };
    }
    return {
      persistAlerts: [
        ...s.persistAlerts,
        {
          id: `alert-${alert.area}-${Date.now()}`,
          area: alert.area,
          kind: alert.kind,
          message: alert.message,
          detail: alert.detail,
          timestamp: alert.timestamp ?? Date.now(),
          count: 1,
        },
      ],
    };
  }),
  /** 关掉一条失败提示（用户已经看到了） */
  dismissPersistAlert: (id) => set((s) => ({ persistAlerts: s.persistAlerts.filter((a) => a.id !== id) })),

  /**
   * **撤回**某个区域的全部提示（第 189 波：MEM-LOAD-QUIET-2）。
   *
   * 与 `dismissPersistAlert`（用户自己关掉）区分开：这一条是**系统自恢复**的结果 ——
   * 例如启动期 `memory.load` 报了"存储端口还没就绪"，随后自动重载成功，
   * 那条横幅就变成了陈旧且不可操作的假象。上传侧（`persist-failure.withdrawFailure`）
   * 发 `codem:persist-failed-withdrawn`，App 收到后调这里把它摘掉。
   */
  withdrawPersistAlert: (area) => set((s) => ({ persistAlerts: s.persistAlerts.filter((a) => a.area !== area) })),

  setFeedback: (messageId, feedback, sessionId) => {
    /*
     * 第 44 轮：**收敛成单一写者**。
     *
     * 原来这里同时发两条写：
     * ① `MessageStorage.saveFeedback`（`feedback.set`，**5 列**，实现是"先 DELETE 再 INSERT"）；
     * ② `putMessageFeedback`（域写，**9 列**）。
     *
     * 三条实测后果（真 CLI 取证）：
     * - ①会**抹掉** ②写的 `note / version / created_at / updated_at`（5 列 INSERT 不覆盖这四列 → NULL）；
     * - ②的返回值被 `catch { /* non-critical *\/ }` 吞掉 —— 失败对调用方完全不可见；
     * - 取消反馈时传 `"neutral"`，而表上有 `CHECK (feedback IN ('like','dislike'))` →
     *   真 CLI 实测 `参数 feedback 不合法：只允许 like / dislike（或 null 取消），收到 neutral`，
     *   也就是说"点取消反馈"从来没成功过（界面上的图标只是先被内存状态点亮了）。
     *
     * 现在只留**域写**这一条（9 列是 5 列的超集），并且：
     * - `neutral` 由 `putMessageFeedback` 归一成**删除那一行**（取消反馈的正确语义）；
     * - `ifVersion` 不传 = **不校验版本**（`feedback.ts` 的 `checkVersion` 已按此实现）；
     * - 失败**如实上报**，不再吞。
     *
     * 第 72 轮审计：上面说的 ① 那条路径（连同 `message.ts` 里的写穿缓存）已经
     * **整体删除**，不再是"这里不发它"而是"它不存在了" —— 所以现在不可能有人
     * 再从别处把它请回来（守门用例见 `src/test/feedback-single-write-path.test.ts`）。
     */
    if (sessionId) {
      try {
        const res = putMessageFeedback(
          sessionId,
          messageId,
          feedback === "like" ? "like" : feedback === "dislike" ? "dislike" : "neutral",
        );
        if (!res.ok) {
          reportPersistFailure(
            "store.setFeedback",
            new Error(res.error || "写未被接受"),
            "消息反馈未保存（重启后会丢失）",
          );
        }
      } catch (e) {
        reportPersistFailure("store.setFeedback", e, "消息反馈未保存（重启后会丢失）");
      }
    }
    // Update in-memory state
    set((s) => {
      const newFeedback = { ...s.feedback };
      if (feedback === null) {
        delete newFeedback[messageId];
      } else {
        newFeedback[messageId] = feedback;
      }
      return { feedback: newFeedback };
    });
  },

  loadFeedback: (messageId) => {
    try {
      const fb = MessageStorage.loadFeedback(messageId);
      if (fb) {
        set((s) => ({ feedback: { ...s.feedback, [messageId]: fb } }));
      }
    } catch (e) {
      console.warn("[loadFeedback] Failed:", e);
    }
  },

  /**
   * 给**已加载的消息**补上附件（第 72 轮审计新增）。
   *
   * ## 为什么需要它
   *
   * 附件来自 `attachments` 域的镜像（`withMirrorAttachments` → `domainReadMany("attachments")`），
   * 而镜像没就绪时那个读返回 `undefined` ⇒ `withMirrorAttachments` 原样返回 ⇒ 消息**看起来没有附件**。
   * 消息列表偏偏是"读一次就摆在那儿"的（翻页/切会话才重读），于是"有附件却看不见"会一直持续 ——
   * 与 `message_feedback`（历史赞/踩显示成未评价）是**同一个成因**。
   *
   * 所以补一个"就绪后重读"的收口动作：把已加载的每条消息按 id 重新取一次（`getMessage` 会带上
   * 镜像附件），**只在真的多出附件时才更新**（避免无意义的整表替换与重渲染）。
   *
   * @returns 本次补了几条消息的附件（供日志/用例断言）
   */
  refreshMessageAttachments: () => {
    let patched = 0;
    set((s) => {
      let changed = false;
      const messages = s.messages.map((m) => {
        const already = m.attachments?.length ?? 0;
        let fresh: typeof m | null = null;
        try {
          fresh = MessageStorage.getMessage(m.id) as typeof m | null;
        } catch {
          fresh = null;
        }
        const gained = fresh?.attachments?.length ?? 0;
        if (fresh && gained > already) {
          changed = true;
          patched++;
          return { ...m, attachments: fresh.attachments };
        }
        return m;
      });
      return changed ? { messages } : s;
    });
    return patched;
  },

  removeMessagesAfter: (messageId, includeSelf) => {
    set((s) => {
      const idx = s.messages.findIndex((m) => m.id === messageId);
      if (idx === -1) return s;
      const keepCount = includeSelf ? idx : idx + 1;
      // P0 fix: also clean up feedback entries for removed messages
      const removedMessages = s.messages.slice(keepCount);
      if (removedMessages.length === 0) {
        return { messages: s.messages.slice(0, keepCount) };
      }
      const newFeedback = { ...s.feedback };
      for (const msg of removedMessages) {
        delete newFeedback[msg.id];
      }
      return { messages: s.messages.slice(0, keepCount), feedback: newFeedback };
    });
  },

  setScrollPosition: (pos) => set((s) => {
    // When user scrolls to bottom, clear unread flag
    if (pos === "bottom" || pos === "near-bottom") {
      return { scrollPosition: pos, hasUnreadMessages: false };
    }
    return { scrollPosition: pos };
  }),

  setHasUnreadMessages: (v) => set({ hasUnreadMessages: v }),
}));
