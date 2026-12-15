import { appendSessionMessage, appendSessionDelta, consumeDeltaWriteFailure, appendMessageTombstone, readSessionMessages, readSessionLogTail, countSessionLogLiveMessages, flushSessionLogWrites, forEachSessionMessageBatch, hiddenFlagOf, trimmedFlagOf, isCompressedHidden, planBulkTrimMirrorMarks, isSessionLogVersionError, type JsonlMessageRecord } from "./session-jsonl";
import {
  getCachedExternalContent,
  warmExternalContent,
  hydrateAttachmentsForSession,
  externalizeAttachmentContent,
  isExternalContent,
  DEFAULT_EXTERNALIZE_THRESHOLD,
} from "./attachment-files";
import { storageUnavailable } from "./health";
import { isSessionDeleted } from "./session-tombstones";
import { getEventLog, isSessionEventsReadable, whenSessionEventsLoaded } from "./event-log";
import { forEachEventPage } from "./event-page-reader";
import { getStoragePort, hasStoragePort, StorageError } from "./port";
import { StorageError as QuietStorageError } from "./quiet-log";
import type { SessionEventType } from "./event-types";
import type { Message, ToolCall, MessageAttachment, RetrievedSource } from "../../store";
import { safeJsonParse } from "../utils/safe-json";
import { reportPersistFailure, reportActionFailure, writeLostError } from "./persist-failure";
import {
  domainReadMany,
  domainReadOne,
  reportWriteNotAccepted,
} from "./domain-store";
import {
  applyContextCutoff,
  hasSwitchEpoch,
  readContextEpochOf,
  type ContextEpoch,
  type ContextEpochMessageLike,
} from "../context/context-view";
import {
  fetchPersistedSessionFacts,
  noteSessionEpochWritten,
  resetSessionDisplayFacts,
  resolveSessionDisplayFacts,
  tokenCovers,
  listUnknownDisplaySessions,
  type DisplayToken,
} from "./display-state";

/** `attachments` 表名（P5 第 2 段：外置附件预热也走端口） */
const ATTACHMENT_TABLE = "attachments";

/**
 * 附件正文的**同步缓存**（第 14 轮）—— WS4 起带**字节预算 + LRU**，不再是永不释放的 Map。
 *
 * 为什么需要它：`getAttachmentContent()` 是**同步**接口（读取路径遍布同步上下文），
 * 而正文要从引擎按 id 单独取（`attachments.content`，异步 IPC）。解法与附件外置那套
 * 既有约定完全一致：**未命中就发一次异步预取，本次返回 undefined 并提示重试一次**，
 * 下一次同步读命中。
 *
 * 为什么不整表进镜像：正文可能是几十 MB 的长文档 —— 那正是 P6 要消灭的占用
 * （域镜像对 `attachments` 只投影元数据列）。
 *
 * ## 为什么必须再加界（WS4）
 *
 * 原实现是 `Map<string, string>`：用户翻过十个长文档附件，几十 MB 就**永久**留在
 * 渲染进程里（与 `cachedLogMessages`、外置附件缓存是同一类"驻留无界"）。
 * 现在与 `attachment-files.ts::externalContentCache` 采用**同一套口径**：
 * - 预算 **32MB**，按 UTF-16 上界记账（`content.length * 2`，中文/emoji 不虚报）；
 * - 命中与写入都算"最新使用"，超预算逐出最久未用的**单条**；
 * - 单条就超预算时**仍保留这一条**（`size > 1` 才逐出）—— 否则它的每次同步读都会
 *   退化成"返回 undefined + 重读几十 MB 文件"，比多留一份更糟。因此真实上界是
 *   `max(32MB, 最大单条正文)`，**不随附件数量累积**。
 *
 * 逐出只影响"下一次是否同步命中"：未命中仍走既有的异步预取路径（返回 undefined、
 * 下次命中），**不会读到错内容**；get/set 语义与懒加载契约一字不改。
 */
export const ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES = 32 * 1024 * 1024;

export interface AttachmentContentCacheStats {
  entries: number;
  bytes: number;
  evictions: number;
  budgetBytes: number;
}

const attachmentContentCache = new Map<string, string>();
const attachmentWarmInFlight = new Set<string>();
let attachmentContentCacheBytes = 0;
let attachmentContentCacheEvictions = 0;
let attachmentContentBudgetBytes = ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES;

/** 一条正文的字节上界（UTF-16：2 字节/码元；见上面的"记账口径"） */
function attachmentContentBytes(content: string): number {
  return content.length * 2;
}

/** 当前缓存占用（诊断/测试用，让"驻留有界"可断言） */
export function attachmentContentCacheStats(): AttachmentContentCacheStats {
  return {
    entries: attachmentContentCache.size,
    bytes: attachmentContentCacheBytes,
    evictions: attachmentContentCacheEvictions,
    budgetBytes: attachmentContentBudgetBytes,
  };
}

/** 命中即"最新使用"（Map 迭代序 = 插入序，删了再插即移到末尾） */
function touchAttachmentContent(id: string, content: string): void {
  attachmentContentCache.delete(id);
  attachmentContentCache.set(id, content);
}

/** 超预算时逐出最久未用的单条（`protectId` = 本次刚写入的那条，永不在本次被逐出） */
function evictAttachmentContent(protectId?: string): void {
  while (
    attachmentContentCacheBytes > attachmentContentBudgetBytes &&
    attachmentContentCache.size > 1
  ) {
    const oldest = attachmentContentCache.keys().next().value as string | undefined;
    if (oldest === undefined || oldest === protectId) break;
    const dropped = attachmentContentCache.get(oldest)!;
    attachmentContentCache.delete(oldest);
    attachmentContentCacheBytes -= attachmentContentBytes(dropped);
    attachmentContentCacheEvictions++;
  }
}

function putAttachmentContent(id: string, content: string): void {
  if (attachmentContentCache.has(id)) {
    // 覆盖：先把旧占用的字节扣掉，避免重复计数
    attachmentContentCacheBytes -= attachmentContentBytes(attachmentContentCache.get(id)!);
    attachmentContentCache.delete(id);
  }
  attachmentContentCache.set(id, content);
  attachmentContentCacheBytes += attachmentContentBytes(content);
  evictAttachmentContent(id);
}

/** 同步取（命中会刷新 LRU；逐出后返回 undefined ⇒ 调用方走"补一次预取"的既有路径） */
function getAttachmentContentCached(id: string): string | undefined {
  const hit = attachmentContentCache.get(id);
  if (hit !== undefined) touchAttachmentContent(id, hit);
  return hit;
}

/** 测试用：把预算临时改小（默认恢复 32MB），并立即按新预算收敛 */
export function __setAttachmentContentCacheBudgetForTests(bytes?: number): void {
  attachmentContentBudgetBytes =
    bytes === undefined ? ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES : Math.max(1, Math.floor(bytes));
  evictAttachmentContent();
}

/** 取一次正文并填缓存（未命中时调用；失败只上报，不抛） */
function warmAttachmentContent(id: string): void {
  const port = rustMessagePort();
  if (!port || attachmentWarmInFlight.has(id)) return;
  attachmentWarmInFlight.add(id);
  const probe = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  const call = probe.command
    ? probe.command<{ content?: string | null }>("attachments.content", { id })
    : port.data.execute("attachments.content", { id });
  void call
    .then((r) => {
      const content = (r as { content?: string | null })?.content;
      if (typeof content === "string") putAttachmentContent(id, content);
    })
    .catch((e) => {
      reportPersistFailure("message.attachmentContent", e, "附件正文未取到（下次读取会再试一次）");
    })
    .finally(() => attachmentWarmInFlight.delete(id));
}

/** `message_feedback` 表名（P5 第 11 段：反馈读取走通用域镜像） */
const FEEDBACK_TABLE = "message_feedback";

export interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  reasoning: string | null;
  timestamp: number;
  model: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cost: number;
  status: string;
  generated_files: string | null;
  retrieved_sources: string | null;
}


function rowToMessage(row: MessageRow, toolCalls: ToolCall[], attachments?: MessageAttachment[]): Message {
  return {
    id: row.id,
    role: row.role as "user" | "assistant" | "system",
    content: row.content,
    reasoning: row.reasoning ?? undefined,
    timestamp: row.timestamp,
    model: row.model ?? undefined,
    status: row.status as Message["status"],
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    attachments: attachments && attachments.length > 0 ? attachments : undefined,
    generatedFiles: row.generated_files ? safeJsonParse(row.generated_files, undefined) : undefined,
    retrievedSources: row.retrieved_sources ? safeJsonParse(row.retrieved_sources, undefined) : undefined,
  };
}





/**
 * 索引裁剪等待镜像就绪的**整批**预算（毫秒）。
 *
 * 取值依据：真机启动维护的观测值是"19 个域镜像就绪 9 ms"，
 * 而这里的每个会话是**一次分页 IPC**（真机 544 行约几十毫秒）。
 * 5 秒是"网络/磁盘极端慢"与"不能让维护无限期挂住"之间的折中：
 * 健康引擎下永远用不到它，出问题时最多拖住整条维护链 5 秒（而不是 N×5 秒）。
 */
const TRIM_MIRROR_WAIT_TOTAL_MS = 5000;

/**
 * **索引裁剪的批量参数**（2026-12：推翻"超大会话跳过"）。
 *
 * ## 上一版错在哪（用户已明确否决）
 *
 * 上一版为了防 OOM 加了 `message_count > 5000` 就**跳过**的闸门。跳过是**有损的**：
 * 如果某个项目全是超大对话，这些会话将**永远不被维护**，模型永远只看得到尾部。
 * 根因不是"阈值定得不够大"，而是"裁剪必须先知道候选"这件事被实现成了
 * "把整会话消息镜像载入渲染进程再排序" —— 内存与**会话大小**成正比。
 *
 * ## 现在
 *
 * 候选由引擎算（`messages.trim_candidates`，只回 O(page) 的 `(id, timestamp)`），
 * 写入由引擎批量标记（`messages.trim`）。渲染进程**一次只持有一页候选 id**，
 * 与会话多大无关；超大会话只是"批数更多"，不是"不可处理"。
 *
 * - `TRIM_CANDIDATE_BATCH`：每批候选数（与引擎侧上限一致）；
 * - `TRIM_MAX_BATCHES_PER_SESSION`：单会话每轮批数上限（500 × 200 = 10 万行/轮），
 *   超出的候选**下一轮继续**（不是跳过）；
 * - `TRIM_SESSION_BUDGET`：每轮检查多少个会话 —— **轮转调度**，超出的只推迟；
 * - `TRIM_BATCH_BUDGET`：每轮全局批次预算（≈20 万行），维护不许无限占用启动窗口。
 */
const TRIM_CANDIDATE_BATCH = 500;
const TRIM_MAX_BATCHES_PER_SESSION = 200;
const TRIM_SESSION_BUDGET = 64;
const TRIM_BATCH_BUDGET = 400;

/**
 * `messages.trim_session` 的**能力探测结果**（null = 还没试过）。
 *
 * ## 为什么需要单语句批量裁剪（500k soak，D2 之后的下一个瓶颈）
 *
 * 候选页 + `messages.trim` 的组合是"每批 500 行一次 IPC"：10 万行 = 200 批，
 * 真机每批约 2.5 s（两次 IPC + 渲染侧循环），单会话一轮 ~5 分钟 —— 500k 的
 * 单会话 soak 里这条维护链**永远跑不完**。
 *
 * 裁剪的判定条件本来就在 SQL 里（候选页只是把同一个 WHERE 搬到客户端再搬回来），
 * 所以引擎新增 `messages.trim_session { session_id, keep }`：一条 `UPDATE`、
 * 一个写事务、只回计数。对支持的引擎每个会话**只发一次**，不再有候选循环、
 * 也没有"超大会话"的批数上限。
 *
 * 老引擎不认识这条命令 ⇒ `UNSUPPORTED` ⇒ 本进程内记住并**退回**原来的候选页
 * 循环（行为与提速前逐字一致）。探测只做一次：每个会话都去撞一次
 * "未实现的命令"只会制造噪声。
 */
let trimSessionSupport: boolean | null = null;

/**
 * 这个错误是不是"引擎没有这条命令"（而不是真的写失败）。
 *
 * 真引擎走 `StorageError`（`code = "UNSUPPORTED"`）；测试双/更老的转接层只会抛
 * 一个普通 `Error`，文本里带"未实现"。两者都必须识别 —— 否则假端口的用例会因为
 * 一条尚未实现的命令整条维护链变红，而真实的老引擎会永远不退回。
 */
function isUnsupportedTrimSessionError(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (typeof err?.code === "string" && err.code.toUpperCase() === "UNSUPPORTED") return true;
  const message = typeof err?.message === "string" ? err.message : String(e ?? "");
  return /UNSUPPORTED/i.test(message) || message.includes("未实现");
}

/**
 * 耐久标记自举的批次大小（与引擎 `messages.mark_log_durable` 的单次上限一致）。
 *
 * 为什么需要自举（500k 单会话 soak 的现场）：耐久标记是**写路径的副产品** ——
 * 只有"本进程写进 JSONL 的那一批"会被标记。而"库里已有 50 万行、JSONL 是外部
 * 生成/导入"的形态（迁移、隔离夹具、崩溃后的重建）没有任何标记 ⇒
 * `messages.trim_candidates` 的 `EXISTS(message_log_durable)` 把所有候选挡在门外 ⇒
 * 维护**每一轮都裁 0 条**，且永远不会自愈（那个会话从来没有新的追加写来补标记）。
 *
 * 自举就是补上这一步：把日志里**已经存在**的 id 批量标记为耐久（只标记
 * `messages` 里确实属于该会话的行，`INSERT…SELECT` 保证了这一点），
 * 于是裁剪的既有闸门一条都不用放宽。
 */
const DURABLE_MARK_BATCH = 4_000;

/** 索引里某个会话的权威计数快照（`messages.count`，不读正文） */
export interface IndexedMessageCount {
  /** 含 hidden（压缩 / 裁剪是软删除，行仍在库里） */
  total: number;
  /** 可见行（`hidden = 0`） */
  visible: number;
}

/**
 * 读一次 `messages.count`（O(1)，不载入任何消息）。
 *
 * 维护用它做两件事：① 索引/日志对账的"索引侧行数"；② 回填的"日志是否已覆盖索引"判定。
 * 读失败返回 `null`（**读不到 ≠ 0**：调用方必须跳过判断，不许把失败当成"索引是空的"）。
 */
export async function countIndexedMessages(sessionId: string): Promise<IndexedMessageCount | null> {
  const port = rustMessagePort();
  const command = (port?.data as unknown as { command?: TrimCommand } | null)?.command;
  if (!port?.data || typeof command !== "function") return null;
  try {
    const raw = (await command.call(port.data, "messages.count", { session_id: sessionId })) as {
      total?: unknown;
      visible?: unknown;
      count?: unknown;
    } | null;
    const total = Number(raw?.total ?? raw?.count);
    const visible = Number(raw?.visible ?? raw?.total ?? raw?.count);
    if (!Number.isFinite(total) || total < 0) return null;
    if (!Number.isFinite(visible) || visible < 0) return { total, visible: total };
    return { total, visible };
  } catch {
    return null;
  }
}

/**
 * 把一批 id 标成"已耐久"（`messages.mark_log_durable`，每批 ≤500、幂等）。
 *
 * 只标记 `messages` 里**属于该会话且存在**的行 —— 日志里可能有索引没有的 id
 * （被删的旧行/孤儿），它们不该在标记表里凭空出现。
 *
 * ## 2026-12：整会话（`options.fullSet`）先走"摘要核验 + 一条 SQL"
 *
 * 逐 id 标记对 500k soak 是 **766 次 IPC / 360 s**。调用方手里如果已经是
 * **整份日志的活 id 集合**（`sessionLogIdState` 的 `live`），就可以把
 * "这批 id 恰好等于该会话在 `messages` 里的全部 id"用集合摘要证明：
 * 引擎在同一写事务里重算 `(count, xor, sum)`，完全一致才用**一条**
 * `INSERT … SELECT` 落全部标记（`messages.mark_log_durable_verified`）。
 *
 * **不匹配绝不标记**：退回下面的逐批路径（慢但同样正确，且只标记交集）。
 * 老引擎不认识新命令时也是同一条退路 —— 这里绝不放宽任何耐久闸门。
 *
 * @returns `marked` = 本次**新增**的标记数（已标记过的不重复计数）；
 *          `verified` = 本次是否走成了摘要核验的整会话路径
 */
export async function markSessionLogDurableIds(
  sessionId: string,
  ids: Iterable<string>,
  options?: { fullSet?: boolean },
): Promise<{ marked: number; requested: number; verified: boolean }> {
  const port = rustMessagePort();
  const command = (port?.data as unknown as { command?: TrimCommand } | null)?.command;
  if (!port?.data || typeof command !== "function") {
    return { marked: 0, requested: 0, verified: false };
  }

  /** 逐批（≤500）标记；`ids` 可以是任意可迭代对象（流式，不整体驻留） */
  const markInBatches = async (source: Iterable<string>): Promise<{ marked: number; requested: number }> => {
    let marked = 0;
    let requested = 0;
    let chunk: string[] = [];
    const flush = async (): Promise<void> => {
      if (chunk.length === 0) return;
      const batch = chunk;
      chunk = [];
      requested += batch.length;
      const raw = (await command.call(port.data, "messages.mark_log_durable", {
        session_id: sessionId,
        ids: batch,
      })) as { marked?: unknown } | null;
      const n = Number(raw?.marked ?? 0);
      if (Number.isFinite(n) && n > 0) marked += n;
    };
    for (const id of source) {
      if (typeof id !== "string" || id.length === 0) continue;
      chunk.push(id);
      if (chunk.length >= DURABLE_MARK_BATCH) await flush();
    }
    await flush();
    return { marked, requested };
  };

  /**
   * 整会话快路径。先把 id 物化成一个数组：摘要要算一遍、失败退路还要再走一遍，
   * 而任意 `Iterable`（生成器）只能消费一次。数组元素是**共享的字符串引用**
   * （38 万个 id ≈ 3 MB 指针），与日志扫描本身的内存相比可忽略。
   */
  if (options?.fullSet) {
    const list: string[] = [];
    for (const id of ids) {
      if (typeof id !== "string" || id.length === 0) continue;
      list.push(id);
    }
    if (list.length > 0) {
      const digest = logIdSetDigest(list);
      try {
        const raw = (await command.call(port.data, "messages.mark_log_durable_verified", {
          session_id: sessionId,
          count: digest.count,
          xor: digest.xor,
          sum: digest.sum,
        })) as { verified?: unknown; marked?: unknown } | null;
        if (raw?.verified === true) {
          const n = Number(raw.marked ?? 0);
          return { marked: Number.isFinite(n) && n > 0 ? n : 0, requested: list.length, verified: true };
        }
        /*
         * 摘要不匹配：如实记录"引擎看到的集合与日志不同"（例如索引里有日志没有的
         * 孤儿行），然后退回逐批标记。这一步是**诊断**，读失败不影响退路。
         */
        try {
          const engineDigest = (await command.call(port.data, "messages.log_id_set_digest", {
            session_id: sessionId,
          })) as { count?: unknown } | null;
          console.warn(
            `[Message] 会话 ${sessionId} 的耐久标记摘要不匹配（日志 ${digest.count} 条 / 索引 ` +
              `${Number(engineDigest?.count ?? NaN)} 条）→ 退回逐批标记（既有闸门不变）`,
          );
        } catch {
          console.warn(
            `[Message] 会话 ${sessionId} 的耐久标记摘要不匹配（日志 ${digest.count} 条）→ 退回逐批标记`,
          );
        }
      } catch {
        /* 老引擎没有这条命令：同样的退路（逐批标记） */
      }
    }
    const fallback = await markInBatches(list);
    return { ...fallback, verified: false };
  }

  const { marked, requested } = await markInBatches(ids);
  return { marked, requested, verified: false };
}

/**
 * 一个 id 集合的**顺序无关**摘要：`(count, xor, sum)`。
 *
 * 与引擎 `repo.rs::id_set_digest` 逐字节一致：FNV-1a 64（UTF-8 字节）逐 id，
 * 再把每个 id 的哈希用 XOR 与 wrapping add 聚起来 —— 两种聚合都满足交换律，
 * 所以日志扫描顺序/SQL 返回顺序不影响结果。
 *
 * ## 碰撞风险（如实记录，不是密码学证明）
 *
 * 128 位联合空间对随机 id 集合的碰撞概率可忽略；它挡的是"集合不同"
 * （丢行/多行/写错会话），**挡不住**蓄意构造的碰撞。本地单用户数据库
 * 不在那个威胁模型里。
 */
export function logIdSetDigest(ids: Iterable<string>): {
  count: number;
  /** 16 位小写十六进制（u64） */
  xor: string;
  /** 16 位小写十六进制（u64） */
  sum: string;
} {
  const encoder = new TextEncoder();
  let count = 0;
  let xor = 0n;
  let sum = 0n;
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0) continue;
    let h = FNV1A64_OFFSET;
    for (const byte of encoder.encode(id)) {
      h ^= BigInt(byte);
      h = (h * FNV1A64_PRIME) & U64_MASK;
    }
    count += 1;
    xor ^= h;
    sum = (sum + h) & U64_MASK;
  }
  return { count, xor: hex64(xor), sum: hex64(sum) };
}

/** FNV-1a 64 的 offset basis / prime（与引擎 `repo.rs::fnv1a64` 同一对常量） */
const FNV1A64_OFFSET = 0xcbf29ce484222325n;
const FNV1A64_PRIME = 0x100000001b3n;
const U64_MASK = 0xffffffffffffffffn;

function hex64(value: bigint): string {
  return value.toString(16).padStart(16, "0");
}

/**
 * **自举**一个会话的耐久标记：流式扫一遍权威日志（只留 id 集合，正文一进即弃），
 * 然后把"日志里活着、索引里也有"的 id 批量标记为耐久。
 *
 * 为什么必须存在：`trim_candidates` 只返回**已标记**的行。当标记表为空
 * （外部生成的 JSONL / 迁移 / 空库恢复）时，维护会**永远裁 0 条**且没有任何
 * 自愈路径 —— 日志侧不会再有新的追加写来补标记。自举把这条路径补上，
 * 同时**不放宽**任何耐久闸门：标记的仍然是"日志里确实有"的 id。
 *
 * 2026-12：整会话先走摘要核验（一条 SQL 落全部标记）；不匹配/老引擎退回逐批。
 *
 * 读不到日志时返回 `ok:false`（调用方按"本轮推迟"处理，绝不假装没有可裁的）。
 */
export async function bootstrapSessionLogDurability(sessionId: string): Promise<{
  ok: boolean;
  logIds: number;
  deletedIds: number;
  marked: number;
  /** 是否走成了"摘要核验 + 一条 SQL"的整会话路径（false = 逐批退路） */
  verified: boolean;
  reason?: string;
}> {
  try {
    const { sessionLogIdState } = await import("./session-jsonl");
    const state = await sessionLogIdState(sessionId);
    const { marked, verified } = await markSessionLogDurableIds(sessionId, state.live, {
      fullSet: true,
    });
    return { ok: true, logIds: state.live.size, deletedIds: state.deleted.size, marked, verified };
  } catch (e) {
    return {
      ok: false,
      logIds: 0,
      deletedIds: 0,
      marked: 0,
      verified: false,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * 会话**轮转游标**（模块级）。
 *
 * 为什么需要它：按"每轮取前 N 个会话"实现时，排在前面的会话会永远占据名额，
 * 后面的会话永远轮不到 —— 那是另一种形态的"永远不维护"。轮转保证
 * `ceil(会话数 / TRIM_SESSION_BUDGET)` 轮内**每一个**会话都会被检查；
 * 会话少时一轮就覆盖全部。
 */
let trimRotationCursor = 0;

/**
 * 轮转游标的**持久化键**（存"上一次检查到哪个会话"，不是下标）。
 *
 * 为什么必须持久化：只放在内存里时，应用频繁重启（每次都从头取前 64 个会话）
 * 会让后面的会话**永远轮不到** —— 那是"跳过"的另一种形态。存会话 id 而不是下标，
 * 是因为会话清单会增删（按 id 找回位置，找不到就从头开始）。
 */
const TRIM_ROTATION_STORAGE_KEY = "codem:trim-rotation";

function readPersistedTrimRotation(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value = localStorage.getItem(TRIM_ROTATION_STORAGE_KEY);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function persistTrimRotation(sessionId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(TRIM_ROTATION_STORAGE_KEY, sessionId);
  } catch {
    /* 持久化失败只影响"跨重启的轮转"，不影响本次裁剪：下一轮从内存游标继续 */
  }
}

/**
 * 每个会话**上次检查后是否还可能有剩余候选**（0 = 已清空，1 = 可能还有/未知）。
 *
 * 只用于**报数**（`deferredSessions` 是"还有活没干、下一轮会再来"的会话数，
 * 不是"本轮没看过的会话数"）——调度本身仍是纯轮转，所以即使这里的值是 0，
 * 轮转也会照常检查它（新消息可能又攒出候选）。
 */
const trimRemainingCandidates = new Map<string, number>();

/** 测试用：把轮转游标归零（避免用例之间互相影响起点） */
export function __resetTrimRotationForTests(): void {
  trimRotationCursor = 0;
  trimRemainingCandidates.clear();
  // 能力探测结果也必须归零：否则一个用例里"老引擎"的结论会污染下一个用例
  trimSessionSupport = null;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(TRIM_ROTATION_STORAGE_KEY);
    }
  } catch {
    /* noop */
  }
}

/**
 * 索引裁剪的**结果**（按原因分解 —— "没跑"与"没有可裁的"必须分得开）。
 *
 * 与上一版相比：`skippedOversized` / `skippedNotLoaded` / `skippedTruncated` 已删除。
 * 裁剪不再按 `message_count` 或镜像截断跳过任何会话，那三个字段对应的语义不存在了。
 */
export interface TrimIndexedMessagesResult {
  /** 真正被标成 `hidden = 1, trimmed = 1` 的行数（引擎回报，不是"请求数"） */
  deletedMessages: number;
  /** 本轮检查过的会话数 */
  examinedSessions: number;
  /** 有候选但一条都没裁成的会话数（原因见下面的分解字段） */
  skippedSessions: number;
  /** 权威日志里还没有这些消息（耐久性不变量：不裁） */
  skippedNoLog: number;
  /** 有候选，但全部带附件 / 日志缺该 id（本身就不该裁） */
  skippedNoCandidates: number;
  /** 附件镜像未就绪：无法证明"这页没有附件消息"→ 本次不裁（不把"不知道"当成"没有"） */
  skippedAttachmentsUnknown: number;
  /** 权威日志读不了（耐久性未知）→ 本次不裁 */
  skippedUnreadableLog: number;
  /** 引擎命令失败（含旧引擎不支持这两条命令）→ 本次没跑成 */
  failedSessions: number;
  /**
   * 因本轮名额（会话预算 / 批次预算）而**推迟**到下次的会话数。
   *
   * 与"跳过"的区别：轮转游标会越过它们，下一次维护一定还会轮到（见 `trimRotationCursor`）。
   */
  deferredSessions: number;
  /**
   * 本次**自举了耐久标记**的会话数（日志里已有、但 `message_log_durable` 没有标记）。
   *
   * 这是 500k 单会话 soak 暴露的形态：没有标记 ⇒ 候选永远为空 ⇒ 维护永远裁 0 条。
   * 自举之后裁剪走的是**同一条**既有闸门（`trim_candidates` 的 EXISTS），没有放宽。
   */
  bootstrappedSessions: number;
  /** 自举时**新增**的耐久标记数 */
  bootstrappedMarked: number;
}

/** `messages.trim_candidates` 的一行（引擎只回这两列，不含正文） */
interface TrimCandidateItem {
  id: string;
  timestamp: number;
}

interface TrimCandidatesPage {
  items: TrimCandidateItem[];
  hasMore: boolean;
  /** `with_total: true` 时是整会话剩余候选数；否则明确为 `null` */
  total: number | null;
  /**
   * 本页为空时：是否有**未标记耐久**的候选被挡在门外（老库/标记写入失败）。
   *
   * 这是"本轮推迟"与"确实没什么可裁"的唯一区分依据 —— 少了它，维护日志会把
   * "老会话还没回填"说成"0 条"（本仓反复消灭的假成功形态）。
   */
  hasUnmarked: boolean;
}

/** 引擎结构化命令通道（`StorageDataPort.command` 的最小形状） */
type TrimCommand = <R>(cmd: string, params?: Record<string, unknown>) => Promise<R>;

/**
 * 调 `messages.trim_candidates` 并**逐字段校验**回报（跨语言契约不能靠"读不到就取默认"）。
 *
 * 校验点与 `messages.page` 的归一化同一套理由：命令名对上了、字段名对不上，
 * 运行时会静默拿到 undefined —— 那正是"裁剪 0 条"却看不出原因的来源。
 */
async function readTrimCandidates(
  command: TrimCommand,
  owner: unknown,
  sessionId: string,
  keep: number,
  limit: number,
  cursor: { timestamp: number; id: string } | null,
): Promise<TrimCandidatesPage> {
  const params: Record<string, unknown> = {
    session_id: sessionId,
    keep,
    limit,
    // 只有第一页要精确 total：之后每页再 COUNT 一次是大表上的纯浪费
    with_total: cursor === null,
  };
  if (cursor) {
    params.after_timestamp = cursor.timestamp;
    params.after_id = cursor.id;
  }
  const raw = (await command.call(owner, "messages.trim_candidates", params)) as {
    items?: unknown;
    has_more?: unknown;
    total?: unknown;
    has_unmarked?: unknown;
  } | null;
  if (!raw || typeof raw !== "object") {
    throw new Error("messages.trim_candidates 返回了空结果（期望结构化对象）");
  }
  if (!Array.isArray(raw.items)) {
    throw new Error("messages.trim_candidates 返回缺少 items 数组");
  }
  if (raw.items.length > limit) {
    throw new Error(`messages.trim_candidates 返回 ${raw.items.length} 行，超过请求上限 ${limit}`);
  }
  const items: TrimCandidateItem[] = raw.items.map((row) => {
    const o = (row ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    if (!id) throw new Error("messages.trim_candidates 的行缺少 id");
    const timestamp = Number(o.timestamp);
    if (!Number.isFinite(timestamp)) {
      throw new Error(`messages.trim_candidates 的行 ${id} 缺少合法 timestamp`);
    }
    return { id, timestamp };
  });
  return {
    items,
    hasMore: typeof raw.has_more === "boolean" ? raw.has_more : items.length >= limit,
    total: typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : null,
    hasUnmarked: raw.has_unmarked === true,
  };
}

/**
 * 日志镜像同步：把被裁的行标成 `hidden = 1, trimmed = 1`（与引擎同一口径）。
 *
 * 2026-11 语义定稿后，默认列表按 trimmed 过滤、完整历史（listTimelineMessages）才展示；
 * 若镜像不同步，合并会把「索引里已裁剪」的行从日志镜像再读回来（SLOG-8 的 8 条就是这么来的）。
 */
function markLogMirrorTrimmed(sessionId: string, ids: readonly string[]): void {
  const trimEntry = cachedLogMessages.get(sessionId);
  if (!trimEntry) return;
  const cut = new Set(ids.map(String));
  const next = trimEntry.messages.map((m) =>
    cut.has(String(m.id)) ? ({ ...m, hidden: 1, trimmed: 1 } as SessionLogRecord) : m,
  );
  // 只改标志、不改条数：totalCount / allIds 原样保留（partial 状态不变）
  storeLogCacheEntry(sessionId, buildLogCacheEntry(next, trimEntry.totalCount, trimEntry.allIds));
}

/**
 * 单语句批量裁剪（`messages.trim_session`）之后的镜像窗口同步。
 *
 * 引擎只回计数（不为了同步再把 500k 个 id 查一遍 —— 那会把这条命令的收益全部抵消）。
 * `keep` 是引擎的保留窗口（最新 keep 条可见行），而驻留镜像窗口是**日志尾部**：
 * 窗口内最新的 keep 条就是全局最新的 keep 条 ⇒ 更早的驻留行必然已被裁掉。
 * 只标窗口里**确实存在**的 id，条数/`totalCount`/`allIds` 一律不动（裁剪是软删除，
 * 日志里的真实条数不变）；镜像覆盖自相矛盾时丢弃缓存，下一次读取以引擎为权威重建。
 *
 * 返回标了多少条（诊断/测试用）；没有驻留镜像时返回 0（下一次加载自然是权威）。
 */
function syncLogMirrorAfterBulkTrim(sessionId: string, keep: number): number {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry) return 0;
  const plan = planBulkTrimMirrorMarks(entry.messages, keep, {
    partial: entry.partial,
    totalCount: entry.totalCount,
  });
  if (plan.drop) {
    dropLogCacheEntry(sessionId);
    console.warn(
      `[Index] 会话 ${sessionId} 的日志镜像与真实条数矛盾（窗口 ${entry.messages.length} / ` +
        `total ${entry.totalCount}）→ 丢弃缓存，下一次读取以引擎为权威重建`,
    );
    return 0;
  }
  if (plan.markIds.length === 0) return 0;
  markLogMirrorTrimmed(sessionId, plan.markIds);
  return plan.markIds.length;
}

/** 到整批截止时间还剩多少毫秒（至少 0；已过期就立即返回 0 → 走同步快路径判定） */
function remainingWaitMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

/**
 * 等某个会话的**消息镜像就绪**（第 44 轮：这是"索引裁剪在生产上从未生效"的根因）。
 *
 * ## 为什么必须有它
 *
 * `trimIndexedMessages` 原来是这样写的：`port.messages.ensureLoaded(sessionId)` 之后
 * **立刻同步**判 `isLoaded(sessionId)`。而真端口的 `ensureLoaded` 是**异步**的
 * （内部 `loadSession` 走 IPC 分页读，见 `rust-port.ts::RustMessageMirror.ensureLoaded`）——
 * 也就是说那一瞬间 `isLoaded` **必然为 false**，于是每个会话都走"镜像未就绪 → 跳过"。
 *
 * 后果是一整条维护步骤在真机上**什么都没做**（真机日志：`索引裁剪 0 条`），
 * 而日志给出的原因还是错的（写成"日志尚未覆盖"）。测试双的 `ensureLoaded` 是同步就绪的，
 * 所以这个缺陷在 CI 里**结构上不可见** —— 与 D3 是同一类偏差。
 *
 * `ensureLoaded(id, cb)` 的契约本来就有回调（已加载时立即调用、加载中时挂到在途任务上），
 * 所以这里直接用它，并且：① 超时兜底（端口卡住时不能让维护永久挂住）；
 * ② 同步就绪的端口立即返回（测试双与"刚被别的路径加载过"这两种情形）。
 */
async function waitForSessionMirror(
  port: {
    messages?: {
      isLoaded(id: string): boolean;
      /** **按会话**判截断（第 184 波 S3：一个会话截断不得波及其它会话） */
      isTruncated(id: string): boolean;
      ensureLoaded(id: string, cb?: () => void): void;
    };
  },
  sessionId: string,
  timeoutMs = 5000,
): Promise<"ready" | "truncated" | "timeout"> {
  const m = port.messages;
  if (!m) return "timeout";
  const settled = (): "ready" | "truncated" | null => {
    if (!m.isLoaded(sessionId)) return null;
    return m.isTruncated(sessionId) ? "truncated" : "ready";
  };
  const immediate = settled();
  if (immediate) return immediate;
  return await new Promise<"ready" | "truncated" | "timeout">((resolve) => {
    let done = false;
    const finish = (v: "ready" | "truncated" | "timeout") => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    try {
      m.ensureLoaded(sessionId, () => {
        clearTimeout(timer);
        finish(settled() ?? "timeout");
      });
    } catch {
      clearTimeout(timer);
      finish("timeout");
    }
    // 同步就绪的端口（测试双 / 已在途完成）—— 立即返回
    const after = settled();
    if (after) {
      clearTimeout(timer);
      finish(after);
    }
  });
}

/**
 * 等这些会话的**消息镜像**就绪，返回**读不到**的会话集合（第 62 轮）。
 *
 * ## 为什么单独抽出来（而不是让每个调用方自己写一遍）
 *
 * "镜像未就绪 → 读成空 → 当成没有数据"这个坑在本仓库出现过多次，每一次的后果不同：
 * 索引裁剪**整条从不生效**（第 44 轮）、不变量审计把**每条消息都报成缺口**
 * （第 60 轮，真机 934 vs 749）、**权威日志回填静默 no-op**（第 62 轮，见下）。
 * 三处的修法是同一条：**先等就绪，等不到就如实说"没跑"**。
 * 所以这里把等待逻辑收成一个共用入口，避免第三、第四次各写一版。
 *
 * `backfillAllSessions` 的现场（第 62 轮真机取证）：`CODEM_DB_PATH` 隔离启动一个
 * 从旧库迁移过来的库 → 索引里有消息、日志目录还不存在 → 连续三次维护都打
 * `日志回填 0 条`，而**权威日志一个文件都没建出来** —— 因为 `listMessages` 在
 * 镜像未就绪的窗口里返回空数组，回填循环 `continue` 掉了。日志是这套架构的**权威副本**，
 * 它没被建出来意味着"崩溃重建"这条后路在那次启动里是空的，而日志上看起来一切正常。
 *
 * @returns 仍然读不到的会话 id 集合（调用方必须把它计入"本次没跑"，不许当成"没有数据"）
 */
export async function waitForMessageMirrors(
  sessionIds: readonly string[],
  budgetMs = TRIM_MIRROR_WAIT_TOTAL_MS,
): Promise<Set<string>> {
  const unreadable = new Set<string>();
  const ids = [...new Set(sessionIds.filter((s) => typeof s === "string" && s.length > 0))];
  if (ids.length === 0) return unreadable;
  const port = rustMessagePort();
  if (!port?.messages) {
    // 端口没有 messages 能力（未注册 / 未就绪）：**不在这里造错**，交给调用方按"没有数据源"处置
    return unreadable;
  }
  // 并发发起全部加载，再按**一个共享的截止时间**逐个确认（N 个坏会话只付一次超时）
  const deadline = Date.now() + budgetMs;
  for (const sid of ids) {
    try {
      port.messages.ensureLoaded(sid);
    } catch {
      /* 触发失败：下面按未就绪处理 */
    }
  }
  for (const sid of ids) {
    const readiness = await waitForSessionMirror(port, sid, remainingWaitMs(deadline));
    if (readiness !== "ready") unreadable.add(sid);
  }
  return unreadable;
}

/**
 * 有界裁剪 SQLite 索引 —— **只有确实已在 JSONL 里持久化的消息才允许裁**（第 78 波）。
 *
 * 这是"SQLite 只是可重建索引"的落地：权威日志是 append-only JSONL，索引可以随体积增长被裁剪，
 * 但裁剪必须满足**耐久性不变量**：一条消息只要还没进 JSONL，就绝不能被裁。
 * 读取侧（`loadMessagesWithDurableLog`）会把 JSONL 与索引合并，被裁掉的历史仍然读得到。
 *
 * 附加约束（数据完整性）：
 *   - 带附件（attachments）的消息**不裁**：附件行不在 JSONL 里，裁掉消息后附件的归属就断了；
 *   - 每个会话至少保留最新 `keepPerSession` 条（默认 500），常用会话完全不触发裁剪。
 *
 * ## 2026-12：候选与写入都搬到引擎侧（推翻"超大会话跳过"）
 *
 * 旧实现为了知道"哪些行该裁"，必须先把会话的消息镜像**完整载入渲染进程**
 * （`ensureLoaded` → 逐页 `messages.list`，**含正文**），再在 JS 里排序取旧行。
 * 于是"裁索引"的内存代价与会话大小成正比 —— 上一版只能按 `message_count > 5000`
 * **跳过**超大会话。用户明确指出：跳过不是解决，那些会话将**永远不被维护**。
 *
 * 现在两步都在引擎里：
 * 1. `messages.trim_candidates`：SQL 直接算出"比第 keep 新的可见行更旧"的行，
 *    每页只回 `(id, timestamp)`（O(page)，没有正文）；
 * 2. `messages.trim`：一个事务里把这一批标成 `hidden = 1, trimmed = 1`，只回计数。
 *
 * 渲染进程一次只持有一页候选 id；会话多大只影响**批数**，不影响可行性。
 * 本函数**不再** `ensureLoaded`、不再读 `isLoaded` / `isTruncated`、不再看 `message_count`
 * —— 这三者都不再是裁剪的前提。
 *
 * ## 2026-12：500k 单会话的形态改用**单语句**（`messages.trim_session`）
 *
 * 候选页方案的问题不是"会 OOM"，而是**批数 × 每批两次 IPC 的时间**：10 万行 = 200 批，
 * 真机 ~2.5 s/批 ⇒ 单会话 ~5 分钟；500k 的单会话 soak 里这条维护链永远跑不完。
 * 现在优先发**一条** `messages.trim_session { session_id, keep }`：判定条件（保留窗口 /
 * 耐久闸门 / 附件排除）全在 SQL 里，一个写事务内完成，只回计数。
 * 老引擎不认识这条命令（`UNSUPPORTED`）时**退回**下面的候选页循环 —— 行为与提速前
 * 逐字一致，不做任何闸门放宽。
 *
 * ## 为什么是软删除 + `trimmed` 标记（不是硬删除）
 *
 * 硬删除会踢掉一个隐藏依赖：`message_feedback.message_id` 是**外键指向 `messages(id)`**。
 * 真机实测的断链：裁剪硬删索引行 → `listMessagesMerged` 又把"只在 JSONL 里的消息"
 * 合回 UI（设计如此：被裁的历史仍读得到）→ 用户点赞 → `FOREIGN KEY constraint failed`。
 * 所以行必须留在库里，只改状态。
 *
 * 而 `hidden = 1` 被两条语义**相反**的路径共用：
 *
 * | 路径 | `hidden = 1` 的含义 | 读路径应当 |
 * | --- | --- | --- |
 * | 上下文压缩 | 这条消息**从上下文里移除** | 排除（否则"压缩 840 条、token 一点没降"） |
 * | 索引裁剪（本函数） | 行留在库里（满足外键），只是不进索引视图 | **保留**（"被裁的历史仍读得到"是裁剪的前提） |
 *
 * 两者的区别落在库里的 `trimmed` 列上（引擎写 `hidden = 1, trimmed = 1`），
 * 读路径据此区分，不依赖任何进程内记账 —— 重启后仍然正确。
 * 也正因如此，本函数**刻意不调用** `rememberHidden()`（那会把这次裁剪又记成"压缩"，
 * 用户的历史会当场消失）；`rememberHidden()` 只属于 `deleteMessagesByIds`（压缩）那条路径。
 *
 * @returns 裁剪的行数、**按原因分解**的跳过数、以及被**推迟**（不是跳过）的会话数
 */
export async function trimIndexedMessages(
  opts: {
    keepPerSession?: number;
    /** 每轮最多检查多少个会话（测试注入；默认 `TRIM_SESSION_BUDGET`） */
    sessionBudget?: number;
    /** 每轮全局批次预算（测试注入；默认 `TRIM_BATCH_BUDGET`） */
    batchBudget?: number;
  } = {},
): Promise<TrimIndexedMessagesResult> {
  const keepPerSession = Math.max(0, Math.floor(opts.keepPerSession ?? 500));
  const out: TrimIndexedMessagesResult = {
    deletedMessages: 0,
    examinedSessions: 0,
    skippedSessions: 0,
    skippedNoLog: 0,
    skippedNoCandidates: 0,
    skippedAttachmentsUnknown: 0,
    skippedUnreadableLog: 0,
    failedSessions: 0,
    deferredSessions: 0,
    bootstrappedSessions: 0,
    bootstrappedMarked: 0,
  };

  const port = rustMessagePort();
  if (!port?.messages) return out;
  /**
   * 引擎必须提供**结构化命令**通道：候选页与 trim 回报都是结构化对象。
   *
   * 拿不到它不是"没有可裁的"，而是"这套引擎还没有裁剪能力"——必须如实上报，
   * 否则维护日志又会把"没跑"说成"0 条"（第 44 轮踩过的坑）。
   */
  const command = port.data?.command as TrimCommand | undefined;
  if (typeof command !== "function") {
    reportPersistFailure(
      "message.trimIndexedMessages",
      new Error("端口没有结构化命令能力（messages.trim_candidates / messages.trim）"),
      "本次索引裁剪未执行：旧引擎无法在不载入整会话的前提下给出候选" +
        "（升级引擎后自动恢复；这不等于「没有可裁的」）",
    );
    out.failedSessions = 1;
    return out;
  }

  const { flushSessionLogWrites } = await import("./session-jsonl");
  // 在途追加写要先落定：耐久标记是在追加成功**之后**写的（顺序即事实），
  // 否则会把"刚写进日志、标记还在队列里"误判成"耐久未知"。
  await flushSessionLogWrites();

  const sessionsMirror = domainReadMany<Record<string, unknown>>("sessions", (r) => r);
  /**
   * **未就绪 ≠ 没有会话**（第 44 轮）。
   *
   * 这里原来写 `?? []`：域镜像没就绪时清单为空 → 循环一次都不进 → 函数返回全 0，
   * 而调用方（启动维护）看到的是"索引裁剪 0 条" —— **与"确实没什么可裁"完全一样**。
   */
  if (sessionsMirror === undefined) {
    /**
     * ★ P2-1：维护**幂等且会重跑**，所以这次跳过是 DEFERRED（retryable=true），
     * **不是**写丢失：没有用户数据被丢掉，下次启动维护（`runDatabaseMaintenance`
     * → `bridge.trimIndexedMessages`，默认 `keepIndexedMessages > 0`）会重新执行。
     *
     * 但必须给**结构化**码：旧文案「sessions 域镜像未就绪」靠正则会被归成
     * `MIRROR_NOT_READY`（可重试）——分类碰巧对了，可它区分不出"真的排队会重放"
     * 与"这次写丢了"，SQL-34 也不允许写路径靠文案撞对。这里显式声明 DEFERRED，
     * 并在消息里写明重跑路径（扫描器只对带"排队/重放/下次维护"证据、且不含
     * "不会/不再/手动重试"的 DEFERRED 免登记）。
     */
    reportPersistFailure(
      "message.trimIndexedMessages",
      new QuietStorageError(
        "DEFERRED",
        "sessions 域镜像未就绪（本次索引裁剪跳过；裁剪幂等，下次启动维护会重跑）",
      ),
      "本次索引裁剪整体跳过（未就绪不等于没有会话；下次维护会重试）",
    );
    return out;
  }

  /**
   * 会话清单：按 id 排序后**轮转**取一段（见 `trimRotationCursor` 的说明）。
   *
   * 刻意**不**按 `message_count` 过滤或排序：那是上一版"超大会话被跳过/饿死"的入口。
   * 每个会话都会被轮到，只是分在若干轮里；空会话的代价只是一次候选查询（CASE 命中索引，
   * 返回空页，不读正文、不读日志）。
   */
  const sessionIds = [
    ...new Set(
      sessionsMirror.map((row) => String(row.id ?? "")).filter((id) => id.length > 0),
    ),
  ].sort();
  if (sessionIds.length === 0) return out;

  const sessionBudget = Math.max(1, Math.floor(opts.sessionBudget ?? TRIM_SESSION_BUDGET));
  let batchBudget = Math.max(1, Math.floor(opts.batchBudget ?? TRIM_BATCH_BUDGET));
  /**
   * 起点：优先按**持久化**的"上次检查到的会话"往后一位（跨重启也不饿死后面的会话）；
   * 持久值失效（会话被删）或还没有时，回退到内存游标（同进程内的轮转）。
   */
  let start = trimRotationCursor % sessionIds.length;
  const persisted = readPersistedTrimRotation();
  if (persisted) {
    const at = sessionIds.indexOf(persisted);
    if (at >= 0) start = (at + 1) % sessionIds.length;
  }
  const picked: string[] = [];
  for (let i = 0; i < sessionIds.length && picked.length < sessionBudget; i++) {
    picked.push(sessionIds[(start + i) % sessionIds.length]);
  }
  // 游标越过本轮已检查的那一段 ⇒ 下一轮从下一个会话开始（每个会话最终都会被轮到）
  trimRotationCursor = (start + picked.length) % sessionIds.length;
  /**
   * `deferredSessions` 的口径：**本轮没轮到、且可能还有活要干**的会话数。
   *
   * 不能简单写 `sessionIds.length - picked.length` —— 那会把"已经裁干净、
   * 只是本轮没轮到"的会话也算成推迟，日志上看起来像积压永远清不掉。
   * 未知（从没检查过）按"可能有"处理：宁可多报一次，也不要把"没看过"说成"没事"。
   */
  {
    const pickedSet = new Set(picked);
    let deferred = 0;
    for (const sid of sessionIds) {
      if (pickedSet.has(sid)) continue;
      if ((trimRemainingCandidates.get(sid) ?? 1) > 0) deferred++;
    }
    out.deferredSessions = deferred;
  }

  /**
   * 处理**一个**会话：按页取候选 → 耐久性/附件过滤 → 批量 trim → 游标前进。
   *
   * @returns 本轮消耗的批数（供全局批次预算扣减）
   */
  const runSession = async (
    sessionId: string,
    maxBatches: number,
  ): Promise<{ used: number; remaining: number }> => {
    let cursor: { timestamp: number; id: string } | null = null;
    /** 本会话带附件的消息 id（第一次需要时读一次） */
    let attachmentIds: Set<string> | null = null;
    let used = 0;
    let deletedHere = 0;
    /** 本会话开始时的候选总数（第一页的 total；只用于"有候选但一条没裁"的归因） */
    let candidateTotal: number | null = null;
    let lastHasMore = false;
    /** 是否可能还有剩余候选（1 = 下一轮还得来；0 = 已清空） */
    let remaining = 0;
    /**
     * 耐久标记自举只做一次（遇到 `has_unmarked` 时）：扫日志是一次 O(日志) 的读，
     * 同一会话在**同一轮维护里**重复做没有意义。自举成功后游标不动、重读这一页。
     */
    let durabilityBootstrapped = false;

    /*
     * **单语句批量裁剪**（`messages.trim_session`，500k soak 的修法）。
     *
     * 候选页 + `messages.trim` 每批 500 行要两次 IPC：10 万行 = 200 批 ≈ 5 分钟/会话，
     * 而判定条件（保留窗口 / 耐久闸门 / 附件排除）本来全是 SQL。
     * 支持它的引擎上，本会话**只发这一条命令**：一个写事务、一次 UPDATE、只回计数，
     * 没有候选循环、没有 100k 批数上限。
     *
     * 附件排除与耐久闸门都在 SQL 里（`NOT EXISTS(attachments)` /
     * `EXISTS(message_log_durable)`），所以这里**不需要**附件镜像，也不需要耐久 id 集合。
     *
     * 老引擎回 `UNSUPPORTED` ⇒ 记住并退回下面的候选页循环（行为与提速前一致）。
     * 其它错误照常抛给调用方（按会话计失败，下一轮重试）。
     */
    if (trimSessionSupport !== false) {
      try {
        const bulk = (await command.call(port.data, "messages.trim_session", {
          session_id: sessionId,
          keep: keepPerSession,
        })) as { hidden?: unknown; written?: unknown } | null;
        let hidden = Number(bulk?.hidden ?? bulk?.written ?? 0);
        if (!Number.isFinite(hidden) || hidden < 0) {
          throw new Error("messages.trim_session 回报的 hidden 不是合法数字");
        }
        /**
         * 小日志（<8MB）不会被维护的“大会话自举”覆盖；如果耐久标记为空，
         * 单语句裁剪会静默返回 0。这里做一次有界探测：只有确有未标记候选时才自举，
         * 自举成功后重试同一条语句。不是放宽闸门，而是补上“老库/外部日志”的事实。
         */
        if (hidden === 0 && !durabilityBootstrapped) {
          const probe = await readTrimCandidates(
            command,
            port.data,
            sessionId,
            keepPerSession,
            1,
            null,
          );
          if (probe.hasUnmarked) {
            durabilityBootstrapped = true;
            const boot = await bootstrapSessionLogDurability(sessionId);
            if (boot.ok) {
              out.bootstrappedSessions++;
              out.bootstrappedMarked += boot.marked;
              const retry = (await command.call(port.data, "messages.trim_session", {
                session_id: sessionId,
                keep: keepPerSession,
              })) as { hidden?: unknown; written?: unknown } | null;
              const again = Number(retry?.hidden ?? retry?.written ?? 0);
              if (!Number.isFinite(again) || again < 0) {
                throw new Error("messages.trim_session 重试回报的 hidden 不是合法数字");
              }
              hidden = again;
            }
          }
        }
        trimSessionSupport = true;
        out.deletedMessages += hidden;
        /*
         * 镜像同步：批量路径**没有 id 数组**（那正是它快的原因 —— 500k 个 id 跨 IPC
         * 约 20 MB），但**不是**「下一次整会话加载会让镜像与引擎对齐」就完事：
         * 在那之前，本进程的默认列表 / 日志尾部兜底读（`listLogMirrorTail`）会把
         * 已经被裁的驻留行当成可见行（`trimmed=0`），也就是"维护说裁了、界面还是满的"。
         *
         * 这里只用 keep 语义 + 镜像自身的尾部窗口做判定（`syncLogMirrorAfterBulkTrim`）：
         * 只标窗口里确实存在的 id，条数与 `totalCount` 不变；覆盖自相矛盾时丢缓存。
         * 绝不为了同步反向拉取全量 id（那会把这条命令的收益全部抵消）。
         */
        syncLogMirrorAfterBulkTrim(sessionId, keepPerSession);
        return { used: 1, remaining: 0 };
      } catch (e) {
        if (!isUnsupportedTrimSessionError(e)) throw e;
        trimSessionSupport = false;
        console.log(
          "[Index] 引擎不支持 messages.trim_session（老引擎）→ 退回候选页批量裁剪（行为不变）",
        );
      }
    }

    while (used < maxBatches) {
      const page = await readTrimCandidates(
        command,
        port.data,
        sessionId,
        keepPerSession,
        TRIM_CANDIDATE_BATCH,
        cursor,
      );
      if (cursor === null) candidateTotal = page.total;
      lastHasMore = page.hasMore;
      if (page.items.length === 0) {
        /**
         * **空页 ≠ 没有可裁**：引擎只返回"已标记耐久"的候选，未标记的（老库还没回填 /
         * 标记写入失败）会被挡在门外，并通过 `has_unmarked` 如实告诉我们是"推迟"。
         *
         * 这里不再读日志、不建 id Set —— 耐久性已经是库内事实（`message_log_durable`），
         * 由追加/回填成功路径逐批写入（见 `session-jsonl` 的 `markSessionLogDurable`）。
         *
         * ## 2026-12：但"库内事实"允许为空（500k soak 的形态）
         *
         * 标记是**写路径的副产品**；外部生成的日志或迁移过来的库没有任何标记，
         * 于是这里会**每一轮**都推迟，永远裁 0 条 —— 用户看到的是"维护从不裁剪"。
         * 现在先做一次**有界自举**：流式扫一遍日志、把日志里确实存在的 id 批量标记，
         * 然后重读候选页。这是补事实，不是放宽闸门。
         */
        if (page.hasUnmarked && !durabilityBootstrapped) {
          durabilityBootstrapped = true;
          const boot = await bootstrapSessionLogDurability(sessionId);
          if (boot.ok) {
            out.bootstrappedSessions++;
            out.bootstrappedMarked += boot.marked;
            console.log(
              `[Index] 会话 ${sessionId} 的耐久标记为空（日志 ${boot.logIds} 条、墓碑 ${boot.deletedIds} 条）→` +
                ` 已自举标记 ${boot.marked} 条，重新读取候选（既有耐久闸门不变）`,
            );
            continue;
          }
          console.warn(
            `[Index] 会话 ${sessionId} 的耐久标记自举失败（${boot.reason ?? "原因未知"}）→ 本次仍按"耐久未知"推迟`,
          );
        }
        if (page.hasUnmarked) {
          out.skippedSessions++;
          out.skippedNoLog++;
          console.warn(
            `[Index] 会话 ${sessionId} 有候选但**耐久未知**（日志标记还没补上）→ 本次不裁（下一轮/回填后会继续）`,
          );
          return { used, remaining: 1 };
        }
        break;
      }

      const lastItem = page.items[page.items.length - 1];
      const nextCursor = { timestamp: lastItem.timestamp, id: lastItem.id };
      /**
       * 游标必须**严格前进**：引擎若把同一行重复放进下一页，这里无限循环。
       * 与其相信契约，不如在调用方留一个可诊断的失败（维护日志会指出是引擎的问题）。
       */
      if (cursor && cursor.timestamp === nextCursor.timestamp && cursor.id === nextCursor.id) {
        throw new Error("messages.trim_candidates 的游标没有前进（下一页最后一行与游标相同）");
      }

      // ---- 附件排除：附件行不在 JSONL 里，裁掉消息会让附件归属断掉 ----
      if (attachmentIds === null) {
        const attachmentRows = domainReadMany<Record<string, unknown>>(
          ATTACHMENT_TABLE,
          (r) => r,
          { session_id: sessionId },
        );
        if (attachmentRows === undefined) {
          /**
           * 镜像未就绪：**不把"不知道"当成"没有附件"**。
           * 这一页先不动（下一轮镜像就绪后继续；轮转保证还会回来），并如实计数。
           */
          out.skippedSessions++;
          out.skippedAttachmentsUnknown++;
          console.warn(
            `[Index] 附件镜像未就绪 → 会话 ${sessionId} 本次不裁（不把「不知道」当成「没有附件」）`,
          );
          return { used, remaining: 1 };
        }
        attachmentIds = new Set(
          attachmentRows
            .map((r) => String(r.message_id ?? ""))
            .filter((id) => id.length > 0),
        );
      }

      // 收窄成局部常量：闭包里 `let` 的可空性不会被 TS 保留（上面已提前 return）
      const attachments = attachmentIds;
      /**
       * 候选已经由引擎按"耐久已标记"过滤过（SQL EXISTS），这里只再排除附件消息。
       * 渲染进程**不持有**任何全量 id 集合 —— 与会话多大无关。
       */
      const deletable = page.items
        .map((item) => item.id)
        .filter((id) => !attachments.has(id));
      if (deletable.length > 0) {
        const outcome = (await command.call(port.data, "messages.trim", {
          session_id: sessionId,
          ids: deletable,
        })) as { hidden?: unknown; written?: unknown } | null;
        const hidden = Number(outcome?.hidden ?? outcome?.written ?? 0);
        if (!Number.isFinite(hidden) || hidden < 0) {
          throw new Error("messages.trim 回报的 hidden 不是合法数字");
        }
        out.deletedMessages += hidden;
        deletedHere += hidden;
        /**
         * 镜像同步：**改标志，而不是移除行**。
         *
         * 引擎只是 `hidden = 1, trimmed = 1`（行还在库里，外键目标必须留着）；
         * 若镜像把行删掉，下一次整会话加载就会与引擎不一致 —— 镜像比引擎"更狠"是缺陷的来源。
         * 镜像未加载时 `applyMessageTrim` 是 no-op（不会反过来触发加载）。
         */
        port.applyMessageTrim?.(sessionId, deletable);
        markLogMirrorTrimmed(sessionId, deletable);
      }

      cursor = nextCursor;
      used++;
      if (!page.hasMore) break;
    }

    if (used >= maxBatches && lastHasMore) {
      // 单会话批次上限：剩余候选**推迟**到下一轮（轮转还会回来处理），不是跳过
      remaining = 1;
      console.log(
        `[Index] 会话 ${sessionId} 本轮只裁 ${used} 批（上限 ${maxBatches}，每批 ${TRIM_CANDIDATE_BATCH} 行），` +
          `剩余候选下一轮继续`,
      );
    }
    if (deletedHere === 0 && (candidateTotal ?? 0) > 0) {
      // 有候选但一条都没裁：全是附件消息 / 日志里还没有这些 id —— 本身就不该裁
      out.skippedSessions++;
      out.skippedNoCandidates++;
    }
    return { used, remaining };
  };

  /** 本轮**真正检查过**的最后一个会话（持久化成下一轮的起点；不是"挑选到的最后一个"） */
  let lastExamined: string | null = null;
  for (const sessionId of picked) {
    if (batchBudget <= 0) {
      /**
       * 全局批次预算用尽：本会话**推迟**。
       *
       * 注意这里不是 `continue` 掉就完事 —— 轮转游标已经越过本批挑选的会话，
       * 下一轮会从后面的会话开始；而今天的"推迟"在后续轮次里一定会被轮到。
       */
      out.deferredSessions++;
      continue;
    }
    out.examinedSessions++;
    lastExamined = sessionId;
    try {
      const result = await runSession(
        sessionId,
        Math.min(TRIM_MAX_BATCHES_PER_SESSION, batchBudget),
      );
      trimRemainingCandidates.set(sessionId, result.remaining);
      batchBudget -= result.used;
    } catch (e) {
      trimRemainingCandidates.set(sessionId, 1);
      out.failedSessions++;
      // 单个会话失败不该拖垮整轮维护：如实计数 + 留下原因，下一轮继续（游标已轮转）
      console.warn(`[Index] 会话 ${sessionId} 裁剪失败（下一轮重试）:`, e);
    }
  }
  // 跨重启的轮转：记住"检查到哪"，下次从它的下一位开始（否则重启会让后面的会话永远轮不到）
  if (lastExamined) persistTrimRotation(lastExamined);
  return out;
}

/**
 * 读取会话历史：**权威日志（JSONL）+ SQLite 索引合并**（第 78 波）。
 *
 * 为什么需要合并：索引可以被有界裁剪（`trimIndexedMessages`），被裁掉的历史只存在于 JSONL 里。
 * 合并规则：以 JSONL 为准（它就是权威），索引里多的（例如附件、尚未进日志的最近消息）也保留；
 * 同 id 用 JSONL 的版本。排序按 timestamp。
 *
 * 这是同步接口 —— UI 的加载路径目前是同步的，所以这里只读**已缓存的日志**；
 * 首次加载时若日志还没读进内存，则先用索引（随后 `hydrateSessionLog` 会补齐）。
 */
/**
 * 订阅"某会话的消息镜像已就绪"（第 33 轮：修"点开会话气泡数为 0"）。
 *
 * ## 为什么必须补这个（真机实测的根因）
 *
 * 打包版实测：点开一个**确实有 27 条消息**的会话，界面气泡数为 **0**，
 * 控制台一行 `[Store] loadMessages sessionId=… → 0 条`，且**没有任何报错**。
 *
 * 机制是两条"各自都对"的规则叠在一起：
 * 1. 移植期规则：**镜像未完整加载前不路由**（`rustMessageSource` 返回 null）——
 *    这条本身是对的，否则会造成读写分裂；
 * 2. `listMessagesFromIndex` 的兜底：索引不可用时返回**空列表**
 *    （注释写着"留给 `listMessagesMerged` 用权威日志拼出完整历史"）。
 *
 * 但 `listMessagesMerged` 的日志兜底只在**日志已经被 hydrate 过**时才有内容，
 * 而进入会话的第一次读发生在 hydrate 之前 —— 于是空 + 空 = 0 条，
 * 而 `loadMessages` 是同步的一次调用，**没有任何东西会再读第二次**。
 * 界面就一直空着，用户看到的是"会话点开什么都没有"。
 *
 * 与"首屏暂无项目"（第 92 波）是同一类**启动竞态**：异步存储 + 同步读 + 无人重试。
 *
 * 修法：让读路径能**订阅就绪事件**，在镜像加载完成时回调一次让上层重新读。
 * 这是有界的一次通知（不是轮询），也不改变"未加载不路由"这条核心规则。
 */
export function onSessionMessagesReady(sessionId: string, cb: () => void): void {
  const port = rustMessagePort();
  if (!port?.messages) return;
  try {
    port.messages.ensureLoaded(sessionId, cb);
  } catch {
    /* 订阅失败不影响主流程 */
  }
}

/**
 * **作废并重拉**某会话的消息镜像（第 38 轮）。
 *
 * 用途：库内容被外部改动之后（典型场景是"运行期守护从旧库恢复"），
 * 镜像里那份旧快照必须作废 —— 否则 `isLoaded` 会一直为真，
 * 读路径继续返回**陈旧（空）集合**，表现为"数据救回来了、界面还是空的"。
 */
export function reloadSessionMessages(sessionId: string, onLoaded?: () => void): void {
  const port = rustMessagePort();
  if (!port?.messages) {
    // 端口不可用时至少保留旧行为（清日志缓存，让下一次读走权威日志）
    dropLogCacheEntry(sessionId);
    onLoaded?.();
    return;
  }
  dropLogCacheEntry(sessionId);
  try {
    if (port.messages.reload) {
      port.messages.reload(sessionId, onLoaded);
    } else {
      // 假端口没有 reload：退化成"先确保加载、加载完再回调"
      port.messages.ensureLoaded(sessionId, onLoaded);
    }
  } catch {
    onLoaded?.();
  }
}

/**
 * 读路径的**上下文检查点投影**（第 1 步）。
 *
 * 没有 epoch 时原样返回；有 epoch 时应用 `cutoffMessageId`。warning 只写日志，
 * 不阻断读 —— 模型可能多看到，但不静默丢。真正的告警通道在压缩提交/水位对账里。
 */
function applyContextProjection<T extends Message>(sessionId: string, messages: T[]): T[] {
  const projected = applyContextCutoff(messages as unknown as ContextEpochMessageLike[]);
  if (projected.warnings.length > 0) {
    console.warn(`[ContextView] 会话 ${sessionId} 的 epoch 投影有异常：${projected.warnings.join("；")}`);
  }
  return projected.messages as unknown as T[];
}

interface ListMessagesOptions {
  /** 含旧压缩 hidden 行（完整时间线） */
  includeHidden?: boolean;
  /**
   * 含被**索引裁剪**（hidden=1, trimmed=1）的行。
   *
   * 语义（2026-11 定稿，见 ADR-0001 D-1）：
   * - 默认列表**不显示**被裁行（用户视角"这些旧消息已经被裁掉了"）；
   * - 「完整历史」视图显式传 true 才显示（数据没丢，只是默认不铺开）。
   * 压缩 hidden（trimmed≠1）不受这个开关影响：它永远只在 includeHidden 下可见。
   */
  includeTrimmed?: boolean;
  /** 是否应用上下文检查点 cutoff（模型视图） */
  applyCheckpoint?: boolean;
  /**
   * 是否**触发整会话镜像加载**（默认 true）。
   *
   * `false` 只给"不许把整份正文读进渲染进程"的读者用（水位：`readVisibleMessagesWithoutLoad`）：
   * 它只用**已经在内存里**的数据（已加载的索引镜像 + 有界日志尾部窗口），
   * 集合不完整时由调用方用权威计数（`messages.count`）判出来，而不是靠"读空 = 没有"。
   */
  hydrate?: boolean;
}

function listMessagesMergedInternal(
  sessionId: string,
  limit?: number,
  options: ListMessagesOptions = {},
): Message[] {
  const includeHidden = options.includeHidden === true;
  const includeTrimmed = includeHidden || options.includeTrimmed === true;
  const applyCheckpoint = options.applyCheckpoint !== false;
  const hydrate = options.hydrate !== false;
  /**
   * P5 第 10 段：工具调用**从缓存补上**（与 `getMessage` 同一来源）。
   *
   * 为什么必须补：镜像行不含 `tool_calls`（内存预算），日志镜像也只在
   * "hydrate 过且那条记录带 toolCalls"时才有 —— 两个来源都可能缺，于是
   * "列表里这条消息有没有工具调用"会随会话是否 hydrate 过而变化。
   *
   * ⚠️ 这一步必须在**所有**返回路径之前：合并的开头有一条"日志镜像为空就直接返回
   * 索引结果"的短路（未 hydrate 的会话正是那条路），补在后面等于对最常见的形态无效。
   */
  const withToolCalls = (list: Message[]): Message[] =>
    list.map((m) => {
      if (m.toolCalls?.length) return m;
      const cached = toolCallCache.get(m.id);
      return cached?.length ? ({ ...m, toolCalls: cached } as Message) : m;
    });
  /**
   * 不能在索引层先 `slice(-limit)`：epoch marker 可能早于最后 N 条，
   * 先截断会让 cutoff 丢失（模型读到压缩前历史）。limit 统一在**投影之后**应用。
   */
  const fromIndex = listMessagesFromIndex(sessionId, undefined, includeHidden, hydrate);
  // 读即"最新使用"（LRU）：只有 partial 时 cached.length 才是尾部窗口，见缓存区注释。
  const cached = touchLogCacheEntry(sessionId)?.messages;
  /**
   * ★ 全量审计（2026-10，高）：**日志镜像为空时也必须过一遍"本进程隐藏过的 id"**。
   *
   * 被守的缺陷：这条短路原来直接 `return withToolCalls(fromIndex)`，而 `hiddenMessageIds()` 是
   * `localHiddenIds`（本进程记住的软删 id）的**唯一**消费点 ⇒ 对"本进程新建、日志镜像读到 0 条"
   * 的会话（新会话必属此列，且 `ensureSessionLogHydrated` 见到空数组就早退、一个进程内钉死），
   * 压缩软删掉的消息会被原样读回来 —— **压缩等于没做**（用户看到"移除了 N 条"，上下文一点没小）。
   *
   * 顺带修同一处的另一半：插入序 vs 时间戳序。镜像为空时返回的是端口的**插入序**
   * （`rust-port` 的镜像写入是 `push`），于是压缩标记（最后写入）会变成"最新的那条 user 消息"，
   * 而不是像排序分支那样落在保留集**之前**。两条路径统一按 `timestamp` 稳定排序。
   */
  if (!cached || cached.length === 0) {
    const hiddenIds = includeHidden ? new Set<string>() : hiddenMessageIds(sessionId, hydrate);
    const visible = hiddenIds.size === 0 ? fromIndex : fromIndex.filter((m) => !hiddenIds.has(m.id));
    const sorted = [...visible].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
    const projected = withToolCalls(
      applyCheckpoint ? applyContextProjection(sessionId, sorted) : sorted,
    );
    return limit ? projected.slice(-limit) : projected;
  }

  /**
   * 第 83 波：**索引里的 hidden 状态也是权威**（软删除行只在索引里）。
   *
   * `listMessagesFromIndex` 用 `WHERE hidden = 0` 过滤掉了它们，而日志里没有对应的墓碑
   * （老版本压缩只改索引），于是合并会把它们**当成"索引里没有、日志里有"的历史**重新加回来 ——
   * 这正是用户现场"压缩了 840 条、上下文一点没小"的机制。对已经踩过坑的会话（索引里已有
   * hidden=1 的行）也要能恢复：这里显式取一次 hidden id 集合，合并时一律排除。
   *
   * 这些行是**软删除**、且 `trimIndexedMessages` 只裁 `hidden = 0` 的行，所以这个集合长期有效。
   */
  const hiddenIds = includeHidden ? new Set<string>() : hiddenMessageIds(sessionId, hydrate);
  const merged = new Map<string, Message>();
  for (const m of fromIndex) {
    /**
     * ★ 全量审计（真机缺陷①）：**索引侧也要过 hidden 集合** ——
     *
     * 被守的缺陷（1.16.319 真机形态）：手动压缩回执说「移除 19 条」，
     * 索引里 19 行 `hidden=1` ✓、`messages.list include_hidden:false` 返回 21 ✓，
     * **但界面与面板仍显示 40 条**，整页重载后才变 21（模型侧同样读到旧集合）。
     *
     * 根因：`listMessagesFromIndex` 读的是**索引镜像的缓存行**，而
     * `deleteMessagesByIds` 只把隐藏写进端口/索引，**不会**刷新渲染侧那份缓存的 `hidden` 列；
     * 而下面那个 `merged.delete(...)` 只作用于**日志镜像**里的记录 ⇒
     * 陈旧快照给出的这些行从 `fromIndex` 直接进了 map，绕过了过滤。
     *
     * 修法：`fromIndex` 也按同一个 `hiddenIds`（镜像 hidden 集合 ∪ 本进程刚隐藏的 id）过滤 ——
     * 与日志镜像那条路**同一把尺子**，于是「本进程做完软删立刻就读不到」。
     */
    if (!includeHidden && hiddenIds.has(m.id)) continue;
    merged.set(m.id, m);
  }
  for (const rec of cached) {
    /**
     * 第 83 波（防御纵深）：日志镜像里被标记为删除/隐藏的记录**绝不能**进读集合。
     *
     * 为什么必须有这一层：`readSessionMessages` 已经过滤墓碑，但**镜像可能是删除之前填充的**
     * （`hydrateSessionLog` 进会话时读一次）。只要哪条删除路径漏了同步镜像，
     * 磁盘逻辑再正确，本进程内也照样"复活"—— 压缩被复活 = 上下文永不缩小 = 死循环，
     * 代价太大。所以这里按最保守处理：宁可少显示，绝不复活。
     *
     * ## ⚠️ 第 184 波存储审计 S2：这一行原来把**数字与布尔**比（那道防线是死的）
     *
     * 原来写的是 `(rec as any).hidden === true`，而写侧（`session-jsonl.ts` 的 serializer）、
     * 读侧（`logMirrorMessage`）、重建侧（`session-log-bridge.ts`）**三处都按数字**
     * （`Number(rec.hidden ?? 0)`，日志里写的是 `hidden: 1`）⇒ 这个比较**恒不成立**，
     * 于是"镜像未加载 ⇒ 被压缩隐藏的消息整批从日志合回来"（「压缩 840 条、token 一点没降」）。
     *
     * 现在四处**共用同一份判定**（`hiddenFlagOf` / `isRecordHidden`，
     * 见 `session-jsonl.ts` 里那两个函数的注释）—— 数字 1 就是隐藏。
     * `deleted` 是**布尔**（墓碑行的形状就是 `deleted: true`），所以它按布尔判是正确的。
     *
     * ⚠️ 排除的判据是 `isCompressedHidden`（**隐藏且不是索引裁剪**），不是裸的 `isRecordHidden`：
     * `hidden=1, trimmed=1` 的行是"被索引裁剪掉、本该仍读得到的历史"，
     * 它不在 `fromIndex` 里（索引只给 `hidden = 0`），若在这里也丢掉，
     * 用户会直接少看到那部分历史（SLOG-6/SLOG-8 实测：12 条变 3 条）。
     * 这条口径与镜像侧 `hiddenMessageIds()` **逐字一致**。
     */
    if (
      (rec as any).deleted === true ||
      (!includeHidden && (isCompressedHidden(rec) || hiddenIds.has(rec.id))) ||
      // 被索引裁剪的行：默认不铺开（完整历史视图显式 includeTrimmed）
      (!includeTrimmed && trimmedFlagOf(rec) !== 0)
    ) {
      merged.delete(rec.id);
      continue;
    }
    const existing = merged.get(rec.id);
    merged.set(rec.id, {
      ...(existing ?? ({} as Message)),
      id: rec.id,
      role: rec.role as Message["role"],
      content: rec.content,
      timestamp: rec.timestamp,
      ...(rec.reasoning ? { reasoning: rec.reasoning } : {}),
      ...(rec.model ? { model: rec.model } : {}),
      ...((rec as any).toolCalls ? { toolCalls: (rec as any).toolCalls } : {}),
      /**
       * B-3：`retrievedSources` 与 `generatedFiles` 必须一起带上。
       *
       * 这一支是"**权威日志覆盖索引**"的方向（`...existing` 在前、日志字段在后）。
       * 而日志记录里如果没有这两个字段，覆盖就等于**把它们擦掉**：
       * 索引里明明有引用来源（`writeIndexViaRust` 一直传 `retrieved_sources`），
       * 合并之后却没了 —— `MessageBubble` 的引用块随即消失。
       *
       * 两个来源都给不出时才落到 `undefined`（既有语义：没有就是没有）。
       * 日志那份是权威（`session-jsonl.ts` 的白名单已经收录它们），索引那份是兜底
       * （老日志是这次修之前写的，里面没有这两个字段）。
       */
      ...((rec as any).retrievedSources
        ? { retrievedSources: (rec as any).retrievedSources }
        : existing?.retrievedSources
          ? { retrievedSources: existing.retrievedSources }
          : {}),
      ...((rec as any).generatedFiles
        ? { generatedFiles: (rec as any).generatedFiles }
        : existing?.generatedFiles
          ? { generatedFiles: existing.generatedFiles }
          : {}),
      /**
       * 上下文检查点：marker 的 `metadata.contextEpoch` 是读侧 cutoff 的唯一来源。
       * 索引投影不带 metadata（`MessageRow` 没有这一列），日志是权威；这里必须合并回来，
       * 否则 `listMessages` 永远看不见 epoch，压缩后的模型视图会退回全量。
       */
      ...((rec as any).metadata
        ? { metadata: (rec as any).metadata }
        : existing?.metadata
          ? { metadata: existing.metadata }
          : {}),
    } as Message);
  }
  const all = [...merged.values()].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  const enriched = withToolCalls(
    applyCheckpoint ? applyContextProjection(sessionId, all) : all,
  );
  return limit ? enriched.slice(-limit) : enriched;
}

/** 模型/Agent 可见集合：最新检查点 + cutoff 之后（兼容旧 hidden 过滤） */
export function listMessagesMerged(sessionId: string, limit?: number): Message[] {
  return listMessagesMergedInternal(sessionId, limit);
}

/** 完整时间线：含旧压缩 hidden / 索引裁剪 trimmed 行，不应用 cutoff */
export function listTimelineMessages(sessionId: string, limit?: number): Message[] {
  return listMessagesMergedInternal(sessionId, limit, {
    includeHidden: true,
    applyCheckpoint: false,
  });
}

// ========== 分页读（WS2/WS3：UI 的唯一历史读法） ==========

/**
 * 默认页大小。
 *
 * 与 `store.loadMessages` 的首屏窗口取同一个数（50）：首屏就是**一页**，
 * 不是"读全量再切 50"。两条路径共用这个常量，避免哪天只改了一边。
 */
export const DEFAULT_MESSAGE_PAGE_LIMIT = 50;

/** 单页硬上限（与引擎侧 `messages.page` 的白名单上限保持一致） */
export const MAX_MESSAGE_PAGE_LIMIT = 500;

export type MessagePageErrorCode =
  /** 端口未注册（没有数据源） */
  | "no-port"
  /** 端口在，但没有 `messages.page` 能力（Agent S 的引擎侧尚未就绪） */
  | "unsupported"
  /** 引擎返回的形状与契约不符（缺字段 / 超页） */
  | "contract"
  /** 这次读失败（IPC/引擎错误） */
  | "read";

/**
 * 分页读的**可区分错误**（WS2 契约：失败不许返回空数组冒充"没有更多"）。
 *
 * 调用方必须按 `code` 分开处理：
 * - `no-port` / `unsupported`：读路径**没有这个能力** → UI 显示"读不到"并给重试，
 *   绝不能渲染成"这个会话没有历史"；
 * - `contract`：引擎与渲染侧的契约漂移 → 同样不是"没有更多"，应上报；
 * - `read`：这次读失败（可重试）。
 */
export class MessagePageError extends Error {
  readonly code: MessagePageErrorCode;
  /** 原始错误（诊断用；故意不放在 `cause` 上：target 是 ES2021，lib 里没有 Error.cause） */
  readonly detail?: unknown;

  constructor(code: MessagePageErrorCode, message: string, detail?: unknown) {
    super(message);
    this.name = "MessagePageError";
    this.code = code;
    this.detail = detail;
  }

  static is(e: unknown): e is MessagePageError {
    return e instanceof MessagePageError;
  }
}

export interface MessagePageOptions {
  /**
   * 本页最多几条（1..500，缺省 50）。
   *
   * 刻意**必填可选**而不是"省略 = 全量"：分页 API 不存在无界形态，
   * 漏传只会退到默认页大小，不会把整会话读出来。
   */
  limit?: number;
  /** 向上翻页游标：只取严格早于 `(beforeTimestamp, beforeId)` 的行 */
  beforeTimestamp?: number;
  /** 与 `beforeTimestamp` 成对使用；同毫秒多条消息时靠 id 保证不跳行/不重复 */
  beforeId?: string;
  /** 含旧压缩 hidden / 索引裁剪 trimmed 行（完整时间线视图） */
  includeHidden?: boolean;
  /** 是否带上工具调用（默认 false：工具结果往往很大，列表页不需要） */
  includeToolCalls?: boolean;
}

/** 一页消息（**只有这一页**；不含整会话数组） */
export interface MessagePage {
  /** 时间升序的一页消息 */
  items: Message[];
  /** 更早的方向是否还有（由引擎给，不靠"行数 == limit"猜） */
  hasMore: boolean;
  /** 本页最旧一条的时间戳（空页 → null）；下一页的游标 */
  oldestTimestamp: number | null;
  /** 与会话过滤条件一致的总行数（includeHidden=false 时是可见行数） */
  total: number;
}

interface MessagePageWire {
  items?: unknown;
  has_more?: unknown;
  hasMore?: unknown;
  oldest_timestamp?: unknown;
  oldestTimestamp?: unknown;
  total?: unknown;
}

/**
 * 纯函数：把调用方给的原始 `limit` 夹到 [`1`, `MAX_MESSAGE_PAGE_LIMIT`]。
 *
 * **导出给判据直接单测原始值的夹取**（H8 的教训）：以前只能在 `data.command` 里
 * 记录**夹取之后**的页大小，却把用例描述写成"请求的原始 limit ≤500" —— 观察层与
 * 断言层不一致。这里把夹取本身做成可直接调用的纯函数，原始 501 / 100000 ⇒ 500
 * 由单测直接证明，命令层只负责断言"到达引擎的页大小 ≤500"。
 */
export function pageLimitOf(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_MESSAGE_PAGE_LIMIT;
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n) || n <= 0) {
    throw new MessagePageError("contract", `limit 必须是正整数（收到 ${String(limit)}）`);
  }
  // 夹到硬上限：调用方传 100000 也只读 500 条，绝不退回无界形态
  return Math.min(n, MAX_MESSAGE_PAGE_LIMIT);
}

function wireNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * 把一页的**原始行**转成 `ToolCall[]`。
 *
 * `include_tool_calls` 为真时引擎可能直接内联 `tool_calls`（数组或 JSON 文本）；
 * 形状不对时**抛**而不是静默丢掉 —— 调用方明确要了工具调用，返回一份没有工具调用的
 * 消息等于"读到了但少了一半"，比报错更难发现。
 */
function pageToolCallsOf(row: Record<string, unknown>): ToolCall[] | undefined {
  const raw = row.tool_calls ?? row.toolCalls;
  if (raw === undefined || raw === null) return undefined;
  let list: unknown = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch (e) {
      throw new MessagePageError("contract", "messages.page 的 tool_calls 不是合法 JSON", e);
    }
  }
  if (!Array.isArray(list)) {
    throw new MessagePageError("contract", "messages.page 的 tool_calls 不是数组");
  }
  return list.map((entry) => {
    const o = (entry ?? {}) as Record<string, unknown>;
    let args: Record<string, unknown> = {};
    try {
      args = typeof o.args === "string" ? JSON.parse(o.args) : ((o.args as Record<string, unknown>) ?? {});
    } catch {
      args = {};
    }
    let metadata: Record<string, unknown> | undefined;
    try {
      metadata =
        typeof o.metadata === "string" ? JSON.parse(o.metadata) : (o.metadata as Record<string, unknown> | undefined);
    } catch {
      metadata = undefined;
    }
    return {
      id: String(o.id ?? ""),
      tool: String(o.tool ?? ""),
      args,
      result: (o.result as string | null) ?? undefined,
      status: (o.status as ToolCall["status"]) ?? "running",
      ...(metadata ? { metadata } : {}),
    } as ToolCall;
  });
}

/**
 * 附件**只投影元数据**（正文一律懒加载）。
 *
 * 页面行本身不带附件（附件住在另一张表）；这里先认内联形状（引擎/测试双可能给），
 * 再在 `listMessagesPage` 里按页内 message id 从附件域镜像补一次。
 * 任何形状下都**不返回正文**：正文可能几十 MB，进列表就等于把 P6 要消灭的占用请回来。
 */
function pageAttachmentsOf(row: Record<string, unknown>): MessageAttachment[] | undefined {
  const raw = row.attachments;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const textOf = (value: unknown): string | undefined =>
    typeof value === "string" ? value : undefined;
  return raw.map((entry) => {
    const a = (entry ?? {}) as Record<string, unknown>;
    return {
      id: String(a.id ?? ""),
      name: String(a.name ?? ""),
      type: String(a.type ?? "file") as MessageAttachment["type"],
      content: undefined, // 懒加载
      preview: textOf(a.preview),
      path: textOf(a.path),
      sandboxPath: textOf(a.sandboxPath ?? a.sandbox_path),
      mimeType: textOf(a.mimeType ?? a.mime_type),
      size: typeof a.size === "number" ? a.size : undefined,
    } as MessageAttachment;
  });
}

/** 一页原始行 → `Message`（复用整条读路径的字段映射，避免两套形状漂移） */
function pageRowToMessage(row: unknown, includeToolCalls: boolean): Message {
  if (row === null || typeof row !== "object") {
    throw new MessagePageError("contract", "messages.page 的 items 里出现了非对象行");
  }
  const o = row as Record<string, unknown>;
  if (typeof o.id !== "string" || o.id.length === 0) {
    throw new MessagePageError("contract", "messages.page 的行缺少 id");
  }
  const timestamp = wireNumberOrNull(o.timestamp);
  if (timestamp === null) {
    throw new MessagePageError("contract", `messages.page 的行 ${o.id} 缺少合法 timestamp`);
  }
  const base = messageRowToMessage(o as Parameters<typeof messageRowToMessage>[0]) as Message;
  const toolCalls = includeToolCalls ? pageToolCallsOf(o) : undefined;
  const attachments = pageAttachmentsOf(o);
  return {
    ...base,
    timestamp,
    ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  } as Message;
}

/** 把 `messages.page` 的返回值归一化（顺序、游标、总数、附件/工具调用都在这里收口） */
function normalizeMessagePage(
  wire: MessagePageWire,
  ctx: { sessionId: string; limit: number; includeHidden: boolean; includeToolCalls: boolean },
): MessagePage {
  if (!wire || typeof wire !== "object") {
    throw new MessagePageError("contract", "messages.page 返回了空结果（期望结构化对象）");
  }
  if (!Array.isArray(wire.items)) {
    throw new MessagePageError("contract", "messages.page 返回缺少 items 数组");
  }
  if (wire.items.length > ctx.limit) {
    // 超页说明引擎没按 limit 截断 —— 继续收下会把"分页"变回无界读
    throw new MessagePageError(
      "contract",
      `messages.page 返回 ${wire.items.length} 行，超过请求上限 ${ctx.limit}`,
    );
  }
  const rawHasMore = wire.has_more ?? wire.hasMore;
  if (typeof rawHasMore !== "boolean") {
    throw new MessagePageError("contract", "messages.page 返回缺少布尔字段 has_more");
  }
  const total = wireNumberOrNull(wire.total);
  if (total === null || total < 0) {
    throw new MessagePageError("contract", "messages.page 返回缺少合法字段 total");
  }
  if (total < wire.items.length) {
    throw new MessagePageError(
      "contract",
      `messages.page 的 total(${total}) 小于本页行数(${wire.items.length})`,
    );
  }
  const items = wire.items.map((row) => pageRowToMessage(row, ctx.includeToolCalls));
  // 引擎契约是时间升序；这里再排一次只是为了防御（只在**本页内**排序，不碰其它页）
  items.sort((a, b) => {
    const dt = (a.timestamp ?? 0) - (b.timestamp ?? 0);
    if (dt !== 0) return dt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  /**
   * 附件元数据：按**页内 message id** 补（附件域镜像没就绪时拿不到就留空，
   * 由 `refreshMessageAttachments` 在域就绪后补 —— 与既有三态一致，不编造空附件）。
   */
  const withAttachments = (() => {
    if (items.length === 0) return items;
    const byMessage = attachmentsForSessionFromMirror(ctx.sessionId);
    if (!byMessage) return items;
    return items.map((m) => {
      if (m.attachments && m.attachments.length > 0) return m;
      const atts = byMessage.get(m.id);
      return atts && atts.length > 0 ? { ...m, attachments: atts } : m;
    });
  })();
  /**
   * 工具调用：请求了才补。
   *
   * 页面命令内联了就用内联的；否则只读**已有缓存**（写路径刚写过的那些）。
   * 这里刻意**不**对每条消息发一次 `tool_calls.list`：那会把一页变成 N 次 IPC，
   * 正是分页要避免的形态。未缓存的工具调用由展开时按需取。
   */
  const finalItems = ctx.includeToolCalls
    ? withAttachments.map((m) => {
        if (m.toolCalls && m.toolCalls.length > 0) return m;
        const cached = toolCallCache.get(m.id);
        return cached && cached.length > 0 ? { ...m, toolCalls: cached } : m;
      })
    : withAttachments;
  const oldestWire = wireNumberOrNull(wire.oldest_timestamp ?? wire.oldestTimestamp);
  const oldestTimestamp =
    finalItems.length > 0 ? finalItems[0].timestamp : rawHasMore ? oldestWire : null;
  return { items: finalItems, hasMore: rawHasMore, oldestTimestamp, total };
}

/**
 * **异步分页读**（WS2/WS3）—— UI 唯一的整会话历史读法。
 *
 * ## 为什么必须是它（而不是 `listMessages(sessionId)`）
 *
 * `listMessages` 会先 `RustMessageMirror.ensureLoaded` 把**整会话**拉进渲染进程，
 * 再合并权威日志、投影、切片。首屏只要 50 条，却为此读了几万条 —— 大会话 OOM 的
 * 数据层根因就在这里。本函数直接走 `messages.page` 的 keyset 分页：
 * **不触发镜像加载、不读全量、只返回这一页**。
 *
 * ## 失败语义（不许把"读不到"说成"没有更多"）
 *
 * - 端口未注册 → `MessagePageError("no-port")`
 * - 端口无 `messages.page` 能力 → `MessagePageError("unsupported")`
 * - 形状对不上 → `MessagePageError("contract")`
 * - 其它失败 → `MessagePageError("read")`
 *
 * 任何情况下都**不**回退到 `listMessages` 全量读，也**不**返回空页冒充"到头了"。
 */
export async function listMessagesPage(
  sessionId: string,
  opts: MessagePageOptions = {},
): Promise<MessagePage> {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new MessagePageError("contract", "listMessagesPage 需要非空 sessionId");
  }
  const limit = pageLimitOf(opts.limit);
  const includeHidden = opts.includeHidden === true;
  const includeToolCalls = opts.includeToolCalls === true;
  if (opts.beforeId !== undefined && opts.beforeTimestamp === undefined) {
    throw new MessagePageError("contract", "分页游标必须同时给 beforeTimestamp 与 beforeId");
  }
  if (opts.beforeTimestamp !== undefined) {
    if (!Number.isFinite(opts.beforeTimestamp)) {
      throw new MessagePageError("contract", "beforeTimestamp 必须是有限数字");
    }
    if (typeof opts.beforeId !== "string" || opts.beforeId.length === 0) {
      throw new MessagePageError("contract", "分页游标必须同时给 beforeTimestamp 与 beforeId");
    }
  }
  let port: ReturnType<typeof getStoragePort>;
  try {
    port = getStoragePort();
  } catch (e) {
    throw new MessagePageError(
      "no-port",
      "存储端口尚未注册，消息分页读无法进行（这不代表这个会话没有历史）",
      e,
    );
  }
  /**
   * `message.ts` 的端口类型（`RustMessagePortLike`）只声明了 `execute`，
   * 而结构化读必须用 `command`。这里按 `StorageDataPort` 的可选能力显式取，
   * 缺能力时**如实抛**（与 `fts.rebuild` 同一做法），不退回全量读。
   */
  const data = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  if (typeof data.command !== "function") {
    throw new MessagePageError(
      "unsupported",
      "存储端口没有 data.command 能力：无法分页读消息（UI 不再回退整会话读；请升级存储端口）",
    );
  }
  const params: Record<string, unknown> = {
    session_id: sessionId,
    limit,
    include_hidden: includeHidden,
  };
  if (opts.includeToolCalls) params.include_tool_calls = true;
  if (opts.beforeTimestamp !== undefined) {
    params.before_timestamp = opts.beforeTimestamp;
    params.before_id = opts.beforeId;
  }
  let wire: MessagePageWire;
  try {
    wire = await data.command<MessagePageWire>("messages.page", params);
  } catch (e) {
    if (MessagePageError.is(e)) throw e;
    const code = (e as { code?: unknown })?.code;
    const text = e instanceof Error ? e.message : String(e);
    if (
      code === "UNSUPPORTED" ||
      (StorageError.is(e) && e.code === "UNSUPPORTED") ||
      /unsupported|未知命令|不支持|未实现|unknown command/i.test(text)
    ) {
      throw new MessagePageError(
        "unsupported",
        `存储引擎不支持 messages.page（这是能力缺失，不代表这个会话没有更多历史）：${text}`,
        e,
      );
    }
    throw new MessagePageError("read", `消息分页读失败：${text}`, e);
  }
  return normalizeMessagePage(wire, { sessionId, limit, includeHidden, includeToolCalls });
}

/** `listMessagesPageAfter` 的结果：以游标为起点**向新的方向**的一页 */
interface MessagePageAfter {
  /** 时间升序；`inclusive` 时第一行是游标行 */
  items: Message[];
  /** **更新的方向**是否还有（与 `MessagePage.hasMore` 方向相反，故意不共用类型） */
  hasMoreNewer: boolean;
}

/**
 * **向新的方向**分页读（`messages.page_after`）—— 导航轨道「跳到窗口外的 turn」用。
 *
 * 以目标为起点取一窗，调用方用它**替换**主对话窗口（不是一路往前追加：窗口有 200 条上限，
 * 追加到很早的 turn 会把中间历史全部读进渲染进程，正是 Codex 桌面版在长会话上卡死的形态）。
 *
 * 失败语义与 `listMessagesPage` 同一套（`MessagePageError` 的四种 code），不退回全量读。
 */
export async function listMessagesPageAfter(
  sessionId: string,
  opts: { after: { timestamp: number; id: string }; limit?: number; inclusive?: boolean },
): Promise<MessagePageAfter> {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new MessagePageError("contract", "listMessagesPageAfter 需要非空 sessionId");
  }
  if (!opts?.after || !Number.isFinite(opts.after.timestamp) || !opts.after.id) {
    throw new MessagePageError("contract", "listMessagesPageAfter 需要完整游标（timestamp + id）");
  }
  const limit = pageLimitOf(opts.limit);
  let port: ReturnType<typeof getStoragePort>;
  try {
    port = getStoragePort();
  } catch (e) {
    throw new MessagePageError("no-port", "存储端口尚未注册，无法按目标读取历史窗口", e);
  }
  const data = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  if (typeof data.command !== "function") {
    throw new MessagePageError("unsupported", "存储端口没有 data.command 能力：无法按目标读取历史窗口");
  }
  let wire: { items?: unknown; has_more?: unknown };
  try {
    wire = await data.command("messages.page_after", {
      session_id: sessionId,
      limit,
      include_hidden: false,
      after_timestamp: opts.after.timestamp,
      after_id: opts.after.id,
      inclusive: opts.inclusive === true,
    });
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    const text = e instanceof Error ? e.message : String(e);
    if (code === "UNSUPPORTED" || /unsupported|未知命令|不支持|未实现|unknown command/i.test(text)) {
      throw new MessagePageError("unsupported", `存储引擎不支持 messages.page_after：${text}`, e);
    }
    throw new MessagePageError("read", `按目标读取历史窗口失败：${text}`, e);
  }
  if (!wire || typeof wire !== "object" || !Array.isArray(wire.items)) {
    throw new MessagePageError("contract", "messages.page_after 返回缺少 items 数组");
  }
  if (wire.items.length > limit) {
    throw new MessagePageError("contract", `messages.page_after 返回 ${wire.items.length} 行，超过上限 ${limit}`);
  }
  if (typeof wire.has_more !== "boolean") {
    throw new MessagePageError("contract", "messages.page_after 返回缺少布尔字段 has_more");
  }
  const items = wire.items.map((row) => pageRowToMessage(row, false));
  items.sort((a, b) => {
    const dt = (a.timestamp ?? 0) - (b.timestamp ?? 0);
    if (dt !== 0) return dt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const byMessage = items.length > 0 ? attachmentsForSessionFromMirror(sessionId) : null;
  const withAttachments = byMessage
    ? items.map((m) => {
        const atts = byMessage.get(m.id);
        return atts && atts.length > 0 && !(m.attachments && m.attachments.length > 0)
          ? { ...m, attachments: atts }
          : m;
      })
    : items;
  return { items: withAttachments, hasMoreNewer: wire.has_more };
}

/**
 * **完整时间线的分页读**（含旧压缩 hidden / 索引裁剪 trimmed 行）。
 *
 * 与 `listTimelineMessages` 同一视图口径，但只取一页；UI 的完整历史面板用它，
 * 不再 `readContextHistory` 一次性拿整份 timeline。
 */
export function listTimelinePage(sessionId: string, opts: MessagePageOptions = {}): Promise<MessagePage> {
  return listMessagesPage(sessionId, { ...opts, includeHidden: true });
}

/**
 * **DisplayView**：用户 / 手机 / 分叉看到的视图（D1 / E5 / D11 的唯一读法收口）。
 *
 * ## 规则
 *
 * - 时间线里**出现过 `kind="switch"` 的 epoch** ⇒ 返回完整时间线（旧段全部保留）；
 * - 否则 ⇒ 与 `listMessages` **逐条相同**（默认读法不变，灰度期零行为差异）。
 *
 * ## 为什么需要它（而不是各处自己判断）
 *
 * `session.get` 与 `fork` 原来读 `listMessages`（= 模型投影）。引入 switch 之后，
 * 那个视图只剩最后一段：手机上少一段、分叉丢掉换段前的全部消息，而且**没有任何报错**。
 * D11 把「兼容判据全绿」设成打开 `segmentEpochs` 的门禁，这个函数就是那条门禁的对象。
 *
 * ## 成本（已知并接受）
 *
 * 没有 switch 时会读两遍（时间线一次 + 投影一次）。这是**故意**的：
 * 投影路径上有很多既有语义（工具调用回填、hidden 过滤、limit 语义、日志镜像合并），
 * 在这里重写一遍等于制造第二套实现。两个调用点（手机 `session.get` / 分叉）都不是
 * 逐 token 的热路径；等 P0-3 真正产生 switch 时，再把「检测+投影」折成一趟。
 *
 * ## 为什么判据必须看时间线
 *
 * `applyContextCutoff` 只保留**最新** marker，更早的 switch marker 在投影视图里不存在。
 * 拿投影视图判断 = 换段后第一次压缩就把 switch 事实弄丢。
 *
 * ## R3（2026-12）：为什么它仍是**显式整份读**
 *
 * 调用方要的是**整条有序序列**：`session.get`（手机/远程快照）与 `fork-index`
 * 的绝对下标要从第 0 条数起 —— 分页 API 给不出「绝对位置」，改成回调流式等于
 * 要求调用方跨页自己维护下标（把分页语义复制一份）。因此这里保留整份读，并把它
 * 在契约上明确成 **full-view API**：
 * - 不在逐 token 的热路径上（两个调用点都是低频用户动作）；
 * - `limit` 只裁返回值，**不减少**这两趟读的成本（已知取舍，记录在此）；
 * - 列表/首屏等新读者必须用 `listMessagesPage` / `listTimelinePage`。
 */
export function listDisplayMessages(sessionId: string, limit?: number): Message[] {
  const timeline = listTimelineMessages(sessionId);
  if (!hasSwitchEpoch(timeline as unknown as ContextEpochMessageLike[])) {
    return listMessages(sessionId, limit);
  }
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
    return timeline.slice(-Math.floor(limit));
  }
  return timeline;
}

// ========== DisplayView 分页（2026-12：fork / 手机不再整份物化） ==========

/**
 * ## 为什么要有分页版 DisplayView（以及它和 `listDisplayMessages` 的关系）
 *
 * `listDisplayMessages` 是**显式整份读**：它先把整条时间线读成数组（判断有没有
 * `switch` epoch），没有 switch 时再读一遍模型投影。两个生产调用点（分叉 / 手机
 * `session.get`）因此都会把整会话正文搬进渲染进程 —— 大会话上就是 OOM 根因。
 *
 * 这里把它拆成两件**有界**的事：
 *
 * 1. `resolveDisplayViewShape`：只用 `listTimelinePage` 分页扫描时间线（每页 ≤500），
 *    判定「有没有 switch epoch」并选出最新 epoch —— **不保留整份数组**；
 * 2. 按形态读**一页**：有 switch 读时间线（旧段全保留），没有 switch 读模型投影
 *    （最新 marker + cutoff 之后，排除 excluded / hidden）—— 与 `listDisplayMessages`
 *    逐条同源。
 *
 * ### 为什么不直接用 `context_epochs` 派生索引判断
 *
 * 它是**派生表**：只在打开完整历史/审计时投影，`performSegmentSwitch` 同步写 marker
 * 时不写库。拿它判「有没有 switch」会把「刚换段但还没投影」的会话判成没有 ——
 * 而读侧一旦判错就是**静默丢段**（D11 的原始缺陷形态）。时间线 marker 才是权威。
 *
 * ### 代价（已知并接受）
 *
 * 没有 switch 时判定要扫完整条时间线（分页、内存 O(页)）。这是正确性要求：
 * `switch` 可能比最新 `compact` 更早（换段后还会继续压缩），只看到最新 epoch
 * 判断不出来。扫描是**只读 marker 元数据**的流式扫描，不留正文数组。
 */
export interface DisplayViewPageOptions {
  /** 本页最多几条（1..500，缺省 50；与会话分页同一套夹取） */
  limit?: number;
  /** 向上翻页游标：只取严格早于 `(beforeTimestamp, beforeId)` 的显示视图元素 */
  beforeTimestamp?: number;
  beforeId?: string;
  /** 是否带上工具调用（分叉复制需要；手机列表也需要） */
  includeToolCalls?: boolean;
}

/** DisplayView 的一页（`view` 说明这一页来自哪个视图，供日志/判据区分） */
export interface DisplayViewPage extends MessagePage {
  view: "timeline" | "model";
}

/** 显示视图形态（内部）：决定分页走时间线还是模型投影 */
interface DisplayViewShape {
  view: "timeline" | "model";
  /**
   * 显示视图元素数（时间线行数 / 投影后条数）。
   *
   * `null` = **本调用不需要**（懒算）：`listDisplayMessagesPage` 只读一页时，引擎那页
   * 自带 `total`，不必为"总数"额外先探一页；需要 total 的调用方（分叉/下标换算）
   * 自己走 `displayViewTotal` 补一次有界探测。这样"已知 no 的手机读"才是真的 1 页。
   */
  total: number | null;
  /** 模型投影的最新 epoch marker；null = 没有 epoch 或 cutoff fail-open */
  marker: Message | null;
  /** 模型投影的 cutoff 消息坐标（marker 存在时才有效） */
  cutoffTimestamp: number;
  cutoffId: string;
  /** epoch 声明要从投影尾部排除的 id（异常形态；正常为空） */
  excludedIds: Set<string>;
}

/**
 * 视图扫描的页大小 = 引擎硬上限；扫描只保留边界与 marker，不保留消息数组。
 *
 * 不导出：`= MAX_MESSAGE_PAGE_LIMIT` 这种**别名导出**会被 knip 的 duplicates 棘轮
 * 记成"同一导出两个名字"（实测 9→10）。相等关系由 H8-LIMIT 从**源码 + 运行时常量**
 * 两侧钉住（`MAX_MESSAGE_PAGE_LIMIT === 500` 且本行必须是那个别名）。
 */
const DISPLAY_VIEW_SCAN_LIMIT = MAX_MESSAGE_PAGE_LIMIT;

/**
 * 已知 no + 缓存 epoch 时，量投影尾部**最多**读多少行（审计点 5）。
 *
 * 这条路径不需要再扫**时间线**（0 页），但它仍要从最新可见行往回找到 cutoff
 * 才能算投影长度 —— 这是 **O(尾部)** 而不是 O(会话)。两道上界：
 * 1. `epoch.keptCount`（写 epoch 时就知道保留了多少条）+ excluded + 2；
 * 2. 旧数据没有 keptCount 时用这个硬上界；超过即 **fail-open 到完整可见集合**
 *    （宁可多看到，也不拿错误的 cutoff 裁视图）。
 *
 * 所以对外**不能**宣称"有 epoch 的会话也是 0 页可见行扫描"：时间线扫描是 0 页，
 * 可见行扫描是 `ceil(尾部/500)` 页且被上面两道界夹住（见 DF-EPOCH-BOUND 判据）。
 */
const DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS = 100_000;

function messagePosCompare(
  a: { timestamp?: number; id?: string },
  b: { timestamp?: number; id?: string },
): number {
  const at = Number(a.timestamp ?? 0);
  const bt = Number(b.timestamp ?? 0);
  if (at !== bt) return at - bt;
  const ai = String(a.id ?? "");
  const bi = String(b.id ?? "");
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

function pageCursorOf(message: { timestamp?: number; id?: string }): {
  beforeTimestamp: number;
  beforeId: string;
} {
  return { beforeTimestamp: Number(message.timestamp ?? 0), beforeId: String(message.id ?? "") };
}

/**
 * **索引-only 的 negative 结论与权威日志对账**（审计点：false-no 的窄窗口）。
 *
 * 扫描读的是索引。若索引落后于日志（例如 marker 已追加进 JSONL、索引写失败），
 * 单看索引会得出"没有 switch"——这个结论**不能落库**，否则按模型投影读会静默藏掉旧段。
 *
 * ## 为什么只读尾部 64 条不够（2026-12 复核的残余缺口）
 *
 * 只看尾部只能发现**刚写进日志、索引还没跟上**的 marker。一个**更早**的 switch marker
 * （在尾部窗口之外）如果没进索引，尾部扫描既看不到 marker、最新 id 也可能完全一致 ⇒
 * 旧实现会落 no ⇒ 静默丢段。所以 negative 结论变成"可落库"还必须有**全历史覆盖证明**：
 *
 * 1. 权威日志**可读且非空**（读不到 / 没有日志能力的主机沿用旧行为：索引是唯一可用源）；
 * 2. 尾部最新 id 与索引最新 id 一致（否则索引已明显落后）；
 * 3. 日志**活记录总数**与索引总行数一致（总数是"全历史被索引覆盖"的廉价充分证据；
 *    不一致 ⇒ 索引可能漏了某条旧记录，含旧 marker ⇒ unknown，不落库）。
 *
 * 第 3 条意味着大会话首次解析要多扫一遍日志（只算 id / 不保留正文）；这是**一次**
 * 的代价 —— 结论落库后不再重复。正确性 > 省一次扫描：宁可 unknown 重扫，也不落假 no。
 */
async function authoritativeDisplayDivergence(
  sessionId: string,
  indexNewest: DisplayToken | null,
  indexTotal: number | null,
): Promise<{ kind: "agree" } | { kind: "diverged" } | { kind: "switch"; epoch: ContextEpoch }> {
  try {
    await flushSessionLogWrites(sessionId);
    /*
     * 取日志路径本身失败 = 这个宿主**没有日志能力**（端口-only / 单测环境），索引是
     * 唯一数据源 —— 沿用旧行为（agree）；否则会把这些会话永久钉在 unknown、
     * 每次读都重扫。日志存在但**读失败**则是另一回事：不能证明覆盖 ⇒ 见下。
     */
    let tail: Awaited<ReturnType<typeof readSessionLogTail>>;
    try {
      tail = await readSessionLogTail(sessionId, { maxMessages: 64 });
    } catch (e) {
      if (isSessionLogVersionError(e)) return { kind: "diverged" };
      return { kind: "agree" };
    }
    if (!tail.readable) return { kind: "diverged" }; // 存在但读不出：不能证明覆盖
    const records = tail.messages;
    for (const record of records) {
      const epoch = readContextEpochOf(record as unknown as ContextEpochMessageLike);
      if (epoch?.kind === "switch") return { kind: "switch", epoch };
    }
    if (records.length === 0) return { kind: "agree" }; // 空日志：没有可与索引对账的权威内容
    const last = records[records.length - 1] as { id?: unknown };
    const logNewestId = typeof last.id === "string" ? last.id : "";
    if (!logNewestId) return { kind: "diverged" }; // 日志有内容但读不出版本坐标 ⇒ 无法证明
    if (!indexNewest) return { kind: "diverged" }; // 日志有内容、索引一条都没有
    if (logNewestId !== indexNewest.id) return { kind: "diverged" }; // 索引落后于日志

    /*
     * 全历史覆盖证明（见函数头）。索引总数拿不到 ⇒ 无法证明 ⇒ 不落 negative。
     */
    if (indexTotal === null || !Number.isFinite(indexTotal)) return { kind: "diverged" };
    let logCount = tail.totalCount;
    if (logCount === null) {
      const full = await countSessionLogLiveMessages(sessionId);
      if (!full.readable) return { kind: "diverged" };
      logCount = full.count;
    }
    if (logCount !== Math.max(0, Math.floor(indexTotal))) return { kind: "diverged" };
    return { kind: "agree" };
  } catch {
    /* 对账过程本身读失败：无法证明全历史覆盖 ⇒ 安全方向是 unknown（绝不落 no） */
    return { kind: "diverged" };
  }
}

/**
 * 只在 `unknown` 时走一次的**时间线扫描**（有界分页，不物化整会话）。
 *
 * - 任意 `kind="switch"` ⇒ `{hasSwitch:"yes"}`；
 * - 否则按 `createdAt / seq / 位置` 选最新 epoch（与 `listTimelineMessages` +
 *   `hasSwitchEpoch` 同一份口径），并把它的**元数据**交回（供落库缓存）；
 * - 结论为 no 时再与权威日志尾部对账：日志里有 switch ⇒ yes；索引明显落后 ⇒
 *   `unverifiable`（调用方不落库）。
 */
async function scanTimelineForDisplayFacts(sessionId: string): Promise<{
  hasSwitch: "no" | "yes";
  latestEpoch: ContextEpoch | null;
  newest: DisplayToken | null;
  unverifiable?: boolean;
}> {
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let indexFromEnd = 0;
  let best: { epoch: ContextEpoch; indexFromEnd: number } | null = null;
  /** 扫描时**最新一条**消息的坐标（页内升序 ⇒ 第一页最后一行） */
  let newest: DisplayToken | null = null;
  /** 索引侧总行数（含 hidden/trimmed；与日志活记录总数对账用） */
  let indexTotal: number | null = null;

  for (;;) {
    const page = await listTimelinePage(sessionId, { limit: DISPLAY_VIEW_SCAN_LIMIT, ...cursor });
    const items = page.items;
    if (!cursor && items.length > 0) {
      const last = items[items.length - 1];
      newest = { timestamp: Number(last.timestamp ?? 0), id: String(last.id) };
      indexTotal = Number.isFinite(page.total) ? Number(page.total) : null;
    }
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const message = items[i];
      const epoch = readContextEpochOf(message as unknown as ContextEpochMessageLike);
      indexFromEnd += 1;
      if (!epoch) continue;
      if (epoch.kind === "switch") {
        return { hasSwitch: "yes", latestEpoch: epoch, newest };
      }
      const newer =
        !best ||
        epoch.createdAt > best.epoch.createdAt ||
        (epoch.createdAt === best.epoch.createdAt && epoch.seq > best.epoch.seq) ||
        (epoch.createdAt === best.epoch.createdAt &&
          epoch.seq === best.epoch.seq &&
          indexFromEnd < best.indexFromEnd);
      if (newer) best = { epoch, indexFromEnd };
    }
    if (!page.hasMore || items.length === 0) break;
    cursor = pageCursorOf(items[0]);
  }
  /**
   * 索引扫描的 negative 结论必须与权威日志对账后才允许落库（见上）。
   * `switch` ⇒ 权威日志里就有换段 marker，按 yes 落库（正向证据）；
   * `diverged` ⇒ 索引落后，返回 `unverifiable`，由调用方保持 unknown、不写库。
   */
  const verdict = await authoritativeDisplayDivergence(sessionId, newest, indexTotal);
  if (verdict.kind === "switch") return { hasSwitch: "yes", latestEpoch: verdict.epoch, newest };
  return {
    hasSwitch: "no",
    latestEpoch: best?.epoch ?? null,
    newest,
    unverifiable: verdict.kind === "diverged",
  };
}

/**
 * 把缓存里的最新 epoch 变回 **marker 消息**（视图要渲染它的正文）。
 *
 * 先问镜像（O(1)）；取不到就在**可见行**里找 —— 但**必须有界**（2026-12 复核）：
 *
 * - 正常形态 marker 就在投影尾部（`keptCount + excluded + 2` 行内，与下面量 cutoff
 *   的预算同一口径）；镜像 miss / marker 被隐藏 / 被裁剪时，旧实现会从最新一路翻到
 *   会话开头（500k 会话 = 1000 页）—— 而且**每一次**已知 no + 有 epoch 的读都重来一遍。
 * - 现在预算内找不到、且**还没翻到最老一页** ⇒ 返回 `unverifiable`：调用方 fail-open
 *   到完整时间线（宁可多看到，也不拿一个找不到的 cutoff 裁视图），不落 no、不做全扫。
 * - 预算内翻到头都没有 ⇒ `missing`（marker 确实不在可见集合里），沿用旧的
 *   "没有可用 epoch" 处理（模型视图 = 完整可见集合，同样不裁视图）。
 */
type EpochMarkerLookup =
  | { kind: "found"; message: Message }
  | { kind: "missing" }
  | { kind: "unverifiable" };

async function materializeEpochMarker(sessionId: string, epoch: ContextEpoch): Promise<EpochMarkerLookup> {
  const mirrored = getMessage(epoch.epochId);
  if (mirrored) return { kind: "found", message: mirrored };
  const rowBudget =
    epoch.keptCount > 0
      ? Math.min(
          DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS,
          epoch.keptCount + epoch.excludedMessageIds.length + 2,
        )
      : DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS;
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let seen = 0;
  for (;;) {
    const page = await listMessagesPage(sessionId, { limit: DISPLAY_VIEW_SCAN_LIMIT, ...cursor });
    const found = page.items.find((m) => m.id === epoch.epochId);
    if (found) return { kind: "found", message: found };
    seen += page.items.length;
    if (!page.hasMore || page.items.length === 0) return { kind: "missing" };
    /*
     * 预算用尽但还有更老的行：marker 可能被隐藏/裁剪（可见分页永远读不到它）或真的
     * 不在尾部 —— 两种都不能用"全扫"回答。交给调用方 fail-open 到时间线。
     */
    if (seen >= rowBudget) return { kind: "unverifiable" };
    cursor = pageCursorOf(page.items[0]);
  }
}

/** 懒算 DisplayView 总长（只有 `shape.total === null` 的调用方才会真的多读一页） */
async function displayViewTotal(sessionId: string, shape: DisplayViewShape): Promise<number> {
  if (shape.total !== null) return shape.total;
  const probe =
    shape.view === "timeline"
      ? await listTimelinePage(sessionId, { limit: 1 })
      : await listMessagesPage(sessionId, { limit: 1 });
  return probe.total;
}

/**
 * 读出会话的 **DisplayView 形态**（有界分页，不物化整会话）。
 *
 * ## 2026-12 根因修复：先问**持久化的会话事实**，只有 unknown 才扫时间线
 *
 * 旧实现每次都分页扫完整条时间线证明"没有 switch"（20k 条 = 40 页；500k 条 = 1000 页）。
 * 现在三态（`display-state.ts`）：
 * - `yes` ⇒ 直接按完整时间线（旧段全保留）；
 * - `no`  ⇒ **0 页时间线扫描**；有 epoch 缓存时仍按有界可见行扫描算投影尾部
 *   （见 `DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS`：`ceil(尾部/500)` 页，不宣称 0 页）；
 * - `unknown`（老库/还没算过）⇒ 这里扫描**一次**，结果落库；并发读由单飞共享。
 *
 * 正确性不依赖落库成功：写失败只会让下次再扫一次，不会把 yes 变成 no。
 */
async function resolveDisplayViewShape(
  sessionId: string,
  opts: { needTotal?: boolean; __retry?: number } = {},
): Promise<DisplayViewShape> {
  const needTotal = opts.needTotal !== false;
  const retry = opts.__retry ?? 0;
  const facts = await resolveSessionDisplayFacts(sessionId, () =>
    scanTimelineForDisplayFacts(sessionId),
  );

  /*
   * **验证 no 的 token**（审计点 3）：扫描之后可能又发生了换段，而 marker 一旦写入
   * 就会成为最新消息 ⇒ 当前最新 > token。只在需要 total 的路径做这次 1 页探测；
   * `listDisplayMessagesPage` 的首屏由它自己用刚读的那一页验证（见那里），
   * 从而"已知 no 的手机读"仍然只有 1 页。
   *
   * token 失效 ⇒ 事实回到 unknown 并重新解析（最多一次）。第二次仍失效说明
   * 扫描期间持续有写入：直接按**时间线**读（超集，绝不隐藏旧段）。
   */
  if (facts.hasSwitch === "no" && needTotal) {
    const probe = await listMessagesPage(sessionId, { limit: 1 });
    const newest = probe.items.length > 0
      ? { timestamp: Number(probe.items[probe.items.length - 1].timestamp ?? 0), id: probe.items[probe.items.length - 1].id }
      : null;
    if (!tokenCovers(facts.verifiedThrough, newest)) {
      if (retry === 0) {
        resetSessionDisplayFacts(sessionId);
        return resolveDisplayViewShape(sessionId, { ...opts, __retry: 1 });
      }
      return {
        view: "timeline",
        total: needTotal ? (await listTimelinePage(sessionId, { limit: 1 })).total : null,
        marker: null,
        cutoffTimestamp: 0,
        cutoffId: "",
        excludedIds: new Set(),
      };
    }
  }

  if (facts.hasSwitch === "yes") {
    /*
     * 已知 yes：时间线视图。total 只在调用方真的需要时才探一页 ——
     * `listDisplayMessagesPage` 的那一页自带 total，不必为形态多读一次。
     */
    return {
      view: "timeline",
      total: needTotal ? (await listTimelinePage(sessionId, { limit: 1 })).total : null,
      marker: null,
      cutoffTimestamp: 0,
      cutoffId: "",
      excludedIds: new Set(),
    };
  }

  let best: { epoch: ContextEpoch; marker: Message } | null = null;
  if (facts.latestEpoch) {
    const lookup = await materializeEpochMarker(sessionId, facts.latestEpoch);
    if (lookup.kind === "found") {
      best = { epoch: facts.latestEpoch, marker: lookup.message };
    } else if (lookup.kind === "unverifiable") {
      /*
       * marker 在预算内找不到、又没翻到头（隐藏/裁剪/镜像 miss 的大会话）：
       * 不拿悬空 cutoff 裁视图，也不做全扫 —— fail-open 到完整时间线（超集，不丢段）。
       */
      return {
        view: "timeline",
        total: needTotal ? (await listTimelinePage(sessionId, { limit: 1 })).total : null,
        marker: null,
        cutoffTimestamp: 0,
        cutoffId: "",
        excludedIds: new Set(),
      };
    }
  }

  const noEpochShape: DisplayViewShape = {
    view: "model",
    total: null,
    marker: null,
    cutoffTimestamp: 0,
    cutoffId: "",
    excludedIds: new Set(),
  };
  if (!best) {
    const total = needTotal ? (await listMessagesPage(sessionId, { limit: 1 })).total : null;
    return { ...noEpochShape, total };
  }

  /**
   * 量出模型投影的尾部：从最新往回数到 cutoff（含），同时数出投影要排除的 id。
   *
   * 只数不存：这一步的驻留是「一页可见行 + 三个计数」，与会话长度无关。
   * `best.epoch` 来自持久化缓存时同样成立（epoch 元数据就是投影依据）。
   *
   * **上界**（审计点 5）：正常情况下 keptCount 就是 cutoff 之后保留的条数，
   * 所以数到那里必然已经见到 cutoff；旧数据没有 keptCount 时用硬上界。
   * 超过上界仍未见到 cutoff ⇒ 不再继续扫，直接 fail-open 到完整可见集合
   * （绝不拿一个猜出来的 cutoff 裁视图）。
   */
  const tailRowBudget =
    best.epoch.keptCount > 0
      ? Math.min(
          DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS,
          best.epoch.keptCount + best.epoch.excludedMessageIds.length + 2,
        )
      : DISPLAY_VIEW_EPOCH_SCAN_MAX_ROWS;
  let visibleCursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let visibleTotal = 0;
  let tailCount = 0;
  let excludedInTail = 0;
  let markerInTail = 0;
  let cutoffMessage: Message | null = null;
  for (;;) {
    const page = await listMessagesPage(sessionId, { limit: DISPLAY_VIEW_SCAN_LIMIT, ...visibleCursor });
    if (!visibleCursor) visibleTotal = page.total;
    const items = page.items;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const message = items[i];
      tailCount += 1;
      if (message.id === best.marker.id) markerInTail += 1;
      if (best.epoch.excludedMessageIds.includes(message.id)) excludedInTail += 1;
      if (message.id === best.epoch.cutoffMessageId) {
        cutoffMessage = message;
        break;
      }
    }
    if (cutoffMessage) break;
    if (tailCount >= tailRowBudget) break;
    if (!page.hasMore || items.length === 0) break;
    visibleCursor = pageCursorOf(items[0]);
  }

  if (!cutoffMessage) {
    /* cutoff 不在可见集合里：applyContextCutoff 走 fail-open ⇒ 投影 = 完整可见行 */
    return { ...noEpochShape, total: visibleTotal };
  }

  return {
    view: "model",
    total: Math.max(0, 1 + tailCount - excludedInTail - markerInTail),
    marker: best.marker,
    cutoffTimestamp: Number(cutoffMessage.timestamp ?? 0),
    cutoffId: cutoffMessage.id,
    excludedIds: new Set(best.epoch.excludedMessageIds),
  };
}

/**
 * **后台回填**：把老库（缺状态行）的会话逐个解析一次 DisplayView 事实。
 *
 * ## 为什么它只是优化（正确性不依赖它）
 *
 * `listDisplayMessagesPage` 首读 unknown 时会自己扫描 + 落库；回填只是把这些
 * 「第一次」提前到后台，让用户点开老会话时不再扫。**没跑过回填也绝不算 no**。
 *
 * ## 为什么是有界/可续跑
 *
 * 每个会话一次有界时间线扫描（≤500/页，不物化数组）。`display_state.list_unknown`
 * 只返回"还没解析"的会话，解析成功的行落库后自然从该列表消失 ⇒ 天然可续跑，
 * 不需要额外的游标表。每轮只处理 `maxSessions` 个（调用方按空闲窗口决定），
 * 单个失败只留日志、不阻塞其它会话。
 */
export async function backfillDisplayViewFacts(
  options: { maxSessions?: number } = {},
): Promise<{ supported: boolean; scanned: number; failed: number; unresolved: number }> {
  const maxSessions = Math.max(1, Math.floor(Number(options.maxSessions) || 100));
  /**
   * `scanned` 只统计**真的留下了可证明事实**的会话。
   *
   * 旧实现把 `resolveSessionDisplayFacts` 返回的每一个会话都算 `scanned` —— 包括
   * `unverifiable`（索引/日志对不上，故意不落库）和**落库失败**（写命令失败）的会话。
   * 它们仍留在 `display_state.list_unknown` 里，下一轮还会被返回：计数器却宣称"扫过了"，
   * 调度方看到 `scanned` 满额就以为这一片已经处理完。现在这类会话计入 `unresolved`，
   * 并且用独立的 `attempts` 预算兜住 —— 否则它们会在一轮里被反复重试到死循环。
   */
  let scanned = 0;
  let failed = 0;
  let unresolved = 0;
  let attempts = 0;
  for (;;) {
    const page = await listUnknownDisplaySessions(Math.min(50, maxSessions - attempts));
    if (!page.supported) return { supported: false, scanned, failed, unresolved };
    if (page.sessionIds.length === 0) break;
    for (const sessionId of page.sessionIds) {
      if (attempts >= maxSessions) return { supported: true, scanned, failed, unresolved };
      attempts += 1;
      try {
        const facts = await resolveSessionDisplayFacts(sessionId, () =>
          scanTimelineForDisplayFacts(sessionId),
        );
        /*
         * 落库是 fire-and-forget：`resolve` 返回已知事实 ≠ 行真的写进去了。回填的
         * 唯一产物就是"这一行"，所以必须回读一次确认；读不到/仍是 unknown ⇒ unresolved，
         * 下一轮会再试（它还在 list_unknown 里，这正是续跑机制）。
         */
        const persisted = facts.hasSwitch === "unknown" ? null : await fetchPersistedSessionFacts(sessionId);
        if (persisted && persisted.hasSwitch !== "unknown") scanned += 1;
        else unresolved += 1;
      } catch (e) {
        failed += 1;
        console.warn(`[DisplayState] 回填会话 ${sessionId} 失败（下次再试，不影响读）：`, e);
      }
    }
    if (attempts >= maxSessions) break;
  }
  return { supported: true, scanned, failed, unresolved };
}

/**
 * 模型投影（无 switch + 有 epoch）的一页：`[marker, ...cutoff 之后的可见行]`。
 *
 * 分页方向与引擎一致（从新到旧）。marker 是投影的**第一条**，所以它只会在
 * 「翻到最老那页」时出现；本函数在触达 cutoff 后把它补在页首（时间升序）。
 */
async function readProjectedModelPage(
  sessionId: string,
  shape: DisplayViewShape,
  opts: DisplayViewPageOptions,
): Promise<MessagePage> {
  const marker = shape.marker as Message;
  const limit = pageLimitOf(opts.limit);
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  if (opts.beforeTimestamp !== undefined) {
    if (opts.beforeId === undefined) {
      throw new MessagePageError("contract", "分页游标必须同时给 beforeTimestamp 与 beforeId");
    }
    cursor = { beforeTimestamp: opts.beforeTimestamp, beforeId: opts.beforeId };
  }
  /* 游标就是 marker：视图没有更早的元素 */
  if (cursor && cursor.beforeId === marker.id) {
    return { items: [], hasMore: false, oldestTimestamp: null, total: shape.total ?? 0 };
  }
  const cutoffPos = { timestamp: shape.cutoffTimestamp, id: shape.cutoffId };
  /**
   * 游标已经到 cutoff（或更老）：投影里更早的元素**只剩 marker**。
   *
   * 为什么不能交给引擎游标继续翻：marker 的 timestamp 是 `cutoffTs - 1` 之外还可能是
   * 「比 cutoff 更新」的物理位置（例如 fixture 里 marker 时间戳在 cutoff 之后），
   * 引擎的 `before` 游标翻不到它 —— 投影把它挪到了视图最前，必须由这里补。
   */
  if (cursor && messagePosCompare(
    { timestamp: cursor.beforeTimestamp, id: cursor.beforeId },
    cutoffPos,
  ) <= 0) {
    return {
      items: [marker],
      hasMore: false,
      oldestTimestamp: Number(marker.timestamp ?? 0),
      total: shape.total ?? 0,
    };
  }

  const newestFirst: Message[] = [];
  let reachedStart = false;
  let markerIncluded = false;
  while (newestFirst.length < limit) {
    const fetchLimit = Math.min(
      MAX_MESSAGE_PAGE_LIMIT,
      Math.max(limit - newestFirst.length + shape.excludedIds.size + 1, 1),
    );
    const page = await listMessagesPage(sessionId, {
      limit: fetchLimit,
      includeToolCalls: opts.includeToolCalls === true,
      ...(cursor ?? {}),
    });
    const items = page.items;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const message = items[i];
      if (message.id === shape.cutoffId) {
        /* cutoff 是投影尾部的第一条：本页到此为止（它自己被 excluded 时也不进视图） */
        reachedStart = true;
        if (!shape.excludedIds.has(message.id) && newestFirst.length < limit) {
          newestFirst.push(message);
        }
        break;
      }
      if (messagePosCompare(message, cutoffPos) < 0) {
        /* 已经越过 cutoff：更老的可见行都不在投影里 */
        reachedStart = true;
        break;
      }
      if (message.id === marker.id || shape.excludedIds.has(message.id)) continue;
      newestFirst.push(message);
      if (newestFirst.length >= limit) break;
    }
    if (reachedStart || newestFirst.length >= limit) break;
    if (!page.hasMore || items.length === 0) {
      reachedStart = true;
      break;
    }
    cursor = pageCursorOf(items[0]);
  }

  /* marker 是投影的第一条：翻到起点且本页还有位置时补在最前（升序） */
  if (reachedStart && newestFirst.length < limit) {
    newestFirst.push(marker);
    markerIncluded = true;
  }
  newestFirst.reverse();
  return {
    items: newestFirst,
    /* 到起点后仍未发出 marker（本页被 cutoff 一条填满）⇒ 更早的方向还有 */
    hasMore: reachedStart ? !markerIncluded : true,
    oldestTimestamp: newestFirst.length > 0 ? Number(newestFirst[0].timestamp ?? 0) : null,
    total: shape.total ?? 0,
  };
}

async function readDisplayViewPageWithShape(
  sessionId: string,
  shape: DisplayViewShape,
  opts: DisplayViewPageOptions,
): Promise<MessagePage> {
  if (shape.view === "timeline") return listTimelinePage(sessionId, opts);
  if (!shape.marker) return listMessagesPage(sessionId, opts);
  return readProjectedModelPage(sessionId, shape, opts);
}

/**
 * **DisplayView 的分页读**（fork / 手机 `session.get` 的唯一历史读法）。
 *
 * 语义与 `listDisplayMessages(sessionId, limit)` 的尾页一致：
 * - 有 `switch` epoch ⇒ 完整时间线（旧段不丢）；
 * - 没有 ⇒ 模型投影（最新 marker + cutoff 之后），与 `listMessages` 同源；
 * - `limit` 仍取「最后 N 条」；`hasMore` 由分页边界如实给出，不靠行数猜。
 *
 * 返回**只有这一页**；调用方要更早的历史时带上一页最旧一条的 `(timestamp,id)` 作游标。
 */
export async function listDisplayMessagesPage(
  sessionId: string,
  opts: DisplayViewPageOptions = {},
): Promise<DisplayViewPage> {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new MessagePageError("contract", "listDisplayMessagesPage 需要非空 sessionId");
  }
  /* 先校验 limit/游标（与 listMessagesPage 同一套契约，失败不静默） */
  pageLimitOf(opts.limit);
  if (opts.beforeId !== undefined && opts.beforeTimestamp === undefined) {
    throw new MessagePageError("contract", "分页游标必须同时给 beforeTimestamp 与 beforeId");
  }

  /*
   * **已知 no 的快路（0 次时间线扫描，且只有 1 页消息读）**：审计后的契约要求 no 带
   * 扫描时最新消息的 token；这里用**本次要读的那一页**来验证：
   * - 首屏（无游标）：页内最后一行就是会话最新消息；比 token 新 ⇒ 扫描后换过段，
   *   事实失效，清掉后走完整解析；
   * - 有游标：页最新 ≠ 会话最新，无法验证 ⇒ 不走快路（交给带探测的完整解析）。
   * 有 epoch 缓存时不走快路（投影要 marker/cutoff，下面按形状算）。
   */
  if (opts.beforeTimestamp === undefined) {
    const quick = await fetchPersistedSessionFacts(sessionId);
    if (quick && quick.hasSwitch === "no" && !quick.latestEpoch) {
      const page = await listMessagesPage(sessionId, opts);
      const newest = page.items.length > 0
        ? {
            timestamp: Number(page.items[page.items.length - 1].timestamp ?? 0),
            id: page.items[page.items.length - 1].id,
          }
        : null;
      if (tokenCovers(quick.verifiedThrough, newest)) {
        return { ...page, view: "model" };
      }
      resetSessionDisplayFacts(sessionId);
    }
  }

  const shape = await resolveDisplayViewShape(sessionId, { needTotal: false });
  const page = await readDisplayViewPageWithShape(sessionId, shape, opts);
  return { ...page, view: shape.view };
}

/** 升序枚举的选项 */
export interface DisplayViewAscendingOptions {
  /**
   * 只枚举 `[0, maxIndex)`（缺省 = 整个显示视图）。
   *
   * 分叉用它把「复制到这一轮结束」变成**有界前缀**：先给
   * `messageIndex + 1 + 一页余量`，不够再由调用方追加。
   */
  maxIndex?: number;
  /** 页大小（缺省 500；夹在 1..500） */
  pageLimit?: number;
  /** 是否带上工具调用（分叉复制需要；缺省 false，列表扫描不需要） */
  includeToolCalls?: boolean;
}

export interface DisplayViewAscendingResult {
  /** 显示视图总长（元素个数） */
  total: number;
  /** 实际交给 visit 的条数（≤ maxIndex） */
  visited: number;
  /** 两趟合计读了多少页（诊断/判据用） */
  pages: number;
  /** visit 是否主动叫停（返回 false） */
  stopped: boolean;
}

/**
 * **按时间升序、分页**把 DisplayView 交给调用方（fork 复制专用）。
 *
 * ## 为什么是两趟（引擎只有「从新到旧」的 keyset）
 *
 * 复制的插入顺序必须与源会话一致（同毫秒消息靠 id 排，倒序复制会改变顺序）。
 * 引擎分页只有 `before` 游标，所以：
 * 1. 第一趟倒序扫描，只记**每页的游标与条数**（内存 O(页数)，不是 O(条数)）；
 * 2. 第二趟按「最老页 → 最新页」重读每页，升序交给 `visit` —— 每页 ≤500，
 *    任意时刻驻留不超过一页。
 *
 * ## 视图语义与 `listDisplayMessages` 一致
 *
 * - switch ⇒ 时间线（含 hidden/旧段）；
 * - 无 switch、无 epoch ⇒ 可见行；
 * - 无 switch、有 epoch ⇒ `[marker, ...cutoff 之后]`（排除 excluded 与 hidden）。
 *
 * @returns 实际枚举条数；`visit` 返回 `false` 可提前叫停（分叉到下一轮 user 为止）。
 */
export async function forEachDisplayMessageAscending(
  sessionId: string,
  visit: (items: Message[], indexStart: number) => boolean | void,
  options: DisplayViewAscendingOptions = {},
): Promise<DisplayViewAscendingResult> {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new MessagePageError("contract", "forEachDisplayMessageAscending 需要非空 sessionId");
  }
  const pageLimit = pageLimitOf(options.pageLimit === undefined ? MAX_MESSAGE_PAGE_LIMIT : options.pageLimit);
  const shape = await resolveDisplayViewShape(sessionId, { needTotal: true });
  const total = shape.total ?? 0;
  const rawMax = options.maxIndex === undefined ? total : Math.floor(Number(options.maxIndex));
  const target = Math.max(0, Math.min(Number.isFinite(rawMax) ? rawMax : total, total));
  const result: DisplayViewAscendingResult = { total, visited: 0, pages: 0, stopped: false };
  if (target === 0) return result;

  const emit = (items: Message[], indexStart: number): boolean => {
    if (items.length === 0) return true;
    result.visited += items.length;
    return visit(items, indexStart) !== false;
  };

  /* 模型投影的 marker 是视图第 0 条：先发它，再按升序发尾部 */
  const hasMarker = shape.marker !== null;
  if (hasMarker) {
    if (!emit([shape.marker as Message], 0)) {
      result.stopped = true;
      return result;
    }
  }
  const tailTarget = target - (hasMarker ? 1 : 0);
  if (tailTarget <= 0) return result;

  const reader = shape.view === "timeline" ? listTimelinePage : listMessagesPage;
  const cutoffPos = { timestamp: shape.cutoffTimestamp, id: shape.cutoffId };
  const reject = (message: Message): boolean => {
    if (!hasMarker) return false;
    if (message.id === (shape.marker as Message).id) return true;
    if (shape.excludedIds.has(message.id)) return true;
    return messagePosCompare(message, cutoffPos) < 0;
  };

  /**
   * 第一趟：倒序扫到「投影的起点」（时间线 = 扫到底；模型投影 = 扫到 cutoff），
   * 只记游标与每页可计入的条数。
   */
  const chunks: Array<{ cursor?: { beforeTimestamp: number; beforeId: string }; count: number }> = [];
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let sawCutoff = false;
  const scanOpts = { limit: pageLimit, includeToolCalls: options.includeToolCalls === true };
  for (;;) {
    const page = await reader(sessionId, { ...scanOpts, ...(cursor ?? {}) });
    result.pages += 1;
    let count = 0;
    for (let i = page.items.length - 1; i >= 0; i -= 1) {
      const message = page.items[i];
      if (hasMarker && message.id === shape.cutoffId) {
        sawCutoff = true;
        if (!reject(message)) count += 1;
        break;
      }
      if (reject(message)) continue;
      count += 1;
    }
    chunks.push({ cursor, count });
    if (sawCutoff) break;
    if (!page.hasMore || page.items.length === 0) break;
    cursor = pageCursorOf(page.items[0]);
  }

  /**
   * 第二趟：从最老页开始升序重读；总共只发 `tailTarget` 条（前缀语义）。
   * 每页最多驻留 `pageLimit` 条，发完即弃。
   */
  let emitted = 0;
  for (let k = chunks.length - 1; k >= 0; k -= 1) {
    const chunk = chunks[k];
    if (emitted >= tailTarget) break;
    if (chunk.count === 0) continue;
    const page = await reader(sessionId, { ...scanOpts, ...(chunk.cursor ?? {}) });
    result.pages += 1;
    const accepted: Message[] = [];
    for (const message of page.items) {
      if (reject(message)) continue;
      accepted.push(message);
    }
    const keep = Math.min(chunk.count, tailTarget - emitted);
    if (keep <= 0) continue;
    const kept = accepted.slice(0, keep);
    if (!emit(kept, (hasMarker ? 1 : 0) + emitted)) {
      result.stopped = true;
      return result;
    }
    emitted += kept.length;
  }
  return result;
}

/**
 * 一批 id 在 DisplayView 里的**绝对下标**（分叉的「窗口下标 → 会话内下标」用）。
 *
 * 只读页面、不建数组：`index = total - 1 - (从新往旧数到它时的位置)`。
 * 找不到的 id 不出现在 `indices` 里（调用方据此走保守回退）。
 */
export async function findDisplayViewIndices(
  sessionId: string,
  ids: readonly string[],
): Promise<{ total: number; indices: Map<string, number> }> {
  const wanted = new Set(ids.filter((id) => typeof id === "string" && id.length > 0));
  const shape = await resolveDisplayViewShape(sessionId, { needTotal: true });
  const total = await displayViewTotal(sessionId, shape);
  const indices = new Map<string, number>();
  if (total === 0 || wanted.size === 0) return { total, indices };
  let positionFromEnd = 0;
  let opts: DisplayViewPageOptions = { limit: DISPLAY_VIEW_SCAN_LIMIT };
  for (;;) {
    const page = await readDisplayViewPageWithShape(sessionId, shape, opts);
    const items = page.items;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const message = items[i];
      if (wanted.has(message.id) && !indices.has(message.id)) {
        indices.set(message.id, total - 1 - positionFromEnd);
      }
      positionFromEnd += 1;
    }
    if (indices.size >= wanted.size) break;
    if (!page.hasMore || items.length === 0) break;
    opts = { limit: DISPLAY_VIEW_SCAN_LIMIT, ...pageCursorOf(items[0]) };
  }
  return { total, indices };
}

/**
 * 显示视图里 `timestamp >= 基准` 的条数（分叉下标回退路径用）。
 *
 * 时间线/投影都按时间升序，所以倒序扫到第一条更旧的就可以停；找不到就全扫。
 */
export async function countDisplayViewAtOrAfter(
  sessionId: string,
  timestamp: number,
): Promise<{ total: number; count: number }> {
  const shape = await resolveDisplayViewShape(sessionId, { needTotal: true });
  const total = await displayViewTotal(sessionId, shape);
  if (total === 0) return { total: 0, count: 0 };
  let count = 0;
  let opts: DisplayViewPageOptions = { limit: DISPLAY_VIEW_SCAN_LIMIT };
  for (;;) {
    const page = await readDisplayViewPageWithShape(sessionId, shape, opts);
    const items = page.items;
    let done = false;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const at = Number(items[i].timestamp ?? 0);
      if (at < timestamp) {
        done = true;
        break;
      }
      count += 1;
    }
    if (done || !page.hasMore || items.length === 0) break;
    opts = { limit: DISPLAY_VIEW_SCAN_LIMIT, ...pageCursorOf(items[0]) };
  }
  return { total, count };
}

/**
 * **记忆提取源**的选择器（P0-1 / 24 §0.2②）：取"模型视图"与"完整时间线"里**更完整的那个**。
 *
 * ## 为什么是纯函数、由调用方把两份列表传进来
 *
 * 提取器住在 `llm/index.ts`，而那些用例用 `vi.spyOn(MessageStorage, "listMessages")`
 * 喂夹具 —— spy 只拦得住**经模块对象的属性访问**。如果这里自己调 `listMessages`，
 * 十来个既有夹具会全部失效（它们会看到空时间线 ⇒ 提取器直接早退）。
 * 把"选哪一份"抽成纯函数，调用点仍然走 `MessageStorage.xxx(...)`（spy 生效），
 * 规则本身也能被单测直接钉住。
 *
 * ## 规则
 *
 * - 时间线更长 ⇒ 用时间线（含压缩前原文 / 被索引裁剪的行）；
 * - 否则用模型视图（没有压缩时两者逐条相同，与改前**零差异**）。
 */
export function pickExtractionMessages<T>(visible: readonly T[], timeline: readonly T[]): readonly T[] {
  return timeline.length > visible.length ? timeline : visible;
}

/**
 * 索引里被**上下文压缩**隐藏（`hidden = 1`）的消息 id 集合。
 *
 * ## `hidden` 这一列被两条语义相反的路径共用，而它们的读处置必须相反
 *
 * | 路径 | `hidden = 1` 的含义 | 读路径应当 |
 * | --- | --- | --- |
 * | 上下文压缩（`deleteMessagesByIds`） | 这条消息**从上下文里移除** | 排除（否则"压缩了 840 条、token 一点没降"） |
 * | 索引裁剪（`trimIndexedMessages`） | 行**留在库里**满足 `message_feedback` 的外键 | **保留**（"被裁的历史仍读得到"是裁剪的前提） |
 *
 * 第 44 轮之前，两者的区别只能靠**进程内记账**表达（`trimmedIndexIds`），
 * 于是重启后就分不清：不排除 → 用户看不到自己的历史（SLOG-6/SLOG-8 实测 12 条变 3 条）；
 * 一刀切排除 → 压缩失效（那个著名死循环）。真正的解法是把它变成库里的事实，
 * 所以引擎现在把裁剪写成 `hidden = 1, trimmed = 1`，
 * 而**镜像的 `hiddenIds()` 只返回 `hidden=1 && trimmed≠1` 的那些** ——
 * 这里因此不需要任何进程内状态，也不需要"事后减掉裁剪那批"的第二段逻辑。
 */
function hiddenMessageIds(sessionId: string, hydrate = true): Set<string> {
  // 迁移期分流：走 Rust 时**必须**用镜像的 hidden 集合 ——
  // 索引里的 hidden 状态是权威（软删除行只在索引里），用旧库那份会把已压缩的消息**复活**
  // （见 listMessagesMerged 的注释：那正是"压缩了 840 条、上下文一点没小"的机制）。
  const routed = rustMessageSource(sessionId, hydrate);
  const out = new Set<string>();
  if (routed?.messages) {
    for (const id of routed.messages.hiddenIds(sessionId)) out.add(id);
  }
  /**
   * 叠加**本进程刚隐藏过**的 id（第 39 轮）。
   *
   * ## 为什么必须有这一层（这就是用户报的那个 bug）
   *
   * `rustMessageSource()` 的规则是"镜像未加载完不路由"，而压缩发生在**使用中** ——
   * 那一刻镜像可能正好没加载完（或已被内存预算逐出）。此时上面的分支拿不到任何
   * hidden id，于是合并阶段会把日志里那些**已被软删除**的消息整批加回来：
   *
   *   · 压缩说"移除 840 条"，下一次读又回来 840 条 → 上下文 token 一点没降；
   *   · 每次迭代重新压缩（LLM 摘要白烧），最后硬停"请开启新对话"。
   *
   * 所以把"本进程隐藏过的 id"记在内存里当**权威补充**：只要这次 hide 是我们做的，
   * 读路径立刻就能看见它，不必等镜像重新加载。
   * （裁剪那一路**不写**这里 —— 它的隐藏会被引擎的 `trimmed` 列标出来，
   *   镜像的 `hiddenIds()` 已经把它排除在外了。）
   */
  for (const id of localHiddenIds.get(sessionId) ?? []) {
    out.add(id);
  }
  if (out.size > 0) return out;
  /**
   * B 态（端口在 rust）：**不再碰旧库**。
   *
   * 旧库在 rust 模式下刻意不存在，这里原来靠 `tryGetDatabase()` 拿到 null 再返回空集 ——
   * 结果一样，但"是否该读旧库"这件事没有被表达出来（那句 `tryGetDatabase()` 看起来
   * 像一次正常的回退尝试）。两态门控把语义写清楚：B 态直接返回本进程的权威集合。
   */
  return out;
}

/**
 * ## 这里原来有一段"被索引裁剪隐藏的 id"的**进程内**记账（第 20 轮），第 44 轮已删除
 *
 * 它存在的理由是：`hidden = 1` 被"上下文压缩"与"索引裁剪"两条语义相反的路径共用，
 * 而读路径对两者的处置必须相反（一个排除、一个保留）。当时只能靠"这次隐藏是谁做的"
 * 在内存里记一笔来区分 —— **只在同一个进程里成立**：重启后两者在库里重新变得一模一样，
 * 于是要么历史消失、要么压缩失效。
 *
 * 现在引擎把裁剪写成 `hidden = 1, trimmed = 1`（见 `messages_delete` 的 `trim` 参数），
 * 区别成了**库里的持久事实**，镜像的 `hiddenIds()` 直接读它。
 * 所以这段记账、它的容量上限、以及"事后从 hiddenIds 里减掉裁剪那批"的第二段逻辑
 * 一起删掉了 —— 少一套需要维护、且只在特定生命周期内成立的中间状态。
 */

/**
 * 会话日志的内存镜像（由 hydrateSessionLog 填充）—— **有界尾部窗口 + 显式 partial**。
 *
 * ## 历史（为什么它曾经不能加界，以及现在为什么可以）
 *
 * 稳定性审计第 ④ 节点名过它（`message.ts:704`）：每个被访问过的会话的**全部正文**常驻。
 * 第 63 轮的结论是"不能按预算逐出" —— 因为 `listMessages` 是同步合并读，被索引裁剪
 * （`hidden = 1, trimmed = 1`）的行只存在于日志那一侧；逐出后读者会**少看到一截**，
 * 而当时的读路径（`store.loadMessages`）只在结果为空时才补读，非空变少没有任何信号。
 *
 * WS2/WS3 之后前提变了：UI 的首屏/翻页改走 `listMessagesPage`（引擎分页，不经过本缓存），
 * 本缓存只剩"同步合并兜底 / agent / fork 等内部读"。所以现在按 WS4 的要求加界，
 * 同时把"不完整"显式表达出来（见下）。
 *
 * ## 三条硬约束（缺一不可）
 *
 * 1. **单会话按条数 + 字节截尾**：只保留最新 `MAX_LOG_MESSAGES_PER_SESSION`（500）条，
 *    且按 UTF-16 上界估算不超过 `MAX_LOG_CACHE_BYTES`（64MB），更早的正文直接释放；
 * 2. **全局 LRU**：所有会话合计超过 64MB 时逐出最久未被读的**整份**会话（本次正在
 *    读/写的那一份永不在本次操作中被逐出，即"non-active"才逐出）；
 * 3. **绝不说"全量"**：被截尾的会话 `sessionLogCachePartial(sessionId) === true`，
 *    `logCacheStats()` 给出保留条数/日志总数/占用字节。`sessionLogReadState` 仍是
 *    三态（hydrated / pending / failed），partial 是**第二个维度**：
 *    `hydrated + partial` = "读过，但只有尾部"。
 *
 * ## 为什么截尾不会制造"假的到底了"
 *
 * - `totalCount` 记的是**日志里的真实条数**（截尾前），所以 `logLiveMessageCount` 仍返回
 *   真实条数而不是尾部条数：维护对账与 `store` 的"还有更多"不会被截尾骗成"到底了"；
 * - partial 时额外保留**全量 id 列表**（只有字符串，不含正文）：`rebuildSessionFts` 的
 *   `keep_ids` 用它保住老行的全文索引，不会因为缓存只有尾部就把它们当孤儿删掉；
 * - 需要完整正文的内部读者（fork / 手机 `session.get` / 导出等）**必须改走分页 API**，
 *   或在读之前检查 `sessionLogCachePartial`。只拿 `sessionLogReadState === "hydrated"`
 *   当作"全文已就绪"是**不成立的**（这正是本条要求显式 partial 的原因）。
 *
 * ## 记账口径
 *
 * 正文按 UTF-16 上界（`length * 2`），工具调用/附件/元数据按 JSON 文本上界，另加每会话
 * 固定对象开销。真实上界是 `max(64MB, 单条最大消息 + id 表)`：单条就超预算时保留它，
 * 否则每次打开都要重新读（与 `attachmentContentCache` 同一条取舍）。
 *
 * `releaseSessionLogCache()` 仍然只释放"会话已删除、可证明没有读者"的会话；
 * 预算逐出是另一条路径（LRU），两者都不改变日志文件本身。
 */
export const MAX_LOG_CACHE_BYTES = 64 * 1024 * 1024;

/** 单会话最多保留多少条正文（更早的标 partial，由分页 API 读） */
export const MAX_LOG_MESSAGES_PER_SESSION = 500;

export interface SessionLogCacheStats {
  /** 当前驻留的会话数 */
  entries: number;
  /** 正文 + id 表的 UTF-16 上界估算 */
  bytes: number;
  budgetBytes: number;
  /** 实际保留的正文条数（所有会话） */
  messagesRetained: number;
  /** 日志里的真实条数（含未保留正文的头部） */
  messagesTotal: number;
  /** 被截尾的会话数（`sessionLogCachePartial` 为真的那些） */
  partialEntries: number;
  /** 全局 LRU 已逐出的会话数 */
  evictions: number;
  maxMessagesPerSession: number;
}

type SessionLogMessages = Awaited<ReturnType<typeof readSessionMessages>>["messages"];
type SessionLogRecord = SessionLogMessages[number];

interface SessionLogCacheEntry {
  /** 实际驻留的尾部窗口 */
  messages: SessionLogMessages;
  /** 日志里的真实条数（截尾前；`logLiveMessageCount` 用它） */
  totalCount: number;
  /** partial 时的全量 id（保 FTS keep_ids / 诊断）；完整驻留时为 null */
  allIds: string[] | null;
  bytes: number;
  partial: boolean;
}

const cachedLogMessages = new Map<string, SessionLogCacheEntry>();
let logCacheBytes = 0;
let logCacheEvictions = 0;
let logCacheBudgetBytes = MAX_LOG_CACHE_BYTES;

function utf16BytesOf(value: unknown): number {
  return typeof value === "string" ? value.length * 2 : 0;
}

function jsonBytesOf(value: unknown): number {
  if (value === undefined || value === null) return 0;
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text.length * 2 : 0;
  } catch {
    return 0; // 不可序列化（理论上的循环引用）按 0 记，绝不让记账把读路径弄崩
  }
}

/** 单条日志记录的内存上界估算（正文 / 推理 / 工具结果是量级大头） */
function estimateLogRecordBytes(rec: SessionLogRecord): number {
  const r = rec as unknown as Record<string, unknown>;
  let bytes = 64; // 对象头 + 固定标量键
  bytes += utf16BytesOf(r.id) + utf16BytesOf(r.role) + utf16BytesOf(r.content);
  bytes += utf16BytesOf(r.reasoning) + utf16BytesOf(r.model) + utf16BytesOf(r.status);
  bytes += jsonBytesOf(r.toolCalls) + jsonBytesOf(r.generatedFiles);
  bytes += jsonBytesOf(r.retrievedSources) + jsonBytesOf(r.metadata) + jsonBytesOf(r.attachments);
  return bytes;
}

function logIdBytesOf(id: string): number {
  return id.length * 2 + 24;
}

function idListBytes(ids: readonly string[]): number {
  let bytes = 0;
  for (const id of ids) bytes += logIdBytesOf(id);
  return bytes;
}

/**
 * 把一组消息收敛成"尾部窗口"（按条数与字节双上限）。
 *
 * `totalCount` 是**日志里的真实条数**（调用方给；append/update 时由既有 entry 推算），
 * `allIdsHint` 是 partial entry 已经持有的全量 id（避免每次 append 都重建）。
 */
function buildLogCacheEntry(
  source: SessionLogMessages,
  totalCount: number,
  allIdsHint: string[] | null = null,
  /**
   * 强制标 partial（调用方明确知道"窗口没有覆盖整份日志"）。
   *
   * 2026-12（L2）新增：尾部读取不再整扫，`totalCount` 可能来自索引计数，正好等于窗口条数 ——
   * 只按 `messages.length < totalCount` 判会把"只有尾部"误判成"完整驻留"。
   */
  forcePartial = false,
): SessionLogCacheEntry {
  if (totalCount <= 0) {
    return { messages: [], totalCount: 0, allIds: null, bytes: 0, partial: false };
  }
  if (source.length === 0) {
    // 尾部被删空但日志里还有未驻留的头部：仍是 partial（不许把"没正文"说成"完整"）
    return {
      messages: [],
      totalCount,
      allIds: allIdsHint,
      bytes: allIdsHint ? idListBytes(allIdsHint) : 0,
      partial: true,
    };
  }
  const maxKeep = Math.min(source.length, MAX_LOG_MESSAGES_PER_SESSION);
  /** source 可能只是尾部窗口（allIdsHint 给出时），只能按 source 的长度取窗口 */
  const allIdsForBudget =
    allIdsHint ??
    (source.length > MAX_LOG_MESSAGES_PER_SESSION
      ? source.map((m) => String((m as { id?: unknown }).id ?? ""))
      : null);
  const idBytes = allIdsForBudget ? idListBytes(allIdsForBudget) : 0;
  const bodyBudget = Math.max(0, logCacheBudgetBytes - idBytes);
  let start = source.length;
  let bodyBytes = 0;
  for (let i = source.length - 1; i >= source.length - maxKeep; i--) {
    const b = estimateLogRecordBytes(source[i]);
    // 最新一条无论多大都保留（否则每次打开都重读）；更早的按预算截断
    if (start < source.length && bodyBytes + b > bodyBudget) break;
    bodyBytes += b;
    start = i;
  }
  const messages = source.slice(start);
  const partial = forcePartial || messages.length < totalCount;
  /**
   * ⚠️ 只有**真正持有全量 id**（`allIdsHint`）时才写 `allIds`。
   *
   * 旧代码在"partial 但没有 hint"时用 `source.map(id)` 补一份 —— 那在"窗口就是全量"的
   * 调用里是对的，但 2026-12 起尾部读取拿不到全量 id，补出来的只是**最后 500 个**，
   * `fts.rebuild` 会把未驻留的历史当孤儿删掉。未知就保持 `null`（调用方据此跳过 FTS 对齐）。
   */
  const allIds = partial ? allIdsForBudget : null;
  const bytes = bodyBytes + (allIds ? idListBytes(allIds) : 0);
  return { messages, totalCount, allIds, bytes, partial };
}

/** 命中即"最新使用"（Map 迭代序 = 插入序，删了再插即移到末尾） */
function touchLogCacheEntry(sessionId: string): SessionLogCacheEntry | undefined {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry) return undefined;
  cachedLogMessages.delete(sessionId);
  cachedLogMessages.set(sessionId, entry);
  return entry;
}

/** 全局 LRU：逐出最久未读的整份会话；`protectSessionId`（本次读写的那份）永不逐出 */
function evictLogCache(protectSessionId?: string): void {
  while (logCacheBytes > logCacheBudgetBytes && cachedLogMessages.size > 1) {
    const oldest = cachedLogMessages.keys().next().value as string | undefined;
    if (oldest === undefined || oldest === protectSessionId) break;
    const dropped = cachedLogMessages.get(oldest);
    if (!dropped) break;
    cachedLogMessages.delete(oldest);
    logCacheBytes -= dropped.bytes;
    logCacheEvictions++;
  }
}

function storeLogCacheEntry(sessionId: string, entry: SessionLogCacheEntry): void {
  const prev = cachedLogMessages.get(sessionId);
  if (prev) logCacheBytes -= prev.bytes;
  cachedLogMessages.delete(sessionId);
  cachedLogMessages.set(sessionId, entry);
  logCacheBytes += entry.bytes;
  evictLogCache(sessionId);
}

/** 丢弃一份驻留（删除/重载/清空共用；只做记账，不改读取状态） */
function dropLogCacheEntry(sessionId: string): SessionLogCacheEntry | undefined {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry) return undefined;
  cachedLogMessages.delete(sessionId);
  logCacheBytes -= entry.bytes;
  return entry;
}

/**
 * 该会话的缓存是否**只是尾部窗口**（更早历史未驻留）。
 *
 * 只在 `sessionLogReadState(sessionId) === "hydrated"` 时有意义：
 * `true` = 读过日志、但只保留了尾部；需要完整历史的读者必须走分页 API。
 * 没有缓存（pending/failed）时返回 `false` —— 那不是"完整"，是"还没读"。
 */
export function sessionLogCachePartial(sessionId: string): boolean {
  return cachedLogMessages.get(sessionId)?.partial === true;
}

/** 日志缓存的有界性诊断（测试/维护用） */
export function logCacheStats(): SessionLogCacheStats {
  let messagesRetained = 0;
  let messagesTotal = 0;
  let partialEntries = 0;
  for (const entry of cachedLogMessages.values()) {
    messagesRetained += entry.messages.length;
    messagesTotal += entry.totalCount;
    if (entry.partial) partialEntries++;
  }
  return {
    entries: cachedLogMessages.size,
    bytes: logCacheBytes,
    budgetBytes: logCacheBudgetBytes,
    messagesRetained,
    messagesTotal,
    partialEntries,
    evictions: logCacheEvictions,
    maxMessagesPerSession: MAX_LOG_MESSAGES_PER_SESSION,
  };
}

/**
 * 测试用：临时缩小预算（默认恢复 64MB）并立即按新预算收敛。
 *
 * 不为测试真分配 64MB；预算语义（逐出/边界）与生产完全同一段代码。
 */
export function __setSessionLogCacheBudgetForTests(bytes?: number): void {
  logCacheBudgetBytes = bytes === undefined ? MAX_LOG_CACHE_BYTES : Math.max(1, Math.floor(bytes));
  evictLogCache();
}

/**
 * 写穿日志镜像：本进程新写/更新的行必须立刻出现在镜像里。
 *
 * 2026-11 语义定稿（ADR-0001 D-1）后这条不再影响「被裁历史」的可见性
 * （默认列表按 trimmed 过滤、完整历史显式 listTimelineMessages），
 * 但仍然是「本回合刚写的 assistant/tool 行能不能被下一次上下文重建读到」的前提。
 */
function noteLogMirrorWrite(sessionId: string, message: Record<string, unknown>): void {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry) return;
  const idx = entry.messages.findIndex((m) => String(m.id) === String(message.id));
  if (idx < 0) {
    /**
     * 尾部窗口里没有这个 id：有两种可能，**不能都当成新增**。
     *
     * - `allIds` 里有它 ⇒ 这是一条**未驻留头部的老消息被更新**（编辑/回写/迁移）：
     *   真实条数不变（否则 `logLiveMessageCount` 会越更新越大）；把新版本放进窗口后
     *   按 timestamp 重新排序（与 `readSessionMessages` 同一口径），它通常会因太旧再次
     *   落出窗口 —— 没关系，索引里是新值，下次 hydrate 也会读到新值。
     * - 不在 `allIds` 里（或本来就完整驻留）⇒ 确实是新增：真实条数 +1。
     */
    const knownHeadId = entry.allIds?.includes(String(message.id)) === true;
    const appended = [...entry.messages, message as unknown as SessionLogRecord];
    if (knownHeadId) {
      appended.sort((a, b) => ((a as { timestamp?: number }).timestamp ?? 0) - ((b as { timestamp?: number }).timestamp ?? 0));
    }
    storeLogCacheEntry(
      sessionId,
      buildLogCacheEntry(
        appended,
        knownHeadId ? entry.totalCount : entry.totalCount + 1,
        entry.allIds,
      ),
    );
    return;
  }
  const previous = entry.messages[idx];
  const nextMessages = entry.messages.slice();
  nextMessages[idx] = { ...previous, ...message } as SessionLogRecord;
  const delta = estimateLogRecordBytes(nextMessages[idx]) - estimateLogRecordBytes(previous);
  if (entry.bytes + delta <= logCacheBudgetBytes) {
    // 快路径：只覆盖一条，按差值记账（不重算整个窗口）
    storeLogCacheEntry(sessionId, {
      ...entry,
      messages: nextMessages,
      bytes: Math.max(0, entry.bytes + delta),
    });
  } else {
    // 正文变大到越过预算：重新按尾部窗口收敛
    storeLogCacheEntry(
      sessionId,
      buildLogCacheEntry(nextMessages, entry.totalCount, entry.allIds),
    );
  }
}

/** 第 91 波：索引不可用只提示一次（数据库致命时否则每次读都刷一行） */

/**
 * 从日志镜像里按 id 取一条消息（索引不可用时的兜底，也是 `updateMessage` 的兜底基准）。
 *
 * ## ⚠️ 第 103+ 轮：这里原来**手挑 8 个字段**，是"权威副本里字段静默丢失"的第二个入口
 *
 * 旧实现只搬 `id / role / content / timestamp`（外加条件性的 `reasoning / model / status /
 * toolCalls`）—— 于是 `generatedFiles`、`retrievedSources`、`hidden`、`trimmed`、
 * **`attachments`**、**`metadata`** 全都不在返回值里。
 *
 * 两个后果，都不是理论：
 * 1. `getMessage` 的日志兜底（本文件 `:1370` 与 `:1388`）返回的消息**少字段** ——
 *    "从日志读回来的那条消息"和"从索引读回来的那条消息"形状不同，
 *    而只有前者在索引不可用时才被用到（越需要兜底，兜底越残缺）；
 * 2. `updateMessage` 曾把它当**读-改-写基准**：基准里没有的字段，新追加的那一行就没有 ——
 *    因为日志是权威、读路径是"日志覆盖索引"、重建方向按日志落库，那些字段就被**永久抹掉**。
 *
 * 所以现在**逐字段对齐 `JsonlMessageRecord`**（写侧 `appendSessionMessage` 的字段清单与
 * `session-jsonl.ts` 的 serializer 是同一份定义）：一个字段只要写进了权威日志，
 * 就必须能从这里原样读回来。新增日志字段时**两边一起改**。
 *
 * 不进 Message 的三个字段（写在这里以免下一个人以为是漏了）：
 * - `v`：行格式版本，读侧已校验（不是消息数据）；
 * - `sessionId`：`Message` 没有这个字段（会话归属由调用方按 id 查，见 `currentSessionIdForMessage`）；
 * - `deleted`：墓碑行在 `readSessionMessages` 里就被丢掉了，镜像里不可能有。
 */
/** 一条权威日志记录 → `Message`（`logMirrorMessage` 与分页兜底共用同一份字段清单） */
function logRecordToMessage(rec: any): Message {
  return {
    id: rec.id,
    role: rec.role,
    content: typeof rec.content === "string" ? rec.content : "",
    timestamp: rec.timestamp ?? Date.now(),
    ...(rec.reasoning ? { reasoning: rec.reasoning } : {}),
    ...(rec.model ? { model: rec.model } : {}),
    ...(rec.status ? { status: rec.status } : {}),
    ...(rec.toolCalls ? { toolCalls: rec.toolCalls } : {}),
    ...(rec.generatedFiles ? { generatedFiles: rec.generatedFiles } : {}),
    ...(rec.retrievedSources ? { retrievedSources: rec.retrievedSources } : {}),
    // 压缩/裁剪标记：与写侧同一条约定（只写/只带非 0 值，读侧一律 ?? 0）
    // ⚠️ 第 184 波存储审计 S2：判定**共用** `session-jsonl.ts` 的 `hiddenFlagOf` / `trimmedFlagOf`
    ...(hiddenFlagOf(rec) ? { hidden: hiddenFlagOf(rec) } : {}),
    ...(trimmedFlagOf(rec) ? { trimmed: trimmedFlagOf(rec) } : {}),
    ...(rec.attachments ? { attachments: rec.attachments } : {}),
    ...(rec.metadata ? { metadata: rec.metadata } : {}),
  } as Message;
}

export function logMirrorMessage(sessionId: string, id: string): Message | null {
  const entry = touchLogCacheEntry(sessionId);
  if (!entry) return null;
  const rec: any = entry.messages.find((m) => m.id === id);
  if (!rec) return null;
  return logRecordToMessage(rec);
}

/**
 * 从**已 hydrate 的权威日志镜像**里取最后 `limit` 条（有界窗口，不新读文件）。
 *
 * ## 为什么需要它（而不是在这里再读一遍日志）
 *
 * `listMessagesPage` 读的是 SQLite 索引。索引是**可重建的查询索引**：被索引裁剪
 * （`hidden=1, trimmed=1`）的行仍在库里，所以正常情况下分页读得到；但"索引被整体
 * 清空 / 崩溃丢掉写入、权威日志还在"是一种真实形态（`LOGLAG-1` 守的就是它）。
 * 旧读路径靠 `listMessages` 的"索引 + 日志合并"救回来，而分页读不能为了这个场景
 * 退回整会话读 —— 于是这里提供一个**页大小**的日志尾部投影。
 *
 * ## 契约（三态，不许含糊）
 *
 * - 日志**没 hydrate** → `null`（"不知道"，调用方必须继续等 hydrate 或如实报读不到）；
 * - hydrate 了 → 最后 `limit` 条（可能为空数组 = 日志确实没有消息）。
 *
 * 返回的是**已存在镜像的切片**：不复制整份数组、不触发任何 IO、不做全量投影。
 */
export function listLogMirrorTail(
  sessionId: string,
  limit = DEFAULT_MESSAGE_PAGE_LIMIT,
  opts: { includeHidden?: boolean; includeToolCalls?: boolean } = {},
): Message[] | null {
  const mirror = touchLogCacheEntry(sessionId)?.messages;
  if (!mirror) return null;
  const n = pageLimitOf(limit);
  const includeHidden = opts.includeHidden === true;
  const includeToolCalls = opts.includeToolCalls === true;
  const picked: any[] = [];
  // 从尾部往前收集 n 条可见行，再反转回时间升序 —— 只碰这一页，不复制整份镜像
  for (let i = mirror.length - 1; i >= 0 && picked.length < n; i--) {
    const rec: any = mirror[i];
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.deleted === true) continue;
    if (!includeHidden && isCompressedHidden(rec)) continue;
    if (!includeHidden && trimmedFlagOf(rec) !== 0) continue;
    picked.push(rec);
  }
  picked.reverse();
  const attachmentsByMessage =
    picked.length > 0 ? attachmentsForSessionFromMirror(sessionId) : undefined;
  return picked.map((rec) => {
    const msg = logRecordToMessage(rec);
    if (includeToolCalls && (!msg.toolCalls || msg.toolCalls.length === 0)) {
      const cached = toolCallCache.get(msg.id);
      if (cached && cached.length > 0) msg.toolCalls = cached;
    }
    if (msg.attachments && msg.attachments.length > 0) return msg;
    const atts = attachmentsByMessage?.get(msg.id);
    return atts && atts.length > 0 ? { ...msg, attachments: atts } : msg;
  });
}

/**
 * `updateMessage` 的**读-改-写基准**：索引（活的那一份）为主，日志镜像补它给不出的字段。
 *
 * ## 为什么以索引为主（第 103+ 轮）
 *
 * 它以前是 `logMirrorMessage(...) ?? safeGetMessage(...)` —— 镜像优先。两个问题：
 *
 * 1. **镜像天生陈旧**：`cachedLogMessages` 的唯一写入者是 `hydrateSessionLog`（进会话时读一次），
 *    写路径从不更新它。于是"进会话之后被更新过很多次的正文"，在镜像里还是**进会话那一刻的版本**；
 *    下一次带别的字段的更新（例如 `updateMessage(id, { reasoning })`）会把**旧正文**
 *    当成现存快照写进权威日志 —— 权威副本回退，索引再被裁就永久回退（后写者胜）。
 * 2. **镜像是字段被削过的**（见 `logMirrorMessage` 的长注释）：附件这类"住在索引里的字段"
 *    在镜像里根本没有，`{ ...base, ...update }` 于是把它们抹掉。
 *
 * ## 为什么不是裸的 `safeGetMessage(id) ?? logMirrorMessage(...)`（这一条是刻意的）
 *
 * 因为索引**也有它给不出的字段**：`metadata` 不在消息行的列投影里
 * （`MessageRow` / `MirrorMessageRow` 都没有它，`attachments` 则住在另一张表里）——
 * 这些字段**只有日志镜像有**。裸的 `??` 会在"以索引为基准"时把它们从权威副本里删掉，
 * 把一种字段丢失换成另一种。所以这里按**字段**取主次：
 * 索引给得出的字段以索引为准（它是活的），索引给不出的字段由镜像补上。
 *
 * ## 与 `storageUnavailable()` 的关系（原有语义一字不改）
 *
 * 索引不可用时**根本不去读索引**（那是"往已崩的存储上反复撞"的形态），此时基准完全由
 * 日志镜像承担 —— 兜底路径照旧可用，且不会因为索引抛错而崩（`safeGetMessage` 本身也 try/catch）。
 */
function updateMessageBaseline(sessionId: string, id: string): Message | null {
  const mirrored = logMirrorMessage(sessionId, id);
  const indexed = storageUnavailable() ? null : safeGetMessage(id);
  if (!indexed) return mirrored;
  if (!mirrored) return indexed;
  /**
   * 展开顺序 = 主次：`...mirrored` 在前、`...indexed` 在后。
   *
   * ⚠️ 这里依赖"索引对象**不会**带着 `undefined` 的键"（`messageRowToMessage` 用条件展开，
   * 不给可选字段留 `undefined`）—— 否则那一行会反向擦掉镜像里补上的值。
   * 唯一的例外是 `attachments`：`attachmentsFromMirror` 的元素**确实**带
   * `content: undefined` / `preview: undefined` / `path: undefined`（那是刻意的懒加载投影），
   * 整组替换会把日志里更完整的那一份换成窄的 → 所以它单独按 id 合并。
   */
  return {
    ...mirrored,
    ...indexed,
    attachments: mergeAttachments(mirrored.attachments, indexed.attachments),
  } as Message;
}

/**
 * 附件列表合并：**按 id**，索引那侧**确实提供了**的字段优先，镜像补它给不出的字段。
 *
 * ## 为什么不能整组替换（这是实测抓到的一条真丢数据）
 *
 * 索引侧的附件视图是**刻意窄的**：`attachmentsFromMirror` 只投影元数据列、`content` 一律留空；
 * 而写侧 `writeAttachmentsViaPort` 在"这次没有正文"时**连同 `preview` 一起不提供**
 * （`...(hasContent ? { content, preview } : {})`）。于是同一条附件在两边的字段集**不一样**：
 * 日志那份可能带 `preview`，索引那份没有。整组替换 ⇒ 更新一次消息就把 `preview`
 * 从权威副本里抹掉（实测：`D11-4` 当场变红）。
 *
 * 判据沿用本仓库那条既有约定：**`undefined` = 未提供 = 保持原值**（不是"清空"）。
 * 镜像里有、索引里没有的附件**保留**：日志是权威副本，索引只是可重建的投影 ——
 * 因为投影缺一行就把附件丢掉，正是这个文件要消灭的那类"读不到 ≠ 可以覆盖"。
 */
function mergeAttachments(
  mirrored: MessageAttachment[] | undefined,
  indexed: MessageAttachment[] | undefined,
): MessageAttachment[] | undefined {
  if (!indexed || indexed.length === 0) return mirrored;
  if (!mirrored || mirrored.length === 0) return indexed;
  const fromLog = new Map(mirrored.map((a) => [a.id, a]));
  const merged: MessageAttachment[] = indexed.map((att) => {
    const logSide = fromLog.get(att.id);
    if (!logSide) return att;
    const out: Record<string, unknown> = { ...(logSide as unknown as Record<string, unknown>) };
    for (const [k, v] of Object.entries(att as unknown as Record<string, unknown>)) {
      if (v === undefined) continue; // 未提供 = 保持日志那一份（见上面的约定）
      out[k] = v;
    }
    return out as unknown as MessageAttachment;
  });
  const indexedIds = new Set(indexed.map((a) => a.id));
  for (const att of mirrored) if (!indexedIds.has(att.id)) merged.push(att);
  return merged;
}

/** 在整个日志镜像里找一个消息 id 属于哪个会话（索引不可用时的兜底） */
function sessionIdFromLogMirror(messageId: string): string | null {
  // 只做只读扫描，不用 `touchLogCacheEntry`（遍历中删/插 Map 会干扰迭代）
  for (const [sessionId, entry] of cachedLogMessages) {
    if (entry.messages.some((m) => m.id === messageId)) return sessionId;
  }
  return null;
}

/* ─────────────────── 日志 → 索引：流式重建（2026-12，Agent L） ─────────────────── */

/**
 * 重建时每批 upsert 多少条。
 *
 * 与引擎的页大小（`MAX_MESSAGE_PAGE_LIMIT = 500`）同一量级但更小：重建是**后台维护**，
 * 每批之间要能把控制权交回事件循环（IPC 往返），一批 200 条 ≈ 20k 条 = 100 批。
 */
export const SESSION_INDEX_REBUILD_BATCH = 200;

export interface SessionIndexRebuildResult {
  sessionId: string;
  /** 日志读得到吗（false ⇒ `error` 非空；此时**没有**任何"重建完成"的含义） */
  readable: boolean;
  error: Error | null;
  /** 成功写进索引（含 tool_calls）的消息行数 */
  upserted: number;
  /** 按墓碑从索引里删掉的行数（`written` 回报；没有回报时是**请求数**） */
  deletedTombstones: number;
  /** 实际回调的批数 */
  batches: number;
  /** 失败的 upsert / delete 次数（>0 ⇒ 本次重建**没有**完成，不能当成成功） */
  failedWrites: number;
  /** 日志里活着的消息数（去重、去墓碑后；用于与 `messages.count` 对账） */
  totalCount: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
  /** 没有可用写入通道（端口 / `data` 不在）——"没跑"，不是"0 条" */
  skippedUnavailable: boolean;
}

/**
 * 把一条**权威日志记录**投影成 `messages.upsert_index` 的参数。
 *
 * 与 `writeIndexViaRust` 的区别是**方向**：那条是"内存里的 `Message` → 索引"，
 * 这里是"日志记录 → 索引"。两份字段清单必须对齐 `logRecordForMessage` 的白名单
 * （`hidden` / `toolCalls` / `generatedFiles` / `retrievedSources` / `metadata`）——
 * 少一个字段，重建之后那个字段就永久消失（这个文件里已经为 `hidden` / 附件 / 引用来源
 * 各付过一次代价）。
 *
 * `hidden` 一律**显式**写（0 或 1）：日志是权威，非 0 才写、读侧 `?? 0` 的约定
 * 只适用于"未提供 = 不动"；重建是"这条日志说什么，索引就该是什么"。
 * `trimmed` 刻意不传 —— 引擎的 `MessageFields` 里没有这一列（见 `session-log-bridge.ts`
 * 的同一条注释），传一个没人读的参数会让下一个人以为它生效了。
 */
function indexParamsFromLogRecord(rec: JsonlMessageRecord, sessionId: string): Record<string, unknown> {
  const r = rec as unknown as Record<string, unknown>;
  const toolCalls = Array.isArray(r.toolCalls) ? (r.toolCalls as unknown[]) : null;
  return {
    id: rec.id,
    session_id: sessionId,
    role: typeof rec.role === "string" ? rec.role : "user",
    content: typeof rec.content === "string" ? rec.content : "",
    reasoning: typeof r.reasoning === "string" ? r.reasoning : null,
    timestamp: typeof rec.timestamp === "number" && Number.isFinite(rec.timestamp) ? rec.timestamp : Date.now(),
    model: typeof r.model === "string" ? r.model : null,
    status: typeof r.status === "string" ? r.status : "done",
    generated_files: r.generatedFiles ?? null,
    retrieved_sources: r.retrievedSources ?? null,
    metadata: r.metadata ?? null,
    hidden: hiddenFlagOf(rec),
    // 未提供 = 不动（与 `upsert_index` 的 CASE WHEN 语义一致）；日志里有就必须送回去
    tool_calls: toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
  };
}

/** 结构化命令优先（`this` 必须绑在 `port.data` 上，见 `writeIndexViaRust` 第 192 波的真机教训） */
function indexWriteCaller(port: RustMessagePortLike): ((cmd: string, params: Record<string, unknown>) => Promise<unknown>) | null {
  const data = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
    execute?: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>;
  };
  if (typeof data?.command === "function") {
    return (cmd, params) => data.command!.call(port.data, cmd, params);
  }
  if (typeof data?.execute === "function") {
    return (cmd, params) => data.execute!.call(port.data, cmd, params);
  }
  return null;
}

/**
 * 从**权威日志**重建一个会话的查询索引（流式、有界、幂等）。
 *
 * ## 它修的是哪条残余
 *
 * 「索引缺失/落后 ⇒ 界面说读不到」这条兜底一直没有：唯一的重建入口
 * `session-log-bridge.ts::rebuildIndexFromSessionLogs` 会先把**每个会话的全部消息**
 * 读进一个数组（`batches: Array<{messages: [...]}>`），再一次性发给
 * `messages.rebuild_index` —— 也就是说"修索引"这件事本身要付整份日志的内存代价。
 *
 * 现在：`forEachSessionMessageBatch` 按批（≤ `SESSION_INDEX_REBUILD_BATCH`）交记录，
 * 这里逐条 `messages.upsert_index`（引擎单事务复合写：主行 + JSON 列 + tool_calls），
 * **同一时刻只驻留一批**。与日志多大无关。
 *
 * ## 语义（逐条对齐日志）
 *
 * - **后写者胜**：只写每个 id 的最后一条快照（由流式 API 保证），重复调用天然幂等；
 * - **墓碑**：最后一条记录是墓碑的 id 走 `messages.delete`（`confirm_bulk`），
 *   否则"删过的消息"会在重建后复活；
 * - **工具调用**：`tool_calls` 随 `upsert_index` 一起写（同一条 IPC），不会分叉；
 * - **写失败不静默**：`failedWrites > 0` 时 `readable` 仍为 true，但调用方必须按
 *   "本次没重建完"处理（`ensure…` 会把状态记成 `failed` 并让下一次重试）。
 *
 * ## 什么时候该调它
 *
 * - `hydrateSessionLog` 读到**大日志**（> `HYDRATE_INDEX_REBUILD_BYTES`）时后台触发一次；
 * - 索引计数为 0 而日志非空（`messages.count` 与 `logLiveMessageCount` 对不上）；
 * - 维护/诊断里的显式修复入口（`ensureSessionIndexRebuiltFromLog` 幂等去重）。
 *
 * @returns 本次重建的可核对结果（不是"成功/失败"布尔：条数、批数、失败数都要能看见）
 */
export async function rebuildSessionIndexFromLog(
  sessionId: string,
  options: { batchSize?: number; quiet?: boolean } = {},
): Promise<SessionIndexRebuildResult> {
  const out: SessionIndexRebuildResult = {
    sessionId,
    readable: true,
    error: null,
    upserted: 0,
    deletedTombstones: 0,
    batches: 0,
    failedWrites: 0,
    totalCount: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
    skippedUnavailable: false,
  };
  const port = rustMessagePort();
  const call = port ? indexWriteCaller(port) : null;
  if (!port || !call) {
    out.skippedUnavailable = true;
    return out;
  }
  let firstError: Error | null = null;
  const stream = await forEachSessionMessageBatch(
    sessionId,
    async (batch) => {
      out.batches++;
      for (const record of batch.records) {
        try {
          await call("messages.upsert_index", indexParamsFromLogRecord(record, sessionId));
          out.upserted++;
        } catch (e) {
          out.failedWrites++;
          if (!firstError) firstError = e instanceof Error ? e : new Error(String(e));
        }
      }
      if (batch.tombstones.length > 0) {
        try {
          const params = messageDeleteParams(batch.tombstones, "hard");
          const r = await call("messages.delete", params);
          const written = Number((r as { written?: unknown } | null)?.written);
          // 回报读不到时如实按"请求数"计（不把"不知道"说成 0）
          out.deletedTombstones += Number.isFinite(written) ? written : batch.tombstones.length;
        } catch (e) {
          out.failedWrites++;
          if (!firstError) firstError = e instanceof Error ? e : new Error(String(e));
        }
      }
    },
    { batchSize: options.batchSize ?? SESSION_INDEX_REBUILD_BATCH },
  );
  out.readable = stream.readable;
  out.error = stream.error ?? firstError;
  /*
   * **重建之后一律回到 unknown**（审计点 4）：索引刚从权威日志重建，重建前的
   * `has_switch=no` + token 可能来自"索引里少了 marker"的那份分叉数据 —— 继续信任它
   * 会按投影读并隐藏旧段。yes 是正向证据，reset 只是让它下次重扫一次（安全的方向）。
   */
  resetSessionDisplayFacts(sessionId);
  out.totalCount = stream.totalCount;
  out.skippedLines = stream.skippedLines;
  out.tornTailLines = stream.tornTailLines;
  out.salvagedLines = stream.salvagedLines;
  if (!stream.readable) {
    reportPersistFailure(
      "message.rebuildSessionIndexFromLog",
      stream.error ?? new Error("会话日志读取失败"),
      `会话 ${sessionId} 的索引**没有**从日志重建（日志读不出来）。这不等于「日志里没有消息」：` +
        `索引缺失期间这个会话的正文只能走日志镜像的尾部窗口。`,
    );
  } else if (out.upserted > 0) {
    /**
     * 重建只写索引，**不改日志**；镜像里那一份可能还是"重建前"的空/残缺集合
     * （`ensureLoaded` 早已就绪 ⇒ 不会再拉）。所以按需重拉一次：
     * 下次 `listMessages` 就能从索引里读到重建出来的行。
     */
    try {
      if (port.messages?.isLoaded?.(sessionId)) port.messages.reload?.(sessionId);
    } catch {
      /* 重拉失败不影响重建结果：下一次整会话加载会以索引为准 */
    }
    if (options.quiet !== true) {
      /**
       * 批量入口（`session-log-bridge` 的重建）传 `quiet: true`：它自己按**汇总**打一行。
       * 逐会话各打一行在几百个会话的启动维护里会把日志刷成瀑布（旧整批实现只打一次）。
       */
      console.log(
        `[MessageStorage] 会话 ${sessionId} 的索引已从权威日志流式重建：` +
          `${out.upserted}/${out.totalCount} 条消息、${out.batches} 批、墓碑删除 ${out.deletedTombstones} 条` +
          (out.failedWrites > 0 ? `（⚠️ ${out.failedWrites} 次写失败）` : ""),
      );
    }
  }
  return out;
}

const indexRebuildInFlight = new Map<string, Promise<SessionIndexRebuildResult>>();
const indexRebuildOutcome = new Map<string, "done" | "failed">();
const INDEX_REBUILD_OUTCOME_MAX = 256;

/** 该会话的"日志→索引重建"状态（`idle` = 没跑过；`running` = 在途；`done`/`failed` = 上一次的结论） */
export function sessionIndexRebuildState(sessionId: string): "idle" | "running" | "done" | "failed" {
  if (indexRebuildInFlight.has(sessionId)) return "running";
  return indexRebuildOutcome.get(sessionId) ?? "idle";
}

/**
 * 幂等去重的重建入口（hydrate 的大日志路径 / 维护调用）。
 *
 * 同一会话并发调用**只发一次 IO**（与 `ensureSessionLogHydrated` 同一条约定）；
 * 结论记进 `sessionIndexRebuildState`，让"重建完了没有"有个可查的答案 ——
 * 而不是让界面永远停在"读不到"。**失败不抛**（后台动作，不能打断调用方）。
 */
export function ensureSessionIndexRebuiltFromLog(sessionId: string): Promise<SessionIndexRebuildResult> {
  const existing = indexRebuildInFlight.get(sessionId);
  if (existing) return existing;
  const job: Promise<SessionIndexRebuildResult> = rebuildSessionIndexFromLog(sessionId)
    .then((result) => {
      const ok = result.readable && result.failedWrites === 0;
      indexRebuildOutcome.delete(sessionId);
      indexRebuildOutcome.set(sessionId, ok ? "done" : "failed");
      if (indexRebuildOutcome.size > INDEX_REBUILD_OUTCOME_MAX) {
        const oldest = indexRebuildOutcome.keys().next().value;
        if (oldest !== undefined) indexRebuildOutcome.delete(oldest);
      }
      return result;
    })
    .catch((e) => {
      indexRebuildOutcome.delete(sessionId);
      indexRebuildOutcome.set(sessionId, "failed");
      console.warn(`[MessageStorage] 会话 ${sessionId} 的索引重建失败（下次会重试）:`, e);
      return {
        sessionId,
        readable: false,
        error: e instanceof Error ? e : new Error(String(e)),
        upserted: 0,
        deletedTombstones: 0,
        batches: 0,
        failedWrites: 1,
        totalCount: 0,
        skippedLines: 0,
        tornTailLines: 0,
        salvagedLines: 0,
        skippedUnavailable: false,
      } satisfies SessionIndexRebuildResult;
    })
    .finally(() => {
      indexRebuildInFlight.delete(sessionId);
    });
  indexRebuildInFlight.set(sessionId, job);
  return job;
}

/** 测试隔离：清掉重建状态（生产不需要复位它） */
export function __resetSessionIndexRebuildStateForTests(): void {
  indexRebuildInFlight.clear();
  indexRebuildOutcome.clear();
}

/**
 * 日志多大时，hydrate 除了"尾部窗口"还要**后台重建索引**。
 *
 * 这个数字就是旧实现里那条"太大就说读不到"的 64 MiB 护栏。护栏本身是错的
 * （读不了 ≠ 没有数据），但它指出的**峰值**是真的；现在峰值由流式尾部窗口消掉，
 * 这个阈值改成一件**建设性**的事：超过它说明这份日志大到"索引很可能缺失/落后过"，
 * 顺手用同一份流式读把索引补上（`ensureSessionIndexRebuiltFromLog`）。
 */
const HYDRATE_INDEX_REBUILD_BYTES = 64 * 1024 * 1024;

/**
 * 把会话的追加日志读进内存镜像（进入会话时调用一次）—— **流式尾部窗口，无尺寸上限**。
 *
 * ## 2026-12（Agent L）：删掉"日志太大 ⇒ 永久读不到"
 *
 * 旧实现在这里有一条 `size > 64MiB ⇒ logReadFailures.add(sessionId); return 0`。
 * 它的动机（`readSessionMessages` 会把整份日志解析成对象）是真的，但后果不是：
 * 一旦 SQLite 索引缺失或落后（本仓真实发生过），**这个会话的正文就永久读不出来** ——
 * 界面显示"读不到"，而权威副本就在磁盘上、完整无损。用户已明确否决这种"按大小放弃"。
 *
 * 现在：
 * 1. `readSessionLogTail` **只读尾部**（EOF 附近 1 MB 起，不够再几何加倍，硬预算 16 MB；
 *    滑动窗口只留最近 500 条）—— **O(尾部)，不是 O(文件)**：201 MB / 500k 行也不再整扫；
 * 2. 超过 `HYDRATE_INDEX_REBUILD_BYTES` 时，后台用流式批重建索引
 *    （`ensureSessionIndexRebuiltFromLog`，幂等去重、失败可重试）——
 *    于是"索引缺失"从"永久读不到"变成"等一次重建就好"，且 `sessionIndexRebuildState`
 *    让调用方/诊断能查到重建进行到哪一步；
 * 3. 返回值：尾部覆盖整份日志时是**日志真实条数**；否则先用 O(1) 的 `messages.count`
 *    （索引计数，不读正文），索引也不可用时退化为窗口条数（下界）—— 缓存 entry 会
 *    **强制标 partial**，调用方的"还有更多"判据不会被窗口骗成"到底了"。
 *
 * 成功（哪怕读到 0 条）→ 写进镜像，`sessionLogReadState` 变 `hydrated`；
 * 失败 → 记进 `logReadFailures`（`failed`），**不写镜像**
 * （写一个空数组等于把"读失败"谎报成"这个会话没有消息"）。
 */
export async function hydrateSessionLog(sessionId: string): Promise<number> {
  /**
   * 开始读之前记下"释放世代"：写回之前再比一次（见 `releaseSessionLogCache`）。
   * 这次读取期间若发生过释放，它读回来的正文**已经过期** —— 丢弃写入，
   * 于是"释放瞬间正好在途的那次 hydrate"不会把刚释放的正文又写回来。
   * 返回值照常给条数（调用方不受影响）。
   *
   * ⚠️ 必须放在**任何 await 之前**：否则“读取期间被释放”的判据会从释放之后才记账。
   */
  const epochAtStart = logReleaseEpoch.get(sessionId) ?? 0;
  try {
    const tail = await readSessionLogTail(sessionId, {
      maxMessages: MAX_LOG_MESSAGES_PER_SESSION,
      collectIds: true,
    });
    if (!tail.readable) {
      // 读失败（IPC / 权限 / 格式版本太新）：如实 failed，绝不写空镜像
      throw tail.error ?? new Error("会话日志读取失败");
    }
    if ((logReleaseEpoch.get(sessionId) ?? 0) !== epochAtStart) {
      logReadFailures.delete(sessionId);
      return tail.totalCount ?? tail.messages.length;
    }
    /**
     * WS4：写入的是**有界尾部窗口**（最多 500 条 / 64MB 预算），不是整份日志。
     * 窗口按文件序取"最后一次出现"，再按 timestamp 排序 —— 与 `readSessionMessages`
     * 的排序口径一致（缓存与分页 API 的边界靠 timestamp 判"更旧"）。
     */
    const window = [...tail.messages].sort(
      (a, b) => ((a as { timestamp?: number }).timestamp ?? 0) - ((b as { timestamp?: number }).timestamp ?? 0),
    );
    /**
     * ## 计数口径（2026-12，L2：尾部读取之后）
     *
     * `readSessionLogTail` 不再整扫日志，所以**只有尾部覆盖整份日志时** `totalCount` 才是
     * 确切值（小会话 / 500 条以内）。拿不到时用引擎 **O(1) 的 `messages.count`**
     * （不读正文、不加载镜像）回答；索引也不可用就退化成"窗口条数"这个**下界**，
     * 并把 entry 强制标 partial —— 宁可在重建完成前少报，也**绝不**再说"到底了"。
     */
    let totalCount: number;
    if (tail.totalCount !== null) {
      totalCount = tail.totalCount;
    } else {
      const facts = await warmSessionMessageCounts(sessionId).catch(() => null);
      totalCount = Math.max(window.length, facts?.total ?? 0);
    }
    // 计数期间也可能发生释放（`warmSessionMessageCounts` 是一次 await）⇒ 写回前再比一次
    if ((logReleaseEpoch.get(sessionId) ?? 0) !== epochAtStart) {
      logReadFailures.delete(sessionId);
      return totalCount;
    }
    storeLogCacheEntry(
      sessionId,
      buildLogCacheEntry(window, totalCount, tail.liveIds, tail.complete === false),
    );
    logReadFailures.delete(sessionId);
    if (tail.size > HYDRATE_INDEX_REBUILD_BYTES && totalCount > 0) {
      /**
       * 大日志：**不放弃**。尾部窗口已经让界面有内容可渲染；这里再后台把索引补齐，
       * 让 `messages.page` / 完整历史重新可用（幂等去重，失败下一次进会话再试）。
       */
      void ensureSessionIndexRebuiltFromLog(sessionId);
    }
    return totalCount;
  } catch (e) {
    logReadFailures.add(sessionId);
    console.warn("[SessionJSONL] 读取日志失败（回退到索引）:", e);
    return 0;
  }
}

/** 测试/会话关闭时清理镜像（生产路径请用 `releaseSessionLogCache`，它会做安全判据与留痕） */
export function clearSessionLogCache(sessionId?: string): void {
  if (sessionId) {
    dropLogCacheEntry(sessionId);
    return;
  }
  cachedLogMessages.clear();
  logCacheBytes = 0;
  // 全清是一份完整动作：逐出计数一并归零，测试才能断言"清空后从 0 开始"
  logCacheEvictions = 0;
}

/**
 * **释放某会话的日志镜像（生产入口）** —— 第 63 轮给 `cachedLogMessages` 的清理时机。
 *
 * ## 为什么只在这个时机释放（"为什么这个时机是安全的"）
 *
 * 调用点只有两个，都满足同一条判据：**该会话已被删除，因此不存在任何"正在读它"的读者**
 * （会话行已删、级联删掉消息行，`sessions` 里已经没有这个 id）。
 * 具体：
 *
 * - `session.ts::deleteSession` —— 在 `domainDelete` **确认成功之后**才调用。
 *   失败时**不释放**：那会话还在，"可能会被读"的前提没有消失，
 *   释放只会白白制造一次"非空但不完整"的读（见上面 `cachedLogMessages` 的长注释）。
 * - `maintenance.ts::detectSessionsBehindLog` —— 对磁盘上有日志、但**已带会话墓碑**的会话清扫一次
 *   （覆盖"上一个进程里删掉的那些会话"：它们不可能再被本进程的 UI 读到）。
 *
 * ## 与"绝对不许碰"的那条规则的关系
 *
 * 需求原话是"不能清掉正在被 UI 读的会话"。本函数**只处理已删除的会话**，
 * 把"是否正在被读"这个问题**变成了不需要回答的问题** —— 这比"猜哪个会话正在被读"可靠：
 * 存储层根本没有"当前会话"这个概念（`store.ts` 把它存在 React state 里），
 * 而 `listMessages` 还会被 fork / 维护 / 父会话路径调用，所以
 * "最近被读的会话"这个信号并不等于"UI 正在看的会话"。
 *
 * ## 返回值与留痕
 *
 * 返回"是否真的释放了一份驻留"（`false` = 本来就没驻留）。
 * 释放量走 `console.log`（低频、可对账），**不**走 `reportPersistFailure`
 * —— 这是一次正常的内存回收，不是失败。
 */
export function releaseSessionLogCache(sessionId: string, reason: string): boolean {
  if (!sessionId) return false;
  const held = dropLogCacheEntry(sessionId);
  const had = held !== undefined;
  // "读失败"标记一起清：会话都删了，这个 id 的读取状态没有意义，
  // 留着会让 `sessionLogReadState` 对一个不存在的会话报 `failed`。
  logReadFailures.delete(sessionId);
  /**
   * 压住**在那次释放的同时还在途的那一次 hydrate**（否则释放等于白做）。
   *
   * 释放是同步的，而 hydrate 是异步的：`detectSessionsBehindLog` 之类的读者完全可能
   * "已经发起读取、还没 set"就被删除打断 —— 它 set 回来，这份镜像当场复活。
   * 所以这里给会话记一个**释放世代**（自增），`hydrateSessionLog` 开始读之前记下当时的世代、
   * 写回之前再比一次：**只要期间发生过释放，就丢弃这一次写入**。
   *
   * 为什么用"世代"而不是"一次性标记"：标记会被**下一次** hydrate 吃掉，
   * 于是"删除之后又被正常读了一次"会因为那个标记而写不进去
   * （`sessionLogReadState` 永远停在 `pending` → 界面永远"正在读取历史…"）。
   * 世代只说一件事：**这次读取跨越了一次释放**，所以它的结果已经过期。
   *
   * 有界：只留最近 `RELEASED_LOG_SESSIONS_MAX` 个键。被挤掉的键等价于"世代回到 0"，
   * 它能影响的最坏情况是"一次文件读取期间发生了 64 次以上释放"（实际不可能），
   * 后果只是"那一次写入没被压住" —— 会在下一次维护清扫里被再次释放。
   */
  logReleaseEpoch.delete(sessionId);
  logReleaseEpoch.set(sessionId, ++logReleaseCounter);
  if (logReleaseEpoch.size > RELEASED_LOG_SESSIONS_MAX) {
    const oldest = logReleaseEpoch.keys().next().value;
    if (oldest !== undefined) logReleaseEpoch.delete(oldest);
  }
  if (had) {
    console.log(
      `[SessionJSONL] 释放会话日志镜像 sessionId=${sessionId}（${held?.messages.length ?? 0} 条，${reason}）—— 内存回收，非失败`,
    );
  }
  return had;
}

/**
 * 会话的"释放世代"（见 `releaseSessionLogCache` 里"压住在途的那一次 hydrate"）。
 * 有界：只保留最近若干次释放；比较用的是"期间有没有变过"，所以挤掉旧键不会造成误压。
 */
const logReleaseEpoch = new Map<string, number>();
let logReleaseCounter = 0;
const RELEASED_LOG_SESSIONS_MAX = 64;

/**
 * 该会话日志的读取状态（第 50 轮）—— **三态**，不是布尔。
 *
 * ## 为什么必须分三态
 *
 * `listMessages` 会合并"索引 + 权威日志"，当**两者都为空**时它返回 `[]` ——
 * 这个 `[]` 在过去同时代表三件完全不同的事：
 *
 * 1. `hydrated` + 空 → 这个会话**确实没有消息**（新建的、或用户删光了）→ 欢迎页是对的；
 * 2. `pending` → **日志还没读进来**（进会话的第一次读正好落在窗口内，或索引被裁/丢过）
 *    → 显示欢迎页是**错的**：用户会以为对话被清空了（本仓库记过一次真机事故就是这个形态）；
 * 3. `failed` → **读日志失败** → 同样不该说"没有"，而该说"读不到"并给重试。
 *
 * 判据来自 `cachedLogMessages`：`hydrateSessionLog` 成功时会 `set(sessionId, messages)`，
 * **空数组也 set**（那是一次定论）；失败时不 set，并把会话记进 `logReadFailures`。
 *
 * ⚠️ 为什么"读失败"不能等同于"空"：日志是**权威副本**，索引只是可重建的查询索引。
 * 索引空了（被裁 / 崩溃丢掉写入）而日志里有内容，正是这条架构要救的场景 ——
 * 把"读不到"渲染成"没有"，等于把要救的东西当成不存在。
 */
export type SessionLogReadState = "hydrated" | "pending" | "failed";

const logReadFailures = new Set<string>();
/** 在途的 hydrate（同一会话只发一次，避免并发读同一份文件） */
const hydrationInFlight = new Map<string, Promise<number>>();

export function sessionLogReadState(sessionId: string): SessionLogReadState {
  if (cachedLogMessages.has(sessionId)) return "hydrated";
  if (logReadFailures.has(sessionId)) return "failed";
  return "pending";
}

/**
 * 确保该会话的日志被读过一次（进会话时 / 读到空结果时调用），完成后回调。
 *
 * 与直接调 `hydrateSessionLog` 的区别：**幂等且去重**（同一会话并发调用只发一次 IO），
 * 并且把"失败"记成**定论**（`failed`）而不是让会话永远停在 `pending`
 * —— 停在 pending 会让界面永远显示"正在读取…"，那比说"读不到"更糟。
 */
export function ensureSessionLogHydrated(sessionId: string, onLoaded?: () => void): void {
  if (cachedLogMessages.has(sessionId) || logReadFailures.has(sessionId)) {
    onLoaded?.();
    return;
  }
  let job = hydrationInFlight.get(sessionId);
  if (!job) {
    job = hydrateSessionLog(sessionId).finally(() => {
      hydrationInFlight.delete(sessionId);
    });
    hydrationInFlight.set(sessionId, job);
  }
  if (onLoaded) void job.then(() => onLoaded());
}

/** 测试隔离：清掉"日志读失败"标记（生产不需要复位它） */
export function __resetSessionLogReadFailuresForTests(): void {
  logReadFailures.clear();
}

/**
 * 权威日志里**活着的消息条数**（未 hydrate → `null`，即"不知道"而不是 0）。
 *
 * 用途（第 52 轮）：维护里对账"索引是否落后于权威日志"。
 * 为什么必须区分 `null` 与 `0`：`0` 是"这个会话日志里确实没有消息"（正常），
 * `null` 是"日志还没读、我不知道"—— 把后者当成 0 会让对账得出"索引比日志多"的
 * 假结论，从而**永远发现不了真正落后的会话**。
 *
 * 口径对齐 `messages.count.total`：**含 hidden**（压缩/裁剪是软删除，行留在库里）。
 * 小会话（尾部覆盖整份日志）来自日志去重/去墓碑后的精确计数；大日志来自 O(1) 的索引计数
 * （或"窗口条数"这个下界，见函数内注释）。
 */
export function logLiveMessageCount(sessionId: string): number | null {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry) return null;
  /**
   * WS4：返回的是 entry 的 `totalCount`（不是尾部窗口的条数）。
   *
   * 缓存可能只保留最后 500 条（`sessionLogCachePartial`），但维护对账 / store 的
   * "还有更多"要的是总数 —— 返回 `messages.length` 会把 8000 条的会话谎报成 500 条。
   *
   * ⚠️ 2026-12（L2）：尾部读取不整扫日志，所以 `totalCount` 在**大日志**上来自
   * O(1) 的 `messages.count`（索引计数）；索引也不可用时它是"窗口条数"这个**下界**，
   * 同时 `sessionLogCachePartial()` 为 true。调用方若需要"确切的日志总数"，
   * 只能在索引重建完成后重新读，或改用 `readSessionMessages`（会整扫，别在打开会话时用）。
   */
  return entry.totalCount;
}

/**
 * 读取会话历史 —— **索引 + 追加日志合并**（第 79 波审计修正）。
 *
 * 审计发现（严重）：上一波实现了"索引可被有界裁剪"+"日志是权威"，但**读路径没接上**：
 * `listMessages` 仍然只读索引，而全平台有几十处调用它（UI 的 `store.loadMessages`、
 * agentic loop 的上下文、fork、导出、上下文监控、不变量检查…）。于是被裁掉的历史会**凭空消失**
 * （真机上已经裁掉 112 条）。这里把合并收进 `listMessages` 本身：只要日志镜像已 hydrate
 * （启动维护会回填并 hydrate），**所有调用点自动拿到完整历史**。
 */
export function listMessages(sessionId: string, limit?: number): Message[] {
  return listMessagesMerged(sessionId, limit);
}

/**
 * 只读 SQLite 索引（内部/诊断用）；对外请用 `listMessages`（会合并权威日志）
 *
 * @param hydrate 是否触发整会话镜像加载（默认 true）。`false` 只给
 *   "不许把整份正文读进渲染进程"的读者用（水位），见 `ListMessagesOptions.hydrate`。
 */
export function listMessagesFromIndex(
  sessionId: string,
  limit?: number,
  includeHidden = false,
  hydrate = true,
): Message[] {
  /**
   * 迁移期分流（P3 第 7 段）：端口是 rust 且该会话索引**已加载** → 从镜像读。
   *
   * 这里是读路径的入口（在 `listMessagesMerged` 里比 `hiddenMessageIds` 先执行），
   * 所以把"触发加载"放在这里，能保证同一个会话的 hidden 状态与列表来自**同一份数据**。
   */
  const routed = rustMessageSource(sessionId, hydrate);
  if (routed) {
    const all = routed.messages!.list(sessionId);
    // 与旧实现的语义对齐：默认只含可见行；完整时间线显式 includeHidden。
    const visible = includeHidden ? all : all.filter((m) => !m.hidden);
    // limit 语义与旧实现一致：取**最后** limit 条（`listMessagesMerged` 也是 slice(-limit)）
    const rows = limit ? visible.slice(-limit) : visible;
    // 附件在另一张表：端口读路径要显式补上（否则「消息回来了、附件没了」）
    /* 附件**只读一次**：原来对每条消息调 attachmentsFromMirror() ⇒ 每条一次
       domains.find()，而它的实现是"整表复制 + 全量过滤"（rust-port: all() = [...list]）。
       M 条消息 × A 行附件 ⇒ O(M×A)；M=500 / A=2000 时单次开会话就是百万级行复制。
       现在按 session 一次读完、在内存里分桶（O(A + M)），语义不变（仍按 added_at 升序）。 */
    const attachmentsByMessage = attachmentsForSessionFromMirror(sessionId);
    return rows.map((r) => {
      const message = messageRowToMessage(r);
      if (message.attachments && message.attachments.length > 0) return message;
      const atts = attachmentsByMessage?.get(message.id);
      return atts && atts.length > 0 ? { ...message, attachments: atts } : message;
    });
  }
  /**
   * 第 91 波（架构级修正）：索引是**可重建的查询索引**，日志才是权威 ——
   * 所以索引不可用时（数据库致命状态 / SQL 报错）**不能让读路径整体失败**：
   * 返回空列表，交给 `listMessagesMerged` 用权威日志拼出完整历史。
   * 原来这里 `getDatabase()` 直接抛错 → 数据库一崩，连"读会话历史"都失败，
   * 明明日志里一切都还在。
   *
   * B 态（端口在 rust、该会话镜像未就绪/被截断）：**不碰旧库**，直接返回空列表。
   * 原来会走到下面的 `getDatabase()` 并抛，被 catch 后同样是空列表 —— 但会顺带
   * 打一行"索引暂不可用"的告警：在 B 态这是**误导性的噪音**（索引没坏，只是镜像
   * 还在加载），而且会让"索引坏了"这个信号在日志里贬值。
   */
  return [];
}

/**
 * List only non-hidden messages (for LLM context building)
 *
 * ## R3（2026-12）：为什么它仍是**显式整份读**
 *
 * 消费者（水位 `water-level` / `agentic-loop` 的兜底路径）要的是**整份可见历史**
 * 的总量与全量投影：截断后的条数/字符数只是下界，分页读会把「水位」从事实变成
 * 下界（属于上下文窗口口径，本轮刻意不动）。它也不是列表/首屏读法 —— 后者已经走
 * `listMessagesPage`。因此保留整份读并在此标注 full-view；
 * 若将来要有界化，必须同时把水位口径从"总量"改成"窗口"（独立任务）。
 */
export function listVisibleMessages(sessionId: string): Message[] {
  const all = listMessages(sessionId);
  return all.filter(m => !(m as any).hidden);
}

/**
 * List all attachments across all sessions (for cross-session reuse).
 * Returns attachments with their owning session_id and message_id.
 *
 * P0-FIX: Excludes the `content` column from the listing query. Previously
 * this SELECT loaded every attachment's FULL TEXT CONTENT into memory —
 * for a 2000-page document that's tens of MB per row. Now only metadata is
 * loaded; content is fetched on demand via {@link getAttachmentContent}.
 * Also adds a default LIMIT of 200 to prevent unbounded result sets.
 */
export function listAllAttachments(limit?: number): Array<MessageAttachment & { sessionId: string; messageId: string }> {
  const effectiveLimit = limit ?? 200;
  /**
   * **端口优先**（第 14 轮）：附件元数据走域镜像（`attachments` 已按列投影，**不含正文**），
   * 排序与截断在镜像上做（旧 SQL 是 `ORDER BY added_at DESC LIMIT n`）。
   * 正文仍然按需取（`getAttachmentContent` → `attachments.content` + 同步缓存）。
   */
  const viaPort = domainReadMany<Record<string, unknown>>(ATTACHMENT_TABLE, (r) => r);
  if (viaPort) {
    return viaPort
      .map((r) => ({
        id: String(r.id ?? ""),
        sessionId: String(r.session_id ?? ""),
        messageId: String(r.message_id ?? ""),
        name: String(r.name ?? ""),
        type: String(r.type ?? "file") as "file" | "image" | "code" | "url",
        path: (r.path as string | undefined) ?? undefined,
        content: undefined, // 按需取：getAttachmentContent
        preview: (r.preview as string | undefined) ?? undefined,
        sandboxPath: (r.sandbox_path as string | undefined) ?? undefined,
        mimeType: (r.mime_type as string | undefined) ?? undefined,
        size: typeof r.size === "number" ? (r.size as number) : undefined,
      }))
      .sort((a, b) => {
        const av = viaPort.find((r) => String(r.id) === a.id)?.added_at;
        const bv = viaPort.find((r) => String(r.id) === b.id)?.added_at;
        return Number(bv ?? 0) - Number(av ?? 0);
      })
      .slice(0, effectiveLimit);
  }
  return [];
}

/**
 * P0-FIX: Lazy-load a single attachment's content by ID. This prevents the
 * listing query from pulling every attachment's full text into memory —
 * only the specific attachment the LLM requested is loaded.
 */
/**
 * 大附件内容外置（第 80 波）。
 * 返回要写进 `content` 列的值（标记或原文）与 `preview` 列的值。
 * 失败时回退内联 —— 宁可库大一点，也不能把附件内容丢掉。
 */
function externalizeIfLargeSync(att: MessageAttachment): { content: string | null; preview: string | null } {
  const content = typeof att.content === "string" ? att.content : null;
  const preview = att.preview ?? null;
  if (!content) return { content, preview };

  if (isExternalContent(content)) return { content, preview }; // 已经外置过
  if (content.length <= DEFAULT_EXTERNALIZE_THRESHOLD) return { content, preview };
  // 同步路径**先写内联**（保证不丢数据），同时排队外置；外置成功后把标记写回数据库。
  // 这样 `createMessage` 不必变成 async —— 几十处调用点都依赖它是同步的。
  queueAttachmentExternalization(att.id, att.name, content);
  return { content, preview };
}

/** 排队把附件内容外置（异步、幂等、失败保留内联） */
const pendingExternalization = new Set<string>();
function queueAttachmentExternalization(attachmentId: string, name: string, content: string): void {
  if (pendingExternalization.has(attachmentId)) return;
  pendingExternalization.add(attachmentId);
  void (async () => {
    try {
      const { marker, preview } = await externalizeAttachmentContent(attachmentId, name, content);
      /**
       * **端口优先**（第 14 轮）：外置成功后把 `file:<路径>` 标记写回库。
       *
       * 旧实现只有旧库一条路 —— rust 模式下它被门控挡住直接返回，于是
       * **标记永远写不回去**：库里的 `content` 还是那份大正文（内联），
       * 而外置文件已经落在磁盘上（白写一份），列表里的附件也不会显示为"已外置"。
       * Rust 侧本来就有 `attachments.update`（`content`/`preview` 均为 COALESCE 语义）。
       */
      const port = rustMessagePort();
      if (port) {
        /**
         * 标记本身也进同步缓存：`getAttachmentContent()` 命中它之后会走**文件缓存**，
         * 于是"已外置且已预热"的附件在 B 态也能同步读到全文（不必先失败一次再重试）。
         * 标记是几个字符的短串，缓存它没有内存代价。
         */
        putAttachmentContent(attachmentId, marker);
        void port.data
          .execute("attachments.update", { id: attachmentId, content: marker, preview })
          .catch((e) => {
            reportPersistFailure("message.attachmentExternalize", e, "附件外置标记未写回（正文保留内联，不影响使用）");
          });
      } else {
        reportWriteNotAccepted("message.attachmentExternalize", "附件未外置（正文保留内联，不影响使用）");
        return;
      }
      await hydrateAttachmentsForSession([{ id: attachmentId, content: marker }]);
    } catch (e) {
      console.warn("[Attachment] 外置失败，保留内联（不影响使用）:", e);
    } finally {
      pendingExternalization.delete(attachmentId);
    }
  })();
}

/**
 * 把一条消息写进**端口侧**的全文索引（`fts.upsert`）。
 *
 * @returns true = 已交给端口（调用方不要再走旧库）
 *
 * 失败只上报、不抛：与"索引可由日志重建"的定位一致 —— 搜索暂时漏一条，
 * 远好过让写消息的主流程失败。下一次 `rebuildSessionFts` 会把内容对齐回来。
 */
function indexFtsForMessageViaPort(sessionId: string, message: Message): boolean {
  const port = rustMessagePort();
  // 第 17 轮（L4）：原来的 `|| shouldFallbackToLegacy()` 已删 —— 该判据恒为 false（A 态已不存在）
  if (!port) return false;
  void port.data
    .execute("fts.upsert", {
      session_id: sessionId,
      message_id: message.id,
      content: message.content ?? "",
      role: message.role ?? "",
      timestamp: message.timestamp ?? Date.now(),
    })
    .catch((e) => reportPersistFailure("message.fts.upsert", e, "全文索引未更新（该条消息暂时搜不到，会话对齐时会补上）"));
  return true;
}

/** 从**端口侧**全文索引移除若干消息（删除/隐藏后调用，避免留下"命中却打不开"的孤儿行） */
function removeFtsViaPort(sessionId: string, ids: string[]): void {
  const port = rustMessagePort();
  // 第 17 轮（L4）：同上，`shouldFallbackToLegacy()` 判据已删
  if (!port || ids.length === 0) return;
  void port.data
    .execute("fts.remove", { session_id: sessionId, ids })
    .catch((e) => reportPersistFailure("message.fts.remove", e, "全文索引里的旧行未清除（搜索可能命中已删除的消息）"));
}

/**
 * 重建全文检索索引，使其与"读者能看到的消息"严格一致（第 80 波收尾项）。
 *
 * 背景：`session_fts` 是独立表、没有外键级联 —— 索引被裁剪（或消息被删除）之后，
 * FTS 里会留下**孤儿行**（真机实测 112 条）。上一波靠 `getMessage` 回退保证了"命中还能打开"，
 * 但那只是兜住了读取；这一版把一致性做正：
 *   - 删掉"既不在索引、也不在日志镜像"的行（消息已被墓碑删除）；
 *   - 为"在日志镜像里但不在 FTS 里"的消息补行（被裁掉但仍可读的历史，搜索也应该能搜到）。
 *
 * @returns 删除与补充的行数
 */
export async function rebuildSessionFts(sessionId: string): Promise<{ removed: number; added: number }> {
  const out = { removed: 0, added: 0 };

  /**
   * **B 态（rust 引擎）走端口的 `fts.rebuild`**（P5 第 11 段，真机缺陷修正）。
   *
   * 原实现第一行就是 `isFts5Available()` —— 而那个标志只在**旧库初始化**时置真，
   * rust 引擎下旧库刻意不加载 → 它恒为 false → 整个函数**直接返回 {0,0}**。
   * 后果不是"少一次优化"，而是：**rust 模式下新写入的消息永远不进全文索引**
   * （Rust 侧的 `messages.upsert_index` 只管 messages 表，FTS 由渲染侧负责对齐），
   * 于是"搜索"只能搜到迁移那一刻的老消息。
   *
   * Rust 侧 `fts.rebuild` 的语义与这里完全对齐（删孤儿 / 补缺 / 内容不符就重写，
   * 且用 `fts::tokenize` 做中文 bigram 切分）；日志里存在但索引里没有的 id 通过
   * `keep_ids` 传过去，避免被当成孤儿删掉。
   */
  // 端口没接手时的诚真空结果：索引对齐无可作为（返回 {0,0}）
  const port = rustMessagePort();
  if (!port) return out;
  /**
   * WS4：`keep_ids` 用**日志里的全量 id** —— partial 缓存只有尾部正文，但 `allIds`
   * 保留了完整 id 列表；用它才能保住"日志里存在、索引里没有"的老行（被索引裁剪的
   * 历史）不被当成孤儿删掉。若没有缓存（未 hydrate），保持既有行为（空集合）。
   */
  const keepEntry = cachedLogMessages.get(sessionId);
  /**
   * ⚠️ 2026-12（L2）：partial 但 `allIds === null` = **全量 id 未知**（尾部读取拿不到）。
   *
   * 这时绝不能拿窗口里的 500 个 id 当 `keep_ids` —— 那会把未驻留的历史当孤儿从 FTS 删掉
   * （搜索静默少掉几百条）。宁可不做这次对齐（诚实返回 0/0 + 留一条 warn），
   * 等索引重建 / 下次完整读之后 `allIds` 可用再做。
   */
  if (keepEntry?.partial && keepEntry.allIds === null) {
    console.warn(
      `[FTS] 会话 ${sessionId} 的日志只读到了尾部、全量 id 未知：跳过本次 fts.rebuild（宁可不删孤儿，也不误删历史）`,
    );
    return out;
  }
  const keepIds = keepEntry ? (keepEntry.allIds ?? keepEntry.messages.map((m) => m.id)) : [];
  try {
    /**
     * ⚠️ 必须用**结构化结果**那条通道（`data.command`），**不能**用 `data.execute`。
     *
     * `execute` 刻意把结果压成 `{ written }`（见 `rust-port.ts` 的说明），而
     * `fts.rebuild` 的真实结果是 `{ removed, added, refreshed, skipped_null_id, … }` ——
     * 用 `execute` 调它，这几个字段**永远读不到**，`?? 0` 一兜底就恒报 `{removed: 0, added: 0}`：
     * 于是这行"索引对齐"日志**从不打印**，而 `message-port-coverage.test.ts` 又把这个 0
     * 断言成了期望值 —— CI 从结构上看不见这个缺陷（第 45 轮线协议审计的 P1-1）。
     *
     * 与 `migration.auto` 踩过的坑是同一个：**契约对不上时不许猜**。
     * `command` 是**可选能力**（`port.ts` 有说明），缺能力时**抛**而不是静默返回 0 ——
     * 与 `maintenance.ts::structuredCommand` 同一条纪律：缺能力要如实表达成"这一步失败"。
     */
    const structured = port.data.command;
    if (!structured) {
      throw new Error("端口没有 command 能力，无法执行 fts.rebuild（结构化结果读不到）");
    }
    const res = (await structured.call(port.data, "fts.rebuild", {
      session_id: sessionId,
      keep_ids: keepIds,
    })) as { removed?: number; added?: number; refreshed?: number };
    out.removed = Number(res?.removed ?? 0);
    out.added = Number(res?.added ?? 0) + Number(res?.refreshed ?? 0);
    if (out.removed > 0 || out.added > 0) {
      console.log(
        `[FTS] 会话 ${sessionId} 索引对齐（rust）：删除孤儿 ${res?.removed ?? 0} 条、补齐 ${res?.added ?? 0} 条、重写 ${res?.refreshed ?? 0} 条`,
      );
    }
  } catch (e) {
    reportPersistFailure("message.rebuildSessionFts", e, "会话全文索引未对齐（搜索可能漏掉新消息）");
  }
  return out;
}

/**
 * `file:` 标记 → 正文（命中缓存就返回全文，否则触发一次异步预取并返回 `undefined`）。
 *
 * 抽成函数是因为现在有**两条**来源（端口按 id 取的缓存 / 旧库的 content 列）都要走同一套
 * 标记语义 —— 第 80 波定的约定：**绝不把 `file:` 标记当正文返回给调用方**。
 */
function resolveAttachmentText(text: string): string | undefined {
  if (!text.startsWith("file:")) return text;
  const path = text.slice("file:".length);
  const cached = getCachedExternalContent(path);
  if (cached !== undefined) return cached;
  void warmExternalContent(path);
  console.warn("[getAttachmentContent] 外置附件尚未预热，已触发预取（请重试一次）:", path);
  return undefined;
}

/**
 * 索引里没有这一行时，按**附件 id** 在附件目录里找回正文文件并预热（第 233 轮审计 · P0）。
 *
 * ## 为什么需要它
 *
 * `attachments` 表是**可重建的投影**，而重建路径（`messages_rebuild_index`）只重放
 * messages / tool_calls，**不重放 attachments**；权威日志里也没有 `file:<路径>` 标记
 * （外置是异步队列做的，日志行写下时附件还是内联形态）。于是库损坏恢复之后：
 * 正文文件还在磁盘上，但**没有任何一行**指向它 ⇒ `getAttachmentContent(id)` 永远取不到。
 *
 * 文件名本身就是线索（`<safeId>-<safeName>`，`safeId` 就是附件 id），所以这里按 id
 * 扫一次目录把标记补回同步缓存 —— 下一次读（界面本来就有 400ms×4 的重试）即可命中。
 * 只在这个「未命中」路径上发生，正常读取零开销。
 */
const attachmentFileWarmInFlight = new Set<string>();
function warmAttachmentContentFromFiles(id: string): void {
  if (attachmentFileWarmInFlight.has(id)) return;
  attachmentFileWarmInFlight.add(id);
  void (async () => {
    try {
      const { findExternalFileByAttachmentId, hydrateAttachmentsForSession } = await import("./attachment-files");
      const path = await findExternalFileByAttachmentId(id);
      if (!path) return;
      const marker = `file:${path}`;
      putAttachmentContent(id, marker);
      await hydrateAttachmentsForSession([{ id, content: marker }]);
    } catch {
      /* 找不到 / 读不回来：保持「尚未预热」，与既有约定一致 */
    } finally {
      attachmentFileWarmInFlight.delete(id);
    }
  })();
}

export function getAttachmentContent(id: string): string | undefined {
  /**
   * **端口优先 + 同步缓存**（第 14 轮）：正文不进镜像（可能是几十 MB），
   * 改为按 id 单独取、取回来缓存在渲染进程里（见 `warmAttachmentContent`）。
   * 未命中时返回 `undefined` 并触发一次预取 —— 与"外置附件尚未预热"完全同一套约定：
  **宁可说"还没预热"，也绝不把标记当正文**。
   */
  const cachedContent = getAttachmentContentCached(id);
  if (cachedContent !== undefined) return resolveAttachmentText(cachedContent);

  // 索引里可能压根没有这一行（重建后）⇒ 同时试「按 id 在附件目录里找回文件」
  warmAttachmentContent(id);
  warmAttachmentContentFromFiles(id);
  console.warn(`[getAttachmentContent] 附件 ${id} 正文尚未预热，已触发预取（请重试一次）`);
  return undefined;
}

/**
 * 测试用：清空附件正文的同步缓存（模拟「进程重启后缓存为空」）。
 *
 * 为什么需要它：`getAttachmentContent` 的恢复路径只有在**缓存全空**时才会走到
 * （真实场景是崩溃/重启之后）。不清缓存的话，外置时写进去的那条标记还在内存里，
 * 判据会"经由旧缓存变绿" —— 那是假绿。
 */
export function __resetAttachmentContentCacheForTests(): void {
  attachmentContentCache.clear();
  attachmentContentCacheBytes = 0;
  attachmentContentCacheEvictions = 0;
  attachmentContentBudgetBytes = ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES;
  attachmentFileWarmInFlight.clear();
}

/**
 * 列出所有 `file:` 外置附件的 `{id, content}`（P5 第 2 段）。
 *
 * 用途：启动维护时预热外置附件正文（`hydrateAllAttachments`）。
 * 走域端口是为了让这一步不再依赖 WASM 库 —— 它读的只是"外置标记"（`file:<路径>`），
 * 不是正文本身，所以镜像里那份内容完全够用（正文在文件里，按需预热）。
 * 端口不可用时返回 `undefined`，调用方回退旧库。
 */
export function listExternalAttachmentMarkers(): Array<{ id: string; content: string }> | undefined {
  const rust = domainReadMany<{ id: string; content: string }>(
    ATTACHMENT_TABLE,
    (row) => ({ id: String(row.id ?? ""), content: String(row.content ?? "") }),
  );
  if (!rust) return undefined;
  return rust.filter((r) => r.content.startsWith("file:"));
}

export function getMessage(id: string): Message | null {
  /**
   * P5 第 10 段（**读写分裂修正**）：`createMessage` / `updateMessage` 早就把索引写发往
   * Rust 了（`writeIndexViaRust`），但这里一直是**只读旧库**。
   *
   * 后果是一个很难在真机上发现的形态：新消息（Rust 接手之后创建的那些）在旧库里
   * **根本没有行**，于是 `getMessage(id)` 只能靠下面"扫日志镜像"那条兜底 —— 而日志镜像
   * 要先被 hydrate 过才在内存里。换句话说，"消息明明存在、按 id 取却取不到"取决于
   * 某个缓存有没有预热过，而不是数据在不在。
   *
   * 这条分裂**是测试基座（纯端口）逼出来的**：一旦测试不再回退旧库，194 个断言立刻
   * 指向它。修法是让**读跟在写后面**：与 `listMessagesFromIndex` 用同一条路由规则
   * （会话镜像已完整加载且未被截断 → 读镜像），镜像未就绪时保持原行为，一字节不变。
   */
  const port = rustMessagePort();
  const routed = port?.messages;
  const portRow = routed?.byIdLookup(id);
  if (routed && portRow) {
    routed.ensureLoaded(portRow.session_id);
    if (routed.isLoaded(portRow.session_id) && !routed.isTruncated(portRow.session_id)) {
      const mirrored = routed.byIdLookup(id);
      if (mirrored) {
        /**
         * ⚠️ 镜像行**不含 `tool_calls`**（`MirrorMessageRow` 刻意只有 9 个字段：
         * 镜像要装的是"几百 KB × N 个会话"的正文，工具结果全文再进镜像等于把
         * P6 刚清掉的内存占用请回来）。
         *
         * 所以工具调用的形状是"**同步缓存命中就带上，未命中先触发一次异步预热**"：
         * 与附件正文（`getCachedExternalContent` + `warmExternalContent`）同一套约定 ——
         * 缓存由**写路径**（`addToolCall` / `updateToolCall` / `upsert_index`）负责维护，
         * 因此"刚写的立刻读得到"，不依赖旧库那一行存在不存在。
         */
        const cached = toolCallCache.get(id);
        if (!cached) warmToolCalls(id);
        /**
         * `byIdLookup` 的声明只覆盖"定位字段"（id / session_id），所以这里要显式放宽一次：
         * 真实实现返回的是**完整镜像行**（`MirrorMessageRow`）。
         * 保持窄声明是为了防止有人拿它当"读整行"用 —— 镜像行不含 `tool_calls`。
         */
        const message = messageRowToMessage(mirrored as unknown as Parameters<typeof messageRowToMessage>[0]);
        /**
         * ⚠️ 只有**非空**缓存才允许提前返回。
         *
         * `warmToolCalls` 会把"这条消息没有工具调用"缓存成**空数组**；而空数组是真值，
         * 原来的 `if (cached)` 会在这一行直接 return，跳过下面的附件补全与日志镜像补全 ——
         * 于是"先被预热过工具调用"的消息在界面上**永远看不到附件**
         * （`message-attachments-read.test.ts` 的 ATT-5 在全量套件里被这个顺序依赖抓到）。
         */
        if (cached && cached.length > 0) return { ...message, toolCalls: cached } as Message;
        /**
         * **同步兜底：权威日志镜像里就带 `toolCalls`**（第 14 轮修正）。
         *
         * 上面的注释说"缓存由写路径维护，因此刚写的立刻读得到" —— 但写路径之外还有两条
         * 会产生工具调用的路径：**索引重建**（`messages.rebuild_index` 把日志里的消息写回索引）
         * 与**会话打开时的 hydrate**。这两条路都不经过 `addToolCall`，于是缓存是空的，
         * 而这里一旦命中镜像行就**直接返回**，永远不会走到下面那段日志兜底 ——
         * 真实形态：**重启/重建索引之后，工具调用在界面上整批消失**（fork 复制也跟着丢）。
         *
         * 日志是权威副本，它就在内存里（`cachedLogMessages`），同步读一次几乎零成本：
         * 命中就顺手填进缓存，让后续读都走快路径。
         */
        const enriched = withMirrorAttachments(message);
        const logSessionId = sessionIdFromLogMirror(id);
        if (logSessionId) {
          const fromLog = logMirrorMessage(logSessionId, id);
          if (fromLog?.toolCalls && fromLog.toolCalls.length > 0) {
            cacheToolCalls(id, fromLog.toolCalls);
            return { ...enriched, toolCalls: fromLog.toolCalls } as Message;
          }
        }
        return enriched;
      }
    }
  }

  /**
   * 权威日志镜像这条兜底**要提前**：日志里带 `toolCalls`（`logMirrorMessage` 会一起返回），
   * 而旧库那条读路径对"Rust 接手之后新建的消息"根本查不到行 —— 顺序反了就会出现
   * "从日志兜底拿到内容、但工具调用全靠旧库 → 结果为空"。
   */
  const logSessionId = sessionIdFromLogMirror(id);
  if (logSessionId) {
    const fromLog = logMirrorMessage(logSessionId, id);
    if (fromLog) return fromLog;
  }

  /**
   * B 态（端口在 rust）：镜像与日志镜像都没命中 → 这条消息**在这个进程里读不到**，
   * 而不是"去旧库再找找"。旧库在 rust 模式下刻意不存在，原来这里会抛一次
   * （被下面 catch 住并打告警）—— 告警在 B 态是误导，且真正的答案是"没有"。
   */
  return null;
}

/**
 * 写入一条消息。
 *
 * 第 91 波（**架构级**修正）：**权威日志先写，索引尽力而为。**
 *
 * 本仓库的分层是"追加日志（JSONL）= 权威存储，SQLite = 可重建的查询索引"（第 78 波定的），
 * 但写入顺序一直是反的：先 `getDatabase()` + INSERT/UPDATE + `persistDatabase()`，
 * **最后**才 `appendSessionMessage(...)`。于是索引一出问题（WASM 陷阱、致命闩锁、SQL 报错），
 * 函数在第一行就抛掉，**权威日志那一步根本没执行** —— 用户那 113 条消息之所以危险，
 * 根子就在这：号称权威的那份副本，成了最脆弱那条路径的最后一道。
 *
 * 现在的顺序是：①日志先落盘（不受索引影响）→ ②再写索引；索引失败只上报、不再让调用方失败。
 */
export function createMessage(message: Message, sessionId: string): void {
  if (isSessionDeleted(sessionId)) {
    // 墓碑只对"确实已经不在 sessions 表里"的会话生效；测试/恢复会重新 seed 同 id。
    const stillExists = domainReadOne("sessions", { id: sessionId }, (r) => r.id);
    if (stillExists === null || stillExists === undefined) {
      console.warn(`[MessageStorage] 跳过已删除会话 ${sessionId} 的消息写入`);
      return;
    }
  }
  // ① 权威日志：追加即持久，不碰索引、不做整库导出
  void appendSessionMessage(sessionId, message);
  // ①b 写穿日志镜像（本回合后续重建上下文时立刻可见）
  noteLogMirrorWrite(sessionId, { ...(message as unknown as Record<string, unknown>), sessionId, v: 1 });

  // ② 索引：尽力而为。索引崩了不影响上面那条已经落盘的记录。
  //
  // ⚠️ 第 18 轮**不要**在这里加"存储不可用就 return"的短路：原来的 `isDatabaseFatal()` 早退
  // 是防"往已崩的 WASM 堆上反复撞"，而端口世界没有那个问题 —— 端口不在时
  // `writeMessageIndex` 内部会走 `reportWriteNotAccepted` **如实上报**。
  // 短路会让"索引没写"变成静默无动作（实测：MSG-4 立刻变红，抓的正是这一点）。
  try {
    writeMessageIndex(message, sessionId);
  } catch (e) {
    // 旧实现用 `noteDatabaseError(e)` 分类"是否致命"再决定报不报；分类机制随旧引擎删除，
    // 现在一律如实上报（索引失败永远只影响索引，不影响已落盘的权威日志）。
    reportPersistFailure("message.createMessage.index", e, "消息已写入权威日志，但查询索引更新失败（索引可由日志重建）");
  }

  /*
   * ③ 显示视图事实的旁路更新（2026-12）：这条消息带 epoch 时，把「最新 epoch」
   *    （switch 还顺带 yes）写进 `session_display_fact`。
   *
   * 为什么放在**写入之后**：这条路径只做"让下次读少扫一遍"的缓存更新，失败方向是
   * unknown（下次扫一次），不影响正确性。switch 的 yes 另有一条更强保证 ——
   * `performSegmentSwitch` 在写 marker **之前**先 await 写 yes（见 context-switch.ts）。
   */
  try {
    const epoch = readContextEpochOf(message as unknown as ContextEpochMessageLike);
    if (epoch) noteSessionEpochWritten(sessionId, epoch);
  } catch (e) {
    console.warn("[MessageStorage] 显示视图 epoch 缓存更新失败（不影响消息本身）:", e);
  }
}

/**
 * 分叉时的**消息复制**：把源会话的一条消息复制进子会话。
 *
 * ## 为什么必须有这个函数（第 45 轮功能上下文审计 P1-D3）
 *
 * 分叉原来的实现（`core/store.ts` 里那几行）只给**消息 id** 与**工具调用 id** 换了新值，
 * 附件 id 原样带过去。而附件的主键是 `attachments.message_id` + `attachments.id`，
 * 写入走 `crud.upsert mode:"replace"` —— 于是同一次分叉会用**同一个附件 id**
 * 把那一行的 `message_id` 覆盖成子会话的新消息 id：**源会话那条消息的附件被搬走**
 * （源消息点开附件面板是空的，子会话带着源会话的同一批附件）。
 *
 * 所以：消息 id / 工具调用 id / **附件 id 三者一起换新**，附件正文按新 id 重新落库。
 *
 * ## 附件正文从哪来（不能只是 `att.content`）
 *
 * 读路径给消息补附件时（`attachmentsFromMirror`）**不投影正文**（正文可能几十 MB，
 * 见那里的注释），所以 `att.content` 在真机常态下是 `undefined`。若直接把它写下去，
 * 子会话会得到一条"有名字、点开没内容"的假附件。因此按"内联正文 → 域镜像那一行的
 * content 列（内联正文或 `file:` 外置标记）→ 本进程同步缓存"的顺序解析；
 * 三者都取不到时**跳过该附件并告警**（宁可不带，也不写一条空壳行）。
 *
 * @returns 子会话里这条消息的新 id（调用方通常不需要，测试与调用点用它做断言）
 */
export function copyMessageToSession(message: Message, targetSessionId: string, suffix: string): string {
  const newId = `${message.id}-fork-${suffix}`;
  let attachments: MessageAttachment[] | undefined;
  if (message.attachments && message.attachments.length > 0) {
    attachments = [];
    for (const att of message.attachments) {
      const content = attachmentContentForCopy(att);
      if (content === undefined) {
        console.warn(
          `[fork] 附件 ${att.id}（${att.name}）正文取不到，未复制进子会话（源会话的附件不受影响）`,
        );
        continue;
      }
      attachments.push({ ...att, id: `${att.id}-fork-${suffix}`, content });
    }
  }
  const copy: Message = {
    ...message,
    id: newId,
    toolCalls: message.toolCalls?.map((tc) => ({ ...tc, id: `${tc.id}-fork-${suffix}` })),
    ...(attachments ? { attachments } : {}),
    /*
     * P0-0（D11）：**epoch marker 不能原样复制**。
     *
     * 被守的缺陷（复核实测）：`metadata.contextEpoch.cutoffMessageId` 指向**源会话**的
     * 消息 id，而子会话的消息 id 全部换了新值 ⇒ 子会话的 cutoff 永远「找不到」，
     * 每次读都 fail-open + 告警（模型看到全量，但每次都在日志里喊）。
     * 换过段的会话更糟：那个 cutoff 会把子会话的读法整个带偏。
     *
     * 处置＝25-P0-0 允许的「显式全量」：**丢掉 contextEpoch**（其余 metadata 保留）。
     * 分叉出来的本来就是一份新会话，消息从第 0 条开始、一条不少 —— 让"压缩过"的
     * 假投影跟着搬家只会制造一个悬空指针。
     */
    metadata: withoutContextEpoch(message.metadata),
  };
  createMessage(copy, targetSessionId);
  return newId;
}

/**
 * 去掉 `metadata.contextEpoch`，其余 metadata 原样保留（见 `copyMessageToSession` 的说明）。
 *
 * 不是"清空 metadata"：`metadata` 里还可能有系统注入标记等**与 epoch 无关**的事实，
 * 一并丢掉会让复制出的消息改变语义。
 */
function withoutContextEpoch(metadata: Message["metadata"]): Message["metadata"] | undefined {
  if (!metadata || typeof metadata !== "object") return metadata;
  if (!Object.prototype.hasOwnProperty.call(metadata, "contextEpoch")) return metadata;
  const { contextEpoch: _epoch, ...rest } = metadata as Record<string, unknown>;
  return Object.keys(rest).length > 0 ? (rest as Message["metadata"]) : undefined;
}

/** 复制附件时解析正文（顺序与理由见 `copyMessageToSession`） */
function attachmentContentForCopy(att: MessageAttachment): string | undefined {
  if (typeof att.content === "string" && att.content.length > 0) return att.content;
  const row = domainReadOne<{ content: string | null }>(
    ATTACHMENT_TABLE,
    { id: att.id },
    (r) => ({ content: (r.content as string | null) ?? null }),
  );
  if (row?.content) return row.content;
  const cached = getAttachmentContentCached(att.id);
  if (cached) return cached;
  return undefined;
}

// ========== 迁移期：索引写分流到 Rust（P3 第 6 段） ==========
//
// ## 为什么索引写要整体交给 Rust
//
// 渲染侧的索引写不是"一次简单 upsert"：它要同时处理 messages 主行 +
// `generated_files` / `retrieved_sources` 两个 JSON 列 + **整批替换 tool_calls**
// （先 DELETE 再逐条 INSERT）。拆成多条 IPC 的话，中途失败会留下
// "消息更新了但工具调用只写了一半"的不一致状态。
// 所以 Rust 侧做成单事务复合命令 `messages.upsert_index`，这里只负责把行数据传过去。
//
// ## 为什么这次可以直接切（与只追加面不同）
//
// `createMessage` / `updateMessage` 的结构本来就是：
//   ① 权威日志（先写、必须成功）→ ② 索引（尽力而为、失败上报）
// 索引侧**已经很明确地是"best-effort + 可重建"**：失败会走 `reportPersistFailure`，
// 而数据不丢（权威副本在会话 JSONL 里）。
// 因此把 ② 换成"异步发往 Rust"不引入新的丢数据风险，也不产生读写分裂
// （读的是索引，索引的权威版本在 Rust；旧库那份只是过渡期缓存）。
//
// ## 返回 false 的含义
//
// 返回 false = "本次不接手，请调用方走原来的旧路径"。这样：
// - 端口未注册（**第 19 轮起这是"没有可用存储"的唯一形态**；原来的"引擎是 wasm"已随旧引擎删除）
//   → 完全维持原行为；
// - 读不到 base 行（更新路径）→ 回退到原路径，不猜数据。

/**
 * ## GAP-LIST `O-42`：**写消息 → 读计数同步可见**的读模型增量
 *
 * ### 被治的缺陷（真机时序）
 *
 * `sessions.message_count` 在引擎侧是**权威**并由 `repo.rs::bump_session_message_count`
 * 在 `messages.upsert_index` 的同一个事务里维护（引擎是唯一写入者 —— 渲染侧**绝不**
 * 自己往那一列加一，见 `session.ts::updateSession` 的 `message_count 不写回` 那段）。
 * 而渲染侧镜像读到它隔着一次 IPC ⇒ 「这条消息的计数**落地了没有**」在这里看不出来。
 *
 * 于是 `session-read-state.ts::markSessionUnread` 只能在注释里记一笔取舍：
 * 计数不可见时把水位多踩一格（"宁可多显示 1 条，也不能一条都不显示"）。
 * 那个取舍在**标未读先于写消息**的调用形态下是必要的（`App.tsx::safeAddMessage`
 * 里 `deliverOwnedMessage(...)` 原来排在 `persistLoopMessages()` 之前）：
 * 标的那一刻 `known` 必然是旧值，不踩一格就一条都不显示。
 *
 * ### 这里做什么（以及**刻意不做什么**）
 *
 * 写入路径在**同一个同步段**里把这次写入算进读模型：
 *
 * - 本进程**首次**看到这条消息 id（= 引擎那边会走 `exists == 0` 的新增分支 ⇒ `bump +1`）
 *   ⇒ 该会话的读模型计数 **+1**；
 * - 同一条 id 再写（覆盖写，例如助手消息的流式中间态 → 定稿）⇒ **不加**（引擎也不加）；
 * - Rust 把权威计数回传（`messages.upsert_index` 的 `session_message_count`）⇒
 *   **归零对账**：增量清掉、镜像行按引擎真值更新 —— 增量的生命周期**有界到一次 IPC 往返**，
 *   它不会替代权威、也不会与权威打架。
 *
 * ⚠️ **绝不写引擎那一列**：这里只动渲染侧读模型的增量（`messageCountAdjustment`），
 * `sessions.message_count` 的写入者仍然只有引擎与显式对账（`maintenance.ts`）。
 * 对照 `src/test/session-count-authority.test.ts`（SC-1：不给 `messageCount` 时
 * 写穿命令里不许出现那一列）—— 本机制没有新增任何一条 `crud.upsert sessions` 写路径。
 *
 * ⚠️ **它不是"第二份计数真相"**：增量只在"写入已发给引擎、权威回执还没到"这个窗口里非零，
 * 且**只对本次写入生效**；任何一次镜像重载（`ensureLoaded` 走整会话读）都会让
 * 读数回到引擎真值，而增量会在下一个成功的写入回执上被清掉
 * （见 `noteMessageCountAuthoritative`）。
 *
 * ⚠️ **并发写的收敛**（如实记账）：连续两次写（例如一轮里的两条消息）时，两次回执
 * 各自携带**自己那一刻**的权威计数，后到的那次会把镜像对齐到"它那一刻"的值；
 * 而**增量在第一次回执就被清掉了** ⇒ 第二次回执落地之前，读数可能少算一条。
 * 这是**有界且自愈**的（下一次回执或任何一次镜像重载即收敛），代价与收益相比可接受：
 * 反过来的设计（增量只在"所有在途写都回来"之后才清）需要一份在途计数表，
 * 而那正是本项目一直在删的那类中间状态。
 */
const messageCountAdjustment = new Map<string, number>();

/**
 * 本进程**已经记录过增量**的消息 id（按会话分组）。
 *
 * 判据取"这条 id 是不是本进程第一次写"而不是"库里有没有这一行"：
 * 后者要读镜像，而镜像可能还没加载完 / 该会话不在镜像里（`applyMessageWrite` 明确
 * 不把会话标记为已加载）—— 用它判会**漏加**（读不到就当成"已存在"）。
 * 而"覆盖写"（流式中间态 → 定稿）与"新增"的区别正是引擎侧 `exists == 0` 那个分支，
 * 渲染侧能表达它的最省事实就是"这条 id 这次是不是第一次被写"。
 *
 * 有界：每个会话最多记 `MAX_TRACKED_WRITTEN_IDS` 条 id，超出按插入序丢最旧的
 * （丢了最多让一次覆盖写被误判成新增 ⇒ 读数多 1，且下一次镜像重载即收敛；
 *  反过来"记得太多"才是真的内存问题）。
 */
const onWrittenFreshIds = new Map<string, Set<string>>();
const MAX_TRACKED_WRITTEN_IDS = 20_000;

/** 标一次"这条消息是本进程首次写入"；返回是否**首次**（= 引擎那边会 +1） */
function noteWrittenOnce(sessionId: string, messageId: string): boolean {
  let seen = onWrittenFreshIds.get(sessionId);
  if (!seen) {
    seen = new Set<string>();
    onWrittenFreshIds.set(sessionId, seen);
  }
  if (seen.has(messageId)) return false;
  seen.add(messageId);
  if (seen.size > MAX_TRACKED_WRITTEN_IDS) {
    const drop = seen.size - MAX_TRACKED_WRITTEN_IDS;
    let n = 0;
    for (const old of seen) {
      seen.delete(old);
      if (++n >= drop) break;
    }
  }
  return true;
}

/**
 * 写入路径的**镜像同步**（由 `writeIndexViaRust` 在 IPC 之前调用，与 `applyMessageWrite`
 * 同一个"先本地、再写穿"的段里）：本进程首次写入这条 id ⇒ 该会话读模型计数 +1。
 *
 * @returns 是否真的记了一次增量（供"这条到底是新增还是覆盖写"的判据使用）
 */
function noteMessageWroteToMirror(sessionId: string, messageId: string): boolean {
  if (!sessionId || !messageId) return false;
  if (!noteWrittenOnce(sessionId, messageId)) return false;
  messageCountAdjustment.set(sessionId, (messageCountAdjustment.get(sessionId) ?? 0) + 1);
  return true;
}

/**
 * 引擎的**权威计数**回来了 ⇒ 把该会话的增量清掉（写路径的归零点）。
 *
 * @param authoritative 引擎给的该会话消息总数；读不到（老引擎 / 端口不带这个字段）时传 `undefined`
 *   ⇒ **什么都不做**（宁可继续用有界增量，也不要把"不知道"当成"就是这么多"）。
 * @returns 是否执行了归零
 */
function noteMessageCountAuthoritative(sessionId: string, authoritative: number | undefined): boolean {
  if (!sessionId) return false;
  if (typeof authoritative !== "number" || !Number.isFinite(authoritative) || authoritative < 0) return false;
  messageCountAdjustment.delete(sessionId);
  /*
   * 顺手把镜像行也按引擎真值对齐：`applyMessageWrite` 只写消息行，不碰 `sessions` 域
   * —— 而这一列本来就是引擎在维护，拿到权威值就照它改镜像（**只改镜像，不写引擎**，
   * 所以不会与 `crud.upsert` 那条"未提供即保持原值"的规则打架）。
   * 镜像里没有这个会话 / `sessions` 域没接手 ⇒ 什么事都不发生（下一次整域加载会拿到真值）。
   */
  try {
    const row = domainReadOne<Record<string, unknown>>("sessions", { id: sessionId }, (r) => r);
    if (row && Number(row.message_count ?? NaN) !== authoritative) {
      const port = getStoragePort() as unknown as {
        domains?: { applyWrite?: (table: string, row: Record<string, unknown>, pk?: string) => void };
      } | null;
      port?.domains?.applyWrite?.("sessions", { id: sessionId, message_count: authoritative });
    }
  } catch {
    /* 镜像对齐失败不影响主流程：增量已经清掉，读模型回到镜像里的引擎值 */
  }
  return true;
}

/**
 * 该会话**尚未被引擎权威值吸收**的写增量（读模型用；没有就返回 0）。
 *
 * 读侧（`session.ts::getSession` / `listSessions`）把它加到镜像的 `message_count` 上，
 * 于是"刚写进去的消息"在同一个同步段里就**算得进**未读数 —— 那是 `O-42` 里
 * `markSessionUnread` 去掉"多踩一格"的前提。
 */
export function pendingMessageCountAdjustment(sessionId: string): number {
  return messageCountAdjustment.get(sessionId) ?? 0;
}

/** 测试用：清掉读模型增量与"本进程写过哪些 id"的记忆（避免用例之间串味） */
export function __resetMessageCountAdjustment(): void {
  messageCountAdjustment.clear();
  onWrittenFreshIds.clear();
}

type RustMessagePortLike = {
  data: {
    execute(cmd: string, params?: Record<string, unknown>): Promise<{ written: number }>;
    /**
     * **结构化结果**通道（第 45 轮线协议审计 P1-1 之后这里必须有它）。
     *
     * 声明成可选：它是可选能力（`port.ts` 的 `StorageDataPort.command?`），
     * 调用方必须显式处理"没有它"这一态（`fts.rebuild` 就是这么做的：缺能力就抛，
     * 而不是静默返回 0 —— "字段读不到就取默认值"正是本项目一直在消灭的模式）。
     */
    command?: <R>(cmd: string, params?: Record<string, unknown>) => Promise<R>;
  };
  messages?: {
    isLoaded(sessionId: string): boolean;
    /**
     * 镜像**正在加载中**（第 49 轮）。
     *
     * 声明成可选：真实端口与内存端口都有，但极简假端口可能没有 ——
     * 缺省时按"不是在途"处理（退化成旧行为：分不清"还没到"与"读不到"，
     * 与改之前一致，不会更糟）。
     */
    isLoading?(sessionId: string): boolean;
    /**
     * **按会话**判截断（第 184 波 S3）。
     *
     * 原来这一行是"不带会话"的 `isTruncated()`，而真端口那个标记是**全局且永不复位**的：
     * 只要有一个会话超过单会话上限，`rustMessageSource` 就对**所有**会话返回 null
     * （索引读整批作废）。现在问的是"**这个**会话的加载被截断了吗"。
     */
    isTruncated(sessionId: string): boolean;
    ensureLoaded(sessionId: string, onLoaded?: () => void): void;
    list(sessionId: string): Array<{
      id: string;
      session_id: string;
      role: string;
      content: string;
      reasoning?: string | null;
      timestamp: number;
      model?: string | null;
      status?: string | null;
      hidden?: number;
      /** 索引裁剪标记（第 44 轮）：`hidden=1 && trimmed=1` = 被裁剪而不是被压缩 */
      trimmed?: number;
    }>;
    byIdLookup(id: string): { id: string; session_id: string } | undefined;
    hiddenIds(sessionId: string): Set<string>;
    count(sessionId: string): number;
    /**
     * 作废并重新加载该会话镜像（第 38 轮）。
     *
     * 声明为可选：真实端口（`RustMessageMirror`）与测试用的内存端口都有，
     * 但契约测试里的极简假端口可能没有 —— 缺省时 `reloadSessionMessages`
     * 会退化成"只清日志缓存"的旧行为，不会抛。
     */
    reload?(sessionId: string, onLoaded?: () => void): void;
  };
  applyMessageWrite?(row: Record<string, unknown> & { id: string; session_id: string }): void;
  applyMessageDelete?(sessionId: string, ids: string[]): void;
  /**
   * 索引裁剪的镜像同步（第 44 轮）：把这批行标成 `hidden=1, trimmed=1`。
   *
   * 声明为可选：真实端口与假端口都有，但契约测试里的极简假端口可能没有 ——
   * 缺省时读路径靠引擎下次加载时的真实列值收敛（不会抛、不会错）。
   */
  applyMessageTrim?(sessionId: string, ids: string[]): void;
};

/**
 * `tool_calls` 的同步读缓存（P5 第 10 段）。
 *
 * ## 为什么需要它
 *
 * 消息索引早就分流到 Rust 了（`writeIndexViaRust`），而 `tool_calls` 一直是"写旧库"：
 * `addToolCall` / `updateToolCall` 走 `getDatabase()`，`getMessage` 也从旧库读。
 * 于是工具调用成了整条消息链上**最后一处读写分裂**：
 * - 消息正文：写在 Rust、读在镜像 ✅
 * - 工具调用：写在旧库、读在旧库，但 Rust 侧那份只有 `upsert_index` 时写过一次
 *
 * 后果直接对应用户现场那个现象 —— **模型看不到自己这次调用的结果**（于是反复重发同一个
 * 工具调用）。这里补上缓存，让"刚写进去的工具调用立刻读得到"，与消息正文同一条规则。
 *
 * ## 为什么是缓存而不是镜像
 *
 * 工具结果全文往往很大，进镜像等于把 P6 刚清掉的内存占用请回来。所以：
 * 按 `messageId` 存"这条消息的工具调用"，只在**被读过**的消息上驻留，且有上限。
 */
/**
 * 本进程内**已软删除（hide）**的消息 id，按会话分组（第 39 轮）。
 *
 * 用途见 `hiddenMessageIds` 的说明：镜像未就绪时，它是"刚隐藏过"这一事实的唯一来源，
 * 缺了它就会把已压缩的消息复活（用户现场那个"移除 840 条、token 一点没降"）。
 * 容量有界：每个会话最多记 5 万个 id，超出丢最旧的（宁可少记也不无限涨）。
 */
const localHiddenIds = new Map<string, Set<string>>();
const LOCAL_HIDDEN_MAX = 50_000;

function rememberHidden(sessionId: string, id: string): void {
  let set = localHiddenIds.get(sessionId);
  if (!set) {
    set = new Set<string>();
    localHiddenIds.set(sessionId, set);
  }
  set.add(id);
  if (set.size > LOCAL_HIDDEN_MAX) {
    // Set 迭代序 = 插入序：删掉最早的那批
    const drop = set.size - LOCAL_HIDDEN_MAX;
    let n = 0;
    for (const old of set) {
      set.delete(old);
      if (++n >= drop) break;
    }
  }
}
const TOOL_CALL_CACHE_LIMIT = 200;
const toolCallCache = new Map<string, ToolCall[]>();

function cacheToolCalls(messageId: string, calls: ToolCall[]): void {
  // Map 的插入序即 LRU 序：删了再插 = 移到最近使用
  toolCallCache.delete(messageId);
  toolCallCache.set(messageId, calls);
  while (toolCallCache.size > TOOL_CALL_CACHE_LIMIT) {
    const oldest = toolCallCache.keys().next().value;
    if (oldest === undefined) break;
    toolCallCache.delete(oldest);
  }
}

/** 写路径调用：缓存立即反映本次写入（不依赖任何异步往返） */
function mergeCachedToolCall(messageId: string, call: ToolCall): void {
  const existing = toolCallCache.get(messageId) ?? [];
  const idx = existing.findIndex((c) => c.id === call.id);
  const next = idx >= 0 ? existing.map((c) => (c.id === call.id ? call : c)) : [...existing, call];
  cacheToolCalls(messageId, next);
}

const toolCallWarmInFlight = new Set<string>();

/**
 * 异步预热某条消息的工具调用（端口可用时走 Rust）。
 * 未命中缓存时触发，下一次同步读即命中 —— 与附件正文预热同一套约定。
 */
function warmToolCalls(messageId: string): void {
  const port = rustMessagePort();
  if (!port || toolCallWarmInFlight.has(messageId)) return;
  toolCallWarmInFlight.add(messageId);
  /**
   * ⚠️ **必须走 `command`（返回结构化结果），不能用 `execute`**（第 14 轮修正）。
   *
   * `data.execute` 刻意把结果压成 `{ written }`（见 `rust-port.ts` 的说明）——
   * 用它读 `tool_calls.list` 永远拿不到 `items`，于是这个"异步预热"**从来没有预热成功过**：
   * 缓存一直是空的，而 `getMessage` 的端口分支只认那个缓存（它不读旧库），
   * 真实形态就是"**刚写的工具调用、同步读读不到**"，连带 fork 复制时整批丢失。
   */
  const probe = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  const call = probe.command
    ? probe.command<{ items?: unknown[] }>("tool_calls.list", { message_id: messageId })
    : port.data.execute("tool_calls.list", { message_id: messageId });
  void call
    .then((r) => {
      const rows = (r as { items?: unknown[] })?.items;
      if (!Array.isArray(rows)) return;
      cacheToolCalls(
        messageId,
        rows.map((raw) => {
          const o = (raw ?? {}) as Record<string, unknown>;
          let args: Record<string, unknown> = {};
          try {
            args = typeof o.args === "string" ? JSON.parse(o.args) : ((o.args as Record<string, unknown>) ?? {});
          } catch {
            args = {};
          }
          let metadata: Record<string, unknown> | undefined;
          try {
            metadata =
              typeof o.metadata === "string" ? JSON.parse(o.metadata) : (o.metadata as Record<string, unknown> | undefined);
          } catch {
            metadata = undefined;
          }
          return {
            id: String(o.id ?? ""),
            tool: String(o.tool ?? ""),
            args,
            result: (o.result as string | null) ?? undefined,
            status: (o.status as ToolCall["status"]) ?? "running",
            ...(metadata ? { metadata } : {}),
          } as ToolCall;
        }),
      );
    })
    .catch((e) => {
      // 工具调用热身失败不阻塞读：下面是旧库兜底
      reportPersistFailure("message.toolCalls.warm", e, "工具调用未能从索引预热（本次读回退旧路径）");
    })
    .finally(() => toolCallWarmInFlight.delete(messageId));
}
function rustMessagePort(): RustMessagePortLike | null {
  if (!hasStoragePort()) return null;
  // 第 19 轮：`if (port.kind !== "rust") return null;` 已删（`kind` 是常量 "rust"，恒不成立）。
  return getStoragePort() as unknown as RustMessagePortLike;
}

/**
 * 取某会话可用的 Rust 消息索引源 —— **未加载完就返回 null**（读写必须同处）。
 *
 * 这条规则与只追加面完全一致：只有该会话的索引**已完整加载**，才允许读写都走 Rust。
 * 否则继续用旧库那份（旧库的 hidden 状态虽然旧，但读写都在同一处，不会出现
 * "写进 Rust、读到的 hidden 是旧的"这种把压缩消息复活的情形）。
 *
 * 副作用：默认每次调用都会顺带触发一次惰性加载，因此最迟在该会话第二次访问时切过来。
 *
 * ⚠️ `hydrate = false` 时**完全不触发加载**（`ensureLoaded` 一次都不发）：只回答
 * "现在这份镜像可用吗"。水位这类读者必须传 false —— 打开/切换会话时把整份正文
 * 读进渲染进程正是 WS3/WS4 要消灭的 OOM 形态（它以前由"预热镜像"造成）。
 */
function rustMessageSource(sessionId: string, hydrate = true): RustMessagePortLike | null {
  const port = rustMessagePort();
  if (!port?.messages) return null;
  if (hydrate) port.messages.ensureLoaded(sessionId);
  if (!port.messages.isLoaded(sessionId)) return null;
  // 加载被上限截断时不能用镜像（集合不完整 → hidden 判定会错 → 可能复活消息）
  // ⚠️ 判据**按会话**（第 184 波 S3）：别的会话被截断不该把这个会话的索引读一起判死
  if (port.messages.isTruncated(sessionId)) return null;
  return port;
}

/**
 * 这次读**有没有真的拿到数据**（第 47 轮补，UI/UX 审计 P1）。
 *
 * ## 为什么需要它
 *
 * `listMessages(sessionId)` 返回空有两种完全不同的原因，而调用方（UI）只看得到"空"：
 * 1. 这个会话**确实没有消息**（新建的、或用户删光了）→ 界面显示"开始新对话"是对的；
 * 2. **读没有真的发生**（端口未注册 / 该会话的消息镜像还没接手 / 被上限截断）
 *    → 界面显示"开始新对话"是**错的**：用户会以为自己 27 条消息的会话被清空了
 *    （仓库自己记过一次真机事故，就是这个形态），之后输入的每句话都追加进这个
 *    他以为"空"的会话。
 *
 * ## 判据为什么不看"返回了空"
 *
 * 因为"空"本身分不出上面两种。这里看的是**读路径是否处于可用状态**：
 * 与 `rustMessageSource()` 完全同一套判据（端口在 + 该会话镜像已加载 + 没被截断），
 * 只是把"不路由"这件事**如实报出来**而不是静默降级。
 *
 * ⚠️ 有一个诚实的残留缺口：**端口就绪、镜像也加载了，但 JSONL 权威日志还没 hydrate**
 * 时，`listMessages` 可能仍然返回空。那种情况下这里会说"读到了"，
 * 界面于是显示欢迎页 —— 与改之前的行为一致（不会更糟），
 * 而 store 里那条"空结果就订阅镜像就绪后重读"的补丁正是为它准备的。
 * 要彻底消掉这个缺口得让 `listMessages` 自己区分三态，那是另一次改造。
 */
// ========== 消息条数（权威计数）：隐藏状态的最小事实来源 ==========

/**
 * 某会话消息条数的**权威计数快照**（一次 `messages.count`，**不读任何消息正文**）。
 *
 * ## 为什么它取代了"预热整会话镜像"
 *
 * 水位 / 自动压缩只需要知道**隐藏状态**（有多少条被隐藏），而旧实现为了这点事实
 * 把整份会话索引（所有正文）读进渲染进程：`warmSessionMessageMirror` →
 * `rustMessageSource()` → `RustMessageMirror.ensureLoaded`。大会话（真机 669 个会话 /
 * 942 MB 库）光切换会话就能把渲染进程推到 GB 级 —— 与 WS3/WS4 的 OOM 是同一根因。
 *
 * 引擎早就有 O(1) 的 `messages.count`（`repo.rs::messages_count`：
 * `total` 含 hidden、`visible` = `hidden = 0`、`hidden` = 两者之差），
 * 一次 IPC、常数内存。所以"隐藏状态是否已知"改由它回答。
 */
export interface SessionMessageCountFacts {
  /** 索引里的总行数（**含**被压缩/裁剪隐藏的行，与 `sessions.message_count` 同口径） */
  total: number;
  /** `hidden = 0` 的行数（= 默认可见集的大小） */
  visible: number;
  /** 被隐藏的行数（压缩 + 索引裁剪） */
  hidden: number;
  /** 读到这份计数的时刻（`Date.now()`）；陈旧时调用方可以再 warm 一次 */
  at: number;
}

/**
 * 计数状态 —— **四态，不许把"读失败"压成"没有"**（本仓的通用纪律）。
 *
 * - `pending`：已发出 `messages.count`，结果还没回来 ⇒ 隐藏状态**未知**；
 * - `known`：读到了 ⇒ 隐藏状态**权威**（哪怕整份镜像没加载）；
 * - `failed`：读失败 ⇒ **未知**（等下一次 warm；绝不按"0 条"处理）；
 * - `unsupported`：这条端口没有计数能力（极简端口/没有 `messages`）⇒
 *   隐藏状态由本地那份数据自洽表达，按**权威**处理（与旧实现"没有端口 ⇒ true"一致）。
 */
export type SessionMessageCountStatus = "pending" | "known" | "failed" | "unsupported";

interface SessionMessageCountEntry {
  status: SessionMessageCountStatus;
  facts: SessionMessageCountFacts | null;
  /** 最近一次**尝试**的时刻（成功时与 `facts.at` 相同） */
  at: number;
  /**
   * 取这份计数时的存储端口。
   *
   * 端口一换（启动重新注册 / 测试换基座），这份计数就属于**另一份数据** ——
   * 必须当场作废，否则"上一个端口的 3 条"会被当成本端口的真值。
   */
  port: unknown;
}

const messageCountEntries = new Map<string, SessionMessageCountEntry>();
const messageCountInFlight = new Map<string, Promise<SessionMessageCountFacts | null>>();

/** 当前端口的计数条目（端口换过 ⇒ 视为从未 warm 过） */
function messageCountEntryOf(sessionId: string): SessionMessageCountEntry | null {
  const entry = messageCountEntries.get(sessionId);
  if (!entry) return null;
  if (entry.port !== (rustMessagePort() as unknown)) return null;
  return entry;
}

/**
 * 已缓存的**权威计数**（同步；没有就返回 `null`）。
 *
 * 只回答"这份快照在不在"，**不触发任何 IO**：调用方（水位）拿它当
 * "读到的可见集是否完整"的校验和。
 */
export function getSessionMessageCountFacts(
  sessionId: string,
): Readonly<SessionMessageCountFacts> | null {
  const entry = messageCountEntryOf(sessionId);
  return entry?.status === "known" ? entry.facts : null;
}

/** 计数状态（诊断/判据用；`null` = 从没 warm 过或端口已换） */
export function getSessionMessageCountStatus(sessionId: string): SessionMessageCountStatus | null {
  return messageCountEntryOf(sessionId)?.status ?? null;
}

/**
 * 读一次某会话的**权威计数**并缓存（O(1)，不读消息正文、不触发镜像加载）。
 *
 * ## 语义
 *
 * - 成功 ⇒ `{ total, visible, hidden, at }` 快照 + 状态 `known`；
 * - 失败 ⇒ 状态 `failed`（**未知**，不是 0），同时按既有的持久化失败通道上报；
 * - 没有计数能力 ⇒ 状态 `unsupported`（本地数据自洽，按权威处理）。
 *
 * ## 为什么可以反复调用
 *
 * 同一会话的并发调用**合并成一次** IPC（`messageCountInFlight`）。
 * `minIntervalMs` 给高频读者（水位）限流：距上一次**尝试**不足这个毫秒数就直接返回
 * 缓存结果、不发命令 —— 否则"每 2 秒一拍"的轮询会变成每拍一次 IPC。
 *
 * @returns 计数快照；读不到（pending/failed/unsupported）返回 `null`
 */
export async function warmSessionMessageCounts(
  sessionId: string,
  opts: { minIntervalMs?: number } = {},
): Promise<SessionMessageCountFacts | null> {
  if (!sessionId) return null;
  const port = rustMessagePort();
  const command = port?.data?.command;
  if (!port?.messages || typeof command !== "function") {
    /**
     * 没有端口 / 没有 `messages` 能力 / 没有结构化命令能力：
     * 这条路径上的隐藏状态由**本地那份数据**表达（自洽），
     * 所以按 `unsupported`（= 权威）处理，不把"读不到计数"当成"未知"。
     */
    messageCountEntries.set(sessionId, {
      status: "unsupported",
      facts: null,
      at: Date.now(),
      port: port as unknown,
    });
    return null;
  }
  const existing = messageCountEntryOf(sessionId);
  const minIntervalMs = Math.max(0, Math.floor(Number(opts.minIntervalMs ?? 0) || 0));
  if (existing && minIntervalMs > 0 && Date.now() - existing.at < minIntervalMs) {
    return existing.status === "known" ? existing.facts : null;
  }
  const inFlight = messageCountInFlight.get(sessionId);
  if (inFlight) return inFlight;

  messageCountEntries.set(sessionId, {
    status: "pending",
    /* 保留上一次读到的快照，供"陈旧的校验和"使用（状态本身是 pending = 未知） */
    facts: existing?.status === "known" ? existing.facts : null,
    at: Date.now(),
    port: port as unknown,
  });

  const job = (async (): Promise<SessionMessageCountFacts | null> => {
    try {
      /**
       * ⚠️ 必须 `.call(port.data, …)`：真端口的 `command` 第一句是
       * `this.traceDestructive(...)`，脱离对象调用会当场 TypeError（INDEX-CALL-1）。
       */
      const raw = await command.call(port.data, "messages.count", { session_id: sessionId });
      const wire = (raw ?? {}) as {
        total?: unknown;
        count?: unknown;
        visible?: unknown;
        hidden?: unknown;
      };
      const total = wireNumberOrNull(wire.total ?? wire.count);
      const hiddenWire = wireNumberOrNull(wire.hidden);
      let visible = wireNumberOrNull(wire.visible);
      if (visible === null && total !== null && hiddenWire !== null) visible = total - hiddenWire;
      if (total === null || visible === null) {
        throw new Error(
          `messages.count 返回的形状不符合契约（total=${String(wire.total)} visible=${String(wire.visible)}）`,
        );
      }
      const facts: SessionMessageCountFacts = {
        total,
        visible,
        hidden: hiddenWire ?? Math.max(0, total - visible),
        at: Date.now(),
      };
      messageCountEntries.set(sessionId, {
        status: "known",
        facts,
        at: facts.at,
        port: port as unknown,
      });
      return facts;
    } catch (e) {
      messageCountEntries.set(sessionId, {
        status: "failed",
        facts: null,
        at: Date.now(),
        port: port as unknown,
      });
      reportActionFailure(
        "message.warmSessionMessageCounts",
        e,
        `会话 ${sessionId} 的消息计数读不到：水位/压缩的隐藏状态判据按「未知」处理（不会为此加载整份消息镜像）`,
      );
      return null;
    } finally {
      messageCountInFlight.delete(sessionId);
    }
  })();
  messageCountInFlight.set(sessionId, job);
  return job;
}

/**
 * **不触发整会话加载**的可见消息读（水位 / 上下文面板用）。
 *
 * ## 为什么必须存在
 *
 * `listVisibleMessages()` 会经过 `listMessagesFromIndex()` → `rustMessageSource()`，
 * 后者**默认 `ensureLoaded`** —— 也就是"算一次水位 = 把整会话正文读进渲染进程"。
 * 打开/切换会话时正是它在制造 OOM（旧实现还额外用 `warmSessionMessageMirror` 主动踩一脚）。
 *
 * 这里只用**已经在内存里**的数据：已加载的索引镜像 + 有界日志尾部窗口。
 * 集合是否完整不靠猜：读数与权威计数（`messages.count.visible`）对不上就是**不完整**。
 *
 * @returns `messages`（可见集）、`facts`（权威计数快照，可能为 null）、
 *   `countsConsistent`（有计数且条数一致 —— 这份集合就是权威可见集）
 */
export function readVisibleMessagesWithoutLoad(sessionId: string): {
  messages: Message[];
  facts: Readonly<SessionMessageCountFacts> | null;
  countsConsistent: boolean;
} {
  const all = listMessagesMergedInternal(sessionId, undefined, { hydrate: false });
  const messages = all.filter((m) => !(m as any).hidden);
  const facts = getSessionMessageCountFacts(sessionId);
  return {
    messages,
    facts,
    countsConsistent: facts !== null && messages.length === facts.visible,
  };
}

/**
 * ★ 全量审计（用户现场）：**权威隐藏状态是否已就绪**。
 *
 * 为什么必须有这个判据：软删（压缩隐藏）的真相只在**索引镜像**里。日志侧只有墓碑，
 * 而「日志已 hydrate、索引镜像还没加载」的那个窗口里，`hiddenMessageIds()` 拿不到任何 id ⇒
 * 已被隐藏的历史会被整批当成可见 —— 真机实测：同一会话在索引侧可见 21 条（5,690 token ≈ 5%），
 * 而日志视图是 149 条（102,317 token ≈ 99%，剩 1,363 token）。用户看到的正是那条 99% 横幅，
 * 镜像就绪后它自己消失。
 *
 * ## 语义（WS3/WS4 残余：这条判据**不再要求**整份镜像）
 *
 * 满足任一条即权威：
 * 1. **权威计数已知**（`messages.count` 成功）—— 这就是"隐藏状态已知"，
 *    即使一条正文都没读进渲染进程。⚠️ 计数只给"有多少条可见"，
 *    所以读数用它当校验和（见 `readVisibleMessagesWithoutLoad`）；
 * 2. **镜像已经加载**（`isLoaded` 且没被截断）—— 与旧判据一致，但**不再触发加载**
 *    （`ensureLoaded` 一次都不发）；
 * 3. 没有端口 / 没有 `messages` 能力 / 没有计数能力 —— 本地数据自洽。
 *
 * 其余（`pending` / `failed` / 从没 warm 过且镜像没加载）⇒ **false（未知）**。
 * 读失败也是未知：宁可晚一拍弹横幅，也不许误报「快满了」。
 */
export function isHiddenStateAuthoritative(sessionId: string): boolean {
  try {
    /* 没有端口：旧库/内存路径自洽（hidden 就在那份数据里）⇒ 权威 */
    if (!hasStoragePort()) return true;
    const raw = rustMessagePort();
    /**
     * 端口在但**没有 messages 能力**：这条路上隐藏状态由旧库那份数据表达，同样自洽 ⇒ 权威。
     */
    if (!raw?.messages) return true;
    const entry = messageCountEntryOf(sessionId);
    if (entry?.status === "known") return true;
    /**
     * `unsupported` = 这条端口没有计数能力（极简端口/能力缺失）：
     * 本地那份数据就是唯一真相面，按权威处理（与"没有端口"同一条理由）。
     */
    if (entry?.status === "unsupported") return true;
    /**
     * 镜像**已经加载**时同样权威（不触发加载：这里只读 `isLoaded`）。
     *
     * 这一支保留了旧行为对"显式全量读者"（fork/导出/agent 建上下文）的兼容：
     * 它们本来就会把镜像读进来，此时隐藏集合是完整的。
     */
    if (raw.messages.isLoaded(sessionId) && !raw.messages.isTruncated(sessionId)) return true;
    /**
     * 2026-12 根因修复：索引分页本身携带 `hidden` 列，**索引就是隐藏状态的权威**。
     * 以前这里要求"整份消息镜像已加载"才算权威；现在 UI/上下文都走 `messages.page`，
     * 再要求镜像加载会让压缩在水位达标时静默不触发（真机表现为“快满了却不压”）。
     */
    if (typeof (raw.messages as { messagesPage?: unknown }).messagesPage === "function") return true;
    return false;
  } catch {
    /* 判据本身出错 ⇒ 按未知处理（宁可晚一拍弹横幅，也不许误报「快满了」） */
    return false;
  }
}

/** 测试隔离：清掉计数快照/状态/在途（避免用例之间串味） */
export function __resetSessionMessageCountsForTests(): void {
  messageCountEntries.clear();
  messageCountInFlight.clear();
}

export function isMessagesReadUnavailable(sessionId: string): boolean {
  let unavailable = false;
  try {
    const port = rustMessagePort();
    if (!port?.messages) {
      // 端口没注册 / 没有 messages 能力 —— 这次读根本没有数据源
      unavailable = true;
    } else {
      port.messages.ensureLoaded(sessionId);
      if (!port.messages.isLoaded(sessionId)) {
        /**
         * ## 第 49 轮：**"还没到"不是"读不到"**
         *
         * `ensureLoaded` 是**触发**加载（按会话惰性），所以"刚触发、任务在途"
         * 与"触发过但没成功"在这一刻都表现为 `isLoaded === false`。
         * 前者应当渲染成"加载中"，后者才是"暂时读不到"。
         *
         * 真机实测（打包版，277 条消息的会话）：启动后第 225~379ms 界面渲染的是
         * 「暂时读不到这个会话的历史消息」—— 那只是惰性加载的正常过程
         * （154ms 后消息就出来了）。每次启动对着一条 277 条的会话说一次"读不到"，
         * 用户会以为存储坏了；而"喊狼来了"喊多了，真正的"读不到"就没人信了。
         */
        const pending = typeof port.messages.isLoading === "function" && port.messages.isLoading(sessionId);
        if (!pending) unavailable = true;
      } else if (port.messages.isTruncated(sessionId)) {
        // 被上限截断时镜像不完整：读到的"空/少"都不是真值，同样算"读不到"（按会话判，S3）
        unavailable = true;
      }
    }
  } catch {
    /**
     * 判据本身出错 → 按"读不到"处理（宁可多显示一个重试入口，
     * 也不要把"读不到"渲染成"你没有数据"）。
     *
     * 注意这里**不写裸 `return true`**：那在 B 类（假成功）门禁里是"catch 里返回成功"
     * 的形状，语义含糊。先赋值再统一 return，控制流一眼可读
     * —— 门禁抓到过我一次，它的意见是对的。
     */
    unavailable = true;
  }
  return unavailable;
}

/**
 * 该会话的消息**正在加载中**（第 49 轮）—— "还没到"，不是"读不到"。
 *
 * 与 `isMessagesReadUnavailable` 是**互斥**的两态：
 * 调用方（`store.loadMessages`）据此渲染"加载中"而不是告警。
 * 极简假端口没有 `isLoading` 能力时返回 false（那些端口本来就是同步的、
 * 不存在"在途"这一态）。
 */
export function isMessagesReadPending(sessionId: string): boolean {
  let pending = false;
  try {
    const port = rustMessagePort();
    if (port?.messages && typeof port.messages.isLoading === "function") {
      pending = !port.messages.isLoaded(sessionId) && port.messages.isLoading(sessionId);
    }
  } catch {
    pending = false;
  }
  return pending;
}

/** 镜像行 → Message（与 SQLite 行映射保持同一语义） */
function messageRowToMessage(r: {
  id: string;
  session_id: string;
  role: string;
  content: string;
  reasoning?: string | null;
  timestamp: number;
  model?: string | null;
  status?: string | null;
  /** `generated_files` 的 JSON 文本（第 14 轮：这一列从前没有被映射回来） */
  generated_files?: string | string[] | null;
  /**
   * `retrieved_sources` 的 JSON 文本（**B-3**：这一列同样是"写了但读不回来"）。
   *
   * 两种形态都要认（snake / camel）：镜像行给的是库里的列名 `retrieved_sources`，
   * 而 `Message` 对象上的字段是 `retrievedSources` —— 既有测试与调用方两种拼法都出现过，
   * 只认一种就会在另一条路径上静默丢数据（这正是 `generated_files` 当初的老毛病）。
   */
  retrieved_sources?: string | unknown[] | null;
  retrievedSources?: string | unknown[] | null;
  /** 消息 metadata（库里是 JSON 文本；上下文检查点的 epoch 就住在这里） */
  metadata?: string | Record<string, unknown> | null;
  hidden?: number | null;
  trimmed?: number | null;
}): Message {
  /*
   * `generated_files` 的解析（第 14 轮修正）。
   *
   * 库里是 TEXT（JSON 文本），历史数据也可能已经是数组。解析失败**不抛**
   * （一条坏数据不该让整次列表读取失败），但也不静默吞成"没有文件"。
   */
  let generatedFiles: string[] | undefined;
  if (typeof r.generated_files === "string" && r.generated_files.trim().length > 0) {
    const parsed = safeJsonParse<string[]>(r.generated_files, []);
    if (Array.isArray(parsed) && parsed.length > 0) generatedFiles = parsed.map(String);
  } else if (Array.isArray(r.generated_files) && r.generated_files.length > 0) {
    generatedFiles = r.generated_files.map(String);
  }
  /**
   * `retrieved_sources`（B-3）。
   *
   * 真 CLI 实测 `messages.get` / `messages.list` 返回的列里**没有**这一列
   * （Rust 侧 `repo.rs` 的 `message_row` 只映射到 `generated_files` 为止），所以
   * rust 模式下这条路径拿不到引用来源 —— **渲染侧先就绪**，等 Rust SELECT 补列
   * （见报告"需要他人配合"）。这里把映射补齐：拿到就解析、解析不出来就当作没有，
   * 与 `generated_files` 同一条规矩（坏一行数据不该让整次读失败）。
   */
  const rawSources = r.retrieved_sources ?? r.retrievedSources;
  let retrievedSources: RetrievedSource[] | undefined;
  if (typeof rawSources === "string" && rawSources.trim().length > 0) {
    const parsed = safeJsonParse<RetrievedSource[]>(rawSources, []);
    if (Array.isArray(parsed) && parsed.length > 0) retrievedSources = parsed;
  } else if (Array.isArray(rawSources) && rawSources.length > 0) {
    retrievedSources = rawSources as RetrievedSource[];
  }
  /**
   * `metadata`：索引镜像里是 JSON 文本；日志镜像里已经是对象。
   * 上下文检查点的 cutoff 依赖它，解析失败按"没有 metadata"处理（fail-open 由读侧负责），
   * 不因一条坏 JSON 让整次消息列表读崩。
   */
  let metadata: Record<string, unknown> | undefined;
  if (typeof r.metadata === "string" && r.metadata.trim().length > 0) {
    const parsed = safeJsonParse<Record<string, unknown>>(r.metadata, {});
    if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) metadata = parsed;
  } else if (r.metadata && typeof r.metadata === "object") {
    metadata = r.metadata;
  }
  return {
    id: r.id,
    sessionId: r.session_id,
    role: r.role as Message["role"],
    content: r.content,
    ...(r.reasoning ? { reasoning: r.reasoning } : {}),
    timestamp: r.timestamp,
    ...(r.model ? { model: r.model } : {}),
    status: (r.status ?? "done") as Message["status"],
    ...(generatedFiles ? { generatedFiles } : {}),
    ...(retrievedSources ? { retrievedSources } : {}),
    ...(metadata ? { metadata } : {}),
    ...(Number(r.hidden ?? 0) === 1 ? { hidden: 1 } : {}),
    ...(Number(r.trimmed ?? 0) === 1 ? { trimmed: 1 } : {}),
  } as Message;
}

/** 工具调用 → 线协议形状（snake 字段、args/metadata 保留为对象由 Rust 侧序列化） */
function toolCallsForWire(message: Message): Array<Record<string, unknown>> | undefined {
  if (!message.toolCalls) return undefined; // 未提供：交给 Rust 侧"不动"
  return message.toolCalls.map((tc) => ({
    id: tc.id,
    tool: tc.tool,
    args: tc.args ?? {},
    result: tc.result ?? null,
    status: tc.status ?? "running",
    metadata: tc.metadata ?? null,
  }));
}

/**
 * 把一条完整消息行发往 Rust 索引（单事务）。
 * @returns true = 已接手（调用方不要再走旧路径）；false = 未接手
 */
function writeIndexViaRust(message: Message, sessionId: string, scope: "create" | "update"): boolean {
  const port = rustMessagePort();
  if (!port) return false;

  const params: Record<string, unknown> = {
    id: message.id,
    session_id: sessionId,
    role: message.role,
    content: message.content ?? "",
    reasoning: message.reasoning ?? null,
    timestamp: message.timestamp ?? Date.now(),
    model: message.model ?? null,
    status: message.status ?? "done",
    generated_files: message.generatedFiles ?? null,
    retrieved_sources: message.retrievedSources ?? null,
    /* 上下文检查点：marker 的 metadata 必须进索引，同步读才拿得到 cutoff */
    metadata: message.metadata ?? null,
    /* 未提供 = 不动（与 upsert_index 的 CASE WHEN 语义一致） */
    hidden: (message as unknown as { hidden?: number }).hidden ?? undefined,
    trimmed: (message as unknown as { trimmed?: number }).trimmed ?? undefined,
    tool_calls: toolCallsForWire(message),
  };

  /**
   * ⚠️ **先本地、再 IPC**（P5 第 10 段修正）。
   *
   * 原来这个 `applyMessageWrite` 是挂在 `.then()` 里的：写完之后镜像是**等 IPC 往返
   * 落地才更新**的，于是存在一个"写成功、紧接着同步读却是旧值"的窗口。
   * 生产里这个窗口被 UI 渲染节奏盖住了（不容易看到），但它是一条真实的时序缺陷 ——
   * `updateMessage(status)` 之后立刻读回旧 status 就是它的形态。
   *
   * 现在与 `domainWrite` 的约定完全一致（**先更新本地镜像，再写穿**）：
   * 1. 本地立即生效 → "刚写的立刻读得到"；
   * 2. IPC 失败 → 如实上报，并把镜像重新拉一次（`ensureLoaded` 会以 Rust 为准重建），
   *    让"本地镜像"和"落库结果"重新收敛，而不是留一个假的最新值。
   */
  const hasMirrorContract = typeof port.applyMessageWrite === "function";
  port.applyMessageWrite?.({
    id: message.id,
    session_id: sessionId,
    role: message.role,
    content: message.content ?? "",
    reasoning: message.reasoning ?? null,
    timestamp: message.timestamp ?? Date.now(),
    model: message.model ?? null,
    status: message.status ?? "done",
    metadata: message.metadata === undefined ? undefined : JSON.stringify(message.metadata),
    hidden: (message as unknown as { hidden?: number }).hidden ?? undefined,
    trimmed: (message as unknown as { trimmed?: number }).trimmed ?? undefined,
  });
  /**
   * ## GAP-LIST `O-42`：**会话计数也在这一段里同步可见**
   *
   * 位置与 `applyMessageWrite` 完全同一个段（本地先生效、IPC 随后）：
   * 本进程首次写这条 id ⇒ 读模型的会话计数 +1。于是"写消息 → 读计数"
   * 在**同一个同步段**里成立（`session.ts::getSession` 把增量加在镜像值上），
   * `markSessionUnread` 因此能走精确分支而不再需要"宁可多显示 1 条"。
   *
   * ⚠️ **只有声明了 `applyMessageWrite` 的端口才算"读模型同步可见"**：这个钩子就是
   * "写入即刻反映到镜像"的那份契约（P5 第 10 段：先本地、再写穿）。没有它的端口
   * （老实现 / 极简替身）**不该**跟着 +1 —— 否则渲染侧会用一个端口根本没保证过的
   * 读数去走"精确分支"，那是把兜底撤掉却假装看得见（`O-42` 的反面）。
   * 于是判据缺省一律退到兜底那一侧（`markSessionUnread` 的 `countVisible` 默认 `false`）。
   */
  const counted = hasMirrorContract && noteMessageWroteToMirror(sessionId, message.id);
  /**
   * 工具调用同步缓存也要在这里刷新（第 14 轮修正）。
   *
   * `message.ts` 里那段注释写着"缓存由**写路径**（`addToolCall` / `updateToolCall` /
   * **`upsert_index`**）负责维护，因此'刚写的立刻读得到'"—— 但这条写路径（`writeIndexViaRust`）
   * 从来没有调用过缓存，于是那句话是**空头承诺**：
   * `getMessage` 的端口分支只认缓存（不读旧库），真实形态就是"刚创建带工具调用的消息，
   * 紧接着同步读读不到 toolCalls"，连带 fork/复制整批丢失。
   *
   * 异步预热（`warmToolCalls`）是兜底，不能当作唯一手段：它是下一次读才生效。
   */
  if (message.toolCalls && message.toolCalls.length > 0) {
    cacheToolCalls(message.id, message.toolCalls);
  }

  /**
   * ## `O-42`：写穿与**权威计数回执**（同一个 IPC 往返）
   *
   * 优先走 `data.command` —— 只有它拿得到结构化的 `session_message_count`
   * （`execute` 刻意把结果压成 `{written}`）。引擎在 `messages.upsert_index` 的同一个事务里
   * 已经 `bump_session_message_count`，把那个数一并回传 ⇒ 渲染侧读模型**不猜**：
   * 拿到就归零对账（`noteMessageCountAuthoritative`），拿不到就继续用上面那笔有界增量
   * （增量对**下一次**成功写入的回执同样会归零，且任何一次镜像重载都会回到引擎真值）。
   *
   * ⚠️ 失败分支与原来**逐字一致**（重新拉一次镜像让读写收敛）；只是多接了一次
   * 权威计数对账 —— 失败时**不做**归零（那次写入没有权威值可依，增量的语义是对的：
   * 本地已经写进镜像，而引擎侧还没落）。
   */
  const reconcileAuthoritativeCount = (r: unknown): void => {
    const n = Number((r as { session_message_count?: unknown } | undefined)?.session_message_count);
    noteMessageCountAuthoritative(sessionId, Number.isFinite(n) ? n : undefined);
  };
  const onIndexFailure = (e: unknown): void => {
    // 索引失败不阻塞、不抛：权威副本（会话 JSONL）已经写好，索引可由日志重建
    reportPersistFailure(
      `message.${scope}Message.index`,
      e,
      "消息已写入权威日志，但查询索引更新失败（索引可由日志重建）",
    );
    /**
     * 重新拉一次该会话的索引：镜像里那份"本地先生效"的值可能是错的
     * （落库失败 = Rust 那份没有这次更新），必须以落库结果为准重新收敛。
     */
    port.messages?.ensureLoaded(sessionId);
  };
  const viaCommand = port.data.command;
  if (viaCommand) {
    /*
     * ⚠️ 真机回归（第 192 波真机验证抓到）：这里原来写的是 `viaCommand(...)` ——
     * **脱离对象调用**，而 `RustDataPort.command` 的第一句是 `this.traceDestructive(...)`
     * ⇒ `this` 变成 undefined ⇒ 每一次索引写入都抛
     * `TypeError: Cannot read properties of undefined (reading 'traceDestructive')`。
     *
     * 真机现场（装机版 1.16.300）：启动后 13 条 console error + 一条用户可见的
     * 「数据保存失败（message.createMessage.index）…重启应用后会丢」横幅，
     * 而**全量单测全绿** —— 因为测试替身（`fake-storage-port`）的方法不依赖 `this`，
     * 拆出来照样能跑（"测试双比实现宽松"的又一例）。
     *
     * 现在两处都堵上：这里显式 `.call(port.data, …)`（与 `self-heal` / `secret-store` /
     * 本文件 1384 行同一写法），并且假端口补了**接收者检查** ⇒ 再拆一次就在测试里当场红
     * （判据 `INDEX-CALL-1`）。
     */
    void viaCommand.call(port.data, "messages.upsert_index", params).then(reconcileAuthoritativeCount, onIndexFailure);
  } else {
    void port.data.execute("messages.upsert_index", params).catch(onIndexFailure);
  }
  /*
   * `counted` 只用于诊断：它是"这次写入让读模型 +1 了"这一事实的返回值。
   * 刻意不写日志（每次落库都打一行会把日志刷爆），保留变量是为了让
   * "这里真的记了一笔"在读代码时看得见（编译器也会盯着它不被误删）。
   */
  void counted;
  return true;
}

/** 消息 → SQLite 索引（createMessage 的索引侧；失败由调用方兜底） */
/**
 * 把消息的附件写进查询索引（**端口优先**，第 14 轮）。
 *
 * @returns true = 已交给端口（调用方不要再走旧库）
 *
 * 细节与旧库路径保持一致：大正文先外置（`externalizeIfLargeSync` → `file:<路径>` 标记），
 * 行里存 `content`/`preview`/`sandbox_path`/`mime_type`/`size`/`added_at`。
 * 失败只上报不抛：附件正文的权威副本是 JSONL 与外置文件，索引可以重建。
 */
/**
 * 从 **attachments 域镜像**取某条消息的附件（元数据；`content` 一律留空、按需取）。
 *
 * 为什么需要它（第 14 轮）：B 态下消息行的读路径（`listMessagesFromIndex` / `getMessage`）
 * 走的是消息镜像，而**附件是另一张表** —— 旧实现在那条路径上从不去取附件，
 * 于是 rust 模式下出现「消息读回来了、附件没了」（用户可见：附件面板/引用消失）。
 * 域镜像对 `attachments` 只投影元数据列，所以这一步**不会**把正文拉进内存。
 *
 * @returns undefined = 该域没接手（A 态由旧库路径负责）
 */
function attachmentsFromMirror(messageId: string): MessageAttachment[] | undefined {
  const rows = domainReadMany<Record<string, unknown>>(ATTACHMENT_TABLE, (r) => r, { message_id: messageId });
  if (!rows) return undefined;
  if (rows.length === 0) return [];
  return rows
    .sort((a, b) => Number(a.added_at ?? 0) - Number(b.added_at ?? 0))
    .map((r) => ({
      id: String(r.id ?? ""),
      name: String(r.name ?? ""),
      type: String(r.type ?? "file") as MessageAttachment["type"],
      content: undefined, // 懒加载：getAttachmentContent
      preview: (r.preview as string | undefined) ?? undefined,
      path: (r.path as string | undefined) ?? undefined,
      sandboxPath: (r.sandbox_path as string | undefined) ?? undefined,
      mimeType: (r.mime_type as string | undefined) ?? undefined,
      size: typeof r.size === "number" ? (r.size as number) : undefined,
    }));
}

/**
 * 从 **attachments 域镜像**一次取出某个会话的全部附件，并按 `message_id` 分桶。
 *
 * 为什么要有它（`listMessagesFromIndex` 的批量读路径）：逐个消息调
 * `attachmentsFromMirror()` 时，每次都会触发一次 `domains.find()` ——
 * 而端口实现的 `all()` 是「整表复制 + 全量过滤」，M 条消息 × A 行附件 = O(M×A)。
 * 这里只读一次，分桶是 O(A + M)，投影规则与 `attachmentsFromMirror` 完全一致
 * （元数据；`content` 留空，按需经 `getAttachmentContent` 懒加载）。
 *
 * @returns undefined = 该域没接手（A 态由旧库路径负责）
 */
function attachmentsForSessionFromMirror(
  sessionId: string,
): Map<string, MessageAttachment[]> | undefined {
  const rows = domainReadMany<Record<string, unknown>>(ATTACHMENT_TABLE, (r) => r, { session_id: sessionId });
  if (!rows) return undefined;
  const byMessage = new Map<string, MessageAttachment[]>();
  // 与单条读路径同口径：组内按 added_at 升序（稳定排序，缺字段按 0）
  const ordered = [...rows].sort((a, b) => Number(a.added_at ?? 0) - Number(b.added_at ?? 0));
  for (const r of ordered) {
    const messageId = String(r.message_id ?? "");
    if (!messageId) continue;
    const attachment = {
      id: String(r.id ?? ""),
      name: String(r.name ?? ""),
      type: String(r.type ?? "file") as MessageAttachment["type"],
      content: undefined, // 懒加载：getAttachmentContent
      preview: (r.preview as string | undefined) ?? undefined,
      path: (r.path as string | undefined) ?? undefined,
      sandboxPath: (r.sandbox_path as string | undefined) ?? undefined,
      mimeType: (r.mime_type as string | undefined) ?? undefined,
      size: typeof r.size === "number" ? (r.size as number) : undefined,
    } as MessageAttachment;
    const list = byMessage.get(messageId);
    if (list) list.push(attachment);
    else byMessage.set(messageId, [attachment]);
  }
  return byMessage;
}

/** 给一条已映射好的消息补上附件（仅在端口接手时生效） */
function withMirrorAttachments(message: Message): Message {  if (message.attachments && message.attachments.length > 0) return message;
  const atts = attachmentsFromMirror(message.id);
  if (!atts || atts.length === 0) return message;
  return { ...message, attachments: atts };
}

function writeAttachmentsViaPort(message: Message, sessionId: string): boolean {
  const atts = message.attachments;
  if (!atts || atts.length === 0) return false;
  const port = rustMessagePort();
  if (!port) return false;
  const now = Date.now();
  const rows = atts.map((att) => {
    const stored = externalizeIfLargeSync(att);
    /**
     * ## 第 92 轮：**没有正文时绝不许把正文列写进去**（真机抓到的静默数据丢失）
     *
     * 现场（隔离钻取，装机版 1.16.139）：给一条消息挂上真附件（`content` 有值），
     * 应用重启后界面上**附件条还在**（元数据来自域镜像），但**点开取不到正文**；
     * 直接查库发现那一行的 `content` 变成了 **NULL**，而 `preview` 还在。
     *
     * 根因就是这里：**读路径上的消息不带正文**（`attachmentsFromMirror` 按设计只投影元数据，
     * 正文可能几十 MB）—— 而"读回来再写回去"时（启动期的消息索引重建 / 回填 / 更新都会走到这里）
     * 会把 `content: undefined` 一起 upsert 进去，把磁盘上那份正文**抹成 NULL**。
     * 外置附件更惨：`content` 是 `file:<路径>` 标记，抹掉之后那个文件就再也找不回来了。
     *
     * 修法与引擎语义对齐：`crud.upsert(mode:"replace")` 是**"未提供的列保持原值"**
     * （`crud.rs` 的两段式 UPDATE），所以**没有正文就干脆不提供这两列**。
     * 这与"读不到 ≠ 可以覆盖"是同一条纪律（对照 `secret-write-guard` 对 provider key 的做法）。
     */
    const hasContent = typeof stored.content === "string" && stored.content.length > 0;
    return {
      id: att.id,
      session_id: sessionId,
      message_id: message.id,
      name: att.name,
      type: att.type,
      path: (att as { path?: string }).path ?? null,
      ...(hasContent ? { content: stored.content, preview: stored.preview } : {}),
      sandbox_path: att.sandboxPath ?? null,
      mime_type: att.mimeType ?? null,
      size: att.size ?? null,
      added_at: now,
    };
  });
  /**
   * **内联正文顺手进同步缓存**：刚创建的附件立刻读得到（与工具调用"写路径维护缓存"同一条规则）。
   *
   * 不加这一步的话，`getAttachmentContent()` 在 B 态第一次读必然是"未预热 → 返回 undefined
   * + 提示重试一次" —— 对**用户刚上传的小附件**来说这是没必要的来回。
   * 只缓存**内联**内容（外置的正文在文件里，仍走文件缓存那套），所以不会把大正文留在内存。
   */
  for (const r of rows) {
    if (
      typeof r.content === "string" &&
      r.content.length > 0 &&
      r.content.length <= DEFAULT_EXTERNALIZE_THRESHOLD && // 大正文即将外置，不进缓存
      !r.content.startsWith("file:")
    ) {
      putAttachmentContent(r.id, r.content);
    }
  }
  void port.data.execute("crud.upsert", { table: ATTACHMENT_TABLE, rows, mode: "replace" }).catch((e) => {
    reportPersistFailure("message.attachmentIndex", e, "附件未写入查询索引（正文仍在外置文件/会话日志里）");
  });
  return true;
}

function writeMessageIndex(message: Message, sessionId: string): void {
  /**
   * 全文索引（P1-7 / P5 第 11 段）**必须在这里分流，而不是塞在下面的旧库分支里**。
   *
   * 下面第一行就是"端口接手 → return"，如果把 FTS 那段留在旧库分支的末尾，
   * rust 模式下它**永远不会执行** —— 那正是原来的缺陷（旧库专属的
   * `if (isFts5Available())` 在 rust 模式下恒为 false，新消息永远搜不到）。
   * 所以先按两态把索引这件事做掉：端口在 → `fts.upsert`（Rust 侧同一套 bigram 切分）；
   * 端口不在 → 由下面旧库分支末尾那段插行（一个字节不变）。
   */
  /**
   * 流式中间态不写全文索引。
   *
   * `status:"streaming"` 的消息会在 `text_delta` / `reasoning_delta` 上高频更新；
   * 此时正文尚未定稿，写 FTS 既搜不到最终内容，又会把单写者队列堵住。
   * 定稿 `done` / `error` 时 snapshot 已带最终正文，再一次性写入。
   */
  const ftsViaPort = message.status === "streaming" || message.content.trim().length === 0
    ? false
    : indexFtsForMessageViaPort(sessionId, message);
  /**
   * **附件也要在这里分流**（第 14 轮修正，真机数据缺口）。
   *
   * 原来附件只在下面那段旧库分支里写（`INSERT OR REPLACE INTO attachments`），
   * 而端口接手时那一整段被短路跳过 —— 于是 rust 模式下**新附件只存在于内存里**：
   * 查询索引里没有行、`listAllAttachments()` 看不到、`getAttachmentContent()` 取不到。
   * 端口化测试（CHAT-022b/023b、ATT-1/2/4、全局对话往返）抓到的就是这个。
   */
  const attachmentsViaPort = writeAttachmentsViaPort(message, sessionId);

  /**
   * ## 事件溯源双写必须在这里 —— 在下面那行"端口接手就 return"**之前**（第 45 轮功能上下文审计 P0-1）
   *
   * 原来这段在 `if (writeIndexViaRust(...)) return;` **之后**。而 `writeIndexViaRust` 在端口可用时
   * 返回 `true` —— 也就是**所有生产运行**都走那条 return，于是这段一次都没执行过：
   * 主聊天的 `user_message` 事件**从未写入事件日志**（`assistant_text` / `tool_call` / `tool_result` 同理）。
   *
   * 为什么危害不只是"少一张表的数据"：事件日志是 `event-projection` 的唯一输入，
   * 而投影结果被 `runtime-invariants` / `time-context` / `session-search` / `surface-manager`
   * 读去描述"这个会话现在有什么"。日志恒空 → 那些地方会给出**与事实相反**的自我描述
   * （典型形态：把"Context: 0 visible messages"这类假事实喂进系统提示词）。
   *
   * ### 为什么只搬 `user_message` / `assistant_text` 这两种事件
   *
   * `tool_call` / `tool_result` 在生产上有一个**专职写入者**：`tool-pipeline` 的
   * `EventLogFinalizeMiddleware`（它是工具流水线的 finalize 层，每次工具调用都会走）。
   * 如果这里也写一份，同一次工具调用会在事件表里留两行（投影按 id 去重所以语义无害，
   * 但那是纯粹的行数浪费）。**一个事实一个写入者**，所以这两种事件从这里移交给流水线。
   *
   * ### 助手正文的"定稿"由谁写（第 45 轮补齐）
   *
   * 主聊天的助手消息是**先建空壳、再流式更新**：`createMessage` 那一刻 `content` 还是空串，
   * 中间态由 autosave/工具事件反复落库（`status` 仍是 `"streaming"`），最后一轮的落库
   * 带的是 `status:"done"` 的**定稿正文**（`App.tsx` 的 `safeUpdateMessage(status:"done")`
   * 之后紧跟 `persistLoopMessages()`）。所以"定稿写入点"**就是这里**：
   * 由 `appendMessageTextEvent` 统一收口 —— 它挡住流式中间态、并按正文指纹去重
   * （为什么不会把事件表写爆，见该函数的长注释）。
   */
  appendMessageTextEvent(sessionId, message);

  // 迁移期分流：端口是 rust → 索引写走 Rust（**单事务**：主行 + JSON 列 + tool_calls 整体替换）
  if (writeIndexViaRust(message, sessionId, "create")) return;
  if (!ftsViaPort) {
    // 端口没接手：查询索引这一步没有落地，如实上报（旧库那条回退路径已退役）
    reportWriteNotAccepted("message.writeMessageIndex", "消息索引未写入");
  }

  // 第 78 波：**权威日志是追加式 JSONL**（对齐 DSH 的 session-persistence-jsonl），
  // SQLite 退化为"可重建的查询索引"。这条追加已由 createMessage 在**索引之前**完成（第 91 波）。
  // 第 17 轮（L4）：原来这里还有一句 `persistDatabase()`（旧库整库导出）—— 随 A 态一起删除，
  // 它在新架构下既无对象（旧库不加载）也无意义（端口写入是单事务落地的）。
}
/**
 * 已写入事件日志的**文本事件指纹**（第 45 轮功能上下文审计 P0-D0 的定稿写入点）。
 *
 * 键：`sessionId \0 事件类型 \0 messageId`；值：`长度:内容哈希`。
 *
 * 为什么需要指纹（而不是"每次写一次"）：`createMessage` 会被**反复**调用在同一条消息上
 * （`saveMessages` 每次都把列表里变过的消息逐条写一遍；主聊天的助手消息在流式期间
 * 每 2 秒一次 autosave、每次工具开始/结束各一次）。若不做去重，
 * 事件表会按"落库次数"膨胀，而投影对同一个 messageId 是**后写者胜** ——
 * 膨胀出来的行没有信息量，只会让 `session_event_search` 里同一条回复出现十几遍。
 */
const writtenTextEventFingerprints = new Map<string, string>();

/** 内容指纹（长度 + 字符码累加）：只需"同一份正文判等"，不必抗碰撞攻击 */
function textEventFingerprint(content: string): string {
  let sum = 0;
  for (let i = 0; i < content.length; i++) sum = (sum + content.charCodeAt(i)) % 2147483647;
  return `${content.length}:${sum}`;
}

/**
 * 消息文本事件的**唯一写入点**（`user_message` / `assistant_text`）。
 *
 * ## 它为什么存在（P0-D0）
 *
 * 主聊天**只**走 `createMessage`（`store.saveMessages` → `MessageStorage.createMessage`，
 * 见 `src/store.ts:586`），不走 `executor.ts`。而 `createMessage` 的"定稿正文"就是
 * 这条消息的最终内容 —— 所以这条路径就是主聊天的事件写入点。
 *
 * ## 为什么"流式中间态"一律不写（不会把事件表写爆）
 *
 * 主聊天的助手消息是**先建空壳、再流式更新**：`App.tsx` 在 `text_delta` 时建一条
 * `status:"streaming"` 的空壳，文本由 100ms 批量 flush 进内存列表，期间
 * `persistLoopMessages()`（tool_start / tool_complete / 2 秒 autosave）会把**半截正文**
 * 写一次库。那**不是**定稿 —— 这里用两道闸门挡住它：
 * ① `status === "streaming"` 直接返回（流式期间一次都不写）；
 * ② 非流式态再按"正文指纹"去重（同一份定稿正文只写一条事件；正文真的被改过
 *    —— 例如纠错回写、编辑重发 —— 才补一条新事件）。
 * 事件表因此是"每条消息 1~N 条（N=定稿正文被改写过的次数）"，与增量无关。
 *
 * ## 消费方对 `assistant_text` 的期望语义（已逐个确认）
 *
 * - `event-projection.applyAssistantText`（`event-projection.ts:213`）：按 `messageId`
 *   **后写者胜**地更新正文 —— 所以"定稿写一条"正是它要的形态（多条也无害，但没必要）；
 * - `runtime-invariants.checkVisibleRecordedInvariant`（`runtime-invariants.ts:62`）：
 *   要求"消息存储里存在的消息在日志里有对应事件"，判定用的就是 `messageId`；
 * - `time-context.findLastVisibleMessageTime`（`time-context.ts:106`）：取
 *   `assistant_text` 的**时间戳**当"最后一次模型可见活动"；
 * - `session-search`（`tools/session-search.ts:263`）：按 payload 文本搜索 —— 重复行会污染结果；
 * - `surface-manager`（`surface-manager.ts:48`）：只数投影出来的条数。
 *
 * ## 边界（如实记下，别以为它覆盖了更多）
 *
 * - `tool_call` / `tool_result` **刻意不在这里**：它们由 `tool-pipeline` 的
 *   `EventLogFinalizeMiddleware` 专职写入（一个事实一个写入者）；
 * - 正文为空的助手消息（纯工具轮）不写 `assistant_text`：它的"事实"在
 *   `tool_call` 事件里，写一条空正文只会让投影多出一条空 assistant 行。
 */
function appendMessageTextEvent(sessionId: string, message: Message): void {
  if (message.role !== "user" && message.role !== "assistant") return;
  const content = typeof message.content === "string" ? message.content : "";
  if (!content) return;
  // ① 流式中间态不是定稿（见上）
  if (message.status === "streaming") return;

  const type = message.role === "user" ? "user_message" : "assistant_text";
  const key = `${sessionId}\u0000${type}\u0000${message.id}`;
  const fingerprint = textEventFingerprint(content);
  // ② 快路径：同一次运行里同一份定稿正文只写一条（正文被改写时才补写）
  if (writtenTextEventFingerprints.get(key) === fingerprint) return;
  writeTextEventOnce(sessionId, message, type, key, fingerprint, false);
}

/**
 * 每个会话的「**已落库**文本事件指纹」索引（第 176 轮修 O-29）。
 *
 * 为什么必须有它：上面的 `writtenTextEventFingerprints` 是**模块级内存态**，
 * 页面一重载就空了；而重载后 store 会把当前会话的消息再 `saveMessages` 一遍
 * ⇒ 同一条定稿正文被当成"第一次写"再补一条事件（真机复现：`seq=8991/9001` 同一条
 * `user_message`、`seq=8995/9002` 同一条 `assistant_text`）。
 * 危害不是"可见即已记录"（同一个 `messageId` 仍成立），而是 `session_event_search`
 * 会搜出重复结果、事件表凭空变大。
 *
 * 所以去重判据换成**可复核的持久判据**：写之前回查事件日志里是否已有
 * `(type, messageId, 内容指纹)` 完全相同的事件。内存表退化为**快路径**（避免每次 autosave
 * 都去扫一遍日志），命中持久判据时顺手把快路径也填上。
 *
 * 惰性建索引：只在"镜像已就绪"时才建，之后随写入增量维护。
 */
const persistedTextEventKeys = new Map<string, Set<string>>();
/** 正在后台分页构建的持久指纹索引（同一会话只构建一次） */
const persistedTextEventBuilds = new Map<string, Promise<Set<string> | null>>();

/** 持久指纹的键：`type \0 messageId \0 指纹`（会话维度由 Map 的外层键表达） */
const persistedKeyOf = (type: string, messageId: string, fingerprint: string) =>
  `${type}\u0000${messageId}\u0000${fingerprint}`;

/**
 * 取该会话的持久指纹索引。
 *
 * @returns 已就绪 ⇒ 索引（可能是空集，那代表"确实没有"）；
 *          **未就绪 ⇒ `null`**（读不到时不许据此下结论）。
 *
 * 2026-12 事件读收口：索引改为**后台逐页构建**（`events.page`，500/页），不再 `readAll`。
 * 首次调用（或构建中）返回 `null` ⇒ 调用方走既有的"延后判定"路径；构建完成后
 * 缓存命中，后续调用同步返回。构建失败保持 `null`（按"读不到"处理，不是"没有"）。
 */
function persistedKeysFor(sessionId: string): Set<string> | null {
  const cached = persistedTextEventKeys.get(sessionId);
  if (cached) return cached;
  if (!isSessionEventsReadable(sessionId)) return null;
  // 后台构建；本次返回 null ⇒ 调用方延后判定（与镜像未就绪同一语义）
  void ensurePersistedTextEventKeys(sessionId);
  return null;
}

/** 逐页构建持久指纹索引（同一会话并发调用共享同一个 Promise） */
function ensurePersistedTextEventKeys(sessionId: string): Promise<Set<string> | null> {
  const cached = persistedTextEventKeys.get(sessionId);
  if (cached) return Promise.resolve(cached);
  const inflight = persistedTextEventBuilds.get(sessionId);
  if (inflight) return inflight;
  const p = (async (): Promise<Set<string> | null> => {
    const set = new Set<string>();
    try {
      await forEachEventPage(sessionId, (items) => {
        for (const e of items) {
          if (e.type !== "user_message" && e.type !== "assistant_text") continue;
          const payload = e.payload as { messageId?: string; content?: string } | null | undefined;
          if (!payload?.messageId || typeof payload.content !== "string" || !payload.content) continue;
          set.add(persistedKeyOf(e.type, payload.messageId, textEventFingerprint(payload.content)));
        }
      });
    } catch {
      return null;
    }
    persistedTextEventKeys.set(sessionId, set);
    return set;
  })().finally(() => {
    persistedTextEventBuilds.delete(sessionId);
  });
  persistedTextEventBuilds.set(sessionId, p);
  return p;
}

/**
 * 「事件日志里提到某个 messageId 的事件集合」索引（GAP2-1 回查用）。
 *
 * 2026-12 事件读收口：同步写路径不能等分页，所以**后台逐页构建**；
 * 构建完成前调用方按"不知道"处理（既有口径：宁可有重复也不丢事件）。
 */
const referencedMessageIds = new Map<string, Set<string>>();
const referencedMessageIdBuilds = new Map<string, Promise<Set<string> | null>>();

function ensureReferencedMessageIds(sessionId: string): Promise<Set<string> | null> {
  const cached = referencedMessageIds.get(sessionId);
  if (cached) return Promise.resolve(cached);
  const inflight = referencedMessageIdBuilds.get(sessionId);
  if (inflight) return inflight;
  const p = (async (): Promise<Set<string> | null> => {
    const set = new Set<string>();
    try {
      await forEachEventPage(sessionId, (items) => {
        for (const e of items) {
          const p2 = e.payload as { messageId?: string } | null | undefined;
          if (p2?.messageId) set.add(p2.messageId);
        }
      });
    } catch {
      return null;
    }
    referencedMessageIds.set(sessionId, set);
    return set;
  })().finally(() => {
    referencedMessageIdBuilds.delete(sessionId);
  });
  referencedMessageIdBuilds.set(sessionId, p);
  return p;
}

/**
 * 「镜像还没就绪」时**先记下来、等就绪后再判定**的待写事件（键与快路径同构，重复 save 会覆盖）。
 *
 * 为什么不能"读不到就当没有、直接写"：那正是 O-29 的形态（重载后第一次 save 时事件镜像
 * 常常还没加载完 ⇒ 判"没有" ⇒ 又写一条）。延后判定既不会重复，也不会丢：
 * `whenSessionEventsLoaded` 就绪（或超时）后重跑同一套判据。
 */
const deferredTextEvents = new Map<string, { sessionId: string; message: Message; type: string; fingerprint: string; key: string }>();

/** 真正写一条文本事件（判据都在这里，快路径与延后路径共用） */
function writeTextEventOnce(
  sessionId: string,
  message: Message,
  type: string,
  key: string,
  fingerprint: string,
  allowUnreadableMirror: boolean,
): void {
  const persisted = persistedKeysFor(sessionId);
  if (persisted === null && !allowUnreadableMirror) {
    /* 镜像没就绪 ⇒ **不知道**有没有写过。延后判定（见上面的注释）。 */
    deferredTextEvents.set(key, { sessionId, message, type, fingerprint, key });
    void whenSessionEventsLoaded(sessionId).then(async () => {
      // 2026-12：索引是后台逐页构建的，先等它完成再补判（不是 readAll）
      await ensurePersistedTextEventKeys(sessionId);
      flushDeferredTextEvents(sessionId);
    });
    return;
  }
  const incoming = persistedKeyOf(type, message.id, fingerprint);
  /* ③ 持久判据：事件日志里已经有"同类型 + 同 messageId + 同内容"的事件 ⇒ 不写第二条 */
  if (persisted?.has(incoming)) {
    writtenTextEventFingerprints.set(key, fingerprint);
    return;
  }

  const content = typeof message.content === "string" ? message.content : "";
  const eventLog = getEventLog();
  const event =
    type === "user_message"
      ? eventLog.append(sessionId, "user_message", { messageId: message.id, content })
      : eventLog.append(sessionId, "assistant_text", {
          messageId: message.id,
          content,
          model: message.model,
        });
  /**
   * **只在真的落库时记账**：端口没接手时 `append` 返回 `seq === 0` 的"未落库"事件
   * （`event-log.ts:226`）。那种情况不能记指纹 —— 否则下一次同样的正文会被去重挡掉，
   * 变成"事件永久缺失"。
   */
  if (event.seq !== 0) {
    writtenTextEventFingerprints.set(key, fingerprint);
    persisted?.add(incoming);
  }
}

/** 镜像就绪（或等待超时）后，把该会话积压的待写事件按持久判据补判一次 */
function flushDeferredTextEvents(sessionId: string): void {
  for (const [key, pending] of Array.from(deferredTextEvents.entries())) {
    if (pending.sessionId !== sessionId) continue;
    deferredTextEvents.delete(key);
    /* allowUnreadableMirror = true：等过了还是读不到 ⇒ 照旧写（宁可有重复，也不能丢事件） */
    writeTextEventOnce(pending.sessionId, pending.message, pending.type, pending.key, pending.fingerprint, true);
  }
}

/**
 * 测试/诊断用：等待后台索引构建并冲刷延后的文本事件写入。
 *
 * 2026-12 事件读收口后，持久指纹索引由 `events.page` **后台**构建，首次写入会走
 * 延后判定。同步调用方（`createMessage` 等）的签名保持不变，但事件落库发生在索引
 * 就绪后的微任务里；判据需要"写完了再断言"时调用本函数。
 */
export async function __flushDeferredEventWritesForTests(sessionId?: string): Promise<void> {
  const sids = sessionId
    ? [sessionId]
    : Array.from(new Set([...deferredTextEvents.values()].map((p) => p.sessionId)));
  for (const sid of sids) {
    await ensurePersistedTextEventKeys(sid);
    await ensureReferencedMessageIds(sid);
    flushDeferredTextEvents(sid);
  }
  // GAP2 的异步补写也是 fire-and-forget：让它的微任务跑完，再冲刷它新排入的延后写入
  for (let i = 0; i < 3; i++) {
    await Promise.resolve();
    const pendingSids = Array.from(
      new Set(
        [...deferredTextEvents.values()]
          .map((p) => p.sessionId)
          .filter((sid) => !sessionId || sid === sessionId),
      ),
    );
    if (pendingSids.length === 0) break;
    for (const sid of pendingSids) {
      await ensurePersistedTextEventKeys(sid);
      flushDeferredTextEvents(sid);
    }
  }
}

/** 测试/会话清理用：清掉文本事件指纹（不传则清全部） */
export function __resetTextEventFingerprints(sessionId?: string): void {
  if (!sessionId) {
    writtenTextEventFingerprints.clear();
    persistedTextEventKeys.clear();
    persistedTextEventBuilds.clear();
    referencedMessageIds.clear();
    referencedMessageIdBuilds.clear();
    deferredTextEvents.clear();
    return;
  }
  const prefix = `${sessionId}\u0000`;
  for (const key of Array.from(writtenTextEventFingerprints.keys())) {
    if (key.startsWith(prefix)) writtenTextEventFingerprints.delete(key);
  }
  /* 持久索引与待写队列同样按会话清：持久索引缓存的是"该会话在库里的指纹"，
     删掉会话事件之后它就不再成立（沿用同一处清理入口，避免又出现"两个口径"). */
  persistedTextEventKeys.delete(sessionId);
  referencedMessageIds.delete(sessionId);
  referencedMessageIdBuilds.delete(sessionId);
  for (const [key, pending] of Array.from(deferredTextEvents.entries())) {
    if (pending.sessionId === sessionId) deferredTextEvents.delete(key);
  }
}

/**
 * 更新一条消息。
 *
 * 第 91 波（架构级）：与 createMessage 同一处修正 —— **先写权威日志，再更新索引**。
 *
 * 快照的来源优先用**索引里的现存消息**（它是活的：附件行、刚写的字段都在它这边），
 * 索引不可用时退回**日志镜像**；两者都取不到时才退回老的"从索引读一遍再追加"路径
 * （那样在索引崩掉时确实写不进日志，但至少不会写坏）。
 *
 * ## ⚠️ 第 103+ 轮：基准不能是那份**陈旧且被削过字段**的日志镜像
 *
 * 详见 `updateMessageBaseline` 与 `logMirrorMessage` 的长注释：基准里没有的字段，
 * 新追加的那一行就没有 —— 而日志是权威副本（读路径日志覆盖索引、重建按日志落库），
 * 于是"更新一次正文"会顺带把 `attachments` / `metadata` 永久抹掉。
 */
/**
 * ★ 第 41 波：`updateMessage` 的**成本账** ✓（**只记不判** ✓ —— 目标② 的"消息行的写"嫌疑 ✓）。
 *
 * ## 为什么要有它（**先加留档、别先改逻辑** ✓ —— 交接 §6 第 8 条 / §9 ✓）
 *
 * `executor.ts` 对**每一个** `text_delta` / `reasoning_delta` 都调本函数 ✓，
 * 而本函数是**同步**路径：`currentSessionIdForMessage` 一次查询 ✓ + 索引侧 `safeGetMessage` 再一次 ✓ +
 * 索引 IPC ✓ + 正文变了还要重写 FTS IPC ✓。消费方是在**生成器的两次 yield 之间**做这些的 ✓
 * ⇒ 这段开销落在 `llm timing` 的 `stream=` 里 ✓，与输出体量同向增长 ✓。
 *
 * ⚠️ 但**已有数据分不开**"模型真在生成"与"客户侧在写盘" ✗（量过 ✓，见
 * `.preview-shot/_stream-vs-output.mjs`：正文斜率只有 ~1.2~2.2 ms/字 ✓，
 * 而最贵的几轮正文几乎是 0 字 ✗ —— 贵的部分是 reasoning，`text length` 数不到 ✗）。
 * ⇒ 所以先打点 ✓：**调用次数 / 累计毫秒 / 单次最大毫秒** ✓，由调用方取走并清零 ✓。
 *
 * ★ 两个刻意的取舍 ✓：
 * 1. **不判任何事** ✓ —— 它不改行为、不设阈值；它只让"到底花了多少"变成可归因的数字 ✓；
 * 2. 计时只在**函数首尾**两处 ✓（`performance.now()` 各一次 ✓，对热路径可忽略 ✓）。
 */
const messageWriteStats = { calls: 0, ms: 0, maxMs: 0 };

/** 取走这一段的账并**清零** ✓（取走即清零 ⇒ 每轮报的是"这一轮的账"✓） */
export function takeMessageWriteStats(): { calls: number; ms: number; maxMs: number } {
  const out = { calls: messageWriteStats.calls, ms: Math.round(messageWriteStats.ms), maxMs: Math.round(messageWriteStats.maxMs) };
  messageWriteStats.calls = 0;
  messageWriteStats.ms = 0;
  messageWriteStats.maxMs = 0;
  return out;
}

/** 仅供判据使用：把账清零 ✓ */
export function __resetMessageWriteStatsForTests(): void {
  takeMessageWriteStats();
}

export function updateMessage(id: string, update: Partial<Message>): void {
  const __t0 = performance.now();
  // ① 权威日志：先用现有快照 + 本次改动合成一条完整记录追加（同 id 后写者胜）
  const sessionId = currentSessionIdForMessage(id);
  /** 本次用的"现存快照"：下面第 ③ 步（全文索引）复用同一份，不重复读一次 */
  let snapshot: Message | null = null;
  if (sessionId) {
    const base = updateMessageBaseline(sessionId, id);
    if (base) {
      snapshot = { ...base, ...update, id, timestamp: base.timestamp ?? Date.now() } as Message;
      /**
       * 流式正文只追加 delta，不再每个 flush 追加完整快照。
       *
       * 条件必须同时成立：
       * - 基准/新状态仍是 streaming（定稿必须写快照，旧版本才读得到完整消息）
       * - 本次没有改 status
       * - 新正文是旧正文的**前缀扩展**（退格/重写/编辑都退回全量快照）
       *
       * 定稿快照仍由 status:"done" 那次 updateMessage 写入；这是旧版本回滚的锚点。
       */
      const streamingPatch = base.status === "streaming" && update.status === undefined;
      // 上一条 delta 写失败 ⇒ 这次必须用全量快照重锚，否则日志会永久缺一段正文。
      const deltaWriteFailed = consumeDeltaWriteFailure(id);
      const contentDelta =
        streamingPatch &&
        update.content !== undefined &&
        typeof base.content === "string" &&
        typeof snapshot.content === "string" &&
        snapshot.content.startsWith(base.content)
          ? snapshot.content.slice(base.content.length)
          : null;
      const reasoningDelta =
        streamingPatch &&
        update.reasoning !== undefined &&
        typeof (base.reasoning ?? "") === "string" &&
        typeof (snapshot.reasoning ?? "") === "string" &&
        (snapshot.reasoning ?? "").startsWith(base.reasoning ?? "")
          ? (snapshot.reasoning ?? "").slice((base.reasoning ?? "").length)
          : null;
      const contentNeedsSnapshot = deltaWriteFailed || (update.content !== undefined && contentDelta === null);
      const reasoningNeedsSnapshot = deltaWriteFailed || (update.reasoning !== undefined && reasoningDelta === null);
      const hasNonStreamField = Object.keys(update).some(
        (key) => key !== "content" && key !== "reasoning",
      );

      if (contentNeedsSnapshot || reasoningNeedsSnapshot || hasNonStreamField) {
        // 非前缀扩展（编辑/回写）或夹带 metadata/toolCalls/model 等字段时必须写全量快照；
        // delta 只表达正文/推理的追加，不能承载其它字段。
        void appendSessionMessage(sessionId, snapshot);
      } else if (contentDelta || reasoningDelta) {
        if (contentDelta) void appendSessionDelta(sessionId, id, "content", contentDelta);
        if (reasoningDelta) void appendSessionDelta(sessionId, id, "reasoning", reasoningDelta);
      } else if (update.content === undefined && update.reasoning === undefined) {
        // status/error 等非流式字段：保留完整快照。
        void appendSessionMessage(sessionId, snapshot);
      }
      noteLogMirrorWrite(sessionId, { ...(snapshot as unknown as Record<string, unknown>), sessionId, v: 1 });
    } else {
      void appendUpdatedMessageToLog(id);
    }
  } else {
    void appendUpdatedMessageToLog(id);
  }

  // ② 索引：尽力而为（同理**不加**"存储不可用就短路"—— 那会让没写成变成静默无动作）
  try {
    writeMessageUpdateIndex(id, update);
  } catch (e) {
    reportPersistFailure("message.updateMessage.index", e, "消息改动已写入权威日志，但查询索引更新失败（索引可由日志重建）");
  }

  /**
   * ③ 全文索引：**只有正文变了**才需要重写。
   *
   * 为什么只认 `content`：`session_fts.content` 存的就是正文（切分后）；
   * 状态/推理/模型这些改动不影响可搜内容，而流式过程中
   * `updateMessage(id, { reasoning })` 会被调用很多次 —— 每次都发一次 IPC
   * 去重写索引纯属浪费（P5 第 11 段）。
   */
  /**
   * 流式中间态不写全文索引；定稿必须写。
   *
   * 只认 `content` 不够：中途定稿（iteration > 1）可能只传 `status:"done"`，
   * 正文来自已 flush 的快照。因此 status 进入终态也要索引。
   */
  if (
    sessionId &&
    snapshot &&
    snapshot.status !== "streaming" &&
    snapshot.content.trim().length > 0 &&
    (update.content !== undefined || update.status === "done" || update.status === "error")
  ) {
    indexFtsForMessageViaPort(sessionId, snapshot);
  }

  /**
   * ④ 事件日志：**状态落到终态（done / error）的那一次就是"消息定稿"**
   *    （第 45 轮功能上下文审计 P0-D0 的助手正文写入点）。
   *
   * 为什么放在 `status` 转变处而不是每次 `updateMessage`：流式增量会以极高频率调用本函数
   * （`updateMessage(id, { content })` 每个 flush 一次）——若每次都写事件，事件表会按 token
   * 增量膨胀。定稿只有一次（`status` 从 `streaming` 变成 `done`/`error`），
   * 而且此刻 `snapshot` 里是**合并后的最终正文**。
   *
   * 与 `createMessage` 那条路共用同一道指纹去重（`appendMessageTextEvent`），
   * 所以同一条消息无论走哪条路落定，事件都只有一条（正文被改写时才补写）。
   */
  if (sessionId && snapshot && (update.status === "done" || update.status === "error")) {
    appendMessageTextEvent(sessionId, snapshot);
    /**
     * ## ★ 第 309 波（`GAP-1..3` ✓）：**定稿时把"空正文 + 有 reasoning"的行钉住** ✓
     *
     * ## 修的缺陷（用户第三次报障 ✓，归档 §13.217）
     *
     * 报障原文：【存储自检：本次新发现记录与界面不一致：不变量审计：本次新产生 1 条缺口…】
     * 三条样本的形态**完全一致** ✓：
     * ```
     * content=""  reasoning=488/57/268 字  status=done
     * 事件里提到该 messageId 的：**一条都没有** ✗
     * ```
     *
     * ## 为什么会漏（三个环节叠在一起 ✓）
     *
     * 1. 上面的 `appendMessageTextEvent` **刻意拒绝空正文** ✓（`if (!content) return;` ✓，口径 FWT-C1a：
     *    纯工具轮的事实记在 `tool_call`/`tool_result` 里 ✓，"一个事实一个写入者"✓）——
     *    **这条口径是对的** ✗⇒✓，问题在下面；
     * 2. **纯工具轮**（空正文 + 有工具调用 ✓）由工具事件记账 ✓ ⇒ **不会**判缺口 ✓，
     *    这一支**本来就对** ✓；
     * 3. 但 **"只吐了 reasoning、一个工具都没调"** 的那一轮 ✗ ⇒
     *    空正文被拒 ✓、又没有工具事件 ✓ ⇒ **这一行在事件日志里彻底没有记录** ✗。
     *    收尾处与中途定稿处**各有一段补钉逻辑** ✓
     *    （`executor.ts:542` ✓ / `:708` ✓）—— 但**两段都在消费循环里** ✗
     *    ⇒ 一旦这一轮**没走到下一步就结束**（§13.219 ✓），两段**都跑不到** ✗
     *    ⇒ 那一行**永远**停在"可见但无事件" → 下一轮维护审计报成新缺口 ✓。
     *
     * ## 为什么修在**这里**（而不是再加一段钉住 ✗）
     *
     * `updateMessage(status:"done")` **就是"这一行定稿"的那一刻** ✓ ——
     * 它**已经**是正文事件的写入点 ✓（上面那行 ✓），只是**把空正文排除了** ✗。
     * 在这里补上 ⇒ **不依赖"下一步会不会来"** ✓（哪个环节断都不影响 ✓），
     * 也不需要第三处钉住 ✓。
     *
     * ## 口径（刻意极窄 ✓，与既有两处**完全一致** ✓）
     *
     * 三条件同时成立才补 ✓：**空正文** ✓ + **有 reasoning** ✓ + **一个工具都没调** ✓。
     * - 有正文 ⇒ 上面那行已经写了 ✓，这里不重复 ✓；
     * - 有工具调用 ⇒ 工具事件已记账 ✓（FWT-C1a ✓），**不补** ✓；
     * - 只有"只吐 reasoning"这一种形态补 ✓ —— 它**确实是"可见"的** ✓（界面上看得见那条思考 ✓），
     *   所以**必须**在事件日志里有记录 ✓（这正是 `VISIBLE_BUT_NOT_RECORDED` 的定义 ✓）。
     *
     * ## 与既有两处的关系（**不是三套口径，是同一条** ✓）
     *
     * `executor` 那两处若**也**跑到 ✓ ⇒ 它们写的是**同一形态**（同 `messageId` ✓、同为"空正文"✓）
     * ⇒ `appendMessageTextEvent` 的**指纹去重**会认出来 ✓ ⇒ **不会写第二条** ✓
     * （`textEventFingerprint(content)` 在空正文上是同一个指纹 ✓）。
     * ⇒ 三条路**收敛到一条事件** ✓，多写的风险由既有去重兜住 ✓。
     */
    /**
     * ## ★★ 第 309 波（`GAP2-1..3` ✓）：**判据从"有没有工具调用"改成"有没有事件"** ✗→✓
     *
     * ## 为什么必须改（**用户第四次报同一件事** ✓，归档 §13.243 ✓）
     *
     * 第一版的条件里有一条 ✗：
     * ```ts
     * (snapshot.toolCalls?.length ?? 0) === 0    // ★ 我要求"零工具调用" ✗
     * ```
     * 而我当时**写在注释里的理由**是 ✓：
     * > 「**有工具调用的空行由工具事件记账** ✓（FWT-C1a ✓），不补 ✓。」
     *
     * ⇒ ★ **这个前提在真机里是假的** ✗。6 条报障样本**逐条**都是 ✓：
     * ```
     * assistant-…-11  status=done content=0 reasoning=1705 tool_calls=1 assistant_text=0
     * assistant-…-8   status=done content=0 reasoning=1498 tool_calls=1 assistant_text=0
     * （6/6 条同形 ✓）
     * ```
     * 而**逐条核过事件** ✓：`tool_call`/`tool_result` 事件引用的 messageId
     * 里**跳过了这一行** ✗（`…-6` 之后直接 `…-8` ✓）⇒
     * ★ **"工具事件会记这一行的账"没有发生** ✗。
     *
     * ⇒ ★★ 于是形成**"两不管"** ✗：
     * | 谁 | 为什么不管 |
     * |---|---|
     * | 本补钉 ✗ | 要求"零工具调用" ✗，而 `tool_calls` 表里**有 1 行** ✓ |
     * | 工具事件 ✗ | 它们挂在**别人**的 messageId 上 ✓ |
     * ⇒ **这一行在事件日志里彻底没有记录** ✗ ⇒ 审计判 `VISIBLE_BUT_NOT_RECORDED` ✓。
     *
     * ## 正确口径（**判"有没有事件"，不判"有没有工具调用"** ✓）
     *
     * ★ 关键认识 ✓：**"工具事件会不会记账"是别人的行为** ✗，
     * 而**"这一行有没有事件"才是我们能直接判的** ✓。
     * ⇒ `GAP2-1` ✓：**任何 `content=0` 的助手行定稿时** ✓，
     *    **若事件日志里没有任何事件引用该 messageId** ✓ ⇒ **补一条空 `assistant_text`** ✓。
     * ⇒ `GAP2-2`（反向 ✓）：**若已经有事件引用它** ✓ ⇒ **不补** ✗（防重复 ✓）。
     * ⚠️ 而`tool_calls` 的计数**降级为"不作判据"** ✓（它既不保证有事件 ✗、也不禁止有事件 ✓）。
     */
    /**
     * ⚠️ ⚠️ **修这一版时我自己先写错了一次，留证** ✗：
     * 我第一版把条件写成 `if (snapshot.role === "assistant" && !String(snapshot.content ?? ""))` ✗ ——
     * ★ **顺手把 `reasoning.length > 0` 也删掉了** ✗ ⇒ 那会让**任何**空正文行都被钉 ✓
     * （包括**纯工具轮** ✓ —— 而那一支**本来由工具事件记账** ✓，多补一条就是"一个事实两条写入" ✗，
     * 正是 `GAP-2` 要防的 ✓）。
     * ⇒ 正解 ✓：**只把"零工具调用"那一条换掉** ✓，**`reasoning` 与"空正文"两条留着** ✓ ——
     * 一次只改一个条件 ✓（这条纪律我这 40 轮里已经违反过好几次 ✗）。
     */
    if (
      snapshot.role === "assistant" &&
      !String(snapshot.content ?? "") &&
      String(snapshot.reasoning ?? "").length > 0
    ) {
      /**
       * `GAP2-1` ✓：**回查事件日志**看有没有任何事件提到这一行 ✓。
       * ⚠️ **读不到（镜像未就绪）时不许当"没有"** ✓ —— 那会凭空多写事件 ✗
       * （与 `persistedKeysFor` 的既定口径一致 ✓）。读不到 ⇒ **按"不知道"处理** ✓：
       * 仍走 `appendMessageTextEvent` ✓（它的**指纹去重**与**延后判定**会兜住 ✓ ——
       * 宁可有重复也不会丢 ✓，这是既有取舍 ✓）。
       *
       * 2026-12 事件读收口：索引改为**后台逐页构建**（`events.page`），不再 `readAll`。
       * 同步写路径不能等分页，于是"是否补空文本"这个判定延后到索引可用之后：
       * - 索引已就绪且包含该 messageId ⇒ 不补（与原行为一致）；
       * - 索引就绪但不含 ⇒ 补；
       * - 索引构建失败 ⇒ 按"不知道"处理，照旧补（指纹去重会兜住）。
       */
      void (async () => {
        const referenced = await ensureReferencedMessageIds(sessionId);
        if (referenced?.has(snapshot.id)) return;
        /** 直接走既有唯一写入点 ✓ —— 给它一份**空正文**的快照，让指纹与既有两处一致 ✓ */
        appendMessageTextEvent(sessionId, { ...snapshot, content: "" });
      })();
    }
  }

  /**
   * ★ 第 41 波：**记账在最后一行** ✓ —— 必须在**所有分支之后** ✓，否则只数到一部分调用 ✗
   * （判据 `MW-1` 钉这条 ✓）。本函数**没有提前 return** ✓，所以这一行是"必然执行到"的位置 ✓
   * （"写了 ≠ 执行了"是交接 §6 第 1 条 ✓）。
   */
  {
    const dt = performance.now() - __t0;
    messageWriteStats.calls++;
    messageWriteStats.ms += dt;
    if (dt > messageWriteStats.maxMs) messageWriteStats.maxMs = dt;
  }
}

/** 索引不可用时的安全读取（不抛） */
function safeGetMessage(id: string): Message | null {
  try {
    return getMessage(id);
  } catch {
    return null;
  }
}

/** 消息更新 → SQLite 索引（updateMessage 的索引侧；失败由调用方兜底） */
function writeMessageUpdateIndex(id: string, update: Partial<Message>): void {
  // 迁移期分流：端口是 rust → 走单事务复合写
  const base = storageUnavailable() ? null : safeGetMessage(id);
  const sid = base ? currentSessionIdForMessage(id) : null;
  if (base && sid && writeIndexViaRust({ ...base, ...update, id } as Message, sid, "update")) return;
  // 端口没接手：索引这一步没有落地，如实上报（旧库那条回退路径已随 L4 退役）
  reportWriteNotAccepted("message.writeMessageUpdateIndex", "消息索引未更新");
}

/**
 * 把"当前索引里的这一条消息"追加进日志（更新路径用）。
 *
 * 审计修正（第 79 波）：这里以前靠 `getMessage(id)` 取 sessionId —— 而 `getMessage`
 * 返回的 Message **不含 session id**（UI 侧本来也不关心它），于是 `sessionId` 一直是 undefined，
 * 更新路径**从未真正写入日志**：日志里只有 createMessage 时的初版内容，
 * 流式回复/工具结果的最新版本只存在于索引里 —— 一旦索引被裁剪或重建，内容就会**回退**。
 * 现在直接查一次库拿 session_id（和删除路径同源），并在查不到时明确告警。
 */
async function appendUpdatedMessageToLog(id: string): Promise<void> {
  try {
    const sessionId = currentSessionIdForMessage(id);
    if (!sessionId) {
      console.warn(`[SessionJSONL] 更新消息 ${id} 时找不到所属会话，日志未更新（索引仍是最新）`);
      return;
    }
    const message = getMessage(id);
    if (!message) return;
    await appendSessionMessage(sessionId, message);
  } catch (e) {
    console.warn("[SessionJSONL] 更新消息追加日志失败（索引仍在）:", e);
  }
}

/**
 * 在已有正文后追加一段（流式路径的历史接口）。
 *
 * 旧实现是 SQL 级 `content = content || ?`，只有旧库一条路径 —— 在 rust 引擎下抛
 * `Database not initialized`（与 `updateMessageContent` 同一个缺陷族）。
 *
 * 改成"先同步读回当前正文（镜像优先 / 日志镜像兜底），再整体 set"：
 * - 语义与 `content || ?` 一致（拼接结果相同）；
 * - 走 `updateMessage` → 权威日志先写、索引随后（端口优先），写不到行会被发现；
 * - 读不到那一行时**如实上报**并放弃，而不是静默丢掉这段文本。
 */
export function appendToMessage(id: string, content: string): void {
  const base = safeGetMessage(id);
  if (!base) {
    reportPersistFailure(
      "message.appendToMessage",
      new Error(`消息不存在或索引不可读：id=${id}`),
      "追加上去的正文没有落地（消息读不回来）",
    );
    return;
  }
  updateMessage(id, { content: `${base.content ?? ""}${content}` });
}

/**
 * 与 `appendToMessage` 同一实现（历史上是两个名字、两条路径）。
 * `appendMessageContent` 是 agentic loop 侧的旧名字，保留为别名以免漏改调用点。
 */
export function appendMessageContent(id: string, text: string): void {
  appendToMessage(id, text);
}

/** 整段覆盖正文（`updateMessageContent` 的旧别名，同一实现） */
export function setMessageContent(id: string, content: string): void {
  updateMessageContent(id, content);
}

/** 设置推理内容（同族缺陷：原来只有旧库一条路径） */
export function setMessageReasoning(id: string, reasoning: string): void {
  updateMessage(id, { reasoning });
}

/** 设置消息状态（同族缺陷：原来只有旧库一条路径） */
export function setMessageStatus(id: string, status: string): void {
  updateMessage(id, { status: status as Message["status"] });
}

/**
 * 工具调用 → 线协议形状（`args` / `metadata` 传对象，由 Rust 侧序列化）
 */
function toolCallForWire(tc: ToolCall): Record<string, unknown> {
  return {
    id: tc.id,
    tool: tc.tool,
    args: tc.args ?? {},
    result: tc.result ?? null,
    status: tc.status ?? "running",
    metadata: tc.metadata ?? null,
  };
}

/**
 * 新增一个工具调用（P5 第 10 段：读写同处）。
 *
 * ## 修复的是什么
 *
 * 消息正文走 `writeIndexViaRust`（写 Rust），工具调用却一直是"写旧库"。
 * 于是工具调用成了整条消息链上最后一处读写分裂 —— 而它的失效形态正是用户现场的
 * **"模型看不到自己这次调用的结果"（于是反复重发同一个工具调用）**。
 *
 * 现在：端口可用 → 写 `tool_calls.replace`（Rust 侧单事务），并**同步缓存**这条消息的
 * 工具调用；端口不可用 → 完全维持原行为。缓存由读写两侧共同维护，所以
 * "刚写进去的立刻读得到"，不再取决于旧库那一行在不在。
 */
export function addToolCall(messageId: string, toolCall: ToolCall): void {
  mergeCachedToolCall(messageId, toolCall);

  const port = rustMessagePort();
  if (port) {
    const current = toolCallCache.get(messageId) ?? [];
    void port.data
      .execute("tool_calls.replace", { message_id: messageId, tool_calls: current.map(toolCallForWire) })
      .catch((e) => reportPersistFailure("message.addToolCall", e, "工具调用未写入查询索引（索引可由日志重建）"));
    return;
  }

    reportWriteNotAccepted("message.addToolCall", "工具调用未写入索引");
    return;
}

/**
 * 更新一个工具调用（结果回填的高频路径）。
 *
 * 第 83 波那条"写不到行 = 模型看不到结果"的告警**保留**：端口那边写失败同样上报（不静默）。
 */
export function updateToolCall(messageId: string, toolId: string, update: Partial<ToolCall>): void {
  // 缓存先合并"补丁"：新值来自 update，未提到的字段沿用当前值（与 SQL UPDATE 语义一致）
  const cached = toolCallCache.get(messageId);
  const base = cached?.find((c) => c.id === toolId);
  mergeCachedToolCall(messageId, { ...(base ?? { id: toolId, tool: "", args: {} }), ...update, id: toolId } as ToolCall);

  const port = rustMessagePort();
  if (port) {
    const current = toolCallCache.get(messageId) ?? [];
    void port.data
      .execute("tool_calls.replace", { message_id: messageId, tool_calls: current.map(toolCallForWire) })
      .catch((e) => reportPersistFailure("message.updateToolCall", e, "工具调用结果未写入查询索引（索引可由日志重建）"));
    return;
  }

    reportWriteNotAccepted("message.updateToolCall", "工具调用结果未写入索引");
    return;
}

export function deleteMessage(id: string): void {
  // 先取会话 id（删掉之后就查不到了）：墓碑需要它
  const sessionId = currentSessionIdForMessage(id);
  const port = rustMessagePort();
  if (port) {
    /**
     * B 态（端口在、旧库刻意不存在）：删除走端口。
     *
     * 原来的实现第一行就是 `getDatabase()` —— 在 rust 引擎下直接抛，
     * **墓碑那一行永远走不到**，于是"删除"在下一次从权威日志重建时复活。
     * 顺序按删除链路的约定：索引（端口）→ 墓碑（日志）→ 内存镜像。
     *
     * ## `confirm_bulk: true` 为什么连"删一条"也要声明
     *
     * Rust 侧 `messages_delete` 在**硬删除**路径上有批量闸门：**按真实影响行数**
     * （含外键级联，审计触发器行已剔除）超过 50 行时必须显式声明，否则整条命令报错回滚。
     *
     * 闸门要拦的是**规模不体现在参数里**的隐式级联删除 —— 参数里只写了 1 个 id，
     * 实际可能带走它的 tool_calls / message_feedback（都是 `ON DELETE CASCADE`）。
     * 而这里的调用方**已经枚举出了确切目标**（`deleteMessage(id)` 就是用户点了"删除这一条"），
     * 所以"我在做批量（含级联）删除"这句话是**事实**，声明它是如实表达，不是绕过闸门。
     *
     * ⚠️ 反过来：`soft: true`（隐藏）**不带**这个字段 —— 隐藏不删行、不触发级联，
     * 它不是破坏性删除，声明它会误导闸门的语义（见 `deleteMessagesByIds` 的调用）。
     */
    /*
     * P2-4：这条是**硬删除**（真删行 + 外键级联），所以它是 `count_clamped`
     * 最可能的来源 —— 引擎按会话把计数减掉，减到 0 以下就夹断。
     * 夹断时这里会立刻按索引真值把该会话的计数重算回去。
     */
    deleteMessageIndexRows(
      port,
      [id],
      "hard",
      sessionId ? [sessionId] : [],
      "message.deleteMessage",
      "消息未从查询索引删除",
    );
    if (sessionId) {
      port.applyMessageDelete?.(sessionId, [id]);
      removeFtsViaPort(sessionId, [id]);
      appendTombstonesFor(sessionId, [id]);
      dropFromLogMirror(sessionId, [id]);
    }
    return;
  }
  reportWriteNotAccepted("message.deleteMessage", "消息未删除");
  return;
}

/** 查一条消息属于哪个会话（删除前调用） */
function currentSessionIdForMessage(messageId: string): string | null {
  /**
   * P5 第 10 段：**先问镜像**。
   *
   * 这条"查消息属于哪个会话"以前只查旧库 + 日志镜像。但 Rust 接手之后新建的消息
   * 在旧库那侧**根本没有行**，日志镜像也要 hydrate 过才有 —— 于是它返回 null，
   * 连带三处功能静默降级：
   * - `writeMessageUpdateIndex` 拿不到 sid → 更新**不走 Rust**，转去写旧库（读写分裂）；
   * - `appendUpdatedMessageToLog` 拿不到 sid → 更新**不进权威日志**（内容会回退）；
   * - `deleteMessage` 拿不到 sid → **不写墓碑** → 下次从日志重建时消息复活。
   *
   * 镜像的 `byIdLookup` 对"本进程写过的消息"总是有的（`upsert_index` 会同步进去），
   * 所以这里补上之后，上面三条都回到正确路径。
   */
  const fromMirror = rustMessagePort()?.messages?.byIdLookup(messageId);
  if (fromMirror?.session_id) return String(fromMirror.session_id);
  try {
  } catch {
    /* 索引不可用 → 走日志镜像兜底（第 91 波） */
  }
  return sessionIdFromLogMirror(messageId);
}

/**
 * 批量删除后补墓碑（第 78 波）。
 *
 * 为什么所有删除路径都要走这里：日志是权威存储、索引可重建 —— 任何"只删索引不记日志"的删除，
 * 都会在下次从日志合并/重建时**复活**（压缩、清理旧消息、按范围删除都属于这条路径）。
 */
function appendTombstonesFor(sessionId: string, ids: string[]): void {
  if (!sessionId || ids.length === 0) return;
  /**
   * 第 83 波：这里原来是 `await import("./session-jsonl")` 之后再写 ——
   * 本文件顶部**早就**静态 import 了 `appendMessageTombstone`，动态 import 纯属多余；
   * 更糟的是它把写入推迟到微任务之后，`flushSessionLogWrites()` 看不到这些在途写入
   * （墓碑现在会登记在途状态），"删完立刻 flush 再读日志"就可能读到旧内容。
   * 现在直接同步发起，全部登记进日志的在途集合。
   */
  for (const id of ids) {
    void appendMessageTombstone(sessionId, id);
  }
}

/** Delete all messages before a given timestamp (exclusive) in a session */
export function deleteMessagesBefore(sessionId: string, timestamp: number): number {
  /**
   * B 态（端口在）：候选 id 从**会话镜像**上算，删除走端口 —— 不碰刻意不存在的旧库。
   * 旧实现第一行 `getDatabase()` 在 rust 引擎下直接抛，墓碑写不到 → 删掉的消息会复活。
   *
   * 镜像还没就绪时**等它就绪再做**（一次性回调，不轮询）—— 与 `addNoteLink` 同一条规则：
   * 写路径宁可等，也不许退回旧库（那会造成本进程内读写分裂）。
   */
  const port = rustMessagePort();
  if (port?.messages) {
    /** @returns 删除条数；null = 镜像未就绪（调用方登记"就绪后重做"） */
    const runWhenReady = (): number | null => {
      if (!port.messages!.isLoaded(sessionId) || port.messages!.isTruncated(sessionId)) return null;
      const ids = port.messages!
        .list(sessionId)
        .filter((r) => Number(r.timestamp) < timestamp)
        .map((r) => r.id);
      if (ids.length === 0) return 0;
      /**
       * **硬删除 + `confirm_bulk: true`**：`ids` 是"本会话里时间早于 `timestamp` 的全部消息"，
       * 已经在上一步从镜像里**枚举出确切目标**（调用方是 `App.tsx` 的"清空更早的上下文"）。
       *
       * 必须声明的原因：这是**真正的批量**（一次可能是几百条），而且每条还会级联带走
       * 它的 `tool_calls` / `message_feedback` —— 闸门按真实影响行数算，不声明就整条回滚。
       * 闸门要拦的不是这种"目标已经写清楚"的删除，而是**规模不体现在参数里**的隐式级联。
       */
      /*
       * P2-4：范围硬删除（一次可能几百条）是**最容易夹断**的一条 ——
       * 删的行数远超 `message_count` 现值时引擎把它夹到 0，而库里还有行。
       * 走统一入口后这件事会被当场看见、并立刻按索引真值重算。
       */
      deleteMessageIndexRows(
        port,
        ids,
        "hard",
        [sessionId],
        "message.deleteMessagesBefore",
        "旧消息未从查询索引删除",
      );
      port.applyMessageDelete?.(sessionId, ids);
      removeFtsViaPort(sessionId, ids);
      appendTombstonesFor(sessionId, ids);
      dropFromLogMirror(sessionId, ids);
      return ids.length;
    };
    const done = runWhenReady();
    if (done !== null) return done;
    port.messages.ensureLoaded(sessionId, () => {
      const later = runWhenReady();
      if (later !== null && later > 0) {
        console.log(`[MessageStorage] 会话 ${sessionId} 镜像就绪后补做"按时间删旧消息"：${later} 条`);
      }
    });
    return 0;
  }
  reportWriteNotAccepted("message.deleteMessagesBefore", "旧消息未删除");
  return 0;
}

/**
 * 批量删除（上下文压缩走这条路径）。
 *
 * ## 第 83 波：这里曾经是个**致命的假删除**（用户现场）
 *
 * 原来只做 `UPDATE messages SET hidden = 1`（索引侧软删除），**不写权威日志**。
 * 而读路径 `listMessages` = 索引(WHERE hidden=0) ∪ 缓存日志 —— 日志里根本没有 hidden 语义，
 * 于是被"删掉"的消息**被日志整批加回来，而且不带 hidden**：
 *
 *   · 压缩说"移除 840 条"，下一次读又回来 840 条 → 上下文 token 一点没降；
 *   · 每次迭代都重新压缩一遍（LLM 摘要调用白烧），最后硬停"请开启新对话"。
 *   · 用户现场日志：`Removed 840/841 … kept 20`，请求恒为 ~105 万 token，迭代 1→2→3→4 循环。
 *
 * 修法与其它删除路径一致（`deleteMessage` / `deleteMessagesBefore` 早就这么做了）：
 * **删除必须同时落到索引与权威日志**（墓碑 + 后写者胜），并且把内存镜像里的同 id 记录清掉 ——
 * 镜像不刷新的话，本进程内的合并仍会从缓存里"复活"这些消息。
 */
export function deleteMessagesByIds(ids: string[], knownSessionId?: string): number {
  if (ids.length === 0) return 0;
  // 先按会话分组（墓碑要写进对应会话的日志），再软删除索引行
  const bySession = sessionIdsForMessages(ids, knownSessionId);
  /** ★ 全量审计：镜像里查不到归属、且调用方没给会话 ⇒ 这些 id 什么都没发生（要如实告诉调用方） */
  const unresolved = ids.filter((id) => ![...bySession.values()].some((sids) => sids.includes(id))).length;

  /**
   * **端口优先**（第 39 轮修复）：rust 模式下旧库刻意不存在，原来的
   * `const db = getDatabase()` 会直接抛 `Database not initialized` ——
   * 后果是压缩**一条都没隐藏**：日志里写了墓碑、索引里没有，
   * 下一次读又把它们从日志合并回来（正是用户现场的"移除 840 条、token 一点没降"）。
   *
   * 所以这里改成：端口可用 → 走 `messages.delete { ids, soft: true }`（Rust 侧真改 hidden）
   * + 记入 `localHiddenIds`（让本次同步读立刻看见）；端口不可用 → 保留旧库路径（回滚开关）。
   *
   * ## 为什么**不带** `confirm_bulk`（与三条硬删除路径刻意不同）
   *
   * Rust 侧的批量闸门只约束**硬删除**（按真实影响行数含级联，超 50 行必须显式声明）。
   * 这里是 `soft: true` —— 它只 `UPDATE … SET hidden = 1`，**不删行、不触发外键级联**，
   * 语义上不是破坏性操作。给它加 `confirm_bulk` 会让闸门那侧的语义变浑：
   * "声明了 confirm_bulk" 就不再等于"这次真的会删掉很多行"。
   *
   * 规模也不是问题：这条路一次可能隐藏几百条，但它不删任何东西 —— 闸门要拦的是
   * "参数里看不出规模、实际级联删掉一大堆"，而这里根本没有删除。
   */
  const port = rustMessagePort();
  /**
   * ★ 全量审计（第三轮·高）：**能力探测要看 `messages` 在不在** ——
   * 被守的缺陷：原来写成 `if (port) softDeleteResponded = true` ⇒ 端口注册了但没有 `messages` 能力时，
   * 报告仍说「索引侧回应了」（与它自己的文档相反），而本该走的告警分支只在 `!port` 时执行 ⇒
   * 压缩侧据此判断「软删是否落地」的那条闸门**恒为 false**（等于没有）。
   */
  const indexCapable = Boolean((port as unknown as { messages?: unknown } | null)?.messages);
  let softDeleteResponded = indexCapable;
  if (port && indexCapable) {
    /*
     * P2-4：软删除（压缩隐藏）**不删行**，所以引擎回报里 `count_clamped` 恒 false
     * （行没少 → 计数不可能被夹断）。走统一入口仍然有意义：`missing` 会告诉我们
     * "这次要隐藏的 id 已经有不在库里的"（渲染侧 id 集合与库不一致的信号），
     * 且回报读不到时会如实降级告警，而不是静默当成"没有异常"。
     */
    deleteMessageIndexRows(
      port,
      ids,
      "soft",
      [...bySession.keys()],
      "message.deleteMessagesByIds",
      "消息未能软删除（索引侧未更新）",
    );
    // 同步记录：镜像可能还没加载完，读路径必须立刻看到这次隐藏
    for (const [sid, sids] of bySession) {
      for (const id of sids) rememberHidden(sid, id);
    }
    // A 态已退役：渲染侧只剩端口这条路 —— 隐藏没落地由下面的墓碑与上报如实表达
  } else {
    /**
     * 索引侧没有落地（**两种**原因要分开说）：
     *  - 端口在但没有 `messages` 能力（测试双 / 未就绪）；
     *  - 根本没有注册端口（未预热 / 旧库路径）。
     * 这时隐藏没有落地，必须如实上报 —— 否则就退化成当初那个"压缩说移除了 840 条、
     * 实际索引里一条都没变"的假成功。权威日志那一步（下面的墓碑）仍然照写：
     * 日志才是权威，索引可在下次打开时按日志重建。
     */
    /**
     * ★ P2-1：索引侧的隐藏**没有落地、也不会重试**（权威日志墓碑照写，但读路径
     * 仍会从索引里看到这些行）⇒ 结构化 `WRITE_LOST`。
     * 旧文案「没有可用的存储端口」会被 quiet-log 归成可重试的 `STORAGE_UNAVAILABLE`
     * 并静默 —— 那等于把"压缩说移除了 N 条、实际还在"的假成功藏起来。
     */
    reportPersistFailure(
      "message.deleteMessagesByIds",
      writeLostError(
        port
          ? "端口已注册但没有 messages 能力（查询索引里的隐藏未应用，且不会重试）"
          : "没有可用的存储端口（查询索引里的隐藏未应用，且不会重试）",
      ),
      "消息未在查询索引里隐藏（本次只写了权威日志的墓碑）",
    );
  }
  // 权威日志：逐条留墓碑（后写者胜：之后再写入同 id 即为重新出现）
  for (const [sid, sids] of bySession) {
    appendTombstonesFor(sid, sids);
    // 全文索引：虚拟表没有级联，隐藏/删除后必须显式移除（否则搜索命中已删消息）
    removeFtsViaPort(sid, sids);
    // 内存镜像同步剔除：否则本次进程内的 listMessages 仍会从镜像复活这些消息
    dropFromLogMirror(sid, sids);
  }
  /**
   * ★ 全量审计（2026-10，低）：把这次软删的**真实结果**留给调用方。
   *
   * 被守的缺陷：这里恒返回 `ids.length`（"计划删多少"），而索引侧的真实回报
   * （`written` / `missing`）只进了 `console.warn`；`unresolved`（镜像被逐出且调用方没给会话）
   * 更是什么都没留下 ⇒ 压缩的"移除 N 条"、事件里的 `removedMessageIds`、
   * 面板回执全都可能高于真实值。调用方现在可以读这个报告并如实修正措辞。
   */
  lastDeleteReport = {
    requested: ids.length,
    unresolved,
    sessions: [...bySession.keys()],
    softDeleteResponded: softDeleteResponded,
  };
  /**
   * ★ 全量审计（低）：**未确认归属的条数要在这一层就如实告警**（调用方拿到的
   * `ids.length` 是"计划删多少"，而这些 id 什么都没发生 ⇒ 「移除 N 条」会高于真实值）。
   */
  if (unresolved > 0) {
    console.warn(
      `[deleteMessagesByIds] ${unresolved}/${ids.length} 条查不到归属（镜像已逐出且没给 knownSessionId）` +
        "：这些 id 既没写墓碑也没隐藏 ⇒ 下次从日志重建时可能复活（调用方应传会话 id）",
    );
  }
  return ids.length;
}

/**
 * 最近一次 `deleteMessagesByIds` 的真实结果（全量审计新增；见那里的注释）。
 * `unresolved > 0` 表示这些 id 既没进任何会话的墓碑、也没写进索引 —— 调用方必须如实说明。
 */
export interface MessageDeleteReport {
  requested: number;
  /** 镜像里查不到归属、且调用方没给 `knownSessionId` 的条数（这些 id 什么都没发生） */
  unresolved: number;
  /** 这次真正写进索引/日志的会话 */
  sessions: string[];
  /** 索引侧是否真的回应了（false = 端口缺能力 / 旧库路径） */
  softDeleteResponded: boolean;
}

let lastDeleteReport: MessageDeleteReport = {
  requested: 0,
  unresolved: 0,
  sessions: [],
  softDeleteResponded: false,
};

/** 读最近一次软删的真实结果（压缩路径用它修正"移除 N 条"的措辞）。 */
export function getLastDeleteReport(): MessageDeleteReport {
  return { ...lastDeleteReport };
}

/**
 * 把一批消息 id 按所属会话分组（分块查询，避免超长 IN 子句）
 *
 * ★ 第 228 波审计修复：`knownSessionId`（**调用方已知的会话**）作为**兜底归属**。
 *
 * ## 被守的缺陷（"删了等于没删" ⇒ 压缩假成功）
 *
 * 会话镜像按 LRU 逐出（`rust-port.ts` 的行/字节预算 + `MIRROR_KEEP_SESSIONS`），逐出时
 * `byId` 一起清空 ⇒ `byIdLookup(id)` 全返回 undefined ⇒ 这里**一个 id 都分不出会话**，
 * 而下面三条链（写墓碑 / 剔除日志镜像 / 记 `localHiddenIds`）**全部按会话遍历** ⇒
 * 整条删除链空转：索引里 hidden 是改了，但读路径会从日志镜像把这些消息**复活**回来，
 * 于是"压缩移除了 N 条"在上下文里看不出变化 ⇒ 下一轮再压 ⇒ `consecutiveCompactions`
 * 到 3 ⇒ 假结论「上下文窗口已满，请开启新对话」。
 *
 * 压缩是**在某个会话里发生的**，它当然知道自己的 sessionId ⇒ 把查不到归属的 id 记到
 * 这个会话上，是唯一不需要额外查询、也不会猜错的兜底。
 */
/**
 * ⚠️ **仅供测试**：把会话归属分组暴露出来 —— 第 228 波审计的判据要直接验
 * "镜像被逐出 + 调用方给了会话"这一条路径。从公开入口 `deleteMessagesByIds` 观测不到它：
 * 假端口是按 id 隐藏的，而真机上的"复活"发生在**日志镜像读路径**上（需要真端口夹具才复现）。
 */
export function sessionIdsForMessagesForTests(ids: string[], knownSessionId?: string): Map<string, string[]> {
  return sessionIdsForMessages(ids, knownSessionId);
}

function sessionIdsForMessages(ids: string[], knownSessionId?: string): Map<string, string[]> {
  const out = new Map<string, string[]>();

  /**
   * **端口优先**（第 39 轮修复）。
   *
   * 原来这里只查旧库（`tryGetDatabase()`），而 rust 模式下旧库刻意不存在 →
   * 返回**空 Map** → 连带三件事全部静默失效：
   * ① 墓碑不写（下次从日志重建时消息复活）；② 日志镜像不剔除（本进程内立刻复活）；
   * ③ `deleteMessagesByIds` 里依赖它的隐藏记录也不生效。
   *
   * 这正是用户现场"移除 840 条、token 一点没降"的完整机制 —— 不是某一处漏了，
   * 而是**整条删除链路的会话归属查不到**，于是整条链路空转。
   */
  const port = rustMessagePort();
  if (port?.messages) {
    let unresolved = 0;
    for (const id of ids) {
      const row = port.messages.byIdLookup(id);
      const sid = row?.session_id ? String(row.session_id) : "";
      if (!sid) {
        unresolved += 1;
        /* 镜像被逐出（查不到归属）⇒ 用调用方给的会话兜底，而不是静默丢掉这个 id */
        if (!knownSessionId) continue;
        const fallback = out.get(knownSessionId);
        if (fallback) fallback.push(id);
        else out.set(knownSessionId, [id]);
        continue;
      }
      const list = out.get(sid);
      if (list) list.push(id);
      else out.set(sid, [id]);
    }
    /* 查不到归属**且调用方也没给会话** ⇒ 如实说出去（老实现这里静默 continue） */
    if (unresolved > 0 && !knownSessionId) {
      /**
       * ★ P2-1：这些 id 的**墓碑不会写入**（`bySession` 里没有它们），下次从日志
       * 重建时消息会复活 —— 这是一次真的写丢失，不是"稍后重试"。
       * 旧文案「镜像里查不到会话归属」被 quiet-log 归成 MIRROR_NOT_READY 并静默。
       * 调用方仍能从 `getLastDeleteReport().unresolved` 读到同一个失败（不清零、不猜）。
       */
      reportPersistFailure(
        "message.sessionIdsForMessages",
        writeLostError(
          "镜像里查不到会话归属（会话可能已被逐出；本次这些消息的墓碑未写入，且不会重试）",
        ),
        `本次 ${unresolved} / ${ids.length} 条消息未能判定归属：权威日志的墓碑不会写入 —— ` +
          "这些消息在下次从日志重建时会复活（调用方应传 knownSessionId）",
      );
    }
    return out;
  }
  /**
   * ⚠️ **这一支的注释原来是不实之词（B-5）**：它写着"让'没写墓碑'成为一个可见的、
   * 可上报的事实"，而那段代码**既没有上报、调用方也没有分支**——`deleteMessagesByIds`
   * 拿到空 Map 之后只是"一条墓碑都不写"，静默地什么也没发生。
   *
   * 现在把"没写墓碑"真的说出去：`sessionIdsForMessages` 自己上报一次（通道用既有的
   * `reportPersistFailure`，语义正是"这次没生效"）。给**每个 id** 都报一次会刷屏，
   * 所以按"本次调用"报一条，带上条数与例子 —— 出问题时至少要能看出"哪一批没写墓碑"。
   *
   * ★ P2-1：这一支**没有端口能力可等**（连 `messages` 都没有），所以它不是
   * "镜像未就绪、稍后会重试"，而是一次**真的写丢失**：墓碑不会写、也不会重放。
   * 必须用结构化 `writeLostError`（WRITE_LOST），不能退回可重试的
   * MIRROR_NOT_READY 文案被 quiet-log 静默；调用方同样拿不到归属（`unresolved`
   * 由 `deleteMessagesByIds` 如实回报）。
   */
  reportPersistFailure(
    "message.sessionIdsForMessages",
    writeLostError(
      "端口已注册但没有 messages 能力（会话归属无法查询，墓碑未写入且不会重试）",
    ),
    `本次 ${ids.length} 条消息未能按会话分组（例：${ids.slice(0, 3).join(",") || "无"}）：` +
      "调用方同样拿不到会话归属，权威日志的墓碑不会写入 —— " +
      "这些消息在下次从日志重建时会复活",
  );
  return out;
}

/** 从日志内存镜像里剔除若干 id（删除/隐藏后必须调用） */
function dropFromLogMirror(sessionId: string, ids: string[]): void {
  const entry = cachedLogMessages.get(sessionId);
  if (!entry || entry.messages.length === 0) return;
  const drop = new Set(ids);
  const kept = entry.messages.filter((rec) => !drop.has(rec.id));
  /**
   * partial 时被删的 id 可能落在**未驻留的头部**：`totalCount` 必须按全量 id 表扣，
   * 不能只数尾部实际移除了几条（否则条数会永久偏大，维护对账会得出假"落后"）。
   */
  const droppedInLog = entry.allIds
    ? entry.allIds.reduce((n, id) => n + (drop.has(id) ? 1 : 0), 0)
    : entry.messages.length - kept.length;
  if (droppedInLog === 0 && kept.length === entry.messages.length) return;
  const allIds = entry.allIds ? entry.allIds.filter((id) => !drop.has(id)) : null;
  storeLogCacheEntry(
    sessionId,
    buildLogCacheEntry(kept, Math.max(0, entry.totalCount - droppedInLog), allIds),
  );
}

/**
 * 会话当前的消息条数（**同步**；读不到时返回 0，与旧实现一致）。
 *
 * ## WS3/WS4 残余：不再为了一个数字触发整会话加载
 *
 * 旧实现是 `rustMessageSource(sessionId)?.messages.count(sessionId) ?? 0`，而
 * `rustMessageSource` 内部会 `ensureLoaded` —— 为了数一个数，把整份正文读进渲染进程。
 *
 * 现在按优先级：
 * 1. **权威计数快照**（`warmSessionMessageCounts` 读到的 `messages.count`）——
 *    它与镜像计数同口径（含 hidden）；只是这份快照是"上次读到的"，
 *    该会话有新写入后要重新 warm 才是最新值；
 * 2. 镜像**已经加载**时读镜像计数（不触发加载）；被截断 ⇒ 0（计数不完整，不许冒充真值）；
 * 3. 否则 0（未知）。
 *
 * 需要"现在就准确"的调用方应 `await warmSessionMessageCounts(sessionId)` 之后再读。
 */
export function getMessageCount(sessionId: string): number {
  const facts = getSessionMessageCountFacts(sessionId);
  if (facts) return facts.total;
  const port = rustMessagePort();
  if (!port?.messages) return 0;
  if (!port.messages.isLoaded(sessionId)) return 0;
  if (port.messages.isTruncated(sessionId)) return 0;
  return port.messages.count(sessionId);
}

// ========== P2-4：`messages.delete` 回报的字段必须真的有人读 ==========

/**
 * `messages.delete` 的**结构化回报**（Rust `messages_delete`，`repo.rs:1510–1526`）。
 *
 * 五个字段都是引擎刻意给的，其中 `count_clamped` 是"`message_count` 已经漂移过"
 * 这件事的**唯一在线信号**（见 `bump_session_message_count` 的长注释，`repo.rs:790–800`）。
 */
export interface MessageDeleteOutcome {
  /** 真正被删/被隐藏的行数 */
  written: number;
  /** 请求里给了几个 id */
  requested: number;
  /** 其中在库里找不到的 id 数（批量幂等删除的正常形态） */
  missing: number;
  /** 真实影响行数（含外键级联，审计触发器行已剔除） */
  affectedRows: number;
  /**
   * 会话消息计数被 `MAX(0, …)` **夹断**过。
   *
   * 夹断**只可能**发生在"计数已经漂移过"的会话上（删除数 > 计数现值），
   * 所以它不是噪音 —— 它是"这个会话的 `message_count` 不可信"的判据。
   * 实测形态：计数 1、库里 5 条 → 硬删 3 条 → 计数 0、库里还剩 2 条。
   */
  countClamped: boolean;
}

/**
 * 硬/软删除消息索引行 —— **唯一入口**，并且**读引擎回报的每一个字段**（P2-4）。
 *
 * ## 它修的是什么
 *
 * 五个调用点原来都是 `void port.data.execute("messages.delete", …)`，
 * 而 `execute` 刻意把结果压成 `{ written }`（`rust-port.ts:504–514`）——
 * 于是 Rust 侧刻意返回的 `count_clamped` / `affected_rows` / `missing`
 * **一个都没被读过**（全仓 `grep` 零命中，连测试都没读）。
 * 而 `repo.rs:790–800` 的设计论证正是建立在"调用方会把它转发出去"之上：
 * "夹断本身是对的，错的是'夹了却不说'"。论证与实现因此是**脱节**的，
 * 后果是"0 条消息的会话里躺着 2 条"这种状态只有 12 小时一次的启动维护才可能发现。
 *
 * ## 现在的闭环（判据落在行为上）
 *
 * 1. 读回报 → `countClamped === true` 时**立刻**按索引真值重算该会话的 `message_count`
 *    （`reconcileSessionMessageCount`，与启动维护用的是**同一个**实现）；
 * 2. 重算这件事写一条 `console.warn` —— 也就是"夹断"在日志里**看得见**，
 *    而不是等下一次维护的汇总行；
 * 3. `affected_rows > written`（有外键级联）与 `missing > 0`（请求的 id 已不存在）
 *    也各留一条信号：前者是"这次删除比参数里写的更大"，后者是"这套 bookkeeping 已经与库不一致"。
 *
 * ## 拿不到回报时**不假装拿到了**（没有 `command` 能力 → 退回 `execute`）
 *
 * `StorageDataPort.command` 是**可选**能力（`port.ts` 的说明），契约测试里的极简假端口
 * 可能没有它。这一态下退回 `execute`（至少把这次删除发出去），但**如实打一条**：
 * 否则"夹断没被看见"会被误读成"这次没有夹断"。
 *
 * 顺带记下：`execute` 与 `command` 在真端口里是**同一条 dispatch**，重试规则也相同
 * （`rust-port.ts:530–543` 的注释），而 `messages.delete` 本来就不在
 * `RETRYABLE_WRITE_COMMANDS` 白名单里 —— 所以换通道**不改变**重试行为。
 */
export type MessageDeleteMode = "hard" | "soft";

/**
 * `messages.delete` 的参数形状（**唯一生成点**）。
 *
 * 2026-12：`"trim"` 模式已删除 —— 索引裁剪改走专用命令 `messages.trim`
 * （只接受 `session_id` + ids，只做 `hidden = 1, trimmed = 1`）。保留三种模式
 * 等于给"裁剪"留了第二条写路径，而两条写路径迟早会漂移（本仓库反复付过这个代价）。
 */
export function messageDeleteParams(ids: string[], mode: MessageDeleteMode): Record<string, unknown> {
  if (mode === "soft") return { ids, soft: true };
  return { ids, confirm_bulk: true };
}

function deleteMessageIndexRows(
  port: RustMessagePortLike,
  ids: string[],
  mode: MessageDeleteMode,
  sessionIdsForReconcile: readonly string[],
  scope: string,
  note: string,
): void {
  const cmdParams: Record<string, unknown> = messageDeleteParams(ids, mode);
  if (!port.data.command) {
    /*
     * 没有结构化通道：命令照样发，但"回报读不到"这件事必须可见。
     * 这是一条**降级**信号（不是失败）：真机上它意味着这台机器上的夹断判据失效了。
     */
    console.warn(
      `[MessageStorage] ${scope}：端口没有 command 能力，本次删除的 count_clamped/affected_rows 读不到` +
        `（删 ${ids.length} 条；这条降级不是"没有夹断"）`,
    );
    void port.data.execute("messages.delete", cmdParams).catch((e) => reportPersistFailure(scope, e, note));
    return;
  }

  void port.data
    .command<Record<string, unknown>>("messages.delete", cmdParams)
    .then((raw) => {
      const written = Number(raw?.written ?? 0);
      const requested = Number(raw?.requested ?? ids.length);
      const missing = Number(raw?.missing ?? 0);
      const affected = Number(raw?.affected_rows ?? 0);
      /** 字段是否**真的在回报里**：读不到时不许当成 false（"字段读不到就取默认值"是本仓库一直在消灭的模式） */
      const hasClampedField = typeof raw?.count_clamped === "boolean";

      if (missing > 0 && written === 0) {
        // 请求的 id 一个都不在库里：这不是错误（幂等删除的正常形态），但它是 bookkeeping 偏了的信号
        console.warn(
          `[MessageStorage] ${scope}：${requested} 个目标在索引里一条都不存在（missing=${missing}）——` +
            `渲染侧的 id 集合与库已经不一致`,
        );
      } else if (missing > 0) {
        console.warn(`[MessageStorage] ${scope}：删 ${written}/${requested} 条，另有 ${missing} 个目标已不存在`);
      }
      if (affected > written) {
        // 外键级联：参数里看不出规模的那部分（这就是闸门关心的事）
        console.warn(
          `[MessageStorage] ${scope}：影响行数 ${affected} > 直接删除 ${written}（差额是外键级联：tool_calls / message_feedback）`,
        );
      }

      if (!hasClampedField) {
        console.warn(
          `[MessageStorage] ${scope}：引擎回报里没有 count_clamped 字段 —— 夹断判据不可用（不是"没有夹断"）`,
        );
        return;
      }
      if (raw.count_clamped !== true) return;

      /*
       * ## 夹断 → 立即按索引真值重算（P2-4 想要的那条闭环）
       *
       * 为什么必须**当场**修：夹断意味着这个会话的 `message_count` 已经不可信，
       * 而它正被侧边栏与 `session_trace` 直接展示 —— 不改的话用户看到的是
       * "0 条消息的会话"（库里其实还有行），一直持续到 12 小时后的启动维护。
       *
       * ⚠️ 一次删除**可能跨会话**（`deleteMessagesByIds` 的入参只给 id，
       * 归属由 `sessionIdsForMessages` 反查）—— 所以这里逐个会话重算，
       * 而不是"挑一个"：挑错会话等于把真值写进另一个会话。
       */
      console.warn(
        `[MessageStorage] ${scope}：` +
          `会话消息计数被夹断（count_clamped=true，删 ${written} 条）→ 立即按索引真值重算` +
          (sessionIdsForReconcile.length > 0
            ? `（会话 ${sessionIdsForReconcile.join(", ")}）`
            : "（无法定位会话：调用方没给 sessionId）"),
      );
      for (const sid of sessionIdsForReconcile) {
        void reconcileSessionMessageCountById(sid, `${scope} 检测到计数被夹断`);
      }
    })
    .catch((e) => reportPersistFailure(scope, e, note));
}

/**
 * 按**索引真值**重算并写回一个会话的 `message_count`（P2-4 的闭环动作）。
 *
 * ## 为什么读 `messages.count` 的 `total`
 *
 * `total` = `SELECT COUNT(*) FROM messages WHERE session_id = ?`（**库里的行数**，
 * 含 `hidden = 1` 的软删行）—— 这正是引擎自己维护那一列时用的口径
 * （`bump_session_message_count` 是按"真实删掉的行数"增减的）。
 * 拿 `visible`（`hidden = 0`）去写会得到**第二个真相**：压缩隐藏 200 条之后，
 * 索引真值没变而写回去的计数掉了 200 —— 下一次对账又要改回来，用户看到数字自己跳。
 * （启动维护的 `maintenance.ts` 对账块用的是同一个字段，见那里的长注释。）
 *
 * ## 返回值是**三态**，不许压成 boolean
 *
 * - `"reconciled"` —— 读到了真值，与现存计数不一致，已写回；
 * - `"consistent"` —— 读到了真值，本来就一致（**不等于失败**）；
 * - `"unavailable"` —— 读不到真值（端口没有 `command` / 该会话读失败）：**什么都没写**。
 *
 * 三态是刻意的：`consistent` 与 `unavailable` 混成一个 `false`，
 * 就会让"没读到"被读成"对上了"——那正是本项目一直在消灭的那类谎报。
 */
export async function reconcileSessionMessageCountById(
  sessionId: string,
  reason: string,
): Promise<"reconciled" | "consistent" | "unavailable"> {
  const port = rustMessagePort();
  if (!port?.data.command) return "unavailable";
  let total: number;
  try {
    const counted = await port.data.command<{ total?: number; count?: number }>("messages.count", {
      session_id: sessionId,
    });
    const n = Number(counted?.total ?? counted?.count ?? NaN);
    if (!Number.isFinite(n)) return "unavailable";
    total = n;
  } catch (e) {
    reportPersistFailure("message.reconcileMessageCount", e, `会话 ${sessionId} 的索引真值读不到（计数未重算）`);
    return "unavailable";
  }

  /*
   * 现存值从**域镜像**读（`sessions` 表的同一行）。
   *
   * 用动态 import 而不是顶层 import：`maintenance.ts` 顶层 import 了
   * `./session`（它会 import `./domain-store`），而 `domain-store` 与 `message.ts`
   * 之间已有静态依赖 —— 顶层再拉一条 `message → domain-store` 的边会把这条链
   * 绕成环（`domainWrite` 在模块初始化期被求值时拿到 `undefined`）。
   */
  const { domainReadOne } = await import("./domain-store");
  const row = domainReadOne<{ message_count?: number }>("sessions", { id: sessionId }, (r) => ({
    message_count: Number(r.message_count ?? 0),
  }));
  if (row === undefined || row === null) {
    /*
     * 镜像里没有这个会话（`undefined` = 未接手；`null` = 行不存在）。
     * 这两种态**都不能**写：写一个"读不到来源"的值就是第二次漂移。
     */
    reportPersistFailure(
      "message.reconcileMessageCount",
      new Error("会话行在镜像里读不到"),
      `会话 ${sessionId} 的 message_count 未重算（${reason}）`,
    );
    return "unavailable";
  }
  if (Number(row.message_count) === total) return "consistent";

  const { updateSession } = await import("./session");
  updateSession(sessionId, { messageCount: total });
  console.log(
    `[MessageStorage] 会话计数重算：${sessionId} ${row.message_count} → ${total}（原因：${reason}）`,
  );
  return "reconciled";
}

// ========== P0: Message Feedback (like / dislike) ==========

export type FeedbackType = "like" | "dislike";

export interface FeedbackRecord {
  id: string;
  messageId: string;
  sessionId: string;
  feedback: FeedbackType;
  timestamp: number;
}

/**
 * 反馈的读路径（`like` / `dislike` / `null`）。
 *
 * ## 第 72 轮审计：**第二条写路径已删除**（连同那份内存缓存）
 *
 * 这里原来有一对东西：`feedbackCache`（写穿缓存）与 `saveFeedback`（走引擎的 `feedback.set`
 * 五列命令）。审计确认的事实：
 *
 * 1. `saveFeedback` 的**生产调用者为 0**（只有测试与注释提到它）——
 *    它是一条"镜像看不见的写"：写进引擎、而读路径读的是域镜像，于是
 *    **写进去了却读不到**（第 45 轮 P2-D9 就记下了这个残余）；
 * 2. 那份缓存本来是为了"同步接口 + 异步 IPC"，而现在域镜像的读**本身就是同步的**
 *    （`domainReadOne` 直接读内存镜像），域写也**先改镜像再写穿** ——
 *    所以缓存带来的"刚写完读不到"问题早就不存在了，它唯一的作用变成了
 *    "把旧值钉住"（P2-D9 的现场：取消点赞之后界面仍显示已赞）。
 *
 * 于是按本仓库的通行做法**删掉重复实现**，只留一条写路径
 * （`core/llm/feedback.ts` 的 `putMessageFeedback` / `deleteMessageFeedback`，走域写）
 * 和一条读路径（下面这个函数，直接读镜像）。"镜像里没有的那份写"从根上没有了。
 *
 * ## 第 11 段（P5）：修掉一个**真机可见的抛错**
 *
 * 原实现只有两条来源：本进程写过的缓存、以及旧库（缓存已在上面那段审计里删除，
 * 现在读路径只有"域镜像"这一个来源）。rust 引擎下旧库刻意不加载，
 * 而 `const db = getDatabase()` 在 `try` **外面** —— 于是"给历史消息点开反馈按钮"
 * 会直接抛 `Database not initialized`（调用点：`store.ts` 的 `loadFeedback`、
 * `FeedbackButtons.tsx` 的 effect）。
 *
 * 现在补上中间那一层：`message_feedback` 是一张小表（只有被点过反馈的消息才有行），
 * 正好符合**通用域镜像**的适用边界，所以直接走 `domainReadOne`：
 * - 端口接手（镜像已加载）→ 命中返回、未命中 null；
 * - 端口在但镜像未就绪（B 态）→ 返回 null（**不碰旧库**），界面显示"未评价"；
 * - A 态（端口未注册）→ 维持原来的旧库读取，一个字节不变。
 *   （第 19 轮：A 态原来还有"wasm 回滚"这第二种形态，已随旧引擎删除。）
 */
export function loadFeedback(messageId: string): FeedbackType | null {
  // 没有可用存储时直接返回"未评价"（不再每次去撞不存在的端口、也不再刷屏）
  if (storageUnavailable()) return null;

  const rust = domainReadOne<{ feedback: string }>(
    FEEDBACK_TABLE,
    { message_id: messageId },
    (row) => ({ feedback: String(row.feedback ?? "") }),
  );
  if (rust !== undefined) {
    const value = rust?.feedback;
    return value === "like" || value === "dislike" ? value : null;
  }
  return null;
}

// ========== P0: Delete Messages After (for inline edit & resend) ==========

/**
 * Delete a message and ALL messages that come after it in the same session.
 * This is used by the inline-edit-and-resend feature: the user edits a message,
 * and everything from that point onwards is deleted so the conversation can
 * be re-run from the edited message.
 *
 * @returns the number of messages deleted (including the target message itself if includeSelf=true)
 */
export function deleteMessagesAfter(
  sessionId: string,
  messageId: string,
  options?: { includeSelf?: boolean }
): number {
  const includeSelf = options?.includeSelf ?? false;

  /**
   * B 态（端口在）：候选 id 在**会话镜像**上算（同一份数据、同一套 timestamp 语义），
   * 删除走端口。旧实现第一行 `getDatabase()` 在 rust 引擎下直接抛 ——
   * 而调用点（`App.tsx` 的"编辑并重发"）只 `console.error`，于是：
   * **被删掉的旧回复墓碑没写** → 下一次从权威日志合并时整批复活（用户现场形态）。
   *
   * 镜像未就绪时**等它就绪再做**（一次性回调）：宁可晚几百毫秒删、也不能退回旧库
   * （B 态写旧库 = 本进程内读写分裂），更不能"删了就报成功"。
   */
  const port = rustMessagePort();
  if (port?.messages) {
    /** @returns 删除条数；null = 镜像未就绪（登记"就绪后重做"） */
    const runWhenReady = (): number | null => {
      if (!port.messages!.isLoaded(sessionId) || port.messages!.isTruncated(sessionId)) return null;
      const rows = port.messages!.list(sessionId);
      const target = rows.find((r) => r.id === messageId);
      if (!target) return 0;
      const targetTs = Number(target.timestamp);
      const ids = rows
        .filter((r) => (includeSelf ? Number(r.timestamp) >= targetTs : Number(r.timestamp) > targetTs))
        .map((r) => r.id);
      if (ids.length === 0) return 0;
      /**
       * **硬删除 + `confirm_bulk: true`**：`ids` = "从被编辑的那条起（含/不含自己）之后的全部消息"，
       * 同样已经在镜像上**枚举出确切目标**（调用方是 `App.tsx` 的"编辑并重发"）。
       *
       * 这里的规模完全可能超闸门（编辑第一轮 = 删掉整段会话的后续），而且每一条都会级联
       * 带走 `tool_calls` / `message_feedback` —— 不声明的话整条命令回滚，用户看到的形态是
       * "编辑重发之后旧回复还在"（比删错更难查）。
       */
      /*
       * P2-4：这条是**硬删除 + 可能很大**（"编辑并重发"会删掉该点之后的整段会话），
       * 是 `count_clamped` 的第二个来源。走统一入口后夹断可见、并当场重算。
       */
      deleteMessageIndexRows(
        port,
        ids,
        "hard",
        [sessionId],
        "message.deleteMessagesAfter",
        "编辑重发时后续消息未从查询索引删除",
      );
      port.applyMessageDelete?.(sessionId, ids);
      removeFtsViaPort(sessionId, ids);
      appendTombstonesFor(sessionId, ids);
      dropFromLogMirror(sessionId, ids);
      return ids.length;
    };
    const done = runWhenReady();
    if (done !== null) return done;
    port.messages.ensureLoaded(sessionId, () => {
      const later = runWhenReady();
      if (later !== null && later > 0) {
        console.log(`[MessageStorage] 会话 ${sessionId} 镜像就绪后补做"删除后续消息"：${later} 条`);
      }
    });
    return 0;
  }

  reportWriteNotAccepted("message.deleteMessagesAfter", "后续消息未删除");
  return 0;
}

/**
 * 更新用户消息正文（内联编辑用）。
 *
 * ## 为什么不再直接写旧库（P5 第 11 段，真机缺陷修正）
 *
 * 原实现只有旧库一条路径（`getDatabase()` + `UPDATE messages SET content`）。
 * rust 引擎下旧库**刻意不加载** → `getDatabase()` 抛 `Database not initialized`，
 * 而调用点（`App.tsx` 的"编辑并重发"）把它包在 `try/catch` 里只 `console.error` ——
 * 于是形成了一个**静默的数据丢失**：
 *
 * - store（界面）改了内容 → 用户以为编辑成功；
 * - **权威日志（JSONL）与索引都没有这次编辑** → 重启后内容回退到编辑前；
 * - 同一路径上的 `deleteMessagesAfter` 也一起抛 → **墓碑没写** → 被删掉的旧回复
 *   下次从日志合并时**整批复活**。
 *
 * 现在统一走 `updateMessage`：它本身就是"先写权威日志、再写索引（端口优先）"，
 * 并且索引写失败会如实上报（`messages.update` 影响 0 行会被 Rust 侧拒收）。
 */
export function updateMessageContent(messageId: string, content: string): void {
  updateMessage(messageId, { content });
}

// ========== Agentic Loop Helper Functions ==========
//
// 第 11 段（P5）：`appendMessageContent` / `setMessageContent` / `setMessageReasoning` /
// `setMessageStatus` 的**旧库唯一实现**已删除 —— 它们与 `appendToMessage` /
// `updateMessageContent` 完全同义，现在统一在文件上方（定义在 `updateMessage` 之后）
// 以别名形式给出，实现只有一份。保留别名是为了不动调用点（外部有按名字引用的地方）。

// ========== Convert Message to LLM API format ==========

function stripSystemReminders(content: string): string {
  // Remove <system-reminder>...</system-reminder> tags injected by MiMoCode CLI
  return content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string }
  | { type: "audio"; mediaType: string; data: string };

export interface LLMMessage {
  id: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentBlock[];
  toolCallId?: string;
  name?: string;
  /**
   * DeepSeek thinking mode: reasoning_content must be round-tripped back to the
   * API on historical assistant messages (HTTP 400 otherwise). Stored in DB
   * `messages.reasoning`; passed to provider.toAPIMessage as `reasoning_content`.
   */
  reasoning?: string;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
}

export function messagesToLLMMessages(messages: Message[]): LLMMessage[] {
  const result: LLMMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      /**
       * 运行中追加（mid-turn guidance）：落库正文是**用户原文**（界面直接显示），
       * 给模型看的那份（带 "Runtime guidance from the user" 框架）存在
       * `metadata.guidanceModelContent`。这里只换"给模型的那一份"，不改历史。
       * metadata 缺失时（索引投影不带它）就按原文发 —— 仍然是一条 user 指令，
       * 语义不会错，只是少了那层"不要当成普通聊天消息回应"的提示。
       * 判据 `GUIDE-VIS-2`（模型看到模板 + 原文只出现一次）。
       */
      const guidanceModelContent =
        msg.metadata?.midTurnGuidance === true && typeof msg.metadata?.guidanceModelContent === "string"
          ? msg.metadata.guidanceModelContent
          : null;
      const cleanContent = stripSystemReminders(guidanceModelContent ?? (msg.content || "(empty)"));
      if (!cleanContent) continue;

      /**
       * 多模态附件：正文可能在**外置文件**里（`file:<路径>`），或者被索引投影抹掉了
       * （`attachmentsFromMirror` 只投影元数据列）。
       *
       * 旧写法直接读 `a.content`，于是：
       * ① 外置的情况下把 `file:C:\…` 当成 base64 塞进 `data:` URL —— 发出去的是**坏图**；
       * ② 投影抹掉正文时这一条根本不算 media attachment ⇒ 图片**根本不到模型**
       *    （用户真机报的"追加的图片模型没看到"，与这一条形态一致）。
       * 现在统一按 id 取回正文（`getAttachmentContent` 同步读缓存/外置文件）。
       */
      const resolveMediaContent = (att: any): string => {
        const raw = typeof att?.content === "string" ? att.content : "";
        if (raw && !raw.startsWith("file:")) return raw;
        try {
          return getAttachmentContent(att.id) ?? "";
        } catch {
          return "";
        }
      };
      const mediaAttachments = (msg.attachments || [])
        .filter((a) => a.type === "image" || a.type === "audio")
        .map((a) => ({ ...a, content: resolveMediaContent(a) }))
        .filter((a) => a.content);
      if (mediaAttachments.length > 0) {
        const blocks: ContentBlock[] = [
          { type: "text", text: cleanContent },
        ];
        for (const att of mediaAttachments) {
          let base64Data = att.content || "";
          const dataUrlMatch = base64Data.match(/^data:([^;]+);base64,(.+)$/);
          const mediaType = dataUrlMatch ? dataUrlMatch[1] : (att.mimeType || (att.type === "audio" ? "audio/mpeg" : "image/png"));
          const rawData = dataUrlMatch ? dataUrlMatch[2] : base64Data;
          blocks.push({
            type: att.type === "audio" ? "audio" : "image",
            mediaType,
            data: rawData,
          });
        }
        result.push({
          id: msg.id,
          role: "user",
          content: blocks,
        });
      } else {
        result.push({
          id: msg.id,
          role: "user",
          content: cleanContent,
        });
      }
    } else if (msg.role === "assistant") {
      const toolCalls = msg.toolCalls || [];
      const completedTools = toolCalls.filter((t) => t.status === "done" || t.status === "error");

      // Build content: text only (reasoning_content is a separate field for DeepSeek)
      let content = stripSystemReminders(msg.content || "");

      // Include the assistant message if it has text content OR any completed tool calls.
      // Previously this was all-or-nothing: if ANY tool call was still "running",
      // ALL tool calls and results were excluded. This caused the LLM to lose
      // visibility of previous tool results (e.g., wait_for_subagent results),
      // leading to infinite loops where the LLM repeatedly called the same tool.
      //
      // Now: only include COMPLETED tool calls and their results. Running/pending
      // tool calls are simply omitted — they'll be included in the next iteration
      // once they complete.
      if (content || completedTools.length > 0) {
        const assistantMsg: LLMMessage = {
          id: msg.id,
          role: "assistant",
          content,
        };
        // DeepSeek thinking mode REQUIRES round-tripping reasoning_content:
        // DeepSeek V4 (thinking mode) rejects requests where a previous
        // assistant message's reasoning_content is omitted — HTTP 400
        // "The `reasoning_content` in the thinking mode must be passed back
        // to the API." (multi-turn tool-call conversations trigger this).
        // DB `messages.reasoning` was previously stripped here (fear of the
        // LLM treating old reasoning as instructions), but the API now
        // enforces it. Reasoning is still displayed in UI; it is also passed
        // back verbatim as `reasoning_content` for API compatibility.
        if (msg.reasoning) {
          assistantMsg.reasoning = msg.reasoning;
        }
        if (completedTools.length > 0) {
          assistantMsg.tool_calls = completedTools.map((tc) => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.tool,
              arguments: JSON.stringify(tc.args || {}),
            },
          }));
        }
        result.push(assistantMsg);
      }

      // Add tool results for completed tools only
      for (const tc of completedTools) {
        const cleanResult = stripSystemReminders(tc.result || "(no output)");
        result.push({
          id: `${msg.id}-tool-${tc.id}`,
          role: "tool",
          content: cleanResult,
          toolCallId: tc.id,
        });
      }
    }
    // Skip system messages (they're handled separately)
  }

  // Remove orphan tool messages
  const cleaned: LLMMessage[] = [];
  let lastAssistantWithToolCalls = false;
  for (const msg of result) {
    if (msg.role === "assistant") {
      lastAssistantWithToolCalls = !!(msg as any).tool_calls;
      cleaned.push(msg);
    } else if (msg.role === "tool") {
      if (lastAssistantWithToolCalls) {
        cleaned.push(msg);
      }
    } else {
      lastAssistantWithToolCalls = false;
      cleaned.push(msg);
    }
  }

  return cleaned;
}
