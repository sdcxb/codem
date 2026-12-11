/**
 * 事件分页读取的公共实现（2026-12 事件读收口）。
 *
 * ## 为什么单独一个模块
 *
 * 消费方要的只有一件事：**严格 ≤500、`after_seq` keyset、逐页遍历**，绝不 `readAll`。
 * 把它放在 `event-log.ts` 里会让大量使用 `vi.mock("../core/storage/event-log")`
 * 的既有测试（只提供 `getEventLog` 的替身）在访问新导出时直接抛
 * "No forEachEventPage export is defined on the mock"。本模块只依赖
 * `getEventLog()`，替身提供它就够；同时给只有 `readAll` 的**测试替身**保留一条
 * 等价的向后兼容路径（生产 `EventLog` 一定有 `readPage`，走不到那条路）。
 *
 * ## 契约（与 Rust `repo.rs::events_page` 逐条一致）
 *
 * - 页大小严格 1..=500（没有"省略 = 全量"）；
 * - `after_seq` 开区间；`has_more` 由引擎给；`total` 是整会话计数；
 * - 游标不推进必须**抛**（静默 break 会把"引擎坏了"渲染成"没有事件"）。
 */

import { getEventLog } from "./event-log";
import type { SessionEvent } from "./event-types";
import type { EventPage } from "./event-log";

/** 事件分页的页大小硬上限（与 Rust `EVENTS_PAGE_MAX_LIMIT` 同一契约） */
export const EVENTS_PAGE_MAX_LIMIT = 500;

/** 逐页遍历的选项：页大小与起始游标（**没有"全量"形态**） */
export interface ForEachEventPageOptions {
  /** 本页最多几条，严格 1..=500；省略 = 500（硬上限，不是"全量"） */
  pageSize?: number;
  /** 起始游标（开区间）：只读 `seq > afterSeq` 的事件 */
  afterSeq?: number;
}

/** 逐页遍历的观测结果（页数/条数/整会话总数/最后一条 seq） */
export interface ForEachEventPageResult {
  pages: number;
  count: number;
  total: number;
  lastSeq: number | null;
}

interface PageCapableLog {
  readPage(sessionId: string, opts: { limit: number; afterSeq?: number }): Promise<EventPage>;
}

/**
 * **逐页遍历一个会话的事件** —— 所有事件消费方的唯一读边界。
 *
 * - 每页严格 ≤ `EVENTS_PAGE_MAX_LIMIT`（500），只走 `events.page`（`after_seq` keyset），
 *   **绝不**把整会话事件装进数组；
 * - 游标不推进必须**抛**；
 * - `visit` 返回 `false` 可提前停止（例如只需要前 N 条命中）。
 *
 * 输出本身是聚合的消费方只累积自己的结果状态，内存 O(page)，不是 O(events)。
 *
 * `logOverride` 只给 `EventLog` 自己的内部方法用（避免类内部再走单例/依赖环）。
 */
export async function forEachEventPage(
  sessionId: string,
  visit: (items: readonly SessionEvent[], page: EventPage) => void | boolean,
  opts: ForEachEventPageOptions = {},
  logOverride?: PageCapableLog,
): Promise<ForEachEventPageResult> {
  const pageSize = opts.pageSize ?? EVENTS_PAGE_MAX_LIMIT;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > EVENTS_PAGE_MAX_LIMIT) {
    throw new Error(
      `forEachEventPage.pageSize 必须是 1..=${EVENTS_PAGE_MAX_LIMIT} 的整数（收到 ${String(opts.pageSize)}）`,
    );
  }
  const log = (logOverride ?? getEventLog()) as PageCapableLog & {
    readAll?: (s: string) => SessionEvent[];
  };

  /**
   * 测试替身/旧实现没有 `readPage` 能力时，按同样的页大小把 `readAll` 切页，
   * 保证"页 ≤500"与回调语义不变。**生产路径不会走到这里**（`EventLog` 一定有 readPage）。
   */
  if (typeof log.readPage !== "function") {
    const all = typeof log.readAll === "function" ? log.readAll(sessionId) : [];
    let pages = 0;
    let count = 0;
    for (let i = 0; i < all.length; i += pageSize) {
      pages += 1;
      const items = all.slice(i, i + pageSize);
      count += items.length;
      const page: EventPage = {
        items,
        hasMore: i + pageSize < all.length,
        nextAfterSeq: items.length > 0 ? items[items.length - 1].seq : null,
        total: all.length,
      };
      if (visit(items, page) === false) break;
    }
    return {
      pages,
      count,
      total: all.length,
      lastSeq: all.length > 0 ? all[all.length - 1].seq : null,
    };
  }

  let afterSeq = opts.afterSeq;
  let pages = 0;
  let count = 0;
  let total = 0;
  let lastSeq: number | null = null;
  for (;;) {
    const page = await log.readPage(sessionId, {
      limit: pageSize,
      ...(afterSeq === undefined ? {} : { afterSeq }),
    });
    pages += 1;
    total = page.total;
    if (page.items.length === 0) {
      if (page.hasMore) {
        throw new Error(
          `events.page 返回空页但 has_more=true（游标 afterSeq=${String(afterSeq)}）`,
        );
      }
      break;
    }
    count += page.items.length;
    lastSeq = page.items[page.items.length - 1].seq;
    if (visit(page.items, page) === false) break;
    if (!page.hasMore) break;
    const next = page.nextAfterSeq ?? lastSeq;
    if (
      typeof next !== "number" ||
      !Number.isFinite(next) ||
      (afterSeq !== undefined && next <= afterSeq)
    ) {
      throw new Error(
        `events.page 游标没有推进（afterSeq=${String(afterSeq)}，next=${String(next)}）`,
      );
    }
    afterSeq = next;
  }
  return { pages, count, total, lastSeq };
}
