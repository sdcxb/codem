/**
 * WS4：启动维护对账「索引是否落后于权威日志」时**不许把日志正文读进渲染进程**。
 *
 * ## 守的形态
 *
 * 老实现 `detectSessionsBehindLog` 为了拿到“日志里有几条”，调用
 * `ensureSessionLogHydrated(sessionId)` —— 于是**一次启动维护就把被扫到的会话的
 * 全部正文常驻**（真机 669 会话 / 267 MB 日志，heap 一度 1 GB）。
 *
 * 新实现分两条路，都不新增驻留：
 * - 已有可信镜像（别处 hydrate 过）⇒ 读镜像里的条数；
 * - 否则 `countSessionLogLiveMessages` 分窗流式数 id（正文一进即弃）。
 *
 * ## 判据（行为，不看源码）
 *
 * 1. **未 hydrate 的会话也能发现落后**（不能因为“没读过”就瞎掉 —— 那正是索引丢光
 *    这种最该发现的形态）；
 * 2. **对账之后读状态仍是 `pending`**：`hydrateSessionLog` 是 `cachedLogMessages` 的
 *    **唯一写入者**，状态没变 = 没有发生全文 hydrate（这是“不驻留”的可断言证据，
 *    而且不依赖对模块导出打桩）；
 * 3. **读失败 ≠ 0**：日志读不出来时不告警“索引落后”（没有可信集合就不许猜），
 *    同时如实留下“日志读不到”的日志，与“日志是空的”分得开。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { getPersistFailures, resetPersistFailures } from "../core/storage/persist-failure";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const SESSION = "sess-ws4-no-hydrate";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;
const files = new Map<string, string>();
const rebuildCalls: string[] = [];
/** 为 true 时所有分窗读取抛错（模拟 IPC / 权限失败） */
let failReads = false;

const jsonlLine = (id: string, content: string, ts: number) =>
  JSON.stringify({ v: 1, id, sessionId: SESSION, role: "user", content, timestamp: ts });

function installFakeFs(seed: string | null): void {
  files.clear();
  failReads = false;
  if (seed !== null) files.set(LOG_PATH, seed);
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null;
        if (cmd === "read_text_window") {
          if (failReads && String(args?.path).includes(SESSION)) throw new Error("IPC 读文件失败");
          return textWindowSlice(files, args);
        }
        if (cmd === "read_file") {
          const p = String(args?.path);
          if (!files.has(p)) throw new Error(`not found: ${p}`);
          return files.get(p);
        }
        if (cmd === "path_exists") return files.has(String(args?.path));
        if (cmd === "write_file") {
          files.set(String(args?.path), String(args?.content ?? ""));
          return null;
        }
        if (cmd === "delete_file") {
          files.delete(String(args?.path));
          return null;
        }
        if (cmd === "list_directory") {
          const p = String(args?.path);
          const prefix = p.endsWith("/") || p.endsWith("\\") ? p : `${p}/`;
          return [...files.keys()]
            .filter((f) => f.startsWith(prefix))
            .map((f) => ({ name: f.slice(prefix.length), path: f, isDirectory: false }));
        }
        return null;
      },
    },
  };
}

let port: FakeStoragePort;

async function installPort(opts: { indexRows: number }): Promise<void> {
  port = createFakeStoragePort({
    seed: {
      sessions: [
        { id: SESSION, project_id: "p1", title: "对账会话", created_at: 1, last_message_at: 2, message_count: 0 },
      ],
      messages: [],
    },
  });
  const data = port.data as unknown as {
    command?: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>;
  };
  data.command = async (cmd: string, params?: Record<string, unknown>) => {
    if (cmd === "messages.count")
      return { count: opts.indexRows, hidden: 0, total: opts.indexRows, visible: opts.indexRows };
    /*
     * R3：重建改成逐会话流式（`messages.upsert_index`），把流式写入记成
     * 「真的按会话重建过」的证据；整批命令保留给仍走它的旧路径。
     */
    if (cmd === "messages.upsert_index") {
      rebuildCalls.push(String((params as { session_id?: string })?.session_id ?? "?"));
      return { written: 1 };
    }
    if (cmd === "messages.rebuild_index") {
      rebuildCalls.push(String((params as { sessions?: Array<{ id?: string }> })?.sessions?.[0]?.id ?? "?"));
      return { index_message_count: 3, messages: 3, sessions: 1, tool_calls: 0 };
    }
    if (cmd === "messages.delete") return { written: 0 };
    if (cmd === "sessions.upsert") return { written: 1 };
    if (cmd === "integrity_check") return { ok: true, detail: "ok" };
    if (cmd === "crud.list") return { items: [], has_more: false };
    return {};
  };
  await port.config.warmup();
  setStoragePort(port);
}

const loggedLines: string[] = [];

beforeEach(async () => {
  resetPersistFailures();
  rebuildCalls.length = 0;
  loggedLines.length = 0;
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    loggedLines.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    loggedLines.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const msgMod = await import("../core/storage/message");
  msgMod.clearSessionLogCache();
  msgMod.__resetSessionLogReadFailuresForTests();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache?.();
});

