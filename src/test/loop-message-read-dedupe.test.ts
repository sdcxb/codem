/**
 * 第 184 波（G7）：**同一轮里不许对消息列表做两次全量读**。
 *
 * ## 缺陷形态
 *
 * `buildMessages(sessionId)` 每次迭代都做一次全量 `listMessages`（内存镜像 merge + **全量排序** + map，
 * 见 `storage/message.ts:548-631`）；紧接着同一轮里 `checkHasDocumentAttachment(sessionId)`
 * （`agentic-loop.ts` 的 P4 分支，用来决定要不要暴露 `read_attachment`）**又做了一次全量读**。
 * 一轮两次，且每个迭代都发生 —— 纯重复工作。
 *
 * ## 2026-12 根因修复后的口径
 *
 * `buildMessages` 不再全量读：它走 `listMessagesPage` 的**有界上下文窗口**。
 * 本判据因此改成：全量 `listMessages` **0 次**，分页读每轮至少 1 次；
 * 附件判定继续复用同一轮的窗口（PERF-2 的结果语义不变）。
 *
 * ## 判据
 *
 * | # | 判据 |
 * | --- | --- |
 * | PERF-1 | 一个迭代里**全量** `listMessages` 0 次（分页读 > 0） |
 * | PERF-2 | 反向对照：`read_attachment` 的暴露判定**结果不许变**（文档附件 ⇒ true；图片/无 ⇒ false） |
 * | PERF-3 | 复用只在**同一轮**生效：下一轮必须重新读（不许拿陈旧消息） |
 *
 * ## 手法说明
 *
 * **不 mock 整个 `storage/message` 模块**（它的具名导出很多，mock 少一个就报
 * `No "xxx" export is defined on the mock`，越补越偏）。这里只 `vi.spyOn`
 * **两个读方法**，计数 + 控制返回值 —— 其余模块行为保持真实。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
// 循环用的是**命名空间导入**（`import * as MessageStorage`），所以 spy 要打在这个命名空间上
import * as MessageStorage from "../core/storage/message";

const SESSION = "test-perf-dedupe";
const CWD = "C:\\perf-dedupe";

const listMessagesCalls: string[] = [];
const pageCalls: string[] = [];
let storedMessages: any[] = [];
let fullSpy: ReturnType<typeof vi.spyOn> | null = null;
let pageSpy: ReturnType<typeof vi.spyOn> | null = null;

/** 与 `listMessagesPage` 同契约的最小分页实现（keyset + 升序 + hasMore/total） */
function pageOf(
  rows: any[],
  opts: { limit: number; beforeTimestamp?: number; beforeId?: string },
) {
  const visible = rows.filter((r) => Number(r.hidden ?? 0) !== 1);
  const candidates =
    opts.beforeTimestamp === undefined
      ? visible
      : visible.filter((r) => {
          const ts = Number(r.timestamp ?? 0);
          const id = String(r.id ?? "");
          return ts < opts.beforeTimestamp! || (ts === opts.beforeTimestamp && id < opts.beforeId!);
        });
  const items = candidates.slice(-Math.max(1, Math.floor(opts.limit)));
  return {
    items,
    hasMore: candidates.length > items.length,
    oldestTimestamp: items.length > 0 ? Number(items[0].timestamp ?? 0) : null,
    total: visible.length,
  };
}

class ScriptedProvider {
  id = "perf-provider";
  name = "Perf Mock";
  isConfigured() {
    return true;
  }
  async listModels() {
    return [];
  }
  async *stream() {
    yield { type: "text_delta", text: "好" };
    yield { type: "end", finishReason: "stop" };
  }
}

async function driveOneTurn(sessionId: string, messages: any[]) {
  storedMessages = messages;
  listMessagesCalls.length = 0;
  pageCalls.length = 0;
  const loop = new AgenticLoop(new ScriptedProvider() as any, createDefaultToolRegistry(), {
    maxIterations: 1,
    model: "perf-model",
    securityMode: "full",
  });
  const events: any[] = [];
  for await (const e of loop.run(sessionId, "你好", CWD, "system")) events.push(e);
  return events;
}

