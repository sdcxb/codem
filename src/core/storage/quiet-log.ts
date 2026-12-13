/**
 * 存储失败的**安静落盘通道**（存储错误 UX，第 2 版）。
 *
 * ## 它解决的是什么
 *
 * `persist-failure.ts` 原来的唯一出口是"一条 error 日志 + 一条窗口事件"，
 * 事件那侧再变成**常驻横幅**。问题在于**绝大多数存储失败对用户不可操作**：
 *
 * | 形态（真实消息） | 用户能做什么 |
 * |---|---|
 * | `写入已排队，镜像就绪后重放`（deferred） | **什么都不能做**，就绪后自己重放 |
 * | `没有可用的存储端口` / `端口未就绪`（启动早期） | 没有（`withdrawFailure` 那一类） |
 * | `日志镜像失败` / `标记未确认` / 计数读不到 / 瞬时 IPC | 没有 |
 *
 * 于是用户被反复的横幅打断，却**没有任何可执行动作**；真正需要用户动手的
 * （磁盘满、权限、**写丢失**）反而淹在里面。
 *
 * ## 规则（P0 修复后的版本）
 *
 * 1. **每条存储失败都落一行 JSONL**（不被 UI 去重影响）—— 去重只作用于**提示**，不作用于日志；
 * 2. 同一个 **fingerprint**（`code + 归一化后的 message + scope`）的重复只**累加计数**：
 *    一批突发结束后只写 **1 行**，带 `count` / `firstSeen` / `lastSeen` / `retryable`；
 * 3. **不可操作 ⇒ 永不提示**（`actionability === "unactionable"` 的不变量），只进日志；
 * 4. **写丢失（WRITE_LOST）必须可见**：它不是"等待重试"，是这次改动**真的没落盘**。
 *    同一 fingerprint 在 10 分钟窗口内最多一条；已提示过的重复只更新横幅计数。
 * 5. 认不出的错误（`GENERIC`）**不许被当成无害**：标成 `unknown`，窗口内提示一次 ——
 *    宁可多一条，也不许把真失败藏掉。
 *
 * ## 边界（刻意写下）
 *
 * - **绝不递归**：本模块**不调用** `reportPersistFailure` / `console.error`。
 * - **绝不阻塞**：写盘 fire-and-forget；任何异常都被吞掉并**重新排队**（有退避），
 *   不会永久关闭日志通道。
 * - **绝不改控制流**：写失败仍然如实返回给调用方。
 * - **绝不截断已有日志**：追加失败时只有在确认文件**不存在**时才用 `writeFile` 建新文件；
 *   否则保留待写批次等下一次重试（旧实现会 `writeFile` 把已有日志整个覆盖掉）。
 * - **按文件计上限**：切项目/工作区会重置行数计数与上限状态（旧实现是进程级永久关闭）。
 */
import { appendFile, exists, getAppDataDir, writeFile } from "../file-api";

/** 失败是否"用户能采取动作" */
export type StorageFailureActionability = "actionable" | "unactionable" | "unknown";

/**
 * 带稳定错误码的存储错误（第 2 版）。
 *
 * 为什么要结构化：真实引擎/系统错误的消息文本会变（中文/英文/夹参数），
 * 而"磁盘满 / 只读 / 损坏"这些**身份**应当由生产者直接给出，不靠正则猜。
 * 正则仍然保留，用于第三方库/SQLite 的既有消息。
 */
export class StorageError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

/** 从任意异常提取结构化错误码（`StorageError.code` / Node 的 `err.code`） */
export function storageErrorCode(error: unknown): string | undefined {
  if (error instanceof StorageError) return error.code;
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) return code.trim();
  }
  return undefined;
}

/** 落盘上下文（由 App 在切换项目/会话时注入；缺省只落 appData） */
export interface QuietStorageContext {
  /** 当前项目/工作区根路径（有它时日志写进 `<workspace>/.codem/logs/`） */
  workspacePath?: string;
  /** 当前会话 id（只进日志字段，不做去重维度） */
  sessionId?: string;
  /** 当前项目名（人可读，进日志字段） */
  projectName?: string;
}

/** 一个 fingerprint 的聚合记录 */
export interface QuietStorageFailureRecord {
  fingerprint: string;
  code: string;
  scope: string;
  actionability: StorageFailureActionability;
  /** 这次失败是否会被自动重试（deferred/瞬时 = true；写丢失 = false） */
  retryable: boolean;
  /** 给用户看的下一步（只有 actionable 有） */
  nextStep?: string;
  /** 归一化后的消息（fingerprint 的输入之一，便于人工比对） */
  normalizedMessage: string;
  /** 原始消息（截断，便于取证） */
  message: string;
  /** 本进程内累计次数（跨刷新累加） */
  count: number;
  /** 上一次**成功**写进文件的次数（用于算本次增量） */
  flushedCount: number;
  firstSeen: number;
  lastSeen: number;
  sessionId?: string;
  project?: string;
  /** 最近一次真的允许通知界面的时间（0 = 从未） */
  lastNotifiedAt: number;
}

