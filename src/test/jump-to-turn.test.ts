/**
 * **按 turn 跳转**（导航轨道点窗口外的刻度）与**完整大纲**的 store 层判据。
 *
 * ## 守的缺陷
 *
 * 主对话窗口有 200 条上限（`MESSAGE_WINDOW_LIMIT`），轨道此前只能看见窗口内的 user 回合。
 * 补完大纲之后，点击窗口外的刻度必须能把那一段历史取回来。这里有两条互相冲突的诱惑：
 *
 * 1. **照抄 DSH 的"一路往前追加到目标"**：DSH 的窗口无上限，所以行得通；
 *    Codem 照抄就等于把 200 条上限作废 —— 点一次很早的 turn 会把中间几万条读进渲染进程。
 *    Codex 桌面版正是这个形态：825MB 会话恢复 253s、界面进程 4.5–5GB（openai/codex#21211）。
 * 2. **点不动就静默返回**：界面看起来"点了没反应"，是 1.18.25 已修过的那类缺陷。
 *
 * 所以本文件钉住的行为是：**以目标为起点取一窗、替换主窗口、窗口仍 ≤200、
 * 并如实标记"窗口已离开最新"**（`windowAt`），后续由「回到最新」负责回到底部。
 *
 * ## 判据（`JT-n`）
 *
 * | # | 守的是什么 |
 * |---|---|
 * | JT-1 | 点窗口外的 turn ⇒ 窗口换成包含该 turn 的一段，长度 ≤ 200，目标在窗口里 |
 * | JT-2 | 走的是 `messages.page_after`（以目标为起点），**不是** `loadMoreMessages` 一路追加 |
 * | JT-3 | 不触发整会话读；拿到的行数不超过一页 |
 * | JT-4 | `windowAt` 如实标记：离开最新 ⇒ true；回到最新 ⇒ false |
 * | JT-5 | 回到最新：清 `windowAt`、恢复尾部窗口与 `hasMoreMessages` |
 * | JT-6 | 目标在当前窗口里 ⇒ 不改窗口（只给跳转信号），避免无谓重载/闪屏 |
 * | JT-7 | 读失败 ⇒ 如实标记（`windowAt` 不变、给出原因），不伪装成"没有这条消息" |
 * | JT-8 | 大纲：加载后含**窗口外**的 turn；失败时轨道仍可用（`status` 可区分） |
 *
 * 变异自证：
 * - 把「按目标重取」换成 `loadMoreMessages` 循环 ⇒ JT-2 红（且 JT-1 长度超限）；
 * - 不设 `windowAt` ⇒ JT-4 红；
 * - 回到最新时不重取尾部 ⇒ JT-5 红；
 * - 目标已在窗口时仍重载 ⇒ JT-6 红（页读次数 > 0）；
 * - 大纲失败抛出去而不是标状态 ⇒ JT-8 红。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setStoragePort } from "../core/storage/port";
import * as MessageStorageProbe from "../core/storage/message";
import { __resetSaveFingerprints, MESSAGE_WINDOW_LIMIT, useAppStore, type Message } from "../store";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";

const SESSION = "sess-jump-turn";

/** 300 轮对话：每轮 user + assistant（共 600 条），user id = t-N */
function history(turns = 300): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < turns; i++) {
    out.push({
      id: `t-${i}`,
      role: "user" as const,
      content: `第 ${i} 个问题`,
      timestamp: 10_000 + i * 10,
      status: "done" as const,
    });
    out.push({
      id: `r-${i}`,
      role: "assistant" as const,
      content: `第 ${i} 个回答`,
      timestamp: 10_000 + i * 10 + 5,
      status: "done" as const,
    });
  }
  return out;
}

let port: FakeStoragePort;

function freshPort(): FakeStoragePort {
  return createFakeStoragePort({
    seed: {
      sessions: [
        { id: SESSION, project_id: "p1", title: "长会话", created_at: 1, last_message_at: 2, message_count: 600 },
      ],
      messages: history().map((m) => ({ ...m, session_id: SESSION, hidden: 0 })),
    },
  });
}

