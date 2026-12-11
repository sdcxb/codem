/**
 * 会话追加日志 ↔ SQLite 索引的桥接（第 78 波）
 *
 * 为什么要单独一层：`database.ts`（底层）需要"回填日志 + 裁剪索引"，而这两件事只能用
 * `message.ts` 的读接口；如果 `database.ts` 直接 import `message.ts` 就会形成
 * `database → message → database` 的模块循环。桥接层放在两者之上、由 `database.ts`
 * **动态 import**，循环就断开了（与 `event-log` 的处理方式一致）。
 */

import {
  listMessagesPage,
  trimIndexedMessages,
  hydrateSessionLog,
  rebuildSessionFts,
  sessionLogReadState,
  releaseSessionLogCache,
  countIndexedMessages,
} from "./message";
import {
  backfillSessionLogBatch,
  sessionLogIdState,
  listSessionLogs,
  flushSessionLogWrites,
  compactSessionLog,
  hiddenFlagOf,
} from "./session-jsonl";
import { hydrateAttachmentsForSession } from "./attachment-files";
import { getStoragePort, hasStoragePort } from "./port";
import { domainReadMany } from "./domain-store";
import { reportPersistFailure } from "./persist-failure";
import { sessionTombstoneBinding } from "./session";
import { getSettingJSON, setSettingJSON } from "./settings";

/**
 * 每次启动维护**最多**回填多少个会话（第 309 波 ✓）。
 *
 * 为什么要有这个上限（真机读数 ✓）：原来的循环对**全部 373 个会话**无条件走一遍
 * （载入消息镜像 + `fts.rebuild` + 回填 + hydrate ✓），而消息镜像 `keepSessions = 3`
 * ⇒ 载入一个逐出一个 ✗ ⇒ 真机 console 里那 1 868 条 `切到会话 …`（占 76% 流量 ✗）。
 * 而该机器上日志文件已有 **391 个** ✓ ⇒ 绝大多数会话**早就回填过** ✓，
 * `backfillSessionLog` 对它们是**一条都不写**的增量语义 ✓ ⇒ 那三件重活是纯开销 ✗。
 *
 * 取 **32** 的依据 ✓：本机会话数 373 ✓、把清扫压到"一次启动约 1/12 的会话" ✓
 * ⇒ 全部覆盖一遍需要十几次启动 ✓（对"回填"这件事足够快 —— 它救的是
 * "索引崩了/被裁"那种**少见**情形 ✓，不是每条消息的必经路径 ✓，
 * 而"索引空但日志有内容"这个**用户可见**的场景已经由
 * `store.ts::ensureSessionLogHydrated` 在**进会话时按需**兜住了 ✓）。
 *
 * ⚠️ 上限**只允许推迟、不允许跳过** ✗：多出来的会话必须计入 `deferredSessions` 并打日志 ✓
 * —— 否则就是"静默没做"✗（这个文件第 62 轮的教训 ✓）。
 */
const DEFAULT_BACKFILL_SWEEP_MAX = 8;

/**
 * 回填分页的**默认页大小**（2026-12：回填必须分页，绝不整份载入）。
 *
 * ## 为什么回填必须分页（用户拒绝了"超大会话跳过"这个取舍）
 *
 * 旧实现是 `listMessages(sessionId)` 拿**整份消息**再写 JSONL —— 几万条 / 几百 MB 的会话
 * 仅为了"把索引里已有的行写进日志"就会把整份正文搬进渲染进程。当时的补救是
 * `MAX_BACKFILL_SESSION_MESSAGES = 5000` + `skippedOversized`：**按大小跳过**。
 * 那条取舍被否掉了 —— 权威日志是"索引坏了能重建"的唯一输入，跳过大会话
 * 等于让**最需要保护的那批会话**永远没有权威副本。
 *
 * 现在的做法：走 `messages.page` 的 keyset 分页，一页一页读、一页一页追加。
 * 渲染进程里**永远只驻留一页**（页大小见下），与会话总条数无关。
 *
 * ## 页大小取 200 的依据
 *
 * - 引擎硬上限是 500（`MAX_MESSAGE_PAGE_LIMIT` / Rust 侧 `MESSAGES_PAGE_MAX_LIMIT`）；
 * - 引擎每页还有 16 MiB 的字节预算（`cap_by_bytes`，至少保留一行）—— 页大小不是
 *   内存上界的唯一来源，但它决定了一次批追加的序列化体积；
 * - 200 条 / 页 ⇒ 20k 条 = 100 页、100 次 `append_file` IPC。逐条追加是 20k 次 IPC，
 *   而 500 条 / 页会把单次 IPC 与序列化峰值再放大 2.5 倍。取中间值。
 */
export const DEFAULT_BACKFILL_PAGE_LIMIT = 200;

/** 分页回填的页大小硬上限（与引擎 `messages.page` 的契约上限一致；超了会被引擎拒绝） */
export const MAX_BACKFILL_PAGE_LIMIT = 500;

/**
 * 回填清扫的**轮转游标**（settings 键）。
 *
 * 没有它，"每次启动只回填 N 个会话"会永远只扫同一批（清单顺序稳定）——
 * 于是"上限只许推迟、不许跳过"就退化成"后面的会话永远不扫"（静默跳过）。
 * 游标按**稳定排序后的会话 id 列表**推进；窗口内的成员每个周期都会被处理一次。
 */
const BACKFILL_CURSOR_KEY = "codem-maintenance-backfill-cursor";

/** settings 读写失败时的进程内兜底游标（`boundedBehindLogSessions` 的同一条思路：宁可慢，不可不扫） */
let backfillCursorMemory = 0;
/** settings 的读写是否已经坏掉（坏了之后只用内存游标，避免"读到旧值 → 原地打转"） */
let backfillCursorPersistBroken = false;

export { trimIndexedMessages };

/**
 * 预热会话里所有外置附件（第 80 波）。
 *
 * 附件读取路径是同步的，而外置内容在文件里 —— 启动维护/进入会话时把外置内容读进内存缓存，
 * 之后同步路径透明命中（`getAttachmentContent` 不会再拿到 `file:` 标记）。
 *
 * @returns 预热的附件数与清理掉的孤儿附件文件数
 */
/**
 * 走端口取「已外置的附件」清单（第 14 轮）。
 *
 * 为什么不让渲染侧自己从域镜像里筛：域镜像对 `attachments` **只投影元数据列**（不含 content），
 * 而"是否外置"这个信息就在 `content` 列（值形如 `file:<路径>`）。
 * 所以过滤放在**引擎侧**（`attachments.externalized`），只把 id + 路径传出来 ——
 * 既拿得到判据，又不会把正文拉进渲染进程。
 *
 * @returns undefined = 端口没接手（A 态走旧库）
 */
