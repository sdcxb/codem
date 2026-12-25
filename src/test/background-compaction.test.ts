/**
 * 用户无感的后台软压缩判据（BG-*）。
 *
 * 这里钉三件可能悄悄退化、但用户会立刻感受到的事：
 * 1. 软水位确实提前，且只在权威水位/自动压缩开启/非分段模式时排期；
 * 2. 用户开始新回合时，上一回合留下的后台压缩会被取消，且取消后绝不写兜底摘要；
 * 3. 后台压缩不再接任何“每 N 次压缩”的 UI 提示，也不再要求用户点任何按钮。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { setStoragePort, type StoragePort } from "../core/storage/port";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { getTokenTracker } from "../core/llm/token-tracker";
import { getContextManager } from "../core/context/context";
import { warmSessionMessageCounts, listMessages } from "../core/storage/message";
import {
  backgroundCompactionSoftThreshold,
  createEmptyCompactionUsage,
  shouldRunBackgroundCompaction,
} from "../core/context/background-compaction";

const SESSION = "bg-compaction";
const CWD = "C:\\bg-compaction";
const SYSTEM_PROMPT = "你是测试用助手。";
const WINDOW = 24_000;

let port: FakeStoragePort;

function seedRow(table: string, row: Record<string, unknown>) {
  void port.data.execute("crud.upsert", { table, rows: [row], mode: "replace" });
}

function seedSession(id: string) {
  seedRow("sessions", {
    id,
    project_id: "p1",
    title: id,
    model: null,
    created_at: 1,
    last_message_at: 2,
    message_count: 0,
    pinned: 0,
  });
}

function body(tag: string, n = 800): string {
  return `${tag}：` + "后台软压缩判据的填充正文。".repeat(Math.ceil(n / 15));
}

function seedLongHistory() {
  for (let i = 0; i < 60; i += 1) {
    seedRow("messages", {
      id: `bg-msg-${i}`,
      session_id: SESSION,
      role: i % 2 === 0 ? "user" : "assistant",
      content: body(`第 ${i} 条`),
      reasoning: null,
      timestamp: 1_000 + i,
      model: null,
      status: "done",
      hidden: 0,
    });
  }
}

class RecordingProvider {
  id = "bg-provider";
  name = "Background Compaction Mock";
  completes = 0;
  isConfigured() {
    return true;
  }
  async *stream() {
    yield { type: "text_delta", text: "收到" };
    yield { type: "end", finishReason: "stop" };
  }
  async complete() {
    this.completes += 1;
    return {
      content: "结构化摘要：旧工作已归档。",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    };
  }
  async listModels() {
    return [];
  }
  async fetchModelsFromServer() {
    return [];
  }
}

class FailingSummaryProvider extends RecordingProvider {
  override async complete(): Promise<never> {
    this.completes += 1;
    throw new Error("summary service down");
  }
}

class AbortAwareProvider extends RecordingProvider {
  firstCompleteStarted!: () => void;
  started = new Promise<void>((resolve) => {
    this.firstCompleteStarted = resolve;
  });
  override async complete(request: any): Promise<any> {
    this.completes += 1;
    this.firstCompleteStarted();
    return await new Promise((_resolve, reject) => {
      if (request?.abortSignal?.aborted) {
        reject(new Error("aborted"));
        return;
      }
      request?.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    });
  }
}

beforeEach(async () => {
  port = createFakeStoragePort();
  setStoragePort(port as unknown as StoragePort);
  await warmSessionMessageCounts(SESSION);
  getTokenTracker().setContextWindow(WINDOW);
  getContextManager().updateConfig({ segmentEpochs: false });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("后台软压缩水位门控", () => {
  it("BG-1: 软水位比压缩阈值提前 0.05，默认 0.70 ⇒ 0.65", () => {
    expect(backgroundCompactionSoftThreshold(0.7)).toBeCloseTo(0.65, 5);
    expect(backgroundCompactionSoftThreshold(0.9)).toBeCloseTo(0.85, 5);
    expect(backgroundCompactionSoftThreshold(0.2)).toBeCloseTo(0.2, 5);
    expect(backgroundCompactionSoftThreshold(Number.NaN)).toBeCloseTo(0.65, 5);
  });

  it("BG-2: 只在开启、权威水位、非分段模式且到达软水位时允许排期", () => {
    const base = {
      enabled: true,
      segmentEpochs: false,
      authoritative: true,
      ratio: 0.66,
      compactionThreshold: 0.7,
      hasJob: false,
    };
    expect(shouldRunBackgroundCompaction(base)).toBe(true);
    expect(shouldRunBackgroundCompaction({ ...base, ratio: 0.64 })).toBe(false);
    expect(shouldRunBackgroundCompaction({ ...base, enabled: false })).toBe(false);
    expect(shouldRunBackgroundCompaction({ ...base, segmentEpochs: true })).toBe(false);
    expect(shouldRunBackgroundCompaction({ ...base, authoritative: false })).toBe(false);
    expect(shouldRunBackgroundCompaction({ ...base, hasJob: true })).toBe(false);
  });
});

describe("后台软压缩的安全边界", () => {
  function makeLoop(provider: any) {
    return new AgenticLoop(provider, createDefaultToolRegistry(), {
      maxIterations: 1,
      model: "bg-model",
      securityMode: "full",
      contextWindow: WINDOW,
      enableCompaction: true,
      compactionThreshold: 0.7,
    } as never);
  }

  it("BG-3: 后台摘要失败时不写兜底摘要、不隐藏原消息（留给下一回合正常压缩）", async () => {
    seedSession(SESSION);
    seedLongHistory();
    await warmSessionMessageCounts(SESSION);
    const provider = new FailingSummaryProvider();
    const loop = makeLoop(provider);
    const before = listMessages(SESSION).length;
    const code = await (loop as any).compactMessages(SESSION, {
      backgroundSignal: new AbortController().signal,
      usage: createEmptyCompactionUsage(),
    });
    expect(code, "后台摘要失败必须返回放弃码，而不是落一份低保真摘要").toBe(-9);
    expect(provider.completes, "必须真的试过摘要，不能因为没数据而恒真").toBeGreaterThan(0);
    expect(listMessages(SESSION).length, "放弃后原消息必须仍可见").toBe(before);
  });

  it("BG-4: 后台摘要被取消时同样不提交、不隐藏原消息", async () => {
    seedSession(SESSION);
    seedLongHistory();
    await warmSessionMessageCounts(SESSION);
    const provider = new AbortAwareProvider();
    const loop = makeLoop(provider);
    const controller = new AbortController();
    const before = listMessages(SESSION).length;
    const pending = (loop as any).compactMessages(SESSION, {
      backgroundSignal: controller.signal,
      usage: createEmptyCompactionUsage(),
    });
    await provider.started;
    controller.abort();
    const code = await pending;
    expect(code, "被取消的后台压缩绝不提交").toBe(-8);
    expect(listMessages(SESSION).length, "取消后原消息必须仍可见").toBe(before);
  });

  it("BG-9: 摘要返回后才被取消，提交前的最后一道闸同样拦住", async () => {
    seedSession(SESSION);
    seedLongHistory();
    await warmSessionMessageCounts(SESSION);
    const controller = new AbortController();
    class AbortThenResolveProvider extends RecordingProvider {
      override async complete() {
        this.completes += 1;
        controller.abort();
        return {
          content: "结构化摘要：摘要已经生成，但用户此刻开始了新回合。",
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        };
      }
    }
    const provider = new AbortThenResolveProvider();
    const loop = makeLoop(provider);
    const before = listMessages(SESSION).length;
    const code = await (loop as any).compactMessages(SESSION, {
      backgroundSignal: controller.signal,
      usage: createEmptyCompactionUsage(),
    });
    expect(code, "摘要完成后才发现取消也不许写库").toBe(-8);
    expect(listMessages(SESSION).length, "提交前取消必须保留原消息").toBe(before);
  });

  it("BG-5: 新回合开始会清掉上一回合留下的后台压缩计时器", async () => {
    seedSession(SESSION);
    seedRow("messages", {
      id: "bg-single-1",
      session_id: SESSION,
      role: "user",
      content: "你好",
      reasoning: null,
      timestamp: 1_000,
      model: null,
      status: "done",
      hidden: 0,
    });
    await warmSessionMessageCounts(SESSION);
    const provider = new RecordingProvider();
    const loop = makeLoop(provider);
    loop.scheduleBackgroundCompaction(SESSION);
    expect((loop as any).backgroundCompactionTimer, "排期应留下一个待执行计时器").not.toBeNull();
    try {
      for await (const _event of loop.run(SESSION, "下一条", CWD, SYSTEM_PROMPT)) {
        /* 消费到结束 */
      }
      expect(
        (loop as any).backgroundCompactionTimer,
        "run() 入口必须先取消后台压缩，避免同实例并发/用户马上追问时白烧摘要",
      ).toBeNull();
    } finally {
      await (loop as any).cancelBackgroundCompaction();
    }
  });

  it("BG-8: 到达软水位时后台压缩真的落地，且对聊天区发无提示的刷新事件", async () => {
    seedSession(SESSION);
    seedLongHistory();
    await warmSessionMessageCounts(SESSION);
    const provider = new RecordingProvider();
    const loop = makeLoop(provider);
    const eventSpy = vi.spyOn(window, "dispatchEvent");
    const before = listMessages(SESSION);
    await (loop as any).runBackgroundCompaction(SESSION);
    const after = listMessages(SESSION);
    expect(after.length, "后台压缩必须真的减少了模型视图里的消息").toBeLessThan(before.length);
    expect(
      after.some((m: any) => /\[上下文已自动压缩\]/.test(String(m.content ?? ""))),
      "必须留下可检索的压缩标记",
    ).toBe(true);
    expect(
      eventSpy.mock.calls.some(([e]: any[]) => e?.type === "codem:compaction-applied"),
      "压缩落盘后要通知聊天区重载，但不弹压缩提示",
    ).toBe(true);
  });
});

