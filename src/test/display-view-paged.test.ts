/**
 * DisplayView 分页读（2026-12 R3）：fork / 手机不再整份物化。
 *
 * ## 守什么
 *
 * 1. **语义不变**：把分页页拼起来必须与 `listDisplayMessages` 逐条相同 ——
 *    - 没有 epoch ⇒ 模型视图；
 *    - 只有 compact ⇒ 模型投影（最新 marker + cutoff 之后）；
 *    - 有 switch ⇒ 完整时间线（旧段不丢）。
 * 2. **手机 session.get**：`limit` 仍是「最后 N 条」，switch/无 switch 两种形态都一致。
 * 3. **2 万条会话分叉**（中段/最后）：0 次 `listDisplayMessages` /
 *    `listTimelineMessages` / `listMessages`，每次 `messages.page` 的 limit ≤ 500，
 *    复制顺序与区间（到下一轮 user 为止）与旧实现一致。
 * 4. **页大小有界**：所有分页请求都 ≤ 500（引擎硬上限）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import * as MessageStorage from "../core/storage/message";
import {
  createMessage,
  listDisplayMessages,
  listDisplayMessagesPage,
  listMessages,
  listTimelineMessages,
} from "../core/storage/message";
import { buildContextEpochMetadata } from "../core/context/context-view";
import { readRemoteMessages } from "../core/remote/desktop-engine";
import { useProjectStore } from "../core/store";
import { __awaitPendingWrites, domainEnsureLoaded } from "../core/storage/domain-store";
import * as SessionStorage from "../core/storage/session";

const S = "sess-display-paged";
const PROJECT = "proj-display-paged";

let port: ReturnType<typeof createFakeStoragePort>;

type AnyRow = Record<string, unknown>;

function switchMarker(cutoffMessageId: string, seq = 2) {
  return buildContextEpochMetadata({
    epochId: `compact-switch-${seq}`,
    cutoffMessageId,
    createdAt: 100 * seq,
    removedCount: 1,
    keptCount: 1,
    trigger: "switch",
    kind: "switch",
    segmentSeq: seq,
  }) ?? undefined;
}

function compactMarker(cutoffMessageId: string, createdAt = 100) {
  return buildContextEpochMetadata({
    epochId: `compact-${createdAt}-1`,
    cutoffMessageId,
    createdAt,
    removedCount: 1,
    keptCount: 1,
    trigger: "auto",
    kind: "compact",
    segmentSeq: 1,
  }) ?? undefined;
}

function readSource(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

/** 用分页 API 把 DisplayView 从新到旧翻完（测试侧复刻客户端的翻页） */
async function readAllDisplayPages(
  sessionId: string,
  pageLimit: number,
): Promise<{ items: ReturnType<typeof listDisplayMessages>; view: string; pages: number }> {
  const items: ReturnType<typeof listDisplayMessages> = [];
  let before: { beforeTimestamp: number; beforeId: string } | undefined;
  let pages = 0;
  for (;;) {
    const page = await listDisplayMessagesPage(sessionId, { limit: pageLimit, ...(before ?? {}) });
    pages += 1;
    items.unshift(...page.items);
    if (!page.hasMore) return { items, view: page.view, pages };
    expect(page.items.length, "还有更早的页时本页不能是空页").toBeGreaterThan(0);
    const first = page.items[0];
    before = { beforeTimestamp: Number(first.timestamp ?? 0), beforeId: String(first.id) };
  }
}

