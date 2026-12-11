/**
 * 会话的持久追加日志（JSONL）—— 对齐 DSH 的 `dsh-session-persistence-jsonl`（第 78 波）
 *
 * 为什么这是"治本"的最后一块：
 *   Codem 的本地 SQLite 是**整库常驻内存**、且 sql.js 只能**整库导出**。只要会话历史住在库里，
 *   库就会随对话无限增长 → 每次保存的导出/编码峰值随之增长 → 渲染进程 out of memory
 *   （用户报的那屏 `out of memory` 刷屏）。前几波把这条路上的风险压到最低（削峰、节流、原子写、
 *   WASM 引擎、溢出、事件快照压缩），但**"整库导出"这个动作本身还在**。
 *
 * DSH 的做法是：会话的权威存储是 **append-only JSONL**（增量追加，没有整库导出），
 * SQLite 只是**可重建的查询索引**。本模块把前半截搬过来：
 *   - 每条消息追加一行 JSON（`<appData>/sessions/<sessionId>.jsonl`），**追加即持久**，
 *     不需要导出任何"整库"；
 *   - 读取时按 id **后写者胜**（同一条消息被更新过就有多行，最后一行是当前状态）；
 *   - 损坏行只计数不致命（崩在写入中途最多丢最后一行，前面全部可读）。
 *
 * 有了它，SQLite 就可以被**有界裁剪**（见 `database.ts` 的 trimIndexedMessages）：
 * 只有当一条消息**确实已经在 JSONL 里**，才允许把它从索引里删掉 —— 这就是"索引可重建"的前提。
 */

import { appendFile, readTextWindow, listDirectory, writeFile, deleteFile, renameFile } from "../file-api";
import { reportPersistFailure } from "./persist-failure";
import { formatBytes } from "../utils/bytes";
import type { Message } from "../../store";

/**
 * 单行格式版本：将来改字段时按版本兼容读取。
 *
 * ## 读写必须**共用这一个定义**（第 103+ 轮：版本写了却从来没人读）
 *
 * 写侧（`appendSessionMessage` / `appendMessageTombstone` / `appendSessionTombstone`）一直写
 * `v: LINE_VERSION`，而**读侧一个字节都不看它** —— 于是"版本"这件事只写在纸上：
 * 一份**更新版本**写的日志（字段改名 / 语义变化）会被本版本当成普通行读进来，
 * 缺字段一律落到默认值（例如下面 serializer 里那句 `content: typeof … === "string" ? … : ""`
 * → **正文变空串**），再叠加"日志是权威、索引可重建"（读路径日志覆盖索引、
 * 重建方向按日志落库），一次静默降级就被**固化**成用户数据。
 *
 * 所以现在读侧显式校验版本（见 `assertReadableLogVersion`）：
 * - `v > LINE_VERSION` ⇒ **大声失败**（`E_SESSION_LOG_VERSION`），绝不吐一条空正文的消息；
 * - `v` 缺失 / 非数字 ⇒ 视为 **v0（最老的格式）**，照旧读 —— **不报错**，
 *   因为本机真的有这种日志（历史上写侧固定写 1，而更早的写入器根本没有 `v`；
 *   测试夹具里也大量存在无 `v` 的行）。这一轮**不做迁移链**。
 */
const LINE_VERSION = 1;

/**
 * 「日志行版本高于本进程能读的版本」的**稳定机器可读错误码**。
 *
 * 为什么必须是稳定代码而不是自然语言：调用方（`hydrateSessionLog` → `sessionLogReadState`
 * 的三态、维护汇总、诊断）要能**按代码**分辨"这份日志读不了是因为格式太新"
 * 还是"IPC / 权限 / 磁盘坏了" —— 前者是升级应用就能解决的事，后者是环境故障。
 * 文本判据会随任何一次文案微调静默失效（本仓库在 `isFileMissingError` 那里已经写过这条教训）。
 */
export const SESSION_LOG_VERSION_ERROR_CODE = "E_SESSION_LOG_VERSION";

/** 一份日志（或某一行）的格式版本高于本进程支持的版本 */
export class SessionLogVersionError extends Error {
  readonly code = SESSION_LOG_VERSION_ERROR_CODE;
  constructor(
    /** 日志行里实际写着的版本 */
    readonly foundVersion: number,
    /** 本进程能读的最高版本 */
    readonly supportedVersion: number = LINE_VERSION,
  ) {
    super(
      `${SESSION_LOG_VERSION_ERROR_CODE}: 会话日志行的格式版本 ${foundVersion} 高于本版本支持的 ` +
        `${supportedVersion}（这份日志由更新的版本写入）。` +
        `按纪律**不**把它读成「没有内容」：那样会把一次静默降级固化进权威副本。`,
    );
    this.name = "SessionLogVersionError";
  }
}

/** 这个错误是不是"日志格式版本太新"（调用方/诊断按它分辨故障类型） */
export function isSessionLogVersionError(e: unknown): e is SessionLogVersionError {
  return (
    e instanceof SessionLogVersionError ||
    (typeof e === "object" &&
      e !== null &&
      (e as { code?: unknown }).code === SESSION_LOG_VERSION_ERROR_CODE)
  );
}

/**
 * 一行记录的格式版本。**缺失或非数字 = v0（最老的格式）** —— 见 `LINE_VERSION` 上方的政策说明。
 */
function logRecordVersion(rec: { v?: unknown }): number {
  return typeof rec.v === "number" && Number.isFinite(rec.v) ? rec.v : 0;
}

/**
 * 版本校验：只有"比本进程新"才抛。
 *
 * 旧的（v0 / v1）照旧读：**不做迁移**，本轮只负责"不认识的新格式必须大声失败"。
 */
function assertReadableLogVersion(rec: { v?: unknown }): void {
  const found = logRecordVersion(rec);
  if (found > LINE_VERSION) throw new SessionLogVersionError(found);
}

/**
 * 读日志时的单次窗口字节数（8 MB，与 Rust 侧上限一致）。
 *
 * 600 MB 的日志 = 75 次 IPC，每次拿到的是**可回收**的临时字符串；
 * 相比"一次 600 MB"或"直接报错读不到"，这是唯一既安全又可行的形态。
 */
const LOG_READ_WINDOW_BYTES = 8 * 1024 * 1024;

export interface JsonlMessageRecord {
  v: number;
  id: string;
  sessionId: string;
  role: string;
  content: string;
  reasoning?: string;
  timestamp: number;
  model?: string;
  status?: string;
  /** 工具调用**必须一起持久化**：否则裁剪索引会把工具调用的真实内容丢掉 */
  toolCalls?: unknown;
  /** 生成文件等附加信息 */
  generatedFiles?: unknown;
  /**
   * 引用来源（RAG / 检索证据）。
   *
   * **B-3**：写侧（`message.ts` 的 `writeIndexViaRust`）一直在传 `retrieved_sources`，
   * 但这条**可重建**的路径上它整个缺席 —— 索引行被裁剪/索引崩了重建之后，
   * 消息上的"引用来源"就永久消失了（`MessageBubble` 靠 `message.retrievedSources` 渲染，
   * 于是用户看到引用块消失）。权威日志必须记它，否则"索引可从日志重建"这条不变量
   * 在这一个字段上不成立。
   */
  retrievedSources?: unknown;
  /**
   * ## 附件（第 103+ 轮：权威副本里原本**没有**它们）
   *
   * `Message.attachments` 是真实字段，而它过去**只存在于索引的 `attachments` 表**里
   * （`message.ts::writeAttachmentsViaPort` / `attachmentsFromMirror`），JSONL 一行都没有。
   * 于是"索引可从日志重建"这条不变量在附件上直接不成立 —— 而读路径是**日志覆盖索引**、
   * 写路径（`updateMessage`）又是"读一条现存快照 + 本次改动"再追加，镜像里没有附件时
   * 新写的那一行同样没有它们：**任何一次更新都可能把附件从权威副本里抹掉**。
   *
   * ## 形态：元数据 + 预览，**正文不进日志**（写侧过滤，见 `attachmentsForLog`）
   *
   * 正文可能几十 MB（惰性外置就是为它做的），而日志是 append-only、每次流式更新追加一整行：
   * 把正文写进去会让"会话日志能长到 600 MB"这个已知病症直接翻倍。正文的权威位置仍然是
   * `attachments.content`（内联或 `file:<路径>` 外置标记）+ 外置文件本身，
   * 读侧按 `id` 懒加载（`getAttachmentContent`）—— 与 `attachmentsFromMirror` 同一套约定。
   */
  attachments?: unknown;
  /**
   * ## 结构化元数据（`Message.metadata`）
   *
   * `session-log-bridge.ts::rebuildIndexFromSessionLogs` 早就在**读** `rec.metadata` 往索引里还原
   * （那条注释还写着"必须还原"），而写侧从来没写过它 —— 又一处"注释里的承诺做不到"
   * （与 `hidden` 在第 47 轮被修掉的形态完全一样）。`updateMessage` 走"现存快照 + 改动"时，
   * 索引给不出这个字段（`MessageRow` / 镜像行都没有这一列），所以**只有日志能承载它**。
   */
  metadata?: unknown;
  /**
   * ## 压缩状态（第 47 轮补，数据面审计 P1-1）
   *
   * `hidden` = "被上下文压缩隐藏"、`trimmed` = "被索引裁剪隐藏"（两者语义不同，
   * 见 `message.ts` 里 `trimmed` 列的长注释）。
   *
   * **为什么必须进权威日志**：这两列原来只存在于索引里。索引一旦重建
   * （裁剪 / 损坏恢复 → `open_with_recovery` 建空库 → 从日志重建），
   * 重建路径按 `?? 0` 落库 → **所有被压缩掉的消息原地复活**：
   * 用户列表凭空多出几百条旧消息，模型上下文跟着涨回去
   * （正是本项目打过的那场"压缩 840 条、token 一点没降"的仗）。
   *
   * 只写**非 0** 值（0 / 未定义都不写），读侧一律 `?? 0` —— 日志格式不变。
   */
  hidden?: number;
  trimmed?: number;
  /**
   * 墓碑标记（第 78 波自查发现的问题）：删除必须**追加一条墓碑**，否则
   * "日志是权威、索引可重建"会立刻变成"删过的消息下次读取又回来了"。
   */
  deleted?: boolean;
}

/**
 * v1 兼容的增量记录。
 *
 * `v` 故意保持 1：旧版本读取器看到没有 `id` 的行会按坏行跳过，
 * 仍能用 create/final 的 v1 全量快照恢复完整消息；新版本读到 `kind:"delta"`
 * 则把正文增量折叠回快照。这样 v2 写入可以先上线而不让旧版本整份日志读失败。
 *
 * `seq` 用于折叠排序/未来 projector cursor；同一会话单调。
 */
export interface SessionLogDeltaRecord {
  v: number;
  kind: "delta";
  seq: number;
  sessionId: string;
  messageId: string;
  field: "content" | "reasoning";
  text: string;
}

export function isSessionLogDeltaRecord(value: unknown): value is SessionLogDeltaRecord {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.kind === "delta" &&
    typeof rec.sessionId === "string" &&
    typeof rec.messageId === "string" &&
    (rec.field === "content" || rec.field === "reasoning") &&
    typeof rec.text === "string" &&
    typeof rec.seq === "number" &&
    Number.isFinite(rec.seq)
  );
}

/**
 * `hidden` / `trimmed` 的**唯一判定入口**（第 184 波存储审计 S2）。
 *
 * ## 为什么必须收成一份
 *
 * 这两个标记是**数字**（`session-jsonl.ts` 的 serializer 写的是 `Number(...)`，
 * 索引里也是 `INTEGER`）。而 `listMessagesMerged` 的那道"日志行被隐藏"防线原来写的是
 * `(rec as any).hidden === true` —— 拿**布尔**比**数字**，**恒不成立**：那不是"两处口径
 * 不同"，而是同一个字段的多种读法里错了一种，于是那道防御纵深**从来没有生效过**。
 * 后果：镜像未加载（S2 只驻留几个会话 / 被字节预算逐出 / 加载失败）时，
 * `listMessages(sid)` 会把**已被压缩隐藏**的消息从日志镜像整批合回来 ——
 * 正是「压缩 840 条、token 一点没降」的形态（fork / 父会话路径还会把复活**固化**进新日志）。
 *
 * 所以写侧、读侧、重建侧、合并防线**四处共用这两份判定**：任何一处再手写一遍
 * `hidden === true` / `Number(rec.hidden)`，就是第四次分叉的开始。
 *
 * 语义与改前逐条相同（`Number(x ?? 0)` 的真假值）：`undefined` / `null` / `NaN` / `0` → `0`，
 * 其余（含负数，若将来有别的标记语义）原样返回。
 */
function numericFlag(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n !== 0 ? n : 0;
}

/** 这一行**被上下文压缩隐藏**了吗（数字口径；`hidden: 1` 就是隐藏） */
export function hiddenFlagOf(record: { hidden?: unknown } | null | undefined): number {
  return numericFlag((record as { hidden?: unknown } | null | undefined)?.hidden);
}

/** 这一行**被索引裁剪隐藏**了吗（数字口径；`hidden=1 && trimmed=1` = 裁剪而不是压缩） */
export function trimmedFlagOf(record: { trimmed?: unknown } | null | undefined): number {
  return numericFlag((record as { trimmed?: unknown } | null | undefined)?.trimmed);
}

/** 便捷判据：这一行被隐藏（压缩）—— 合并防线按它排除日志行 */
export function isRecordHidden(record: { hidden?: unknown } | null | undefined): boolean {
  return hiddenFlagOf(record) !== 0;
}

/**
 * 这一行是**被上下文压缩隐藏**（隐藏**且不是**索引裁剪）。
 *
 * `hidden` 被两条语义相反的路径共用（见 `message.ts::hiddenMessageIds` 的表格）：
 * - 压缩：`hidden=1, trimmed=0` ⇒ 读路径要**排除**（否则"压缩 840 条、token 一点没降"）；
 * - 索引裁剪：`hidden=1, trimmed=1` ⇒ 读路径要**保留**（"被裁的历史仍读得到"是裁剪的前提）。
 *
 * 所以"合并防线要不要丢掉这一行"的判据**必须**带上 `trimmed` —— 只按 `hidden` 判会让
 * 被裁剪的历史整批消失（`session-jsonl-index.test.ts` 的 SLOG-6/SLOG-8 实测：
 * 不区分时 12 条会变成 3 条）。这条判据与镜像侧 `hiddenIds()` 的口径**逐字一致**。
 */
export function isCompressedHidden(record: { hidden?: unknown; trimmed?: unknown } | null | undefined): boolean {
  return isRecordHidden(record) && trimmedFlagOf(record) === 0;
}

/**
 * 批量裁剪（`messages.trim_session`）之后的**镜像窗口同步计划**。
 *
 * 为什么需要它：单语句裁剪只回计数、**不回 id**（500k 个 id 跨 IPC 约 20 MB，正是它快的原因）。
 * 而驻留的 JSONL 镜像窗口（≤500 条，`cachedLogMessages`）不会因为库里的 `trimmed` 列而更新 ——
 * 于是进程内默认列表/分页兜底仍把已被裁的行当成可见行（`trimmed=0`），要等下一次全量加载。
 *
 * 判定只依赖**镜像自己**与 keep（引擎语义：保留最新 keep 条可见行）：
 * - 镜像窗口是日志尾部（`hydrateSessionLog` 的契约）。窗口长度 ≥ keep 时，窗口内最新的
 *   keep 条必然就是全局最新 keep 条（窗口包含全局最新段）⇒ 更早的那些必然被裁；
 * - 窗口长度 < keep ⇒ 驻留的每一条都落在保留窗口内 ⇒ 一条都不标；
 * - `keep === 0` ⇒ 全部可标。
 *
 * 只返回**镜像里已经存在的 id**，绝不凭计数编造 id；同 timestamp 的行按镜像原有顺序稳定排序，
 * 不做跨来源的 id 猜测。`totalCount < records.length` 是自相矛盾的覆盖事实 ⇒ 调用方丢弃缓存，
 * 让下一次读取以引擎/索引为权威重建（`drop`）。
 */
export function planBulkTrimMirrorMarks(
  records: ReadonlyArray<{ id?: unknown; timestamp?: unknown }>,
  keep: number,
  coverage: { partial: boolean; totalCount: number },
): { markIds: string[]; drop: boolean } {
  if (coverage.totalCount < records.length) return { markIds: [], drop: true };
  if (!Number.isFinite(keep) || keep < 0) return { markIds: [], drop: true };
  const ordered: Array<{ id: string; timestamp: number }> = [];
  for (const rec of records) {
    const id = typeof rec?.id === "string" ? rec.id : "";
    // 没有 id 的行无法对应到库里的行：跳过，不猜
    if (id.length === 0) continue;
    const ts = Number(rec.timestamp);
    ordered.push({ id, timestamp: Number.isFinite(ts) ? ts : Number.NEGATIVE_INFINITY });
  }
  if (ordered.length === 0) return { markIds: [], drop: false };
  const k = Math.floor(keep);
  if (k >= ordered.length) return { markIds: [], drop: false };
  // 稳定排序（V8/ES2019 起 sort 稳定）：同 timestamp 保持镜像原有顺序
  ordered.sort((a, b) => a.timestamp - b.timestamp);
  const cut = ordered.length - k;
  return { markIds: ordered.slice(0, cut).map((entry) => entry.id), drop: false };
}

let cachedDir: string | null = null;

