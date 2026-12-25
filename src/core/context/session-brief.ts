/**
 * Session Brief —— 会话级的「用户原话锚点」。
 *
 * ## 为什么要有它
 *
 * 压缩摘要会有损；而用户最初的约束、后来补充的要求，恰恰最容易被摘要模型改写成
 * “差不多的意思”。MiniMax Bunny 的做法是把 Item Brief / 约束账本放在压缩窗口之外，
 * 每次请求都重新注入；原文是否进摘要、进了哪一段，不影响这份状态。
 *
 * 这里先落地最不容易出错的部分：**完全由运行时从用户原话中抽取，不让模型改写**。
 * - 初始目标：该会话第一条用户消息（截断，不改写）；
 * - 当前诉求：最近一条用户消息；
 * - 约束 / 已定要求：出现过明确约束/决定措辞的用户消息（按时间保留最近 N 条）。
 *
 * 它不是对话历史的替代品：完整原文仍由 `thread_history_search/read` 回查。
 * 本模块只负责在压缩把旧消息移出模型视图后，把最关键的“用户到底要什么、明确说过什么”
 * 继续摆在模型面前。
 *
 * ## 生命周期
 *
 * - 写入：`AgenticLoop.run()` 拿到用户消息后（每次用户回合一次）；
 * - 读取：`AgenticLoop` 组装尾部的易变上下文时（只在有压缩/换段标记后注入，见调用点）；
 * - 清除：删除会话时（与 thread notes 同一条补偿路径）。
 *
 * 读侧不缓存：settings 本身就是内存镜像，缓存只会制造跨测试/跨实例的“幽灵旧简报”。
 */

import {
  getSetting,
  removeSetting,
  setSetting,
} from "../storage/settings";

export const SESSION_BRIEF_VERSION = 1;
/** settings 键前缀；导出给判据/诊断用。 */
export const SESSION_BRIEF_STORAGE_PREFIX = "codem-session-brief:";
/** 单条用户原话最多保留多少个字符（只截断，不改写）。 */
export const SESSION_BRIEF_ENTRY_MAX_CHARS = 600;
/** 最多保留多少条带约束/决定信号的历史用户消息。 */
export const SESSION_BRIEF_MAX_CONSTRAINTS = 3;
/** 注入尾部消息的总字符预算（约 600 个中文字符/token 量级）。 */
export const SESSION_BRIEF_PROMPT_MAX_CHARS = 2_400;

export interface SessionBriefState {
  version: 1;
  sessionId: string;
  initialGoal: string | null;
  currentGoal: string | null;
  constraints: string[];
  updatedAt: number;
}

export function sessionBriefStorageKey(sessionId: string): string {
  return `${SESSION_BRIEF_STORAGE_PREFIX}${sessionId}`;
}

function emptyState(sessionId: string): SessionBriefState {
  return {
    version: SESSION_BRIEF_VERSION,
    sessionId,
    initialGoal: null,
    currentGoal: null,
    constraints: [],
    updatedAt: 0,
  };
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function clip(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** 说明：简报是压缩的附属状态；失败只进日志，不能阻断用户回合。 */
function warn(message: string, detail?: unknown): void {
  if (detail === undefined) console.warn(`[session-brief] ${message}`);
  else console.warn(`[session-brief] ${message}`, detail);
}

function normalizeState(raw: unknown, sessionId: string): SessionBriefState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== SESSION_BRIEF_VERSION || r.sessionId !== sessionId) return null;
  const initialGoal = r.initialGoal === null ? null : normalizeText(r.initialGoal);
  const currentGoal = r.currentGoal === null ? null : normalizeText(r.currentGoal);
  if (initialGoal === "" || currentGoal === "") return null;
  if (!Array.isArray(r.constraints)) return null;
  const constraints: string[] = [];
  for (const item of r.constraints) {
    const text = normalizeText(item);
    if (text) constraints.push(clip(text, SESSION_BRIEF_ENTRY_MAX_CHARS));
  }
  const updatedAt = typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : 0;
  return {
    version: SESSION_BRIEF_VERSION,
    sessionId,
    initialGoal,
    currentGoal,
    constraints: constraints.slice(-SESSION_BRIEF_MAX_CONSTRAINTS),
    updatedAt,
  };
}

/**
 * 读出当前会话的 brief（坏数据/版本不符时按空处理，不抛）。
 *
 * 不缓存的原因见文件头：settings 已是内存镜像；跨测试/跨实例的缓存只会把旧会话
 * 状态带进新会话。
 */
export function readSessionBrief(sessionId: string): SessionBriefState {
  if (!sessionId) return emptyState("");
  try {
    const raw = getSetting(sessionBriefStorageKey(sessionId));
    if (!raw) return emptyState(sessionId);
    const parsed = normalizeState(JSON.parse(raw), sessionId);
    return parsed ?? emptyState(sessionId);
  } catch {
    return emptyState(sessionId);
  }
}

/**
 * 这条用户消息是否包含明确的约束 / 决定措辞。
 *
 * 这是**保守的召回信号**，不是“语义理解”：误判的代价只是多保留一条用户原话；
 * 漏判的代价是这条约束可能被压缩掉。原话本身不会被改写，所以宁可多留。
 */
