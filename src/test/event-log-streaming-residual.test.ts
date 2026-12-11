/**
 * 事件日志读路径收口（2026-12 E3）—— 所有生产消费者必须走 `events.page` / `events.latest`，
 * 不许 `getEventLog().readAll(sessionId)`。
 *
 * 判据（每个改动的消费方一份）：
 * 1. 20,000 条事件的夹具（`events.page` 严格 ≤500 ⇒ ≥40 页）；
 * 2. `EventLog.prototype.readAll` 被替换成**抛错** —— 任何消费者走了整会话读就当场红；
 * 3. 每个 `events.page` 请求的 `limit ≤ 500`，且确实分页（页数 > 1）；
 * 4. 结果与旧实现（测试夹具里直接按数组算）一致。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import { EventLog, getEventLog } from "../core/storage/event-log";
import { forEachEventPage } from "../core/storage/event-page-reader";
import { getEventProjection } from "../core/storage/event-projection";
import { generatePostmortem } from "../core/llm/postmortem";
import { repairCrashedSession } from "../core/llm/compaction-control";
import { listSessionFeedback } from "../core/llm/feedback";
import { createSessionEventSearchTool } from "../core/llm/tools/session-search";
import { uiTrajectoryProvider } from "../core/provider/ui-trajectory-provider";
import {
  createMessage,
  updateMessage,
  __flushDeferredEventWritesForTests,
} from "../core/storage/message";

const SID = "sess-20k";
const N = 20_000;

interface SeededEvent {
  seq: number;
  session_id: string;
  event_type: string;
  payload: string;
  timestamp: number;
}

/** 20k 事件：user/assistant 交替；最后一条 user 带 needle；末尾一条反馈 + 一条轨迹 */
function seedEvents(): SeededEvent[] {
  const rows: SeededEvent[] = [];
  for (let i = 0; i < N; i++) {
    const seq = i + 1;
    const textEvent = i % 2 === 0;
    const content = seq === N - 3 ? "needle-在最后" : `正文 ${seq}`;
    rows.push({
      seq,
      session_id: SID,
      event_type: textEvent ? "user_message" : "assistant_text",
      payload: JSON.stringify({
        messageId: `m-${seq}`,
        content,
      }),
      timestamp: 1_000 + seq,
    });
  }
  // 末尾追加反馈 + 轨迹（不改变总数：替换最后两条）
  rows[N - 2] = {
    seq: N - 1,
    session_id: SID,
    event_type: "session_meta",
    payload: JSON.stringify({ action: "feedback_record", text: "一条反馈" }),
    timestamp: 1_000 + N - 1,
  };
  rows[N - 1] = {
    seq: N,
    session_id: SID,
    event_type: "trajectory_step",
    payload: JSON.stringify({ step: { type: "turn_end", timestamp: 2_000 } }),
    timestamp: 1_000 + N,
  };
  return rows;
}

interface Harness {
  pages: Array<{ limit: number; after_seq?: number }>;
  port: ReturnType<typeof createFakeStoragePort>;
}

let harness: Harness;
let readAllSpy: ReturnType<typeof vi.spyOn>;

function install(events: SeededEvent[]): Harness {
  const port = createFakeStoragePort({
    seed: {
      sessions: [
        { id: SID, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 },
      ],
      session_events: events,
    },
  });
  setStoragePort(port);
  const pages: Harness["pages"] = [];
  const data = port.data as unknown as {
    command: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
  };
  const original = data.command.bind(data);
  data.command = async <T,>(cmd: string, params?: Record<string, unknown>): Promise<T> => {
    if (cmd === "events.page") {
      pages.push({ limit: Number(params?.limit), after_seq: params?.after_seq as number | undefined });
    }
    return original<T>(cmd, params);
  };
  return { pages, port };
}

beforeEach(() => {
  readAllSpy = vi.spyOn(EventLog.prototype, "readAll").mockImplementation(() => {
    throw new Error("readAll 是整会话读，生产消费方不许使用");
  });
});

afterEach(() => {
  readAllSpy.mockRestore();
  setStoragePort(null);
});

function expectPaged(h: Harness): void {
  expect(h.pages.length, "必须真的分页（20k / 500 ≥ 40 页）").toBeGreaterThanOrEqual(40);
  for (const p of h.pages) {
    expect(Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= 500, `页大小必须 ≤500（收到 ${p.limit}）`).toBe(
      true,
    );
  }
}

describe("事件读收口：共享分页器", () => {
  it("S-PAGE: forEachEventPage 逐页 20k，页 ≤500，count/total/lastSeq 正确", async () => {
    harness = install(seedEvents());
    let seen = 0;
    const result = await forEachEventPage(SID, (items) => {
      expect(items.length).toBeLessThanOrEqual(500);
      seen += items.length;
    });
    expect(result.count).toBe(N);
    expect(result.total).toBe(N);
    expect(result.lastSeq).toBe(N);
    expect(seen).toBe(N);
    expectPaged(harness);
  });
});