describe("第 184 波 · 每轮消息读取去重（G7）", () => {
  beforeEach(() => {
    listMessagesCalls.length = 0;
    pageCalls.length = 0;
    const storage: any = MessageStorage;
    fullSpy = vi.spyOn(storage, "listMessages").mockImplementation((sid: string) => {
      listMessagesCalls.push(sid);
      return storedMessages;
    });
    pageSpy = vi.spyOn(storage, "listMessagesPage").mockImplementation(
      async (sid: string, opts: any) => {
        pageCalls.push(sid);
        return pageOf(storedMessages, opts);
      },
    );
  });

  afterEach(() => {
    fullSpy?.mockRestore();
    pageSpy?.mockRestore();
    fullSpy = null;
    pageSpy = null;
  });

  it("PERF-1: 一个迭代里**全量**读 0 次（buildMessages 只走有界分页）", async () => {
    await driveOneTurn(SESSION, [{ id: "m1", role: "user", content: "你好", timestamp: 1, hidden: false }]);
    const full = listMessagesCalls.filter((s) => s === SESSION);
    const paged = pageCalls.filter((s) => s === SESSION);
    expect(
      full.length,
      `同一轮里全量 listMessages 调了 ${full.length} 次 —— buildMessages 必须只走分页读`,
    ).toBe(0);
    expect(paged.length, "每轮至少要从存读取一次有界窗口").toBeGreaterThan(0);
  });

  it("PERF-2 反向对照：附件判定结果不变（文档附件 ⇒ true；图片/无 ⇒ false）", async () => {
    const loop: any = new AgenticLoop(new ScriptedProvider() as any, createDefaultToolRegistry(), {
      maxIterations: 1,
      model: "perf-model",
      securityMode: "full",
    });

    storedMessages = [{ id: "m1", role: "user", content: "你好", timestamp: 1, hidden: false }];
    expect(await loop.checkHasDocumentAttachment(SESSION), "没有附件 ⇒ false（read_attachment 被隐藏）").toBe(false);

    storedMessages = [
      {
        id: "m2",
        role: "user",
        content: "看这个文件",
        timestamp: 2,
        hidden: false,
        attachments: [{ type: "file", name: "a.ts" }],
      },
    ];
    expect(await loop.checkHasDocumentAttachment(SESSION), "有文档附件 ⇒ true（read_attachment 暴露）").toBe(true);

    storedMessages = [
      {
        id: "m3",
        role: "user",
        content: "看这张图",
        timestamp: 3,
        hidden: false,
        attachments: [{ type: "image", name: "a.png" }],
      },
    ];
    expect(await loop.checkHasDocumentAttachment(SESSION), "图片不算文档附件（既有语义不许变）").toBe(false);
  });

  it("PERF-3: 复用只在**同一轮**生效 —— 下一轮必须重新读（不许吃陈旧消息）", async () => {
    await driveOneTurn(SESSION, [{ id: "m1", role: "user", content: "第一轮", timestamp: 1, hidden: false }]);
    const firstFull = listMessagesCalls.filter((s) => s === SESSION).length;
    const firstPaged = pageCalls.filter((s) => s === SESSION).length;
    await driveOneTurn(SESSION, [
      { id: "m1", role: "user", content: "第一轮", timestamp: 1, hidden: false },
      { id: "m2", role: "assistant", content: "新消息", timestamp: 2, hidden: false },
    ]);
    const secondFull = listMessagesCalls.filter((s) => s === SESSION).length;
    const secondPaged = pageCalls.filter((s) => s === SESSION).length;
    expect(firstFull, "第一轮不许全量读").toBe(0);
    expect(secondFull, "第二轮同样不许全量读").toBe(0);
    expect(firstPaged, "第一轮读一次有界窗口").toBeGreaterThan(0);
    expect(secondPaged, "第二轮也必须重新读（缓存不许跨轮存活）").toBeGreaterThan(0);
  });
});