/** `noteStorageFailure` 的返回值（纯内存，调用方据此决定要不要弹提示） */
export interface QuietStorageNoteResult {
  fingerprint: string;
  code: string;
  actionability: StorageFailureActionability;
  retryable: boolean;
  /** true 才允许弹横幅；false = 只进日志 / 窗口内已提示过 */
  notify: boolean;
  count: number;
  nextStep?: string;
}

/**
 * 一条规则的形状。
 *
 * `suppress: true` = 这类失败**用户没有任何动作可做** ⇒ 永远只进日志，不进横幅。
 * 第 2 版起 `unactionable` 本身就有这个不变量（见 `noteStorageFailure`），
 * `suppress` 只用于保留"明确静默"的语义，不再是与不变量并行的第二套判断。
 */
interface CodeRule {
  code: string;
  actionability: StorageFailureActionability;
  nextStep?: string;
  suppress?: boolean;
  retryable?: boolean;
  re: RegExp;
}

/**
 * 代码分类表（**顺序敏感**：先判具体形态，再落到 GENERIC）。
 */
const CODE_RULES: CodeRule[] = [
  {
    code: "WRITE_LOST",
    actionability: "actionable",
    retryable: false,
    nextStep: "这次改动没有被保存（也没有排队重试）：请重试；若反复出现，请检查存储服务是否正常，并把日志发给开发者",
    re: /写入未被接受|未被接受且不会重试|不会重试|写入丢失|write\s*lost|write\s*not\s*accepted/i,
  },
  {
    code: "DISK_FULL",
    actionability: "actionable",
    retryable: false,
    nextStep: "磁盘空间不足：请清理磁盘后重试（本次改动未落盘）",
    re: /ENOSPC|SQLITE_FULL|NOMEM|disk\s*(?:or\s*disk\s*)?is\s*full|database\s+or\s+disk\s+is\s+full|disk\s*full|no\s*space|not\s*enough\s*space|磁盘(?:空间)?(?:已)?满|空间不足|配额不足|quota\s*exceeded/i,
  },
  {
    code: "PERMISSION_DENIED",
    actionability: "actionable",
    retryable: false,
    nextStep: "文件/目录不可写：请检查权限（或被占用），以可写身份重试",
    re: /EACCES|EPERM|EROFS|SQLITE_READONLY|permission\s*denied|access\s*is\s*denied|read[- ]?only(?:\s+database)?|attempt\s+to\s+write\s+a\s+readonly\s+database|拒绝访问|没有权限|权限不足|只读文件系统/i,
  },
  {
    code: "DB_CORRUPT",
    actionability: "actionable",
    retryable: false,
    nextStep: "数据库文件可能损坏：请在设置里运行存储自检/重建索引，或备份后重启",
    re: /SQLITE_CORRUPT|SQLITE_NOTADB|database\s+disk\s+image\s+is\s+malformed|file\s+is\s+(?:encrypted\s+or\s+is\s+)?not\s+a\s+database|database\s+(?:file\s+)?is\s+corrupt|数据库.*损坏/i,
  },
  {
    code: "MIRROR_NOT_READY",
    actionability: "unactionable",
    retryable: true,
    suppress: true,
    re: /写入已排队|已排队|deferred|queued|镜像未(?:就绪|接手)|未镜像|被逐出|端口已注册但该域镜像未接手/i,
  },
  {
    code: "STORAGE_UNAVAILABLE",
    actionability: "unactionable",
    retryable: true,
    suppress: true,
    re: /没有可用的存储|存储端口(?:未注册|还没就绪|不可用)|端口未注册|存储引擎未启动|端口未就绪/i,
  },
  {
    code: "TRANSIENT",
    actionability: "unactionable",
    retryable: true,
    suppress: true,
    re: /timeout|timed\s*out|超时|暂时|busy|locked|database\s+is\s+locked|SQLITE_BUSY|稍后重试|retryable/i,
  },
];

const GENERIC_CODE = "GENERIC";

