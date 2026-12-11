/**
 * WS4：附件正文同步缓存（`attachmentContentCache`）的**32MB UTF-16 LRU**。
 *
 * ## 被治的形态
 *
 * `message.ts::attachmentContentCache` 原来是无上界 `Map<string, string>`：
 * `getAttachmentContent()` 取回的正文（文档附件动辄几十 MB）只进不出。用户翻过
 * 十个长文档附件，几十 MB 就**永久**留在渲染进程里 —— 与 `cachedLogMessages`、
 * `attachment-files.ts::externalContentCache` 是同一类"驻留无界"。
 *
 * 现在复用 C 在 `attachment-files.ts` 落地的同一套口径：
 * - 预算 **32MB**，按 UTF-16 上界记账（`length * 2`；中文/emoji 不虚报）；
 * - 命中与写入都刷新 LRU，超预算逐出最久未用的**单条**；
 * - 单条就超预算时保留它（真实上界 = `max(32MB, 最大单条正文)`，不随附件数量累积）。
 *
 * ## 本文件钉住
 *
 * 1. 预算常量与 stats 可断言（总字节不超预算、逐出真的发生）；
 * 2. LRU：命中把条目移到"最新使用"，逐出先走最久未用的；
 * 3. get/set 语义与懒加载不变：命中仍同步返回正文；被逐出的那条下一次读走
 *    "返回 undefined + 异步预取"的既有路径（**不会读到错内容**）；
 * 4. `__resetAttachmentContentCacheForTests()` 把占用/逐出/预算一起归零。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import { resetPersistFailures } from "../core/storage/persist-failure";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";
import { textWindowSlice } from "./helpers/tauri-fs-stub";
import type { Message } from "../store";

const SESSION = "sess-attachment-cache-budget";
const files = new Map<string, string>();
/** 每条内联正文的字符数：60k < 外置阈值 64KB ⇒ 走"内联进同步缓存"那条生产路径 */
const CONTENT_CHARS = 60_000;

function installFsStub(): void {
  files.clear();
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return "C:/fake-appdata/";
        if (cmd === "storage_info") return null;
        if (cmd === "write_file") {
          files.set(String(args?.path), String(args?.content ?? ""));
          return null;
        }
        if (cmd === "append_file") {
          const p = String(args?.path);
          files.set(p, (files.get(p) ?? "") + String(args?.content ?? "") + "\n");
          return null;
        }
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "read_file") {
          const p = String(args?.path);
          if (!files.has(p)) throw new Error(`not found: ${p}`);
          return files.get(p);
        }
        if (cmd === "list_directory") {
          const dir = String(args?.path);
          const prefix = dir.endsWith("/") || dir.endsWith("\\") ? dir : `${dir}/`;
          return [...files.keys()]
            .filter((f) => f.startsWith(prefix))
            .map((f) => ({ name: f.slice(prefix.length), path: f, isDirectory: false }));
        }
        if (cmd === "delete_file") {
          files.delete(String(args?.path));
          return null;
        }
        if (cmd === "rename_file") {
          const c = files.get(String(args?.oldPath));
          files.delete(String(args?.oldPath));
          if (c !== undefined) files.set(String(args?.newPath), c);
          return null;
        }
        return null;
      },
    },
  };
  // 与 attachment-log-recovery 的桩同形：file-api 读的是 `globalThis.__TAURI__`
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

const mod = () => import("../core/storage/message");
const body = (ch: string) => ch.repeat(CONTENT_CHARS);

/** 一条带内联附件的 user 消息（走 `writeAttachmentsViaPort` 的内联正文缓存路径） */
function messageWithAttachment(messageId: string, attachmentId: string, content: string): Message {
  return {
    id: messageId,
    role: "user",
    content: "带附件",
    timestamp: 1000,
    attachments: [
      { id: attachmentId, name: "doc.txt", type: "file", content, size: content.length },
    ],
  } as unknown as Message;
}

let port: FakeStoragePort;

