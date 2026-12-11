/**
 * 网关快照**去物化**判据（2026-12，I2）。
 *
 * ## 被守的缺陷
 *
 * `HostSyncPorts.readSessionMessages(sessionId)` 返回**整份时间线数组**，
 * `snapshot()` 再在内存里 `slice` —— 20 万条会话上每次翻页都物化整份会话，
 * 与"任意大小会话可同步"直接冲突。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | GSP-1 | 2 万条会话：`snapshot` 只拿一页（≤ limit），端口按页调用，**不构造整份数组** |
 * | GSP-2 | `total` / `nextBefore` / `hasMore` 如实：翻完所有页能覆盖 2 万条且不重不漏 |
 * | GSP-3 | 端口契约只剩 `readSessionMessagesPage`（旧的整份读法已删除） |
 */
import { describe, it, expect, vi } from "vitest";
import {
  createHostSyncApi,
  type GatewaySyncSnapshotMessage,
  type HostSyncMessagePage,
  type HostSyncMessagePageOptions,
  type HostSyncPorts,
} from "../core/remote/gateway-sync";

const SESSION = "gateway-paged-20k";
const ROWS = 20_000;

interface Harness {
  api: ReturnType<typeof createHostSyncApi>;
  pageCalls: HostSyncMessagePageOptions[];
  /** 进程里曾经同时存在的最大快照消息数（模拟"渲染进程驻留"上界） */
  maxRetained: number;
  readCalls: number;
}

/**
 * 端口实现按页**懒生成**（不物化 2 万条）：如果实现退回整份数组契约，
 * 这里没有 `readSessionMessages` 可调用 ⇒ 判据立刻变红。
 */
function makeHarness(): Harness {
  const pageCalls: HostSyncMessagePageOptions[] = [];
  let maxRetained = 0;
  let readCalls = 0;
  const ports: HostSyncPorts = {
    now: () => 1_700_000_000_000,
    loadJournal: () => null,
    saveJournal: () => {},
    listSessionIds: () => [SESSION],
    readEvents: async () => [],
    appendEvent: () => 1,
    ensureSession: () => true,
    projectIdOfSession: () => "proj-a",
    async readSessionMessagesPage(_sessionId, opts): Promise<HostSyncMessagePage> {
      readCalls += 1;
      pageCalls.push({ ...opts });
      const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit) || 200)));
      const since = Number.isFinite(Number(opts.sinceTimestamp)) && Number(opts.sinceTimestamp) > 0
        ? Math.floor(Number(opts.sinceTimestamp))
        : 0;
      const filteredTotal = ROWS - since;
      const end = Number.isFinite(Number(opts.before)) && Number(opts.before) >= 0
        ? Math.min(filteredTotal, Math.floor(Number(opts.before)))
        : filteredTotal;
      const start = Math.max(0, end - limit);
      const messages: GatewaySyncSnapshotMessage[] = [];
      for (let i = start; i < end; i += 1) {
        const row = since + i;
        messages.push({
          id: `m${row}`,
          role: row % 2 === 0 ? "user" : "assistant",
          content: `第 ${row} 条（200 字符，模拟真实正文）`.padEnd(200, "x"),
          timestamp: row,
        });
      }
      maxRetained = Math.max(maxRetained, messages.length);
      return { messages, nextBefore: start > 0 ? start : null, hasMore: start > 0, total: filteredTotal };
    },
    readMemoryPayload: async () => null,
    mergeMemory: async () => ({ ok: true, payload: "", entries: 0, conflicts: [], changed: false }),
  };
  return {
    api: createHostSyncApi(ports),
    pageCalls,
    get maxRetained() {
      return maxRetained;
    },
    get readCalls() {
      return readCalls;
    },
  } as Harness;
}

describe("GSP：网关快照按页传输（2 万条不物化）", () => {
  it("GSP-1/2: 每页 ≤ limit，翻完覆盖 2 万条且不重不漏", async () => {
    const h = makeHarness();
    const limit = 200;
    const seen: string[] = [];
    let before: number | undefined;
    for (let i = 0; i < 200; i += 1) {
      const page = await h.api.snapshot({ sessionId: SESSION, limit, ...(before !== undefined ? { before } : {}) });
      expect(page.messages.length, "单页不得超过 limit").toBeLessThanOrEqual(limit);
      expect(page.total).toBe(ROWS);
      for (const message of page.messages) seen.push(message.id);
      if (!page.hasMore) {
        expect(page.nextBefore).toBeNull();
        break;
      }
      expect(page.nextBefore).not.toBeNull();
      before = Number(page.nextBefore);
    }
    expect(seen.length, "翻页必须覆盖全部 2 万条（不许静默截断）").toBe(ROWS);
    expect(new Set(seen).size, "页与页之间不许重复").toBe(ROWS);
    expect(h.maxRetained, "端口/快照任一时刻驻留的消息数必须有界").toBeLessThanOrEqual(limit);
    expect(new Set(h.pageCalls.map((c) => c.limit)).size).toBe(1);
    expect(Math.max(...h.pageCalls.map((c) => c.limit))).toBeLessThanOrEqual(limit);
    expect(h.readCalls).toBeGreaterThan(1);
  });

  it("GSP-3: 端口契约不再提供整份数组读法", async () => {
    const h = makeHarness();
    expect((h.api as unknown as { snapshot: unknown }).snapshot).toBeTypeOf("function");
    /* 旧契约（readSessionMessages）在类型与实现里都不存在；若回退，这里会红。 */
    const source = String(createHostSyncApi);
    expect(source).not.toContain("readSessionMessages(sessionId)");
  });

  it("GSP-4: sinceTimestamp 过滤后 total 如实，且仍按页", async () => {
    const h = makeHarness();
    const page = await h.api.snapshot({ sessionId: SESSION, limit: 50, sinceTimestamp: ROWS - 10 });
    expect(page.total).toBe(10);
    expect(page.messages.length).toBe(10);
    expect(page.messages.map((m) => m.id).sort()).toEqual(
      Array.from({ length: 10 }, (_v, i) => `m${ROWS - 10 + i}`).sort(),
    );
    expect(page.hasMore).toBe(false);
  });
});