/** 结构化错误码 → 稳定分类（优先于消息正则） */
const STRUCTURED_CODES: Record<string, { code: string; actionability: StorageFailureActionability; nextStep?: string; retryable?: boolean }> = {
  ENOENT: { code: "GENERIC", actionability: "unknown", retryable: false },
  ENOSPC: { code: "DISK_FULL", actionability: "actionable", retryable: false, nextStep: "磁盘空间不足：请清理磁盘后重试（本次改动未落盘）" },
  NOMEM: { code: "DISK_FULL", actionability: "actionable", retryable: false, nextStep: "磁盘空间不足：请清理磁盘后重试（本次改动未落盘）" },
  SQLITE_FULL: { code: "DISK_FULL", actionability: "actionable", retryable: false, nextStep: "磁盘空间不足：请清理磁盘后重试（本次改动未落盘）" },
  EACCES: { code: "PERMISSION_DENIED", actionability: "actionable", retryable: false, nextStep: "文件/目录不可写：请检查权限（或被占用），以可写身份重试" },
  EPERM: { code: "PERMISSION_DENIED", actionability: "actionable", retryable: false, nextStep: "文件/目录不可写：请检查权限（或被占用），以可写身份重试" },
  EROFS: { code: "PERMISSION_DENIED", actionability: "actionable", retryable: false, nextStep: "文件/目录不可写：请检查权限（或被占用），以可写身份重试" },
  SQLITE_READONLY: { code: "PERMISSION_DENIED", actionability: "actionable", retryable: false, nextStep: "数据库是只读的：请检查文件权限/磁盘挂载是否只读，或关闭占用它的进程后重试" },
  SQLITE_CORRUPT: { code: "DB_CORRUPT", actionability: "actionable", retryable: false, nextStep: "数据库文件可能损坏：请在设置里运行存储自检/重建索引，或备份后重启" },
  SQLITE_NOTADB: { code: "DB_CORRUPT", actionability: "actionable", retryable: false, nextStep: "数据库文件可能损坏：请在设置里运行存储自检/重建索引，或备份后重启" },
  WRITE_LOST: { code: "WRITE_LOST", actionability: "actionable", retryable: false, nextStep: "这次改动没有被保存（也没有排队重试）：请重试；若反复出现，请检查存储服务是否正常，并把日志发给开发者" },
  DEFERRED: { code: "MIRROR_NOT_READY", actionability: "unactionable", retryable: true },
  MIRROR_NOT_READY: { code: "MIRROR_NOT_READY", actionability: "unactionable", retryable: true },
  TRANSIENT: { code: "TRANSIENT", actionability: "unactionable", retryable: true },
  SQLITE_BUSY: { code: "TRANSIENT", actionability: "unactionable", retryable: true },
  STORAGE_UNAVAILABLE: { code: "STORAGE_UNAVAILABLE", actionability: "unactionable", retryable: true },
};

/** 默认通知窗口：同一 fingerprint 的可操作失败 10 分钟内最多提示一次 */
export const DEFAULT_NOTIFY_WINDOW_MS = 10 * 60 * 1000;

/** 合并刷新的延迟（毫秒）。同一窗口内的重复只写 1 行聚合。 */
const FLUSH_DELAY_MS = 400;

/**
 * 一个 fingerprint 要**安静这么久**才落盘（跨多次 400ms 刷新聚合）。
 *
 * 为什么不是"每次刷新都写"：100 次相同错误分散在几秒里，每次刷新写一行 ⇒
 * 日志里出现一串 `count: 1, 2, 3…` 的累计行（还夹杂 `windowCount: 0` 的重复）。
 * 用户要的是"同一件事只占一行，带总次数"。
 */
const AGGREGATE_QUIET_MS = 1200;

/** 持续不断的错误最多压这么久就写一次快照（防止内存无限增长 / 崩溃丢全部）。 */
const MAX_HOLD_MS = 30_000;

/** 单文件行数上限（超过就不再写这一份文件，避免日志自己变成磁盘杀手） */
const MAX_LOG_LINES = 5000;

/**
 * 当前生效的单文件行数上限（第 QF-3 轮：测试可调小，生产恒为 `MAX_LOG_LINES`）。
 *
 * 为什么要可注入：行数上限那条路原来会把"这一批没写进去"的记录**静默**丢掉
 * （`appendBatch` break 后既不 requeue 也不删 `pendingSince`），而 5000 行
 * 在单测里根本到不了 ⇒ 缺陷无法被变红。现在上限可调，判据才能钉住"requeue + 诊断"。
 */
let maxLogLines = MAX_LOG_LINES;

/** 失败重试的退避（毫秒，指数增长到上限） */
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 30_000;

/** 待刷新记录 / 全量聚合 / 各 fingerprint 的最近通知时间 */
const aggregates = new Map<string, QuietStorageFailureRecord>();
const pending = new Map<string, QuietStorageFailureRecord>();
const pendingSince = new Map<string, number>();
const notifiedAt = new Map<string, number>();