async function sessionsDir(): Promise<string> {
  if (cachedDir) return cachedDir;
  /**
   * ## 第 62 轮：目录来源改成"**引擎实际使用的库所在目录**"
   *
   * 这里是**权威副本**的落点（`<base>/sessions/<sid>.jsonl`），而它支撑的是 SQLite 里的
   * 消息索引 —— 两者**必须属于同一份数据集**，否则"从日志重建索引"会在另一份数据上跑。
   * 在此之前这个 base 只认 `getAppDataDir()`，而库路径由引擎解析（支持 `CODEM_DB_PATH`
   * 与兜底目录）⇒ 库被指到别处时，日志与索引就分家了（便携模式把库拷走、日志留在本机；
   * 隔离钻取会读写用户的真日志）。现在统一问 `resolveDataRoot()`。
   */
  const { resolveDataRoot } = await import("./data-root");
  const info = await resolveDataRoot();
  const base = info.root;
  const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\";
  cachedDir = `${base}sessions${sep}`;
  return cachedDir;
}

/** 会话日志文件路径 */
export async function sessionLogPath(sessionId: string): Promise<string> {
  const dir = await sessionsDir();
  const sep = dir.includes("/") && !dir.includes("\\") ? "/" : "\\";
  const safe = (sessionId || "global").replace(/[^\w.-]+/g, "_");
  return `${dir}${safe}.jsonl`;
}

/** 测试用：清掉目录缓存 */
export function __resetJsonlCache(): void {
  cachedDir = null;
}

/**
 * 追加写是 fire-and-forget（写日志失败不能打断对话），但**耐久性检查必须看到最新日志**：
 * 否则裁剪索引时可能读到旧内容，导致"该裁的没裁"（无害）或时序上的误判。
 * `flushSessionLogWrites()` 用在需要确定性的地方（裁剪索引前、退出前）。
 *
 * ## ⚠️ 第 68 轮：从"一个全局集合"改成**按会话**（真机取证的一个真缺陷）
 *
 * 原来只有一个全局 `Set<Promise>`，而日志压缩的"读到内容后还有没有别的写在途"
 * （`othersPending`）判的就是这个集合 —— 于是**别的会话**（或自动保存）只要有一次追加在途，
 * 本次压缩就放弃。真机实测（本机 1.16.117 冷启动，8 个会话日志）：
 * ```text
 * [SessionJSONL] 会话 <每个会话> 日志压缩推迟：读到内容后仍有别的追加在途（宁可不压，也不丢消息）
 * [Maintenance] 维护完成：… 日志压缩 0 个会话 …
 * ```
 * **每一次维护、每一个会话**都在推迟 ⇒ 压缩事实上从未执行过。
 * 而压缩是权威日志**唯一**的体积控制手段 —— 这就是"会话日志能长到 600 MB"的上游原因。
 *
 * 现在按会话分桶：压缩只关心**自己这个会话**有没有在途追加（那才是会与 rename 打架的那一类），
 * `flushSessionLogWrites()` 的语义不变（等齐**所有**在途写，裁剪索引前用它）。
 */
const pendingAppendsBySession = new Map<string, Set<Promise<void>>>();

function trackPendingAppend(sessionId: string, task: Promise<void>): void {
  let set = pendingAppendsBySession.get(sessionId);
  if (!set) {
    set = new Set();
    pendingAppendsBySession.set(sessionId, set);
  }
  set.add(task);
  void task.finally(() => {
    set!.delete(task);
    if (set!.size === 0) pendingAppendsBySession.delete(sessionId);
  });
}

/** 某会话在途的追加写条数（诊断用：压缩推迟时要能说清"还有几个"） */
export function pendingAppendCount(sessionId?: string): number {
  if (sessionId !== undefined) return pendingAppendsBySession.get(sessionId)?.size ?? 0;
  let n = 0;
  for (const set of pendingAppendsBySession.values()) n += set.size;
  return n;
}

type SessionLogDrainHook = (sessionId?: string) => void;
const sessionLogDrainHooks: SessionLogDrainHook[] = [];

/** 供消息写入缓冲注册：flushSessionLogWrites 前先把待写内容交给 updateMessage。 */
export function registerSessionLogDrainHook(hook: SessionLogDrainHook): void {
  if (!sessionLogDrainHooks.includes(hook)) sessionLogDrainHooks.push(hook);
}

/**
 * 等待在途追加写落盘。
 *
 * @param sessionId 只等这个会话；省略 = 等所有会话（退出/维护用）。
 *
 * 先跑 drain hooks：流式消息 buffer 是上层缓存，不先交给 updateMessage 的话，
 * 这里只会等旧的 append，最后 300ms 的正文会漏掉。
 */
export async function flushSessionLogWrites(sessionId?: string): Promise<void> {
  for (const hook of sessionLogDrainHooks) {
    try {
      hook(sessionId);
    } catch (e) {
      console.warn("[SessionJSONL] 日志 drain hook 失败（继续等已入队的 append）:", e);
    }
  }
  const sets = sessionId === undefined
    ? [...pendingAppendsBySession.values()]
    : [pendingAppendsBySession.get(sessionId)].filter((s): s is Set<Promise<void>> => !!s);
  const all = sets.flatMap((s) => [...s]);
  if (all.length === 0) return;
  await Promise.allSettled(all);
}

/**
 * 附件进权威日志的形态：**元数据 + 预览，正文（`content`）不进**。
 *
 * ## 为什么正文不进（这是刻意的，不是漏了）
 *
 * - 日志是 **append-only**：同一条消息每被更新一次就多一整行（流式回复每个 flush 一次）。
 *   把附件正文（外置阈值之上可达几十 MB）复制进每一行，会让"单个会话日志 600 MB"
 *   这个**已经真实发生过**的病症再翻一倍，而日志体积的唯一控制手段（压缩）只删"被取代的旧行"。
 * - 正文的权威位置本来就不是这里：`attachments.content` 存内联正文或 `file:<路径>` 外置标记，
 *   正文本体在 `<appData>/attachments/…`（见 `attachment-files.ts`）。
 *   读侧按**附件 id** 懒加载（`getAttachmentContent`）—— 与 `attachmentsFromMirror`
 *   "只投影元数据列"是同一条约定，所以从日志读回来的消息**照样**能取到正文。
 *
 * 字段用**通用拷贝**（而不是列白名单）是刻意的：`MessageAttachment` 会长出新字段
 * （`sandboxPath` / `mimeType` / `preview`… 每一个都是后加的），列白名单就是"新字段静默丢失"
 * 的温床 —— 而这里要修的正是"字段在权威副本里丢失"。
 */