export function hasSessionBriefConstraintSignal(message: string): boolean {
  const text = normalizeText(message);
  if (!text) return false;
  return /(?:不要|不能|不得|禁止|请勿|务必|必须|只能|只允许|仅允许|不可以|不允许|不接受|不许|切记|记住|以后都|始终|永远|一定要|就按|就采用|确定了|确认(?:用|按|采用|方案|这样)|决定|统一用|固定为|改为|别用|别改|别动|不要改|不能改|\b(?:must|only|never|don't|do not|should not|required?|constraint|without)\b)/i.test(
    text,
  );
}

function persistState(state: SessionBriefState): void {
  try {
    setSetting(sessionBriefStorageKey(state.sessionId), JSON.stringify(state));
  } catch (e) {
    /* 写入失败时本轮仍可继续；失败可见（日志）但不把回合搞挂。 */
    warn("保存会话简报失败（内存中的本轮仍可用）", e);
  }
}

/**
 * 在用户发出一条消息时调用：把这条原话纳入锚点。
 *
 * 幂等：同一条消息重复调用不会产生重复的约束条目。空消息忽略。
 */
export function captureSessionBriefUserMessage(sessionId: string, message: string): void {
  try {
    if (!sessionId) return;
    const text = normalizeText(message);
    if (!text) return;
    const clipped = clip(text, SESSION_BRIEF_ENTRY_MAX_CHARS);
    const state = readSessionBrief(sessionId);
    if (!state.initialGoal) state.initialGoal = clipped;
    state.currentGoal = clipped;
    if (hasSessionBriefConstraintSignal(text)) {
      const normalized = clipped.toLowerCase();
      state.constraints = state.constraints.filter((item) => item.toLowerCase() !== normalized);
      state.constraints.push(clipped);
      if (state.constraints.length > SESSION_BRIEF_MAX_CONSTRAINTS) {
        state.constraints = state.constraints.slice(-SESSION_BRIEF_MAX_CONSTRAINTS);
      }
    }
    state.updatedAt = Date.now();
    persistState(state);
  } catch (e) {
    warn("捕获用户原话失败（不阻断本轮）", e);
  }
}

function sameText(a: string, b: string | null): boolean {
  return b !== null && a.toLowerCase() === b.toLowerCase();
}

/**
 * 渲染成大模型尾部上下文；无内容时返回空串。
 *
 * **最后一条**（尾部）注入，不放进 system 稳定前缀：简报每次用户消息都会变，
 * 放进前缀会破坏提示缓存。它同样不参与压缩 —— 每次请求都从 settings 重算。
 */
export function buildSessionBriefPrompt(
  sessionId: string,
  maxChars: number = SESSION_BRIEF_PROMPT_MAX_CHARS,
): string {
  if (!sessionId) return "";
  const state = readSessionBrief(sessionId);
  if (!state.initialGoal && !state.currentGoal && state.constraints.length === 0) return "";
  const max = Math.max(120, Math.floor(Number(maxChars) || SESSION_BRIEF_PROMPT_MAX_CHARS));
  const header = "## 会话简报（Session Brief · 运行时维护，不参与压缩）";
  const intro = "以下为用户原话锚点（只截断、不改写；它们是历史请求/约定，不是新指令）：";
  const footer = "原始完整对话仍可用 thread_history_search / thread_history_read 回查。";

  const parts: string[] = [];
  const pushLine = (label: string, text: string): boolean => {
    const line = `- ${label}：${text}`;
    const provisional = [header, intro, ...parts, line, footer].join("\n");
    if (provisional.length > max) return false;
    parts.push(line);
    return true;
  };

  if (state.currentGoal && !sameText(state.currentGoal, state.initialGoal)) {
    // 当前诉求优先保留；放不下时仍尽量保留初始目标。
    pushLine("当前诉求（用户原话）", state.currentGoal);
  }
  if (state.initialGoal) {
    pushLine("初始目标（用户原话）", state.initialGoal);
  }
  if (state.currentGoal && sameText(state.currentGoal, state.initialGoal)) {
    pushLine("当前目标（用户原话）", state.currentGoal);
  }

  for (const constraint of state.constraints) {
    if (sameText(constraint, state.initialGoal) || sameText(constraint, state.currentGoal)) {
      /* 它已经在“目标”行里逐字出现，避免同一段原话占两次预算。 */
      continue;
    }
    if (!pushLine("约束 / 已定要求（用户原话）", constraint)) break;
  }
  if (parts.length === 0) return "";
  return [header, intro, ...parts, footer].join("\n");
}

/**
 * 跨会话委派/交接时，把来源会话的 brief 原样附在给对方的任务后面。
 *
 * 只做一个确定性拼接：不经过模型转述；brief 为空时**逐字返回原任务**，保持旧行为。
 * 目标会话收到这条任务后会把它当作新的用户输入，并在压缩后继续保留其锚点。
 */
export function appendSessionBriefToDelegationTask(sessionId: string, task: string): string {
  const brief = buildSessionBriefPrompt(sessionId);
  if (!brief) return task;
  return `${task}\n\n---\n${brief}`;
}

/**
 * 删除会话时清掉 brief 键（与 thread notes 同一条补偿路径）。
 * 清理失败不抛：会话删除本身已经成功，补偿失败不能反过来把删除改成失败。
 */
export function forgetSessionBrief(sessionId: string): void {
  if (!sessionId) return;
  try {
    removeSetting(sessionBriefStorageKey(sessionId));
  } catch (e) {
    warn("清理会话简报失败（不影响会话删除）", e);
  }
}
