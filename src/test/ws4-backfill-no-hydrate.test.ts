/**
 * WS4：启动维护的**回填**不再把"从未打开过"的会话日志读进渲染进程。
 *
 * ## 守的形态
 *
 * `session-log-bridge.ts::backfillAllSessions` 原来在每个回填成功的会话后面
 * `await hydrateSessionLog(sessionId)`（"读路径立刻就能合并出完整历史"）。
 * 但回填写进日志的每一行都来自 `listMessages`（索引）——索引本来就有这些行，
 * 不 hydrate 也能读到同一个集合；而代价是每次启动最多
 * `DEFAULT_BACKFILL_SWEEP_MAX` 份完整日志正文常驻（每份可达几百 MB）。
 *
 * 现在的闸门：
 * - 从未读过（`pending`/`failed`）⇒ 不 hydrate；
 * - 已经被读者 hydrate 过（用户开着它）⇒ 刷新一次（本来就在内存里，不新增驻留）；
 * - `hydrateLogMirror: true` ⇒ 旧行为（显式预热，留给测试/工具）。
 *
 * ## 判据
 *
 * 1. 只有索引、没有日志的会话：回填**真的写了日志**，但读状态仍是 `pending`
 *    （`hydrateSessionLog` 是 `cachedLogMessages` 的唯一写入者 ⇒ 状态没变 = 没驻留）；
 * 2. 对照：显式 `hydrateLogMirror: true` 仍能预热（兼容旧行为）；
 * 3. 已被读者打开过的会话：回填后镜像刷新到日志内容（不能拿旧集合糊弄界面）；
 * 4. 端到端：真跑一次 `runDatabaseMaintenance`，回填发生、但维护结束后仍未 hydrate。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { resetPersistFailures } from "../core/storage/persist-failure";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const SESSION = "sess-ws4-backfill";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;
const files = new Map<string, string>();
/** 为 true 时分窗读取抛错（模拟一次瞬时 IPC/权限故障） */
let failReads = false;

function installFakeFs(): void {
  files.clear();
  failReads = false;
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null;
        if (cmd === "read_text_window") {
          if (failReads) throw new Error("IPC 读文件失败");
          return textWindowSlice(files, args);
        }
        if (cmd === "append_file") {
          // 真 Rust 侧 `append_file` 会补一个换行（JSONL 的行分隔）——桩必须一样
          const p = String(args?.path);
          files.set(p, (files.get(p) ?? "") + String(args?.content ?? "") + "\n");
          return null;
        }
        if (cmd === "write_file") {
          files.set(String(args?.path), String(args?.content ?? ""));
          return null;
        }
        if (cmd === "rename_file") {
          const c = files.get(String(args?.oldPath));
          files.delete(String(args?.oldPath));
          if (c !== undefined) files.set(String(args?.newPath), c);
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
        if (cmd === "path_exists") return files.has(String(args?.path));
        return null;
      },
    },
  };
}

let port: FakeStoragePort;

async function installPort(): Promise<void> {
  port = createFakeStoragePort({
    seed: {
      sessions: [
        {
          id: SESSION,
          project_id: "p1",
          title: "回填会话",
          created_at: 1,
          last_message_at: 9,
          message_count: 3,
        },
      ],
      messages: [],
    },
  });
  await port.config.warmup();
  setStoragePort(port);
  // 模拟"只有索引、没有日志"的迁移形态：三行都在端口索引里
  for (let i = 0; i < 3; i++) {
    await port.data.execute("messages.upsert_index", {
      id: `m${i}`,
      session_id: SESSION,
      role: "user",
      content: `内容 m${i}`,
      timestamp: 1000 + i,
      status: "done",
    });
  }
}

const logLineCount = (): number =>
  (files.get(LOG_PATH) ?? "").split("\n").filter((l) => l.trim()).length;