describe("无感 UI 的接线", () => {
  it("BG-6: 产品不再接关键压缩提示，也不再用每 5 次压缩的节拍弹给用户", () => {
    const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    const chat = readFileSync(resolve(__dirname, "../components/ChatPanel.tsx"), "utf8");
    expect(app, "旧的压缩节拍计数/提示必须从 App 移除").not.toContain("recordAutomaticCompaction");
    expect(app, "不再设置 criticalCompactionNotice").not.toContain("setCriticalCompactionNotice");
    expect(chat, "ChatPanel 不再接收关键压缩提示 props").not.toContain("criticalCompactionNotice");
    expect(chat, "普通水位模式不能复活（那会每轮弹水位横幅）").not.toContain('mode="water"');
    expect(chat, "仍用 compaction-notice 模式让自动水位提示保持静默").toContain(
      'mode="compaction-notice"',
    );
  });

  it("BG-7: 引擎只给主会话 loop 排期，并把后台摘要成本单独记账", () => {
    const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    const engine = readFileSync(resolve(__dirname, "../core/llm/index.ts"), "utf8");
    expect(app).toContain("setBackgroundCompactionEnabled?.(true)");
    expect(engine).toContain("loop.scheduleBackgroundCompaction(sessionId)");
    expect(engine).toContain("onBackgroundCompactionUsage");
    expect(engine).toContain("this.backgroundCompactionEnabled");
    const loop = readFileSync(resolve(__dirname, "../core/llm/agentic-loop.ts"), "utf8");
    expect(loop).toContain("await this.cancelBackgroundCompaction()");
    expect(loop).toContain('codem:compaction-applied');
  });
});
