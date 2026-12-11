/**
 * 2026-12 终局：事件读的**有界形态**（`events.page` / `events.latest`）。
 *
 * ## 被解决的残余
 *
 * `EventLog.readAll(sid)` 把**整个会话的事件**读进渲染进程再交给消费方自己扫。
 * 两个生产消费方每轮/每次维护都这么做：
 * - `time-context`（**每轮提示词**）只为一个"上一条消息的时间戳"读整份事件语料；
 * - `runtime-invariants`（每轮 loop 后的自检 + 维护审计）只为了比对 id / toolCallId。
 * 事件 payload 里装着工具输出（真机单条可达数百 KB），大会话上这是无界读。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | ELP-1 | 2 万条事件：`readPage` 每页 ≤500、40 页翻完、不重不漏，且 **0 次 readAll** |
 * | ELP-2 | `limit` 严格 1..=500（0/501/缺省/负游标都报 `contract` 错，不静默夹取） |
 * | ELP-3 | `latestTimestamp` 走 SQL 聚合：max 不是"最后一行"、类型过滤真的生效、空会话 null，**0 次 readAll** |
 * | ELP-4 | `countAsync` 回引擎真实行数（不依赖镜像是否加载） |
 * | ELP-5 | `runtime-invariants` 在 2 万条上逐页比对，**0 次 readAll**，页大小有界 |
 * | ELP-6 | 工具配对不变量仍是 async 的、且**逐页**读（单条未配对 tool_call 必须报出来） |
 * | ELP-7 | `time-context` 只用 `latestTimestamp`（事件优先级不变，**0 次 readAll**，不回退消息页） |
 *
 * 变异：把任一实现改回 `readAll` ⇒ `readAllCalls` spy 非空 ⇒ 红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import {
  EVENTS_PAGE_MAX_LIMIT,
  EventReadError,
  getEventLog,
} from "../core/storage/event-log";
import { checkVisibleRecordedInvariant, runAllInvariants } from "../core/llm/runtime-invariants";
import { buildTimeContext, clearTimeContext } from "../core/llm/time-context";

const SESSION = "sess-event-paged-20k";
const TOTAL = 20_000;
const NOW = 1_800_000_000_000;

/** 2 万条事件：seq 与 timestamp 都递增，每 3 条一条 assistant_text */
function makeEvents(sessionId: string, total = TOTAL): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < total; i += 1) {
    rows.push({
      seq: i + 1,
      session_id: sessionId,
      event_type: i % 3 === 0 ? "assistant_text" : "user_message",
      payload: JSON.stringify({ messageId: `m${i}`, content: `第 ${i} 条` }),
      timestamp: 1_000 + i,
    });
  }
  return rows;
}

function sessionRow(id: string) {
  return {
    id,
    project_id: "",
    title: id,
    model: null,
    created_at: 0,
    last_message_at: TOTAL,
    message_count: 0,
    pinned: 0,
  };
}

let port: FakeStoragePort;
/** 整会话读的调用记录（**必须为空**：这一组路径不许 materialize 事件） */
const readAllCalls: string[] = [];
/** 每次 `events.page` 的 limit（必须 ≤ 500） */
const pageLimits: number[] = [];
/** 观测到的引擎命令（证明走的是引擎分页而不是别的路） */
const commands: string[] = [];

