/**
 * WS4：会话日志镜像（`cachedLogMessages`）的**有界窗口 + 显式 partial**。
 *
 * ## 被治的形态
 *
 * `cachedLogMessages` 原来是无上界 `Map<string, 完整消息数组>`：任何读者 hydrate 一个
 * 会话，就把**全部消息正文**永久留在渲染进程里。一个 2 万条消息、几百 MB 工具结果的
 * 会话，光是"打开一次"就能把 renderer 堆顶到 OOM —— 与滚动历史 4.1GB 事故同一条数据路径。
 *
 * 现在的契约（本文件逐条钉住）：
 *
 * 1. **单会话按条数截尾**：只保留最新 `MAX_LOG_MESSAGES_PER_SESSION = 500` 条；
 * 2. **单会话再按字节截尾**：UTF-16 上界记账，不超过 `MAX_LOG_CACHE_BYTES = 64MB`
 *    （单条超预算时保留它，见 LCB-5）；
 * 3. **全局 LRU**：多会话合计超预算时逐出最久未读的**整份**会话（当前正在读写的不逐出）；
 * 4. **绝不静默冒充全量**：被截尾的会话 `sessionLogCachePartial() === true`，
 *    `logCacheStats()` 给出保留条数 / 日志真实条数 / 占用字节；
 * 5. **不制造"假的到底了"**：`logLiveMessageCount()` 返回日志**真实**条数（不是尾部条数），
 *    partial 时保留全量 id 供 `rebuildSessionFts` 的 `keep_ids` 使用；
 * 6. get/set/三态语义不变：`hydrateSessionLog` 返回值、`sessionLogReadState`
 *    （hydrated/pending/failed）、写穿（`createMessage`）与合并读都保持既有行为。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { resetPersistFailures } from "../core/storage/persist-failure";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const APP_DIR = "C:/fake-appdata/";
const files = new Map<string, string>();
const msg = () => import("../core/storage/message");

/** 会话日志路径（与 `session-jsonl.ts::sessionsDir` 同形） */
const logPathOf = (sessionId: string) => `${APP_DIR}sessions/${sessionId}.jsonl`;

function installFakeFs(): void {
  files.clear();
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null; // data-root 走 app-data-dir 兜底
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
  // 与既有会话日志测试的桩同形：file-api 读的是 `globalThis.__TAURI__`
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

/** 一行合法 JSONL（只给读路径真正需要的字段） */
function jsonlLine(id: string, timestamp: number, content = `正文-${id}`): string {
  return JSON.stringify({ v: 1, id, sessionId: "ignored", role: "user", content, timestamp });
}

/** 造一个 count 条消息的日志（时间戳升序；可选统一正文长度） */
function seedLog(sessionId: string, count: number, contentChars = 0): void {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const content = contentChars > 0 ? `m${i}:` + "x".repeat(contentChars) : undefined;
    lines.push(jsonlLine(`m${i}`, i + 1, content));
  }
  files.set(logPathOf(sessionId), lines.join("\n") + "\n");
}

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
        { id: "A", project_id: "p1", title: "A", created_at: 1, last_message_at: 2, message_count: 0 },
        { id: "B", project_id: "p1", title: "B", created_at: 1, last_message_at: 2, message_count: 0 },
        { id: "C", project_id: "p1", title: "C", created_at: 1, last_message_at: 2, message_count: 0 },
      ],
      messages: [],
    },
  });
  setStoragePort(port);

  const mod = await msg();
  mod.clearSessionLogCache();
  mod.__resetSessionLogReadFailuresForTests();
  mod.__setSessionLogCacheBudgetForTests(); // 恢复 64MB 生产预算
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