describe("事件读收口：消费方", () => {
  it("S-PROJ: projectSurface / projectAll / validateReplay 流式，不 readAll", async () => {
    harness = install(seedEvents());
    const projection = getEventProjection();
    const surface = await projection.projectSurface(SID);
    expect(surface.totalEvents).toBe(N);
    expect(surface.lastSeq).toBe(N);
    expect(surface.messages.length).toBeGreaterThan(0);
    expect((await projection.projectAll(SID)).length).toBe(surface.messages.length);
    expect(await projection.validateReplay(SID)).toEqual([]);
    expectPaged(harness);
  });

  it("S-POSTMORTEM: 总数/最后 20 条/工具统计流式聚合，不 readAll", async () => {
    harness = install(seedEvents());
    const report = await generatePostmortem(SID, "测试错误");
    expect(report.eventSummary.totalEvents).toBe(N);
    expect(report.eventSummary.lastEvents).toHaveLength(20);
    expect(report.eventSummary.lastEvents[19].seq).toBe(N);
    expect(report.eventsReadable).toBe(true);
    expectPaged(harness);
  });

  it("S-SEARCH: session_event_search 流式命中，且命中数与旧口径一致", async () => {
    harness = install(seedEvents());
    const tool = createSessionEventSearchTool();
    const out = await tool.execute({ session_id: SID, query: "needle" }, {} as never);
    expect(out.output).toContain("Found 1 event(s)");
    expect(out.output).toContain("needle-在最后");
    expectPaged(harness);
  });

  it("S-FEEDBACK: listSessionFeedback 流式过滤（20k 里 1 条）", async () => {
    harness = install(seedEvents());
    const list = await listSessionFeedback(SID);
    expect(list).toHaveLength(1);
    expect(list[0].text).toBe("一条反馈");
    expectPaged(harness);
  });

  it("S-CRASH: repairCrashedSession 流式收集（无缺口 ⇒ 0 修复）", async () => {
    harness = install(seedEvents());
    const result = await repairCrashedSession(SID);
    expect(result.repairedCount).toBe(0);
    expectPaged(harness);
  });

  it("S-TRAJECTORY: 同步 API + 后台分页回放（不 readAll）", async () => {
    harness = install(seedEvents());
    let trajectory: any = null;
    const ctx = {
      provide: (_name: string, impl: unknown) => {
        trajectory = impl;
        return () => {};
      },
      get: () => ({ register: () => () => {}, inject: () => () => {} }),
    };
    (uiTrajectoryProvider as unknown as (c: unknown) => unknown)(ctx);
    const first = trajectory.getSessionTrajectory(SID);
    expect(Array.isArray(first)).toBe(true);
    await trajectory.loadSessionTrajectory(SID);
    const steps = trajectory.getSessionTrajectory(SID);
    expect(steps).toHaveLength(1);
    expect(steps[0].type).toBe("turn_end");
    expectPaged(harness);
  });

  it("S-MSG: message.ts 的文本事件/引用回查走后台分页（不 readAll）", async () => {
    harness = install(seedEvents());
    createMessage(
      { id: "u-20k-new", role: "user", content: "新消息", timestamp: 9_000_000, status: "done" },
      SID,
    );
    // GAP2：空正文 + 有 reasoning 的助手行定稿 → 引用回查后补一条空 assistant_text
    createMessage(
      { id: "a-20k-gap", role: "assistant", content: "", reasoning: "想了想", timestamp: 9_000_001, status: "done" },
      SID,
    );
    updateMessage("a-20k-gap", { status: "done" });
    await __flushDeferredEventWritesForTests(SID);

    let newUser = 0;
    let gapAssistant = 0;
    await forEachEventPage(SID, (items) => {
      for (const e of items) {
        const p = e.payload as { messageId?: string };
        if (e.type === "user_message" && p?.messageId === "u-20k-new") newUser += 1;
        if (e.type === "assistant_text" && p?.messageId === "a-20k-gap") gapAssistant += 1;
      }
    });
    expect(newUser).toBe(1);
    // 既有语义：空正文的 `assistant_text` 不会真的落库（appendMessageTextEvent 的空正文守卫），
    // 这里只钉"引用回查本身走了分页"——GAP2 判定读到了整份事件的 messageId 集合。
    expect(gapAssistant).toBe(0);
    expectPaged(harness);
  });

  it("S-FORK: EventLog.forkSession 逐页复制 20k（不 readAll）", { timeout: 60_000 }, async () => {
    harness = install(seedEvents());
    // 目标会话先"加载完"（fork 只在两端镜像都就绪时走端口路径）
    harness.port.events.ensureLoaded("sess-20k-dst");
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    const log = getEventLog();
    const copied = await log.forkSession(SID, "sess-20k-dst");
    expect(copied).toBe(N);
    expect(log.count("sess-20k-dst")).toBe(N);
    expectPaged(harness);
  });

  it("S-COMPACT: compactWithSnapshot 流式投影前缀 + 镜像保留集合（不 readAll）", async () => {
    harness = install(seedEvents());
    const log = getEventLog();
    let prefixCount = 0;
    const result = await log.compactWithSnapshot(
      SID,
      async (events) => {
        for await (const _e of events) prefixCount += 1;
        return { messages: [] };
      },
      { keepEvents: 10 },
    );
    // total=20000，保留 10 条尾部 + 1 条 session_meta ⇒ 快照替换 11 条，删 19989
    expect(prefixCount).toBe(N - 10);
    expect(result.snapshotSeq).toBe(N - 10);
    expect(result.removedEvents).toBe(N - 11);
    expectPaged(harness);
  });
});
