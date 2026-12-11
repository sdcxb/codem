/**
 * 分页消息读取的**测试夹具**（2026-12 超大会话架构 P3）。
 *
 * 提取器/线程历史/不变量现在只经 `listMessagesPage` / `listTimelinePage` 读消息，
 * 不再调 `listMessages`。既有判据原来用
 * `vi.spyOn(MessageStorage, "listMessages").mockReturnValue(fixture)`
 * 喂数据 —— 那些 spy 现在拦不到任何东西（源会落到真实的端口分页读，测试里没有端口 ⇒ 抛错）。
 *
 * 本夹具提供**与引擎同契约**的最小分页实现（keyset 从新到旧、页内时间升序、hasMore/total
 * 如实），并把两个分页入口一起 spy 掉：
 * - `listMessagesPage`（模型视图口径）
 * - `listTimelinePage`（完整时间线口径 = include_hidden）
 *
 * 判据仍然可以断言"没有整会话读"：`listMessages` 完全不被 mock，落到真实实现会抛错/返回空。
 */
import { vi } from "vitest";
import * as MessageStorage from "../core/storage/message";

export interface PageFixtureOptions {
  limit?: number;
  beforeTimestamp?: number;
  beforeId?: string;
  includeHidden?: boolean;
  includeToolCalls?: boolean;
}

/** 与 `messages.page` 同契约的最小实现 */
export function pageOfFixture(
  rows: ReadonlyArray<Record<string, unknown>>,
  opts: PageFixtureOptions = {},
): {
  items: Array<Record<string, unknown>>;
  hasMore: boolean;
  oldestTimestamp: number | null;
  total: number;
} {
  const source = Array.isArray(rows) ? rows : [];
  const includeHidden = opts.includeHidden === true;
  const visible = source.filter((r) => includeHidden || Number(r?.hidden ?? 0) !== 1);
  const candidates =
    opts.beforeTimestamp === undefined
      ? visible
      : visible.filter((r) => {
          const ts = Number(r?.timestamp ?? 0);
          const id = String(r?.id ?? "");
          return ts < opts.beforeTimestamp! || (ts === opts.beforeTimestamp && id < String(opts.beforeId ?? ""));
        });
  const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit) || 50)));
  const items = candidates.slice(-limit);
  return {
    items,
    hasMore: candidates.length > items.length,
    oldestTimestamp: items.length > 0 ? Number(items[0]?.timestamp ?? 0) : null,
    total: visible.length,
  };
}

/**
 * 把 `MessageStorage` 的两个分页入口替换成夹具（可传数组或工厂 —— 工厂用于
 * "每次调用按当时变量算"的既有用例）。
 */
export function mockPagedMessageStorage(
  rowsOrFactory: ReadonlyArray<Record<string, unknown>> | (() => ReadonlyArray<Record<string, unknown>>),
): void {
  const rows = (): ReadonlyArray<Record<string, unknown>> =>
    typeof rowsOrFactory === "function" ? rowsOrFactory() : rowsOrFactory;
  const page = (opts: PageFixtureOptions | undefined) => pageOfFixture(rows(), opts ?? {});
  vi.spyOn(MessageStorage, "listMessagesPage").mockImplementation(
    async (_sid: string, opts?: PageFixtureOptions) => page(opts) as never,
  );
  vi.spyOn(MessageStorage, "listTimelinePage").mockImplementation(
    async (_sid: string, opts?: PageFixtureOptions) => page(opts) as never,
  );
}
