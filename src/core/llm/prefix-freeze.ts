/**
 * 压缩窗口内的前缀目录冻结（Prefix Freeze 的 Codem 版本）。
 *
 * MiniMax Code 的报告指出：同一个压缩窗口内冻结工具/技能目录，窗口中途的变化用
 * 尾部消息通知，不修改已缓存的前缀。Codem 的系统提示本来就区分了稳定前缀与易变尾部，
 * 但 deferred 工具提示（`## Deferred Tools`）仍会随着 `tool_search` 激活而逐字变化；
 * 技能指令也曾经拼在 system 尾部，因此加载技能会改变 system 前缀。
 *
 * 本模块只做纯计算：
 * - 从当前请求消息里取「压缩窗口」的稳定标识（最新 checkpoint marker 的 id）；
 * - 窗口第一次出现时冻结 deferred 工具目录文本；
 * - 后续请求沿用冻结文本，仅把**窗口中途新增**的目录项作为尾部通知返回。
 *
 * 不冻结点：
 * - `tool_search` 激活后的真实工具 schema 仍必须进入请求的 `tools` 列表，
 *   否则模型无法调用；这是 provider 协议约束，不在本模块的范围内。
 * - 技能指令、技能目录走尾部易变上下文，不占系统前缀。
 */

import { COMPACTION_MARKER_PREFIXES } from "./compaction-budget";

export interface DeferredCatalogEntry {
  name: string;
  searchHint: string;
}

export interface DeferredCatalogSnapshot {
  windowKey: string;
  entries: DeferredCatalogEntry[];
  prompt: string;
}

/**
 * 取当前请求的压缩窗口标识。
 *
 * 消息在协议层可能已经没有 `metadata.contextEpoch`（例如 `apiMessages` 被转成轻量
 * `{id, role, content}` 之后），所以这里以**协议正文前缀**识别 marker，并使用 marker 的 id。
 * 没有 marker = 初始窗口（首次压缩/换段之前）。
 */
export function contextWindowKeyOf(
  messages: ReadonlyArray<{ id?: unknown; role?: unknown; content?: unknown }>,
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user" || typeof m.content !== "string") continue;
    const content = m.content;
    const isMarker =
      COMPACTION_MARKER_PREFIXES.some((prefix) => content.startsWith(prefix)) ||
      content.startsWith("[段切换 handoff]") ||
      content.startsWith("[已切换到新段]");
    if (!isMarker) continue;
    const id = typeof m.id === "string" && m.id.trim() ? m.id.trim() : "";
    return id ? `epoch:${id}` : "initial";
  }
  return "initial";
}

export function renderDeferredCatalogPrompt(entries: readonly DeferredCatalogEntry[]): string {
  if (entries.length === 0) return "";
  const hintLines = entries.map((entry) => `  - ${entry.name}: ${entry.searchHint}`).join("\n");
  return (
    `\n\n## Deferred Tools (load on demand)\n` +
    `The following tools are available but not loaded by default to save tokens.\n` +
    `To use one, first call \`tool_search\` with the tool name, then use the tool.\n\n` +
    `${hintLines}\n`
  );
}

/**
 * 窗口首次请求：生成冻结快照。
 * 同一窗口：沿用旧快照，并列出当前目录里新出现的项（由调用方作为尾部通知注入）。
 */
export function planDeferredCatalogFreeze(
  previous: DeferredCatalogSnapshot | undefined,
  windowKey: string,
  currentEntries: readonly DeferredCatalogEntry[],
): { snapshot: DeferredCatalogSnapshot; added: DeferredCatalogEntry[] } {
  if (previous && previous.windowKey === windowKey) {
    const known = new Set(previous.entries.map((entry) => entry.name));
    return {
      snapshot: previous,
      added: currentEntries.filter((entry) => !known.has(entry.name)),
    };
  }
  const entries = currentEntries.map((entry) => ({ ...entry }));
  return {
    snapshot: {
      windowKey,
      entries,
      prompt: renderDeferredCatalogPrompt(entries),
    },
    added: [],
  };
}

export function renderDeferredCatalogNotice(added: readonly DeferredCatalogEntry[]): string {
  if (added.length === 0) return "";
  const lines = added.map((entry) => `  - ${entry.name}: ${entry.searchHint}`).join("\n");
  return [
    "## 本窗口内新增的可用工具（目录已冻结，这是变化通知）",
    "以下工具在窗口中途出现；首次使用前仍需先用 tool_search 加载 schema：",
    lines,
  ].join("\n");
}