async function seedForkableSession(messageCount: number) {
  const proj = { id: PROJECT, name: "P", path: "C:\\repo", createdAt: 1, lastAccessedAt: 1 };
  await port.data.execute("crud.upsert", {
    table: "sessions",
    mode: "replace",
    rows: [{
      id: S, project_id: PROJECT, title: "源", model: null,
      created_at: 1, last_message_at: messageCount, message_count: messageCount, pinned: 0,
    }],
  });
  await new Promise<void>((resolve) => { domainEnsureLoaded("sessions", () => resolve()); });
  expect(SessionStorage.getSession(S), "源会话必须真的在域镜像里").toBeTruthy();
  useProjectStore.setState({
    projects: [proj] as never,
    currentProject: proj as never,
    sessions: [{
      id: S, projectId: PROJECT, title: "源", createdAt: 1, lastMessageAt: messageCount, messageCount, pinned: false,
    }] as never,
  });
}

/** 2 万条：每 100 条一个 user（其余 assistant），时间戳严格递增 */
function makeLargeRows(): AnyRow[] {
  const rows: AnyRow[] = [];
  for (let i = 0; i < 20_000; i += 1) {
    rows.push({
      id: `g${i}`,
      session_id: S,
      role: i % 100 === 0 ? "user" : "assistant",
      content: `m${i}`,
      timestamp: i + 1,
      status: "done",
    });
  }
  return rows;
}

describe("DisplayView 分页读 —— 语义与 listDisplayMessages 逐条一致", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    port = createFakeStoragePort({
      seed: { sessions: [{ id: S, project_id: PROJECT, title: "t", created_at: 0, last_message_at: 0, message_count: 0 }] },
    });
    setStoragePort(port);
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("PV-1: 没有 epoch ⇒ 模型视图；分页拼回与 listDisplayMessages 逐条相同", async () => {
    for (let i = 1; i <= 7; i += 1) {
      createMessage({ id: `m${i}`, role: i % 2 === 0 ? "assistant" : "user", content: `第${i}条`, timestamp: i, status: "done" }, S);
    }
    const expected = listDisplayMessages(S).map((m) => m.id);
    const got = await readAllDisplayPages(S, 3);
    expect(got.view).toBe("model");
    expect(got.pages, "7 条 / 每页 3 条 ⇒ 至少 3 页").toBeGreaterThanOrEqual(3);
    expect(got.items.map((m) => m.id)).toEqual(expected);
  });

  it("PV-2: 只有 compact epoch ⇒ 模型投影（marker 在最前 + cutoff 之后）", async () => {
    createMessage({ id: "m1", role: "user", content: "旧", timestamp: 1, status: "done" }, S);
    createMessage({ id: "m2", role: "assistant", content: "旧答", timestamp: 2, status: "done" }, S);
    createMessage({
      id: "compact-100-1",
      role: "user",
      content: "[上下文已自动压缩]",
      timestamp: 3,
      status: "done",
      metadata: compactMarker("m2"),
    }, S);

    const expected = listDisplayMessages(S).map((m) => m.id);
    expect(expected, "前提：投影把旧消息裁掉").toEqual(["compact-100-1", "m2"]);
    for (const pageLimit of [1, 2, 5]) {
      const got = await readAllDisplayPages(S, pageLimit);
      expect(got.view).toBe("model");
      expect(got.items.map((m) => m.id), `页大小 ${pageLimit} 也要拼出同一序列`).toEqual(expected);
    }
  });

  it("PV-3: 有 switch epoch ⇒ 完整时间线（旧段不丢）", async () => {
    createMessage({ id: "m1", role: "user", content: "换段之前", timestamp: 1, status: "done" }, S);
    createMessage({ id: "m2", role: "assistant", content: "换段之前答", timestamp: 2, status: "done" }, S);
    createMessage({
      id: "compact-switch-2",
      role: "user",
      content: "[已切换到新段]",
      timestamp: 3,
      status: "done",
      metadata: switchMarker("m4"),
    }, S);
    createMessage({ id: "m4", role: "user", content: "换段之后", timestamp: 4, status: "done" }, S);

    const expected = listDisplayMessages(S).map((m) => m.id);
    expect(expected).toEqual(["m1", "m2", "compact-switch-2", "m4"]);
    const got = await readAllDisplayPages(S, 2);
    expect(got.view).toBe("timeline");
    expect(got.items.map((m) => m.id), "旧段必须还在").toEqual(expected);
  });

  it("PV-4: 换段后又 compact（switch 不是最新 epoch）⇒ 仍按完整时间线分页", async () => {
    createMessage({ id: "m1", role: "user", content: "第一段", timestamp: 1, status: "done" }, S);
    createMessage({
      id: "compact-switch-2",
      role: "user",
      content: "[已切换到第二段]",
      timestamp: 2,
      status: "done",
      metadata: switchMarker("m2", 2),
    }, S);
    createMessage({ id: "m2", role: "assistant", content: "二", timestamp: 3, status: "done" }, S);
    createMessage({ id: "m3", role: "user", content: "三", timestamp: 4, status: "done" }, S);
    createMessage({
      id: "compact-400-3",
      role: "user",
      content: "[段内压缩]",
      timestamp: 5,
      status: "done",
      metadata: compactMarker("m3", 400),
    }, S);
    createMessage({ id: "m4", role: "user", content: "四", timestamp: 6, status: "done" }, S);

    const expected = listDisplayMessages(S).map((m) => m.id);
    expect(expected).toEqual(["m1", "compact-switch-2", "m2", "m3", "compact-400-3", "m4"]);
    const got = await readAllDisplayPages(S, 2);
    expect(got.view).toBe("timeline");
    expect(got.items.map((m) => m.id)).toEqual(expected);
  });
});

