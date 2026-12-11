/**
 * **批量裁剪后的驻留镜像窗口同步**（`messages.trim_session` 的残余）。
 *
 * ## 这条测试守的是什么
 *
 * `messages.trim_session` 只回计数、不回 id（500k 个 id 跨 IPC 约 20 MB，正是它快的原因）。
 * 引擎把旧行标成 `hidden = 1, trimmed = 1`，但**进程内**的 JSONL 镜像窗口
 * （`cachedLogMessages`，≤500 条）不会自己更新 —— 于是维护日志说"裁了 19900 条"，
 * 默认列表 / `listLogMirrorTail` 仍把驻留的旧行当可见行（`trimmed=0`），要等一次全量重载。
 *
 * 判据：
 * 1. 20k 库 + 驻留 500 条镜像、keep=100 ⇒ 只发一次 `trim_session`（不拉 id、不循环候选页），
 *    镜像窗口**保留**但更早的 400 条被标成 `hidden=1, trimmed=1`；
 * 2. 默认读路径（合并 / 日志尾部兜底）不再返回被裁行；完整历史在窗口内仍读得到 6/500 条；
 * 3. 窗口外的 19,500 条旧行不在镜像里也不影响判定（条数口径 `totalCount` 不变）；
 * 4. 下一次分页读（索引权威）与镜像窗口口径一致：只有 keep 条可见；
 * 5. 完整驻留（≤500 的会话）仍按精确位置标记，`partial` 不被误升级。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

/** 内存文件系统桩（与 `trim-hidden-marker.test.ts` 同一套最小实现） */
const files = new Map<string, string>();

function installFsStub(): void {
  files.clear();
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: any) => {
        if (cmd === "get_app_data_dir") return "C:\\appdata\\";
        if (cmd === "write_file") {
          files.set(args.path, args.content);
          return undefined;
        }
        if (cmd === "append_file") {
          files.set(args.path, (files.get(args.path) ?? "") + args.content + "\n");
          return undefined;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          if (!files.has(args.path)) throw new Error("no such file");
          return files.get(args.path);
        }
        if (cmd === "list_directory") {
          const dir = String(args.path);
          const sep = dir.endsWith("\\") ? "" : "\\";
          const out: Array<{ name: string; path: string; isDirectory: boolean }> = [];
          for (const key of files.keys()) {
            if (!key.startsWith(dir + sep)) continue;
            const rest = key.slice(dir.length + sep.length);
            if (rest.includes("\\")) continue;
            out.push({ name: rest, path: key, isDirectory: false });
          }
          return out;
        }
        if (cmd === "delete_file") {
          files.delete(args.path);
          return undefined;
        }
        return undefined;
      },
    },
  };
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  trimIndexedMessages,
  markSessionLogDurableIds,
  hydrateSessionLog,
  sessionLogCachePartial,
  logCacheStats,
  listLogMirrorTail,
  listMessagesMerged,
  listTimelineMessages,
  listMessagesPage,
  clearSessionLogCache,
  __resetTrimRotationForTests,
} from "../core/storage/message";
import { sessionLogPath } from "../core/storage/session-jsonl";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const PROJECT = "p-mirror";
const SESSION = "s-mirror";

function mkMessages(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    session_id: SESSION,
    role: "user",
    content: "",
    timestamp: 100 + i,
    hidden: 0,
  }));
}

async function seedLog(n: number): Promise<void> {
  const path = await sessionLogPath(SESSION);
  const lines = Array.from({ length: n }, (_, i) =>
    JSON.stringify({ v: 1, id: `m${i}`, sessionId: SESSION, role: "user", content: "", timestamp: 100 + i }),
  );
  files.set(path, lines.join("\n") + "\n");
}

function seedPort(opts: Parameters<typeof createFakeStoragePort>[0]): FakeStoragePort {
  const port = createFakeStoragePort({
    ...opts,
    seed: {
      projects: [{ id: PROJECT, name: "P", path: "D:\\p", created_at: 1, last_accessed_at: 1 }],
      sessions: [{ id: SESSION, project_id: PROJECT, title: "T", created_at: 1, last_message_at: 1 }],
      ...(opts.seed ?? {}),
    },
  });
  setStoragePort(port as never);
  return port;
}

async function markAllDurable(n: number): Promise<void> {
  const ids = Array.from({ length: n }, (_, i) => `m${i}`);
  const out = await markSessionLogDurableIds(SESSION, ids, { fullSet: true });
  expect(out.verified, "整会话摘要核验必须走成（否则 20k 会退回 40 次逐批 IPC）").toBe(true);
  expect(out.marked).toBe(n);
}

