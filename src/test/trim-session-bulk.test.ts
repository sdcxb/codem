/**
 * **单会话单语句裁剪**（`messages.trim_session`，500k soak 的 D2 后续）。
 *
 * ## 这条测试守的是什么
 *
 * 候选页方案（`trim_candidates` + `trim`）每批 500 行要两次 IPC：10 万行 = 200 批，
 * 真机 ~2.5 s/批 ⇒ 单会话 ~5 分钟，500k 的单会话 soak 里维护链永远跑不完。
 *
 * 引擎新增 `messages.trim_session { session_id, keep }`：一条 UPDATE、一个写事务、
 * 只回计数。渲染侧每个会话**只发一次**，没有候选循环、没有 100k 批数上限。
 *
 * 判据：
 * 1. **10 万行一次调用**（不循环 `trim_candidates`/`trim`），且裁剪本身 < 2 s；
 * 2. 保留最新 keep 条可见行（与候选页同一 cutoff）；
 * 3. 附件消息不裁、耐久未标记的不裁（两条闸门都在 SQL 里，渲染侧不再需要附件镜像/耐久集合）；
 * 4. 幂等（第二次 `hidden = 0`）；
 * 5. 老引擎（假端口默认不支持该命令）**退回**候选页循环 —— 行为与提速前一致。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import type { FakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  trimIndexedMessages,
  markSessionLogDurableIds,
  __resetTrimRotationForTests,
  clearSessionLogCache,
} from "../core/storage/message";

const PROJECT = "p-bulk";
const SESSION = "s-bulk";

function seedPort(opts: Parameters<typeof createFakeStoragePort>[0]): FakeStoragePort {
  const port = createFakeStoragePort({
    ...opts,
    seed: {
      projects: [{ id: PROJECT, name: "P", path: "D:\\p", created_at: 1, last_accessed_at: 1 }],
      sessions: [{ id: SESSION, project_id: PROJECT, title: "T", created_at: 1, last_message_at: 1 }],
      ...(opts.seed ?? {}),
    },
  });
  setStoragePort(port as never);
  return port;
}

function msgId(i: number): string {
  return `m${i}`;
}

function seedMessages(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: msgId(i),
    session_id: SESSION,
    role: "user",
    content: "",
    timestamp: 100 + i,
    hidden: 0,
  }));
}

function trimmedIds(port: FakeStoragePort): string[] {
  return port
    .__table("messages")
    .filter((r) => Number(r.trimmed ?? 0) === 1)
    .map((r) => String(r.id))
    .sort();
}

function visibleIds(port: FakeStoragePort): string[] {
  return port
    .__table("messages")
    .filter((r) => String(r.session_id) === SESSION && Number(r.hidden ?? 0) === 0)
    .map((r) => String(r.id))
    .sort();
}

async function markAllDurable(n: number): Promise<void> {
  const ids = Array.from({ length: n }, (_, i) => msgId(i));
  const out = await markSessionLogDurableIds(SESSION, ids, { fullSet: true });
  expect(out.marked, "整会话摘要核验必须把全部 id 标成耐久").toBe(n);
}

describe("单语句批量裁剪（messages.trim_session）", () => {
  beforeEach(() => {
    // 能力探测结果跨用例共享 ⇒ 每个用例从"未探测"开始
    __resetTrimRotationForTests();
  });

  afterEach(() => {
    setStoragePort(null);
    clearSessionLogCache();
    __resetTrimRotationForTests();
  });

  it("BULK-1 (100k): 一次 trim_session 裁掉 10 万行，不再循环候选页（< 2 s）", async () => {
    const N = 100_000;
    const KEEP = 100;
    const port = seedPort({ supportTrimSession: true, seed: { messages: seedMessages(N) } });
    await markAllDurable(N);

    const started = performance.now();
    const out = await trimIndexedMessages({ keepPerSession: KEEP });
    const elapsed = performance.now() - started;

    expect(out.deletedMessages, "10 万行保留最新 100 条 ⇒ 裁 99,900").toBe(N - KEEP);
    expect(out.examinedSessions).toBe(1);
    expect(elapsed, `单会话 10 万行必须 < 2 s（实际 ${elapsed.toFixed(0)} ms）`).toBeLessThan(2000);

    const writes = port.__writes();
    const bulk = writes.filter((w) => w.command === "messages.trim_session");
    expect(bulk.length, "每个会话只发一次 trim_session（不是 200 批）").toBe(1);
    expect(bulk[0]?.params?.session_id).toBe(SESSION);
    expect(bulk[0]?.params?.keep).toBe(KEEP);
    expect(
      writes.some((w) => w.command === "messages.trim"),
      "单语句路径不再逐批 messages.trim",
    ).toBe(false);

    // 软标记：行一条都没少，最新 100 条仍可见
    expect(port.__table("messages").length).toBe(N);
    expect(visibleIds(port).length).toBe(KEEP);
    expect(trimmedIds(port).length).toBe(N - KEEP);

    // 幂等：第二次没有任何行可裁
    const again = await trimIndexedMessages({ keepPerSession: KEEP });
    expect(again.deletedMessages).toBe(0);
  });

  it("BULK-2: keep 保留窗口 / 附件排除 / 耐久闸门都在一条 SQL 里", async () => {
    // m0 未标记耐久、m1 带附件；keep=2 ⇒ cutoff = m3，候选 m0/m1/m2
    const port = seedPort({
      supportTrimSession: true,
      seed: {
        messages: seedMessages(5),
        attachments: [
          { id: "a1", session_id: SESSION, message_id: "m1", name: "doc.txt", type: "file", added_at: 1 },
        ],
      },
    });
    // 只标记 m1..m4（m0 保持"耐久未知"）
    const marked = await markSessionLogDurableIds(SESSION, ["m1", "m2", "m3", "m4"]);
    expect(marked.marked).toBe(4);

    const out = await trimIndexedMessages({ keepPerSession: 2 });
    expect(out.deletedMessages, "m0 未标记、m1 有附件 ⇒ 只有 m2 被裁").toBe(1);
    expect(trimmedIds(port)).toEqual(["m2"]);
    expect(visibleIds(port), "m0（耐久未知）与 m1（附件）必须仍然可见").toEqual([
      "m0",
      "m1",
      "m3",
      "m4",
    ]);
    // 带附件的行仍然 hidden=0（附件归属不能断）
    const m1 = port.__table("messages").find((r) => r.id === "m1");
    expect(Number(m1?.hidden ?? 0)).toBe(0);

    const again = await trimIndexedMessages({ keepPerSession: 2 });
    expect(again.deletedMessages, "幂等").toBe(0);
  });

  it("BULK-3: 老引擎（无 trim_session）退回候选页循环，行为不变", async () => {
    const port = seedPort({ seed: { messages: seedMessages(3) } });
    await markAllDurable(3);

    const out = await trimIndexedMessages({ keepPerSession: 1 });
    expect(out.deletedMessages, "3 行保留 1 条 ⇒ 裁 2 条").toBe(2);
    const writes = port.__writes();
    expect(
      writes.some((w) => w.command === "messages.trim"),
      "退回路径仍然走逐批 messages.trim",
    ).toBe(true);
    expect(
      writes.some((w) => w.command === "messages.trim_session"),
      "引擎不支持时不许假装发过 trim_session",
    ).toBe(false);
    expect(trimmedIds(port)).toEqual(["m0", "m1"]);
  });
});
