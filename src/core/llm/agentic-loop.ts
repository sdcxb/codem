import type { LLMProvider, LLMRequest, ToolDefinition, TokenUsage } from "./types";
import type { ToolRegistry, ToolContext, WriteConfirmResult } from "./tools";
import type { PlanUpdateOp } from "./plan-utils";
import { applyPlanUpdate as applyPlanUpdatePure, looksLikeExecutableTask, renderPlanSection } from "./plan-utils";
import { getActivatedDeferredTools } from "./deferred-activation";
import { foldStats, renderFoldSummary, isFoldMessage, pruneStaleToolResults } from "./context-fold";
/**
 * 第 122 轮 B 项：把「这一轮丢了什么上下文」投给界面。
 * 三处剥离/折叠原来只写 `console.warn`（`3138`/`3142`/`3161`），
 * 模型少了半截上下文而用户一无所知 —— 归因必然是「模型不行」。
 */
import { recordContextDrop } from "./context-visibility";
import type { ToolExecutorConfig } from "./streaming-executor";
import { StreamingToolExecutorImpl, type StreamingToolCall, type ToolExecutorEvent } from "./streaming-executor";
import { initDefaultPipeline, type ToolPipelineHost } from "./tool-pipeline";
// 契约谓词：快照判据从这里来，不在调用点自己拼条件（那样又会长出第二处真相）
import { mutatesWorkspace, needsPreCallSnapshotForCall } from "./tool-contract";
/** 第 169 波：**还原型命令的识别**（纯函数 ✓，必须静态导入后**同步**判 ✓ —— 异步会与收尾检查竞态 ✗）。 */
import { looksLikeRevertCommand, revertKindOf, type RevertKind } from "./completion-guards";
/** ★ 第 46 波：回归判定（治本 ✓）—— 纯函数，判据见 `src/test/test-regression-detection.test.ts` ✓ */
import { regressionRedFiles } from "./test-regression";
import { RetryExecutor, classifyError, getRetryExecutor, logRetry } from "../retry/retry";
import { getTokenTracker, estimateTokens, estimateToolDefinitionTokens } from "./token-tracker";
import { recordRequestContext, recordRequestPromptTokens, messageSetFingerprint } from "./request-context";
import { readContextWaterLevel } from "../context/water-level";
import {
  BACKGROUND_COMPACTION_DELAY_MS,
  createEmptyCompactionUsage,
  shouldRunBackgroundCompaction,
} from "../context/background-compaction";
import {
  buildSessionBriefPrompt,
  captureSessionBriefUserMessage,
  forgetSessionBrief,
} from "../context/session-brief";
import { buildThreadNotesDigest, maybeBuildWaterNotesReminder } from "../context/thread-notes";
// 第 191 波（O-48）：服务端前缀缓存的读数必须**可复核**（一行日志 + 判据）
import { formatPromptCacheLog } from "./cache-percent";
// 提示缓存断点（Anthropic `cache_control`）：稳定前缀锚点的唯一实现
import { stablePrefixLastMessageId } from "./prompt-cache";
import {
  contextWindowKeyOf,
  planDeferredCatalogFreeze,
  renderDeferredCatalogNotice,
  type DeferredCatalogSnapshot,
} from "./prefix-freeze";
// 第 191 波（O-49）：**附录的落点**是判据对象（必须跟在整份系统提示的最后），抽成唯一实现
import { appendVolatileAppendix } from "../prompt/prompt";
// 第 191 波（O-41）：重试预算用尽必须**用户可见**（旧形态只有 console.warn）
import { reportActionFailure } from "../storage/persist-failure";
import { extractJSON } from "./output-parser";
import { getGuidanceQueue, GUIDANCE_MESSAGE_TEMPLATE, type GuidanceItem } from "./guidance-queue";
/** P1-3：后台任务完成通知（会话之外的一张未读表；播报走尾部上下文，不碰前缀）。 */
import { collectBackgroundJobNotices } from "./background-job-notices";
/** 协作路由：用户的措辞 → 该走哪条协作路（只在命中时追加到尾部）。 */
import { buildCollaborationRoutingHint, detectCollaborationRoutes } from "./collaboration-routing";
import { formatAttachmentsInline } from "./attachment-formatter";
import type { MessageAttachment } from "../../store";
import { getNeedsYouQueue } from "./needs-you-queue";
import { tryGetCtx } from "../consumer/index.ts";
import { AgentMessageQueue } from "./agent-message-queue";
import {
  getPermissionManager,
  describeUserDenial,
  type PermissionRequest,
  type PermissionResult,
} from "../permission/permission";
import { getVisionProxy } from "./vision-proxy";
import { applyRequestImageBudget } from "./request-image-budget";
import { getSnapshotService } from "../snapshot/snapshot";
import { debugLog, warnOnce } from "../debug";
import { buildFamilyReminder } from "./task-keyword-search";
import { RepeatGuard, type GuardKind, bashIntent, exactSignature } from "./loop-guard";
import { ObservationCache } from "./observation-cache";
import { StallGuard } from "./stall-guard";
import {
  buildDocumentCheckGiveUp,
  buildDocumentCheckNotice,
  buildDocumentCheckNudge,
  classifyChangePath,
  classifyTurnScope,
  classifyVerificationCommand,
  emptyTurnScope,
  looksLikeCodeTask,
  looksLikeDocumentBuildScript,
  looksLikeDocumentTask,
  looksLikeVerificationCommand as looksLikeCodeVerificationCommand,
  verificationKindForScope,
} from "./change-scope";
import type { DeliverableKind, TurnScope } from "./change-scope";
import { RedFingerprintGuard } from "./red-fingerprint";
import { buildUnparsableArgsError, buildTruncatedToolCallError, isContentBearingTool } from "./tool-args-guard";
import { classifyToolResult } from "./tool-result-status";
/** P0：工具调用/结果配对的唯一实现（请求侧最后一道结构保证）。 */
import { enforceToolPairing } from "./tool-pairing";
/**
 * 长程目标模式（ADR-0006）的**静态**接线。
 *
 * 为什么不用动态 import：目标上下文注入是每轮都要做的事，动态 import 在这个热路径上
 * 只是多一层 Promise；更重要的是——静态 import 让"这些模块被谁使用"在可达性扫描里
 * 是**显式**的（动态 import 不算接线，会让新文件看起来像死代码）。
 */
import { buildGoalModeContext } from "../goal/context";
import {
  writeGoalCompactionCheckpoint,
  finishGoalCompactionCheckpoint,
  reportGoalContextConflict,
} from "../goal/checkpoint";
import { recordVerificationCheck } from "../environment/verification-checks";
import { decidePreCallSnapshot } from "../environment/pre-call-snapshot";
import { isVerificationCommand, isShellCommandTool } from "./tool-contract";
import { recordLoopStop } from "./loop-stop-log";
/**
 * C06 文档同步硬闸的判定与文案：**静态 import**。
 *
 * 为什么不像本文件其它收尾守卫那样动态 import：`completion-guards` 是**零依赖的纯函数模块**，
 * 静态 import 不会把任何重依赖拉进启动链；而动态 import 在 knip/可达性扫描里**不算接线**
 * （`judgeDocumentSyncGate` 就被记成"没人用"的导出 ⇒ 棘轮红）。
 */
import {
  buildDocumentSyncBlockedText,
  buildDocumentSyncNudge,
  judgeDocumentSyncGate,
  shouldNudgeDocumentSync,
  type DocumentSyncGateDecision,
} from "./completion-guards";
import { isContextOverflowError, describeContextOverflow } from "./provider-errors";
import { reportPersistFailure } from "../storage/persist-failure";
import { nextConsecutiveCompactions, planCompactionKeep, alignKeepToRoundBoundary, alignKeepToRoundBoundaryDown, foldStaleCompactionMarkers, isCompactionMarker, nextCompactionMarkerId, selectMessagesByPriority, compactionMinKeep, packPartsForSummary, composeCompactionMarkerText, renderStructuredHistorySummary, COMPACTION_MIDDLE_BAND_SIZE, COMPACTION_MIN_KEEP_TURNS, COMPACTION_SUMMARY_MAX_CHARS, MAX_CONSECUTIVE_COMPACTIONS, clampCompactionSummary, messageCharSize,
  messageCharSizeForEstimate,
  recentToolResultIds,
} from "./compaction-budget";
import { summarizeModelContext, estimateRawContextTokens } from "./compaction-budget";
import { waitForSettlementOrAbort } from "./subagent-settlement-wait";
import { buildContextEpochMetadata, contextCutoffExclusions, readContextEpochOf, applyContextCutoff, type ContextEpoch, type ContextEpochMessageLike } from "../context/context-view";
import { epochActionForLoop, shouldDeferBoundaryCompaction } from "../context/segment-switch";
import { resolveStewardPolicy, type StewardPolicy } from "../context/steward-policy";
import { latestThreadNoteId } from "../context/thread-notes";
import { performSegmentSwitch, type SegmentSwitchResult } from "../storage/context-switch";
import { getContextManager } from "../context/context";import {
  FOLD_TARGET_RATIO,
  foldToolOutputsUnderTarget,
  shouldFoldToolOutputs,
} from "./tool-output-fold";
import { isSandboxAclEnabled } from "../sandbox/sandbox-acl";
import {
  CONTEXT_WINDOW_CHAR_BUDGET,
  CONTEXT_WINDOW_PAGE_SIZE,
  readContextWindow,
  trimContextWindow,
  type ContextWindowPage,
} from "./context-window";
import { ArtifactTracker } from "./artifact-tracker";
import { getDelegationOrchestrator } from "../session/orchestrator";
import * as MessageStorage from "../storage/message";
// deriveMessagesFromEvents removed — DB CRUD is the single source of truth for LLM messages
import { getEventLog } from "../storage/event-log";
import {
  buildContextManifest,
  computePrefixHash,
  diffManifests,
  loadManifests,
  recordManifest,
  type ContextManifestWorkingSet,
} from "../context/manifest";
/**
 * C03：最小工作集（纯函数：算「这一轮带哪些历史消息 + 移出的索引」）。
 * 预算怎么来、为什么记忆块不重复扣，见 `workingSetBudget` 的注释。
 */
import {
  collectProtectedContextIds,
  planWorkingSet,
  renderWorkingSetIndexMessage,
} from "../context/working-set";
import { currentSegmentInfo } from "../storage/thread-history";
/** ★ 第 45 波：`saveMessages` 的成本账（core 侧 ✓，store 写入、这里取走 ✓） */
import { takeSaveStats } from "../storage/persist-stats";
import { getTelemetry } from "../telemetry/telemetry";
import { evaluateWithSecurityMode } from "../permission/security-mode";
import {
  classifySensitiveRead,
  detectSensitiveShellAccessCanonical,
  isFileLikeResourceUri,
  isSensitiveReadPath,
} from "../security/sensitive-read";
import { FileChangeTracker } from "../environment/file-change-tracker";
import { TranscriptCache } from "../storage/transcript-cache";
import { tryAutoCommit } from "../environment/git-commit-service";
import { filterToolDefsForSession } from "./tool-policy";

// ========== Agentic Loop Types ==========
export type LoopResult =
  | {
      type: "stop";
      reason: string;
      usage: TokenUsage;
      /**
       * 停止原因的量级细节（可选）。
       *
       * 第 93 波新增：`plan_stale` 这条停止原因**必须在界面上有独立终态**
       * （"因停滞而停止，请人工确认下一步"），而呈现层要能说清停在哪一档，
       * 就需要把 `stalledFor` 这类数字带出去 —— 否则界面只能给一句空话。
       */
      detail?: Record<string, unknown>;
      /**
       * ★★ 第 46 波：**本轮之内被改红的判据**（基线绿 → 现在红 ✓）。
       *
       * 由循环在收尾时按"机器比对"填 ✓（见 `currentRegressionRedFiles()` ✓），
       * 由 `describeTurnOutcome` 消费 ✓ ⇒ **非空时绝不显示"任务完成"** ✓。
       *
       * 为什么放在**结果对象**上 ✓（而不是让呈现层自己算 ✗）：能同时掌握"首次观察状态"
       * 与"当前状态"的只有循环 ✓；呈现层只做**呈现** ✓ —— 一处判定、一处呈现 ✓，
       * 避免两边各算一遍而分歧 ✓（第 70 波的既有教训 ✓）。
       */
      regressionRedTests?: string[];
      /**
       * ★★ C06 边界②：**文档同步硬闸**（从"收尾提醒"升级为"不允许标记完成"）。
       *
       * 非空 ⇒ 这一轮因「改过文件 + 账本里带版本的文档版本落后/读不到」被拒收；
       * 由 `describeTurnOutcome` 消费 ⇒ **绝不显示"任务完成"**，并把原因与修法透给用户。
       * 空/缺席 ⇒ 没拦（绝大多数回合都是这个形态，结果对象与改前逐字一致）。
       */
      documentSyncBlocked?: { changed: string[]; unknown: string[] };
      /**
       * C06 边界②的**放行**形态：同一（文档 + 版本）已经拦过，或本会话拦截次数达到上限
       * （见 `completion-guards.ts::MAX_DOCUMENT_SYNC_BLOCKS`），本轮不再阻塞收尾，
       * 但结果**必须标未验证** ⇒ 呈现层同样拒绝"任务完成"卡片。
       */
      documentSyncUnverified?: { changed: string[]; unknown: string[] };
    }
  | {
      type: "overflow";
      message: string;
      usage: TokenUsage;
      /**
       * 第 270 波：**四个变体都带 `detail?`** ✗→✓（原来只有 `"stop"` 有 ✗）。
       *
       * 为什么要给其余三个也加上：`detail` 是"这次结束的**量级细节**"的载体 ✓，
       * 而本波要带出去的 `completionNudges`（收尾守卫到底催过没有 ✓）**任何一种出口都可能发生** ✓
       * —— `aborted` / `error` / `overflow` 都是真实出口 ✓，而按 handoff §5 的判据
       * `nudge-3`（**所有**出口都带该字段 ✓）要求这条信息不许因出口不同而丢 ✗。
       * 少给一个变体加字段的后果很具体：那条出口会**静默丢掉**这条证据 ✗
       * （而它恰好是排查"守卫到底有没有拦住"的**唯一**数据来源 ✓）。
       */
      detail?: Record<string, unknown>;
    }
  | { type: "aborted"; detail?: Record<string, unknown> }
  | { type: "error"; error: string; detail?: Record<string, unknown> };

/**
 * **收尾提醒（completion nudges）在 `detail` 里的键名** ✓（第 270 波）。
 *
 * 用常量而不是散落的字面量 ✓：读跑批记录的那一侧（`_codem-repo-eval.mjs` / 判据 ✓）
 * 与写这一侧必须是**同一个键** ✓ —— 拼错的后果是"字段在、但读不到"✗
 * （看起来像"守卫从没触发过"✗）。
 */
export const COMPLETION_NUDGES_DETAIL_KEY = "completionNudges";

/**
 * 第 309 波：`LoopResult.detail` 里**出口原因**的键 ✓。
 *
 * 为什么要它（**换通道**的产物 ✓）：出口原因第一版走 `executor` 的
 * `getEventLog().append(sessionId, "turn_end", …)` ✓ —— 真机装上 `1.16.284` 跑了两轮之后，
 * **全库 101 536 条 `session_events` 里 `turn_end` 是 0 条** ✗
 * （同一次运行的 `loop_stopped` 有 5 条 ✓ ⇒ 不是事件日志坏了 ✓，是那条写路径没落地 ✗）。
 * ⇒ 改挂到 `LoopResult.detail` ✓ —— 它随**既有的 `end` 事件**出去 ✓，
 * 而那条通道**已被证明能到达**（`repo-08 r3` 真机的事件里看得到 `loopStops` 载荷 ✓）。
 */
export const EXIT_REASON_DETAIL_KEY = "exitReason";

/**
 * 把**本轮收尾提醒**挂到结果的 `detail` 上 ✓（第 270 波 ✓）。
 *
 * ## 为什么需要它（要修的是什么）
 *
 * 目标①（repo-02 稳定 2/2 ✓）的**唯一可动方向**已量清 ✓（handoff §5 ✓）：
 * 让"早收工"变难 ✓ —— 而完成守卫（零产出 / 回退 / 验证后未提交催促 ✓）
 * **到底有没有拦住，至今没有数据** ✗：`loopStops` 只记"**停下**"✗、不记"**催促**"✗
 * ⇒ 于是"守卫没用"与"守卫根本没触发"这两种完全不同的结论**分不开** ✗。
 *
 * ## 为什么做成**收成一处**（而不是逐处加字段 ✗）
 *
 * `run()` 的结束出口有 **15 处** ✗（9 个 `const result` + 5 个命名结果 +
 * 1 处内联 `yield` ✓）。逐处加字段 = 15 次机会漏掉一处 ✗，而漏掉的那一处
 * 恰好是某次跑的出口时，**那条数据静默消失** ✗（判据 `nudge-3` 用
 * "数出口 = 数带字段的出口"钉这条 ✓）。
 * 所以这里只留**一个**函数 ✓：每个出口都写成 `this.finishWithNudges({...})` ✓
 * ⇒ "带不带这条信息"不再取决于作者记不记得 ✗。
 *
 * ⚠️ **它会克隆结果对象** ✓（不原地改 ✗）：调用方可能持有原对象的引用做比较 ✓，
 * 原地加字段会让"同一个对象在 yield 前后不等"✗ —— 那是最难查的一类时序差异 ✓。
 *
 * ⚠️ **没有触发时一个字段都不加** ✓：`detail` 保持 `undefined` ✓
 * ⇒ 正常路径（没被守卫催过 ✓）的结果对象与改前**逐字一致** ✓（判据 `nudge-2` 钉这条 ✓）。
 *
 * @param result 结果对象（任何 `LoopResult` 变体 ✓）
 * @param nudges 本轮收尾提醒的文案数组 ✓（空数组 = 没触发 ⇒ 不加字段 ✓）
 */
export function withCompletionNudgesDetail(result: LoopResult, nudges: readonly string[]): LoopResult {
  if (!nudges || nudges.length === 0) return result;
  /**
   * ⚠️ 这里的 `as LoopResult` **不是**在绕过检查 ✗ —— 它是在补一个 TypeScript
   * 推不出来的事实 ✓：`{...result}` 的**判别属性 `type` 会被拓宽成 `string`** ✗
   * （对象展开不保留字面量类型 ✓），于是交叉类型不再匹配联合的任何一支 ✗。
   * 运行时形状完全正确 ✓（只多了一个 `detail` 键 ✓），而"形状对不对"由
   * **每个调用点的实参**在别处被 `LoopResult` 检查着 ✓（见 `finishWithNudges` 的签名 ✓）。
   */
  return {
    ...result,
    detail: { ...(('detail' in result && result.detail) || {}), [COMPLETION_NUDGES_DETAIL_KEY]: [...nudges] },
  } as LoopResult;
}

// ========== P1 Feature Types ==========

/** Clarification form structure for AI to ask structured questions */
export interface ClarificationFormData {
  question: string;
  type: "radio" | "checkbox" | "text";
  options?: string[];
  required: boolean;
  formId: string;
}

/** Todo item for todo list tracking */
export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
  order: number;
}

/**
 * ★ 全量审计（2026-10）：`compactMessages` 的负返回值 → **给用户看的原因**。
 *
 * 被守的缺陷：原来 5 种「没压成」（锁被占 / 没可移除的 / 保留集为空 / 消息太少 / 保留数为 0）
 * 全被 UI 渲染成「另一次压缩正在进行，稍后会自动重试」—— 在多数分支上这句话是假的，
 * 而「稍后重试」也不会改变结果（例如「可见消息只剩标记」是稳态）。
 */
function skipReasonFor(code: number): string {
  if (code === -1) return "另一次压缩正在进行，稍后会自动重试";
  if (code === -2) return "当前没有可移除的旧消息（保留集已覆盖全部可见消息）";
  if (code === -3) return "保留集为空（可见消息只剩压缩摘要标记），本次不压缩";
  if (code === -4) return "可见消息太少（≤2 条），压缩无法减小上下文";
  /* CMP-P-4：marker-only 是**稳态**，不是"窗口已满"，也不该被记成一次压缩 */
  if (code === -5) return "待压缩内容只有压缩摘要标记（没有可压的真实内容），本次不压缩";
  return "当前没有可压缩的内容";
}

/**
 * ★ CMP-P-1：最近一次上下文压力估算的**构成读数**（只给日志/面板/判据看，不参与任何判断）。
 *
 * 为什么要有它：24 §P0-5 要求的不是"压力数字变大"，而是"**不许静默漏算**"——
 * 某条路径确实拿不到工具表时，必须能在外部回答「这一次估算到底算了什么」。
 */
export interface PressureBasis {
  /** 工具定义是否被计入（`false` = 本回合还没算出工具表，按 0 计并已留痕） */
  toolsIncluded: boolean;
  /** 计入的工具条数（`toolsIncluded=false` 时为 0） */
  toolCount: number;
  /** 系统提示词是否被计入（纯估算路径才有意义；真实基准路径恒为 true） */
  systemIncluded: boolean;
  /**
   * `actual` = 用最近一次真实 promptTokens 作基准（system/tools 已含在基准里）；
   * `estimate` = 纯估算（本轮把消息 + 工具定义 + 系统提示词相加）。
   */
  mode: "actual" | "estimate";
  /** 估算发生的时刻（毫秒） */
  at: number;
}

export interface LoopState {  iteration: number;
  /**
   * Hard iteration cap (0 = no cap). Only used as a runaway safety valve,
   * NOT as a normal stop condition. The loop stops when the model produces
   * no tool calls (natural completion), matching DSH's "no built-in turn
   * budget" design.
   * Sub-agents set a finite cap to prevent recursive runaway.
   */
  maxIterations: number;
  totalUsage: TokenUsage;
  /**
   * 压缩调用（`complete()`）自己的 token 用量 —— **与 `totalUsage` 分开记**。
   *
   * 为什么不并进 totalUsage：totalUsage 是"主循环这一轮"的口径，评测/面板/成本对比
   * 都按它算；把压缩混进去会让"同一任务多压了一次"看起来像"模型多花了钱"。
   * 但压缩**确实花钱**，所以它单独累计，由引擎按**压缩模型**记一条独立的 CostTracker 记录
   * （见 `LLMEngine.runLoopAndRecordUsage`），这样成本可见、口径不混。
   */
  compactionUsage: TokenUsage;
  toolCallsInIteration: number;
  consecutiveErrors: number;
  lastError?: string;
  contextPressure: number;
  isCompacting: boolean;
  /** 本轮是否已经压缩过（避免同一轮重复压） */
  compactedThisIteration: boolean;
  /** 连续压缩次数（达到 `MAX_CONSECUTIVE_COMPACTIONS` 就认为"压了也没用"，按"压缩无效"上报并中止本轮） */
  consecutiveCompactions: number;
  /* （全量审计）microCompactedThisRun 是死状态（多处赋值、0 处读取）⇒ 已删除 */
  costDegraded: boolean;
  /** S4: True if a write confirmation was rejected by the user — stops the loop to prevent retries */
  writeRejected: boolean;
  /**
   * Runaway detection: consecutive iterations with tool calls but zero
   * effective progress (no text output AND no new tool results). If this
   * reaches MAX_NO_PROGRESS, the loop stops to prevent infinite loops.
   * Reset whenever the model produces text or a tool returns new output.
   */
  consecutiveNoProgress: number;
  /** 第 68 波：最近一次迭代的 provider 结束原因（截断判定要用；executeIteration 写入） */
  lastFinishReason: string;
  /** 第 69 波：本轮正文输出了多少字符（0 = 只有思考、没有正文；用于区分两种截断） */
  lastIterationTextChars: number;
  /**
   * 本迭代 **LLM 调用最终失败**的原因（重试已耗尽 / 不可重试的 4xx），否则 `null`。
   *
   * ## 为什么必须有这个字段（假成功：LLM 失败被报成 completed）
   *
   * `executeIteration` 的 catch 一旦失败就 `consecutiveErrors++` 然后 `return` ——
   * 于是**永远走不到** `this.state.toolCallsInIteration = currentToolCalls.length` 那一行。
   * 主循环看到 `toolCallsInIteration === 0`，把它当成"模型这一轮没有调用工具 ⇒ 自然结束"，
   * 返回一个 `type: "stop"` 且 **reason 为 completed** 的结果：一次硬失败（400/500、重试耗尽）
   * 对调用方**和正常完成长得一模一样**（真机表现：用户发一条消息，没有任何回复，
   * 界面却说"完成"；用量面板也记成成功）。
   *
   * 判据只在**最终失败**时置位（内层重试成功的尝试不置位 —— 那正是重试的意义），
   * 并在每个迭代开头清空，绝不从第 N 轮泄漏到第 N+1 轮。
   */
  lastIterationError: string | null;
  /** Turn start timestamp — set at the beginning of each run() for duration tracking */
  turnStartTime?: number;
}

export interface LoopConfig {
  /**
   * Hard iteration cap (0 = no cap, default). Only used as a runaway safety
   * valve — the loop stops naturally when the model produces no tool calls.
   * Sub-agents set a finite cap to prevent recursive runaway.
   */
  maxIterations: number;
  /**
   * Model context window (tokens). Synced into TokenTracker so
   * context-pressure estimation uses the real window instead of the
   * 128k default — otherwise 1M-window models compact after ~3 turns.
   */
  contextWindow?: number;
  /**
   * 上下文窗口的**字符预算**（`buildMessages` 从最新往回分页读到多少字符为止）。
   *
   * 缺省 = `CONTEXT_WINDOW_CHAR_BUDGET`（4M 字符，见 `context-window.ts`）。
   * 抽成配置只为一件事：判据要在**同一条生产路径**上用更小的预算跑 2 万条会话，
   * 而不是在测试里另造一条不走 `buildMessages` 的假路径。
   */
  contextCharBudget?: number;
  /** Agent ID for this loop — used for tool filtering and message routing */
  agentId?: string;
  /** Tool allowlist from agent definition — if set, only these tools are available */
  toolAllowlist?: string[];
  maxConsecutiveErrors: number;
  enableCompaction: boolean;
  compactionThreshold: number;
  enableReactiveCompaction: boolean;
  enablePermissions: boolean;
  /**
   * 改动前的自动快照（默认开启）。
   *
   * Host 在**共享桌面工作区**里关闭它：① Host 没有快照查看/回滚入口，这些 JSON 对它是纯负债，
   * 却会把完整源码（以及被写入的敏感文件内容）落进用户 git 工作区；② 快照在工具执行**之前**
   * 读目标文件，而 Host 的写审批在工具内部 ⇒ 快照会先于审批读盘，绕开敏感读取审批。
   */
  enableSnapshots?: boolean;
  /**
   * 命中 `read` 缓存时也要**跳过缓存**的路径判定（默认无）。
   *
   * Host 共享工作区把它设成"敏感路径"：一次读取批准只覆盖一次读取，
   * 若第二次读取命中缓存，就不会再走工具、也不会再弹审批 —— "每次读取都要批准"会变成假话。
   */
  bypassReadCacheFor?: (path: string) => boolean;
  maxOutputTokens?: number;
  temperature: number;
  model?: string;
  toolExecutor?: Partial<ToolExecutorConfig>;
  /** Called when a tool needs user permission. Return the user's decision. */
  onPermissionRequest?: (request: PermissionRequest) => Promise<PermissionResult>;
  /**
   * 把需要用户审批的工具调用变成 `permission_request` 事件（默认关闭）。
   *
   * ## 为什么要有它（P1-4：生产 Bot runner 的审批）
   *
   * `onPermissionRequest` 是「回调式」审批：调用方必须自己保存那个 Promise 并在界面上
   * 决定。Bot 的执行方是**生成器事件流**（群聊派发只消费事件），没有一个天然的回调
   * 落点；而事件流里本来就有 `permission_request` 的声明形状。
   *
   * 开启后：
   * - `checkPermission` 把请求推进 `PermissionEventQueue`，并 `await` 用户决定；
   * - `run()` 在工具执行事件流里插入 `permission_request`，把 `resolve` 一并交给消费者；
   * - 消费者**不调用 resolve** ⇒ 生成器永远停在那里（= 审批前不执行）。
   *
   * 注意：只在**明确开启**时生效。未开启时行为与改动前逐字一致（有回调走回调，
   * 没有回调按 fail-closed 拒绝）。
   */
  permissionRequestEvents?: boolean;

  /**
   * 目标模式存储（默认 `getGoalStore()` 单例）。
   *
   * 为什么做成可注入：目标上下文注入是**每轮**发生的读，
   * 判据需要一个隔离的 store（内存实现）来构造/断言当前阶段，而不去碰真库；
   * 生产路径不传，走单例。
   */
  goalStore?: import("../goal/store").GoalStore;

  // ===== Phase 0 新增字段（以下字段暂不使用，为后续 Phase 预留） =====

  /** (E2) Reasoning effort level passed to LLMRequest */
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max";

  /** (F1.2) Called after context compaction completes, for triggering memory extraction */
  onCompactionComplete?: () => void;
  /**
   * 用户无感的后台软压缩完成后，把这次**独立于主回合**的摘要用量交给引擎记账。
   *
   * 后台压缩跑在 `run()` 之外，引擎按回合记录 `state.compactionUsage` 的时机已经过去；
   * 没有这个回调，摘要模型的花费会在成本面板里消失。
   */
  onBackgroundCompactionUsage?: (usage: TokenUsage) => void;
  /**
   * 工具结果**落库钩子**：在把 `tool_complete` 事件交给调用方**之前**同步调用。
   *
   * 为什么需要它：`buildMessages` 每轮从存储重建上下文，而调用方通常在处理
   * `tool_complete` 事件时才落库 —— 那时下一轮请求的消息序列已经定稿，
   * 模型看不到工具结果（Host/无人值守场景实测：重复调同一个工具直到空转）。
   * 钩子给了落库方一个「在重建之前」的确定时机；实现必须是同步的（或自行排队）。
   */
  onToolResult?: (info: {
    sessionId: string;
    toolCall: { id: string; name: string; input?: unknown };
    result: unknown;
  }) => void;

  /** (F1.3) Called after each turn completes, for triggering memory extraction */
  onTurnComplete?: (usage: TokenUsage) => void;

  /** (F1.2/F1.3) Whether automatic memory extraction is enabled */
  memoryEnabled?: boolean;

  /** (E8) Cost tracker instance for cost-aware degradation */
  costTracker?: import("./cost-tracker").CostTracker;

  /** (E8) Cost warning threshold (0-1, default 0.8). When session cost reaches this fraction of the limit, degrade to cheaper model. */
  costWarningThreshold?: number;

  /** (E8) Hard stop threshold (0-1, default 1.0). When session cost reaches this fraction of the limit, stop the loop. */
  costStopThreshold?: number;

  /** (M1) Resolve a task slot to a provider + model for that slot. Returns null to use loop default. */
  resolveProvider?: (slot: string) => { provider: LLMProvider; model: string; temperature?: number } | null;

  /** (C1) Collaboration mode: "default" = autonomous, "plan" = read-only planning */
  collaborationMode?: import("../agent/agent").CollaborationMode;

  /** Security mode: "ask" = confirm everything, "auto" = auto-approve safe ops, "full" = never ask */
  securityMode?: "ask" | "auto" | "full";

  /** (S1) Called before overwriting an existing file. Return accept/reject/custom instruction. */
  onWriteConfirm?: (params: {
    filePath: string;
    existingContent: string;
    newContent: string;
  }) => Promise<WriteConfirmResult>;

  // ===== Phase D extensions =====

  /** (D2) Get the current system prompt. Returns the assembled prompt string. */
  getSystemPrompt?: () => string;
  /** (D2) Submit prompt changes for user review. */
  onPromptChangeSubmit?: (changes: import("./tools").PromptChange[]) => Promise<{ applied: boolean; message: string }>;
  /** (D3) Present an interactive form to the user and wait for their response. */
  onInteractiveForm?: (questions: import("./tools").InteractiveFormQuestion[]) => Promise<Record<string, unknown>>;

  // ===== Phase F extensions =====

  /** (F5) Active notebook ID — when set, enables notebook knowledge mode */
  notebookId?: string;

  /**
   * 本轮助手消息 id 的**落库方**（第 154 轮，O-28）。
   *
   * ## 为什么必须有这个回调（真机取证：微信回合的 3 条"看得见但没入日志"）
   *
   * 助手消息的**行 id 是落库方生成的**：界面路径在 `App.tsx` 生成
   * （`assistant-${Date.now()}[-迭代号]`），后台路径（委派 / 微信桥 / 手机续聊）
   * 在 `executor.ts` 生成 —— 两侧都写进 `messages` 表，也都会写进
   * `tool_calls.message_id`。
   *
   * 而引擎里一直有**自己的一套 id**（本文件 run() 开头的 `msg-${Date.now()+1}`，
   * 以及每轮末的 `msg-${…+iteration+100}`），它只喂给 `ToolContext.messageId`。
   * 于是 `EventLogFinalizeMiddleware` 写下的 `tool_call` / `tool_result` 事件里，
   * `messageId` 是引擎自造的 `msg-…` —— **在 `messages` 表里根本不存在这一行**。
   *
   * 真机现场（1.16.152，`wx-…-im-wechat` 会话，副本库实测）：
   * ```text
   * messages 行            tool_calls.message_id     事件里的 messageId
   * assistant-1790319154162  assistant-1790319154162  msg-1790319153390   ← 对不上
   * assistant-1790319155690-2 assistant-1790319155690-2 msg-1790319155791 ← 对不上
   * assistant-1790319157180-3 assistant-1790319157180-3 msg-1790319157282 ← 对不上
   * ```
   * 后果有两层：① 纯工具轮的助手行（正文为空，**设计上**不写 `assistant_text`，
   * 靠工具事件记账）在维护自检里被判 `VISIBLE_BUT_NOT_RECORDED`（真机报"本次新产生 3 条"）；
   * ② 更要紧的是**投影重建**：`event-projection.applyToolCall` 找不到那个 id 就
   * **凭空建一条 `msg-…` 的助手行**，真实行反而消失 —— 事件日志与消息存储从此对不上。
   *
   * ## 契约
   *
   * - 回调应返回**当前这一轮助手消息在消息存储里的真实 id**；落库方还没建行时
   *   **按需建行**并返回其 id（executor 侧的 `ensureAssistantMessage()` 就是这个语义）；
   * - 返回空串 / 未接线 / 抛错 → 退回落库方缺省行为（引擎自造的 `msg-…`）；
   * - 每个迭代**只问一次**（构建工具上下文时），所以落库方可以放心地在这里建行。
   */
  resolveAssistantMessageId?: (sessionId: string) => string | undefined;
}

/**
 * Consecutive iterations with tool calls but zero progress (no text output
 * and no new tool results) before the loop is stopped as a runaway safety valve.
 * Matches DSH's philosophy: let the model work as long as it's making progress,
 * but stop if it's stuck in a loop.
 *
 * DSH has NO token budget cap and NO iteration cap on the main loop — it only
 * stops on natural completion (no tool calls) or user abort. We align with this:
 * the main loop runs indefinitely as long as the model is making progress.
 * The no-progress valve is the sole runaway protection for the main loop.
 * 30 iterations is generous enough for complex multi-step tasks while still
 * catching genuine infinite loops.
 */
/** 轻量包装：避免为了判一次类型而把 loop-guard 的完整意图对象搬进来 */
function bashIntentKind(command: string): "enumerate" | "mutate" | "other" {
  return bashIntent(command).kind;
}

/**
 * 摘要输入里「单条消息」的字符上限。
 *
 * 原来这里是 500 / 200 字硬截断 —— 等于让摘要只读得到每条消息的**开头**。
 * 长编码任务里那基本等于「没看到任务」：摘要一丢状态，之后模型就会重复劳动，
 * 甚至把已经改好的东西再改回去。**摘要是长会话里唯一的记忆**，不能这样喂。
 * 现在放宽到「够用但有界」，并且截断时**必须明说**（见 boundOne）。
 */
const LLMEngineTextBounds = {
  USER: 8000,
  ASSISTANT: 8000,
  TOOL_ARGS: 2000,
  TOOL_RESULT: 4000,
} as const;

/**
 * 这条命令算不算「**代码**验证」。
 *
 * 目的是把"改了文件"和"证明改动是对的"分开：**光写不算完成**，要跑过测试/构建/类型检查才算。
 * 判据刻意放宽（宁可多认几个），因为它只用来**提醒**与**标注**，不用来拦截任何操作。
 *
 * ⚠️ 2026-12-11 WS1：分类搬到了 `change-scope.ts::classifyVerificationCommand` ——
 * `npm run build:doc` / `pandoc` / `python build_doc.py` / `soffice` 是**文档检查**，
 * 不再冒充代码验证（旧正则在 `build:doc` 的 `:` 前也匹配 `\bbuild\b`）。
 * 本函数保留旧名字与旧语义（只认代码验证），既有调用方/判据不需要改。
 */
export function looksLikeVerificationCommand(command: string): boolean {
  return looksLikeCodeVerificationCommand(command);
}

/** 单条消息的截断：保留头部 + 明确写出省略了多少字符（不许静默截断）。导出供判据直接钉。 */
export function boundOne(text: string, cap: number): string {
  const s = String(text ?? "");
  if (s.length <= cap) return s;
  return `${s.slice(0, cap)}\n…（本条消息过长，已省略 ${s.length - cap} 个字符）`;
}

/** 摘要输入的整体上限（字符）。60000 ≈ 15k token，比原来的 12000 宽 5 倍且仍有界。 */
const SUMMARY_CONVERSATION_CHAR_CAP = 60000;

/**
 * 一次压缩最多做几次摘要调用（第 228 波）。
 *
 * 为什么要分块：原先超限是 `head 40% + tail 60%`、**中间整段省略** ——
 * 一批几百条的历史里，中段**连摘要器都没看到**。分块之后每块 ≤ 60000 字符 ⇒ 全覆盖；
 * 块数封顶 3 次（控制费用），超出的**最老**那部分降到"最低保真清单"（`overflowDigest`），
 * 而不是静默丢掉。
 */
const MAX_SUMMARY_CHUNKS = 3;

/**
 * 摘要输入的整体边界。
 *
 * ⚠️ 这里修的是一个**方向性**错误：原来超过 12000 字符就 `substring(0, 12000)`，
 * 也就是**保留最旧的、丢掉最新的**。而在一个编码任务里，最新的上下文恰恰最该进摘要
 * （刚跑完的测试输出、刚改的文件、刚犯的错）。现在**同时保留头与尾**，并把省略量写在中间 ——
 * 与 DSH 的 `buildSummarizationInput` 同取向（它直接重放真实消息，不做全局砍尾）。
 */
export function boundConversationForSummary(text: string, cap: number = SUMMARY_CONVERSATION_CHAR_CAP): string {
  const s = String(text ?? "");
  if (s.length <= cap) return s;
  const headLen = Math.floor(cap * 0.4);
  const tailLen = cap - headLen;
  const omitted = s.length - cap;
  return (
    s.slice(0, headLen) +
    `\n…（中间省略了 ${omitted} 个字符的对话；下面是最近的上下文）\n` +
    s.slice(s.length - tailLen)
  );
}

const MAX_CONSECUTIVE_NO_PROGRESS = 30;

/**
 * 第 68 波：因**单次输出上限**被截断时，最多自动续写几次。
 *
 * 真实事故：用户说"继续之前没完成的任务"，一轮就结束了（被截断的纯文本回复被当成写完了）。
 * 自动续写能让截断变成"可恢复"；但也不能无限续（否则一个写不完的任务会一直烧钱），
 * 所以给 3 次预算，用完就明确停下并告诉用户该怎么改（分块写入 / 调大上限）。
 */
const MAX_TRUNCATED_CONTINUATIONS = 3;

/**
 * 时间上下文的刷新间隔（毫秒）—— 与 DSH `context/time-context` 的默认值一致。
 *
 * 为什么必须节流（第？波，前缀缓存/成本）：注入文本里带**秒级**时间戳，
 * 不节流就等于"每次准备回合都产生一段新文本"。它现在虽然只出现在尾部消息里
 * （不破坏稳定前缀），但没有必要每轮都重新告诉模型"现在几点" ——
 * `buildTimeContext` 的 `refreshIntervalMs = 0` 是"不节流"，正是本条要改掉的默认。
 */
const TIME_CONTEXT_REFRESH_INTERVAL_MS = 600_000;


const DEFAULT_LOOP_CONFIG: LoopConfig = {
  maxIterations: 0,
  contextWindow: 128000,
  maxConsecutiveErrors: 3,
  enableCompaction: true,
  compactionThreshold: 0.7,
  enableReactiveCompaction: true,
  enablePermissions: true,
  temperature: 0.7,
  // Phase 0 新增默认值
  memoryEnabled: false,
  collaborationMode: "default",
};

/** P0-3: Minimum message count before micro-compact kicks in */
const KEEP_RECENT_MESSAGES_FOR_MICRO_COMPACT = 12;

/**
 * P0-3: Pressure threshold for micro-compact (proportion of context window).
 * Below this, context is healthy — keep full tool results.
 * DSH-aligned: cheap pruning first, full compaction only as a last resort.
 */
const MICRO_COMPACT_PRESSURE_THRESHOLD = 0.5;

/**
 * 第 83 波：整段压缩时**最少保留多少条**消息。
 *
 * 保留集本身要参与"能否装进窗口"的判定（见 doCompactMessages 的按体积收缩）：
 * 一条消息都不留会让模型完全失去正在进行的上下文，所以留个下限，
 * 到这个下限还超预算就如实上报（单条消息本身超窗口，压缩救不了）。
 */
const MIN_KEEP_MESSAGES = 4;

/**
 * ★ 2026-12（超大会话）：附件判定兜底读**多少条**（`messages.page` 的一页）。
 *
 * 为什么不是"整会话"：附件只可能出现在用户最近上传的那几条消息里；模型看不到的消息
 * 也不需要 `read_attachment`（见 `checkHasDocumentAttachment` 的窗口说明）。
 */
const ATTACHMENT_PROBE_PAGE_LIMIT = 50;

/**
 * 宏观步骤对齐：recon（只读侦查）工具名 + 计划元操作，不推进宏步骤计数器
 * macro step counter. They are intermediate investigation steps, not
 * top-level task phases.
 */
export const RECON_TOOL_NAMES = new Set<string>([
  "read", "read_file", "read_attachment",
  "glob", "grep", "grep_search", "file_search", "search_code", "codebase_search",
  "tool_search", "web_search", "list_directory", "list_sessions",
  "lsp", "session_search", "session_trace", "get_goal", "job_list",
  "search_notebook", "query_session_result", "list_agents", "list_sessions",
  // 计划元操作：修改计划本身不是"执行一个任务步骤"，不推进 X/X。
  "update_plan",
]);

export interface StepPlan {
  title: string;
}

/** 截取任务消息前 N 个字符作为启发式兜底步骤的标题摘要。 */
function taskBrief(message: string, max: number): string {
  const cleaned = message.replace(/\s+/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

type LLMStatus = "connecting" | "streaming" | "executing_tools";

export type LoopEvent =
  | { type: "start"; iteration: number }
  | { type: "llm_status"; status: LLMStatus }
  | { type: "step_progress"; step: number; total: number | null; title: string; steps: StepPlan[] | null }
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "knowledge_sources"; sources: Array<{ sourceId: string; sourceName: string; chunkIndex: number; snippet: string; score: number }> }
  | { type: "tool_start"; toolCall: StreamingToolCall }
  | { type: "tool_complete"; toolCall: StreamingToolCall; result: any }
  | { type: "tool_error"; toolCall: StreamingToolCall; error: string }
  | { type: "permission_request"; request: PermissionRequest; resolve: (result: PermissionResult) => void }
  | { type: "compaction_start" }
  | { type: "compaction_end"; messagesRemoved: number; skipped?: boolean; skipReason?: string }
  | { type: "retry"; attempt: number; delay: number; error: string; errorType: string | null }
  | { type: "usage"; usage: TokenUsage }
  | {
      type: "guidance_received";
      message: string;
      guidanceId: string;
      /** 落库成功时带回那条真实 user 消息（前端直接显示，不再二次落库） */
      persistedMessage?: { id: string; role: "user"; content: string; timestamp: number; status: "done"; attachments?: any[]; metadata?: Record<string, any> };
    }
  // P1: Clarification form event — AI asks user a structured question
  | { type: "clarification"; form: ClarificationFormData; resolve: (answers: string[]) => void }
  // P1: Correction mode event — fact-check result ready for comparison
  | { type: "correction_complete"; original: string; corrected: string; changes: string[] }
  // P1: Pipeline step event — a pipeline step completed
  | { type: "pipeline_step_complete"; stepId: string; stepTitle: string; result: string }
  // P1: Todo list event — AI created a todo list for the user
  | { type: "todo_list_created"; todoId: string; todos: TodoItem[] }
  // P0: File changes tracked — per-turn git tree diff captured
  | { type: "file_changes_tracked"; artifactId: string; changedFiles: Array<{ path: string; status: string }>; turnIndex: number }
  // P1: Needs You — Agent proactively pauses and asks user a precise question
  | { type: "needs_you"; question: string; context: string; confirmedFacts: string; options: Array<{ id: string; label: string }>; itemId: string }
  // P2: Agent Message — async inter-agent communication received
  | { type: "agent_message_received"; fromAgent: string; subject: string; body: string }
  | { type: "end"; result: LoopResult };

/** 一条等待用户决定的工具审批（队列项；`resolve` 就是事件里交回给消费者的那个函数） */
interface PendingPermissionRequest {
  request: PermissionRequest;
  resolve: (result: PermissionResult) => void;
}

/** `permission_request` 事件的形状（与 `LoopEvent` 里的同名分支逐字一致） */
type PermissionRequestEvent = {
  type: "permission_request";
  request: PermissionRequest;
  resolve: (result: PermissionResult) => void;
};

/**
 * 审批请求的排队器（P1-4：生产 Bot runner 的审批入口）。
 *
 * ## 为什么需要队列，而不是在 `checkPermission` 里直接 `yield`
 *
 * 权限检查发生在**工具执行器内部**（一个普通 async 函数），而 `yield` 只允许出现在
 * `run()` 这个 async generator 里。所以两侧各做一半：
 * - `checkPermission` 把「请求 + 等待决定的 Promise」推进队列；
 * - `run()` 的迭代循环用 `withPermissionEvents()` 把队列项变成 `permission_request` 事件。
 *
 * ## 不 resolve 就会**永远挂起**（这是刻意的）
 *
 * 队列项被 `yield` 出去后，工具的 `checkPermission` 一直 `await` 那个 Promise。
 * 消费方不调用 `resolve`，生成器就停在 `permission_request` 那里 —— 这正是
 * 「审批前不执行」的机制保证：没有任何路径能在未批准时让工具继续跑。
 */
class PermissionEventQueue {
  private items: PendingPermissionRequest[] = [];
  private waiters: Array<(item: PendingPermissionRequest) => void> = [];

  /** 推入一条请求（有等待者就直接交付，避免多造一个 Promise） */
  push(item: PendingPermissionRequest): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.items.push(item);
  }

  /** 取下一条请求；没有就等（队列是按 `permission_request` 顺序消费的） */
  take(): Promise<PendingPermissionRequest> {
    const item = this.items.shift();
    if (item) return Promise.resolve(item);
    return new Promise<PendingPermissionRequest>((resolve) => this.waiters.push(resolve));
  }
}

/**
 * 把工具执行器的事件流与审批队列合并成一个事件流。
 *
 * 两个来源的**先后语义**由 `Promise.race` 决定：谁先就绪谁先出去。工具还没开始跑时
 * （权限检查在管线 pre-execute 层）只有审批会就绪；批准之后工具才执行并产出
 * `tool_complete` 等事件。**不改变**任何既有事件的顺序，只在中间插入审批事件。
 *
 * ⚠️ `finally` 里的 `return()` 是必需的：`run()` 里任何一处提前 `return`（中止/截断/
 * 守卫停止）都要把工具执行器关掉，否则它会继续派发调用。
 */
async function* withPermissionEvents(
  events: AsyncIterable<ToolExecutorEvent>,
  queue: PermissionEventQueue,
): AsyncGenerator<ToolExecutorEvent | PermissionRequestEvent, void, unknown> {
  const iterator = events[Symbol.asyncIterator]();
  let nextToolEvent = iterator.next();
  let nextPermission = queue.take();
  try {
    /*
     * ⚠️ 这里刻意写无限 `for` 而不是无限 `while`：
     * `agentic-loop-exit-reason.test.ts` 的抽取器按**全文第一处**无限 while 定位
     * `run()` 的主循环 —— 在它前面再出现一个同形写法会把抽取器带偏（判据假红）。
     */
    for (;;) {
      const winner = await Promise.race([
        nextToolEvent.then((value) => ({ kind: "tool" as const, value })),
        nextPermission.then((value) => ({ kind: "permission" as const, value })),
      ]);
      if (winner.kind === "permission") {
        /* 先挂上新的等待，再 yield：消费方在 resolve 之后可能立刻推进下一个事件 */
        nextPermission = queue.take();
        yield {
          type: "permission_request",
          request: winner.value.request,
          resolve: winner.value.resolve,
        };
        continue;
      }
      if (winner.value.done) return;
      yield winner.value.value;
      nextToolEvent = iterator.next();
    }
  } finally {
    try {
      await iterator.return?.(undefined);
    } catch (e) {
      /* 关闭失败不能反过来改变「这一轮到此为止」的结论，但必须留痕 */
      console.warn("[AgenticLoop] 关闭工具执行器失败（本轮不再派发工具）：", e);
    }
  }
}

// ========== Agentic Loop ==========
/**
 * **收尾时"还有红的测试"最多提醒几次**（第 128 波，值是**实测逼出来的**）。
 *
 * 245 的读数里，repo-10 与 repo-06 各有一轮是**在提醒之后仍然收尾**而结束的 ✗ ——
 * `loopStops` 明确记着 phase=red-test-nudge / reason=completed_unverified ✓，
 * 而且那两轮改动量偏小（831 / 2957 字符 ✗，通过那轮 3329 ✓）。原来这里是"只提醒一次"✗
 * ⇒ 提醒完它就停了 ✗。现在放到 2 ✓：仍然**有界** ✓（判据 RT-3/RT-4 钉住"最多 2 次、之后必须放行" ✓）。
 */
const RED_TEST_NUDGE_LIMIT = 2;
/**
 * ★ 第 46 波：**回归**（基线绿 → 现在红）的提醒上限 ✓。
 *
 * 为什么比 `RED_TEST_NUDGE_LIMIT` 多一次 ✓：回归是**本轮自己改出来的** ✗ ——
 * 比"与本任务无关的既有红"更该被处理 ✓；但同样**必须有上限** ✓（绝不把模型困住 ✓：
 * 上限用尽后照常收尾 ✓，只是结果里带 `regressionRedTests` ✓ ⇒ 界面**不谎报完成** ✓）。
 */
const REGRESSION_NUDGE_LIMIT = 3;

/**
 * 一回合里最多为几个文件给「同族判据」那条事实（第 133 波）。
 *
 * 取 4 的理由：既不会因为「第一次编辑恰好没有同族判据」而整回合作废 ✓（那正是 repo-02 波动的原因 ✗），
 * 又仍然**有界** ✓ —— 每多一个文件就是一次 grep（IPC 调用 ✓），不能无限 ✓。
 */
const SYMBOL_SIBLINGS_MAX_PER_TURN = 4;

/**
 * **压缩摘要提示词里的记忆权威性豁免**（照 Hermes `agent/context_compressor.py:291-293`）。
 *
 * 为什么要**双侧对冲**（第 189 波 A5）：主请求里的记忆块自带豁免（`MEMORY_AUTHORITY_NOTE`），
 * 但压缩调用**拿不到系统提示**（它的 system 只有一句「你是一个对话摘要专家。」）⇒
 * 摘要这一侧完全不知道"记忆是权威的"，于是模型很容易把摘要里的旧结论当成比记忆更新的事实，
 * 而把系统提示里的记忆降级。两句摘要提示词各带一句成本极低的豁免，把这一侧补上。
 *
 * 判据：`context-consistency.test.ts` 的 `COMPACT-MEM-1` 直接调下面两个构造函数断言在场
 * （产品方法用的就是它们 ⇒ 不是"源码里含某字符串"的伪判据）。
 */
const COMPACTION_MEMORY_AUTHORITY_RULE =
  "- **持久记忆（系统提示里的「Memory System」段）是权威且持续生效的**：不得因为压缩/摘要而忽视、降级或改写它的结论；摘要与记忆冲突时以记忆为准";

/** 压缩指令（cache-aware 那条路径用的 user 消息尾部） */
export function buildCompactionInstruction(): string {
  return `你是一个对话摘要专家。请将以上对话内容浓缩为结构化的检查点，让另一个模型可以无损恢复工作。

请输出 EXACTLY 以下 Markdown 结构，保持每个部分，按顺序：

## 主要请求和意图
- [用户原始和演进的目标]

## 关键技术和概念
- [涉及的技术、框架、模式和约定]

## 文件和代码
- [精确路径：为何重要、关键变更或片段]

## 错误和修复
- [错误：如何解决的，以及相关用户反馈]

## 待办任务
- [明确请求但尚未完成的工作]

## 当前工作
- [压缩点正在进行的精确工作]

## 下一步
- [最直接的下一步行动，或"(无)"]

## 关键上下文
- [决策及理由、约束、用户偏好、开放问题]

规则：
- 用简洁的中文工程式写摘要
- 保留精确的文件路径、命令、错误字符串、标识符、数值
- 忠实捕获用户反馈和明确指示
- 总长度不超过 ${COMPACTION_SUMMARY_MAX_CHARS} 字符（结构化段落优先于细节；写不下时先压缩细节，不要删掉整段）
- 旧消息原文**没有被删除**，仍在时间线里：需要更早的细节时，可用 thread_history_search / thread_history_read 回读
${COMPACTION_MEMORY_AUTHORITY_RULE}
- 不要提及这个摘要请求本身
- 只输出检查点文本，不调用任何工具`;
}

/** 结构化摘要的 system 提示词（另一条摘要路径用的） */
export function buildCompactionSystemPrompt(): string {
  return `你是一个对话摘要专家。你的任务是为 AI 编程助手生成结构化的对话摘要，以便在上下文压缩后保留关键信息。

摘要必须包含以下部分（如果有的话）：

## 关键决策
用户和 AI 共同做出的重要技术决策、架构选择、方案取舍。

## 文件变更
被创建、修改、删除的文件列表，以及变更的核心内容。

## 用户偏好
用户表达的语言偏好、代码风格、工具选择、工作方式等。

## 未完成任务
已开始但尚未完成的工作，包括错误未修复、功能未实现等。

## 重要错误和修复
遇到的错误信息及解决方案。

## 项目上下文
项目的技术栈、目录结构、关键配置等背景信息。

规则：
- 用简洁的中文写摘要
- 每个条目一行，不要展开细节
- 如果已有前序摘要，将其内容合并到新摘要中（不要丢失前序信息）
- 持久记忆是权威的：不得因为压缩/摘要而降级或改写记忆里的结论（摘要与记忆冲突时以记忆为准）
- 总长度不超过 ${COMPACTION_SUMMARY_MAX_CHARS} 字符（结构化段落优先于细节）
- 旧消息原文仍在时间线里：需要更早的细节时可用 thread_history_search / thread_history_read 回读
- 不要包含临时性信息（如中间步骤的调试输出）`;
}

export class AgenticLoop {
  private provider: LLMProvider; // E8: not readonly — can be swapped during cost degradation
  private tools: ToolRegistry;
  private executor: StreamingToolExecutorImpl;
  private retryExecutor: RetryExecutor;
  private config: LoopConfig;
  private state: LoopState;
  private abortController: AbortController | null = null;
  /** 回合结束后延迟触发的后台软压缩（用户不弹提示、不等待）。 */
  private backgroundCompactionTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundCompactionInFlight: Promise<void> | null = null;
  private backgroundCompactionAbort: AbortController | null = null;
  /** 每会话当前压缩窗口的 deferred 工具目录快照（窗口换 id 即重建）。 */
  private deferredCatalogSnapshots = new Map<string, DeferredCatalogSnapshot>();
  private currentSnapshotId: string | null = null;
  private lastCwd: string = "";

  /**
   * 已经收到过"工作区测试文件清单"的会话（第 94 波）。
   * 每个会话只注入一次：清单本身是常量，重复注入只会白烧 token ✗。
   */
  private testFileNoticeSent = new Set<string>();

  /**
   * P1-3：本回合的稳定标识。
   *
   * 后台任务通知按「回合」播报一次（不是按迭代）：同一回合里循环会跑很多次迭代，
   * 每条通知只该出现一次，否则每一轮迭代都在烧同一段 token。
   * 每次 `run()` 进入时递增，`collectBackgroundJobNotices` 用它去重。
   */
  private currentTurnId = "";
  private turnSeq = 0;

  /**
   * 第 109 波：本回合是否已经补发过「判据族提醒」。
   * 每回合只补一次 —— 提示本身是常量，重复投放只会白烧 token ✗。
   */
  private familyReminderSentInTurn = false;

  /**
   * 第 125/133 波：本回合**已经为哪些文件**给过「同族判据」那条事实 ✓。
   *
   * ⚠️ 第 133 波从「每回合一个布尔」改成「按文件记」✗→✓，依据是真机日志：
   * `symbol siblings: null | edited= src/core/llm/index.ts` —— 机制触发了 ✓，
   * 但那个文件里的符号没有任何判据提到 ⇒ 返回 null ✗，而布尔标记已经把本回合**唯一**的机会
   * 用掉了 ✗ ⇒ 之后它去改 `tools.ts`（那里正有 `dsh-d9` 的符号）也不会再提示 ✗。
   * 这正是 repo-02 轮间波动的来源 ✓。
   */
  private symbolSiblingsSentFor = new Set<string>();

  /** 本回合的用户消息（补发提醒时要用它做相关性排序；第 109 波） */
  private lastUserMessage = "";
  // State-based tool deduplication — no timers, no thresholds
  // Tracks what files have been read/written in the CURRENT user request.
  // Reset at the start of each run() call (new user message = new task).
  private readCache: Map<string, { offset: number; limit: number; lineNumbers: boolean; output: string }> = new Map();   // path → last read content (range **和** 是否带行号)
  /**
   * 只读搜索观察缓存（第 186 波长尾优化）。
   *
   * 真机 repo-06 一轮里约 982 次 glob；`readCache` 只覆盖 read，`RepeatGuard`
   * 又要等"同一结果出现 4 次"才抑制。这里把 **glob/grep 的精确调用 + 结果**
   * 直接记住：同一工作区（期间没有写操作）再次用完全相同的参数搜索时，返回
   * `[CACHE HIT]` 和上次结果，不再执行工具，也不再让模型看到一份"新"输出。
   *
   * 边界：
   *   · 只缓存 glob/grep；不缓存 read（已有 readCache，且更懂 range/行号）；
   *   · 任何可证明写操作（write/edit/会改盘的 bash）都会 clear()；
   *   · TTL 120s，避免外部进程改盘后长期返回旧结果；
   *   · `args.refresh === true` 时不读缓存（逃生口）。
   */
  private observationCache = new ObservationCache(120_000);
  /** 宏观步骤计数器（1-based）。侦查类工具不推进它。 */
  private macroStep = 1;
  /** First execution tool seen in the current iteration (used to advance macroStep once per iteration). */
  private lastExecToolInIteration: string | null = null;
  /** Last execution tool name (for step title fallback). */
  private lastExecToolName = "";
  /** 计划耗尽后追加的步骤标题（去重）。宏观计划步语义：只有出现新的执行类别时才追加一次，且总数受限。 */
  private appendedStepTitles: Set<string> = new Set();
  /** 计划耗尽后最多追加的步骤数 — 防止「无用步数」无限膨胀。 */
  private static readonly MAX_APPENDED_STEPS = 2;
  /**
   * 当前对话任务的语义计划（"第X/X步"数据源，对标 dsh 客户端 todo 语义步骤）。
   * run() 每次调用重置。update_plan 工具通过 applyPlanUpdate 修改它。
   * fromLlm=true 表示计划由 LLM 生成（语义步骤）：耗尽后引擎不再自动追加
   * 泛化标题步骤（如"执行命令"），避免污染语义列表 —— 模型应通过 update_plan
   * 插入语义步骤；fromLlm=false（启发式兜底）保留旧的自动追加行为。
   */
  private activePlan: { plan: StepPlan[] | null; total: number | null; fromLlm: boolean } = { plan: null, total: null, fromLlm: false };
  /** update_plan 修改计划后置位；run() 事件循环据此推送一次刷新 step_progress。 */
  private planDirty = false;
  private writeCache: Map<string, string> = new Map();  // path → last written content
  /**
   * DSH-style: settlement 通过 Promise 网关注入。
   * 不再用轮询检查 task 状态、不注入提醒消息。
   * SubagentRuntime 在 dispose 时通过 settlementGate resolve Promise，
   * agentic-loop 在 stop 条件处 await 这个 Promise，settlement 到达后
   * 通知已写入 DB，下一轮 buildMessages 自然看到。
   */
  private pendingBackgroundSubagents: Map<string, Promise<void>> = new Map();
  /** settlement 到达时的外部 resolver，供 runtime 调用 */
  private settlementResolvers: Map<string, () => void> = new Map();
  /** 已 settled 的子智能体 ID — 由 resolveSubagentSettlement 填充 */
  private settledSubagentIds: Set<string> = new Set();
  // 保留旧字段以兼容旧代码引用，但不再用于逻辑控制。
  /** @deprecated 旧模式遗留 — 不再用于逻辑控制 */
  private waitedSubagents: Map<string, string> = new Map();
  /** @deprecated 旧模式遗留 — 不再用于逻辑控制 */
  private spawnedSubagents: Set<string> = new Set();
  // Cross-session delegation tracking (same pattern as subagent tracking)
  private delegatedTasks: Set<string> = new Set(); // delegation task IDs (not yet waited on)
  private waitedDelegations: Map<string, string> = new Map(); // delegation taskId → cached result
  /**
   * 第 64 波：每个委派任务"上一次查看时子会话的进度"以及"连续几次查看之间没有新进展"。
   * 判据是**两次查看之间子会话有没有动**（信息增益），不是"看了几次"。
   */
  private delegationProgressAtWait: Map<string, string> = new Map();
  private delegationStuckPeeks: Map<string, number> = new Map();
  /**
   * 第 62 波：重复工具调用守卫。
   *
   * 事故：交接后的新会话连续几十次枚举同一个目录（只换装饰性开关），一路走到父会话等待超时。
   * 既有的两道阀门都拦不住 —— 每次都"成功返回结果"所以算有进展，同轮次去重又不覆盖 bash。
   * 守卫按「精确指纹 + 只读枚举意图指纹」识别原地打转：提醒 → 抑制 → 停。
   */
  private repeatGuard: RepeatGuard = new RepeatGuard();
  /**
   * 第 65 波：计划停滞检测 —— 补上「每次输出都不一样但任务一步没走」的空转。
   * 判据与内容无关：**计划指纹没变 + 没产出交付物 + 没获得新信息**；先问（注入聚焦问题）再停。
   * （"没获得新信息"是第 93 波的治本修正，见 `stall-guard.ts` 头部 —— 只认写盘会把
   *  大仓库里的逐文件探索误杀在第 24 轮。）
   */
  private stallGuard: StallGuard = new StallGuard();
  /**
   * 第 186 波：同一组红判据 + 没有写文件的收敛闸门。
   * 与 StallGuard 的分工：StallGuard 抓"零信息增益"，这里抓"信息很多、但实现没动"。
   */
  private redFingerprint = new RedFingerprintGuard();
  /** 当前轮的工作区写版本：真实写操作 +1，用于让红指纹在写后重新计数 */
  private workspaceMutationRevision = 0;
  /** 当前迭代是否真的跑过测试（没跑不累计红指纹） */
  private iterationRanTests = false;
  /**
   * **最近一次"跑测试"的结果**（第 108 波）。
   *
   * 为什么需要它（有一手证据，不是想当然）：真实评测里有一轮，
   * agent 跑了 `usage-normalize.test.ts` 等三个文件，输出 **4 failed**（其中就有最后让它
   * 没过的判据），它还专门 `git stash` 回基线复跑确认同样红 —— 然后只跑了另一组绿的
   * （9 passed）就收工，回执写"已完成"。**它看见了红，还是把红说成了完成。**
   *
   * 这里只做一件事：记住"最近一次跑测试红了几条"，供收尾时判"这轮不许就这么结束"。
   */
  private lastTestRun: { command: string; failed: number; passed: number; redFiles: string[] } | null = null;
  /**
   * **本轮跑过的测试文件 → 最近一次已知状态**（第 109 波修正）。
   *
   * 为什么不能只看"最近一次运行"（这是实测抓到的模型误判）：有一轮的真实序列是
   *
   *   ① 本次任务的判据文件 → **4 failed**（红）
   *   ② 同两个文件再跑 → **4 failed**（红）
   *   ③ 回基线复跑 → **4 failed**（红）
   *   ④ 换一组**别的**文件跑 → **9 passed**（绿）
   *   ⑤ 收工，回执写"已完成"
   *
   * 只看"最近一次"就会看到 ④ 的绿 ⇒ 守卫沉默，而这恰恰是要抓的那次失败。
   * **正确口径是按文件记账**：某个文件红过、之后又没有单独跑绿，它就还是红的
   * （④ 跑的是另一组文件，不能给 ①②③ 里那两个文件洗白）。
   */
  private testFileStatus = new Map<string, "red" | "green">();
  /**
   * ★★ 第 46 波：**每个判据文件在本轮内的"首次观察状态"**（= 基线 ✓）。
   *
   * 为什么要它 ✓：真机取证（交接第十九节 ✓）显示，`repo-02`/`repo-06` 的失败形态是
   *   **模型把"本来绿、被自己改红"的判据点名为"与本次无关"**✗ 然后正常收尾 ⇒
   *   界面显示"任务完成" ✗ —— 而这是一条**可判定的事实**：基线绿 → 现在红 ✓。
   *
   * 于是它有两个用途 ✓（都不依赖提示词 ✗）：
   *   ① 收尾前，对"回归"**不接受点名豁免** ✓（见收尾处 `regressions` 分支 ✓）；
   *   ② 结果里带 `regressionRedTests` ✓ ⇒ `describeTurnOutcome` **拒绝显示完成** ✓。
   *
   * ⚠️ 范围写清 ✓：**每轮**清空（与 `testFileStatus` 同生命周期 ✓）⇒ 它判的是
   *   "**本轮之内**被改红的"✓；跨轮回归不在本轮职责内（另见交接里的已知限制 ✓）。
   * ⚠️ 首次观察为红 ⇒ 基线就是红 ✓ ⇒ **不算回归** ✓（`repo-03/04` 那类既有红不会被误伤 ✓）。
   */
  private testFileBaseline = new Map<string, "red" | "green">();
  /** 回归提醒已用次数（每轮重置 ✓，与 `redTestNudges` 并列 ✓） */
  private regressionNudges = 0;
  /**
   * 本回合**中途已经换过段**（`trySwitchSegment` 成功）。
   *
   * 为什么要这个字段：压力触发点（hard 线 / 连压 ≥2）可能在回合中途先切一次；
   * 那一轮稍后正常完成时，完成出口若再切一次，会在**刚建好的新段里**再切一刀
   * （时间线只多了一两条消息，handoff 却再写一份）—— 语义上是同一个任务边界被处理两遍。
   * 判据 `AUTOCOMPACT-SWITCH` 的"模型视图的头必须是 switch marker"就是被这种二次切段打红的
   * （第二次切段会产出**新的** marker，视图头变成第二个，而用例拿的是第一个）。
   *
   * 生命周期：每轮开始置 false（与 `redTestNudges` 等"按轮重置"字段同居），
   * 只有 `trySwitchSegment` 真的写成才置 true。
   */
  private switchedThisTurn = false;
  /** 本回合是否曾达到考虑线（即使中途压缩把压力降下去，完成态仍应换段） */
  private considerPressureSeenThisTurn = false;
  /**
   * P2 自适应 steward 的**观测基线**：上一回合「平均每次模型调用的 prompt tokens」。
   *
   * 为什么用平均值而不是累计：一个回合可能有多次工具迭代，累计值会把「上下文本身多大」
   * 算进「本回合新增多少」里 —— 那就等于把压力再算一遍（第二套压力模型，明确禁止）。
   * 用「本回合均值 − 上一回合同口径均值」得到的是**增量**（约等于用户消息 + 工具输出），
   * 只喂给 `resolveStewardPolicy` 做「大单轮」判定。
   *
   * `null` = 还没有上一回合可比（首个回合不做单轮调整，保守）。
   * 只在正常收尾出口（`trySwitchOnCompletion`）更新；中止/异常回合不更新基线。
   */
  private previousTurnPromptAvg: number | null = null;
  /** 上一回合观测到的增量 token（0 = 没有可用观测；跨轮保留给中途触发点用） */
  private observedTurnTokens = 0;
  /** 本回合是否已经把 `steward_policy` 审计写进事件（每回合最多一条，避免每迭代刷屏） */
  private stewardPolicyAuditedThisTurn = false;
  /** 本轮因"收尾时测试还红着"提醒过几次（上限 1，避免把模型困在循环里） */
  private redTestNudges = 0;

  /**
   * **本轮已收集的收尾提醒（completion nudges）** ✓（第 270 波 ✓）。
   *
   * ## 为什么它从"局部变量"上提成字段（handoff §5 的"已量清三件事"之一 ✓）
   *
   * 原来它在收尾段里**就地声明**（花括号深度 4 ✗），于是只有收尾段那个块能看到它 ✗
   * —— 而结果组装在深度 2 ✓，**够不着** ✗。要把它带进跑批记录，就必须上提 ✓。
   *
   * ## 为什么不放"进入收尾段时清空"（原来那儿就是声明点 ✓）而要放**每轮开头**
   *
   * 真正的语义是"**本轮**催过什么"✓。清空放在收尾段入口有个具体后果 ✗：
   * 本轮在**到达收尾段之前**就结束的出口（关键服务不可用 / 成本上限 / 上下文溢出 /
   * 重复调用守卫 / 写被拒 / 被中止 … 共 10 处 ✓）会带上**上一轮**的提醒 ✗
   * ⇒ 跑批记录里就会出现"这轮明明没催，却记着催过"✗ —— 一条**假证据** ✓
   * （而这条证据正是用来判断"守卫有没有拦住"的 ✓，假证据比没有更糟 ✗）。
   * 所以清空点放在迭代体开头（与 `guardSuppressedThisIteration` 那几个"每轮清零"的字段同处 ✓）。
   */
  private completionNudges: string[] = [];

  /**
   * **本轮触发过的收尾守卫名** ✓（第 270 波 ✓）—— 与 `completionNudges` 一一对应 ✓。
   *
   * 为什么除了文案还要**名字** ✗：文案是给模型看的产品口吻 ✓（"几乎总是收尾时误撤"✓），
   * 而读跑批记录的那一侧要回答的是"**哪把守卫触发了、触发了几次**"✓
   * —— 从产品文案里正则抠守卫名 ✗ 正是"靠字面巧合"的形态 ✓（改一个字判据就静默失效 ✗）。
   * 取值与三处 `recordLoopStop` 的 `phase` 一致 ✓：`reverted` / `zero-output` / `unrun-family` ✓。
   */
  private completionNudgeReasons: string[] = [];

  /**
   * ## 第 309 波：**每个回合出口都要说出"为什么结束"** ✓（判据 `EXIT-1..4` ✓）
   *
   * ## 要修的缺陷（`repo-02` 的完整归因链 ✓，归档 §13.199–§13.201）
   *
   * `repo-02 r3` 只跑过 `dsh-d10*` ✓（从没跑判据文件 `dsh-d9-…` ✗），
   * 而 `unrun-family` 守卫**本该点名它** ✓ —— 我拿**真实工作区** +
   * 它**真实跑过的那 3 条**喂进 `.preview-shot/_unrun-family-check.mjs` ✓，
   * `dsh-d9` **确实**在"没跑过"的 38 条清单里 ✓。
   *
   * **可那一轮的记录是 `loopStops: 0 条`** ✗ ⇒ 两种解释分不开 ✗：
   * "**守卫判定错**"✗ 与 "**那段代码根本没执行**"✓ —— 而两者修法完全不同 ✗。
   *
   * ## 读字面代码之后，第二种解释有了**确定的机制** ✓
   *
   * 收尾段（三处 `completionNudges.push` ✓）在 **2787~2910** ✓，
   * 而 `run()` 里有**比它更早**的出口 ✗：
   *
   * | 出口 | 既有的 `reason` | 与收尾段的相对位置 |
   * |---|---|---|
   * | `repeat_guard`（重复调用守卫 ✓） | 有 ✓ | **在收尾段之前** ✗ |
   * | `write_rejected_by_user`（写被用户拒 ✓） | 有 ✓ | **在收尾段之前** ✗ |
   * | `aborted`（流被取消 ✓） | —— | **在收尾段之前** ✗ |
   * | `output_truncated` / `too_many_errors` / LLM 失败 | 有 ✓ | 在收尾段之前 ✗ |
   * | `completed`（正常收尾 ✓） | 有 ✓ | **在收尾段之后** ✓ |
   *
   * ⇒ 走前几条出口的回合，**守卫连机会都没有** ✗ —— 而记录里只留下"没催过" ✓，
   * 与"守卫判定错"长得一模一样 ✗。这正是 `completionNudges` 字段注释里那句
   * "**假证据比没有更糟**"要防的事 ✓，只是它当时只防了"带上上一轮的提醒"✗，
   * 没防"**这一轮根本没走到**"✗。
   *
   * ## 落地口径（**只加观测** ✓）
   *
   * - 每个出口前记一条：`exitReason` ✓ + `reachedNudgePhase` ✓ + `iteration` + `toolCalls`；
   * - `reachedNudgePhase` 是**这一波的关键读数** ✓：它把"守卫没拦住"一刀切成
   *   "**守卫没机会**"✗ 与 "**守卫有机会但沉默了**"✗ —— 后者才是要改判定的那种 ✓；
   * - 写不进去**不影响回合** ✓（与既有的 `recordLoopStop` 同一条纪律 ✓），但也**不静默** ✗。
   */
  private noteExit(reason: string, _sessionId?: string): void {
    /**
     * ## ⚠️ 为什么**只记字段、不写会话事件**（第 309 波自己踩出来并更正的 ✓）
     *
     * 第一版这里调的是 `recordLoopStop(sessionId, "turn_exit", …)` ✓ ——
     * 结果**当场把 `dsh-d5-prefix-cache-stability` 打红** ✗（单跑必红 ✓、把改动还原即绿 ✓，
     * 两次 stash 对照都验过 ✓）。
     *
     * **机制** ✓：`recordLoopStop` 往**会话事件日志**追加一条 ✓，
     * 而上下文里那条 `turn-context-N` 的**摘要文本**含
     * `[Context: N visible messages, M total events]` ✓
     * ⇒ **每轮多写一条事件** ⇒ 第二轮的上下文**不再以第一轮的为前缀** ✗
     * ⇒ 直接破坏 provider 前缀缓存 ✓ —— 而前缀缓存**正是目标②在读的东西** ✓
     * （`cacheReadTokens` 占 DSH 输入的 97.7% ✓）。**加观测把被测的东西弄坏了** ✗，
     * 这是"**假证据比没有更糟**"的另一面 ✓。
     *
     * ⇒ 出口原因改走**实例字段** ✓，由 `executor` 把它并进**既有的** `turn_end` 记录 ✓
     * （那条本来就是"这一轮为什么结束"的正规通道 ✓，§13.190 ✓）——
     * **不新增任何会话事件** ✓ ⇒ 不碰上下文 ✓、不碰前缀 ✓。
     */
    this.lastExitReason = reason;
  }

  /**
   * 本回合的**出口原因码** ✓（`completed` / `repeat_guard` / `write_rejected_by_user` /
   * `aborted` / `aborted_early` / `output_truncated` / `too_many_errors` / `llm_error` /
   * `context_overflow` / `cost_limit` / `plan_stale` / `critical_service_unavailable` ✓）。
   *
   * 为什么是**字段**而不是事件 ✗：见 `noteExit` 的说明 ✓（写事件会改上下文摘要、
   * 破坏前缀缓存 ✓）。`executor` 在收尾时读它 ✓ 并并进 `turn_end` ✓。
   */
  private lastExitReason: string | null = null;

  /**
   * 读本回合的出口原因 ✓（`executor` 用它并进 `turn_end` ✓）。
   *
   * 为什么要有这个**公开读法** ✗：出口原因必须能被"记录这一轮为什么结束"的那一侧读到 ✓，
   * 而那一侧（`executor`）拿到的是 `engine` ✓，不是 `AgenticLoop` 实例 ✓。
   * ⚠️ 不加这个读法的话，`executor` 只能把 `lastExitReason` 当私有字段硬读 ✗ ——
   * 那正是"靠字面巧合"的形态 ✓（改个字段名就静默失效 ✗）。
   */
  getLastExitReason(): string | null {
    return this.lastExitReason;
  }

  /**
   * ★ 第 309 波（第二版）：把出口原因**挂到 `LoopResult` 上** ✓ —— 这才是**已经被证明能到达**的那条通道 ✓。
   *
   * ## 为什么要换通道（真机查出来的 ✗）
   *
   * 第一版让 `executor` 在循环之后**自己** `getEventLog().append(sessionId, "turn_end", …)` ✓ ——
   * 装上 `1.16.284` 真机跑了两轮 ⇒ **全库 101 536 条 `session_events` 里 `turn_end` 是 0 条** ✗
   * （而**同一次**运行里 `loop_stopped` 有 5 条 ✓、`tool_call` 有 40 条 ✓ ⇒ 事件日志本身是通的 ✓）。
   * 也就是说：**那一次 append 从来没落地** ✗（我没有查出确切成因 ✓ —— 那条写路径与
   * `recordLoopStop` 的**动态 import + then** 形态不同 ✓）。
   *
   * ⇒ 换到**已经被证明能到达**的通道上 ✓：`LoopResult.detail` ✓ ——
   * `repo-08 r3` 真机的 `tool_call` 事件里**看得到** `loopStops` 的载荷 ✓、
   * 而 `loop_stop` 也是走这条 ✓。出口原因挂 `detail` 之后，
   * 它随**既有的 `end` 事件**一起出去 ✓，不新增任何写路径 ✗、也不新增事件 ✗。
   *
   * ⚠️ 与括号里那条**同一条纪律** ✓：`shouldNudgeRedTestsAfterEdits` 那次就是"写了但没执行"✗ ——
   * 这次是"写了但**没落地**"✗。**判据只能证明代码在那儿，真机才能证明它到位** ✓。
   */
  private attachExitReason(result: LoopResult): LoopResult {
    if (!this.lastExitReason) return result;
    const detail = { ...(result.detail ?? {}), [EXIT_REASON_DETAIL_KEY]: this.lastExitReason } as Record<string, unknown>;
    return { ...result, detail } as LoopResult;
  }


  /**
   * ## 第 309 波：**回合心跳** ✓ —— 在**循环里面**报"我走到第几轮了" ✓
   *
   * ## 为什么必须有它（真机读数逼出来的 ✓，归档 §13.209）
   *
   * 那一批失败轮（`repo-01 r3` / `repo-04` 的 13、18 轮 ✓）的共同形态是：
   * **引擎静默满 2 分钟** ⇒ 跑批判"跑完" ✓，而应用的 `for await` 消费循环
   * **仍在等下一个事件** ✗ ⇒ `run()` 的收尾段**永远没执行** ✓
   * ⇒ `turn_end` / 出口原因 / 消息定稿**全都没有** ✗。
   *
   * ⇒ 教训 ✓：**任何写在"循环之后"或"某个出口上"的东西，对这些轮次都到不了** ✗
   * （我为此白改过两趟通道 ✓）。要在**循环内部**报 ✓ ——
   * 而 `recordLoopStop` 那条链**已被真机证明会落地** ✓（真机 236 条 `loop_stopped` ✓）。
   *
   * ⚠️ 它**曾被撤回一次** ✗：每轮一条事件 ⇒ 上下文摘要里 `M total events` 变了 ⇒
   * 破坏 provider 前缀缓存 ✗（`dsh-d5` 当场红 ✓）。
   * 现在 `projectSurface::totalEvents` **已排除诊断类** ✓ ⇒ 加它不再影响那个数 ✓
   * ⇒ **先解结构性约束、再加事件** ✓（§13.210 ✓）。
   *
   * ⚠️ 它与 `completionNudges` **完全无关** ✓（不碰任何收尾字段 ✓）——
   * 所以**不会**造出"假催促证据"✓（`completionNudges` 字段注释里防的就是那个 ✓）。
   */
  private noteHeartbeat(sessionId: string): void {
    recordLoopStop(sessionId, "turn_heartbeat", {
      phase: "heartbeat",
      iteration: this.state.iteration,
    });
  }
  /**
   * 把本轮收尾提醒挂到结果上（**唯一入口** ✓；理由见 `withCompletionNudgesDetail` 的注释 ✓）。
   *
   * ⚠️ 签名刻意**不用泛型** ✗→✓：第一版写成 `<R extends {detail?…}>(result: R): R`，
   * 结果 `R` 被从**约束**推出来 ✗（而不是从实参 ✓）⇒ 15 个调用点集体报
   * 「`type` does not exist in type `{ detail?: … }`」✗。用具体的 `LoopResult` 之后，
   * **每个实参都由它来检查** ✓（哪一支写错了当场报 ✓）—— 这比泛型更严 ✓。
   */
  private finishWithNudges(result: LoopResult): LoopResult {
    /**
     * ⚠️ 顺序要紧 ✓：先挂**出口原因**（`attachExitReason` ✓）、再挂催促 ✓ ——
     * 后者的 `withCompletionNudgesDetail` 会**合并**已有 `detail` ✓（不会把前者冲掉 ✓），
     * 但先挂后挂**语义上**更清楚：出口原因是**结果的一部分** ✓、催促是**补充** ✓。
     */
    return withCompletionNudgesDetail(this.attachExitReason(result), this.completionNudges);
  }

  /**
   * 读"最近一次跑测试的结果"（第 108 波）。
   *
   * 刻意包一层方法：直接读字段会被 TypeScript 的控制流分析收窄成 `null`
   * （本轮重置处的赋值在同一函数内可见），于是收尾守卫那段代码会被判成 `never`。
   */
  private currentTestRun(): { command: string; failed: number; passed: number; redFiles: string[] } | null {
    return this.lastTestRun;
  }

  /**
   * 识别"这一次调用是在跑测试"，并把它红了几条记下来（第 108 波）。
   *
   * 判据刻意**保守**：只有命令里真的出现测试运行器（`vitest` / `jest` / `pytest` /
   * `npm test` / `cargo test` …）才算，免得把 `grep vitest` 这类命令的输出误当成测试结果
   * （判据误报的代价是"明明没跑测试却被要求解释红"，比漏报更烦人）。
   */
  private noteTestRun(name: string, args: Record<string, unknown>, rawOutput: string): void {
    const command = String((args as any)?.command ?? (args as any)?.code ?? "");
    if (!command) return;
    /**
     * **先剥掉 ANSI 颜色**（第 111 波）。
     *
     * 评测 harness 里不会有颜色（实测 12/12 份真实判据输出都不含 ANSI），但**交互使用**时
     * 有的运行器会带颜色，逐文件标记行会变成 `\u001b[31m❯\u001b[39m src/test/x.test.ts` ——
     * 我那条 `([❯✓×])\s+(文件)` 的正则就匹配不到，"红的是哪个文件"**静默失效**
     * （机制变死代码，而所有判据仍然全绿）。剥掉转义码零成本、严格更好。
     */
    const output = rawOutput.replace(/\u001b\[[0-9;]*m/g, "");
    // 真的"调用"了运行器（行首/分隔符之后），而不是提到它的名字
    const invokesRunner =
      /(^|[\s;&|])(npx\s+|pnpm\s+|yarn\s+)?(vitest|jest|pytest|mocha)\b/.test(command) ||
      /(^|[\s;&|])(npm|pnpm|yarn)\s+(run\s+)?test\b/.test(command) ||
      /(^|[\s;&|])cargo\s+test\b/.test(command);
    if (!invokesRunner) return;
    if (!/^(bash|run_code|workflow|pwsh)$/.test(name)) return;
    this.iterationRanTests = true;

    /**
     * 解析条数：**先认汇总行**（vitest 的 `Tests  4 failed | 8 passed`），再退回任意 `N failed`。
     *
     * 为什么顺序重要（第一版就是这里错的）：逐文件行也会出现 `(4 tests | 1 failed)`，
     * 直接 `/(\d+)\s+failed/` 会先匹配到**文件级的 1**，于是提醒里说"1 条失败"，
     * 与真实情况（4 条）不符 —— 提醒里的数字错了，模型就会被误导。
     */
    const failedMatch = output.match(/\bTests\s+(\d+)\s+failed/i) ?? output.match(/(\d+)\s+failed/i);
    const passedMatch = output.match(/\bTests\s+(\d+)\s+passed/i) ?? output.match(/(\d+)\s+passed/i);
    /**
     * 失败数优先取显式数字（vitest：`Tests  4 failed | 8 passed`）；
     * 没有数字但输出里有 `FAILED`/`failed` 时按 1 条算（cargo/pytest 的风格），
     * 而 `0 failed` 必须算 0（否则"全绿"会被判成红）。
     */
    let failed = failedMatch ? Number(failedMatch[1]) : 0;
    if (!failedMatch && /(^|\s)(FAILED|FAIL)\b/m.test(output) && !/\b0\s+failed/i.test(output)) failed = 1;
    const passed = passedMatch ? Number(passedMatch[1]) : 0;
    // 先记一个初值（redFiles 在下面按文件记账之后再补全）
    this.lastTestRun = { command: command.replace(/\s+/g, " ").slice(0, 200), failed, passed, redFiles: [] };

    /**
     * **按文件记账**（第 109 波修正，见 `testFileStatus` 的字段注释）。
     *
     * 优先用逐文件标记行判每个文件的红绿（vitest 会打 `❯ path (4 tests | 1 failed)` /
     * `✓ path (4 tests)`）；标记行拿不到时（输出被截断/换行形态不同）退回保守口径：
     * 这次命令里点到的文件，只要这次运行有失败，就都按红算 —— 宁可多问一句，
     * 也不要漏掉"红过又没复跑绿"的文件。
     */
    const filesInCommand = [...command.matchAll(/[\w./\\-]+\.(?:test|spec)\.(?:ts|tsx|js|mjs)/g)].map((m) =>
      m[0].replace(/\\/g, "/").replace(/^.*?\/(?=[^/]+$)/, ""),
    );
    const markerRe = /([❯✓×])\s+([^\s(]+\.(?:test|spec)\.(?:ts|tsx|js|mjs))/g;
    const marked = new Set<string>();
    for (const m of output.matchAll(markerRe)) {
      const file = m[2].replace(/\\/g, "/").split("/").pop() as string;
      marked.add(file);
      this.testFileStatus.set(file, m[1] === "✓" ? "green" : "red");
      if (!this.testFileBaseline.has(file)) this.testFileBaseline.set(file, m[1] === "✓" ? "green" : "red");
    }
    if (marked.size === 0 && filesInCommand.length > 0) {
      for (const file of new Set(filesInCommand)) {
        this.testFileStatus.set(file, failed > 0 ? "red" : "green");
        if (!this.testFileBaseline.has(file)) this.testFileBaseline.set(file, failed > 0 ? "red" : "green");
      }
    } else if (failed > 0) {
      // 有失败但只认出了部分文件：把命令里点到的、没被标记过的也算红（保守）
      for (const file of new Set(filesInCommand)) {
        if (!marked.has(file) && this.testFileStatus.get(file) !== "green") {
          this.testFileStatus.set(file, "red");
          if (!this.testFileBaseline.has(file)) this.testFileBaseline.set(file, "red");
        }
      }
    }

    /**
     * **把"这次红的是哪些文件"记下来，供结果里附一句指向**（第 111 波）。
     *
     * 证据（第 110 波实测，四个失败任务**全零**）：agent 会跑红的那条判据，
     * 却**从不读它**（读的都是自己觉得相关的其它判据）⇒ 不知道期望的语义 ⇒ 照着症状猜着改
     * （只补了报错路径的一条分支、规格里要求的几种状态没做全）。
     *
     * 光在提示词里写"要读测试"是**希望**；这里是**机制**：红的那一刻，把文件路径直接递到它眼前。
     */
    this.lastTestRun = {
      command: this.lastTestRun?.command ?? command.replace(/\s+/g, " ").slice(0, 200),
      failed,
      passed,
      redFiles: [
        ...new Set([
          ...[...marked].filter((f) => this.testFileStatus.get(f) === "red"),
          ...filesInCommand.filter((f) => this.testFileStatus.get(f) === "red"),
        ]),
      ],
    };
  }

  /** 本轮"跑过且最近一次是红的"测试文件（第 109 波：按文件记账，不是只看最近一次运行） */
  private currentRedTestFiles(): string[] {
    return [...this.testFileStatus.entries()].filter(([, status]) => status === "red").map(([file]) => file);
  }

  /**
   * ★★ 第 46 波：**本轮之内被改红的判据**（基线绿 → 现在红 ✓）。
   *
   * 与 `currentRedTestFiles()` 的区别就是判据的核心 ✓：
   *   · `currentRedTestFiles()` = 现在红的**全部**（含基线红 ✓）
   *   · 本方法 = 其中**基线本来是绿的**那部分 ✓ ⇒ **只有这部分才算"回归"** ✓
   * ⇒ 于是"把红点名为无关"这条既有出路 ✓ 对**基线红**仍然有效 ✓（`repo-03/04` 不会被误伤 ✓），
   *   而对**回归**不再有效 ✗ —— 这是**代码判定**，不看模型的措辞 ✓。
   */
  private currentRegressionRedFiles(): string[] {
    return regressionRedFiles(this.testFileStatus, this.testFileBaseline);
  }

  /**
   * 计划修订号：**只在模型成功调用 update_plan 时 +1**（第 65 波）。
   * 刻意不用 macroStep —— 那是 UI 启发式步进，会让"计划推进"信号频繁误报。
   */
  private planRevision = 0;
  /** 第 68 波：本轮因输出上限被截断后已自动续写几次 */
  private truncatedContinuations = 0;
  /** 本轮迭代是否产出了交付物（写入/编辑/会改盘的命令） */
  private iterationProducedArtifact = false;
  /**
   * 【第 93 波治本】本迭代是否**获得了新信息**（读到/查到的东西不是已经见过的）。
   *
   * 来源：`repeatGuard.noteResult()` 的 `gained` —— 它已经是现成的"新信息"证据，
   * 只是原来没有接进停滞判定。接进去之后，**大仓库里逐文件读的称职探索不再被当成停滞**
   * （一手证据见 `stall-guard.ts` 头部：会话 `1790981803954-u5dmdoahw` 在第 24 轮被杀）。
   *
   * 只统计**真正执行了**的调用：读缓存命中、被守卫抑制的调用不会调用 `noteResult`，
   * 因此不会把"反复看同一份旧内容"洗成新信息。
   */
  private iterationGainedInformation = false;
  /** 第 83 波：交付物证据分级（写入类工具 / 可证明改盘命令 / 可能写命令的重复计数） */
  private artifactTracker = new ArtifactTracker();

  /**
   * 【本轮新增】"改了但没验证"守卫的三个信号。
   *
   * 真机反馈与本次实测都出现过同一个病：**模型改完文件、一次测试都没跑，就宣布「任务完成」**。
   * 本次实测（在咱们自己仓库上、真实任务）：38 次工具调用、界面显示「任务完成」，
   * 而判据 **3/7 红** —— 缺陷还在，用户却被告知做完了。
   *
   * 判据：**"写下来了"不等于"做对了"**。所以这一轮只要动过文件，就必须跑过验证
   * （测试 / 构建 / 类型检查）才允许安静地收尾；否则先提示一次，仍然不验证就**明说"未经验证"**。
   */
  private turnModifiedFiles = false;
  /**
   * **WS1（2026-12-11）：本轮的交付物/验证范围事实。**
   *
   * 旧实现把「改过代码」「改过文档」「不透明改动」三个布尔在**每次工具调用时**就地
   * 定死；文档生成脚本（`build_doc.py`）先出现，就把整轮钉成代码任务。现在只累积
   * **原始事实**（显式路径 / 不透明改动文本），收尾时由 `classifyTurnScope` 统一判
   * —— 这样「先写脚本、后写 docx」也仍然按文档交付处理。
   */
  private turnWrittenPaths: string[] = [];
  private turnOpaqueWrite = false;
  private turnOpaqueText = "";
  /** 本轮跑过**代码**验证（测试/构建/类型检查）——文档检查不算（见 change-scope）。 */
  private turnRanCodeVerification = false;
  /** 本轮跑过**文档检查**（build:doc / pandoc / python build_doc.py / soffice）。 */
  private turnRanDocumentCheck = false;
  /** 本轮收尾时算出的范围（诊断用；判据落在行为上，不依赖内部字段） */
  private turnScope: TurnScope = emptyTurnScope();
  /** 本轮开始时的文档意图（用户消息 + 会话粘性；收尾文案据此不串味） */
  private turnDocumentIntent = false;
  /**
   * **会话级文档意图粘性**（WS1 第 3 条）。
   *
   * 「继续第 4 章」「改一下这段」本身没有动词+文档名词，单看一句话判不出来；
   * 但它们几乎总是接着上一轮的文档交付物。这里记住最近一次可判定的交付物类型，
   * 只在**文档意图**方向做继承（代码任务不会被一句「继续」洗成文档）。
   */
  private sessionDeliverable: DeliverableKind = "unknown";
  /** 文档任务的「没有产出文档」提醒（每轮一次，与代码验证提醒分开） */
  private documentNudgeIssued = false;
  /** 最近一次迭代的可见文本（只用于收尾时识别“文档交付物”，不参与完成门） */
  private lastAssistantText = "";
  /**
   * **第 140 波：最后一次编辑之后还没验证过** ✓。
   *
   * ## 为什么要单独记这个（真机证据）
   *
   * repo-02 的四轮实测（同一版本、同一提示词 ✓）：
   *
   * | 轮次 | 结果 | 提到的判据 | **在 bash 里真跑过的** |
   * |---|---|---|---|
   * | run-2 | **通过** ✓ | dsh-d8/9/10 | dsh-d8, dsh-d9, dsh-d10 ✓ |
   * | run-3 | 失败 ✗ | d9=0 | 只有 dsh-d10 ✗ |
   * | run-4 | 失败 ✗ | d9=2 | 只有 dsh-d10 ✗ |
   * | run-5 | 失败 ✗ | d8=9, d9=7 | dsh-d8, dsh-d9, dsh-d10 ✓ …**然后以 `write` 收尾** ✗ |
   *
   * run-5 是关键 ✗：它**读也读了、跑也跑了** ✓，但**跑完之后又改了文件** ✗，
   * 于是就"验证过了"这个判据而言它是**假的** ✓ ——
   * 而收尾守卫只看 `turnRanCodeVerification`（本轮**是否跑过代码验证** ✗），
   * 不看"**最后一次改动之后**是否跑过" ✗ ⇒ 守卫放行 ✓，缺陷留在盘上 ✗。
   *
   * 所以：编辑把它置 **true** ✓，验证命令把它置回 **false** ✓，守卫看它 ✓。
   *
   * ⚠️ WS1：只对**代码/配置/不透明**改动置 true；文档写入不让代码验证失效
   * （mixed 任务里「先跑测试、最后写 docx」不该被再催一次代码验证）。
   */
  private turnEditsAfterVerification = false;
  private verificationNudgeIssued = false;
  /**
   * **本会话编辑过的源码文件**（第 154 波 ✓）—— 收尾时用它算"同族判据有没有跑过" ✓。
   *
   * 与 `symbolSiblingsSentFor` 的区别 ✗：那个是**每回合**清空的额度 ✓；
   * 这个是**整个会话**的账 ✓（收尾要知道"这一路改过哪些源码"✓）。
   */
  private sessionEditedSources = new Set<string>();
  /** "有没跑过的同族判据"这条提醒**每会话只发一次** ✓（别把收尾变成复读机 ✗）。 */
  private unrunSiblingsNudged = false;
  /** **模式 A（零产出收工）**的提醒也是每会话一次 ✓（第 162 波 ✓）。 */
  private zeroOutputNudged = false;
  /**
   * **C06：文档版本同步提醒**（每会话一次）。
   *
   * 触发要看**跨模块**的三份事实（本轮改过文件、账本有覆盖、账本里还有未验/版本变过），
   * 判定抽在 `completion-guards.ts::shouldNudgeDocumentSync`（纯函数），这里只负责取数与去重 ——
   * 与另外三把收尾守卫同一形状，判据可以只测纯函数，不必驱动整个循环。
   */
  private documentSyncNudged = false;
  /**
   * **C06 硬闸：已经拦过的「文档 id + 版本」**（会话级）。
   *
   * 为什么按「文档 + 版本」而不是一个布尔：会话级一次性额度会让第一份文档拦过之后
   * **所有**新 stale 文档都放行（新问题再也拦不住）。这里保证另一份文档、或同一份文档的
   * 新版本仍有拦截机会；总次数上限见 `completion-guards.ts::MAX_DOCUMENT_SYNC_BLOCKS`。
   */
  private documentSyncBlockedKeys = new Set<string>();
  /** **C06 硬闸：已经拦过几次**（会话级；达到总上限后只放行并标未验）。 */
  private documentSyncBlocks = 0;
  /** 本回合是否要把「放行但未验证」写进结果（在收尾出口消费） */
  private documentSyncUnverified: { changed: string[]; unknown: string[] } | null = null;
  /**
   * **本会话动过盘上的东西**（第 157 波 ✓）—— 与 `sessionEditedSources` 的区别很关键 ✗：
   *
   * 真机上失败轮的编辑**多半是用 bash 写的** ✗（`python -c …` / `echo … > file` ✓，
   * 254/257 的控制台里到处是这种 ✓）⇒ 走编辑工具那条路才会填的
   * `sessionEditedSources` **一直是空的** ✗ ⇒ 族提醒的前置条件**永远不成立** ✗
   * （实测：262/263 的采样里收尾相位全是"（无）"✗）。
   *
   * 而族信号本来**不需要知道改的是哪个文件** ✓ —— 它只看"跑了族里几条" ✓。
   * 所以这里单独记一个"**动过盘**"的会话级事实 ✓（来自 artifactTracker ✓，它对 bash 写也认 ✓）。
   */
  private sessionModifiedAnything = false;
  /**
   * **本会话读过/搜过仓库源码**（第 163 波 ✓）—— 零产出守卫"连测试都没跑"那一支的前置 ✓。
   *
   * 为什么要它 ✗：第一版把「没跑测试」直接当触发条件 ✗，结果把 **12 条驱动 AgenticLoop 的既有判据**
   * 一起打红 ✓（`stall-guard-loop-behavior` / `guidance-carryover` / `output-truncation-behavior` /
   * `o28-assistant-event-wiring` / `cache-loop-accumulation` … ✓）——
   * 那些夹具**既不跑测试也不改文件** ✓，于是守卫凭空多要一轮 ⇒ 脚本耗尽 ⇒ 红 ✗。
   */
  private sessionLookedAtSource = false;
  /**
   * **第 179 波：非模型开销的两个时刻** ✓（目标②的 15% 残差 ✓）。
   *
   * `llm timing` 那行原本只有模型自己的三段（TTFT/流式/总计 ✓），
   * 于是"每轮 ~1.5s 的非模型开销"是个**黑盒** ✗ —— 不知道是上下文重建 ✓ 还是工具执行 ✓。
   * 这两个字段把它拆开 ✓：
   * - `lastBuildMessagesAt` ⇒ `ctx=`（从上下文重建开始到发请求 ✓）；
   * - `lastIterationEndAt` ⇒ `work=`（上一轮迭代结束到这一轮发请求 ✓ = 工具执行 + 收尾 ✓）。
   */
  private lastBuildMessagesAt = 0;
  /** C04：上一次记录的 manifest 指纹（去重用，每轮重置） */
  private lastManifestKey = "";
  /**
   * ## C03：**工作集之前**的那一份消息（压力口径的输入）
   *
   * 为什么需要它：工作集会把请求截到预算内（`budgetTokens = 窗口 − 输出预留 − 系统提示词`，
   * 恒小于 `窗口 × 0.9`）⇒ 若压力仍按**截断后**的数组算，它就再也贴不到 hard 线（0.9），
   * 于是**自动压缩 / 换段在构造上不可达** —— 而那正是 C13「用户不做上下文管理」的前提。
   *
   * 语义上这也更对：「上下文有多满」问的是**这段对话的体积**，不是"这一次请求的字节数"。
   * 被工作集移出视图的消息仍在时间线里、仍会被索引指回 —— 它们没有离开对话。
   *
   * 口径：`buildMessages` 每次在应用工作集**之前**覆盖它；`run()` 的三处压力计算优先用它
   * （没有则退回传入的消息数组，行为与改前逐字一致）。每轮开始置空，避免上一轮的残留。
   */
  private lastPressureBasis: any[] | null = null;
  /**
   * C04：**本轮**基础 system 提示词。
   *
   * `buildMessages()` 返回的数组里没有 system 消息（它由 `callLLM` 拼到最前），
   * 而前缀摘要的定义是「system 内容 + 第一条 user」——所以把本轮基础提示词留在这里，
   * 供 `recordContextManifest` 计算 `prefixHash`。每轮开始由 `run()` 覆盖。
   */
  private turnSystemPrompt = "";
  /**
   * ★ CMP-P-1：**本轮真实发送的工具定义**（`toolDefs` 过滤之后的集合）。
   *
   * ## 被守的缺陷（24 §P0-5 / 24 §6 `CMP-P-1`）
   *
   * `estimateContextPressure()` 里读的是 `(this as any).currentToolDefs`，而**全仓没有任何赋值**
   * ⇒ `toolCount` 恒为 0、纯估算路径永远只算消息。首轮（还没有真实 usage）压力因此系统性偏低
   * ⇒ 第一次压缩触发偏晚。
   *
   * 现在由 `run()` 的 prep 在算出 `toolDefs`（core 定义 + 会话/模式/附件过滤后的**实际发送集合**）
   * 之后立刻写这里；`buildMessages()` 内部那两处早于工具表计算的估算会读到 `null` ——
   * 那种情况**显式按 0 计并留痕**（`getPressureBasis().toolsIncluded === false` + 一次性日志），
   * 绝不静默漏算。
   */
  private currentToolDefs: ToolDefinition[] | null = null;
  /**
   * ★ CMP-P-1：本轮**实际发送的系统提示词**（基础提示词 + 易变附录）。
   *
   * `buildMessages()` 的数组里没有 system 消息（它由 `executeIteration` 拼到最前），
   * 所以压力估算必须由这里拿到同一份正文；`run()` 在 prep 里用**同一个**
   * `appendVolatileAppendix()` 写它，保证"估算的"与"发出去的"不是两段文本。
   */
  private pressureSystemPrompt = "";
  /** ★ CMP-P-1：最近一次压力估算的构成（给日志/面板/判据看，不参与任何判断）。 */
  private lastPressureEstimate: PressureBasis | null = null;
  /**
   * C04：`currentSegmentInfo` 的**本轮缓存**（键 sessionId）。
   *
   * 为什么：它每次调用都要读整条时间线，而 `buildMessages` 一轮里会被调用多次
   * （重试/重建）。缓存到回合结束，轮内复用；`run()` 的按轮重置区会清空，
   * 所以不存在「上一轮的段号泄漏到这一轮」的跨轮脏读。
   *
   * 换段发生在轮内时，视图里的 epoch marker 会变；`recordContextManifest` 检测到
   * marker 与缓存不一致会立即重读一次（见 `freshSegmentInfo`），避免记录旧段号。
   */
  private manifestSegmentCache = new Map<
    string,
    { segmentSeq: number; epochId?: string; cutoffMessageId?: string }
  >();
  private lastIterationEndAt = 0;
  /**
   * **`buildMessages` 返回的时刻** ✓（第 182 波 ✓）。
   *
   * 为什么要单独记 ✗：`ctx=`（进入重建 → 发请求 ✓）稳定在 2.0–2.7s ✗，
   * 而**已量的四步**（读库/过滤/prune/select ✓）合计只有 2ms ✓、`至今 0ms` ✓
   * ⇒ 成本必在**日志点之后** ✓，但那可能是"重建的收尾部分"✗ 也可能是"返回之后到发请求之间"✗。
   * 记下返回时刻 ✓ ⇒ `tail=` 与 `prep=` 一刀切开 ✓，一次抓取定案 ✓。
   */
  private lastBuildReturnAt = 0;
  /**
   * **模式 C：改完又还原**（第 169 波 ✓）—— 还原型命令之后**没有再编辑** ⇒ 提醒一次 ✓。
   *
   * 真机取证：`run-3` 的收尾段诊断是 `modified=true edited=4 lookedAtSource=true tests=8 red=0` ✓，
   * 而它最终 `diff=0` ✗ ⇒ 唯一解释就是"改完、测完（全绿）、又还原了"✗。
   * 编辑会把它**清掉** ✓（"撤掉错的一版、重做一版"是正常动作 ✓，不该打扰 ✗）。
   */
  private revertedAfterEdit = false;
  /**
   * ★ 第 46 波：**是哪种还原** ✓（`stash` 的改动还在 stash 里 ⇒ 救法是 `pop` ✓；
   * 丢弃式的只能重做 ✗）。文案按它分支，见 `buildRevertedWorkNudge` ✓。
   */
  private revertedKind: RevertKind | null = null;
  /** 这条提醒每会话只发一次 ✓ */
  private revertedNudged = false;
  /** 守卫判定「该停了」时的提示语 —— 在迭代末尾像 writeRejected 一样终止循环 */
  private guardStopMessage: string | null = null;
  /** 停档的类别（零信息增益 / 只读枚举），决定给用户看的那句话 */
  private guardStopKind: GuardKind = "no-gain";
  /**
   * 本轮迭代里被守卫拦下的调用数。
   *
   * 为什么需要它：被拦下的调用**仍然会走一遍 tool_start 事件**，因此会被算作
   * 「这一轮有工具调用」→ 无进展计数器被清零 → 既有的 runaway 阀门永远不触发。
   * 把这一部分减掉，"抑制"才是真的"这一步没有进展"。
   */
  private guardSuppressedThisIteration = 0;
  // Guidance queue — allows mid-turn message injection.
  // Messages are consumed at iteration boundaries (before each LLM call),
  // never during tool execution or subagent waiting.
  private guidanceQueue: any = null;
  // Flag: when true, an AbortError was caused by immediate guidance injection,
  // not a user cancel. The loop should continue to the next iteration instead
  // of stopping.
  private guidanceInterrupt: boolean = false;
  private needsYouQueue: any = null;
  private fileChangeTracker: FileChangeTracker | null = null;
  private agentId: string = "main";
  private currentSessionId: string | null = null;

  // ===== P0-7.1: DI accessors — 完全通过 ctx.get() 消费服务 =====
  // 当 Fiber Context 可用时使用 ctx.get()，无 ctx 时回退到单例（仅测试环境）
  private _ctx: any = null;

  /** 设置 Cordis Context，设置后所有服务通过 ctx.get() 消费 */
  setContext(ctx: any) {
    this._ctx = ctx;
    // P2-6.5建议5: 链路自愈机制 — 监听 service/unload 事件
    // Provider 卸载 → 事件触发 → 检查是否影响当前会话 → 影响则记录警告
    if (ctx && ctx.on) {
      try {
        ctx.on('service/unload', (data: any) => {
          const serviceName = data?.name || 'unknown';
          const critical = ['llm', 'tools', 'messageStorage'];
          if (critical.includes(serviceName)) {
            console.warn(`[AgenticLoop] Critical service "${serviceName}" unloaded during session, will check on next iteration`);
          }
        });
      } catch (e) { console.warn('[agentic-loop.ts]', e) }
    }
  }

  /** P0-7.1 / 6.5建议2: Provider 健康检查 — 每轮迭代开始时检查关键服务 */
  private checkCriticalServices(): boolean {
    if (!this._ctx) return true;
    const critical = ['llm', 'tools', 'messageStorage'];
    for (const name of critical) {
      if (!this._ctx.get(name)) {
        console.error(`[AgenticLoop] Critical service "${name}" not available`);
        return false;
      }
    }
    return true;
  }

  /** P1-6.5建议3: 优雅降级提示 — 返回降级警告消息 */
  private getDegradationWarning(): string | null {
    if (!this._ctx) return null;
    const warnings: string[] = [];
    if (!this._ctx.get('permission')) {
      warnings.push('⚠️ 权限服务不可用，所有工具调用将需要确认');
    }
    if (!this._ctx.get('costTracker')) {
      warnings.push('⚠️ 费用追踪不可用，可能产生额外费用');
    }
    if (!this._ctx.get('compaction') && !this._ctx.get('compactionBasic')) {
      warnings.push('⚠️ 上下文压缩不可用，上下文溢出时将直接停止');
    }
    if (!this._ctx.get('retry') && !this._ctx.get('llmRetry')) {
      warnings.push('⚠️ 重试策略不可用，LLM 调用失败将直接报错');
    }
    return warnings.length > 0 ? warnings.join('\n') : null;
  }

  private getPermissionManager() {
    // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
    if (this._ctx) { const s = this._ctx.get('permission'); if (s) return s; warnOnce('svc:permission', '[AgenticLoop] Service "permission" not available, falling back to singleton'); }
    return getPermissionManager();
  }
  private evaluateSecurityMode(
    mode: string,
    tool: string,
    resource: string | undefined,
    normalEvaluation: "allow" | "deny" | "ask",
  ): "allow" | "deny" | "ask" {
    return evaluateWithSecurityMode(mode as any, tool, resource, normalEvaluation);
  }
  private getTelemetry() {
    // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
    if (this._ctx) { const s = this._ctx.get('telemetry'); if (s) return s; warnOnce('svc:telemetry', '[AgenticLoop] Service "telemetry" not available, falling back to singleton'); }
    return getTelemetry();
  }
  private getTranscriptCache() {
    // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
    if (this._ctx) { const s = this._ctx.get('transcriptCache'); if (s) return s; warnOnce('svc:transcriptCache', '[AgenticLoop] Service "transcriptCache" not available, falling back to singleton'); }
    return TranscriptCache;
  }
  private getMessageStorage() {
    // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
    if (this._ctx) { const s = this._ctx.get('messageStorage'); if (s) return s; warnOnce('svc:messageStorage', '[AgenticLoop] Service "messageStorage" not available, falling back to singleton'); }
    return MessageStorage;
  }
  private getVisionProxy() {
    // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
    if (this._ctx) { const s = this._ctx.get('visionProxy'); if (s) return s; warnOnce('svc:visionProxy', '[AgenticLoop] Service "visionProxy" not available, falling back to singleton'); }
    return getVisionProxy();
  }
  /**
   * 快照服务是**按 cwd 单例**的（`getSnapshotService(cwd)`：SnapshotPanel、测试都这么取），
   * 没有任何 Provider 注册过 `ctx.provide('snapshot', …)` —— 于是原来那句
   * `ctx.get('snapshot')` 必然落空、并在**每次工具调用**上打一遍带调用栈的 warn
   * （用户报的控制台噪声：一次 write 就打两遍）。这里直接用按 cwd 取单例的公开入口。
   */
  private getSnapshotService(cwd?: string) {
    return getSnapshotService(cwd || this.lastCwd || ".");
  }
  private getEventLog() {
  // P0-7.1: ctx 可用时优先 ctx.get()，服务未就绪时回退到单例（容错）
  if (this._ctx) { const s = this._ctx.get('eventLog'); if (s) return s; warnOnce('svc:eventLog', '[AgenticLoop] Service "eventLog" not available, falling back to singleton'); }
  return getEventLog();
}

/**
 * 事件式审批的**等待点**（P1-4）：把请求推进本轮队列，等消费方在
 * `permission_request` 事件里调用 `resolve`。
 *
 * 为什么单独一个方法而不是内联在 `checkPermission` 里：那段内联会插在
 * 「回调式审批」与「fail-closed 缺省」之间，把两者推得太远 ——
 * `plan-mode-readonly-gate.test.ts::PLAN-5` 按源码距离钉住「ask 没有通道必须拒绝」，
 * 内联版会让它假红（不是判据太严，是"缺省分支要挨着入口"本身就是可读性约束）。
 *
 * 语义：**不 resolve 就永远挂起** —— 这正是「审批前工具一定不执行」的机制保证
 * （真正的用户决定由生产 Bot runner 的 approval broker 交回来）。
 */
private waitForPermissionViaEvents(
  queue: PermissionEventQueue,
  request: PermissionRequest,
): Promise<PermissionResult> {
  return new Promise<PermissionResult>((resolve) => queue.push({ request, resolve }));
}

/**
 * ★ 第 185 波（T1）：**本 loop 的管线宿主回调**（闸门按次从调用上下文取的那一份）。
 *
 * ## 为什么要有这个方法（而不是把对象内联在 `initDefaultPipeline(...)` 里）
 *
 * 工具管线是**进程级单例**，同一进程里主 loop 与每个子智能体各持一个 `AgenticLoop`
 * （`index.ts` 的 `getAgenticLoop(agentId, sessionId, scopedTools)` 带
 * `toolRegistryOverride` ⇒ 与主 loop 是两个实例）。原来这些回调是**闭包捕获**的：
 * 谁最后调了 `initDefaultPipeline`，闸门就按谁的 `checkPermission` / `isPlanMode` /
 * 沙箱开关判 —— 主 loop 的调用会落到子智能体的回调上，而子智能体通常没有
 * `onPermissionRequest` ⇒ 按 fail-closed 被拒，**本该弹的确认框永远不弹**。
 *
 * 现在每个 loop 在构造本轮 `ctx` 时（`executeIteration` 里的 `toolCtx`）带上
 * `pipelineHost: this.pipelineHost()`，管线中间件**优先用 ctx 里那一份**
 * （见 `tool-pipeline.ts` 的 `hostFor`）⇒ 闸门只跟"这次调用是谁发的"有关。
 *
 * 每次调用返回**新对象**（回调都读 `this.config` / `this.tools` 的当前值，
 * 所以对象本身不需要缓存 —— 缓存反而会把模式切换之类的活读变成快照）。
 */
private pipelineHost(permissionQueue: PermissionEventQueue | null = null): ToolPipelineHost {
  return {
    isPlanMode: () => this.config.collaborationMode === "plan",
    // 第 87 波：跟随设置（原来是硬编码 () => false，面板里的沙箱开关形同虚设）
    isSandboxEnabled: () => isSandboxAclEnabled(),
    // 第 120 轮：沙箱与计划模式守卫改读**工具契约**，不再维护工具名名单。
    // 判据变成「sideEffectScope !== "none"」与「readOnly」—— 新增工具天然被覆盖，
    // 不需要谁记得来登记（旧名单里还混着 read_file / cat / find 等幽灵名）。
    contractOf: (toolName: string) => this.tools.getContract(toolName),
    // 原始契约（归一化 / 结果渲染这类**行为钩子**从它取：解析后的契约只带值）
    rawContractOf: (toolName: string) => this.tools.getRawContract(toolName),
    // 入参校验读 ToolDef.parameters（下发给模型的同一份 schema）
    toolDefOf: (toolName: string) => this.tools.get(toolName),
    isPathWithinWorkspace: (path: string, cwd: string) => {
      // Basic check: path should be within cwd
      const normalized = path.replace(/\\/g, "/");
      const cwdNorm = cwd.replace(/\\/g, "/");
      return normalized.startsWith(cwdNorm) || normalized === cwdNorm;
    },
    checkPermission: async (toolName: string, args: Record<string, unknown>, ctx: any) => {
      // S0-1: Full permission check — migrated from toolHandler inline logic
      // This replaces the simplified version and includes:
      // - Resource extraction (path/command)
      // - Bash deep security analysis
      // - Security mode evaluation
      // - User permission request dialog (onPermissionRequest)
      const secMode = this.config.securityMode || "ask";
      const workspace = typeof ctx?.cwd === "string" ? ctx.cwd : undefined;
      const resource = typeof args.path === "string" ? args.path
        : typeof args.command === "string" ? args.command
        : typeof args.file === "string" ? args.file
        : typeof args.text === "string" ? args.text
        : typeof args.uri === "string" ? args.uri
        : undefined;

      /**
       * 第 17 轮：工作区内敏感文件（.env / .git/config / 私钥 / 云凭据）。
       *
       * 必须在 full 短路**之前**算：full 下读允许，但**写/删敏感文件仍然硬拒绝**
       * （与 write/edit 工具体的 .env 硬拒绝同一口径；bash 重定向/Set-Content 也要挡住）。
       * 读侧只对「工作区内或无法判定」的路径生效：工作区外的路径交给沙箱，
       * 保持原有 "outside the workspace" 的拒绝语义（现有判据依赖它）。
       */
      const looksAbsolute = (v: string) => /^[A-Za-z]:[\\/]|^\\\\|^\//.test(v);
      const outsideWorkspace = (v: string) => {
        if (!workspace || !looksAbsolute(v)) return false;
        const n = (x: string) => x.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return !(n(v) === n(workspace) || n(v).startsWith(n(workspace) + "/"));
      };
      const shellText = (toolName === "bash" && typeof args.command === "string")
        ? args.command
        : (toolName === "terminal_send" && typeof args.text === "string")
          ? args.text
          : "";
      const shellAccess = shellText
        ? await detectSensitiveShellAccessCanonical(shellText, workspace, workspace)
        : { reads: [] as string[], writes: [] as string[] };
      const shellWrites = shellAccess.writes.filter((v) => !outsideWorkspace(v));
      const shellReads = shellAccess.reads.filter((v) => !outsideWorkspace(v));

      const readTool = ["read", "grep", "glob", "lsp", "read_attachment"].includes(toolName);
      const readPath = readTool && typeof args.path === "string" ? args.path
        : readTool && typeof args.file === "string" ? args.file
        : readTool && typeof args.target === "object" && args.target && typeof (args.target as any).path === "string"
          ? (args.target as any).path as string
          : undefined;
      let resolvedReadPath = readPath;
      if (readPath && readTool && !outsideWorkspace(readPath)) {
        /* P0：按真实路径判敏感（符号链接/junction/8.3 展开），不要只看字面文件名。 */
        try {
          const { canonicalizePathForSecurity } = await import("../file-api");
          resolvedReadPath = await canonicalizePathForSecurity(readPath, workspace);
        } catch {
          /* 旧构建/无 Tauri：退回词法路径（不是放行） */
        }
      }
      const readVerdict = resolvedReadPath && !outsideWorkspace(resolvedReadPath)
        ? classifySensitiveRead(resolvedReadPath, workspace)
        : null;
      /* P1：非 file:// 的 MCP 资源无法从 URI 判断内容 ⇒ ask/auto 首次读取必须审批；full 放行。 */
      const mcpNonFileResource = toolName === "read_mcp_resource"
        && typeof args.uri === "string"
        && !isFileLikeResourceUri(args.uri);
      const sensitiveRead = Boolean(readVerdict && readVerdict.action !== "allow") || shellReads.length > 0 || mcpNonFileResource;
      const sensitiveHardDeny = Boolean(readVerdict && readVerdict.action === "deny") || shellWrites.length > 0;

      if (sensitiveHardDeny) {
        const detail = shellWrites.length
          ? `shell 命令会修改/删除敏感文件：${shellWrites.join(", ")}`
          : `${readPath}（${readVerdict?.label ?? "敏感路径"}）`;
        return {
          allowed: false,
          denyMessage:
            `Sensitive path is protected: ${detail}. ` +
            `写/删 .env、.git、私钥与云凭据一律拒绝（任何安全模式）；请在应用外手动修改。`,
        };
      }

      if (secMode === "full" || !this.config.enablePermissions) {
        return { allowed: true };
      }

      const permissionManager = this.getPermissionManager();
      /**
       * 「始终允许」是**会话级**记忆（`PermissionEvaluator.setAlwaysAllow` 的第 4 个参数），
       * 所以判定必须带上本次调用所属的会话 —— 否则 A 会话里放行过的命令会在 B 会话被默认放行。
       */
      const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : undefined;
      let rawAction = permissionManager.getEvaluator().evaluate(toolName, resource, "build", sessionId);
      /* 受保护路径的硬拒绝即使 full 也生效；这里在 evaluator 之后、危险命令升级之前收口。 */
      if (rawAction === "deny") {
        return { allowed: false, denyMessage: `Permission denied by policy for tool "${toolName}"` };
      }
      if (sensitiveRead) rawAction = "ask";

      // Bash deep security analysis — detect dangerous patterns
      if (toolName === "bash" && typeof args.command === "string") {
        try {
          const { evaluateWithBashAnalysis } = await import("../permission/bash-analyzer");
          const bashResult = evaluateWithBashAnalysis(args.command, rawAction);
          /* 危险命令只认**原文精确**的「始终允许」；通配记忆不抑制升级。 */
          const grantedExact = resource
            ? permissionManager.getEvaluator().getExactAlwaysAllow(toolName, resource, sessionId)
            : undefined;
          if (bashResult.action === "ask" && rawAction === "allow" && grantedExact !== "allow") {
            console.log(`[Pipeline] Bash analyzer upgraded action to "ask": ${bashResult.reason}`);
            rawAction = "ask";
          }
        } catch (bashErr: any) {
          /* 第 15 轮：分析器抛错时**按 ask 处理**（fail-closed）。
             原来只 warn 然后继续用 rawAction（通常是 allow）⇒ 分析器一坏，
             危险命令就静默放行；isAutoApprovable / tool-gates 都是 fail-closed，这里对齐。 */
          console.warn(`[Pipeline] Bash analyzer error, escalating to "ask" (fail-closed): ${bashErr.message}`);
          rawAction = "ask";
        }
      }

      let action = this.evaluateSecurityMode(secMode, toolName, resource, rawAction);
      /* auto 模式的 isAutoApprovable 对非 bash 恒 true；敏感读必须压过它 */
      if (sensitiveRead && action === "allow") action = "ask";

      /**
       * 审批结果的**唯一处置点**：回调式与事件式共用同一条判定，
       * 免得两种通道各写一份（「拒绝理由进模型可见文本」这类语义一处分叉就是漏洞）。
       */
      const applyDecision = (result: PermissionResult): { allowed: boolean; denyMessage?: string } => {
        if (result.action === "deny") {
          // 用户理由必须进模型可见的工具结果；单行化/截断/空理由回落见 describeUserDenial()
          return { allowed: false, denyMessage: describeUserDenial(toolName, result.reason) };
        }
        // 「始终允许」的唯一消费点：只记本会话 + 精确 (tool, resource)（通配/跨会话会盖过 S2 硬 deny）
        if (!sensitiveRead && result.action === "allow" && result.alwaysAllow === true && resource && sessionId) {
          permissionManager.getEvaluator().setAlwaysAllow(toolName, resource, "allow", sessionId);
        }
        return { allowed: true };
      };

      if (action === "ask" && this.config.onPermissionRequest) {
        const requestId = `perm-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
        const request: PermissionRequest = {
          id: requestId,
          sessionId: ctx.sessionId,
          tool: toolName,
          input: args,
          resource,
          timestamp: Date.now(),
        };

        return applyDecision(await this.config.onPermissionRequest(request));
      } else if (action === "ask" && permissionQueue) {
        /* 事件式审批（P1-4）：把请求交给 `run()` 的 `permission_request` 事件流 */
        const request: PermissionRequest = {
          id: `perm-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
          sessionId: ctx.sessionId,
          tool: toolName,
          input: args,
          resource,
          timestamp: Date.now(),
        };
        return applyDecision(await this.waitForPermissionViaEvents(permissionQueue, request));
      } else if (action === "deny") {
        return { allowed: false, denyMessage: `Permission denied by policy for tool "${toolName}"` };
      } else if (action === "ask") {
        /**
         * 第 83 波（审计修正）：**没有人可以问的时候必须拒绝，不能默认放行**。
         *
         * 原来 `action === "ask"` 而 `onPermissionRequest` 为空时，两个分支都不命中，
         * 直接落到 `return { allowed: true }` —— "ask"模式在任何**没接回调的调用方**
         * （第三方/嵌入式 `engine.process(...)`、子智能体、后台桥接）那里等于 **full**：
         * 本该要用户确认的写操作被静默放行。这是"守卫被缺省分支绕过"的典型。
         *
         * 现在 fail-closed：明确拒绝并说清原因（用户可改为 auto/full，或让调用方提供回调）。
         */
        return {
          allowed: false,
          denyMessage:
            `Permission required for tool "${toolName}" but no approval channel is available ` +
            `(the caller did not provide onPermissionRequest, and no permission_request consumer is active). ` +
            `Denied by default — set the security mode to "auto"/"full" or provide an approval callback.`,
        };
      }

      return { allowed: true };
    },
  };
}

/** P1: 轨迹记录服务 — 对标 DSH ui-trajectory，记录 Agent 执行每一步的完整轨迹 */
private getTrajectoryService(): { record: (sessionId: string, type: string, data: any, duration?: number) => string } | null {
  if (this._ctx) {
    const s = this._ctx.get('uiTrajectory');
    if (s) return s;
  }
  // 回退到 tryGetCtx（Consumer 模式）
  try {
    const ctx = tryGetCtx();
    if (ctx) {
      const s = (ctx as any).get('uiTrajectory');
      if (s) return s;
    }
  } catch (e) {
    /*
     * Context 未初始化 —— 取不到轨迹服务是**预期**情况（测试/早期启动）。
     * 第 184 波：这里原来是**空 catch**（只挂了一句注释），被 C3 审计门禁判为
     * "守卫被绕过"的形态。取不到轨迹不该静默：留一条 warnOnce（每个会话只报一次），
     * 既能事后归因，也不再是一个"看起来像被绕过"的空壳。
     */
    warnOnce("trajectory:ctxUnavailable", "[AgenticLoop] uiTrajectory 服务不可用（Context 未初始化），本次不记轨迹", e);
  }
  return null;
}

/** P1: 轨迹记录辅助方法 — 安全调用，失败不阻断主循环 */
private recordTrajectory(sessionId: string, type: string, data: any, duration?: number): void {
  try {
    const svc = this.getTrajectoryService();
    if (svc) svc.record(sessionId, type, data, duration);
  } catch (e) { console.warn('[AgenticLoop] trajectory record failed:', e) }
}

/** P1: 获取 FileChangeTracker — 优先从 ctx.get('fileChangeTracker') 消费 Provider 服务 */
private getFileChangeTrackerService(): FileChangeTracker | null {
  if (this._ctx) {
    const s = this._ctx.get('fileChangeTracker');
    if (s) return s;
  }
  return null;
}

  /** Match tool name against allowlist pattern (supports wildcards) */
  private matchToolPattern(name: string, pattern: string): boolean {
    if (pattern === "*") return true;
    if (!pattern.includes("*") && !pattern.includes("?")) return name === pattern;
    const regex = new RegExp(
      "^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*").replace(/\?/g, ".") + "$"
    );
    return regex.test(name);
  }

  /** Check if a tool is allowed by the agent's toolAllowlist */
  private isToolAllowed(toolName: string): boolean {
    if (!this.config.toolAllowlist || this.config.toolAllowlist.length === 0) return true;
    return this.config.toolAllowlist.some((pattern) => this.matchToolPattern(toolName, pattern));
  }

  // E3: Incremental message cache — avoids redundant full conversions
  private msgCache: {
    sessionId: string;
    /** 会话**可见消息总数**（引擎 `messages.page.total`；窗口截断时仍能判断"有没有新增"） */
    totalVisible: number;
    rawCount: number;
    /** 有界窗口的第一条 id：窗口滑动（预算把最旧几条挤出去）时用于识别"不是纯追加" */
    rawFirstId: string;
    rawLastId: string;
    rawLastFingerprint: string;
    /** 有界窗口的原始消息（**不是**整会话；契约见 `context-window.ts`） */
    rawMessages: any[];
    llmMessages: any[];
  } | null = null;

  /**
   * ★ 第 184 波（G7）：**同一轮里刚读到的那份原始消息**（供相邻调用复用，避免第二次全量读）。
   *
   * 现在它是**有界上下文窗口**（`readContextWindow`：从最新往回分页、按字符预算停），
   * 不是整份会话 —— 所以相邻调用复用它的成本也被同一条预算封顶。
   * 生命周期不变：每次 `buildMessages` 读完就覆盖，绝不长期持有
   * （防止它变成"消息的第二份真相"）。
   */
  private _lastRawMessagesForIteration: any[] | null = null;

  /**
   * 与 `_lastRawMessagesForIteration` **同一拍**读到的可见消息总数
   * （`messages.page` 的 `total`；读不到时为 null）。
   *
   * 水位快照需要它区分两种口径：窗口覆盖了全部可见消息 ⇒ `session`（与旧快照同义），
   * 否则 ⇒ `window`（请求只发了尾部一段，不许冒充整会话）。
   */
  private _lastRawMessagesWindowTotal: number | null = null;

  // F3.6: Retrospective tracking — counts repeated errors to suggest AGENTS.md updates
  private retrospectiveErrorCount = 0;
  private retrospectiveSuggested = false;
  /** P-OPT3: Last SSE activity timestamp — for heartbeat-aware idle tracking */
  private lastStreamActivity: number = 0;
  /** P-OPT4: Last request header fingerprint — dedup to avoid unnecessary cache invalidation */
  private lastRequestHeader: string | null = null;

  constructor(
    provider: LLMProvider,
    tools: ToolRegistry,
    config?: Partial<LoopConfig>,
  ) {
    this.provider = provider;
    this.tools = tools;
    this.config = { ...DEFAULT_LOOP_CONFIG, ...config };
    // R5: 尝试从 Cordis Context 获取服务，回退到单例
    const ctx = tryGetCtx();
    if (ctx) this._ctx = ctx;
    this.guidanceQueue = getGuidanceQueue();
    this.needsYouQueue = getNeedsYouQueue();
    this.executor = new StreamingToolExecutorImpl({
      // 契约查询器：调度（并发）与超时都靠它读**工具自己的声明**，
      // 而不是执行器里再维护一份名单。`this.tools` 在 handle() 时已注册完毕，
      // 这里传的是闭包，调用时才求值，所以构造顺序不影响正确性。
      contractOf: (toolName: string) => this.tools.getContract(toolName),
      ...(config?.toolExecutor ?? {}),
    });
    // Sync the model's real context window into TokenTracker so pressure
    // estimation uses the correct denominator (DSH: model-aware window).
    if (this.config.contextWindow) {
      getTokenTracker().setContextWindow(this.config.contextWindow);
    }
    /**
     * ★ 第 185 波（复审 I-4）：**重试执行器就是设置面板配置的那一个单例**。
     *
     * 改前这里 `new RetryExecutor({...})` 造了**第二个**实例，而设置面板
     * （`RetryConfigPanel.tsx:45`）配置的是 `getRetryExecutor()` 单例 ⇒ 用户改的
     * 参数与循环的重试行为**完全没有连线**（面板在骗人），且
     * `this.retryExecutor` 构造完之后全仓再无使用（死字段）。
     *
     * 现在同一个对象：面板保存即生效（下面 `executeIteration` 的重试循环直接读
     * `getConfig()` 的 `maxAttempts`/`baseDelay`/`backoffMultiplier`/`maxDelay`/
     * `respectRetryAfter`/`totalTimeout`）。
     */
    this.retryExecutor = getRetryExecutor();
    this.state = this.createInitialState();
  }

  private createInitialState(): LoopState {
    return {
      iteration: 0,
      maxIterations: this.config.maxIterations,
      totalUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHitTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cacheReported: false,
        uncachedInputTokens: 0,
      },
      compactionUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHitTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cacheReported: false,
        uncachedInputTokens: 0,
      },
      toolCallsInIteration: 0,
      consecutiveErrors: 0,
      contextPressure: 0,
      isCompacting: false,
      compactedThisIteration: false,
      consecutiveCompactions: 0,
      costDegraded: false,
      writeRejected: false,
      consecutiveNoProgress: 0,
      lastFinishReason: "stop",
      lastIterationTextChars: 0,
      lastIterationError: null,
    };
  }

  /**
   * Lightweight heuristic step estimation — no LLM call needed.
   * Analyzes the user message to estimate how many agentic iterations
   * the task will likely require.
   */
  private estimateSteps(userMessage: string): { plan: StepPlan[] | null; total: number | null } {
    const msg = userMessage.toLowerCase();
    const zh = /[\u4e00-\u9fa5]/.test(userMessage);

    // Count action keywords that suggest tool usage
    const toolKeywords = [
      "read", "write", "edit", "create", "delete", "search", "grep",
      "run", "execute", "test", "build", "install", "fetch", "spawn",
      "读取", "写入", "编辑", "创建", "删除", "搜索", "运行", "执行",
      "测试", "构建", "安装", "获取", "子智能体", "重构", "修改",
    ];
    const fileKeywords = ["file", "文件", ".ts", ".js", ".py", ".rs", ".json", ".css", ".html"];
    const multiKeywords = ["multiple", "all", "every", "每个", "所有", "多个", "批量"];

    let toolCount = 0;
    for (const kw of toolKeywords) {
      if (msg.includes(kw)) toolCount++;
    }
    let fileCount = 0;
    for (const kw of fileKeywords) {
      if (msg.includes(kw)) fileCount++;
    }
    const isMulti = multiKeywords.some(kw => msg.includes(kw));

    // Estimate total steps
    let total: number;
    const steps: StepPlan[] = [];

    if (toolCount === 0 && looksLikeExecutableTask(userMessage)) {
      // 中文任务意图句（无英文工具词）：如"修复卡死的问题"——此前被误判为
      // 纯文本问答 → 只显示"回答问题"。任务型消息给 3 步语义化兜底（主路径
      // 仍是 LLM 计划），首步含任务摘要，避免"第1步 回答问题"的无效展示。
      const brief = taskBrief(userMessage, 24);
      total = 3;
      steps.push({ title: zh ? `分析：${brief}` : `Analyze: ${brief}` });
      steps.push({ title: zh ? "定位问题根因" : "Locate the root cause" });
      steps.push({ title: zh ? "实施修复并验证" : "Fix and verify" });
    } else if (toolCount === 0) {
      // Pure text answer
      total = 1;
      steps.push({ title: zh ? "回答问题" : "Answer question" });
    } else if (toolCount <= 2 && !isMulti) {
      // Simple tool task (read + answer, write + answer)
      total = 2;
      steps.push({ title: zh ? "分析任务" : "Analyze task" });
      steps.push({ title: zh ? "执行并回答" : "Execute and answer" });
    } else if (toolCount <= 4 && fileCount <= 2) {
      // Moderate task (read + edit + verify)
      total = 3;
      steps.push({ title: zh ? "读取和分析" : "Read and analyze" });
      steps.push({ title: zh ? "执行修改" : "Make changes" });
      steps.push({ title: zh ? "验证结果" : "Verify results" });
    } else if (isMulti || fileCount > 3) {
      // Complex multi-file task
      total = 5;
      steps.push({ title: zh ? "分析项目结构" : "Analyze project" });
      steps.push({ title: zh ? "读取相关文件" : "Read files" });
      steps.push({ title: zh ? "执行修改" : "Make changes" });
      steps.push({ title: zh ? "验证和测试" : "Verify and test" });
      steps.push({ title: zh ? "总结结果" : "Summarize" });
    } else {
      // Default moderate task
      total = 3;
      steps.push({ title: zh ? "分析任务" : "Analyze task" });
      steps.push({ title: zh ? "执行操作" : "Execute" });
      steps.push({ title: zh ? "验证结果" : "Verify" });
    }

    return { plan: steps, total };
  }

  /**
   * Plan all steps for a task before the main loop.
   * Makes a lightweight non-streaming LLM call to get a structured plan.
   * Returns an array of step titles for pre-planning.
   */
  private async planSteps(userMessage: string): Promise<StepPlan[] | null> {
    try {
      const lang = (await import("../i18n/lang")).getLang();
      const estPrompt = lang === "zh"
        ? `你是一个任务规划器。根据用户的具体任务，拆解为有意义的宏观执行步骤（这些步骤会实时展示给用户，作为"第X/X步"进度）。

规则：
- 步骤必须从用户的真实任务出发，是解决这个问题的具体工作单元。诊断/修复类任务的自然结构是：分析<问题>的原因 → 定位/诊断 → 实施修复 → 验证问题不再出现（可参照此结构，但标题要结合任务内容）
- 步骤标题要能回答"正在解决什么问题"，可包含问题对象（如"分析 App 卡死的原因""修复调用链路的死锁""验证卡死是否复现"）
- 严禁使用与任务无关的万能模板标题：如"回答问题""执行命令""分析任务""执行修改""验证结果""运行命令"等 —— 这些没有告诉用户任何任务信息
- 不要列出中间侦查小步骤（读取文件、搜索代码、查看目录、运行 grep 等不算步骤）
- 执行中计划允许动态调整：发现必须先处理的新问题时，会插入新步骤并顺延编号（这不是你现在要做的事）
- 每个明确的子任务 = 1 步；最后一步通常是验证/测试/总结（如果任务需要改动代码）
- 总步数 1-10 步，通常 3-6 步

用 JSON 数组格式回复，每个元素包含 title 字段（简短的中文步骤描述）。不要有其他解释。
好例：[{"title":"分析页面卡死的原因"},{"title":"诊断主线程阻塞链路"},{"title":"修复卡死问题"},{"title":"测试验证卡死不再出现"}]
坏例：[{"title":"回答问题"},{"title":"执行命令"}]`
        : `You are a task planner. Break down the user's concrete task into meaningful macro execution steps (these are shown live to the user as "Step X/Y" progress).

Rules:
- Steps must derive from the user's actual task — concrete units of work that solve it. Diagnosis/fix tasks naturally follow: analyze WHY <problem> happens → locate/diagnose the chain → implement the fix → verify the problem no longer reproduces (follow this shape, but tie titles to the task content)
- Step titles must answer "what problem am I solving right now"; include the problem subject (e.g. "Analyze why the app freezes", "Fix the deadlock in the call chain", "Verify the freeze no longer reproduces")
- NEVER use generic template titles unrelated to the task, such as "Answer question", "Execute command", "Analyze task", "Make changes", "Verify results" — they tell the user nothing about the task
- Do NOT list intermediate investigation steps (reading files, searching code, listing dirs, running grep are not steps)
- The plan is dynamically adjustable during execution (new steps may be inserted ahead of the current one when a prerequisite problem is discovered) — you do not need to handle that now
- Each concrete subtask = 1 step (e.g. "implement login", "fix DB concurrency", "add export feature" are each one step); the final step is usually verify/test/build/summarize
- Total 1-10 steps, usually 3-6

Reply as a JSON array, each element has a "title" field (short step description). No other explanation.
Good example: [{"title":"Analyze why the page freezes"},{"title":"Diagnose the main-thread blocking chain"},{"title":"Fix the freeze"},{"title":"Test that the freeze no longer reproduces"}]
Bad example: [{"title":"Answer question"},{"title":"Execute command"}]`;

      const request: LLMRequest = {
        model: this.config.model || this.provider.id,
        messages: [
          { id: "system", role: "system", content: estPrompt },
          { id: "user", role: "user", content: userMessage.substring(0, 500) },
        ],
        temperature: 0,
        stream: false,
        abortSignal: this.abortController!.signal,
      };

      const response = await this.provider.complete(request);
      // 健壮的 JSON 解析 — 使用 extractJSON 处理 markdown 包裹、中文标点、尾部逗号等
      const steps = extractJSON<StepPlan[]>(response.content);
      if (Array.isArray(steps) && steps.length > 0) {
        // 清洗：标题必须非空（模型可能输出空/纯空白 title → UI 会出现
        // "第X步 · "空白胶囊）；清洗后为空视为规划失败 → 回退启发式。
        const cleaned = steps
          .map((s) => ({ title: String(s?.title ?? "").trim() }))
          .filter((s) => s.title.length > 0)
          .slice(0, 20);
        if (cleaned.length > 0) {
          debugLog("agent-loop", `Planned ${cleaned.length} steps:`, cleaned.map(s => s.title));
          return cleaned;
        }
      }
    } catch (err) {
      console.warn("[AgenticLoop] Step planning failed:", err);
    }
    return null;
  }

  async *run(
    sessionId: string,
    userMessage: string,
    cwd: string,
    systemPrompt: string,
  ): AsyncGenerator<LoopEvent, LoopResult, unknown> {
    /*
     * 用户开始新一回合 ⇒ 取消上一回合留下的后台软压缩。
     *
     * 后台摘要与主循环共用这个实例的 state / provider；不能让它和新的请求并发。
     * 还在延迟窗口里就直接清掉计时器（用户马上追问时不会白烧一次摘要）；已经发出
     * 摘要请求就 abort 并等它退出 DB 提交区。等待的是「取消」，不是等摘要做完。
     */
    await this.cancelBackgroundCompaction();
    /**
     * 用户原话锚点：在用户回合开始时落一份“不参与压缩”的简报。
     *
     * 只在压缩/换段之后才注入（见 buildMessages 之后组装尾部上下文的地方）：
     * 没有压缩标记时原文还在上下文里，没必要再花一份 token；一旦发生压缩，
     * 简报就会取代被摘要/隐藏的原话，持续告诉模型最初到底要做什么、明确要求了什么。
     */
    /* captureSessionBriefUserMessage 内部已兜底并留日志；不阻断本轮。 */
    captureSessionBriefUserMessage(sessionId, userMessage);
    this.abortController = new AbortController();
    /*
     * 新的回合 = 新的派发闸门：执行器的中止标志只在这里复位。
     *
     * 为什么不在 `executor.execute()` 入口复位：用户点 ■ 最常见于**模型正在流式输出**
     * 的时候，那一轮的工具执行还没开始 —— 入口复位会把刚刚发生的中止抹掉，
     * 排队中的工具照旧开跑（本条要修的形态）。
     */
    this.executor.clearAbort();
    this.state = this.createInitialState();
    this.currentSessionId = sessionId;
    this.currentTurnId = `${sessionId}#${++this.turnSeq}`;

    // 第 62 波（审计修正）：守卫必须**按轮次**重置，不能只按实例。
    // AgenticLoop 是按会话缓存复用的，构造期重置等于"跨轮次累计"——
    // 于是用户在几轮之后第一次叫它读同一个文件，就会莫名收到「重复调用被跳过」。
    // 新的用户指令 = 新的意图，阈值只应在一轮之内达到。
    this.repeatGuard.reset();
    this.guardStopMessage = null;
    this.guardStopKind = "no-gain";
    this.guardSuppressedThisIteration = 0;
    this.delegationProgressAtWait.clear();
    this.delegationStuckPeeks.clear();
    /**
     * ★ 2026-12（剩余 P0 内存）：**本回合余下的全部执行包在 try/finally 里，
     * 结束即释放整会话缓存**（`releaseTurnCaches()`）。
     *
     * 为什么是 finally：`run()` 有 10+ 个提前 return（中止 / 截断 / 守卫 / 成本上限…），
     * 漏一条就泄漏一次；而且它是**生成器** —— 消费方提前 `.return()`（点 ■ / 切会话）
     * 也必须清理。try/finally 同时覆盖「正常完成 / 提前返回 / 抛错 / 消费方关闭」。
     *
     * 为什么从这里开始、而不是函数第一行：缓存只会在下面的循环里由 `buildMessages()`
     * 填充；起点放在按轮重置之后，既不改变任何初始化语义，也不移动
     * `repeatGuard` / `delegation*` 这几条**按源码位置断言**的判据锚点。
     */
    try {
    this.stallGuard.reset();
    this.redFingerprint.reset();
    this.workspaceMutationRevision = 0;
    this.iterationRanTests = false;
    this.artifactTracker.reset();
    // 【第 108 波】"红测试收尾"守卫：每轮重置（同一轮里最多提醒一次，见 noteTestRun / 收尾判定）
    this.lastTestRun = null;
    this.redTestNudges = 0;
    // 【第 109 波】按文件记的测试状态也要按轮清空（否则上一轮的红会污染这一轮）
    this.testFileStatus.clear();
    // 【第 46 波】基线随之清空 ✓（"回归"= 本轮之内被改红 ✓）；回归提醒次数也归零 ✓
    this.testFileBaseline.clear();
    this.regressionNudges = 0;
    /* 本回合是否已在中途换过段（完成出口据此避免"同一轮切两次"） */
    this.switchedThisTurn = false;
    this.considerPressureSeenThisTurn = false;
    /**
     * 2026-12 根因修复：隐藏状态权威由 `messages.count` 回答（镜像不再是前提）。
     * UI 打开会话时会 warm；但 CLI/headless/测试直接跑 loop 时没有 UI ——
     * 不在这里补一次，水位达标也会因“未知”静默跳过压缩。计数命令 O(1)，且并发合并。
     */
    await MessageStorage.warmSessionMessageCounts(sessionId);
    /**
     * P2 自适应 steward 的**按轮状态**：审计每回合最多一条；观测基线**不**在这里重置
     * （它正是跨回合的「上一回合均值」，只在收尾出口更新）。
     */
    this.stewardPolicyAuditedThisTurn = false;
    /**
     * C04：清单的按轮状态 —— 去重键、段信息缓存、基础 system 提示词。
     * 放在"按轮重置"区里，保证下一轮从干净状态开始（不许跨轮复用：段号/前缀都会变）。
     */
    this.lastManifestKey = "";
    /** C03：压力口径的输入每轮重算（`buildMessages` 会覆盖；先置空避免上一轮残留） */
    this.lastPressureBasis = null;
    /**
     * ★ CMP-P-1：工具表 / 系统提示词 / 构成读数**同样按轮重置**。
     *
     * 不重置的话，上一轮的工具集会"继承"到这一轮第一次 `buildMessages` 的估算里 ——
     * 那条路径本来就不该假装自己知道本轮的发送集合（宁可如实标「未计入」）。
     */
    this.currentToolDefs = null;
    this.pressureSystemPrompt = "";
    this.lastPressureEstimate = null;
    this.manifestSegmentCache.clear();
    this.turnSystemPrompt = systemPrompt;
    // 【本轮新增】"改了但没验证"守卫：每轮重置
    this.turnModifiedFiles = false;
    /**
     * WS1：本轮只重置**原始事实**；交付物/验证范围的判定在收尾时统一做
     * （`classifyTurnScope`），避免「先写 build_doc.py 后写 docx」被脚本带偏。
     */
    this.turnWrittenPaths = [];
    this.turnOpaqueWrite = false;
    this.turnOpaqueText = "";
    this.turnRanCodeVerification = false;
    this.turnRanDocumentCheck = false;
    this.turnScope = emptyTurnScope();
    this.documentNudgeIssued = false;
    /**
     * WS1 第 3 条：文档意图的会话级粘性。
     * 「继续第 4 章」「改一下这段」本身判不出来，但上一轮是文档交付物 ⇒ 继承。
     */
    this.turnDocumentIntent = looksLikeDocumentTask(userMessage, this.sessionDeliverable);
    if (this.turnDocumentIntent) {
      this.sessionDeliverable = "document";
    } else if (looksLikeCodeTask(userMessage)) {
      this.sessionDeliverable = "code";
    }
    this.lastAssistantText = "";
    this.turnEditsAfterVerification = false; // 第 140 波：时序判据 ✓
    this.verificationNudgeIssued = false;
    /**
     * C06 边界②：**「放行但标未验」是本回合的结果**（不是会话状态）——
     * 每轮重置，避免上一轮的未验标记永久挂在后面每个回合上。
     * `documentSyncBlockedKeys` / `documentSyncBlocks` **不**在这里重置（它们是会话级的闸门额度）。
     */
    this.documentSyncUnverified = null;
    this.planRevision = 0;
    this.truncatedContinuations = 0;
    this.iterationProducedArtifact = false;
    this.iterationGainedInformation = false;
    /**
     * **本回合的注入状态**（第 109/121 波）—— 与上面这些"按轮重置"的字段放在一起 ✓。
     *
     * ⚠️ 它们原来放在 `run()` 的最顶部 ✗，结果把 `this.truncatedContinuations = 0`
     * 这类**按源码文本前若干字符断言**的判据（TRUNC-4 / GUARD-15 / DELE-043）挤出了窗口 ✗
     * ⇒ 三条判据变红 ✗。挪到这里既修好了那个问题 ✓，语义上也更对（就是回合初始化 ✓）。
     */
    this.lastUserMessage = userMessage;
    this.lastCwd = cwd;
    this.familyReminderSentInTurn = false;
    this.symbolSiblingsSentFor.clear();
    /**
     * **第 116–118 波排查痕迹**（`codem-debug=agent-loop` 时可见 ✓）：它曾经是排查主力 ✓ ——
     * 在"机制在装机版里到不了模型"的追查中，正是靠"这一行有没有出现"才证明 `run()` 真的在跑 ✓
     * （当时我先起应用再挂 CDP 监听 ✗，而驱动会先把应用杀掉重起 ✗ ⇒ 录到的是**死掉的旧实例** ✗，
     *  于是我一度错误地判定"这条路径不跑" ✗）。
     */
    debugLog("agent-loop", "[run] entered | session=", sessionId, "| cwd=", cwd || "(空)", "| msgLen=", userMessage?.length ?? 0);

    // Model-aware context window: resolve the current model's real window
    // from the provider and sync it into TokenTracker. Without this the
    // tracker keeps its 128k default, so 1M-window models (MiMo/DeepSeek/
    // Gemini) hit the 0.8 compaction threshold after only a few turns.
    await this.resolveModelContextWindow(sessionId);

    // R3-3.4: Crash repair — fix incomplete tool calls from previous session
    try {
      const { repairCrashedSession } = await import("./compaction-control");
      const repairResult = await repairCrashedSession(sessionId);
      if (repairResult.repairedCount > 0) {
        console.log(`[AgenticLoop.run] Crash repair: fixed ${repairResult.repairedCount} incomplete tool calls`);
      }
    } catch (crashErr) {
      console.warn("[AgenticLoop.run] Crash repair failed (non-critical):", crashErr);
    }

    // R3-3.6: Runtime invariants — check "visible = recorded" in debug mode
    if (process.env.NODE_ENV === "development" || process.env.DEBUG_INVARIANTS === "1") {
      try {
        const { checkVisibleRecordedInvariant } = await import("./runtime-invariants");
        const result = await checkVisibleRecordedInvariant(sessionId);
        if (!result.passed) {
          console.warn(`[AgenticLoop.run] Invariant violations detected:`, result.violations);
        }
      } catch (invErr) {
        // Non-critical — invariants are debugging tool
      }
    }

    /**
     * 上一轮遗留的引导消息（mid-turn steering）：**不许静默丢弃**。
     *
     * ## 缺陷形态（修复前）
     *
     * 这里原来是 `this.guidanceQueue.expire(sessionId)` —— 一句**静默删除**，
     * 而且它是 `run()` 的**第一件事**。窗口是真实的：
     * `sendGuidance()`（本文件 `:4094`）只检查 `currentSessionId`，而该字段
     * 在 `run()` 开头被赋值后**从不复位**（`grep currentSessionId` 只有
     * `:880` 一处赋值）。于是「循环已经决定停下、下一次 `run()` 还没开始」的间隙里，
     * 用户手打的纠偏会**入队成功**（`enqueue` 返回条目、UI 气泡出现、`guidance-received`
     * 一类反馈照走），紧接着下一次 `run()` 把它删掉：模型没见过、用户也没有任何信号。
     * `guidance-queue.ts` 的 `expire` 文档当时还写着「Called when the agentic loop
     * finishes」—— 与唯一的调用点（回合**开始**）不符。
     *
     * ## 本轮的处置（三选一里选了哪条、为什么）
     *
     * 备选：① 把 `expire()` 挪到「回合终态」；② 把残留变成**真实且落库的 user 消息**；
     * ③ 至少发一条可见通知。选 ②，理由：
     * - ① 在本文件里**没有单点终态**：`run()` 有 10+ 个 `return`（abort / 截断 /
     *   重复守卫 / 成本上限 / …），把清理塞进每一条分支就等于「漏一条就泄漏一次」，
     *   而 `run()` 是生成器、没有包住整个循环的 `try/finally` 可挂 ——
     *   要造出单点终态得先把 900 行循环拆成内部生成器，改动面远大于收益；
     * - ② 同时满足「不可能丢」与「可见」：消息**真的会到模型手里**
     *   （落库后本轮 `buildMessages`（`:1293`）立刻读到），而且**留在会话历史里**
     *   用户能看见 —— 与 DSH 的 inbox「持久投影」同取向
     *   （`.deepseek-harness-ref/packages/core/agent-loop/src/inbox.ts` 的丢弃会发
     *   `agent/inbox/discarded` 事件，这里走得更远：不丢，落库）；
     * - ③ 只是告知，用户的话仍然没了 —— 不作为唯一手段，但这里**仍然复用**
     *   `guidance_received` 让 UI 把那条状态栏气泡收掉（否则气泡会永久残留），
     *   于是「可见」也一并具备。
     *
     * ## 为什么落库用 GUIDANCE_MESSAGE_TEMPLATE
     *
     * 与「本轮被正常消费」的引导消息**同一个形态**：模型据此知道这是运行期纠偏指令，
     * 而不是一条要正式回应的普通聊天消息。区别只有时机 —— 它晚了一轮。
     */
    const leftoverGuidance = this.guidanceQueue.drain(sessionId);
    for (const item of leftoverGuidance) {
      try {
        this.getMessageStorage().createMessage({
          id: `guidance-carryover-${item.id}`,
          role: "user",
          // 界面看到原文；模板只给模型看（见 messagesToLLMMessages）
          content:
            (item.attachments && item.attachments.length > 0 ? formatAttachmentsInline(item.attachments) + "\n\n" : "") +
            item.message,
          timestamp: item.timestamp,
          status: "done",
          ...(item.attachments && item.attachments.length > 0 ? { attachments: item.attachments } : {}),
          metadata: {
            midTurnGuidance: true,
            guidanceRaw: item.message,
            guidanceModelContent: GUIDANCE_MESSAGE_TEMPLATE(item.message),
          },
        }, sessionId);
        // 落库改变了历史 ⇒ 让消息缓存重建（否则本轮可能用旧投影，看不到这条）
        this.msgCache = null;
        console.log(
          `[AgenticLoop] Carried over unconsumed guidance ${item.id} into the session as a persisted user message`,
        );
      } catch (e) {
        // 落库失败也**不许把它吞掉**：内容直接说给用户听（模型这一轮看不到，
        // 但用户至少知道要重发），与「静默删除」是两种完全不同的结果。
        console.warn(`[AgenticLoop] Failed to persist carried-over guidance ${item.id}:`, e);
        yield {
          type: "text_delta",
          text: `\n\n⚠️ 你上一轮结束后发送的引导消息没能写入会话历史（「${item.message}」），本轮模型看不到它，请重新发送。\n`,
        };
      }
      // 复用既有事件：UI 据此移除那条状态栏气泡 + 提示「已注入」——
      // 它现在确实是**已注入**（作为落库的 user 消息进入本轮请求）。
      yield { type: "guidance_received", message: item.message, guidanceId: item.id };
    }
    // 每次新对话重置快照状态，确保每次对话独立创建快照
    this.resetSnapshot();
    // Reset tool deduplication state — new user message = new task, previous
    // read/write caches are no longer relevant
    this.readCache.clear();
    this.writeCache.clear();
    this.observationCache.clear();
    this.waitedSubagents.clear();
    this.spawnedSubagents.clear(); // no-op: 旧模式遗留
    console.log(`[AgenticLoop.run] sessionId: ${sessionId}, userMessage: ${userMessage.substring(0, 80)}...`);

    // P0-2: Initialize tool pipeline with 5-layer middlewares
    /**
     * 第 87 波（接线修复）：这个开关此前**恒为 `false`** —— 而设置面板里早就有
     * 一个"🔒 沙箱模式（限制写入范围到工作目录）"的勾选框（写 `codem-sandbox-enabled`）：
     * 用户打开它、界面显示已开启，`SandboxGuard` 却从来没被启用过（模型照样写工作区外的文件）。
     * 现在按该设置项真实生效（默认仍是关闭，与面板默认一致）。
     */
    const sandboxEnabledNow = isSandboxAclEnabled();
    if (!(globalThis as any).__codemSandboxNoticeLogged) {
      (globalThis as any).__codemSandboxNoticeLogged = true;
      console.info(
        sandboxEnabledNow
          ? '[Sandbox] 沙箱模式已启用（codem-sandbox-enabled=true）：工作区外的写入/读取会被 SandboxGuard 拦下。'
          : '[Sandbox] 沙箱模式未启用（设置 → 安全 → 🔒 沙箱模式 可开启）：工作区外写入不会被拦截；' +
            '仍然生效的是工具级受保护路径（.git/.env/node_modules）与权限层。',
      );
    }
    await initDefaultPipeline(this.pipelineHost());

    // P2-14: Record telemetry — turn start
    const telemetry = this.getTelemetry();
    const turnStartTime = Date.now();
    this.state.turnStartTime = turnStartTime;
    telemetry.record(sessionId, "turn_start", {
      userMessageLength: userMessage.length,
      collaborationMode: this.config.collaborationMode || "default",
    });
    // P1: Record trajectory — turn start (对标 DSH ui-trajectory)
    this.recordTrajectory(sessionId, "user_input", { content: userMessage.substring(0, 500) });

    // User message is saved by App.tsx (main session) or already in DB (sub-agent)
    // Don't save here to avoid duplicates

    // Local assistant message ID for tracking
    let assistantMsgId = `msg-${Date.now() + 1}`;

    // Pre-plan: 任务语义计划（对标 dsh 客户端 todo 语义步骤列表）。
    // 1) 纯文本问答（闲聊/非执行型任务）→ 保持启发式 1 步，不额外调 LLM；
    // 2) 执行型任务（修复/排查/实现/重构…，或启发式估步 ≥2）→ 总是让 LLM
    //    生成面向具体任务的语义步骤（分析原因 → 定位/诊断 → 修复 → 验证），
    //    30s 超时，失败回退启发式估算 —— 避免出现"1、回答问题；2、执行命令"
    //    这种与用户任务无关的通用步骤。
    const est = this.estimateSteps(userMessage);
    this.activePlan = { plan: est.plan, total: est.total, fromLlm: false };
    this.planDirty = false;
    const executable = looksLikeExecutableTask(userMessage) || (est.total ?? 0) >= 2;
    if (executable) {
      try {
        // PLAN_TIMEOUT_MS: 规划调用是轻量非流式请求，30s 内应返回。
        // provider 层已有 120s 总超时；这里更快回退到启发式估算，
        // 避免主循环在规划阶段空等（对标 DSH request deadline 语义）。
        const PLAN_TIMEOUT_MS = 30_000;
        const llmPlan = await Promise.race([
          this.planSteps(userMessage),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), PLAN_TIMEOUT_MS)),
        ]);
        if (llmPlan && llmPlan.length > 0) {
          this.activePlan = { plan: llmPlan, total: llmPlan.length, fromLlm: true };
          console.log(`[AgenticLoop] LLM plan (${llmPlan.length} steps):`, llmPlan.map(s => s.title));
        }
      } catch (planErr) {
        console.warn("[AgenticLoop] LLM plan failed, using heuristic:", planErr);
      }
    }
    debugLog("agent-loop", `Plan ${this.activePlan.total ?? 0} steps:`, this.activePlan.plan?.map(s => s.title));

      // Main loop — DSH-aligned: no built-in turn budget, no token cap.
      // The loop runs until the model produces no tool calls (natural completion).
      // DSH's agent loop has NO token budget cap and NO iteration cap on the main
      // loop — it only stops on natural completion or user abort. We align with this.
      // Safety valves (checked at the top of each iteration):
      //   1. maxIterations (if > 0): hard cap, ONLY used by sub-agents to prevent recursive runaway
      //   2. consecutiveNoProgress: stop if model is stuck in a loop with no progress
      while (true) {
        /**
         * 本轮要注入到 system 消息尾部的「活跃目标」摘要。
         *
         * 为什么在这里声明：目标摘要要在迭代体**前段**算出来（见下面 P2-12 那段），
         * 而注入点在迭代体**后段**（`apiMessages` 构建完、与 time-context 同处）。
         * 两处之间没有别的共享变量可用，所以用迭代作用域的 `let` 串起来。
         * 为空表示本轮没有活跃目标（或 goal 模块不可用）——两者都静默跳过。
         */
        let goalSummaryForPrompt = "";
        /**
         * ⚠️ **第 309 波在这里试过"回合心跳"，已撤回** ✗ —— 理由见 §13.210。
         *
         * 心跳位置是对的 ✓（这是"被掐停的轮次"里唯一必然执行到的报点 ✓），
         * 但它**每轮写一条 `loop_stopped` 事件** ✗ ⇒
         * 上下文摘要里那句 `[Context: …, M total events]` 的 **M 变了** ✗
         * ⇒ **第二轮不再以第一轮为前缀** ⇒ 当场把
         * `dsh-d5-prefix-cache-stability` 打红 ✗（**与 `turn_end` 那次同一个机制** ✓）。
         *
         * ⇒ **`totalEvents` 没把"诊断类事件"排除掉之前，任何新事件都会破坏前缀缓存** ✗
         * —— 这是一个**结构性约束** ✓，要先解它（§13.210 ✓），再谈加事件 ✓。
         */
        /**
         * ★ 第 309 波：**回合心跳** ✓ —— 必须在**循环体开头** ✓（见 `noteHeartbeat` 的说明 ✓）。
         *
         * ⚠️ 位置不是随便挑的 ✓：这是"被掐停的轮次"里**唯一必然执行到**的报点 ✓ ——
         * 写"循环之后"或"某个出口上"的东西，对那些轮次**一律到不了** ✗
         * （我为这件事白改过两趟通道 ✓）。
         */
        this.noteHeartbeat(sessionId);
        // Safety valve 1: hard iteration cap (sub-agent runaway prevention only)
        if (this.state.maxIterations > 0 && this.state.iteration >= this.state.maxIterations) {
          break;
        }
        // Safety valve 2: consecutive no-progress detection
        // This is the sole runaway protection for the main loop, matching DSH's
        // design of no token budget cap and no iteration cap on the main loop.
        if (this.state.consecutiveNoProgress >= MAX_CONSECUTIVE_NO_PROGRESS) {
          console.warn(`[AgenticLoop] Runaway detected: ${MAX_CONSECUTIVE_NO_PROGRESS} consecutive iterations with no progress`);
          yield { type: "text_delta", text: `\n\n⚠️ **检测到循环停滞**（连续 ${MAX_CONSECUTIVE_NO_PROGRESS} 次迭代无进展），任务已停止以防止死循环。请检查模型是否陷入重复操作。` };
          break;
        }
        this.state.iteration++;
        this.state.toolCallsInIteration = 0;
        this.state.compactedThisIteration = false;
        this.guardSuppressedThisIteration = 0;
        this.iterationRanTests = false;
        this.iterationProducedArtifact = false;
        this.iterationGainedInformation = false;
        // 第 69 波（修我自己上一波的 bug）：结束原因必须**每轮重置**。
        // 否则某轮失败（没有任何 finish_reason）时会沿用上一轮的 "length"，
        // 触发一次毫无意义的"续写" —— 事故现场就是这样把超限的上下文又撑大了 257/514 tokens。
        this.state.lastFinishReason = "stop";
        this.state.lastIterationTextChars = 0;
        /* 本轮的 LLM 失败标志必须每轮清空：否则第 N 轮的失败会泄漏到第 N+1 轮（误报 error） */
        this.state.lastIterationError = null;
        /**
         * **第 270 波：收尾提醒必须每轮清空** ✓ —— 语义是"**本轮**催过什么"✓。
         *
         * ⚠️ 位置有讲究 ✓：这一段**必须放在其它"每轮重置"之后** ✗→✓ ——
         * `context-overflow-handling.test.ts::OFLOW-6` 用"在 `lastFinishReason` 重置点**附近 400 字**"
         * 来钉"每轮状态重置发生在迭代开头"✓（那是第 69 波真机事故换来的判据 ✓）。
         * 第一版把这段（带一大段注释 ✗）插在 `guardSuppressedThisIteration` **之前**
         * ⇒ 把 `guardSuppressedThisIteration = 0` 挤出了那个窗口 ✗ ⇒ `OFLOW-6` 当场变红 ✓。
         * 判据的窗口是 400 字，所以**新增的注释也要算进去** ✓ —— 放在后面既满足本波
         * 的语义 ✓、也不挤掉别人判据要看的字 ✓。
         *
         * 为什么不能沿用"进入收尾段时才清"（原来那儿就是声明点 ✗）：
         * 本轮有 10 处出口发生在**到达收尾段之前** ✓（关键服务不可用 / 成本上限 /
         * 上下文溢出 / 重复调用守卫 / 写被拒 / 被中止 …）✗ ⇒ 若在收尾段入口才清 ✗，
         * 那些出口会带上**上一轮**的提醒 ✗ ⇒ 跑批记录里多一条**假证据** ✓
         * （而这条证据正是判"守卫到底有没有拦住"的唯一数据来源 ✓，假证据比没有更糟 ✗）。
         */
        this.completionNudges = [];
        this.completionNudgeReasons = [];

        // P0-7.1 / 6.5建议2: 每轮迭代检查关键服务可用性
        if (!this.checkCriticalServices()) {
          this.noteExit("critical_service_unavailable", sessionId);
          const result = this.finishWithNudges({
            type: "stop",
            reason: "critical_service_unavailable",
            usage: this.state.totalUsage,
          });
          yield { type: "text_delta", text: "\n\n⚠️ **关键服务不可用**，已停止执行。请在插件管理中检查 LLM/工具/消息存储服务是否正常加载。" };
          yield { type: "end", result };
          return result;
        }

        // P1-6.5建议3: 第一轮迭代时输出版本降级警告
        if (this.state.iteration === 1) {
          const warning = this.getDegradationWarning();
          if (warning) {
            yield { type: "text_delta", text: `\n${warning}\n` };
          }
        }

        // B3: Tick session skills — decrement TTL and unload expired skills
        try {
          const { tickSessionSkills } = await import("./tools/load-skill");
          await tickSessionSkills(sessionId, this.tools);
        } catch (err) {
          console.warn("[AgenticLoop] Failed to tick session skills:", err);
        }

        // P2-12: Goal continuation — check for blocked/in_progress goals
        //
        // 第 118 轮修正：这段原来**只 `console.log`、从不注入**。
        // 注释写着 "Inject goal status into the system prompt for LLM awareness"，
        // 而 `goalSummary` 算完就丢进了日志 —— 模型从头到尾没看到过目标。
        // 于是 `create_goal` 的 guidance 承诺「enable automatic continuation」是空话：
        // 目标建了、`update_goal` 也改了状态，但循环里没有任何一处会把它回灌给模型。
        //
        // 现在真正注入：在这里只**计算**，注入点是本迭代末尾那条**尾部 user 消息**
        // （与 time-context / surface notice 同一条路径）——
        // 尾部的构建在 time-context 旁边，那里已经确认 `apiMessages` 构建完毕。
        // （`apiMessages[0]` 在真实会话里**不是** system 消息，所以绝不能用
        //  `apiMessages[0].content += …` 这条路径；见 `extraSystemPrompt` 的说明。）
        if (this.state.iteration > 1) {
          try {
            const { listGoals } = await import("../goal/goal");
            const activeGoals = [
              ...listGoals(sessionId, "in_progress"),
              ...listGoals(sessionId, "blocked"),
            ];
            if (activeGoals.length > 0) {
              goalSummaryForPrompt = activeGoals
                .map((g: any) => {
                  const criteria = g.successCriteria
                    ? ` (success criteria: ${g.successCriteria})`
                    : "";
                  const note = g.blockedReason ? ` — blocked: ${g.blockedReason}` : "";
                  return `- [${g.status}] ${g.title}${criteria}${note}`;
                })
                .join("\n");
            }
          } catch (err) {
            // Goal system not available — non-critical
          }
        }

        // E8: Cost-aware degradation — degrade to cheaper model before hard stop
      if (this.config.costTracker) {
        const tracker = this.config.costTracker;
        const limits = typeof (tracker as any).getLimits === "function"
          ? (tracker as any).getLimits()
          : (tracker as any).config?.limits;
        const warningThreshold = this.config.costWarningThreshold ?? 0.8;
        const budgetModel = this.config.model || this.provider.id;
        const budgetProvider = (this.provider as any).id || "";
        const violation = typeof (tracker as any).getBudgetExceeded === "function"
          ? (tracker as any).getBudgetExceeded(sessionId, budgetModel, budgetProvider)
          : null;

        /**
         * 所有预算维度共用同一个硬停出口：会话 / 每日 / 总额 / 单模型每日 / 供应商每日。
         * 旧实现只把 perSession（以及错误地把 total 当会话上限）放在这里，结果
         * perDay / 单模型 / 供应商预算只在 CostTracker 里打日志、永远不会停。
         */
        if (violation) {
          this.noteExit("cost_limit", sessionId);
          const result = this.finishWithNudges({
            type: "stop",
            reason: `Cost limit exceeded (${violation.scope}): ${violation.label} $${violation.spent.toFixed(4)} >= $${violation.limit.toFixed(2)}`,
            usage: this.state.totalUsage,
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          telemetry.record(sessionId, "turn_end", { duration_ms: Date.now() - turnStartTime, reason: "cost_limit", totalTokens: this.state.totalUsage?.totalTokens || 0 });
          yield { type: "end", result };
          return result;
        }

        // Soft degradation: switch to cheaper model (compaction slot) when warning threshold reached
        const sessionLimit = limits?.perSession;
        if (sessionLimit) {
          // Use the current session's cost. Do not use the daily aggregate:
          // it spans all sessions and makes a new session inherit unrelated spend.
          const session = tracker.getSessionCost(sessionId);
          const sessionCost = session?.totalCost ?? 0;
          const ratio = sessionCost / sessionLimit;
          if (ratio >= warningThreshold && !this.state.costDegraded && this.config.resolveProvider) {
            const degraded = this.config.resolveProvider("compaction");
            if (degraded && degraded.model !== this.config.model) {
              console.log(`[E8] Cost degradation: $${sessionCost.toFixed(4)}/$${sessionLimit.toFixed(2)} (${(ratio * 100).toFixed(0)}%), switching from ${this.config.model} to ${degraded.model}`);
              this.config.model = degraded.model;
              this.provider = degraded.provider;
              if (degraded.temperature !== undefined) {
                this.config.temperature = degraded.temperature;
              }
              this.state.costDegraded = true;
              yield {
                type: "text_delta",
                text: `\n\n⚠️ **成本降级**：当前会话费用已达上限的 ${(ratio * 100).toFixed(0)}%，已自动切换到更经济的模型 (${degraded.model}) 以控制成本。\n`,
              };
            }
          }
        }
      }

// 宏观步骤对齐：total 固定为计划宏步骤数。
// We do NOT grow total per iteration — intermediate tool calls (read,
// glob, grep, etc.) must not inflate the plan. Extra steps are appended
// later only when a genuinely new execution phase starts (see
// tool_start handling below).

      yield { type: "start", iteration: this.state.iteration };
      // 宏观步骤：从 1 开始；只读侦查工具不推进
      // NOT advance it. Execution tools (write/edit/bash/test) advance it
      // on first occurrence in an iteration (see tool_start handling).
      if (this.state.iteration === 1) {
        this.macroStep = 1;
        this.lastExecToolInIteration = null;
        this.appendedStepTitles.clear();
      }
      this.lastExecToolInIteration = null;
      yield { type: "step_progress", step: this.macroStep, total: this.activePlan.total, title: this.currentStepTitle(), steps: this.activePlan.plan };

      // Clear stale guidanceInterrupt flag — if we're at a new iteration with a
      // fresh AbortController, any previous guidance interrupt has been handled
      this.guidanceInterrupt = false;

      if (this.abortController.signal.aborted) {
        this.noteExit("aborted_early", sessionId);
        return { type: "aborted" };
      }

      const apiMessages = await this.buildMessages(sessionId);
      /** 第 182 波：记下重建返回的时刻 ✓ ⇒ 把 ctx= 切成 tail(内部) 与 prep(之后) ✓。 */
      this.lastBuildReturnAt = Date.now();
      /**
       * 提示缓存断点 2 的锚点：**稳定前缀的最后一条消息**（`prompt-cache.ts`）。
       *
       * 为什么由这里算、而不是让协议层猜「倒数第 2 条」：只有请求侧知道易变尾部
       * （时间上下文 / 计划上下文 / 目标摘要 / 表面状态）从哪一条开始 ——
       * 它们都在 `apiMessages` **之后**才拼上来；而工作集索引消息
       * （`ctx-workingset-index`，见 `attachWorkingSetIndex`）虽然已经在
       * `apiMessages` 里，但它本身每轮都变，也必须排除。
       * `stablePrefixLastMessageId` 就是这两条规则的唯一实现。
       *
       * ⚠️ 压缩 / 引导会重建消息（`buildMessages`）⇒ 下面三处重建后都要**重算**；
       * 不重算的话锚点可能指向一条已经不在请求里的消息（协议层只好退化）。
       */
      let promptCacheAnchorId = stablePrefixLastMessageId(apiMessages);
      // P2/P4: Filter tool definitions based on runtime context.
      // - Plan mode: write/edit/multi_edit/tts/image_gen tools are hidden (enforced at registration layer)
      // - read_attachment: only available when conversation has document attachments
      //   (matches Wegent's ChatContext._build_extra_tools has_attachments pattern)
      // P0-2: Use core definitions (non-deferred) + deferred hints to save tokens.
      // Deferred tools (like lsp) are loaded on-demand via tool_search.
      /**
       * ★ Bug 1（真机：`tool_search` 之后仍不可调用）：
       * 激活表按 sessionId 记忆，构造请求时把**已激活工具的真实定义**追加进来。
       *
       * 约束：只改请求侧的 `toolDefs`，**不改** `ToolDef.shouldDefer` —— 常驻 schema
       * 预算（`getCoreDefinitions()` 的结果）保持原样，激活只发生在这一轮请求上。
       * 生命周期/去重/上限见 `deferred-activation.ts`。
       */
      const activatedNames = getActivatedDeferredTools(sessionId);
      const activatedDefs: ToolDefinition[] = [];
      for (const name of activatedNames) {
        const activatedDef = this.tools.getDeferredDefinition(name);
        if (activatedDef !== undefined) activatedDefs.push(activatedDef);
      }
      const activatedNameSet = new Set(activatedDefs.map((def) => def.name));
      const allToolDefs = filterToolDefsForSession(sessionId, [
        ...this.tools.getCoreDefinitions(),
        ...activatedDefs,
      ]);
      // 已激活的工具不再出现在 Deferred 提示里：否则提示还在说「没加载，先 tool_search」，
      // 与同一轮请求里已经带上完整定义的事实自相矛盾。
      const deferredHints = this.tools
        .getDeferredDefinitions()
        .filter((hint) => !activatedNameSet.has(hint.name));
      const writeToolNames = new Set(["write", "edit", "multi_edit", "tts", "image_gen"]);

      // P4: Check if any message in this session has a document attachment.
      // read_attachment is useless without attachments — hiding it prevents the
      // LLM from hallucinating file content or calling it on plain text chats.
      const hasDocumentAttachment = await this.checkHasDocumentAttachment(sessionId);
      const conditionalToolNames = new Set<string>();
      if (!hasDocumentAttachment) conditionalToolNames.add("read_attachment");

      const toolDefs = allToolDefs.filter(t => {
        // Filter by agent's toolAllowlist — ensures agents only see tools they're allowed to use
        if (!this.isToolAllowed(t.name)) return false;
        if (this.config.collaborationMode === "plan" && writeToolNames.has(t.name)) return false;
        if (conditionalToolNames.has(t.name)) return false;
        return true;
      });
      /**
       * ★ CMP-P-1：把**本轮实际发送集合**交给压力估算。
       *
       * 写在这里的理由：`toolDefs` 是"core 定义 + 本会话/当前模式/附件过滤"之后真正进请求的那一份
       * （`executeIteration` 的 `tools: toolDefs` 用的就是它），deferred 工具走的是系统提示词里的
       * 提示文本、不是工具定义 —— 它们的开销由下面的 `pressureSystemPrompt`（含 `extraSystemPrompt`）
       * 计入，不会漏。旧实现读 `(this as any).currentToolDefs` 而全仓无赋值 ⇒ 首轮压力永远漏工具。
       */
      this.currentToolDefs = toolDefs;

      /**
       * 本轮要追加给模型的内容，两种落点 —— 判据是「内容会不会随时间变化」：
       *
       * - `extraSystemPrompt`：**窗口内稳定**内容（按压缩窗口冻结的 deferred 工具目录）。
       *   技能指令已移到尾部易变消息，避免加载技能打断前缀。进
       *   `executeIteration` 里真正构造出来的 system 消息尾部；每轮都一样 ⇒ 前缀缓存不受影响。
       * - `trailingTurnContext`：**易变**内容（时间戳 / 技能目录 / 活跃目标 / 表面状态）。
       *   作为**独立的尾部 user 消息**追加（与 DSH `context/time-context` 同形），
       *   稳定前缀（system + 历史）逐字节不变。
       *
       * ⚠️ 这两种落点取代的是原来那五处 `apiMessages[0].content += …`：
       * `apiMessages[0]` 在真实会话里**不是** system 消息（system 由 `executeIteration`
       * 单独构造，`messagesToLLMMessages` 明确丢掉 system 行），
       * 所以 `if (apiMessages[0].role === "system")` **恒为假** —— 这些注入曾经全是死代码，
       * 内容从来没到过模型（`goal-injection.test.ts` 曾经用源码文本把这种空转钉成"绿"）。
       */
      let extraSystemPrompt = "";
      let trailingTurnContext = "";

      /**
       * 第 94 波：**把"工作区里有哪些测试文件"当成事实摆一次**（每个会话一次）。
       *
       * 为什么加：234 对 DSH 唯一"对手稳定过、我们稳定不过"的格子是 `repo-02`，
       * 失败形状两版一致 —— 判据在 `dsh-d9-multi-edit-partial-failure.test.ts`，
       * 而 agent **读 1/3、跑 2/3**（既没读也没跑那条判据）。
       * `[RED TEST]` 指针的触发条件是"测试跑出红" ⇒ 没跑就没红 ⇒ 对这类**原理上无效** ✗。
       *
       * 与已被撤下的覆盖率唠叨（`c7feb4a`，在通过运行上 8/8 误报）的区别：
       * 这里**只呈递事实**（有哪些测试文件、共几个），不含任何"你应该跑更多"的判断 ✓
       * ⇒ 通过与不通过的运行看到的东西**完全一样**，不会造成选择性偏见 ✓。
       *
       * 走尾部消息而不是 system 前缀：与 time-context / goals / plan-context 同一形态，
       * 保持稳定前缀逐字节不变（`dsh-d5-prefix-cache-stability.test.ts` 守这条）。
       */
      /**
       * 第 97–98 波：**替它把"拿任务里的词搜仓库"这一步做了**（每个会话一次）。
       *
       * 为什么换掉第一版（列全部测试文件）：直接读对照臂（DSH）在 `repo-02` 上通过的那次会话，
       * 它的路径是 `grep "写入确认"` / `grep "classifyToolResult|applyToolResultStatus|isError"`
       * → **从命中的文件名里看出 `dsh-dN-*` 这个族** → 直接读 `dsh-d9-multi-edit-partial-failure.test.ts` ✓。
       * 而"平铺文件清单"在真实工作区里无效（496–4000+ 个测试文件，字母序前 40 全是 `aa-*` ✗；
       * 任务描述是中文、判据名是英文，词面排序也排不出来 ✗）。
       *
       * 现在两段都只陈述事实：① 用消息里的词在**测试文件**里搜，列出命中最多的（泛词按文档频率剔除）；
       * ② 给出测试文件的**命名分族**（赢家正是靠这个看出规律的 ✓）。
       */
      if (!this.testFileNoticeSent.has(sessionId)) {
        this.testFileNoticeSent.add(sessionId); // 先标记再做事：失败也不重试，避免每轮扫盘
        try {
          const { buildTaskSearchNotice } = await import("./task-keyword-search");
          const notice = await buildTaskSearchNotice(cwd, userMessage);
          /**
           * **第 116–118 波：把"成功还是 null"记下来**（排查痕迹，保留 ✓）。
           *
           * 排查期它用过 `console.info`（因为 `debugLog` 的开关是**模块加载时读一次**并缓存 ✗，
           * 而当时我连"这一行到底有没有执行"都不知道 ✗）。现在机制已被证明真的到模型 ✓
           * （装机版日志：`task-keyword search: 5743 chars | cwd=… | msgLen=165` ✓，
           * 与 Node 复算逐字对上 ✓），所以降级回 `debugLog` ✓ ——
           * 排查能力保留（`codem-debug=agent-loop` 可见 ✓），日常不再刷控制台 ✓。
           */
          debugLog(
            "agent-loop",
            "task-keyword search:",
            notice ? `${notice.length} chars` : "null",
            "| cwd=",
            cwd || "(空)",
            "| msgLen=",
            userMessage?.length ?? 0,
          );
          if (notice) {
            trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + notice;
          }
        } catch (noticeErr) {
          // 非关键路径：搜索失败不该影响会话
          console.warn("[AgenticLoop] task-keyword search failed:", noticeErr);
        }
      }

      // P0-2: Inject deferred tool hints into system prompt so the LLM knows
      // these tools exist and can call tool_search to load them.
      /**
       * Prefix Freeze（压缩窗口内冻结 deferred 工具目录）：
       * - 窗口第一拍把目录文本冻住；之后同一窗口的工具激活/移除不改 system；
       * - 窗口中途新出现的目录项走尾部通知（见下面的 `added`）。
       *
       * 注意：真正被 `tool_search` 激活的 schema 仍会进 tools 列表（provider 调用契约），
       * 本目录冻结只负责 system 前缀的字节目录。
       */
      const prefixWindowKey = contextWindowKeyOf(apiMessages as any[]);
      const catalogPlan = planDeferredCatalogFreeze(
        this.deferredCatalogSnapshots.get(sessionId),
        prefixWindowKey,
        deferredHints.map((t) => ({ name: t.name, searchHint: t.searchHint ?? "" })),
      );
      this.deferredCatalogSnapshots.set(sessionId, catalogPlan.snapshot);
      if (catalogPlan.snapshot.prompt) {
        extraSystemPrompt += catalogPlan.snapshot.prompt;
      }
      if (catalogPlan.added.length > 0) {
        const notice = renderDeferredCatalogNotice(catalogPlan.added);
        if (notice) trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + notice;
      }

      debugLog("agent-loop", `collaborationMode=${this.config.collaborationMode}, hasAttachment=${hasDocumentAttachment}, tools available: ${toolDefs.length}/${allToolDefs.length} (deferred: ${deferredHints.length}, activated: ${activatedDefs.length})`, toolDefs.map(t => t.name));
      if (activatedDefs.length > 0) {
        // 明确日志：真机排查「tool_search 之后到底激活了哪些工具」
        debugLog("agent-loop", "deferred tools activated in this request:", activatedDefs.map((def) => def.name));
      }
      /** 第 184 波：工具定义构建+技能注入 打点 ✓（`prep` 窗口的第一段 ✓）。 */
      debugLog("agent-loop", `prep打点 toolDefs t=${Date.now()}`);

      // B3: Inject pending skill prompts (from load_skill tool)
      const { consumePendingSkillPrompts, getLoadedSkillPrompts, tickSessionSkills } = await import("./tools/load-skill");
      const pendingSkillPrompt = consumePendingSkillPrompts(sessionId);
      if (pendingSkillPrompt) {
        /**
         * 技能指令走尾部易变上下文，不再改 system：加载技能/技能说明变更在窗口中途
         * 发生时，不能把工具目录和系统前缀一起打碎。`pendingSkillPrompt` 是一次性的，
         * 但下一次请求会由下面的 `getLoadedSkillPrompts`（已加载技能会话表）重新注入。
         */
        trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + pendingSkillPrompt;
        console.log("[AgenticLoop] Injected skill prompt:", pendingSkillPrompt.length, "chars");
      }

      // Also inject already-loaded skill prompts (for context recovery after compaction)
      const activeSkillPrompt = getLoadedSkillPrompts(sessionId);
      if (activeSkillPrompt && !pendingSkillPrompt) {
        // 与 pending 时同一落点（尾部上下文）；避免同一轮重复拼接。
        if (!trailingTurnContext.includes("Active Skill Instructions")) {
          trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + activeSkillPrompt;
        }
      }

      // 差距 3: Catalog 每轮刷新 — digest 对比，变更才注入
      //
      // 落点是**尾部消息**（不是 system 前缀）：catalog 由 digest 门控，
      // 同一个会话的第二次请求通常返回空串 —— 若它进 system 前缀，
      // 同一会话两轮之间的 messages[0] 就不再逐字节相同，
      // `dsh-d5-prefix-cache-stability.test.ts` 守的前缀缓存判据当场失效。
      const { buildCatalogMessage } = await import("./tools/load-skill");
      const catalogMessage = await buildCatalogMessage(sessionId);
      if (catalogMessage) {
        trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + catalogMessage;
        debugLog("agent-loop", "Injected skill catalog:", catalogMessage.length, "chars");
      }

      // 差距 2: /skill-name 用户手势 — 检测并自动加载技能
      const { processSkillGestures } = await import("./tools/load-skill");
      const gestureInjection = processSkillGestures(sessionId, userMessage);
      if (gestureInjection) {
        // 注入为用户消息（在消息列表末尾追加）
        apiMessages.push({
          role: "user",
          content: gestureInjection,
        });
        console.log("[AgenticLoop] Processed /skill-name gesture:", gestureInjection.length, "chars");
      }

      // R3-1.3: Time context — 每轮注入时间戳 + 时区 + 经过时间
      //
      // ## 第？波（前缀缓存 / 成本）：从 system 前缀搬到**尾部独立消息**
      //
      // 原实现是 `sysMsg.content += "\n\n" + timeContextMessage`，有两个问题：
      //
      // ① **判据本身是错的**：`apiMessages[0]` 在真实会话里不是 system 消息。
      //    system 消息由 `executeIteration` 单独构造（`messages: [{ role: "system", ... },
      //    ...processedMessages]`），而 `messagesToLLMMessages` 明确**丢掉** system 行
      //    （`message.ts`：「Skip system messages (they're handled separately)」）。
      //    于是这段注入（连同同一形态的 goals / surface notice）**从来没有生效过**。
      // ② 就算生效也是错的：注入文本含**秒级**时间戳，写进前缀 ⇒ 每一轮前缀都变一次
      //    ⇒ provider 的 prompt cache（KV cache）整段失效。DeepSeek 命中缓存的输入价
      //    约为未命中的 1/4 且快得多，所以这是纯粹的成本/延迟损失。
      //
      // 现在的形态与 DSH 的 `context/time-context` 对齐：**追加一条独立的尾部 user 消息**，
      // 并且**节流**（10 分钟，DSH 的默认 `refreshIntervalMs = 600_000`）——
      // 稳定前缀（system + 历史）逐字节不变，易变内容只出现在末尾。
      const { buildTimeContext } = await import("./time-context");
      const timeContextMessage = await buildTimeContext(sessionId, this.state.iteration, 1, {
        refreshIntervalMs: TIME_CONTEXT_REFRESH_INTERVAL_MS,
        /**
         * ★ 第 184 波（G7）：把**这一轮已经读到的**消息列表交给它。
         *
         * 实测（判据 `loop-message-read-dedupe.test.ts` 的诊断读数）：不传的话，
         * 同一轮里 `buildMessages` 与 `findLastVisibleMessageTime` 会**各做一次全量读**
         * （内存镜像 merge + 全量排序 + map）—— 每个迭代都发生的纯重复工作。
         */
        preloadedMessages: this._lastRawMessagesForIteration ?? undefined,
      });
      if (timeContextMessage) {
        trailingTurnContext += timeContextMessage;
      }

      /**
       * P1-3：后台任务完成通知。
       *
       * 为什么必须有这一段：`terminal_send run_in_background` 的 job 完成之后，
       * 原来**唯一的取法是模型自己记得再调 `job_output`**。长命令的完成时机不由模型
       * 决定 ⇒ 它要么瞎猜、要么宣布"还在跑"；压缩把 job id 摘要掉之后就彻底没人读。
       * 现在完成即登记（`background-job-notices`，会话之外的一张表），
       * 在这里按回合播报一次，没被 `job_output` 读掉的下回合还会再出现。
       *
       * 落点必须是尾部（与时间上下文同一条纪律）：这段文本随任务完成而变化，
       * 写进 system 前缀会让 `MEM-PLACE-25` / `dsh-d5-prefix-cache-stability` 直接红。
       */
      const jobNotices = collectBackgroundJobNotices(sessionId, this.currentTurnId);
      if (jobNotices) {
        trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + jobNotices;
      }

      /**
       * 协作路由（场景 → 工具）：只在**用户这条消息**出现明确的团队/委派/并行意图时注入。
       *
       * 为什么放在尾部而不是 system：它随用户措辞变化（同一会话不同回合不同），
       * 进前缀就会击穿缓存；而且这是"这一轮该走哪条路"，本质是易变上下文。
       * 没有命中时一个字都不写 —— 绝大多数任务本来就该在主循环里做完。
       */
      const collaborationHint = buildCollaborationRoutingHint(userMessage);
      if (collaborationHint) {
        trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + collaborationHint;
        // 可观测：路由命中/转换率要靠这一行统计（`codem-debug=agent-loop` 时可见）
        debugLog(
          "agent-loop",
          "collaboration route:",
          detectCollaborationRoutes(userMessage).map((r) => r.route).join(","),
        );
      }

      // P2-12（第 118 轮修正 / 第？波改走尾部消息）：把活跃目标真正注入给模型。
      //
      // 修之前这里只 `console.log`，模型看不到目标 —— 详见上面计算处的注释。
      // 措辞与 zcode 的 `resume_goal_state` / DSH 的目标提醒同取向：
      // **只陈述事实 + 明确「不要因此重复已完成的工作」**，
      // 而不是命令模型「继续做」（模型可能已经做完、只是状态没更新，
      // 硬命令会让它重复劳动）。
      //
      // ⚠️ 这一段**必须**走尾部消息（与时间上下文同一处置）。
      // 原来的形态是 `sysMsg.content += …`，被 `apiMessages[0].role === "system"` 守着，
      // 而真实会话里 `apiMessages[0]` **不是** system 消息 —— 所以那个 if 恒假，
      // 目标**从来没有到过模型**（`goal-injection.test.ts` 曾经用源码文本把这件事钉成"绿"）。
      // 目标文本也不该进 system 前缀：它随目标状态变化，写进去会整段击穿前缀缓存。
      //
      // 尾部消息是**每轮**临时构造的（不落库），而目标摘要在本轮开头每轮重算 ⇒
      // 只要目标还在，模型每一轮都能看到它（不存在"注入一次就丢"的问题）。
      if (goalSummaryForPrompt) {
        const goalSection =
          "# Active Goals\n\n" +
          "This session has goals that are still open:\n\n" +
          goalSummaryForPrompt +
          "\n\nIf the current work has already satisfied a goal's success criteria, " +
          "mark it complete with `update_goal` before finishing. " +
          "Do NOT redo work that is already done just because a goal is listed as in_progress — " +
          "check the actual state first. If a goal is genuinely blocked on something only the " +
          "user can provide, say so plainly instead of working around it.";
        trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + goalSection;
      }

      /**
       * ## 长程目标模式（GOAL-12 / GOAL-17）：**每轮固定注入**契约/计划/当前阶段/验收/证据
       *
       * 与上面那段「历史 goal 记录」是**两套东西**（见 `goal/types.ts` 头部的说明）：
       * 这里注入的是新契约模型的里程碑计划与阶段验收。
       *
       * 三条硬约束：
       * 1. **每轮重新从存储算**（`buildGoalModeContext`）—— 不依赖对话历史，压缩删掉多少
       *    旧消息都不影响目标是否「还在」；这也正是 GOAL-17 的结构性答案；
       * 2. **走尾部易变上下文**（与时间上下文同一通道）—— 不碰 system 前缀，
       *    否则 `dsh-d5-prefix-cache-stability` 会红（目标随阶段推进而变）；
       * 3. 没有活跃目标 ⇒ **一个字都不写**（不把普通对话变成永远带一段固定文本）。
       */
      try {
        const goalModeContext = buildGoalModeContext(sessionId, this.config.goalStore ? { store: this.config.goalStore } : {});
        if (goalModeContext) {
          trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + goalModeContext;
        }
      } catch (e) {
        // 观测/注入设施失败不该把这一轮搞挂；留痕即可
        console.warn("[AgenticLoop] goal mode context injection failed:", e);
      }

      // R3-3.1: Surface notice — 让模型知道当前上下文窗口状态
      //
      // 与时间上下文同一处置（第？波）：这段文本每轮都在变（可见消息数 / 事件总数），
      // 所以它只能出现在**尾部消息**里，绝不写进 system 前缀。
      // 原实现（`sysMsg.content += ...`）因为 ① 的判据错误从来没生效过；现在它真的
      // 会到达模型，但仍不碰前缀 —— 前缀稳定性是这条缺陷的核心判据。
      const { getSurfaceManager } = await import("./surface-manager");
      const surfaceNotice = await getSurfaceManager().buildSurfaceNotice(sessionId);
      if (surfaceNotice) {
        trailingTurnContext += (trailingTurnContext ? "\n" : "") + surfaceNotice;
      }

      /**
       * 文档 ledger（ADR-0008 §11）：本会话用过文档检索时，把「看过哪些文件、
       * 读过哪些 chunk、确认了哪些带 citation 的事实」注入**尾部**。
       *
       * 三条约束（与目标模式上下文同源）：
       * 1. 只进 `trailingTurnContext`，绝不进 system 前缀（否则前缀缓存每轮失效）；
       * 2. ≤2,000 token（渲染函数自己截断）；
       * 3. 没有文档用法 ⇒ 一个字都不写（不把普通对话变成永远带一段固定文本）。
       */
      try {
        const [
          { collectionIdForSession },
          { hasDocumentLedger, renderDocumentLedger, noteDocumentLedgerSegment },
        ] = await Promise.all([
          import("../document/session-collection"),
          import("../document/ledger"),
        ]);
        const docCollection = collectionIdForSession(sessionId);
        /**
         * C06：把**当前段号**告诉账本（只观察、不重置）。
         *
         * 为什么用清单缓存的段号而不是再读一次时间线：`currentSegmentInfo` 每次都要扫
         * 整条时间线，而这段代码在每轮 prep 里跑；`recordContextManifest`（`buildMessages`
         * 末尾）已经把本轮段号算好放进 `manifestSegmentCache`，直接复用即可。
         * 拿不到（首个请求）就不写 —— 账本不猜段号。
         */
        const cachedSegment = this.manifestSegmentCache.get(sessionId)?.segmentSeq;
        if (typeof cachedSegment === "number") {
          noteDocumentLedgerSegment(docCollection, cachedSegment);
        }
        if (hasDocumentLedger(docCollection)) {
          const ledgerText = renderDocumentLedger(docCollection, 2000);
          if (ledgerText) {
            trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + ledgerText;
          }
        }
      } catch (e) {
        // 观测/注入设施失败不该把这一轮搞挂；留痕即可
        console.warn("[AgenticLoop] document ledger injection failed:", e);
      }

      /**
       * Session Brief（用户原话锚点）：只在会话已经发生压缩/换段之后才注入。
       *
       * - 没有 checkpoint 时：原话还在消息历史里，不重复占 token；
       * - 有 checkpoint 时：压缩后的摘要会改写措辞，而用户最初的约束最容易在这时走样。
       * - 落点是**尾部易变消息**（与时间/目标/文档账本同一通道），不碰 system 前缀，
       *   也不进压缩摘要器；它每次从 settings 重算，所以不会被任何一次压缩“压掉”。
       */
      try {
        const hasContextCheckpoint = apiMessages.some((m: any) => {
          try {
            if (readContextEpochOf(m as ContextEpochMessageLike) !== null) return true;
            if (isCompactionMarker(m)) return true;
            /* switch handoff 在协议层被转成普通 user 文本（metadata 不在 messages 里），
               与压缩 marker 一样是“旧原文已离开模型视图”的明确锚点。 */
            return (
              m?.role === "user" &&
              typeof m?.content === "string" &&
              m.content.startsWith("[段切换 handoff]")
            );
          } catch {
            return false;
          }
        });
        if (hasContextCheckpoint) {
          const brief = buildSessionBriefPrompt(sessionId);
          if (brief) {
            trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + brief;
            debugLog("agent-loop", "session brief injected:", brief.length, "chars");
          }
        }
      } catch (e) {
        // 简报是保状态用的辅助信息；读不到时回退到原对话/摘要，不影响本轮
        console.warn("[AgenticLoop] session brief injection failed:", e);
      }

      /**
       * C03：压力按**工作集之前**的那一份算（见 `lastPressureBasis`）——
       * 工作集只截请求，不缩小对话；否则 hard 线（0.9）在构造上不可达，
       * 自动压缩/换段就永远不会触发（C13 的前提被悄悄取消）。
       * 没走工作集时 `lastPressureBasis` 与 `apiMessages` 是同一个数组 ⇒ 行为不变。
       *
       * ★ CMP-P-1：估算前把**本轮真正发出去的系统提示词**记下来 —— 与 `executeIteration`
       * 用的是同一个 `appendVolatileAppendix()`（基础提示词 + 易变附录），
       * 于是"估算的那段文本"与"发出去的那段文本"不可能分叉。
       */
      this.pressureSystemPrompt = appendVolatileAppendix(systemPrompt, extraSystemPrompt);
      this.state.contextPressure = this.estimateContextPressure(this.lastPressureBasis ?? apiMessages);
      /** 第 184 波：**只量不猜** ✓ —— 打时间戳，段差由这些行与 `llm timing` 的 ctx/tail/prep 一起算出 ✓。 */
      debugLog("agent-loop", `prep打点 pressure t=${Date.now()}`);

      let messagesForIteration = apiMessages;
      /**
       * 第 185 波：**压缩块前后各打一点** ✓ —— 上一波已把 1.5s 圈到 `pressure→iterT0` ✓，
       * 这一步判定它是否在 `compactMessages` 里（继续「只量不猜」✓）。
       */
      debugLog("agent-loop", `prep打点 compactionIn t=${Date.now()}`);
      /**
     * ★ 全量审计（用户现场）：**权威隐藏状态没就绪 ⇒ 不触发压力压缩** ——
     * 那一刻可见集里混着已被压缩隐藏的历史（真机：149 条 vs 索引侧 21 条 ⇒ 水位假报 99%），
     * 据此压缩会白烧一次摘要调用、还会写出一个基于错集合的标记。等镜像就绪后的下一轮再压。
     */
    const hiddenStateReady = (() => {
      try {
        return MessageStorage.isHiddenStateAuthoritative(sessionId);
      } catch {
        return false;
      }
    })();
    if (!hiddenStateReady) {
      console.log("[compactMessages] 跳过压力压缩：消息索引镜像还没就绪（可见集可能含已隐藏的历史）");
    }
    /*
     * 2026-11-09：显式 segmentEpochs 的**首拍**不先把 0.7 穿越花在预防性压缩上。
     * 规则说 compact 是因为 turnCompleted:false（完成态此刻客观未知）；
     * 若本回合首拍就完成，压缩会把压力降下去，完成出口再也切不了段。
     */
    const deferCompaction = this.shouldDeferBoundaryCompaction(sessionId, apiMessages.length);
    if (deferCompaction) {
      console.log(
        `[segment-defer] first-iteration pressure ${this.state.contextPressure.toFixed(3)} >= consider ⇒ 推迟预防性压缩（本拍到完成则直接 switch）`,
      );
    }
    if (hiddenStateReady && this.state.contextPressure >= this.config.compactionThreshold && this.config.enableCompaction && !deferCompaction) {
        this.considerPressureSeenThisTurn = true;
        // Prevent infinite compaction loops (max MAX_CONSECUTIVE_COMPACTIONS consecutive compactions)
        if (this.state.consecutiveCompactions >= MAX_CONSECUTIVE_COMPACTIONS) {
          /**
           * ★ C01（诚实性 P0，2026-11）：**窗口满不等于「只能重开对话」**。
           *
           * 被修的形态：连压到上限后这里直接结束本轮，并让用户「开启新对话」——
           * 而 C01 对外的承诺是「一个连续 Thread，不因上下文窗口满而被迫重开」。
           * 只要段式上下文（`segmentEpochs`）开着，换段本来就能把模型视图切开
           * （不新建 Session、不删消息），没有理由先劝用户放弃这一轮。
           *
           * 处理顺序（与正常压缩块同一套收尾语义）：
           * 1. 先 `trySwitchSegment`：成功 ⇒ 清缓存、重建视图、按效果重算连压次数，
           *    `continue` 到下一轮继续（**同一 Session**）；
           * 2. 换段不可用（同轮已切过 / 规则说 compact / 没有可切内容）⇒ 回退
           *    `compactMessages`；真的压动了同样继续；
           * 3. 两者都救不回来（`< 0`：拿不到锁 / 消息太少 / 无可移除）⇒ 才用原提示。
           *
           * ⚠️ **显式关闭**（`segmentEpochs: false`）必须**逐字不变**：不发压缩事件、不尝试换段/压缩，
           * 直接走下面那段原提示。判据 `AUTOCOMPACT-CEILING-*` 用反向对照钉住这一点。
           *
           * 为什么这里可以 `continue` 而不是 `return`：本段在 `run()` 的主循环体里，
           * 结束本轮是「发结束事件 + return」；`continue` 只是回到循环头，
           * 下一轮会重新 `buildMessages`（清过缓存）并重算压力。
           */
          const ceilingCfg = getContextManager().getConfig();
          if (ceilingCfg.segmentEpochs === true) {
            /* 与正常压缩块同一事件形状：UI 的压缩横幅必须成对（start/end） */
            yield { type: "compaction_start" };
            const pressureBeforeRescue = this.state.contextPressure;
            const switchOutcome = await this.trySwitchSegment(sessionId);
            let rescued = -1;
            try {
              rescued = switchOutcome.switched
                ? (switchOutcome.removed ?? 0)
                : await this.compactMessages(sessionId);
              if (rescued >= 0) {
                yield { type: "compaction_end", messagesRemoved: rescued, skipped: false };
                /* 与正常压缩收尾逐项相同：清缓存 / 记忆钩子 / 重建视图 / 按效果计连压 */
                TranscriptCache.clear();
                this.readCache?.clear();
                this.writeCache?.clear();
                this.observationCache.clear();
                this.msgCache = null;
                if (this.config.memoryEnabled && this.config.onCompactionComplete) {
                  try { this.config.onCompactionComplete(); } catch (e) { console.warn('[agentic-loop.ts]', e) }
                }
                messagesForIteration = await this.buildMessages(sessionId);
                this.lastBuildReturnAt = Date.now();
                /* 重建后必须重算提示缓存锚点（见 `promptCacheAnchorId` 计算处的说明） */
                promptCacheAnchorId = stablePrefixLastMessageId(messagesForIteration);
                {
                  /* C03：与上面同一口径（工作集之前的消息），见 `lastPressureBasis` */
                  const pressureAfter = this.estimateContextPressure(this.lastPressureBasis ?? messagesForIteration);
                  this.state.consecutiveCompactions = nextConsecutiveCompactions(
                    this.state.consecutiveCompactions,
                    pressureBeforeRescue,
                    pressureAfter,
                    this.config.compactionThreshold,
                  );
                }
                console.log(
                  `[AgenticLoop] 窗口满但段式上下文开启：${switchOutcome.switched ? "换段" : "压缩"}救回（移出 ${rescued} 条）⇒ 继续同一会话，不要求用户重开对话`,
                );
                continue;
              }
            } catch (rescueErr) {
              /* 救援本身抛错也算"救不回来"：回退原提示，绝不让一个异常吃掉可解释的终态 */
              console.warn("[AgenticLoop] 窗口满救援失败（换段/压缩抛错），回退原提示:", rescueErr);
              rescued = -1;
            }
            /* 换段与压缩都救不回来 ⇒ 如实上报「这次没救回」，然后才用原提示 */
            yield {
              type: "compaction_end",
              messagesRemoved: 0,
              skipped: true,
              skipReason: skipReasonFor(rescued),
            };
          }
          /*
           * 2026-11-08 决定：**不允许「请开启新对话」兜底**。
           * 换段/压缩两条救援都失败时，本轮以中性错误结束，Session 保留；
           * 用户可以重试，不把「窗口满」等价成「必须放弃这个会话」。
           */
          console.warn("[AgenticLoop] 换段/压缩均未释放空间：中性错误结束本轮（同一 Session，可重试）");
          this.noteExit("context_overflow", sessionId);
          const result = this.finishWithNudges({
            type: "error",
            error: "上下文压缩未能释放空间；本会话仍保留，可以重试。",
            detail: { contextOverflow: true },
          });
          yield { type: "end", result };
          return result;
        }
        yield { type: "compaction_start" };
        /**
         * P0-3（D1/D3/D11）：段式上下文开启时，先按**规则**决定"压缩还是换段"。
         *
         * - 显式关（`segmentEpochs: false`）⇒ 原样走 `compactMessages`，一行行为都不变；
         * - 开且规则说 switch ⇒ 写一条 `kind="switch"` 的 epoch（**不新建 Session、不删消息**），
         *   之后把"移出模型视图的条数"当作 `compacted` 继续走同一套收尾
         *   （清缓存 / 重建消息 / 记忆提取 / 连压计数）。
         *
         * 为什么复用 `compacted`：下面那段收尾对"视图变了"的处理与压缩**完全相同**，
         * 而 switch 恰恰也是"视图变了"。另起一条分支只会制造第二套收尾。
         */
        const switchOutcome = await this.trySwitchSegment(sessionId);
        const compacted = switchOutcome.switched
          ? (switchOutcome.removed ?? 0)
          : await this.compactMessages(sessionId);
        /**
         * ★ 第 228 波审计修复（中）：**"被跳过"与"压不动"必须分开记**。
         *
         * `compactMessages` 拿不到压缩锁时返回 **-1**（老实现返回 0，与"没有可移除的消息"
         * 同值）⇒ 调用方把 skip 计成一次"压缩成功"，连跳 2 次就以
         * 「上下文窗口已满，即使压缩后仍无法继续」结束本轮 —— 而**一次压缩都没真正发生**。
         * 跳过的语义是"这次不算"：既不记账、也不清缓存（什么都没变）。
         */
        /* ★ 第 228 波审计（第三轮）：把"被跳过"带出去 —— 折成 0 会让界面把跳过显示成"已压缩" */
        yield {
          type: "compaction_end",
          messagesRemoved: compacted < 0 ? 0 : compacted,
          skipped: compacted < 0,
          /* ★ 全量审计：把**真实原因**带出去（原来 5 种结局都显示"另一次压缩正在进行"） */
          skipReason: compacted < 0 ? skipReasonFor(compacted) : undefined,
        };
        if (compacted === -4) {
          /**
           * ★ 全量审计：**消息太少**不是"另一次压缩在跑"，它是稳态 ⇒ 计入连压次数，
           * 这样「连压到上限」的熔断能给出诚实结论（而不是无限重试同一份注定失败的请求）。
           */
          this.state.consecutiveCompactions++;
        } else if (compacted < 0) {
          /* 被跳过：什么都不变 ⇒ 不清缓存、不计连压次数 */
        } else {
          // P1-6: Clear transcript cache on compaction (cached responses no longer valid)
          TranscriptCache.clear();

          // P2-C: Post-compaction cleanup — clear stale caches
          // After compaction, old file read/write caches are stale because the
          // conversation history they were based on has been summarized.
          // The LLM may re-read files it needs, so we clear caches to prevent
          // false cache hits on files that may have changed context.
          this.readCache?.clear();
          this.writeCache?.clear();
          this.observationCache.clear();
          this.msgCache = null;
          // F1.2: Trigger memory extraction after compaction
          if (this.config.memoryEnabled && this.config.onCompactionComplete) {
            try { this.config.onCompactionComplete(); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          messagesForIteration = await this.buildMessages(sessionId);
          /** 第 182 波：记下重建返回的时刻 ✓ ⇒ 把 ctx= 切成 tail(内部) 与 prep(之后) ✓。 */
          this.lastBuildReturnAt = Date.now();
          /* 重建后必须重算提示缓存锚点（见 `promptCacheAnchorId` 计算处的说明） */
          promptCacheAnchorId = stablePrefixLastMessageId(messagesForIteration);
          this.state.compactedThisIteration = true;
          // BRK：按**效果**计数（压力降了就不算"无效压缩"），而不是按次数
          {
            /* C03：与上面同一口径（工作集之前的消息），见 `lastPressureBasis` */
            const pressureAfter = this.estimateContextPressure(this.lastPressureBasis ?? messagesForIteration);
            this.state.consecutiveCompactions = nextConsecutiveCompactions(
              this.state.consecutiveCompactions,
              this.state.contextPressure,
              pressureAfter,
              this.config.compactionThreshold,
            );
          }
        }
      } else if (!deferCompaction) {
        // Reset consecutive compactions if no compaction needed
        this.state.consecutiveCompactions = 0;
      }
      /** 第 185 波：压缩块出口 ✓ —— 与 `compactionIn` 的差就是整块（含 `compactMessages`）的耗时 ✓。 */
      debugLog("agent-loop", `prep打点 compactionOut t=${Date.now()}`);

      /**
       * P1-1：**水位 ≥80% 时注入一次 developer 提醒**（把目标/进度/卡点写进会话笔记）。
       *
       * ## 位置（为什么在压缩块之后、请求组装之前）
       *
       * - 必须在压缩/换段块**之后**：那里有 `continue`，若先消费提醒再 `continue`，
       *   提醒文本会随本次迭代一起丢掉，而"本水位段已提醒"的状态却已经置位 ⇒ 永不提醒。
       * - 必须在 `trailingTurnContext` 组装成尾部消息**之前**：它只能进易变尾部，
       *   绝不进 system 稳定前缀（否则 `cache-prefix-stability` / NOTE-4 当场红）。
       * - 只调 `water-level.ts` 的唯一入口（不在这里重算压力、不引入第二套阈值模型）。
       * - **计划模式不提醒**：plan 模式是只读契约，`notes_append`（非只读）会被
       *   `PlanModeGuard` 拒绝；提醒一个用不了的工具只会白耗一轮。
       */
      try {
        if (this.config.collaborationMode !== "plan") {
          const water = readContextWaterLevel(sessionId);
          const notesReminder = maybeBuildWaterNotesReminder(sessionId, water.ratio);
          if (notesReminder) {
            trailingTurnContext += (trailingTurnContext ? "\n\n" : "") + notesReminder;
            debugLog("agent-loop", "thread-notes reminder injected at water", water.ratio.toFixed(3));
          }
        }
      } catch (e) {
        /* 提醒是辅助机制：读水位/拼文案失败都不许阻断回合（notes 不可用回退现有行为） */
        console.warn("[AgenticLoop] thread-notes reminder injection failed:", e);
      }

      // === Guidance injection (mid-turn steering) ===
      // Consume one guidance item from the queue at this iteration boundary.
      // Safe because: previous iteration's tools have fully completed, and we're
      // about to call the LLM so the model sees it immediately.
      //
      // ## 2026-10-18：消费时**落库**（不再是"临时消息"）
      //
      // 旧实现把引导拼成一条**只活在本次请求里**的 user 消息：不落库、不建索引，
      // 只发一个 `guidance_received` 事件让前端把状态栏气泡删掉 —— 于是用户在真机上
      // 「追加 + 立刻引导」之后界面上什么都不剩，刷新后更是彻底消失；带图片的追加
      // 也永远到不了模型（图片块是从**落库消息**的 attachments 转出来的）。
      //
      // 现在：落库成真实 user 消息（与 `run()` 开头"遗留引导"的 carryover 同一套做法），
      // 然后 `msgCache = null` + 重建 `messagesForIteration`，保证模型看到的内容与
      // 历史里那条**逐字节一致**（不会出现"临时一份 + 历史一份"的重复）。
      // 界面上它是一条普通的 user 消息，带 `metadata.midTurnGuidance` 标记 ⇒ 显示
      // 「运行中追加」徽标 + 用户原文。判据 `GUIDE-VIS-*` / `GUIDE-ATT-*`。
      const guidanceItem = this.guidanceQueue.consume(sessionId);
      if (guidanceItem) {
        const guidanceAttachments =
          guidanceItem.attachments && guidanceItem.attachments.length > 0 ? guidanceItem.attachments : undefined;
        // 附件内联块与正常发送同源（App.handleSend 也是 `formatAttachmentsInline` 前置）
        const attachmentInfo = guidanceAttachments ? formatAttachmentsInline(guidanceAttachments) : "";
        const persistedMessage = {
          id: `guidance-${guidanceItem.id}`,
          role: "user" as const,
          // 正文 = 附件块 + 模板（模型侧不依赖 metadata —— 索引投影会丢它）；
          // 界面由 guidance-display 统一剥掉附件块与模板，显示用户原文。
          content: (attachmentInfo ? attachmentInfo + "\n\n" : "") + GUIDANCE_MESSAGE_TEMPLATE(guidanceItem.message),
          timestamp: guidanceItem.timestamp,
          status: "done" as const,
          ...(guidanceAttachments ? { attachments: guidanceAttachments } : {}),
          metadata: {
            midTurnGuidance: true,
            guidanceRaw: guidanceItem.message,
            // 给模型的那一份（`messagesToLLMMessages` 读它）
            guidanceModelContent: GUIDANCE_MESSAGE_TEMPLATE(guidanceItem.message),
          },
        };
        try {
          this.getMessageStorage().createMessage(persistedMessage, sessionId);
          // 落库改变了历史 ⇒ 让消息缓存重建，并把本轮请求也换成"从历史读出来的那份"
          this.msgCache = null;
          try {
            messagesForIteration = await this.buildMessages(sessionId);
            /* 重建后必须重算提示缓存锚点（见 `promptCacheAnchorId` 计算处的说明） */
            promptCacheAnchorId = stablePrefixLastMessageId(messagesForIteration);
          } catch (rebuildErr) {
            // 重建失败也不能丢：退回"注入临时消息"的老行为（模型这一轮仍能看到）
            console.warn("[AgenticLoop] Guidance persisted but message rebuild failed — injecting a temporary copy:", rebuildErr);
            messagesForIteration = [
              ...messagesForIteration,
              { id: persistedMessage.id, role: "user", content: persistedMessage.content } as any,
            ];
          }
          console.log(
            `[AgenticLoop] Persisted guidance ${guidanceItem.id} as a user message at iteration ${this.state.iteration}: "${guidanceItem.message.substring(0, 80)}...", attachments=${guidanceAttachments?.length ?? 0}`,
          );
        } catch (e) {
          // 落库失败：退回临时注入（模型仍能看到），并**明确告诉用户**它没进历史
          console.warn("[AgenticLoop] Failed to persist guidance — falling back to ephemeral injection:", e);
          messagesForIteration = [
            ...messagesForIteration,
            { id: persistedMessage.id, role: "user", content: persistedMessage.content } as any,
          ];
          yield {
            type: "text_delta",
            text: `\n\n⚠️ 你刚才的追加没能写入会话历史（「${guidanceItem.message.slice(0, 80)}」）—— 本轮模型能看到它，但刷新后会消失。\n`,
          };
        }
        yield {
          type: "guidance_received",
          message: guidanceItem.message,
          guidanceId: guidanceItem.id,
          // 落库成功时把这条消息带回前端（App 直接 addMessage，不再二次落库）
          persistedMessage,
        } as any;
      }

      // R3-B10: Consume pending agent messages at iteration boundary
      // Agent messages are similar to guidance — injected as user-role context
      try {
        debugLog("agent-loop", `prep打点 preAgentMsgImport t=${Date.now()}`);
      const { AgentMessageQueue } = await import("./agent-message-queue");
      debugLog("agent-loop", `prep打点 postAgentMsgImport t=${Date.now()}`);
        const pendingMessages = AgentMessageQueue.consume("primary");
        if (pendingMessages.length > 0) {
          const agentMsgContent = pendingMessages.map(m =>
            `[Agent: ${m.fromAgent} → ${m.toAgent}] ${m.subject}: ${m.body}`
          ).join("\n\n");
          const agentMsg = {
            id: `agent-msg-${Date.now()}`,
            role: "user" as const,
            content: agentMsgContent,
          };
          messagesForIteration = [...messagesForIteration, agentMsg];
          console.log(`[AgenticLoop] Injected ${pendingMessages.length} agent message(s) at iteration ${this.state.iteration}`);
        }
      } catch {
        // Agent message queue not available — non-critical
      }

      /**
       * 易变上下文（时间戳 / 表面状态）统一作为**独立的尾部 user 消息**注入。
       *
       * 这是 FIX 的核心判据：稳定前缀（system 消息 + 历史消息）与上一轮**逐字节相同**，
       * 于是 provider 的前缀缓存（DeepSeek 的 KV cache）能命中；易变文本只出现在末尾。
       * 与 DSH `context/time-context` 的形态一致（它也是 append 一条 user 消息）。
       *
       * 放在所有其他注入（guidance / agent message）**之后**：这样"稳定前缀"尽可能长。
       * 该消息是**每轮临时构造**的（不落库），所以不会污染下一轮的历史。
       */
      /**
       * 计划上下文（当前执行计划 + 进行到第几步）：**每轮重算**，作为独立的尾部
       * user 消息注入。
       *
       * 为什么是尾部消息而不是 system 前缀：`renderPlanSection(plan, macroStep)` 的
       * 两半输入在**同一轮**内都会变（`macroStep` 随执行类工具推进、
       * `activePlan.plan` 被 `update_plan` 改写），写进 `messages[0]` 就会让同一轮
       * 第 2 次请求的前缀与第 1 次不同 ⇒ provider 前缀缓存整段失效
       * （判据见 `dsh-d5-prefix-cache-stability.test.ts`；本轮的覆盖测试是
       * `dsh-d5b-plan-prefix-stability.test.ts`）。
       *
       * 放在 `trailingTurnContext` **之前**：这样「最后一条消息」仍然是易变上下文
       * （时间戳等），D5 的「易变内容只在尾部」判据与位置断言都不受影响；
       * 计划段同样是**每轮临时构造、不落库**的（下一轮重新渲染，不会累积）。
       */
      const planContext = renderPlanSection(this.activePlan.plan, this.macroStep);
      if (planContext) {
        messagesForIteration = [
          ...messagesForIteration,
          {
            id: `plan-context-${this.state.iteration}`,
            role: "user" as const,
            content: planContext,
          },
        ];
      }

      if (trailingTurnContext) {
        messagesForIteration = [
          ...messagesForIteration,
          {
            id: `turn-context-${this.state.iteration}`,
            role: "user" as const,
            content: trailingTurnContext,
          },
        ];
      }

      // Execute iteration - yields events directly for real-time streaming
      let iterationToolCalls = 0;
      let iterationHadText = false;
      const spawnTaskIds: string[] = [];

      // P0: Start file change tracking at iteration boundary (before tools)
      // P1: 检查 fileChangeTracker Provider 服务可用性（对标 DSH 模式）
      // 第 58 波：这句话原本每一轮迭代都输出一次；回退本身是设计好的容错，只需知道一次。
      const trackerSvc = this.getFileChangeTrackerService();
      if (!trackerSvc) {
        warnOnce('svc:fileChangeTracker', '[AgenticLoop] Service "fileChangeTracker" not available from ctx, creating standalone instance');
      }
      /**
       * 第 187 波：**窗口里还没单独量的两处** ✓（继续「只量不猜」✓）——
       * `new FileChangeTracker(...)` 的**构造**本身（它在 `compactionOut→iterT0` 窗口内 ✓，
       * 但上一波只量了它后面的 `start()` ✗）；以及动态 `import` ✓。
       */
      debugLog("agent-loop", `prep打点 preTrackerCtor t=${Date.now()}`);
      this.fileChangeTracker = new FileChangeTracker(
        // 同一套口径（O-28）：这一轮的改动记在**消息存储里那一行**的 id 上，
        // 与 tool_calls / 事件日志一致；落库方没接线时才用引擎自造的 id。
        cwd, sessionId, this.resolveMessageIdForTools(sessionId, assistantMsgId), this.state.iteration,
      );
      await this.fileChangeTracker.start();
      /**
       * **第 132 波：把"每轮的时间花在哪"记下来**（`codem-debug=agent-loop` 时才输出 ✓）。
       *
       * 起因：1.16.246 的时延是对手的 1.47× ✗，而**应用侧的工具落库间隔≈0s** ✓
       * ⇒ 时间要么在"调模型之前应用自己做的事" ✗，要么在"模型流式" ✗ —— 这两者必须分开量 ✓。
       * 下面把一轮切成 `准备`（到 `executeIteration` 之前）与 `模型`（流式全过程）两段 ✓。
       */
      const iterT0 = Date.now();
      /** 第 184 波：迭代计时起点 打点 ✓（这一段之后到发请求就是 callLLM 的准备 ✓）。 */
      debugLog("agent-loop", `prep打点 iterT0 t=${Date.now()}`);
      const iterNo = this.state.iteration;
      for await (const event of this.executeIteration(
        sessionId,
        assistantMsgId,
        messagesForIteration,
        toolDefs,
        cwd,
        systemPrompt,
        extraSystemPrompt,
        /* 提示缓存断点 2 的锚点（稳定前缀最后一条消息）；协议层据此决定 cache_control 落在哪 */
        promptCacheAnchorId,
      )) {
        // update_plan 工具修改计划后，先推送一次刷新事件，让 UI 的
        // "第X/X步"与完整步骤列表立即同步（对标 dsh todo 动态插入）。
        if (this.planDirty) {
          this.planDirty = false;
          yield { type: "step_progress", step: this.macroStep, total: this.activePlan.total, title: this.currentStepTitle(), steps: this.activePlan.plan };
        }
        yield event;
        if (event.type === "tool_start") iterationToolCalls++;
        if (event.type === "text_delta" && event.text.trim()) iterationHadText = true;

// 宏观步骤推进：
// - Recon tools (read/glob/grep/tool_search/web_search/list) 与计划元操作
//   (update_plan) 不推进步骤。
// - The FIRST execution tool (write/edit/bash/run_test/etc.) in an iteration advances to the next macro step.
// - Extra steps are appended only when the planned steps are exhausted and a new execution phase starts.
if (event.type === "tool_start") {
const toolName = event.toolCall.name;
const isRecon = RECON_TOOL_NAMES.has(toolName);
if (!isRecon && this.lastExecToolInIteration === null) {
this.lastExecToolInIteration = toolName;
this.lastExecToolName = toolName;
const planLen = this.activePlan.plan?.length ?? 0;
if (this.macroStep < planLen) {
// 计划内：执行类工具首次出现 → 推进到下一宏步骤（每个 iteration 至多一次）
this.macroStep++;
} else if (planLen > 0 && this.macroStep >= planLen && !this.activePlan.fromLlm) {
// 计划耗尽（仅启发式兜底计划）：宏观计划步语义 — 中间小步骤不会新增步骤；
// 只有出现新的执行类别时才追加一步（标题去重 + 总数受限），防止膨胀。
// LLM 语义计划不在此自动追加 —— 模型应通过 update_plan 插入语义步骤，
// 避免再次出现"执行命令"这类与任务无关的泛化标题。
const appendTitle = this.getToolTitle(toolName);
if (AgenticLoop.shouldAppendStep(this.appendedStepTitles, toolName)) {
this.appendedStepTitles.add(appendTitle);
if (this.activePlan.plan) {
this.activePlan.plan.push({ title: appendTitle });
this.activePlan.total = this.activePlan.plan.length;
}
this.macroStep++;
}
}
}
yield { type: "step_progress", step: this.macroStep, total: this.activePlan.total, title: this.currentStepTitle(), steps: this.activePlan.plan };
}
// DSH-style: 不再需要追踪 spawn_subagent 的工具启动事件
      }
      // P0: Finalize file change tracking after tools complete
      if (this.fileChangeTracker) {
        const changeResult = await this.fileChangeTracker.finalize();
        if (changeResult) {
          yield {
            type: "file_changes_tracked",
            artifactId: changeResult.artifactId,
            changedFiles: changeResult.changedFiles,
            turnIndex: this.state.iteration,
          };
        }
        this.fileChangeTracker = null;
        // P1-5: Try auto-commit if enabled (after file changes tracked)
        tryAutoCommit(cwd).catch((e) => {
          console.warn("[AgenticLoop] auto-commit failed:", e);
        });
      }
      // P1-8: Check needs_you queue at iteration boundary (Agent→Human)
      const needsYouItem = this.needsYouQueue.consume(sessionId);
      if (needsYouItem) {
        yield {
          type: "needs_you",
          question: needsYouItem.question,
          context: needsYouItem.context,
          confirmedFacts: needsYouItem.confirmedFacts,
          options: needsYouItem.options,
          itemId: needsYouItem.id,
        };
        // Pause and wait for user answer
        const answer = await this.needsYouQueue.waitForAnswer(needsYouItem.id);
        // Inject answer as user message for next iteration
        if (answer && answer !== "__skip__") {
          const answerMsg = {
            id: `needs-you-answer-${needsYouItem.id}`,
            role: "user" as const,
            content: `[User Decision] ${needsYouItem.question}\n\nAnswer: ${answer}\n\nContinue with this decision.`,
          };
          messagesForIteration = [...messagesForIteration, answerMsg];
          this.msgCache = null;
        }
      }
      // P2-10: Consume async agent messages at iteration boundary
      const messages = AgentMessageQueue.consume(this.agentId);
      if (messages.length > 0) {
        for (const msg of messages) {
          yield {
            type: "agent_message_received",
            fromAgent: msg.fromAgent,
            subject: msg.subject,
            body: msg.body,
          };
          // Inject message content for LLM to see
          const msgContent = `[Message from ${msg.fromAgent}] Subject: ${msg.subject}\n\n${msg.body}`;
          const agentMsg = {
            id: `agent-msg-${msg.id}`,
            role: "user" as const,
            content: msgContent,
          };
          messagesForIteration = [...messagesForIteration, agentMsg];
          this.msgCache = null;
        }
      }
      // Don't overwrite toolCallsInIteration if executeIteration already
      // determined that ALL tool calls were cache hits (set to 0).
      // iterationToolCounts counts raw tool_start events (before cache detection),
      // so it would incorrectly restore a non-zero value and prevent the loop
      // from checking stop conditions.
      if (this.state.toolCallsInIteration > 0) {
        this.state.toolCallsInIteration = iterationToolCalls;
      }
      debugLog("agent-loop", `Iteration ${this.state.iteration} completed: ${iterationToolCalls} tool calls (effective: ${this.state.toolCallsInIteration}), ${this.state.consecutiveErrors} consecutive errors`);
      /** 第 179 波：记下"这一轮到此结束"✓ —— 下一轮发请求时 `work=` 就是这一段（工具执行 + 收尾 ✓）。 */
      this.lastIterationEndAt = Date.now();
      // Runaway detection: track whether this iteration made any progress.
      // Progress = text output OR at least one effective tool call.
      // 第 62 波（审计修正）：被守卫拦下的调用不算"有效工具调用" ——
      // 它们只是走了一遍事件（tool_start/tool_complete），并没有真的做事。
      // 不扣掉的话，"抑制"反而会让无进展阀门永远不触发（原地打转变成不会结束的循环）。
      const effectiveToolCalls = Math.max(0, this.state.toolCallsInIteration - this.guardSuppressedThisIteration);
      if (iterationHadText || effectiveToolCalls > 0) {
        this.state.consecutiveNoProgress = 0;
      } else {
        this.state.consecutiveNoProgress++;
      }
      // 第 65 波（审计修正）：停滞检测放在"重复调用守卫停止"**之后** ——
      // 否则两者在同一迭代同时成立时，会先注入一条"进度自查"用户消息、紧接着循环就停了，
      // 留下一条没有下文的孤儿消息（用户会看到一条突兀的系统提醒）。
      // 先让"停"的决定生效，再考虑"问"。
      if (!this.guardStopMessage) {
        const stall = this.stallGuard.noteIteration({
          planRevision: this.planRevision,
          producedArtifact: this.iterationProducedArtifact,
          gainedInformation: this.iterationGainedInformation,
          stepLabel: this.currentStepTitle(),
        });
        if (stall.action === "ask") {
          console.warn(`[AgenticLoop] Plan stall detected (${stall.stalledFor} iterations with no plan revision, no artifact and no new information) — asking the model instead of stopping`);
          try {
            this.getMessageStorage().createMessage({
              id: `stall-ask-${Date.now()}`,
              role: "user",
              content: stall.message ?? "",
              timestamp: Date.now(),
              status: "done",
            }, sessionId);
            this.msgCache = null;
            recordLoopStop(sessionId, "plan_stale_ask", { stalledFor: stall.stalledFor, planRevision: this.planRevision, noGainStreak: this.repeatGuard.noGainStreakCount });
          } catch (e) { console.warn('[agentic-loop.ts]', e) }
          yield { type: "text_delta", text: `\n\n⏳ **进度自查**：已连续 ${stall.stalledFor} 个迭代没有拿到新信息、也没有产出交付物，正在要求模型说明卡点…` };
        } else if (stall.action === "stop") {
          console.warn(`[AgenticLoop] Plan stall stop after ${stall.stalledFor} iterations`);
          recordLoopStop(sessionId, "plan_stale", { stalledFor: stall.stalledFor, planRevision: this.planRevision, noGainStreak: this.repeatGuard.noGainStreakCount });
          yield { type: "text_delta", text: `\n\n⚠️ **检测到停滞，已停止**：${stall.message ?? ""}` };
          this.noteExit("plan_stale", sessionId);
          const result = this.finishWithNudges({
            type: "stop",
            reason: "plan_stale",
            usage: this.state.totalUsage,
            // 第 93 波：把停滞量级带出去 —— 界面要能说清「因停滞而停止」，
            // 而不是把一次被杀掉的循环呈现成「任务完成」（见 turn-outcome.ts / pet-store.ts）。
            detail: {
              stalledFor: stall.stalledFor,
              planRevision: this.planRevision,
              noGainStreak: this.repeatGuard.noGainStreakCount,
            },
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result };
          return result;
        }
      }

      // 第 186 波：红判据指纹 —— "同一组红 + 期间没写文件" 的收敛闸门。
      // 与 StallGuard 互补：StallGuard 抓零信息增益；这里抓"读了很多新东西，但实现没动"。
      // 只在这轮真的跑过测试时计数；写操作由 workspaceMutationRevision 让计数清零。
      {
        const red = this.redFingerprint.note({
          redFiles: this.currentRedTestFiles(),
          mutationRevision: this.workspaceMutationRevision,
          ranTests: this.iterationRanTests,
        });
        if (red.action === "ask") {
          console.warn(`[AgenticLoop] Red fingerprint stalled (${red.streak}) — asking for a different experiment`);
          try {
            this.getMessageStorage().createMessage({
              id: `red-fingerprint-ask-${Date.now()}`,
              role: "user",
              content: red.message ?? "",
              timestamp: Date.now(),
              status: "done",
            }, sessionId);
            this.msgCache = null;
            recordLoopStop(sessionId, "red_fingerprint_ask", {
              streak: red.streak,
              redFiles: red.key.split("\u0000").filter(Boolean),
            });
          } catch (e) { console.warn('[agentic-loop.ts]', e) }
          yield {
            type: "text_delta",
            text: `\n\n⏳ **判据停滞自查**：同一组判据连续 ${red.streak} 次仍红且没有改文件，正在要求模型换一个实验…`,
          };
        } else if (red.action === "stop") {
          console.warn(`[AgenticLoop] Red fingerprint stop after ${red.streak} unchanged red runs`);
          yield {
            type: "text_delta",
            text: `\n\n⚠️ **同一组判据反复红且没有改文件，已停止**：${red.message ?? ""}`,
          };
          this.noteExit("red_fingerprint_stalled", sessionId);
          recordLoopStop(sessionId, "red_fingerprint_stalled", {
            streak: red.streak,
            redFiles: red.key.split("\u0000").filter(Boolean),
          });
          const result = this.finishWithNudges({
            type: "stop",
            reason: "red_fingerprint_stalled",
            usage: this.state.totalUsage,
            detail: {
              streak: red.streak,
              redFiles: red.key.split("\u0000").filter(Boolean),
            },
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result };
          return result;
        }
      }

      // 第 62 波：重复调用守卫判定「原地打转」→ 立刻收手（而不是让模型自己醒悟）
      // 与 writeRejected 同一形态：状态标记 + 终止循环 + 给用户看得懂的一句话。
      if (this.guardStopMessage) {
        const stats = this.repeatGuard.stats;
        // 显式标注类型：guardStopKind 是在工具回调里被赋值的，TS 的控制流分析只看到 run() 开头那次赋值
        const stopKind = this.guardStopKind as GuardKind;
        console.warn(
          `[AgenticLoop] Repeat guard stopped the loop (${stopKind}) — noGainRepeats=${stats.noGainRepeats}, distinctResults=${stats.distinctResults}, suppressed=${stats.suppressed}, advisories=${stats.advisories}`,
        );
        const headline =
          stopKind === "enumerate"
            ? "⚠️ **检测到原地打转，已停止**（同一目标被反复只读枚举）"
            : "⚠️ **检测到原地打转，已停止**（连续拿到完全相同的内容 = 零信息增益）";
        yield { type: "text_delta", text: `\n\n${headline}：${this.guardStopMessage}` };
        // 统一走 recordLoopStop（第 65 波）：reason 用 no_gain 归类，便于统计"哪种卡法最多"
        recordLoopStop(sessionId, "no_gain", {
          kind: stopKind,
          noGainRepeats: stats.noGainRepeats,
          distinctResults: stats.distinctResults,
          suppressed: stats.suppressed,
          advisories: stats.advisories,
        });
        this.noteExit("repeat_guard", sessionId);
        const result = this.finishWithNudges({
          type: "stop",
          reason: "repeat_guard",
          usage: this.state.totalUsage,
        });
        if (this.config.memoryEnabled && this.config.onTurnComplete) {
          try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
        }
        yield { type: "end", result };
        return result;
      }

      // S4: If a write was rejected by the user, stop the loop immediately
      // This prevents the LLM from retrying the write in subsequent iterations
      if (this.state.writeRejected) {
        yield { type: "text_delta", text: "\n\n⚠️ **写入已被拒绝**。用户未确认文件覆盖，已停止执行。如需重新写入，请重新发送指令。" };
        this.noteExit("write_rejected_by_user", sessionId);
        const result = this.finishWithNudges({
          type: "stop",
          reason: "write_rejected_by_user",
          usage: this.state.totalUsage,
        });
        if (this.config.memoryEnabled && this.config.onTurnComplete) {
          try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
        }
        yield { type: "end", result };
        return result;
      }

      // 第？波：**流中途被取消不是"完成"**。
      //
      // 用户点 ■ 时，provider 侧的 `reader.cancel()` 会让挂起的 `read()` 以
      // `{done:true}` 正常返回（不抛 AbortError），于是"取消"看起来和"服务端正常收尾"
      // 一样。provider 现在会把这种收尾标成 `finishReason: "aborted"`；循环据此
      // 如实上报取消 —— 判据必须**在 completed 分支之前**，否则这一轮照样会被
      // 当成 reason 为 completed 的正常收尾（用户按了停止，界面却说完成）。
      if (this.state.lastFinishReason === "aborted") {
        if (this.guidanceInterrupt) {
          /*
           * 这次中止**不是用户取消**，而是"立刻插入指引"（`sendGuidanceImmediate` /
           * `interruptForGuidance`）故意打断当前流 —— 目的是让循环马上进入下一轮消费指引。
           * 所以只清标志、不报 aborted，让下面 completed 分支的
           * `guidanceQueue.hasPending → continue` 生效（与 AbortError 路径同一语义）。
           */
          console.log(`[AgenticLoop] Stream aborted for immediate guidance — continuing to consume guidance`);
          this.guidanceInterrupt = false;
        } else {
          console.log(`[AgenticLoop] Stream was cancelled mid-flight (finishReason=aborted) — reporting aborted instead of completed`);
          this.noteExit("aborted", sessionId);
          const abortedResult = this.finishWithNudges({ type: "aborted" });
          yield { type: "end", result: abortedResult };
          return abortedResult;
        }
      }

      // Check if we should continue
      if (this.state.toolCallsInIteration === 0 && !this.state.compactedThisIteration) {
        // === Guidance pending check ===
        // If there are pending guidance messages (e.g., from immediate injection),
        // continue the loop to let them be consumed at the next iteration boundary.
        if (this.guidanceQueue && this.guidanceQueue.hasPending(sessionId)) {
          console.log(`[AgenticLoop] Pending guidance detected — continuing loop instead of stopping`);
          continue;
        }
        // DSH-style: settlement 通过 Promise 网关等待，而非轮询检查/注入提醒。
        // SubagentRuntime 在 dispose 时 resolve settlement Promise，
        // agentic-loop 在此 await 它，settlement 通知已写入 DB，
        // 下一轮 buildMessages 自然看到通知内容。
        if (this.pendingBackgroundSubagents.size > 0) {
          // 清理已 settled 的条目（由 resolveSubagentSettlement 标记）
          const settledIds: string[] = [];
          const pendingPromises: Promise<void>[] = [];
          for (const [subId, promise] of this.pendingBackgroundSubagents) {
            if (this.settledSubagentIds.has(subId)) {
              settledIds.push(subId);
            } else {
              pendingPromises.push(promise);
            }
          }
          for (const id of settledIds) {
            this.pendingBackgroundSubagents.delete(id);
            this.settlementResolvers.delete(id);
            this.settledSubagentIds.delete(id);
          }
          // 如果仍有未 settled 的子智能体，await 它们的 settlement
          if (pendingPromises.length > 0) {
            console.log(`[AgenticLoop] Awaiting ${pendingPromises.length} background subagent settlement(s) — no polling, no injection.`);
            // 等待至少一个 settlement 到达
            const settlementOutcome = await waitForSettlementOrAbort(
              pendingPromises,
              this.abortController!.signal,
            );
            if (settlementOutcome === "aborted") continue;
            // settlement 到达后，通知已写入 DB，下一轮 buildMessages 自然看到
            // 不需要注入任何提醒消息
            continue;
          }
        }
        // Delegation guard: check if there are delegated tasks (cross-session)
        // that haven't been waited on yet.
        if (this.delegatedTasks.size > 0) {
          const unwaitedDelIds = Array.from(this.delegatedTasks);
          const delTaskList = unwaitedDelIds.map(id => `  - task_id: "${id}"`).join("\n");
          const delReminder = `[SYSTEM REMINDER] You have ${unwaitedDelIds.length} delegation task(s) that were sent but NOT collected. You MUST call wait_for_delegation for each task ID below to collect their results.\n\nUn-waited delegation task IDs:\n${delTaskList}\n\nCall wait_for_delegation(task_id: "...") for EACH task ID above. Do NOT finish without collecting results.`;
          // C5: EventLog dual-write for delegation reminder will follow
          this.getMessageStorage().createMessage({
            id: `del-reminder-${Date.now()}`,
            role: "user",
            content: delReminder,
            timestamp: Date.now(),
            status: "done",
          }, sessionId);
          this.msgCache = null;
          console.warn(`[AgenticLoop] ${unwaitedDelIds.length} un-waited delegation(s) — injected wait_for_delegation reminder instead of stopping. IDs: ${unwaitedDelIds.join(", ")}`);
          continue;
        }
        // ===== 第 68 波：回复被输出上限截断时**自动续写**，而不是当成"正常完成" =====
        //
        // 真实事故：用户说"继续之前没完成的任务"，一轮之后循环就结束了
        // （日志里只有 `Single-response dedup: 0 tool calls` 然后直接进入记忆抽取），
        // 表现就是"任务又中断了"。原因：`finish_reason === "length"`（达到单次输出上限）
        // **以前只用于内容型工具的提示**，从不参与"要不要停"的判断 —— 于是被截断的回复
        // （尤其是纯文本、没有工具调用的那种）被当成写完了。
        //
        // 现在：截断 ⇒ 注入一条"从断点继续"的提示并继续循环（预算 3 次）；
        // 预算用完 ⇒ 明确停下来并告诉用户该怎么做（分块 / 提高上限）。
        if (this.state.lastFinishReason === "length") {
          if (this.truncatedContinuations < MAX_TRUNCATED_CONTINUATIONS) {
            this.truncatedContinuations++;
            recordLoopStop(sessionId, "output_truncated", {
              phase: "auto-continue",
              continuation: this.truncatedContinuations,
              iteration: this.state.iteration,
            });
            console.warn(
              `[AgenticLoop] Response was truncated (finish_reason=length) — auto-continuing (${this.truncatedContinuations}/${MAX_TRUNCATED_CONTINUATIONS})`,
            );
            // 第 69 波：区分"接不上"与"**正文 0 字符**"。
            // 事故现场（iteration 1）就是 `finish_reason=length, text 0 chars, tool calls 0` ——
            // 带思考的模型把整个输出预算花在 reasoning 上，正文一个字都没出来。
            // 这种情况下要它"从断点继续"是没用的（没有断点），必须明确要求"少想、直接产出"。
            const reasoningOnly = this.state.lastIterationTextChars === 0;
            try {
              this.getMessageStorage().createMessage({
                id: `trunc-cont-${Date.now()}`,
                role: "user",
                content: reasoningOnly
                  ? `[SYSTEM] 你上一条回复因为**达到单次输出上限**被截断了（finish_reason=length），` +
                    `而且**正文一个字都没输出** —— 输出预算大概率被"思考"用光了。\n` +
                    `请**立刻停止过度思考**，直接产出：少分析、少铺垫，先把要写的文件（\`write\`，长文件用首段 + \`append: true\`）` +
                    `或要执行的命令发出来，再补必要的说明。\n` +
                    `不要重新开始整个任务。`
                  : `[SYSTEM] 你上一条回复因为**达到单次输出上限**被截断了（finish_reason=length）。请**从断点继续**：\n` +
                    `  · **不要重复**已经输出过的内容，直接从断掉的地方往下写；\n` +
                    `  · 如果要写的是长文件/长脚本，请改用**分块落盘**：\`write\` 写第一段，之后每次用 \`write\` + \`append: true\` 追加（每段建议 ≤200 行）；\n` +
                    `  · 如果上一步其实已经写完，直接说明"已完成"并给出结论；\n` +
                    `  · 不要重新开始整个任务。`,
                timestamp: Date.now(),
                status: "done",
              }, sessionId);
              this.msgCache = null;
            } catch (e) { console.warn('[agentic-loop.ts]', e) }
            yield {
              type: "text_delta",
              text: reasoningOnly
                ? "\n\n⏩ 上一条回复只输出了思考、正文为空就撞到输出上限，已要求它直接产出…\n\n"
                : "\n\n⏩ 上一条回复因达到输出上限被截断，正在自动续写…\n\n",
            };
            continue;
          }
          // 连续被截断：停下来说清楚，别让用户以为任务"自己断了"
          recordLoopStop(sessionId, "output_truncated", {
            phase: "give-up",
            continuations: this.truncatedContinuations,
          });
          yield {
            type: "text_delta",
            text:
              `\n\n⚠️ **已连续 ${this.truncatedContinuations} 次在单次输出上限处被截断**，为避免无限续写已停止。\n` +
              `建议：① 让它把长文件**分块写入**（\`write\` 首段 + \`write append: true\` 追加）；` +
              `② 或把这个模型/智能体的输出上限调大（设置 → maxTokens）。`,
          };
          this.noteExit("output_truncated", sessionId);
          const truncResult = this.finishWithNudges({
            type: "stop",
            reason: "output_truncated",
            usage: this.state.totalUsage,
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result: truncResult };
          return truncResult;
        }

        // No un-waited sub-agents — safe to stop
        //
        // 但在"可以停"之前必须先排除两种**不是完成**的收场（它们原来都被这一分支
        // 抢先当成 completed 返回，于是下面 `:1878` 的 too_many_errors 与
        // `LoopResult` 里的 `type: "error"` 都是死代码）：
        //
        // ① 连续错误到达上限（LLM 调用失败恒定让 toolCallsInIteration 留在 0，
        //    所以这条判据在 LLM 失败路径上**只能在这里**被看到）；
        if (this.state.consecutiveErrors >= this.config.maxConsecutiveErrors) {
          this.noteExit("too_many_errors", sessionId);
          const errResult = this.finishWithNudges({
            type: "stop",
            reason: "too_many_errors",
            usage: this.state.totalUsage,
            /**
             * 2026-10-29：把**最后一次真实错误**带出去。
             * 只给一句"连续失败"没法定位（服务端 401 / 超时 / 上下文过长 长得一样）；
             * 这条 detail 由 `describeTurnOutcome` 拼进用户可见的那条提示。
             */
            detail: {
              lastError: this.state.lastError ?? null,
              consecutiveErrors: this.state.consecutiveErrors,
            },
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result: errResult };
          return errResult;
        }
        // ② 本迭代的 LLM 调用最终失败（重试已耗尽 / 不可重试的 4xx）。
        //    失败就是失败：绝不作为 "completed" 上报（那会让调用方、用量记账、
        //    界面全部以为这一轮成功了）。
        if (this.state.lastIterationError !== null) {
          console.error(
            `[AgenticLoop] LLM call failed for iteration ${this.state.iteration} — reporting error instead of completed: ${this.state.lastIterationError}`,
          );
        this.noteExit("llm_error", sessionId);
          const failResult = this.finishWithNudges({ type: "error", error: this.state.lastIterationError });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result: failResult };
          return failResult;
        }

        /**
         * **第 167 波：收尾段的入口诊断** ✓ —— "机制到底有没有被走到"必须能看见 ✗。
         *
         * 为什么必须加 ✗：族守卫**连续三次**在真机里沉默 ✗（262 信号选错 ✓、263 前置永假 ✓、
         * 265→267 前置已放宽到"动过盘或读过源码"✓ 而 v36 三轮**都跑了测试、都改了文件** ✓ 却仍然没有相位 ✗）。
         * 单靠读代码已经解释不了 ✓ ⇒ 把**进入收尾段那一刻的状态**打出来 ✓，
         * 下一次抓控制台就能分清两种情况 ✗：
         * - **根本没打印** ⇒ 收尾段没被走到 ✗（循环从别的出口结束了 ✓）；
         * - **打印了但守卫没触发** ⇒ 条件不满足 ✓（数字就在这一行里 ✓）。
         */
        /**
         * **第 176 波：收尾提醒的"往返预算"** ✓（判据 NR-1 ✓）。
         *
         * 三条守卫（改完又还原 / 零产出 / 族判据没跑齐 ✓）原来**各自**发一条消息并各自 `continue` ✗
         * ⇒ 一轮里最多要 **3 次往返** ✗。而实测（§13.69 ✓）：**单轮往返 ~10s** ✓、
         * 模型流式占 85% ✓ ⇒ 三次往返 ≈ 30s ≈ 慢轮的 13% ✗ —— **守卫是拿时延换可见性** ✓。
         *
         * 所以改成"**先把理由都收集起来，最后一次性说完**"✓：
         * 消息可以一条写全 ✓，但**只多要一轮** ✓。
         */
        debugLog(
          "agent-loop",
          "收尾段：进入",
          `modified=${this.sessionModifiedAnything}`,
          `edited=${this.sessionEditedSources.size}`,
          `lookedAtSource=${this.sessionLookedAtSource}`,
          `tests=${this.testFileStatus.size}`,
          `red=${[...this.testFileStatus.values()].filter((s) => s === "red").length}`,
        );
        /**
         * **第 169 波（模式 C）：改完又还原** ✓ —— 最具体的一条，放最前面 ✓。
         *
         * 真机取证（1.16.268 的诊断 ✓）：
         * `run-3` 的收尾段是 `modified=true edited=4 lookedAtSource=true tests=8 red=0` ✓
         * 而它最终 **`diff=0`** ✗ ⇒ 唯一解释是"改完、测完（全绿）、又还原了"✗ ——
         * 而那两把守卫**都正确地沉默了** ✓（它既不是"零产出"、族判据也跑过 ✓）。
         */
        if (!this.revertedNudged && this.revertedAfterEdit) {
          try {
            const { shouldNudgeRevertedWork, buildRevertedWorkNudge } = await import("./completion-guards");
            if (shouldNudgeRevertedWork({ revertedAfterEdit: this.revertedAfterEdit, alreadyNudged: false })) {
              this.revertedNudged = true;
              debugLog("agent-loop", "收尾：改动被还原过，且之后再没编辑", { kind: this.revertedKind });
              recordLoopStop(sessionId, "completed_unverified", { phase: "reverted", iteration: this.state.iteration });
              this.completionNudgeReasons.push("reverted");
              /**
               * ★ 第 46 波：文案**按还原类型分支** ✓（`buildRevertedWorkNudge` ✓）。
               * 真机证据：`1.16.295` 的 `repo-02` run-2 —— 只有 `git stash push`、**全轮没有 `pop`** ✗，
               * 而当时文案是泛泛的"把它做回来" ✗ ⇒ 模型没意识到改动还在 stash 里 ✓。
               */
              this.completionNudges.push(buildRevertedWorkNudge(this.revertedKind));
            }
          } catch (e) {
            warnOnce("reverted-work", "[agentic-loop] 还原守卫检查失败", e);
          }
        }

        /**
         * **第 162 波（模式 A）：零产出收工** ✓ —— 一个字节都没改、而判据还红着就收尾 ✗。
         *
         * 真机形态（同版本 264 两批对照 ✓）：
         * ```
         * v31：3/4 ✓   调用 70 / 84 / 39 / 87   ⇒ 每轮都干了活 ✓
         * v32：0/4 ✗   调用 34 / 7 / 27 / 59    ⇒ run-3 只 7 次、diff=0 ✗
         *          （maxIteration=3、timedOut=false ⇒ 不是崩溃、不是超时 ✗）
         * ```
         * 而现有两把守卫**都正确地沉默了** ✗（没改过 ⇒ VU/族判据都不该触发 ✓）
         * ⇒ 这条失败一直是**安静地过去**的 ✓，这一波就是不让它安静 ✓。
         *
         * 判据刻意做成"**没改 + 至少一条判据是红的**"✓（低误报 ✓）：
         * 只看"没改"会误伤只读型任务 ✗（只跑测试看结论、全绿就是做完了 ✓）。
         * 它的定位也说清 ✓：**消除不了采样方差** ✗，只是让这种失败**被看见** ✓。
         */
        if (!this.zeroOutputNudged) {
          try {
            const { shouldNudgeZeroOutput } = await import("./completion-guards");
            if (
              shouldNudgeZeroOutput({
                modifiedAnything: this.sessionModifiedAnything || this.sessionEditedSources.size > 0,
                testStatuses: this.testFileStatus.values(),
                lookedAtSource: this.sessionLookedAtSource,
                alreadyNudged: false,
              })
            ) {
              this.zeroOutputNudged = true;
              debugLog("agent-loop", "收尾：零产出（没改过任何文件，但判据还红着）", {
                ran: this.testFileStatus.size,
                red: [...this.testFileStatus.values()].filter((s) => s === "red").length,
              });
              recordLoopStop(sessionId, "completed_unverified", { phase: "zero-output", iteration: this.state.iteration });
              this.completionNudgeReasons.push("zero-output");
              this.completionNudges.push(
  "[SYSTEM] 你**没有改动任何文件**就收尾了，而**你已经跑过的判据里还有红的**（一条事实 ✓）。\n" +
                      `- 跑过的判据：${this.testFileStatus.size} 条，其中红 ${[...this.testFileStatus.values()].filter((s) => s === "red").length} 条\n` +
                      "\n如果你判断这个任务确实不需要改代码，请**明说**理由（读了什么、为什么现状就是对的）✓；" +
                      "否则请继续把它做完 —— 真机数据里这种形态（跑了几次、什么都没改就报完成）" +
                      "几乎总是**漏了实现**，而不是「任务本来就不用改」。",
              );
            }
          } catch (e) {
            warnOnce("zero-output", "[agentic-loop] 零产出收尾检查失败", e);
          }
        }

        /**
         * **C06：代码改完之后检查相关文档版本是否同步** —— 第四把收尾守卫。
         *
         * 与上面三把同一纪律：**只陈述事实**（账本里文档版本变了 / 章节没验 / 结论没验），
         * 不施压、每会话一次、判定是纯函数。取数只走账本（不扫库、不读正文）：
         * `hasDocumentCoverage` 说明这个任务确实用过文档，否则代码任务与文档无关、一律沉默。
         *
         * ⚠️ 前置用 `sessionEditedSources OR sessionModifiedAnything`：真机上大量编辑是
         * **bash 写的**（`python -c` / `echo > file`），只认编辑工具会让这条守卫对大多数
         * 真实改动沉默 —— 与上面「族提醒」那次踩过的坑同源（见 `sessionModifiedAnything` 注释）。
         *
         * ## C06 边界②：这里取到的同一批事实，也喂给**硬闸**
         *
         * 提醒只负责「给一次回合内补救的机会」；真正不允许标记完成的是下面那个
         * `judgeDocumentSyncGate` 的判定（动作放在所有既有收尾守卫之后，见那里的说明）。
         * **只取一次数**：`documentSyncCheck` 要读文档索引，没必要为提醒和硬闸各读一遍。
         */
        const codeTouchedFiles =
          this.sessionEditedSources.size > 0 || this.sessionModifiedAnything;
        let documentSyncGate: {
          decision: DocumentSyncGateDecision;
          versioned: number;
          changed: string[];
          unreadable: string[];
        } = {
          decision: { verdict: "none", keys: [], newlyBlocked: [] },
          versioned: 0,
          changed: [],
          unreadable: [],
        };
        if (codeTouchedFiles) {
          try {
            const [{ collectionIdForSession }, ledger] = await Promise.all([
              import("../document/session-collection"),
              import("../document/ledger"),
            ]);
            const documentCollection = collectionIdForSession(sessionId);
            const docSnapshot = ledger.documentLedgerSnapshot(documentCollection);
            if (docSnapshot.hasContent) {
              const sync = await ledger.documentSyncCheck(documentCollection);
              /**
               * 硬闸只看 `versioned` / `changed` / `unreadable`：
               * 「没记过版本」的文档与「未验章节/claim」都**不**参与（低误报，见纯函数注释）。
               *
               * 账本给出的是「文档 + 版本」事实（`changed` 带当前 updatedAt/sha256，
               * `unreadableFacts` 带账本记录版本）—— 硬闸据此按（文档 id + 版本）记账，
               * 判定与键的生成都在纯函数里，这里不重复实现。
               */
              documentSyncGate = {
                decision: judgeDocumentSyncGate({
                  codeEdited: codeTouchedFiles,
                  versionedDocuments: sync.versioned,
                  changedDocuments: sync.changed.map((c) => ({
                    documentId: c.documentId,
                    name: c.name,
                    ...(c.currentUpdatedAt !== undefined ? { updatedAt: c.currentUpdatedAt } : {}),
                    ...(c.currentSha256 !== undefined ? { sha256: c.currentSha256 } : {}),
                  })),
                  unreadableDocuments: sync.unreadableFacts.map((u) => ({
                    documentId: u.documentId,
                    name: u.name,
                    ...(u.recordedUpdatedAt !== undefined ? { updatedAt: u.recordedUpdatedAt } : {}),
                    ...(u.recordedSha256 !== undefined ? { sha256: u.recordedSha256 } : {}),
                  })),
                  blockedKeys: [...this.documentSyncBlockedKeys],
                  blocksIssued: this.documentSyncBlocks,
                }),
                versioned: sync.versioned,
                changed: sync.changed.map((c) => c.name),
                unreadable: [...sync.unreadable],
              };
              if (
                !this.documentSyncNudged &&
                shouldNudgeDocumentSync({
                  codeEdited: codeTouchedFiles,
                  hasDocumentCoverage: docSnapshot.hasContent,
                  changedDocuments: sync.changed.length,
                  unverifiedSections: sync.unverifiedSections,
                  unverifiedClaims: sync.unverifiedClaims,
                  unreadableDocuments: sync.unreadable.length,
                  alreadyNudged: false,
                })
              ) {
                this.documentSyncNudged = true;
                debugLog("agent-loop", "收尾：文档账本未同步", {
                  changed: sync.changed.length,
                  unreadable: sync.unreadable.length,
                  versioned: sync.versioned,
                  unverifiedSections: sync.unverifiedSections,
                  unverifiedClaims: sync.unverifiedClaims,
                });
                recordLoopStop(sessionId, "completed_unverified", {
                  phase: "document-sync",
                  iteration: this.state.iteration,
                });
                this.completionNudgeReasons.push("document-sync");
                this.completionNudges.push(
                  buildDocumentSyncNudge({
                    changedDocuments: sync.changed.map((c) => c.name),
                    unverifiedSections: sync.unverifiedSections,
                    unverifiedClaims: sync.unverifiedClaims,
                    unreadSections: sync.unreadSections,
                  }),
                );
              }
            }
          } catch (e) {
            warnOnce("document-sync", "[agentic-loop] 文档版本同步检查失败", e);
          }
        }

        /**
         * **第 154/156 波：收尾时点出"族里没跑过的判据"** ✓ —— 目标①的正面突破点 ✓。
         *
         * ## 为什么是"族"而不是"共享符号"（先验前提查出来的 ✗→✓）
         *
         * 第 154 波先做的是"同族判据 = 与所改文件**共享符号**的判据"✗，先验前提一量就发现**是哑的** ✗：
         * `tools.ts` 只找得到 `dsh-d10`（**已经跑过的那条** ✗），漏掉 `dsh-d8` / `dsh-d9` ✗；
         * 两次放宽都还是找不到 ✗。而真机读数早就指出差别是「**同一族跑了几条**」✓：
         * 通过轮跑了整个 `dsh-*` 族 ✓，失败轮只跑了一条 ✗。
         *
         * ## 为什么提醒里要带**计数**
         *
         * 族可能有十几条 ✓（`dsh` 族实测 18 条 ✓），只列前 8 条（按名字排 ✗）**又会漏掉 d8/d9** ✗。
         * 所以这里说清 **总数/跑过/没跑** ✓，并给出**一条能跑完整个族的命令** ✓ ——
         * 让模型知道"缺口有多大" ✓，而不是被一份截断的清单误导 ✗。
         */
        /**
         * ⚠️ **第 157 波：前置条件放宽** ✗→✓ —— 原来是 `sessionEditedSources.size > 0` ✗，
         * 而真机失败轮的编辑**多半是用 bash 写的** ✓（`python -c` / `echo > file` ✓，
         * 254/257 的控制台里到处是这种 ✓）⇒ 那个集合**一直是空的** ✗
         * ⇒ 这条提醒**从没触发过** ✓（实测：262/263 的采样里收尾相位全是「（无）」✗）。
         * 族信号本来就不需要知道"改的是哪个文件" ✓ —— 只要"动过盘"+"跑过族里一部分"✓。
         */
        if (
          !this.unrunSiblingsNudged &&
          this.testFileStatus.size > 0 &&
          /**
           * ⚠️ **第 166 波：前置条件再放宽一步** ✗→✓ ——
           * 原来是"**动过盘**"✗ ⇒ 放过了一种真实形态 ✓：
           * `v35 run-4`：26 次调用、**diff=0** ✗、跑了**一部分判据且恰好是绿的** ✓、
           * 自然收尾（`maxIteration=20` ✓ 不是撞上限 ✓，历史上迭代数 3–85 都有 ✓）
           * ⇒ 零产出守卫的"全绿不打扰"分支放行 ✗、族守卫因为"没动过盘"也不触发 ✗
           * ⇒ **两把守卫都正确地沉默了，而这轮确实失败了** ✗。
           *
           * 但"**跑了族里一部分**"本身就是信号 ✓ —— 它不需要以"改过文件"为前提 ✓。
           * 所以这里加上"**读过源码**"（`sessionLookedAtSource` ✓）：读过源码、跑过族里一部分、
           * 而族里还有没跑的 ⇒ 提醒一次 ✓。
           */
          (this.sessionModifiedAnything || this.sessionEditedSources.size > 0 || this.sessionLookedAtSource)
        ) {
          try {
            const { unrunFamilyCriteria, buildUnrunFamilyNudge, familyOfTestFile } = await import("./task-keyword-search");
            const root = this.lastCwd || process.cwd();
            /** 上限放到 50 ✓：这里只是"够不够看清缺口"✓，不按名字砍在前 8 条 ✗。 */
            const unrun = await unrunFamilyCriteria({ root, runFiles: [...this.testFileStatus.keys()], max: 50 });
            if (unrun.length > 0) {
              this.unrunSiblingsNudged = true;
              /**
               * ★ 第 41 波：**文案由纯函数造** ✓（`buildUnrunFamilyNudge` ✓）。
               *
               * 为什么必须收成一处 ✗→✓：原来缺口的**列表**与文案里的**族名/命令**来路不同 ✗
               * （列表 = 所有跑过的族的并集 ✓，族名 = `ranFamilies[0]` ✗）⇒ 真机上就出现了
               * "说 `repro-*`、列的却是 `core-*`" ✗，而模型**照着那条命令跑了**（输出 101 字节 ≈ 没有匹配文件 ✓）
               * ⇒ 一条缺口都没补上还不再提醒 ✗（`repo-02` run-2 因此 35 轮收尾 ✓，判据 `UNC-1..6` 钉这条 ✓）。
               */
              const nudgeText = buildUnrunFamilyNudge({ runCount: this.testFileStatus.size, unrun });
              /**
               * ⚠️ 留档：**族名与命令都要进侧车** ✓（这次归因靠的就是侧车里那行 `{family, unrun, sample}` ✓）——
               * 只留计数的话，"文案自相矛盾"这种形态**事后看不出来** ✗。
               */
              /**
               * ⚠️ ★ 第 41 波**真机发现**（留证 ✓）：这一行原来传的是**对象** ✗，
               * 而 CDP 的控制台捕获把它压成了 `Object` ✗ —— 侧车里逐字是
               * ```
               * {"t":1791316909549,"type":"log","text":"[agent-loop] 收尾：族里没跑过的判据 Object"}
               * ```
               * ⇒ ★ **`families` / `sample` 根本没进侧车** ✗，而判据当时钉的是"源码里有这两个字段" ✓
               * ⇒ **又一次"判据绿 ≠ 它到位"** ✓（交接 §6 第 2 条 ✓）。
               * 修法：**自己 JSON.stringify 成字符串** ✓（字符串不会被压 ✓）。
               * 为什么非要有它：§13.247 那次归因**靠的就是这一行**（289 侧车里它是展开的 ✓）——
               * 这一行没了，"文案自相矛盾"这种形态下次又只能靠猜 ✗。
               */
              debugLog(
                "agent-loop",
                `收尾：族里没跑过的判据 ${JSON.stringify({
                  families: [...new Set(unrun.map(familyOfTestFile))].sort(),
                  unrun: unrun.length,
                  sample: unrun.slice(0, 3),
                })}`,
              );
              recordLoopStop(sessionId, "completed_unverified", { phase: "unrun-family", iteration: this.state.iteration });
              this.completionNudgeReasons.push("unrun-family");
              this.completionNudges.push(nudgeText);
            }
          } catch (e) {
            warnOnce("unrun-family", "[agentic-loop] 族判据收尾检查失败", e);
          }
        }

        /**
         * **一次性说完** ✓（第 176 波 ✓）：三条守卫的理由合并成**一条**消息 ✓，
         * 只多要**一轮**往返 ✓（判据 NR-1 钉住这个预算 ✓）。
         *
         * 为什么合并是**行为等价**的 ✓：三条讲的都是"收尾之前还有事没交代"✓，
         * 合成一条只是把三句话放在一起 ✓ —— 而省下的是**实打实的往返** ✓
         * （实测 2 次提醒往返 ≈ 20s ✓，见 NR-1 注释里的实测数字 ✓）。
         */
        if (this.completionNudges.length > 0) {
          /**
           * **第 270 波：把"这一轮到底催了什么"落进事件日志** ✓ —— 这是目标①**唯一**的数据来源 ✓。
           *
           * ## 为什么必须在这里落（而不是只在结果对象上挂字段 ✗）
           *
           * 结果对象的 `detail` 只到 `LoopResult` 的**消费方**手里 ✓，而跑批记录
           * （`.preview-shot/_codem-repo-eval.mjs` ✓）读的是**会话事件** ✓
           * ⇒ 只挂字段的话，`nudges` 永远进不了 `.jsonl` ✗ ⇒ "守卫有没有拦住"**还是没有数据** ✗
           * ——那正是本条要修的东西 ✗。
           *
           * ## 为什么复用 `loop_stopped` 这条通道（而不是新造一个事件类型 ✗）
           *
           * 判据 `nudge-3` 要的是"**所有**出口都带该字段"✓，而跑批记录里的 `loopStops`
           * 就是这条通道 ✓（`loop-stop-log.ts` 的 `reason` 取值表 ✓）。
           * 新造一条通道的代价是**每一条既有统计都要改**✗（"哪种卡法最多"那几个数 ✓），
           * 而收益只是换个名字 ✓。所以：`reason` 沿用 `completed_unverified` ✓
           * （三条守卫本来就各自记了这个 reason ✓），用 `phase: "nudges"` 与
           * 那三条**逐条**记录区分开 ✓ —— 前者是"**催了**"✓、后者是"**触发了**"✓。
           *
           * ⚠️ 一次 flush 只记**一条** ✓（`nudges` 里是这一轮的全部守卫 ✓）——
           * 不是"每守卫一条"✗：那正是 `NR-1` 当初修掉的形态（三次往返 ✗）。
           */
          recordLoopStop(sessionId, "completed_unverified", {
            phase: "nudges",
            iteration: this.state.iteration,
            nudges: [...this.completionNudges],
            guards: [...this.completionNudgeReasons],
          });
          this.getMessageStorage().createMessage(
            {
              id: `completion-nudges-${Date.now()}`,
              role: "user",
              content: this.completionNudges.join("\n\n---\n\n"),
              timestamp: Date.now(),
              status: "done",
            },
            sessionId,
          );
          this.msgCache = null;
          yield {
            type: "text_delta",
            text: `\n\n🔎 收尾前有 ${this.completionNudges.length} 件事需要先说明或做完（已合并成一次提问），已要它回应…\n\n`,
          };
          continue;
        }

        /**
         * **WS1（2026-12-11）：收尾前先把本轮事实归纳成「交付物范围」。**
         *
         * 为什么不在每次工具调用时就定死：文档任务经常先写 `build_doc.py`（helper），
         * 再生成 `.docx`。旧实现在第一次 `write` 时就把整轮判成代码任务，后面再写
         * 多少文档也翻不回来。现在只累积原始事实（显式路径 / 不透明改动文本），
         * 到收尾时一次性判 —— 「先脚本、后文档」也能按文档交付处理。
         *
         * `sessionDeliverable` 的更新只记**可判定**的结果（unknown 不覆盖旧值），
         * 这样「继续第 4 章」「改一下这段」下一轮还能继承文档意图。
         */
        this.turnScope = classifyTurnScope({
          writtenPaths: this.turnWrittenPaths,
          userMessage: this.lastUserMessage,
          assistantText: this.lastAssistantText,
          priorDeliverable: this.sessionDeliverable,
          opaqueWrite: this.turnOpaqueWrite,
          opaqueText: this.turnOpaqueText,
        });
        if (this.turnScope.deliverable !== "unknown") {
          this.sessionDeliverable = this.turnScope.deliverable;
        }
        const verificationKind = verificationKindForScope(this.turnScope);
        const requiresCodeVerificationNow = verificationKind === "code" || verificationKind === "mixed";
        debugLog("agent-loop", "收尾：交付物范围", JSON.stringify({
          deliverable: this.turnScope.deliverable,
          verification: verificationKind,
          productCode: this.turnScope.productCode.length,
          helperCode: this.turnScope.helperCode.length,
          documents: this.turnScope.documents.length,
          unknown: this.turnScope.unknown.length,
          documentIntent: this.turnDocumentIntent,
          ranCodeVerification: this.turnRanCodeVerification,
          ranDocumentCheck: this.turnRanDocumentCheck,
        }));

        /**
         * 【本轮新增】**「改了但没验证」不许安静地当作完成。**
         *
         * 真机反馈与本次实测都是这个形状：模型改完文件、一次验证都没跑，界面就报「任务完成」，
         * 而缺陷还在（实测：38 次工具调用、报完成、判据 3/7 红）。
         *
         * 处理分两步，都**不改变 `reason`**（下游按 `completed` 匹配的地方很多，改它会连锁）：
         * ① 先提示一次，让它自己去验证（花一轮，换"真的做对了"通常是划算的）；
         * ② 仍然不验证就**明说"这一轮未经证实"**，让用户与调用方都看得见。
         *
         * ⚠️ WS1：这里只对**代码/混合**交付物生效。文档-only 交付改走下面的
         * 文档检查分支 —— 文档任务不跑测试/构建是正常的，不能拿代码口径催它。
         */
        if (
          requiresCodeVerificationNow &&
          (this.turnEditsAfterVerification || (this.turnModifiedFiles && !this.turnRanCodeVerification))
        ) {
          if (!this.verificationNudgeIssued) {
            this.verificationNudgeIssued = true;
            recordLoopStop(sessionId, "completed_unverified", { phase: "nudge", iteration: this.state.iteration });
            try {
              this.getMessageStorage().createMessage(
                {
                  id: `verify-nudge-${Date.now()}`,
                  role: "user",
                  content:
                    "[SYSTEM] 你在这一轮里**改动了文件，但最后一次改动之后没有再运行验证**" +
                    "（测试 / 构建 / 类型检查）。\n" +
                    "注意：**之前跑过验证不算** —— 后来的改动会让那次验证失效（真机实测：" +
                    "某轮读也读了、跑也跑了，然后以一次 write 收尾，缺陷就留在盘上）。\n" +
                    "在宣布完成之前请**实际验证**：跑相关测试或最小复现，看到它真的通过。\n" +
                    "如果这个改动无法用命令验证，就**明确说明你是怎么确认它对**的，" +
                    "不要把未经证实的改动说成已完成。",
                  timestamp: Date.now(),
                  status: "done",
                },
                sessionId,
              );
              this.msgCache = null;
            } catch (e) {
              console.warn("[agentic-loop.ts]", e);
            }
            yield {
              type: "text_delta",
              text: "\n\n🔎 这一轮改动过文件但**没有验证**，已要求它先跑验证再收尾…\n\n",
            };
            continue;
          }
          recordLoopStop(sessionId, "completed_unverified", { phase: "give-up", iteration: this.state.iteration });
          yield {
            type: "text_delta",
            text: "\n\n⚠️ 这一轮**没有跑过任何验证**就结束了 —— 上面的改动**未经证实**，请自行核对（跑一下测试或构建）。\n\n",
          };
        } else if (
          /**
           * **WS1：文档任务的收尾口径** —— 验收标准是「文件真的产出了」，不是测试/构建。
           *
           * 只有「明明要文档、却一个产出都没有（连脚本/文档检查命令都没有）」才提醒；
           * 直接写 `.docx`、或跑 `python build_doc.py` / `npm run build:doc` 的轮次
           * 都有产出证据，不催。文案见 `change-scope.ts`，**绝不出现** 测试/构建/未经证实。
           */
          verificationKind === "document" &&
          !this.turnModifiedFiles &&
          !this.turnRanDocumentCheck
        ) {
          if (!this.documentNudgeIssued) {
            this.documentNudgeIssued = true;
            recordLoopStop(sessionId, "completed_unverified", {
              phase: "document-check",
              iteration: this.state.iteration,
            });
            try {
              this.getMessageStorage().createMessage(
                {
                  id: `document-check-nudge-${Date.now()}`,
                  role: "user",
                  content: buildDocumentCheckNudge(),
                  timestamp: Date.now(),
                  status: "done",
                },
                sessionId,
              );
              this.msgCache = null;
            } catch (e) {
              console.warn("[agentic-loop.ts]", e);
            }
            yield { type: "text_delta", text: buildDocumentCheckNotice() };
            continue;
          }
          recordLoopStop(sessionId, "completed_unverified", {
            phase: "document-check-give-up",
            iteration: this.state.iteration,
          });
          yield { type: "text_delta", text: buildDocumentCheckGiveUp() };
        }

        /**
         * **第 108 波：红测试收尾守卫（"它看见了红还说完成"）。**
         *
         * 证据（真实评测里有一轮，装机版）：
         * agent 跑了某模块的三个判据文件，输出 **4 failed**
         * （其中就有最后让它没过的两条判据），
         * 它还专门 `git stash` 回基线复跑确认同样红 —— 然后只跑了另一组绿的（9 passed）
         * 就收工，回执写"已完成"。**红它看见了，还是把红说成了完成。**
         *
         * 上面那条"改了但没验证"守卫抓不到这种情况：它只看代码验证有没有跑过、
         * 而这里是**验证过了、结果是红的**。
         *
         * 处置：与既有守卫同一形状 —— **不硬停，只提醒一次**（红测试可能确实不该由它修，
         * 例如与本任务无关的既有缺陷）：要求"要么修掉、要么在回执里点名这条红"，然后继续。
         * 上限 1 次：第二次收尾就放行，绝不把模型困在这里。
         */
        /**
         * ⚠️ 通过一个**方法**读它，而不是直接读字段。
         *
         * 原因：本轮重置处写了 `this.lastTestRun = null`，TypeScript 的控制流分析于是
         * 认为"到收尾这里它一定是 null"，`redTest && redTest.failed` 会被收窄成 `never` 而报错。
         * 赋值真正的来源是 `noteTestRun()`（另一个方法），TS 看不进去 —— 走一层方法调用，
         * 既让类型恢复正确，也说清了"这个值随时可能被工具结果更新"。
         */
        const redTest: { command: string; failed: number; passed: number; redFiles: string[] } | null = this.currentTestRun();
        /**
         * **按文件**判红（不是只看最近一次运行）—— 理由见 `testFileStatus` 的字段注释：
         * 实测的失败形态正是"红过的那两个文件没再跑绿，但另一组文件跑绿了"。
         */
        const redFiles = this.currentRedTestFiles();
        if ((redFiles.length > 0 || (redTest && redTest.failed > 0)) && this.redTestNudges < RED_TEST_NUDGE_LIMIT) {
          this.redTestNudges++;
          /**
           * 报"几条失败"时要**取两者的大者**：`redTest.failed` 是最近一次运行的失败数，
           * 而最近一次可能是别组文件的绿运行（这时它是 0）—— 若直接用它，提醒里会出现
           * "0 条失败（还有文件是红的）"这种自相矛盾的话（判据 RT-5 第一次跑就是这么红的）。
           */
          const failedCount = Math.max(redFiles.length, redTest?.failed ?? 0);
          const fileList = redFiles.length > 0 ? `（${redFiles.join(", ")}）` : "";
          recordLoopStop(sessionId, "completed_unverified", { phase: "red-test-nudge", iteration: this.state.iteration });
          try {
            /**
             * ★ 第 46 波：文案由纯函数造 ✓（`buildRedTestNudgeText` ✓）—— 一处生成 ✓、不会漂移 ✓。
             * ⚠️ 第 46 波**末**已按用户指令**撤下**其中"与题面同一个病的不算无关"那段措辞 ✗：
             *   **提示词不是治本手段** ✓（随模型升级/切换而变 ✗）。
             *   正确性改由**结构**承担 ✓：见下方 `regressions` 分支 ✓（回归不接受点名豁免 ✓）
             *   + `turn-outcome.ts` 的完成门 ✓（有回归 ⇒ 绝不显示"任务完成" ✓）。
             * 真机取证（保留 ✓，它是这次转向的依据）：`1.16.295` 的 `repo-02` run-2 正是从这条 ② 走掉的 ✗
             *   （回执逐字："…与本次 write-custom 修复无关，按任务范围我没有动它们" ✓），
             *   而它点名的 `dsh-d9` 与题面**是同一个病**（假成功 ✓）。
             */
            const { buildRedTestNudgeText } = await import("./completion-guards");
            this.getMessageStorage().createMessage(
              {
                id: `red-test-nudge-${Date.now()}`,
                role: "user",
                content: buildRedTestNudgeText({
                  failedCount,
                  fileList,
                  command: redTest?.command,
                }),
                timestamp: Date.now(),
                status: "done",
              },
              sessionId,
            );
            this.msgCache = null;
          } catch (e) {
            console.warn("[agentic-loop.ts]", e);
          }
          yield {
            type: "text_delta",
            text: `\n\n🧪 **测试还是红的**（${failedCount} 条失败${fileList}）：先处理它们，或在回执里说清为什么留着。\n\n`,
          };
          continue;
        }

        /**
         * ★★ 第 46 波：**回归门**（治本 ✓，不靠提示词 ✗）。
         *
         * 上面那条提醒对**所有**红都一样，并且**只提醒一次**✗ ⇒ 模型只要在回执里"点名"，
         * 收尾就被放行 ✗。真机取证：`repo-02` 与 `repo-06` 都是这么失败掉的 ✗
         * （回执逐字"与本次 write-custom 修复无关，按任务范围我没有动它们"✗）。
         *
         * 这里把"**基线绿 → 现在红**"单独拿出来 ✓ —— 它**不是**判断题 ✗（是可判定事实 ✓）：
         *   · 有回归 ⇒ **不接受点名豁免** ✓：继续做（有上限 ✓），并只递**事实** ✓
         *     （哪几个判据、改动前是绿的、现在红 ✓），不靠措辞施压 ✓
         *   · 上限用尽 ⇒ 照样收尾 ✓，但结果里带 `regressionRedTests` ✓
         *     ⇒ `describeTurnOutcome` **拒绝显示"任务完成"** ✓（第 46 波的完成门 ✓）
         *   · **基线红**（`repo-03/04` 那类既有红）**不算回归** ✓ ⇒ 行为与今天完全一致 ✓
         */
        const regressions = this.currentRegressionRedFiles();
        if (regressions.length > 0 && this.regressionNudges < REGRESSION_NUDGE_LIMIT) {
          this.regressionNudges++;
          recordLoopStop(sessionId, "completed_unverified", {
            phase: "regression-nudge",
            iteration: this.state.iteration,
            redFiles: regressions,
          });
          const list = regressions.join(", ");
          try {
            this.getMessageStorage().createMessage(
              {
                id: `regression-nudge-${Date.now()}`,
                role: "user",
                content:
                  `**事实**：这些判据在本次改动**之前是绿的**，现在是红的：${list}。` +
                  `\n（这是机器比对"本轮首次观察状态"与"当前状态"得到的，不是猜测。）` +
                  `\n请把它们修回绿色；如果你认为某条确实不该由你修，` +
                  `请**说明是哪一处改动导致它变红**，而不是只说"与本任务无关"。`,
                timestamp: Date.now(),
                status: "done",
              },
              sessionId,
            );
            this.msgCache = null;
          } catch (e) {
            console.warn("[agentic-loop.ts]", e);
          }
          yield {
            type: "text_delta",
            text: `\n\n🔴 **刚被你改红的是**（改动前是绿的）：${list} —— 这不是"无关的既有红"。\n\n`,
          };
          continue;
        }

        /**
         * ★★ C06 边界②：**文档同步硬闸** —— 从「收尾提醒」升级为「不允许标记完成」。
         *
         * ## 为什么要从提醒升级（用户口径）
         *
         * 提醒只是「再说一句」：模型完全可以在回执里写一句「文档本次不用动」就收尾，
         * 而账本里的事实（文档版本在你读过之后变了）**依然成立**，引用却可能已经失效。
         * 这一条把同一批事实变成**结构性的拒绝**：结果 `reason` 不是 `completed`，
         * `describeTurnOutcome` 因此**绝不显示「任务完成」**，并给出原因与修法。
         *
         * ## 为什么放在**所有既有收尾守卫之后**
         *
         * 上面那些守卫（验证/红判据/回归）都还在「催」，它们各自有继续补救的机会；
         * 文档同步是**最后一道门**：只有其他门都放行时才轮到这里，避免抢掉更重要的提醒。
         *
         * ## 为什么不会死循环
         *
         * 额度按「文档 id + 版本」记（`documentSyncBlockedKeys`）：同一份文档的同一版本
         * 再出现 ⇒ `release-unverified` ⇒ **放行**但结果带 `documentSyncUnverified`
         * （标未验，而不是假完成）；另一份文档 / 同一文档的新版本仍可再拦，
         * 但整个会话最多拦 `MAX_DOCUMENT_SYNC_BLOCKS` 次，到顶后一律放行并标未验。
         */
        if (documentSyncGate.decision.verdict === "block") {
          this.documentSyncBlocks += 1;
          for (const key of documentSyncGate.decision.newlyBlocked) {
            this.documentSyncBlockedKeys.add(key);
          }
          recordLoopStop(sessionId, "document_sync_required", {
            phase: "document-sync-gate",
            iteration: this.state.iteration,
            blocked: this.documentSyncBlocks,
            blockedKeys: [...documentSyncGate.decision.newlyBlocked],
            versioned: documentSyncGate.versioned,
            changed: documentSyncGate.changed,
            unreadable: documentSyncGate.unreadable,
          });
          const blockedText = buildDocumentSyncBlockedText({
            changedDocuments: documentSyncGate.changed,
            unreadableDocuments: documentSyncGate.unreadable,
          });
          /**
           * 这一轮**到此结束**（不再 `continue`）⇒ 不需要再往会话里注入一条 role=user 的提醒
           * （那会新增一个 system-injected id 前缀）。原因与修法直接进**可见文本**，
           * 收尾时 `describeTurnOutcome` 还会再落一条 system 提示（持久可见）。
           */
          yield {
            type: "text_delta",
            text: `\n\n📄 ${blockedText.replace(/^\[SYSTEM\]\s*/, "")}\n\n`,
          };
          this.noteExit("document_sync_required", sessionId);
          const blockedResult = this.finishWithNudges({
            type: "stop",
            reason: "document_sync_required",
            usage: this.state.totalUsage,
            /**
             * 结构化事实 ⇒ 呈现层据此拒绝「任务完成」并给出原因与修法
             * （与回归门同一条纪律：判定在循环、呈现只消费事实）。
             */
            documentSyncBlocked: {
              changed: [...documentSyncGate.changed],
              unknown: [...documentSyncGate.unreadable],
            },
            detail: {
              documentSyncGate: {
                versioned: documentSyncGate.versioned,
                changed: [...documentSyncGate.changed],
                unreadable: [...documentSyncGate.unreadable],
                blocked: this.documentSyncBlocks,
                blockedKeys: [...documentSyncGate.decision.newlyBlocked],
              },
            },
          });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
          yield { type: "end", result: blockedResult };
          return blockedResult;
        }
        if (documentSyncGate.decision.verdict === "release-unverified") {
          /**
           * 每一次「放行」都如实标未验（不再只标会话里第一次）：
           * 同一版本重放、或达到总上限放行，这一刻账本里的事实仍然成立 ——
           * 结果必须带着它，界面才不会显示「任务完成」。
           */
          this.documentSyncUnverified = {
            changed: [...documentSyncGate.changed],
            unknown: [...documentSyncGate.unreadable],
          };
          recordLoopStop(sessionId, "completed_unverified", {
            phase: "document-sync-unverified",
            iteration: this.state.iteration,
            releaseReason: documentSyncGate.decision.releaseReason,
            blocksIssued: this.documentSyncBlocks,
            changed: [...documentSyncGate.changed],
            unreadable: [...documentSyncGate.unreadable],
          });
          debugLog("agent-loop", "收尾：文档同步硬闸放行但标未验", {
            releaseReason: documentSyncGate.decision.releaseReason,
            blocksIssued: this.documentSyncBlocks,
            changed: documentSyncGate.changed.length,
            unreadable: documentSyncGate.unreadable.length,
          });
        }

        /**
         * ★ 第 185 波（集成复审 I-1）：**`content_filter` 是第 4 个"不许算完成"的结束原因**。
         *
         * 复审取证：`finish-reason.ts` 有专门的映射分支、`types.ts` 的取值域里有它，
         * 而循环只显式处理了 `aborted` / `length` / `error` 三个 ⇒ 它一路掉到这里、
         * 被记成 `noteExit("completed")` + `reason: "completed"`。
         * 后果与第 184 波修的那三个一样：**被内容过滤截断的回答 = "任务完成"**（假成功）。
         *
         * 为什么**不进重试**：内容过滤是**确定性**的 —— 同样的输入再发一次还会被过滤，
         * 重试只是白烧一轮。所以这里如实收尾并告诉用户发生了什么。
         */
        if (this.state.lastFinishReason === "content_filter") {
          recordLoopStop(sessionId, "content_filtered", { iteration: this.state.iteration });
          yield {
            type: "text_delta",
            text:
              `\n\n⚠️ **这一轮的回复被供应商的内容过滤中断了**（\`finish_reason: content_filter\`），` +
              `下面看到的可能不是完整回答。请把问题拆小或换个说法再试；重复发送同样的内容通常还会被过滤。\n\n`,
          };
          this.noteExit("content_filtered", sessionId);
          return this.finishWithNudges({
            type: "stop",
            reason: "content_filtered",
            usage: this.state.totalUsage,
          });
        }

        this.noteExit("completed", sessionId);
        /**
         * P0（完成态换段）：回合真的完成之后，按「**任务边界 + 水位**」决定要不要切段。
         *
         * 放在 `noteExit("completed")` 之后、`finishWithNudges` 之前：
         * - 这里 `turnCompleted` 是真的 true（不是中途触发点那种恒 false）；
         * - 但完成**不等于**该换段：`decideEpochAction` 还要求
         *   `contextPressure >= compactionThreshold`（或连压≥2 / 接近 hard 的救援信号）。
         *   低压力完成 ⇒ 继续当前段 —— 否则超过 keepCount 之后每回合都切一段
         *   （2026-11 修正；规模化验收 `ICM-1` 用真实 200 轮/3 段钉住）；
         * - 有回归（regressions）时**不切** —— 那不是"完成"，切段只会把问题藏进新段；
         * - 开关关着时 `trySwitchOnCompletion` 直接返回 null（默认路径零变化）。
         */
        await this.trySwitchOnCompletion(sessionId, regressions.length === 0);
        const result = this.finishWithNudges({
          type: "stop",
          reason: "completed",
          usage: this.state.totalUsage,
          /**
           * ★ 有回归时**如实带上** ✓ ⇒ 完成门据此拒绝"任务完成" ✓。
           * 用尽提醒上限后仍然收尾 ✓ —— 但**绝不谎报成功** ✓（这是本条的全部意义 ✓）。
           */
          ...(regressions.length > 0 ? { regressionRedTests: regressions } : {}),
          /**
           * C06 边界②的**放行形态**：同一（文档 + 版本）已经拦过，或拦截次数到会话上限，
           * 本轮不再阻塞收尾 —— 但必须标成**未验证**，呈现层据此拒绝「任务完成」卡片。
           */
          ...(this.documentSyncUnverified ? { documentSyncUnverified: this.documentSyncUnverified } : {}),
        });
        // F1.3: Trigger memory extraction after turn completes
        if (this.config.memoryEnabled && this.config.onTurnComplete) {
          try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
        }
        yield { type: "end", result };
        return result;
      }

      if (this.state.consecutiveErrors >= this.config.maxConsecutiveErrors) {
        this.noteExit("too_many_errors", sessionId);
        const result = this.finishWithNudges({
          type: "stop",
          reason: "too_many_errors",
          usage: this.state.totalUsage,
        });
        // F1.3: Trigger memory extraction even on error stop
        if (this.config.memoryEnabled && this.config.onTurnComplete) {
          try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
        }
        yield { type: "end", result };
        return result;
      }

      // New assistant message for next iteration is handled by App.tsx
      assistantMsgId = `msg-${Date.now() + this.state.iteration + 100}`;
    }

    // We only reach here if a safety valve triggered a break.
    // Determine the stop reason based on which safety valve fired.
    let stopReason = "safety_valve";
    let stopMessage = "";
    if (this.state.maxIterations > 0 && this.state.iteration >= this.state.maxIterations) {
      stopReason = "max_iterations";
      stopMessage = `\n\n⚠️ **已达到迭代上限 (${this.state.maxIterations})**，任务停止。如需继续，请重新发送指令。`;
    } else if (this.state.consecutiveNoProgress >= MAX_CONSECUTIVE_NO_PROGRESS) {
      stopReason = "no_progress";
      stopMessage = `\n\n⚠️ **检测到循环停滞**（连续 ${MAX_CONSECUTIVE_NO_PROGRESS} 次迭代无进展），任务已停止以防止死循环。`;
    }

    const result = this.finishWithNudges({
      type: "stop",
      reason: stopReason,
      usage: this.state.totalUsage,
    });
    if (stopMessage) {
      yield { type: "text_delta", text: stopMessage };
    }
    // F1.3: Trigger memory extraction on max iterations stop
    if (this.config.memoryEnabled && this.config.onTurnComplete) {
      try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn('[agentic-loop.ts]', e) }
    }
    // P2-14: Record telemetry — turn end
    telemetry.record(sessionId, "turn_end", {
      duration_ms: Date.now() - turnStartTime,
      iterations: this.state.iteration,
      reason: stopReason,
      totalTokens: this.state.totalUsage?.totalTokens || 0,
    });
    // P1: Record trajectory — turn end (对标 DSH ui-trajectory)
    this.recordTrajectory(sessionId, "turn_end", {
      duration_ms: Date.now() - turnStartTime,
      iterations: this.state.iteration,
      reason: stopReason,
      totalTokens: this.state.totalUsage?.totalTokens || 0,
    }, Date.now() - turnStartTime);
    yield { type: "end", result };
    return result;
    } finally {
      /**
       * 回合结束（任何终止形态）⇒ 释放整会话缓存。
       *
       * 只清"跨迭代保留的整份副本"，不清任何**回合内**状态：本函数的所有收尾逻辑
       * （`finishWithNudges` / 完成门 / 遥测）都在 `try` 内先跑完，走到这里时本回合已经结束。
       * 下一回合 `buildMessages()` 会重新读、重新建（行为不变，只是不跨回合驻留）。
       */
      this.releaseTurnCaches();
    }
  }

  /**
   * 释放**上下文窗口**缓存副本（回合结束时由 `run()` 的 `finally` 调用）。
   *
   * ## 守的缺陷（2026-12 独立审计的剩余 P0）
   *
   * `AgenticLoop` 是按会话复用的实例；`msgCache.llmMessages` 存的是**转换后的上下文窗口**，
   * `_lastRawMessagesForIteration` 存的是**窗口的原始消息**（两者都已被
   * `context-window.ts` 的字符预算封顶，不再是整会话）。它们原先只在下一条消息来了
   * 时被覆盖 —— 一个回合结束后（用户不再发消息），这份副本会一直挂在该实例上，
   * 直到下一次 `run()`。大会话 + 暂停发送 = 渲染进程长期驻留一份旧窗口。
   *
   * 回合内**不能**清：`buildMessages()` 建好缓存后，同一迭代的 `checkHasDocumentAttachment()`
   * 与相邻迭代都要复用它（`loop-message-read-dedupe.test.ts` 的 PERF-1 钉的就是这个）。
   * 所以清理点只有一个：`run()` 的 `finally`。
   */
  private releaseTurnCaches(): void {
    this._lastRawMessagesForIteration = null;
    this._lastRawMessagesWindowTotal = null;
    this.msgCache = null;
  }

  /**
   * F3.6: Generate a retrospective hint suggesting the user update AGENTS.md.
   * Only fires once per session to avoid nagging.
   */
  private getRetrospectiveHint(): string {
    if (this.retrospectiveSuggested || this.retrospectiveErrorCount < 2) return "";
    this.retrospectiveSuggested = true;
    return "\n\n💡 **回顾性建议**：检测到反复出错。考虑在项目的 `AGENTS.md` 中添加规则来避免此类问题，例如记录常见陷阱、正确的命令格式或编码规范。这有助于 AI 在未来的会话中避免同样的错误。";
  }

  /** Get a human-readable title for a tool call, used for step progress display */
  private getToolTitle(toolName: string): string {
    const titleMap: Record<string, string> = {
      read_file: "读取文件",
      write_file: "写入文件",
      edit_file: "修改文件",
      multi_edit_file: "批量修改文件",
      list_directory: "查看目录",
      search_code: "搜索代码",
      grep_search: "搜索代码",
      run_terminal_command: "执行命令",
      run_test: "运行测试",
      web_fetch: "获取网页",
      subagent: "委派子智能体", // 对标 DSH 工具名
      delegate_to_session: "委派会话",
      wait_for_delegation: "等待委派结果",
      query_session_result: "查询会话结果",
      list_sessions: "查看会话列表",
      cancel_delegation: "终止委派",
      create_file: "创建文件",
      delete_file: "删除文件",
      file_search: "搜索文件",
      todo_write: "更新任务",
      codebase_search: "搜索代码库",
      lsp: "代码导航",
      read: "读取文件",
      write: "写入文件",
      edit: "修改文件",
      multi_edit: "批量修改文件",
      glob: "查找文件",
      grep: "搜索内容",
      bash: "执行命令",
      tool_search: "加载工具",
      web_search: "网络搜索",
      install: "安装依赖",
      run: "运行程序",
      build: "构建项目",
      test: "运行测试",
    };
    return titleMap[toolName] || toolName;
  }

  /** 当前进行中步骤的标题（计划内取计划标题，计划外回退执行工具标题）。 */
  private currentStepTitle(): string {
    const plan = this.activePlan.plan;
    if (plan && plan[this.macroStep - 1]) {
      return plan[this.macroStep - 1].title;
    }
    return this.getToolTitle(this.lastExecToolName || "");
  }

  /**
   * update_plan 工具回调：把模型提交的插入操作应用到当前计划。
   * 成功返回 {ok:true, message}（message 含插入后完整计划，回给模型使其
   * 感知编号顺延）；失败返回 {ok:false, error}。
   */
  private applyPlanUpdate(op: PlanUpdateOp): { ok: true; message: string } | { ok: false; error: string } {
    const items = this.activePlan.plan ?? [];
    if (items.length === 0) {
      return { ok: false, error: "当前没有可更新的执行计划（仅对话任务进行中可用）。" };
    }
    const result = applyPlanUpdatePure(items, op, this.macroStep);
    if (!result.ok) return { ok: false, error: result.error };
    this.activePlan = { plan: result.items, total: result.items.length, fromLlm: this.activePlan.fromLlm };
    this.planDirty = true;
    // 第 65 波：真正的计划修订 —— 这是"任务层面往前走了一步"的可靠信号（停滞检测据此清零）
    this.planRevision++;
    console.log(
      `[AgenticLoop] Plan updated via update_plan (now ${result.items.length} steps):`,
      result.items.map((s) => s.title),
    );
    return { ok: true, message: result.message };
  }

  /**
   * 取"本轮助手消息在**消息存储**里的真实 id"（第 154 轮，O-28）。
   *
   * `fallback` 是引擎自造的 `msg-…`：只在落库方没接线 / 返回空串 / 抛错时使用
   * （子智能体与用例走的还是这条缺省路，行为与改前一致）。
   *
   * 为什么在**问的时候**才取、而不是在 run() 开头取一次：这个 id 由落库方在
   * "看到本轮 `start` 事件"时才生成（见 executor.ts / App.tsx），工具执行发生在
   * `start` 之后，所以此刻问到的就是本轮的真身。落库方若还没建行，
   * 它的回调会按需建行并返回 id（executor 的 `ensureAssistantMessage()`）。
   */
  private resolveMessageIdForTools(sessionId: string, fallback: string): string {
    const fn = this.config.resolveAssistantMessageId;
    if (!fn) return fallback;
    try {
      const id = fn(sessionId);
      return typeof id === "string" && id.length > 0 ? id : fallback;
    } catch (e) {
      /**
       * 落库方抛错**不许**拖垮回合：这里退回引擎自己的 id（回合照常跑完），
       * 但必须留痕 —— 静默退回正是"事件日志里的 id 又对不上"的复发形态。
       */
      console.warn("[AgenticLoop] resolveAssistantMessageId 回调抛错，本次退回引擎自造 id（事件里的 messageId 可能与消息行对不上）:", e);
      return fallback;
    }
  }

  private async *executeIteration(
    sessionId: string,
    assistantMsgId: string,
    apiMessages: any[],
    toolDefs: ToolDefinition[],
    cwd: string,
    systemPrompt: string,
    /**
   * 本轮追加到 system 消息尾部的**窗口内稳定**内容（按压缩窗口冻结的 deferred 工具目录）。
     *
     * 为什么必须由调用方传进来、而不能像原来那样写 `apiMessages[0].content += …`：
     * `apiMessages[0]` 在真实会话里不是 system 消息 —— **system 消息是在本函数里
     * 单独构造的**（见下面 `request.messages[0]`），`messagesToLLMMessages` 还会
     * 明确丢掉 system 行。所以那个判据恒假，注入曾经是死代码。
     */
    extraSystemPrompt = "",
    /**
     * 提示缓存断点 2 的锚点：稳定前缀最后一条消息的 id（由 `run()` 算，见
     * `promptCacheAnchorId`）。这里只把它转交给请求（`LLMRequest.promptCache`）——
     * **不改消息文本/顺序/角色**，也不在这里判断开关（开关在
     * `llm/prompt-cache.ts::isPromptCacheEnabled`，只有 Anthropic 协议消费它）。
     */
    promptCacheAnchorId?: string,
  ): AsyncGenerator<LoopEvent, void, unknown> {
    let currentText = "";
    let currentToolCalls: StreamingToolCall[] = [];
    let finishReason = "stop";
    let reasoningReceived = false;
    let usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    try {
      // Vision Proxy: process image blocks before sending to LLM
      const visionProxy = this.getVisionProxy();
      const visionResult = await visionProxy.processMessages(
        apiMessages,
        this.config.model || this.provider.id,
        this.provider.id,
      );
      if (visionResult.visionUsed) {
        console.log(`[AgenticLoop] Vision proxy used: ${visionResult.visionModel} via ${visionResult.visionProvider}`);
        yield {
          type: "llm_status",
          status: "connecting",
        } as any;
      }
      /**
       * Native-vision routes send image blocks verbatim, so a long conversation
       * with many user images can replay a very large base64 body and hit the
       * provider's 413 limit.  Apply a request-only budget after the vision
       * proxy: non-vision routes have already turned images into text, while
       * native-vision routes drop only the oldest images over budget.  Stored
       * history and the UI remain unchanged.
       */
      const imageBudget = applyRequestImageBudget(visionResult.messages);
      if (imageBudget.omittedImages > 0) {
        console.warn(
          `[AgenticLoop] Request image payload exceeded budget; omitted ${imageBudget.omittedImages} oldest image(s) from this request (history unchanged).`,
        );
      }
      const processedMessages = imageBudget.messages;

      /**
       * 计划上下文**不再拼进 system 前缀**（第 ? 波：前缀缓存 / KV cache 稳定性）。
       *
       * 原实现是 `const baseSystemPrompt = systemPrompt + "\n\n" + planContext`，
       * 而 `planContext = renderPlanSection(this.activePlan.plan, this.macroStep)`
       * 在**同一轮**里就会变：
       * - `macroStep` 在 `run()` 消费本迭代事件时推进（tool_start 分支的
       *   `this.macroStep++`），于是第 N+1 次迭代渲染出的计划段与第 N 次不同；
       * - `this.activePlan.plan` 会被 `update_plan` 工具改写（插入/追加步骤）。
       *
       * 结果：`messages[0]` 在同一轮的第 1 次与第 2 次请求之间就变了 ⇒ provider 的
       * 前缀缓存（DeepSeek KV cache，命中价约为未命中的 1/4）整段失效 ——
       * 这正是 `dsh-d5-prefix-cache-stability.test.ts` 守的那条判据，只是它当时
       * 只覆盖了**跨轮**（时间戳），没覆盖**同轮跨迭代**。
       *
       * 现在计划段作为**独立的尾部 user 消息**注入（与 time-context / goals /
       * surface notice 同一形态，见 `run()` 里 `plan-context-*` 那段），
       * 每轮重新渲染 ⇒ 模型看到的信息只增不减，稳定前缀逐字节不变。
       */
      const effectiveSystemPrompt = appendVolatileAppendix(systemPrompt, extraSystemPrompt);

      const request: LLMRequest = {
        model: this.config.model || this.provider.id,
        messages: [
          { id: "system", role: "system", content: effectiveSystemPrompt },
          ...processedMessages,
        ],
        tools: toolDefs.length > 0 ? toolDefs : undefined,
        temperature: this.config.temperature,
        /**
         * 只有调用方显式配置了输出上限才发送；未配置时不带这个字段。
         * provider 会再合并用户全局设置（`codem-settings.maxTokens`），
         * 两者都没有就完全省略 `max_tokens`，交给模型自身的服务端上限。
         */
        ...(this.config.maxOutputTokens ? { maxTokens: this.config.maxOutputTokens } : {}),
        /**
         * 提示缓存断点 2 的锚点（只被 Anthropic Messages 协议消费）：
         * 稳定前缀最后一条消息的 id。**不影响消息内容**，只让 `cache_control`
         * 落在正确的 block 上（易变尾部不加断点）。
         */
        ...(promptCacheAnchorId
          ? { promptCache: { stablePrefixLastMessageId: promptCacheAnchorId } }
          : {}),
        stream: true,
        abortSignal: this.abortController!.signal,
        // E2: Pass reasoning effort to LLM
        reasoningEffort: this.config.reasoningEffort,
      };

      // R3-3.7: Request header tracking — use dedicated module for fingerprint + change detection
      const { trackRequestHeader, computeHeaderFingerprint } = await import("./request-header");
      const currentHeader = {
        model: request.model,
        systemPromptLength: systemPrompt.length,
        toolCount: toolDefs.length,
        temperature: request.temperature || 1.0,
        reasoningEffort: (request as any).reasoning_effort,
      };
      const headerChange = trackRequestHeader(sessionId, currentHeader);
      if (headerChange) {
        debugLog("agent-loop", `Request header changed: ${headerChange.reason} — prefix cache may miss`);
      }
      this.lastRequestHeader = computeHeaderFingerprint(currentHeader);

      // Stream events directly - no collection, real-time yielding
      /**
       * ★ 第 185 波（复审 I-4）：**重试参数读面板配置**（同一个 `RetryExecutor` 单例）。
       *
       * 改前是 `const maxRetries = 3;` + `1000 * retryCount` 两处硬编码 ⇒ 面板里的
       * 「最大重试次数 / 基础延迟 / 退避倍数 / 最大延迟 / 遵守 Retry-After / 总超时」
       * 六个字段对 LLM 重试**零影响**。现在逐条接上（`getDelay` 是执行器的唯一实现，
       * 不再在循环里重写一份退避公式）。
       */
      const retryCfg = this.retryExecutor.getConfig();
      const maxRetries = Math.max(1, retryCfg.maxAttempts);
      const retryStartedAt = Date.now();
      let retryCount = 0;
      let success = false;
      /**
       * 水位/最终请求对齐：解析本次请求的**有界窗口**（见 `resolveRequestContextWindow`）。
       * 放在重试循环外 —— 同一次迭代的所有重试发的是同一份 messages，窗口不必重复解析。
       * 这条路径**绝不**再 `listVisibleMessages` / `listMessages`（那会物化整份会话）。
       */
      const requestContextWindow = await this.resolveRequestContextWindow(
        sessionId,
        processedMessages,
      );

      while (!success && retryCount < maxRetries) {
        try {
          // Emit "connecting" state BEFORE calling provider.stream().
          // The fetch() happens inside provider.stream() on first iteration
          // of the async generator — this is where it can hang if the server
          // is unresponsive. The user sees "正在连接 AI 服务器..." and can
          // cancel via the ■ button at any time.
          debugLog("agent-loop", `Iteration ${this.state.iteration}: calling LLM (attempt ${retryCount + 1}/${maxRetries}), messages: ${apiMessages.length}, tools: ${toolDefs.length}`);
          /**
           * **第 132 波时延归因**：把"首字节等待（TTFT）"与"整段流式"分开记 ✓。
           *
           * 为什么要分开：246 的时延是对手的 1.47× ✗，而工具落库间隔≈0 ✓
           * ⇒ 要么是**应用在调模型前自己花的时间** ✗，要么是**模型本身**（首字节 / 解码）✗。
           * `llmReqT0 → 首事件` 是"连接 + 首字节（含 prompt 预填）"✓；
           * `首事件 → 流结束` 是"生成（含思考）"✓。两者对着看就知道该优化谁 ✓。
           */
          const llmReqT0 = Date.now();
          let llmFirstEventAt = 0;
          /**
           * 水位/最终请求对齐：记录本次请求的**有界窗口**（不是整份会话）与 system/tools；
           * 响应 usage 到达后再补真实 promptTokens（见 usage 分支）。
           *
           * ★ 2026-12：这里原来是 `MessageStorage.listVisibleMessages(sessionId)` ——
           *   每次请求前把整份会话物化一遍（`listMessages().filter(!hidden)`），
           *   长会话上正好抵消掉 `buildMessages` 的有界窗口。现在用
           *   `resolveRequestContextWindow()` 复用同一份窗口，并按请求实际包含的消息裁剪；
           *   窗口只覆盖尾部时 `visibleScope=window`，水位不会拿它冒充整会话。
           */
          try {
            recordRequestContext({
              sessionId,
              visibleIds: requestContextWindow.ids,
              visibleFingerprint: requestContextWindow.fingerprint,
              visibleScope: requestContextWindow.scope,
              visibleTotal: requestContextWindow.total,
              contextWindow: getTokenTracker().getContextWindow() || 0,
              systemPrompt: effectiveSystemPrompt,
              tools: toolDefs,
              model: this.config.model || this.provider.id,
            });
          } catch {
            /* 快照失败不影响请求本身；水位会退回估算 */
          }
          yield { type: "llm_status", status: "connecting" };
          let firstEventReceived = false;

          for await (const event of this.provider.stream(request)) {
            if (!firstEventReceived) {
              llmFirstEventAt = Date.now();
              firstEventReceived = true;
              // First byte received — connection is alive, now streaming
              yield { type: "llm_status", status: "streaming" };
            }
            switch (event.type) {
              case "text_delta":
                currentText += event.text;
                yield { type: "text_delta", text: event.text };
                break;

              case "reasoning_delta":
                reasoningReceived = true;
                yield { type: "reasoning_delta", text: event.text };
                break;

              case "tool_use_start":
                const tc: StreamingToolCall & { rawArgs?: string } = {
                  id: event.id,
                  name: event.name,
                  input: {},
                  status: "pending",
                  rawArgs: "",
                };
                currentToolCalls.push(tc);
                // Don't yield tool_start yet — wait for input to be parsed at tool_use_end
                break;

              case "tool_use_delta":
                const existing = currentToolCalls.find((t) => t.id === event.id);
                if (existing) {
                  (existing as any).rawArgs = ((existing as any).rawArgs || "") + event.input;
                }
                break;

              case "tool_use_end":
                const ended = currentToolCalls.find((t) => t.id === event.id);
                if (ended) {
                  // Prefer provider-parsed input if available
                  if (event.input && Object.keys(event.input).length > 0) {
                    ended.input = event.input;
                  } else if ((ended as any).rawArgs) {
                    // Fallback: parse from rawArgs accumulated via tool_use_delta
                    try {
                      ended.input = JSON.parse((ended as any).rawArgs);
                    } catch (parseErr: any) {
                      // 第 66 波：**删掉了"正则抽 path/content"的兜底**。
                      // 那段兜底在截断场景下会抽出 `content: ""`（因为结尾引号还没生成），
                      // 于是 write 会拿着空内容执行 —— 轻则写出空文件，重则把已有文件清空。
                      // 正确做法：把"参数不可用"这件事标出来，由后面的执行前检查拒绝执行并给出指引。
                      const raw = (ended as any).rawArgs as string;
                      (ended as any).argsError = parseErr?.message || String(parseErr);
                      (ended as any).argsRawLength = raw.length;
                      console.error(
                        `[AgenticLoop] Tool args are not valid JSON for ${ended.name} (${raw.length} chars) — 拒绝执行并引导分块:`,
                        (ended as any).argsError,
                        "…tail:",
                        raw.slice(-120),
                      );
                    }
                  } else if ((event as any).argsParseError) {
                    // 第 66 波（审计补）：provider 报了解析失败、而循环这边**没有 rawArgs 可重试**
                    // （例如 provider 只发了 tool_use_end）。此时绝不能带着空参数执行 ——
                    // 把这层错误原样接住，交给后面的"拒绝执行"分支。
                    (ended as any).argsError = (event as any).argsParseError;
                    (ended as any).argsRawLength = (event as any).rawLength ?? 0;
                  }
                  // Yield tool_start NOW with fully parsed input — preserves LLM output order
                  yield { type: "tool_start", toolCall: ended };
                }
                break;

              case "usage":
                if (event.usage) usage = event.usage;
                break;

              case "end":
                finishReason = event.finishReason;
                // 第 68 波：把本轮的结束原因写到循环状态里 —— 主循环的"要不要停"判断要用
                // （provider 的 end 事件不会向上游 yield，本地变量跨迭代拿不到）
                this.state.lastFinishReason = finishReason;
                // DSH-style EMPTY_RESPONSE: 模型以 stop 结束但没有任何输出
                // （无文本 / 无推理 / 无工具调用）是退化完成——静默结束 turn
                // 会让用户什么都看不到。抛出错误走既有重试路径，重试耗尽后
                // 结构化失败上报。绝不猜测用户意图或伪造 user 消息。
                if (
                  finishReason === "stop" &&
                  currentText.length === 0 &&
                  currentToolCalls.length === 0 &&
                  !reasoningReceived
                ) {
                  throw new Error("EMPTY_RESPONSE: model returned a completed response with no content");
                }
                /**
                 * ★ 第 184 波（审计修复）：**"连接被半途掐断"不许算完成**。
                 *
                 * `provider.stream()` 现在用协议终止符 `[DONE]` 区分两种情况；没见过 `[DONE]`
                 * 就结束时它发 `finishReason: "error"`（`provider.ts` 的 fallback 注释里有完整取证）。
                 * 但如果循环这边不理会这个值，用户**照样**看到"任务完成"、用量记 0 ——
                 * 那就只是把一个谎从 provider 挪到循环里。
                 *
                 * 所以这里与 `EMPTY_RESPONSE` **走同一条路**：抛出 ⇒ 交给既有重试；
                 * 重试耗尽后由结构化失败上报（而不是宣称完成）。半个回答被当成完整回答，
                 * 与"没回答却说完成了"一样糟。
                 */
                if (finishReason === "error") {
                  throw new Error(
                    "INCOMPLETE_STREAM: the provider stream ended without a completion marker " +
                      "(no [DONE] and no finish_reason) — the response may be cut off",
                  );
                }
                break;

              case "heartbeat":
                // P-OPT3: SSE comment heartbeat — reset idle timer
                // DeepSeek sends `: keep-alive` during long reasoning.
                // This event keeps the stream alive without hard timeout kills.
                this.lastStreamActivity = Date.now();
                break;

              case "error":
                yield { type: "tool_error", toolCall: { id: "", name: "", input: {}, status: "error" }, error: event.error };
                break;
            }
          }
          /**
           * ★ 第 41 波：**取走这一段的"消息行写"账** ✓（`takeMessageWriteStats` **取走即清零** ✓）。
           *
           * 位置要求同 §6 第 1 条 ✓：紧贴下面那行 `llm timing` ✓（同一段窗口 ✓），
           * 且解析失败时**不抛** ✓（留档设施不该影响任务 ✓，与 `recordLoopStop` 同一条纪律 ✓）。
           */
          const msgWriteStats = (() => {
            try {
              return MessageStorage.takeMessageWriteStats();
            } catch {
              return { calls: 0, ms: 0, maxMs: 0 };
            }
          })();
          /**
           * ★ 第 45 波：**这一段里 `saveMessages` 花了多少** ✓（只记不判 ✓）。
           * 为什么要有它：按轮残差量到"客户侧簿记 ≈1303s（占跨度 21%）"✓，
           * 而 `saveMessages` 是其中最大的嫌疑（2945 次 / 11172 条 ✓）—— 但**那是推的** ✗，
           * 这一步把它变成数字 ✓（与 `msgw=` 同一手法 ✓）。
           * ⚠️ 账在 `core/storage/persist-stats.ts` ✓（core，不依赖 UI ✓），store 写入、这里取走 ✓。
           */
          const saveStats = (() => {
            try {
              return takeSaveStats();
            } catch {
              return { calls: 0, msgs: 0, ms: 0, maxMs: 0 };
            }
          })();
          /**
           * 一轮模型调用的时延拆分（第 132 波）：`TTFT`（连接+首字节/预填）与 `生成`（含思考）✓。
           * 只在 `codem-debug=agent-loop` 时输出 ✓。
           */
          debugLog(
            "agent-loop",
            `llm timing iter=${this.state.iteration}: TTFT=${llmFirstEventAt ? llmFirstEventAt - llmReqT0 : -1}ms`,
            `stream=${llmFirstEventAt ? Date.now() - llmFirstEventAt : -1}ms`,
            `total=${Date.now() - llmReqT0}ms`,
            /** 第 179 波：**从"上下文重建开始"到"真正发请求"** ✓ = 每轮的非模型开销之一 ✓。 */
            `ctx=${this.lastBuildMessagesAt ? llmReqT0 - this.lastBuildMessagesAt : -1}ms`,
            /**
             * 第 182 波：把 `ctx` 一刀切成两段 ✓ ——
             * `tail` = 重建**内部**从"日志点"到"返回" ✓；`prep` = 返回**之后**到发请求 ✓。
             * 二者之和恒等于 `ctx` ✓（可自校 ✓）。
             */
            `tail=${this.lastBuildReturnAt && this.lastBuildMessagesAt ? this.lastBuildReturnAt - this.lastBuildMessagesAt : -1}ms`,
            `prep=${this.lastBuildReturnAt ? llmReqT0 - this.lastBuildReturnAt : -1}ms`,
            /** 第 179 波：**上一轮工具执行/收尾的耗时** ✓（上一次迭代结束到这一次开始 ✓）。 */
            `work=${this.lastIterationEndAt ? llmReqT0 - this.lastIterationEndAt : -1}ms`,
            /**
             * ★ 第 41 波：**这一段里"消息行的写"花了多少** ✓（目标② 的嫌疑 ✓，只记不判 ✓）。
             *
             * 为什么放在这一行里 ✗→✓：`stream=` 量的是"首字节 → 流结束" ✓，而
             * `executor` 是**在两次 yield 之间**写消息行的 ✓ ⇒ 那笔开销**就在 `stream` 里面** ✓，
             * 却与"模型真在生成"混在一起 ✗（已有数据分不开 ✓，见 `takeMessageWriteStats` 的说明 ✓）。
             * 取走即清零 ✓ ⇒ 每个 `iter` 报的就是"这一段窗口里的账" ✓。
             *
             * ⚠️ 格式刻意**用空格分隔、不带斜杠** ✓ —— 既有的侧车解析器认的是
             * `名字=数字ms?` ✓（`_codem-repo-eval.mjs::parseLlmTiming` ✓），
             * 写斜杠会让三个数变成一个不可解析的串 ✗。
             */
            `msgw=${msgWriteStats.calls} msgwms=${msgWriteStats.ms} msgwmax=${msgWriteStats.maxMs}`,
            /**
             * ★ 第 45 波：**`saveMessages` 的账** ✓（`save=<次数> savemsgs=<条数> savems=<毫秒>` ✓）。
             * 格式与 `msgw=` 同一口径 ✓（空格分隔、`名字=数字ms?` ✓，既有侧车解析器认得 ✓）。
             */
            `save=${saveStats.calls} savemsgs=${saveStats.msgs} savems=${saveStats.ms} savemax=${saveStats.maxMs}`,
          );
          success = true;
          this.state.lastIterationTextChars = currentText.length;
          debugLog("agent-loop", `Iteration ${this.state.iteration}: LLM stream ended. finishReason: ${finishReason}, toolCalls: ${currentToolCalls.length}, text length: ${currentText.length}`);
          // 第 68 波：非正常结束原因要**默认可见**（debugLog 默认静默，出问题时控制台什么都没有）。
          // 用户报"任务又中断了"时，控制台里唯一线索就是 finish_reason —— 现在一眼能看出来。
          if (finishReason !== "stop" && finishReason !== "tool_use") {
            console.warn(
              `[AgenticLoop] 本轮结束原因 finish_reason=${finishReason}` +
                (finishReason === "length" ? "（达到单次输出上限，回复被截断）" : "") +
                ` — iteration ${this.state.iteration}, text ${currentText.length} chars, tool calls ${currentToolCalls.length}`,
            );
          }
        } catch (retryError: any) {
          retryCount++;
          console.error(`[AgenticLoop] Iteration ${this.state.iteration}: LLM stream error (attempt ${retryCount}/${maxRetries}):`, retryError.name, retryError.message);
          // 第 69 波：**不要对确定性错误白重试**。
          // 事故现场：上下文超限的 400 被重试 3 次（每次必然失败、还各带一次 1M token 请求），
          // 而真正该做的事（反应式压缩）压根没被触发。溢出错误直接抛给外层走压缩路径。
          if (isContextOverflowError(retryError.message)) {
            console.warn(`[AgenticLoop] 上下文溢出错误（不重试，交给压缩路径）: ${retryError.message?.slice(0, 160)}`);
            throw retryError;
          }
          const retryClass = classifyError(retryError);
          if (!retryClass.isRetryable) {
            console.warn(`[AgenticLoop] 不可重试的错误（4xx 客户端错误），立即失败: ${retryError.message?.slice(0, 160)}`);
            throw retryError;
          }
          if (retryCount >= maxRetries || retryError.name === "AbortError") {
            throw retryError;
          }
          // 对标 DSH resetForRetry：重试前清空已累积的文本/推理/工具调用状态。
          // 若不清理，第一轮失败前 yield 给前端的部分文本会残留在
          // streamBuffer（App.tsx 100ms 批量 flush），重试流的文本再 append
          // 到同一条消息 → 同迭代内整段重复（与首词重复同源的「多通道累积」）。
          currentText = "";
          reasoningReceived = false;
          currentToolCalls.length = 0;
          /**
           * ★ 第 185 波（复审 I-4）：**等待时长由面板配置决定**。
           * `getDelay` 是 `RetryExecutor` 的唯一实现：有 `Retry-After` 且
           * `respectRetryAfter` 为真时优先用它，否则按 `baseDelay × multiplier^attempt`
           * 指数退避并夹到 `maxDelay`。
           */
          const retryDelay = this.retryExecutor.getDelay(retryCount - 1, retryClass.retryAfter);
          /**
           * 总预算（**墙钟**）——与 `retry.ts:329` 同一条规则：等待完就超预算的话，
           * 不如现在就把最后一次错误抛出去。不接这一条，"总超时"就还是摆设。
           */
          const retryElapsed = Date.now() - retryStartedAt;
          if (retryElapsed + retryDelay > retryCfg.totalTimeout) {
            /*
             * O-41 / RETRY-BUDGET-2（第 191 波）：与 `retry.ts` 同一条规则、同一个上报区域 ——
             * 预算用尽必须用户可见（旧形态只有 console.warn，打包版里用户看不到）。
             */
            reportActionFailure(
              "loop.retryBudget",
              new Error(
                `重试预算已用尽：已耗时 ${Math.round(retryElapsed / 1000)}s + 下次等待 ${Math.round(retryDelay / 1000)}s > 预算 ${Math.round(retryCfg.totalTimeout / 60000)} 分钟 —— 不再重试`,
              ),
              `已重试 ${retryCount} 次（上限 ${maxRetries}），最后一次错误：${
                retryError.message?.slice(0, 200) ?? String(retryError).slice(0, 200)
              }`,
              {
                title: "重试预算已用尽",
                consequence:
                  "这一回合没有完成（最后一次错误已如实抛出）。可在「设置 → 重试」里调小单次等待或次数，然后重发。",
              },
            );
            console.warn(
              `[AgenticLoop] 重试预算已用尽（已耗时 ${retryElapsed}ms + 下次等待 ${retryDelay}ms > 预算 ${retryCfg.totalTimeout}ms）—— 不再重试，抛出最后一次错误`,
            );
            throw retryError;
          }
          yield { type: "retry", attempt: retryCount, delay: retryDelay, error: retryError.message, errorType: retryError.name || null };
          /**
           * 等待必须**可被 ■ 打断**：接线之后 `maxDelay` 由用户配置（默认 5 分钟），
           * 一个不可中断的 `setTimeout` 会让"停止"在这段时间里完全没反应。
           */
          await new Promise<void>((resolve) => {
            const signal = this.abortController?.signal;
            if (signal?.aborted) {
              resolve();
              return;
            }
            let timer: ReturnType<typeof setTimeout> | null = null;
            const onAbort = () => {
              if (timer !== null) clearTimeout(timer);
              resolve();
            };
            timer = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            }, retryDelay);
            signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
      }
    } catch (error: any) {
      console.error(`[AgenticLoop] executeIteration error (iteration ${this.state.iteration}):`, error?.name, error?.message, error?.stack);
      if (error.name === "AbortError") {
        // Check if this abort was caused by immediate guidance injection
        if (this.guidanceInterrupt) {
          console.log(`[AgenticLoop] AbortError from guidance interrupt — will continue to next iteration`);
          this.guidanceInterrupt = false;
          return;
        }
        return;
      }

      // 第 69 波：溢出识别改成**语义匹配**（DeepSeek 的 wording 是 "maximum context length is ..."，
      // 旧的 `prompt_too_long` / `context_length_exceeded` 一个都不含 → 反应式压缩从未触发过）
      if (isContextOverflowError(error.message)) {
        // 已经压缩过太多次还放不下 → 明确告诉用户怎么办，别静默死掉
        if (this.state.consecutiveCompactions >= MAX_CONSECUTIVE_COMPACTIONS) {
          recordLoopStop(sessionId, "context_overflow", {
            consecutiveCompactions: this.state.consecutiveCompactions,
            message: error.message?.slice(0, 300),
          });
          yield { type: "text_delta", text: `\n\n${describeContextOverflow(error.message)}` };
          const overflowResult = this.finishWithNudges({ type: "stop", reason: "context_overflow", usage: this.state.totalUsage });
          if (this.config.memoryEnabled && this.config.onTurnComplete) {
            try { this.config.onTurnComplete(this.state.totalUsage); } catch (e) { console.warn("[agentic-loop.ts]", e) }
          }
          yield { type: "end", result: overflowResult };
          return;
        }
        if (this.config.enableReactiveCompaction) {
          yield { type: "compaction_start" };
          /**
           * P0-3：**第二条压缩触发路径**（请求因超长失败后的反应式压缩）同样要先问换段。
           *
           * 只接第一条会留下一个静默缺口：门禁开着时，反应式路径仍会去压缩 ——
           * 于是同一次超长事件里既可能换段又可能压缩，行为取决于先走到哪条路。
           * 两条路共用 `trySwitchSegment`（含开关判断）与同一套收尾语义。
           */
          const switchOutcome = await this.trySwitchSegment(sessionId);
          const compacted = switchOutcome.switched
            ? (switchOutcome.removed ?? 0)
            : await this.compactMessages(sessionId);
          yield {
            type: "compaction_end",
            messagesRemoved: compacted < 0 ? 0 : compacted,
            skipped: compacted < 0,
            skipReason: compacted < 0 ? skipReasonFor(compacted) : undefined,
          };
          if (compacted === -4) {
            /*
             * ★ 全量审计（中低）：这条分支**不再自己自增** ——
             * 本路径末尾本来就会 `consecutiveCompactions++`（压缩确实跑过），
             * 我上一版在这里再加一次 ⇒ 一次 -4 记 2 ⇒ 熔断上限实际按一半触发。
             */
          } else if (compacted < 0) {
            /* 被跳过（同一会话已有压缩在跑）⇒ 什么都不算，等下一轮重试 */
            return;
          }
          // P2-C: Clear stale caches on reactive compaction too
          this.readCache?.clear();
          this.writeCache?.clear();
          this.observationCache.clear();
          this.msgCache = null;
          TranscriptCache.clear();

          // After compaction, the main loop will rebuild messages and retry.
          // We return from executeIteration so the main while loop continues.
          // Set a flag so the main loop knows we compacted and should retry.
          /* ★ 全量审计：这句是**死写入**（下一轮开头必被重算覆盖）⇒ 删掉，别让注释撒谎 */
          this.state.compactedThisIteration = true;
          this.state.consecutiveCompactions++;
          return;
        }
        /**
         * 第 86 波（静默终止）：反应式压缩被关掉时，上下文溢出原来直接 `return;` ——
         * 既没有文本、也没有事件，用户看到的是"助手突然不说话了"，也不知道原因。
         * 现在与"压缩次数用尽"走同一套可见路径：写一条说明 + 记录停止原因。
         */
        recordLoopStop(sessionId, "context_overflow", {
          reactiveCompactionDisabled: true,
          message: error.message?.slice(0, 300),
        });
        yield {
          type: "text_delta",
          text:
            `\n\n${describeContextOverflow(error.message)}` +
            `\n\n（本次**没有自动压缩**：设置里关闭了「反应式压缩」。请开启它后重试；或换一个上下文更大的模型。）`,
        };
        yield {
          type: "end",
          result: this.finishWithNudges({ type: "stop", reason: "context_overflow", usage: this.state.totalUsage }),
        };
        return;
      }

      this.state.consecutiveErrors++;
      this.state.lastError = error.message;
      /**
       * 走到这里 = **最终失败**：内层 `while (!success && retryCount < maxRetries)`
       * 的重试已经在上面全部用掉（可重试错误会被内层 catch 拦住继续重试，
       * 根本走不到这里），或者这个错误压根不可重试（4xx）。
       * 因此这里是置位失败标志的**唯一正确位置** —— 「重试后成功」不会经过这里，
       * 也就不会被误报成失败。
       */
      this.state.lastIterationError = error.message;
      yield { type: "tool_error", toolCall: { id: "", name: "", input: {}, status: "error" }, error: error.message };
      // DSH-style: 结构化失败上报 — 失败必须对用户可见，绝不静默结束 turn。
      // 空 toolCall 的 tool_error 在 UI 上不可见（没有对应 tool call 可标记），
      // 因此同时输出文本，让用户看到发生了什么而不是"发消息不回复"。
      yield {
        type: "text_delta",
        text: `\n\n⚠️ **LLM 调用失败**（iteration ${this.state.iteration}）：${error.message}\n\n将自动重试，若连续失败会停止。如果长时间无响应，请检查 LLM 服务状态或点击 ■ 停止。`,
      };

      // R3-4.2: Generate postmortem report on critical errors
      try {
        const { generatePostmortem } = await import("./postmortem");
        await generatePostmortem(sessionId, error.message);
      } catch (pmErr) {
        // Non-critical — postmortem is best-effort
      }
      return;
    }

    // Text content is handled by App.tsx via text_delta events
    // No need to write to database here

    // ===== Single-response deduplication =====
    // DSH-style: 不再需要 spawn_subagent + wait_for_subagent 同轮次防护。
    // 新的 subagent 工具默认后台运行，不需要 wait_for。
    // 保留 delegate_to_session + wait_for_delegation 的同轮次防护。
    const seenReadPaths = new Set<string>();
    const seenWaitTaskIds = new Set<string>();
    const dedupedToolCalls: typeof currentToolCalls = [];
    const duplicateToolCalls: typeof currentToolCalls = [];

    // P5: Cross-session delegation two-step enforcement (subagent 已移除)
    const hasDelegateInResponse = currentToolCalls.some(tc => tc.name === "delegate_to_session");
    if (hasDelegateInResponse) {
      const delegationWaitCalls = currentToolCalls.filter(tc => tc.name === "wait_for_delegation");
      if (delegationWaitCalls.length > 0) {
        console.warn(`[AgenticLoop] P5: Rejected ${delegationWaitCalls.length} wait call(s) in same response as delegate — task IDs not available yet`);
        for (const wtc of delegationWaitCalls) {
          yield {
            type: "tool_error",
            toolCall: wtc,
            error: "Cannot wait_for_delegation in the same response as delegate_to_session — the task IDs are not available until the delegate results return. Send delegate_to_session calls first, then in your NEXT response use the returned task IDs to call wait_for_delegation.",
          };
        }
        currentToolCalls = currentToolCalls.filter(tc => tc.name !== "wait_for_delegation");
      }
    }

    // 第 62 波：这行日志原先只打印 task_id / path，于是 bash 一律显示成 `bash("")` ——
    // 用户贴日志排查"原地打转"时，恰恰是最需要看到命令的那一刻看不见命令。
    // 现在把 command 也带出来（截断），并把重复调用的次数一起打出来。
    const describeCall = (tc: StreamingToolCall) => {
      const input: any = tc.input ?? {};
      const arg = input.task_id ?? input.path ?? input.command ?? input.query ?? "";
      const text = typeof arg === "string" ? arg.replace(/\s+/g, " ").slice(0, 120) : JSON.stringify(arg ?? "");
      return `${tc.name}(${JSON.stringify(text)})`;
    };
    console.log(`[AgenticLoop] Single-response dedup: ${currentToolCalls.length} tool calls in this response: [${currentToolCalls.map(describeCall).join(", ")}]`);

    // ===== 第 66 波：参数不可用的调用**一律不执行** =====
    // 事故：模型一次 write 一个 6–10KB 脚本 → 参数 JSON 在输出上限处被截断 →
    // 旧逻辑降级成空参数继续执行（`write(content:"")`），模型还看不出原因、反复重试。
    // 这里改成：拒绝执行 + 给一句**可操作的**指引（分块写入），并落一条结构化事件便于统计。
    {
      const broken = currentToolCalls.filter((tc) => (tc as any).argsError);
      if (broken.length > 0) {
        for (const tc of broken) {
          const rawLen = (tc as any).argsRawLength ?? 0;
          console.error(`[AgenticLoop] Refusing to execute ${tc.name}: tool arguments were not valid JSON (${rawLen} chars)`);
          recordLoopStop(sessionId, "args_truncated", { tool: tc.name, rawLength: rawLen, error: (tc as any).argsError });
          yield {
            type: "tool_error",
            toolCall: tc,
            error: buildUnparsableArgsError(tc.name, rawLen, (tc as any).argsError, finishReason),
          };
        }
        currentToolCalls = currentToolCalls.filter((tc) => !(tc as any).argsError);
      }
    }

    // ===== 第 70 波（fail closed）：被输出上限截断的回复里，**一个工具调用都不执行** =====
    //
    // 第 67 波只做了「先执行、再提示核对完整性」，而注释自己就承认「我们不能证明它完整」。
    // 那条路是错的：流式参数由 provider 侧**尽力而为**地收尾，一个被切在半截的 `write`
    // 能解析、能校验、于是**照旧执行** —— 半个文件被写下去，还报告成成功。
    //
    // 现在的判据：这条回复是**被输出上限截断**的（`finish_reason=length`）⇒
    // 其中任何一个工具调用的参数都**无法证明完整**，所以整批拒绝执行
    // （对标 Pi Agent Harness `failToolCallsFromTruncatedMessage`），
    // 每个调用各报一条**结构化失败**（`isError: true` 由执行器的错误路径统一落）+
    // 一句可操作的指引（分块写入 / 拆小 / 原样重发会被守卫拦下）。
    //
    // 为什么整批而不是只拦内容型工具：只有**最后一个**调用能被证明是"被切的那个"，
    // 其余调用同样无法证明完整；而 `bash` 的命令被切断同样危险
    // （`rm -rf /some/dir` 截成 `rm -rf /`），只读工具用残缺路径也会读到错东西。
    // 代价是多花一轮让模型重发整批调用 —— 与"静默写下半截文件"相比这个代价是划算的。
    //
    // 与「第 66 波」（参数 JSON 解析失败）**互补**：那里连 JSON 都不是，
    // 这里 JSON 合法但无法证明完整。两条路都拒绝执行，文案不同。
    if (finishReason === "length") {
      const refusedCalls = currentToolCalls;
      if (refusedCalls.length > 0) {
        console.warn(
          `[AgenticLoop] Response hit the output limit (finish_reason=length) — refusing to execute ` +
            `${refusedCalls.length} tool call(s) whose arguments cannot be proven complete`,
        );
        recordLoopStop(sessionId, "output_truncated", {
          phase: "refused-tool-calls",
          toolCalls: refusedCalls.length,
          contentBearingCalls: refusedCalls.filter((tc) => isContentBearingTool(tc.name)).length,
        });
        for (const tc of refusedCalls) {
          const message = buildTruncatedToolCallError(tc.name);
          /**
           * 失败要**显式声明**，不能只靠文本（这是第 84 波以来的仓库契约：
           * 「把失败写在 output 里」不等于成功）。`isError` 是给分类器/上层的机器可读标记，
           * `status: "error"` 让调用对象自己就带着失败状态（而不是等 UI 去猜）。
           */
          tc.status = "error";
          tc.error = message;
          (tc as { isError?: boolean }).isError = true;
          yield {
            type: "tool_error",
            toolCall: tc,
            error: message,
          };
        }
        currentToolCalls = [];
      }
    }
    for (const tc of currentToolCalls) {
      const isRead = tc.name === "read" || tc.name === "read_file";
      const filePath = tc.input?.path || tc.input?.file_path;
      if (isRead && filePath && typeof filePath === "string") {
        // 去重键必须包含 offset/limit：同 path 不同 range 是两次不同读取
        // （与 readCache 的 offset/limit 区分一致），否则模型先读全文再读
        // 特定片段时第二个 read 会被误判为重复而跳过。
        const readOffset = typeof tc.input?.offset === "number" ? tc.input.offset : 1;
        const readLimit = typeof tc.input?.limit === "number" ? tc.input.limit : 2000;
        /**
         * 第 116 波：**行号开关也必须进去重键**。
         *
         * 与读缓存是同一个坑的两处（那处已在 `readCache` 修掉，行为判据 RT-12）：
         * 同一个响应里先 `read(path)`、再 `read(path, { line_numbers: true })`，
         * 若键里只有 path/offset/limit，第二次会被判成"同一响应里的重复调用"而**跳过** ——
         * 模型要的带行号版本永远拿不到，而它会以为自己已经看过了。
         */
        const readNumbering = tc.input?.line_numbers === true ? "n" : "p";
        const readKey = `${filePath}|${readOffset}|${readLimit}|${readNumbering}`;
        if (seenReadPaths.has(readKey)) {
          duplicateToolCalls.push(tc);
          continue;
        }
        seenReadPaths.add(readKey);
      }
      // Deduplicate wait_for_delegation with the same task_id (wait_for_subagent 已移除)
      if (tc.name === "wait_for_delegation") {
        const taskId = tc.input?.task_id as string;
        // Within-response dedup: same task_id called multiple times in one response
        if (taskId && seenWaitTaskIds.has(taskId)) {
          duplicateToolCalls.push(tc);
          continue;
        }
        // Cross-iteration dedup: task_id already collected in a previous iteration.
        const cache = this.waitedDelegations;
        if (taskId && cache.has(taskId)) {
          console.warn(`[AgenticLoop] Single-response dedup: ${tc.name}(${taskId}) already collected in previous iteration — skipping`);
          duplicateToolCalls.push(tc);
          continue;
        }
        if (taskId) seenWaitTaskIds.add(taskId);
      }
      dedupedToolCalls.push(tc);
    }
    if (duplicateToolCalls.length > 0) {
      console.warn(`[AgenticLoop] Removed ${duplicateToolCalls.length} duplicate tool calls in same response`);
      for (const dtc of duplicateToolCalls) {
        const isCrossIterWait = dtc.name === "wait_for_delegation" && // wait_for_subagent 已移除
          (this.waitedSubagents.has(dtc.input?.task_id as string) || this.waitedDelegations.has(dtc.input?.task_id as string));
        yield {
          type: "tool_error",
          toolCall: dtc,
          error: isCrossIterWait
            ? `Skipped: ${dtc.name} for this task was already called in a previous iteration. The result was already collected. Do NOT call ${dtc.name} for this task again. Proceed to the next step (e.g., write the output file).`
            : "Skipped: Duplicate tool call in one response. This was automatically filtered out to prevent redundant operations.",
        };
      }
      currentToolCalls = dedupedToolCalls;
    }

    // Update usage
      this.state.totalUsage.promptTokens += usage.promptTokens;
      this.state.totalUsage.completionTokens += usage.completionTokens;
      if (usage.reasoningTokens !== undefined) {
        this.state.totalUsage.reasoningTokens =
          (this.state.totalUsage.reasoningTokens ?? 0) + usage.reasoningTokens;
      }
      this.state.totalUsage.totalTokens = this.state.totalUsage.promptTokens + this.state.totalUsage.completionTokens;
      /**
       * 缓存桶累计：读 = `cacheReadTokens`（新字段）或旧名 `cacheHitTokens`；
       * 写 = `cacheWriteTokens`（Anthropic 口径，OpenAI 没有）。
       *
       * 数值缺报时保持 0（聚合口径），但 `cacheReported` 只在**这一轮真的报过**
       * 时才置 true —— UI 就是靠它区分「provider 未上报」与「确定 0%」。
       */
      const cacheRead = usage.cacheReadTokens ?? usage.cacheHitTokens;
      if (cacheRead !== undefined) {
        this.state.totalUsage.cacheHitTokens = (this.state.totalUsage.cacheHitTokens ?? 0) + cacheRead;
        this.state.totalUsage.cacheReadTokens = (this.state.totalUsage.cacheReadTokens ?? 0) + cacheRead;
      }
      if (usage.cacheWriteTokens !== undefined) {
        this.state.totalUsage.cacheWriteTokens =
          (this.state.totalUsage.cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
      }
      if (usage.cacheReported === true || cacheRead !== undefined || usage.cacheWriteTokens !== undefined) {
        this.state.totalUsage.cacheReported = true;
      }
      this.state.totalUsage.uncachedInputTokens = Math.max(
        0,
        this.state.totalUsage.promptTokens - (this.state.totalUsage.cacheHitTokens ?? 0),
      );
      // 每轮成本：按 provider 实际上报 cache 口径计价（uncached×输入价 + cache×缓存价）
      if (this.config.costTracker) {
        const modelId = this.config.model || this.provider.id;
        const callCost = (this.config.costTracker as any).calculateCost?.(modelId, usage, this.provider.id) ?? 0;
        this.state.totalUsage.cost = (this.state.totalUsage.cost ?? 0) + callCost;
      }
      // R3-1.6: Record actual usage in TokenTracker for pressure estimation
      const tracker = getTokenTracker();
      const toolDefTokens = estimateToolDefinitionTokens(toolDefs);
      tracker.recordActualUsage(usage, toolDefTokens, this.lastRequestHeader || "");
      recordRequestPromptTokens(sessionId, usage.promptTokens);
      /**
       * 真机取证：usage 到达时消息集合仍是本次请求的那一份，主动读一次水位，
       * 让 exact 分支把「真实 promptTokens + 可用预算」记进 lastExactWater。
       * 这是诊断快照，失败不影响请求。
       */
      try { readContextWaterLevel(sessionId); } catch { /* 诊断快照失败不影响主链路 */ }
      /*
       * O-48（第 191 波）：把**服务端前缀缓存**的真实读数留下来。
       *
       * 这一行是「要不要为提示装配引入跨轮状态（delta 通道）」的**唯一判据来源**：
       * 同一轮里迭代与迭代之间的 `hit` 覆盖到哪一段，直接区分"整请求前缀匹配"与
       * "只有稳定前缀进缓存"两种语义（见 `formatPromptCacheLog` 的说明）。
       * 缺报时它输出 `hit=?`（**不编造 0**）。
       */
      console.log(formatPromptCacheLog(usage));
      // P2-14: Record telemetry — LLM response with token usage
    this.getTelemetry().record(sessionId, "llm_response", {
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      totalTokens: usage.totalTokens,
      model: this.provider.id,
      iteration: this.state.iteration,
    });
    // P1: Record trajectory — LLM call (对标 DSH ui-trajectory，含 provider/model/usage 细节)
    this.recordTrajectory(sessionId, "llm_call", {
      provider: this.provider.id,
      model: this.config.model || this.provider.id,
      iteration: this.state.iteration,
      usage: {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        reasoningTokens: usage.reasoningTokens,
        totalTokens: usage.totalTokens,
        cacheHitTokens: usage.cacheHitTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        cacheReported: usage.cacheReported,
        uncachedInputTokens: usage.uncachedInputTokens,
      },
      toolCallCount: currentToolCalls.length,
    }, Date.now() - (this.state.turnStartTime ?? Date.now()));
    // P1: Record trajectory — assistant output (text content)
    if (currentText.trim()) {
      this.lastAssistantText = currentText;
      this.recordTrajectory(sessionId, "assistant_output", { content: currentText.substring(0, 500), iteration: this.state.iteration });
    }
    yield { type: "usage", usage };

    // If no tool calls, we're done
    if (currentToolCalls.length === 0) {
      return;
    }

    // Limit destructive tools (write/edit/multi_edit) to 1 per iteration
    // This prevents the LLM from generating multiple conflicting writes that cause content corruption
    const destructiveTools = currentToolCalls.filter(tc =>
      tc.name === "write" || tc.name === "edit" || tc.name === "multi_edit"
    );
    const filteredToolCalls: StreamingToolCall[] = [];
    if (destructiveTools.length > 1) {
      console.warn(`[AgenticLoop] LLM generated ${destructiveTools.length} destructive tool calls in one iteration, keeping only the first`);
      // Keep only the first destructive tool call, collect the rest for error reporting
      let firstSeen = false;
      currentToolCalls = currentToolCalls.filter(tc => {
        const isDestructive = tc.name === "write" || tc.name === "edit" || tc.name === "multi_edit";
        if (!isDestructive) return true;
        if (!firstSeen) { firstSeen = true; return true; }
        // Track filtered-out tool calls so we can emit error events for them
        filteredToolCalls.push(tc);
        return false;
      });
    }

    // S4: Emit tool_error events for filtered-out destructive tool calls
    // This ensures the UI marks them as "skipped" instead of showing "running" forever
    for (const ftc of filteredToolCalls) {
      yield {
        type: "tool_error",
        toolCall: ftc,
        error: "Skipped: Only one write/edit/multi_edit call is allowed per response. This duplicate was automatically filtered out.",
      };
    }

    // Execute tools
    this.state.toolCallsInIteration = currentToolCalls.length;
    // Track how many tool calls were cache hits (no new work done).
    // If ALL tool calls in this iteration were cache hits, we treat it as
    // a no-op iteration so the loop can check stop conditions and exit.
    let cacheHitCount = 0;
          // Notify UI that we've transitioned from LLM streaming to tool execution
      yield { type: "llm_status", status: "executing_tools" };
      /**
       * ⚠️ 第 154 轮（O-28）：这里的 `messageId` **必须是消息存储里那一行的真实 id**。
       *
       * 它会被 `EventLogFinalizeMiddleware` 写进 `tool_call` / `tool_result` 事件的载荷，
       * 而消费方（`runtime-invariants` 的"可见即已记录"、`event-projection.applyToolCall`）
       * 都拿它去 `messages` 表里找那一行。用引擎自造的 `msg-…` 会**找不到**
       * ⇒ 维护自检报缺口、投影重建凭空多出一条 `msg-…` 助手行。
       * 真机取证与完整推理写在 `AgenticLoopConfig.resolveAssistantMessageId` 的注释里。
       */
      const toolMessageId = this.resolveMessageIdForTools(sessionId, assistantMsgId);
      /**
       * 事件式审批的队列（仅 `permissionRequestEvents: true` 时创建）。
       *
       * 每次「模型 → 工具批」一个队列：审批事件与这一批工具调用一一对应，
       * 上一批的队列不会把请求泄漏到下一批（那会让 `resolve` 配错行）。
       */
      const permissionQueue =
        this.config.permissionRequestEvents === true ? new PermissionEventQueue() : null;
      /**
       * ★ 第 185 波（T1）：`pipelineHost` 就是**本 loop 这一轮**的闸门回调。
       * 管线中间件优先用它（见 `tool-pipeline.ts` 的 `hostFor`），于是：
       * 主 loop 的调用走主 loop 的 `checkPermission`（该弹的确认框会弹），
       * 子智能体的调用走子智能体自己的那份，两者不再互相覆盖。
       */
      const toolCtx: ToolContext & { pipelineHost?: ToolPipelineHost } = {
        sessionId,
        messageId: toolMessageId,
        cwd,
        /* P1-4：事件式审批的队列随本轮 ctx 一起交给 `checkPermission` */
        pipelineHost: this.pipelineHost(permissionQueue),
        // P1-6: Don't use ctx.abort — let each tool have its own abortController
        abort: undefined as any,
        // NOTE: Do NOT call buildMessages() here — it would pollute the cache
        // with a fingerprint where tool calls are still "running" (no results yet).
        // The next iteration's buildMessages would then get a cache hit and return
        // stale messages WITHOUT tool results, causing the LLM to retry tool calls.
        // No tool currently reads ctx.messages, so passing empty is safe.
        messages: [],
        metadata: () => {},
        // S4: Pass write confirmation callback for diff review
        onWriteConfirm: this.config.onWriteConfirm,
        // Security mode: controls whether write confirmation and permission checks are active
        securityMode: this.config.securityMode || "ask",
        // Phase D: Interactive form & prompt optimization callbacks
        getSystemPrompt: this.config.getSystemPrompt,
        onPromptChangeSubmit: this.config.onPromptChangeSubmit,
        onInteractiveForm: this.config.onInteractiveForm,
                // Phase F: Notebook knowledge mode
        notebookId: this.config.notebookId,
        // 步骤计划：update_plan 工具回调 → 动态插入/追加语义步骤
        updatePlan: (op) => this.applyPlanUpdate(op),
      };

    /**
     * P1-4：工具执行事件流（可选用审批事件包一层）。
     *
     * 包装是**就地插入**：不改变执行器任何事件的顺序与内容，只在中间插入
     * `permission_request`。包装器负责在 `run()` 提前结束时关闭执行器。
     */
    const toolExecutorEvents = this.executor.execute(
      currentToolCalls,
      toolCtx,
      async (name, args, ctx) => {
        const tool = this.tools.get(name);
        if (!tool) {
          return { id: "", name, input: args, output: `Tool "${name}" not found`, status: "error" as const };
        }

        // S0-1: Plan mode and Permission checks are now handled by the ToolPipeline
        // (PlanModeGuard in guard layer, PermissionMiddleware in pre-execute layer).
        // Do NOT duplicate them here — the pipeline calls this function as the
        // execute-layer handler after guards have already passed.

        // ===== 第 62 波：重复调用守卫 =====
        // 放在快照/权限之前：被拦下的调用不应该产生任何副作用（快照、权限询问都不该发生）。
        // 事故背景见 loop-guard.ts 顶部 —— 交接后的会话原地枚举几十次，跑到父会话等待超时。
        const guardDecision = this.repeatGuard.inspect(name, args as Record<string, unknown>, { cwd: ctx.cwd });
        if (guardDecision.action === "suppress" || guardDecision.action === "stop") {
          this.guardSuppressedThisIteration++;
          console.warn(
            `[AgenticLoop] Repeat guard ${guardDecision.action}: ${name} (${guardDecision.kind}, x${guardDecision.count}) — ${guardDecision.signature ?? ""}`,
          );
          if (guardDecision.action === "stop" && !this.guardStopMessage) {
            this.guardStopMessage = guardDecision.message ?? "检测到重复操作，已停止。";
            this.guardStopKind = guardDecision.kind ?? "no-gain";
          }
          // 审计修正：这里必须是 "completed" 而不是 "error"。
          // executor 会把 status:"error" 的结果当成 tool_error 抛出，而 tool_error 会累加
          // consecutiveErrors —— 上限只有 3，于是「第 7 次抑制」根本走不到，
          // 循环会先以「连续错误过多」停掉，理由是错的（用户看到"错误"而不是"你在原地打转"）。
          return {
            id: "",
            name,
            input: args,
            output: guardDecision.message ?? "Skipped: repeated identical tool call.",
            status: "completed" as const,
            // 第 97 波：循环合成的结果 ⇒ 不参与工具的输出契约校验（见 types.ts 的 errorSource 说明）
            errorSource: "loop" as const,
          };
        }

        // Auto-snapshot before destructive tools
        //
        // 判据来自契约（`needsPreCallSnapshot` = 改工作区 或 破坏性），不再按名字列举。
        // 旧写法 `["write","edit","bash"]` 漏了 `multi_edit`（它同样能改文件），
        // 于是同类工具漏登记就静默失去快照保护。
        const callContract = this.tools.getContract(name);
        /**
         * ? ? 233 ?????????????????? + shell ??????
         *
         * `bash` ???? `sideEffectScope: "system"`???? shell ?????
         * ?`npm install` / `git apply` / `prettier --write`???????????
         * ???????**???**????? before ?????????????
         * ??????????????????? `needsPreCallSnapshotForCall`?
         */
        if (needsPreCallSnapshotForCall(name, callContract, args) && ctx.cwd && this.config.enableSnapshots !== false) {
          /**
           * ★ 第 46 波：告诉追踪器"**这个工具可能改工作区**" ✓ ⇒
           * 它下次 `finalize()` 才会去发 git ✓；否则（纯读的迭代 ✓）**一次 git 都不发** ✓。
           * 取证与取舍见 `file-change-tracker.ts` 里 `finalize()` 顶部的长说明 ✓。
           */
          this.fileChangeTracker?.noteMutation();
          /**
           * ★ 第 233 轮审计：**快照失败不许让工具不执行**。
           *
           * 快照是"改动前证据"（辅助），工具执行才是用户要的那件事。
           * 原来这里直接 `await` —— 存储未就绪 / git 不可用（判据夹具里就是这种环境、
           * 真机上也可能是盘满或权限）时，异常会冒到工具的 try/catch 之外，
           * 于是那一次工具调用**根本没跑**，而 `echo y >> file` 这类命令正是
           * "验证之后又改"守卫用来判断有没有改文件的输入（判据 `VU-2` 因此变红）。
           */
          try {
            /**
             * 2026-10-29（真机取证）：工作区目录不存在时（项目被删/移动，或测试用的空副本），
             * `ensureSnapshot` 必然抛 `os error 3`，而 `reportActionFailure` 会弹一条
             * 「操作没有生效（loop.preCallSnapshot）：系统找不到指定的路径」——
             * 用户会以为功能坏了，其实只是"没有工作区可快照"。
             * 判定抽到 `decidePreCallSnapshot`（纯决策 + 判据），这里只负责执行。
             */
            const { exists } = await import("../file-api");
            const decision = await decidePreCallSnapshot(ctx.cwd, exists);
            if (decision.skip) {
              debugLog("agent-loop", "preCallSnapshot skipped:", decision.reason ?? "workspace missing");
            } else {
              await this.ensureSnapshot(ctx.cwd, ctx.sessionId);
            }
          } catch (e) {
            reportActionFailure(
              "loop.preCallSnapshot",
              e,
              "改动前快照没取到（本次照常执行工具，但这次改动可能缺少回滚证据）",
            );
          }
          // 逐文件快照只对「按 path 改单个文件」的工具做（write/edit 系列）
          if (
            mutatesWorkspace(callContract) &&
            typeof args.path === "string" &&
            this.currentSnapshotId
          ) {
            try {
              const { readFile } = await import("../file-api");
                const snapshotService = this.getSnapshotService(ctx.cwd);
              let content = "";
              let isNew = false;
              try {
                content = await readFile(args.path);
              } catch {
                // File doesn't exist yet (new file) — mark as new
                isNew = true;
              }
              await snapshotService.recordFile(this.currentSnapshotId, args.path, content, isNew);
            } catch (e) { console.warn('[agentic-loop.ts]', e) }
          }
        }

        // ===== State-based deduplication =====
        // Instead of counting loops and breaking, we intercept redundant operations
        // and return cached results with clear guidance to the LLM.
        const filePath = typeof args.path === "string" ? args.path : "";

        // READ: if this file was already read in this request and hasn't been written since,
        // return cached content instead of re-reading
        const readOffset = typeof args.offset === "number" ? args.offset : 1;
        const readLimit = typeof args.limit === "number" ? args.limit : 2000;
        /** 第 114 波：本次读取是否要行号（它**必须**进缓存键，见下面的注释） */
        const readLineNumbers = args.line_numbers === true;
        /**
         * 敏感路径**不进读缓存**（Host 共享工作区）：一次批准只覆盖一次读取，
         * 命中缓存就等于绕过了下一次审批。判定由宿主注入（循环不认识业务规则）。
         */
        const readCacheEligible =
          typeof this.config.bypassReadCacheFor === "function" ? !this.config.bypassReadCacheFor(filePath) : true;
        if (readCacheEligible && (name === "read" || name === "read_file") && filePath && this.readCache.has(filePath)) {
          const cached = this.readCache.get(filePath)!;
          /**
           * 第 114 波：**行号开关也必须进缓存键**。
           *
           * 缓存里存的是**渲染后的文本**（`result.output`）。若只比 path/offset/limit，
           * 那么「先带 `line_numbers: true` 读一段、再不带开关读同一段」会命中缓存，
           * 把**带行号的旧文本**当成这次的结果返回（反过来也一样）——
           * 内容没错，但**模型拿到的形状不是它要的**，而且是静默发生的（这类"缓存把形状搞混"
           * 是最难查的一种：模型看到的东西与它请求的不一致）。
           */
          if (cached.offset === readOffset && cached.limit === readLimit && cached.lineNumbers === readLineNumbers) {
            console.log(`[AgenticLoop] Cache hit for read ${filePath} (offset=${readOffset}, limit=${readLimit}) — returning cached content`);
            cacheHitCount++;
            return {
              id: "",
              name,
              input: args,
              output: `[CACHE HIT] This file was already read earlier in this conversation. The content has not changed since then. Use the content below directly — do NOT call read again.\n\nFile: ${filePath}\n\n${cached.output}`,
              status: "completed" as const,
              // 第 97 波：循环合成的结果 ⇒ 不参与输出契约校验（真机上它把每次缓存命中变成契约错误）
              errorSource: "loop" as const,
            };
          }
          // Range mismatch — fall through to a real read instead of returning stale content
          console.log(`[AgenticLoop] Read cache mismatch for ${filePath} (cached offset=${cached.offset}/limit=${cached.limit}, requested offset=${readOffset}/limit=${readLimit}) — re-reading`);
        }

        // WRITE: if this file was already written with EXACTLY the same content in this request,
        // skip the write and tell the LLM
        if ((name === "write") && filePath && this.writeCache.has(filePath)) {
          const lastWritten = this.writeCache.get(filePath)!;
          const newContent = typeof args.content === "string" ? args.content : "";
          if (lastWritten === newContent) {
            console.log(`[AgenticLoop] Skipping duplicate write to ${filePath} — identical content`);
            cacheHitCount++;
            return {
              id: "",
              name,
              input: args,
              output: `[NO-OP] This exact content was already written to ${filePath} earlier in this conversation. The file already contains this content. Do NOT write again. Report success to the user and stop.`,
              status: "completed" as const,
              // 第 97 波：循环合成的结果 ⇒ 不参与输出契约校验
              errorSource: "loop" as const,
            };
          }
        }

        // WAIT_FOR_DELEGATION: if this task was already waited on in a previous iteration,
        // return the cached result and tell the LLM to stop calling wait for it.
        // (wait_for_subagent 已移除)
        if (name === "wait_for_delegation") {
          const taskId = typeof args.task_id === "string" ? args.task_id : "";
          console.log(`[AgenticLoop] ${name} called: task_id="${taskId}", args=${JSON.stringify(args).substring(0, 200)}`);
          if (!taskId) {
            console.warn(`[AgenticLoop] ${name} called WITHOUT task_id! Full args:`, JSON.stringify(args));
          }
          const cache = this.waitedDelegations;
          if (taskId && cache.has(taskId)) {
            const cachedResult = cache.get(taskId)!;
            console.warn(`[AgenticLoop] ${name}(${taskId}) CACHE HIT — already collected in a previous iteration`);
            cacheHitCount++;
            return {
              id: "",
              name,
              input: args,
              output: `[ALREADY COLLECTED] You already called ${name} for task ${taskId} in a previous iteration and received the result. Do NOT call ${name} for this task again. Use the result you already received. Here is the cached result for reference:\n\n${cachedResult}\n\nIf you have collected all results, proceed to the next step (e.g., write the output file). Do NOT wait again.`,
              status: "completed" as const,
              // 第 97 波：循环合成的结果 ⇒ 不参与输出契约校验
              errorSource: "loop" as const,
            };
          }

          // 第 64 波：等待改成"按活动返回"之后，仍有"秒回式空转"的可能（子会话安静时每次查看都秒回）。
          // 判据同样用**信息增益**而不是次数：比较两次查看之间子会话的进度是否变化 ——
          // 进度没变（没有新工具调用、没有新事件）说明它确实没动静，这时才劝退。
          if (taskId) {
            const prog = getDelegationOrchestrator().getTask(taskId)?.progress;
            const progressKey = `${prog?.toolCalls ?? 0}|${prog?.updatedAt ?? 0}|${prog?.lastTool ?? ""}`;
            const prevKey = this.delegationProgressAtWait.get(taskId);
            const stuck = prevKey !== undefined && prevKey === progressKey
              ? (this.delegationStuckPeeks.get(taskId) ?? 0) + 1
              : 0;
            this.delegationStuckPeeks.set(taskId, stuck);
            this.delegationProgressAtWait.set(taskId, progressKey);
            if (stuck >= 2) {
              console.warn(`[AgenticLoop] ${name}(${taskId}) 两次查看之间没有任何进展 —— 抑制，引导不再空转`);
              this.guardSuppressedThisIteration++;
              return {
                id: "",
                name,
                input: args,
                output:
                  `[REPEAT GUARD] 你两次查看这个委派任务之间，它**没有任何新的进展**（工具调用次数/最近动作都没变）。\n` +
                  `**不要再查看或等待了。** 请二选一：\n` +
                  `  ① 向用户报告「子会话已安静、卡在什么动作上」（用上一次返回的进度信息）；\n` +
                  `  ② 用 cancel_delegation 终止它，然后基于已有部分产出自行动手收尾。`,
                status: "completed" as const,
              };
            }
          }
        }

        // S0-2: PreToolUse hooks are now handled by HookPreExecuteMiddleware
        // in the pipeline's pre-execute layer. Do NOT duplicate them here.
        const effectiveArgs = args;

        // 第 67 波当年的形态是"先执行、再在结果末尾提示核对完整性"。
        // 第 70 波改成 **fail closed**（见上面 `finishReason === "length"` 的整批拒绝）：
        // 截断回复里的调用**根本不会执行**，所以这里不再需要"事后核对"——
        // 真正需要核对的东西已经不存在了。内容型工具的分块写入指引移到了
        // `buildTruncatedToolCallError`（`tool-args-guard.ts`），并随拒绝一起给模型。
        //
        // 下面的判断是**纵深防御**：正常情况下不可达（上面已经整批拒绝并清空
        // currentToolCalls）。但万一将来有人绕过那条拒绝，内容型工具也绝不许拿到
        // 可能被切半截的参数去写盘 —— 在**执行之前**直接抛错（不是执行之后补救）。
        if (finishReason === "length" && isContentBearingTool(name)) {
          throw new Error(
            `refusing to execute content-bearing tool ${name}: the response was truncated by the output limit`,
          );
        }

        /**
         * 第 186 波：glob/grep 的精确观察缓存。
         *
         * 这不是"用提示词让模型别重复"：同一个工具 + 同一组参数 + 同一工作区，
         * 第二次开始直接返回上次结果，工具根本不执行。任何写操作都会清空，
         * 所以工作区变化后不会拿旧结果。返回带 `errorSource: "loop"`，与
         * readCache 的约定一致（循环合成结果不参与输出契约校验）。
         */
        const observationKey =
          (name === "glob" || name === "grep") && (effectiveArgs as any)?.refresh !== true
            ? exactSignature(name, effectiveArgs)
            : "";
        if (observationKey) {
          const hit = this.observationCache.get(observationKey);
          if (hit) {
            cacheHitCount++;
            return {
              id: "",
              name,
              input: effectiveArgs,
              output:
                `[CACHE HIT] 这次搜索与之前一次**参数完全相同**，且期间工作区没有写操作。` +
                `直接使用下面的结果，不要重复搜索；如果确实需要重新搜索，加 refresh: true。\n\n` +
                hit.output,
              status: "completed" as const,
              errorSource: "loop" as const,
            };
          }
        }

        const result = await tool.execute(effectiveArgs, ctx);

        if (observationKey && result.isError !== true) {
          this.observationCache.set(observationKey, result.output);
        }

        // 第 65 波：交付物计数 —— 只有"写下来了"才算推进（读多少都不算）。
        // 第 83 波修正：判定改成**分级证据**（见 artifact-tracker.ts）——
        // "可能写"的命令（python/node/npm/git…）在**同一条反复出现**时不再算推进，
        // 否则"用脚本当读手段"的会话会让停滞守卫永远清零（真机现场：四道阀门同时失效）。
        let artifactThisCall = false;
        let cmdIntent: ReturnType<typeof bashIntent> | null = null;
        {
          const cmd = String((effectiveArgs as any)?.command ?? (effectiveArgs as any)?.cmd ?? "");
          const isBashLike = name === "bash" || name === "shell" || name === "run_command" || name === "terminal";
          cmdIntent = isBashLike ? bashIntent(cmd) : null;
          // 【本轮新增】把「验证过了」单独记下来 —— 光"写了"不算完成（见字段声明处的说明）。
          // WS1：代码验证与文档检查分开记 —— `npm run build:doc` 不再给代码验证充值。
          if (isBashLike) {
            const verificationScope = classifyVerificationCommand(cmd);
            if (verificationScope === "code" || verificationScope === "mixed") {
              this.turnRanCodeVerification = true;
            }
            if (verificationScope === "document" || verificationScope === "mixed") {
              this.turnRanDocumentCheck = true;
            }
          }
          const verdict = this.artifactTracker.note(
            name,
            effectiveArgs as Record<string, any>,
            result.output,
            cmdIntent,
          );
          if (verdict.artifact) {
            this.iterationProducedArtifact = true;
            artifactThisCall = true;
          } else if (verdict.verdict === "speculative-repeat") {
            console.log(
              `[AgenticLoop] 交付物判定：同一条"可能写"的命令已重复 ${this.artifactTracker.speculativeCountOf(cmd)} 次且期间没有任何可证明的写操作 → 本轮不计推进（${name}: ${cmd.slice(0, 80)}）`,
            );
          }
        }
        // 真实写操作 ⇒ 红判据指纹必须重新计数（"同一组红"只有在没写文件时才有意义）。
        const explicitWrite = /^(write|edit|multi_edit|apply_patch)$/.test(name);
        if (explicitWrite || (cmdIntent?.kind === "mutate" && cmdIntent.provable !== false)) {
          this.workspaceMutationRevision++;
        }
        // 工作区变了 ⇒ 之前 glob/grep 的观察结果不能再当"当前事实"。
        // （test 命令也可能由 artifactTracker 判成 artifact，所以放在 artifactThisCall 之后统一清。）
        if (artifactThisCall || explicitWrite) {
          this.observationCache.clear();
        }
        /**
         * **第 163 波：读过/搜过仓库源码** ⇒ 记为"确实在读源码干活" ✓
         * （零产出守卫"连测试都没跑"那一支的前置 ✓ —— 见字段声明处的说明 ✓）。
         */
        {
          const toolName = String(name ?? "");
          if (/^(read|grep|glob|code_search|search)$/.test(toolName)) {
            const argsText = JSON.stringify(effectiveArgs ?? {});
            if (/(^|["'\\/])src[\\/]/.test(argsText)) this.sessionLookedAtSource = true;
          }
          /**
           * **第 169 波：还原型命令** ✓ —— `git checkout -- x` / `restore` / `stash` / `reset --hard` ✓。
           * 只有在"**这一路确实改过东西**"之后才记 ✓（没改过就无所谓还原 ✗）。
           */
          if (/^(bash|shell|run_command|terminal|pwsh)$/.test(toolName) && this.sessionModifiedAnything) {
            const cmd = String((effectiveArgs as any)?.command ?? (effectiveArgs as any)?.cmd ?? "");
            /**
             * ⚠️ **必须同步判断** ✗→✓ —— 第一版写成 `void import(...).then(...)` ✗，
             * 那是**异步**的 ✓ ⇒ 标志可能晚于收尾检查才置上 ✓（竞态 ✗，而且这种竞态在判据里很难复现 ✗）。
             * `looksLikeRevertCommand` 是纯函数 ✓ ⇒ 静态导入、当场判 ✓。
             */
            if (looksLikeRevertCommand(cmd)) {
              this.revertedAfterEdit = true;
              /** ★ 第 46 波：**记下是哪种还原** ✓（`stash` 与"丢弃式"的救法不同 ✗） */
              this.revertedKind = revertKindOf(cmd);
              debugLog("agent-loop", "记下还原型命令（改完又还原守卫用）:", cmd.slice(0, 100), "| kind=", this.revertedKind);
            }
          }
        }
        if (artifactThisCall) {
          this.turnModifiedFiles = true;
          /**
           * **WS1：这里只收集原始事实，不再当场定死任务类型。**
           *
           * 旧实现在第一次 `write` 时就把「改过代码 / 改过文档」定死；文档任务先写
           * `build_doc.py` 再生成 `.docx` 时，脚本就会把整轮钉成代码任务。现在把
           * 显式路径与不透明命令都攒下来，收尾时由 `classifyTurnScope` 统一判
           * —— 它能看见「最终还产出了 docx」，从而把脚本认成 helper。
           */
          const changedPath =
            typeof (effectiveArgs as any)?.path === "string" ? String((effectiveArgs as any).path) : "";
          const commandText = String((effectiveArgs as any)?.command ?? (effectiveArgs as any)?.cmd ?? "");
          const outputText = String(result.output ?? "").slice(0, 4000);
          if (changedPath) {
            this.turnWrittenPaths.push(changedPath);
          } else {
            this.turnOpaqueWrite = true;
            this.turnOpaqueText += `\n${commandText}\n${outputText}`;
          }
          /** 第 157 波：**会话级**的"动过盘" ✓（bash 写也算 ✓，族提醒用它而不是"用编辑工具改过"✗）。 */
          this.sessionModifiedAnything = true;
          /**
           * 第 140 波：**改动发生在什么时候**才是判据 ✓ ——
           * 跑过验证之后又改文件 ⇒ 那次验证不再作数 ✗。
           *
           * ⚠️ WS1：只对**代码/配置/不透明**改动置 true。文档写入不让代码验证失效
           * （mixed 任务里「先跑测试、最后写 docx」不该被再催一次代码验证）。
           */
          const pathScope = changedPath ? classifyChangePath(changedPath) : "unknown";
          /**
           * 不透明命令如果是**文档检查/生成**（`npm run build:doc` / `pandoc` /
           * `python build_doc.py`），它不会让之前的代码验证失效 —— mixed 任务里
           * 「跑完测试再 build 文档」不该被再催一次代码验证。
           */
          const opaqueVerificationScope = !changedPath ? classifyVerificationCommand(commandText) : "none";
          const documentArtifact =
            pathScope === "document" ||
            (pathScope === "code" &&
              looksLikeDocumentBuildScript(changedPath) &&
              looksLikeDocumentTask(this.lastUserMessage, this.sessionDeliverable)) ||
            (!changedPath && (opaqueVerificationScope === "document" || opaqueVerificationScope === "mixed"));
          if (!documentArtifact) this.turnEditsAfterVerification = true;
        }
        /**
         * ⚠️ **第 140 波：清零必须放在 `artifactThisCall` 之后** ✓ ——
         *
         * `artifactTracker` 会把"**可能写**"的命令（含 `npx vitest …` 这类带输出重定向可能的）
         * 也判成 artifact ✗ ⇒ 如果清零放在它**前面**，一条验证命令会先清零、再被自己置回 true ✗
         * ⇒ 收尾守卫**每次收尾都多问一轮** ✗（实测：4 条既有收尾判据当场变红 ✓，
         * 其中 RT-2 的对照用例报 `expected 3 to be 2` ✓）。
         *
         * 时序上正确的语义是：这一调用**是验证** ⇒ 它之后的盘上状态是"已验证" ✓。
         */
        {
          const cmdAfter = String((effectiveArgs as any)?.command ?? (effectiveArgs as any)?.cmd ?? "");
          const isBashAfter = name === "bash" || name === "shell" || name === "run_command" || name === "terminal";
          if (isBashAfter && looksLikeVerificationCommand(cmdAfter)) this.turnEditsAfterVerification = false;
        }

        // 第 64 波：把**结果**交给守卫 —— 判"原地打转"的依据是"拿到的东西是不是已经有了"，
        // 不是"调用了几次"。守卫据此累计"零信息增益"次数，下一次 inspect 时决定提醒/跳过/停。
        let guardGain: { gained: boolean; streak: number } | undefined;
        try {
          guardGain = this.repeatGuard.noteResult(name, effectiveArgs, result.output);
        } catch (e) { warnOnce("repeat-guard:note-result", "[agentic-loop] 记录守卫结果失败", e); }

        /**
         * 第 108 波：顺手记住"这次是不是在跑测试、红了几条"（供收尾守卫用）。
         *
         * 放在这里的原因与 `noteResult` 一样：**这是唯一同时拿得到命令与输出**的地方，
         * 而"测试是否还红着"必须由实际输出判定，不能靠猜。
         */
        try {
          this.noteTestRun(name, effectiveArgs, String(result.output ?? ""));
        } catch (e) { warnOnce("red-test-guard:note", "[agentic-loop] 记录测试结果失败", e); }

        // 第 93 波治本：把「这次拿到的是不是新信息」接进停滞判定。
        // 为什么放在这里：noteResult 是**唯一**有「结果内容是不是新的」证据的地方，
        // 而停滞守卫原来只看「有没有写盘」，于是在大仓库里逐文件读的探索被判成零进展。
        // 注意只认 gained === true：宽容/骗过的路径（写后重看、幂等写）在 noteResult 内部
        // 已经有独立记账，这里不重复解释。
        if (guardGain?.gained) this.iterationGainedInformation = true;

        // 守卫的「提醒」档 —— 边执行边把提示贴到结果末尾（不打断，只纠正方向）
        if (guardDecision.action === "warn" && guardDecision.message) {
          result.output = `${result.output ?? ""}\n\n${guardDecision.message}`;
        } else if (guardGain && !guardGain.gained) {
          result.output =
            `${result.output ?? ""}\n\n[REPEAT GUARD] 这次拿到的内容与之前**完全相同**（连续第 ${guardGain.streak} 次零信息增益）。` +
            `再重复同类调用不会产生新信息：请换手段，或直接基于已有信息推进/报告。`;
        }

        /**
         * **测试红了 ⇒ 把"红的是哪个判据文件"直接递到它眼前**（第 111 波）。
         *
         * 证据（第 110 波实测四个失败任务**全零**）：agent 会跑红的那条判据，却**从不读它** ——
         * 读的都是它自己觉得相关的其它判据。于是它不知道期望的语义，只能照症状猜着改
         * （只补了报错路径的一条分支、规格里要求的几种状态没做全）。
         *
         * 为什么做成"附在结果里"而不是另发一条消息：**时机**。模型此刻正盯着这段失败输出，
         * 指针就在同一段文本里，不需要额外一轮去理解；也不额外消耗一次 LLM 调用。
         * （与 `[REPEAT GUARD]` 同一手法：就地纠正方向，不打断。）
         */
        if (this.lastTestRun && this.lastTestRun.failed > 0 && (this.lastTestRun.redFiles?.length ?? 0) > 0) {
          const red = this.lastTestRun.redFiles.slice(0, 5).join(", ");
          result.output =
            `${result.output ?? ""}\n\n[RED TEST] 这次红的是：${red}。` +
            `**先去读这些判据文件** —— 它们写明了期望的语义（失败消息、三态、边界条件都在里面）；` +
            `照着症状猜通常只修到其中一条分支。`;

          /**
           * 第 109 波：**红了之后再放一次「这一族判据」**。
           *
           * 证据：237 的 repo-02 —— run-2 用了清单（碰了 dsh-d9）⇒ 通过 ✓；
           * run-3 没用 ⇒ 失败 ✗。同一份清单、同一个构建，差别是**注意力**：
           * 完整清单只在会话第一条消息尾部投递一次，到这一刻已被 20+ 次工具调用推远 ✗。
           * 所以在此刻（它正盯着失败输出）再放一次紧凑版；每回合只放一次 ✓。
           */
          if (!this.familyReminderSentInTurn) {
            this.familyReminderSentInTurn = true;
            try {
              const reminder = await buildFamilyReminder(this.lastCwd || process.cwd(), this.lastUserMessage);
              /**
               * **第 119 波：与关键词清单同一套可见性** —— 成功与 `null` 都记一行 ✓。
               *
               * 为什么需要：117 波证明"关键词清单"真的到了模型 ✓，
               * 但**第二个机制（红了之后再放一次族提醒）没有任何直接证据来源** ✗ ——
               * 它只在"测试跑出红"时才可能触发 ✗，而"事件里搜不到"根本不能用来判定 ✗
               * （注入内容不进 `session_events` ✗）。所以这里补一行 debugLog ✓，
               * 让下一次真机排查可以直接读出"有没有触发/是不是 null" ✓。
               */
              debugLog(
                "agent-loop",
                "family reminder:",
                reminder ? `${reminder.length} chars` : "null",
                "| cwd=",
                this.lastCwd || process.cwd(),
                "| msgLen=",
                this.lastUserMessage?.length ?? 0,
              );
              if (reminder) result.output = `${result.output}\n\n${reminder}`;
            } catch (reminderErr) {
              console.warn("[AgenticLoop] family reminder failed:", reminderErr);
            }
          }
        }

        /**
         * **第 125 波：编辑之后，把「还有哪些判据文件提到你刚改的符号」以事实列出** ✓。
         *
         * 依据（§13.47）：对照臂赢的那次用的原语就是"一次按**符号**的 grep ⇒
         * 匹配清单里同时出现源码与测试文件" ✓；而"把判据名送到眼前"那四个机制对 repo-02 全无效 ✗
         * （任务的中文描述词在仓库里**根本不存在** ✗）。
         * 这一条与它们不同：由**它自己的编辑动作**触发 ✓、内容与它刚做的事**直接相关** ✓，
         * 而且只列事实（不说"你应该跑""你漏了" ✗）。
         *
         * ⚠️ 它必须在本层（而不是上面那个 RED TEST 的 `if` 里面 ✓）：触发条件是**编辑** ✓，
         * 与"有没有红"无关 ✗ —— 第一版我插在 RED TEST 块内 ✗，于是"没跑测试就编辑"时永远不触发 ✗
         * （接线判据 SSB-W1 当场抓住 ✓）。
         *
         * 每回合最多一次 ✓；失败静默 ✓（非关键路径 ✓）。
         */
        if (this.symbolSiblingsSentFor.size < SYMBOL_SIBLINGS_MAX_PER_TURN && /^(write|edit|multi_edit)$/.test(name)) {
          const edited = String(effectiveArgs.path ?? effectiveArgs.file_path ?? "");
          if (edited && !this.symbolSiblingsSentFor.has(edited)) {
            const root = (this.lastCwd || process.cwd()).replace(/\\/g, "/");
            const abs = edited.replace(/\\/g, "/");
            const rel = abs.startsWith(root + "/") ? abs.slice(root.length + 1) : edited;
            /**
             * **根目录下的文件不占额度**（第 134 波）✓ —— 那是 agent 自己写的临时脚本
             * （真机日志里全是 `tmp-*.mjs` ✗），既不会有同族判据 ✓，还会把每回合 4 个名额吃光 ✗，
             * 于是等它去编辑 `src/core/llm/tools.ts` 时已经没机会了 ✗（repo-02 因此 0/4 ✗）。
             *
             * ⚠️ 必须在**标记之前**判断 ✓ —— 否则额度照样被吃掉 ✗。
             */
            if (!rel.replace(/\\/g, "/").includes("/")) {
              debugLog("agent-loop", "symbol siblings: 跳过（根目录文件，不占额度）:", rel);
            } else {
              /**
               * **整个会话的账**（第 154 波 ✓）：收尾守卫要用它算"同族判据有没有跑过"
               * （`unrunSiblingCriteria` ✓）。测试文件**不计** ✓ —— 改判据不用提醒去跑别的判据 ✓。
               */
              if (!/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(rel)) this.sessionEditedSources.add(rel);
              /**
               * **第 169 波：编辑会清掉"改完又还原"的标志** ✓ ——
               * "撤掉错的一版、重做一版"是正常动作 ✓，不该在收尾时被问一句 ✗。
               */
              this.revertedAfterEdit = false;
              /** ★ 第 46 波：类型也要一起清 ✓（否则"重做一版"之后仍带着上一次的种类 ✗） */
              this.revertedKind = null;
              /** 先标记再做事（老规矩 ✓）：同一个文件本回合只尝试一次 ✓，失败也不重试 ✓。 */
              this.symbolSiblingsSentFor.add(edited);
              try {
                const { buildSymbolSiblings } = await import("./task-keyword-search");
                const siblings = await buildSymbolSiblings(this.lastCwd || process.cwd(), rel);
                debugLog("agent-loop", "symbol siblings:", siblings ? `${siblings.length} chars` : "null", "| edited=", rel);
                if (siblings) result.output = `${result.output}\n\n${siblings}`;
              } catch (sibErr) {
                console.warn("[AgenticLoop] symbol siblings failed:", sibErr);
              }
            }
          }
        }

        console.log(`[AgenticLoop] Tool executed: ${name}, path: ${effectiveArgs.path || effectiveArgs.command || "(none)"}, output length: ${result.output?.length || 0}`);

        // S0-2: PostToolUse hooks are now handled by HookPostExecuteMiddleware
        // in the pipeline's post-execute layer. Do NOT duplicate them here.

        // ===== Update state after tool execution =====
        // Record read content for future cache hits (with the range it was read with,
        // so a later read of a different range does not reuse it)
        if (readCacheEligible && (name === "read" || name === "read_file") && filePath && result.output) {
          this.readCache.set(filePath, {
            offset: readOffset,
            limit: readLimit,
            lineNumbers: readLineNumbers,
            output: result.output,
          });
        }
        // Record written content and invalidate read cache for that file
        if ((name === "write" || name === "edit" || name === "multi_edit") && filePath &&
            result.output && result.output.includes("Successfully")) {
          if (name === "write" && typeof effectiveArgs.content === "string") {
            this.writeCache.set(filePath, effectiveArgs.content);
          } else {
            // For edit/multi_edit, we don't know the full final content, so just invalidate
            this.writeCache.delete(filePath);
          }
          // File changed — read cache is stale
          this.readCache.delete(filePath);
        }

        // Track waited delegation results for cross-iteration deduplication (wait_for_subagent 已移除)
        if (name === "wait_for_delegation" && result.output) {
          const taskId = typeof args.task_id === "string" ? args.task_id : "";
          if (taskId) {
            this.waitedDelegations.set(taskId, result.output);
            this.delegatedTasks.delete(taskId);
          }
        }
        // DSH-style: subagent 工具不再返回 SUBAGENT_TASK_ID 格式。
        // 后台 subagent 的 settlement 通知由 SubagentRuntime 自动注入 inbox。
        // 追踪后台子智能体 — 用于保持 agentic-loop 存活直到 settlement 到达
        if (name === "subagent" && result.metadata) {
          const subagentId = (result.metadata as any)?.subagentId as string;
          if (subagentId) {
            // DSH-style: 注册 settlement Promise，runtime dispose 时 resolve
            const gate = Promise.withResolvers<void>();
            this.pendingBackgroundSubagents.set(subagentId, gate.promise);
            this.settlementResolvers.set(subagentId, () => gate.resolve());
            console.log(`[AgenticLoop] Registered settlement gate for background subagent: ${subagentId}`);
          }
        }
        // Track delegated task IDs to prevent endless delegation
        if (name === "delegate_to_session" && result.output) {
          // Extract task ID from the output (format: TASK_ID: del-xxx)
          const match = result.output.match(/TASK_ID:\s*(del-[^\s\n]+)/);
          if (match && match[1]) {
            this.delegatedTasks.add(match[1]);
            console.log(`[AgenticLoop] Tracked delegated task: ${match[1]} (total un-waited: ${this.delegatedTasks.size})`);
          }
        }

        // BASH/PROCESS INVALIDATION: bash commands can modify arbitrary files
        // on disk. We cannot know which files were touched, so the safest action
        // is to clear the entire readCache after a successful bash/execute_command
        // execution. This prevents stale cache hits where the LLM runs a script
        // that writes a file, then reads that file and gets the OLD cached content.
        // Trade-off: the LLM may re-read a few files unnecessarily, but that is
        // far better than silently working with stale data (which caused the
        // _refs_all.txt CACHE HIT bug where 45-line old content was returned
        // after a script had already updated the file to 227 lines).
        if ((name === "bash" || name === "execute_command" || name === "shell" || name === "run_command") &&
            result.output && this.readCache.size > 0) {
          const clearedCount = this.readCache.size;
          this.readCache.clear();
          console.log(`[AgenticLoop] Cleared readCache (${clearedCount} entr${clearedCount === 1 ? 'y' : 'ies'}) after bash execution — files on disk may have changed`);
        }

        // S4: Detect write rejection — set flag to stop the loop
        // 必须限定为 write 工具本身的拒绝输出："User rejected the overwrite"
        // 是 write 工具在用户拒绝覆盖时返回的错误文本。任何其他工具（如
        // read/grep/bash）的输出若恰好包含该字符串（例如读取本项目源码
        // tools.ts，其代码中就有这行字面量），之前会被误判为用户拒绝了
        // 写入，导致循环提前停止并输出"写入已被拒绝"（与安全模式无关，
        // ask/auto/full 全部失效、无审批弹窗）。
        if (
          name === "write" &&
          typeof args.path === "string" &&
          result.output &&
          result.output.includes("User rejected the overwrite")
        ) {
          this.state.writeRejected = true;
          console.warn(`[AgenticLoop] Write to ${args.path} was rejected by user. Loop will stop after this iteration.`);
        }
        // S4: After a successful write, append guidance to tool result (not as a separate message)
        // This ensures the LLM sees the guidance in the tool result, and no broken UI message is created
        if ((name === "write" || name === "edit" || name === "multi_edit") &&
            result.output && result.output.includes("Successfully wrote") &&
            typeof args.path === "string") {
          result.output += `\n\n[Guidance] 写入已成功完成。请勿重复写入同一文件。请直接向用户报告结果并结束任务，不要再调用任何工具。`;
        }
        // 第 84 波（B 类缺陷）：原来这里**无条件**写 "completed" ——
        // 工具把失败写成 `Error: ...` 文本时，界面/守卫/上层委派全都以为成功了。
        // errorSource:"tool" 让执行器知道这是"工具自己汇报的失败"（模型可自行纠正），
        // 不要按执行层异常处理（那会累加 consecutiveErrors 并可能提前终止整轮）。
        const verdict = classifyToolResult(name, result.output, result.isError);

        /*
         * 第 233 轮（Phase C）：把**验证类命令**的结果记一条，供右栏 Inspector 的「最近检查」。
         * 只记 shell 工具里被判定为验证命令的那部分；不记输出（可能很大、含用户代码）。
         * 记录本身失败不影响工具执行（recordVerificationCheck 内部吞异常）。
         */
        try {
          const cmd = typeof (args as { command?: unknown })?.command === "string"
            ? ((args as { command: string }).command)
            : "";
          if (cmd && isShellCommandTool(name) && isVerificationCommand(cmd) && this.currentSessionId) {
            recordVerificationCheck(this.currentSessionId, { command: cmd, ok: verdict.status !== "error" });
          }
        } catch {
          // 记录失败不影响主流程
        }
        return {
          id: "",
          name,
          input: args,
          output: result.output,
          /**
           * 第 97 波：**必须把工具产出的结构化 `value` 透传下去**。
           *
           * 这里原来是重建一个"干净"的结果对象，只带 `id/name/input/output/status/metadata` ——
           * 于是工具自己产出的 `value` 在这一层被丢掉，而下游的
           * `OutputContractValidationMiddleware` 正是靠 `result.value` 做校验：
           * 「声明了 outputSchema 却没有 value」被判成**实现漏了**，把**成功结果改写成 error**。
           *
           * 真机后果（`.preview-shot/_probe-tool-health.mjs`，按事件顺序配对统计）：
           * `bash` 46 次调用 42 条 error、`read` 11 次 8 条、`glob` 7 次 7 条、`grep` 2 次 2 条，
           * 模型看到的是 `Error: bash declared outputSchema but returned no value` 这种内部话术，
           * 于是绕道 `terminal_*` 或直接宣布做不到 —— **四个主力工具在真机上等于废掉**。
           *
           * 为什么既有判据没抓到：`tool-contract-pipeline-e2e.test.ts` 的夹具 handler 自己写了
           * `value: out.value`（测试比生产"更对"），判据长在一条**生产里不执行**的链路上。
           * 现在的行为判据是 `src/test/output-contract-real-loop.test.ts`（驱动真实循环）。
           */
          value: result.value,
          ...(verdict.status === "error"
            ? { status: "error" as const, error: verdict.error, errorSource: "tool" as const }
            : { status: "completed" as const }),
          metadata: result.metadata,
        };
      },
    );
    const toolEvents: AsyncIterable<ToolExecutorEvent | PermissionRequestEvent> = permissionQueue
      ? withPermissionEvents(toolExecutorEvents, permissionQueue)
      : toolExecutorEvents;
    for await (const event of toolEvents) {
      if (event.type === "permission_request") {
        /**
         * P1-4：把审批请求**原样**交给消费者。`resolve` 就是 `checkPermission` 正在
         * `await` 的那个 Promise 的结算函数 —— 消费者不调用它，生成器就停在这里。
         */
        yield event;
        continue;
      }
      switch (event.type) {
      case "tool_start":
        // Skip — already yielded during streaming phase to preserve LLM output order
        // P1: Record trajectory — tool call start
        this.recordTrajectory(sessionId, "tool_call", {
          name: event.toolCall.name,
          args: JSON.stringify(event.toolCall.input).substring(0, 300),
          iteration: this.state.iteration,
        });
        break;

        case "tool_complete":
          // 落库钩子必须在 yield 之前：调用方在事件处理里落库时，下一轮请求已定稿
          try {
            this.config.onToolResult?.({
              sessionId,
              toolCall: {
                id: String(event.toolCall?.id ?? ""),
                name: String(event.toolCall?.name ?? ""),
                input: event.toolCall?.input,
              },
              result: event.result,
            });
          } catch (e) {
            reportPersistFailure("loop.onToolResult", e, "工具结果落库钩子失败（本轮可能看不到该结果）");
          }
          yield event;
          this.state.consecutiveErrors = 0;
          // P1: Record trajectory — tool result
          this.recordTrajectory(sessionId, "tool_result", {
            name: event.toolCall.name,
            result: (typeof event.result === 'string' ? event.result : JSON.stringify(event.result)).substring(0, 300),
            iteration: this.state.iteration,
          });
          break;

        case "tool_error":
          // Just yield - App.tsx handles persistence via useAppStore
          yield event;
          this.state.consecutiveErrors++;
          // P1: Record trajectory — tool error
          this.recordTrajectory(sessionId, "error", {
            name: event.toolCall.name,
            error: event.error?.substring(0, 300),
            iteration: this.state.iteration,
          });
          break;
      }
    }

    // If ALL tool calls in this iteration were cache hits (no new work done),
    // treat as a no-op iteration so the main loop checks stop conditions.
    // This prevents infinite loops where the LLM repeatedly calls wait_for_subagent
    // (or read/write) for already-completed tasks — the cache returns results but
    // the loop never stops because toolCallsInIteration > 0.
    if (cacheHitCount > 0 && cacheHitCount === this.state.toolCallsInIteration) {
      console.log(`[AgenticLoop] All ${cacheHitCount} tool calls were cache hits — treating as no-op iteration`);
      this.state.toolCallsInIteration = 0;
    }
  }

  /**
   * **水位/最终请求对齐**：解析本次请求实际使用的**有界窗口**（绝不整会话读）。
   *
   * ## 守的缺陷（2026-12 热路径剩余全量读）
   *
   * `executeIteration` 原来在**每次** LLM 请求前调用
   * `MessageStorage.listVisibleMessages(sessionId)` —— 那是
   * `listMessages(sessionId).filter(!hidden)`：把整份会话物化进内存（含全量排序）。
   * 20k 条会话上这就是几十 MB / 几十 ms 的纯浪费，而且正好抵消掉
   * `buildMessages` 的**有界窗口**：请求只带窗口，快照却按整会话记。
   *
   * ## 现在的口径
   *
   * 只报告**本次请求真正包含的、有存储 id 的消息**（顺序与请求一致）：
   * 1. 优先复用 `_lastRawMessagesForIteration`（`buildMessages` 刚读到的有界窗口），
   *    按请求里出现过的 id 过滤 —— 选择器/工作集/隐藏过滤丢掉的不算"请求里"；
   * 2. 窗口缺失时退到 `msgCache.rawMessages`（同一份窗口的缓存）；
   * 3. 两者都没有时才做**一次** `listMessagesPage` 探针（≤200 条）。
   *
   * 返回值带 `scope`：窗口覆盖了可见消息总数时才是 `session`（与旧快照同义），
   * 否则明确是 `window` —— 水位据此退回估算，不许拿"只发了窗口"的请求冒充整会话。
   */
  private async resolveRequestContextWindow(
    sessionId: string,
    requestMessages: any[],
  ): Promise<{
    messages: any[];
    ids: string[];
    fingerprint: string;
    scope: "session" | "window";
    total: number | null;
  }> {
    /**
     * 请求里出现过的存储消息 id。
     * 工具结果消息的 id 是 `${rawId}-tool-${toolCallId}`（见 `messagesToLLMMessages`），
     * 水位比较的是存储行 id ⇒ 这里把它还原成 rawId。
     */
    const requested = new Set<string>();
    for (const m of requestMessages) {
      const id = typeof m?.id === "string" ? m.id : "";
      if (!id) continue;
      requested.add(id);
      const sep = id.indexOf("-tool-");
      if (sep > 0) requested.add(id.slice(0, sep));
    }
    /** 从一份窗口里挑出请求真正用到的消息（保持存储顺序）；挑不到 ⇒ null */
    const pick = (window: any[] | null | undefined): any[] | null => {
      if (!Array.isArray(window) || window.length === 0) return null;
      const matched = window.filter((m) => typeof m?.id === "string" && requested.has(m.id));
      return matched.length > 0 ? matched : null;
    };

    let windowMessages = pick(this._lastRawMessagesForIteration);
    let total: number | null = this._lastRawMessagesWindowTotal;
    if (!windowMessages) {
      const cachedRaw =
        this.msgCache && this.msgCache.sessionId === sessionId
          ? (this.msgCache.rawMessages as any[])
          : null;
      windowMessages = pick(cachedRaw);
      if (windowMessages && total === null) {
        total = typeof this.msgCache?.totalVisible === "number" ? this.msgCache.totalVisible : null;
      }
    }
    if (!windowMessages) {
      /**
       * 兜底：**一次**有界探针（≤200 条）。`listMessagesPage` 不接受"省略 = 全量"，
       * 所以这里最坏也只读一页；绝不再 `listVisibleMessages` / `listMessages`。
       */
      try {
        const page = await this.getMessageStorage().listMessagesPage(sessionId, {
          limit: 200,
          includeToolCalls: true,
        });
        windowMessages = pick(page.items);
        total = typeof page.total === "number" ? page.total : null;
      } catch {
        windowMessages = null;
      }
    }
    if (!windowMessages) {
      // 连窗口都拿不到：如实报空（水位会退回估算），绝不谎称整会话
      return { messages: [], ids: [], fingerprint: "", scope: "window", total };
    }
    return {
      messages: windowMessages,
      ids: windowMessages.map((m) => m.id),
      fingerprint: messageSetFingerprint(windowMessages as never),
      scope:
        typeof total === "number" && total > 0 && windowMessages.length >= total
          ? "session"
          : "window",
      total: typeof total === "number" ? total : null,
    };
  }

  /**
   * E3 + E6: Build messages with incremental caching and intelligent context selection.
   *
   * **有界上下文窗口（2026-12 根因修复）**：不再 `listMessages(sessionId)` 读整份会话，
   * 而是用 `readContextWindow`（`context-window.ts`）从最新往回分页、按字符预算停。
   * 因此下面的 raw / llm 数组与 `msgCache` 都是**窗口大小**，不是会话大小 ——
   * 50 万条消息的会话也能得到一个可用的最近窗口（不会 OOM、不会进"会话太大"状态）。
   *
   * E3 (Incremental): Caches converted LLM messages. On subsequent calls:
   *   - 探针（最新一页）的总数与最新一条指纹都没变 → 直接复用（O(1)）
   *   - 末尾追加且能接上缓存最后一条 → 页尾拼接 + 只转换增量
   *   - 窗口滑动 / 压缩 / 历史改写 → 有界窗口整建
   *
   * E6 (Intelligent Selection): When context exceeds budget, uses priority-based retention:
   *   - Priority 4 (CRITICAL): Compaction markers — always keep
   *   - Priority 3 (HIGH): User messages — always keep (preserves original intent)
   *   - Priority 2 (MEDIUM): Recent assistant+tool messages
   *   - Priority 1 (LOW): Old tool results and assistant text — drop first
   */
  private async buildMessages(sessionId: string): Promise<any[]> {
    /**
     * **第 180 波：这 1.8s 到底花在哪一步** ✓（目标②，§13.72 已证明非模型开销几乎全是它 ✓）。
     *
     * 只统计、不改行为 ✓，并且只在 `codem-debug=agent-loop` 时输出 ✓。
     */
    const phaseT: Record<string, number> = {};
    let phaseMark = Date.now();
    const phase = (name: string) => {
      const now = Date.now();
      phaseT[name] = (phaseT[name] ?? 0) + (now - phaseMark);
      phaseMark = now;
    };
    // DB CRUD is the single source of truth for LLM messages.
    // The event log (session_events table) is used for telemetry and audit only,
    // NOT for message projection — duplicate events in the log caused repeated
    // messages that made the LLM re-answer previous questions.
    //
    // ★ 2026-12（根因修复）：这里原来是 `listMessages(sessionId)` —— 一次读**整份会话**。
    //   几十万条消息的会话上，它既 OOM 又慢，最终表现成「会话太大、上下文不可用」。
    //   现在改为**有界窗口**：`listMessagesPage` 从最新往回翻，按字符预算停
    //   （见 `context-window.ts`）；不经过 RustMessageMirror，也不依赖它 loaded/truncated。
    const storage = this.getMessageStorage();
    /** 字符预算（默认 4M；判据可经 `LoopConfig.contextCharBudget` 调小） */
    const contextCharBudget = this.config.contextCharBudget ?? CONTEXT_WINDOW_CHAR_BUDGET;
    /**
     * 读一页**探针**（最新 64 条）。它同时用于：
     * - 缓存命中判断（总数 + 最新一条的 id/指纹都没变 ⇒ 完全没变，不必再翻别的页）；
     * - 页尾增量拼接（只把新页拼到缓存尾巴上）；
     * - 作为窗口整读的第一页（省一次重复 IPC）。
     */
    const probe = await storage.listMessagesPage(sessionId, {
      limit: CONTEXT_WINDOW_PAGE_SIZE,
      includeToolCalls: true,
    });
    const probeNewest = probe.items.length > 0 ? probe.items[probe.items.length - 1] : undefined;
    const probeNewestFingerprint = this.rawMessageFingerprint(probeNewest);
    const probeTotal = typeof probe.total === "number" ? probe.total : 0;

    let messages: any[];
    /** 探针命中缓存时直接复用；null = 本次需要转换 */
    let llmMessages: any[] | null = null;
    if (
      this.msgCache &&
      this.msgCache.sessionId === sessionId &&
      Array.isArray(this.msgCache.rawMessages) &&
      this.msgCache.totalVisible === probeTotal &&
      this.msgCache.rawLastId === (probeNewest?.id || "") &&
      this.msgCache.rawLastFingerprint === probeNewestFingerprint
    ) {
      // 缓存命中 —— 同一迭代的多次调用 / 刚跑完还没有新消息：O(1) 复用
      messages = this.msgCache.rawMessages;
      llmMessages = [...this.msgCache.llmMessages];
    } else {
      /**
       * 页尾增量：只在「末尾追加」且新页能接上缓存最后一条时才拼。
       * 对不上（压缩让总数变少、一次追加超过一页、历史被改写）一律退回**有界整读** ——
       * 宁可多读一页，也不拼出一条错误的历史。
       */
      const tail = this.spliceContextWindowTail(probe, probeTotal, contextCharBudget);
      if (tail) {
        messages = tail;
      } else {
        const window = await readContextWindow(
          sessionId,
          (sid, pageOpts) => storage.listMessagesPage(sid, pageOpts),
          { charBudget: contextCharBudget, firstPage: probe },
        );
        messages = window.messages;
      }
    }
    /**
     * ★ 第 184 波（G7）：把**这一轮已经读到的消息**留一手，供
     * `checkHasDocumentAttachment` / `buildTimeContext` 在同一轮里复用
     * （它们原来会各自再做一次全量读）。现在这一份是有界窗口，成本同样有界。
     */
    this._lastRawMessagesForIteration = messages;
    /** 同一拍的总数：水位快照据此判断窗口是否覆盖整会话（见 `resolveRequestContextWindow`） */
    this._lastRawMessagesWindowTotal = typeof probeTotal === "number" ? probeTotal : null;
    phase("list");
    // Filter out soft-deleted (hidden) messages — these are kept in DB for
    // history viewing but must NOT be sent to the LLM.
    messages = messages.filter((m: any) => !m.hidden);
    phase("filter");
    /**
     * 缓存里存的必须是**折叠前**的窗口：缓存命中时先复用它，再在下面按同一口径折叠。
     * （折叠只改远处工具结果正文，不改 id/条数；保存原始窗口让两份视图来源一致。）
     */
    const rawWindow = messages;

    /**
     * ★ 工具输出折叠阶梯（用户提的机制，本轮落地）：
     * **先静默折远处的大工具结果，还高才提示用户** ——
     * 真机数据支持这条：会话里工具结果占 74% 的 token，而它们的原文**大多可以重跑工具再取**。
     *
     * 三条纪律：① 这是**读时视图**（库里原文一字不动，"取回"就是重跑工具）；
     * ② 最近 3 轮、最近 2 条工具结果**绝不折**（当前正在干的事依赖它们）；
     * ③ 只有水位真的到 `FOLD_TRIGGER_RATIO`（0.5）才折 —— 与横幅**同一把尺子**，
     *    否则就是"水位没超却动了上下文"的无谓改动。
     */
    let foldedToolOutputs = 0;
    try {
      const windowTokens = getTokenTracker().getContextWindow() || this.config.contextWindow || 128000;
      const available = Math.max(16000, Math.round(windowTokens * 0.9));
      // ★ 原始 token（选择前）：选择后的读数在长会话里恒贴近预算，折叠会让它不降反升
      const before = estimateRawContextTokens(messages as never[]);
      if (shouldFoldToolOutputs(before / available)) {
        const fold = foldToolOutputsUnderTarget(messages, {
          targetTokens: Math.floor(available * FOLD_TARGET_RATIO),
          estimate: (ms) => estimateRawContextTokens(ms as never[]),
        });
        if (fold.candidates.length > 0) {
          messages = fold.messages;
          foldedToolOutputs = fold.candidates.length;
          console.log(
            `[fold] 已折叠 ${foldedToolOutputs} 条较远的工具输出（省 ${fold.savedChars} 字符；最近 2 条结果未动）`,
          );
        }
      }
    } catch (e) {
      /* 折叠失败不许影响正常请求：如实上报，按未折叠继续 */
      reportPersistFailure("loop.foldToolOutputs", e, "工具输出折叠失败（本次未折叠，上下文可能偏高）");
    }

    // Fingerprint MUST include tool call statuses + result presence, because
    // tool calls transition from "running" → "done" without changing message count,
    // content length, or toolCalls.length. Without this, the cache returns stale
    // messages where tool results are missing, causing the LLM to retry tool calls.
    const lastRaw = messages[messages.length - 1];
    const lastFingerprint = this.rawMessageFingerprint(lastRaw);

    if (llmMessages !== null) {
      // 探针缓存命中：上面已经复用了转换结果，这里不再转换，也不重写缓存
    } else if (
      this.msgCache &&
      this.msgCache.sessionId === sessionId &&
      this.msgCache.rawCount === messages.length &&
      this.msgCache.rawLastId === (lastRaw?.id || "") &&
      this.msgCache.rawLastFingerprint === lastFingerprint
    ) {
      // Cache hit — no changes since last build (same iteration, multiple calls)
      llmMessages = [...this.msgCache.llmMessages];
    } else if (
      this.msgCache &&
      this.msgCache.sessionId === sessionId &&
      messages.length > this.msgCache.rawCount &&
      /**
       * ★ 窗口滑动（预算把最旧几条挤出去）时第一条 id 会变 —— 那**不是**纯追加，
       * 缓存里的转换结果不再对应同一段历史 ⇒ 走整建，避免把两条时间线拼在一起。
       */
      messages[0]?.id === this.msgCache.rawFirstId
    ) {
      // New messages appended — incremental conversion
      // Re-convert from the last cached raw message (it may have been updated during streaming)
      const staleFromRaw = Math.max(0, this.msgCache.rawCount - 1);
      const newMessages = messages.slice(staleFromRaw);
      const newLLM = this.convertMessagesToLLM(newMessages);

      // Find where to splice in the LLM array — locate the LLM message
      // that corresponds to the stale raw message
      const staleRawId = messages[staleFromRaw]?.id;
      let spliceIdx = this.msgCache.llmMessages.length;
      if (staleRawId) {
        const idx = this.msgCache.llmMessages.findIndex(
          (m) => m.id === staleRawId || (typeof m.id === "string" && m.id.startsWith(`${staleRawId}-tool-`)),
        );
        if (idx >= 0) spliceIdx = idx;
      }

      llmMessages = [
        ...this.msgCache.llmMessages.slice(0, spliceIdx),
        ...newLLM,
      ];

      this.msgCache = {
        sessionId,
        totalVisible: probeTotal,
        rawCount: messages.length,
        rawFirstId: messages[0]?.id || "",
        rawLastId: lastRaw?.id || "",
        rawLastFingerprint: lastFingerprint,
        rawMessages: rawWindow,
        llmMessages: [...llmMessages],
      };
    } else {
      // Full rebuild — first call, session change, compaction (count decreased), or window slide
      llmMessages = this.convertMessagesToLLM(messages);
      this.msgCache = {
        sessionId,
        totalVisible: probeTotal,
        rawCount: messages.length,
        rawFirstId: messages[0]?.id || "",
        rawLastId: lastRaw?.id || "",
        rawLastFingerprint: lastFingerprint,
        rawMessages: rawWindow,
        llmMessages: [...llmMessages],
      };
    }

    // --- E6: Intelligent context selection ---
    // 2026-09 token 审计：预算对齐模型真实窗口（tracker.contextWindow，可由
    // provider.listModels 解析），不再用固定 100000 伪 token（=400k 字符，中文
    // 可超真实窗口致服务端截断/400）。窗口 90% 兜底 —— 压缩（0.8 阈值）先于
    // 它触发，select 仅在压缩后仍超限时做最后防线。
    // 先裁剪陈旧超大工具结果（保留最近 2 条完整；对标 dsh tool-result-pruner
    // head/tail 策略，防止单个 read/bash 结果 ≈12-25k token 占据大量预算）。
    const prunedForSelect = pruneStaleToolResults(llmMessages);
    phase("prune");
    const contextWindow = getTokenTracker().getContextWindow() || this.config.contextWindow || 128000;
    const selectBudgetTokens = Math.max(16_000, Math.round(contextWindow * 0.9));
    const selected = this.selectMessagesByPriority(prunedForSelect, selectBudgetTokens);
    phase("select");

    // Filter orphan tool messages AND strip dangling tool_calls —— 实现已抽到
    // `tool-pairing.ts`（唯一实现 + 纯函数判据）。三种形态：
    // 1. 孤儿 tool 结果（没有 assistant 声明）→ 丢；
    // 2. assistant 有 tool_calls 但一条结果都没有 → 整块剥掉（否则模型重试"挂起的调用"）；
    // 3. 部分结果 → 只保留有结果的那些（DeepSeek/OpenAI 严格配对，不然 400）。
    const pairing = enforceToolPairing(selected);
    const valid: any[] = pairing.messages;
    /**
     * A2（GOAL-18）：**目标模式里配对不许被静默切开**。
     *
     * `enforceToolPairing` 是请求侧的最后一道结构保证（否则 API 直接 400）；
     * 但它在目标模式里触发意味着"模型看到的历史和它实际做过的操作不再一致"——
     * 继续跑只会重复劳动或基于错误前提改代码。所以这里把目标置 `blocked`
     * （`context_conflict`），让 Runner 在阶段边界停下来、原因在界面上可见。
     *
     * 普通会话（没有活跃目标）保持既有行为：只有 context-visibility 的计数。
     * 只在**真的剥了东西**时才会去问目标（零成本：没有目标时一次内存读）。
     */
    if (pairing.strippedToolCalls > 0 || pairing.droppedOrphanToolResults > 0) {
      try {
        reportGoalContextConflict(
          sessionId,
          `工具配对在上下文精简后被切开（剥掉 ${pairing.strippedToolCalls} 个调用 / ${pairing.droppedOrphanToolResults} 条结果）`,
          this.config.goalStore,
        );
      } catch (e) {
        console.warn("[AgenticLoop] context_conflict 判定失败（不影响本轮）:", e);
      }
    }
    /**
     * 第 122 轮 B 项：这些剥离原来**只写 console.warn**（界面上完全看不到），
     * 而它们正是"模型突然忘了自己调过什么工具"的直接原因。计数后交给
     * `context-visibility` 投给界面（见下面 `recordContextDrop` 的注释）。
     */
    const strippedToolCallMessages = pairing.strippedToolCallMessages;
    const strippedToolCalls = pairing.strippedToolCalls;

    // --- 上下文折叠（防"失忆"重复劳动 → 省 token）---
    // selectMessagesByPriority 超预算时会丢弃最早消息（无摘要）。对长任务，
    // 被丢的是早期 read/grep/bash 结果与旧轮次 —— 模型失忆后会重新读取/
    // 重复执行，消耗反而随轮次膨胀。这里在截断发生后，为被丢弃的操作插入
    // 一条零成本紧凑摘要（不调 LLM），保留下文可读。已存在折叠行则跳过
    // （避免每轮重复累积）。对标 dsh compaction 的语义化替换思想。
    let droppedCount = 0;
    let droppedStats: ReturnType<typeof foldStats> | null = null;
    let foldInserted = false;
    if (valid.length > 0 && llmMessages.length > valid.length) {
      const dropped = llmMessages.filter((m: any) => !valid.includes(m));
      droppedCount = dropped.length;
      if (dropped.length > 0) {
        droppedStats = foldStats(dropped);
    phase("fold");
        if (!valid.some((m: any) => isFoldMessage(m))) {
          const foldMsg = renderFoldSummary(droppedStats, "zh");
          valid.unshift({ role: "user", content: foldMsg, id: `ctx-fold-${Date.now()}` } as any);
          foldInserted = true;
        }
      }
    }

    /**
     * ## 第 122 轮 B 项：把"这一轮丢了什么"**同时**投给界面
     *
     * 上面那条 `[上下文精简]` 摘要只进了**模型**的消息数组（`valid`），不落库、
     * 不上界面；`3138`/`3142` 那两处剥离更是只写 `console.warn`。
     * 结果是：模型少了半截上下文，用户只看到"回答变差了" —— 归因必然是「模型不行」。
     *
     * 这里把**已经算出来的同一份事实**投给 `context-visibility`，
     * 由水位提示条把"再这样下去会丢"改成"这一轮已经丢了"。
     * ⚠️ 纯通知：`recordContextDrop` 内部吞掉所有异常，不影响本函数的返回值。
     */
    if (droppedCount > 0 || strippedToolCallMessages > 0) {
      recordContextDrop(this.currentSessionId ?? "", {
        droppedMessages: droppedCount,
        toolCounts: droppedStats?.toolCounts ?? {},
        strippedToolCallMessages,
        strippedToolCalls,
        foldSummaryInserted: foldInserted,
      });
    }

    // P0-3: Micro-compact — replace old tool result content with placeholders
    // to reduce context pressure without expensive LLM summarization.
    // This runs BEFORE the pressure check in run(), so if micro-compact
    // reduces pressure enough, full compaction is avoided.
    // Pressure-driven: only prune when the context is actually crowded
    // (message count AND estimated pressure above thresholds). With a
    // model-aware contextWindow, low-pressure sessions keep full detail.
    let finalMessages = valid;
    if (valid.length > KEEP_RECENT_MESSAGES_FOR_MICRO_COMPACT) {
      const prePressure = this.estimateContextPressure(valid);
      if (prePressure >= MICRO_COMPACT_PRESSURE_THRESHOLD) {
        const { microCompact } = await import("./micro-compact");
        /**
         * 第 84 波（审计修正）：这里原来用 `isAlreadyMicroCompacted(valid)` 当闸门 ——
         * 那个函数只会回答"列表里**是否出现过**占位符"。于是一旦压缩过一次，
         * 后续即使又积累了成百上千条新的工具结果也不会再压（"已经是压缩过的了"），
         * 上下文压力照样顶满。
         *
         * `microCompact` 本身是**幂等**的：它内部会跳过已经是占位符的消息
         * （见 micro-compact.ts 的 `[Tool result pruned …]` 跳过分支），
         * 没有可压的就返回 compactedCount=0。所以直接让它自己判断更准确，
         * 也去掉了这个语义错误的闸门。
         */
        const microResult = microCompact(valid, {
          keepRecent:
            this.state.contextPressure >= 0.9 ? 2 : this.state.contextPressure >= 0.8 ? 5 : undefined,
        });
        if (microResult.compactedCount > 0) {
          finalMessages = microResult.messages;
        }
      }
    }

    /**
     * ## C03：最小工作集（Working Set）—— 请求侧的**最后一道**收口
     *
     * 到这里 `finalMessages` 已经过「按优先级选择 + 工具配对过滤 + 微压缩」，但它仍然是
     * **一大段历史**：选择器的预算口径是「窗口 × 0.9」，而真正可用的预算还要扣掉
     * **输出预留**与**系统提示词**（两者都不在这个数组里，却真实占着窗口）。于是长会话里
     * 请求仍可能贴着甚至超过窗口；更关键的是，被挤掉的那些消息**连索引都没有** ——
     * 模型不知道它们存在，只能把读过的文件重读一遍、把跑过的命令重跑一遍
     * （长尾任务的主要浪费形态）。
     *
     * 这里把它收口成最小工作集：
     * - **必选**：全部 system 消息、最近几轮（`keepRecent`）、最后一条 user 消息，
     *   以及**压缩 / 换段 marker**（`protectedIds`，见下面那段注释）；
     * - 其余从新到旧在预算内填，放不下的**移出视图**并留下 Pager 索引；
     * - 索引作为**一条尾部 user 消息**插在最后一条 user 消息之前（稳定前缀 + 易变尾部，
     *   见 `attachWorkingSetIndex` 的注释）。
     *
     * ## 灰度安全（判据 WS-5 / WS-9）
     *
     * `segmentEpochs` 关着、且消息估算**没超预算** ⇒ 这里**完全不动**，请求逐字节与改前一致。
     * 即使进来了（默认开启，或超预算），只要全部放得下，`planWorkingSet` 返回的 `selected` 就是**入参那个数组**
     * （引用相等）⇒ 依然零行为变化。默认开启 + 短历史（WS-9）连清单都不记 `workingSet` 字段。
     *
     * ⚠️ 失败不许影响请求：计划算不出来就按原样发（工作集是"更好"，不是"必须"）。
     */
    let workingSetStats: ContextManifestWorkingSet | undefined;
    /**
     * ## 高优先缺陷修复（2026-11）：压缩 / 换段 marker 必须**永不被移出视图**
     *
     * 模型视图是 `[marker, ...cutoff 之后]`（`context-view.ts::applyContextCutoff`），
     * marker 因此**排在最旧的一端**。而工作集的规则是「超预算时只移出最旧的那一段」——
     * 于是长会话里第一个被移出的恰好是 marker，模型只剩索引里一行 80 字摘要，
     * 而被它摘要的那段历史又已经不在视图里 ⇒ **唯一自动摘要丢失**（判据 WS-8）。
     *
     * 受保护 id 从**存储形状的这一份消息**里算（`messages` 是 `listMessages` 读到的
     * 模型视图：`applyContextCutoff` 的投影结果，metadata 还在）：
     * - `metadata.contextEpoch` 存在 ⇒ epoch marker（压缩 / 换段都是它）；
     * - `id` 以 `compact-` 开头 ⇒ `nextCompactionMarkerId` 造的 marker（读不到元数据时的兜底）。
     *
     * 为什么不额外 `listTimelineMessages()`：这里只需要「**会进这次请求的** marker」，
     * 而它必然在这一份视图里（更早的 marker 已经被投影排除、根本不在请求里，保护它没有意义）；
     * 再全量读一次时间线等于每个迭代多一次全量 IO（`list` 那一步已经是热路径，见第 180 波打点）。
     */
    const protectedIds = collectProtectedContextIds(messages);
    /**
     * 压力口径的输入 = **工作集之前**的这一份（见 `lastPressureBasis` 的注释）：
     * 必须先存下来，再让工作集去截请求数组。
     */
    this.lastPressureBasis = finalMessages;
    try {
      const workingSet = this.applyWorkingSet(finalMessages, protectedIds);
      if (workingSet.applied) {
        finalMessages = workingSet.messages;
        workingSetStats = workingSet.stats;
      }
    } catch (e) {
      /**
       * 用 `console.warn` 而不是上报通道：这是**请求侧**的降级（按原样发送），
       * 不产生用户可见的失败，也不需要用户动作（与 `foldToolOutputs` 的分类相反）。
       */
      console.warn("[working-set] 计划失败（本次按原样发送）:", e);
    }

    /**
     * C03 / WS-8：**受保护 marker 是否真的还在请求里**（真机可取证）。
     *
     * 只在存在「压缩 / 换段 marker」时打印（普通会话零噪音）：把 marker id 与这一份
     * 请求的完整 id 列表打出来，真机不必开 devtools 也能复核「marker 没被工作集移出」。
     * 纯诊断，不改任何请求内容。
     */
    if (protectedIds.size > 0) {
      const requestIds = finalMessages
        .map((message: any) => (typeof message?.id === "string" ? message.id : ""))
        .filter((id: string) => id.length > 0);
      console.log(
        `[working-set] protected markers kept: ${[...protectedIds].join(",")}; ` +
        `request messages=${finalMessages.length}; evicted=${workingSetStats?.evicted ?? 0}; ` +
        `request ids=${requestIds.join(",")}`,
      );
    }

    /**
     * **第 179 波：把"非模型开销"拆开量一量** ✓（目标②，§13.69 说模型占 85% ✓）。
     *
     * 残差 15% 里到底是谁 ✓：`buildMessages`（上下文重建 ✓，这一段 ✓）
     * 还是工具执行/收尾（下一段 ✓）✗ —— 打一个**开始时刻** ✓，让 `callLLM` 里那行
     * `llm timing` 附上 `ctx=…ms`（从本行到真正发请求 ✓）✓。
     */
    /**
     * **第 180 波：把"非模型开销"再往下拆一层** ✓（目标②，§13.72 ✓）。
     *
     * `ctx=1.8s/轮` 已经确定"几乎全是上下文重建" ✓，但**重建里哪一步**还是黑盒 ✗。
     * 这里先把已经量到的两步打出来 ✓（`list`=读有界窗口 ✓、`filter`=过滤隐藏 ✓），
     * 外部那一刻的总耗时由 `llm timing` 的 `ctx=` 给出 ✓ ⇒ 两者相减就是**余下各步**的合计 ✓。
     */
    const buildMessagesT0 = Date.now();
    this.lastBuildMessagesAt = buildMessagesT0;
    debugLog(
      "agent-loop",
      `buildMessages raw: ${messages.length}, llm: ${llmMessages.length}, selected: ${valid.length}, final: ${finalMessages.length}`,
      `| 分段 ${Object.entries(phaseT)
        .map(([k, v]) => `${k}=${v}ms`)
        .join(" ")}`,
      `| 至今 ${Date.now() - buildMessagesT0}ms`,
    );
    // Diagnostic: 逐条 dump 仅在调试模式输出 — 长会话（数百条消息）每次迭代
    // 全量打印产生数千行 console 噪音，拖慢 devtools 且掩盖真实错误。
    // 设置 DEBUG_BUILD_MESSAGES=1 可恢复逐条诊断。
    if (typeof process !== "undefined" && process.env?.DEBUG_BUILD_MESSAGES === "1") {
      for (const m of finalMessages) {
        if (m.role === "tool") {
          console.log(`  [buildMessages] tool result: toolCallId=${m.toolCallId}, content_len=${(m.content || "").length}, preview=${(m.content || "").substring(0, 120)}`);
        } else if (m.role === "assistant" && m.tool_calls) {
          console.log(`  [buildMessages] assistant ${m.id}: tool_calls=[${m.tool_calls.map((tc: any) => tc.function?.name).join(",")}], content_len=${(m.content || "").length}`);
        } else if (m.role === "user") {
          console.log(`  [buildMessages] user ${m.id}: content_len=${(m.content || "").length}, preview=${(m.content || "").substring(0, 80)}`);
        }
      }
    }
    await this.recordContextManifest(sessionId, finalMessages, workingSetStats);
    return finalMessages;
  }

  /**
   * 一条存储消息的**指纹**（增量缓存与页尾增量的唯一失效口径）。
   *
   * 为什么必须带 toolCalls 的 `status` 与 `result` 有无：工具调用会从
   * "running" → "done" 而**条数、正文长度、toolCalls.length 都不变**；
   * 只看内容长度会把「结果还没回填」的旧消息当成最新，模型于是重试已经跑完的工具。
   *
   * 与改前逐字段同义（id/正文长度/工具调用数/状态/调用签名），只是把
   * `content` 不是字符串（多模态块）时的 `undefined.length` 换成可序列化长度。
   */
  private rawMessageFingerprint(message: any): string {
    if (!message || typeof message.id !== "string") return "";
    const content = message.content;
    const contentLength =
      typeof content === "string"
        ? content.length
        : content && typeof content === "object"
          ? JSON.stringify(content).length
          : 0;
    const toolCallSig = Array.isArray(message.toolCalls)
      ? message.toolCalls.map((tc: any) => `${tc?.status}:${tc?.result ? "1" : "0"}`).join(",")
      : "";
    return `${message.id}:${contentLength}:${message.toolCalls?.length || 0}:${message.status}:${toolCallSig}`;
  }

  /**
   * **页尾增量**：把探针页接到缓存窗口的末尾。
   *
   * 三个前提（任一不满足就返回 null，由调用方退回**有界整读**）：
   * 1. 只有「末尾追加」（总数变大）；压缩/删除让总数变少时缓存窗口不再连续；
   * 2. 缓存最后一条必须出现在探针页里 —— 否则一次追加超过一页，中间那段没读到；
   * 3. 探针页里锚点之前的消息必须与缓存逐条同 id、同指纹 —— 证明缓存尾巴没被改写。
   *
   * 拼接后仍走 `trimContextWindow`：预算滑动时从头部裁、保住压缩 marker，
   * 保证缓存里留下的仍是**同一个有界窗口算法**的结果。
   */
  private spliceContextWindowTail(
    probe: ContextWindowPage,
    probeTotal: number,
    charBudget: number,
  ): any[] | null {
    const cache = this.msgCache;
    if (!cache || !Array.isArray(cache.rawMessages) || cache.rawMessages.length === 0) return null;
    if (typeof cache.totalVisible !== "number") return null;
    if (!Number.isFinite(probeTotal) || probeTotal <= cache.totalVisible) return null;
    const items = Array.isArray(probe.items) ? probe.items : [];
    if (items.length === 0) return null;
    const anchorIdx = items.findIndex((m: any) => m?.id === cache.rawLastId);
    if (anchorIdx < 0) return null;
    const anchored = cache.rawMessages;
    const baseStart = anchored.length - 1 - anchorIdx;
    if (baseStart < 0) return null;
    for (let i = 0; i < anchorIdx; i++) {
      const cached = anchored[baseStart + i];
      if (!cached || cached.id !== items[i]?.id) return null;
      if (this.rawMessageFingerprint(cached) !== this.rawMessageFingerprint(items[i])) return null;
    }
    const merged = [...anchored.slice(0, baseStart), ...items];
    /**
     * 与 `listMessages` 的模型视图保持同一口径：若新页里带了压缩/换段 marker，
     * 先按最新 epoch 的 cutoff 投影（丢掉旧段），再按预算裁。
     * 正常路径上压缩/换段会清 `msgCache`（走整读），这里是防御性的一致化。
     */
    const projected = applyContextCutoff(merged as ContextEpochMessageLike[]).messages as any[];
    const trimmed = trimContextWindow(projected, charBudget);
    return trimmed.messages;
  }

  /**
   * C03/C04：记录**这一次请求**的上下文清单（哪些消息、四类来源字符、预算、段）。
   *
   * 只记 id 与统计，不记正文（正文在 JSONL / messages 里，按 id 可还原）。
   * 去重：同一份 messageIds + 段 + cutoff 连续出现时只记一次（buildMessages 会被
   * 重试/重建多次调用，不去重会把事件表撑成每轮十几条）。
   *
   * C04 补全：
   * - `version` 由 `buildContextManifest` 写入；
   * - `prefixHash` 由 `computePrefixHash` 按「system + 第一条 user」计算；
   * - `evictedIds` 用 `diffManifests` 对**上一份同会话 manifest**求差集
   *   （上一份优先取内存环；进程重启后回读 settings，见 `loadManifests`）。
   *
   * C03：`workingSet` 由 `applyWorkingSet` 算好后传进来（**只有真的走了工作集**才有值）——
   * 它记的是这一轮工作集的四个数字，不是索引正文（见 `ContextManifestWorkingSet` 的注释）。
   */
  private async recordContextManifest(
    sessionId: string,
    messages: any[],
    workingSet?: ContextManifestWorkingSet,
  ): Promise<void> {
    try {
      const messageIds = messages
        .map((m) => (typeof m?.id === "string" ? m.id : ""))
        .filter((id) => id.length > 0);
      const segment = await this.segmentInfoForManifest(sessionId, messages);
      const manifest = buildContextManifest({
        sessionId,
        segmentSeq: segment.segmentSeq,
        epochId: segment.epochId,
        cutoffMessageId: segment.cutoffMessageId,
        pressure: this.state.contextPressure,
        budgetTokens: this.config.contextWindow ?? 0,
        estimatedTokens: this.estimateContextPressure(messages) * (this.config.contextWindow ?? 0),
        messages,
        ...(workingSet ? { workingSet } : {}),
      });
      const key = `${manifest.segmentSeq}|${manifest.cutoffMessageId ?? ""}|${manifest.messageIds.join(",")}|${manifest.sources.chat + manifest.sources.tool + manifest.sources.memory}`;
      if (key === this.lastManifestKey) return;
      this.lastManifestKey = key;
      /* 前缀摘要只在真要落一条时才算（buildMessages 一轮会进来多次） */
      manifest.prefixHash = computePrefixHash(messages, this.turnSystemPrompt);
      /**
       * 淘汰集合：相对上一份同会话 manifest。首份为空数组（没有「上一份」可差）。
       * `loadManifests` 在内存环为空时会回读 settings —— 进程重启后的第一份也能对齐。
       */
      const previousList = loadManifests(sessionId);
      const previous = previousList.length > 0 ? previousList[previousList.length - 1] : undefined;
      manifest.evictedIds = previous ? diffManifests(previous, manifest).removedIds : [];
      recordManifest(manifest);
    } catch (e) {
      /* 清单是诊断面：写不进去不影响这一轮请求 */
      console.warn("[context-manifest] 记录失败（已忽略）:", e);
    }
  }

  /**
   * C03：把「最终消息」收口成**最小工作集**（请求侧最后一道，纯计算 + 一条索引消息）。
   *
   * 返回 `applied: false` 表示**这一轮没有产生工作集效果**（闸门没开，或开了但一条都没移出）——
   * 消息原样返回，调用方据此不记录 `workingSet` 字段（见 `ContextManifestWorkingSet` 的注释：
   * 没有该字段 = 旧记录或未触发工作集）。
   *
   * `protectedIds` 是**压缩 / 换段 marker** 的 id（由调用方从存储形状的消息算出来）：
   * 它们必须留在请求里（见调用处那段注释与判据 WS-8），两个 `planWorkingSet` 调用
   * 都要带上 —— 只带第一次的话，索引预扣后的「重算」会再把 marker 移出视图，
   * 等于没修。
   */
  private applyWorkingSet(
    messages: any[],
    protectedIds: ReadonlySet<string> = new Set<string>(),
  ): {
    applied: boolean;
    messages: any[];
    stats?: ContextManifestWorkingSet;
  } {
    const budget = this.workingSetBudget();
    /**
     * 一次估算、多次复用：重算预算时还要再算一遍，而 `estimateTokens` 对长工具结果是
     * 抽样扫描（O(64K) 量级）——同一个 `buildMessages` 里算三遍纯属浪费。
     */
    const costCache = new Map<unknown, number>();
    const estimateMessage = (message: any): number => {
      const key = message && typeof message === "object" ? message : String(message);
      const hit = costCache.get(key);
      if (hit !== undefined) return hit;
      const value = estimateRawContextTokens([message]);
      costCache.set(key, value);
      return value;
    };

    let estimated = 0;
    for (const message of messages) estimated += estimateMessage(message);

    /**
     * **灰度闸门**：`segmentEpochs` 开着 **或** 消息估算超过预算才启用。
     * 两者都不成立 ⇒ 连 `planWorkingSet` 都不跑，请求与改前**逐字节一致**（判据 WS-5）。
     */
    if (!budget.segmentEpochs && estimated <= budget.budgetTokens) {
      return { applied: false, messages };
    }

    let plan = planWorkingSet<any>({
      messages,
      budgetTokens: budget.budgetTokens,
      estimate: estimateMessage,
      protectedIds,
    });

    /**
     * **索引消息也占 token**：它插进请求之后，实际发出的一轮比 `plan.tokens` 多出那一段
     * （40 行索引在长 id/长摘要下能有上千 token）。所以先量出索引的估算量、从预算里**预扣**
     * 再重算一次（最多 3 轮，收敛即停）—— 否则「工作集把请求压进预算」这句话在边界上是假的。
     */
    for (let pass = 0; pass < 3; pass += 1) {
      if (plan.indexLines.length === 0) break;
      const indexCost = Math.max(
        0,
        Math.ceil(estimateMessage({ role: "user", content: renderWorkingSetIndexMessage(plan.indexLines) })),
      );
      const remaining = budget.budgetTokens - indexCost;
      if (plan.tokens <= remaining) break;
      const next = planWorkingSet<any>({
        messages,
        budgetTokens: Math.max(0, remaining),
        estimate: estimateMessage,
        protectedIds,
      });
      const stable =
        next.evicted.length === plan.evicted.length &&
        next.indexLines.length === plan.indexLines.length;
      plan = next;
      if (stable) break;
    }

    const stats: ContextManifestWorkingSet = {
      budgetTokens: budget.budgetTokens,
      selected: plan.selected.length,
      evicted: plan.evicted.length,
      indexLines: plan.indexLines.length,
    };
    if (plan.evicted.length === 0 || plan.indexLines.length === 0) {
      /**
       * 一条都没移出（例如 `segmentEpochs` 开着而历史很短）⇒ **消息不动、也不记清单字段**。
       *
       * 2026-11-06（WS-9）：这里原来返回 `applied: true` + 全 0 统计，于是默认开启下
       * 一条短历史的清单里会出现 `{evicted:0, indexLines:0}` —— 而 `ContextManifestWorkingSet`
       * 的文档口径是「旧记录或未触发工作集时没有该字段」，
       * 两者矛盾；也会让「零变化」只对请求成立、对清单不成立。
       *
       * 请求字节本来就没动（全放得下时 `plan.selected === messages`，见 `planWorkingSet` 规则 4），
       * 所以这里只改**记录口径**：返回 `applied: false`，调用方据此不写 `workingSet`。
       */
      return { applied: false, messages: plan.selected };
    }
    debugLog(
      "agent-loop",
      `[working-set] window=${budget.windowTokens} outputReserve=${budget.outputReserve}`,
      `system=${budget.systemPromptTokens} memory=${budget.memoryTokens}`,
      `budget=${budget.budgetTokens} selected=${stats.selected} evicted=${stats.evicted} indexLines=${stats.indexLines}`,
    );
    return { applied: true, messages: this.attachWorkingSetIndex(plan.selected, plan.indexLines), stats };
  }

  /**
   * C03：把 Pager 索引**作为一条尾部 user 消息**插在最后一条 user 消息之前。
   *
   * ## 为什么插在"最后一条 user 之前"而不是开头
   *
   * 稳定前缀 = system + 最早那几条消息；provider 的前缀缓存命中的就是这段稳定字节。
   * 索引行来自「刚被移出的最旧那一段」，**每轮都可能变**——插到第一条会把整段稳定前缀挤走
   * （`dsh-d5-prefix-cache-stability` 守的就是这条），插在最后一条 user 之前则：
   * ① 仍然在尾部（稳定前缀一字不动）；② 「用户当下要什么」依旧是最后一条 user 消息。
   *
   * ## 边界
   *
   * 最后一条 user 消息恰好是**第 0 条**时（例如可见集只剩一条压缩摘要标记 + 工具结果），
   * **追加到末尾**而不是插到开头 —— 「不许动第一条」优先（判据 WS-5 的变异就是插到第一条）。
   */
  private attachWorkingSetIndex(messages: any[], indexLines: readonly string[]): any[] {
    const content = renderWorkingSetIndexMessage(indexLines);
    if (!content) return messages;
    /**
     * id 必须**确定**：`manifest` 按 id 记录这一轮带了什么，用 `Date.now()` 会让每轮多一条
     * 「新 id」（清单差异被噪声淹没）；这条消息也不落库，固定 id 不会撞车。
     */
    const indexMessage = { id: "ctx-workingset-index", role: "user", content, status: "done" };
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") {
        lastUser = i;
        break;
      }
    }
    const insertAt = lastUser > 0 ? lastUser : messages.length;
    if (insertAt >= messages.length) return [...messages, indexMessage];
    return [...messages.slice(0, insertAt), indexMessage, ...messages.slice(insertAt)];
  }

  /**
   * C03：最小工作集的**可用预算**（tokens）= 窗口 − 输出预留 − 系统提示词 − 记忆块。
   *
   * 每一项怎么来（每一层都有兜底，**不许 NaN / 负数**——负预算会让 `planWorkingSet`
   * 把可选消息全移出，静默丢光历史）：
   *
   * - **窗口**：`TokenTracker`（由模型目录解析）→ `config.contextWindow` → 128k 兜底；
   * - **输出预留**：`codem-context-config.outputReserve`（设置面板可改）→ 4096；
   * - **系统提示词**：本轮**实测**（`turnSystemPrompt` 的估算，见 `run()` 每轮写入）→
   *   面板配置的 `systemPromptTokens`（默认 2000）→ 保守兜底；
   * - **记忆块**：本仓的记忆注入**就在系统提示词内部**（`core/llm/index.ts` 把
   *   `memoryInstructions` / `memoryTailInstructions` 交给 `buildSystemPrompt` 拼成同一条提示词），
   *   所以实测的 `systemPromptTokens` **已经含它**。这一项显式保留、记 0：
   *   再扣一次会把预算压小（长会话里等于多移出一批消息，纯损失）。
   *   项本身不省略，是为了让公式与「为什么是 0」写在同一个地方。
   *
   * `segmentEpochs` 一并读回（同一个 `getConfig()` 调用），供调用方判断灰度闸门。
   */
  private workingSetBudget(): {
    budgetTokens: number;
    windowTokens: number;
    outputReserve: number;
    systemPromptTokens: number;
    memoryTokens: number;
    segmentEpochs: boolean;
  } {
    const positive = (value: unknown, fallback: number): number => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    const windowTokens = Math.floor(
      positive(getTokenTracker().getContextWindow(), positive(this.config.contextWindow, 128_000)),
    );
    let outputReserve = 4096;
    let configuredSystemTokens = 2000;
    let segmentEpochs = false;
    try {
      const cfg = getContextManager().getConfig();
      outputReserve = Math.max(0, Math.floor(positive(cfg?.outputReserve, 4096)));
      configuredSystemTokens = Math.max(0, Math.floor(positive(cfg?.systemPromptTokens, 2000)));
      segmentEpochs = cfg?.segmentEpochs === true;
    } catch (e) {
      /* 配置读不到就用保守默认（宁可少移出，也不要凭空把历史移光） */
      console.warn("[working-set] 读取上下文配置失败（用保守默认预算）:", e);
    }
    let measuredSystemTokens = 0;
    try {
      measuredSystemTokens = Math.max(0, Math.ceil(estimateTokens(this.turnSystemPrompt)));
    } catch {
      measuredSystemTokens = 0;
    }
    const systemPromptTokens = measuredSystemTokens > 0 ? measuredSystemTokens : configuredSystemTokens;
    const memoryTokens = 0;
    const budgetTokens = Math.max(0, Math.floor(windowTokens - outputReserve - systemPromptTokens - memoryTokens));
    return {
      budgetTokens,
      windowTokens,
      outputReserve,
      systemPromptTokens,
      memoryTokens,
      segmentEpochs,
    };
  }

  /**
   * C04：取本次请求的段信息（**每轮只全量读一次时间线**）。
   *
   * 视图里带 `metadata.contextEpoch` 的 marker 是段的权威投影；若它与缓存不一致
   * （轮内刚换过段），立刻重读 —— 否则这一轮剩下的请求都会带着旧段号，复盘时会
   * 把「已经在新段里」误读成「还在旧段」。
   */
  private async segmentInfoForManifest(
    sessionId: string,
    messages: any[],
  ): Promise<{ segmentSeq: number; epochId?: string; cutoffMessageId?: string }> {
    let marker: ContextEpoch | null = null;
    for (const message of messages) {
      marker = readContextEpochOf(message);
      if (marker) break;
    }
    const cached = this.manifestSegmentCache.get(sessionId);
    const stale =
      !cached ||
      (marker !== null &&
        (marker.segmentSeq !== cached.segmentSeq || marker.epochId !== cached.epochId));
    if (!stale && cached) return cached;
    const fresh = await currentSegmentInfo(sessionId);
    this.manifestSegmentCache.set(sessionId, fresh);
    return fresh;
  }

  /** Convert raw DB messages to LLM API format, stripping system-reminder tags and stale custom instructions */
  private convertMessagesToLLM(messages: any[]): any[] {
    const llmMessages = this.getMessageStorage().messagesToLLMMessages(messages);
    for (const msg of llmMessages) {
      if (typeof msg.content === "string") {
        // Strip system-reminder tags
        msg.content = msg.content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
        // Strip stale custom instructions from old tool results — these cause the LLM to
        // carry over one-time instructions (e.g., "append not overwrite") to future writes,
        // creating confusion and loops. Replace with a neutral summary.
        if (msg.role === "tool" && msg.content.includes("User gave") && msg.content.includes("custom instruction")) {
          msg.content = "[This write was not executed — user provided a one-time instruction that was already handled in that iteration. No action needed.]";
        }
      }
    }
    return llmMessages;
  }

  /**
   * E6: Priority-based message selection when context exceeds token budget.
   *
   * 第 47 轮（P2-D8/D12）：实现搬到 `compaction-budget.ts::selectMessagesByPriority` ——
   * `ContextMonitor` 面板要显示"模型实际收到的上下文占用"，就必须与循环用**同一份**
   * 选择算法；两份实现在这种地方必然分叉（面板显示 130%、模型其实只收到一半）。
   * 这里保留薄封装，语义与抽取前逐字一致。
   */
  private selectMessagesByPriority(messages: any[], maxTokens: number): any[] {
    return selectMessagesByPriority(messages, maxTokens);
  }

  /**
   * Resolve the current model's real context window and sync it into
   * TokenTracker. Uses the provider's model list (dynamic + static).
   * Falls back to the configured default when the model is unknown.
   */
  private async resolveModelContextWindow(sessionId?: string): Promise<void> {
    try {
      const model = this.config.model || (this.provider as any).id;
      const models = await this.provider.listModels();
      const match = models.find((m: any) => m.id === model);
      if (match?.contextWindow) {
        getTokenTracker().setContextWindow(match.contextWindow);
        if (sessionId) getTokenTracker().setSessionContextWindow(sessionId, match.contextWindow);
        console.log(`[AgenticLoop] Model-aware context window: ${model} = ${match.contextWindow} tokens`);
      } else if (sessionId && this.config.contextWindow) {
        getTokenTracker().setSessionContextWindow(sessionId, this.config.contextWindow);
        console.log(
          `[AgenticLoop] Model-aware context window (config fallback): ${model} = ${this.config.contextWindow} tokens`,
        );
      }
    } catch (e) {
      console.warn(`[AgenticLoop] Failed to resolve context window (keeping default):`, e);
    }
  }

  /**
   * 估算本回合的上下文压力（0-1）。
   *
   * ## CMP-P-1：工具表 + 系统提示词**必须**计入首轮压力
   *
   * 旧实现：`const tools = (this as any).currentToolDefs || []` —— 而全仓无任何赋值，
   * 于是首轮（没有真实 usage 时）只算消息本身，系统提示词与工具定义一个字都没算。
   *
   * 现在：工具表取 `this.currentToolDefs`（`run()` 在算出**实际发送集合**后写入），
   * 系统提示词取 `this.pressureSystemPrompt`（与实际发送同一份文本）。
   * 拿不到工具表（本回合尚未计算工具表，例如 `buildMessages()` 里那两处早于工具表的估算）
   * ⇒ **显式传 0 并留痕**：打一次性日志 + 在 `getPressureBasis()` 里标 `toolsIncluded=false`，
   * 面板据此显示「未计入工具定义」—— 绝不静默漏算。
   */
  private estimateContextPressure(messages: any[]): number {
    // R3-1.6: Use TokenTracker for more precise estimation
    const tracker = getTokenTracker();
    const captured = this.currentToolDefs;
    const toolsIncluded = Array.isArray(captured) && captured.length > 0;
    if (!toolsIncluded) {
      /*
       * 一次性日志（`warnOnce` 按 key 去重）：每个进程只提醒一次"这条路径没算工具"，
       * 既不静默，也不会把每个会话/每轮都刷一遍。
       */
      warnOnce(
        "pressure:tools-missing",
        "[AgenticLoop] 压力估算未计入工具定义（本回合工具表尚未生成）—— 该次读数偏低，压缩触发以工具表就绪后的下一拍为准",
      );
    }
    const tools = toolsIncluded ? (captured as ToolDefinition[]) : [];
    const systemPrompt = this.pressureSystemPrompt || this.turnSystemPrompt || "";

    // Try tracker's pressure estimation (uses actual usage if available)
    const pressure = tracker.estimatePressure(messages, tools, systemPrompt);
    const mode = tracker.getLastPressureMode();
    this.lastPressureEstimate = {
      /*
       * 真实基准（actual）是 provider 量的**整份请求**，system/tools 已经在里面；
       * 纯估算才需要看"这一轮到底有没有把工具表/系统提示词加进去"。
       */
      toolsIncluded: mode === "actual" ? true : toolsIncluded,
      toolCount: tools.length,
      systemIncluded: mode === "actual" ? true : systemPrompt.trim().length > 0,
      mode,
      at: Date.now(),
    };
    return pressure;
  }

  /**
   * ★ CMP-P-1：最近一次压力估算的构成读数（日志/面板/判据共用；只读、不参与判断）。
   *
   * 返回 `null` = 本回合还没算过压力。`toolsIncluded === false` 时调用方**必须**如实显示
   * 「未计入工具定义」，不许把它当成一次完整读数。
   */
  getPressureBasis(): PressureBasis | null {
    return this.lastPressureEstimate ? { ...this.lastPressureEstimate } : null;
  }

/**
 * P4: Check if the current session has any document attachments.
 * Only document attachments (file/code/url, NOT image) warrant the
 * read_attachment tool — images go through the vision channel.
 *
 * Attachments are persisted in the DB (attachments table with message_id) and
 * `messages.page` projects their metadata, so the bounded context window carries
 * them just like `listMessages` did. A content-based fallback covers legacy
 * messages that were saved before attachments were persisted.
 *
 * ⚠️ 窗口是有界的（`context-window.ts`）：比窗口更旧的附件不会被这个判定看到。
 * 那是**有意**的 —— 模型连那条消息都看不到了，再暴露 `read_attachment` 也没有对象；
 * 真正需要读的附件一定在最近窗口里。
 */
private async checkHasDocumentAttachment(sessionId: string): Promise<boolean> {
  try {
    /**
     * ★ 第 184 波（G7）：优先复用**同一轮** `buildMessages` 刚读到的那份消息。
     *
     * 该函数与 `buildMessages` 在同一轮里相邻调用（`run()` 里先 `buildMessages`），
     * 读的是**同一份**数据；没有缓存时才自己读 —— ★ 2026-12 起改为读**最新一页**
     * （`messages.page`），不再 `listMessages` 整会话读（超大会话的 OOM 根因）。
     * 正常回合走缓存；这条兜底只在异常路径发生，且内存 O(一页)。
     */
    let messages: any[];
    if (this._lastRawMessagesForIteration) {
      messages = this._lastRawMessagesForIteration;
    } else {
      const page = await this.getMessageStorage().listMessagesPage(sessionId, {
        limit: ATTACHMENT_PROBE_PAGE_LIMIT,
        includeToolCalls: false,
      });
      messages = page.items;
    }
    for (const msg of messages) {
      // 1. Check attachments array (persisted in DB)
      if (msg.attachments && msg.attachments.length > 0) {
        for (const att of msg.attachments) {
          if (att.type === "file" || att.type === "code" || att.type === "url") {
            return true;
          }
        }
      }
      // 2. Fallback: check inline <attachment> tags in content (legacy messages)
      if (msg.role === "user" && msg.content && msg.content.includes("<attachment>")) {
        if (!msg.content.includes("Truncated: n/a (image)")) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

  /**
   * Compact messages for a session using LLM-powered summarization.
   *
   * Strategy:
   * 1. Split messages into "to summarize" (old) and "to keep" (recent)
   * 2. Check if there's an existing compaction marker — include its content
   *    as prior summary context for cascading compaction
   * 3. Call LLM to generate a structured summary of old messages
   * 4. Delete old messages + old marker from DB
   * 5. Insert new compaction marker with the LLM-generated summary
   *
   * This enables "summary of summaries" — repeated compaction preserves
   * key context across many days of conversation.
   */
  /**
   * P2：计算本次决策要用的自适应 steward 策略，并在**真的调整阈值**时写一条
   * `steward_policy` 审计（每回合最多一条）。
   *
   * 为什么每回合最多一条：两个决策入口（中途 / 完成）会在同一轮里各问一次，
   * 每次都写事件会把事件库刷成噪声；而「这一轮用过哪套刻度」只需要一条。
   * 默认（窗口 128k、无单轮观测、连压 <2）`adjusted === false` ⇒ **一条都不写**。
   */
  private stewardPolicyFor(
    sessionId: string,
    cfg: { compactionThreshold?: number; maxMessagesAfterCompaction?: number },
  ): StewardPolicy {
    const policy = resolveStewardPolicy({
      baseConsider: cfg.compactionThreshold,
      baseKeepRecent: cfg.maxMessagesAfterCompaction,
      /* 窗口用 loop 的真实模型窗口（不是配置里那个可能过期的 maxContextWindow） */
      modelContextWindow: this.config.contextWindow,
      observedAvgTurnTokens: this.observedTurnTokens,
      consecutiveCompactions: this.state.consecutiveCompactions,
      pressure: this.state.contextPressure,
    });
    if (policy.adjusted && !this.stewardPolicyAuditedThisTurn) {
      this.stewardPolicyAuditedThisTurn = true;
      try {
        this.getEventLog().append(sessionId, "steward_policy", {
          consider: policy.consider,
          hard: policy.hard,
          keepRecent: policy.keepRecent,
          reason: policy.reason,
          modelContextWindow: policy.modelContextWindow,
          observedAvgTurnTokens: policy.observedAvgTurnTokens,
          consecutiveCompactions: this.state.consecutiveCompactions,
          pressure: this.state.contextPressure,
          at: Date.now(),
        });
      } catch (e) {
        /* 事件是诊断面：写不进去不影响决策本身，但必须留痕（不静默） */
        console.warn("[steward-policy] steward_policy 审计事件未写入:", e);
      }
    }
    return policy;
  }

  /**
   * P0-3：尝试用**换段**代替压缩（D1/D3/D11）。
   *
   * 五道前置：
   * 0. **本回合还没换过段**（`switchedThisTurn=false`）—— 两个中途入口都会调这里，
   *    守卫在下面第一行（见那段注释；缺失时一轮会写两条 switch marker）；
   * 1. `segmentEpochs` 必须显式为 true（默认 false；显式 false/缺省都回旧路径）；
   * 2. 规则决策必须是 `switch`（未完成的任务一律 `compact`，见 `decideEpochAction`）；
   * 3. 写入必须成功（失败就回退压缩 —— 换段是"更好"，不是"唯一"）；
   * 4. 整段同步执行，无 await ⇒ 同一会话不存在并发换段（见 `performSegmentSwitch`）。
   *
   * 决策与结果都落在 `context_steward_decision` 事件里（诊断面），**不**混进用户消息。
   */
  /**
   * 本回合第一拍是否应推迟预防性压缩（2026-11-09，显式 segmentEpochs 完成态 switch 根因）。
   * 只拼输入；规则在 `shouldDeferBoundaryCompaction` 纯函数里，单测可直接钉。
   */
  private shouldDeferBoundaryCompaction(sessionId: string, viewMessageCount: number): boolean {
    const cfg = getContextManager().getConfig();
    if (cfg.segmentEpochs !== true || this.state.iteration !== 1 || this.switchedThisTurn) return false;
    const policy = this.stewardPolicyFor(sessionId, cfg);
    const action = epochActionForLoop(
      cfg,
      { contextPressure: this.state.contextPressure, consecutiveCompactions: this.state.consecutiveCompactions },
      { turnCompleted: false, policy },
    );
    const windowTokens = getTokenTracker().getContextWindow() || this.config.contextWindow || 128_000;
    return shouldDeferBoundaryCompaction({
      segmentEpochs: true,
      turnCompleted: false,
      action,
      iteration: this.state.iteration,
      switchedThisTurn: this.switchedThisTurn,
      viewMessageCount,
      keepRecent: policy.keepRecent,
      headroomTokens: Math.max(0, 1 - this.state.contextPressure) * windowTokens,
      outputReserveTokens: Math.max(0, Number(cfg.outputReserve) || 4096),
    });
  }
  private async trySwitchSegment(sessionId: string): Promise<SegmentSwitchResult> {
    /**
     * ★ P0（2026-11）：**同一轮只许换一次段**。
     *
     * 两个中途入口都会调这里 —— 主动压力（`this.state.contextPressure >= hard`）
     * 与反应式溢出（provider 报超长后的重建请求）。一次 hard 线切换之后：
     * - 下一迭代的压力是**重算**的，保留集仍可能 ≥ hard 线（大文件/大粘贴）；
     * - 同一次超长事件里，`executeIteration` 的 catch 分支也会再进来。
     * 没有这道守卫时两条入口各写一条 `kind="switch"` epoch ⇒ 时间线出现两个 marker、
     * handoff 写两份、段号一次跳两级（判据 `AUTOCOMPACT-SWITCH` 曾以"视图头不是同一个
     * marker"的形态红过）。
     *
     * ⚠️ 守卫只拒绝**换段**，不拒绝压缩：返回 `switched:false` 后调用方照旧走
     * `compactMessages`（两处都是 `switchOutcome.switched ? … : await this.compactMessages(…)`），
     * 所以"换段失败回退压缩"这条语义一点没变。
     */
    if (this.switchedThisTurn) {
      return { switched: false, reason: "already switched this turn" };
    }
    /**
     * 开关与两个数字都从 `codem-context-config`（唯一配置源）现读，而不是 loop 的快照：
     * 面板改完开关应当**下一轮就生效**，不该要求重启会话（那正是本仓反复修过的
     * 「面板改了、引擎不读」形状）。
     */
    const cfg = getContextManager().getConfig();
    if (cfg.segmentEpochs !== true) return { switched: false };
    /* P2：自适应策略（窗口 / 单轮观测 / 连压）—— 只改 consider/hard，不改决策顺序 */
    const policy = this.stewardPolicyFor(sessionId, cfg);
    const action = epochActionForLoop(
      cfg,
      {
        contextPressure: this.state.contextPressure,
        consecutiveCompactions: this.state.consecutiveCompactions,
      },
      { policy },
    );
    if (action !== "switch") return { switched: false, reason: action };
    try {
      const result = await performSegmentSwitch(sessionId, {
        /* P2：保留条数也走策略（默认透传配置值 20 ⇒ 与旧行为逐字一致） */
        keepCount: policy.keepRecent,
      });
      if (result.switched) {
        /* 记下"本回合已经切过一次" —— 完成出口据此避免同一轮切两次（见字段注释） */
        this.switchedThisTurn = true;
        /* 换段是 Codem 的视图隔离边界：旧段原话不应借 Session Brief 漏进新段请求。 */
        forgetSessionBrief(sessionId);
        console.log(
          `[segment-switch] ${action} at pressure ${this.state.contextPressure.toFixed(3)} ⇒ segment ${result.segmentSeq}（移出视图 ${result.removed} 条）`,
        );
      }
      return result;
    } catch (e) {
      /* 换段失败绝不能吃掉这一轮：回退到压缩，并如实留痕 */
      console.warn("[segment-switch] 换段失败，回退到压缩:", e);
      return { switched: false, reason: "exception" };
    }
  }

  /**
   * P0：**完成态换段**（回合正常完成后，按"任务边界 + 水位"切段）。
   *
   * 与中途触发点（`trySwitchSegment`）的区别只有一个参数，但语义不同：
   * - 中途点 `turnCompleted:false` ⇒ 只在 hard 线 / 连压≥2 时切，一般压力只 compact
   *   （工具可能还在跑、输入可能待处理，绝不能因为"模型说完了"就切）；
   * - 这里 `turnCompleted:true` ⇒ **水位达到考虑线才切**（2026-11 修正：旧实现「完成即边界」，
   *   于是超过 keepCount 之后每回合都切一段；真实 200 轮不可能只有 3 段）。
   *   低压力完成 ⇒ 继续当前段；连压 ≥2 / 接近 hard 两条救援信号仍然切。
   *
   * 为什么再挡一层 `regressions.length === 0`：有回归 = 没完成，切段会把问题藏进新段，
   * 也违反完成门。切段失败一律回退为"不切"（不影响收尾）。
   *
   * 为什么再挡一层 `switchedThisTurn`：回合中途的 hard 线/连压切换已经处理过这个边界，
   * 完成时再切一次会在新段里重复写 handoff（见字段注释）。
   */
  private async trySwitchOnCompletion(sessionId: string, completed: boolean): Promise<SegmentSwitchResult | null> {
    if (!completed) return null;
    /**
     * P2：**完成态先更新单轮观测，再判段**。
     *
     * 观测 = 「本回合平均每次模型调用的 prompt tokens」与上一回合同口径值的差 ——
     * 它近似「这一回合新增了多少上下文」（用户消息 + 工具输出），而不是「上下文本身多大」。
     * 拿上下文总量当观测就等于把压力再算一遍（第二套压力模型，明确禁止）。
     *
     * 没有可用用量（provider 不报 usage）或首个回合（没有基线）⇒ 观测记 0（不做单轮调整），
     * 保守优先：宁可少提前一次，也不要在噪声上抖动。中止/异常回合不走这里，基线不更新。
     */
    const totalPromptTokens = Math.max(0, Math.floor(Number(this.state.totalUsage?.promptTokens) || 0));
    if (totalPromptTokens > 0) {
      const iterations = Math.max(1, Math.floor(Number(this.state.iteration) || 0));
      const avgPromptTokens = totalPromptTokens / iterations;
      this.observedTurnTokens =
        this.previousTurnPromptAvg === null ? 0 : Math.max(0, Math.round(avgPromptTokens - this.previousTurnPromptAvg));
      this.previousTurnPromptAvg = avgPromptTokens;
    }
    const cfg = getContextManager().getConfig();
    if (cfg.segmentEpochs !== true) return null;
    /**
     * 同一轮只切一次：中途已切过（hard 线 / 连压 ≥2）就直接放弃完成态换段 ——
     * 那一刀已经把这个任务边界处理过了，再切只会在刚建好的新段里多写一份 handoff。
     */
    if (this.switchedThisTurn) {
      console.info("[segment-switch-diag] completion exit: skipped (already switched this turn)");
      return null;
    }
    /* P2：同一套自适应刻度（窗口 / 单轮观测 / 连压）；默认输入下仍是 0.7 / 0.9 */
    const policy = this.stewardPolicyFor(sessionId, cfg);
    const action = epochActionForLoop(
      cfg,
      { contextPressure: this.state.contextPressure, consecutiveCompactions: this.state.consecutiveCompactions },
      { turnCompleted: true, policy },
    );
    /**
     * ## 受控诊断（只在灰度开关打开时输出）
     *
     * 为什么留一行 `console.info`：这条链的单元判据只能证明"代码在那儿"，
     * 真机取证要靠渲染侧 console（Rust 日志收不到渲染侧 —— AGENTS.md §5 第 8 条）。
     * 被修过的真机缺陷形态是"开关打开、历史够长、库里却什么都没有"，那时
     * **分不清**是"没走到完成出口"还是"走到了但决策说 none / 被 nothing-to-cut 挡掉"。
     *
     * 开关关闭时前面已 `return null` ⇒ **默认路径一行日志都不多**（零成本、零噪声）。
     */
    if (action !== "switch") {
      console.info(
        `[segment-switch-diag] completion exit: action=${action} pressure=${this.state.contextPressure.toFixed(3)} threshold=${policy.consider}`,
      );
      return null;
    }
    try {
      const result = await performSegmentSwitch(sessionId, { keepCount: policy.keepRecent });
      if (!result.switched) {
        console.info(
          `[segment-switch-diag] completion exit: switch rejected (${result.reason ?? "unknown"}) pressure=${this.state.contextPressure.toFixed(3)} keep=${policy.keepRecent}`,
        );
      }
      if (result.switched) {
        this.switchedThisTurn = true;
        forgetSessionBrief(sessionId);
        console.log(
          `[segment-switch] completed at pressure ${this.state.contextPressure.toFixed(3)} ⇒ segment ${result.segmentSeq}（移出视图 ${result.removed} 条）`,
        );
      }
      return result;
    } catch (e) {
      console.warn("[segment-switch] 完成态换段失败（已忽略，不影响收尾）:", e);
      return null;
    }
  }

  /**
   * 取消上一回合留下的后台软压缩。
   *
   * 计时器还没到点 ⇒ 直接清掉，一次摘要都不花。
   * 摘要请求已发出 ⇒ 只等它被 abort 退出并发区/提交区，不等待摘要做完。
   */
  private async cancelBackgroundCompaction(): Promise<void> {
    if (this.backgroundCompactionTimer) {
      clearTimeout(this.backgroundCompactionTimer);
      this.backgroundCompactionTimer = null;
    }
    const inFlight = this.backgroundCompactionInFlight;
    if (!inFlight) return;
    this.backgroundCompactionAbort?.abort();
    try {
      await inFlight;
    } catch {
      /* 后台任务内部已收敛错误；这里只等它释放实例状态 */
    }
  }

  /**
   * 回合结束后排一次后台软压缩（用户名场面不弹任何提示）。
   *
   * 只有主仓库的引擎会话才会调用；计时器/在途任务每个 AgenticLoop 单飞。
   * 真正开始前还会按当前水位做一次门控（见 `shouldRunBackgroundCompaction`）——
   * 回合结束后水位可能变化，排期时不提前决定。
   */
  scheduleBackgroundCompaction(sessionId: string): void {
    if (!sessionId || !this.config.enableCompaction) return;
    if (this.backgroundCompactionTimer || this.backgroundCompactionInFlight) return;
    this.backgroundCompactionTimer = setTimeout(() => {
      this.backgroundCompactionTimer = null;
      void this.runBackgroundCompaction(sessionId);
    }, BACKGROUND_COMPACTION_DELAY_MS);
  }

  /**
   * 后台软压缩实际执行体。
   *
   * 它仍然调用同一条 `compactMessages`（checkpoint 模式：旧消息软删、原文保留、
   * thread_history_* 可回查），只是触发时间从「下一回合开始前」挪到了「用户阅读上一轮
   * 回复的空档」，并且不向 UI 发 compaction_start/end（不弹横幅、不打断）。
   */
  private async runBackgroundCompaction(sessionId: string): Promise<void> {
    if (this.backgroundCompactionInFlight) return;
    let allowed = false;
    try {
      const water = readContextWaterLevel(sessionId);
      const ctxCfg = getContextManager().getConfig();
      allowed = shouldRunBackgroundCompaction({
        enabled: this.config.enableCompaction,
        segmentEpochs: ctxCfg.segmentEpochs === true,
        authoritative: water.authoritative,
        ratio: water.ratio,
        compactionThreshold: this.config.compactionThreshold,
        hasJob: false,
      });
    } catch (e) {
      console.warn("[background-compaction] 读取水位失败（本次不排期）:", e);
      return;
    }
    if (!allowed) return;

    const abort = new AbortController();
    this.backgroundCompactionAbort = abort;
    const usage = createEmptyCompactionUsage();

    const work = (async () => {
      try {
        const result = await this.compactMessages(sessionId, {
          backgroundSignal: abort.signal,
          usage,
        });
        if (result < 0) return;
        TranscriptCache.clear();
        this.readCache?.clear();
        this.writeCache?.clear();
        this.observationCache.clear();
        this.msgCache = null;
        console.log(`[background-compaction] 已完成：移出 ${result} 条消息（用户未被打断）`);
        try {
          if (this.config.memoryEnabled && this.config.onCompactionComplete) {
            this.config.onCompactionComplete();
          }
        } catch (e) {
          console.warn("[background-compaction] 压缩后记忆钩子失败:", e);
        }
        try {
          if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(
              new CustomEvent("codem:compaction-applied", { detail: { sessionId } }),
            );
          }
        } catch {
          /* UI 重载是展示层优化，不能反过来影响已经落盘的压缩 */
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          console.warn("[background-compaction] 后台压缩失败（不影响当前会话）:", e);
        }
      } finally {
        // 摘要调用被取消也可能已经上报部分用量；如实交给引擎，不在成本面板里消失。
        try {
          if (usage.totalTokens > 0) {
            this.config.onBackgroundCompactionUsage?.(usage);
          }
        } catch (e) {
          console.warn("[background-compaction] 记账回调失败:", e);
        }
      }
    })();

    this.backgroundCompactionInFlight = work.finally(() => {
      if (this.backgroundCompactionAbort === abort) this.backgroundCompactionAbort = null;
      this.backgroundCompactionInFlight = null;
    });
    try {
      await this.backgroundCompactionInFlight;
    } catch {
      /* work 已经自行上报；这里只等实例状态清理完 */
    }
  }

  private async compactMessages(
    sessionId: string,
    options?: { backgroundSignal?: AbortSignal; usage?: TokenUsage },
  ): Promise<number> {
    /**
     * ⚠️ 这里**不再**额外读一次消息来判「太少」：第 144 波的 SYNC-2 门禁（数据层以外不许使用
     * 同步整会话读，基线只许变小）把它记成 agentic-loop.ts 的 +1。
     * 判定在 `doCompactMessages` 开头（同一个读源、同一个前提）⇒ 语义一样，且不多一次整会话读。
     */
    // R3-3.3: Acquire compaction lock — prevent concurrent compaction
    const { acquireCompactionLock, releaseCompactionLock } =
      await import("./compaction-control");
    if (!acquireCompactionLock(sessionId)) {
      /**
       * ★ 第 228 波审计修复（中）：**-1 = 被跳过**（老实现返回 0，与"没有可移除的消息"同值）。
       *
       * 调用方原来无条件 `consecutiveCompactions++` ⇒ 连跳 3 次就以
       * 「上下文窗口已满，即使压缩后仍无法继续」结束本轮，而**一次压缩都没真正发生**。
       * 手动压缩现在也走同一把锁（`ContextMonitor.manualCompact`），所以这条路径
       * 在"用户点了压缩、自动压缩正好在等摘要"时是可达的。
       */
      console.log("[compactMessages] Compaction already in progress, skipping（不计入连压次数）");
      return -1;
    }

    try {
      /**
       * A2（GOAL-17）：目标模式的压缩**检查点**。
       *
       * 压缩会折叠对话历史；目标上下文（契约/计划/当前阶段/验收）本来就不依赖历史
       * （`goal/context.ts` 每轮从存储现算并注入尾部），但"压缩正好发生在阶段中途"这件事
       * 必须可审计、且恢复后必须仍是同一个阶段/同一批未完成验收。
       *
       * 这里只写一条 `phase_checkpoint` 决策（没有活跃目标时是零成本 no-op），
       * 压缩完成后再写 `phase_resumed`。**不改计划、不重跑已完成阶段**。
       */
      let goalCheckpoint: import("../goal/checkpoint").GoalCompactionCheckpoint | null = null;
      try {
        // 传注入的 store：判据里用内存 store，生产不传则 checkpoint 用单例（默认参数）
        goalCheckpoint = writeGoalCompactionCheckpoint(sessionId, this.config.goalStore);
      } catch (e) {
        console.warn("[AgenticLoop] 目标压缩检查点写入失败（不影响压缩）:", e);
      }
      const result = await this.doCompactMessages(sessionId, options);
      try {
        finishGoalCompactionCheckpoint(goalCheckpoint, result, this.config.goalStore as never);
      } catch (e) {
        console.warn("[AgenticLoop] 目标压缩恢复记录失败（不影响压缩）:", e);
      }
      return result;
    } finally {
      releaseCompactionLock(sessionId);
    }
  }

  /**
   * 把"保留最近 N 条"对齐到安全的轮次边界（第 83 波；实现搬进 compaction-budget.ts，
   * 那边有独立用例守着，这里只保留薄封装供循环内部调用）。
   */
  private alignKeepBoundary(messages: any[], desiredCount: number): number {
    return alignKeepToRoundBoundary(messages, desiredCount);
  }

  /**
   * 第 47 轮（P2-D13）：这里原来还有一个形参
   * `isBoundarySafe: (events, seq) => {…}`，由 `compaction-control.isCompactionBoundarySafe`
   * 传进来 —— **函数体里一次都没用过**（于是"事件日志侧的配对边界检查"在这条路径上
   * 形同虚设，而读代码的人会以为它在检查）。已删除；真实消费者清单写在
   * `compaction-control.ts::isCompactionBoundarySafe` 的注释里（唯一真消费者是
   * `repairCrashedSession`）。消息侧的边界对齐由 `alignKeepBoundary` 负责。
   */
  private async doCompactMessages(
    sessionId: string,
    options?: { backgroundSignal?: AbortSignal; usage?: TokenUsage },
  ): Promise<number> {
    if (options?.backgroundSignal?.aborted) return -8;
    /**
     * ★ 2026-12（超大会话 P2/P3）：压缩的输入是**有界窗口**，不再 `listMessages(sessionId)`。
     *
     * ## 为什么窗口足够（而不是"跳过大会话"）
     *
     * 压缩只需要三样东西，都是有界/后缀的：
     * 1. **保留集**：最近 ≤ `MIN_KEEP_MESSAGES`..`COMPACTION_MIN_KEEP_MAX` 条（尾部）；
     * 2. **级联摘要**：待删集里**最新**的一条旧标记（靠近边界）；
     * 3. **待压内容**：中间档 ≤ `COMPACTION_MIDDLE_BAND_SIZE` 条 + 摘要器最多
     *    `MAX_SUMMARY_CHUNKS × SUMMARY_CONVERSATION_CHAR_CAP` 字符（再往上只有最低保真清单）。
     *
     * 窗口（`CONTEXT_WINDOW_CHAR_BUDGET`，模型窗口之上一个量级）覆盖了上面全部；
     * 窗口之外的内容本来就已经被上一次哨兵 cutoff 排除在模型视图外（checkpoint 模式），
     * 不需要再压一遍。**没有按大小跳过**：任何大小的会话都走同一条窗口路径。
     *
     * ## 与 `listMessages` 的口径对齐
     *
     * `readContextWindow` 内部同样应用 `applyContextCutoff`（最新 epoch 的 cutoff + marker），
     * 所以这里看到的仍是"模型可见集合"的后缀，而不是整份原始时间线。
     * 同轮已经读过窗口时直接复用（`_lastRawMessagesForIteration`），省掉一次分页往返。
     */
    const compactionWindow = this._lastRawMessagesForIteration
      ? { messages: this._lastRawMessagesForIteration as any[], truncated: false, totalVisible: null as number | null }
      : await readContextWindow(sessionId, this.getMessageStorage().listMessagesPage, {
          charBudget: CONTEXT_WINDOW_CHAR_BUDGET,
        });
    if (compactionWindow.truncated) {
      console.warn(
        `[compactMessages] 有界窗口压缩：会话可见 ${compactionWindow.totalVisible ?? "?"} 条，` +
          `本次在 ${CONTEXT_WINDOW_CHAR_BUDGET} 字符窗口内压缩 ${compactionWindow.messages.length} 条` +
          `（窗口外更旧的内容不在本次摘要/计数内；这不是按会话大小跳过）`,
      );
    }
    // Only consider visible (non-hidden) messages for compaction
    const messages = compactionWindow.messages.filter((m: any) => !m.hidden);
    /**
     * ★ 全量审计（高）：消息太少**单独一个返回码**。
     * 被守的缺陷：它与"锁被占"共用 -1 ⇒ 界面说"另一次压缩正在进行，稍后会自动重试"，
     * 而这是稳态（重试永不改变结果）；而且负返回一律不计入 consecutiveCompactions ⇒ 熔断不可达。
     */
    if (messages.length <= 2) return -4;

    // API-Round aware boundary detection:
    // Instead of a fixed keepCount, find a safe boundary that doesn't
    // split tool_use/tool_result pairs. We scan backwards from the end,
    // tracking which messages belong to the same assistant API round
    // (same assistant message ID = same round). The boundary is placed
    // at the start of the oldest round we want to keep.
    const maxKeepCount = Math.min(20, messages.length);
    let keepCount = this.alignKeepBoundary(messages, maxKeepCount);

    /**
     * 第 83 波：**按体积收缩保留集**（原来是固定"保留最近 20 条"，完全不看大小）。
     *
     * 用户现场：会话 861 条、压缩后仍 ~105 万 token，迭代 1→2→3→4 反复压缩 —— 因为
     * "最近 20 条"本身就可能有几十万 token（一条大文件读取/大段粘贴就能顶满），
     * 固定条数的压缩**永远压不到窗口之内**，只能白烧摘要调用然后硬停。
     *
     * 这里改成：估算保留集的 token，超过预算就成半收缩（仍对齐轮次边界），
     * 直到进预算或触到下限。仍压不下去时如实记日志 —— 那种情况（单条消息本身就超窗口）
     * 任何压缩都救不了，必须让用户看到"收敛单条体积/改用附件"的明确结论。
     */
    const windowTokens = getTokenTracker().getContextWindow() || this.config.contextWindow || 128000;
    // 预算：窗口的一半。留一半给系统提示、工具 schema、以及模型输出。
    /**
     * ★ 2026-10-19：压缩后要留**真正的余量**，不能"压到刚好 70%"。
     *
     * 原来保留预算 = 窗口 50%，而提示线是 70% ⇒ 压完 ≈50–55%，下一轮涨 15–20% 就再次提示，
     * 用户感觉"刚压完又报满"。参考 DSH（`compaction-basic`：阈值 0.8、`retainTokens` 65536
     * ≈ 窗口 50% ⇒ 留 30% 余量）与 Claude Code（接近上限才自动压缩）：
     * 压缩的价值是**买回一段可用的对话空间**，不是把指针挪到阈值下面。
     *
     * 这里保留 40%：阈值 70% - 保留 40% = **30% 余量**（128K 窗口约 38K token），
     * 与 DSH 的余量同量级；剩余空间足够十几轮普通对话，不会"压完下一轮又满"。
     */
    const keepBudget = Math.max(8000, Math.floor(windowTokens * 0.4));
    /**
     * ★ 第 228 波审计修复（**高**）：估算保留集时必须算上**工具结果**。
     *
     * ## 被守的缺陷（"该收缩时永远不收缩" ⇒ 空转到假死）
     *
     * 存储行里工具结果住在 `assistant.toolCalls[].result`（请求里才展开成独立的 `role=tool`
     * 消息，见 `message.ts` 的 `listMessages` 投影）。老实现只累加 `m.content` ⇒
     * 对"一屏工具输出"的会话估算出来接近 0 ⇒ `planCompactionKeep` 判"已进预算"、**一次都不收缩**
     * ⇒ 压缩后压力不降（压力是按真实请求侧 token 算的）⇒ 下一轮再压，而此时可见消息只剩
     * 「标记 + 20 条」，`keepCount=20` 使待压集只剩那条旧标记 ⇒ 每轮只删 1 条、写回等长标记
     * （空转）⇒ `consecutiveCompactions` 到上限 ⇒ 假结论「上下文窗口已满，请开启新对话」。
     *
     * ⚠️ 这是**同一个坑的第二个入口**：`removedChars`（本波新增）已经算过 `tc.result`，
     * 保留集预算这一处此前是瞎的。
     */
    /**
     * ★ 全量审计（高）：**估算必须按"将要发出的形态"量**。
     *
     * 被守的缺陷：这里读的是完整的 toolCalls[].result，而真正发出去的请求走
     * `pruneStaleToolResults`（>8192 只留头尾、只保留最近 2 条完整）⇒ 单条陈旧大结果可差 ~40×
     * ⇒ 「装得下也收缩」（白删最近几轮）+ `plan.overBudget` 把 consecutiveCompactions 直接顶到上限
     * ⇒ 下一轮给出假结论「上下文窗口已满，即使压缩后仍无法继续。请开启新对话。」
     */
    /**
     * ★ 全量审计（高·**这一版才是真的**）：上一版把 `pruneStaleToolResults(messages)` 直接套在
     * **存储行**上 —— 那是**空操作**：它只认展开后的 role=tool 行，而存储行把工具结果放在
     * `assistant.toolCalls[].result`（实测 `pruneStaleToolResults(rows) === rows`）。
     * 现在用存储行口径的等价裁剪：保留最近 2 个结果完整，更早的只算头尾。
     */
    const recentResultIds = recentToolResultIds(messages as never[]);
    /**
     * 预先算好每条消息的估算 token，再做后缀前缀和：
     * 保留条数收缩时会从 maxKeepCount 逐条往下试，逐次 `slice(-count).reduce()`
     * 在几十万字符的单用户长 turn 上会变成 O(n²) 的字符串扫描。
     */
    const keepTokenSizes = messages.map((m: any) => {
      /**
       * ★ 全量审计：多模态（content 是 ContentBlock[]）与工具结果都要算，
       * 且**按将要发出的形态**算（陈旧工具结果只算头尾，与真实请求的裁剪同量级）。
       */
      const chars = messageCharSizeForEstimate(m, recentResultIds);
      return estimateTokens("x".repeat(chars));
    });
    const keepTokenPrefix: number[] = [0];
    for (const size of keepTokenSizes) keepTokenPrefix.push((keepTokenPrefix[keepTokenPrefix.length - 1] ?? 0) + size);
    const estimateKeepTokens = (count: number): number => {
      const n = Math.max(0, Math.min(messages.length, Math.floor(count)));
      return (keepTokenPrefix[messages.length] ?? 0) - (keepTokenPrefix[messages.length - n] ?? 0);
    };
    /**
     * 轮次保底（最近 3 个 user turn）在**整个视图不足 3 个 user turn**时
     * 会退化成「全部保留」——目标模式/长自主任务正是这种形态：
     * 一个用户请求后面跟着几十个 assistant/tool 轮次。如果这个保底本身
     * 已经超过 keepBudget，再保它就会每次都留下同样大的上下文，压完仍
     * 100% ⇒ 下一轮再压，形成死循环。
     *
     * 只在这个「保底覆盖整个视图」的形态下把地板收到 token 预算内；普通
     * 多轮对话最近 3 个 user turn 的保底语义保持不变。
     */
    const realMessages = messages.filter((m: any) => !isCompactionMarker(m));
    const floor = compactionMinKeep(realMessages, MIN_KEEP_MESSAGES);
    if (floor.cappedByMax) {
      console.warn(
        `[compactMessages] 轮次保底被上限截断：最近 ${COMPACTION_MIN_KEEP_TURNS} 轮共 ${floor.turnsCovered} 条 > 上限 ` +
          `${floor.minKeep} 条 ⇒ 按上限保留（否则保留集本身会超过窗口、压缩永远压不进）`,
      );
    }
    let minKeep = floor.minKeep;
    const floorCoversWholeView = floor.turnsCovered >= realMessages.length;
    if (floorCoversWholeView) {
      while (minKeep > MIN_KEEP_MESSAGES && estimateKeepTokens(minKeep) > keepBudget) {
        minKeep -= 1;
      }
    }
    if (minKeep < floor.minKeep) {
      console.warn(
        `[compactMessages] 轮次保底 ${floor.minKeep} 条的估算超过保留预算 ${keepBudget} tokens ⇒ 收到 ${minKeep} 条` +
          "（保留集必须受 token 预算约束，否则会压完仍满、反复压缩）",
      );
    }
    const plan = planCompactionKeep({
      totalMessages: messages.length,
      desiredKeep: maxKeepCount,
      budget: keepBudget,
      /**
       * ★ 第 228 波：下限不再只是"4 条"，而是**"最近 N 轮"**（`compactionMinKeep`）。
       * 保底覆盖整个视图（长单用户 turn）且自身超出预算时，会按 token 预算收缩
       * （见上面的 minKeep 计算），避免单用户长 turn 死循环；普通多轮不受影响。
       */
      minKeep,
      estimate: estimateKeepTokens,
      align: (desired) => this.alignKeepBoundary(messages, desired),
      /* ★ 第 228 波审计：收缩必须走"向下对齐"的安全边界，否则保留集会从工具结果中间开始
         （下游按孤儿丢掉那几条 ⇒ 模型看到"调过工具却没有结果"，可能重跑一遍） */
      alignDown: (desired) => alignKeepToRoundBoundaryDown(messages, desired),
    });
    keepCount = plan.keepCount;
    /**
     * ★ 第 228 波审计（第三轮自查）：`plan.keepCount === 0` 是**必须当场退出**的形态 ——
     * `messages.slice(-0)` 在 JS 里等于 `slice(0)`（**取全部**），而 `messages.slice(0, len - 0)`
     * 会算成「删掉全部」：那正是 `foldStaleCompactionMarkers` 里那条警告守的灾难。
     * 纯函数在 `totalMessages === 0` 时返回 0 是对的，但调用方必须先拦。
     */
    if (keepCount <= 0) {
      console.warn("[compactMessages] 保留条数为 0（没有可保留的消息）⇒ 本次不压缩（slice(-0) 会取全部）");
      /* ★ 全量审计：保留条数为 0 ⇒ -3 */
      return -3;
    }
    if (plan.shrunk) {
      console.log(
        `[compactMessages] 保留集按体积收缩：${plan.initialKeep} → ${plan.keepCount} 条（估算 ${plan.estimated} tokens，预算 ${keepBudget}，窗口 ${windowTokens}）`,
      );
    }
    if (plan.overBudget) {
      console.warn(
        `[compactMessages] 即使保留 ${plan.keepCount} 条仍超出预算（估算 ${plan.estimated} > ${keepBudget}）：` +
          `单条消息本身过大时压缩无法解决，将由循环按"压缩无效"上报（建议收敛单条体积或改用附件）。`,
      );
      /**
       * 第 83 波：既然压缩救不了，就别再白烧两次摘要调用。
       * 把连压计数直接顶到上限，循环下一轮就按"上下文装不下"给出可执行的建议
       * （用户现场：压缩 → 仍溢出 → 再压缩，迭代 1→2→3→4 全是无用功）。
       */
      this.state.consecutiveCompactions = MAX_CONSECUTIVE_COMPACTIONS;
    }

    let messagesToKeep = messages.slice(-keepCount);
    let messagesToRemove = messages.slice(0, messages.length - keepCount);

    /* ★ 全量审计：没有可移除的消息 ⇒ -2（与"锁被占"分开，UI 文案才说得对） */
    if (messagesToRemove.length === 0) return -2;

    /**
     * 第 45 轮（功能上下文审计 P1-D4 / C13）：**把保留集里的旧摘要标记折叠进待删集。**
     *
     * 原来只从"待删集"里找旧标记（见下面 `findIndex`）。而标记是一条普通可见 user 行，
     * 一旦它落在保留集里（用户现场形态：一条大文件读取/大段粘贴就能把上下文顶到阈值，
     * 于是"标记之后的消息条数"少于保留条数）：
     *  - `existingSummary` 恒为空 → "摘要的摘要"在最常见的形态下失效，早期上下文直接丢；
     *  - 旧标记永久留在上下文里（没有任何路径把它设为 hidden），与"压缩让上下文变小"相反。
     *
     * 折叠规则与理由见 `foldStaleCompactionMarkers`（纯函数，有用例守着）。
     */
    const folded = foldStaleCompactionMarkers(messages, keepCount);
    if (folded.foldedMarkers > 0 || folded.staleMarkerIds.length > 0) {
      console.log(
        `[compactMessages] 折叠保留集里的旧摘要标记 ${folded.foldedMarkers} 条：保留 ${keepCount} → ${folded.keepCount} 条（否则摘要永远累积、级联永远失效）`,
      );
      keepCount = folded.keepCount;
      messagesToKeep = messages.slice(-keepCount);
      messagesToRemove = messages.slice(0, messages.length - keepCount);
      /**
       * ★ 第 228 波审计修复：**"旧标记正好是最后一条"**那种形态下，旧标记会被下限钉在保留集里，
       * 而它的正文已经作为 `existingSummary` 进了新标记 ⇒ 不额外删掉的话，同一份摘要会在上下文里
       * 出现两遍（新标记内含 + 旧标记原文）。这里按 id 把它并进待删集（不能用 `slice(-0)` 表达，
       * 那会把整段历史都算进来 —— `foldStaleCompactionMarkers` 里那条警告守的就是它）。
       */
      if (folded.staleMarkerIds.length > 0) {
        const staleSet = new Set(folded.staleMarkerIds);
        const extra = messagesToKeep.filter((m: any) => staleSet.has(m.id));
        if (extra.length > 0) {
          messagesToKeep = messagesToKeep.filter((m: any) => !staleSet.has(m.id));
          messagesToRemove = [...messagesToRemove, ...extra].sort((a: any, b: any) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
          /**
           * ★ 第 228 波审计（第四轮·低）：**必须同步 keepCount**。
           * 被守的缺陷：把旧标记移出保留集之后 keepCount 还停在旧值 ⇒ 后面"重夹轮次保底"的比较
           * 用的是假数字（保留集可能已经是空的，而 keepCount 还写着 1），标记正文与事件里的
           * `keptCount`/`messagesAfter` 也跟着失真。
           */
          keepCount = messagesToKeep.length;
          console.log(`[compactMessages] 旧标记落在保留集末尾 ⇒ 按 id 一并移除 ${extra.length} 条（避免摘要重复一遍）`);
        }
      }
      /* ★ 全量审计：同上 —— 重夹之后没有可移除的了 ⇒ -2 */
      if (messagesToRemove.length === 0) return -2;
    }

    /**
     * ★ 第 228 波审计修复（中）：**折叠之后必须把轮次保底重新夹一遍**。
     *
     * 折叠的语义是"保留集从最后一个旧标记之后开始"，于是当那条旧标记**正好是最后一条**时
     * 折叠结果会坍缩到 1（`foldStaleCompactionMarkers` 的下限）—— 于是"最近 3 轮绝不切断"
     * 这条本波刚立下的契约被静默撕毁（那 6 条真实消息全被软删）。
     * 旧标记的正文已经进了 `existingSummary`（不会丢），所以这里可以只按"标记之外的真实消息"
     * 重新满足保底：把保留集往回扩到保底条数，再按 id 剔掉旧标记。
     */
    if (folded.foldedMarkers > 0 || folded.staleMarkerIds.length > 0) {
      const staleSet = new Set(folded.staleMarkerIds);
      /**
       * ⚠️ 三个都要在**真实消息**上算（把待删的旧标记剔除）：
       * ① 那条标记也是 `role=user` ⇒ 它会白占"最近 3 轮"里的一个轮次名额（保底算小）；
       * ② 它也占保留集的一个名额 ⇒ `slice(-floor)` 会把最近 3 轮的**第一条**挤出去；
       * ③ **任何**压缩标记都算不上一轮对话 —— 不只 `staleMarkerIds` 里那条
       *    （第三轮自查抓到：只过滤 `staleSet` 时，落在保留集里的旧标记仍会被算成一轮 ⇒ 保底偏小）。
       */
      const realMessages = messages.filter(
        (m: any) => !staleSet.has(m.id) && !isCompactionMarker(m),
      );
      /*
       * 与初始保底同一条口径：真实轮次保底不能超过已按 token 预算收缩后的 minKeep，
       * 否则折叠旧标记后的“重夹”会把这次修复的 token 收缩又撤销。
       */
      const floor = Math.min(minKeep, compactionMinKeep(realMessages, MIN_KEEP_MESSAGES).minKeep);
      if (keepCount < floor) {
        const restored = realMessages.slice(-floor);
        const restoredIds = new Set(restored.map((m: any) => m.id));
        const extraRemove = messagesToKeep.filter((m: any) => !restoredIds.has(m.id));
        messagesToKeep = restored;
        messagesToRemove = [...messagesToRemove.filter((m: any) => !restoredIds.has(m.id)), ...extraRemove]
          .sort((a: any, b: any) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
        keepCount = messagesToKeep.length;
        console.log(
          `[compactMessages] 折叠把保留集压到 ${floor} 条以下 ⇒ 按轮次保底重新夹到 ${keepCount} 条（最近几轮不切断）`,
        );
      }
      /**
       * ★ 第 228 波审计（第四轮·低）：**重夹之后**仍然一条都保不住 ⇒ 本次不压缩。
       * 顺序很重要：这道闸必须放在重夹**之后** —— 放到它之前，上面那种"折叠把保留集清空"的形态
       * 就会直接不压缩（CA-9 期望的是"重夹回最近几轮"），等于把保底能力让给了闸门。
       */
      if (messagesToKeep.length === 0) {
        console.warn("[compactMessages] 保留集为空 ⇒ 本次不压缩（不许删光可见历史）");
        /* ★ 全量审计：保留集为空 ⇒ -3（UI 说得清是哪一种"没压"） */
        return -3;
      }
    }

    // Verify tool_use/tool_result pairing integrity in the keep set
    // If a tool_result in keep references a tool_use in remove, we need to
    // also keep that tool_use (or remove the orphan tool_result)
    /* （全量审计）这里原来算了 removeToolCallIds，全程没人读 ⇒ 已删除（真正的配对保护在下游 buildMessages） */
    // Check if any kept message references a removed tool_use
    // (This is rare with proper boundary detection, but serves as a safety net)

    /**
     * 级联摘要的输入：**待删集里最新的一条摘要标记**（折叠之后，保留集里的标记也在里面了）。
     *
     * 为什么取"最新"而不是原来那个 `findIndex`（第一条）：每次压缩写出的标记正文
     * 是"上一次摘要 + 本次新增对话"的合并结果，所以**越靠后的标记越完整**；
     * 取最旧的那条等于把后来几十轮的工作摘要丢掉。前缀判定用共享的
     * `COMPACTION_MARKER_PREFIXES`（自动/手动两种标记都认 —— 原来只认自动那一种，
     * 手动压缩写的 `[上下文已手动压缩]` 因此永远折叠不了）。
     */
    const existingSummary = folded.existingSummary;
    if (existingSummary) {
      console.log(`[compactMessages] Found existing compaction marker (cascade input, ${existingSummary.length} chars)`);
    }

    // Build conversation text for the LLM to summarize
    /**
     * ★ 第 228 波（用户要求：压缩率应随"离现在的距离"上升）——把待压集**分三档**：
     *
     * - 近端（最近 `COMPACTION_MIN_KEEP_TURNS` 轮）**根本不在这里**（它是保留集，逐字留着）；
     * - **中间档**（待压集最新的一端，最多 `COMPACTION_MIDDLE_BAND_SIZE` 条）：
     *   用**确定性结构化要点**（`renderStructuredHistorySummary`，不调 LLM）保留 ——
     *   比"一行摘要"保真高（保留路径/命令/错误/待办），比逐字便宜得多；
     * - **更早**：交给 LLM 检查点摘要；文本按 `packPartsForSummary` **分块全覆盖**
     *   （连分块都装不下的最老部分再降到"最低保真清单"，并**明写**它保真最低）。
     *
     * 为什么必须改（原实现的缺陷）：待压集**整段**喂给摘要器、超限时 `head 40% + tail 60%`
     * **中间整段省略** —— 丢多少取决于"这次压了多少"而不是"多老"，而且丢掉的那批
     * 连摘要器都没看到（用户看到的形态：压缩之后久远的事彻底消失、近期的事也一起糊了）。
     */
    const middleStart = Math.max(0, messagesToRemove.length - COMPACTION_MIDDLE_BAND_SIZE);
    const middleBand = messagesToRemove.slice(middleStart);
    const oldBand = messagesToRemove.slice(0, middleStart);
    /**
     * ★ 第 228 波审计新增：**这次要移除的内容一共有多少字符**（标记的字符预算就取它）。
     *
     * 为什么必须量：三档标记最坏约 2.3 万字符（段头 + 三段要点 + 收尾）。而"待压内容"可能很小
     * （手动压缩一个只有几十条短消息的会话）⇒ 不加约束就会出现"移除 200 字符、插进 12000 字符"，
     * 上下文**反而变大**、压力不降反升 ⇒ 立刻再次压缩（用户看到"点了压缩，占用没降甚至更高"）。
     * 工具结果与参数也一起算（它们同样是"被移除的上下文"）。
     */
    /**
     * ★ CMP-P-4（24 §P0-5）：**marker-only 投影直接返回「无可压」**。
     *
     * ## 被守的缺陷（读码确证 + 真机形态）
     *
     * 稳态会话的形状是「旧标记 + 最近 20 条」，`keepCount=20` ⇒ 待压集只剩那条旧标记。
     * 旧实现把它当普通内容：`removedChars` 把标记正文算进去 ⇒ 新标记的字符预算 = 旧标记长度
     * ⇒ **写回一条近等长的标记**（净变化≈0），压力不降 ⇒ 下一轮再压 ⇒
     * `consecutiveCompactions` 到上限 ⇒ 假结论「上下文窗口已满，请开启新对话」。
     *
     * 标记的正文已经作为级联摘要（`existingSummary`）原样带进新标记，它**不是**
     * 「这次新压掉的上下文」—— 因此既不进 `removedChars`，也不能单独构成一次压缩。
     * 返回 **-5**（不是 -4：-4 会被计成连压、最后仍推出「窗口已满」；-5 是「被跳过」，
     * 与 -2/-3 同列，不假报满）。
     *
     * 判据 `CMP-P-4`：构造 marker-only 视图 ⇒ 不写新标记、不报满；去掉本段排除 ⇒ 红。
     */
    const compressibleMessages = messagesToRemove.filter((m: any) => !isCompactionMarker(m));
    if (compressibleMessages.length === 0) {
      console.warn(
        "[compactMessages] 待压集只有压缩摘要标记（无可压的真实内容）⇒ 本次不压缩（避免写回近等长标记、假报「窗口已满」）",
      );
      return -5;
    }
    /* ★ 全量审计：同样按"将要发出的形态"量（与 estimateKeepTokens 同一把裁剪） */
    /* ★ 全量审计（高）：同一把裁剪口径（存储行里的陈旧工具结果只算头尾） */
    const removedRecentIds = recentToolResultIds(compressibleMessages as never[]);
    const removedChars = (compressibleMessages as any[]).reduce(
      (sum: number, m: any) => sum + messageCharSizeForEstimate(m, removedRecentIds),
      0,
    );
    /**
     * ★ 全量审计：摘要请求里**不许**再带旧标记的正文 —— 它已经作为级联前缀给了模型，
     * 再进一次等于同一份旧摘要送两遍（模型会把重复当强调，还白烧 token）。
     */
    const oldBandForSummary = oldBand.filter((m: any) => !isCompactionMarker(m));
    const oldParts = this.buildConversationTextParts(oldBandForSummary);
    const packed = packPartsForSummary(oldParts, SUMMARY_CONVERSATION_CHAR_CAP, MAX_SUMMARY_CHUNKS);
    /* （全量审计）这里原来算了一份 conversationText，全程没人读 ⇒ 已删除 */

    // 压缩调用的**实际**请求形态（照实写，第 189 波改掉不实叙述）：
    // 它的 system 只有一句「你是一个对话摘要专家。」，user = 已有摘要 + 待压缩的**存储层历史** +
    // 指令。**不含**主请求的系统提示、也不含工具 schema ⇒ 与主请求前缀不同形，
    // 「replay the current system prompt as prefix 以复用 KV 缓存」这句旧注释与实现不符，已删。
    // 想真正复用前缀就得改请求构造（本轮不做，见 docs/HANDOFF-NEXT-SESSION.md）。
    // 另：`purpose: "compaction"` 仍让 provider 侧启用服务端压缩优化（P-OPT5），这是另一件事。
    // 提示词本体在 `buildCompactionInstruction()`（判据 `COMPACT-MEM-1` 直接断言记忆豁免在场）。
    const compactionInstruction = buildCompactionInstruction();

    // Generate LLM-powered summary
    // DSH design: all async work (LLM summarization) happens FIRST, then all
    // DB mutations are committed synchronously in one block with no `await`
    // gaps. This prevents the JS event loop from interleaving UI auto-save
    // (saveMessages → createMessage → db.run) between our compaction DB
    // operations, which corrupted sql.js state and caused
    // "bad parameter or other API misuse" errors.
    /* ★ 第 228 波审计：显式初始化 —— 兜底分支（catch）要用它判断"有没有拿到部分摘要" */
    let summary = "";
    /** ★ 全量审计：本次摘要是否走了片段兜底（见 catch 分支） */
    let summaryInterrupted = false;
    /** ★ 全量审计：**任意一块**分块摘要失败（第 2 块抛错也算"摘要不完整"） */
    let summaryIncomplete = false;
    /** 这次**没有走 LLM 摘要**时，旧摘要要原样带进新标记（级联不许断，见 `composeCompactionMarkerText`） */
    let priorSummaryCarried = "";
    try {
      /**
       * **滚动摘要**（第 228 波）：`packPartsForSummary` 可能给出多块（每块 ≤ 60K 字符）——
       * 逐块摘要、每块都把上一块的结果当作 `existingSummary` 带进去 ⇒ **全覆盖、不掐中段**。
       * 块数有上限（`MAX_SUMMARY_CHUNKS`），装不下的最老块走下面的最低保真清单。
       *
       * ⚠️ 待压集很小（≤ 中间档条数）时 `packed.chunks` 为空 ⇒ **一次 LLM 都不调**：
       * 那批消息已经由中间档的确定性要点全覆盖了，再花一次调用只会更糊。
       * 那种情况下旧摘要由 `priorSummaryCarried` 原样带过去（下面的标记里单独一段）。
       */
      summary = "";
      /**
       * ★ 全量审计：**任意一块失败**都算「这次摘要不完整」 —— 原来只有「一块都没成功」才标 interrupted，
       * 于是第 1 块成功、第 2 块抛错时，段头仍宣称「覆盖较早的 N 条」（后面那些只有 100 字片段兜底）。
       */
      for (const chunk of packed.chunks) {
        try {
          summary = await this.generateCompactionSummaryCacheAware(
            chunk,
            summary || existingSummary,
            compactionInstruction,
            {
              abortSignal: options?.backgroundSignal,
              usage: options?.usage,
            },
          );
        } catch (chunkErr) {
          summaryIncomplete = true;
          throw chunkErr;
        }
      }
      if (packed.chunks.length > 1) {
        console.log(
          `[compactMessages] 摘要分 ${packed.chunks.length} 块全覆盖（每块 ≤ ${SUMMARY_CONVERSATION_CHAR_CAP} 字符）：` +
            `待压 ${messagesToRemove.length} 条 = 更早 ${oldBand.length} 条 + 中间档 ${middleBand.length} 条`,
        );
      }
      if (packed.chunks.length === 0 && existingSummary) priorSummaryCarried = existingSummary;
    } catch (err) {
      /**
       * 后台软压缩被「用户开始新回合」取消时，**绝不能**走片段兜底去提交：
       * 那会把一次有损的 fallback 摘要写进用户的下一条消息请求。直接返回取消码，
       * `compactMessages` 的 finally 会释放压缩锁。
       */
      if (options?.backgroundSignal?.aborted) {
        console.log("[compactMessages] 后台压缩在摘要阶段被取消（不提交）");
        return -8;
      }
      /**
       * 后台摘要失败（网络/额度/服务端错误）时**不**退化成片段摘要去提交：
       * 用户没有在等这一次压缩，没必要把一份低保真的兜底摘要写进会话。
       * 放弃本次，下一回合正常自动压缩仍走原来的兜底路径（行为不变）。
       */
      if (options?.backgroundSignal) {
        console.warn("[compactMessages] 后台摘要失败，放弃本次（不写兜底摘要）；下一回合正常压缩会重试", err);
        return -9;
      }
      /**
       * ★ 第 228 波审计修复（**高**）：兜底路径**绝不能丢掉累积摘要**。
       *
       * 被守的缺陷：老实现 `summary = fallbackSummary(...)` 是**覆盖赋值**，而
       * ① `fallbackSummary` 是旧的 100 字实现、还**显式跳过**压缩标记行
       * （`!snippet.startsWith("[上下文已自动压缩]")`）；② 旧标记这一轮已经在
       * `messagesToRemove` 里、马上会被软删。两条叠加 ⇒ **整段累积摘要不可恢复地消失**
       * （分块摘要已经成功的部分也一起丢），用户只看到一行 `console.warn`。
       *
       * 现在的口径：已经拿到的部分摘要（哪怕只成功了一块，它里面就有旧摘要的合并结果）
       * 一律保留；一块都没成功时，把旧摘要**原样**交给 `priorSummaryCarried`（与
       * "待压集 ≤ 中间档 ⇒ 不调 LLM"那条路完全一致的兜底）。
       */
      console.warn("[compactMessages] LLM summary failed, falling back to snippet extraction:", err);
      const partial = summary.trim();
      if (!partial && existingSummary) priorSummaryCarried = existingSummary;
      const snippetFallback = this.fallbackSummary(messagesToRemove);
      summary = partial
        ? `${partial}\n\n（本次摘要调用中断；以下是剩余历史的片段）\n${snippetFallback}`
        : snippetFallback;
      /**
       * ★ 全量审计：**没拿到 LLM 摘要**（正文是片段兜底）⇒ 段头不许写"覆盖较早的 N 条"。
       * 那个 N 是计划送的条数，而模型从未看到它们的摘要 —— 对模型是一句假陈述。
       */
      summaryInterrupted = !partial || summaryIncomplete;
    }

    /**
     * ★ P1-2（24 §P1-2 / COMPACT-1）：**摘要正文必须有硬上限**。
     *
     * 上限原来只写在提示词里（且 `buildCompactionSystemPrompt` 写的是 1500 字符），代码侧
     * 从不校验；模型一旦无视提示就会写出上万字符，标记随之膨胀，`composeCompactionMarkerText`
     * 的预算只能把中间档/更早档挤掉。这里在**进入标记排版之前**统一裁一次
     * （`clampCompactionSummary` 会保住每个结构化段落的标题，而不是一刀切掉尾部段落）。
     *
     * 为什么放在 catch 之后：兜底路径（片段摘要）同样要受上限约束 —— 两条路径共用同一个出口。
     */
    summary = clampCompactionSummary(summary, COMPACTION_SUMMARY_MAX_CHARS);

    /**
     * 中间档：确定性结构化要点（不调 LLM）；最老溢出的那段（`packed.consumed` 之后的消息）：
     * 同样用确定性渲染，但**明写保真度最低**（模型据此知道"这段只有清单，细节要用工具重新取"）。
     */
    /**
     * ★ 第 228 波审计（第三轮·中）：中间档要点**必须过滤压缩标记**。
     *
     * 被守的缺陷：旧标记的时间戳最大 ⇒ 通常落在待删集的最新一端 ⇒ 进 middleBand；
     * 而它的正文**同时**经 existingSummary 进 LLM 级联输入（或 priorSummaryCarried）
     * ⇒ 同一份旧摘要进上下文两遍（手动路径早就过滤了，自动路径漏了）。
     */
    const middleForDigest = middleBand.filter((m: any) => !isCompactionMarker(m));
    /* ★ 全量审计（低）：中间档段头也要用**实际渲染条数**（原来只有溢出档改了） */
    const middleOut: { renderedCount?: number } = {};
    const middleDigest = middleForDigest.length > 0
      ? renderStructuredHistorySummary(
          middleForDigest as never[],
          { userChars: 1200, assistantChars: 900, toolChars: 300, totalChars: 12000 },
          middleOut,
        )
      : "";
    /**
     * ★ 全量审计（中）：**下标空间必须一致** —— packed.consumed 是「过滤掉压缩标记之后」
     * 那份数组的下标，而这里原来拿它切**未过滤**的 oldBand ⇒ 待压集里一旦有旧标记
     * （稳态常见：它漂出保留窗口后落进 oldBand），溢出档就会多渲染一条已经进过摘要的消息
     * （同一内容在标记里出现两次），段头条数跟着偏大。
     */
    const overflowMessages = packed.overflow.length > 0 ? oldBandForSummary.slice(packed.consumed) : [];
    /**
     * ★ 第 228 波审计修复（低/中）：溢出档要**保"离现在最近"的那一批**，并如实报覆盖条数。
     *
     * 被守的缺陷：`renderStructuredHistorySummary` 超限时裁掉的是**尾部**（它按"最老在前"
     * 逐条 push，最后统一 `slice(0, totalChars)`），而 `overflowMessages` 也是"最老在前"
     * ⇒ 被裁掉的恰好是**离现在最近**的那几条（与"压缩率随距离上升"的取向相反），
     * 而段头写的还是**裁剪前**的条数（虚的）。
     *
     * 现在自己按字符预算从**最新**往回取（保留最近的一批），并把真正渲染的条数交给段头。
     */
    const OVERFLOW_DIGEST_CHAR_BUDGET = 8000;
    const overflowSelected: any[] = [];
    let overflowChars = 0;
    for (let i = overflowMessages.length - 1; i >= 0; i--) {
      const m: any = overflowMessages[i];
      /**
       * ★ 第 228 波审计（第四轮·低）：与同批另外三处（estimateKeepTokens / removedChars /
       * messageChars）**同口径** —— 工具结果与参数也要算进去。原实现只算 content ⇒
       * content 为空而工具结果 40 万字符的消息算 0 字符、必然入选，段头条数也随之失真。
       */
      /* ★ 全量审计：统一走 messageCharSize（多模态块与工具结果同口径，唯一实现） */
      const chars = messageCharSize(m);
      if (overflowChars + chars > OVERFLOW_DIGEST_CHAR_BUDGET && overflowSelected.length > 0) break;
      overflowSelected.unshift(m);
      overflowChars += chars;
    }
    const overflowDropped = overflowMessages.length - overflowSelected.length;
    /* ★ 全量审计：段头写实际渲染条数（渲染器还会按 totalChars 裁一次） */
    const overflowOut: { renderedCount?: number } = {};
    const overflowDigest = overflowSelected.length > 0
      ? renderStructuredHistorySummary(
          overflowSelected as never[],
          { userChars: 300, assistantChars: 200, toolChars: 120, totalChars: 8000 },
          overflowOut,
        ) +
        (overflowDropped > 0 ? `\n（另有更早的 ${overflowDropped} 条未保留要点，原文已不在上下文里）` : "")
      : "";

    // ========== ATOMIC DB COMMIT (no `await` from here to the end) ==========
    // Pre-resolve all dynamic imports so we never yield during DB mutation.
    // The compaction flag also blocks UI auto-save from touching the DB.
    const { getEventLog } = await import("../storage/event-log");
    const { setCompactionInProgress } = await import("../storage/compaction-state");
    /**
     * 摘要到此已经完成，但后台任务可能在动态 import 期间被用户的新回合取消。
     * 原子提交区之前是最后一个取消检查点：一旦发现取消，连软删都不做。
     */
    if (options?.backgroundSignal?.aborted) {
      console.log("[compactMessages] 后台压缩在提交前发现已取消（不写库）");
      return -8;
    }
    const eventLog = this.getEventLog();
    const messageStorage = this.getMessageStorage();
    const removedIds = messagesToRemove.map((m: any) => m.id);
    /**
     * P1-1：压缩后模型只剩摘要 —— 把会话笔记摘要拼进 marker **尾部**（untrusted）。
     *
     * 失败/没有笔记 ⇒ 空串（`composeCompactionMarkerText` 会整段省略），压缩照旧完成：
     * 「notes 不可用回退现有摘要，不阻断」。上限由 `thread-notes.ts` 统一（4–8KB），
     * 最终还会被 marker 的 `charBudget` 再裁一次（"压缩不许让上下文变大"）。
     */
    let notesDigest = "";
    try {
      notesDigest = buildThreadNotesDigest(sessionId);
    } catch (e) {
      console.warn("[compactMessages] 会话笔记摘要读取失败（marker 回退为旧版内容）:", e);
    }
    const markerContent = composeCompactionMarkerText({
      summary,
      priorSummary: priorSummaryCarried,
      middleDigest,
      overflowDigest,
      removedCount: messagesToRemove.length,
      keptCount: keepCount,
      /* ★ 第 228 波审计（第四轮·低）：两个计数都要与**实际渲染进标记的内容**一致 ——
         summarizedCount 原来是 oldBand.length（含 LLM 从未看到的溢出档 ⇒ 与溢出档重复计数），
         middleCount 原来是未过滤的 middleBand（含被过滤掉的旧标记 ⇒ 与同节"共 N 条"自相矛盾）。 */
      summarizedCount: packed.consumed,
      summaryInterrupted,
      middleCount: middleOut.renderedCount ?? middleForDigest.length,
      /* 段头写真话：这是**实际渲染出要点**的条数（不是裁剪前的数） */
      overflowCount: overflowOut.renderedCount ?? overflowSelected.length,
      /* ★ 第 228 波审计：**压缩不许让上下文变大** —— 标记 ≤ max(800, 待压内容字符数) */
      charBudget: removedChars,
      /* P1-1：会话笔记摘要（尾部；受 charBudget 约束，放不下会整段省略） */
      notesDigest,
    });
    /*
     * Marker 的排序/选择时间是「这次压缩发生的时间」，不能复用保留集第一条消息的时间：
     * - 单用户长 turn 里第一条长期是原始 user 消息，于是所有新 marker 都拿到同一个旧时间；
     * - 新 marker 会因为时间戳太旧掉出 `readContextWindow` 的尾部窗口，读侧找不到最新
     *   epoch，cutoff 就 fail-open（模型仍看到旧历史）——真机已复现成压缩死循环。
     * 读侧的模型视图由 metadata.contextEpoch.cutoffMessageId 决定，不依赖 marker 的时间
     * 排在最前；这里使用单调递增的真实时间即可。
     */
    const markerTs = Math.max(
      Date.now(),
      (messages[messages.length - 1]?.timestamp ?? 0) + 1,
    );
    /**
     * ⚠️ 主键**必须**由 `nextCompactionMarkerId()` 生成，不能退回 `compact-${Date.now()}`。
     *
     * 标记写入前旧标记一定刚被软删（它永远在 `messagesToRemove` 里），所以"同一毫秒
     * 两次压缩"会让新标记写进那行已隐藏的 id：引擎保留 `hidden=1`
     * （`repo.rs:1018-1031`）、读路径又叠加 `localHiddenIds`（`message.ts:616`），
     * 结果是**摘要标记写成功但读不到**（偶发形态：连压两次后可见标记 0 条）。
     * 完整机制与跨会话形态见 `compaction-budget.ts` 的 `nextCompactionMarkerId`。
     */
    const markerId = nextCompactionMarkerId("auto");
    const messagesBefore = messages.length;
    const messagesAfter = keepCount + 1;

    // Set the compaction flag — UI auto-save (saveMessages) will skip while
    // this is active. This is a defense-in-depth measure; the primary fix is
    // that all DB operations below are synchronous with no `await` gaps.
    setCompactionInProgress(sessionId, true);
    try {
      /**
       * ★ 第 228 波审计修复（中/高）：**先写标记，再删旧消息**（原来是反的）。
       *
       * ## 被守的缺陷（"删了但没摘要"且没有补偿）
       *
       * 旧顺序：先 `deleteMessagesByIds`（权威日志里逐条写墓碑、索引置 hidden）→ 后插标记。
       * 而**这一步两者都不会抛**（日志追加是 `void appendSessionMessage`，契约是"失败只记日志"；
       * 索引失败被吞成 `reportPersistFailure`）⇒ 一旦插标记那一步没落盘（进程结束、
       * 追加失败），结果是**旧消息已经永久隐藏、摘要却不存在**，且没有任何补偿路径
       * （`repairCrashedSession` 只修工具配对，不恢复被隐藏的消息）。
       *
       * 反过来写就安全：**标记先落**（此时什么都没删，最坏是"多一条摘要 + 旧消息还在"，
       * 下一次压缩会把它折叠掉），删除在后。失败模式从"净丢摘要"变成"净多摘要"。
       */
      messageStorage.createMessage({
        id: markerId,
        role: "user",
        content: markerContent,
        timestamp: markerTs,
        status: "done",
        /* 上下文检查点：cutoff 按消息 id，读侧由 context-view 应用（G0 第 2 步） */
        ...((() => {
          const metadata = buildContextEpochMetadata({
            epochId: markerId,
            cutoffMessageId: messagesToKeep[0]?.id ?? "",
            createdAt: markerTs,
            removedCount: messagesToRemove.length,
            keptCount: keepCount,
            trigger: "auto",
            /* P1-2：有会话笔记才写 notesRef（没有就整个键不出现） */
            notesRef: latestThreadNoteId(sessionId),
            excludedMessageIds: contextCutoffExclusions(
              messages as never[],
              messagesToKeep as never[],
              messagesToRemove as never[],
            ),
          });
          return metadata ? { metadata } : {};
        })()),
      }, sessionId);

      /**
       * Step 2: **检查点模式——不删除、不隐藏旧消息**。
       *
       * 旧消息保留在时间线里；模型视图由 marker 的
       * `metadata.contextEpoch.cutoffMessageId` 裁剪（读侧 `applyContextCutoff`）。
       * 这样失败方向永远是「多摘要/多可见」，不会出现「旧消息已隐藏、摘要却没落盘」。
       * 用户主动删除仍走 `deleteMessagesByIds`（另一条路径），压缩不再调用它。
       */

      // Step 3: Append compaction event to the event log
      try {
        eventLog.append(sessionId, "compaction", {
          removedMessageIds: removedIds,
          summary: markerContent,
          messagesBefore,
          messagesAfter,
          epochId: markerId,
          cutoffMessageId: messagesToKeep[0]?.id ?? "",
          mode: "checkpoint",
          /* 有界窗口压缩：如实记录"这次只覆盖了窗口内的 N 条"，不冒充整会话计数 */
          windowTruncated: compactionWindow.truncated,
          totalVisible: compactionWindow.totalVisible,
        });
      } catch (eventErr) {
        console.warn("[compactMessages] Event log compaction write failed (non-critical):", eventErr);
      }
    } finally {
      // Release the compaction flag — UI auto-save can resume
      setCompactionInProgress(sessionId, false);
    }

    console.log(`[compactMessages] Removed ${messagesToRemove.length} old messages, kept ${keepCount}, inserted LLM compaction marker (summary length: ${summary.length})`);
    return messagesToRemove.length;
  }

  /**
   * 把**一条消息**渲染成摘要输入的一段（`buildConversationTextParts` 与 `buildConversationText` 共用）。
   *
   * ⚠️ 第 228 波：**一条消息恰好一段** —— 分块覆盖（`packPartsForSummary`）要靠这个 1:1
   * 才能把"溢出的是哪几条消息"精确落回消息上（否则只能给出文本块，找不回消息）。
   */
  private conversationPartForMessage(msg: any): string {
    const lines: string[] = [];
    if (msg.role === "user") {
      const content = msg.content || "";
      /**
       * 摘要标记整体带进摘要输入（不做 500 字截断）：它是"已经压缩过一次"的完整结论，
       * 截断会让级联摘要丢内容。两种前缀都认（自动 / 手动，见
       * `compaction-budget.ts` 的 `COMPACTION_MARKER_PREFIXES`）。
       */
      if (isCompactionMarker(msg)) {
        lines.push(`[已有摘要]\n${content}`);
      } else if (String(content).trim()) {
        lines.push(`用户: ${boundOne(content, LLMEngineTextBounds.USER)}`);
      }
    } else if (msg.role === "assistant") {
      const content = boundOne(msg.content || "", LLMEngineTextBounds.ASSISTANT);
      if (content.trim()) lines.push(`AI: ${content}`);
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          const argsStr = tc.args ? boundOne(JSON.stringify(tc.args), LLMEngineTextBounds.TOOL_ARGS) : "";
          const resultStr = tc.result
            ? (typeof tc.result === "string" ? boundOne(tc.result, LLMEngineTextBounds.TOOL_RESULT) : "")
            : "";
          lines.push(`工具[${tc.tool}]: ${argsStr} → ${resultStr}`);
        }
      }
    }
    return lines.join("\n");
  }

  /**
   * 摘要输入的**分段**形态（第 228 波）：**一条消息一段**，供分块全覆盖使用。
   * 返回的数组与传入的消息**一一对应**（空消息也占一位，位置不能错位）。
   */
  private buildConversationTextParts(messages: any[]): string[] {
    return messages.map((msg) => this.conversationPartForMessage(msg));
  }

  /**
   * Build readable conversation text from messages for LLM summarization.
   */
  private buildConversationText(messages: any[]): string {
    return this.buildConversationTextParts(messages).filter((p) => p.trim().length > 0).join("\n\n");
  }

  /**
   * P-OPT1（**照实**，第 189 波修正）：这条路径与上一条一样，**没有**把主请求的系统提示
   * 当成前缀 replay（system 是下面这段摘要专用提示词）；但请求仍带
   * `purpose: "compaction"` 以启用服务端压缩优化。
   * 两条摘要提示词都加了**记忆权威性豁免**（照 Hermes `agent/context_compressor.py:291-293`
   * 的双侧对冲：主请求里记忆块自带豁免，压缩调用自己也必须被告知"记忆是权威的"）。
   */
  private async generateCompactionSummaryCacheAware(
    conversationText: string,
    existingSummary: string,
    compactionInstruction: string,
    opts?: { abortSignal?: AbortSignal; usage?: TokenUsage },
  ): Promise<string> {
    const truncatedConv = boundConversationForSummary(conversationText);

    // Build user message: existing summary (if any) + new conversation + compaction instruction
    const userContent = existingSummary
      ? `这是之前对话的已有摘要：\n\n${existingSummary}\n\n---\n\n以下是新增的对话内容：\n\n${truncatedConv}\n\n---\n\n${compactionInstruction}`
      : `请为以下对话生成结构化摘要：\n\n${truncatedConv}\n\n---\n\n${compactionInstruction}`;

    // 用**同一个 provider/model**（配置层可覆盖）：不是为了让缓存命中（见下面 189 波的说明），
    // 而是为了压缩能力不依赖额外凭据/模型路由。
    const resolved = this.config.resolveProvider?.("compaction");
    const compactionProvider = resolved?.provider || this.provider;
    const compactionModel = resolved?.model || this.config.model || this.provider.id;
    const compactionTemperature = resolved?.temperature ?? 0.3;

    const request: LLMRequest = {
      model: compactionModel,
      messages: [
        { id: "system", role: "system", content: "你是一个对话摘要专家。" },
        { id: "user", role: "user", content: userContent },
      ],
      temperature: compactionTemperature,
      stream: false,
      abortSignal: opts?.abortSignal ?? this.abortController?.signal,
      purpose: "compaction", // P-OPT5: Enable server-side compaction optimization
    };

    const response = await compactionProvider.complete(request);
    /**
     * 压缩调用的**独立读数**（P0 缺口）。
     *
     * 为什么单独打一行：压缩走 `complete()`，它的 usage **不会**经过流式那条
     * `applyUsage` 路径，所以既不计入 `totalUsage`、也没有 `[prompt-cache]` 日志 ——
     * 于是「压缩花了多少 token、命中多少缓存」在真机上根本量不到。
     *
     * 口径：provider 没上报的字段一律打 `?`，不编 0（与 `usage-normalize.ts` 同一条纪律）。
     * 缓存命中在这里**预期为 0/极低**：压缩请求的 system 只有一句摘要提示，与主会话前缀不同 ——
     * 这一行就是用来证实/证伪这句话的（真机装完跑一次长会话，grep `[compact]` 即可）。
     */
    const usage: any = (response as any)?.usage;
    if (usage) {
      const prompt = Number(usage.promptTokens ?? 0);
      /** 读缓存优先用新字段，旧名 `cacheHitTokens` 兜底（两条路径同源，见 `toTokenUsage`） */
      const hit = usage.cacheReadTokens ?? usage.cacheHitTokens;
      const write = usage.cacheWriteTokens;
      const miss = hit === undefined ? "?" : (usage.uncachedInputTokens ?? Math.max(0, prompt - hit));
      /*
       * 单独累计（不并进 totalUsage）：引擎据此按**压缩模型**记一条独立的成本记录，
       * 主循环的 token 口径不变（见 LoopState.compactionUsage 的注释）。
       */
      const acc = opts?.usage ?? this.state.compactionUsage;
      acc.promptTokens += prompt;
      acc.completionTokens += Number(usage.completionTokens ?? 0);
      if (usage.reasoningTokens !== undefined) {
        acc.reasoningTokens = (acc.reasoningTokens ?? 0) + Number(usage.reasoningTokens);
      }
      acc.totalTokens += Number(usage.totalTokens ?? 0);
      if (hit !== undefined) {
        acc.cacheHitTokens = (acc.cacheHitTokens ?? 0) + Number(hit);
        acc.cacheReadTokens = (acc.cacheReadTokens ?? 0) + Number(hit);
      }
      if (write !== undefined) {
        acc.cacheWriteTokens = (acc.cacheWriteTokens ?? 0) + Number(write);
      }
      if (usage.cacheReported === true || hit !== undefined || write !== undefined) {
        acc.cacheReported = true;
      }
      if (usage.uncachedInputTokens !== undefined) {
        acc.uncachedInputTokens = (acc.uncachedInputTokens ?? 0) + Number(usage.uncachedInputTokens);
      }
      console.log(
        `[compact] usage prompt=${prompt} completion=${Number(usage.completionTokens ?? 0)} ` +
          `cacheRead=${hit === undefined ? "?" : hit} cacheWrite=${write === undefined ? "?" : write} ` +
          `miss=${miss} model=${compactionModel} ` +
          `convChars=${truncatedConv.length}`,
      );
    }
    return response.content;
  }

  /**
   * Generate a structured summary using the LLM.
   * If there's an existing summary (from prior compaction), it's included
   * as context so the LLM can merge old + new into a coherent summary.
   */
  private async generateCompactionSummary(conversationText: string, existingSummary: string): Promise<string> {
    // Truncate conversation text to avoid token overflow (max ~12K chars ≈ 3K tokens)
    const truncatedConv = boundConversationForSummary(conversationText);

    // 压缩调用**不含**主请求的系统提示（`generateCompactionSummaryCacheAware` 的 system 只有
    // 一句「你是一个对话摘要专家。」）⇒ 旧注释「replay the current system prompt as prefix、
    // 前缀字节相同、复用 KV 缓存」与实现不符，已删（第 189 波；真要复用前缀得改请求构造）。
    // 提示词本体在 `buildCompactionSystemPrompt()`（判据 `COMPACT-MEM-1` 断言记忆豁免在场）。
    const systemPrompt = buildCompactionSystemPrompt();

    const userPrompt = existingSummary
      ? `这是之前对话的已有摘要：

${existingSummary}

---

以下是新增的对话内容，请将已有摘要和新对话内容合并，生成一个更新后的结构化摘要：

${truncatedConv}`
      : `请为以下对话生成结构化摘要：

${truncatedConv}`;

    // M1: Use "compaction" slot if resolveProvider is available
    const resolved = this.config.resolveProvider?.("compaction");
    const compactionProvider = resolved?.provider || this.provider;
    const compactionModel = resolved?.model || this.config.model || this.provider.id;
    const compactionTemperature = resolved?.temperature ?? 0.3;

    const request: LLMRequest = {
      model: compactionModel,
      messages: [
        { id: "system", role: "system", content: systemPrompt },
        { id: "user", role: "user", content: userPrompt },
      ],
      temperature: compactionTemperature, // Low temperature for factual summary
      stream: false,
      abortSignal: this.abortController?.signal,
    };

    const response = await compactionProvider.complete(request);
    return response.content;
  }

  /**
   * Fallback summary when LLM is unavailable (e.g., network error).
   * Uses the old snippet-extraction approach.
   */
  private fallbackSummary(messages: any[]): string {
    let summaryParts: string[] = [];
    for (const msg of messages) {
      if (msg.role === "user") {
        const snippet = (msg.content || "").substring(0, 100);
        /* ★ 第 228 波审计（第三轮）：手动标记也要跳过 —— 原来只认自动前缀，
           LLM 摘要失败时旧的手动摘要会被兜底再渲染一遍（同一份摘要的第三份副本） */
        if (snippet.trim() && !isCompactionMarker(msg)) {
          summaryParts.push(`- 用户请求: ${snippet}`);
        }
      } else if (msg.role === "assistant") {
        const snippet = (msg.content || "").substring(0, 100);
        if (snippet.trim()) summaryParts.push(`- AI回复: ${snippet}`);
        if (msg.toolCalls) {
          for (const tc of msg.toolCalls) {
            summaryParts.push(`- 工具调用: ${tc.tool}`);
          }
        }
      }
    }
    let summary = summaryParts.join("\n");
    if (summary.length > 1000) {
      summary = summary.substring(0, 1000) + "\n...(更多历史已省略)";
    }
    return `以下是之前对话的摘要：\n${summary}`;
  }

  private async ensureSnapshot(cwd: string, sessionId: string): Promise<void> {
    if (!this.currentSnapshotId || this.lastCwd !== cwd) {
      const snapshotService = this.getSnapshotService(cwd);
      const snapshot = await snapshotService.create(
        sessionId,
        this.state.iteration,
        `Auto-snapshot before tool execution`,
      );
      this.currentSnapshotId = snapshot.id;
      this.lastCwd = cwd;
    }
  }

  getCurrentSnapshotId(): string | null {
    return this.currentSnapshotId;
  }

  resetSnapshot(): void {
    this.currentSnapshotId = null;
  }

  /**
   * DSH-style: SubagentRuntime 在 dispose 时调用此方法，
   * resolve settlement Promise，唤醒正在 await 的 agentic-loop。
   * 替代旧的轮询检查 + 消息注入机制。
   */
  resolveSubagentSettlement(childId: string): void {
    const resolve = this.settlementResolvers.get(childId);
    if (resolve) {
      resolve();
      this.settledSubagentIds.add(childId);
      console.log(`[AgenticLoop] Settlement gate resolved for ${childId}`);
    }
  }

  abort() {
    this.abortController?.abort();
    this.executor.abortAll();
  }

  /**
   * Send a guidance message to the currently running agentic loop.
   * The message will be consumed at the next iteration boundary (before
   * the next LLM call), allowing the user to steer the agent mid-turn.
   *
   * If no run is active, the message is discarded (returns false).
   */
  sendGuidance(message: string, attachments?: MessageAttachment[]): GuidanceItem | null {
    if (!this.currentSessionId) {
      console.warn("[AgenticLoop] Cannot send guidance — no active run");
      return null;
    }
    return this.guidanceQueue.enqueue(this.currentSessionId, message, attachments);
  }

  /**
   * Send a guidance message with immediate priority — it will be injected
   * at the very next iteration boundary, ahead of any other pending guidance.
   * Additionally, if the LLM is currently streaming a response, abort it
   * so the new guidance takes effect immediately.
   */
  sendGuidanceImmediate(message: string, attachments?: MessageAttachment[]): GuidanceItem | null {
    if (!this.currentSessionId) {
      console.warn("[AgenticLoop] Cannot send guidance — no active run");
      return null;
    }
    // Insert at the front of the queue (high priority)
    const item = this.guidanceQueue.enqueuePriority(this.currentSessionId, message, attachments);
    // Set flag so AbortError handler knows this is a guidance interrupt, not a cancel
    this.guidanceInterrupt = true;
    // Abort current LLM stream so the loop re-enters and consumes guidance
    this.abortController?.abort();
    // Create a fresh AbortController for the next iteration
    this.abortController = new AbortController();
    return item;
  }

  /**
   * Interrupt the current LLM stream so the loop re-enters and consumes
   * already-queued guidance. Unlike sendGuidanceImmediate, this does NOT
   * enqueue a new message — used when the user taps "inject now" on an
   * already-pending guidance bubble.
   */
  interruptForGuidance(): boolean {
    if (!this.currentSessionId) {
      console.warn("[AgenticLoop] Cannot interrupt — no active run");
      return false;
    }
    // Set flag so AbortError handler knows this is a guidance interrupt, not a cancel
    this.guidanceInterrupt = true;
    // Abort current LLM stream so the loop re-enters and consumes queued guidance
    this.abortController?.abort();
    // Create a fresh AbortController for the next iteration
    this.abortController = new AbortController();
    return true;
  }

  /**
   * Check if there are pending guidance items waiting to be consumed.
   */
  hasPendingGuidance(): boolean {
    if (!this.currentSessionId) return false;
    return this.guidanceQueue.hasPending(this.currentSessionId);
  }

  getState(): Readonly<LoopState> {
    return { ...this.state };
  }

  updateConfig(config: Partial<LoopConfig>) {
    this.config = { ...this.config, ...config };
  }

  /**
   * 宏观步骤进度辅助方法 — 供测试使用。
   * Returns true when the given tool is a recon (read-only) tool that
   * must NOT advance the macro step counter.
   */
  static isReconTool(toolName: string): boolean {
    return RECON_TOOL_NAMES.has(toolName);
  }

  /** Human-readable Chinese title for a tool (step progress display). */
  static toolDisplayTitle(toolName: string): string {
    const titleMap: Record<string, string> = {
      read: "读取文件", write: "写入文件", edit: "修改文件", multi_edit: "批量修改文件",
      glob: "查找文件", grep: "搜索内容", bash: "执行命令", tool_search: "加载工具",
      web_search: "网络搜索", install: "安装依赖", run: "运行程序", build: "构建项目", test: "运行测试",
      read_file: "读取文件", write_file: "写入文件", edit_file: "修改文件", multi_edit_file: "批量修改文件",
      list_directory: "查看目录", search_code: "搜索代码", grep_search: "搜索代码",
      run_terminal_command: "执行命令", run_test: "运行测试", web_fetch: "获取网页",
      subagent: "委派子智能体", delegate_to_session: "委派会话", wait_for_delegation: "等待委派结果",
      query_session_result: "查询会话结果", list_sessions: "查看会话列表", cancel_delegation: "终止委派",
      create_file: "创建文件", delete_file: "删除文件", file_search: "搜索文件",
      todo_write: "更新任务", codebase_search: "搜索代码库", lsp: "代码导航",
    };
    return titleMap[toolName] || toolName;
  }

  /**
   * 计划耗尽后是否追加步骤 — 宏观计划步语义。
   * 只有出现新的执行类别（标题去重）且追加总数未达上限时才追加，
   * 防止中间小步骤让「第X/X步」总量无限膨胀。
   */
  static shouldAppendStep(appendedTitles: ReadonlySet<string>, toolName: string): boolean {
    const title = AgenticLoop.toolDisplayTitle(toolName);
    return !appendedTitles.has(title) && appendedTitles.size < AgenticLoop.MAX_APPENDED_STEPS;
  }
}
