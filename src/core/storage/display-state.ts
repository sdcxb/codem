/**
 * 会话级 DisplayView 事实（2026-12）：`session_display_fact` / `session_display_epoch`
 * 的渲染侧适配层。
 *
 * ## 为什么要有它（根因）
 *
 * `listDisplayMessagesPage` 判断「这个会话有没有换过段」时必须区分：
 * - **有 switch** ⇒ 读完整时间线（旧段不能丢）；
 * - **没有** ⇒ 读模型投影。
 *
 * 判据只能在时间线里找 `kind="switch"` 的 epoch（`applyContextCutoff` 只保留最新
 * marker，投影里看不到更早的 switch）。于是**没有换段的会话每次读都要把整条时间线
 * 扫一遍**（20k 条 = 40 页；500k 条 = 1000 页）—— 而"没有"恰恰是绝大多数会话的形态。
 *
 * ## 三态与验证 token（审计后的最终契约）
 *
 * - `unknown`：**缺行**（老库 / 没算过 / 已 reset）。绝不当成 no；
 * - `yes`：换段路径在**写 marker 之前**写入（宁可多看到，不可少看到）；
 * - `no`：只由一次完整扫描得出，且必须带**扫描时最新消息的 `(timestamp,id)` token**。
 *   读侧只信「当前最新 `(ts,id)` ≤ token」的 no —— 扫描期间/之后又发生了换段，
 *   marker 会更新最新消息，token 立即失效 ⇒ 退回 unknown 重新扫描。
 *
 * ## 为什么还有 epoch 缓存（点 5）
 *
 * 只记 switch 三态不够：有 compact 的会话仍要知道**最新 marker/cutoff** 才能算投影；
 * 否则"已知 no"还是要扫时间线找 marker。`session_display_epoch` 缓存的只是
 * `metadata.contextEpoch` 元数据（**没有正文**）；正文仍从消息行读。
 *
 * ## 数据安全
 *
 * 1. **yes 不可降级**（内存 + 引擎双侧单调）；
 * 2. **索引/日志可能分叉**：扫描得出的 no 只在 token 覆盖当前最新时被信任；
 *    重建索引（日志 → 索引）后必须 reset 成 unknown（`resetSessionDisplayFacts`）。
 *    正向的 yes 不依赖索引（marker 在日志里），所以重建不会把 yes 变成 no。
 * 3. 所有读写失败都按 unknown 处理；正确性不依赖后台回填。
 */
import { getStoragePort, hasStoragePort } from "./port";
import {
  normalizeEpochKind,
  normalizeSegmentSeq,
  type ContextEpoch,
} from "../context/context-view";

export type DisplaySwitchState = "unknown" | "no" | "yes";

export interface DisplayToken {
  timestamp: number;
  id: string;
}

export interface SessionDisplayFacts {
  hasSwitch: DisplaySwitchState;
  /** 最新一次 epoch 的元数据（缓存；没有 = null） */
  latestEpoch: ContextEpoch | null;
  /** no 的验证 token（扫描时最新消息）；yes/unknown 或空会话为 null */
  verifiedThrough: DisplayToken | null;
}

/** 扫描回调：由 `message.ts` 提供（那里才有分页时间线读） */
export type DisplayScan = () => Promise<{
  hasSwitch: "no" | "yes";
  latestEpoch: ContextEpoch | null;
  /** 扫描时**最新一条**消息的坐标；空会话 = null */
  newest: DisplayToken | null;
  /**
   * 这次 negative 结论**不能**落库：索引扫描说"没有 switch"，但它与权威日志
   * 对不上（日志尾部有索引没有的内容）。含 switch 时 `hasSwitch` 直接是 yes。
   */
  unverifiable?: boolean;
}>;

interface DisplayStateWire {
  has_switch?: unknown;
  verified_through_ts?: unknown;
  verified_through_id?: unknown;
  latest_epoch?: unknown;
}

/** 进程内事实缓存（**只缓存已知结果**；unknown 不缓存为"已解析"） */
const factsCache = new Map<string, SessionDisplayFacts>();
/** 同一会话的首次解析单飞：并发读共享同一次扫描 */
const inflightResolve = new Map<string, Promise<SessionDisplayFacts>>();
/** 后台写（fire-and-forget）的追踪，测试可 await */
const pendingWrites = new Set<Promise<void>>();