async function externalizedViaPort(): Promise<Array<{ id: string; content: string }> | undefined> {
  const port = hasStoragePort() ? getStoragePort() : null;
  // 第 19 轮：`port.kind !== "rust"` 判据已删（`kind` 是常量 "rust"，恒不成立）。
  if (!port) return undefined;
  const probe = port.data as unknown as {
    command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  if (!probe.command) return undefined;
  try {
    const r = await probe.command<{ items?: Array<{ id?: string; path?: string }> }>("attachments.externalized", {});
    const items = r?.items ?? [];
    return items
      .filter((x) => typeof x?.id === "string" && typeof x?.path === "string" && x.path.length > 0)
      .map((x) => ({ id: String(x.id), content: `file:${x.path}` }));
  } catch (e) {
    console.warn("[Attachment] 取外置附件清单失败（本次跳过预热与清理）:", e);
    return undefined;
  }
}

export async function hydrateAllAttachments(): Promise<{ warmed: number; orphansRemoved: number }> {
  const out = { warmed: 0, orphansRemoved: 0 };
  try {
    // P5 第 2 段：走端口读"外置标记"，不再依赖 WASM 库。
    // 这里只读 `content`（值形如 `file:<路径>`），正文本身在文件里、按需预热。
    const markers = await externalizedViaPort();
    let entries: Array<{ id: string; content: string }>;
    /**
     * **只有"标记清单可信"时才允许做孤儿清理**（第 14 轮，破坏性缺陷修正）。
     *
     * 真机/测试实测的形态：B 态下 `attachments` 域镜像**就绪但为空**（附件行压根没有写入
     * 路径，见 `docs/L3-DELETION-PLAN.md` §10）→ `markers = []` → `referenced = ∅`
     * → `pruneOrphanAttachmentFiles` 会把 `<appData>/attachments/` 下**所有**文件当孤儿删掉，
     * 包括迁移前留下的、仍被引用的外置正文。**那是不可逆的数据丢失**。
     *
     * 所以判据从"读到了清单"改成"这份清单是不是权威的"：
     * - 旧库路径（A 态）：附件行只在旧库里，清单权威 → 允许清理；
     * - 端口路径（B 态）：**附件写入路径尚未端口化** → 清单必然为空、不代表"没有附件"
     *   → **只预热、不清理**（预热本身也无害）。
     */
    let listIsAuthoritative = false;
    if (markers) {
      entries = markers;
      // 端口命令 `attachments.externalized` 在**引擎侧**按 `content LIKE 'file:%'` 过滤，
      // 它返回的就是全部外置附件 → 这份清单权威（空 = 确实没有外置附件）。
      listIsAuthoritative = true;
    } else {
      /**
       * B 态（端口在 rust、attachments 域未就绪）：**不去读旧库**（第 17 轮 L4：旧库回退已删）。
       *
       * 旧库在 rust 模式下刻意不存在，读它只会拿到一个异常；而"这次没预热"是可接受的
       * —— 外置正文仍在文件里，读取路径遇到未预热会明确提示并触发一次预取（既有约定）。
       */
      console.warn("[Attachment] attachments 域镜像未就绪，本次跳过外置附件预热与孤儿清理");
      return out;
    }
    out.warmed = await hydrateAttachmentsForSession(entries);

    // 孤儿清理：文件在、数据库里已无对应标记（附件被删/会话被清）→ 磁盘不能只涨不降
    if (!listIsAuthoritative) {
      console.warn(
        "[Attachment] 外置附件标记清单不完整（端口侧附件写入路径未接通）—— 本次跳过孤儿清理，避免误删仍被引用的外置正文",
      );
      return out;
    }
    const referenced = new Set(entries.map((e) => e.content.slice("file:".length)));
    const { pruneOrphanAttachmentFiles } = await import("./attachment-files");
    out.orphansRemoved = (await pruneOrphanAttachmentFiles(referenced)).deletedFiles;
  } catch (e) {
    console.warn("[Attachment] 外置附件预热/清理失败（跳过）:", e);
  }
  return out;
}

/**
 * 分页回填的**进度**（每追加完一页回调一次；测试用它断言"一次只有一页在内存里"）。
 */
export interface BackfillProgress {
  sessionId: string;
  /** 第几页（从 1 开始） */
  pageIndex: number;
  /** 已从索引读到的行数（含已在日志里的） */
  fetched: number;
  /** 已**写进**权威日志的行数 */
  appended: number;
  /** 因日志里已有（含墓碑）而跳过的行数 */
  skippedExisting: number;
  /** 索引侧总行数（与 `includeHidden` 过滤条件一致；不随游标变化） */
  total: number;
  /** 更旧的方向是否还有（`true` = 本页不是最老的一页） */
  hasMore: boolean;
}

export interface BackfillFromIndexOptions {
  /** 每页最多几条（默认 `DEFAULT_BACKFILL_PAGE_LIMIT = 200`，硬上限 `MAX_BACKFILL_PAGE_LIMIT = 500`） */
  pageLimit?: number;
  /** 每页追加完回调一次（进度观测 / 测试断言用） */
  onProgress?: (progress: BackfillProgress) => void;
  /**
   * 是否连 `hidden`（压缩隐藏 / 索引裁剪）行一起回填，**默认 `true`**。
   *
   * 为什么默认要带上它们：权威日志是"索引坏了能重建"的唯一输入，而
   * - 压缩隐藏行（`hidden=1, trimmed=0`）如果不在日志里，重建后它就不存在了
   *   （"压缩过的旧消息"永久丢失，或反过来哪天被当成新行复活）；
   * - 索引裁剪行（`hidden=1, trimmed=1`）**正文只在日志里有**（索引里那行被裁了）——
   *   不带它们，回填就把"被裁历史仍读得到"这条不变量亲手删掉。
   * 读路径（`listMessagesMerged`）对隐藏行有自己的过滤，所以多写这些行**不改变界面**。
   */
  includeHidden?: boolean;
  /** 回填完成后是否刷新日志镜像（默认：只在"本来就 hydrate 过"时刷新，见 `backfillAllSessions`） */
  hydrateLogMirror?: boolean;
}

export interface BackfillFromIndexResult {
  sessionId: string;
  /** 写进日志的消息数 */
  appended: number;
  /** 从索引分页读到的行数（含已在日志里的） */
  fetched: number;
  /** 因日志里已有（含墓碑）而跳过的行数 */
  skippedExisting: number;
  /** 读了几页 */
  pages: number;
  /** 索引侧总行数（`messages.page` 的 total） */
  total: number;
}

/**
 * 把**一个会话**的索引历史**分页**回填进 JSONL 权威日志（2026-12，取代按大小跳过）。
 *
 * ## 方向：从最新一页往最旧翻（引擎只有 `before` keyset）
 *
 * `messages.page` 的游标是 `(timestamp, id) < (before_timestamp, before_id)` ——
 * **只有"向上翻"一个方向**（`repo.rs::messages_page`）。加 `after` 需要改 Rust 契约；
 * 这里选择**不改引擎**：从最新一页开始，每页只保留这一页，翻到 `has_more === false`。
 *
 * 为什么倒序追加是安全的（不是"把时间线写反了"）：
 * - 日志的读路径（`readSessionMessages`）**先按 id 后写者胜、再按 timestamp 排序**，
 *   文件里的物理顺序不参与语义；
 * - 回填只写"日志里还没有的 id"（`backfillSessionLogBatch` 按 id 去重），
 *   同一 id 不会出现两份互相覆盖的记录；
 * - 崩在中途时，**最新的历史已经先落盘**（读者最需要的尾部），下次幂等补完其余部分。
 *
 * ## 内存上界（与"会话有多大"无关）
 *
 * - 渲染进程里只有**一页**消息（默认 200 条、硬上限 500，且引擎每页还有 16 MiB 字节预算）；
 * - 一次批追加的序列化文本也只覆盖这一页；
 * - 另外只驻留"日志已有 id"的集合（≈ (id 长度 + 24) 字节/唯一 id）——
 *   不读正文、不读整份日志（`sessionLogIdState` 是分窗流式扫描）。
 *
 * ## 幂等 / 重试
 *
 * 重复调用只会补"日志里还没有的"；已写的页在下次调用里全部走 `skippedExisting`。
 * 因此**中途失败后重试**不会让日志变大：重试会重新读到已经写过的前几页（全部跳过），
 * 再继续往更旧的方向补完。没有"每轮最多几页"的开关 —— 页数上限会破坏这个续跑语义
 * （每轮都从最新一页开始，前 N 页永远被跳过、又永远占着页预算），所以刻意不提供。
 *
 * @throws `MessagePageError`（分页读失败 / 端口没有这个能力）或批次写失败 ——
 *         调用方必须把"抛了"当成"这个会话本次没做完"，**不许**当成"没有可回填的"。
 */
export async function backfillSessionLogFromIndex(
  sessionId: string,
  opts: BackfillFromIndexOptions = {},
): Promise<BackfillFromIndexResult> {
  const rawLimit = Math.floor(Number(opts.pageLimit ?? DEFAULT_BACKFILL_PAGE_LIMIT));
  const pageLimit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, MAX_BACKFILL_PAGE_LIMIT)
    : DEFAULT_BACKFILL_PAGE_LIMIT;
  const includeHidden = opts.includeHidden !== false;

  /**
   * 在途追加先落盘：id 快照必须包含刚刚写下的行，否则同一 id 会被再写一遍
   * （只等**本会话**的写，不阻塞其它会话 —— 维护是后台任务）。
   */
  await flushSessionLogWrites(sessionId);
  /** 日志已有 id 的**流式快照**：一次扫描，逐页复用（不是每页扫一遍日志） */
  const state = await sessionLogIdState(sessionId);

  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;
  let pages = 0;
  let fetched = 0;
  let appended = 0;
  let skippedExisting = 0;
  let total = 0;

  for (;;) {
    const page = await listMessagesPage(sessionId, {
      limit: pageLimit,
      includeHidden,
      /** 工具调用必须随页取：否则回填出来的日志会**丢工具调用**（重建后工具结果消失） */
      includeToolCalls: true,
      ...(cursor ? { beforeTimestamp: cursor.beforeTimestamp, beforeId: cursor.beforeId } : {}),
    });
    pages += 1;
    fetched += page.items.length;
    total = page.total;
    const batch = await backfillSessionLogBatch(sessionId, page.items, state);
    appended += batch.appended;
    skippedExisting += batch.skipped;
    opts.onProgress?.({
      sessionId,
      pageIndex: pages,
      fetched,
      appended,
      skippedExisting,
      total,
      hasMore: page.hasMore,
    });
    if (!page.hasMore) break;
    const oldest = page.items[0];
    if (!oldest) {
      /**
       * `has_more === true` 却说"这一页是空的" —— 游标无法前进。
       * 如实抛（调用方计数并重试），**不许**当成"到头了"（那会把完整的会话谎报成回填完）。
       */
      throw new Error(
        `messages.page 返回 has_more=true 但本页为空（会话 ${sessionId}）：游标无法前进，停止以免死循环`,
      );
    }
    const next = { beforeTimestamp: oldest.timestamp, beforeId: oldest.id };
    if (!Number.isFinite(next.beforeTimestamp) || typeof next.beforeId !== "string" || next.beforeId.length === 0) {
      throw new Error(`messages.page 的最旧一行缺少可用游标（会话 ${sessionId}）：停止以免重复读同一页`);
    }
    if (cursor && cursor.beforeTimestamp === next.beforeTimestamp && cursor.beforeId === next.beforeId) {
      /** 游标没前进（引擎忽略游标 / 同一页反复返回）——停，不空转 */
      throw new Error(`messages.page 的游标没有前进（会话 ${sessionId}，页 ${pages}）：停止以免死循环`);
    }
    if (pages > total + 1) {
      /**
       * 兜底：每页至少一行、游标严格递减 ⇒ 页数不可能超过总行数 + 1。
       * 超过说明契约被破坏（例如引擎不按游标过滤），同样如实抛而不是跑到天荒地老。
       */
      throw new Error(`messages.page 的页数(${pages})超过总数(${total}) + 1（会话 ${sessionId}）：分页契约异常`);
    }
    cursor = next;
  }

  /**
   * WS4：**只在两种情况下**把日志读回内存镜像（见 `backfillAllSessions` 的长注释）：
   * - 调用方显式要求（`hydrateLogMirror: true`）；
   * - 这个会话**已经被读者 hydrate 过**（镜像本来就在内存里，刷新不新增驻留）。
   */
  if (opts.hydrateLogMirror === true || sessionLogReadState(sessionId) === "hydrated") {
    await hydrateSessionLog(sessionId);
  } else if (sessionLogReadState(sessionId) === "failed") {
    /**
     * 回填**刚刚写成功**，说明这个会话先前那次"读失败"可能已经过时（IPC/权限瞬时故障）。
     * 只**清掉定论标记**，让读者下次进入会话时按需重读；**不在这里 hydrate**
     * —— 否则又变成"启动维护为了修一个失败标记把正文读进内存"。
     */
    releaseSessionLogCache(sessionId, "回填成功后重置可能过时的读失败标记");
  }

  return { sessionId, appended, fetched, skippedExisting, pages, total };
}

