/**
 * 完整历史分页读：**索引为空但权威日志里还有内容**时不许冒充"没有历史"。
 *
 * ## 被治的形态（2026-12-12 独立审计）
 *
 * `readContextHistoryPage` 读的是索引分页。索引是可重建的查询索引：被整体清空、
 * 崩溃丢掉写入、或索引裁剪还没补回来时，`messages.page` 会合法地返回**空页**
 * （`total: 0`），而权威 JSONL 日志里仍有整段历史。改前面板会平静地显示
 * 「这个会话还没有历史消息。」—— 正是本仓库反复禁止的"读不到当没有"。
 *
 * 现在分页读在索引空页时会看日志三态：
 * - `pending` / `failed` → `readUnavailable` + "这不代表没有历史"；
 * - `hydrated` 且日志有内容 → 返回**有界日志尾部**（不发起 IO）+ `readUnavailable`
 *   + 具体解释（索引不可用、只显示最近 N 条、可重试/重建索引）；
 * - `hydrated` 且日志确实为空 → 才是真·空会话。
 *
 * 同时钉住：分页读**不做**自动回填（回填只能由面板显式按钮触发，见
 * `full-history-panel.test.tsx` FH-10/FH-11 与 `memory-window-architecture.test.ts`）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setStoragePort } from "../core/storage/port";
import { readContextHistoryPage } from "../core/storage/context-history";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const APP_DIR = "C:/fake-appdata/";
const SESSION = "sess-index-gap";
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

let port: FakeStoragePort;

beforeEach(async () => {
  installFakeFs();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  port = createFakeStoragePort({
    seed: {
      sessions: [
        { id: SESSION, project_id: "p1", title: "索引空但日志有内容", created_at: 1, last_message_at: 2, message_count: 0 },
      ],
      // 索引为空：这是"索引被清空/还没重建"的形态
      messages: [],
    },
  });
  setStoragePort(port);
  const mod = await import("../core/storage/message");
  mod.clearSessionLogCache();
  mod.__resetSessionLogReadFailuresForTests();
  mod.__setSessionLogCacheBudgetForTests(); // 恢复 64MB 生产预算
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("readContextHistoryPage —— 索引空 + 日志尾部", () => {
  it("CHG-1: 日志 520 条被截成 partial 尾部 → 读一页尾部并标 readUnavailable，不冒充空会话", async () => {
    seedLog(SESSION, 520);
    const mod = await import("../core/storage/message");
    expect(await mod.hydrateSessionLog(SESSION)).toBe(520);
    expect(mod.sessionLogCachePartial(SESSION), "夹具前提：日志缓存只保留尾部").toBe(true);

    const page = await readContextHistoryPage(SESSION, { limit: 100 });

    expect(page.readUnavailable, "索引空但日志有 520 条 ⇒ 不能下『没有历史』结论").toBe(true);
    expect(page.readUnavailableReason).toContain("索引不可用");
    expect(page.readUnavailableReason).toContain("最近 100 条");
    expect(page.readUnavailableReason).toContain("日志共 520 条");
    expect(page.readUnavailableReason).toContain("日志缓存只保留尾部");
    expect(page.readUnavailableReason).toContain("可重试或重建索引");
    expect(page.logTotal, "总数用日志真实条数，不是尾部 100").toBe(520);
    expect(page.logTailCount).toBe(100);
    expect(page.timeline, "只投影有界尾部（不读整份日志）").toHaveLength(100);
    expect(page.timeline[0].id).toBe("m420");
    expect(page.timeline[99].id).toBe("m519");
    expect(page.model.map((m) => m.id)).toEqual(page.timeline.map((m) => m.id));
    expect(page.timelineTotal).toBe(520);
    expect(page.timelineHasMore, "更早的 420 条仍在日志里").toBe(true);
    expect(page.modelHasMore).toBe(true);
    expect(page.oldestTimestamp).toBe(421);
  });

  it("CHG-2: 索引空 + 日志尚未读取 → readUnavailable（不只说空，也不自动 hydrate/迁移）", async () => {
    seedLog(SESSION, 30);
    const mod = await import("../core/storage/message");
    expect(mod.sessionLogReadState(SESSION), "夹具前提：日志还没读").toBe("pending");

    const page = await readContextHistoryPage(SESSION, { limit: 50 });

    expect(page.readUnavailable).toBe(true);
    expect(page.readUnavailableReason).toMatch(/权威日志还没有读取|这不代表没有历史/);
    expect(page.timeline).toEqual([]);
    expect(page.logTotal, "没读过日志 ⇒ 总数未知（不编造 0）").toBeNull();
    expect(
      mod.sessionLogReadState(SESSION),
      "读分页页不许为了兜底偷偷 hydrate 日志（那是自动全量读）",
    ).toBe("pending");
  });

  it("CHG-3: 索引空 + 日志读过且确实为空 → 真·空会话（不误报读不到）", async () => {
    files.set(logPathOf(SESSION), "");
    const mod = await import("../core/storage/message");
    expect(await mod.hydrateSessionLog(SESSION)).toBe(0);
    expect(mod.sessionLogReadState(SESSION)).toBe("hydrated");

    const page = await readContextHistoryPage(SESSION, { limit: 50 });

    expect(page.readUnavailable).toBe(false);
    expect(page.readUnavailableReason).toBeNull();
    expect(page.timeline).toEqual([]);
    expect(page.timelineTotal).toBe(0);
    expect(page.logTotal).toBe(0);
  });

  it("CHG-4: 索引本身有页时正常返回，不因为日志 partial 就标 readUnavailable", async () => {
    seedLog(SESSION, 520);
    const mod = await import("../core/storage/message");
    await mod.hydrateSessionLog(SESSION);
    expect(mod.sessionLogCachePartial(SESSION)).toBe(true);

    setStoragePort(
      createFakeStoragePort({
        seed: {
          sessions: [
            { id: SESSION, project_id: "p1", title: "正常索引", created_at: 1, last_message_at: 2, message_count: 0 },
          ],
          messages: Array.from({ length: 120 }, (_, i) => ({
            id: `idx-${i}`,
            session_id: SESSION,
            role: "user",
            content: `索引正文 ${i}`,
            timestamp: 10_000 + i,
            hidden: 0,
            trimmed: 0,
          })),
        },
      }),
    );

    const page = await readContextHistoryPage(SESSION, { limit: 20 });
    expect(page.readUnavailable).toBe(false);
    expect(page.readUnavailableReason).toBeNull();
    expect(page.timeline).toHaveLength(20);
    expect(page.timelineTotal).toBe(120);
    expect(page.logTotal, "正常分页读不拿日志尾部兜底").toBeNull();
  });
});