beforeEach(() => {
  readAllCalls.length = 0;
  pageLimits.length = 0;
  commands.length = 0;
  port = createFakeStoragePort({
    seed: {
      sessions: [sessionRow(SESSION), sessionRow("sess-latest"), sessionRow("sess-empty")],
      session_events: makeEvents(SESSION),
    },
  });
  setStoragePort(port);

  // 整会话读 = 红：任何实现回退都会被本判据当场抓住
  vi.spyOn(port.events, "readAll").mockImplementation(((sid: string) => {
    readAllCalls.push(sid);
    throw new Error("ELP 判据禁止整会话读 events.readAll");
  }) as never);

  // 记录分页大小与命令名（真实现照常执行）
  const original = port.data.command!.bind(port.data);
  vi.spyOn(port.data, "command").mockImplementation((async (
    cmd: string,
    params?: Record<string, unknown>,
  ) => {
    commands.push(cmd);
    if (cmd === "events.page") pageLimits.push(Number(params?.limit ?? 0));
    return original(cmd, params);
  }) as never);
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ELP：事件读的有界形态（2 万条事件）", () => {
  it("ELP-1: readPage 40 页翻完 2 万条，不重不漏，0 次 readAll", async () => {
    const log = getEventLog();
    const seen: number[] = [];
    let afterSeq: number | undefined;
    let rounds = 0;

    for (;;) {
      rounds += 1;
      expect(rounds, "翻页没有收敛（疑似游标不推进）").toBeLessThanOrEqual(100);
      const page = await log.readPage(SESSION, {
        limit: EVENTS_PAGE_MAX_LIMIT,
        ...(afterSeq === undefined ? {} : { afterSeq }),
      });
      expect(page.total, "total 是整会话行数，不随翻页变化").toBe(TOTAL);
      expect(page.items.length, "单页绝不允许超过 500 行").toBeLessThanOrEqual(
        EVENTS_PAGE_MAX_LIMIT,
      );
      for (const evt of page.items) seen.push(evt.seq);
      if (!page.hasMore) break;
      expect(page.nextAfterSeq, "hasMore=true 时必须给下一页游标").not.toBeNull();
      afterSeq = page.nextAfterSeq!;
    }

    expect(rounds, "2 万条 / 每页 500 = 40 页").toBe(40);
    expect(seen.length, "必须覆盖全部事件").toBe(TOTAL);
    const unique = [...new Set(seen)];
    expect(unique.length, "翻页不得重复").toBe(TOTAL);
    expect(
      seen.every((seq, i) => i === 0 || seq > seen[i - 1]),
      "跨页必须严格按 seq 升序（keyset 语义）",
    ).toBe(true);
    expect(readAllCalls, "分页读不许回退整会话读").toEqual([]);
    expect(Math.max(...pageLimits), "每页 ≤ 500").toBeLessThanOrEqual(
      EVENTS_PAGE_MAX_LIMIT,
    );
  }, 60_000);

  it("ELP-2: limit 严格 1..=500，越界必须是 contract 错（不静默夹取）", async () => {
    const log = getEventLog();
    const badLimits = [0, 501, -1, 1.5, Number.NaN, undefined];
    for (const limit of badLimits) {
      await expect(
        log.readPage(SESSION, { limit: limit as number }),
        `limit=${String(limit)} 必须报错`,
      ).rejects.toMatchObject({ code: "contract" });
    }
    await expect(log.readPage(SESSION, { limit: 10, afterSeq: -1 })).rejects.toMatchObject({
      code: "contract",
    });
    await expect(log.readPage("", { limit: 10 })).rejects.toMatchObject({ code: "contract" });

    // 合法上限 500 必须被接受
    const max = await log.readPage(SESSION, { limit: 500 });
    expect(max.items.length).toBe(500);
    expect(EventReadError.is(new EventReadError("contract", "x"))).toBe(true);
  });

  it("ELP-3: latestTimestamp 是 SQL 聚合（max 不是最后一行，类型过滤生效），0 次 readAll", async () => {
    const S = "sess-latest";
    port.data.execute("crud.upsert", {
      table: "session_events",
      rows: [
        { seq: 1, session_id: S, event_type: "user_message", payload: JSON.stringify({ messageId: "u1" }), timestamp: 100 },
        { seq: 2, session_id: S, event_type: "assistant_text", payload: JSON.stringify({ messageId: "a1" }), timestamp: 900 },
        { seq: 3, session_id: S, event_type: "tool_result", payload: JSON.stringify({ messageId: "a1" }), timestamp: 5_000 },
        // time-context 不关心的类型，但时间更晚：证明过滤真的进 SQL
        { seq: 4, session_id: S, event_type: "tool_call", payload: JSON.stringify({ toolCallId: "tc" }), timestamp: 9_000 },
        // 时间戳与 seq 顺序不一致：max 不是"最后一行"
        { seq: 5, session_id: S, event_type: "user_message", payload: JSON.stringify({ messageId: "u2" }), timestamp: 200 },
      ],
      mode: "replace",
    });

    const log = getEventLog();
    expect(await log.latestTimestamp(S, ["user_message", "assistant_text", "tool_result"])).toBe(5_000);
    expect(await log.latestTimestamp(S), "省略类型 = 全类型 MAX").toBe(9_000);
    expect(await log.latestTimestamp(S, ["user_message"]), "过滤必须生效").toBe(200);
    expect(await log.latestTimestamp("sess-empty"), "空会话必须是 null（0 不是'没有'）").toBeNull();
    expect(
      commands.filter((c) => c === "events.latest").length,
      "必须真的走 events.latest 聚合命令",
    ).toBeGreaterThanOrEqual(4);
    expect(readAllCalls, "latestTimestamp 不许回退整会话读").toEqual([]);
  });

  it("ELP-4: countAsync 回引擎真实行数（不依赖镜像是否加载）", async () => {
    const log = getEventLog();
    expect(await log.countAsync(SESSION)).toBe(TOTAL);
    expect(await log.countAsync("sess-empty")).toBe(0);
    expect(readAllCalls, "计数不许回退整会话读").toEqual([]);
  });

  it("ELP-5: runtime-invariants 在 2 万事件上逐页比对（0 次 readAll，页大小有界）", async () => {
    const res = await checkVisibleRecordedInvariant(SESSION);
    expect(readAllCalls, "不变量检查不许整会话读事件").toEqual([]);
    expect(
      res.violations.length,
      "没有任何消息行 ⇒ 每条事件引用的 messageId 都应报成 RECORDED_BUT_NOT_VISIBLE",
    ).toBe(TOTAL);
    expect(pageLimits.length, "2 万条必须真的翻多页").toBeGreaterThanOrEqual(40);
    expect(Math.max(...pageLimits), "每页 ≤ 500").toBeLessThanOrEqual(EVENTS_PAGE_MAX_LIMIT);
  }, 60_000);

  it("ELP-6: 工具配对不变量仍逐页读，且未配对的 tool_call 必须报出来", async () => {
    const S = "sess-pairing";
    port.data.execute("crud.upsert", {
      table: "session_events",
      rows: [
        { seq: 101, session_id: S, event_type: "tool_call", payload: JSON.stringify({ messageId: "m1", toolCallId: "tc-unpaired" }), timestamp: 1 },
        { seq: 102, session_id: S, event_type: "tool_call", payload: JSON.stringify({ messageId: "m2", toolCallId: "tc-paired" }), timestamp: 2 },
        { seq: 103, session_id: S, event_type: "tool_result", payload: JSON.stringify({ messageId: "m2", toolCallId: "tc-paired" }), timestamp: 3 },
      ],
      mode: "replace",
    });

    const res = await runAllInvariants(S);
    const unpaired = res.violations.filter((v) => v.type === "UNPAIRED_TOOL_CALL");
    expect(unpaired.map((v) => v.message)).toEqual([
      expect.stringContaining("tc-unpaired"),
    ]);
    expect(readAllCalls, "配对检查不许整会话读事件").toEqual([]);
  });

  it("ELP-7: time-context 只用 latestTimestamp（事件优先、0 次 readAll、不回退消息页）", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    clearTimeContext(SESSION);
    const before = pageLimits.length;
    const text = await buildTimeContext(SESSION, 1, 1, { timeZone: "UTC" });
    // 2 万条事件的时间戳 1000..20999，最新 = 20999 ⇒ 距 NOW 很久（只断言不是 unavailable）
    expect(text).toContain("Elapsed since the preceding model-visible message:");
    expect(text).not.toContain("unavailable");
    expect(readAllCalls, "时间上下文不许整会话读事件").toEqual([]);
    expect(commands).toContain("events.latest");
    expect(
      pageLimits.length - before,
      "事件侧拿到时间戳后不该再回退去翻消息页",
    ).toBe(0);
  });
});
