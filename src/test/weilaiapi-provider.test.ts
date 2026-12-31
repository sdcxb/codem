/**
 * Weilai API 接入判据：
 * 1. 静态/动态模型元数据来自官方 OpenCode 说明，线上 /v1/models 是账号可用性的权威来源；
 * 2. 一个 Weilai API Key 的模型归属优先于 gpt 等内置前缀；
 * 3. 请求使用 OpenAI Chat Completions，带 store:false（由官方配置要求）；
 * 4. 插件不内置任何 API Key；Key 由用户在设置页输入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createSettingsMock } from "./settings-mock";

const state: {
  settings: any;
  dynamic: Record<string, Array<{ id: string; name: string }>>;
} = { settings: { providers: [] }, dynamic: {} };

vi.mock("../core/storage/settings", () => ({
  ...createSettingsMock(),
  getSettingJSON: () => state.settings,
}));

vi.mock("../core/llm/model-catalog", () => ({
  getMergedDynamicModels: () => state.dynamic,
}));

import { WEILAIAPI_MODELS, WEILAIAPI_MODEL_METADATA, WEILAIAPI_CHANNELS } from "../core/llm/weilaiapi-catalog";
import { llmWeilaiapiProvider, WeilaiApiProvider } from "../core/provider/llm-weilaiapi-provider";
import { getConfiguredApiModels, getFirstConfiguredModel, resolveProviderForModel } from "../core/model-config";

function defaults(providers: any[], dynamic: Record<string, Array<{ id: string; name: string }>> = {}) {
  state.settings = { providers };
  state.dynamic = dynamic;
}

const enc = new TextEncoder();
function sse(frames: string[]) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(frames.join("\n\n") + "\n\n"));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("WEILAIAI 模型目录与设置", () => {
  it("静态目录含线上已验证的 9 个模型，并保留官方上下文/输出上限", () => {
    expect(WEILAIAPI_MODELS.length).toBe(9);
    expect(WEILAIAPI_MODELS.map((m) => m.id)).toEqual([
      "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol",
      "gpt-6-astra", "gpt-6-sol", "gpt-5.6-terra", "codex-auto-review",
    ]);
    const astra = WEILAIAPI_MODELS.find((m) => m.id === "gpt-6.3-astra")!;
    expect(astra).toMatchObject({ name: "GPT-6.3 Astra", contextWindow: 1050000, maxOutputTokens: 128000, supportsTools: true, supportsStreaming: true, inputModalities: ["text", "image"] });
    expect(WEILAIAPI_MODEL_METADATA.get("gpt-6.1-terra")?.efforts).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(WEILAIAPI_MODEL_METADATA.get("gpt-5.4-mini")?.contextWindow).toBe(400000);
  });

  it("设置页有 Weilai API 供应商卡片，且目录源码不含真实 Key", () => {
    const settingsSrc = readFileSync("src/components/SettingsPanel.tsx", "utf8");
    for (const channel of WEILAIAPI_CHANNELS) expect(settingsSrc).toContain(`id: "${channel.id}"`);
    expect(settingsSrc).toContain("https://weilaiapi.xyz/v1");
    const catalogSrc = readFileSync("src/core/llm/weilaiapi-catalog.ts", "utf8");
    const providerSrc = readFileSync("src/core/provider/llm-weilaiapi-provider.ts", "utf8");
    expect(/sk-[A-Za-z0-9]{20,}/.test(catalogSrc + providerSrc)).toBe(false);
    const yaml = readFileSync("config/codem.base.yml", "utf8");
    expect(yaml).toMatch(/- id: llm-weilaiapi\r?\n\s+name: '@codem\/llm-weilaiapi'\r?\n\s+inject: \[llm\]/);
    const registrySrc = readFileSync("src/core/plugin-loader/builtin-registry.ts", "utf8");
    expect(registrySrc).toContain("@codem/llm-weilaiapi");
    expect(registrySrc).toContain("llmWeilaiapiProvider");
    expect(readFileSync("src/core/provider/plugin-registry-provider.ts", "utf8")).toContain("@codem/llm-weilaiapi");
  });

  it("llmWeilaiapiProvider 把 WeilaiApiProvider 注册到 llm 服务并可清理", () => {
    const registered: Array<[string, unknown]> = [];
    const dispose = vi.fn();
    const ctx: any = {
      get(name: string) {
        if (name === "llm") return { registerProvider(id: string, provider: unknown) { registered.push([id, provider]); return dispose; } };
        return undefined;
      },
      provide() {},
    };
    const cleanup = llmWeilaiapiProvider(ctx);
    expect(registered.map(([id]) => id)).toEqual(WEILAIAPI_CHANNELS.map((channel) => channel.id));
    expect(registered.every(([, provider]) => provider instanceof WeilaiApiProvider)).toBe(true);
    expect(typeof cleanup).toBe("function");
    cleanup?.();
    expect(dispose).toHaveBeenCalledTimes(WEILAIAPI_CHANNELS.length);
  });

  it("插件启用时安装 weilaiapi.xyz 的 fetch shim，卸载后恢复；Rust 流代理命令已登记", () => {
    const originalFetch = vi.fn(async () => new Response("original", { status: 200 }));
    vi.stubGlobal("fetch", originalFetch);
    (globalThis as any).__TAURI_INTERNALS__ = {};
    try {
      const ctx: any = {
        get(name: string) { return name === "llm" ? { registerProvider() { return () => {}; } } : undefined; },
        provide() {},
      };
      const cleanup = llmWeilaiapiProvider(ctx);
      expect(globalThis.fetch).not.toBe(originalFetch);
      cleanup?.();
      expect(globalThis.fetch).toBe(originalFetch);
    } finally {
      delete (globalThis as any).__TAURI_INTERNALS__;
    }
    const libSrc = readFileSync("src-tauri/src/lib.rs", "utf8");
    expect(libSrc).toContain("http_stream::http_stream,");
    expect(libSrc).toContain("http_stream::http_stream_cancel,");
    expect(libSrc).toContain("http_stream::HttpStreamState::default()");
    expect(readFileSync("src-tauri/src/http_stream.rs", "utf8")).toContain("pub async fn http_stream(");
  });
});

describe("WEILAIAI 模型归属与选择", () => {
  it("同一个 gpt-6.3-astra 配了 Weilai API key 时归 weilaiapi，不被 openai 前缀抢走", () => {
    defaults([
      { id: "openai", apiKey: "sk-openai-test", baseUrl: "https://api.openai.com/v1" },
      { id: "weilaiapi", apiKey: "sk-weilai-test", baseUrl: "https://weilaiapi.xyz/v1" },
    ]);
    expect(resolveProviderForModel("gpt-6.3-astra")).toBe("weilaiapi");
    expect(resolveProviderForModel("gpt-4o")).toBe("openai");
    expect(getConfiguredApiModels().some((m) => m.id === "gpt-6.3-astra" && m.providerId === "weilaiapi")).toBe(true);
  });

  it("没配 Weilai API key 时仍走原生 OpenAI 前缀", () => {
    defaults([
      { id: "openai", apiKey: "sk-openai-test", baseUrl: "https://api.openai.com/v1" },
      { id: "weilaiapi", apiKey: "", baseUrl: "https://weilaiapi.xyz/v1" },
    ]);
    expect(resolveProviderForModel("gpt-6.3-astra")).toBe("openai");
    expect(getConfiguredApiModels().some((m) => m.providerId === "weilaiapi")).toBe(false);
  });

  it("配置了 Weilai API key 时默认模型来自 weilaiapi，而不是空回退到 mimo", () => {
    defaults([{ id: "weilaiapi", apiKey: "sk-weilai-test", baseUrl: "https://weilaiapi.xyz/v1" }]);
    expect(getFirstConfiguredModel()).toEqual({ model: "gpt-6.3-astra", provider: "weilaiapi" });
  });

  it("动态目录里的 Weilai API 模型可以按 provider 正确归属", () => {
    defaults(
      [{ id: "weilaiapi", apiKey: "sk-weilai-test", baseUrl: "https://weilaiapi.xyz/v1" }],
      { weilaiapi: [{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra" }, { id: "future-model", name: "Future Model" }] },
    );
    expect(resolveProviderForModel("future-model")).toBe("weilaiapi");
    expect(getConfiguredApiModels().find((m) => m.id === "future-model")?.providerId).toBe("weilaiapi");
  });

  it("每个 Weilai 服务商分组有独立 provider id，已配多个 Key 时各自模型归对应分组", () => {
    defaults(
      [
        { id: "openai", apiKey: "sk-native-openai", baseUrl: "https://api.openai.com/v1" },
        { id: "anthropic", apiKey: "sk-native-anthropic", baseUrl: "https://api.anthropic.com/v1" },
        { id: "weilaiapi", apiKey: "sk-weilai-openai", baseUrl: "https://weilaiapi.xyz/v1" },
        { id: "weilaiapi-anthropic", apiKey: "sk-weilai-anthropic", baseUrl: "https://api.weilaiapi.xyz/v1" },
        { id: "weilaiapi-deepseek", apiKey: "sk-weilai-deepseek", baseUrl: "https://api.weilaiapi.xyz/v1" },
        { id: "weilaiapi-kimi", apiKey: "sk-weilai-kimi", baseUrl: "https://api.weilaiapi.xyz/v1" },
      ],
      {
        weilaiapi: [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" }],
        "weilaiapi-anthropic": [{ id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" }],
        "weilaiapi-deepseek": [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }],
        "weilaiapi-kimi": [{ id: "kimi-k3", name: "Kimi K3" }],
      },
    );
    expect(resolveProviderForModel("gpt-6.3-astra")).toBe("weilaiapi");
    expect(resolveProviderForModel("claude-sonnet-5-6")).toBe("weilaiapi-anthropic");
    expect(resolveProviderForModel("deepseek-v4.1-flash")).toBe("weilaiapi-deepseek");
    expect(resolveProviderForModel("kimi-k3")).toBe("weilaiapi-kimi");
    const models = getConfiguredApiModels();
    expect(models.find((m) => m.id === "claude-sonnet-5-6")?.providerId).toBe("weilaiapi-anthropic");
    expect(models.find((m) => m.id === "deepseek-v4.1-flash")?.providerId).toBe("weilaiapi-deepseek");
    expect(models.find((m) => m.id === "kimi-k3")?.providerId).toBe("weilaiapi-kimi");
  });

  it("只配 Weilai 分组 Key 时，刷新前也能按模型族归到对应分组而不误走原生供应商", () => {
    defaults([
      { id: "anthropic", apiKey: "sk-native-anthropic", baseUrl: "https://api.anthropic.com/v1" },
      { id: "weilaiapi-anthropic", apiKey: "sk-weilai-anthropic", baseUrl: "https://api.weilaiapi.xyz/v1" },
      { id: "weilaiapi-deepseek", apiKey: "sk-weilai-deepseek", baseUrl: "https://api.weilaiapi.xyz/v1" },
    ]);
    expect(resolveProviderForModel("claude-sonnet-5-6")).toBe("weilaiapi-anthropic");
    expect(resolveProviderForModel("claude-opus-5")).toBe("weilaiapi-anthropic");
    expect(resolveProviderForModel("deepseek-v4.1-flash")).toBe("weilaiapi-deepseek");
    expect(getConfiguredApiModels().some((m) => m.id === "claude-sonnet-5-6" && m.providerId === "weilaiapi-anthropic")).toBe(true);
    expect(getConfiguredApiModels().some((m) => m.id === "deepseek-v4.1-flash" && m.providerId === "weilaiapi-deepseek")).toBe(true);
  });
});

describe("WEILAIAI 线上目录与请求", () => {
  it("fetchModelsFromServer 用 /v1/models 结果并保留官方元数据，listModels 不再显示已下架模型", async () => {
    const mock = vi.fn(async (url: string) => {
      expect(url).toBe("https://weilaiapi.xyz/v1/models");
      return new Response(JSON.stringify({ data: [
        { id: "gpt-6.3-astra", display_name: "GPT-6.3 Astra" },
        { id: "gpt-6.2-sol", display_name: "GPT-6.2 Sol" },
        { id: "gpt-5.4-mini", display_name: "gpt-5.4-mini" },
        { id: "codex-auto-review", display_name: "Codex Auto Review" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", mock);
    const provider = new WeilaiApiProvider({
      id: "weilaiapi", name: "Weilai API", baseUrl: "https://weilaiapi.xyz/v1", apiKey: "sk-weilai-test", models: WEILAIAPI_MODELS,
    });
    const fetched = await provider.fetchModelsFromServer();
    expect(fetched.map((m) => m.id)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.4-mini", "codex-auto-review"]);
    expect(fetched.find((m) => m.id === "gpt-6.3-astra")).toMatchObject({ name: "GPT-6.3 Astra", contextWindow: 1050000, maxOutputTokens: 128000, inputModalities: ["text", "image"] });
    // Even a remote model outside the static fallback gets the official name/limits.
    expect(fetched.find((m) => m.id === "gpt-5.4-mini")).toMatchObject({ name: "GPT-5.4 Mini", contextWindow: 400000, maxOutputTokens: 128000 });
    expect((await provider.listModels()).map((m) => m.id)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.4-mini", "codex-auto-review"]);
    expect(mock).toHaveBeenCalledOnce();
  });

  it("国产 key 的 /v1/models 会刷新为 DeepSeek 模型目录，过滤 search/fetch 并应用元数据", async () => {
    const mock = vi.fn(async (url: string) => {
      expect(url).toBe("https://api.weilaiapi.xyz/v1/models");
      return new Response(JSON.stringify({ data: [
        { id: "deepseek-fetch", display_name: "deepseek-fetch" },
        { id: "deepseek-flash", display_name: "deepseek-flash" },
        { id: "deepseek-search", display_name: "deepseek-search" },
        { id: "deepseek-v4-pro", display_name: "deepseek-v4-pro" },
        { id: "deepseek-v4.1-flash", display_name: "deepseek-v4.1-flash" },
        { id: "deepseek-v4.1-flash-1017", display_name: "deepseek-v4.1-flash-1017" },
        { id: "deepseek-v4.1-flash-1214", display_name: "deepseek-v4.1-flash-1214" },
        { id: "kimi-k2.5", display_name: "kimi-k2.5" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", mock);
    const provider = new WeilaiApiProvider({
      id: "weilaiapi", name: "Weilai API", baseUrl: "https://api.weilaiapi.xyz/v1", apiKey: "sk-weilai-domestic-test", models: WEILAIAPI_MODELS,
    });
    const fetched = await provider.fetchModelsFromServer();
    expect(fetched.map((m) => m.id)).toEqual([
      "deepseek-flash", "deepseek-v4-pro", "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1214", "kimi-k2.5",
    ]);
    expect(fetched.find((m) => m.id === "deepseek-v4.1-flash")).toMatchObject({
      name: "DeepSeek V4.1 Flash", contextWindow: 1048576, maxOutputTokens: 384000,
    });
    expect((await provider.listModels()).map((m) => m.id)).not.toContain("deepseek-search");
    expect((await provider.listModels()).some((m) => m.id === "kimi-k2.5")).toBe(true);
  });

  it("Anthropic key 的 /v1/models 会刷新为 Claude 模型目录，并可复用同一 OpenAI 兼容 Provider", async () => {
    const mock = vi.fn(async (url: string) => {
      expect(url).toBe("https://api.weilaiapi.xyz/v1/models");
      return new Response(JSON.stringify({ data: [
        { id: "claude-sonnet-5-6", display_name: "claude-sonnet-5-6" },
        { id: "claude-fable-5-2", display_name: "claude-fable-5-2" },
        { id: "claude-opus-5-6", display_name: "claude-opus-5-6" },
        { id: "claude-opus-5", display_name: "claude-opus-5" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", mock);
    const provider = new WeilaiApiProvider({
      id: "weilaiapi", name: "Weilai API", baseUrl: "https://api.weilaiapi.xyz/v1", apiKey: "sk-weilai-anthropic-test", models: WEILAIAPI_MODELS,
    });
    const fetched = await provider.fetchModelsFromServer();
    expect(fetched.map((m) => m.id)).toEqual(["claude-sonnet-5-6", "claude-fable-5-2", "claude-opus-5-6", "claude-opus-5"]);
    expect(fetched.find((m) => m.id === "claude-sonnet-5-6")).toMatchObject({
      name: "Claude Sonnet 5.6", contextWindow: 1000000, maxOutputTokens: 128000, inputModalities: ["text", "image"],
    });
    expect(fetched.find((m) => m.id === "claude-fable-5-2")).toMatchObject({ name: "Claude Fable 5.2", contextWindow: 1000000, maxOutputTokens: 128000 });
    expect((await provider.listModels()).some((m) => m.id === "claude-opus-5")).toBe(true);
  });

  it("请求发往 /chat/completions 并带 store:false、reasoning_effort、max_tokens 和工具", async () => {
    const bodies: any[] = [];
    const mock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://weilaiapi.xyz/v1/chat/completions");
      bodies.push(JSON.parse(String(init?.body)));
      return sse([
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        "data: [DONE]",
      ]);
    });
    vi.stubGlobal("fetch", mock);
    const provider = new WeilaiApiProvider({
      id: "weilaiapi", name: "Weilai API", baseUrl: "https://weilaiapi.xyz/v1", apiKey: "sk-weilai-test", models: WEILAIAPI_MODELS,
    });
    for await (const _ of provider.stream({
      model: "gpt-6.3-astra",
      messages: [{ id: "u1", role: "user", content: "hello" }],
      tools: [{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } }],
      maxTokens: 128000,
      reasoningEffort: "high",
    } as any)) { /* consume */ }
    expect(mock).toHaveBeenCalledOnce();
    expect(bodies[0]).toMatchObject({ model: "gpt-6.3-astra", stream: true, store: false, max_tokens: 128000, reasoning_effort: "high" });
    expect(bodies[0].tools[0].function.name).toBe("read");
    expect(typeof bodies[0].messages).toBe("object");
  });

  it("新的 Weilai 分组 provider 也使用 store:false 的同一 OpenAI 兼容请求", async () => {
    const bodies: any[] = [];
    const mock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return sse([
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}',
        "data: [DONE]",
      ]);
    });
    vi.stubGlobal("fetch", mock);
    const provider = new WeilaiApiProvider({
      id: "weilaiapi-anthropic", name: "Weilai API · Anthropic", baseUrl: "https://weilaiapi.xyz/v1",
      apiKey: "sk-weilai-anthropic-test", models: [],
    });
    for await (const _event of provider.stream({
      model: "claude-sonnet-5-6",
      messages: [{ id: "u1", role: "user", content: "hello" }],
      reasoningEffort: "high",
    } as any)) { /* consume */ }
    expect(bodies[0]).toMatchObject({ model: "claude-sonnet-5-6", stream: true, store: false, reasoning_effort: "high" });
    // Weilai 的 Claude 分组会在 /chat/completions 拒绝非默认 temperature（实报 400）。
    expect(bodies[0].temperature).toBeUndefined();
  });

  it("Weilai Anthropic 分组的非流式 complete 同样省略 temperature", async () => {
    let body: any;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: "chatcmpl-weilai-test",
        choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const provider = new WeilaiApiProvider({
      id: "weilaiapi-anthropic", name: "Weilai API · Anthropic", baseUrl: "https://api.weilaiapi.xyz/v1",
      apiKey: "sk-weilai-anthropic-test", models: [],
    });
    const result = await provider.complete({
      model: "claude-sonnet-5-6",
      messages: [{ id: "u1", role: "user", content: "hello" }],
    } as any);
    expect(result.content).toBe("OK");
    expect(body).toMatchObject({ model: "claude-sonnet-5-6", stream: false, store: false });
    expect(body.temperature).toBeUndefined();
  });
});
