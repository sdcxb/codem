/**
 * 索引裁剪**不再依赖消息镜像**（2026-12，推翻"超大会话跳过/等镜像就绪"）。
 *
 * ## 这条测试守的语义变化
 *
 * 旧实现必须先 `ensureLoaded(sessionId)` 把整会话消息（含正文）拉进渲染进程，
 * 于是：镜像异步就绪时整条裁剪**跳过每一个会话**（第 44 轮），超大会话被
 * `message_count > 5000` **直接跳过**（2026-12 上一版，用户否决）。
 *
 * 现在候选由引擎 SQL 给（`messages.trim_candidates`，一页只有 id/timestamp），
 * 写入由 `messages.trim` 批量标记。因此：
 * - 消息镜像**是否就绪 / 是否被截断**都与裁剪无关（本文件第一条用例同时施加两者）；
 * - `ensureLoaded` / `list` **一次都不该被调用**（否则又回到"为裁索引读整份正文"）；
 * - 引擎没有结构化命令通道时如实报 `failedSessions`（不是静默 0 条）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import { domainEnsureLoaded } from "../core/storage/domain-store";
import { createMessage, trimIndexedMessages, clearSessionLogCache } from "../core/storage/message";
import * as SessionStorage from "../core/storage/session";
import * as ProjectStorage from "../core/storage/project";
import { appendSessionMessage, flushSessionLogWrites, __resetJsonlCache } from "../core/storage/session-jsonl";
import type { Message } from "../store";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const PROJECT = "p-trim-engine";
const SESSION = "s-trim-engine";

/** 内存文件系统桩（JSONL 追加/读取要用）—— 照 `session-jsonl-index.test.ts` 的做法 */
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

function seedMessages(n: number): void {
  for (let i = 0; i < n; i++) {
    const msg: Message = {
      id: `m${i}`,
      role: "user",
      content: `内容 ${i}`,
      timestamp: 1000 + i,
      status: "done",
    } as Message;
    createMessage(msg, SESSION);
    appendSessionMessage(SESSION, msg);
  }
}

/** 会话清单来自 `domainReadMany("sessions")`，而域镜像也是异步的 —— 先等它就绪 */
async function warmSessionsMirror(): Promise<void> {
  await new Promise<void>((resolve) => {
    domainEnsureLoaded("sessions", () => resolve());
    setTimeout(resolve, 50);
  });
}

/**
 * 附件镜像同样是异步域。裁剪读它是为了**排除附件消息**（附件行不在 JSONL 里）；
 * 镜像未就绪时新实现会如实报 `skippedAttachmentsUnknown` 并推迟——这里先把它预热，
 * 好让"消息镜像没就绪"成为本用例唯一被施加的前提。
 */
async function warmAttachmentsMirror(): Promise<void> {
  await new Promise<void>((resolve) => {
    domainEnsureLoaded("attachments", () => resolve());
    setTimeout(resolve, 50);
  });
}

/** 数一数某方法被调用了几次（不改变返回值） */
function countCalls<T extends (...args: any[]) => any>(owner: object, key: string): { count: () => number } {
  const original = (owner as any)[key].bind(owner);
  let n = 0;
  (owner as any)[key] = (...args: Parameters<T>) => {
    n++;
    return original(...args);
  };
  return { count: () => n };
}

describe("索引裁剪不再依赖消息镜像（引擎侧候选 + 批量标记）", () => {
  let port: FakeStoragePort;

  beforeEach(() => {
    installFsStub();
    __resetJsonlCache();
    clearSessionLogCache();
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
  });

  afterEach(() => {
    setStoragePort(null);
    clearSessionLogCache();
  });

  it("TRIM-ENGINE-1: 镜像异步未就绪**且被标截断**时，裁剪仍然执行（且一次都不读消息镜像）", async () => {
    port = createFakeStoragePort({
      asyncLoad: true,
      seed: {
        sessions: [
          { id: SESSION, project_id: PROJECT, title: "T", created_at: 1, last_message_at: 1, message_count: 0 },
        ],
      },
    });
    setStoragePort(port);
    seedMessages(6);
    await flushSessionLogWrites();
    await warmSessionsMirror();
    await warmAttachmentsMirror();

    // 施加上一版会让它跳过的两个前提：镜像没就绪 + 被标截断
    (port.messages as unknown as { __setTruncated: (v: boolean, sid?: string) => void }).__setTruncated(
      true,
      SESSION,
    );
    const ensureCalls = countCalls(port.messages as unknown as object, "ensureLoaded");
    const listCalls = countCalls(port.messages as unknown as object, "list");

    const out = await trimIndexedMessages({ keepPerSession: 2 });

    expect(out.deletedMessages, "镜像状态不该再让裁剪跳过：应当裁掉 4 条").toBe(4);
    expect(out.examinedSessions).toBe(1);
    expect(
      (out as unknown as Record<string, unknown>).skippedOversized,
      "skippedOversized 必须彻底消失（跳过策略已被推翻）",
    ).toBeUndefined();
    expect(
      (out as unknown as Record<string, unknown>).skippedNotLoaded,
      "不再有「镜像未就绪」这个跳过原因",
    ).toBeUndefined();
    expect(ensureCalls.count(), "裁剪不许再 ensureLoaded 整会话消息").toBe(0);
    expect(listCalls.count(), "裁剪不许再 list 整会话消息（正文零载入）").toBe(0);
  });

  it("TRIM-ENGINE-2: 引擎没有结构化命令能力时如实报 failedSessions（不假装『0 条』）", async () => {
    port = createFakeStoragePort({
      seed: {
        sessions: [
          { id: SESSION, project_id: PROJECT, title: "T", created_at: 1, last_message_at: 1, message_count: 0 },
        ],
      },
    });
    setStoragePort(port);
    seedMessages(3);
    await flushSessionLogWrites();
    await warmSessionsMirror();

    delete (port.data as unknown as { command?: unknown }).command;

    const out = await trimIndexedMessages({ keepPerSession: 1 });

    expect(out.deletedMessages).toBe(0);
    expect(out.failedSessions, "能力缺失必须被如实计数（它与『没有可裁的』是两件事）").toBe(1);
    expect(
      port.__writes().some((w) => w.command === "messages.trim"),
      "命令通道不可用时不该发出任何裁剪写",
    ).toBe(false);
  });
});
