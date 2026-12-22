/**
 * 合并连续 assistant 消息为**一个**可渲染对象（ChatPanel 的「统一模式」气泡）。
 *
 * ## 为什么要抽出来 + 缓存
 *
 * 原来这段逻辑写在 ChatPanel 的渲染体里，每次渲染都新建一个 `merged` 对象：
 * `{ ...msg, content: 各段拼接, toolCalls: flatMap, status: 最后一条的状态, … }`。
 *
 * 而 `MessageBubble` 是 `memo` 组件、按浅比较判断 props 是否变化 ——
 * **每次渲染都判定"变了"**，于是整列 assistant 气泡被迫重渲染：react-markdown 重新解析、
 * `autoLinkFilePaths` 全文重扫、工具参数重新 `JSON.stringify(…, null, 2)`。
 * 流式期每秒约 20 次渲染（10 次 flush + 10 次滚动），长会话直接卡。
 *
 * 缓存键用「组内 id 序列 + 各段长度 + 状态 + 工具数 + 生成文件数 + 思考长度」：
 * - 用长度而不是正文，避免为了算键再拼一遍大字符串（那等于没优化）；
 * - 内容没变就复用同一个对象引用 ⇒ memo 生效；
 * - 内容/状态变了自然换键 ⇒ 界面照样更新（不会拿旧内容糊弄）。
 *
 * ## 缓存上限必须是**字节预算**，不是条数（WS4，2026-12）
 *
 * 原实现是 `CACHE_LIMIT = 240` 条：条数对内存**没有约束力** —— 单条合并结果就是
 * 组内全文拼接（长会话一组可到几 MB），240 条可以毫无压力地驻留几百 MB；
 * 反过来，题目短的时候 240 条又太保守。真正要限的是**字节**。
 *
 * 所以现在按 8 MB 预算 + LRU 逐出：
 * - 命中即"最新使用"（Map 迭代序 = 插入序，删了再插即移到末尾）；
 * - 超预算时从最久未用的开始逐出，直到回到预算内；
 * - **至少保留刚插入的那一条**：如果它自己就超过 8 MB，丢掉它意味着每次渲染都要把
 *   整组重新拼接一遍（更慢、分配更多），所以单条超预算时保留它 —— 于是缓存的真实
 *   上界是 `max(8 MB, 最大一组)`，仍然**不会随会话长度累积**（这是本条的关键）。
 *
 * 逐出只会让某一次合并重新发生（多一次拼接），**不会读到旧内容**：缓存键相同
 * ⇒ 内容相同（这是既有键设计的前提，见上面）。
 */

import type { Message } from "../store";

/** 合并结果缓存的字节预算（WS4：取代原来的 `CACHE_LIMIT = 240` 条计数上限） */
export const ASSISTANT_GROUP_CACHE_BUDGET_BYTES = 8 * 1024 * 1024;

/** 每条缓存项在记账时的固定开销估计（对象头、两个数组槽位等） */
const ENTRY_OVERHEAD_BYTES = 64;

interface MergeCacheEntry {
  merged: Message;
  /** 该条缓存占用字节数的估计（见 `estimateEntryBytes`） */
  bytes: number;
}

const cache = new Map<string, MergeCacheEntry>();
let cacheBytes = 0;
let cacheEvictions = 0;

export interface AssistantGroupCacheStats {
  entries: number;
  /** 已缓存条目的字节估计总和（可能 > budget：见文件头"至少保留一条"） */
  bytes: number;
  budgetBytes: number;
  /** 累计逐出条数（诊断；`resetAssistantGroupCache` 会归零） */
  evictions: number;
}

/** 缓存当前占用（诊断/测试用，让"驻留有界"可断言） */
export function assistantGroupCacheStats(): AssistantGroupCacheStats {
  return {
    entries: cache.size,
    bytes: cacheBytes,
    budgetBytes: ASSISTANT_GROUP_CACHE_BUDGET_BYTES,
    evictions: cacheEvictions,
  };
}

/** 只给测试用：清空缓存，让用例之间互不影响 */
export function resetAssistantGroupCache(): void {
  cache.clear();
  cacheBytes = 0;
  cacheEvictions = 0;
}

