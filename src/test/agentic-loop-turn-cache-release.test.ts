/**
 * 2026-12（剩余 P0 内存审计）：**回合结束必须释放整会话缓存**。
 *
 * ## 缺陷形态
 *
 * `AgenticLoop` 是按会话复用的实例。`msgCache.llmMessages` 是**整份转换后的上下文**，
 * `_lastRawMessagesForIteration` 是**整份原始消息**。两者原先只在"下一条消息来了"
 * 时被覆盖 —— 一个回合结束后（用户不再发消息），这几百 MB 副本会一直挂在该实例上，
 * 直到下一次 `run()`。大会话 + 暂停发送 = 渲染进程长期驻留整份会话。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | TC-1 | 回合**进行中**缓存必须存在（不许为了省内存提前清掉：同一迭代的附件判定要复用） |
 * | TC-2 | 回合**正常完成**后 `msgCache` 与 `_lastRawMessagesForIteration` 都必须为 null |
 * | TC-3 | 消费方**提前关闭**生成器（点 ■ / 切会话）也会走 finally 释放缓存 |
 * | TC-4 | 同一实例连续两回合行为不变（第二回合照常重新读、正常完成，缓存仍被释放） |
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import * as MessageStorage from "../core/storage/message";

const SESSION = "test-turn-cache-release";
const CWD = "C:\\turn-cache";

let loopRef: any = null;
/** 模型流式输出发生那一刻，缓存是否还在（回合内必须还在） */
let seenDuringTurn: { msgCache: boolean; raw: boolean } | null = null;
let storedMessages: any[] = [];
let listCalls = 0;
let pageCalls = 0;
let fullSpy: ReturnType<typeof vi.spyOn> | null = null;
let pageSpy: ReturnType<typeof vi.spyOn> | null = null;

/** 与 `listMessagesPage` 同契约的最小分页实现（keyset + 升序 + hasMore/total） */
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

class ProbeProvider {
  id = "cache-probe";
  name = "Cache Probe";
  isConfigured() {
    return true;
  }
  async listModels() {
    return [];
  }
  async *stream() {
    /**
     * 模型开始流式输出 = `buildMessages()` 已经跑过 ⇒ 两份整会话缓存此刻必须存在。
     * 如果实现"在回合中途就清掉"，这里会看到 false（TC-1 变红）。
     */
    seenDuringTurn = {
      msgCache: !!loopRef?.msgCache,
      raw: !!loopRef?._lastRawMessagesForIteration,
    };
    yield { type: "text_delta", text: "好" };
    yield { type: "end", finishReason: "stop" };
  }
}

function makeLoop(): any {
  seenDuringTurn = null;
  loopRef = new AgenticLoop(new ProbeProvider() as any, createDefaultToolRegistry(), {
    maxIterations: 1,
    model: "cache-model",
    securityMode: "full",
  });
  return loopRef;
}

async function drain(loop: any, sessionId = SESSION): Promise<any[]> {
  const events: any[] = [];
  for await (const e of loop.run(sessionId, "你好", CWD, "system")) events.push(e);
  return events;
}

describe("回合结束释放整会话缓存（2026-12 剩余 P0）", () => {
  beforeEach(() => {
    listCalls = 0;
    pageCalls = 0;
    storedMessages = [{ id: "m1", role: "user", content: "你好", timestamp: 1, hidden: false }];
    const storage: any = MessageStorage;
    fullSpy = vi.spyOn(storage, "listMessages").mockImplementation(() => {
      listCalls += 1;
      return storedMessages;
    });
    pageSpy = vi.spyOn(storage, "listMessagesPage").mockImplementation(
      async (_sid: string, opts: any) => {
        pageCalls += 1;
        return pageOf(storedMessages, opts);
      },
    );
  });

  afterEach(() => {
    fullSpy?.mockRestore();
    pageSpy?.mockRestore();
    fullSpy = null;
    pageSpy = null;
    loopRef = null;
  });

  it("TC-1/2: 回合内缓存存在（附件判定要复用），正常完成后两份整会话副本都释放", async () => {
    const loop = makeLoop();
    await drain(loop);

    expect(seenDuringTurn, "夹具前提：模型流式输出确实发生过").not.toBeNull();
    expect(seenDuringTurn!.msgCache, "回合内 `msgCache` 必须存在（PERF-1 的复用依赖它）").toBe(true);
    expect(seenDuringTurn!.raw, "回合内 `_lastRawMessagesForIteration` 必须存在（附件判定复用）").toBe(true);

    expect(loop.msgCache, "回合结束后不许继续持有整份转换后的上下文").toBeNull();
    expect(loop._lastRawMessagesForIteration, "回合结束后不许继续持有整份原始消息").toBeNull();
  });

  it("TC-3: 消费方提前关闭生成器（点 ■ / 切会话）也会在 finally 里释放缓存", async () => {
    const loop = makeLoop();
    /**
     * 先手动放一份"回合中途"的缓存，再启动生成器后立刻 `.return()`：
     * 这条钉的是 finally 的覆盖范围 —— 不是只有"跑完全部 yield"才清理。
     */
    const bigLlm = [{ role: "user", content: "x".repeat(1024) }];
    const bigRaw = [{ id: "m1", role: "user", content: "x".repeat(1024) }];
    loop.msgCache = {
      sessionId: SESSION,
      rawCount: 1,
      rawLastId: "m1",
      rawLastFingerprint: "fp",
      llmMessages: bigLlm,
    };
    loop._lastRawMessagesForIteration = bigRaw;

    const gen = loop.run(SESSION, "你好", CWD, "system");
    await gen.next(); // 让生成器真正开始执行（未启动的生成器不会跑 finally）
    await gen.return(undefined as never);

    expect(loop.msgCache, "提前关闭也必须释放 msgCache（否则 abort/切会话就泄漏）").toBeNull();
    expect(loop._lastRawMessagesForIteration, "提前关闭也必须释放原始消息副本").toBeNull();
  });

  it("TC-4: 同一实例连续两回合行为不变 —— 第二回合照常重新读，且照样释放", async () => {
    const loop = makeLoop();
    await drain(loop);
    expect(loop.msgCache).toBeNull();

    storedMessages = [
      { id: "m1", role: "user", content: "第一轮", timestamp: 1, hidden: false },
      { id: "m2", role: "assistant", content: "新消息", timestamp: 2, hidden: false },
    ];
    const events = await drain(loop);

    expect(events.some((e) => e.type === "end"), "第二回合必须正常完成（清理不许破坏复用）").toBe(true);
    expect(listCalls, "全量 listMessages 不许出现在回合里（buildMessages 只走有界分页）").toBe(0);
    expect(pageCalls, "两回合各读一次探针页（缓存不跨回合）").toBeGreaterThanOrEqual(2);
    expect(loop.msgCache, "第二回合结束同样必须释放").toBeNull();
    expect(loop._lastRawMessagesForIteration).toBeNull();
  });
});