let context: QuietStorageContext = {};
let logFilePath: string | null = null;
/** 当前缓存路径对应的工作区键（上下文变化时作废） */
let logFileKey = "";
/** 测试注入：直接指定日志文件（null = 按上下文解析） */
let logPathOverride: string | null = null;
let resolvedOverride = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let timerForce = false;
let linesWritten = 0;
/** 当前文件是否已达行数上限（切文件会重置 —— 旧实现是进程级永久关闭） */
let capReached = false;
/** 本轮连续写失败次数（退避用） */
let writeFailures = 0;
/** 可注入的时钟（测试用） */
let nowFn: () => number = () => Date.now();
let notifyWindowMs = DEFAULT_NOTIFY_WINDOW_MS;
/** 诊断：落盘通道自身的状态（不弹横幅，只在设置/诊断里可查） */
const sinkState = {
  path: null as string | null,
  linesWritten: 0,
  capReached: false,
  /** 因行数上限**没写进文件**、但仍留在内存聚合里的记录数（第 QF-3 轮） */
  capSkipped: 0,
  appendAttempts: 0,
  appendFailures: 0,
  lastError: null as string | null,
  nextRetryAt: 0,
};

function workspaceKey(ws?: string): string {
  return String(ws ?? "").replace(/[\\/]+$/, "").toLowerCase();
}

/** 换文件（工作区变了 / 测试重置）：行数上限与退避都按**文件**重置 */
function resetFileSinkState(): void {
  logFilePath = null;
  logFileKey = "";
  linesWritten = 0;
  capReached = false;
  writeFailures = 0;
  sinkState.path = null;
  sinkState.linesWritten = 0;
  sinkState.capReached = false;
  sinkState.capSkipped = 0;
  sinkState.nextRetryAt = 0;
}

/** 注入落盘上下文（App 在切换项目/会话时调用；缺字段保持原值） */
export function setQuietStorageLogContext(next: Partial<QuietStorageContext>): void {
  const before = workspaceKey(context.workspacePath);
  context = { ...context, ...next };
  const after = workspaceKey(context.workspacePath);
  if (before !== after) resetFileSinkState();
}

/**
 * 清空上下文（项目关闭 / 回到全局会话）。
 *
 * 必须显式清，而不是"传 undefined 合并"：合并语义会让旧工作区一直留着，
 * 日志继续写进**已经关掉的项目**（审计 P0 的 A→B 场景）。
 */
export function clearQuietStorageLogContext(): void {
  context = {};
  resetFileSinkState();
}

/** 当前上下文（诊断/测试用） */
export function getQuietStorageLogContext(): QuietStorageContext {
  return { ...context };
}

/** 根据上下文拼日志路径（同步部分；拿不到 appData 返回 null） */
function pathFromContext(): string | null {
  const ws = context.workspacePath;
  if (!ws) return null;
  const sep = ws.includes("/") && !ws.includes("\\") ? "/" : "\\";
  return `${ws.replace(/[\\/]+$/, "")}${sep}.codem${sep}logs${sep}storage-errors.jsonl`;
}

/** 解析日志文件路径（`<workspace>/.codem/logs/storage-errors.jsonl`，退回 appData） */
async function resolveLogFilePath(): Promise<string | null> {
  if (resolvedOverride) return logPathOverride;
  const key = workspaceKey(context.workspacePath);
  if (logFilePath && key === logFileKey) return logFilePath;
  try {
    const ws = context.workspacePath;
    if (ws && ws.length > 0) {
      logFilePath = pathFromContext();
    } else {
      const appData = await getAppDataDir();
      const dir = String(appData ?? "");
      if (!dir) return null;
      const appSep = dir.includes("/") && !dir.includes("\\") ? "/" : "\\";
      logFilePath = `${dir.replace(/[\\/]+$/, "")}${appSep}.codem${appSep}logs${appSep}storage-errors.jsonl`;
    }
    logFileKey = key;
    sinkState.path = logFilePath;
    return logFilePath;
  } catch {
    // 拿不到目录（IPC 未就绪 / 单测）：本次不落盘，**不**重试、**不**上报（否则自激）
    return null;
  }
}

/** 当前日志文件路径（可能尚未解析出来；诊断/设置面板展示用） */
export function getQuietStorageLogPath(): string | null {
  if (resolvedOverride) return logPathOverride;
  if (logFilePath) return logFilePath;
  return pathFromContext();
}

/** 异步解析"最终会写到哪"（首条横幅要在路径还没解析时也能显示它） */
export async function resolveQuietStorageLogPath(): Promise<string | null> {
  if (resolvedOverride) return logPathOverride;
  if (logFilePath) return logFilePath;
  return resolveLogFilePath();
}

/**
 * 消息归一化（fingerprint 的输入之一）。
 *
 * 把"每次都不一样、但不改变错误身份"的部分抹平：路径、数字、十六进制 id、空白。
 */