function groupKey(group: Message[]): string {
  const last = group[group.length - 1];
  let toolCount = 0;
  let fileCount = 0;
  let reasoningChars = 0;
  let firstContentChars = 0;
  let presentSig = "";
  for (let i = 0; i < group.length; i++) {
    const m = group[i];
    toolCount += m.toolCalls?.length ?? 0;
    fileCount += m.generatedFiles?.length ?? 0;
    reasoningChars += m.reasoning?.length ?? 0;
    if (i === 0) firstContentChars = m.content?.length ?? 0;
    /**
     * 交付卡片来自工具调用的 metadata，不走正文。即使成员正文/工具数/状态都没变，
     * present 结果从 running 变 done、或说明被更新时，合并对象也必须换新引用；
     * 否则缓存会把旧卡片继续挂在界面上（或一直不出现）。
     */
    for (const tc of m.toolCalls ?? []) {
      if (tc.tool !== "present") continue;
      presentSig += `|${tc.id}:${tc.status}:${JSON.stringify(tc.metadata?.deliverables ?? null)}`;
    }
  }
  return (
    group.map((m) => m.id).join("|") +
    `#${firstContentChars},${last.content?.length ?? 0},${last.status ?? ""},${toolCount},${fileCount},${reasoningChars}${presentSig}`
  );
}

/**
 * 估算一条缓存项占用的字节数。
 *
 * - `key` / `content` / `reasoning` 是本缓存**新分配**的字符串（`join` 出来的合并正文）；
 *   JS 字符串按 UTF-16 码元计，取 **2 字节/码元**作为内存上界（V8 对纯 ASCII 用
 *   单字节表示，所以这是偏保守的方向：宁可少缓存，也不越过预算）。
 * - `toolCalls` / `generatedFiles` 是 `flatMap` 出来的**新数组**，但元素是共享引用，
 *   所以只按数组槽位（8 字节/个）计。
 * - 其它字段（`attachments` / `metadata` 等）来自 `...first`，是共享引用，不计入。
 */
function estimateEntryBytes(key: string, merged: Message): number {
  const contentChars = merged.content?.length ?? 0;
  const reasoningChars = merged.reasoning?.length ?? 0;
  const toolSlots = (merged.toolCalls?.length ?? 0) + (merged.generatedFiles?.length ?? 0);
  return ENTRY_OVERHEAD_BYTES + (key.length + contentChars + reasoningChars) * 2 + toolSlots * 8;
}

/**
 * 合并一组连续 assistant 消息。同内容返回同一引用（memo 友好）。
 *
 * 组里只有一条时**直接返回原对象**（最常见的情况，零分配、也不进缓存）。
 */
export function mergeAssistantGroup(group: Message[]): Message {
  if (group.length === 0) throw new Error("mergeAssistantGroup: 空组");
  if (group.length === 1) return group[0];
  const key = groupKey(group);
  const hit = cache.get(key);
  if (hit) {
    // 命中 = 最新使用：删了再插，移到 Map 尾部（LRU 的"最近使用"一侧）
    cache.delete(key);
    cache.set(key, hit);
    return hit.merged;
  }
  const first = group[0];
  const last = group[group.length - 1];
  const merged: Message = {
    ...first,
    id: first.id, // 保留组内第一条的 id（后续滚动定位/锚点都按它）
    content: group.map((m) => m.content).filter(Boolean).join("\n\n---\n\n"),
    reasoning: group.map((m) => m.reasoning).filter(Boolean).join("\n\n---\n\n") || undefined,
    toolCalls: group.flatMap((m) => m.toolCalls || []),
    status: last.status,
    generatedFiles:
      group.flatMap((m) => m.generatedFiles || []).length > 0
        ? group.flatMap((m) => m.generatedFiles || [])
        : undefined,
  };
  const bytes = estimateEntryBytes(key, merged);
  cache.set(key, { merged, bytes });
  cacheBytes += bytes;
  /**
   * 超预算 ⇒ 从最久未用（Map 头部）逐出。
   *
   * `cache.size > 1`：至少保留刚插入的这一条。单条自身超预算时循环自然停下，
   * 此时真实上界是"这一条的大小"而不是预算 —— 这是刻意的取舍（见文件头）。
   */
  while (cacheBytes > ASSISTANT_GROUP_CACHE_BUDGET_BYTES && cache.size > 1) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (oldestKey === undefined || oldestKey === key) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (!oldest) continue;
    cacheBytes -= oldest.bytes;
    cacheEvictions++;
  }
  return merged;
}