beforeEach(async () => {
  resetPersistFailures();
  installFakeFs();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await installPort();
  const msgMod = await import("../core/storage/message");
  msgMod.clearSessionLogCache();
  msgMod.__resetSessionLogReadFailuresForTests();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(() => {
  setStoragePort(null);
  resetPersistFailures();
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
});

describe("WS4-BACKFILL：回填不 hydrate 从未打开过的会话", () => {
  it("BF-NH-1: 回填真的写了日志，但会话仍是 pending（正文未驻留）", async () => {
    const msgMod = await import("../core/storage/message");
    expect(msgMod.sessionLogReadState(SESSION), "夹具前提：日志没被读过").toBe("pending");

    const { backfillAllSessions } = await import("../core/storage/session-log-bridge");
    const out = await backfillAllSessions();

    expect(out.backfilled, "回填契约不变：3 条历史全部写进权威日志").toBe(3);
    expect(out.skippedUnreadable).toBe(0);
    expect(logLineCount(), "日志文件必须真的建出来（崩溃后可重建）").toBe(3);

    expect(
      msgMod.sessionLogReadState(SESSION),
      "回填后仍是 pending ⇒ 没有把整份日志读进渲染进程",
    ).toBe("pending");
    expect(msgMod.logLiveMessageCount(SESSION), "镜像里不该出现这个会话").toBeNull();

    // 读者进入会话时才按需 hydrate（这是既有的三条读状态路径）
    expect(await msgMod.hydrateSessionLog(SESSION), "按需读得到同样的 3 条").toBe(3);
    expect(msgMod.sessionLogReadState(SESSION)).toBe("hydrated");
  });

  it("BF-NH-2: 【对照】显式 `hydrateLogMirror: true` 仍能预热（旧行为可用）", async () => {
    const msgMod = await import("../core/storage/message");
    const { backfillAllSessions } = await import("../core/storage/session-log-bridge");

    const out = await backfillAllSessions({ hydrateLogMirror: true });

    expect(out.backfilled).toBe(3);
    expect(msgMod.sessionLogReadState(SESSION), "显式要求 ⇒ 允许预热").toBe("hydrated");
    expect(msgMod.logLiveMessageCount(SESSION)).toBe(3);
  });

  it("BF-NH-3: 已被读者打开过的会话：回填后镜像刷新到日志内容（旧集合不糊弄界面）", async () => {
    const msgMod = await import("../core/storage/message");
    // 读者先打开过一次：日志还不存在 ⇒ 镜像定论为"0 条"（hydrated + 空数组）
    expect(await msgMod.hydrateSessionLog(SESSION)).toBe(0);
    expect(msgMod.sessionLogReadState(SESSION)).toBe("hydrated");

    const { backfillAllSessions } = await import("../core/storage/session-log-bridge");
    const out = await backfillAllSessions();

    expect(out.backfilled).toBe(3);
    expect(
      msgMod.sessionLogReadState(SESSION),
      "已经打开过的会话保持 hydrated（本来就在内存里，刷新不新增驻留）",
    ).toBe("hydrated");
    expect(msgMod.logLiveMessageCount(SESSION), "镜像必须换成回填后的集合").toBe(3);
  });

  it("BF-NH-4: 端到端 —— 真跑启动维护：回填发生，但维护结束后对账/回填都没有 hydrate", async () => {
    const msgMod = await import("../core/storage/message");
    const { runDatabaseMaintenance } = await import("../core/storage/maintenance");

    const result = await runDatabaseMaintenance({ keepIndexedMessages: 0 });

    expect(result.backfilledMessages, "维护里确实回填了 3 条").toBe(3);
    expect(logLineCount()).toBe(3);
    expect(
      msgMod.sessionLogReadState(SESSION),
      "维护结束仍是 pending ⇒ 启动维护没有留存这个会话的正文",
    ).toBe("pending");
    expect(msgMod.logLiveMessageCount(SESSION)).toBeNull();
  });

  it("BF-NH-5: 回填成功后清掉**过时**的读失败标记（但不在维护里 hydrate）", async () => {
    const msgMod = await import("../core/storage/message");

    // 先制造一次"读失败"的定论（瞬时 IPC 故障）
    failReads = true;
    expect(await msgMod.hydrateSessionLog(SESSION)).toBe(0);
    expect(msgMod.sessionLogReadState(SESSION), "夹具前提：读失败是定论").toBe("failed");

    // 故障恢复：回填写成功（`durableMessageIds` 读得出来）
    failReads = false;
    const { backfillAllSessions } = await import("../core/storage/session-log-bridge");
    const out = await backfillAllSessions();

    expect(out.backfilled).toBe(3);
    expect(
      msgMod.sessionLogReadState(SESSION),
      "过时的 failed 必须清掉（否则读者永远看到“读不到”，直到重启）",
    ).toBe("pending");
    expect(msgMod.logLiveMessageCount(SESSION), "但也不许顺手把正文读进内存").toBeNull();
  });
});
