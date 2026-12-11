/**
 * 水位/最终请求对齐：请求前记录的快照必须描述**请求实际使用的有界窗口**，
 * 不是整份会话。
 *
 * ## 被守的缺陷（2026-12 热路径剩余全量读）
 *
 * `agentic-loop.executeIteration` 在**每次** LLM 请求前调用
 * `MessageStorage.listVisibleMessages(sessionId)` —— 那是
 * `listMessages(sessionId).filter(!hidden)`：把整份会话物化进内存。
 * 20k 条会话上每个迭代都物化一遍，正好抵消 `buildMessages` 的有界窗口。
 *
 * ## 判据
 *
 * | # | 判据 | 变异（改坏）怎么红 |
 * |---|---|---|
 * | RCW-1 | 2 万条会话跑一个迭代：`listVisibleMessages` / `listMessages` **0 次** | 改回整会话读 ⇒ 红 |
 * | RCW-2 | 快照 `visibleIds` 是有界窗口（远小于 20k，且 < 2000） | 记整会话 ⇒ 红 |
 * | RCW-3 | 快照窗口 = **本次请求里真实出现的存储消息**（id 序列 + 指纹逐个对齐） | 记整会话/记窗口外消息 ⇒ 红 |
 * | RCW-4 | 快照显式标 `scope=window` + `visibleTotal`，不冒充整会话 | 标 session / total 缺失 ⇒ 红 |
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import * as MessageStorage from "../core/storage/message";
import {
  messageSetFingerprint,
  __resetRequestContextForTests,
  readRequestContext,
} from "../core/llm/request-context";

const SESSION = "test-request-window-20k";
const CWD = "C:\\request-window-20k";
/** 判据用 10 万字符预算（生产缺省 4M）：同一条生产路径，只是窗口小一点 */
const BUDGET = 100_000;
const TOTAL_ROWS = 20_000;

/* ------------------------------------------------------------------ */
/* 分页夹具：与 `MessageStorage.listMessagesPage` 同契约               */
/* ------------------------------------------------------------------ */

function pageOf(
  rows: any[],
  opts: { limit: number; beforeTimestamp?: number; beforeId?: string },
) {
  const visible = rows.filter((r) => Number(r.hidden ?? 0) !== 1);
  const candidates =
    opts.beforeTimestamp === undefined
      ? visible
      : visible.filter((r) => {
          const ts = Number(r.timestamp ?? 0);
          const id = String(r.id ?? "");
          return ts < opts.beforeTimestamp! || (ts === opts.beforeTimestamp && id < opts.beforeId!);
        });
  const items = candidates.slice(-Math.max(1, Math.floor(opts.limit)));
  return {
    items,
    hasMore: candidates.length > items.length,
    oldestTimestamp: items.length > 0 ? Number(items[0].timestamp ?? 0) : null,
    total: visible.length,
  };
}

/** 2 万条会话：正文较大，40 万字符预算只能装下尾部一段 */
function makeLargeSession(count: number): any[] {
  const rows: any[] = [];
  for (let i = 0; i < count; i++) {
    const isUser = i % 2 === 0;
    rows.push({
      id: `msg-${String(i).padStart(6, "0")}`,
      role: isUser ? "user" : "assistant",
      content: `${isUser ? "U" : "A"}${i}:` + "x".repeat(1_000),
      timestamp: 1_000 + i,
      status: "done",
    });
  }
  /* 最新回合：run() 的用户消息（窗口必须保留它） */
  rows.push({
    id: "newest-user",
    role: "user",
    content: "最新一条用户消息：请基于最近窗口继续。",
    timestamp: 1_000 + count,
    status: "done",
  });
  return rows;
}

/** 工具结果消息 id 是 `${rawId}-tool-${toolCallId}`（见 messagesToLLMMessages） */
function rawIdOf(id: string): string {
  const sep = id.indexOf("-tool-");
  return sep > 0 ? id.slice(0, sep) : id;
}

class ScriptedProvider {
  id = "window-20k-provider";
  name = "Window 20k Provider";
  isConfigured() {
    return true;
  }
  async listModels() {
    return [];
  }
  async *stream(request: any) {
    sentMessages = request.messages;
    capturedWindow = loopRef?._lastRawMessagesForIteration ?? null;
    yield { type: "text_delta", text: "好" };
    yield { type: "end", finishReason: "stop" };
  }
}

