/**
 * 模型上下文的**有界窗口**：从最新一条往回分页读，按字符预算停。
 *
 * ## 为什么需要它（本次修复的根因）
 *
 * `buildMessages` 原来是 `MessageStorage.listMessages(sessionId)` —— 一次把**整份会话**
 * 读进渲染进程（内存镜像 merge + 全量排序 + map）。几十万条消息的会话上，
 * 这一步既 OOM 又慢，最终表现成「会话太大，上下文不可用/被截断」。
 *
 * 现在改为：
 * 1. 只走 `MessageStorage.listMessagesPage`（引擎 keyset 分页，`messages.page` 命令，
 *    **不经过 RustMessageMirror**，也不依赖镜像「loaded/truncated」状态）；
 * 2. 从**最新**一页往回翻，累计到字符预算就停 —— 不是「会话超过 N 条就报太大」；
 * 3. 窗口按**消息条数 + 每条固定开销**计费，避免「50 万条空消息」把预算绕过去；
 * 4. 返回的数组因此有界（默认 ~4M 字符），下游 `convert / select / work-set`
 *    的内存与耗时也就有界。
 *
 * ## 预算口径（为什么是字符而不是 token）
 *
 * `contextWindow` 是 token；这里故意用**更保守的字符预算**：
 * - 选择器的 token 预算（窗口 × 0.9）仍然在 `buildMessages` 里生效，本窗口只负责
 *   「把原始历史裁到可处理的大小」；
 * - 4M 字符 ≈ 1M 英文 token / 1–4M 中文 token，比当前任何模型窗口都大
 *   （128k–1M token）⇒ **不会先把模型本来能看的内容截掉**；
 * - 字符数可直接从消息对象算出，不需要分词器，也不会因为「估算 token 的函数变了」
 *   而悄悄改变窗口大小。
 *
 * ## 边界语义
 *
 * - **最近的回合/tool 对完整**：窗口是**后缀**，最近的消息一条不少；
 * - **最旧的一端**可能落在一条 tool 结果上（它的 assistant 声明在更旧一页）——
 *   这种孤儿会从窗口头部剔掉，避免上游 `enforceToolPairing` 每次都要剥一遍；
 * - **压缩 marker**：如果窗口里出现 marker，它在裁剪时会被单独保住（摘要很小），
 *   否则长会话滑动窗口会把唯一的自动摘要挤出去；
 * - marker **比整个窗口还旧**时无法保住（那意味着摘要之后又积累了超过预算的可见内容）。
 *   这是本次修复已知且有意的行为变化：那部分旧消息不再进入请求。
 */
import { isCompactionMarker, messageCharSize } from "./compaction-budget";
import { applyContextCutoff, type ContextEpochMessageLike } from "../context/context-view";

/**
 * 默认字符预算。
 *
 * 取 4M：约等于 1M 英文 token / 1M+ 中文 token，覆盖 128k–1M token 的模型窗口，
 * 同时把最坏情况下的窗口驻留限制在几 MB 量级（旧实现是整份会话，可能几百 MB）。
 */
export const CONTEXT_WINDOW_CHAR_BUDGET = 4_000_000;

/** 默认页大小（引擎 `messages.page` 的契约上限是 500）。 */
export const CONTEXT_WINDOW_PAGE_SIZE = 64;

/**
 * 每条消息的固定预算开销（字符）。
 *
 * 没有它时，「50 万条空消息」的字符数接近 0 ⇒ 预算永远不到，会把整份会话都读回来，
 * 正是要消灭的 OOM 形态。64 字符 ≈ 一条消息对象本身（id/role/timestamp/字段）的量级，
 * 只影响**预算记账**，不会裁剪正文。
 */
export const CONTEXT_WINDOW_MESSAGE_OVERHEAD_CHARS = 64;

/** 分页读的一页（与 `MessageStorage.listMessagesPage` 的结构兼容） */
export interface ContextWindowPage {
  items: any[];
  hasMore: boolean;
  /** 当前过滤条件下的**整个会话**行数（不是本页行数）；缺省时窗口未知总数 */
  total?: number;
}

/** 分页读的参数（与 `MessageStorage.listMessagesPage` 的选项兼容） */
export interface ContextWindowPageOptions {
  limit: number;
  includeToolCalls?: boolean;
  beforeTimestamp?: number;
  beforeId?: string;
}

