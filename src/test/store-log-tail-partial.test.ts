/**
 * store：索引页为空、日志缓存 partial（只保留尾部 500 条）时，主对话窗口的"50 条"
 * 不许被渲染成"历史只有 50 条 / 到头了"。
 *
 * ## 被治的形态（2026-12-12 独立审计）
 *
 * `loadMessages` 首屏走 `messages.page`。索引为空（被清空/还没重建）时会返回空页，
 * store 退到**权威日志的有界尾部**（最近 50 条）。改前这一步只按日志真实条数算
 * `hasMoreMessages`，但翻页仍走空索引：用户一上滑，`messages.page` 又返回
 * `items:[], has_more:false`，`loadMoreMessages` 就把 `hasMoreMessages` 置 false
 * 并清掉 `loadMoreReadUnavailable` —— 520 条的会话被安静地显示成"就这 50 条"，
 * 连重试入口都没有。
 *
 * 现在：
 * - 首屏日志尾部兜底时，只要日志里还有更早的行（`logLiveMessageCount > tail.length`），
 *   立刻标 `loadMoreReadUnavailable=true` + `loadMoreUnavailableReason`（索引不可用、
 *   只显示最近 N 条、可重试/重建索引），`historyTotal` 用日志真实条数，
 *   `historyWindowTruncated=true`；
 * - 翻页再撞空索引时**保持** `hasMoreMessages=true` 与"读不到"，绝不改成"到头了"；
 * - 索引恢复后，重试（再翻一页）能真的补回更早的行并清掉标记。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { getPersistFailures, resetPersistFailures } from "../core/storage/persist-failure";
import { __resetSaveFingerprints, useAppStore } from "../store";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const APP_DIR = "C:/fake-appdata/";
const SESSION = "sess-log-tail-partial";
const files = new Map<string, string>();
const logPathOf = (sessionId: string) => `${APP_DIR}sessions/${sessionId}.jsonl`;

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
              return { name: f.slice(prefix.length), path: f, isDirectory: false, size: content.length };
            });
        }
        if (cmd === "path_exists") return files.has(String(args?.path));
        return null;
      },
    },
  };
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

function jsonlLine(id: string, timestamp: number): string {
  return JSON.stringify({ v: 1, id, sessionId: "ignored", role: "user", content: `正文-${id}`, timestamp });
}

function seedLog(sessionId: string, count: number): void {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) lines.push(jsonlLine(`m${i}`, i + 1));
  files.set(logPathOf(sessionId), lines.join("\n") + "\n");
}

const sessionRow = {
  id: SESSION,
  project_id: "p1",
  title: "索引空但日志有内容",
  created_at: 1,
  last_message_at: 2,
  message_count: 0,
};

/** 索引为空（= 被清空/还没重建）；日志里有正文 */
function emptyIndexPort(): FakeStoragePort {
  return createFakeStoragePort({
    seed: { sessions: [sessionRow], messages: [] },
  });
}

/** 索引恢复后：520 条与日志同 id/时间戳 */
function recoveredIndexPort(): FakeStoragePort {
  return createFakeStoragePort({
    seed: {
      sessions: [sessionRow],
      messages: Array.from({ length: 520 }, (_, i) => ({
        id: `m${i}`,
        session_id: SESSION,
        role: "user",
        content: `索引正文 m${i}`,
        timestamp: i + 1,
        hidden: 0,
        trimmed: 0,
      })),
    },
  });
}

let port: FakeStoragePort;

