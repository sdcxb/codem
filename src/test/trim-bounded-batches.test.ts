/**
 * 索引裁剪的**有界批处理**（2026-12，取代"超大会话跳过"）。
 *
 * ## 这一组守的是什么（用户已否决的策略）
 *
 * 上一版对 `message_count > 5000` 的会话直接跳过（`skippedOversized`），
 * 并为此要求先 `ensureLoaded` 整会话镜像。用户指出：跳过是**有损**的 ——
 * 如果某个项目全是超大对话，这些会话将永远不被维护。
 *
 * 现在的契约：
 * 1. 候选由引擎按页给（`messages.trim_candidates`，只回 id/timestamp），写入按批
 *    （`messages.trim`）—— 渲染进程**一次只持有一页候选**，与 20k/100k 行无关；
 * 2. 不按 `message_count` / 镜像截断跳过任何会话（**没有** `skippedOversized` 字段）；
 * 3. 每轮只检查一部分会话（`sessionBudget`），但那是**轮转推迟**：
 *    连续几轮之内每个会话都会被轮到（本文件用 6 会话 × 3 轮验证覆盖 100%）。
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

/** 内存文件系统桩（耐久性检查要读权威 JSONL） */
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

interface SeededSession {
  id: string;
  count: number;
  /** 写入会话行时的 `message_count`（可以故意造得比真实行数大——旧实现会据此跳过） */
  reportedCount?: number;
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

async function seedSessions(sessions: SeededSession[]): Promise<FakeStoragePort> {
  for (const spec of sessions) {
    SESSION_META.push({
      id: spec.id,
      project_id: "",
      title: `会话 ${spec.id}`,
      created_at: 1,
      last_message_at: spec.count,
      message_count: spec.reportedCount ?? spec.count,
      pinned: 0,
    });
    // 权威 JSONL：只写 id（耐久性检查要的就是 id 集合；正文不需要为测试造大）
    const lines: string[] = [];
    for (let i = 0; i < spec.count; i++) {
      SESSION_ROWS.push(messageRow(spec.id, i));
      lines.push(
        JSON.stringify({
          v: 1,
          id: `${spec.id}-m${i}`,
          sessionId: spec.id,
          role: "user",
          content: "x",
          timestamp: 1_700_000_000_000 + i,
        }),
      );
    }
    files.set(await sessionLogPath(spec.id), lines.join("\n") + "\n");
  }
  const port = createFakeStoragePort({
    seed: { sessions: SESSION_META, messages: SESSION_ROWS },
  });
  setStoragePort(port);
  /*
   * 2026-12：耐久性现在是库内事实（`message_log_durable`），裁剪只认已标记的行。
   * 本用例为了"不造正文"直接写 JSONL 文件（不经过 append 路径），所以这里补一次标记，
   * 等价于"日志里已经有这些 id"这一事实（真实路径由追加成功后写标记）。
   */
  const command = (port.data as unknown as {
    command?: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>;
  }).command;
  if (typeof command === "function") {
    for (const spec of sessions) {
      const ids = Array.from({ length: spec.count }, (_, i) => `${spec.id}-m${i}`);
      for (let i = 0; i < ids.length; i += 500) {
        await command.call(port.data, "messages.mark_log_durable", {
          session_id: spec.id,
          ids: ids.slice(i, i + 500),
        });
      }
    }
  }
  return port;
}

function visibleIds(port: FakeStoragePort, sid: string): string[] {
  const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
  return rows
    .filter((r) => r.session_id === sid && Number(r.hidden ?? 0) === 0)
    .map((r) => String(r.id));
}

function trimmedCount(port: FakeStoragePort, sid: string): number {
  const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
  return rows.filter(
    (r) =>
      r.session_id === sid &&
      Number(r.hidden ?? 0) === 1 &&
      Number(r.trimmed ?? 0) === 1,
  ).length;
}

/** 数一数某方法被调用了几次（不改变返回值） */
function countCalls(owner: object, key: string): { count: () => number } {
  const original = (owner as any)[key].bind(owner);
  let n = 0;
  (owner as any)[key] = (...args: any[]) => {
    n++;
    return original(...args);
  };
  return { count: () => n };
}

/** 去重后的裁剪批次（假端口同一次逻辑写会在 command / persist 两处各记一条） */
function trimBatches(port: FakeStoragePort): Array<string[]> {
  const byKey = new Map<string, string[]>();
  for (const write of port.__writes()) {
    if (write.command !== "messages.trim") continue;
    const ids = ((write.params?.ids as string[] | undefined) ?? []).map(String);
    byKey.set(JSON.stringify(ids), ids);
  }
  return [...byKey.values()];
}

describe("索引裁剪的有界批处理（20k 行会话 + 轮转覆盖）", () => {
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
    clearSessionLogCache();
  });

