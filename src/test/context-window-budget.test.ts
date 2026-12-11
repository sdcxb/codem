/**
 * 有界上下文窗口（2026-12 根因修复）：**buildMessages 不再整会话读**。
 *
 * ## 被守的缺陷
 *
 * 用户报告「大会话上下文不可用/被截断」。根因是 `buildMessages` 每轮
 * `MessageStorage.listMessages(sessionId)` —— 一次把整份会话读进渲染进程
 * （内存镜像 merge + 全量排序 + map）。50 万条会话上这一步直接 OOM/超时。
 *
 * ## 判据
 *
 * | # | 判据 | 变异（改坏）怎么红 |
 * |---|---|---|
 * | CW-1 | 分页方向是「最新 → 更旧」，返回时间升序、最新一条在末尾 | 从最旧开始读/倒序返回 ⇒ 红 |
 * | CW-2 | 按**字符预算**停，不是按会话条数停 | 去掉预算 ⇒ 读整份 ⇒ 红 |
 * | CW-3 | 最新一条自身超预算也保留（不能返回空上下文） | 先筛预算再取最新 ⇒ 红 |
 * | CW-4 | 头部孤儿 tool 结果被剔掉 | 不剔 ⇒ 返回以 tool 开头的窗口 |
 * | CW-5 | 被预算裁掉的头部里若有压缩 marker，要单独保住 | 丢掉 marker ⇒ 长会话丢摘要 |
 * | CW-6 | 2 万条大消息的会话，`buildMessages` 只走分页、返回有界窗口 | 改回 `listMessages` ⇒ 红 |
 * | CW-7 | 最新回合（最后一条 user）一定在窗口/请求里 | 预算把最新回合裁掉 ⇒ 红 |
 * | CW-8 | 探针命中即复用（同一次迭代多次调用不重复转换） | 去掉缓存 ⇒ 转换次数增加 |
 * | CW-9 | 新消息到达 ⇒ 缓存失效/页尾增量，最新消息进请求 | 吃旧缓存 ⇒ 新消息看不到 |
 * | CW-10 | 一次追加能接上缓存末尾时只用 1 次分页（页尾增量） | 每次都整窗口重读 ⇒ 分页数增加 |
 * | CW-11 | 50 万条会话也只物化最近窗口（惰性分页，不读整份历史） | 去掉预算 ⇒ 生成 50 万对象/超时 |
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import { AgenticLoop } from "../core/llm/agentic-loop";
import { messagesToLLMMessages } from "../core/storage/message";
import {
  CONTEXT_WINDOW_MESSAGE_OVERHEAD_CHARS,
  readContextWindow,
  trimContextWindow,
  type ContextWindowPage,
} from "../core/llm/context-window";

/* ------------------------------------------------------------------ */
/* 分页夹具：与 `MessageStorage.listMessagesPage` 同契约               */
/* ------------------------------------------------------------------ */

function pageOf(
  rows: any[],
  opts: { limit: number; beforeTimestamp?: number; beforeId?: string },
): ContextWindowPage {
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
    total: visible.length,
  };
}

function makeReader(rows: any[]) {
  const calls: Array<{ limit: number; beforeTimestamp?: number; beforeId?: string }> = [];
  const read = async (_sid: string, opts: any) => {
    calls.push({
      limit: opts.limit,
      beforeTimestamp: opts.beforeTimestamp,
      beforeId: opts.beforeId,
    });
    return pageOf(rows, opts);
  };
  return { read, calls };
}

function row(id: string, role: string, content: string, timestamp: number, extra: any = {}) {
  return { id, role, content, timestamp, status: "done", ...extra };
}

/* ------------------------------------------------------------------ */
/* CW-1..CW-5：窗口算法的纯行为                                        */
/* ------------------------------------------------------------------ */

