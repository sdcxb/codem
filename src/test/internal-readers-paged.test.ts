/**
 * 2026-12 超大会话架构 P3：**内部读者**（不变量 / 时间上下文 / 线程历史 / 换段 / 记忆提取源）
 * 在 2 万条会话上只走 keyset 分页，**零次整会话读**。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | IR-1 | 2 万条会话：`memory-extraction-source` 返回 `windowed=true`、`total=20000`、`scanned ≤ 5000`，且 **0 次** `listMessages` / `listTimelineMessages` |
 * | IR-2 | `thread-history` 的检索 / 回读 / 分段 / 诊断 / 锚点只走分页，命中与段号正确，**0 次**整会话读 |
 * | IR-3 | `performSegmentSwitch` 在 2 万条会话上算出 cutoff（keep=20），**0 次**整会话读 |
 * | IR-4 | `runtime-invariants` 逐页比对（20k 条 id），**0 次**整会话读 |
 * | IR-5 | `time-context` 回退只读最新一页（200 条），**0 次**整会话读 |
 *
 * ## 变异
 *
 * 把任一实现改回 `listMessages/listTimelineMessages` ⇒ 本文件 spy 直接抛错 ⇒ 红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import * as MessageStorage from "../core/storage/message";
import { extractionMessages } from "../core/storage/memory-extraction-source";
import {
  currentSegmentInfo,
  readHistoryFor,
  readSegmentFor,
  searchHistoryFor,
  segmentDiagnostics,
  segmentDividerAnchors,
  segmentsFor,
} from "../core/storage/thread-history";
import { performSegmentSwitch } from "../core/storage/context-switch";
import { buildTimeContext, clearTimeContext } from "../core/llm/time-context";
import { checkVisibleRecordedInvariant } from "../core/llm/runtime-invariants";

const SESSION = "sess-internal-readers-20k";
const TOTAL = 20_000;

const fullReads: string[] = [];
const pageLimits: number[] = [];

/** 2 万条：每 5000 条一个 switch marker（4 段），其余 user/assistant 交替 */
function makeRows(sessionId: string): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < TOTAL; i += 1) {
    const isMarker = i > 0 && i % 5_000 === 0;
    rows.push({
      id: isMarker ? `compact-${i}` : `m${i}`,
      session_id: sessionId,
      role: isMarker ? "user" : i % 2 === 0 ? "user" : "assistant",
      content: isMarker
        ? `[段切换 handoff] segment ${i / 5_000 + 1}`
        : i === 12_345
          ? "IR_NEEDLE 这条中间的消息必须能被检索/回读"
          : `第 ${i} 条普通内容`,
      timestamp: 1_000 + i,
      status: "done",
      hidden: 0,
      trimmed: 0,
      model: null,
      reasoning: null,
      ...(isMarker
        ? {
            metadata: JSON.stringify({
              contextEpoch: {
                epochId: `compact-${i}`,
                kind: "switch",
                segmentSeq: i / 5_000 + 1,
                cutoffMessageId: `m${i}`,
                createdAt: 1_000 + i,
                removedCount: i,
                keptCount: TOTAL - i,
                seq: i / 5_000 + 1,
                trigger: "switch",
              },
            }),
          }
        : {}),
    });
  }
  return rows;
}

let port: FakeStoragePort;