function attachmentsForLog(message: Message): Array<Record<string, unknown>> | undefined {
  const atts = message.attachments;
  if (!atts || atts.length === 0) return undefined;
  const out: Array<Record<string, unknown>> = [];
  for (const att of atts) {
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(att as unknown as Record<string, unknown>)) {
      /**
       * 正文不进日志（`content` 整列跳过）。外置附件的**指针**（`file:<路径>`）在写入这一刻
       * 还不存在 —— 外置是异步队列做的（`queueAttachmentExternalization`），
       * 日志行写下时附件还是内联形态。所以"重建后怎么找回正文"不靠日志，而是靠
       * `attachment-files.findExternalFileByAttachmentId`（按附件 id 扫附件目录），
       * 见 `getAttachmentContent` 的第三条路径。
       */
      if (k === "content") continue;
      if (v === undefined) continue;
      row[k] = v;
    }
    out.push(row);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 一条消息 → 一行日志记录（**写侧唯一序列化入口**）。
 *
 * 抽出来是为了让「逐条追加」与「回填批量追加」共用同一份字段白名单：
 * 两个写入器各写一份字面量，就是"某天修好了单条路径、批量路径仍然丢字段"的开始
 * （这个文件里 `hidden` / `retrievedSources` / `metadata` 都因为分叉丢过一次）。
 */
function logRecordForMessage(sessionId: string, message: Message): JsonlMessageRecord {
  /** 附件进日志的形态（正文过滤掉，见 `attachmentsForLog`）：**算一次**，别在字面量里调两遍 */
  const logAttachments = attachmentsForLog(message);
  return {
    v: LINE_VERSION,
    id: message.id,
    sessionId,
    role: message.role,
    content: typeof message.content === "string" ? message.content : "",
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    timestamp: message.timestamp ?? Date.now(),
    ...(message.model ? { model: message.model } : {}),
    ...(message.status ? { status: message.status } : {}),
    ...((message as any).toolCalls ? { toolCalls: (message as any).toolCalls } : {}),
    ...((message as any).generatedFiles ? { generatedFiles: (message as any).generatedFiles } : {}),
    /**
     * B-3：引用来源必须进权威日志。
     *
     * 之前这里没有它 —— 于是"索引可从日志重建"在这一个字段上不成立：
     * 索引裁剪 / 索引损坏重建之后，消息的 `retrievedSources` 永久消失
     * （`MessageBubble` 的引用块跟着消失，用户看到的是"引用来源没了"）。
     */
    ...((message as any).retrievedSources ? { retrievedSources: (message as any).retrievedSources } : {}),
    /**
     * ## 第 47 轮补（数据面审计 P1-1）：**压缩状态必须进权威日志**
     *
     * 缺陷形态：`hidden` / `trimmed` 只存在于索引里，日志没有它们。
     * 于是"索引可从日志重建"这条不变量在这两列上**不成立** —— 重建之后
     * （裁剪后的 `hidden=1` 变成 `?? 0` = 可见）**所有被压缩掉的消息原地复活**：
     * 用户列表里凭空多出几百条旧消息，模型上下文跟着涨回去
     * （正是本项目打过的那场"压缩 840 条、token 一点没降"的仗）。
     *
     * 触发路径是真实的、而且和损坏恢复是同一条：
     * 库文件损坏 → `open_with_recovery` 建**空库** → 写"索引需要重建"标记 →
     * 维护从日志重建 → 每一行都是新 INSERT（`hidden` 取不到"库里的原值"，
     * 因为库里根本没有那一行）→ 全部按 `hidden = 0` 落库。
     *
     * 所以这两列必须由**权威副本**承载。只写非 0 值（`hidden=0` / `trimmed` 不写）
     * 是为了让日志体积与既有格式尽量不变 —— 读侧一律 `?? 0`，语义等价。
     *
     * ⚠️ 第 184 波存储审计 S2：写侧 / 读侧（`logMirrorMessage`）/ 重建侧
     * （`session-log-bridge.ts`）/ 合并防线（`listMessagesMerged`）**共用**
     * `hiddenFlagOf` / `trimmedFlagOf` / `isRecordHidden` —— 这四处曾经各写一份，
     * 其中一份把数字与布尔比（恒不成立），那道防线因此**从未生效**。
     */
    ...(hiddenFlagOf(message as { hidden?: unknown }) ? { hidden: hiddenFlagOf(message as { hidden?: unknown }) } : {}),
    ...(trimmedFlagOf(message as { trimmed?: unknown }) ? { trimmed: trimmedFlagOf(message as { trimmed?: unknown }) } : {}),
    /**
     * ## 附件与 metadata 也必须进权威日志（第 103+ 轮）
     *
     * 理由与 `hidden` / `retrievedSources` 同一句话：**日志是权威、索引可重建** ——
     * 一个字段只要不在日志里，"重建之后它还在不在"就取决于索引有没有被裁/重建过，
     * 而那正是这条架构要防的事。
     *
     * 另外这两条还有一条**写路径**上的必要性：`updateMessage` 是"取现存快照 + 本次改动"
     * 再追加一行（后写者胜）。快照里没有的字段，新写的那一行就没有 ——
     * 于是"更新一次正文"这件事会顺带把这些字段从权威副本里抹掉。
     * 写侧与读侧（`logMirrorMessage`）必须**共用同一份字段定义**，这个缺陷才不会从另一头回来。
     */
    ...((message as any).metadata ? { metadata: (message as any).metadata } : {}),
    ...(logAttachments ? { attachments: logAttachments } : {}),
  };
}

/**
 * 把"这批消息**已经成功写进权威日志**"记成库里的耐久事实（`messages.mark_log_durable`）。
 *
 * ## 为什么必须在这里（写成功之后）标记
 *
 * 索引裁剪只允许删"日志里已经有"的消息。旧实现让渲染侧在裁之前扫整份日志、
 * 建一个全量 id Set —— 那是 O(会话大小) 的驻留。现在耐久性变成**写路径的副产品**：
 * 每次 `appendFile` 成功之后逐批写标记，裁剪的候选 SQL 直接 `EXISTS` 这张标记表。
 *
 * ## 失败语义（保守）
 *
 * - 标记失败**不抛**：日志已经写成功（那是更高的权威），让标记失败把追加打断是本末倒置；
 * - 只上报失败并**保持未标记** —— 未标记 = 耐久未知 ⇒ 裁剪**推迟**（绝不误删）。
 *   下一次追加/回填还会再标（标记是 INSERT OR IGNORE，幂等）。
 *
 * 动态 import 端口模块是刻意的：`session-jsonl` 被 `message.ts` 静态依赖，
 * 反过来静态 import 会形成环；这里只在真正需要时取一次（模块已缓存，代价是一次微任务）。
 */
async function markSessionLogDurable(sessionId: string, ids: readonly string[]): Promise<void> {
  const unique = [
    ...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ];
  if (unique.length === 0) return;
  try {
    const { getStoragePort } = await import("./port");
    const port = getStoragePort();
    const command = (port?.data as unknown as {
      command?: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>;
    })?.command;
    // 旧端口没有结构化命令：不标记（裁剪会推迟，这是保守且可自愈的形态）
    if (typeof command !== "function") return;
    // 引擎单次上限 500（与候选页一致）；回填页已 ≤500，这里分块只为契约兜底
    for (let i = 0; i < unique.length; i += 500) {
      await command.call(port.data, "messages.mark_log_durable", {
        session_id: sessionId,
        ids: unique.slice(i, i + 500),
      });
    }
  } catch (e) {
    reportPersistFailure(
      "sessionLog.markDurable",
      e,
      `会话 ${sessionId} 的 ${unique.length} 条消息**耐久标记没有写进索引**：日志已经写好了，` +
        `但这些消息本轮不会被索引裁剪（耐久未知 ⇒ 推迟；下次追加/回填会重新标记）。`,
    );
  }
}

/**
 * 追加一条消息（**追加即持久**，不做任何整库导出）。
 *
 * 失败只记日志、不抛：调用方（消息写入路径）已经有 SQLite 索引兜底，
 * 让"日志写不进去"把整个对话打断是本末倒置。
 */
export function appendSessionMessage(sessionId: string, message: Message): Promise<void> {
  const task = (async () => {
    try {
      /**
       * ## 第 47 轮补：追加前先等在途的**日志改写**（压缩）落定
       *
       * `compactSessionLog` 现在是"读 → 写 .tmp → rename 覆盖"，它运行期间到达的追加
       * 若直接写进原文件，就会被紧随其后的 rename **覆盖掉**（消息从权威日志里消失）。
       * 压缩把自己登记进了 `pendingAppends`，所以这里等一次就能避开那个窗口。
       *
       * ⚠️ **不在** `flushSessionLogWrites()` 里做这件事（那会造成死锁：压缩自己也在等它，
       * 而这些追加又在等压缩）。`flushSessionLogWrites` 的语义保持"等齐**先前**的写"。
       *
       * 第 68 轮：改等**本会话**的在途写即可（原来等的是全局集合；压缩在别的会话有写时
       * 会一直退让 —— 那正是"压缩从未执行"的上游原因，见 `pendingAppendsBySession` 的注释）。
       */
      const mine = pendingAppendsBySession.get(sessionId);
      if (mine && mine.size > 0) await Promise.allSettled([...mine]);
      // Rust 侧 append_file 会补一个换行 —— 正好是 JSONL 需要的行分隔
      await appendFile(await sessionLogPath(sessionId), JSON.stringify(logRecordForMessage(sessionId, message)));
      // 写成功之后才标记耐久（顺序不能反：标记必须代表"落盘已完成"）
      await markSessionLogDurable(sessionId, [message.id]);
    } catch (e) {
      /**
       * ★ 第 233 轮审计：**权威副本写失败必须对用户可见**。
       *
       * 日志是权威副本、SQLite 只是可重建的索引：这一行没写进去，这条消息就
       * **只在索引里**，索引一旦重建/损坏（本仓真实发生过）它就没了。
       * 原来只 `console.warn` —— 渲染侧 console 不进 runtime 日志、界面也无任何反应，
       * 用户看到的是「消息发出去了、好好的」。
       */
      reportPersistFailure(
        "sessionLog.appendMessage",
        e,
        `会话 ${sessionId} 的一条消息**没有写进权威日志**（只留在 SQLite 索引里）。索引损坏或重建之后这条消息会丢；请检查磁盘空间与数据目录占用。`,
      );
    }
  })();
  trackPendingAppend(sessionId, task);
  return task;
}

/**
 * **批量**追加（回填专用，2026-12：把回填从"整份载入"改成"分页流式"）。
 *
 * ## 为什么要单独一条写路径（而不是循环 `appendSessionMessage`）
 *
 * 20k 条消息逐条 `appendFile` = 20k 次 IPC + 20k 次 `sync_all`：
 * 回填会从"几秒"变成"几分钟"，而启动维护**不许**占着窗口那么久。
 * 这里把一整批（≤ 页大小，默认 200、硬上限 500）序列化成一个字符串，
 * 一次 `append_file` 落盘 —— Rust 侧 `append_file_impl` 会原样写入内嵌换行，
 * 末尾再补一个，正好是 JSONL 的行分隔。
 *
 * ## 与单条追加的契约差异（刻意）
 *
 * - **失败会抛**：单条追加在消息写入路径上，抛会打断对话（那边有索引兜底）；
 *   回填是维护动作，调用方必须知道"这一批到底落没落"—— 否则"回填了 N 条"
 *   可能把写失败也算进去（本仓库反复消灭的"假成功"）。
 * - 仍然先等本会话在途的压缩/追加落定（与单条追加同一窗口、同一理由）。
 * - 仍然走 `trackPendingAppend`（登记的是**不会 reject 的视图**，供
 *   `flushSessionLogWrites` / 压缩的"有没有别的写在途"判断使用）。
 *
 * @returns 实际写进去的条数（= 有效条数）
 */
export function appendSessionMessages(sessionId: string, messages: readonly Message[]): Promise<number> {
  const list = messages.filter((m) => m && typeof m.id === "string" && m.id.length > 0);
  if (list.length === 0) return Promise.resolve(0);
  const task = (async () => {
    const mine = pendingAppendsBySession.get(sessionId);
    if (mine && mine.size > 0) await Promise.allSettled([...mine]);
    const lines = list.map((m) => JSON.stringify(logRecordForMessage(sessionId, m)));
    try {
      await appendFile(await sessionLogPath(sessionId), lines.join("\n"));
    } catch (e) {      reportPersistFailure(
        "sessionLog.backfillBatch",
        e,
        `会话 ${sessionId} 的**一批 ${list.length} 条**回填消息没有写进权威日志（索引仍在，下次维护会重试）。` +
          `权威副本缺行意味着这份会话在索引损坏后无法完整重建。`,
      );
      throw e;
    }
    /**
     * 批量落盘成功后**一次性**标记整批（回填/分页写入的主路径）。
     * 标记失败不抛：本函数对调用方的契约是"这一批到底落没落"（落盘成功就是成功），
     * 耐久标记只影响"什么时候允许裁剪"，未标记 = 推迟，不会误删。
     */
    await markSessionLogDurable(sessionId, list.map((m) => m.id));
    return list.length;
  })();
  // 登记"不会 reject 的视图"：`flushSessionLogWrites` 用的是 allSettled，但
  // `trackPendingAppend` 里 `void task.finally(...)` 在 reject 时会产生未处理的拒绝。
  trackPendingAppend(
    sessionId,
    task.then(
      () => undefined,
      () => undefined,
    ),
  );
  return task;
}

/**
 * 追加一条 v1 兼容 delta（正文/推理增量）。
 *
 * 老版本读不到 delta 行（按坏行跳过），但 create/final 的 v1 全量快照仍在，
 * 旧版本仍能读出最终消息；新版本按 `kind:"delta"` 折叠。
 */
let deltaSeq = Date.now() * 1000;
const deltaWriteFailures = new Set<string>();

/** 消费一次“该消息的 delta 写失败”标记；下次 updateMessage 必须写全量快照重锚。 */
export function consumeDeltaWriteFailure(messageId: string): boolean {
  return deltaWriteFailures.delete(messageId);
}

export function appendSessionDelta(
  sessionId: string,
  messageId: string,
  field: SessionLogDeltaRecord["field"],
  text: string,
): Promise<void> {
  const task = (async () => {
    try {
      const mine = pendingAppendsBySession.get(sessionId);
      if (mine && mine.size > 0) await Promise.allSettled([...mine]);
      const path = await sessionLogPath(sessionId);
      const record: SessionLogDeltaRecord = {
        v: LINE_VERSION,
        kind: "delta",
        seq: ++deltaSeq,
        sessionId,
        messageId,
        field,
        text,
      };
      await appendFile(path, JSON.stringify(record));
    } catch (e) {
      deltaWriteFailures.add(messageId);
      reportPersistFailure(
        "sessionLog.appendDelta",
        e,
        `会话 ${sessionId} 的消息 ${messageId} 的 ${field} 增量未写入权威日志（索引仍是最新）`,
      );
    }
  })();
  trackPendingAppend(sessionId, task);
  return task;
}

/**
 * 逐行消费一份会话日志 —— **分窗读取**，整份文件永远不一次性进 JS 堆。
 *
 * ## 为什么必须这样读（第 68 轮的真机取证）
 *
 * 会话的权威副本是 `sessions/<id>.jsonl` **追加日志**，它随对话增长。真机见过
 * **单个会话日志 600 MB**。而读日志的三条路径原来都走 `readFile`（整读），
 * 它有一条 50 MB 的护栏（那条护栏本身是对的：600 MB 一次性进 JS 堆不该做），于是：
 *
 * | 路径 | 超限后的行为 | 后果 |
 * | --- | --- | --- |
 * | `hydrateSessionLog` | 打日志"读取日志失败（回退到索引）" | 该会话的权威副本永久离线 |
 * | `backfillAllSessions` | 打"回填失败（跳过）" | 新会话的权威日志建不出来 |
 * | `compactSessionLog` | **裸 catch → 直接 return"没压"** | **唯一能给它瘦身的机制静默失效** |
 *
 * 第三条是最要命的：维护汇总打印 `日志压缩 0 个会话`，看起来像"没有需要压缩的"，
 * 实际是"根本读不出来" —— 于是日志永远不会变小、永远读不出来（自锁）。
 *
 * ## 语义
 *
 * - **行对齐**：Rust 侧每次返回完整行，`nextOffset` 落在行首 ⇒ 不会切出半行 JSON；
 * - `cb` 返回 `false` 表示"够了，别再读了"（`isSessionDeleted` 找到墓碑就停）；
 * - 读失败**照原样抛出**（调用方决定怎么如实上报），不吞成"没有数据"。
 *
 * ## 回调元信息里的 `size`（WS4）
 *
 * 读第一窗时就拿到了整份文件的大小（Rust 返回体的 `size`），顺手传给回调 ——
 * 这样"日志太大，别把全文读进内存"这类判据**不需要额外一次 stat / 预读**，
 * 见 `compactSessionLog` 的 `MAX_COMPACT_SOURCE_BYTES`。
 *
 * @returns 读到的行数（`stopped` = 是否被回调提前叫停）
 */
export async function forEachLogLine(
  path: string,
  cb: (line: string, meta: { unterminated: boolean; size: number }) => boolean | void,
): Promise<{ lines: number; stopped: boolean }> {
  let offset = 0;
  let lines = 0;
  for (;;) {
    const w = await readTextWindow(path, offset, LOG_READ_WINDOW_BYTES);
    if (w.text) {
      // 窗口只含完整行；`text` 以 "\n" 结尾时 split 会产生一个尾部空串（跳过它）。
      // 文件末尾未换行的最后一行**不带** "\n"，split 后是正常元素，会被保留。
      const parts = w.text.split("\n");
      const last = parts.length - 1;
      /**
       * 第 94 波：**残尾**（torn tail）要能被认出来。
       *
       * 只有"到了文件末尾、且最后一个字节不是换行"时，最后那一行才是残尾
       * （崩在写入中途留下的半截 JSON）。非末尾的窗口按契约只含完整行。
       * 读侧据此**上报**而不是只把它算进坏行 —— 见 `readSessionMessages` 与
       * `salvageGluedRecord`：残尾后面粘着的那条**合法记录**必须被抢救回来。
       */
      const endsWithNewline = w.text.endsWith("\n");
      for (let i = 0; i < parts.length; i++) {
        if (i === last && parts[i] === "") continue;
        const unterminated = w.eof && i === last && !endsWithNewline;
        lines++;
        if (cb(parts[i], { unterminated, size: w.size }) === false) return { lines, stopped: true };
      }
    }
    offset = w.nextOffset;
    if (w.eof) break;
    if (!w.text && !w.eof) {
      /*
       * 既没读到内容、又没到末尾：说明 `nextOffset` 没有前进。
       * 继续循环会变成死循环（把主线程卡死），所以**明确抛出**而不是硬转。
       */
      throw new Error(
        `E_WINDOW_NO_PROGRESS: read_text_window 在 offset=${offset} 处既未读到内容也未到末尾`,
      );
    }
  }
  return { lines, stopped: false };
}

/**
 * 从一条**解析不了的行**里，抢救出"粘在残尾后面的那条完整记录"（第 94 波）。
 *
 * ## 为什么需要它（真实数据丢失）
 *
 * Rust 侧的 `append_file` 原来不检查文件是否以换行结尾，崩在写入中途留下的**半截尾行**
 * 会把下一条记录粘在同一行上：
 *
 * ```text
 * {"id":"m3","conte{"id":"m4",...}     ← 一条坏行里**裹着一条合法记录**
 * ```
 *
 * 读侧与压缩都把这条行整个丢掉，而压缩的安全闸门只比行数（`linesAfter < linesBefore`）
 * ⇒ **看不见"一行坏行里裹着一条合法记录"** ⇒ 那条合法记录被**永久删除**。
 * 写侧（`append_file_impl` 的换行守卫）已经不让新的粘连发生；这里负责**把已经粘上的救回来**。
 *
 * ## 判据（刻意窄，宁可救不回来也不误收）
 *
 * - 只在**整行解析失败**时调用（调用方保证）；
 * - 只从 `{"` 处开始尝试（日志里每条记录都是对象字面量开头），从左到右最多试 `MAX_CANDIDATES` 次；
 * - 抢救出来的对象必须**有 `string` 类型的 `id`**，且版本校验通过（与正常行同一道门）。
 *
 * @returns 抢救到的记录，以及它在行内的起始下标（便于日志里说清"粘在哪"）；救不回来返回 null
 */
export function salvageGluedRecord(line: string): { record: JsonlMessageRecord; offset: number } | null {
  const MAX_CANDIDATES = 8;
  let from = line.indexOf('{"', 1);
  for (let tried = 0; from >= 0 && tried < MAX_CANDIDATES; tried++) {
    const tail = line.slice(from);
    try {
      const parsed = JSON.parse(tail) as JsonlMessageRecord;
      if (parsed && typeof parsed.id === "string") return { record: parsed, offset: from };
    } catch {
      /* 这个位置不是（完整的）记录开头，继续往右找 */
    }
    from = line.indexOf('{"', from + 1);
  }
  return null;
}

/** 已经就"这个会话的日志有残尾/坏行"提醒过的会话（避免每次读都刷一行） */
const tornTailWarned = new Set<string>();

/**
 * 读取会话日志：按 id 后写者胜，**坏行**跳过并计数；残尾后面的合法记录**抢救回来**。
 *
 * ## 什么算"坏行"，什么必须**上抛**（第 103+ 轮把这条界限写清楚；第 94 波补两行）
 *
 * | 情形 | 处置 | 为什么 |
 * | --- | --- | --- |
 * | 空行 / `JSON.parse` 失败 / 没有 `string` id | `skippedLines++`，跳过该行 | 崩在写入中途最多丢最后一行，前面全部可读（本文件头的设计承诺） |
 * | **无换行的最后一行**（残尾） | `tornTailLines++`（**并且会打一条 warn**） | 第 94 波：半截行原来**完全不可见**（`skippedLines` 在生产里没有消费者）⇒ 没人知道日志被崩断过 |
 * | **残尾后面粘着的合法记录** | `salvagedLines++`，**当正常记录收下** | 第 94 波：原来它随那条坏行一起被丢掉 ⇒ **永久删除一条真实消息**（写侧的换行守卫负责不再产生新的，这里负责把已有的救回来） |
 * | 行的 `v` **高于** `LINE_VERSION` | 抛 `SessionLogVersionError`（`E_SESSION_LOG_VERSION`） | 更新版本写的日志本版本读不懂：按"坏行跳过"会把它读成**没有内容**，再被"日志权威 + 读覆盖索引 + 重建按日志落库"**固化**成用户数据（静默降级） |
 * | 文件不存在 | 返回空结果 | 新会话 / 老会话尚未回填，这是正常形态 |
 * | 其它读失败（IPC / 权限 / 磁盘） | 照原样抛出 | 读不到 ≠ 没有数据（第 50 轮的纪律，见下面 catch 的长注释） |
 *
 * @returns messages / skippedLines（坏行数）/ tornTailLines（残尾行数）/ salvagedLines（从坏行里救回来的记录数）。
 *          第 94 波：残尾与抢救**都会在生产代码里打 warn**（原来 `skippedLines` 只有测试消费，
 *          于是"半截行"事实上不可见 —— 见文件头的登记）。
 * @throws {SessionLogVersionError} 日志行的格式版本高于本进程支持的版本
 */
/**
 * 错误是否表示"文件不存在"（而不是"读失败"）。
 *
 * 判据见 `readSessionMessages` 的长注释：文件 API 是 Tauri 命令，错误以字符串回来。
 * **判不出来的方向是安全的** —— 不确定就当成"读失败"抛出，宁可多报一次"读不到"，
 * 也不把"读失败"说成"这个会话没有消息"。
 *
 * ## 第 62 轮补：**`os error 3` 也必须算"不存在"**（这是真机抓到的）
 *
 * 磁盘上的"没有这个文件"在 Windows 上有**两种**系统错误码，取决于**父目录在不在**：
 *
 * | 情形 | Win32 | 消息文本 |
 * | --- | --- | --- |
 * | 目录在、文件不在 | `ERROR_FILE_NOT_FOUND` = **2** | 系统找不到指定的文件。 (os error 2) |
 * | **目录本身就不在** | `ERROR_PATH_NOT_FOUND` = **3** | 系统找不到指定的路径。 (os error 3) |
 *
 * 原来只认 2 与两个英文短语 ⇒ 在**全新的数据根目录**（便携模式 / `CODEM_DB_PATH` 隔离 /
 * 库被指到别处）上，"还没有日志目录"会被判成**读失败**并向上抛。
 * 真机取证（隔离实例）：维护里每个会话都打
 * `[SessionLog] 会话 … 回填失败（跳过）: 系统找不到指定的路径。 (os error 3)`
 * ⇒ **权威日志一个文件都建不出来**（"库坏了从日志重建"这条后路一直是空的），
 * 而维护汇总只显示 `日志回填 0 条`。
 *
 * 所以把 3 也算进来。"缺失"的方向仍然是安全的：真正的读失败（权限 / IPC 断）错误码不同，
 * 依旧照原样抛出。
 */
function isFileMissingError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return (
    /os error [23]\b/.test(msg) ||
    /no such file/i.test(msg) ||
    /not found/i.test(msg) ||
    // Windows 中文/其它语言的"找不到路径"提示（错误码缺失时兜底）
    /找不到指定的路径/.test(msg) ||
    /cannot find the path/i.test(msg)
  );
}

interface SessionLogScanResult {
  records: JsonlMessageRecord[];
  entries: Array<
    | { kind: "snapshot"; record: JsonlMessageRecord }
    | { kind: "delta"; record: SessionLogDeltaRecord }
  >;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
}

function isTerminalMessageStatus(status: unknown): boolean {
  return status === "done" || status === "error";
}

/**
 * 读取日志的**原始记录**（不去重、不折叠）。读路径与迁移验收共用同一套
 * 解析/版本/残尾抢救规则，避免迁移扫描把坏行读成“空日志”。
 */
async function scanSessionLogRecords(sessionId: string): Promise<SessionLogScanResult> {
  const result: SessionLogScanResult = {
    records: [],
    entries: [],
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
  };
  const path = await sessionLogPath(sessionId);
  try {
    await forEachLogLine(path, (line, meta) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: JsonlMessageRecord | null = null;
      try {
        parsed = JSON.parse(trimmed) as JsonlMessageRecord;
      } catch {
        parsed = null;
      }
      if (parsed === null || typeof (parsed as JsonlMessageRecord).id !== "string") {
        if (isSessionLogDeltaRecord(parsed)) {
          assertReadableLogVersion(parsed);
          result.entries.push({ kind: "delta", record: parsed });
          return;
        }
        if (meta?.unterminated) result.tornTailLines++;
        const salvaged = salvageGluedRecord(trimmed);
        if (salvaged) {
          assertReadableLogVersion(salvaged.record);
          result.salvagedLines++;
          result.records.push(salvaged.record);
          result.entries.push({ kind: "snapshot", record: salvaged.record });
          return;
        }
        result.skippedLines++;
        return;
      }
      assertReadableLogVersion(parsed);
      result.records.push(parsed);
      result.entries.push({ kind: "snapshot", record: parsed });
    });
  } catch (e) {
    if (isFileMissingError(e)) return result;
    throw e;
  }
  if ((result.tornTailLines > 0 || result.salvagedLines > 0) && !tornTailWarned.has(sessionId)) {
    tornTailWarned.add(sessionId);
    console.warn(
      `[SessionJSONL] 会话 ${sessionId} 的日志有**残尾**（文件末尾没有换行 = 崩在写入中途）：` +
        `残尾行 ${result.tornTailLines} 条、从坏行里**救回**了 ${result.salvagedLines} 条记录、` +
        `另有坏行 ${result.skippedLines} 条。` +
        (result.salvagedLines > 0
          ? "若没有这次抢救，那些记录会被**永久删除**（写侧的换行守卫已不再产生新的粘连）。"
          : "（残尾本身按坏行丢弃是正确的：它是一条没写完的记录。）"),
    );
  }
  return result;
}

export async function readSessionMessages(sessionId: string): Promise<{
  messages: JsonlMessageRecord[];
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
}> {
  const scan = await scanSessionLogRecords(sessionId);
  const byId = new Map<string, JsonlMessageRecord>();
  const tombstones = new Set<string>();
  for (const entry of scan.entries) {
    if (entry.kind === "delta") {
      const current = byId.get(entry.record.messageId);
      if (!current || isTerminalMessageStatus(current.status)) continue;
      const previous = entry.record.field === "content" ? current.content : current.reasoning;
      byId.set(entry.record.messageId, {
        ...current,
        [entry.record.field]: (typeof previous === "string" ? previous : "") + entry.record.text,
      });
      continue;
    }
    const record = entry.record;
    if (record.deleted) {
      tombstones.add(record.id);
      byId.delete(record.id);
      continue;
    }
    tombstones.delete(record.id);
    byId.set(record.id, record);
  }
  return {
    messages: [...byId.values()]
      .filter((m) => !tombstones.has(m.id))
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)),
    skippedLines: scan.skippedLines,
    tornTailLines: scan.tornTailLines,
    salvagedLines: scan.salvagedLines,
  };
}