/** 页读取器：生产传 `MessageStorage.listMessagesPage`，判据可传假实现 */
export type ContextWindowPageReader = (
  sessionId: string,
  opts: ContextWindowPageOptions,
) => Promise<ContextWindowPage>;

export interface ContextWindowOptions {
  /** 字符预算（默认 `CONTEXT_WINDOW_CHAR_BUDGET`） */
  charBudget?: number;
  /** 页大小（默认 `CONTEXT_WINDOW_PAGE_SIZE`） */
  pageSize?: number;
  /**
   * 已经读到的**最新一页**（`buildMessages` 的缓存探针会先读一页）。
   * 传进来可以省掉一次重复的 IPC；它必须是会话的最后一页。
   */
  firstPage?: ContextWindowPage;
}

export interface ContextWindowResult {
  /** 有界窗口（时间升序；最近的回合在末尾） */
  messages: any[];
  /** 窗口内正文实际字符数（不含固定开销） */
  chars: number;
  /** 本次使用的字符预算 */
  budgetChars: number;
  /** 读了几页（诊断/判据用） */
  pagesRead: number;
  /** `true` = 窗口之外还有更旧的消息（本次没有读/没有保留它们） */
  truncated: boolean;
  /** 可见消息总数（引擎 `total`；未知时 null） */
  totalVisible: number | null;
}

export interface TrimContextWindowResult {
  messages: any[];
  chars: number;
  /** 被预算裁掉的消息条数（不含重新保住的 marker） */
  dropped: number;
  truncated: boolean;
}

function normalizeBudget(value: number | undefined): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return CONTEXT_WINDOW_CHAR_BUDGET;
  return n;
}

function normalizePageSize(value: number | undefined): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return CONTEXT_WINDOW_PAGE_SIZE;
  return Math.min(500, n);
}

/** 一条消息的正文实际字符数（与压缩预算同一把尺子） */
export function contextWindowMessageChars(message: any): number {
  return messageCharSize(message);
}

/** 预算记账：正文 + 固定开销（见 `CONTEXT_WINDOW_MESSAGE_OVERHEAD_CHARS`） */
function accountedMessageChars(message: any): number {
  return contextWindowMessageChars(message) + CONTEXT_WINDOW_MESSAGE_OVERHEAD_CHARS;
}

/**
 * 把一段**时间升序**的消息裁成「尾部 + 预算内」，并做两件边界处理：
 *
 * 1. 头部孤儿 `role: "tool"` 剔掉（窗口是从中间切开历史的，孤儿结果没有声明）；
 * 2. 被裁掉的头部里若有压缩 marker，把它单独放回最前面（摘要通常只有几千字符）。
 *
 * 纯函数：不改入参、不打日志。`buildMessages` 的页尾增量也复用它。
 */
export function trimContextWindow(
  messages: any[],
  charBudget: number = CONTEXT_WINDOW_CHAR_BUDGET,
): TrimContextWindowResult {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: [], chars: 0, dropped: 0, truncated: false };
  }
  const budget = normalizeBudget(charBudget);
  const sizes = messages.map(accountedMessageChars);
  let start = messages.length;
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const size = sizes[i]!;
    if (used + size <= budget) {
      used += size;
      start = i;
    } else {
      /* 更旧的消息只会更大/更不值 —— 只要尾部这一段 */
      break;
    }
  }
  if (start >= messages.length) {
    /* 最新一条本身超预算：也要留下（否则模型连当前回合都看不到） */
    start = messages.length - 1;
    used = sizes[start]!;
  }
  /* 头部孤儿 tool 结果（窗口切在 assistant 声明之前） */
  while (start < messages.length && messages[start]?.role === "tool") {
    used -= sizes[start]!;
    start += 1;
  }
  if (start >= messages.length) {
    /* 极端：最后一条也是孤儿 tool —— 宁可为空交给上游配对，也不返回一个悬空结果 */
    start = messages.length - 1;
    used = sizes[start]!;
  }

  const droppedPrefix = messages.slice(0, start);
  let preservedMarker: any = null;
  for (let i = droppedPrefix.length - 1; i >= 0; i--) {
    if (isCompactionMarker(droppedPrefix[i])) {
      preservedMarker = droppedPrefix[i];
      break;
    }
  }

  let kept = messages.slice(start);
  let chars = kept.reduce((sum, m) => sum + contextWindowMessageChars(m), 0);
  if (preservedMarker) {
    const markerCost = accountedMessageChars(preservedMarker);
    /* marker 正文可能有界（压缩摘要 ≤6k）；异常巨大的「marker」不塞回来 */
    const markerLimit = Math.min(20_000, Math.max(512, Math.floor(budget * 0.05)));
    if (markerCost <= markerLimit) {
      kept = [preservedMarker, ...kept];
      used += markerCost;
      chars += contextWindowMessageChars(preservedMarker);
    }
  }
  return {
    messages: kept,
    chars,
    dropped: Math.max(0, start),
    truncated: start > 0,
  };
}