/**
 * 缓存必须**按端口实例**隔离：测试会反复 `setStoragePort(createFakeStoragePort())`，
 * 会话 id 常常复用（同一个 S）。若缓存跨端口存活，上一份库的 yes 会把下一份库的
 * 投影读法带偏（PV-6 实测：换端口后仍按换成 timeline）。
 */
let cachePort: unknown = null;
function ensureCacheScope(): void {
  const port = hasStoragePort() ? getStoragePort() : null;
  if (port !== cachePort) {
    cachePort = port;
    factsCache.clear();
    inflightResolve.clear();
  }
}

function normalizeSwitch(value: unknown): DisplaySwitchState {
  return value === "yes" ? "yes" : value === "no" ? "no" : "unknown";
}

/**
 * 把落库的 epoch JSON 归一成 `ContextEpoch`（与 `readContextEpoch` 同一套默认值）。
 * 坏数据返回 null：宁可"没有缓存"（回落扫描），也不拿半截 metadata 去裁视图。
 */
export function normalizeStoredEpoch(value: unknown): ContextEpoch | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  if (typeof o.epochId !== "string" || o.epochId.length === 0) return null;
  if (typeof o.cutoffMessageId !== "string" || o.cutoffMessageId.length === 0) return null;
  const num = (v: unknown, fallback = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const list = Array.isArray(o.excludedMessageIds)
    ? [...new Set(o.excludedMessageIds.filter((id): id is string => typeof id === "string" && id.length > 0))]
    : [];
  return {
    epochId: o.epochId,
    seq: Math.max(0, Math.floor(num(o.seq))),
    cutoffMessageId: o.cutoffMessageId,
    createdAt: Math.max(0, Math.floor(num(o.createdAt))),
    removedCount: Math.max(0, Math.floor(num(o.removedCount))),
    keptCount: Math.max(0, Math.floor(num(o.keptCount))),
    trigger: typeof o.trigger === "string" && o.trigger ? o.trigger : "unknown",
    kind: normalizeEpochKind(o.kind),
    segmentSeq: normalizeSegmentSeq(o.segmentSeq),
    excludedMessageIds: list,
  };
}

function tokenFromWire(ts: unknown, id: unknown): DisplayToken | null {
  const n = Number(ts);
  if (!Number.isFinite(n) || typeof id !== "string" || id.length === 0) return null;
  return { timestamp: n, id };
}

function epochIsNewer(a: ContextEpoch, b: ContextEpoch): boolean {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  return a.seq >= b.seq;
}

function newerEpoch(a: ContextEpoch | null, b: ContextEpoch | null): ContextEpoch | null {
  if (!a) return b;
  if (!b) return a;
  if (a.kind === "switch" && b.kind !== "switch") return a;
  if (b.kind === "switch" && a.kind !== "switch") return b;
  return epochIsNewer(a, b) ? a : b;
}

function withSwitchEpoch(epoch: ContextEpoch | null): DisplaySwitchState | null {
  return epoch?.kind === "switch" ? "yes" : null;
}

function factsKnown(facts: SessionDisplayFacts): boolean {
  return facts.hasSwitch !== "unknown";
}

/**
 * 把一次扫描的结论与**当前已知道的事实**合并（CAS 的渲染侧等价物，2026-12）。
 *
 * ## 为什么不能直接 `factsCache.set(扫描结果)`
 *
 * 扫描是 async 的：它开始时是 unknown，扫描期间可能发生换段（`markSessionSwitchFact`
 * 先写 yes、`noteSessionEpochWritten` 同步更新缓存）。扫描结束时拿到的 negative 是
 * **旧快照**的结论 —— 直接 set 会把刚写进来的 yes 覆盖成 no，后续读按模型投影读，
 * 换段前的旧段静默消失（H2 实测的形态）。
 *
 * 合并规则（单调、只往安全方向走）：
 * - 任一侧是 yes（或任一侧的最新 epoch 是 switch）⇒ yes，token 清空；
 * - 扫描负结论**不可证明**（`unverifiable`）⇒ unknown（不落库），但仍保留合并后的 epoch；
 * - 两侧都是 no ⇒ 取**更新的 token**（更强的"扫描时最新"覆盖证明）。
 */