/** 读回填轮转游标（settings 读失败 → 进程内兜底游标；两者都只影响"从哪开始"，不影响语义） */
function readBackfillCursor(len: number): number {
  if (len <= 0) return 0;
  if (!backfillCursorPersistBroken) {
    try {
      const raw = getSettingJSON<number | null>(BACKFILL_CURSOR_KEY, null);
      if (typeof raw === "number" && Number.isFinite(raw)) {
        backfillCursorMemory = Math.max(0, Math.floor(raw)) % len;
      }
    } catch {
      backfillCursorPersistBroken = true;
    }
  }
  return backfillCursorMemory % len;
}

/** 记下下一轮的起点（写失败只影响跨进程轮转，进程内游标仍然推进 —— 不许因此退回"永远扫前 N 个"） */
function writeBackfillCursor(next: number): void {
  backfillCursorMemory = next;
  if (backfillCursorPersistBroken) return;
  try {
    setSettingJSON(BACKFILL_CURSOR_KEY, next);
  } catch {
    backfillCursorPersistBroken = true;
  }
}

/**
 * 测试隔离：把轮转游标与"落库坏了"标记复位（生产不需要复位它 ——
 * 游标是**跨启动**的状态，复位只会让下一次维护从头扫）。
 */
export function __resetBackfillSweepCursorForTests(): void {
  backfillCursorMemory = 0;
  backfillCursorPersistBroken = false;
}