/**
 * 从**最新**一页往回读，直到字符预算用完或没有更旧的消息。
 *
 * 方向是「newest → older」，返回顺序是「oldest → newest」（与存储读法一致）。
 * 每一页都带着上一页最旧那条的 `(timestamp, id)` 游标；引擎契约见
 * `codem-db/src/repo.rs::messages_page`（keyset，不用 offset）。
 */
export async function readContextWindow(
  sessionId: string,
  readPage: ContextWindowPageReader,
  opts: ContextWindowOptions = {},
): Promise<ContextWindowResult> {
  const budget = normalizeBudget(opts.charBudget);
  const pageSize = normalizePageSize(opts.pageSize);
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return {
      messages: [],
      chars: 0,
      budgetChars: budget,
      pagesRead: 0,
      truncated: false,
      totalVisible: null,
    };
  }

  const pages: any[][] = [];
  let accounted = 0;
  let pagesRead = 0;
  let hasOlder = false;
  let totalVisible: number | null = null;
  let cursor: { beforeTimestamp: number; beforeId: string } | null = null;
  /** 引擎忽略游标时（返回同一页）的防护：不做无界循环 */
  let previousOldestId = "";

  let pending: ContextWindowPage | undefined = opts.firstPage;
  while (true) {
    const page =
      pending ??
      (await readPage(sessionId, {
        limit: pageSize,
        includeToolCalls: true,
        ...(cursor
          ? { beforeTimestamp: cursor.beforeTimestamp, beforeId: cursor.beforeId }
          : {}),
      }));
    pending = undefined;
    pagesRead += 1;

    if (typeof page?.total === "number" && Number.isFinite(page.total)) {
      totalVisible = Math.max(0, Math.floor(page.total));
    }
    const items = Array.isArray(page?.items) ? page.items : [];
    if (items.length === 0) {
      /* 空页不能冒充"没有更旧"：按引擎的 hasMore 如实标记（读不到 ≠ 到头） */
      hasOlder = page?.hasMore === true;
      break;
    }
    const oldest = items[0];
    const oldestId = typeof oldest?.id === "string" ? oldest.id : "";
    if (oldestId && oldestId === previousOldestId) {
      /* 游标没有前进：宁可少读一页，也不在这里死循环 */
      hasOlder = page.hasMore === true;
      break;
    }
    previousOldestId = oldestId;
    pages.push(items);
    for (const message of items) accounted += accountedMessageChars(message);

    if (page.hasMore !== true) {
      hasOlder = false;
      break;
    }
    const oldestTimestamp = Number(oldest?.timestamp);
    if (!oldestId || !Number.isFinite(oldestTimestamp)) {
      /* 游标不可用：保留已读部分，并如实标记「更旧的消息没读到」 */
      hasOlder = true;
      break;
    }
    cursor = { beforeTimestamp: oldestTimestamp, beforeId: oldestId };
    hasOlder = true;
    if (accounted >= budget) break;
  }

  const flat: any[] = pages.reverse().flat();
  /**
   * 与 `listMessages` 的模型视图对齐：最新 epoch 的 cutoff 之后 + marker。
   * 纯函数、无 IO；没有 epoch 时原样返回（逐引用不变）。
   */
  let projected: any[] = flat;
  try {
    projected = applyContextCutoff(flat as ContextEpochMessageLike[]).messages as any[];
  } catch {
    /* 投影异常按原样继续（fail-open 由 context-view 负责；这里只防御坏数据） */
    projected = flat;
  }
  const trimmed = trimContextWindow(projected, budget);
  return {
    messages: trimmed.messages,
    chars: trimmed.chars,
    budgetChars: budget,
    pagesRead,
    truncated: hasOlder || trimmed.truncated,
    totalVisible,
  };
}