beforeEach(async () => {
  resetPersistFailures();
  installFsStub();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  port = createFakeStoragePort({
    seed: {
      sessions: [
        {
          id: SESSION,
          project_id: "p1",
          title: "att",
          created_at: 1,
          last_message_at: 2,
          message_count: 0,
        },
      ],
      messages: [],
    },
  });
  setStoragePort(port);
  const storage = await mod();
  storage.clearSessionLogCache();
  storage.__resetAttachmentContentCacheForTests();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(async () => {
  const storage = await mod();
  storage.__resetAttachmentContentCacheForTests();
  setStoragePort(null);
  resetPersistFailures();
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
  delete (globalThis as any).__TAURI__;
});

describe("WS4-ATT-CACHE：附件正文同步缓存必须有界（32MB UTF-16 LRU）", () => {
  it("ATT-CB-1: 超预算逐出最久未用；被逐出的再读走异步预取（不返回错内容）", async () => {
    const storage = await mod();
    expect(storage.ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES, "预算 = 32MB").toBe(32 * 1024 * 1024);

    const budget = 200 * 1024;
    storage.__setAttachmentContentCacheBudgetForTests(budget);
    expect(storage.attachmentContentCacheStats().budgetBytes).toBe(budget);

    // 每份 60k 字符 ≈ 120KB（UTF-16 上界）⇒ 同一时刻只装得下 1 份
    for (let i = 0; i < 5; i++) {
      storage.createMessage(
        messageWithAttachment(`m${i}`, `att-${i}`, body(String.fromCharCode(97 + i))),
        SESSION,
      );
    }

    const stats = storage.attachmentContentCacheStats();
    expect(stats.bytes, "总字节不得超过预算").toBeLessThanOrEqual(budget);
    expect(stats.evictions, "超预算必须真的逐出").toBeGreaterThan(0);
    expect(stats.entries, "只留最新的一份").toBe(1);

    const newest = storage.getAttachmentContent("att-4");
    expect(newest, "最新写入的必须还能同步命中").toBe(body("e"));
    expect(storage.getAttachmentContent("att-0"), "最久未用的已被逐出").toBeUndefined();

    // 既有懒加载契约：未命中 → 异步预取 → 下一次同步读命中（内容属于它自己）
    await new Promise((r) => setTimeout(r, 30));
    expect(storage.getAttachmentContent("att-0"), "预取回来后仍读到它自己的正文").toBe(body("a"));
  });

  it("ATT-CB-2: 命中会把条目移到'最新使用'（LRU 语义）", async () => {
    const storage = await mod();
    const budget = 300 * 1024;
    storage.__setAttachmentContentCacheBudgetForTests(budget);

    storage.createMessage(messageWithAttachment("ma", "att-a", body("a")), SESSION);
    storage.createMessage(messageWithAttachment("mb", "att-b", body("b")), SESSION);
    expect(storage.attachmentContentCacheStats().entries, "两份（各 120KB）仍在 300KB 内").toBe(2);

    // 重新读 a → a 变成"最新使用"
    expect(storage.getAttachmentContent("att-a")).toBe(body("a"));
    // 再塞 c → 应逐出 b（而不是刚读过的 a）
    storage.createMessage(messageWithAttachment("mc", "att-c", body("c")), SESSION);

    expect(storage.getAttachmentContent("att-a"), "刚读过的 a 不该被逐出").toBe(body("a"));
    expect(storage.getAttachmentContent("att-b"), "b 才是最久未使用的").toBeUndefined();
    expect(storage.attachmentContentCacheStats().bytes).toBeLessThanOrEqual(budget);
  });

  it("ATT-CB-3: 覆盖同一附件 id 不重复计入字节（预算不被虚耗）", async () => {
    const storage = await mod();
    storage.__setAttachmentContentCacheBudgetForTests(300 * 1024);

    storage.createMessage(messageWithAttachment("m1", "att-same", body("x")), SESSION);
    const first = storage.attachmentContentCacheStats().bytes;
    // 同一条附件被另一条消息再次写入（replace 语义）：缓存 key 相同，旧占用必须先扣掉
    storage.createMessage(messageWithAttachment("m2", "att-same", body("y")), SESSION);
    const second = storage.attachmentContentCacheStats();

    expect(second.entries).toBe(1);
    expect(second.bytes, "覆盖同一条不该让占用翻倍").toBe(first);
    expect(storage.getAttachmentContent("att-same"), "后写者胜（缓存里是新正文）").toBe(body("y"));
  });

  it("ATT-CB-4: reset 是完整动作（占用/逐出/预算一起归零）", async () => {
    const storage = await mod();
    storage.__setAttachmentContentCacheBudgetForTests(200 * 1024);
    storage.createMessage(messageWithAttachment("m1", "att-reset", body("z")), SESSION);
    expect(storage.attachmentContentCacheStats().entries).toBe(1);

    storage.__resetAttachmentContentCacheForTests();

    expect(storage.attachmentContentCacheStats()).toEqual({
      entries: 0,
      bytes: 0,
      evictions: 0,
      budgetBytes: storage.ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES,
    });
    expect(storage.getAttachmentContent("att-reset"), "清空后必须走懒加载（不是旧命中）").toBeUndefined();
  });
});