/**
 * 把**每个会话**的 SQLite 历史回填进追加日志（幂等：已存在的消息不会被重复追加）。
 *
 * 迁移语义：从这一版起，追加日志是权威存储；SQLite 退化为可重建的查询索引。
 * 老会话第一次跑维护时会被回填一次，之后只有新消息会追加。
 *
 * ## 2026-12：回填从"整份载入"改成**分页流式**（用户否掉了按大小跳过）
 *
 * 旧实现 `listMessages(sessionId)` 一次拿整份消息，于是给超大会话加了
 * `MAX_BACKFILL_SESSION_MESSAGES = 5000` + `skippedOversized` 的**按大小跳过**。
 * 那个取舍被否掉了：权威日志是"索引坏了能重建"的唯一输入，跳过大会话等于让
 * **最需要保护的那批会话**永远没有权威副本。
 *
 * 现在每个会话都走 `backfillSessionLogFromIndex`：`messages.page` 一页页读、
 * 一页页批追加；渲染进程只驻留**一页**。`skippedOversized` 字段因此删除
 * （它不在返回值里 —— 也就不可能有人再按大小跳过）。
 *
 * ## 第 309 波：**有界 + 优先补真缺的**（保留）
 *
 * 一次启动维护把全部会话逐个走一遍曾经是 console 噪声（`切到会话 …` 1 868 条 = 76%）
 * 的主因。现在每轮最多 `maxSessions`（默认 8）个，超出的计入 `deferredSessions`
 * —— ⚠️ **上限只允许"推迟"，不允许"跳过"**：轮转游标保证窗口按周期推进，
 * 每个会话最终都会被扫到（不是"清单顺序稳定 ⇒ 永远只扫前 8 个"）。
 * 窗口内仍然"还没有日志文件"的优先。
 *
 * ## 消息镜像就绪与否**不再影响回填**
 *
 * 第 62 轮的契约（先 `waitForMessageMirrors`，等不到就 `skippedUnreadable`）是为
 * `listMessages` 那条"镜像未就绪返回空数组"的路径写的。分页读直接走引擎命令
 * （`messages.page`），不需要消息镜像 —— 所以镜像没就绪也照常回填。
 * `skippedUnreadable` 现在的含义是：**索引分页读失败 / 批次写失败**，这个会话
 * 本次没做完（下次维护重试），与"没有可回填的"分得开。
 *
 * ## WS4：回填之后**不再无条件** hydrate 日志
 *
 * - 从未读过（`pending` / `failed`）⇒ **不 hydrate**（读者进入会话时按需读）；
 * - 已经被读者 hydrate 过（用户正开着它）⇒ 刷新一次（本来就在内存里，不新增驻留）；
 * - `hydrateLogMirror: true` ⇒ 旧行为（显式要求预热，留给测试/工具）。
 *
 * @returns `backfilled` = 本次回填的消息数；`skippedUnreadable` = 本次**没做完**的会话数
 *          （分页读失败 / 批次写失败；不是"没有可回填的"）；`deferredSessions` = 轮转推迟数
 */
