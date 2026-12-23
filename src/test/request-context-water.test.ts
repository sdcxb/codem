/**
 * 水位优先使用「最近一次真实请求」的 promptTokens；可见集合变了必须退回估算。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import { createMessage, listMessages } from "../core/storage/message";
import {
  readContextWaterLevel,
  __resetWaterLevelCache,
  readLastExactWater,
  resolveSessionContextWindow,
} from "../core/context/water-level";
import {
  recordRequestContext,
  recordRequestPromptTokens,
  messageSetFingerprint,
  readLastCompletedRequest,
  __resetRequestContextForTests,
} from "../core/llm/request-context";
import { getTokenTracker } from "../core/llm/token-tracker";

const S = "sess-exact-water";
const contextWindow = () => getTokenTracker().getContextWindow() || 128000;
const fingerprint = (id: string, content: string) => messageSetFingerprint([{ id, content }]);

describe("水位真实请求快照", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    __resetWaterLevelCache();
    __resetRequestContextForTests();
    getTokenTracker().clearSessionContextWindows();
    setStoragePort(createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
      },
    }));
    createMessage({ id: "m1", role: "user", content: "真实请求消息", timestamp: 1, status: "done" }, S);
    /**
     * WS3/WS4 残余：水位读数**不再自己加载整会话镜像**（那条路就是打开会话 OOM 的根因），
     * 它只读"已经在内存里"的数据（已加载的镜像 + 有界日志窗口）。
     * 生产里把镜像读进来的是**显式全量读者**（agent 建上下文 / fork / 导出）；
     * 本文件验的是水位算法本身，所以这里显式扮演那个读者。
     */
    listMessages(S);
  });

  afterEach(() => {
    setStoragePort(null);
    __resetRequestContextForTests();
    getTokenTracker().clearSessionContextWindows();
    vi.restoreAllMocks();
  });

  it("WX-1: 可见 id 完全一致时，used 用真实 promptTokens", () => {
    recordRequestContext({
      sessionId: S, visibleIds: ["m1"], visibleFingerprint: fingerprint("m1", "真实请求消息"),
      contextWindow: contextWindow(), systemPrompt: "system", tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    const level = readContextWaterLevel(S);
    expect(level.used).toBe(1234);
    expect(level.available).toBeGreaterThan(0);
    expect(readLastExactWater(S)?.promptTokens).toBe(1234);
    expect(readLastCompletedRequest(S)?.promptTokens).toBe(1234);
  });

  it("WX-2: 可见集合变了（新消息）时，不拿上一轮真实值冒充", () => {
    recordRequestContext({
      sessionId: S, visibleIds: ["m0"], visibleFingerprint: fingerprint("m0", "旧"),
      contextWindow: contextWindow(), systemPrompt: "system", tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    createMessage({ id: "m2", role: "assistant", content: "新回复", timestamp: 2, status: "done" }, S);
    // m2 加入后 id 集合 = m1,m2，与快照 m0 不一致
    const level = readContextWaterLevel(S);
    expect(level.used).not.toBe(1234);
  });

  it("WX-3: 同一 id 内容被编辑（含等长编辑），旧快照必须失效", async () => {
    recordRequestContext({
      sessionId: S, visibleIds: ["m1"], visibleFingerprint: fingerprint("m1", "真实请求消息"),
      contextWindow: contextWindow(), systemPrompt: "system", tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    const { updateMessage } = await import("../core/storage/message");
    updateMessage("m1", { content: "真实请求消X" });
    const level = readContextWaterLevel(S);
    expect(level.used).not.toBe(1234);
  });

  it("WX-4: 窗口变化后旧真实值不可复用", () => {
    recordRequestContext({
      sessionId: S, visibleIds: ["m1"], visibleFingerprint: fingerprint("m1", "真实请求消息"),
      contextWindow: contextWindow() + 1000, systemPrompt: "system", tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    const level = readContextWaterLevel(S);
    expect(level.used).not.toBe(1234);
  });

  it("WX-5: 有界窗口快照（scope=window）即使 id 恰好对齐，也不冒充整会话", () => {
    createMessage({ id: "m2", role: "assistant", content: "第二行", timestamp: 2, status: "done" }, S);
    // 快照 id 与整会话可见集完全一致，但声明自己只是窗口（总数 10 > 2）⇒ 不许 exact
    recordRequestContext({
      sessionId: S,
      visibleIds: ["m1", "m2"],
      visibleFingerprint: messageSetFingerprint([
        { id: "m1", content: "真实请求消息" },
        { id: "m2", content: "第二行" },
      ]),
      visibleScope: "window",
      visibleTotal: 10,
      contextWindow: contextWindow(),
      systemPrompt: "system",
      tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    const level = readContextWaterLevel(S);
    expect(level.used, "窗口快照不许把窗口的 promptTokens 当成整会话水位").not.toBe(1234);
    expect(level.source).not.toBe("exact");
  });

  it("WX-6: 会话 1M 窗口不被其他会话残留的全局 128k 覆盖（真机 140% 假警的根因）", () => {
    const tracker = getTokenTracker();
    tracker.setContextWindow(128_000); // 别的会话/子代理留下的全局值
    tracker.setSessionContextWindow(S, 1_048_576);
    expect(resolveSessionContextWindow(S), "按本会话 loop 登记的 1M 窗口读").toBe(1_048_576);

    recordRequestContext({
      sessionId: S,
      visibleIds: ["m1"],
      visibleFingerprint: fingerprint("m1", "真实请求消息"),
      contextWindow: 1_048_576,
      systemPrompt: "system",
      tools: [],
    });
    recordRequestPromptTokens(S, 1234);
    const level = readContextWaterLevel(S);
    expect(level.source, "同窗口、同可见集才用真实请求值").toBe("exact");
    expect(level.used).toBe(1234);
    expect(level.available, "预算按 1M 算，不再按 115,200 算").toBeGreaterThan(1_000_000);
    expect(level.level, "10% 左右不得报满").toBe(0);
  });
});