describe("手机 session.get —— 分页尾部，limit 语义不变", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    port = createFakeStoragePort({
      seed: { sessions: [{ id: S, project_id: PROJECT, title: "t", created_at: 0, last_message_at: 0, message_count: 0 }] },
    });
    setStoragePort(port);
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("PV-5: 换段会话 limit=10 ⇒ 与 listDisplayMessages(S,10) 逐条同内容", async () => {
    for (let i = 1; i <= 12; i += 1) {
      createMessage({ id: `m${i}`, role: i % 2 === 0 ? "assistant" : "user", content: `第${i}条`, timestamp: i, status: "done" }, S);
    }
    createMessage({
      id: "compact-switch-2",
      role: "user",
      content: "[已切换到第二段]",
      timestamp: 6.5,
      status: "done",
      metadata: switchMarker("m7", 2),
    }, S);

    const expected = listDisplayMessages(S, 10).map((m) => m.content);
    const rows = await readRemoteMessages(S, 10);
    expect(rows.map((r) => r.content)).toEqual(expected);
    expect(rows.length).toBe(10);
    expect(rows.map((r) => r.content)).toContain("[已切换到第二段]");
  });

  it("PV-6: 无换段（compact 投影）limit=10 ⇒ 与 listDisplayMessages(S,10) 逐条同内容", async () => {
    createMessage({ id: "m1", role: "user", content: "旧", timestamp: 1, status: "done" }, S);
    createMessage({ id: "m2", role: "assistant", content: "旧答", timestamp: 2, status: "done" }, S);
    createMessage({
      id: "compact-100-1",
      role: "user",
      content: "[摘要]",
      timestamp: 3,
      status: "done",
      metadata: compactMarker("m2"),
    }, S);

    const expected = listDisplayMessages(S, 10).map((m) => m.content);
    expect(listMessages(S).map((m) => m.content), "前提：模型投影不含被裁旧消息").toEqual(expected);
    const rows = await readRemoteMessages(S, 10);
    expect(rows.map((r) => r.content)).toEqual(expected);
  });
});

