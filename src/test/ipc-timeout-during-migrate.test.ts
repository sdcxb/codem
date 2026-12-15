/**
 * IPC 超时顺延（2026-12-14 真机）：`content.migrate` 在途时，排队的命令**不许误报挂死**
 *
 * ## 守的缺陷
 *
 * 5M 消息冷库升级时 `content.migrate` 在宿主侧持有引擎锁约 7 分钟；其它存储命令排在锁后面，
 * 迁移结束后**照常执行并落库**。但渲染侧 60 秒 IPC 超时（`IPC_TIMEOUT_MS`）把它们判成
 * 「超过 60 秒没有返回（IPC 疑似挂死）」⇒ 真机 `storage-errors.jsonl` 记下
 * `crud.list 超过 60 秒没有返回`，界面弹「操作没有生效」横幅 —— **误报**。
 *
 * 不能改成「迁移期间立刻失败」：排队的有写命令（`events.append` / `settings.set`），
 * 立刻失败才是真丢数据。正确语义：迁移在途时顺延超时；迁移结束后恢复挂死保护。
 *
 * | 判据 | 情形 | 期望 |
 * | --- | --- | --- |
 * | ITM-1 | 迁移在途，另一条命令 90 秒才返回 | 拿到正常结果，不以超时失败 |
 * | ITM-2 | 迁移已结束，命令永不返回 | 约 60 秒后仍报「超过 60 秒没有返回」 |
 * | ITM-3 | 迁移在途时开始挂、迁移结束后仍不返回 | 最终仍超时（不许永久顺延） |
 * | ITM-4 | `content.migrate` 失败 | 在途计数归零，后续命令恢复 60 秒超时 |
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RustStoragePort, type StorageTransport } from "../core/storage/rust-port";

type Deferred = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

/** 假传输层：每条命令挂一个可由测试手动 settle 的 promise */
function makeTransport() {
  const pending = new Map<string, Deferred[]>();
  const transport = {
    invokeCommand: (command: string) =>
      new Promise((resolve, reject) => {
        const list = pending.get(command) ?? [];
        list.push({ resolve, reject });
        pending.set(command, list);
      }),
    invokeBatch: async () => ({ ok: true, result: { results: [] } }),
    health: async () => ({ ok: true, result: { ready: true } }),
    integrityCheck: async () => ({ ok: true, result: { ok: true } }),
    checkpoint: async () => ({ ok: true, result: { ok: true } }),
    capabilities: async () => ({ ok: true, result: { commands: [] } }),
  } as unknown as StorageTransport;
  const take = (command: string): Deferred => {
    const d = pending.get(command)?.shift();
    if (!d) throw new Error(`没有挂起的 ${command}`);
    return d;
  };
  return { transport, take };
}

/** 把 promise 变成不会产生未处理拒绝的结果对象 */
function settle<T>(p: Promise<T>) {
  return p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e: e as { code?: string; message?: string } }),
  );
}

/** 记录 promise 是否已 settle（判断「到点前还在等」） */
function track<T>(p: Promise<T>) {
  const f = { done: false };
  return { p: p.finally(() => { f.done = true; }), f };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const OK_LIST = { ok: true, result: { items: [{ id: "r1" }], has_more: false } };
const OK_MIGRATE = { ok: true, result: { migrated: true } };

describe("ITM：content.migrate 在途时其它命令的 60 秒超时顺延", () => {
  it("ITM-1: 迁移在途，另一条命令 90 秒后才返回 ⇒ 拿到正常结果", async () => {
    const { transport, take } = makeTransport();
    const port = new RustStoragePort(transport, () => {});

    const migrate = settle(port.data.command("content.migrate", {}, { timeoutMs: 20 * 60_000 }));
    const list = settle(port.data.query("crud.list", { table: "recovery_data" }));

    await vi.advanceTimersByTimeAsync(90_000);
    // 迁移结束、排队命令随后返回（真机：锁释放后照常执行）
    take("content.migrate").resolve(OK_MIGRATE);
    take("crud.list").resolve(OK_LIST);
    await vi.advanceTimersByTimeAsync(0);

    const r = await list;
    expect(r.ok, `排队等迁移不是挂死：${r.ok ? "" : r.e.message}`).toBe(true);
    expect((await migrate).ok).toBe(true);
    expect(
      vi.mocked(console.info).mock.calls.some((c) => String(c[0]).includes("crud.list 等待内容库迁移完成")),
      "顺延时要留一行 info 日志，方便真机定位",
    ).toBe(true);
  });

  it("ITM-2: 迁移已结束后，永不返回的命令约 60 秒后仍报挂死", async () => {
    const { transport, take } = makeTransport();
    const port = new RustStoragePort(transport, () => {});

    const migrate = settle(port.data.command("content.migrate", {}, { timeoutMs: 20 * 60_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    take("content.migrate").resolve(OK_MIGRATE);
    expect((await migrate).ok).toBe(true);

    const list = settle(port.data.query("crud.list", { table: "messages" }));
    await vi.advanceTimersByTimeAsync(61_000);
    const r = await list;
    expect(r.ok, "迁移结束后挂死保护必须恢复").toBe(false);
    expect(r.ok ? "" : r.e.message).toContain("超过 60 秒没有返回");
  });

  it("ITM-3: 迁移在途时开始挂、迁移结束后仍不返回 ⇒ 最终仍超时", async () => {
    const { transport, take } = makeTransport();
    const port = new RustStoragePort(transport, () => {});

    const migrate = settle(port.data.command("content.migrate", {}, { timeoutMs: 20 * 60_000 }));
    const { p, f } = track(settle(port.data.query("crud.list", { table: "messages" })));

    await vi.advanceTimersByTimeAsync(70_000);
    expect(f.done, "迁移在途：还在等，不许报超时").toBe(false);
    take("content.migrate").resolve(OK_MIGRATE);
    expect((await migrate).ok).toBe(true);

    // 迁移结束后最多再等一个完整周期（顺延定时器 120s 到点）
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.done, "迁移结束后一个周期内必须报错，不许因为顺延过就永久不超时").toBe(true);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.e.message).toContain("超过 60 秒没有返回");
  });

  it("ITM-4: content.migrate 失败后在途计数归零，后续命令恢复 60 秒超时", async () => {
    const { transport, take } = makeTransport();
    const port = new RustStoragePort(transport, () => {});

    const migrate = settle(port.data.command("content.migrate", {}, { timeoutMs: 20 * 60_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    take("content.migrate").reject(new Error("迁移炸了"));
    expect((await migrate).ok).toBe(false);

    const list = settle(port.data.query("crud.list", { table: "messages" }));
    await vi.advanceTimersByTimeAsync(61_000);
    const r = await list;
    expect(r.ok, "迁移失败后计数必须减回 ⇒ 后续命令照常 60 秒超时").toBe(false);
    expect(r.ok ? "" : r.e.message).toContain("超过 60 秒没有返回");
  });

  it("ITM-5: content.migrate 自身的超时保持原语义（不被顺延）", async () => {
    const { transport } = makeTransport();
    const port = new RustStoragePort(transport, () => {});

    const migrate = settle(port.data.command("content.migrate", {}, { timeoutMs: 20 * 60_000 }));
    await vi.advanceTimersByTimeAsync(20 * 60_000 + 1_000);
    const r = await migrate;
    expect(r.ok, "迁移自己的 20 分钟上界不许被顺延").toBe(false);
    expect(r.ok ? "" : r.e.message).toContain("content.migrate 超过 1200 秒没有返回");
  });
});