describe("WS4-LC：日志镜像的条数/字节/全局 LRU 上界与 partial 元数据", () => {
  it("LCB-1: 500 条上限 —— 只驻留尾部，partial 显式为真，真实条数不缩水", async () => {
    const mod = await msg();
    seedLog("A", 520);

    expect(await mod.hydrateSessionLog("A"), "hydrate 的返回值仍是日志真实条数").toBe(520);
    expect(mod.sessionLogReadState("A")).toBe("hydrated");
    expect(mod.sessionLogCachePartial("A"), "超过 500 条 ⇒ 尾部窗口，必须显式标 partial").toBe(true);

    expect(mod.MAX_LOG_MESSAGES_PER_SESSION, "单会话正文上限 = 500 条").toBe(500);
    expect(mod.MAX_LOG_CACHE_BYTES, "全局字节预算 = 64MB").toBe(64 * 1024 * 1024);

    const stats = mod.logCacheStats();
    expect(stats.messagesRetained, "只驻留最后 500 条正文").toBe(500);
    expect(stats.messagesTotal, "日志真实条数不许被截尾改写").toBe(520);
    expect(stats.partialEntries).toBe(1);
    expect(stats.entries).toBe(1);
    expect(stats.maxMessagesPerSession).toBe(500);
    expect(stats.bytes, "占用必须有界").toBeLessThanOrEqual(mod.MAX_LOG_CACHE_BYTES);

    /**
     * 合并读（索引在这个夹具里为空）只能给出驻留的尾部 —— 这正是"partial 必须显式"的原因：
     * 调用方看到 500 < 520 + partial=true 才能决定去走分页 API，而不是把 500 当全量。
     */
    const merged = mod.listMessages("A");
    expect(merged).toHaveLength(500);
    expect(merged[0].id, "保留的是**尾部**（最早的 20 条正文已释放）").toBe("m20");
    expect(merged[merged.length - 1].id).toBe("m519");
    expect(mod.logLiveMessageCount("A"), "对账/stores 要的是真实总数，不是尾部条数").toBe(520);

    // 尾部窗口里的行仍逐条正确（内容/顺序不因截尾而错位）
    expect(merged[1].content).toBe("正文-m21");
    expect(merged.map((m) => m.timestamp)).toEqual(
      Array.from({ length: 500 }, (_, i) => i + 21),
    );

    // UI 的"索引空时的有界兜底"只取尾部 50 条，不复制整份窗口
    const tail = mod.listLogMirrorTail("A", 50);
    expect(tail).toHaveLength(50);
    expect(tail![0].id).toBe("m470");
    expect(tail![49].id).toBe("m519");
  });

  it("LCB-2: 小会话（≤500 条且远低于预算）⇒ 完整驻留，partial 为假（对照）", async () => {
    const mod = await msg();
    seedLog("A", 3);

    expect(await mod.hydrateSessionLog("A")).toBe(3);
    expect(mod.sessionLogCachePartial("A"), "完整驻留不许被误标 partial").toBe(false);
    const stats = mod.logCacheStats();
    expect(stats.messagesRetained).toBe(3);
    expect(stats.messagesTotal).toBe(3);
    expect(stats.partialEntries).toBe(0);
    expect(mod.listMessages("A").map((m) => m.id)).toEqual(["m0", "m1", "m2"]);
  });

  it("LCB-3: 单会话字节上限 —— 尾 500 条太大时继续按字节截尾（UTF-16 上界）", async () => {
    const mod = await msg();
    // 8 条 × 200k 字符 ≈ 400KB/条（UTF-16 上界）；预算压到 1MB ⇒ 只装得下最新两条
    const budget = 1024 * 1024;
    mod.__setSessionLogCacheBudgetForTests(budget);
    expect(mod.logCacheStats().budgetBytes).toBe(budget);
    seedLog("A", 8, 200_000);

    expect(await mod.hydrateSessionLog("A")).toBe(8);
    expect(mod.sessionLogCachePartial("A")).toBe(true);
    expect(mod.logCacheStats().bytes, "总占用不得超过预算").toBeLessThanOrEqual(budget);
    expect(mod.logCacheStats().messagesRetained, "按字节只能留最新两条").toBe(2);
    expect(mod.logLiveMessageCount("A"), "真实条数仍是 8").toBe(8);

    const ids = mod.listMessages("A").map((m) => m.id);
    expect(ids, "保留的是最新的两条（旧的正文已释放）").toEqual(["m6", "m7"]);
  });

  it("LCB-4: 全局 LRU —— 合计超预算逐出最久未读的整份会话，重新读的那份随后成为最新", async () => {
    const mod = await msg();
    // 每会话 2 条 × 40k 字符 = 160KB/会话（UTF-16 上界）；预算 400KB ⇒ 同时只容得下两份
    const budget = 400 * 1024;
    mod.__setSessionLogCacheBudgetForTests(budget);
    seedLog("A", 2, 40_000);
    seedLog("B", 2, 40_000);
    seedLog("C", 2, 40_000);

    expect(await mod.hydrateSessionLog("A")).toBe(2);
    expect(await mod.hydrateSessionLog("B")).toBe(2);
    expect(mod.logCacheStats().entries, "A+B 仍在预算内").toBe(2);

    expect(await mod.hydrateSessionLog("C")).toBe(2);
    let stats = mod.logCacheStats();
    expect(stats.bytes).toBeLessThanOrEqual(budget);
    expect(stats.entries, "超预算必须逐出整份会话").toBe(2);
    expect(stats.evictions, "确实发生过 LRU 逐出").toBe(1);
    expect(mod.sessionLogReadState("A"), "最久未读的 A 被逐出 ⇒ 回到 pending").toBe("pending");
    expect(mod.sessionLogReadState("B")).toBe("hydrated");
    expect(mod.sessionLogReadState("C")).toBe("hydrated");
    expect(mod.listLogMirrorTail("A", 50), "被逐出的会话没有可兜底的镜像（不伪造空/旧集合）").toBeNull();

    // 重新读 A ⇒ A 成为最新；此时最久未读的是 B，应逐出 B
    expect(await mod.hydrateSessionLog("A")).toBe(2);
    stats = mod.logCacheStats();
    expect(stats.entries).toBe(2);
    expect(stats.evictions).toBe(2);
    expect(mod.sessionLogReadState("B"), "LRU：B 才是此刻最久未读的").toBe("pending");
    expect(mod.sessionLogReadState("A")).toBe("hydrated");
    expect(mod.sessionLogReadState("C")).toBe("hydrated");
    expect(stats.bytes).toBeLessThanOrEqual(budget);
  });

  it("LCB-5: 单条就超预算时保留这一条（否则每次同步读都重读几十 MB）", async () => {
    const mod = await msg();
    const budget = 100 * 1024;
    mod.__setSessionLogCacheBudgetForTests(budget);
    seedLog("A", 1, 200_000); // 单条 ≈ 400KB > 100KB

    expect(await mod.hydrateSessionLog("A")).toBe(1);
    const stats = mod.logCacheStats();
    expect(stats.entries, "只有一份时宁可超预算也留着").toBe(1);
    expect(stats.messagesRetained).toBe(1);
    expect(stats.bytes, "真实上界 = max(预算, 单条最大消息)").toBeGreaterThan(budget);
    expect(mod.sessionLogCachePartial("A"), "只有一条且完整保留 ⇒ 不算 partial").toBe(false);
    expect(mod.listMessages("A").map((m) => m.id)).toEqual(["m0"]);
  });

  it("LCB-6: 写穿不破坏窗口 —— 追加后真实条数 +1、正文仍只留 500 条尾部", async () => {
    const mod = await msg();
    seedLog("A", 520);
    expect(await mod.hydrateSessionLog("A")).toBe(520);

    mod.createMessage(
      { id: "m520", role: "user", content: "新消息", timestamp: 521 } as any,
      "A",
    );

    expect(mod.logLiveMessageCount("A"), "追加必须让真实条数 +1").toBe(521);
    expect(mod.sessionLogCachePartial("A")).toBe(true);
    const stats = mod.logCacheStats();
    expect(stats.messagesRetained, "仍只有 500 条正文驻留").toBe(500);
    expect(stats.messagesTotal).toBe(521);
    const merged = mod.listMessages("A");
    expect(merged[merged.length - 1].id, "刚写的行立刻出现在写穿镜像里").toBe("m520");
    expect(merged).toHaveLength(500);
  });

  it("LCB-7: partial 时保留全量 id —— rebuildSessionFts 的 keep_ids 不因截尾丢老行", async () => {
    const mod = await msg();
    seedLog("A", 620);
    expect(await mod.hydrateSessionLog("A")).toBe(620);
    expect(mod.sessionLogCachePartial("A")).toBe(true);

    await mod.rebuildSessionFts("A");

    const rebuild = port.__writes().filter((w) => w.command === "fts.rebuild").pop();
    expect(rebuild, "夹具前提：确实把 fts.rebuild 发给了端口").toBeTruthy();
    const keepIds = (rebuild!.params?.keep_ids ?? []) as string[];
    /**
     * 关键判据：`keep_ids` 必须是**日志全量 id**（620 个），而不是尾部窗口的 500 个。
     * 否则 `fts.rebuild` 会把"日志里有、索引里没有"的头部老行（被索引裁剪的历史）
     * 当成孤儿从全文索引删掉 —— 搜索会静默少掉 120 条。
     */
    expect(keepIds).toHaveLength(620);
    expect(keepIds[0], "最早的 id 也要在（尾部窗口里没有它）").toBe("m0");
    expect(keepIds[keepIds.length - 1]).toBe("m619");
  });

  it("LCB-9: 更新**未驻留头部**的老消息 ⇒ 真实条数不变（更新不是新增）", async () => {
    const mod = await msg();
    seedLog("A", 620);
    // 让 m0 在索引里存在（updateMessage 才能找到归属）；它因太旧不在缓存尾部窗口里
    setStoragePort(
      createFakeStoragePort({
        seed: {
          sessions: [
            { id: "A", project_id: "p1", title: "A", created_at: 1, last_message_at: 2, message_count: 1 },
          ],
          messages: [
            { id: "m0", session_id: "A", role: "user", content: "旧正文", timestamp: 1, hidden: 0, trimmed: 0 },
          ],
        },
      }),
    );

    expect(await mod.hydrateSessionLog("A")).toBe(620);
    expect(mod.sessionLogCachePartial("A")).toBe(true);
    expect(mod.logMirrorMessage("A", "m0"), "夹具前提：m0 不在驻留尾部（日志镜像里没有它）").toBeNull();

    mod.updateMessage("m0", { content: "编辑后的正文" });

    expect(
      mod.logLiveMessageCount("A"),
      "更新一条未驻留的老消息**不许**把真实条数 +1（否则每次编辑都会虚增）",
    ).toBe(620);
    expect(mod.logCacheStats().messagesTotal).toBe(620);
    expect(mod.logCacheStats().messagesRetained, "尾部窗口仍是 500 条").toBe(500);
  });

  it("LCB-8: `clearSessionLogCache()` 是完整动作（占用/逐出计数/partial 一起归零）", async () => {
    const mod = await msg();
    mod.__setSessionLogCacheBudgetForTests(250 * 1024);
    seedLog("A", 2, 40_000);
    seedLog("B", 2, 40_000);
    seedLog("C", 2, 40_000);
    await mod.hydrateSessionLog("A");
    await mod.hydrateSessionLog("B");
    await mod.hydrateSessionLog("C");
    expect(mod.logCacheStats().evictions).toBeGreaterThan(0);

    mod.clearSessionLogCache();

    expect(mod.logCacheStats()).toEqual({
      entries: 0,
      bytes: 0,
      budgetBytes: 250 * 1024, // 预算本身属于测试配置，不随缓存清空而变
      messagesRetained: 0,
      messagesTotal: 0,
      partialEntries: 0,
      evictions: 0,
      maxMessagesPerSession: 500,
    });
    expect(mod.sessionLogCachePartial("A")).toBe(false);
    expect(mod.sessionLogReadState("A")).toBe("pending");

    // 恢复默认预算，避免影响后续用例
    mod.__setSessionLogCacheBudgetForTests();
  });
});