function mergeScannedFacts(
  current: SessionDisplayFacts | null,
  persisted: SessionDisplayFacts | null,
  scanned: {
    hasSwitch: "no" | "yes";
    latestEpoch: ContextEpoch | null;
    newest: DisplayToken | null;
    unverifiable?: boolean;
  },
): SessionDisplayFacts {
  const latestEpoch = newerEpoch(
    newerEpoch(scanned.latestEpoch, persisted?.latestEpoch ?? null),
    current?.latestEpoch ?? null,
  );
  const yes =
    current?.hasSwitch === "yes" ||
    persisted?.hasSwitch === "yes" ||
    scanned.hasSwitch === "yes" ||
    withSwitchEpoch(latestEpoch) === "yes";
  if (yes) return { hasSwitch: "yes", latestEpoch, verifiedThrough: null };
  if (scanned.unverifiable) return { hasSwitch: "unknown", latestEpoch, verifiedThrough: null };
  const currentToken = current?.verifiedThrough ?? null;
  const scannedToken = scanned.newest;
  const verifiedThrough = !currentToken
    ? scannedToken
    : !scannedToken
      ? currentToken
      : tokenCovers(currentToken, scannedToken)
        ? currentToken
        : scannedToken;
  return { hasSwitch: "no", latestEpoch, verifiedThrough };
}

/** 当前消息坐标是否仍被 no 的 token 覆盖（`>` 才算失效） */
export function tokenCovers(token: DisplayToken | null, current: DisplayToken | null): boolean {
  if (!token) return current === null; /* 空会话 token 只覆盖"现在还是空" */
  if (!current) return false;
  if (current.timestamp !== token.timestamp) return current.timestamp < token.timestamp;
  return current.id <= token.id;
}

async function callDisplayState<T>(
  command: "display_state.get" | "display_state.set" | "display_state.list_unknown" | "display_state.reset",
  params: Record<string, unknown>,
): Promise<{ supported: boolean; value: T | null }> {
  if (!hasStoragePort()) return { supported: false, value: null };
  const data = getStoragePort().data as unknown as {
    command?: <R>(cmd: string, p?: Record<string, unknown>) => Promise<R>;
  };
  if (typeof data.command !== "function") return { supported: false, value: null };
  try {
    const value = await data.command<T>(command, params);
    return { supported: true, value };
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    const code = (e as { code?: unknown } | null)?.code;
    const unsupported =
      code === "UNSUPPORTED" ||
      /unsupported|未实现|未实现的仓储命令|unknown command/i.test(text);
    /* 旧二进制没有这条命令 ⇒ 如实当 unknown（绝不当 no）；其它错误同样回落扫描 */
    if (!unsupported) {
      console.warn(`[DisplayState] ${command} 失败（按 unknown 处理，会回落到一次扫描）:`, e);
    }
    return { supported: false, value: null };
  }
}

function wireToFacts(value: DisplayStateWire): SessionDisplayFacts {
  const latestEpoch = normalizeStoredEpoch(value.latest_epoch);
  const verifiedThrough = tokenFromWire(value.verified_through_ts, value.verified_through_id);
  const hasSwitch = normalizeSwitch(value.has_switch);
  return {
    hasSwitch: withSwitchEpoch(latestEpoch) ?? hasSwitch,
    latestEpoch,
    verifiedThrough,
  };
}

/** 读落库事实（命令缺失/失败返回 null = 交给调用方扫描） */
export async function fetchPersistedSessionFacts(sessionId: string): Promise<SessionDisplayFacts | null> {
  ensureCacheScope();
  const { supported, value } = await callDisplayState<DisplayStateWire>("display_state.get", {
    session_id: sessionId,
  });
  if (!supported || !value) return null;
  return wireToFacts(value);
}

function persistFacts(sessionId: string, facts: SessionDisplayFacts): Promise<void> {
  const run = async (): Promise<void> => {
    await callDisplayState("display_state.set", {
      session_id: sessionId,
      has_switch: facts.hasSwitch,
      ...(facts.verifiedThrough
        ? {
            verified_through_ts: facts.verifiedThrough.timestamp,
            verified_through_id: facts.verifiedThrough.id,
          }
        : {}),
      latest_epoch: facts.latestEpoch,
    });
  };
  const tracked = run().catch((e) => {
    console.warn(`[DisplayState] 会话 ${sessionId} 的显示视图事实未落库（下次读会再扫描一次）:`, e);
  });
  pendingWrites.add(tracked);
  void tracked.finally(() => pendingWrites.delete(tracked));
  return tracked;
}

/**
 * 解析会话的 DisplayView 事实（单飞 + 只扫一次 + 回写）。
 *
 * 并发调用共享同一次扫描；扫描结论是 no 时带上 token（扫描时最新消息坐标）。
 */