describe("context-window：从最新往回分页、按预算停", () => {
  it("CW-1: 分页方向是 newest → older；返回时间升序且最新一条在末尾", async () => {
    const rows = Array.from({ length: 200 }, (_, i) =>
      row(`m${String(i).padStart(3, "0")}`, i % 2 ? "assistant" : "user", `正文 ${i}`, 1000 + i),
    );
    const { read, calls } = makeReader(rows);
    const win = await readContextWindow("s", read, { charBudget: 10_000_000, pageSize: 20 });

    expect(win.messages.length).toBe(200);
    expect(calls.length, "200 条 / 20 条一页 ⇒ 10 页").toBe(10);
    expect(calls[0].beforeTimestamp, "第一次不带游标（最新一页）").toBeUndefined();
    /* 后续每页的游标 = 上一页最旧一条（时间倒着走） */
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i].beforeTimestamp).toBeDefined();
      expect(calls[i].beforeTimestamp!).toBeLessThan(
        calls[i - 1].beforeTimestamp ?? Number.MAX_SAFE_INTEGER,
      );
    }
    /* 返回升序 */
    for (let i = 1; i < win.messages.length; i++) {
      expect(win.messages[i].timestamp).toBeGreaterThan(win.messages[i - 1].timestamp);
    }
    expect(win.messages[win.messages.length - 1].id).toBe("m199");
    expect(win.truncated).toBe(false);
  });

  it("CW-2: 按字符预算停 —— 不是按会话条数停", async () => {
    const body = "x".repeat(100);
    const rows = Array.from({ length: 5_000 }, (_, i) =>
      row(`m${String(i).padStart(5, "0")}`, i % 2 ? "assistant" : "user", body, 1000 + i),
    );
    const { read, calls } = makeReader(rows);
    const budget = 5_000;
    const win = await readContextWindow("s", read, { charBudget: budget, pageSize: 10 });

    /* 每条计费 100 + 64 开销 ⇒ 约 30 条；远小于 5000 */
    expect(win.messages.length).toBeLessThan(100);
    expect(win.chars).toBeLessThanOrEqual(budget);
    expect(win.truncated, "窗口之外还有更旧消息").toBe(true);
    expect(win.totalVisible).toBe(5_000);
    expect(calls.length, "预算到了就不该继续翻页").toBeLessThan(20);
    /* 留下的是**最新**一段 */
    expect(win.messages[win.messages.length - 1].id).toBe("m04999");
    expect(win.messages[0].id).not.toBe("m00000");
  });

  it("CW-3: 最新一条自身超预算也要保留（不能返回空上下文）", async () => {
    const rows = [
      row("old", "user", "旧", 1),
      row("newest", "user", "y".repeat(2_000_000), 2),
    ];
    const { read } = makeReader(rows);
    const win = await readContextWindow("s", read, { charBudget: 1_000, pageSize: 10 });
    expect(win.messages.map((m) => m.id)).toEqual(["newest"]);
    expect(win.truncated).toBe(true);
  });

  it("CW-4: 头部孤儿 tool 结果被剔掉（窗口切在 assistant 声明之前）", () => {
    const trimmed = trimContextWindow(
      [
        row("u0", "user", "很早", 1),
        row("orphan", "tool", "没有声明的结果", 2),
        row("a1", "assistant", "a", 3),
        row("u1", "user", "u", 4),
      ],
      220,
    );
    expect(trimmed.messages.map((m) => m.id)).not.toContain("orphan");
    expect(trimmed.messages[0].id).toBe("a1");
  });

  it("CW-5: 被预算裁掉的头部里若有压缩 marker，要单独保住", () => {
    const marker = row(
      "compact-1",
      "user",
      "[上下文已自动压缩] 这是唯一的一份摘要，不能被滑动窗口挤掉。",
      1,
    );
    const messages = [
      marker,
      ...Array.from({ length: 20 }, (_, i) =>
        row(`m${i}`, i % 2 ? "assistant" : "user", "x".repeat(200), 10 + i),
      ),
    ];
    const trimmed = trimContextWindow(messages, 1_000);
    expect(trimmed.messages[0].id).toBe("compact-1");
    expect(String(trimmed.messages[0].content)).toContain("[上下文已自动压缩]");
    expect(trimmed.messages[trimmed.messages.length - 1].id).toBe("m19");
    expect(trimmed.truncated).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* CW-6..CW-10：真实 buildMessages 的窗口 / 缓存                        */
/* ------------------------------------------------------------------ */

function makeLargeSession(count: number) {
  const rows: any[] = [];
  for (let i = 0; i < count; i++) {
    const isUser = i % 2 === 0;
    const tool = i % 10 === 9;
    rows.push({
      id: `msg-${String(i).padStart(6, "0")}`,
      role: isUser ? "user" : "assistant",
      content: `${isUser ? "U" : "A"}${i}:` + "x".repeat(1_000),
      timestamp: 1_000 + i,
      status: "done",
      ...(tool
        ? {
            toolCalls: [
              { id: `call-${i}`, tool: "read", args: { path: `f${i}.ts` }, status: "done", result: "r".repeat(2_000) },
            ],
          }
        : {}),
    });
  }
  /* 最新回合：最后一条一定是 user（窗口必须保留它） */
  rows.push({
    id: "newest-user",
    role: "user",
    content: "最新一条用户消息：请基于最近窗口继续。",
    timestamp: 1_000 + count,
    status: "done",
  });
  return rows;
}

class ScriptedProvider {
  id = "window-provider";
  name = "Window Provider";
  config: any = { models: [{ id: "window-model", contextWindow: 128_000 }] };
  dynamicModels: any[] | null = null;
  isConfigured() {
    return true;
  }
  async listModels() {
    return [{ id: "window-model", contextWindow: 128_000 }];
  }
  async *stream(): AsyncGenerator<any> {
    yield { type: "end", finishReason: "stop" };
  }
  async complete() {
    return { content: "{}", usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
  }
}

describe("buildMessages：2 万条大消息下的有界窗口与增量缓存", () => {
  let rows: any[];
  let storage: any;
  let loop: any;
  let pageCalls: any[];
  /**
   * 判据用 **40 万字符**预算（生产缺省 4M，见 `CONTEXT_WINDOW_CHAR_BUDGET`）：
   * 走的仍是同一条 `buildMessages` 路径，只是把「窗口有界」跑得快一点。
   */
  const BUDGET = 400_000;

  beforeEach(() => {
    rows = makeLargeSession(20_000);
    pageCalls = [];
    storage = {
      /** 修复前 buildMessages 走的就是它；现在调用它即为红 */
      listMessages: vi.fn(() => {
        throw new Error("buildMessages 不许全量 listMessages（必须走 listMessagesPage）");
      }),
      listMessagesPage: vi.fn(async (_sid: string, opts: any) => {
        pageCalls.push({ ...opts });
        return pageOf(rows, opts);
      }),
      messagesToLLMMessages: vi.fn((msgs: any[]) => messagesToLLMMessages(msgs as never)),
    };
    loop = new AgenticLoop(new ScriptedProvider() as any, new Map() as any, {
      maxIterations: 1,
      model: "window-model",
      contextWindow: 128_000,
      contextCharBudget: BUDGET,
    });
    loop.getMessageStorage = () => storage;
  });

  it(
    "CW-6/7: 只走分页、窗口有界、最新回合在请求里",
    async () => {
      const result = await loop.buildMessages("sess-huge");

      expect(storage.listMessages, "不许有全量读").not.toHaveBeenCalled();
      expect(storage.listMessagesPage).toHaveBeenCalled();

      const rawWindow = loop._lastRawMessagesForIteration as any[];
      expect(rawWindow.length, "2 万条会话不许整份留在内存").toBeLessThan(2_000);
      const rawChars = rawWindow.reduce(
        (sum, m) =>
          sum +
          String(m.content ?? "").length +
          (Array.isArray(m.toolCalls)
            ? m.toolCalls.reduce((s: number, tc: any) => s + String(tc.result ?? "").length, 0)
            : 0),
        0,
      );
      expect(rawChars).toBeLessThanOrEqual(BUDGET);

      /* 最新回合必须还在（请求与窗口都要有） */
      expect(rawWindow.map((m) => m.id)).toContain("newest-user");
      expect(result.map((m: any) => m.id)).toContain("newest-user");

      /* 最近的 tool 对在**窗口**里必须完整（窗口边界不许把 assistant 声明和结果切开） */
      const windowLlm = messagesToLLMMessages(rawWindow as never);
      let checkedPairs = 0;
      for (let i = 0; i < windowLlm.length; i++) {
        const m: any = windowLlm[i];
        if (m.role !== "assistant" || !Array.isArray(m.tool_calls) || m.tool_calls.length === 0) continue;
        let count = 0;
        for (let j = i + 1; j < windowLlm.length; j++) {
          if (windowLlm[j].role === "tool") count++;
          else if (windowLlm[j].role === "assistant" || windowLlm[j].role === "user") break;
        }
        expect(count, `assistant ${m.id} 的 tool_calls 必须配对完整`).toBe(m.tool_calls.length);
        checkedPairs += 1;
      }
      expect(checkedPairs, "窗口里必须至少有一组最近 tool 对可供校验").toBeGreaterThan(0);
    },
    30_000,
  );

  it(
    "CW-8: 探针命中即复用（同一次迭代多次调用不重复转换）",
    async () => {
      await loop.buildMessages("sess-cache");
      const conversionsAfterFirst = storage.messagesToLLMMessages.mock.calls.length;
      const pagesAfterFirst = pageCalls.length;
      expect(conversionsAfterFirst).toBeGreaterThan(0);

      const firstWindow = loop._lastRawMessagesForIteration;
      await loop.buildMessages("sess-cache");
      expect(
        storage.messagesToLLMMessages.mock.calls.length,
        "消息没变 ⇒ 不许再转换一遍",
      ).toBe(conversionsAfterFirst);
      expect(pageCalls.length, "只读一页探针，不再翻整个窗口").toBe(pagesAfterFirst + 1);
      expect(
        (loop._lastRawMessagesForIteration as any[]).map((m) => m.id),
        "命中时复用同一段窗口（同样的 id 序列，不再重新分页拼）",
      ).toEqual((firstWindow as any[]).map((m) => m.id));
    },
    30_000,
  );

  it(
    "CW-9/10: 新消息到达 ⇒ 缓存失效/页尾增量，最新消息进请求",
    async () => {
      await loop.buildMessages("sess-append");
      const conversionsAfterFirst = storage.messagesToLLMMessages.mock.calls.length;
      const pagesAfterFirst = pageCalls.length;

      rows.push({
        id: "new-after-cache",
        role: "user",
        content: "缓存之后的新消息：必须让模型看到。",
        timestamp: 99_999,
        status: "done",
      });

      const result = await loop.buildMessages("sess-append");
      expect(
        storage.messagesToLLMMessages.mock.calls.length,
        "新消息必须触发转换（不许吃旧缓存）",
      ).toBeGreaterThan(conversionsAfterFirst);
      expect(result.map((m: any) => m.id)).toContain("new-after-cache");
      expect(loop.msgCache.rawLastId).toBe("new-after-cache");
      expect(loop.msgCache.totalVisible).toBe(rows.length);
      expect(
        pageCalls.length,
        "页尾增量只需读一页（不许整窗口重读）",
      ).toBe(pagesAfterFirst + 1);
      expect(storage.listMessages).not.toHaveBeenCalled();
    },
    30_000,
  );

  it("CW-2 补充：预算口径含固定开销（空消息也不能绕过预算）", async () => {
    const rowsEmpty = Array.from({ length: 10_000 }, (_, i) =>
      row(`m${i}`, i % 2 ? "assistant" : "user", "", 1_000 + i),
    );
    const { read } = makeReader(rowsEmpty);
    const win = await readContextWindow("s", read, { charBudget: 100_000, pageSize: 64 });
    expect(win.messages.length).toBeLessThanOrEqual(
      Math.floor(100_000 / CONTEXT_WINDOW_MESSAGE_OVERHEAD_CHARS),
    );
    expect(win.messages.length).toBeLessThan(10_000);
    expect(win.truncated).toBe(true);
  });

  it("CW-11: 50 万条会话也只返回最近窗口（不物化整份历史）", async () => {
    const TOTAL = 500_000;
    let generated = 0;
    /** 按时间戳（= 序号）惰性生成一页：**不物化 50 万条对象** */
    const read = async (_sid: string, opts: any): Promise<ContextWindowPage> => {
      const before = opts.beforeTimestamp === undefined ? TOTAL + 1 : Number(opts.beforeTimestamp);
      const maxIdx = Math.min(TOTAL, before - 1);
      const start = Math.max(1, maxIdx - Math.floor(opts.limit) + 1);
      const items: any[] = [];
      for (let i = start; i <= maxIdx; i++) {
        generated += 1;
        items.push(row(`m${i}`, i % 2 ? "assistant" : "user", "x".repeat(1_000), i));
      }
      return { items, hasMore: start > 1, total: TOTAL };
    };
    const win = await readContextWindow("huge", read, {
      charBudget: 2_400_000,
      pageSize: 64,
    });
    expect(win.totalVisible).toBe(TOTAL);
    expect(win.messages.length, "窗口条数必须远小于 50 万").toBeLessThan(3_000);
    expect(generated, "只生成窗口覆盖到的消息，不物化整份历史").toBeLessThan(3_000);
    expect(win.messages[win.messages.length - 1].id).toBe(`m${TOTAL}`);
    expect(win.truncated).toBe(true);
  });
});
