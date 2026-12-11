/**
 * 2026-12（剩余 P0 维护 OOM 路径）：**索引裁剪 / 日志回填必须串行且有会话大小上限**。
 *
 * ## 缺陷形态（独立审计）
 *
 * - 裁剪原先一次**并发**发起最多 20 个会话的 `ensureLoaded`；
 * - 回填原先一次并发发起最多 `maxSessions`（默认 8）个会话的 `ensureLoaded`，随后对每个
 *   `listMessages(sessionId)` **整份**读。
 *
 * 单会话镜像本就可能有几十 MB，20 个并发 = 瞬时把维护链内存顶到 GB 级；
 * 而几万条的会话仅为了"裁旧索引 / 补日志"就要整份载入渲染进程 —— 与"维护让路给回合"冲突。
 *
 * ## 判据
 *
 * | # | 判据 |
 * |---|---|
 * | MAINT-CAP-1 | 裁剪：`message_count` 超上限的会话**在载入之前**跳过，显式计数 + 日志 |
 * | MAINT-CAP-2 | 裁剪：任意时刻最多一个会话在加载（串行），超大会话连 `ensureLoaded` 都不发 |
 * | MAINT-CAP-3 | 回填：超大会话在 `listMessages` 之前跳过，显式计数 + 日志 |
 * | MAINT-CAP-4 | 回填：镜像就绪按会话串行触发（任意时刻最多一个在加载） |
 * | MAINT-CAP-5 | 反向对照：上限内的会话照常被处理（跳过只针对超大会话） |
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const files = new Map<string, string>();

/** 与 `backfill-sweep-bounded.test.ts` 逐条对齐的 Tauri 文件桩（回填写 JSONL 需要） */
function installTauri(): void {
  const stub = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return "C:\\appdata\\";
        if (cmd === "storage_info") {
          return { engine: "rust", path: "C:\\appdata\\codem-db-rust.bin", exists: true, standard: true, reason: null };
        }
        if (cmd === "write_file") {
          files.set(args.path as string, args.content as string);
          return undefined;
        }
        if (cmd === "append_file") {
          files.set(args.path as string, (files.get(args.path as string) ?? "") + (args.content as string) + "\n");
          return undefined;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          if (!files.has(args.path as string)) throw new Error("no such file");
          return files.get(args.path as string);
        }
        if (cmd === "exists" || cmd === "path_exists") return files.has(args.path as string);
        if (cmd === "list_directory") {
          const prefix = String(args.path ?? "");
          const norm = (s: string) => s.replace(/[\\/]+$/, "");
          const want = norm(prefix);
          const seen = new Set<string>();
          const out: Array<{ name: string; path: string; isDirectory: boolean }> = [];
          for (const key of files.keys()) {
            const idx = Math.max(key.lastIndexOf("\\"), key.lastIndexOf("/"));
            if (idx < 0) continue;
            if (norm(key.slice(0, idx)) !== want) continue;
            const name = key.slice(idx + 1);
            if (seen.has(name)) continue;
            seen.add(name);
            out.push({ name, path: key, isDirectory: false });
          }
          return out;
        }
        return undefined;
      },
    },
  };
  (window as any).__TAURI__ = stub;
  (globalThis as any).__TAURI__ = stub;
}

/** 等 `sessions` 域镜像就绪（清单从 `domainReadMany("sessions")` 来） */
async function waitForSessionsDomain(): Promise<void> {
  const { domainEnsureLoaded } = await import("../core/storage/domain-store");
  await new Promise<void>((resolve) => {
    domainEnsureLoaded("sessions", () => resolve());
    setTimeout(resolve, 50);
  });
}

/** 记录 ensureLoaded 的**并发峰值**与被加载的会话（证明串行 + 超大会话未被触发） */
function instrumentMirror(port: any): { loaded: string[]; loadedUnique: () => string[]; maxInFlight: () => number } {
  const mirror = port.messages;
  const original = mirror.ensureLoaded.bind(mirror);
  const loaded: string[] = [];
  /**
   * ⚠️ 按**会话 id 集合**算并发，而不是按调用次数：
   * `waitForMessageMirrors` 会先 `ensureLoaded(sid)` 触发、`waitForSessionMirror` 再对同一
   * sid 挂回调（同一会话的两次调用），按次数算会恒等于 2 —— 那是帮助函数的结构，不是并发。
   */
  const inFlightSessions = new Set<string>();
  let maxInFlight = 0;
  mirror.ensureLoaded = (sid: string, cb?: () => void) => {
    loaded.push(sid);
    inFlightSessions.add(sid);
    maxInFlight = Math.max(maxInFlight, inFlightSessions.size);
    original(sid, () => {
      inFlightSessions.delete(sid);
      cb?.();
    });
  };
  return {
    loaded,
    loadedUnique: () => [...new Set(loaded)],
    maxInFlight: () => maxInFlight,
  };
}

