/**
 * 会话级 DisplayView 事实（2026-12）：**三态 + token** 的判据。
 *
 * 守什么（每条都能变红）：
 * 1. 老库（缺行）= unknown，**不是 no**；
 * 2. 首读 unknown ⇒ 一次有界时间线扫描并落库；第二次读 0 次时间线扫描；
 * 3. 换段写入 ⇒ yes，且旧段仍然读得到（不丢数据）；
 * 4. 重命名（sessions 更新）不会把 yes 弄丢；
 * 5. 并发首读单飞：只扫一次；
 * 6. 已知 no + 有新消息（token 失效）⇒ 重新扫描，而不是继续按 no 读。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  createMessage,
  listDisplayMessagesPage,
  listTimelineMessages,
} from "../core/storage/message";
import { performSegmentSwitch } from "../core/storage/context-switch";
import * as SessionStorage from "../core/storage/session";
import {
  __awaitPendingDisplayStateWrites,
  __resetSessionDisplayStateForTests,
  fetchPersistedSessionFacts,
} from "../core/storage/display-state";

const S = "sess-display-fact";
const PROJECT = "proj-display-fact";

let port: ReturnType<typeof createFakeStoragePort>;

function seedSession(id = S, count = 0): void {
  const messages = Array.from({ length: count }, (_, i) => ({
    id: `g${i}`,
    session_id: id,
    role: "user",
    content: `m${i}`,
    timestamp: i + 1,
    status: "done",
  }));
  port = createFakeStoragePort({
    seed: {
      sessions: [{ id, project_id: PROJECT, title: "t", created_at: 0, last_message_at: count, message_count: count }],
      ...(messages.length > 0 ? { messages } : {}),
    },
  });
  setStoragePort(port);
}

/** 只数**时间线**分页（include_hidden=true），模型分页不算 */
function spyTimelinePages(): { count: () => number } {
  let count = 0;
  const original = port.data.command.bind(port.data);
  vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
    if (cmd === "messages.page" && params?.include_hidden === true) count += 1;
    return original(cmd, params);
  }) as never);
  return { count: () => count };
}

describe("DisplayView 会话事实（三态 + verified token）", () => {
  beforeEach(() => {
    __resetSessionDisplayStateForTests();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    setStoragePort(null);
    __resetSessionDisplayStateForTests();
    vi.restoreAllMocks();
  });

  it("DF-1: 老库缺行 = unknown（不是 no），首次读仍能拿到正确视图", async () => {
    seedSession(S, 1);
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts, "缺行必须读成结构化 unknown").not.toBeNull();
    expect(facts?.hasSwitch, "缺行 ≠ no（老库不能 fail-open）").toBe("unknown");
    const page = await listDisplayMessagesPage(S, { limit: 10 });
    expect(page.view).toBe("model");
    expect(page.items.map((m) => m.id)).toEqual(["g0"]);
    await __awaitPendingDisplayStateWrites();
    const after = await fetchPersistedSessionFacts(S);
    expect(after?.hasSwitch, "首读扫描后必须落库成 no").toBe("no");
    expect(after?.verifiedThrough, "no 必须带扫描时最新消息 token").toEqual({ timestamp: 1, id: "g0" });
  });

  it("DF-2: 20k 无换段 —— 首读有界扫描一次，第二次读 0 次时间线分页", async () => {
    seedSession(S, 20_000);
    const spy = spyTimelinePages();

    const first = await listDisplayMessagesPage(S, { limit: 10 });
    expect(first.view).toBe("model");
    const firstPages = spy.count();
    expect(firstPages, "首读必须扫时间线（unknown）").toBeGreaterThan(0);
    expect(firstPages, "首读必须有界：20k / 500 = 40 页").toBeLessThanOrEqual(41);

    const before = spy.count();
    const second = await listDisplayMessagesPage(S, { limit: 10 });
    expect(second.view).toBe("model");
    expect(spy.count() - before, "已知 no 的读必须 0 次时间线分页").toBe(0);
    expect(second.items.map((m) => m.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `g${19_990 + i}`),
    );
  }, 120_000);

  it("DF-3: 并发首读单飞 —— 只扫一次时间线", async () => {
    seedSession(S, 2_000);
    const spy = spyTimelinePages();
    const [a, b] = await Promise.all([
      listDisplayMessagesPage(S, { limit: 5 }),
      listDisplayMessagesPage(S, { limit: 5 }),
    ]);
    expect(a.view).toBe("model");
    expect(b.view).toBe("model");
    /* 2k 条 = 4 页；单飞之后只允许 4 页（不是 8） */
    expect(spy.count(), "并发读共享同一次扫描").toBeLessThanOrEqual(5);
  }, 120_000);

  it("DF-4: 换段 ⇒ yes，旧段不丢；重命名保留 yes", async () => {
    seedSession();
    for (let i = 1; i <= 6; i += 1) {
      createMessage(
        { id: `s${i}`, role: i % 2 === 0 ? "assistant" : "user", content: `第${i}条`, timestamp: i, status: "done" },
        S,
      );
    }
    const result = await performSegmentSwitch(S, { keepCount: 2, now: 10_000, recordEvent: false });
    expect(result.switched, "换段本身必须成功").toBe(true);
    await __awaitPendingDisplayStateWrites();
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "换段写入必须先落 yes").toBe("yes");

    const page = await listDisplayMessagesPage(S, { limit: 100 });
    expect(page.view, "yes ⇒ 完整时间线").toBe("timeline");
    expect(page.items.map((m) => m.id), "旧段必须还在（不丢数据）").toEqual(
      listTimelineMessages(S).map((m) => m.id),
    );

    SessionStorage.updateSession(S, { title: "改名不改事实" });
    await __awaitPendingDisplayStateWrites();
    const afterRename = await fetchPersistedSessionFacts(S);
    expect(afterRename?.hasSwitch, "sessions 更新不得覆盖 yes").toBe("yes");
  }, 60_000);

  it("DF-5: 已知 no 之后又出现新消息（token 失效）⇒ 重新扫描，不继续信任 no", async () => {
    seedSession(S, 1);
    await listDisplayMessagesPage(S, { limit: 10 }); // 落 no + token=(1,n1)
    await __awaitPendingDisplayStateWrites();
    expect((await fetchPersistedSessionFacts(S))?.hasSwitch).toBe("no");

    /* 扫描之后又来了新消息：token 覆盖不到当前最新 */
    createMessage({ id: "n2", role: "user", content: "二", timestamp: 2, status: "done" }, S);
    const page = await listDisplayMessagesPage(S, { limit: 10 });
    expect(page.items.map((m) => m.id)).toEqual(["g0", "n2"]);
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.verifiedThrough, "重新扫描后 token 必须推进到最新").toEqual({ timestamp: 2, id: "n2" });
  }, 60_000);
});