export async function resolveSessionDisplayFacts(
  sessionId: string,
  scan: DisplayScan,
): Promise<SessionDisplayFacts> {
  ensureCacheScope();
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return { hasSwitch: "unknown", latestEpoch: null, verifiedThrough: null };
  }
  const cached = factsCache.get(sessionId);
  if (cached && factsKnown(cached)) return cached;
  if (cached && withSwitchEpoch(cached.latestEpoch) === "yes") {
    return { ...cached, hasSwitch: "yes" };
  }
  if (cached && !cached.verifiedThrough) {
    /* 缓存里只有 unknown（可能带 epoch），继续走扫描 */
  }
  const running = inflightResolve.get(sessionId);
  if (running) return running;

  const promise = (async (): Promise<SessionDisplayFacts> => {
    const persisted = await fetchPersistedSessionFacts(sessionId);
    if (persisted) {
      const persistedSwitch = withSwitchEpoch(persisted.latestEpoch);
      if (persistedSwitch === "yes") {
        const facts = { ...persisted, hasSwitch: "yes" as const };
        factsCache.set(sessionId, facts);
        return facts;
      }
      if (factsKnown(persisted)) {
        factsCache.set(sessionId, persisted);
        return persisted;
      }
      factsCache.set(sessionId, persisted);
    }

    /*
     * unknown ⇒ 走一次有界扫描（`message.ts` 的分页时间线读，≤500/页、不保留数组）。
     * 这是**唯一**会扫整条时间线的路径；扫完把 no/yes + token 落库，后续读 O(1)。
     */
    const scanned = await scan();
    /*
     * **扫描结论必须与当前事实做单调合并**（CAS，2026-12 复核）：
     * 扫描期间可能已经换段（yes 先写穿），直接覆盖会把 yes 降成 no。
     * 合并后再落库；引擎侧同样有"yes 不可降级"，但内存缓存必须先对。
     */
    const merged = mergeScannedFacts(factsCache.get(sessionId) ?? null, persisted, scanned);
    factsCache.set(sessionId, merged);
    /*
     * unknown（索引/日志对不上）**不落库** —— 落 unknown 会删掉可能存在的旧行，
     * 而"不落"只是让下次读再扫一次。只有可证明的 no / yes 才写。
     */
    if (merged.hasSwitch !== "unknown") await persistFacts(sessionId, merged);
    return merged;
  })().finally(() => {
    inflightResolve.delete(sessionId);
  });

  inflightResolve.set(sessionId, promise);
  return promise;
}

/**
 * 让事实回到 unknown（重建索引 / token 失效 / 日志与索引可能分叉时）。
 *
 * 先删进程缓存（立即生效），再异步删库行；即使删除失败，下次解析也会因为
 * 缓存为空而重新读库并扫描 —— **不会**继续信任 stale no。
 */
export function resetSessionDisplayFacts(sessionId: string): void {
  factsCache.delete(sessionId);
  inflightResolve.delete(sessionId);
  if (!hasStoragePort()) return;
  const tracked = callDisplayState("display_state.reset", { session_id: sessionId }).then(() => undefined);
  pendingWrites.add(tracked);
  void tracked.finally(() => pendingWrites.delete(tracked));
}

/**
 * 换段**写 marker 之前**调用：把 yes 先写穿（await），再让调用方写 marker。
 *
 * ## 为什么顺序是「先 yes 后 marker」
 *
 * 两次写不可能原子。反过来（先 marker 后 yes）的崩溃窗口是：marker 已落盘、yes 没落盘，
 * 而库里原本是 `no` ⇒ 下次启动按 no 读投影 ⇒ **换段前的旧段静默消失**。
 * 先写 yes 的窗口是：yes 已落盘、marker 没落盘 ⇒ 读完整时间线（多看到，不丢段）。
 *
 * @returns `"persisted"` 已落库；`"unsupported"` 旧引擎没有这条命令（读侧同样是
 *          unknown，不会误判成 no，可以继续换段）；`"failed"` 写失败（调用方应放弃
 *          换段，否则崩溃窗口可能丢 yes）
 */