export async function backfillAllSessions(
  opts: {
    maxSessions?: number;
    /** 每页最多几条（透传 `backfillSessionLogFromIndex`；默认 200） */
    pageLimit?: number;
    hydrateLogMirror?: boolean;
    /**
     * 维护对账时**已经数出来**的日志活消息数（会话 id → 条数）。
     *
     * 用途只有一个：判定"日志是否已经覆盖索引"（`logCount >= index.total`），
     * 覆盖时**跳过**该会话的分页回填与 FTS 重建。500k 已回填会话如果照旧分页，
     * 要为 2500 页 × (读 200 行 + 比对) 付一遍读放大，而实际**一行都不会追加** ——
     * 真机实测投影 26.5 分钟。判定只在调用方提供了可信计数时生效
     * （没提供 ⇒ 行为与旧实现完全一致，不做任何猜测）。
     */
    logCounts?: ReadonlyMap<string, number>;
  } = {},
): Promise<{
  backfilled: number;
  skippedUnreadable: number;
  deferredSessions: number;
  /**
   * 因**日志已覆盖索引**而跳过回填的会话数。
   *
   * 与"没做完"（`skippedUnreadable`）和"推迟"（`deferredSessions`）都不同：
   * 这是"确实没有可回填的"，且判据可复述（日志唯一 id 数 ≥ 索引总行数）。
   */
  skippedCovered: number;
}> {
  // 第 17 轮（L4）：原来的 `await initDatabase()` 已删 —— 它的唯一作用是"确保旧库存在"，
  // 而新架构下旧库刻意不加载（那次调用只会把 sql.js 拖进渲染进程）。
  /**
   * 会话清单：**端口优先**（第 12 轮）。
   *
   * 原来只有 `tryGetDatabase()` 一条路径 —— rust 模式下旧库刻意不存在 → 清单为空 →
   * 循环一次都不进 → 函数返回 0，日志打出"回填 0 条"这种**看着正常、实则整件事没做**的结果
   * （回填是"日志成为权威副本"的前提，长期不执行意味着崩溃后无从重建）。
   * 现在从端口枚举；端口没接手（A 态）才回退旧库。
   */
  const fromPort = domainReadMany<Record<string, unknown>>("sessions", (r) => r);
  if (!fromPort) {
    // 第 17 轮（L4）：旧库回退（`SELECT DISTINCT session_id FROM messages`）已删 ——
    // 镜像未就绪时如实跳过，下次维护重试（静默"回填 0 条"才是要避免的那种假正常）。
    console.warn("[SessionLog] sessions 域镜像未就绪，本次跳过回填（下次维护会重试）");
    return { backfilled: 0, skippedUnreadable: 0, deferredSessions: 0, skippedCovered: 0 };
  }
  const allIds = [...new Set(fromPort.map((r) => String(r.id ?? "")).filter((id) => id.length > 0))].sort();
  if (allIds.length === 0) {
    return { backfilled: 0, skippedUnreadable: 0, deferredSessions: 0, skippedCovered: 0 };
  }

  /**
   * ## 轮转窗口（2026-12 补：否则"推迟"会变成"永远不扫"）
   *
   * 旧实现是 `[...needFirst, ...rest].slice(0, maxSessions)`。清单顺序来自 `sessions`
   * 域镜像（按插入序、稳定），于是**所有会话都有日志之后**每一轮都只扫同一批前 8 个，
   * 后面的会话**永远不会**被扫到 —— 那不是"推迟"，是静默跳过。
   *
   * 现在按**稳定排序（id）后的全量清单**取一个长度 `maxSessions` 的窗口，游标每轮推进
   * `window.length`：`ceil(N / maxSessions)` 轮就覆盖全部会话。窗口内仍然"没有日志文件"的优先
   * （优先级只改窗口内的顺序，不改成员 —— 保证每个会话确实会被处理到）。
   */
  const maxSessions = Math.max(1, opts.maxSessions ?? DEFAULT_BACKFILL_SWEEP_MAX);
  const rotate = allIds.length > maxSessions;
  const start = rotate ? readBackfillCursor(allIds.length) : 0;
  const window = rotate
    ? [...allIds.slice(start), ...allIds.slice(0, start)].slice(0, maxSessions)
    : allIds;
  if (rotate) writeBackfillCursor((start + window.length) % allIds.length);
  const withLog = new Set(await listSessionLogs());
  /** 真缺的（连日志文件都没有）优先 ✓ —— 只在窗口内重排 */
  const needFirst = window.filter((id) => !withLog.has(id));
  const rest = window.filter((id) => withLog.has(id));
  const sweep = [...needFirst, ...rest];
  const deferredSessions = Math.max(0, allIds.length - sweep.length);
  if (deferredSessions > 0) {
    console.log(
      `[SessionLog] 本次只回填 ${sweep.length}/${allIds.length} 个会话（轮转起点 ${start}；` +
        `窗口内 ${needFirst.length} 个**还没有日志文件**的优先）` +
        `；其余 ${deferredSessions} 个**推迟到下次维护**（有界清扫，游标保证最终覆盖全部会话）`,
    );
  }

  /**
   * 2026-12：**串行**处理（一次只碰一个会话）。
   *
   * 旧的 `waitForMessageMirrors(sweep, budget)` 会把最多 8 个会话的 `ensureLoaded`
   * 一起发起（每个都可能拉起几十 MB 镜像）。分页回填不再需要镜像，这里改成
   * 一次只做一页/一个会话 —— 峰值内存与"同时处理的会话数"无关。
   */
  let total = 0;
  let skippedUnreadable = 0;
  let skippedCovered = 0;
  for (const sessionId of sweep) {
    try {
      /**
       * ## 2026-12：日志已覆盖索引 ⇒ 这一轮**没有可回填的行**
       *
       * 判据：对账阶段数出的日志唯一 id 数 ≥ `messages.count.total`（含 hidden）。
       * 与 `detectSessionsBehindLog` 的"索引行数 < 日志 id 数"是同一条集合语义的
       * 两个方向：反向（索引有、日志缺）在"日志 id 数 ≥ 索引行数"时不可能成立。
       *
       * 覆盖时不做 `fts.rebuild` 也不分页 —— 两者都只会读完整会话再原样写回。
       * 500k 已回填会话的分页投影是 26.5 分钟（真机），而追加数恒为 0。
       * 没有可信计数（`logCounts` 未提供 / 读缓存失败）时退回旧行为，绝不猜。
       */
      const knownLogCount = opts.logCounts?.get(sessionId);
      if (knownLogCount !== undefined && knownLogCount > 0) {
        const counted = await countIndexedMessages(sessionId);
        if (counted && counted.total > 0 && knownLogCount >= counted.total) {
          skippedCovered += 1;
          continue;
        }
      }
      // 索引与日志对齐（含孤儿清理与补齐）—— 与旧实现同一条顺序，失败时本会话本次视为没做完
      await rebuildSessionFts(sessionId);
      const result = await backfillSessionLogFromIndex(sessionId, {
        pageLimit: opts.pageLimit,
        hydrateLogMirror: opts.hydrateLogMirror,
      });
      total += result.appended;
    } catch (e) {
      /**
       * 分页读失败 / 批次写失败：**本次没做完**，如实计数并留给下次维护重试。
       * ⚠️ 不许把它当成"没有可回填的"（那正是第 62 轮"回填 0 条"的形态）。
       */
      skippedUnreadable += 1;
      console.warn(`[SessionLog] 会话 ${sessionId} 回填失败（本次没做完，下次维护重试）:`, e);
    }
  }
  if (skippedCovered > 0) {
    console.log(
      `[SessionLog] ${skippedCovered} 个会话的日志已覆盖索引（日志唯一 id 数 ≥ 索引总行数）→` +
        ` 跳过回填与 FTS 重建（没有一行可补；不读页、不扫第二遍日志）`,
    );
  }
  if (skippedUnreadable > 0) {
    reportPersistFailure(
      "sessionLog.backfill",
      new Error(`${skippedUnreadable} 个会话回填未完成`),
      `${skippedUnreadable} 个会话本次**没有回填完**（不计入"回填 0 条"）：` +
        `索引分页读失败或批次写盘失败（两者在日志里分别有 warn）。` +
        `权威日志缺行意味着索引损坏后这些会话无法完整重建；下次维护会重试`,
    );
  }
  return { backfilled: total, skippedUnreadable, deferredSessions, skippedCovered };
}