export function normalizeStorageMessage(message: string): string {
  return String(message ?? "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/[A-Za-z]:[\\/][^\s"']+/g, "<path>")
    .replace(/\\\\[^\s"']+/g, "<path>")
    .replace(/\/(?:[^\s"'/]+\/){2,}[^\s"']*/g, "<path>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<id>")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 160);
}

/** FNV-1a 64 位（浏览器/Node 都能跑，不依赖 crypto） */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/** 稳定指纹：`code + 归一化 message + scope`（不含 sessionId —— 同一错误跨会话是同一个指纹） */
export function storageFailureFingerprint(code: string, message: string, scope: string): string {
  return fnv1a64(`${code}\u0000${normalizeStorageMessage(message)}\u0000${scope}`);
}

/** 按消息（可选结构化 code）分类（导出供判据与诊断直接用） */
export function classifyStorageFailure(
  message: string,
  structuredCode?: string,
): {
  code: string;
  actionability: StorageFailureActionability;
  nextStep?: string;
  retryable: boolean;
  /** true = 不可操作 ⇒ 只进日志，不进横幅 */
  suppress: boolean;
} {
  const codeKey = String(structuredCode ?? "").trim().toUpperCase();
  if (codeKey && STRUCTURED_CODES[codeKey]) {
    const s = STRUCTURED_CODES[codeKey];
    const unactionable = s.actionability === "unactionable";
    return {
      code: s.code,
      actionability: s.actionability,
      ...(s.nextStep ? { nextStep: s.nextStep } : {}),
      retryable: s.retryable === true,
      suppress: unactionable,
    };
  }
  const text = String(message ?? "");
  for (const rule of CODE_RULES) {
    if (rule.re.test(text)) {
      return {
        code: rule.code,
        actionability: rule.actionability,
        ...(rule.nextStep ? { nextStep: rule.nextStep } : {}),
        retryable: rule.retryable === true,
        suppress: rule.suppress === true,
      };
    }
  }
  // 认不出来的失败**不抑制**（宁可多一条提示，也不许把真失败藏掉）：
  // 但它是 unknown（没有下一步），由通知窗口负责"同一指纹不刷屏"。
  return { code: GENERIC_CODE, actionability: "unknown", retryable: false, suppress: false };
}

const STORAGE_SCOPE_PREFIXES = [
  "store.",
  "storage.",
  "session.",
  "message.",
  "memory.",
  "settings.",
  "notebook",
  "source.",
  "chunk.",
  "note.",
  "noteLink.",
  "noteVersion.",
  "graph.",
  "group.",
  "delegation.",
  "context.",
  "mcp.",
  "preferences",
  "recovery",
  "syncEngine",
  "eventLog",
  "todo.",
  "inbox.",
  "permission.",
  "worktree.",
  "fileChange.",
  "costTracker.",
  "modelProfile.",
  "libraryOps.",
  "loop.",
  "subagent",
  "maintenance.",
  "domain.",
  "config.",
  "spill.",
  "transcript",
  // 域写模块（P0-1 审计：`project.delete` 等曾因不在名单里而既不进日志也不可见）
  "project.",
  "issue.",
  "goal.",
  "squad.",
  "flashcard.",
  "agentProfile.",
  "account.",
  "v2Session.",
  "telemetry.",
  "feedback.",
  "promptDraft.",
  "noteManager.",
  /**
   * 第 QF-3 轮：**权威副本 / 同步 / 恢复 / 引擎 / 重试**也是存储面。
   *
   * 漏掉它们的后果不是"少一行日志"，而是**最严重的那类丢数据不可诊断**：
   * `sessionLog.appendMessage` 是会话 JSONL 权威副本的唯一写路径（索引只是可重建的
   * 影子），它失败时原来既没有 `.codem/logs/storage-errors.jsonl`、也没有窗口，
   * 只剩一条渲染侧 console（真机日志里看不到）。判据见 `storage-quiet-log.test.ts`
   * 的 SQL-32（源码扫描：`src/core/storage` 里所有上报 area 都必须被本函数覆盖）。
   */
  "sync.",
  "sessionRecovery.",
  "engine.",
  "retry.",
  "sessionLog.",
  "secrets.",
  /**
   * 第 QF-3 轮补：**消息/工具调用/回合定稿/团队状态/记忆出口开关**的落盘失败。
   *
   * 它们不在 `src/core/storage/` 目录里，但写的是同一条权威数据（消息索引、事件日志、
   * 团队表、设置）。漏掉 = 这些"写失败"只在渲染侧 console 里，事后无法诊断。
   */
  "toolCall.",
  "executor.",
  "agentTeams.",
  "privacy.",
];

export function isStorageFailureScope(scope: string): boolean {
  const s = String(scope ?? "");
  return STORAGE_SCOPE_PREFIXES.some((p) => s.startsWith(p) || s === p.replace(/\.$/, ""));
}

/** 安排一次合并刷新（不阻塞调用方） */
function scheduleFlush(delay = FLUSH_DELAY_MS, force = false): void {
  if (flushTimer) {
    if (!force) return;
    clearTimeout(flushTimer);
  }
  timerForce = force;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const runForce = timerForce;
    timerForce = false;
    void flushInternal(runForce);
  }, Math.max(0, delay));
  // Node 下不要因为这个定时器吊住进程
  (flushTimer as unknown as { unref?: () => void })?.unref?.();
}

/**
 * 记一次存储失败（纯内存聚合 + 安排落盘）。
 *
 * ⚠️ 调用方**必须先判** `isStorageFailureScope(scope)`（本模块不替它做取舍），
 * 但即使误调也不会抛：最坏情况是多一行日志。
 */
export function noteStorageFailure(input: {
  scope: string;
  message: string;
  kind?: "persist" | "action" | "advisory";
  /** 结构化错误码（可选；优先于消息正则） */
  code?: string;
}): QuietStorageNoteResult {
  const message = String(input.message ?? "unknown error");
  const classified = classifyStorageFailure(message, input.code);
  const normalizedMessage = normalizeStorageMessage(message);
  const fingerprint = storageFailureFingerprint(classified.code, message, input.scope);
  const now = nowFn();

  let record = aggregates.get(fingerprint);
  if (!record) {
    record = {
      fingerprint,
      code: classified.code,
      scope: input.scope,
      actionability: classified.actionability,
      retryable: classified.retryable,
      ...(classified.nextStep ? { nextStep: classified.nextStep } : {}),
      normalizedMessage,
      message: message.slice(0, 400),
      count: 0,
      flushedCount: 0,
      firstSeen: now,
      lastSeen: now,
      lastNotifiedAt: 0,
    };
    aggregates.set(fingerprint, record);
  }
  record.count += 1;
  record.lastSeen = now;
  record.message = message.slice(0, 400);
  record.actionability = classified.actionability;
  record.retryable = classified.retryable;
  /**
   * P0-3：日志行必须反映**当前**上下文（不是第一次见到这条错误时的项目/会话）。
   * 同一 fingerprint 跨项目聚合时，用户看到的应当是最新一次发生的位置。
   */
  if (context.sessionId) record.sessionId = context.sessionId;
  else delete record.sessionId;
  if (context.projectName) record.project = context.projectName;
  else delete record.project;

  const prevNotified = notifiedAt.get(fingerprint) ?? 0;
  /**
   * 通知策略（P0 修复后）：
   * 1. `unactionable` ⇒ **永远不通知**（只进日志）—— 这是不变量，不再逐规则判断；
   * 2. 其余（actionable / unknown）⇒ 同一 fingerprint 在 `notifyWindowMs` 内最多一次；
   *    `unknown` 也受窗口约束（否则不同消息会变成刷屏源）。
   */
  const windowOpen = now - prevNotified >= notifyWindowMs;
  const notify = classified.actionability !== "unactionable" && !classified.suppress && windowOpen;
  if (notify) {
    notifiedAt.set(fingerprint, now);
    record.lastNotifiedAt = now;
  }

  pending.set(fingerprint, record);
  if (!pendingSince.has(fingerprint)) pendingSince.set(fingerprint, now);
  if (pending.size >= 200) {
    // 压力上限：不再等静默窗口，直接写一次快照（有界，不丢计数）
    void flushInternal(true);
  } else {
    scheduleFlush();
  }

  return {
    fingerprint,
    code: classified.code,
    actionability: classified.actionability,
    retryable: classified.retryable,
    notify,
    count: record.count,
    ...(classified.nextStep ? { nextStep: classified.nextStep } : {}),
  };
}

/** 一行 JSON（字段固定、顺序稳定，便于 grep / jq） */
function toLogLine(record: QuietStorageFailureRecord): string {
  const windowCount = record.count - record.flushedCount;
  if (windowCount <= 0) return ""; // 绝不写 windowCount=0 的重复行
  const line = {
    ts: new Date(record.lastSeen).toISOString(),
    event: "storage-error",
    code: record.code,
    scope: record.scope,
    fingerprint: record.fingerprint,
    actionability: record.actionability,
    retryable: record.retryable,
    count: record.count,
    windowCount,
    firstSeen: new Date(record.firstSeen).toISOString(),
    lastSeen: new Date(record.lastSeen).toISOString(),
    session: record.sessionId ?? null,
    project: record.project ?? null,
    message: record.message,
    normalized: record.normalizedMessage,
    ...(record.nextStep ? { nextStep: record.nextStep } : {}),
    ...(record.lastNotifiedAt ? { notified: true } : {}),
  };
  try {
    return `${JSON.stringify(line)}\n`;
  } catch {
    return "";
  }
}

/** 文件是否存在（拿不到判据时返回 undefined = 不知道，绝不据此覆盖文件） */
async function fileExists(path: string): Promise<boolean | undefined> {
  try {
    if (typeof exists !== "function") return undefined;
    return await exists(path);
  } catch {
    return undefined;
  }
}

/**
 * 把一批记录追加进 JSONL。
 *
 * @returns 成功写入的记录（失败时返回空数组，调用方负责重新排队）
 */
async function appendBatch(
  path: string,
  batch: QuietStorageFailureRecord[],
): Promise<{ accepted: QuietStorageFailureRecord[]; skipped: QuietStorageFailureRecord[] }> {
  const available = Math.max(0, maxLogLines - linesWritten);
  const accepted: QuietStorageFailureRecord[] = [];
  const skipped: QuietStorageFailureRecord[] = [];
  const lines: string[] = [];
  for (const record of batch) {
    if (accepted.length >= available) {
      /**
       * 第 QF-3 轮：**不许静默丢弃**。达到行数上限的记录进 `skipped`，
       * 由 `flushInternal` 重新排回 `pending` 并把诊断写进 `sinkState`
       * （`capSkipped` / `lastError`）；换项目/工作区后文件计数重置，它们会被补写。
       */
      capReached = true;
      sinkState.capReached = true;
      skipped.push(record);
      continue;
    }
    const line = toLogLine(record);
    if (!line) continue;
    lines.push(line);
    accepted.push(record);
  }
  if (lines.length === 0) {
    return { accepted, skipped };
  }
  const text = lines.join("");
  sinkState.appendAttempts += 1;
  try {
    await appendFile(path, text);
  } catch (e1) {
    const existsNow = await fileExists(path);
    if (existsNow === false) {
      // 文件确实不存在（首次写）才允许创建；exist=true/unknown 一律不覆盖已有日志。
      try {
        await writeFile(path, text);
      } catch (e2) {
        sinkState.appendFailures += 1;
        sinkState.lastError = e2 instanceof Error ? e2.message : String(e2);
        throw e2;
      }
    } else {
      sinkState.appendFailures += 1;
      sinkState.lastError = e1 instanceof Error ? e1.message : String(e1);
      throw e1;
    }
  }
  // 只有**成功之后**才推进 flushedCount（旧实现在写之前就推进 ⇒ 失败时丢计数）
  for (const record of accepted) record.flushedCount = record.count;
  linesWritten += accepted.length;
  sinkState.linesWritten = linesWritten;
  writeFailures = 0;
  sinkState.nextRetryAt = 0;
  return { accepted, skipped };
}

/** 内部刷新：`force=true` 立即写（测试/退出/压力），否则只写已静默的 fingerprint */
async function flushInternal(force: boolean): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    timerForce = false;
  }
  if (pending.size === 0) return;
  if (logPathOverride === null && resolvedOverride) return; // 测试显式禁用落盘

  const now = nowFn();
  const batch: QuietStorageFailureRecord[] = [];
  if (force) {
    batch.push(...pending.values());
    pending.clear();
  } else {
    for (const [fingerprint, record] of pending) {
      const idle = now - record.lastSeen;
      const held = now - (pendingSince.get(fingerprint) ?? now);
      if (idle >= AGGREGATE_QUIET_MS || held >= MAX_HOLD_MS) {
        batch.push(record);
        pending.delete(fingerprint);
      }
    }
    if (batch.length === 0) {
      // 还在突发里：等最后一个错误安静下来再写
      scheduleFlush(AGGREGATE_QUIET_MS);
      return;
    }
  }
  if (batch.length === 0) return;

  const requeue = () => {
    for (const record of batch) {
      if (!pending.has(record.fingerprint)) pending.set(record.fingerprint, record);
      if (!pendingSince.has(record.fingerprint)) pendingSince.set(record.fingerprint, nowFn());
    }
  };

  const path = await resolveLogFilePath();
  if (!path) {
    // 目录解析不出来（IPC 未就绪 / 单测宿主）：保留批次并稍后重试，**不**永久关闭。
    requeue();
    writeFailures += 1;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(writeFailures, 6));
    sinkState.nextRetryAt = nowFn() + delay;
    scheduleFlush(delay, true);
    return;
  }

  try {
    const result = await appendBatch(path, batch);
    for (const record of result.accepted) pendingSince.delete(record.fingerprint);
    if (result.skipped.length > 0) {
      /**
       * 行数上限：**重新排队**（记录仍在 `aggregates` 里，计数不会丢）+ 显式诊断。
       * 不立刻重试（上限没解除，重试只会空转）：保留 `pending`，等换文件/重置后补写。
       */
      sinkState.capSkipped += result.skipped.length;
      sinkState.lastError =
        `日志行数上限 ${maxLogLines} 已到：${result.skipped.length} 条记录留在内存聚合里与日志行中（count 已累计），` +
        `换项目/工作区或重置日志后会补写`;
      for (const record of result.skipped) {
        if (!pending.has(record.fingerprint)) pending.set(record.fingerprint, record);
        if (!pendingSince.has(record.fingerprint)) pendingSince.set(record.fingerprint, nowFn());
      }
    } else if (result.accepted.length === 0) {
      // 没有可写增量（windowCount=0）：直接丢弃这批，不再排队
      for (const record of batch) pendingSince.delete(record.fingerprint);
    }
  } catch {
    // 写失败：批次重新排队（退避重试），**不**永久关闭日志通道。
    requeue();
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(writeFailures, 6));
    writeFailures += 1;
    sinkState.nextRetryAt = nowFn() + delay;
    scheduleFlush(delay, true);
    return;
  }

  // 成功之后还有待写记录（新错误 / 静默窗口未到）⇒ 安排下一轮
  // 行数上限已到时**不安排**：上限没解除，自动重试只会空转（记录已在 pending 里，
  // 换文件/重置后的下一次上报或 flush 会一并补写）。
  if (pending.size > 0 && !capReached) scheduleFlush(AGGREGATE_QUIET_MS);
}

