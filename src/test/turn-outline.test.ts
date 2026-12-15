/**
 * **完整会话轮次大纲**（`messages.turn_outline`）—— 右侧导航轨道的数据源。
 *
 * ## 守的缺陷
 *
 * 主对话只保留 200 条窗口（`MESSAGE_WINDOW_LIMIT`），轨道此前只能看见窗口内的 user 回合：
 * 更早的历史在轨道上**根本不存在**，要等用户一路「加载更多」才出现。
 * 对照 DSH 的 `turnOutline`：宿主给完整大纲（每个 turn 一个刻度，含未加载的）。
 *
 * ## 为什么是独立命令而不是复用 `messages.page`
 *
 * `messages.page` 回**整行**（含 `content` / `reasoning` / `metadata`）。为了让 5 万轮的
 * 会话画出 5 万条刻度而过一遍整行数据，与分页 API 存在的理由相悖。这里只回三列。
 *
 * ## 判据（`TO-*` 的渲染侧一半，与 Rust `tests/turn_outline.rs` 配对）
 *
 * | # | 守的是什么 |
 * |---|---|
 * | TP-1 | 只回 id/timestamp/prompt：整段正文不上轨道数据通道 |
 * | TP-2 | 分页：沿游标翻到底，覆盖全部 user 行，不重不漏 |
 * | TP-3 | 机器注入的 user 行**不出现**（判定只有一份：`isMachineInjectedMessage`） |
 * | TP-4 | 失败语义：端口缺失/无能力/契约漂移/读失败都可区分，**不**返回空页冒充"没有" |
 * | TP-5 | prompt 折叠空白后截断，带省略号；超长正文不拖慢/不膨胀 |
 * | TP-6 | 不触发整会话读（`listMessages` 0 次） |
 *
 * 变异自证：
 * - 去掉 `isMachineInjectedMessage` 过滤 ⇒ TP-3 红；
 * - 把 `prompt` 换成 `content` ⇒ TP-1 红；
 * - 失败时 `return { items: [] }` ⇒ TP-4 红；
 * - 去掉 `\s+` 折叠 ⇒ TP-5 红。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

import { setStoragePort } from "../core/storage/port";
import {
  listTurnOutline,
  listTurnOutlinePage,
  TURN_OUTLINE_PREVIEW_CHARS,
  TurnOutlineError,
} from "../core/storage/turn-outline";
import { createFakeStoragePort } from "./fake-storage-port";

const S = "sess-outline";

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

/** 造 n 个 user turn（每轮再跟一条 assistant），返回 user 行 id */
function seedTurns(port: ReturnType<typeof createFakeStoragePort>, n: number): string[] {
  const messages = [];
  for (let i = 0; i < n; i++) {
    messages.push({
      id: `u${String(i).padStart(4, "0")}`,
      session_id: S,
      role: "user",
      content: `第 ${i} 个问题`,
      timestamp: 1_000 + i * 10,
      status: "done",
      hidden: 0,
    });
    messages.push({
      id: `a${String(i).padStart(4, "0")}`,
      session_id: S,
      role: "assistant",
      content: `第 ${i} 个回答`,
      timestamp: 1_000 + i * 10 + 5,
      status: "done",
      hidden: 0,
    });
  }
  port.__seedMessages(messages);
  return messages.filter((m) => m.role === "user").map((m) => m.id);
}