/** 已存在日志文件的会话数（诊断用） */
export async function countSessionLogs(): Promise<number> {
  return (await listSessionLogs()).length;
}

// ========== 索引重建（第 91 波：自愈） ==========

/**
 * 从**权威日志**重建查询索引。
 *
 * 为什么这是"数据库崩了也不丢数据"的最后一块拼图：
 * 分层本来就写着"日志是权威、索引可重建"，但**重建方向从来没有实现过** ——
 * 只有"索引 → 日志"的回填（`backfillAllSessions`）。于是索引一崩（WASM 陷阱、
 * 索引文件损坏、被裁剪过），用户只能重启撞运气；索引里的附件/工具调用也不会自己回来。
 *
 * 现在：日志里有什么，索引就能重建出什么（幂等：同 id 覆盖写）。
 * 触发点有两个：①启动维护时若发现"上次崩溃"标记；②手工/维护显式调用。
 *
 * ## P5 第 2 段：改走端口（不再依赖 WASM 库）
 *
 * 原实现是一整套裸 SQL（`BEGIN; INSERT sessions; INSERT messages; DELETE tool_calls;
 * INSERT tool_calls; COMMIT`）。搬到端口后有两条硬要求：
 * 1. **必须是一个事务** —— 拆成多条 IPC 时中途失败会留下"会话行在、消息只写了一半"
 *    的半截索引，比不重建更糟。因此 Rust 侧做成一条复合命令 `messages.rebuild_index`；
 * 2. **`hidden` 与 `parent_message_id` / `metadata` 必须还原** ——
 *    日志里记着压缩状态与消息链，重建后不一致会让被压缩的消息复活
 *    （`messages.upsert_index` 的 hidden 语义见 repo.rs 的注释）。
 *
 * 端口不可用时（第 19 轮：只剩"端口未注册"这一种形态，wasm 回滚已随旧引擎删除）
 * 继续走原来的旧路径。
 *
 * @returns 重建的会话数与消息数（`skippedDeleted` = 因**会话墓碑**被跳过的会话数）
 */