/**
 * 流式统计日志里**活着的消息数** —— 只留 id，**正文一个字符都不留**（WS4，2026-12）。
 *
 * ## 为什么需要它（启动维护的驻留无界）
 *
 * `maintenance.ts::detectSessionsBehindLog` 要对账「索引行数 vs 日志唯一 id 数」。
 * 原来的做法是 `ensureSessionLogHydrated(sessionId)` 把整份日志读进
 * `cachedLogMessages`（`readSessionMessages` 的完整解析结果）——于是**一次启动维护
 * 就把被轮转到的会话的全部正文永久留在渲染进程**里（真机 669 个会话 / 267 MB 日志时
 * heap 一度 1 GB）。对账只需要“数量”，却付了“全文驻留”的代价。
 *
 * 本函数把这件事拆成**一次分窗流式扫描**：
 *
 * - 每行只在栈上存在一瞬（窗口 ≤8 MB）；需要的话只把 `id` 放进 Set；
 * - 结果与 `readSessionMessages(...).messages.length` **逐条等价**（去重后写者胜、
 *   墓碑删除、残尾抢救都走同一套规则）—— 由判据 `WS4-COUNT` 与它做差分对照；
 * - `id` 集合的大小天然有界于“这个会话有多少条消息”，与正文体积无关。
 *
 * ## 口径
 *
 * 与 `messages.count.total` 对齐：**含 hidden / trimmed**（压缩与索引裁剪都是软删除，
 * 行留在库里）。所以这里**不**过滤 `hidden` / `trimmed` 标记，只处理墓碑。
 *
 * ## 三态（“读不到”绝不等于 0）
 *
 * - `readable: true` ⇒ `count` 是**可信数量**（0 也是可信的：日志确实没有消息）；
 * - `readable: false` ⇒ 读失败（IPC / 权限 / 格式版本太新），`count` 恒为 0 但**没有意义**。
 *   调用方必须看 `readable`，把这种情况当成“零条日志”会得出“索引比日志多”的假结论，
 *   从而永久漏掉真正落后的会话（第 52 轮的教训）。
 *
 * ## 为什么不是“读文件行数”
 *
 * 日志是 append-only：同一条消息更新一次就多一行（流式回复每个 flush 一行），
 * 还有墓碑行、delta 行。行数 ≠ 唯一消息数，拿行数对账会把**正常的老会话**
 * 全判成“索引落后”（然后每次启动都重建一遍索引）。所以这里必须按 id 去重。
 */
export interface SessionLogLiveCount {
  /** 读取是否成功（false = 读不到；`count` 此时没有意义，绝不当成 0） */
  readable: boolean;
  /** 去重、去墓碑后的活消息数（`readable=false` 时恒为 0，调用方必须先看 readable） */
  count: number;
  /** 诊断：扫描到的非空行数（不是消息数，见上方“为什么不是读文件行数”） */
  lines: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
  /** 读失败原因（`readable=false` 时非 null） */
  error: Error | null;
}

/**
 * 行首快路径的取样字符数。
 *
 * 写侧（`appendSessionMessage` / `appendSessionDelta`）固定把 `v` / `id` / `kind`
 * 放在最前面（`JSON.stringify` 保持对象字面量顺序），所以前 512 个字符足够判出
 * “这是快照 / delta、id 是什么、行格式版本是多少”。取不到才回退整行 `JSON.parse`。
 *
 * 这样**常见行不需要把正文解析成对象**（大工具结果行动辄几 MB），
 * 而“不整行解析”正是本 API 对内存的意义所在。
 */
const LOG_LINE_HEADER_CHARS = 512;

/**
 * 这一行里是否**嵌着第二条记录的开头**（残尾粘连，旧日志才有；写侧已加换行守卫）。
 *
 * ## 为什么必须检查（否则会数出一个真实不存在的 id）
 *
 * 粘连行的形状是「截断的前缀 + 完整记录」：
 * ```text
 * {"v":1,"id":"mX","cont{"v":1,"id":"m4",...}
 * ```
 * 行首 512 字符里能匹配出 `id: "mX"` —— 但 `readSessionMessages` 根本不会把 `mX`
 * 当成一条消息（整行 JSON 解析失败 → `salvageGluedRecord` 只救回 **m4**）。
 * 若快路径直接采信前缀，计数就会多出一条 `mX`，与权威读路径不一致。
 *
 * 判据取「第二个 `{"v":` / `{"id":` / `{"kind":"delta"`」：
 * - 合法记录里的**正文字符串**不可能出现裸的 `{"`（JSON 会把引号转义成 `\"`）；
 * - 工具参数是**嵌套对象**，可能带 `id` / `v` 键 → 这类行会走慢路径（整行解析）。
 *   这是有意的取舍：正确性优先，慢路径只是“解析一行、立刻丢”，不会驻留。
 *
 * 匹配到的行一律交给慢路径：整行 `JSON.parse` 失败时会走 `salvageGluedRecord`，
 * 与 `readSessionMessages` 同一套抢救规则。
 */
function hasEmbeddedRecordStart(line: string): boolean {
  return (
    line.indexOf('{"v":', 1) >= 0 ||
    line.indexOf('{"id":', 1) >= 0 ||
    line.indexOf('{"kind":"delta"', 1) >= 0
  );
}

interface LogLineHeader {
  /** 行格式版本（缺失 = v0，与 `logRecordVersion` 同一政策） */
  version: number;
  /** 消息 id；delta 行没有 id（它不改变消息集合） */
  id: string | null;
  delta: boolean;
}

/**
 * 从行首识别记录类型。识别不了返回 `null`（调用方回退整行解析，绝不猜）。
 *
 * ⚠️ 这里只抽“集合语义需要的东西”：版本、id、是否 delta。
 * `deleted` 由 `fastHeaderDeleted` 单独判（它在墓碑行里位于行尾，不在 512 字符窗口内）。
 */
