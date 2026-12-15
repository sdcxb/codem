/**
 * **完整会话轮次大纲**（`messages.turn_outline`）—— 右侧导航轨道的数据源。
 *
 * ## 为什么需要它（缺陷形态）
 *
 * 主对话只保留 `MESSAGE_WINDOW_LIMIT`（200）条窗口，`ScrollbarMarkers` 的刻度只从
 * 这份窗口里取 user 消息。于是比窗口更早的历史在轨道上**根本不存在**，要等用户一路
 * 「加载更多」才出现 —— 长会话的导航在打开时就不完整。
 *
 * 对照 DSH：宿主给一份完整 `turnOutline` 投影（每个 turn 一个刻度，含未加载的），
 * 轨道把「已加载窗口」与「大纲」按 turn 合并；装配里没有该投影时轨道才退化成只画窗口。
 *
 * ## 本模块的边界
 *
 * - **只读**、只取 `id / timestamp / prompt` 三列（正文只取前缀，引擎侧 `substr` 截断）；
 * - **分页**：沿 `(timestamp,id)` 游标从新往旧翻，页上限 500；
 * - **不剔除机器注入**的分页层：引擎忠实返回 `role='user'`，剔除由调用方用
 *   `isMachineInjectedMessage()` 做（判定只有一份，见 `session.ts` 那张前缀表）；
 * - **失败不许冒充空**：`TurnOutlineError` 把 no-port / unsupported / contract / read
 *   分开，调用方据此决定"显示窗口内刻度"还是"标读不到"。
 */

import { getStoragePort } from "./port";
import { isMachineInjectedMessage } from "./session";
import { MAX_MESSAGE_PAGE_LIMIT } from "./message";

/** 悬停卡片里显示多少字（一行 13px ≈ 50 字；与 DSH 的 prompt 预览同量级） */
export const TURN_OUTLINE_PREVIEW_CHARS = 50;

/** 一条大纲条目（只有三列，够画刻度 + 悬停预览） */
export interface TurnOutlineEntry {
  /** 这一轮用户消息的 id（点击/跳转的目标） */
  id: string;
  timestamp: number;
  /** 折叠空白后的提问前缀（可能为空：机器注入的行、或空正文） */
  prompt: string;
}

/** 一页大纲 */
export interface TurnOutlinePage {
  /** 时间升序的一页（**已剔除机器注入**的行） */
  items: TurnOutlineEntry[];
  /** 更旧的方向是否还有 */
  hasMore: boolean;
  /**
   * 下一页的游标 = 引擎返回的**原始**最旧一行（剔除之前）。
   *
   * 必须与 `items` 分开：若本页最旧一行恰好是机器注入（被剔除），拿 `items[0]` 当游标
   * 会把那几行再读一遍；整页都被剔除时 `items` 为空，游标就丢了（翻页提前停止）。
   */
  next: { timestamp: number; id: string } | null;
}

export type TurnOutlineErrorCode =
  /** 端口未注册（没有数据源） */
  | "no-port"
  /** 端口在，但没有 `messages.turn_outline`（老引擎） */
  | "unsupported"
  /** 引擎返回的形状与契约不符 */
  | "contract"
  /** 这次读失败（IPC/引擎错误） */
  | "read";

/**
 * 可区分的大纲读取错误（与 `MessagePageError` 同一套思想：失败不许返回空数组冒充"没有"）。
 *
 * 为什么单独一个类而不是复用 `MessagePageError`：两者的调用方不同 —— 大纲读失败时
 * 轨道应当**继续用已加载窗口画点**并标记"大纲暂不可用"，而消息分页失败要让主对话
 * 进"读不到"三态。共用一个类会让 catch 分支必须再判断来源，容易写反。
 */
export class TurnOutlineError extends Error {
  readonly code: TurnOutlineErrorCode;
  readonly detail?: unknown;

  constructor(code: TurnOutlineErrorCode, message: string, detail?: unknown) {
    super(message);
    this.name = "TurnOutlineError";
    this.code = code;
    this.detail = detail;
  }

  static is(e: unknown): e is TurnOutlineError {
    return e instanceof TurnOutlineError;
  }
}