let storedMessages: any[] = [];
let sentMessages: any[] = [];
let capturedWindow: any[] | null = null;
let loopRef: any = null;
let fullSpy: ReturnType<typeof vi.spyOn> | null = null;
let pageSpy: ReturnType<typeof vi.spyOn> | null = null;
let visibleSpy: ReturnType<typeof vi.spyOn> | null = null;
let fullCalls: string[] = [];

describe("水位快照：2 万条会话只记有界请求窗口", () => {
  beforeEach(() => {
    __resetRequestContextForTests();
    storedMessages = makeLargeSession(TOTAL_ROWS);
    sentMessages = [];
    capturedWindow = null;
    fullCalls = [];
    const storage: any = MessageStorage;
    fullSpy = vi.spyOn(storage, "listMessages").mockImplementation((sid: string) => {
      fullCalls.push(sid);
      return storedMessages;
    });
    pageSpy = vi.spyOn(storage, "listMessagesPage").mockImplementation(
      async (_sid: string, opts: any) => pageOf(storedMessages, opts),
    );
    visibleSpy = vi.spyOn(storage, "listVisibleMessages").mockImplementation((_sid: string) =>
      storedMessages.filter((m) => !m.hidden),
    );
  });

  afterEach(() => {
    fullSpy?.mockRestore();
    pageSpy?.mockRestore();
    visibleSpy?.mockRestore();
    fullSpy = null;
    pageSpy = null;
    visibleSpy = null;
    loopRef = null;
    __resetRequestContextForTests();
  });

  it("RCW-1/2/3/4: 一个迭代内只记请求窗口，不读整会话", async () => {
    const loop: any = new AgenticLoop(new ScriptedProvider() as any, createDefaultToolRegistry(), {
      maxIterations: 1,
      model: "window-model",
      contextWindow: 128_000,
      contextCharBudget: BUDGET,
    });
    loopRef = loop;
    const events: any[] = [];
    for await (const e of loop.run(SESSION, "继续", CWD, "system")) events.push(e);

    /* RCW-1：请求前不许整会话物化 */
    expect(
      visibleSpy!.mock.calls.length,
      "请求前不许再调用 listVisibleMessages（那是 listMessages().filter 的整会话物化）",
    ).toBe(0);
    expect(
      fullCalls.filter((s) => s === SESSION).length,
      "一个迭代里全量 listMessages 必须 0 次",
    ).toBe(0);

    /* 请求确实发出去了，且窗口非空 */
    expect(sentMessages.length, "必须真的发出一次 LLM 请求").toBeGreaterThan(1);
    expect(capturedWindow, "请求发出时 buildMessages 的窗口必须在场").not.toBeNull();
    const windowRows = capturedWindow!;
    expect(windowRows.length).toBeGreaterThan(0);

    /* RCW-2：窗口有界（2 万条不许整份留在内存 / 快照里） */
    expect(windowRows.length, "2 万条会话的窗口必须有界").toBeLessThan(2_000);

    /* RCW-3：快照 id 序列 = 本次请求里真实出现的存储消息（按存储顺序） */
    const requestRawIds = new Set(
      sentMessages.filter((m: any) => m.role !== "system").map((m: any) => rawIdOf(String(m.id ?? ""))),
    );
    const expectedWindow = windowRows.filter((m: any) => requestRawIds.has(m.id));
    expect(expectedWindow.length, "窗口里至少要有请求用到的消息").toBeGreaterThan(0);

    const snapshot = readRequestContext(SESSION);
    expect(snapshot, "请求前必须记录水位快照").not.toBeNull();
    expect(snapshot!.visibleIds, "快照 id 必须逐条等于请求窗口").toEqual(
      expectedWindow.map((m: any) => m.id),
    );
    expect(snapshot!.visibleFingerprint, "指纹必须描述同一份请求窗口").toBe(
      messageSetFingerprint(expectedWindow as never),
    );
    expect(
      snapshot!.visibleIds.length,
      "快照不许把整会话（2 万条）记成请求可见集",
    ).toBeLessThan(2_000);
    expect(snapshot!.visibleIds.length, "快照必须有内容，不是空窗口").toBeGreaterThan(0);

    /* RCW-4：窗口是 partial ⇒ 显式标 window + 总数，不冒充整会话 */
    expect(snapshot!.visibleScope, "窗口未覆盖整会话时必须标 window").toBe("window");
    expect(snapshot!.visibleTotal, "总数必须来自分页读的 total").toBe(TOTAL_ROWS + 1);
    expect(snapshot!.visibleIds.length).toBeLessThan(snapshot!.visibleTotal!);
  });
});