  it("TRIM-P0-1: 2 万行会话按 500/批 裁完，**零整会话载入、零正文读取**", async () => {
    const TOTAL = 20_000;
    const KEEP = 500;
    const port = await seedSessions([{ id: "big", count: TOTAL }]);

    // 任何"读整会话"的入口都必须零调用（旧实现会 ensureLoaded + list 全量）
    const ensureCalls = countCalls(port.messages as unknown as object, "ensureLoaded");
    const listCalls = countCalls(port.messages as unknown as object, "list");

    const out = await trimIndexedMessages({ keepPerSession: KEEP });

    expect(out.deletedMessages).toBe(TOTAL - KEEP);
    expect(out.examinedSessions).toBe(1);
    expect(out.deferredSessions).toBe(0);
    expect(
      (out as unknown as Record<string, unknown>).skippedOversized,
      "skippedOversized 必须彻底消失（跳过策略已被推翻）",
    ).toBeUndefined();
    expect(ensureCalls.count(), "裁剪不许再 ensureLoaded 整会话镜像").toBe(0);
    expect(listCalls.count(), "裁剪不许再 list 整会话消息（正文零载入）").toBe(0);

    // 行一条都没少（软标记），可见 = keep，其余全是 hidden+trimmed
    const rows = port.__table("messages") as unknown as Array<Record<string, unknown>>;
    expect(rows.length, "裁剪是软标记：行必须留在库里（message_feedback 外键目标）").toBe(TOTAL);
    expect(visibleIds(port, "big").length).toBe(KEEP);
    expect(trimmedCount(port, "big")).toBe(TOTAL - KEEP);

    // 每批 ≤ 500，且确实是多批（不是一次塞入 19,500 个 id）
    const batches = trimBatches(port);
    expect(batches.length, "19,500 / 500 = 39 批").toBe((TOTAL - KEEP) / 500);
    for (const ids of batches) {
      expect(ids.length, "单批不许超过候选页上限").toBeLessThanOrEqual(500);
    }
    expect(
      port.__writes().some((w) => w.command === "messages.delete"),
      "裁剪不许退化成 messages.delete（尤其不能硬删除）",
    ).toBe(false);
  });

  it("TRIM-P0-2: 会话按轮转**推迟**而非跳过 —— 3 轮覆盖全部 6 个会话", async () => {
    const sessions: SeededSession[] = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      count: 10,
    }));
    const port = await seedSessions(sessions);

    // 每轮只检查 2 个会话（模拟"维护不许一次占满"的资源调度）
    const first = await trimIndexedMessages({ keepPerSession: 5, sessionBudget: 2 });
    expect(first.examinedSessions).toBe(2);
    expect(first.deferredSessions, "其余 4 个只是推迟，不是跳过").toBe(4);

    const second = await trimIndexedMessages({ keepPerSession: 5, sessionBudget: 2 });
    expect(second.examinedSessions).toBe(2);
    expect(second.deferredSessions).toBe(2);

    const third = await trimIndexedMessages({ keepPerSession: 5, sessionBudget: 2 });
    expect(third.examinedSessions).toBe(2);
    expect(third.deferredSessions).toBe(0);

    expect(first.deletedMessages + second.deletedMessages + third.deletedMessages).toBe(30);
    for (const { id } of sessions) {
      expect(visibleIds(port, id).length, `会话 ${id} 必须保留最新 5 条`).toBe(5);
      expect(trimmedCount(port, id), `会话 ${id} 的旧 5 条必须被裁`).toBe(5);
    }

    // 第 4 轮：没有可裁的了（不是"跳过"，是真的没有候选）
    const fourth = await trimIndexedMessages({ keepPerSession: 5, sessionBudget: 2 });
    expect(fourth.deletedMessages).toBe(0);
    expect(fourth.examinedSessions).toBe(2);
  });

  it("TRIM-P0-3: `message_count` 再大也不跳过（旧实现会按 6000 > 5000 直接跳过）", async () => {
    const port = await seedSessions([{ id: "huge-but-small", count: 3, reportedCount: 999_999 }]);
    const out = await trimIndexedMessages({ keepPerSession: 1 });

    expect(out.deletedMessages, "3 行保留 1 条 ⇒ 裁 2 条").toBe(2);
    expect(out.examinedSessions).toBe(1);
    expect(
      (out as unknown as Record<string, unknown>).skippedOversized,
      "不许因为 message_count 跳过",
    ).toBeUndefined();
    expect(trimmedCount(port, "huge-but-small")).toBe(2);
  });
});