/**
 * 把待刷新的聚合写进 JSONL（**每个 fingerprint 一行**，带累计计数）。
 *
 * 公开入口 = **立即排空**（测试、退出前、诊断）。日常突发走内部定时器：
 * 同一 fingerprint 在整个突发结束、安静 `AGGREGATE_QUIET_MS` 之后只落 **1 行**，
 * 带累计 `count` —— 这就是"100 次相同错误 1 行 count=100"。
 */
export async function flushQuietStorageLog(): Promise<void> {
  await flushInternal(true);
}

/** 当前聚合快照（诊断用；按次数倒序） */
export function getQuietStorageFailures(): QuietStorageFailureRecord[] {
  return [...aggregates.values()].map((r) => ({ ...r })).sort((a, b) => b.count - a.count);
}

/** 某个 fingerprint 的聚合（测试/诊断） */
export function getQuietStorageFailure(fingerprint: string): QuietStorageFailureRecord | undefined {
  const r = aggregates.get(fingerprint);
  return r ? { ...r } : undefined;
}

/** 已落盘行数（测试用：验证"100 次同一错误只写 1 行"） */
export function getQuietStorageLogLineCount(): number {
  return linesWritten;
}

/** 落盘通道自身状态（诊断/测试：不弹横幅） */
export function getQuietStorageSinkState(): typeof sinkState & { pending: number } {
  return { ...sinkState, pending: pending.size };
}