export async function rebuildIndexFromSessionLogs(
  sessionId?: string,
  /**
   * WS4（2026-12）：`refreshMirror` 默认 `true`（保持既有行为）。
   *
   * **启动维护的两条重建路径都传 `false`**（崩溃自愈的全量重建 / 索引落后修复）：
   * 重建只写索引、不改日志，所以**不需要**把重建后的会话正文再读进
   * `cachedLogMessages`（日志本身没被重建改动，镜像若已存在仍是它的正确投影；
   * 若不存在，更不该为了修复索引而把整份正文驻留）。
   */
  options: { refreshMirror?: boolean } = {},
): Promise<{
  sessions: number;
  messages: number;
  /** 因"日志里有会话墓碑"被跳过的会话数（B-1：跳过必须**如实计数并上报**，不能静默） */
  skippedDeleted: number;
  /**
   * 墓碑被**作废**的会话数（第 184 波存储审计 S1）。
   *
   * 日志里有墓碑、但 `sessions` 镜像里**还有这一行** ⇒ 那次删除没成（或被队满/老化丢弃），
   * 此时按"仍存在的会话"照常重建。这个计数长期应当是 0；不是 0 就说明删除链路上
   * 出过"墓碑已落盘、行没删掉"的事（必须能在日志里看见，否则只剩"会话怎么又回来了"）。
   */
  voidedTombstones: number;
  /** 因会话没有任何消息而跳过的会话数（诊断用：与"已删除"区分开，两者含义完全不同） */
  skippedEmpty: number;
  /**
   * 本次重建时**没能取到项目归属**的会话数（第 45 轮）。
   *
   * 取不到时仍然传 `""`（引擎的缺省语义），而 `""` = **全局项目** ——
   * 也就是说这些会话会掉进"全局对话"。这个计数就是那件事的可见性：
   * **它是 0 才说明"复活的会话归属正确"**。
   */
  withoutProject: number;
}> {
  // 第 17 轮（L4）：原来的 `await initDatabase()` 已删（同上：只为"确保旧库存在"）。
  const targets = sessionId ? [sessionId] : await listSessionLogs();
  const out = { sessions: 0, messages: 0, skippedDeleted: 0, skippedEmpty: 0, withoutProject: 0, voidedTombstones: 0 };

  /**
   * ## 项目归属从哪来（第 45 轮）
   *
   * 引擎侧 `messages_rebuild_index` 原来把 `project_id` **硬编码为 `''`** ——
   * 于是"索引重建复活的会话"全部掉进"全局对话"（真机形态：删掉的会话自愈后
   * 出现在全局项目下、标题看着像一句用户话）。现在它支持 `sessions[].project_id`，
   * 而权威日志（JSONL）里**没有**这一列 —— 它记的是消息，不是会话归属。
   *
   * 所以归属只能从**会话元数据**取，也就是 `sessions` 域镜像（`sessions` 是小表，
   * 域镜像的适用边界正好覆盖它）。**必须在下面那次重建写库之前读** ——
   * 重建会 upsert `sessions` 行，读完再读就不是"重建前的归属"了。
   *
   * 取不到的两种情况，都是**如实退让**而不是猜：
   * 1. 镜像未就绪 / 没接手（`domainReadMany` 返回 undefined）→ 全部按 `""`，
   *    并在返回值里报 `withoutProject`；
   * 2. 这个会话在 `sessions` 里没有行（库被清过、或这个会话只存在于 JSONL）→ 同样报数。
   *
   * ⚠️ 刻意**不**去猜（比如"按消息 id 前缀推断"或"取上次已知的归属"）：
   * 猜错的后果是把用户的会话挂到**别的项目**下，那比落到全局项目更难发现。
   */
  const projectOf = new Map<string, string>();
  const sessionRows = domainReadMany<Record<string, unknown>>("sessions", (r) => r);
  if (sessionRows) {
    for (const row of sessionRows) {
      const id = String(row.id ?? "");
      if (id) projectOf.set(id, String(row.project_id ?? ""));
    }
  } else {
    console.warn(
      "[SessionLog] sessions 域镜像未就绪：本次重建的项目归属取不到，复活的会话会落到全局项目（已计入 withoutProject）",
    );
  }

  // 先把日志全部读出来（异步），再决定走端口还是旧路径
  const batches: Array<{
    id: string;
    projectId: string;
    messages: Awaited<ReturnType<typeof readSessionMessages>>["messages"];
  }> = [];
  const { readSessionMessages, isSessionDeleted } = await import("./session-jsonl");
  for (const sid of targets) {
    try {
      /**
       * **B-1：先读会话墓碑，被删过的会话绝不写回索引。**
       *
       * 为什么必须放在"读消息"之前、且单独一次读：墓碑行会被
       * `readSessionMessages` 丢掉（后写者胜的删除语义），从它的返回值里
       * **看不出**这个会话被删过 —— 只看"有没有消息"会把"已删除"与"日志还空着"
       * 混成一件事，而前者应该永久跳过、后者只是这次没得写。
       *
       * 计数为什么不省：跳过而不计数，真机上就变成了"重建了 N 个会话"里悄悄少了几个，
       * 而少了的那几个恰恰是**用户显式删掉的**——一旦哪天墓碑机制失效，唯一能发现的
       * 窗口就是这行数字对不上。所以它进返回值、进维护汇总、进日志。
       */
      if (await isSessionDeleted(sid)) {
        /**
         * ## 第 184 波存储审计 S1：墓碑**必须能被作废**
         *
         * 墓碑是 append-only、没有撤销入口，而删除失败（`domainDelete` 返回 false）
         * 或那次写被队满 / 15s 老化丢弃时，墓碑已经落盘、`sessions` 行却还在。
         * 只按"日志里有墓碑"跳过，就等于把这个**仍然存在的会话永久排除在重建之外**：
         * 空库恢复之后它不会回到 `sessions` 表，会话从侧栏彻底消失。
         *
         * 所以先问一句"库里还有没有这一行"（`sessionTombstoneBinding`）：
         * `false` = 墓碑作废（行还在）→ 照常重建并如实计数；否则按已删除跳过。
         * `undefined`（`sessions` 域镜像未就绪）时按最保守处理：仍然跳过 ——
         * 宁可晚一次重建，也不要在"判不了"的时候把用户明确删掉的会话复活。
         */
        const binding = sessionTombstoneBinding(sid);
        if (binding === false) {
          out.voidedTombstones++;
        } else {
          out.skippedDeleted++;
          continue;
        }
      }
      const { messages } = await readSessionMessages(sid);
      if (messages.length === 0) {
        out.skippedEmpty++;
        continue;
      }
      const projectId = projectOf.get(sid);
      if (projectId === undefined) out.withoutProject++;
      batches.push({ id: sid, projectId: projectId ?? "", messages });
    } catch (e) {
      console.warn(`[SessionLog] 会话 ${sid} 日志读取失败（跳过）:`, e);
    }
  }
  if (out.skippedDeleted > 0) {
    console.log(
      `[Database] 索引重建：跳过 ${out.skippedDeleted} 个**已删除**会话（日志里有会话墓碑，绝不复活）`,
    );
  }
  if (out.voidedTombstones > 0) {
    /**
     * 如实上报：这些会话的日志里有墓碑，但库里**还有会话行** ——
     * 说明某次删除没成或被丢弃。此时按"仍存在的会话"重建（S1），但这件事必须可见。
     */
    console.warn(
      `[Database] 索引重建：${out.voidedTombstones} 个会话的日志里有墓碑但 sessions 里仍有行` +
        "（上次删除没成 / 那次写被队满或老化丢弃）→ **墓碑作废**，照常重建（否则这些会话会被永久跳过）",
    );
  }
  if (out.withoutProject > 0) {
    console.warn(
      `[Database] 索引重建：${out.withoutProject} 个会话取不到项目归属（会话元数据里没有它们）` +
        "—— 这些会话会落到全局项目；这个数字应当长期为 0",
    );
  }
  if (batches.length === 0) return out;

  const port = hasStoragePort() ? getStoragePort() : null;
  // 第 19 轮：`port && port.kind === "rust"` 的 kind 判据已删（恒为真）。
  if (port) {
    const payload = {
      sessions: batches.map((b) => ({
        id: b.id,
        /**
         * 项目归属（第 45 轮）。引擎侧 `INSERT ... ON CONFLICT(id) DO UPDATE` **不碰这一列**，
         * 所以它只影响"新建的行" —— 正是需要它影响的那部分（已存在的会话归属不变）。
         */
        project_id: b.projectId,
        messages: b.messages.map((rec) => ({
          id: rec.id,
          session_id: b.id,
          role: rec.role,
          content: rec.content ?? "",
          reasoning: (rec as { reasoning?: string | null }).reasoning ?? null,
          timestamp: rec.timestamp ?? Date.now(),
          model: (rec as { model?: string | null }).model ?? null,
          status: (rec as { status?: string }).status ?? "done",
          /*
           * 压缩状态必须还原（否则被压缩的消息会复活）。
           *
           * ⚠️ 第 47 轮补（数据面审计 P1-1）：这里原来读的是 `(rec as {hidden?}).hidden ?? 0`
           * —— 而**日志从来没有写过 `hidden`**（`JsonlMessageRecord` 的白名单里没有它）。
           * 于是这一行恒等于 0，注释里那句"必须还原"是一句**做不到的承诺**：
           * 索引重建之后（`hidden=1` 的行被当新行插入）所有被压缩的消息原地复活，
           * 用户列表凭空多出几百条旧消息、模型上下文跟着涨回去。
           * 现在写侧把非 0 的 `hidden` 记进日志、这里读回来，重建路径按它落库。
           *
           * ⚠️ 第 184 波存储审计 S2：`hidden` 是**数字**（日志写的是 `Number(...)`），
           * 所以这里改成共用 `session-jsonl.ts::hiddenFlagOf` —— 写侧 / 读侧
           * （`logMirrorMessage`）/ 这里 / 合并防线（`listMessagesMerged`）**同一份判定**，
           * 不再各写一遍（其中一份曾把数字与布尔比，那道防线因此从未生效）。
           *
           * ⚠️ 刻意**不**在这里传 `trimmed`：引擎的 `MessageFields` 里没有这个字段，
           * 送了也不会被读 —— 传一个"没人读的参数"会让下一个人以为它生效了。
           * 新插入行的 `trimmed` 由 SQL 默认 0（"新行不可能曾经被裁过"），
           * 已存在行则由引擎保持原值（见 `repo.rs` 里那段长注释）。
           */
          hidden: hiddenFlagOf(rec),
          parent_message_id: (rec as { parentMessageId?: string | null }).parentMessageId ?? null,
          metadata: (rec as { metadata?: unknown }).metadata ?? null,
          tool_calls: (rec as { toolCalls?: unknown[] }).toolCalls ?? null,
          /**
           * B-3：`generated_files` / `retrieved_sources` 也要还原。
           *
           * 这两个 JSON 列在**索引重建**这条路上原来整个缺席（连 `generated_files` 都没传）——
           * 于是"索引可从日志重建"对它们不成立：重建之后消息上的生成文件标记与引用来源
           * 永久消失。日志里既然已经记了（见 `session-jsonl.ts` 的白名单），就必须送回去。
           */
          generated_files: (rec as { generatedFiles?: unknown }).generatedFiles ?? null,
          retrieved_sources: (rec as { retrievedSources?: unknown }).retrievedSources ?? null,
        })),
      })),
    };
    try {
      /**
       * ⚠️ **必须用 `command`（结构化结果），不能用 `execute`**（第 14 轮修正）。
       *
       * `data.execute` 按契约只返回 `{ written }`（`rust-port.ts`），而这里要读的是
       * `{ sessions, messages }`（Rust 侧 `messages_rebuild_index` 确实这么返回）。
       * 用 `execute` 读不到字段 → `?? 0` 兜底 → **真机上"索引重建写成功、计数恒为 0"**：
       * `runDatabaseMaintenance` 的 `rebuiltIndexMessages` 永远是 0，
       * 那行"索引已从权威日志重建…"的日志**永远打不出来**。
       * 这与 `migration.auto` 上踩过的坑（`{written}` 压平）是同一个。
       */
      const probe = port.data as unknown as {
        command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
      };
      const r: { sessions?: number; messages?: number } = probe.command
        ? await probe.command<{ sessions?: number; messages?: number }>("messages.rebuild_index", payload)
        : ((await port.data.execute("messages.rebuild_index", payload)) as unknown as {
            sessions?: number;
            messages?: number;
          });
      out.sessions = r?.sessions ?? batches.length;
      /**
       * 计数读不到时**不再静默取 0**：旧行为会让"写成功但计数 0"看起来像"没重建"。
       * 这里以"确实送进去的消息条数"作为下界（写入是单事务，失败会抛而不是返回 0）。
       */
      out.messages =
        typeof r?.messages === "number" && r.messages > 0
          ? r.messages
          : batches.reduce((n, b) => n + b.messages.length, 0);
      // 重建后把镜像换成新数据（否则镜像里还是崩溃前的旧集合）。
      // WS4：启动维护的两条重建路径都传 `refreshMirror:false` —— 不把正文读回渲染进程。
      if (options.refreshMirror !== false) {
        for (const b of batches) await hydrateSessionLog(b.id);
      }
      if (out.messages > 0) {
        console.log(
          `[Database] 索引已从权威日志重建（Rust 单事务）：${out.sessions} 个会话 / ${out.messages} 条消息` +
            // B-1：跳过数必须出现在这一行里，否则"整件事做了多少"看不出来
            (out.skippedDeleted > 0 ? `，跳过 ${out.skippedDeleted} 个已删除会话` : ""),
        );
      }
      return out;
    } catch (e) {
      /*
       * 第 104 轮：这句 `extra` 原来写着「**已回退旧路径重试**」—— 但那段回退**第 17 轮就删了**
       * （见下面 425 行起的注释：旧库在 B 态刻意不存在，回退只会把真实失败原因换成一个无关异常）。
       * 也就是说提示条一直在告诉用户"我们重试过了"，而实际上没有。改成事实：
       * 本次重建没有完成，交给下一次维护重试。
       */
      reportPersistFailure(
        "sessionLog.rebuildIndex",
        e,
        "Rust 侧索引重建失败：本次重建**没有完成**（旧路径回退已在第 17 轮删除），下一次维护会再试",
      );
    }
  }

  /**
   * 第 17 轮（L4）：旧库回退（"回退旧路径再试一次"的整段重建）已删。
   *
   * 那段代码在 A 态成立，在 B 态却只会撞上"旧库刻意不存在"，把**真实的失败原因**
   * （Rust 侧重建报的错）换成另一个无关的异常。现在只剩如实上报 + 返回本次实际结果，
   * 交给下一次维护重试。
   */
  return out;
}