interface TurnOutlineWire {
  items?: unknown;
  has_more?: unknown;
  hasMore?: unknown;
  oldest_timestamp?: unknown;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * 把正文前缀折叠成一行预览。
 *
 * 两件事都在这里做（同一处，不许散落到 UI）：
 * 1. `\s+` → 单空格：正文里的换行/缩进会让卡片首行变成空白；
 * 2. 截到 `TURN_OUTLINE_PREVIEW_CHARS` 并补省略号：**按码点**截（`[...s]`），
 *    否则 emoji/中文代理对会被切成半个字符。
 */
/** 折叠空白后截到预览长度并补省略号（`TP-5` 的行为由 `listTurnOutlinePage` 的输出来守） */
function clampPrompt(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const chars = [...normalized];
  if (chars.length <= TURN_OUTLINE_PREVIEW_CHARS) return normalized;
  return `${chars.slice(0, TURN_OUTLINE_PREVIEW_CHARS).join("").trimEnd()}…`;
}

/** 引擎侧 `prompt` 已经截断过（`substr`），这里再归一化一次；形状不对就抛 */
function normalizeEntry(row: unknown): TurnOutlineEntry {
  if (row === null || typeof row !== "object") {
    throw new TurnOutlineError("contract", "messages.turn_outline 的 items 里出现了非对象行");
  }
  const o = row as Record<string, unknown>;
  if (typeof o.id !== "string" || o.id.length === 0) {
    throw new TurnOutlineError("contract", "messages.turn_outline 的行缺少 id");
  }
  const timestamp = numberOrNull(o.timestamp);
  if (timestamp === null) {
    throw new TurnOutlineError(
      "contract",
      `messages.turn_outline 的行 ${o.id} 缺少合法 timestamp`,
    );
  }
  const rawPrompt = typeof o.prompt === "string" ? o.prompt : "";
  return { id: o.id, timestamp, prompt: clampPrompt(rawPrompt) };
}

/**
 * 读一页大纲（从新往旧）。
 *
 * @param sessionId 会话 id
 * @param opts.limit 本页最多几条（1..=500，缺省 200 —— 与主对话窗口同量级，
 *   让"打开会话后第一页就能覆盖当前窗口"）
 * @param opts.before 上一页**最旧**那一行的游标（`timestamp` + `id`）
 */
export async function listTurnOutlinePage(
  sessionId: string,
  opts: { limit?: number; before?: { timestamp: number; id: string } } = {},
): Promise<TurnOutlinePage> {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new TurnOutlineError("contract", "listTurnOutlinePage 需要非空 sessionId");
  }
  const rawLimit = opts.limit === undefined ? 200 : Math.floor(Number(opts.limit));
  if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
    throw new TurnOutlineError("contract", `limit 必须是正整数（收到 ${String(opts.limit)}）`);
  }
  const limit = Math.min(rawLimit, MAX_MESSAGE_PAGE_LIMIT);

  let port: ReturnType<typeof getStoragePort>;
  try {
    port = getStoragePort();
  } catch (e) {
    throw new TurnOutlineError(
      "no-port",
      "存储端口尚未注册，轮次大纲无法读取（这不代表这个会话没有历史）",
      e,
    );
  }
  const data = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  if (typeof data.command !== "function") {
    throw new TurnOutlineError(
      "unsupported",
      "存储端口没有 data.command 能力：无法读取轮次大纲（请升级存储端口）",
    );
  }

  const params: Record<string, unknown> = {
    session_id: sessionId,
    limit,
    include_hidden: false,
  };
  if (opts.before) {
    params.before_timestamp = opts.before.timestamp;
    params.before_id = opts.before.id;
  }

  let wire: TurnOutlineWire;
  try {
    wire = await data.command<TurnOutlineWire>("messages.turn_outline", params);
  } catch (e) {
    if (TurnOutlineError.is(e)) throw e;
    const code = (e as { code?: unknown })?.code;
    const text = e instanceof Error ? e.message : String(e);
    if (
      code === "UNSUPPORTED" ||
      /unsupported|未知命令|不支持|未实现|unknown command/i.test(text)
    ) {
      throw new TurnOutlineError(
        "unsupported",
        `存储引擎不支持 messages.turn_outline（这是能力缺失，不代表这个会话没有历史）：${text}`,
        e,
      );
    }
    throw new TurnOutlineError("read", `轮次大纲读取失败：${text}`, e);
  }

  if (!wire || typeof wire !== "object") {
    throw new TurnOutlineError("contract", "messages.turn_outline 返回了空结果（期望结构化对象）");
  }
  if (!Array.isArray(wire.items)) {
    throw new TurnOutlineError("contract", "messages.turn_outline 返回缺少 items 数组");
  }
  if (wire.items.length > limit) {
    throw new TurnOutlineError(
      "contract",
      `messages.turn_outline 返回 ${wire.items.length} 行，超过请求上限 ${limit}`,
    );
  }
  const rawHasMore = wire.has_more ?? wire.hasMore;
  if (typeof rawHasMore !== "boolean") {
    throw new TurnOutlineError("contract", "messages.turn_outline 返回缺少布尔字段 has_more");
  }
  const raw = wire.items.map(normalizeEntry);
  const oldest = raw[0];
  return {
    items: raw.filter((e) => !isMachineInjectedMessage(e)),
    hasMore: rawHasMore,
    next: rawHasMore && oldest ? { timestamp: oldest.timestamp, id: oldest.id } : null,
  };
}

/**
 * 读**整份**大纲（从新往旧翻到底）。
 *
 * 返回顺序是**时间升序**（最旧在前），与轨道自下而上的排列一致。
 *
 * ⚠️ 这是"每次打开会话"的读法，不是热路径：引擎侧每页只回三列（正文字符数有硬上限），
 * 5 万轮 ≈ 100 页。真机上如果这一步让首屏变慢，应当改成**渐进加载**（先画窗口内的、
 * 后台继续翻并合并），而不是把整份读挪进首屏关键路径 —— 渐进加载的判据见
 * `SBM-9`（大纲未就绪时轨道仍然可用）。
 *
 * @param onPage 每翻到一页就回调（渐进加载用；异常不影响继续翻）
 */
export async function listTurnOutline(
  sessionId: string,
  opts: { limit?: number; onPage?: (page: TurnOutlinePage) => void; maxPages?: number } = {},
): Promise<TurnOutlineEntry[]> {
  /** 每页内部已是升序；页序是"新页在前" ⇒ 全部收齐后**按页**反转再拼 */
  const pages: TurnOutlineEntry[][] = [];
  const limit = opts.limit ?? MAX_MESSAGE_PAGE_LIMIT;
  const maxPages = opts.maxPages ?? 400; // 400 × 500 = 20 万轮，远超任何真实会话
  let cursor: { timestamp: number; id: string } | undefined;
  for (let pageNo = 0; pageNo < maxPages; pageNo++) {
    const page = await listTurnOutlinePage(sessionId, { limit, before: cursor });
    if (page.items.length > 0) pages.push(page.items);
    opts.onPage?.(page);
    if (!page.hasMore || !page.next) break; // 引擎说还有、却没给行：停止而不是空转
    cursor = page.next;
  }
  return pages.reverse().flat();
}