describe("2 万条会话分叉 —— 有界分页、0 次全量读", () => {
  beforeEach(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    port = createFakeStoragePort({});
    setStoragePort(port);
    await port.data.execute("crud.upsert", {
      table: "messages",
      mode: "replace",
      rows: makeLargeRows(),
    });
    await seedForkableSession(20_000);
  }, 120_000);

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
    useProjectStore.setState({ projects: [], currentProject: null, sessions: [], currentSession: null } as never);
  });

  function spyCopy() {
    const copied: string[] = [];
    vi.spyOn(MessageStorage, "copyMessageToSession").mockImplementation((message) => {
      copied.push(String(message.id));
      return `${message.id}-fork-test`;
    });
    return copied;
  }

  function spyFullReads() {
    const display = vi.spyOn(MessageStorage, "listDisplayMessages");
    const timeline = vi.spyOn(MessageStorage, "listTimelineMessages");
    const model = vi.spyOn(MessageStorage, "listMessages");
    return {
      assertZero() {
        expect(display, "分叉不许整份读 DisplayView").toHaveBeenCalledTimes(0);
        expect(timeline, "分叉不许整份读时间线").toHaveBeenCalledTimes(0);
        expect(model, "分叉不许整份读模型视图").toHaveBeenCalledTimes(0);
      },
    };
  }

  function spyPageLimits() {
    const limits: number[] = [];
    const original = port.data.command.bind(port.data);
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd === "messages.page") limits.push(Number(params?.limit ?? 0));
      return original(cmd, params);
    }) as never);
    return limits;
  }

  it("PV-7: 从中间（第 10000 条）分叉 ⇒ 只复制到下一轮 user 之前，按升序、逐页", async () => {
    const copied = spyCopy();
    const fullReads = spyFullReads();
    const limits = spyPageLimits();

    const child = await useProjectStore.getState().forkSession(S, 10_000, "Fork: 中段");
    await __awaitPendingWrites();

    /* 消息 10000 是 user；下一个 user 是 10100 ⇒ 复制 [0, 10100) */
    expect(copied.length).toBe(10_100);
    expect(copied[0]).toBe("g0");
    expect(copied[copied.length - 1]).toBe("g10099");
    expect(copied, "升序且无重复").toEqual(Array.from({ length: 10_100 }, (_, i) => `g${i}`));
    expect(child?.messageCount, "messageCount 按实际复制条数写").toBe(10_100);
    fullReads.assertZero();
    expect(limits.length, "必须真的分页读（不止一次请求）").toBeGreaterThan(1);
    expect(Math.max(...limits), "单页 ≤ 引擎硬上限 500").toBeLessThanOrEqual(500);
  }, 120_000);

  it("PV-8: 从最后一条（第 19999 条）分叉 ⇒ 复制整个会话，仍然逐页有界", async () => {
    const copied = spyCopy();
    const fullReads = spyFullReads();
    const limits = spyPageLimits();

    const child = await useProjectStore.getState().forkSession(S, 19_999, "Fork: 末尾");
    await __awaitPendingWrites();

    expect(copied.length).toBe(20_000);
    expect(copied, "顺序必须与源会话一致").toEqual(Array.from({ length: 20_000 }, (_, i) => `g${i}`));
    expect(child?.messageCount).toBe(20_000);
    fullReads.assertZero();
    expect(limits.length).toBeGreaterThan(1);
    expect(Math.max(...limits)).toBeLessThanOrEqual(500);
  }, 120_000);
});

describe("接线：生产路径不再出现整份 DisplayView 读", () => {
  it("PV-9: fork / 手机 / 下标换算都走分页 API", () => {
    const store = readSource("src/core/store.ts");
    expect(store).toContain("forEachDisplayMessageAscending(");
    expect(store).not.toContain("MessageStorage.listDisplayMessages(");
    const desktop = readSource("src/core/remote/desktop-engine.ts");
    expect(desktop).toContain("listDisplayMessagesPage(");
    expect(desktop).not.toContain("MessageStorage.listDisplayMessages(");
    const forkIndex = readSource("src/core/session/fork-index.ts");
    expect(forkIndex).toContain("findDisplayViewIndices(");
    expect(forkIndex, "换算不许整份读 DisplayView").not.toContain("listDisplayMessages(");
  });
});
