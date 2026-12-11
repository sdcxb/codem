/**
 * 记忆提取源（P0-1）：**数据层出口**。
 *
 * 提取器要"模型视图 ∪ 完整时间线"里更完整的那个（压缩前的原文最该沉淀成记忆）。
 *
 * ## 2026-12（P3 分页）：整会话数组 → 有界窗口
 *
 * 旧实现一次 `listMessages` + `listTimelineMessages` 把整份会话读成两个数组，再按
 * "更长的那个"选源。几十万条的会话上，仅"判定哪个更长"就要把两份都驻留。
 *
 * 现在只读**完整时间线**（它天然是模型视图的超集：含压缩前 / 被裁剪行）的最新一段，
 * 从新到旧分页累加，达到显式预算就停：
 * - `maxMessages`（默认 5000 条）
 * - `maxChars`（默认 4M 字符，只数正文，避免为了预算再展开工具结果）
 *
 * 返回 `windowed` / `scanned` / `total` / `hasMore`，**不静默截断**：
 * 调用方（提取器）据 `windowed` 在日志里说明"这次只看了最近一段"。
 *
 * ⚠️ 必须用**命名空间属性访问**（`MessageStorage.listTimelinePage(...)`）而不是解构导入：
 * 判据靠 `vi.spyOn(MessageStorage, "listTimelinePage")` / `listMessagesPage` 喂夹具，
 * 解构会把函数引用固定住，spy 就失效了。
 */
import * as MessageStorage from "./message";

/** 默认消息预算：足够覆盖正常会话；超大会话只取最近一段（并由 `windowed` 如实披露） */
export const EXTRACTION_SOURCE_MAX_MESSAGES = 5_000;
/** 默认字符预算（正文近似；防止 5000 条超大工具结果把渲染进程撑爆） */
export const EXTRACTION_SOURCE_MAX_CHARS = 4_000_000;

export interface ExtractionSourceOptions {
  /** 最多读多少条（默认 `EXTRACTION_SOURCE_MAX_MESSAGES`） */
  maxMessages?: number;
  /** 最多读多少正文字符（默认 `EXTRACTION_SOURCE_MAX_CHARS`） */
  maxChars?: number;
}

export interface ExtractionSourceWindow {
  /** 本次提取应该看的消息（**时间升序**，只含窗口内） */
  messages: unknown[];
  /** 完整时间线的总行数（引擎给的真实总数，不是窗口长度） */
  total: number;
  /** 实际读进窗口的条数 */
  scanned: number;
  /** 是否只读了最近一段（`true` ⇒ 更旧的 `total - scanned` 条没有读） */
  windowed: boolean;
  /** 更旧方向是否还有未读行（与 `windowed` 同源，单独给出便于日志） */
  hasMore: boolean;
}

/** 分页大小（引擎硬上限 500） */
const PAGE_LIMIT = 500;

/**
 * 提取器本次应该看的消息（有界窗口）。
 *
 * 从最新一页往回翻，边翻边累加；命中预算就停（`windowed=true`），否则到时间线头部。
 * 内存：窗口本身（≤ 预算）+ 当前页，**不构造整会话数组**。
 */
export async function extractionMessages(
  sessionId: string,
  opts: ExtractionSourceOptions = {},
): Promise<ExtractionSourceWindow> {
  const maxMessages = Math.max(
    1,
    Math.floor(Number(opts.maxMessages ?? EXTRACTION_SOURCE_MAX_MESSAGES) || EXTRACTION_SOURCE_MAX_MESSAGES),
  );
  const maxChars = Math.max(
    1,
    Math.floor(Number(opts.maxChars ?? EXTRACTION_SOURCE_MAX_CHARS) || EXTRACTION_SOURCE_MAX_CHARS),
  );
  /** 倒序累加（新 → 旧），最后反转成时间升序 */
  const newestFirst: unknown[] = [];
  let chars = 0;
  let total = 0;
  let pages = 0;
  let hasMore = false;
  let cursor: { beforeTimestamp: number; beforeId: string } | undefined;

  for (;;) {
    const page = await MessageStorage.listTimelinePage(sessionId, {
      limit: PAGE_LIMIT,
      includeToolCalls: true,
      ...cursor,
    });
    if (pages === 0) total = page.total;
    pages += 1;
    hasMore = page.hasMore;
    /* 页内时间升序：从新到旧累加 */
    for (let i = page.items.length - 1; i >= 0; i -= 1) {
      const m = page.items[i];
      newestFirst.push(m);
      const content = (m as { content?: unknown }).content;
      chars += typeof content === "string" ? content.length : 0;
      if (newestFirst.length >= maxMessages || chars >= maxChars) {
        return {
          messages: newestFirst.reverse(),
          total,
          scanned: newestFirst.length,
          windowed: hasMore || newestFirst.length < total,
          hasMore,
        };
      }
    }
    if (!page.hasMore || page.items.length === 0) break;
    const first = page.items[0];
    const next = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
    if (cursor && cursor.beforeTimestamp === next.beforeTimestamp && cursor.beforeId === next.beforeId) {
      throw new Error("memory-extraction-source: 分页游标没有前进（分页契约异常）");
    }
    cursor = next;
  }

  return {
    messages: newestFirst.reverse(),
    total,
    scanned: newestFirst.length,
    windowed: false,
    hasMore: false,
  };
}
