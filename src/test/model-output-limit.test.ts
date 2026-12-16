/**
 * 输出上限契约（2026-12 根治版）。
 *
 * 旧实现（第 67 波）按模型目录 / 族规则 / 默认值自动塞 max_tokens；动态目录里的
 * 16,384 因此变成了 Opus 5.5 / Gemini 4 的真实请求上限。结果是大文件、长文档任务
 * 被截断，重试/续写再放大成本，且用户无法关闭这个隐藏上限。
 *
 * 新契约：
 *   - 默认不发送 max_tokens；只受模型自身能力限制；
 *   - 只有用户/智能体/槽位显式配置，或 `codem-settings.maxTokens` 全局配置时才发送；
 *   - 模型目录、模型族、硬上限不再参与解析。
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getConfiguredMaxOutputTokens,
  normalizeMaxOutputTokens,
  resolveMaxOutputTokens,
  resolveRequestMaxTokens,
} from "../core/llm/model-output-limit";
import { OpenAICompatibleProvider } from "../core/llm/provider";
import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function seedSettings(settings: Record<string, unknown>): FakeStoragePort {
  const port = createFakeStoragePort({
    seed: { settings: [{ key: "codem-settings", value: JSON.stringify(settings) }] },
  });
  setStoragePort(port);
  return port;
}

function makeProvider(): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    id: "outlim-test",
    name: "Output Limit Test",
    apiKey: "sk-test",
    baseUrl: "https://example.invalid/v1",
    models: [{
      id: "test-model",
      name: "Test Model",
      contextWindow: 128000,
      // 目录里的大值故意与“不发送”对照：它不应该出现在请求里。
      maxOutputTokens: 16384,
      supportsTools: true,
      supportsStreaming: true,
    }],
  });
}

function mockChatCompletion(): any[] {
  const bodies: any[] = [];
  global.fetch = vi.fn(async (_url: any, init?: any) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({
      id: "resp-1",
      choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  return bodies;
}

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("输出上限：默认不限制、显式才发送", () => {
  it("OUTLIM-1: 未配置时不返回上限（不再有 8192 / 16384 兜底）", () => {
    expect(resolveMaxOutputTokens({})).toEqual({ maxTokens: undefined, source: "unset" });
  });

  it("OUTLIM-2: 显式值原样保留，不按模型目录/硬天花板改写", () => {
    expect(resolveMaxOutputTokens({ explicit: 2048 })).toEqual({ maxTokens: 2048, source: "explicit" });
    expect(resolveMaxOutputTokens({ explicit: 999999 })).toEqual({ maxTokens: 999999, source: "explicit" });
  });

  it("OUTLIM-3: 空、0、负数、小数、字符串垃圾都按未配置处理", () => {
    for (const value of [undefined, null, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "", "abc"]) {
      expect(normalizeMaxOutputTokens(value), String(value)).toBeUndefined();
    }
    expect(normalizeMaxOutputTokens("2048")).toBe(2048);
  });

  it("OUTLIM-4: 全局设置生效；显式上限优先于全局设置", () => {
    seedSettings({ maxTokens: 12345 });
    expect(getConfiguredMaxOutputTokens()).toBe(12345);
    expect(resolveRequestMaxTokens()).toBe(12345);
    expect(resolveRequestMaxTokens(2048)).toBe(2048);
  });

  it("OUTLIM-5: 默认 OpenAI 兼容请求不发送 max_tokens；设置后发送全局上限", async () => {
    const provider = makeProvider();
    let bodies = mockChatCompletion();

    seedSettings({});
    await provider.complete({ model: "test-model", messages: [{ role: "user", content: "hi" }] });
    expect(bodies[0], "默认请求里不应出现 max_tokens").not.toHaveProperty("max_tokens");

    bodies = mockChatCompletion();
    seedSettings({ maxTokens: 777 });
    await provider.complete({ model: "test-model", messages: [{ role: "user", content: "hi" }] });
    expect(bodies[0].max_tokens).toBe(777);

    bodies = mockChatCompletion();
    await provider.complete({ model: "test-model", messages: [{ role: "user", content: "hi" }], maxTokens: 321 });
    expect(bodies[0].max_tokens, "调用方显式值应高于全局设置").toBe(321);
  });

  it("OUTLIM-6: 主链路和协议层不再有自动上限兜底", () => {
    const index = read("src/core/llm/index.ts");
    const loop = read("src/core/llm/agentic-loop.ts");
    const protocols = read("src/core/llm/aicodewith-protocols.ts");
    const ollama = read("src/core/llm/ollama-provider.ts");

    expect(index, "getLLMEngine 不能再默认 8192").not.toMatch(/maxTokens:\s*DEFAULT_MAX_OUTPUT_TOKENS/);
    expect(index, "ultra 模式不能再自动抬高 maxOutputTokens").not.toMatch(/explicit:\s*Math\.max\(/);
    expect(loop, "循环配置不能再默认 4096").not.toMatch(/maxOutputTokens:\s*4096/);
    expect(protocols, "Anthropic/Gemini 协议不能再回退 8192").not.toMatch(/request\.maxTokens\s*\?\?\s*8192/);
    expect(ollama, "Ollama 不能再回退 4096").not.toMatch(/request\.maxTokens\s*\?\?\s*4096/);
  });
});

describe("同类问题清查（第 67 波）：静默丢数据", () => {
  it("SAMECLASS-1: 无法解析的流数据行不再被静默丢弃 —— 计数并让参数走「拒绝执行」", () => {
    const provider = read("src/core/llm/provider.ts");
    expect(provider).toContain("droppedStreamLines");
    expect(provider, "丢弃时要计数并给出可读信息").toMatch(/丢弃了 1 行无法解析的流数据/);
    // 两条结束路径（正常结束 / 无 finish_reason 兜底）都要标注"参数可能不完整"
    const marks = provider.match(/arguments may be incomplete/g) || [];
    expect(marks.length).toBeGreaterThanOrEqual(2);
  });

  it("SAMECLASS-2: 因输出上限截断的回复里，工具调用一律**不执行**（第 70 波 fail closed）", () => {
    const loop = read("src/core/llm/agentic-loop.ts");
    expect(loop).toMatch(/finishReason === "length"/);
    expect(loop, "拒绝要带上可操作的指引（分块写入 / 拆小）").toMatch(/buildTruncatedToolCallError/);
    expect(loop).toMatch(/recordLoopStop\(sessionId, "output_truncated"/);
    // 纵深防御：内容型工具在执行之前被拦下
    expect(loop).toMatch(/finishReason === "length" && isContentBearingTool\(name\)/);
  });

  it("SAMECLASS-3: 把已有非空文件写成空 → 结果里必须警告（避免静默清空）", () => {
    const tools = read("src/core/llm/tools.ts");
    expect(tools).toContain("emptiedExisting");
    expect(tools).toMatch(/写成了空/);
    expect(tools, "要带上原文件大小，便于判断损失").toMatch(/existingContent!\.length/);
  });
});
