/**
 * 2026-12（剩余 P0 内存审计）：**单会话消息镜像必须有独立于全局预算的硬上限**。
 *
 * ## 缺陷形态
 *
 * `RustMessageMirror` 有跨会话的 192MB 总预算，但 `enforceBudget` 有一条正确规则：
 * **尾巴（最近使用的那一个）永不逐出** —— 它既是"正在被读的会话"，也是
 * "单会话超过整个预算时不至于自己逐出自己"的闸。它的另一面是：
 * **一个会话自己就能把预算撑爆** ✗。旧单会话上限是 `maxRounds(60) × maxBatch(5000)`
 * ≈ 29.5 万行：1000 条 × 200KB 的会话≈195MB，更大的可以到 GB 级，
 * 而它是"正在被读"的那一个 ⇒ 全局预算一条也不会逐出它。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | MC-1 | 默认上限是 **64MB / 5000 行**，而且 `stats()` 能读出这两个数（可被契约钉住） |
 * | MC-2 | 单会话字节超限 ⇒ **逐行停止**、驻留字节 ≤ 上限、`isTruncated(sid)=true` 且可见 |
 * | MC-3 | 超限后**不再发下一次 IPC**（先停再请求，而不是"拉满再截"） |
 * | MC-4 | 单会话行数超限 ⇒ 只驻留上限行数并标记截断 |
 * | MC-5 | 读路径如实报"读不到"（`isMessagesReadUnavailable`）—— 截断不许静默 |
 * | MC-6 | 反向对照：未达上限的会话完整加载、不误标截断 |
 */
import { afterEach, describe, expect, it } from "vitest";
import { RustStoragePort } from "../core/storage/rust-port";
import { isMessagesReadUnavailable } from "../core/storage/message";
import { setStoragePort } from "../core/storage/port";

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

/**
 * 假传输：`messages.list` 每次返回 `rowsPerPage` 行、每行 `charsPerRow` 字符。
 * `alwaysMore` 打开时永远 `has_more=true`（用来证明"到上限就不再请求下一页"）。
 */
function transport(opts: { total: number; rowsPerPage: number; charsPerRow: number; alwaysMore?: boolean }) {
  const listCalls: Array<{ offset: number; limit: number }> = [];
  const content = "x".repeat(opts.charsPerRow);
  return {
    listCalls,
    invokeCommand: async (command: string, params?: Record<string, unknown>) => {
      if (command === "messages.list") {
        const p = (params ?? {}) as { session_id?: string; offset?: number; limit?: number };
        const offset = Number(p.offset ?? 0);
        const limit = Math.min(Number(p.limit ?? opts.rowsPerPage), opts.rowsPerPage);
        listCalls.push({ offset, limit });
        const count = Math.max(0, Math.min(limit, opts.total - offset));
        const items = Array.from({ length: count }, (_, i) => ({
          id: `m${offset + i}`,
          session_id: p.session_id,
          role: "user",
          content,
          timestamp: offset + i,
          hidden: 0,
        }));
        const has_more = opts.alwaysMore === true || offset + items.length < opts.total;
        return { ok: true, result: { items, has_more } } as never;
      }
      if (command === "settings.get_all") return { ok: true, result: {} } as never;
      if (command === "config_warmup") return { ok: true, result: {} } as never;
      return { ok: true, result: {} } as never;
    },
    invokeBatch: async () => ({ ok: true, result: { count: 0, results: [] } }) as never,
    health: async () => ({ ok: true, result: { ready: true, engine: "rust" } }) as never,
    integrityCheck: async () => ({ ok: true, result: { ok: true } }) as never,
    checkpoint: async () => ({ ok: true, result: { ok: true } }) as never,
    capabilities: async () => ({ commands: [] }) as never,
  };
}

afterEach(() => {
  setStoragePort(null);
});