afterEach(() => {
  setStoragePort(null);
  resetPersistFailures();
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
});

describe("WS4-NH：对账不 hydrate（正文不驻留）", () => {
  it("NH-1: 未 hydrate 的会话照样能发现落后，且**维护后仍是 pending**（没有全文 hydrate）", async () => {
    installFakeFs([jsonlLine("m1", "一", 1), jsonlLine("m2", "二", 2), jsonlLine("m3", "三", 3)].join("\n"));
    await installPort({ indexRows: 1 });

    const msgMod = await import("../core/storage/message");
    expect(msgMod.sessionLogReadState(SESSION), "夹具前提：日志没被读过").toBe("pending");
    expect(msgMod.logLiveMessageCount(SESSION)).toBeNull();

    const { runDatabaseMaintenance } = await import("../core/storage/maintenance");
    const result = await runDatabaseMaintenance();

    expect(loggedLines.join("\n"), "索引落后必须被发现（不能因为没 hydrate 就瞎掉）").toMatch(
      /索引落后于权威日志/,
    );
    expect(loggedLines.join("\n"), "日志里要写清数字").toMatch(/索引 1 < 日志 3/);
    expect(rebuildCalls, "发现之后必须真的逐会话重建").toContain(SESSION);
    expect(typeof result.repairedBehindMessages).toBe("number");

    /**
     * ★ 核心判据：`hydrateSessionLog` 是 `cachedLogMessages` 的**唯一写入者**。
     * 状态仍是 pending、条数仍是 null ⇒ 对账**没有**把日志正文读进渲染进程。
     */
    expect(
      msgMod.sessionLogReadState(SESSION),
      "对账后仍是 pending ⇒ 没有发生全文 hydrate（正文未驻留）",
    ).toBe("pending");
    expect(msgMod.logLiveMessageCount(SESSION), "镜像里不该出现这个会话").toBeNull();

    // 再跑一次也不许把它“顺手” hydrate 回来
    await runDatabaseMaintenance();
    expect(msgMod.sessionLogReadState(SESSION), "重复维护同样不 hydrate").toBe("pending");
  });

  it("NH-2: 已 hydrate 的会话走镜像计数（不再发起读，状态不变）", async () => {
    installFakeFs([jsonlLine("m1", "一", 1), jsonlLine("m2", "二", 2), jsonlLine("m3", "三", 3)].join("\n"));
    await installPort({ indexRows: 1 });

    const msgMod = await import("../core/storage/message");
    await msgMod.hydrateSessionLog(SESSION);
    expect(msgMod.sessionLogReadState(SESSION)).toBe("hydrated");
    expect(msgMod.logLiveMessageCount(SESSION)).toBe(3);

    const { runDatabaseMaintenance } = await import("../core/storage/maintenance");
    await runDatabaseMaintenance();

    expect(loggedLines.join("\n")).toMatch(/索引 1 < 日志 3/);
    expect(msgMod.sessionLogReadState(SESSION), "已有镜像不该被这次对账破坏").toBe("hydrated");
    expect(msgMod.logLiveMessageCount(SESSION)).toBe(3);
  });

  it("NH-3: 日志读失败 ⇒ 不告警落后；读不到 ≠ 0（三态，且不伪造 hydrate/failed）", async () => {
    installFakeFs([jsonlLine("m1", "一", 1)].join("\n"));
    await installPort({ indexRows: 0 });
    failReads = true;

    const msgMod = await import("../core/storage/message");
    msgMod.clearSessionLogCache();
    msgMod.__resetSessionLogReadFailuresForTests();
    expect(msgMod.sessionLogReadState(SESSION)).toBe("pending");

    const { runDatabaseMaintenance } = await import("../core/storage/maintenance");
    await runDatabaseMaintenance();

    expect(
      loggedLines.join("\n"),
      "读不到日志就不该猜“索引落后”（那会把读失败伪造成数据结论）",
    ).not.toMatch(/索引落后于权威日志/);
    expect(
      getPersistFailures().map((f) => f.area),
      "不许多年不变地走上报通道",
    ).not.toContain("maintenance.indexBehindLog");
    expect(
      loggedLines.join("\n"),
      "必须如实留下“日志读不到”（与“日志是空的”分得开）",
    ).toMatch(/日志读不到/);

    /**
     * 三态的第二层：计数 API 自己给出 `readable:false`；而 message.ts 的读状态
     * 仍是 pending —— 维护**没有**为了对账去 hydrate，也没有把失败塞进别人的状态里。
     */
    const jsonl = await import("../core/storage/session-jsonl");
    const counted = await jsonl.countSessionLogLiveMessages(SESSION);
    expect(counted.readable, "读失败必须是 readable:false，不是 0 条").toBe(false);
    expect(msgMod.sessionLogReadState(SESSION)).toBe("pending");
  });
});