beforeEach(() => {
  fullReads.length = 0;
  pageLimits.length = 0;
  const rows = makeRows(SESSION);
  port = createFakeStoragePort({
    seed: {
      sessions: [
        { id: SESSION, project_id: "", title: "IR", model: null, created_at: 0, last_message_at: TOTAL, message_count: TOTAL, pinned: 0 },
      ],
      messages: rows,
    },
  });
  setStoragePort(port);
  /*
   * **整会话读 = 红**：spy 直接抛错，证明任何实现回退都会被本判据当场抓住。
   * 只拦这两个同步出口；分页读照常走假端口（与真引擎同契约）。
   */
  vi.spyOn(MessageStorage, "listMessages").mockImplementation(((sid: string) => {
    fullReads.push(`listMessages:${sid}`);
    throw new Error("IR 判据禁止整会话读 listMessages");
  }) as never);
  vi.spyOn(MessageStorage, "listTimelineMessages").mockImplementation(((sid: string) => {
    fullReads.push(`listTimelineMessages:${sid}`);
    throw new Error("IR 判据禁止整会话读 listTimelineMessages");
  }) as never);
  const page = MessageStorage.listMessagesPage;
  const timeline = MessageStorage.listTimelinePage;
  vi.spyOn(MessageStorage, "listMessagesPage").mockImplementation(async (sid, opts = {}) => {
    pageLimits.push(Number(opts.limit) || 0);
    return page(sid, opts);
  });
  vi.spyOn(MessageStorage, "listTimelinePage").mockImplementation(async (sid, opts = {}) => {
    pageLimits.push(Number(opts.limit) || 0);
    return timeline(sid, opts);
  });
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("IR：内部读者在 2 万条会话上零整会话读", () => {
  it("IR-1: memory-extraction-source 有界窗口（windowed + total 如实）", async () => {
    const window = await extractionMessages(SESSION);
    expect(fullReads, "提取源不许整会话读").toEqual([]);
    expect(window.total, "total 必须是引擎给的真实总数").toBe(TOTAL);
    expect(window.windowed, "2 万条超出默认预算 ⇒ 必须标记 windowed").toBe(true);
    expect(window.scanned, "scanned 不能超过消息预算").toBeLessThanOrEqual(5_000);
    expect(window.scanned, "默认预算内应尽量多读（不是退化成 1 页）").toBe(5_000);
    expect(window.messages.length).toBe(window.scanned);
    expect(Math.max(...pageLimits), "每页 ≤ 500").toBeLessThanOrEqual(500);
    expect(pageLimits.length, "必须真的翻多页").toBeGreaterThan(1);
  }, 60_000);

  it("IR-2: thread-history 检索 / 回读 / 分段 / 诊断 / 锚点全走分页", async () => {
    /* 检索：目标在 12345（第 3 段 = marker 10000 之后） */
    const hits = await searchHistoryFor(SESSION, "IR_NEEDLE", 5);
    expect(hits.map((h) => h.id)).toEqual(["m12345"]);
    expect(hits[0].segmentSeq, "命中必须带正确段号（10000 的 switch 之后 = 第 3 段）").toBe(3);

    /* 按 id 回读：窗口必须包含目标与紧邻上下条 */
    const win = await readHistoryFor(SESSION, "m12345", 2, 2);
    expect(win).not.toBeNull();
    expect(win!.index).toBe(12_345);
    expect(win!.segmentSeq).toBe(3);
    expect(win!.messages.map((m) => m.id)).toEqual(["m12343", "m12344", "m12345", "m12346", "m12347"]);

    /* 按段回读：第 3 段从 marker-10000 开始（含 marker），上限有界 */
    const seg = await readSegmentFor(SESSION, 3, 10);
    expect(seg).not.toBeNull();
    expect(seg!.index).toBe(10_000);
    expect(seg!.messages.map((m) => m.id)[0]).toBe("compact-10000");
    expect(seg!.messages.length).toBe(10);
    expect(seg!.truncatedAfter, "段内还有更多 ⇒ 必须如实置位").toBe(true);

    /* 分段 / 诊断 */
    const { segments, messageCount } = await segmentsFor(SESSION);
    expect(messageCount).toBe(TOTAL);
    expect(segments.map((s) => s.segmentSeq)).toEqual([1, 2, 3, 4]);
    expect(segments.map((s) => s.startIndex)).toEqual([0, 5_000, 10_000, 15_000]);
    const diag = await segmentDiagnostics(SESSION);
    expect(diag).toMatchObject({ segments: 4, switches: 3, messages: TOTAL });

    /* 当前段 = 最新 marker（4） */
    expect(await currentSegmentInfo(SESSION)).toMatchObject({ segmentSeq: 4, epochId: "compact-15000" });

    /* 分隔锚点（switch 后第一条仍可见的消息） */
    const anchors = await segmentDividerAnchors(SESSION);
    expect(anchors.length, "3 个 switch ⇒ 3 个锚点").toBe(3);
    expect(fullReads, "线程历史不许整会话读").toEqual([]);
    expect(Math.max(...pageLimits), "每页 ≤ 500").toBeLessThanOrEqual(500);
  }, 60_000);

  it("IR-3: performSegmentSwitch 在 2 万条上算 cutoff（零整会话读）", async () => {
    const result = await performSegmentSwitch(SESSION, { keepCount: 20, now: 9_999, recordEvent: false });
    expect(fullReads, "换段不许整会话读").toEqual([]);
    expect(result.switched).toBe(true);
    expect(result.kept).toBe(20);
    expect(result.removed, "总条数 - keep").toBe(TOTAL - 20);
    expect(result.segmentSeq, "最大段号 + 1").toBe(5);
    expect(Math.max(...pageLimits)).toBeLessThanOrEqual(500);
  }, 60_000);

  it("IR-4: runtime-invariants 逐页比对（零整会话读）", async () => {
    const res = await checkVisibleRecordedInvariant(SESSION, undefined, { events: [] });
    expect(fullReads, "不变量检查不许整会话读").toEqual([]);
    expect(res.violations.length, "所有消息都没有事件 ⇒ 每条都是缺口（证明真的逐页检查了 2 万条）").toBe(TOTAL);
    expect(Math.max(...pageLimits)).toBeLessThanOrEqual(500);
  }, 60_000);

  it("IR-5: time-context 回退只读最新一页（零整会话读）", async () => {
    clearTimeContext(SESSION);
    const before = pageLimits.length;
    const text = await buildTimeContext(SESSION, 1, 1, { timeZone: "UTC" });
    expect(text).toContain("Elapsed since the preceding model-visible message:");
    expect(fullReads, "时间上下文不许整会话读").toEqual([]);
    expect(pageLimits.length - before, "回退最多一页").toBeLessThanOrEqual(1);
    expect(pageLimits.slice(before), "回退页大小有界").toEqual([200]);
  });
});