describe("RustMessageMirror 单会话硬上限（2026-12 剩余 P0）", () => {
  it("MC-1: 默认上限是 64MB / 5000 行，且 stats() 可读（上限本身可被契约钉住）", async () => {
    const port = new RustStoragePort(transport({ total: 1, rowsPerPage: 1, charsPerRow: 10 }) as never, () => {});
    const stats = port.messages.stats();
    expect(stats.sessionMaxBytes, "默认单会话字节上限必须是 64MB").toBe(64 * 1024 * 1024);
    expect(stats.sessionMaxRows, "默认单会话行数上限必须是 5000").toBe(5000);
    expect(stats.budgetBytes, "全局预算仍是 192MB（两层各自独立）").toBe(192 * 1024 * 1024);
  });

  it("MC-2/3/5: 字节超限 ⇒ 逐行停在上限内、标记截断、读路径如实报「读不到」", async () => {
    /**
     * 一页一行、每行 400 字符 ⇒ 估算 400×2+128 = 928 字节。
     * 注入 1000 字节上限：第 1 行进（928 ≤ 1000），第 2 行进就 1856 > 1000 ⇒ 停止。
     */
    const t = transport({ total: 100, rowsPerPage: 1, charsPerRow: 400, alwaysMore: true });
    const port = new RustStoragePort(t as never, () => {}, {
      messageMirrorBudgetRows: 100_000, // 全局预算放大：证明是**单会话**上限在起作用
      messageMirrorSessionMaxBytes: 1000,
    });
    setStoragePort(port);
    await port.start();

    port.messages.ensureLoaded("huge");
    await settle();

    const stats = port.messages.stats();
    expect(port.messages.isLoaded("huge"), "加载过程走完了（不是失败），只是被上限截断").toBe(true);
    expect(stats.rows, "第 2 行会超过 1000 字节上限 ⇒ 只许驻留第 1 行").toBe(1);
    expect(stats.bytes, "驻留字节必须落在单会话上限之内").toBeLessThanOrEqual(1000);
    expect(port.messages.isTruncated("huge"), "截断必须按会话可见").toBe(true);
    expect(stats.truncatedSessions, "stats 里要能说出是哪个会话").toEqual(["huge"]);
    expect(
      isMessagesReadUnavailable("huge"),
      "被截断的会话必须如实报「读不到」—— 不许把不完整集合当成完整历史",
    ).toBe(true);
    /**
     * 先停再请求：第 2 行被拒后，不许再发第 3 次 `messages.list`
     * （修前是"先拉满 60 轮再截"，第 3 次以及之后都不该发生）。
     */
    expect(t.listCalls.length, `到上限后不该继续请求下一页（实际 ${t.listCalls.length} 次）`).toBeLessThanOrEqual(2);
  });

  it("MC-4: 行数超限 ⇒ 只驻留上限行数并标记截断（小消息也受硬上限约束）", async () => {
    const port = new RustStoragePort(
      transport({ total: 10, rowsPerPage: 10, charsPerRow: 4 }) as never,
      () => {},
      { messageMirrorBudgetRows: 100_000, messageMirrorSessionMaxRows: 3 },
    );
    setStoragePort(port);
    await port.start();

    port.messages.ensureLoaded("many");
    await settle();

    expect(port.messages.list("many"), "最多只驻留 3 行").toHaveLength(3);
    expect(port.messages.stats().rows).toBe(3);
    expect(port.messages.isTruncated("many")).toBe(true);
    expect(port.messages.stats().truncatedSessions).toEqual(["many"]);
  });

  it("MC-6 反向对照: 未达上限的会话完整加载、不误标截断", async () => {
    /** 5 行 × 10 字符 ≪ 上限 ⇒ 必须完整、不截断（防止实现提前一刀切） */
    const port = new RustStoragePort(
      transport({ total: 5, rowsPerPage: 10, charsPerRow: 10 }) as never,
      () => {},
      { messageMirrorBudgetRows: 100_000 },
    );
    setStoragePort(port);
    await port.start();

    port.messages.ensureLoaded("small");
    await settle();

    expect(port.messages.list("small")).toHaveLength(5);
    expect(port.messages.isTruncated("small"), "没超上限就不许标截断").toBe(false);
    expect(isMessagesReadUnavailable("small"), "完整的会话读得到").toBe(false);
  });
});