/**
 * 压缩膨胀的追加日志（第 79 波收尾项）：对行数明显多于"唯一消息数"的会话重写日志。
 * 幂等、失败保留原文件。
 *
 * ## WS4（2026-12）：压缩之后**不再无条件** hydrate
 *
 * 旧实现在每次压缩成功后 `await hydrateSessionLog(sessionId)`，注释写着"保证内存镜像同步"。
 * 但启动维护会遍历**所有** >256KB 的日志（本机曾出现几百个会话），于是这一句会把
 * **每一份被压缩日志的完整正文**读进渲染进程并常驻 —— 比回填那 8 份更重，
 * 而且对被压缩的会话通常**没有任何读者**（用户根本没打开它）。
 *
 * 现在与 `backfillAllSessions` 同一条规则：
 * - 该会话**已经被读者 hydrate 过** ⇒ 刷新镜像（压缩改写了文件，旧镜像会陈旧）；
 * - 从未读过（`pending` / `failed`）⇒ **不 hydrate**（下次进入会话时按需读压缩后的文件）；
 * - `hydrateLogMirror: true` ⇒ 旧行为（显式要求预热，留给测试/工具）。
 */
export async function compactOversizedSessionLogs(
  opts: { hydrateLogMirror?: boolean } = {},
): Promise<{ compactedSessions: number; linesSaved: number }> {
  const out = { compactedSessions: 0, linesSaved: 0 };
  // 只碰 >256KB 的日志：600+ 个小文件逐个 stat/读窗正是启动维护慢的主因之一。
  const MIN_BYTES = 256 * 1024;
  const { listSessionLogsWithSize } = await import("./session-jsonl");
  const logs = await listSessionLogsWithSize();
  for (const { id: sessionId, size } of logs) {
    if (size > 0 && size < MIN_BYTES) continue;
    try {
      const result = await compactSessionLog(sessionId);
      if (result.compacted) {
        out.compactedSessions++;
        out.linesSaved += result.linesBefore - result.linesAfter;
        /**
         * WS4：只在"本来就有镜像"或调用方显式要求时刷新；不为了压缩把整份日志
         * 读进渲染进程（见函数头的长注释）。
         */
        if (opts.hydrateLogMirror === true || sessionLogReadState(sessionId) === "hydrated") {
          await hydrateSessionLog(sessionId);
        }
      }
    } catch (e) {
      console.warn(`[SessionLog] 会话 ${sessionId} 日志压缩失败（跳过）:`, e);
    }
  }
  return out;
}
