/**
 * WEILAIAI 传输层判据：weilaiapi.xyz 不返回 CORS 头，渲染层直接 fetch 会被
 * WebView 拦住。插件在启用期间把该 host 的 fetch 路由到 Rust 的流式代理
 * （Tauri Channel），并验证首帧/流式字节/取消与卸载恢复。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: any }>,
  channels: [] as Array<{ onmessage?: (event: any) => void }>,
  invokeImpl: null as null | ((cmd: string, args: any) => Promise<any> | any),
}));

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage?: (event: any) => void;
    constructor() { core.channels.push(this); }
  },
  invoke: async (cmd: string, args: any) => {
    core.calls.push({ cmd, args });
    return core.invokeImpl ? await core.invokeImpl(cmd, args) : undefined;
  },
}));

import { fetchWeilaiViaHost, installWeilaiFetchShim, isWeilaiApiUrl } from "../core/llm/weilai-transport";

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

beforeEach(() => {
  core.calls.length = 0;
  core.channels.length = 0;
  core.invokeImpl = null;
  delete (globalThis as any).__TAURI_INTERNALS__;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as any).__TAURI_INTERNALS__;
});

describe("WEILAI-TRANSPORT", () => {
  it("WEILAI-TRANSPORT-1：只代理 https://weilaiapi.xyz（及其子域），其他 URL 不拦截", () => {
    expect(isWeilaiApiUrl("https://weilaiapi.xyz/v1/models")).toBe(true);
    expect(isWeilaiApiUrl("https://api.weilaiapi.xyz/v1/chat/completions")).toBe(true);
    expect(isWeilaiApiUrl("http://weilaiapi.xyz/v1/models")).toBe(false);
    expect(isWeilaiApiUrl("https://api.openai.com/v1")).toBe(false);
    expect(isWeilaiApiUrl("https://notweilaiapi.xyz/v1")).toBe(false);
    expect(isWeilaiApiUrl("not a url")).toBe(false);
  });

  it("WEILAI-TRANSPORT-2：host 流返回的 start/chunk 重组成 Response，跨 chunk 的 UTF-8 也正确", async () => {
    let streamArgs: any;
    let finish!: () => void;
    const commandDone = new Promise<void>((resolve) => { finish = resolve; });
    core.invokeImpl = (cmd, args) => {
      if (cmd === "http_stream") {
        streamArgs = args;
        return commandDone;
      }
      return true;
    };

    const responsePromise = fetchWeilaiViaHost("https://weilaiapi.xyz/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer sk-test", "content-type": "application/json" },
      body: '{"stream":true}',
    });
    expect(streamArgs).toBeTruthy();
    expect(streamArgs).toMatchObject({
      url: "https://weilaiapi.xyz/v1/chat/completions",
      method: "POST",
      headers: { authorization: "Bearer sk-test", "content-type": "application/json" },
      body: '{"stream":true}',
    });
    expect(streamArgs.onEvent).toBe(core.channels[0]);
    expect(core.calls[0].cmd).toBe("http_stream");

    const channel = core.channels[0];
    channel.onmessage?.({ kind: "start", status: 200, headers: { "content-type": "text/event-stream" } });
    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const bytes = enc.encode("你好OK");
    channel.onmessage?.({ kind: "chunk", data: b64(bytes.slice(0, 4)) });
    channel.onmessage?.({ kind: "chunk", data: b64(bytes.slice(4)) });
    finish();
    expect(await response.text()).toBe("你好OK");
  });

  it("WEILAI-TRANSPORT-3：AbortSignal 触发时通知 Rust 取消，并使响应流以 AbortError 失败", async () => {
    let streamArgs: any;
    core.invokeImpl = (cmd, args) => {
      if (cmd === "http_stream") {
        streamArgs = args;
        return new Promise(() => {}); // page still reading
      }
      if (cmd === "http_stream_cancel") return true;
      return undefined;
    };
    const controller = new AbortController();
    const responsePromise = fetchWeilaiViaHost("https://weilaiapi.xyz/v1/chat/completions", { signal: controller.signal });
    core.channels[0].onmessage?.({ kind: "start", status: 200, headers: {} });
    const response = await responsePromise;
    controller.abort();
    await expect(response.text()).rejects.toMatchObject({ name: "AbortError" });
    expect(streamArgs.requestId).toBeTruthy();
    expect(core.calls.some((c) => c.cmd === "http_stream_cancel" && c.args.requestId === streamArgs.requestId)).toBe(true);
  });

  it("WEILAI-TRANSPORT-4：安装 shim 只改写 Weilai host，卸载后恢复原 fetch", async () => {
    const original = vi.fn(async () => new Response("original", { status: 200 }));
    vi.stubGlobal("fetch", original);
    (globalThis as any).__TAURI_INTERNALS__ = {};
    core.invokeImpl = (cmd, args) => {
      if (cmd === "http_stream") {
        args.onEvent.onmessage?.({ kind: "start", status: 200, headers: {} });
        args.onEvent.onmessage?.({ kind: "chunk", data: b64(enc.encode("from-host")) });
        return Promise.resolve();
      }
      return Promise.resolve(true);
    };
    const restore = installWeilaiFetchShim();
    try {
      const proxied = await fetch("https://weilaiapi.xyz/v1/models");
      expect(await proxied.text()).toBe("from-host");
      expect(original).not.toHaveBeenCalled();
      const other = await fetch("https://example.com/");
      expect(await other.text()).toBe("original");
      expect(original).toHaveBeenCalledOnce();
    } finally {
      restore();
    }
    expect(globalThis.fetch).toBe(original);
  });
});