export async function markSessionSwitchFact(
  sessionId: string,
  epoch: ContextEpoch,
): Promise<"persisted" | "unsupported" | "failed"> {
  ensureCacheScope();
  const prev = factsCache.get(sessionId);
  const facts: SessionDisplayFacts = {
    hasSwitch: "yes",
    latestEpoch: newerEpoch(epoch, prev?.latestEpoch ?? null),
    verifiedThrough: null,
  };
  factsCache.set(sessionId, facts);
  if (!hasStoragePort()) return "unsupported";
  const data = getStoragePort().data as unknown as {
    command?: <R>(cmd: string, p?: Record<string, unknown>) => Promise<R>;
  };
  if (typeof data.command !== "function") return "unsupported";
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await data.command("display_state.set", {
        session_id: sessionId,
        has_switch: "yes",
        latest_epoch: epoch,
      });
      return "persisted";
    } catch (e) {
      lastError = e;
      const text = e instanceof Error ? e.message : String(e);
      if (
        /unsupported|未实现|未实现的仓储命令|unknown command/i.test(text) ||
        (e as { code?: string })?.code === "UNSUPPORTED"
      ) {
        return "unsupported";
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  console.warn(`[DisplayState] 换段的显示事实写入失败（重试 3 次）:`, lastError);
  return "failed";
}

/**
 * 任意 epoch marker 写入后的旁路更新（`message.ts::createMessage` 调用）。
 *
 * 同步更新内存（同进程后续读立刻可见），落库 fire-and-forget（失败只降级为
 * "下次再扫一次"）。**不会**把未知会话写成 no —— 只写 epoch，switch 则顺带 yes。
 */
export function noteSessionEpochWritten(sessionId: string, epoch: ContextEpoch): void {
  ensureCacheScope();
  if (!sessionId || !epoch) return;
  const prev = factsCache.get(sessionId);
  const hasSwitch = epoch.kind === "switch" ? "yes" : (prev?.hasSwitch ?? "unknown");
  const facts: SessionDisplayFacts = {
    hasSwitch,
    latestEpoch: newerEpoch(epoch, prev?.latestEpoch ?? null),
    verifiedThrough: hasSwitch === "no" ? (prev?.verifiedThrough ?? null) : null,
  };
  factsCache.set(sessionId, facts);
  void persistFacts(sessionId, facts);
}

/**
 * 新建会话 ⇒ `no`（新会话一定没有 switch marker）。
 *
 * 只由 `createSession` 调用（用户新建路径）。分叉不走它 —— 子会话必须按 unknown
 * 扫描一次（见 `forkSession`）。空会话 token 为 null，读侧只在 total=0 时信它。
 */
export function noteNewSessionDisplayState(sessionId: string): void {
  ensureCacheScope();
  if (!sessionId) return;
  const prev = factsCache.get(sessionId);
  /* 防御：绝不在已知 yes 上写 no（内存侧与引擎侧同一条单调规则） */
  if (prev?.hasSwitch === "yes") return;
  const facts: SessionDisplayFacts = { hasSwitch: "no", latestEpoch: prev?.latestEpoch ?? null, verifiedThrough: null };
  factsCache.set(sessionId, facts);
  void persistFacts(sessionId, facts);
}

/** 删除会话后清进程内缓存（库里的行由外键级联删除） */
export function forgetSessionDisplayState(sessionId: string): void {
  factsCache.delete(sessionId);
  inflightResolve.delete(sessionId);
}

/** 只读：当前进程缓存里的事实（诊断/测试用；不会触发扫描） */
export function peekSessionDisplayFacts(sessionId: string): SessionDisplayFacts | null {
  return factsCache.get(sessionId) ?? null;
}

/** 后台回填：逐页找 unknown 会话，逐个解析（正确性不依赖它；每轮有界、可续跑） */
export async function listUnknownDisplaySessions(
  limit: number,
  offset = 0,
): Promise<{ supported: boolean; sessionIds: string[]; hasMore: boolean }> {
  const { supported, value } = await callDisplayState<{
    items?: Array<{ session_id?: unknown }>;
    has_more?: unknown;
  }>("display_state.list_unknown", { limit, offset });
  if (!supported || !value || !Array.isArray(value.items)) {
    return { supported: false, sessionIds: [], hasMore: false };
  }
  return {
    supported: true,
    sessionIds: value.items
      .map((row) => (typeof row?.session_id === "string" ? row.session_id : ""))
      .filter((id) => id.length > 0),
    hasMore: value.has_more === true,
  };
}

/** 测试用：清空进程内缓存与单飞表 */
export function __resetSessionDisplayStateForTests(): void {
  factsCache.clear();
  inflightResolve.clear();
}

/** 测试用：等所有 fire-and-forget 写落定（失败也算落定） */
export async function __awaitPendingDisplayStateWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.all([...pendingWrites]);
  }
}
