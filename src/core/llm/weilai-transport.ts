/**
 * Weilai API fetch transport.
 *
 * weilaiapi.xyz responds without `Access-Control-Allow-Origin`, so the WebView
 * cannot call it with a normal cross-origin `fetch`. The OpenAI-compatible
 * provider itself is unchanged: while the `@codem/llm-weilaiapi` plugin is
 * active, calls to https://weilaiapi.xyz are routed through the Rust
 * `http_stream` command (a Tauri Channel), which returns a real Response-like
 * stream back to the renderer. Other hosts pass through untouched.
 *
 * The Authorization header (the user's own key) is only forwarded in-memory to
 * the Rust request builder; it is not logged or persisted anywhere here.
 */
import { Channel, invoke } from "@tauri-apps/api/core";

interface WeilaiStreamEvent {
  kind: "start" | "chunk";
  status?: number;
  headers?: Record<string, string>;
  data?: string;
}

interface EventQueue<T> {
  push(value: T): void;
  end(): void;
  fail(error: unknown): void;
  next(): Promise<IteratorResult<T>>;
}

function createEventQueue<T>(): EventQueue<T> {
  const items: T[] = [];
  const waiters: Array<{ resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void }> = [];
  let ended = false;
  let failed = false;
  let failure: unknown;

  const flush = () => {
    while (waiters.length > 0) {
      if (items.length > 0) {
        waiters.shift()!.resolve({ done: false, value: items.shift()! });
      } else if (failed) {
        waiters.shift()!.reject(failure);
      } else if (ended) {
        waiters.shift()!.resolve({ done: true, value: undefined });
      } else {
        break;
      }
    }
  };

  return {
    push(value) {
      if (ended || failed) return;
      items.push(value);
      flush();
    },
    end() {
      if (ended || failed) return;
      ended = true;
      flush();
    },
    fail(error) {
      if (ended || failed) return;
      failed = true;
      failure = error;
      items.length = 0;
      flush();
    },
    next() {
      if (items.length > 0) return Promise.resolve({ done: false, value: items.shift()! });
      if (failed) return Promise.reject(failure);
      if (ended) return Promise.resolve({ done: true, value: undefined });
      return new Promise((resolve, reject) => { waiters.push({ resolve, reject }); });
    },
  };
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === "string" ? value : String(value));
}

export function isWeilaiApiUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && (url.hostname === "weilaiapi.xyz" || url.hostname.endsWith(".weilaiapi.xyz"));
  } catch {
    return false;
  }
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (typeof (headers as Headers).forEach === "function") {
    (headers as Headers).forEach((value, key) => { out[key.toLowerCase()] = value; });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key.toLowerCase()] = value;
  } else {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string") out[key.toLowerCase()] = value;
    }
  }
  return out;
}

function requestId(): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `weilai-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Host-backed fetch implementation for a weilaiapi.xyz URL.
 * Exported so the transport can be exercised without globally replacing fetch.
 */
export async function fetchWeilaiViaHost(url: string, init: RequestInit = {}): Promise<Response> {
  const signal = init.signal ?? undefined;
  if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");

  const queue = createEventQueue<WeilaiStreamEvent>();
  const id = requestId();
  let cancelRequested = false;
  const cancelHost = () => {
    if (cancelRequested) return;
    cancelRequested = true;
    try {
      void invoke("http_stream_cancel", { requestId: id }).catch(() => {});
    } catch { /* the host may be gone */ }
  };
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    signal?.removeEventListener("abort", onAbort);
  };
  const onAbort = () => {
    queue.fail(new DOMException("The operation was aborted.", "AbortError"));
    cancelHost();
    cleanup();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const channel = new Channel<WeilaiStreamEvent>();
  channel.onmessage = (event) => queue.push(event);

  const requestBody = typeof init.body === "string" ? init.body : init.body == null ? null : String(init.body);
  let command: Promise<void>;
  try {
    command = invoke<void>("http_stream", {
      requestId: id,
      url,
      method: init.method ?? "GET",
      headers: headersToRecord(init.headers),
      body: requestBody,
      onEvent: channel,
    });
  } catch (error) {
    cleanup();
    throw toError(error);
  }
  void command.then(
    () => { queue.end(); cleanup(); },
    (error) => { queue.fail(toError(error)); cleanup(); },
  );

  let first: IteratorResult<WeilaiStreamEvent>;
  try {
    first = await queue.next();
  } catch (error) {
    cleanup();
    throw toError(error);
  }
  if (first.done) {
    cleanup();
    throw new Error("HTTP 流代理在返回响应头之前结束");
  }
  if (first.value.kind !== "start") {
    cleanup();
    cancelHost();
    throw new Error("HTTP 流代理返回了意外的首帧");
  }

  const status = first.value.status ?? 200;
  const headers = new Headers(first.value.headers ?? {});
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await queue.next();
        if (next.done) {
          controller.close();
          return;
        }
        if (next.value.kind === "chunk" && typeof next.value.data === "string") {
          controller.enqueue(decodeBase64(next.value.data));
        }
      } catch (error) {
        controller.error(toError(error));
      }
    },
    cancel() {
      cancelHost();
      queue.fail(new DOMException("The operation was aborted.", "AbortError"));
      cleanup();
    },
  });
  return new Response(body, { status, headers });
}

/**
 * Install the scoped fetch shim for the weilaiapi.xyz host. Returns its undo.
 * Safe to call when no Tauri host is present (e.g. plain unit tests).
 */
export function installWeilaiFetchShim(): () => void {
  const g = globalThis as unknown as { fetch?: typeof fetch; __TAURI_INTERNALS__?: unknown };
  if (typeof g.fetch !== "function" || !g.__TAURI_INTERNALS__) return () => {};
  const original = g.fetch;
  const patched: typeof fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    // The provider calls fetch(string, init); Request objects pass through so
    // the shim never needs to consume/apply their body or signal.
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : null;
    if (raw && isWeilaiApiUrl(raw)) return fetchWeilaiViaHost(raw, init);
    return original.call(g, input, init);
  };
  (patched as unknown as { __weilaiApiShim?: boolean }).__weilaiApiShim = true;
  g.fetch = patched;
  return () => {
    if (g.fetch === patched) g.fetch = original;
  };
}
