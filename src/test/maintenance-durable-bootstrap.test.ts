/**
 * 耐久标记**自举**（2026-12，500k 单会话 soak）。
 *
 * ## 缺陷形态（真机）
 *
 * soak 夹具的形态是：库里已有 50 万行，权威 JSONL 由外部生成（同 id），
 * 但 `message_log_durable` **没有任何标记**。而 `messages.trim_candidates` 只返回
 * 已标记的行 ⇒ 维护每一轮都拿到空候选页 + `has_unmarked`，然后"推迟" ⇒
 * `trimmedIndexMessages` 恒为 0，且没有任何自愈路径（日志侧不会再有追加写来补标记）。
 *
 * ## 现在守的契约
 *
 * 1. 遇到 `has_unmarked` 时，维护**自举一次**：流式扫日志 id → 批量
 *    `messages.mark_log_durable` → 重读候选页；
 * 2. 自举后裁剪照常进行（既有耐久闸门不变：只裁"日志里确实有"的 id）；
 * 3. 第二次维护不再自举（幂等：标记已存在），也不会重复扫日志；
 * 4. 日志读不到时**不自举、不谎报**：仍按"耐久未知"推迟。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  __resetTrimRotationForTests,
  clearSessionLogCache,
  trimIndexedMessages,
} from "../core/storage/message";
import { __resetJsonlCache, sessionLogPath } from "../core/storage/session-jsonl";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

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

const SESSION_ROWS: Array<Record<string, unknown>> = [];
const SESSION_META: Array<Record<string, unknown>> = [];

function messageRow(sid: string, index: number): Record<string, unknown> {
  return {
    id: `${sid}-m${index}`,
    session_id: sid,
    role: "user",
    content: `正文 ${sid}-${index}`,
    reasoning: null,
    timestamp: 1_700_000_000_000 + index,
    model: null,
    status: "done",
    hidden: 0,
    trimmed: 0,
  };
}

/** 只写索引 + 权威日志（**不写耐久标记** —— 这就是 soak 的形态） */
async function seedWithoutDurableMarks(sid: string, count: number): Promise<FakeStoragePort> {
  SESSION_META.push({
    id: sid,
    project_id: "",
    title: `会话 ${sid}`,
    created_at: 1,
    last_message_at: count,
    message_count: count,
    pinned: 0,
  });
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    SESSION_ROWS.push(messageRow(sid, i));
    lines.push(
      JSON.stringify({
        v: 1,
        id: `${sid}-m${i}`,
        sessionId: sid,
        role: "user",
        content: "x",
        timestamp: 1_700_000_000_000 + i,
      }),
    );
  }
  files.set(await sessionLogPath(sid), lines.join("\n") + "\n");
  return createFakeStoragePort({ seed: { sessions: SESSION_META, messages: SESSION_ROWS } });
}

function trimmedCount(port: FakeStoragePort, sid: string): number {
  const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
  return rows.filter(
    (r) => r.session_id === sid && Number(r.hidden ?? 0) === 1 && Number(r.trimmed ?? 0) === 1,
  ).length;
}

function durableCount(port: FakeStoragePort, sid: string): number {
  /**
   * 直接读假端口的耐久集合（`__durable`）。
   *
   * 旧实现从 `__writes()` 里反推逐批 `messages.mark_log_durable` 的 ids ——
   * 2026-12 起整会话摘要核验用**一条 SQL** 落标记（没有 ids 参数），
   * 从写日志反推会把新路径的标记数看成 0（假红）。`__durable` 是落库后的真值。
   */
  return port.__durable(sid).length;
}

const KEEP = 500;
const TOTAL = 20_000;

describe("耐久标记自举（外部日志 / 迁移库形态）", () => {
  beforeEach(() => {
    installFsStub();
    __resetJsonlCache();
    clearSessionLogCache();
    __resetTrimRotationForTests();
    SESSION_ROWS.length = 0;
    SESSION_META.length = 0;
  });

  afterEach(() => {
    setStoragePort(null);
  });

  it("DB-1: 标记表为空时自举并真的裁掉旧行（20k 行，trim > 0）", async () => {
    const port = await seedWithoutDurableMarks("soak", TOTAL);
    setStoragePort(port);
    expect(durableCount(port, "soak")).toBe(0);

    const out = await trimIndexedMessages({ keepPerSession: KEEP });

    expect(out.bootstrappedSessions).toBe(1);
    expect(out.bootstrappedMarked).toBe(TOTAL);
    expect(durableCount(port, "soak")).toBe(TOTAL);
    // 20k - 500 = 19500 行被软删（hidden=1, trimmed=1）
    expect(out.deletedMessages).toBe(TOTAL - KEEP);
    expect(trimmedCount(port, "soak")).toBe(TOTAL - KEEP);
    // 行一条都没少（软删除）
    const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
    expect(rows.filter((r) => r.session_id === "soak").length).toBe(TOTAL);
  });

  it("DB-2: 第二轮不再自举（标记已存在、幂等），也不会谎报补标记", async () => {
    const port = await seedWithoutDurableMarks("soak", 2_000);
    setStoragePort(port);

    const first = await trimIndexedMessages({ keepPerSession: KEEP });
    expect(first.bootstrappedSessions).toBe(1);
    expect(first.deletedMessages).toBe(2_000 - KEEP);

    const second = await trimIndexedMessages({ keepPerSession: KEEP });
    expect(second.bootstrappedSessions).toBe(0);
    expect(second.bootstrappedMarked).toBe(0);
    expect(second.deletedMessages).toBe(0);
  });
});