function seedSessions() {
  return [
    { id: "huge", project_id: "", title: "超大会话", created_at: 1, last_message_at: 2, message_count: 6000, pinned: 0 },
    { id: "s1", project_id: "", title: "小1", created_at: 2, last_message_at: 3, message_count: 10, pinned: 0 },
    { id: "s2", project_id: "", title: "小2", created_at: 3, last_message_at: 4, message_count: 10, pinned: 0 },
  ];
}

function seedMessages() {
  return ["s1", "s2"].flatMap((sid) => [
    { id: `${sid}-m1`, session_id: sid, role: "user", content: "第一条", timestamp: 100, hidden: 0, trimmed: 0 },
    { id: `${sid}-m2`, session_id: sid, role: "assistant", content: "第二条", timestamp: 200, hidden: 0, trimmed: 0 },
  ]);
}

let logged: string[] = [];

beforeEach(() => {
  files.clear();
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    logged.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    logged.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("索引裁剪：超大会话跳过 + 串行加载（2026-12 剩余 P0）", () => {
  it("MAINT-CAP-1/2/5: 超大会话不触发 ensureLoaded，上限内会话串行处理", async () => {
    installTauri();
    const { createFakeStoragePort } = await import("./fake-storage-port");
    const { setStoragePort } = await import("../core/storage/port");
    const port = createFakeStoragePort({
      asyncLoad: true,
      seed: { sessions: seedSessions(), messages: [] },
    });
    setStoragePort(port);
    await waitForSessionsDomain();

    const probe = instrumentMirror(port);
    const { trimIndexedMessages } = await import("../core/storage/message");
    const out = await trimIndexedMessages({ keepPerSession: 1 });

    expect(out.skippedOversized, "超大会话必须显式计数（不是『没有可裁的』）").toBe(1);
    expect(out.deferredCandidates, "两个上限内候选都处理了，没有推迟").toBe(0);
    expect(probe.loaded, "超大会话连 ensureLoaded 都不许发").not.toContain("huge");
    expect(probe.loadedUnique().sort(), "上限内的两个会话仍要处理（跳过只针对超大会话）").toEqual(["s1", "s2"]);
    expect(probe.maxInFlight(), "裁剪必须串行：任意时刻最多一个会话在加载").toBe(1);
    expect(
      logged.some((l) => l.includes("超大会话") && l.includes("5000")),
      "跳过必须打『超大会话』日志（不许静默）",
    ).toBe(true);
  });
});

describe("日志回填：超大会话跳过 + 串行加载（2026-12 剩余 P0）", () => {
  it("MAINT-CAP-3/4/5: 超大会话不 listMessages，镜像按会话串行就绪，上限内会话照常回填", async () => {
    installTauri();
    const { createFakeStoragePort } = await import("./fake-storage-port");
    const { setStoragePort } = await import("../core/storage/port");
    const port = createFakeStoragePort({
      asyncLoad: true,
      seed: { sessions: seedSessions(), messages: seedMessages() },
    });
    setStoragePort(port);
    await waitForSessionsDomain();

    const probe = instrumentMirror(port);
    const { backfillAllSessions } = await import("../core/storage/session-log-bridge");
    const out = await backfillAllSessions({ mirrorWaitMs: 2000 });

    expect(out.skippedOversized, "超大会话必须显式计数（不是『回填 0 条』）").toBe(1);
    expect(out.backfilled, "两个小会话各 2 条 ⇒ 4 条（上限内的照常回填）").toBe(4);
    expect(out.deferredSessions, "没有名额推迟").toBe(0);
    expect(probe.loaded, "超大会话连 ensureLoaded 都不许发").not.toContain("huge");
    expect(probe.maxInFlight(), "回填必须串行：任意时刻最多一个会话在加载").toBe(1);
    expect(
      logged.some((l) => l.includes("超大会话") && l.includes("5000")),
      "跳过必须打『超大会话』日志（不许静默）",
    ).toBe(true);
    const logFiles = [...files.keys()].filter((k) => k.endsWith(".jsonl"));
    expect(logFiles, "上限内的会话日志必须真的被建出来").toHaveLength(2);
  });
});