beforeEach(async () => {
  resetPersistFailures();
  __resetSaveFingerprints();
  installFakeFs();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  port = emptyIndexPort();
  setStoragePort(port);
  useAppStore.getState().clearMessages();

  const mod = await import("../core/storage/message");
  mod.clearSessionLogCache();
  mod.__resetSessionLogReadFailuresForTests();
  mod.__setSessionLogCacheBudgetForTests();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(() => {
  useAppStore.getState().clearMessages();
  setStoragePort(null);
  resetPersistFailures();
  __resetSaveFingerprints();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

/** 翻页有 300ms 观感延迟，必须用假计时器推进 */
async function runLoadMore(count = 20): Promise<void> {
  vi.useFakeTimers();
  try {
    const job = useAppStore.getState().loadMoreMessages(SESSION, count);
    await vi.advanceTimersByTimeAsync(500);
    await job;
  } finally {
    vi.useRealTimers();
  }
}

describe("STORE-LOGTAIL：索引空 + 日志 partial 时的 50 条窗口", () => {
  it("ST-1: 首屏只用日志尾部 50 条，但明确标「读不到更早（不代表没有）」+ 真实总数", async () => {
    seedLog(SESSION, 520);
    const mod = await import("../core/storage/message");
    expect(await mod.hydrateSessionLog(SESSION)).toBe(520);
    expect(mod.sessionLogCachePartial(SESSION), "夹具前提：日志缓存只有尾部").toBe(true);

    await useAppStore.getState().loadMessages(SESSION);

    const s = useAppStore.getState();
    expect(s.messages.length, "首屏只显示有界尾部 50 条").toBe(50);
    expect(s.messages[0].id).toBe("m470");
    expect(s.messages[49].id).toBe("m519");
    expect(s.hasMoreMessages, "日志里还有 470 条更早的").toBe(true);
    expect(s.loadMoreReadUnavailable, "索引不可用必须如实标记").toBe(true);
    expect(s.loadMoreUnavailableReason).toContain("索引不可用");
    expect(s.loadMoreUnavailableReason).toContain("最近 50 条");
    expect(s.loadMoreUnavailableReason).toContain("日志共 520 条");
    expect(s.loadMoreUnavailableReason).toContain("可重试或重建索引");
    expect(s.historyTotal, "总数来自日志真实条数，不是窗口长度").toBe(520);
    expect(s.historyWindowTruncated, "窗口不完整必须如实标记").toBe(true);
    expect(s.historyReadSource).toBe("log-tail");
  });

  it("ST-2: 向上翻页再撞空索引 → 保持 hasMore=true + 读不到（绝不改成「到头了」）", async () => {
    seedLog(SESSION, 520);
    const mod = await import("../core/storage/message");
    await mod.hydrateSessionLog(SESSION);
    await useAppStore.getState().loadMessages(SESSION);
    const before = useAppStore.getState().messages.map((m) => m.id);
    expect(useAppStore.getState().loadMoreReadUnavailable).toBe(true);

    await runLoadMore(20);

    const s = useAppStore.getState();
    expect(s.messages.map((m) => m.id), "失败的翻页不许改动列表").toEqual(before);
    expect(
      s.hasMoreMessages,
      "索引空页不是「到头了」：置 false 会让提示条、重试入口一起消失",
    ).toBe(true);
    expect(s.loadMoreReadUnavailable).toBe(true);
    expect(s.loadMoreUnavailableReason).toContain("日志尾部只能显示最近 50 条");
    expect(s.historyTotal).toBe(520);
    expect(s.historyWindowTruncated).toBe(true);
    expect(
      getPersistFailures().map((f) => f.area),
      "失败必须可见（静默失败正是这条缺陷的本体）",
    ).toContain("store.loadMoreMessages");
  });

  it("ST-3: 索引恢复后重试 → 真能补回更早页并清掉「读不到」", async () => {
    seedLog(SESSION, 520);
    const mod = await import("../core/storage/message");
    await mod.hydrateSessionLog(SESSION);
    await useAppStore.getState().loadMessages(SESSION);
    expect(useAppStore.getState().loadMoreReadUnavailable).toBe(true);

    setStoragePort(recoveredIndexPort());
    await runLoadMore(20);

    const s = useAppStore.getState();
    expect(s.messages.length, "50 + 20 条更早的").toBe(70);
    expect(s.messages[0].id).toBe("m450");
    expect(s.messages[49].id).toBe("m499");
    expect(s.messages[50].id).toBe("m500");
    expect(s.loadMoreReadUnavailable, "成功后标记必须清掉").toBe(false);
    expect(s.loadMoreUnavailableReason).toBeNull();
    expect(s.hasMoreMessages).toBe(true);
    expect(s.historyTotal).toBe(520);
    expect(s.historyReadSource, "分页索引已接手").toBe("page");
  });

  it("ST-4: 索引空但日志完整且只有 30 条 → 这是完整视图，不误报「读不到」", async () => {
    seedLog(SESSION, 30);
    const mod = await import("../core/storage/message");
    expect(await mod.hydrateSessionLog(SESSION)).toBe(30);
    expect(mod.sessionLogCachePartial(SESSION)).toBe(false);

    await useAppStore.getState().loadMessages(SESSION);

    const s = useAppStore.getState();
    expect(s.messages.length).toBe(30);
    expect(s.hasMoreMessages, "30 条全在窗口里").toBe(false);
    expect(s.loadMoreReadUnavailable, "完整的小会话不是「读不到」").toBe(false);
    expect(s.loadMoreUnavailableReason).toBeNull();
    expect(s.historyTotal).toBe(30);
    expect(s.historyWindowTruncated, "没有丢行").toBe(false);
    expect(s.historyReadSource).toBe("page");
  });
});