/** 清空（测试 / "重置诊断数据"）。会取消未执行的刷新。 */
export function resetQuietStorageLog(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  timerForce = false;
  aggregates.clear();
  pending.clear();
  pendingSince.clear();
  notifiedAt.clear();
  linesWritten = 0;
  capReached = false;
  maxLogLines = MAX_LOG_LINES;
  writeFailures = 0;
  logFilePath = null;
  logFileKey = "";
  resolvedOverride = false;
  logPathOverride = null;
  context = {};
  nowFn = () => Date.now();
  notifyWindowMs = DEFAULT_NOTIFY_WINDOW_MS;
  sinkState.path = null;
  sinkState.linesWritten = 0;
  sinkState.capReached = false;
  sinkState.capSkipped = 0;
  sinkState.appendAttempts = 0;
  sinkState.appendFailures = 0;
  sinkState.lastError = null;
  sinkState.nextRetryAt = 0;
}

/** 测试注入：指定日志文件路径（传 null 恢复按上下文解析） */
export function setQuietStorageLogFilePathForTest(path: string | null): void {
  resolvedOverride = true;
  logPathOverride = path;
  resetFileSinkState();
}

/** 测试注入：时钟与通知窗口（第 QF-3 轮另加 `maxLogLines`，用于验证上限路径不静默丢记录） */
export function configureQuietStoragePolicyForTest(opts: {
  now?: () => number;
  notifyWindowMs?: number;
  maxLogLines?: number;
}): void {
  if (opts.now) nowFn = opts.now;
  if (typeof opts.notifyWindowMs === "number") notifyWindowMs = opts.notifyWindowMs;
  if (typeof opts.maxLogLines === "number") maxLogLines = opts.maxLogLines;
}

/** 当前通知窗口（诊断用） */
export function getQuietStorageNotifyWindowMs(): number {
  return notifyWindowMs;
}
