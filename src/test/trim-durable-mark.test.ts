/**
 * 索引裁剪的**耐久事实**（2026-12）：渲染进程不再为 trim 建全量 id Set。
 *
 * ## 这条测试守的是什么
 *
 * 旧实现 `durableMessageIds(sessionId)` 为了回答"哪些消息已经写进权威 JSONL"，
 * 必须把整份会话日志扫一遍、建一个全量 id Set。会话日志可到几百 MB / 十几万条，
 * 而裁剪只需要"这一页候选能不能删"—— 内存与**会话大小**成正比，正是要消灭的形态。
 *
 * 现在：
 * - 追加/回填**成功后**逐批写 `messages.mark_log_durable`（库内事实）；
 * - `trim_candidates` 只回已标记的行（SQL `EXISTS`），空页用 `has_unmarked`
 *   如实回报"老库还没标记 ⇒ 推迟"；
 * - `messages.trim` 再拦一次（未标记绝不裁）。
 *
 * 判据：
 * 1. 追加快照之后会写耐久标记（顺序：日志成功 → 标记）；
 * 2. **10 万条未标记会话**的 trim 不发 `messages.trim`、不读日志、如实推迟；
 * 3. 裁剪代码里不再出现 `durableMessageIds`（结构判据，防回退）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  createMessage,
  trimIndexedMessages,
  clearSessionLogCache,
} from "../core/storage/message";
import * as SessionStorage from "../core/storage/session";
import * as ProjectStorage from "../core/storage/project";
import { appendSessionMessage, flushSessionLogWrites } from "../core/storage/session-jsonl";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const PROJECT = "p-durable";
const SESSION = "s-durable";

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
        if (cmd === "list_directory") return [];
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

function installBasePort(port: FakeStoragePort): void {
  setStoragePort(port as never);
  ProjectStorage.createProject({
    id: PROJECT,
    name: "P",
    path: "D:\\p",
    createdAt: 1,
    lastAccessedAt: 1,
  } as never);
  SessionStorage.createSession({
    id: SESSION,
    projectId: PROJECT,
    title: "T",
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 0,
  } as never);
}

describe("裁剪耐久事实（引擎侧标记，渲染侧不再建 id Set）", () => {
  let port: FakeStoragePort;

  beforeEach(() => {
    installFsStub();
  });

  afterEach(() => {
    setStoragePort(null);
    clearSessionLogCache();
    files.clear();
  });

  it("DUR-1: 追加成功之后写耐久标记（顺序即事实）", async () => {
    port = createFakeStoragePort();
    installBasePort(port);
    const msg = { id: "m1", role: "user", content: "hi", timestamp: 1000, status: "done" };
    createMessage(msg as never, SESSION);
    await appendSessionMessage(SESSION, msg as never);
    await flushSessionLogWrites();

    const marks = port.__writes().filter((w) => w.command === "messages.mark_log_durable");
    expect(marks.length, "追加成功后必须写耐久标记").toBeGreaterThan(0);
    expect(marks[0]?.params?.session_id).toBe(SESSION);
    expect(marks[0]?.params?.ids).toEqual(["m1"]);

    // 标记之后才成为候选、才允许裁
    const out = await trimIndexedMessages({ keepPerSession: 0 });
    expect(out.deletedMessages, "已标记的消息应被裁剪").toBe(1);
  });

  it("DUR-2 (100k): 未标记的 10 万条会话不发 messages.trim，且如实推迟", async () => {
    const N = 100_000;
    const messages = Array.from({ length: N }, (_, i) => ({
      id: `m${i}`,
      session_id: SESSION,
      role: "user",
      content: "",
      timestamp: i + 1,
      hidden: 0,
    }));
    port = createFakeStoragePort({
      seed: {
        projects: [{ id: PROJECT, name: "P", path: "D:\\p", created_at: 1, last_accessed_at: 1 }],
        sessions: [{ id: SESSION, project_id: PROJECT, title: "T", created_at: 1, last_message_at: 1 }],
        messages,
      },
    });
    setStoragePort(port as never);

    const out = await trimIndexedMessages({ keepPerSession: 500 });
    expect(
      port.__writes().some((w) => w.command === "messages.trim"),
      "未标记（耐久未知）时一条都不许裁",
    ).toBe(false);
    expect(out.deletedMessages, "全部推迟，不是删除").toBe(0);
    expect(out.skippedNoLog, "必须归因为「耐久未知」而不是 0 候选").toBeGreaterThan(0);
    // 行仍然可见（没有被偷偷隐藏）
    const stillVisible = (port.__table("messages") as Array<Record<string, unknown>>).filter(
      (r) => Number(r.hidden ?? 0) === 0,
    ).length;
    expect(stillVisible).toBe(N);
  }, 60_000);

  it("DUR-3: 裁剪实现里不再出现 durableMessageIds（结构判据，防回退）", () => {
    const src = readFileSync(resolve(process.cwd(), "src/core/storage/message.ts"), "utf8");
    expect(
      src.includes("durableMessageIds"),
      "trim 不许再建全量 id Set（耐久性已经是库内事实）",
    ).toBe(false);
    const jsonl = readFileSync(resolve(process.cwd(), "src/core/storage/session-jsonl.ts"), "utf8");
    expect(
      jsonl.includes("messages.mark_log_durable"),
      "追加成功路径必须写耐久标记",
    ).toBe(true);
  });
});