function parseLogLineHeader(line: string): LogLineHeader | null {
  const prefix = line.length > LOG_LINE_HEADER_CHARS ? line.slice(0, LOG_LINE_HEADER_CHARS) : line;
  const versionMatch = /^\s*\{\s*"v"\s*:\s*(\d+)/.exec(prefix);
  const version = versionMatch ? Number(versionMatch[1]) : 0;
  const idMatch = /^\s*\{\s*(?:"v"\s*:\s*\d+\s*,\s*)?"id"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(prefix);
  if (idMatch) {
    const raw = idMatch[1];
    let id = raw;
    if (raw.includes("\\")) {
      // id 里有转义（生成的 id 是安全字符，但日志可能来自别处）：按 JSON 字符串还原
      try {
        id = JSON.parse(`"${raw}"`) as string;
      } catch {
        return null;
      }
    }
    return { version, id, delta: false };
  }
  if (/^\s*\{\s*(?:"v"\s*:\s*\d+\s*,\s*)?"kind"\s*:\s*"delta"/.test(prefix)) {
    return { version, id: null, delta: true };
  }
  return null;
}

/**
 * 快路径上判断一条**快照行**是不是墓碑（`deleted: true`）。
 *
 * 写侧把 `deleted` 放在对象最后（`appendMessageTombstone` / `appendSessionTombstone`），
 * 所以墓碑行用 `endsWith` 就能判准（行尾没有换行，`forEachLogLine` 已经切掉了）。
 *
 * 其余包含 `"deleted"` 字样的行（例如工具参数里恰好有个 `deleted` 键）**不猜**：
 * 整行解析一次确认“顶层字段”才算墓碑。这正是“字符串里的引号会被 JSON 转义、
 * 不会伪装成字段名”的反面 —— 嵌套对象是**真的字段**，必须按结构判。
 */
function fastHeaderDeleted(line: string): boolean {
  if (!line.includes('"deleted"')) return false;
  if (line.endsWith('"deleted":true}') || line.endsWith('"deleted":1}')) return true;
  try {
    // 与 `readSessionMessages` 同一判据：**真值**才算墓碑（它写的是 `if (record.deleted)`）
    return Boolean((JSON.parse(line) as { deleted?: unknown }).deleted);
  } catch {
    return false;
  }
}

interface SessionLogIdScan {
  /** 活着的消息 id（最后一次记录不是墓碑） */
  ids: Set<string>;
  /**
   * 最新一条记录是**墓碑**的消息 id（2026-12：回填必须能分辨"日志里没有"与"日志里已删"）。
   *
   * 为什么必须单独带出来：回填的去重判据原来只看 `ids`（活 id 集合），而墓碑会把 id 从
   * `ids` 里删掉 —— 于是"索引里还有、日志里已删"的 id 会被判定为"日志里没有"，
   * 回填再追加一条快照 = **把用户删掉的消息复活**（后写者胜）。墓碑必须也是"已经有结论"。
   */
  deleted: Set<string>;
  readable: boolean;
  error: Error | null;
  lines: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
}

/**
 * 分窗扫描日志，只收集**活消息 id**（不保留任何正文）。
 *
 * 去重 / 墓碑语义与 `readSessionMessages` 完全一致：
 * - 快照行：`deleted` 为真值 ⇒ 从活集合删掉该 id、记进 `deleted`；否则加入活集合并从
 *   `deleted` 里移除（后写者胜 = Set 天然幂等；"删除后又出现"的那条确实是活的）；
 * - delta 行：不产生 id（它的作用是在**已有快照**上追加正文，不改变集合），忽略；
 * - 坏行：跳过并计数；残尾后面的合法记录按 `salvageGluedRecord` 抢救回来。
 *
 * `lines` 只统计**非空行**；`skippedLines` / `tornTailLines` / `salvagedLines` 的口径
 * 与 `readSessionMessages` 的返回值一致（诊断用）。
 */
async function scanSessionLogLiveIds(sessionId: string): Promise<SessionLogIdScan> {
  const ids = new Set<string>();
  /** 最新一条记录是墓碑的 id（见 `SessionLogIdScan.deleted`） */
  const deleted = new Set<string>();
  let lines = 0;
  let skippedLines = 0;
  let tornTailLines = 0;
  let salvagedLines = 0;
  const applySnapshot = (record: { id?: unknown; deleted?: unknown }): void => {
    if (typeof record.id !== "string") return;
    // 与 `readSessionMessages` 同一判据：真值即墓碑（那里写的是 `if (record.deleted)`）
    if (record.deleted) {
      ids.delete(record.id);
      deleted.add(record.id);
    } else {
      ids.add(record.id);
      deleted.delete(record.id);
    }
  };
  const path = await sessionLogPath(sessionId);
  try {
    await forEachLogLine(path, (line, meta) => {
      if (!line || !line.trim()) return;
      lines++;

      // ① 快路径：只读行首，不把正文解析成对象（大工具结果行是这里的主要收益）。
      //
      // ⚠️ 两种**不能**信任行首的形态，一律交给慢路径（整行解析即丢，不会驻留）：
      // - `meta.unterminated`：文件末尾没有换行的最后一行 —— 可能是合法记录，也可能是
      //   崩在写入中途的半截记录。行首匹配到 id 不代表整行解析得出来，必须让
      //   `JSON.parse` 给出结论（失败 ⇒ 残尾计数，与 `readSessionMessages` 一致）。
      // - 嵌着第二条记录开头：残尾粘连（见 `hasEmbeddedRecordStart`）。
      // - 行尾不是 `}`：合法 JSONL 记录一定以对象右括号结束；否则就是有尾随垃圾，
      //   交给 `JSON.parse` 判（失败 ⇒ 与 `readSessionMessages` 一样按坏行处理）。
      const header =
        meta.unterminated ||
        line[line.length - 1] !== "}" ||
        hasEmbeddedRecordStart(line)
          ? null
          : parseLogLineHeader(line);
      if (header) {
        if (header.version > LINE_VERSION) throw new SessionLogVersionError(header.version);
        if (header.delta || header.id === null) return;
        if (fastHeaderDeleted(line)) {
          ids.delete(header.id);
          deleted.add(header.id);
        } else {
          ids.add(header.id);
          deleted.delete(header.id);
        }
        return;
      }

      // ② 慢路径：行首识别不了（老格式 / 坏行 / 其它写入器）—— 与 readSessionMessages 同一套规则
      const trimmed = line.trim();
      let parsed: JsonlMessageRecord | null = null;
      try {
        parsed = JSON.parse(trimmed) as JsonlMessageRecord;
      } catch {
        parsed = null;
      }
      if (parsed === null || typeof (parsed as JsonlMessageRecord).id !== "string") {
        if (isSessionLogDeltaRecord(parsed)) {
          assertReadableLogVersion(parsed);
          return;
        }
        if (meta?.unterminated) tornTailLines++;
        const salvaged = salvageGluedRecord(trimmed);
        if (salvaged) {
          assertReadableLogVersion(salvaged.record);
          salvagedLines++;
          applySnapshot(salvaged.record);
          return;
        }
        skippedLines++;
        return;
      }
      assertReadableLogVersion(parsed);
      applySnapshot(parsed);
    });
  } catch (e) {
    if (!isFileMissingError(e)) {
      return {
        ids,
        deleted,
        readable: false,
        error: e instanceof Error ? e : new Error(String(e)),
        lines,
        skippedLines,
        tornTailLines,
        salvagedLines,
      };
    }
    // 文件不存在 = 这个会话还没有日志（新会话 / 老会话未回填）⇒ 0 条是**定论**
  }
  return { ids, deleted, readable: true, error: null, lines, skippedLines, tornTailLines, salvagedLines };
}

/**
 * 统计日志里的活消息数（**不 hydrate、不保留正文**）。语义与三态见
 * `SessionLogLiveCount` 的长注释。
 */
export async function countSessionLogLiveMessages(sessionId: string): Promise<SessionLogLiveCount> {
  const scan = await scanSessionLogLiveIds(sessionId);
  return {
    readable: scan.readable,
    count: scan.readable ? scan.ids.size : 0,
    lines: scan.lines,
    skippedLines: scan.skippedLines,
    tornTailLines: scan.tornTailLines,
    salvagedLines: scan.salvagedLines,
    error: scan.error,
  };
}

/**
 * 追加一条墓碑（消息被删除时调用）。
 *
 * 为什么必须有：日志是权威存储、索引可重建 —— 如果删除只发生在索引里，
 * 那么下次从日志重建/合并时，删掉的消息会**复活**。墓碑让"删除"也变成一条可回放的记录。
 */
export async function appendMessageTombstone(sessionId: string, messageId: string): Promise<void> {
  const task = (async () => {
    try {
      // 墓碑是删除的唯一持久证据：必须排在压缩/重写之后，不能被 rename 覆盖。
      const mine = pendingAppendsBySession.get(sessionId);
      if (mine && mine.size > 0) await Promise.allSettled([...mine]);
      const record: JsonlMessageRecord = {
        v: LINE_VERSION,
        id: messageId,
        sessionId,
        role: "tombstone",
        content: "",
        timestamp: Date.now(),
        deleted: true,
      };
      await appendFile(await sessionLogPath(sessionId), JSON.stringify(record));
    } catch (e) {
      /**
       * ★ 第 233 轮审计：墓碑写不进去 = **删掉的消息会复活**（重启/重建时日志仍含旧记录），
       * 用户看到的是「删了」而实际没删干净。必须可见。
       */
      reportPersistFailure(
        "sessionLog.messageTombstone",
        e,
        `会话 ${sessionId} 的「删除消息」记录**没有写进权威日志**：索引里已删，但日志里那条旧记录还在 ⇒ 重启或重建索引后这条消息会复活。`,
      );
    }
  })();
  /**
   * 第 83 波：墓碑也要进 `pendingAppends`。
   *
   * 为什么：`flushSessionLogWrites()` 是全项目"把日志写入等齐"的**唯一**原语（裁剪索引前、退出前用）。
   * 墓碑走 `appendFile` 但没登记在途状态 —— 于是"删了消息立刻 flush 再读日志"会读到旧内容，
   * 压缩后的耐久性检查（以及退出时的落盘确定性）都跟着不可靠。
   */
  trackPendingAppend(sessionId, task);
  return task;
}

/**
 * 日志里已经持久化的消息 id 集合（裁剪索引前的**耐久性检查**用）。
 *
 * WS4：改走 `scanSessionLogLiveIds` —— 它只留 id、正文一进即弃。
 * 原实现 `readSessionMessages(...)` 会把整份日志的**完整消息**在内存里物化一遍
 * （会话日志可到几百 MB，而裁剪只需要 id 集合）。语义不变：
 * - 文件不存在 ⇒ 空集合（老会话尚未回填）；
 * - 读失败 / 格式版本太新 ⇒ **照原样抛出**（“耐久性未知”绝不当成“日志里没有”，
 *   否则裁剪会把索引里仅存的行删掉）。
 */
export async function durableMessageIds(sessionId: string): Promise<Set<string>> {
  const scan = await scanSessionLogLiveIds(sessionId);
  if (!scan.readable) throw scan.error ?? new Error("会话日志读取失败（耐久性未知）");
  return scan.ids;
}

/**
 * 日志里"哪些 id 已经有结论"的**流式快照**（只留 id，正文一进即弃）。
 *
 * 回填的去重必须同时看两份集合，缺一不可：
 * - `live`：日志里已有这条消息 ⇒ 不再追加（后写者胜，旧行已经代表它）；
 * - `deleted`：日志里最新一条是**墓碑** ⇒ **绝不**再追加（追加会把删除复活）。
 *
 * 读失败**照原样抛出**（"耐久性未知"绝不当成"日志里没有"——否则回填会把整份索引
 * 再写一遍，或者把删掉的消息写回来）。
 */
export interface SessionLogIdState {
  live: Set<string>;
  deleted: Set<string>;
}

export async function sessionLogIdState(sessionId: string): Promise<SessionLogIdState> {
  const scan = await scanSessionLogLiveIds(sessionId);
  if (!scan.readable) throw scan.error ?? new Error("会话日志读取失败（无法判断哪些消息已经耐久）");
  return { live: scan.ids, deleted: scan.deleted };
}

/**
 * 回填**一批**消息（分页回填的最小写入单元，2026-12）。
 *
 * ## 去重 / 语义
 *
 * - 已经在日志里的（`state.live`）⇒ 跳过（后写者胜：日志里的那份已经是结论）；
 * - 日志里最新是墓碑的（`state.deleted`）⇒ **跳过**（否则回填会复活用户删掉的消息）；
 * - 其余 → 一次 `appendSessionMessages` 批量落盘，成功后把 id 记进 `state.live`，
 *   于是同一个批次集合重复调用（重试/幂等）不会写第二遍。
 *
 * `state` 由调用方在**一次回填开始时**用 `sessionLogIdState` 取一次，然后逐页传回来 ——
 * 这样"已有 id"只扫一遍日志，而不是每页扫一遍（20k 条 = 100 页 × 全量扫描会变成 O(n²)）。
 *
 * @returns `appended` = 本次真正写进日志的条数；`skipped` = 已有结论（含墓碑）的条数
 */
export async function backfillSessionLogBatch(
  sessionId: string,
  messages: readonly Message[],
  state: SessionLogIdState,
): Promise<{ appended: number; skipped: number }> {
  /**
   * 用 `Map` 而不是数组：同一批里出现重复 id 时**后写者胜**（与日志的读语义一致），
   * 并且不会把同一条消息写成两行。分页路径上不会出现重复（引擎按主键给行），
   * 这是给 `backfillSessionLog` 那个"手上有一份数组"的入口兜的。
   */
  const pending = new Map<string, Message>();
  let skipped = 0;
  for (const message of messages) {
    if (!message || typeof message.id !== "string" || message.id.length === 0) {
      skipped += 1;
      continue;
    }
    if (state.live.has(message.id) || state.deleted.has(message.id)) {
      skipped += 1;
      continue;
    }
    pending.set(message.id, message);
  }
  const missing = [...pending.values()];
  if (missing.length === 0) return { appended: 0, skipped };
  await appendSessionMessages(sessionId, missing);
  for (const message of missing) state.live.add(message.id);
  return { appended: missing.length, skipped };
}

/**
 * 一次性回填（小数组便利入口；启动维护走 `backfillSessionLogFromIndex` 的分页路径）。
 *
 * 幂等性靠"已有日志里的活 id 集合 + 墓碑集合"判断：只补缺失的消息，不重写整个文件
 * （重写会丢并发追加的窗口）。超过一页的量请用分页回填 —— 这个入口会把整个数组
 * 放在调用方内存里（它本来就是为"手上已经有一小份消息"的迁移/工具路径留的）。
 */
export async function backfillSessionLog(sessionId: string, messages: Message[]): Promise<number> {
  if (messages.length === 0) return 0;
  const state = await sessionLogIdState(sessionId);
  const { appended } = await backfillSessionLogBatch(sessionId, messages, state);
  if (appended > 0) {
    console.log(`[SessionJSONL] 会话 ${sessionId} 回填 ${appended} 条消息到追加日志`);
  }
  return appended;
}

/**
 * 列出已有日志文件的会话 id（维护时用来决定哪些会话需要回填/可裁剪）。
 */
/** 与 listSessionLogs 同一份目录枚举，但带文件大小（启动维护据此跳过小日志，避免逐文件 stat/读窗）。 */
export async function listSessionLogsWithSize(): Promise<Array<{ id: string; size: number }>> {
  try {
    const dir = await sessionsDir();
    const entries = await listDirectory(dir);
    return entries
      .filter((e) => !e.isDirectory && e.name.endsWith(".jsonl"))
      .map((e) => ({
        id: e.name.replace(/\.jsonl$/, ""),
        size: typeof e.size === "number" ? e.size : 0,
      }));
  } catch {
    return [];
  }
}

/** 单个会话日志的文件大小；`null` = 目录/文件不可读（不是 0） */
export async function sessionLogSize(sessionId: string): Promise<number | null> {
  if (!sessionId) return null;
  const rows = await listSessionLogsWithSize();
  const hit = rows.find((r) => r.id === sessionId);
  return hit ? hit.size : null;
}

export async function listSessionLogs(): Promise<string[]> {
  try {
    const dir = await sessionsDir();
    const entries = await listDirectory(dir);
    return entries
      .filter((e) => !e.isDirectory && e.name.endsWith(".jsonl"))
      .map((e) => e.name.replace(/\.jsonl$/, ""));
  } catch {
    return [];
  }
}

/**
 * 追加一条**会话级墓碑**（B-1：删会话之后索引重建会把整批会话复活）。
 *
 * ## 为什么必须有（缺陷机制，已核实）
 *
 * 删除一个会话走的是 `session.ts::deleteSession` → `domainDelete("sessions")`：
 * 它只删 **sessions 那一行**（Rust 侧再按外键级联删消息/工具调用/事件）。而
 * **JSONL 权威日志一个字节都没动**，索引重建的输入清单又来自**磁盘上的 JSONL 文件**
 * （`session-log-bridge.ts::rebuildIndexFromSessionLogs` → `listSessionLogs()`），
 * 且 Rust 侧 `messages_rebuild_index` 对 `sessions` 是**无条件 upsert**、没有任何墓碑检查 ——
 * 于是"索引崩过一次 / 写过重建标记"之后，**用户删掉的会话会整批回来**。
 *
 * 与消息墓碑同一条道理（见 `appendMessageTombstone`）：日志是权威、索引可重建，
 * 那么"删除"也必须是日志里一条**可回放**的记录 —— 否则重建方向没有删除语义。
 *
 * ## 为什么写在**会话自己的日志文件**里（而不是一个全局清单文件）
 *
 * 1. 复用消息墓碑的存放位置与格式（`deleted: true` + `role: "tombstone"`）：
 *    墓碑与它所属会话的日志同生共死，不会出现"清单与日志不一致"的第二份真相；
 * 2. `rebuildIndexFromSessionLogs` 的输入就是"每个会话的日志"，读墓碑**不需要额外一次 IO**
 *    （`readSessionMessages` 已经把这个文件读进来了）；
 * 3. 全局清单文件在"日志目录被删/迁移"时会出现孤儿状态，而按会话放则天然一致。
 */
export async function appendSessionTombstone(sessionId: string): Promise<void> {
  const task = (async () => {
    try {
      // 同消息墓碑：删除会话的记录不能被并发压缩的 rename 覆盖。
      const mine = pendingAppendsBySession.get(sessionId);
      if (mine && mine.size > 0) await Promise.allSettled([...mine]);
      const record: JsonlMessageRecord = {
        v: LINE_VERSION,
        id: `${SESSION_TOMBSTONE_PREFIX}${sessionId}`,
        sessionId,
        role: "tombstone",
        content: "",
        timestamp: Date.now(),
        deleted: true,
      };
      await appendFile(await sessionLogPath(sessionId), JSON.stringify(record));
    } catch (e) {
      /** ★ 第 233 轮审计：会话墓碑失败 = 删掉的会话在重建索引时**复活**。必须可见。 */
      reportPersistFailure(
        "sessionLog.sessionTombstone",
        e,
        `会话 ${sessionId} 的「删除会话」记录**没有写进权威日志**：索引里已删，但日志里仍有整段会话 ⇒ 重启或重建索引后这个会话会复活。`,
      );
    }
  })();
  // 与消息墓碑一致：登记在途，`flushSessionLogWrites()` 才等得到它（第 83 波的教训）
  trackPendingAppend(sessionId, task);
  return task;
}

/**
 * 会话墓碑的 id 前缀。
 *
 * 为什么要有前缀：墓碑是放在**同一个 JSONL 文件**里的（`session-jsonl.ts` 的行格式
 * 是消息行），所以它必须能被一眼认出来、且不会与真实消息 id 撞车。
 * `readSessionMessages` 会把 `deleted` 行整条丢掉，因此**它不会污染消息集合**。
 */
export const SESSION_TOMBSTONE_PREFIX = "__session_deleted__:";

/** 这份记录是不是会话墓碑 */
export function isSessionTombstone(record: { id?: unknown; deleted?: unknown }): boolean {
  return (
    record?.deleted === true &&
    typeof record.id === "string" &&
    record.id.startsWith(SESSION_TOMBSTONE_PREFIX)
  );
}

/**
 * 这个会话被删除过吗（读它的日志、只看墓碑行）。
 *
 * 与 `readSessionMessages` 分开是刻意的：那个函数**会丢掉墓碑行**（后写者胜的语义），
 * 所以从它的返回值里**看不出**会话是否被删过 —— 必须单独扫一遍原始行。
 *
 * @returns true = 日志里有会话墓碑
 */
export async function isSessionDeleted(sessionId: string): Promise<boolean> {
  let found = false;
  try {
    const path = await sessionLogPath(sessionId);
    // 分窗逐行（第 68 轮同 `readSessionMessages`）：找到墓碑**立刻停**，不读完整份日志
    await forEachLogLine(path, (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        if (isSessionTombstone(JSON.parse(trimmed))) {
          found = true;
          return false; // 提前收敛
        }
      } catch {
        /* 坏行跳过：坏行不该被当成墓碑（宁可多复活一个会话，也不要因为一行坏数据把活会话判死） */
      }
      return;
    });
  } catch {
    return false; // 没有日志文件 = 没有墓碑（老会话）
  }
  return found;
}

/**
 * 会话被删除时同时清掉它的追加日志。
 *
 * ## ⚠️ 这**不是**删除会话的路径（B-1 结论：全仓 0 调用者是刻意的）
 *
 * 审阅时它看起来像"一个没人调用的删除函数"（0 调用者），于是很容易被误判成
 * "删除链路上漏接线了"。**不是漏接线，是它不该被接到删除链路上**：
 *
 * - 追加日志是**权威副本**（`session.ts` 头注释与 `docs` 里那条分层原则）——
 *   索引、事件日志都可以重建，日志本身**删了就不可恢复**；
 * - 会话删除必须留下**墓碑**（`appendSessionTombstone`）让"删除"成为一条可回放记录，
 *   而不是把文件抹掉 —— 抹掉之后"这个会话曾经存在且被用户删过"这件事就无从表达，
 *   而索引重建恰恰需要知道它（否则删掉的会话会整批复活）。
 *
 * 所以 `deleteSession` **不调用**它，只写墓碑。保留这个函数是给**用户显式清理**用的：
 * "删除某会话的全部本地日志"是一个合法的破坏性操作（相当于清空那个会话的历史），
 * 但它必须是用户明确要求的行为，不能被会话删除顺带触发。
 *
 * 换句话说：这个函数的调用点只有两个合法形态 —— 用户显式清理、或测试夹具。
 * 如果将来有人在"删会话"的流程里调用它，那是**回归**（会绕过墓碑 + 丢权威数据）。
 */
export async function deleteSessionLog(sessionId: string): Promise<void> {
  try {
    await deleteFile(await sessionLogPath(sessionId));
  } catch {
    /* 文件可能本来就不存在 */
  }
}

/**
 * 追加日志压缩：把日志**重写**成"每个 id 只留最新一行"（第 79 波，收尾项）。
 *
 * 为什么需要：日志是 append-only，同一条消息被更新（流式回复、工具结果）就会多一行 ——
 * 长会话下日志会持续膨胀（本机实测单会话 2.8 MB）。压缩保留语义不变（后写者胜 + 墓碑），
 * 只是把被后续版本取代的行去掉。
 *
 * 安全要求：
 *   - **先写临时文件再改名**（原子替换）—— 压缩过程中崩掉不能把日志毁掉；
 *   - 压缩后的行数必须 ≥ 唯一 id 数，否则宁可放弃（宁可不省空间，也不能丢记录）；
 *   - 压缩前等齐在途追加写（`flushSessionLogWrites`）。
 *
 * @returns 是否真的压缩了，以及压缩前后的行数
 */
export async function compactSessionLog(
  sessionId: string,
  options: { force?: boolean } = {},
): Promise<{ compacted: boolean; linesBefore: number; linesAfter: number }> {
  const force = options.force === true;
  const out = { compacted: false, linesBefore: 0, linesAfter: 0 };
  /**
   * ## 第 47 轮补：压缩**自己也要登记进"在途写"集合**，否则它会吃掉并发追加
   *
   * 原来的写法只做到"**开始前**等齐在途追加（`flushSessionLogWrites`）"，
   * 而压缩的读→写→改名跨越了两次 IPC await —— 这期间到达的追加写**不在**它等的集合里：
   *
   * ```text
   * 压缩: flush() 完成 ──► 读日志(await) ──► 写 .tmp(await) ──► rename 覆盖原文件
   * 追加:                          └─► appendFile 落进原文件 ──┘ ← 被 rename 覆盖，**永久丢失**
   * ```
   *
   * 触发时机很现实：维护是**应用完全可交互时**在后台跑的（`App.tsx` 的 `dbReady` 里那段
   * 浮空 async），而它会遍历所有行数 ≥200 的会话日志去压缩。用户恰好在那一刻发消息，
   * 那条消息就从**权威日志**里消失了（索引里还在，所以看不出问题 —— 直到索引被重建）。
   * 这正是本项目最在意的那类缺陷：**权威副本被"保护它的代码"弄丢**。
   *
   * 修法（最小且可验证）：
   * 1. 把这次压缩登记进 `pendingAppends`（名字没改，语义是"在途的日志写"）——
   *    那样**后到的**追加写会在 `appendSessionMessage` 里先等它（见那边的注释），
   *    于是"读→改名"这段窗口里不会再有新追加落进被覆盖的文件；
   * 2. 读到内容之后**再查一次**在途写：万一有追加在我们开始等之前就插进来了，
   *    这次压缩直接放弃（宁可不省空间，也不能丢一条消息）。
   */
  let self: Promise<unknown> | null = null;
  /**
   * 压缩自己也在在途表里（为了挡住后到的追加），查"别人"时要排掉自己。
   *
   * ⚠️ 第 68 轮：判据从"**全局**还有没有别的写在途"收窄成"**本会话**还有没有别的写在途"。
   * 前者会让压缩在"任何会话/自动保存有一次追加在途"时全部退让 —— 真机实测就是每个会话
   * 每次维护都在推迟（维护汇总永远 `日志压缩 0 个会话`），而压缩是日志**唯一**的体积控制手段。
   * 后者才是真正会与 rename 打架的那一类（同一个文件）。
   */
  const othersPending = () => {
    const mine = pendingAppendsBySession.get(sessionId);
    if (!mine) return false;
    return [...mine].some((p) => p !== self);
  };

  const task = (async () => {
    try {
      await flushSessionLogWrites();
      const path = await sessionLogPath(sessionId);
      /**
       * ## 第 68 轮：这里原来是 `try { raw = await readFile(path) } catch { return out }`
       *
       * 那条**裸 catch** 是本轮真机抓到的自锁：一份 600 MB 的会话日志在 `readFile` 的
       * 50 MB 护栏上恒抛错 → 直接 `return out`（"没压"）→ 维护汇总打印
       * `日志压缩 0 个会话`，**看起来像"没有需要压缩的"**，实际是"根本读不出来"。
       * 而压缩正是唯一能让日志变小、从而重新可读的机制 ⇒ 日志永远变小不了、永远读不出来。
       *
       * 现在：**分窗逐行**读（`forEachLogLine`，8 MB 一窗，整份文件不进 JS 堆），
       * 并且读失败**如实上报**（`reportPersistFailure`）——不再是"静默没压"。
       */
      const lastById = new Map<string, string>();
      /** delta 折叠后的完整消息；含 delta 的压缩必须写回这些快照，不能只留原始行。 */
      const foldedById = new Map<string, JsonlMessageRecord>();
      let linesBefore = 0;
      let hasDelta = false;
      let sessionDeleted = false;
      /** 第 94 波：压缩时也别把"粘在残尾后面的合法记录"丢掉 */
      let salvagedDuringCompact = 0;
      /**
       * WS4：**太大的日志不做渲染侧压缩**（见 `MAX_COMPACT_SOURCE_BYTES`）。
       * 判据来自第一窗就带回来的 `size`，不需要额外 stat，也不用把文件读完。
       */
      let tooLargeToCompact = false;
      try {
        await forEachLogLine(path, (line, meta) => {
          if (meta.size > MAX_COMPACT_SOURCE_BYTES) {
            tooLargeToCompact = true;
            return false; // 立刻停：一行都不再读（窗口本身 ≤8 MB，且不会再驻留）
          }
          if (!line.trim()) return;
          linesBefore++;
          try {
            const parsed = JSON.parse(line) as JsonlMessageRecord;
            if (isSessionLogDeltaRecord(parsed)) {
              hasDelta = true;
              const current = foldedById.get(parsed.messageId);
              if (current && !current.deleted && !isTerminalMessageStatus(current.status)) {
                const previous = parsed.field === "content" ? current.content : current.reasoning;
                foldedById.set(parsed.messageId, {
                  ...current,
                  [parsed.field]: (typeof previous === "string" ? previous : "") + parsed.text,
                });
              }
              return;
            }
            if (parsed && typeof parsed.id === "string") {
              if (isSessionTombstone(parsed)) sessionDeleted = true;
              lastById.set(parsed.id, line);
              foldedById.set(parsed.id, parsed);
            }
          } catch {
            /**
             * 坏了就**先试着抢救**：残尾粘住的那条是真实写入过的记录，
             * 而压缩是"读出来再整体覆盖写回"—— 在这里丢掉就是**永久**丢掉
             * （`linesAfter < linesBefore` 那道闸门看不见"一行里裹着一条"）。
             */
            const salvaged = salvageGluedRecord(line);
            if (salvaged) {
              lastById.set(salvaged.record.id, JSON.stringify(salvaged.record));
              foldedById.set(salvaged.record.id, salvaged.record);
              salvagedDuringCompact++;
            }
          }
        });
      } catch (e) {
        /*
         * 读不出来**不是"没什么可压"**：如实报，并说明后果（这份日志会一直是这个体积）。
         * `isFileMissingError`：还没有日志属于正常（无处可压），不报。
         */
        if (!isFileMissingError(e)) {
          reportPersistFailure(
            "sessionLog.compact",
            e,
            `会话 ${sessionId} 的日志**没有压缩**（读不出来）。日志是权威副本，` +
              `而压缩是它唯一的体积控制手段 ⇒ 它会一直是这个体积（不会被误删，但也不会变小）。`,
          );
        }
        return out;
      }
      if (tooLargeToCompact) {
        /**
         * ## WS4：压缩**必须**也有内存上界
         *
         * 压缩的语义是"读出全部行 → 重写"，所以它天然要把整份日志留在 JS 堆里
         * （`lastById` 存原始行、`foldedById` 存解析后的记录，峰值约为文件体积的 2–3 倍）。
         * 一份 400 MB 的日志（= 一次大会话的工具结果）在这里就是**几百 MB 到 1 GB 的峰值**，
         * 而压缩是每次启动维护都会跑的步骤 —— 这正是本计划要消灭的 OOM 形态。
         *
         * 所以超过 `MAX_COMPACT_SOURCE_BYTES` 的日志**本次不压**：
         * - 不读全文（第一窗就停，见上面的 `return false`）；
         * - 如实留痕（每个会话每个进程只提醒一次，避免每次启动刷同一行）；
         * - 不写任何东西（原文件保持原样，绝不半途覆盖）。
         *
         * 这不是"静默跳过"：日志会明确说出"为什么没压"，与"没有可压的"分得开。
         * 分页读取（`readSessionMessages` 的 8 MB 分窗）不受影响 —— 大日志仍然**读得出来**。
         */
        out.linesBefore = linesBefore;
        if (!compactTooLargeWarned.has(sessionId)) {
          compactTooLargeWarned.add(sessionId);
          if (compactTooLargeWarned.size > COMPACT_TOO_LARGE_WARNED_MAX) {
            const oldest = compactTooLargeWarned.values().next().value;
            if (oldest !== undefined) compactTooLargeWarned.delete(oldest);
          }
          console.warn(
            `[SessionJSONL] 会话 ${sessionId} 的日志超过渲染侧压缩上限 ` +
              `（${formatBytes(MAX_COMPACT_SOURCE_BYTES)}），本次**跳过压缩**（不把全文读进内存）—— ` +
              `日志仍可正常分页读取；这是有意的内存保护，不是「没有可压的」`,
          );
        }
        return out;
      }
      if (hasDelta) {
        if (othersPending()) return out;
        if (sessionDeleted) {
          console.warn(`[SessionJSONL] 会话 ${sessionId} 已删除，跳过 delta 折叠压缩`);
          return out;
        }
        out.linesBefore = linesBefore;
        if (!force && linesBefore < MIN_LOG_LINES_TO_COMPACT) return out;
        const records = [...foldedById.values()].filter((record) => !isSessionTombstone(record));
        out.linesAfter = records.length;
        if (out.linesAfter === 0 || out.linesAfter >= linesBefore) return out;
        const tmp = `${path}.tmp`;
        await writeFile(tmp, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
        await renameFile(tmp, path);
        out.compacted = true;
        console.log(
          `[SessionJSONL] 会话 ${sessionId} 日志折叠压缩：${out.linesBefore} 行 → ${out.linesAfter} 行（delta 已折进快照）`,
        );
        return out;
      }
      /**
       * 读完之后再查一次：这段时间里若有**本会话的**追加写登记进来，它写的是我们手里
       * 这份内容之后的部分，而 rename 会把它的成果覆盖掉 —— 所以放弃这次压缩。
       *
       * ⚠️ 必须排掉自己（`othersPending`）：压缩为了挡住后到的追加，会把自己也登记进
       * 在途表（见函数尾）。若这里查的是裸集合大小，它永远 > 0，
       * 压缩就**永远不会执行** —— 这个自锁是我第一版写出来的，`SLOG-10` 当场抓到。
       *
       * ⚠️ 第 68 轮再修一次（方向不同）：判据**只认本会话**。原来认全局，
       * 于是"别的会话有一次自动保存在途"就能让本会话的压缩永远退让。
       * 真机取证见 `pendingAppendsBySession` 的注释：8 个会话、每次维护全部推迟。
       */
      if (othersPending()) {
        console.log(
          `[SessionJSONL] 会话 ${sessionId} 日志压缩推迟：读到内容后本会话仍有 ` +
            `${pendingAppendCount(sessionId) - 1} 条追加在途（宁可不压，也不丢消息）`,
        );
        return out;
      }
      out.linesBefore = linesBefore;
      if (!force && linesBefore < MIN_LOG_LINES_TO_COMPACT) return out;

      out.linesAfter = lastById.size;
      /**
       * 安全性检查：压缩只应减少"被取代的旧行"，不能少于唯一 id 数。
       *
       * ⚠️ 第 94 波的补充说明（不是改判据，是把边界写清）：这道闸门只比**行数**，
       * 所以它**看不见**"一行坏行里裹着一条合法记录" —— 那种丢失由
       * `salvageGluedRecord` 在上面的读循环里挡住（救回来的会作为一行写回）。
       */
      if (out.linesAfter === 0 || out.linesAfter >= linesBefore) return out;
      if (salvagedDuringCompact > 0) {
        console.warn(
          `[SessionJSONL] 会话 ${sessionId} 压缩时从坏行里**救回**了 ${salvagedDuringCompact} 条记录` +
            `（残尾粘住了下一条；不救就会被这次覆盖写永久删掉）`,
        );
      }

      const tmp = `${path}.tmp`;
      await writeFile(tmp, [...lastById.values()].join("\n") + "\n");
      await renameFile(tmp, path);
      out.compacted = true;
      console.log(
        `[SessionJSONL] 会话 ${sessionId} 日志压缩：${out.linesBefore} 行 → ${out.linesAfter} 行（后写者胜语义不变）`,
      );
      return out;
    } catch (e) {
      console.warn("[SessionJSONL] 日志压缩失败（保留原文件）:", e);
      return out;
    }
  })();
  self = task;
  trackPendingAppend(sessionId, task as unknown as Promise<void>);
  return task;
}

/** 行数低于这个值不值得压缩 */
const MIN_LOG_LINES_TO_COMPACT = 200;

/**
 * 渲染侧压缩的**源文件字节上限**（WS4）。
 *
 * 压缩 = 读出全部行再整体重写，峰值约为文件体积的 2–3 倍（`lastById` 存原始行、
 * `foldedById` 存解析后的记录）。会话日志出现过 600 MB 的形态，而那正是
 * "滚动历史把渲染进程顶到 4.1 GB"的同一种病 —— 所以给压缩设一条硬上限：
 * 超过它**本次不压**，宁可不省空间，也不把全文读进渲染进程。
 *
 * ## 为什么是 64 MB（而不是更小）
 *
 * `session-log-large-file.test.ts` 钉住了一条既有契约：**刚超过整读护栏（50 MB）的日志
 * 必须仍然压得下去** —— 压缩是权威日志唯一的体积控制手段，读得出来却永远压不了
 * 就是那个"日志压缩 0 个会话"的自锁。64 MB 在保留这条契约的同时把峰值压到
 * ≈ 130–190 MB（仍在本计划给渲染进程留的预算内）。
 *
 * 更大的日志（真机 600 MB 那种）不在渲染侧压缩：**读**仍然走 8 MB 分窗，不受影响；
 * 只是不再为了省空间把全文搬进 JS 堆。这个取舍写在返回路径的日志里（不是静默跳过）。
 */
export const MAX_COMPACT_SOURCE_BYTES = 64 * 1024 * 1024;

/** 已提醒过「日志太大、跳过压缩」的会话（有界；每个会话每进程只提醒一次） */
const compactTooLargeWarned = new Set<string>();
const COMPACT_TOO_LARGE_WARNED_MAX = 128;

/**
 * 把单会话日志中的 delta 折成 v1 快照（一次迁移/维护用）。
 *
 * 与普通压缩的区别：
 * - 不要求 >=200 行；
 * - 只在确实有 delta 时改写，纯 v1 日志不动；
 * - 失败/墓碑/并发追加由 compactSessionLog 的既有安全路径处理。
 */
export async function migrateSessionLogToSnapshots(sessionId: string): Promise<{
  migrated: boolean;
  deltaLines: number;
  linesBefore: number;
  linesAfter: number;
}> {
  const scan = await scanSessionLogRecords(sessionId);
  const deltaLines = scan.entries.filter((entry) => entry.kind === "delta").length;
  if (deltaLines === 0) {
    return { migrated: false, deltaLines: 0, linesBefore: 0, linesAfter: 0 };
  }
  const result = await compactSessionLog(sessionId, { force: true });
  return { migrated: result.compacted, deltaLines, ...result };
}

/** 把所有含 delta 的会话日志折成快照；返回逐会话结果，不隐去失败。 */
export async function migrateAllSessionLogsToSnapshots(): Promise<{
  sessions: number;
  migrated: number;
  unmigrated: Array<{ sessionId: string; deltaLines: number }>;
  failed: Array<{ sessionId: string; error: string }>;
}> {
  const ids = await listSessionLogs();
  let migrated = 0;
  const unmigrated: Array<{ sessionId: string; deltaLines: number }> = [];
  const failed: Array<{ sessionId: string; error: string }> = [];
  for (const sessionId of ids) {
    try {
      const result = await migrateSessionLogToSnapshots(sessionId);
      if (result.migrated) migrated++;
      else if (result.deltaLines > 0) unmigrated.push({ sessionId, deltaLines: result.deltaLines });
    } catch (e) {
      failed.push({ sessionId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { sessions: ids.length, migrated, unmigrated, failed };
}

/** 测试用：直接写一份日志文件 */
export async function __writeSessionLogForTests(sessionId: string, lines: string[]): Promise<void> {
  await writeFile(await sessionLogPath(sessionId), lines.join("\n") + "\n");
}

// ==========================================================================
// v2 日志 / projector 数据契约（Phase 2 staging；尚未切生产写入）
// ==========================================================================

/**
 * v2 是 `delta + snapshot` 的**纯数据契约**，当前生产仍写 v1 全量快照。
 *
 * 为什么不直接改 `LINE_VERSION`：v1 读取器不认 v2；在 projector、迁移和回滚
 * 都验证通过前，生产写 v2 会让旧版本读不到会话。这里先把折叠/迁移做成
 * 可测试的纯函数，接入时只替换写入器，读取器已经有明确语义。
 */
export const SESSION_LOG_V2_VERSION = 2;

export type SessionLogV2DeltaField = "content" | "reasoning";

export type SessionLogV2Record =
  | {
      v: typeof SESSION_LOG_V2_VERSION;
      kind: "snapshot";
      seq: number;
      message: JsonlMessageRecord;
    }
  | {
      v: typeof SESSION_LOG_V2_VERSION;
      kind: "delta";
      seq: number;
      sessionId: string;
      messageId: string;
      field: SessionLogV2DeltaField;
      text: string;
    }
  | {
      v: typeof SESSION_LOG_V2_VERSION;
      kind: "patch";
      seq: number;
      sessionId: string;
      messageId: string;
      patch: Partial<JsonlMessageRecord>;
    }
  | {
      v: typeof SESSION_LOG_V2_VERSION;
      kind: "tombstone";
      seq: number;
      sessionId: string;
      messageId: string;
    };

export interface SessionLogV2Projection {
  messages: JsonlMessageRecord[];
  /** 已消费的最大 seq；空日志为 0。 */
  cursor: number;
}

function isFiniteSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isV2Record(value: unknown): value is SessionLogV2Record {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  if (rec.v !== SESSION_LOG_V2_VERSION || !isFiniteSeq(rec.seq)) return false;
  switch (rec.kind) {
    case "snapshot":
      return !!rec.message && typeof (rec.message as { id?: unknown }).id === "string";
    case "delta":
      return (
        typeof rec.sessionId === "string" &&
        typeof rec.messageId === "string" &&
        (rec.field === "content" || rec.field === "reasoning") &&
        typeof rec.text === "string"
      );
    case "patch":
      return typeof rec.sessionId === "string" && typeof rec.messageId === "string" && !!rec.patch;
    case "tombstone":
      return typeof rec.sessionId === "string" && typeof rec.messageId === "string";
    default:
      return false;
  }
}

function cloneLogRecord(record: JsonlMessageRecord): JsonlMessageRecord {
  return { ...record };
}

/**
 * 把 v1 全量快照日志压成 v2 snapshot 序列。
 *
 * 这是**一次性迁移**的纯函数部分：同 id 后写者胜，墓碑保留为 tombstone。
 * 不修改原数组，不读写磁盘；调用方负责把结果写到新文件并校验。
 */
export function compactLegacySessionLogToV2(
  records: readonly (JsonlMessageRecord & { deleted?: boolean })[],
): SessionLogV2Record[] {
  const lastById = new Map<string, JsonlMessageRecord & { deleted?: boolean }>();
  for (const record of records) {
    if (record && typeof record.id === "string") lastById.set(record.id, record);
  }
  let seq = 0;
  const out: SessionLogV2Record[] = [];
  for (const record of lastById.values()) {
    seq += 1;
    if (record.deleted) {
      out.push({
        v: SESSION_LOG_V2_VERSION,
        kind: "tombstone",
        seq,
        sessionId: record.sessionId,
        messageId: record.id,
      });
      continue;
    }
    out.push({
      v: SESSION_LOG_V2_VERSION,
      kind: "snapshot",
      seq,
      message: cloneLogRecord(record),
    });
  }
  return out;
}

/**
 * 折叠 v2 日志。记录按 seq 排序；非法/低版本记录被忽略（由调用方诊断计数）。
 *
 * 缺 snapshot 的 delta 不猜默认正文——直接跳过，避免把损坏日志折叠成
 * “看起来正常”的空消息。
 */
export function foldSessionLogV2(records: readonly unknown[]): SessionLogV2Projection {
  const valid = records
    .filter(isV2Record)
    .map((record, index) => ({ record, index }))
    .sort((a, b) => a.record.seq - b.record.seq || a.index - b.index);

  const byId = new Map<string, JsonlMessageRecord>();
  let cursor = 0;
  for (const { record } of valid) {
    cursor = Math.max(cursor, record.seq);
    if (record.kind === "snapshot") {
      byId.set(record.message.id, cloneLogRecord(record.message));
      continue;
    }
    if (record.kind === "tombstone") {
      byId.delete(record.messageId);
      continue;
    }
    const current = byId.get(record.messageId);
    if (!current) continue;
    if (record.kind === "delta") {
      if (isTerminalMessageStatus(current.status)) continue;
      const previous = record.field === "content" ? current.content : current.reasoning;
      byId.set(record.messageId, {
        ...current,
        [record.field]: (typeof previous === "string" ? previous : "") + record.text,
      });
    } else {
      byId.set(record.messageId, { ...current, ...record.patch, id: record.messageId });
    }
  }

  return { messages: [...byId.values()], cursor };
}

/**
 * 增量折叠：只消费 `seq > projection.cursor` 的记录。
 *
 * projector 用这个语义做幂等重放：崩溃后从 checkpoint 再跑一遍，
 * 已消费的 seq 不会再叠加一次 delta。
 */
export function foldSessionLogV2Incremental(
  records: readonly unknown[],
  projection: SessionLogV2Projection,
): SessionLogV2Projection {
  const after = projection.cursor;
  const byId = new Map(projection.messages.map((message) => [message.id, cloneLogRecord(message)]));
  const valid = records
    .filter(isV2Record)
    .filter((record) => record.seq > after)
    .map((record, index) => ({ record, index }))
    .sort((a, b) => a.record.seq - b.record.seq || a.index - b.index);

  let cursor = after;
  for (const { record } of valid) {
    cursor = Math.max(cursor, record.seq);
    if (record.kind === "snapshot") {
      byId.set(record.message.id, cloneLogRecord(record.message));
      continue;
    }
    if (record.kind === "tombstone") {
      byId.delete(record.messageId);
      continue;
    }
    const current = byId.get(record.messageId);
    if (!current) continue;
    if (record.kind === "delta") {
      if (isTerminalMessageStatus(current.status)) continue;
      const previous = record.field === "content" ? current.content : current.reasoning;
      byId.set(record.messageId, {
        ...current,
        [record.field]: (typeof previous === "string" ? previous : "") + record.text,
      });
    } else {
      byId.set(record.messageId, { ...current, ...record.patch, id: record.messageId });
    }
  }

  return { messages: [...byId.values()], cursor };
}

/** 空 projector 状态。 */
export function emptySessionLogV2Projection(): SessionLogV2Projection {
  return { messages: [], cursor: 0 };
}

/**
 * 增量 projector 的最小内存实现。
 *
 * 生产 projector 以后把同一套 `feed()` 结果写进 content/search 读模型；
 * 这里先固定“幂等 + cursor”语义，避免每个消费者各写一份折叠逻辑。
 */
export class SessionLogV2Projector {
  private projection: SessionLogV2Projection = emptySessionLogV2Projection();

  get cursor(): number {
    return this.projection.cursor;
  }

  snapshot(): SessionLogV2Projection {
    return {
      messages: this.projection.messages.map(cloneLogRecord),
      cursor: this.projection.cursor,
    };
  }

  feed(records: readonly unknown[]): SessionLogV2Projection {
    this.projection = foldSessionLogV2Incremental(records, this.projection);
    return this.snapshot();
  }

  reset(): void {
    this.projection = emptySessionLogV2Projection();
  }
}

export interface LegacyV2MigrationMismatch {
  messageId: string;
  field: string;
  legacy: unknown;
  v2: unknown;
}

export interface LegacyV2MigrationVerification {
  ok: boolean;
  compared: number;
  mismatches: LegacyV2MigrationMismatch[];
}

function comparableValue(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value);
  }
}

/**
 * 一次性迁移的离线验收：v1 最终状态 vs v2 折叠结果逐字段比较。
 *
 * 这是 runbook 第 3 步的纯函数核心；不写盘、不切读。
 */
export function verifyLegacySessionLogMigration(
  records: readonly (JsonlMessageRecord & { deleted?: boolean })[],
): LegacyV2MigrationVerification {
  const legacy = new Map<string, JsonlMessageRecord & { deleted?: boolean }>();
  for (const record of records) {
    if (record && typeof record.id === "string") legacy.set(record.id, record);
  }
  const folded = foldSessionLogV2(compactLegacySessionLogToV2(records));
  const v2ById = new Map(folded.messages.map((message) => [message.id, message]));
  const mismatches: LegacyV2MigrationMismatch[] = [];
  const fields = [
    "content",
    "reasoning",
    "role",
    "timestamp",
    "model",
    "status",
    "toolCalls",
    "generatedFiles",
    "retrievedSources",
    "attachments",
    "metadata",
    "hidden",
    "trimmed",
  ] as const;

  for (const [id, record] of legacy) {
    if (record.deleted) {
      if (v2ById.has(id)) {
        mismatches.push({ messageId: id, field: "deleted", legacy: true, v2: false });
      }
      continue;
    }
    const migrated = v2ById.get(id);
    if (!migrated) {
      mismatches.push({ messageId: id, field: "presence", legacy: true, v2: false });
      continue;
    }
    for (const field of fields) {
      const before = comparableValue((record as unknown as Record<string, unknown>)[field]);
      const after = comparableValue((migrated as unknown as Record<string, unknown>)[field]);
      if (before !== after) {
        mismatches.push({ messageId: id, field, legacy: before, v2: after });
      }
    }
  }

  return { ok: mismatches.length === 0, compared: legacy.size, mismatches };
}

export interface SessionLogV2FileVerification extends LegacyV2MigrationVerification {
  sessionId: string;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
  deltaLines: number;
}

/**
 * 真实日志的离线迁移验收：扫描原始 JSONL，逐字段比较 v1 最终状态与 v2 折叠结果。
 *
 * 只读；不写临时文件、不切读。runbook 的 shadow/迁移 gate 调用它。
 */
export async function verifySessionLogV2Migration(
  sessionId: string,
): Promise<SessionLogV2FileVerification> {
  const scan = await scanSessionLogRecords(sessionId);
  const deltaLines = scan.entries.filter((entry) => entry.kind === "delta").length;
  const verification = verifyLegacySessionLogMigration(
    scan.records as Array<JsonlMessageRecord & { deleted?: boolean }>,
  );
  if (deltaLines > 0) {
    verification.mismatches.push({
      messageId: "*",
      field: "delta",
      legacy: deltaLines,
      v2: 0,
    });
    verification.ok = false;
  }
  return {
    ...verification,
    sessionId,
    skippedLines: scan.skippedLines,
    tornTailLines: scan.tornTailLines,
    salvagedLines: scan.salvagedLines,
    deltaLines,
  };
}

/* ─────────────────────────── 流式逐条读取（2026-12，Agent L） ─────────────────────────── */

/**
 * ## 为什么要这一组 API（残余缺口的根因）
 *
 * 会话日志会随对话长到几百 MB（真机 600 MB）。读它的**唯一**低层原语是 `forEachLogLine`
 * （8 MB 分窗、永不整读），但所有上层读者都在**把它拼回一个大数组**：
 *
 * | 读者 | 形态 | 后果 |
 * | --- | --- | --- |
 * | `readSessionMessages` | `records[]` + `entries[]` + `byId` Map | 峰值 ≈ 日志体积 ×2–3 |
 * | `hydrateSessionLog` | 先 `readSessionMessages` 再截尾 | >64 MiB 时**直接放弃**（界面「读不到」） |
 * | `rebuildIndexFromSessionLogs` | 所有会话的 `messages[]` 同时驻留 | 建索引时 OOM |
 *
 * 这一组把"逐条"这件事暴露给上层：**按批回调**，批大小有硬上限，
 * 调用方在任何时刻只持有一批（≤ `SESSION_LOG_BATCH_MAX` 条）。
 * 文件本身的读取仍然是 `forEachLogLine` 的 8 MB 分窗 —— 整份日志永不进 JS 堆。
 *
 * ## 语义（与 `readSessionMessages` 逐条一致，这是硬要求）
 *
 * - 快照行：**后写者胜**（同一 id 多行时只交最后一行）；
 * - 墓碑行（`deleted` 真值）：该 id **从消息集合里删掉**，并以 `tombstones` 交给消费方
 *   （索引重建必须能把库里的行删掉，否则"删过的消息"在重建后复活）；
 * - delta 行：折叠回它之前的那条快照（`content`/`reasoning` 追加；
 *   快照状态是终态时不折叠 —— 与 `readSessionMessages` 同一判据）；
 * - 坏行：跳过并计数；残尾 `/` 残尾粘连抢救与 `readSessionMessages` 同一套规则；
 * - 行格式版本高于本进程：**照原样抛出** `SessionLogVersionError`（读不了 ≠ 没有内容）。
 */

/** 一批默认多少条 */
export const SESSION_LOG_BATCH_DEFAULT = 200;
/** 一批硬上限（与引擎 `messages.upsert_index` 的调用节奏、`MAX_MESSAGE_PAGE_LIMIT` 同一量级） */
export const SESSION_LOG_BATCH_MAX = 500;
/** 尾部窗口默认保留多少条（hydrate 的缓存形态；与 `MAX_LOG_MESSAGES_PER_SESSION` 同值） */
export const SESSION_LOG_TAIL_DEFAULT = 500;

/** 一批：折叠后的快照记录 + 必须从索引里删掉的墓碑 id */
export interface SessionLogBatch {
  records: JsonlMessageRecord[];
  tombstones: string[];
}

export interface SessionLogBatchOptions {
  /** 每批最多几条（默认 200，硬上限 500） */
  batchSize?: number;
}

export interface SessionLogBatchResult {
  /** 读取是否成功（false = `error` 非空；文件不存在算 readable=true + 0 条） */
  readable: boolean;
  error: Error | null;
  /** 日志里**活着的**消息数（去重、去墓碑之后） */
  totalCount: number;
  /** 实际回调了几批 */
  batches: number;
  /** 实际交出去的记录条数 */
  delivered: number;
  /** 实际交出去的墓碑 id 数 */
  tombstones: number;
  /** 非空行数（诊断；不是消息数） */
  lines: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
  /** 日志文件字节数（0 = 空文件 / 未知） */
  size: number;
}

/** `forEachLogLine` 的 async 迭代器版本：批回调要 `await`，而它的回调是同步的 */
async function* iterateLogLines(
  path: string,
): AsyncGenerator<{ line: string; unterminated: boolean; size: number }> {
  let offset = 0;
  let size = 0;
  for (;;) {
    const w = await readTextWindow(path, offset, LOG_READ_WINDOW_BYTES);
    if (w.size > size) size = w.size;
    if (w.text) {
      const parts = w.text.split("\n");
      const last = parts.length - 1;
      const endsWithNewline = w.text.endsWith("\n");
      for (let i = 0; i < parts.length; i++) {
        if (i === last && parts[i] === "") continue;
        yield { line: parts[i], unterminated: w.eof && i === last && !endsWithNewline, size };
      }
    }
    offset = w.nextOffset;
    if (w.eof) break;
    if (!w.text && !w.eof) {
      throw new Error(`E_WINDOW_NO_PROGRESS: read_text_window 在 offset=${offset} 处既未读到内容也未到末尾`);
    }
  }
}

type ParsedLogLine =
  | { kind: "snapshot"; record: JsonlMessageRecord }
  | { kind: "salvaged"; record: JsonlMessageRecord }
  | { kind: "delta"; record: SessionLogDeltaRecord }
  | { kind: "bad"; torn: boolean }
  | { kind: "skip" };

/**
 * 一条原始行 → 语义类型。**与 `scanSessionLogRecords` 同一套规则**（版本、delta、残尾抢救）。
 *
 * 抽成一份是为了让流式路径与既有读路径不会各自漂移：这个文件里 `hidden` / 附件 /
 * `metadata` 都因为"两条路径各写一份"丢过数据。
 */
function parseSessionLogLine(line: string, unterminated: boolean): ParsedLogLine {
  const trimmed = line.trim();
  if (!trimmed) return { kind: "skip" };
  let parsed: JsonlMessageRecord | null = null;
  try {
    parsed = JSON.parse(trimmed) as JsonlMessageRecord;
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof (parsed as JsonlMessageRecord).id !== "string") {
    if (isSessionLogDeltaRecord(parsed)) {
      assertReadableLogVersion(parsed);
      return { kind: "delta", record: parsed };
    }
    const salvaged = salvageGluedRecord(trimmed);
    if (salvaged) {
      assertReadableLogVersion(salvaged.record);
      return { kind: "salvaged", record: salvaged.record };
    }
    return { kind: "bad", torn: unterminated };
  }
  assertReadableLogVersion(parsed);
  return { kind: "snapshot", record: parsed };
}

/**
 * 流式读一份会话日志，**按批**回调（重建索引的唯一入口）。
 *
 * ## 两遍扫描，两遍都只留"id 级"簿记
 *
 * 第 1 遍只读**行首**（`v` / `id` / `kind` / `deleted`，512 字符以内）：
 * 得到每个 id 的**最后一条快照序号**、它是不是墓碑、以及最后一条 delta 的序号。
 * 簿记是 `Map<id, number>` + `Set<id>` —— 与正文体积无关（20k 条消息 ≈ 几百 KB）。
 *
 * 第 2 遍按同样的序号前进，**只对"最后一条快照"整行解析**（被后续版本取代的旧行
 * 一个字节都不解析）；需要 delta 折叠的 id（`lastDeltaSeq > lastSnapshotSeq`，
 * 即"流式中途崩溃"那一小撮）才在内存里攥着它自己的那一条记录，读完立刻交出去。
 *
 * 于是**常驻 = 一批记录（≤500 条）+ id 簿记**，与日志体积无关。
 *
 * ## 幂等 / 墓碑 / 工具调用
 *
 * - 幂等：同一份日志读两遍得到同样的批次序列，消费方 `upsert` 天然覆盖；
 * - 墓碑：最后一条记录是墓碑的 id 进 `tombstones`，消费方必须删索引行；
 * - 工具调用：`records[i].toolCalls` 原样带出（消费方写 `messages.upsert_index` 的
 *   `tool_calls` 参数即可），不在本函数里做任何投影。
 *
 * @throws {SessionLogVersionError} 行格式版本高于本进程（与 `readSessionMessages` 一致：
 *   读不了要大声说，不能当成"没有内容"）
 */
export async function forEachSessionMessageBatch(
  sessionId: string,
  onBatch: (batch: SessionLogBatch) => void | Promise<void>,
  options: SessionLogBatchOptions = {},
): Promise<SessionLogBatchResult> {
  const batchSize = Math.max(
    1,
    Math.min(SESSION_LOG_BATCH_MAX, Math.floor(Number(options.batchSize) || SESSION_LOG_BATCH_DEFAULT)),
  );
  const result: SessionLogBatchResult = {
    readable: true,
    error: null,
    totalCount: 0,
    batches: 0,
    delivered: 0,
    tombstones: 0,
    lines: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
    size: 0,
  };
  const path = await sessionLogPath(sessionId);

  /* ---------- 第 1 遍：id 级簿记（不解析正文） ---------- */
  const lastSnapshotSeq = new Map<string, number>();
  const lastSnapshotDeleted = new Set<string>();
  const lastDeltaSeq = new Map<string, number>();
  let seq = 0;
  try {
    for await (const { line, unterminated, size } of iterateLogLines(path)) {
      if (size > result.size) result.size = size;
      if (!line.trim()) continue;
      result.lines++;
      /**
       * 快路径：行首能判出类型就不整行解析（大工具结果行是主要收益）。
       * 三种形态**不能**信任行首，一律交给慢路径（与 `scanSessionLogLiveIds` 同一条理由）：
       * 残尾 / 行尾不是 `}`（尾随垃圾）/ 嵌着第二条记录开头（残尾粘连）。
       */
      const header =
        unterminated || line[line.length - 1] !== "}" || hasEmbeddedRecordStart(line)
          ? null
          : parseLogLineHeader(line);
      if (header) {
        if (header.version > LINE_VERSION) throw new SessionLogVersionError(header.version);
        const at = ++seq;
        if (header.delta) {
          // delta 行很小（只有 seq/messageId/field/text），整行解析不构成峰值
          try {
            const parsed = JSON.parse(line) as unknown;
            if (isSessionLogDeltaRecord(parsed)) lastDeltaSeq.set(parsed.messageId, at);
          } catch {
            /* 坏行：第 2 遍不认它（集合语义不受影响），统计也不在这里重复计 */
          }
          continue;
        }
        if (header.id === null) continue;
        lastSnapshotSeq.set(header.id, at);
        if (fastHeaderDeleted(line)) lastSnapshotDeleted.add(header.id);
        else lastSnapshotDeleted.delete(header.id);
        continue;
      }
      const parsed = parseSessionLogLine(line, unterminated);
      const at = ++seq;
      if (parsed.kind === "snapshot" || parsed.kind === "salvaged") {
        if (parsed.kind === "salvaged") result.salvagedLines++;
        lastSnapshotSeq.set(parsed.record.id, at);
        if (parsed.record.deleted) lastSnapshotDeleted.add(parsed.record.id);
        else lastSnapshotDeleted.delete(parsed.record.id);
      } else if (parsed.kind === "delta") {
        lastDeltaSeq.set(parsed.record.messageId, at);
      } else if (parsed.kind === "bad") {
        if (parsed.torn) result.tornTailLines++;
        else result.skippedLines++;
      }
    }
  } catch (e) {
    if (e instanceof SessionLogVersionError) throw e;
    if (!isFileMissingError(e)) {
      result.readable = false;
      result.error = e instanceof Error ? e : new Error(String(e));
      return result;
    }
    // 文件不存在 = 这个会话还没有日志（新会话 / 老会话未回填）⇒ 0 条是定论
    return result;
  }

  /** 需要 delta 折叠的 id：最后一条 delta 在最后一条快照**之后**（流式中途 / 写失败重锚） */
  const needsFold = new Set<string>();
  for (const [id, deltaSeq] of lastDeltaSeq) {
    const snapshotSeq = lastSnapshotSeq.get(id);
    if (snapshotSeq !== undefined && deltaSeq > snapshotSeq) needsFold.add(id);
  }
  result.totalCount = lastSnapshotSeq.size - lastSnapshotDeleted.size;

  /* ---------- 第 2 遍：只解析"最后一条快照"，按批回调 ---------- */
  let batch: SessionLogBatch = { records: [], tombstones: [] };
  const flush = async (): Promise<void> => {
    if (batch.records.length === 0 && batch.tombstones.length === 0) return;
    const current = batch;
    batch = { records: [], tombstones: [] };
    result.batches++;
    result.delivered += current.records.length;
    result.tombstones += current.tombstones.length;
    await onBatch(current);
  };
  /** 有 delta 需要折叠的记录（通常只有"正在流式"的那一两条） */
  const fold = new Map<string, JsonlMessageRecord>();

  let seq2 = 0;
  for await (const { line, unterminated } of iterateLogLines(path)) {
    if (!line.trim()) continue;
    const header =
      unterminated || line[line.length - 1] !== "}" || hasEmbeddedRecordStart(line)
        ? null
        : parseLogLineHeader(line);
    if (header && header.delta) {
      ++seq2;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (isSessionLogDeltaRecord(parsed) && needsFold.has(parsed.messageId)) {
          const current = fold.get(parsed.messageId);
          if (current && !isTerminalMessageStatus(current.status)) {
            const previous = parsed.field === "content" ? current.content : current.reasoning;
            fold.set(parsed.messageId, {
              ...current,
              [parsed.field]: (typeof previous === "string" ? previous : "") + parsed.text,
            });
          }
        }
      } catch {
        /* 坏 delta 行：与第 1 遍同一处置 */
      }
      continue;
    }
    if (header && header.id !== null) {
      const at = ++seq2;
      if (lastSnapshotSeq.get(header.id) !== at) continue;
      if (lastSnapshotDeleted.has(header.id)) {
        batch.tombstones.push(header.id);
      } else {
        let record: JsonlMessageRecord | null = null;
        try {
          record = JSON.parse(line) as JsonlMessageRecord;
        } catch {
          record = null;
        }
        if (record && typeof record.id === "string") {
          if (needsFold.has(record.id)) fold.set(record.id, record);
          else batch.records.push(record);
        }
      }
      if (batch.records.length >= batchSize || batch.tombstones.length >= batchSize) await flush();
      continue;
    }
    const parsed = parseSessionLogLine(line, unterminated);
    ++seq2;
    if (parsed.kind === "delta") {
      if (!needsFold.has(parsed.record.messageId)) continue;
      const current = fold.get(parsed.record.messageId);
      if (current && !isTerminalMessageStatus(current.status)) {
        const previous = parsed.record.field === "content" ? current.content : current.reasoning;
        fold.set(parsed.record.messageId, {
          ...current,
          [parsed.record.field]: (typeof previous === "string" ? previous : "") + parsed.record.text,
        });
      }
      continue;
    }
    if (parsed.kind !== "snapshot" && parsed.kind !== "salvaged") continue;
    const id = parsed.record.id;
    // 只有"最后一条快照"才是这个 id 的当前状态（被取代的旧行不交出去）
    if (lastSnapshotSeq.get(id) !== seq2) continue;
    if (lastSnapshotDeleted.has(id)) {
      batch.tombstones.push(id);
    } else if (needsFold.has(id)) {
      fold.set(id, parsed.record);
    } else {
      batch.records.push(parsed.record);
    }
    if (batch.records.length >= batchSize || batch.tombstones.length >= batchSize) await flush();
  }

  for (const record of fold.values()) batch.records.push(record);
  await flush();
  return result;
}

/** 尾部窗口读取的结果（hydrate 的唯一数据源；`readable:false` 时 `messages` 无意义） */
export interface SessionLogTailResult {
  readable: boolean;
  error: Error | null;
  /** 尾部窗口（≤ `maxMessages` 条，按"最后一次出现"去重；文件序） */
  messages: JsonlMessageRecord[];
  /**
   * 日志里**活着的**消息数（去重、去墓碑后）。
   *
   * ⚠️ **只有 `complete === true`（尾部窗口真的覆盖了整份日志）时才是确切值**；
   * 否则是 `null` —— 不知道就是不知道，**绝不能把窗口条数冒充总数**。
   *
   * 为什么允许 `null`：500k 行 / 201 MB 的日志如果为了一个数字整扫一遍，打开会话会阻塞
   * 34.8 s（2026-12 的 500k 单会话 soak 实测）。调用方应当改用 O(1) 的索引计数
   * （`messages.count`）；索引也不可用时，把"未知"如实暴露给 UI/维护，而不是编一个数。
   */
  totalCount: number | null;
  /**
   * 全量活 id（FTS `keep_ids` 用）。
   *
   * 只在 `complete === true` **且** `collectIds:true` 时给出；否则 `null`
   * （不完整的窗口拿不到全量 id，编一份只会让 `fts.rebuild` 把未驻留历史当孤儿删掉）。
   */
  liveIds: string[] | null;
  /** 尾部窗口是否被截断（= 还有更早的消息没进窗口） */
  truncated: boolean;
  /** 尾部窗口是否覆盖整份日志（从字节 0 读到 EOF）。false ⇒ `totalCount` / `liveIds` 不可知 */
  complete: boolean;
  /**
   * 窗口里因"基准快照在窗口之外"而**无法折叠**的 delta 数。
   *
   * 这些 delta 对应的消息**不会**被伪造进窗口（宁可少一条，也不编内容）；
   * `unresolvedDeltas > 0` 时这份窗口必然是 partial（`truncated` 同时为 true）。
   */
  unresolvedDeltas: number;
  /** 本次读取实际经由 `read_text_window` 读到的字节数（诊断/判据；size 探测不读字节） */
  bytesRead: number;
  /** 尾部窗口的起始字节偏移（0 = 覆盖到文件开头） */
  tailStart: number;
  size: number;
  /** 非空行数（**只统计本次读到的尾部窗口**，不是整份日志；诊断用） */
  lines: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
}

export interface SessionLogTailOptions {
  /** 窗口最多保留几条（默认 `SESSION_LOG_TAIL_DEFAULT`） */
  maxMessages?: number;
  /** 是否带回全量活 id（仅在窗口覆盖整份日志时可用） */
  collectIds?: boolean;
  /**
   * 尾部读取的字节预算（默认 `SESSION_LOG_TAIL_MAX_BYTES`）。
   *
   * 只为测试/调参暴露：预算用尽仍不够 `maxMessages` 时就返回**显式的 partial**，
   * 绝不为了凑条数去扫全文件 —— "打开会话"的时间上界必须与文件大小无关。
   */
  maxTailBytes?: number;
}

/** 尾部读取的初始窗口（常见 500 条记录 ≈ 200 KB；1 MB 足够覆盖绝大多数会话） */
const SESSION_LOG_TAIL_INITIAL_BYTES = 1024 * 1024;

/**
 * 尾部读取的**字节预算**：不够 `maxMessages` 就停在这里并返回 `complete:false`。
 *
 * 这不是"文件大小上限"（文件多大都照样打开），而是"打开会话时最多愿意读多少尾部字节"。
 * 16 MB 比 500 条常见消息（几十 KB ~ 几 MB）宽裕得多；真遇到 500 条 × 几十 KB 的尾部，
 * 也只是少几条正文 + 显式 partial，绝不再把 201 MB 全扫一遍。
 */
export const SESSION_LOG_TAIL_MAX_BYTES = 16 * 1024 * 1024;

/** 探测文件大小用的窗口（`read_text_window` 的最小窗口；越界 offset 不读任何字节） */
const SESSION_LOG_SIZE_PROBE_BYTES = 64 * 1024;

/** 起始偏移落在多字节 UTF-8 字符中间时，Rust 侧会返回这个稳定错误前缀 */
function isUtf8WindowError(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e ?? "");
  return message.includes("E_NOT_UTF8");
}

/**
 * 只取文件大小 —— **不读任何字节**。
 *
 * `read_text_window` 在 `offset >= size` 时直接返回 `{ text: "", eof: true, size }`
 * （Rust `read_text_window_impl` 的第一条分支），所以传一个肯定越界的 offset 就等价于
 * 一次 stat。为什么不新增一个 `stat` 命令：现有文件 API 已经能回答，多一条命令就多一份
 * 要维护的 Rust/TS 契约；这里的 offset 是 `Number.MAX_SAFE_INTEGER`，远小于 u64 上限。
 */
async function probeSessionLogSize(path: string): Promise<number> {
  const window = await readTextWindow(
    path,
    Number.MAX_SAFE_INTEGER,
    SESSION_LOG_SIZE_PROBE_BYTES,
  );
  return Number.isFinite(window.size) && window.size > 0 ? window.size : 0;
}

interface SessionLogTailSlice {
  /** 从 `start` 到 EOF 的文本（`start > 0` 时第一段是半行，调用方负责丢掉） */
  text: string;
  start: number;
  bytesRead: number;
  size: number;
}

/**
 * 从 `size - windowBytes` 处**向后**读一段到 EOF（只读尾部，不碰文件开头）。
 *
 * ## 为什么是"先定位、再向后读完这一段"
 *
 * `read_text_window` 是**向前**的行对齐窗口（返回 `nextOffset`），没有"从 EOF 往回读"
 * 的原语。但"只读尾部"并不需要真的倒着读：知道文件大小后，从 `size - windowBytes` 开始
 * 一次向前读到 EOF，读的字节数就是 `windowBytes`（+ 行对齐的几个字节）—— 与文件总大小无关。
 * 窗口不够时由调用方把 `windowBytes` 加倍、从更早的位置**重新**读这一段（几何增长，
 * 总读取量 ≤ 2 × 最终窗口；见 `readSessionLogTail`）。
 *
 * ## 起始偏移可能落在多字节字符中间
 *
 * Rust 侧对窗口做整段 UTF-8 解码，起始偏移切在 3 字节汉字的中间会返回 `E_NOT_UTF8`。
 * 这种失败只可能发生在**第一窗的起始偏移**（窗口结尾一定是换行边界），所以向后挪
 * 1~3 个字节重试即可（UTF-8 字符最长 4 字节）。挪动后仍然丢掉第一段半行 —— 与正常
 * 边界情况同一处置，不会把半行当记录。
 */
async function readSessionLogTailSlice(
  path: string,
  size: number,
  windowBytes: number,
): Promise<SessionLogTailSlice> {
  const start = Math.max(0, size - Math.max(0, windowBytes));
  let offset = start;
  let text = "";
  let bytesRead = 0;
  let firstWindow = true;

  for (;;) {
    const want = Math.min(size - offset, LOG_READ_WINDOW_BYTES);
    let window;
    try {
      window = await readTextWindow(path, offset, want);
    } catch (e) {
      if (!firstWindow || offset === 0 || !isUtf8WindowError(e)) throw e;
      let shifted = false;
      for (let delta = 1; delta <= 3; delta++) {
        const retryOffset = offset + delta;
        if (retryOffset >= size) break;
        try {
          window = await readTextWindow(
            path,
            retryOffset,
            Math.min(size - retryOffset, LOG_READ_WINDOW_BYTES),
          );
          offset = retryOffset;
          shifted = true;
          break;
        } catch (retryError) {
          if (!isUtf8WindowError(retryError)) throw retryError;
        }
      }
      if (!shifted) throw e;
    }

    const advance = window.nextOffset - offset;
    text += window.text;
    bytesRead += Math.max(0, advance);
    offset = window.nextOffset;
    firstWindow = false;

    if (window.eof || offset >= size) break;
    if (!window.text || advance <= 0) {
      // 与 `forEachLogLine` 同一防御：nextOffset 不前进会变成死循环
      throw new Error(
        `E_WINDOW_NO_PROGRESS: read_text_window 在 offset=${offset} 处既未读到内容也未到末尾`,
      );
    }
  }

  let body = text;
  if (start > 0) {
    // 起点不在行首时第一段是半行（也可能是切在多字节字符边界前的一小段）——必须丢掉
    const newline = body.indexOf("\n");
    body = newline >= 0 ? body.slice(newline + 1) : "";
  }
  return { text: body, start, bytesRead, size };
}

interface ParsedSessionLogTail {
  messages: JsonlMessageRecord[];
  liveIds: Set<string>;
  unresolvedDeltas: number;
  lines: number;
  skippedLines: number;
  tornTailLines: number;
  salvagedLines: number;
}

/**
 * 解析一段**尾部文本**（已经是行边界开头；结尾可能没有换行 = 残尾）。
 *
 * 语义与 `readSessionMessages` / `forEachSessionMessageBatch` 完全一致：
 * 后写者胜、墓碑删除、delta 折叠回它之前的那条快照、坏行计数、残尾抢救。
 *
 * ⚠️ 与整份扫描的**刻意差异**：delta 的基准快照如果不在本窗口（更早的历史），
 * 这条 delta **无法折叠** —— 直接丢掉并计入 `unresolvedDeltas`，绝不把半截文本当成
 * 一条消息交出去。`window` 超 `maxMessages` 时从最旧那头删（滑动窗口）。
 */
function parseSessionLogTailText(text: string, maxMessages: number): ParsedSessionLogTail {
  const out: ParsedSessionLogTail = {
    messages: [],
    liveIds: new Set<string>(),
    unresolvedDeltas: 0,
    lines: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
  };
  if (!text) return out;

  /** 滑动窗口：Map 的插入序 = "最后出现"的顺序（delete + set 即移到末尾） */
  const window = new Map<string, JsonlMessageRecord>();
  /** 窗口读过的所有快照 id（含墓碑）—— 用来区分"基准在窗口外"与"基准被窗口挤出去了" */
  const seenIds = new Set<string>();

  const putSnapshot = (record: JsonlMessageRecord): void => {
    seenIds.add(record.id);
    if (record.deleted) {
      out.liveIds.delete(record.id);
      window.delete(record.id);
      return;
    }
    out.liveIds.add(record.id);
    window.delete(record.id);
    window.set(record.id, record);
    if (window.size > maxMessages) {
      const oldest = window.keys().next().value;
      if (oldest !== undefined) window.delete(oldest);
    }
  };

  const parts = text.split("\n");
  const last = parts.length - 1;
  const endsWithNewline = text.endsWith("\n");
  for (let i = 0; i < parts.length; i++) {
    if (i === last && parts[i] === "") continue;
    const line = parts[i];
    if (!line.trim()) continue;
    out.lines++;
    /** 只有文件最后一行没有换行时才是残尾（窗口结尾一定对齐到 EOF） */
    const unterminated = i === last && !endsWithNewline;
    const parsed = parseSessionLogLine(line, unterminated);
    if (parsed.kind === "snapshot" || parsed.kind === "salvaged") {
      if (parsed.kind === "salvaged") out.salvagedLines++;
      putSnapshot(parsed.record);
      continue;
    }
    if (parsed.kind === "delta") {
      const current = window.get(parsed.record.messageId);
      if (!current) {
        // 基准快照在窗口外（或已被墓碑删除）：无法折叠 ⇒ 不交出去，只记账
        if (!seenIds.has(parsed.record.messageId)) out.unresolvedDeltas++;
        continue;
      }
      if (isTerminalMessageStatus(current.status)) continue;
      const previous = parsed.record.field === "content" ? current.content : current.reasoning;
      window.set(parsed.record.messageId, {
        ...current,
        [parsed.record.field]: (typeof previous === "string" ? previous : "") + parsed.record.text,
      });
      continue;
    }
    if (parsed.kind === "bad") {
      if (parsed.torn) out.tornTailLines++;
      else out.skippedLines++;
    }
  }

  out.messages = [...window.values()];
  return out;
}

/**
 * 读日志的**尾部窗口** —— 从 EOF 附近开始，只读够 `maxMessages` 条就停。
 *
 * ## 为什么改（2026-12，500k 单会话 soak）
 *
 * 旧实现是"单遍**整文件**扫描"：为了知道 `totalCount` / `liveIds`，它从字节 0 读到 EOF。
 * 201 MB / 500k 行的日志因此让打开会话阻塞 **34.8 s**，而界面真正需要的只是**最后 500 条**
 * 正文。计数和全量 id 是"整扫"唯一站得住的理由 —— 而它们都可以**不**从日志里拿：
 * - **总数**：`totalCount = null`，调用方用 O(1) 的 `messages.count`（索引）回答；
 * - **全量 id**：`liveIds = null`，FTS 的 `keep_ids` 在"全量未知"时**跳过对齐**
 *   （宁可暂时不删孤儿，也不把未驻留的历史当孤儿删掉）。
 *
 * ## 读取形态（O(尾部)，不是 O(文件)）
 *
 * 1. 先用一次越界 `read_text_window` 取文件大小（不读字节）；
 * 2. 从 `size - 1 MB` 处读到 EOF（只读 1 MB）；
 * 3. 解析出窗口后，若**活记录不足** `maxMessages` 且还没到文件开头，就把窗口加倍
 *    （2/4/8/16 MB）重读这一段 —— 总读取量 ≤ 2 × 最终窗口，硬上限
 *    `SESSION_LOG_TAIL_MAX_BYTES`；
 * 4. 到文件开头才 `complete:true`，此时才计算 `totalCount` / `liveIds`。
 *
 * ## 边界语义
 *
 * - **残尾**（最后一行没有换行）：`tornTailLines++`，若后面粘着合法记录则按
 *   `salvageGluedRecord` 抢救（与整份读同一套规则）；
 * - **墓碑在尾部**：从活集合 + 窗口里删掉该 id（`totalCount` 不可知时不影响正文语义）；
 * - **delta 的基准快照在窗口外**：不折叠、不伪造（`unresolvedDeltas++`，窗口标 partial）；
 * - **文件不存在**：`readable:true` + 0 条（新会话的定论，不是失败）；
 * - **读失败 / 版本太新**：照原样抛出/返回 `readable:false`（"读不到 ≠ 没有数据"）。
 *
 * 与 `readSessionMessages` 的差异（刻意、调用方必须知道）：返回的是**尾部窗口**；
 * `truncated === true` 表示更早的历史没有正文（由分页 API `messages.page` 读），
 * `totalCount === null` 表示连总数也不知道。
 */
export async function readSessionLogTail(
  sessionId: string,
  options: SessionLogTailOptions = {},
): Promise<SessionLogTailResult> {
  const maxMessages = Math.max(
    1,
    Math.floor(Number(options.maxMessages) || SESSION_LOG_TAIL_DEFAULT),
  );
  const collectIds = options.collectIds === true;
  const maxTailBytes = Math.max(
    SESSION_LOG_TAIL_INITIAL_BYTES,
    Math.floor(Number(options.maxTailBytes) || SESSION_LOG_TAIL_MAX_BYTES),
  );
  const out: SessionLogTailResult = {
    readable: true,
    error: null,
    messages: [],
    totalCount: 0,
    liveIds: null,
    truncated: false,
    complete: false,
    unresolvedDeltas: 0,
    bytesRead: 0,
    tailStart: 0,
    size: 0,
    lines: 0,
    skippedLines: 0,
    tornTailLines: 0,
    salvagedLines: 0,
  };
  const path = await sessionLogPath(sessionId);

  try {
    const size = await probeSessionLogSize(path);
    out.size = size;
    if (size === 0) {
      // 空文件 / 刚创建：空是**定论**（不是"读不到"）
      out.complete = true;
      out.totalCount = 0;
      out.liveIds = collectIds ? [] : null;
      return out;
    }

    let windowBytes = Math.min(size, SESSION_LOG_TAIL_INITIAL_BYTES);
    let bytesRead = 0;
    let slice: SessionLogTailSlice | null = null;
    let parsed: ParsedSessionLogTail | null = null;
    for (;;) {
      slice = await readSessionLogTailSlice(path, size, windowBytes);
      bytesRead += slice.bytesRead;
      parsed = parseSessionLogTailText(slice.text, maxMessages);
      // 够 maxMessages 条活记录就停；到文件开头也停；预算用尽也停（之后只能是 partial）
      if (parsed.messages.length >= maxMessages) break;
      if (slice.start === 0) break;
      if (windowBytes >= maxTailBytes) break;
      windowBytes = Math.min(maxTailBytes, windowBytes * 2, size);
    }

    const complete = slice !== null && slice.start === 0;
    out.complete = complete;
    out.tailStart = slice?.start ?? 0;
    out.bytesRead = bytesRead;
    out.lines = parsed?.lines ?? 0;
    out.skippedLines = parsed?.skippedLines ?? 0;
    out.tornTailLines = parsed?.tornTailLines ?? 0;
    out.salvagedLines = parsed?.salvagedLines ?? 0;
    out.unresolvedDeltas = parsed?.unresolvedDeltas ?? 0;
    out.messages = parsed?.messages ?? [];
    /**
     * 只有"从字节 0 读到 EOF"才可能知道全量 —— 尾部窗口里的 id 集合
     * **不是**全量（这正是旧实现整扫 201 MB 换来的东西，现在明确标成未知）。
     */
    out.totalCount = complete ? (parsed?.liveIds.size ?? 0) : null;
    out.liveIds = complete && collectIds ? [...(parsed?.liveIds ?? [])] : null;
    out.truncated =
      !complete || (out.totalCount !== null && out.totalCount > out.messages.length);

    if ((out.tornTailLines > 0 || out.salvagedLines > 0) && !tornTailWarned.has(sessionId)) {
      tornTailWarned.add(sessionId);
      console.warn(
        `[SessionJSONL] 会话 ${sessionId} 的日志有**残尾**（文件末尾没有换行 = 崩在写入中途）：` +
          `残尾行 ${out.tornTailLines} 条、从坏行里**救回**了 ${out.salvagedLines} 条记录、` +
          `另有坏行 ${out.skippedLines} 条。`,
      );
    }
    return out;
  } catch (e) {
    if (e instanceof SessionLogVersionError) throw e;
    if (!isFileMissingError(e)) {
      out.readable = false;
      out.error = e instanceof Error ? e : new Error(String(e));
      return out;
    }
    // 文件不存在 ⇒ 0 条是定论
    out.complete = true;
    out.totalCount = 0;
    out.liveIds = collectIds ? [] : null;
    return out;
  }
}
