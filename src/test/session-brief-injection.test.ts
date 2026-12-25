/**
 * Session Brief 注入时机判据（SBI-*）。
 *
 * 关键不是“简报存在”，而是：
 * - 没有压缩 / 换段时**不**额外花 token；
 * - 一旦发生 checkpoint，简报必须出现在下一次请求的尾部上下文中，
 *   且旧用户原话仍在（证明它没有跟着摘要一起被改写）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort, type StoragePort } from "../core/storage/port";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { getTokenTracker } from "../core/llm/token-tracker";
import { getContextManager } from "../core/context/context";
import { listMessages, warmSessionMessageCounts } from "../core/storage/message";
import { captureSessionBriefUserMessage } from "../core/context/session-brief";

const SESSION = "sess-brief-inject";
const CWD = "C:\\brief-inject";
const SYSTEM_PROMPT = "你是测试用助手。";
const WINDOW = 24_000;

let port: FakeStoragePort;

function seedRow(table: string, row: Record<string, unknown>) {
  void port.data.execute("crud.upsert", { table, rows: [row], mode: "replace" });
}

function seedSession() {
  seedRow("sessions", {
    id: SESSION,
    project_id: "p1",
    title: SESSION,
    model: null,
    created_at: 1,
    last_message_at: 2,
    message_count: 0,
    pinned: 0,
  });
}

function body(tag: string, n = 800): string {
  return `${tag}：` + "Session Brief 注入判据的填充正文。".repeat(Math.ceil(n / 18));
}

function seedLongHistory() {
  for (let i = 0; i < 60; i += 1) {
    seedRow("messages", {
      id: `sbi-msg-${i}`,
      session_id: SESSION,
      role: i % 2 === 0 ? "user" : "assistant",
      content: body(`旧消息 ${i}`),
      reasoning: null,
      timestamp: 1_000 + i,
      model: null,
      status: "done",
      hidden: 0,
    });
  }
}

class RecordingProvider {
  id = "sbi-provider";
  name = "Session Brief Inject Mock";
  requests: any[] = [];
  isConfigured() {
    return true;
  }
  async *stream(request: any) {
    this.requests.push(request);
    yield { type: "text_delta", text: "收到" };
    yield { type: "end", finishReason: "stop" };
  }
  async complete() {
    return {
      content: "结构化摘要：旧的实现细节已经归档。",
      usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 },
    };
  }
  async listModels() {
    return [];
  }
  async fetchModelsFromServer() {
    return [];
  }
}

function makeLoop(provider: RecordingProvider) {
  return new AgenticLoop(provider as any, createDefaultToolRegistry(), {
    maxIterations: 1,
    model: "sbi-model",
    securityMode: "full",
    contextWindow: WINDOW,
    enableCompaction: true,
    compactionThreshold: 0.7,
  } as never);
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

describe("Session Brief 注入时机", () => {
  it("SBI-1: 没有 checkpoint 时不注入简报，不额外烧 token", async () => {
    seedSession();
    seedRow("messages", {
      id: "sbi-short-1",
      session_id: SESSION,
      role: "user",
      content: "先读一下项目结构",
      timestamp: 1_000,
      status: "done",
      hidden: 0,
    });
    await warmSessionMessageCounts(SESSION);
    const provider = new RecordingProvider();
    const loop = makeLoop(provider);
    for await (const _event of loop.run(SESSION, "继续", CWD, SYSTEM_PROMPT)) {
      /* drain */
    }
    expect(provider.requests.length, "至少要发生一次模型请求").toBeGreaterThan(0);
    const sent = JSON.stringify(provider.requests[0].messages ?? []);
    expect(sent, "没有压缩时原话还在消息里，简报不应重复注入").not.toContain("会话简报");
  });

  it("SBI-2: checkpoint 之后下一步请求注入简报，初始目标与当前诉求均保留", async () => {
    seedSession();
    seedLongHistory();
    await warmSessionMessageCounts(SESSION);
    captureSessionBriefUserMessage(SESSION, "重构设置页，必须保持旧配置兼容，不要改 API。");
    const provider = new RecordingProvider();
    const loop = makeLoop(provider);
    const before = listMessages(SESSION).length;
    const removed = await (loop as any).compactMessages(SESSION);
    expect(removed, "前置压缩必须真的发生").toBeGreaterThan(0);
    expect(listMessages(SESSION).length, "压缩后模型视图变短").toBeLessThan(before);

    for await (const _event of loop.run(SESSION, "继续，按刚才的约束做", CWD, SYSTEM_PROMPT)) {
      /* drain */
    }
    expect(provider.requests.length).toBeGreaterThan(0);
    const sent = JSON.stringify(provider.requests[0].messages ?? []);
    expect(sent, "压缩后必须注入 Session Brief").toContain("会话简报");
    expect(sent, "初始目标不能因摘要丢失").toContain("必须保持旧配置兼容");
    expect(sent, "当前诉求应更新为本条用户原话").toContain("继续，按刚才的约束做");
    expect(sent, "简报来自尾部独立上下文，不进 system").toContain("以下为用户原话锚点");
  });
});