describe("TP：完整会话轮次大纲", () => {
  it("TP-1: 只回 id/timestamp/prompt 三列，整段正文不上轨道通道", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    const huge = "长".repeat(20_000);
    port.__seedMessages([
      { id: "u-huge", session_id: S, role: "user", content: huge, timestamp: 1_000, status: "done", hidden: 0 },
    ]);
    setStoragePort(port);

    const page = await listTurnOutlinePage(S, { limit: 10 });
    expect(page.items).toHaveLength(1);
    const item = page.items[0];
    expect(Object.keys(item).sort()).toEqual(["id", "prompt", "timestamp"]);
    expect(item.prompt.length).toBeLessThanOrEqual(TURN_OUTLINE_PREVIEW_CHARS + 1);
    expect(JSON.stringify(page)).not.toContain(huge);
  });

  it("TP-2: 沿游标翻到底覆盖全部 user 行，不重不漏", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    const want = seedTurns(port, 25);
    setStoragePort(port);

    const collected: string[] = [];
    let cursor: { timestamp: number; id: string } | undefined;
    let pages = 0;
    for (;;) {
      pages += 1;
      expect(pages, "翻页必须收敛").toBeLessThan(20);
      const page = await listTurnOutlinePage(S, { limit: 7, before: cursor });
      collected.push(...page.items.map((m) => m.id));
      if (!page.hasMore) break;
      expect(page.next, "hasMore=true 时必须给游标").not.toBeNull();
      cursor = page.next!;
    }

    collected.sort();
    expect(collected).toEqual([...want].sort());
    expect(new Set(collected).size).toBe(want.length);
  });

  it("TP-3: 机器注入的 user 行不出现（判定只有一份）", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    port.__seedMessages([
      { id: "u-real", session_id: S, role: "user", content: "用户真的打的", timestamp: 1_000, status: "done", hidden: 0 },
      { id: "verify-nudge-123", session_id: S, role: "user", content: "系统提醒", timestamp: 1_100, status: "done", hidden: 0 },
      { id: "goal-phase-g1-p1-1", session_id: S, role: "user", content: "阶段指令", timestamp: 1_200, status: "done", hidden: 0 },
      { id: "settlement-child-1", session_id: S, role: "user", content: "子代理结束语", timestamp: 1_300, status: "done", hidden: 0 },
      { id: "a-1", session_id: S, role: "assistant", content: "回答", timestamp: 1_400, status: "done", hidden: 0 },
    ]);
    setStoragePort(port);

    const page = await listTurnOutlinePage(S, { limit: 50 });
    expect(page.items.map((m) => m.id)).toEqual(["u-real"]);
  });

  it("TP-3b: 一整页都是机器注入时，游标仍推进（不提前停止、不重读）", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    port.__seedMessages([
      { id: "u-old", session_id: S, role: "user", content: "最早的真提问", timestamp: 1_000, status: "done", hidden: 0 },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `verify-nudge-${i}`,
        session_id: S,
        role: "user",
        content: "提醒",
        timestamp: 2_000 + i,
        status: "done",
        hidden: 0,
      })),
    ]);
    setStoragePort(port);

    // 每页 3 条：第一页、第二页的前几条全是 nudge；真提问在最后
    const all = await listTurnOutline(S, { limit: 3 });
    expect(all.map((e) => e.id)).toEqual(["u-old"]);
  });

  it("TP-4: 失败语义可区分，不许用空页冒充「没有历史」", async () => {
    // 端口没注册 → no-port
    setStoragePort(null);
    await expect(listTurnOutlinePage(S, { limit: 10 })).rejects.toMatchObject({
      name: "TurnOutlineError",
      code: "no-port",
    });

    // 端口在但没有 data.command → unsupported
    const noCmd = createFakeStoragePort({ seed: { sessions: [] } });
    const base = noCmd as unknown as { data: Record<string, unknown> };
    setStoragePort({ ...noCmd, data: { ...base.data, command: undefined } } as never);
    await expect(listTurnOutlinePage(S, { limit: 10 })).rejects.toMatchObject({ code: "unsupported" });

    // 契约漂移：items 不是数组 → contract
    const port = createFakeStoragePort({ seed: { sessions: [] } });
    setStoragePort(port);
    const cmd = port.data.command!;
    vi.spyOn(port.data, "command").mockImplementation(async (name: string, params?: Record<string, unknown>) => {
      if (name === "messages.turn_outline") return { items: "nope" } as never;
      return cmd.call(port.data, name, params);
    });
    await expect(listTurnOutlinePage(S, { limit: 10 })).rejects.toMatchObject({ code: "contract" });

    // 读失败 → read（不是空页）
    vi.spyOn(port.data, "command").mockRejectedValue(new Error("引擎挂了"));
    const err = await listTurnOutlinePage(S, { limit: 10 }).catch((e) => e);
    expect(TurnOutlineError.is(err)).toBe(true);
    expect((err as TurnOutlineError).code).toBe("read");
  });

  it("TP-5: prompt 折叠空白后截断并带省略号", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    port.__seedMessages([
      {
        id: "u-ws",
        session_id: S,
        role: "user",
        content: "\n\n   第一行\n\n第二行    空白很多\t\t制表   ",
        timestamp: 1_000,
        status: "done",
        hidden: 0,
      },
      {
        id: "u-long",
        session_id: S,
        role: "user",
        content: "字".repeat(500),
        timestamp: 2_000,
        status: "done",
        hidden: 0,
      },
    ]);
    setStoragePort(port);

    const page = await listTurnOutlinePage(S, { limit: 10 });
    const [ws, long] = page.items;
    expect(ws.prompt, "空白必须折叠成单空格并去掉首尾").toBe("第一行 第二行 空白很多 制表");
    expect(long.prompt.endsWith("…"), "超长必须带省略号").toBe(true);
    expect([...long.prompt].length).toBe(TURN_OUTLINE_PREVIEW_CHARS + 1);
  });

  it("TP-6: 时间升序拼接 + 不触发整会话读（listMessages 0 次）", async () => {
    const port = createFakeStoragePort({ seed: { sessions: [{ id: S, project_id: "", title: "t" }] } });
    const want = seedTurns(port, 30);
    setStoragePort(port);
    const msgMod = await import("../core/storage/message");
    const fullRead = vi.spyOn(msgMod, "listMessages");

    const all = await listTurnOutline(S, { limit: 7 });
    expect(all).toHaveLength(30);
    expect(
      all.map((e) => e.id),
      "必须是时间升序（最旧在前）：逐页反转/拼接反了会把整条轨道倒过来",
    ).toEqual(want);
    expect(fullRead, "大纲不许整会话读").not.toHaveBeenCalled();
  });
});