describe("批量裁剪后的镜像窗口同步", () => {
  beforeEach(() => {
    installFsStub();
    __resetTrimRotationForTests();
  });

  afterEach(() => {
    setStoragePort(null);
    clearSessionLogCache();
    __resetTrimRotationForTests();
  });

  it("MIRROR-1 (20k DB / 500 窗口): trim_session 后窗口内不再返回被裁行", async () => {
    const N = 20_000;
    const KEEP = 100;
    const port = seedPort({ supportTrimSession: true, seed: { messages: mkMessages(N) } });
    await seedLog(N);
    await markAllDurable(N);

    // 驻留镜像：尾部 500 条，覆盖 20k（partial）
    expect(await hydrateSessionLog(SESSION)).toBe(N);
    expect(sessionLogCachePartial(SESSION)).toBe(true);
    expect(logCacheStats().messagesRetained).toBe(500);

    const out = await trimIndexedMessages({ keepPerSession: KEEP });
    expect(out.deletedMessages).toBe(N - KEEP);

    // 只发一次 trim_session：没有候选页、没有 id 列表
    const writes = port.__writes();
    const bulk = writes.filter((w) => w.command === "messages.trim_session");
    expect(bulk.length).toBe(1);
    expect(bulk[0]?.params?.keep).toBe(KEEP);
    expect(bulk[0]?.params?.ids, "批量路径绝不回传 id 列表").toBeUndefined();
    expect(writes.some((w) => w.command === "messages.trim_candidates" || w.command === "messages.trim")).toBe(false);

    // 镜像窗口**保留**（旧行被软标，不是删除 / 不是丢缓存），条数口径不变
    const stats = logCacheStats();
    expect(stats.messagesRetained).toBe(500);
    expect(stats.messagesTotal).toBe(N);
    expect(stats.partialEntries).toBe(1);

    // 默认读路径：日志尾部兜底与合并读都不再返回被裁行
    const keptIds = Array.from({ length: KEEP }, (_, i) => `m${N - KEEP + i}`);
    const tail = listLogMirrorTail(SESSION, 500);
    expect(tail?.map((m) => m.id)).toEqual(keptIds);
    expect(listMessagesMerged(SESSION).map((m) => m.id)).toEqual(keptIds);

    // 完整历史（含 trimmed）仍是整份 20k：软删除不丢行（索引里有、日志窗口里也有）
    const timeline = listTimelineMessages(SESSION);
    expect(timeline.length).toBe(N);
    expect(timeline[0]?.id).toBe("m0");
    expect(timeline[N - 1]?.id).toBe(`m${N - 1}`);

    // 窗口外的 19,500 条旧行不在镜像里：没有崩溃、没有把计数改小
    expect(port.__table("messages").length).toBe(N);

    // 下一次分页读（索引权威）与镜像窗口口径一致
    const page = await listMessagesPage(SESSION, { limit: 50 });
    expect(page.items).toHaveLength(50);
    expect(page.items.every((m) => Number(String(m.id).slice(1)) >= N - KEEP)).toBe(true);
    expect(page.hasMore, "还有 50 条可见（100 visible / 50 页）").toBe(true);
  });

  it("MIRROR-2 (完整驻留): 精确标记且不把 partial 升级/降级", async () => {
    const N = 6;
    const KEEP = 2;
    const port = seedPort({ supportTrimSession: true, seed: { messages: mkMessages(N) } });
    await seedLog(N);
    await markAllDurable(N);
    expect(await hydrateSessionLog(SESSION)).toBe(N);
    expect(sessionLogCachePartial(SESSION), "6 条 ≤ 窗口 ⇒ 完整驻留").toBe(false);

    const out = await trimIndexedMessages({ keepPerSession: KEEP });
    expect(out.deletedMessages).toBe(N - KEEP);
    expect(sessionLogCachePartial(SESSION), "完整驻留标记后仍是完整覆盖").toBe(false);
    expect(listLogMirrorTail(SESSION, 500)?.map((m) => m.id)).toEqual(["m4", "m5"]);
    expect(listMessagesMerged(SESSION).map((m) => m.id)).toEqual(["m4", "m5"]);
    expect(listTimelineMessages(SESSION).map((m) => m.id)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
    ]);
  });
});