/** 记录所有到达引擎的分页命令（判据用它证明「走的是哪条路」） */
function spyCommands(p: FakeStoragePort): Array<{ command: string; params?: Record<string, unknown> }> {
  const calls: Array<{ command: string; params?: Record<string, unknown> }> = [];
  const original = p.data.command!;
  vi.spyOn(p.data, "command").mockImplementation(async (name: string, params?: Record<string, unknown>) => {
    calls.push({ command: name, params });
    return original.call(p.data, name, params);
  });
  return calls;
}

beforeEach(() => {
  __resetSaveFingerprints();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  port = freshPort();
  setStoragePort(port);
  useAppStore.getState().clearMessages();
});

afterEach(() => {
  useAppStore.getState().clearMessages();
  setStoragePort(null);
  __resetSaveFingerprints();
  vi.restoreAllMocks();
});

describe("JT：按 turn 跳转 + 完整大纲", () => {
  it("JT-9: 迟到的跳转不得替换较新的窗口，大纲请求独立完成", async () => {
    const app = useAppStore.getState();
    await app.loadMessages(SESSION);
    const read = MessageStorageProbe.listMessagesPageAfter;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(MessageStorageProbe, "listMessagesPageAfter").mockImplementationOnce(async (...args) => {
      await gate;
      return read(...args);
    });
    const old = app.jumpToTurn(SESSION, { id: "t-20", timestamp: 10_200 });
    const next = app.jumpToTurn(SESSION, { id: "t-150", timestamp: 11_500 });
    expect(await next).toBe(true);
    await app.loadTurnOutline(SESSION);
    release();
    expect(await old).toBe(false);
    expect(useAppStore.getState().messages[0].id).toBe("t-150");
    expect(useAppStore.getState().turnOutlineStatus).toBe("ready");
  });

  it("JT-10: 大纲和首屏重读的迟到失败不得覆盖最新成功", async () => {
    const app = useAppStore.getState();
    await app.loadMessages(SESSION);
    let reject!: (e: Error) => void;
    const pending = new Promise<never>((_, fail) => { reject = fail; });
    vi.spyOn(MessageStorageProbe, "listMessagesPage").mockImplementationOnce(() => pending);
    const outline = await import("../core/storage/turn-outline");
    vi.spyOn(outline, "listTurnOutline").mockImplementationOnce(() => pending);
    const old = [app.loadMessages(SESSION), app.loadTurnOutline(SESSION)];
    await app.loadMessages(SESSION);
    await app.loadTurnOutline(SESSION);
    reject(new Error("old IPC failed"));
    await Promise.all(old);
    expect(useAppStore.getState().turnOutlineStatus).toBe("ready");
    expect(useAppStore.getState().messages.at(-1)?.id).toBe("r-299");
  });

  it("JT-11: 较早的 jump 不得覆盖之后的 returnToLatest", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = MessageStorageProbe.listMessagesPageAfter;
    vi.spyOn(MessageStorageProbe, "listMessagesPageAfter").mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    const jump = useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_200 });
    await useAppStore.getState().returnToLatest(SESSION);
    release();
    expect(await jump).toBe(false);
    expect(useAppStore.getState().messages.at(-1)?.id).toBe("r-299");
  });

  it("JT-1/JT-3: 点窗口外的 turn ⇒ 换成包含它的一段，长度 ≤200，且不整会话读", async () => {
    const fullRead = vi.spyOn(MessageStorageProbe, "listMessages");
    await useAppStore.getState().loadMessages(SESSION);
    // 前置：首屏是最后 50 条，t-20 远在窗口外
    expect(useAppStore.getState().messages.map((m) => m.id)).not.toContain("t-20");

    await useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_000 + 200 });

    const s = useAppStore.getState();
    const ids = s.messages.map((m) => m.id);
    expect(ids, "目标 turn 必须在窗口里").toContain("t-20");
    expect(s.messages.length, `窗口必须仍有上限（收到 ${s.messages.length}）`).toBeLessThanOrEqual(
      MESSAGE_WINDOW_LIMIT,
    );
    expect(fullRead, "不许整会话读").not.toHaveBeenCalled();
  });

  it("JT-2: 走 messages.page_after（以目标为起点），不是 loadMoreMessages 一路追加", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    const calls = spyCommands(port);

    await useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_000 + 200 });

    const afterCalls = calls.filter((c) => c.command === "messages.page_after");
    expect(afterCalls.length, "必须用 page_after 取目标那一段").toBeGreaterThan(0);
    expect(afterCalls[0].params?.after_id).toBe("t-20");
    expect(afterCalls[0].params?.inclusive, "目标行必须包含在结果里").toBe(true);
    expect(
      afterCalls[0].params?.limit as number,
      "一页不许超过窗口上限（否则窗口还是会被撑爆）",
    ).toBeLessThanOrEqual(MESSAGE_WINDOW_LIMIT);
  });

  it("JT-4: 离开最新 ⇒ windowAt 如实标记", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    expect(useAppStore.getState().windowAt, "首屏就是在最新").toBe("latest");

    await useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_000 + 200 });
    expect(useAppStore.getState().windowAt, "跳到很久以前的 turn 之后必须标成历史窗口").toBe("history");
  });

  it("JT-5: 回到最新 ⇒ 清标记并重取尾部窗口", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    await useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_000 + 200 });
    expect(useAppStore.getState().windowAt).toBe("history");

    await useAppStore.getState().returnToLatest(SESSION);

    const s = useAppStore.getState();
    expect(s.windowAt, "回到最新之后标记必须清掉").toBe("latest");
    expect(s.messages.map((m) => m.id), "窗口必须回到尾部一页").toContain("r-299");
    expect(s.hasMoreMessages, "更早的历史仍在").toBe(true);
    expect(s.historyWindowTruncated, "回到最新后窗口不再被标记为截断").toBe(true);
  });

  it("JT-6: 目标已在窗口里 ⇒ 不发页读（只给跳转信号）", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    const inWindow = useAppStore.getState().messages.at(-1)!;
    const calls = spyCommands(port);

    await useAppStore.getState().jumpToTurn(SESSION, { id: inWindow.id, timestamp: inWindow.timestamp });

    expect(
      calls.filter((c) => c.command === "messages.page_after" || c.command === "messages.page").length,
      "目标已经在窗口里，重取一页只会闪屏",
    ).toBe(0);
    expect(useAppStore.getState().windowAt).toBe("latest");
  });

  it("JT-7: 读失败 ⇒ 如实标记原因，窗口不动、不伪装成「没有这条消息」", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    const before = useAppStore.getState().messages.map((m) => m.id);
    vi.spyOn(port.data, "command").mockRejectedValue(new Error("IPC 挂了"));

    await useAppStore.getState().jumpToTurn(SESSION, { id: "t-20", timestamp: 10_000 + 200 });

    const s = useAppStore.getState();
    expect(s.jumpUnavailableReason, "失败必须给可读原因").toBeTruthy();
    expect(s.messages.map((m) => m.id), "失败的跳转不许改动窗口").toEqual(before);
    expect(s.windowAt, "没跳成功就不许自称在历史窗口").toBe("latest");
  });

  it("JT-8: 大纲含窗口外的 turn；失败时状态可区分且轨道仍可用", async () => {
    await useAppStore.getState().loadMessages(SESSION);
    const windowIds = useAppStore.getState().messages.map((m) => m.id);

    await useAppStore.getState().loadTurnOutline(SESSION);
    let s = useAppStore.getState();
    expect(s.turnOutlineStatus).toBe("ready");
    const outlineIds = s.turnOutline.map((e) => e.id);
    expect(outlineIds.length, "大纲必须是整个会话的 300 轮").toBe(300);
    expect(
      outlineIds.filter((id) => !windowIds.includes(id)).length,
      "必须含窗口外的 turn（否则等于没做）",
    ).toBeGreaterThan(200);
    expect(outlineIds.every((id) => !id.startsWith("r-")), "大纲只含 user turn").toBe(true);

    // 失败：新会话上的大纲读失败 ⇒ 状态标 unavailable，但窗口内的刻度仍然可用
    vi.spyOn(port.data, "command").mockRejectedValue(new Error("引擎不可用"));
    await useAppStore.getState().loadTurnOutline(SESSION);
    s = useAppStore.getState();
    expect(s.turnOutlineStatus, "失败必须与 ready 可区分").toBe("unavailable");
    expect(s.messages.length, "大纲失败不许影响主对话窗口").toBeGreaterThan(0);
  });
});
