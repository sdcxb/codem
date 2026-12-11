/**
 * WS4：启动维护的**日志压缩**不再为每个被压缩会话 hydrate 整份正文。
 *
 * ## 被治的形态
 *
 * `session-log-bridge.ts::compactOversizedSessionLogs` 旧实现是：
 * 遍历**所有** >256KB 的会话日志 → 压缩 → `await hydrateSessionLog(sessionId)`。
 * 维护启动时用户可能从未打开过这些会话，于是本次启动会把**每一份被压缩日志的全部正文**
 * 读进渲染进程并常驻（几百个会话时比回填那 8 份更重）—— 与
 * `backfillAllSessions` 的 WS4 修复是同一类问题。
 *
 * 现在与回填同一条规则：
 * - 从未读过（pending/failed）⇒ **不 hydrate**（下次进入会话时按需读压缩后的文件）；
 * - 已被读者 hydrate 过 ⇒ 刷新镜像（压缩改写了文件，旧镜像会陈旧）；
 * - `hydrateLogMirror: true` ⇒ 旧行为（显式预热）。
 *
 * 判据同时覆盖"压缩真的发生了"（对照组），避免把闸门写成"压缩整个关掉"。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { resetPersistFailures } from "../core/storage/persist-failure";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const SESSION = "sess-ws4-compact";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;
const files = new Map<string, string>();

function installFakeFs(): void {
  files.clear();
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null;
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "append_file") {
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
            .map((f) => {
              const content = files.get(f) ?? "";
              return {
                name: f.slice(prefix.length),
                path: f,
                isDirectory: false,
                size: content.length,
              };
            });
        }
        return null;
      },
    },
  };
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

/**
 * 造一份 >256KB、**同 id 多版本**的膨胀日志：
 * `ids` 个唯一消息 × `rounds` 个版本；每行正文 `padding` 字符。
 * 唯一消息数 = ids（压缩后行数），总行数 = ids × rounds。
 */
function seedBloatedLog(opts: { ids?: number; rounds?: number; padding?: number } = {}): void {
  const ids = opts.ids ?? 60;
  const rounds = opts.rounds ?? 8;
  const padding = opts.padding ?? 700;
  const lines: string[] = [];
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < ids; i++) {
      lines.push(
        JSON.stringify({
          v: 1,
          id: `m${i}`,
          sessionId: SESSION,
          role: "user",
          content: `第 ${round} 版-${"x".repeat(padding)}`,
          timestamp: i + 1,
        }),
      );
    }
  }
  files.set(LOG_PATH, lines.join("\n") + "\n");
}

const lineCount = (): number =>
  (files.get(LOG_PATH) ?? "").split("\n").filter((l) => l.trim()).length;

let port: FakeStoragePort;

beforeEach(async () => {
  resetPersistFailures();
  installFakeFs();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  port = createFakeStoragePort({
    seed: {
      sessions: [
        {
          id: SESSION,
          project_id: "p1",
          title: "compact",
          created_at: 1,
          last_message_at: 2,
          message_count: 0,
        },
      ],
      messages: [],
    },
  });
  setStoragePort(port);
  const mod = await import("../core/storage/message");
  mod.clearSessionLogCache();
  mod.__resetSessionLogReadFailuresForTests();
  mod.__setSessionLogCacheBudgetForTests();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(() => {
  setStoragePort(null);
  resetPersistFailures();
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("WS4-COMPACT-NH：压缩不把从未打开过的会话正文读进内存", () => {
  it("CNH-1: 压缩真的发生，但从未读过的会话保持 pending（正文未驻留）", async () => {
    seedBloatedLog();
    const beforeLines = lineCount();
    expect(beforeLines, "夹具前提：日志确实膨胀（>256KB、多版本）").toBe(480);
    expect((files.get(LOG_PATH) ?? "").length).toBeGreaterThan(256 * 1024);

    const mod = await import("../core/storage/message");
    expect(mod.sessionLogReadState(SESSION), "夹具前提：从未读过").toBe("pending");

    const { compactOversizedSessionLogs } = await import("../core/storage/session-log-bridge");
    const out = await compactOversizedSessionLogs();

    expect(out.compactedSessions, "压缩契约不变：确实压缩了这个会话").toBe(1);
    expect(out.linesSaved).toBeGreaterThan(0);
    expect(lineCount(), "压缩真的重写了文件（每个 id 只留最新一行）").toBe(60);

    expect(
      mod.sessionLogReadState(SESSION),
      "压缩后仍是 pending ⇒ 没有把整份日志读进渲染进程",
    ).toBe("pending");
    expect(mod.logLiveMessageCount(SESSION)).toBeNull();
    expect(mod.logCacheStats().entries, "缓存里不该出现这个会话").toBe(0);
  });

  it("CNH-2: 【对照】显式 `hydrateLogMirror: true` 仍能预热（旧行为可用）", async () => {
    seedBloatedLog();
    const mod = await import("../core/storage/message");
    const { compactOversizedSessionLogs } = await import("../core/storage/session-log-bridge");

    const out = await compactOversizedSessionLogs({ hydrateLogMirror: true });

    expect(out.compactedSessions).toBe(1);
    expect(mod.sessionLogReadState(SESSION), "显式要求 ⇒ 允许预热").toBe("hydrated");
    expect(mod.logLiveMessageCount(SESSION), "压缩后唯一消息数 = 60").toBe(60);
  });

  it("CNH-3: 已被读者打开过的会话：压缩后镜像刷新到压缩后的最新内容", async () => {
    seedBloatedLog();
    const mod = await import("../core/storage/message");

    // 读者先打开过：读到每个 id 的最新版本（第 7 版）
    expect(await mod.hydrateSessionLog(SESSION)).toBe(60);
    expect(mod.logMirrorMessage(SESSION, "m0")?.content).toContain("第 7 版");

    // 模拟"hydrate 之后又有一行新的权威写入"（外部进程/队列入库）：镜像这一刻是旧的
    files.set(
      LOG_PATH,
      (files.get(LOG_PATH) ?? "") +
        JSON.stringify({
          v: 1,
          id: "m0",
          sessionId: SESSION,
          role: "user",
          content: "第 8 版-最新",
          timestamp: 1,
        }) +
        "\n",
    );

    const { compactOversizedSessionLogs } = await import("../core/storage/session-log-bridge");
    const out = await compactOversizedSessionLogs();

    expect(out.compactedSessions, "日志仍足够大且膨胀（481 行 / 60 id）").toBe(1);
    expect(
      mod.sessionLogReadState(SESSION),
      "已经打开过的会话保持 hydrated（本来就在内存里，刷新不新增驻留）",
    ).toBe("hydrated");
    expect(
      mod.logMirrorMessage(SESSION, "m0")?.content,
      "压缩改写了文件 ⇒ 镜像必须换成压缩后的最新内容（旧集合不糊弄界面）",
    ).toContain("第 8 版");
    expect(
      mod.logLiveMessageCount(SESSION),
      "唯一消息数仍按压缩后的日志算（60）",
    ).toBe(60);
  });
});
