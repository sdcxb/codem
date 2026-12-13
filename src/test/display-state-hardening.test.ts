/**
 * DisplayView 持久事实的**加固判据**（2026-12，审计后的残余项）。
 *
 * 守什么（每条都能变红）：
 * 1. CRASH-YES：yes 写不进去 ⇒ 换段必须中止、绝不先写 marker；
 * 2. CONCURRENT-SWITCH-DURING-SCAN：扫描途中的换段必须赢，最终事实不得是 no，旧段可见；
 * 3. DELETE-DURING-SCAN：删掉的会话不复活、getSession 为 null；
 * 4. FORK-CHILD：子会话按 unknown/no 开始、无 yes 无 marker、视图语义与当前一致；
 * 5. FALSE-NO：marker 只在权威 JSONL、索引没有 ⇒ 绝不落 no；重建索引后回到 unknown；
 * 6. 已知 no + 缓存 epoch：只做**有界可见行**扫描（不宣称 0 页），投影仍正确；
 * 7. 回填：有界、可续跑、不阻塞调用方；正确性不依赖它。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  backfillDisplayViewFacts,
  createMessage,
  DEFAULT_MESSAGE_PAGE_LIMIT,
  listDisplayMessagesPage,
  listTimelineMessages,
  MAX_MESSAGE_PAGE_LIMIT,
  pageLimitOf,
  rebuildSessionIndexFromLog,
} from "../core/storage/message";
import { performSegmentSwitch } from "../core/storage/context-switch";
import * as SessionStorage from "../core/storage/session";
import { buildContextEpochMetadata } from "../core/context/context-view";
import {
  __awaitPendingDisplayStateWrites,
  __resetSessionDisplayStateForTests,
  fetchPersistedSessionFacts,
  peekSessionDisplayFacts,
  resetSessionDisplayFacts,
} from "../core/storage/display-state";
import { scheduleDisplayStateBackfill } from "../core/storage/display-state-backfill";
import { __awaitPendingWrites, domainEnsureLoaded } from "../core/storage/domain-store";
import { useProjectStore } from "../core/store";
import { textWindowSlice } from "./helpers/tauri-fs-stub";

const S = "sess-hardening";
const FORK = "sess-hardening-fork";
const PROJECT = "proj-hardening";

let port: ReturnType<typeof createFakeStoragePort>;

function seed(messages: Array<Record<string, unknown>> = [], id = S): void {
  port = createFakeStoragePort({
    seed: {
      sessions: [{ id, project_id: PROJECT, title: "t", created_at: 0, last_message_at: messages.length, message_count: messages.length }],
      ...(messages.length > 0 ? { messages: messages.map((m) => ({ ...m, session_id: id })) } : {}),
    },
  });
  setStoragePort(port);
}

function msg(id: string, timestamp: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, role: "user", content: `c-${id}`, timestamp, status: "done", ...extra };
}

/** 只数 messages.page 的**时间线**分页（include_hidden=true） */
function countTimelinePages(): { count: () => number } {
  let count = 0;
  const original = port.data.command.bind(port.data);
  vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
    if (cmd === "messages.page" && params?.include_hidden === true) count += 1;
    return original(cmd, params);
  }) as never);
  return { count: () => count };
}

function delayTimelinePages(ms: number): void {
  const original = port.data.command.bind(port.data);
  vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
    if (cmd === "messages.page" && params?.include_hidden === true) {
      await new Promise((r) => setTimeout(r, ms));
    }
    return original(cmd, params);
  }) as never);
}

/** 夹具：假的应用数据目录 + JSONL 文件 IPC（与既有日志用例同一套桩） */
function installFakeFs(files: Map<string, string>): string {
  const APP_DIR = "C:/fake-appdata-hardening/";
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "read_text_window") return textWindowSlice(files, args);
        if (cmd === "write_file") {
          files.set(String(args?.path), String(args?.content ?? ""));
          return null;
        }
        if (cmd === "list_directory") return { entries: [], files: [] };
        if (cmd === "resolve_data_root") return { root: APP_DIR, source: "test" };
        return null;
      },
    },
  };
  return APP_DIR;
}

describe("DisplayView 事实加固", () => {
  beforeEach(() => {
    __resetSessionDisplayStateForTests();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    setStoragePort(null);
    __resetSessionDisplayStateForTests();
    vi.restoreAllMocks();
  });

  it("H1 CRASH-YES：yes 写失败 ⇒ 换段中止，绝不写 marker", async () => {
    seed([1, 2, 3, 4, 5].map((i) => msg(`g${i}`, i)));
    port = createFakeStoragePort({
      failCommands: ["display_state.set"],
      seed: {
        sessions: [{ id: S, project_id: PROJECT, title: "t", created_at: 0, last_message_at: 5, message_count: 5 }],
        messages: [1, 2, 3, 4, 5].map((i) => ({ ...msg(`g${i}`, i), session_id: S })),
      },
    });
    setStoragePort(port);
    const result = await performSegmentSwitch(S, { keepCount: 2, now: 10_000, recordEvent: false });
    expect(result.switched, "yes 落不了库时必须放弃换段").toBe(false);
    const timeline = listTimelineMessages(S);
    expect(timeline.some((m) => /^compact/.test(m.id)), "没有 yes 就绝不能留下 marker").toBe(false);
  }, 30_000);

  it("H2 扫描途中换段 ⇒ 最终事实不是 no，旧段仍可见（真实交错：扫描停在第一页）", async () => {
    seed(Array.from({ length: 1200 }, (_, i) => msg(`g${i}`, i + 1)));
    /*
     * 真实交错的构造（旧实现用同一条 delayed spy，换段也要读时间线 ⇒ marker 总在
     * 扫描结束之后才落，扫描的 set 反而后写，测不到"晚到的 no 覆盖 yes"）：
     * 只扣住**显示扫描的第一页**；换段自己的 `listTimelinePage` 不受影响（paused 已置位）。
     * 换段完成后才放行扫描 ⇒ 扫描从旧游标继续、永远看不到新 marker，必然得出 negative，
     * 只有生产侧的"扫描结论与当前事实合并"能把它挡下来。
     */
    let releaseScan: (() => void) | null = null;
    let paused = false;
    const original = port.data.command.bind(port.data);
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (!paused && cmd === "messages.page" && params?.include_hidden === true) {
        paused = true;
        /* 先按**换段前**的索引取回第一页，再扣住把页交给扫描 —— 扫描拿到的是旧快照 */
        const pageBeforeSwitch = await original(cmd, params);
        await new Promise<void>((resolve) => { releaseScan = resolve; });
        return pageBeforeSwitch;
      }
      return original(cmd, params);
    }) as never);

    const reading = listDisplayMessagesPage(S, { limit: 10 });
    await vi.waitFor(() => expect(releaseScan, "显示扫描必须停在第一页").not.toBeNull(), { timeout: 2000 });

    const switched = await performSegmentSwitch(S, { keepCount: 2, now: 20_000, recordEvent: false });
    expect(switched.switched).toBe(true);
    expect((await fetchPersistedSessionFacts(S))?.hasSwitch, "换段先写 yes").toBe("yes");

    releaseScan!();
    const page = await reading;
    await __awaitPendingDisplayStateWrites();
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "扫描晚到的 no 不得覆盖换段的 yes").not.toBe("no");
    expect(facts?.hasSwitch).toBe("yes");
    const after = await listDisplayMessagesPage(S, { limit: 100 });
    expect(after.view, "有 switch 之后必须读完整时间线").toBe("timeline");
    expect(after.items.length).toBeGreaterThan(0);
    expect(listTimelineMessages(S).some((m) => m.id === "g0"), "旧段第一条必须还在").toBe(true);
    expect(page).toBeTruthy();
  }, 60_000);

  it("H3 扫描途中删会话 ⇒ 不复活、getSession 为 null、事实不存在", async () => {
    seed(Array.from({ length: 600 }, (_, i) => msg(`g${i}`, i + 1)));
    delayTimelinePages(25);
    const reading = listDisplayMessagesPage(S, { limit: 5 }).catch(() => null);
    await new Promise((r) => setTimeout(r, 30));
    SessionStorage.deleteSession(S);
    expect(SessionStorage.getSession(S), "删除后必须查不到").toBeNull();
    await reading;
    await __awaitPendingDisplayStateWrites();
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "删除后的回写不得复活事实行").toBe("unknown");
  }, 60_000);

  it("H4 FORK-CHILD：子会话 unknown/no、无 yes 无 marker、视图语义不变", async () => {
    seed([1, 2, 3].map((i) => msg(`g${i}`, i)));
    const child = SessionStorage.forkSession(S, FORK, PROJECT);
    expect(child, "分叉必须成功").not.toBeNull();
    const facts = await fetchPersistedSessionFacts(FORK);
    expect(facts?.hasSwitch, "子会话不能继承父会话的 yes（可能复制了前缀但没有 marker）").not.toBe("yes");
    const page = await listDisplayMessagesPage(FORK, { limit: 10 });
    expect(page.view).toBe("model");
    expect(page.items).toEqual([]);
    const timeline = listTimelineMessages(FORK);
    expect(timeline.some((m) => m.id.startsWith("compact")), "没有 yes 就不得有 marker").toBe(false);
  }, 30_000);

  it("H4b 生产 fork（store.forkSession）复制了 switch marker：子会话不得 yes，显示语义与旧视图一致", async () => {
    /*
     * 旧 H4 只测 `SessionStorage.forkSession` —— 它**不复制消息**，所以"子会话没有
     * marker ⇒ 不能 yes"是空转。生产分叉在 `core/store.ts`：按 DisplayView 逐页复制
     * 源消息（含 switch marker 行），而 `copyMessageToSession` 会剥掉 `contextEpoch`
     * ⇒ 子会话没有可渲染的 switch 证据，事实必须停在 unknown/no，且显示视图应等于
     * 复制过来的完整历史（旧视图语义），不能凭空变成 yes。
     */
    port = createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: PROJECT, title: "t", created_at: 0, last_message_at: 3, message_count: 3 }],
      },
    });
    setStoragePort(port);
    await new Promise<void>((resolve) => { domainEnsureLoaded("sessions", () => resolve()); });
    const project = { id: PROJECT, name: "P", path: "C:\\repo", createdAt: 1, lastAccessedAt: 1 };
    useProjectStore.setState({
      projects: [project] as never,
      currentProject: project as never,
      sessions: [{
        id: S, projectId: PROJECT, title: "源", model: undefined, createdAt: 1,
        lastMessageAt: 3, messageCount: 3, pinned: false,
      }] as never,
      currentSession: null,
    } as never);

    createMessage({ id: "m1", role: "user", content: "换段之前", timestamp: 1, status: "done" }, S);
    createMessage({
      id: "compact-switch-9",
      role: "user",
      content: "[已切换到新段]",
      timestamp: 2,
      status: "done",
      metadata: buildContextEpochMetadata({
        epochId: "compact-switch-9",
        cutoffMessageId: "m1",
        createdAt: 500,
        removedCount: 1,
        keptCount: 1,
        trigger: "switch",
        kind: "switch",
        segmentSeq: 2,
      }) ?? undefined,
    }, S);
    createMessage({ id: "m3", role: "user", content: "换段之后", timestamp: 3, status: "done" }, S);
    await __awaitPendingDisplayStateWrites();

    const sourceView = await listDisplayMessagesPage(S, { limit: 100 });
    expect(sourceView.view, "源会话有 switch ⇒ 时间线").toBe("timeline");
    expect(sourceView.items.map((m) => m.content)).toEqual(["换段之前", "[已切换到新段]", "换段之后"]);

    const child = await useProjectStore.getState().forkSession(S, sourceView.items.length - 1, "Fork: switch");
    expect(child, "生产分叉必须落地").toBeTruthy();
    await __awaitPendingWrites();
    await __awaitPendingDisplayStateWrites();

    expect(
      peekSessionDisplayFacts(child!.id)?.hasSwitch ?? "unknown",
      "子会话不能凭空继承 yes（marker 的 epoch 已被剥离）",
    ).not.toBe("yes");
    const facts = await fetchPersistedSessionFacts(child!.id);
    expect(facts?.hasSwitch ?? "unknown", "落库事实同样不得是 yes").not.toBe("yes");

    const childPage = await listDisplayMessagesPage(child!.id, { limit: 100 });
    expect(childPage.view, "没有 switch 证据 ⇒ 模型视图（= 完整可见历史）").toBe("model");
    expect(
      childPage.items.map((m) => m.content),
      "显示语义必须等于分叉前复制过去的完整历史（旧段一条不少）",
    ).toEqual(sourceView.items.map((m) => m.content));
    expect(
      listTimelineMessages(child!.id).some((m) => Boolean((m.metadata as Record<string, unknown> | undefined)?.contextEpoch)),
      "子会话不许带悬空的 epoch marker",
    ).toBe(false);
  }, 60_000);

  it("H4c 删除会话必须清掉进程内显示事实缓存（forgetSessionDisplayState）", async () => {
    seed([1, 2, 3].map((i) => msg(`g${i}`, i)));
    await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    expect(peekSessionDisplayFacts(S), "前置：读一次后事实已进缓存").not.toBeNull();
    SessionStorage.deleteSession(S, { confirmBulk: true });
    expect(peekSessionDisplayFacts(S), "删除后同一 id 重建时不得复用上一份 yes/no").toBeNull();
  }, 30_000);

  it("H5 FALSE-NO：marker 只在权威 JSONL ⇒ 不落 no；重建后 unknown", async () => {
    const files = new Map<string, string>();
    seed([1, 2, 3].map((i) => msg(`g${i}`, i)));
    installFakeFs(files);
    const jsonl = await import("../core/storage/session-jsonl");
    jsonl.__resetJsonlCache();
    const markerMeta = buildContextEpochMetadata({
      epochId: "compact-switch-1",
      cutoffMessageId: "g1",
      createdAt: 100,
      removedCount: 1,
      keptCount: 2,
      trigger: "switch",
      kind: "switch",
      segmentSeq: 2,
    });
    const lines = [
      { id: "g1", role: "user", content: "a", timestamp: 1 },
      { id: "g2", role: "user", content: "b", timestamp: 2 },
      { id: "g3", role: "user", content: "c", timestamp: 3 },
      { id: "compact-switch-1", role: "user", content: "handoff", timestamp: 4, metadata: markerMeta },
    ].map((r) => JSON.stringify(r));
    await jsonl.__writeSessionLogForTests(S, lines);

    const page = await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "日志里已有 switch ⇒ 索引扫描的 no 不得落库").not.toBe("no");
    expect(facts?.hasSwitch, "日志尾部的 switch 是正向证据，应落 yes").toBe("yes");
    expect(page.view, "safe 方向是完整时间线（宁可多看到）").toBe("timeline");

    // 重建索引后必须回到 unknown（重建前的事实可能来自分叉的索引）
    expect((await fetchPersistedSessionFacts(S))?.hasSwitch, "前置：扫描已落 yes").toBe("yes");
    await rebuildSessionIndexFromLog(S).catch(() => null);
    await __awaitPendingDisplayStateWrites();
    const afterRebuild = await fetchPersistedSessionFacts(S);
    expect(afterRebuild?.hasSwitch, "重建索引必须 reset 成 unknown（不得留下 stale 事实）").toBe("unknown");
  }, 60_000);

  it("H5b 日志尾部比索引新（无 switch）⇒ 不落 no，回到 unknown", async () => {
    const files = new Map<string, string>();
    seed([1, 2, 3].map((i) => msg(`g${i}`, i)));
    installFakeFs(files);
    const jsonl = await import("../core/storage/session-jsonl");
    jsonl.__resetJsonlCache();
    // 索引只有 g1..g3；日志尾部已经多了 g4（索引写失败/落后）。没有任何 switch。
    await jsonl.__writeSessionLogForTests(
      S,
      [1, 2, 3, 4].map((i) => JSON.stringify({ id: `g${i}`, role: "user", content: `c${i}`, timestamp: i })),
    );
    const page = await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    expect(page.view).toBe("model");
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "索引落后于权威日志时绝不能落 no").toBe("unknown");
    const again = await fetchPersistedSessionFacts(S);
    expect(again?.hasSwitch, "不得残留 stale no").not.toBe("no");
  }, 60_000);

  it("H5c 旧 switch marker 在尾部窗口之外、且没进索引 ⇒ 绝不落 no（unknown/yes）", async () => {
    /*
     * 守的缺口：`authoritativeDisplayDivergence` 原来只读日志尾部 64 条。一个**更早**的
     * switch marker 若没进索引，尾部既看不到它、最新 id 也一致 ⇒ 旧实现落 no ⇒ 静默丢旧段。
     * 现在 negative 需要"全历史覆盖证明"：日志活记录总数必须等于索引总行数；
     * 131 vs 130 ⇒ 无法证明 ⇒ unknown，不写库。变红方式：把总数对账删掉（只看尾部）。
     */
    const files = new Map<string, string>();
    seed(Array.from({ length: 130 }, (_, i) => msg(`g${i + 1}`, i + 1)));
    installFakeFs(files);
    const jsonl = await import("../core/storage/session-jsonl");
    jsonl.__resetJsonlCache();
    const markerMeta = buildContextEpochMetadata({
      epochId: "compact-switch-old",
      cutoffMessageId: "g5",
      createdAt: 5,
      removedCount: 5,
      keptCount: 125,
      trigger: "switch",
      kind: "switch",
      segmentSeq: 2,
    });
    const lines: string[] = [];
    for (let i = 1; i <= 130; i += 1) {
      lines.push(JSON.stringify({ id: `g${i}`, role: "user", content: `c${i}`, timestamp: i }));
    }
    /* marker 在第 6 行（尾部 64 条之外）；索引里**没有**它 */
    lines.splice(5, 0, JSON.stringify({
      id: "compact-switch-old", role: "user", content: "handoff", timestamp: 5, metadata: markerMeta,
    }));
    await jsonl.__writeSessionLogForTests(S, lines);

    await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    const facts = await fetchPersistedSessionFacts(S);
    expect(facts?.hasSwitch, "日志与索引总数不一致 ⇒ 不得落 no").not.toBe("no");
    expect(facts?.hasSwitch, "无法证明全历史覆盖 ⇒ unknown").toBe("unknown");

    /* 再读一次也不许把 unknown 变成 no（不能靠"第二次扫描"洗白） */
    await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    expect((await fetchPersistedSessionFacts(S))?.hasSwitch, "重复读仍不得落 no").not.toBe("no");
  }, 60_000);

  it("H6 已知 no + 缓存 epoch：时间线 0 页、可见行扫描有界且投影正确", async () => {
    const N = 2000;
    const messages = Array.from({ length: N }, (_, i) => msg(`g${i}`, i + 1));
    seed(messages);
    const epoch = buildContextEpochMetadata({
      epochId: "compact-2000-1",
      cutoffMessageId: "g1997",
      createdAt: 3000,
      removedCount: N - 3,
      keptCount: 3,
      trigger: "auto",
      kind: "compact",
      segmentSeq: 1,
    })!;
    createMessage(
      {
        id: "compact-2000-1",
        role: "user",
        content: "摘要",
        timestamp: 3001,
        status: "done",
        metadata: epoch,
      },
      S,
    );
    resetSessionDisplayFacts(S);
    await port.data.command("display_state.set", {
      session_id: S,
      has_switch: "no",
      verified_through_ts: 3001,
      verified_through_id: "compact-2000-1",
      latest_epoch: epoch.contextEpoch,
    });
    const timeline = countTimelinePages();
    const page = await listDisplayMessagesPage(S, { limit: 10 });
    await __awaitPendingDisplayStateWrites();
    expect(page.view).toBe("model");
    expect(timeline.count(), "缓存 epoch 的已知 no 不再扫时间线").toBe(0);
    expect(page.items[0]?.id, "投影第一条必须是 marker").toBe("compact-2000-1");
    expect(page.items.map((m) => m.id)).toContain("g1999");
    // 可见行扫描有界：keptCount=3 ⇒ 预算 5 行 ⇒ 1 页
    const calls = (port.data.command as unknown as { mock: { calls: Array<[string, Record<string, unknown>?]> } }).mock.calls
      .filter(([cmd, p]) => cmd === "messages.page" && p?.include_hidden !== true);
    expect(calls.length, "可见行扫描必须有界（不是整会话）").toBeLessThanOrEqual(3);
  }, 60_000);

  it("H6b 镜像 miss 的 marker（epoch 指向不存在的行）在大会话上有界：≤2 页可见行、fail-open 时间线、每次读都不全扫", async () => {
    /*
     * 守的缺口：`materializeEpochMarker` 原来在 `getMessage(epochId)` miss 后从最新
     * 一直翻到会话开头，而且**每次** known-no + epoch 读都重来（500k = 1000 页/次）。
     * 现在预算 = keptCount + excluded + 2 行，预算内找不到且没翻到头 ⇒ unverifiable
     * ⇒ fail-open 到完整时间线（不裁视图），不落 no、不做全扫。
     * 变红方式：把预算判断删掉 ⇒ 20k 会话单次读从 ≤2 页变成 40 页。
     */
    const N = 20_000;
    seed(Array.from({ length: N }, (_, i) => msg(`g${i + 1}`, i + 1)));
    const epoch = buildContextEpochMetadata({
      epochId: "compact-missing-1",
      cutoffMessageId: "g19997",
      createdAt: 3000,
      removedCount: N - 3,
      keptCount: 3,
      trigger: "auto",
      kind: "compact",
      segmentSeq: 1,
    })!;
    resetSessionDisplayFacts(S);
    await port.data.command("display_state.set", {
      session_id: S,
      has_switch: "no",
      verified_through_ts: N,
      verified_through_id: `g${N}`,
      latest_epoch: epoch.contextEpoch,
    });
    __resetSessionDisplayStateForTests();

    let visiblePages = 0;
    const original = port.data.command.bind(port.data);
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd === "messages.page" && params?.include_hidden !== true) visiblePages += 1;
      return original(cmd, params);
    }) as never);

    const first = await listDisplayMessagesPage(S, { limit: 10 });
    expect(first.view, "找不到 marker ⇒ 安全方向是完整时间线（不拿悬空 cutoff 裁视图）").toBe("timeline");
    expect(visiblePages, "marker 查找必须有界（不是 40 页全扫）").toBeLessThanOrEqual(2);

    /* 第二次读同样有界（不能"每次读都全扫一遍"） */
    visiblePages = 0;
    const second = await listDisplayMessagesPage(S, { limit: 10 });
    expect(second.view).toBe("timeline");
    expect(visiblePages, "第二次读仍然有界").toBeLessThanOrEqual(2);
  }, 120_000);

  it("H7 回填：有界、可续跑、不阻塞调度方；正确性不依赖它", async () => {
    seed();
    // 三个缺行会话
    for (const id of ["bf1", "bf2", "bf3"]) {
      await port.data.execute("crud.upsert", {
        table: "sessions",
        mode: "replace",
        rows: [{ id, project_id: PROJECT, title: id, created_at: 0, last_message_at: 0, message_count: 0 }],
      });
    }
    const first = await backfillDisplayViewFacts({ maxSessions: 2 });
    expect(first.supported).toBe(true);
    expect(first.scanned, "每轮有界").toBeLessThanOrEqual(2);
    const remaining = await port.data.command<{ total: number }>("display_state.list_unknown", { limit: 10, offset: 0 });
    expect(remaining.total, "落库成功的会话从缺行列表消失（天然续跑）").toBe(2);

    let resolveRun: ((v: { supported: boolean; scanned: number; failed: number }) => void) | null = null;
    const run = () => new Promise<{ supported: boolean; scanned: number; failed: number }>((resolve) => { resolveRun = resolve; });
    const scheduled = scheduleDisplayStateBackfill({ run, maxSessions: 5 });
    expect(scheduled.scheduled).toBe(true);
    let settled = false;
    void scheduled.done.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled, "调度必须立即返回，不阻塞启动路径").toBe(false);
    resolveRun!({ supported: true, scanned: 0, failed: 0 });
    expect(await scheduled.done).toEqual({ supported: true, scanned: 0, failed: 0 });
  }, 30_000);

  /**
   * H7b（P2-3）：`unresolved` 不是装饰字段 —— 落库失败的会话必须**计入它**、
   * **留在 list_unknown**（下一轮还能被返回），而且 `attempts` 预算必须兜住重试
   * （不能对同一个永远写不进去的会话无限自旋）。条件恢复后的下一轮必须真的清掉它。
   *
   * 注入方式：`display_state.set` 对目标会话抛错（等价于引擎侧写失败）。
   * 第二轮的缓存重置：`resolveSessionDisplayFacts` 在内存里已经记住了扫描结论，
   * 同一进程不会为"已 known"的会话重复落库 —— 所以第二轮用生产侧的
   * `resetSessionDisplayFacts()`（重建索引/续跑用的正规入口）把该会话打回 unknown。
   */
  it("H7b 回填：display_state.set 失败 ⇒ unresolved>0、仍在 list_unknown、重试有界；恢复后下一轮清空", async () => {
    const U = "bf-unresolved-1";
    /*
     * 专用端口 + 一条**索引里的 switch marker**：扫描结论是 yes（正向证据），
     * 不依赖权威日志对账 —— 否则前面用 `installFakeFs` 的用例会把 `__TAURI__` 留在全局，
     * 本用例的"空会话 no"会变成 unverifiable（顺序相关、判据不稳）。
     */
    port = createFakeStoragePort({
      seed: {
        sessions: [
          { id: U, project_id: PROJECT, title: U, created_at: 0, last_message_at: 1, message_count: 1 },
        ],
        messages: [
          {
            ...msg("u1", 1),
            session_id: U,
            metadata: buildContextEpochMetadata({
              epochId: "bf-unresolved-switch-1",
              cutoffMessageId: "u1",
              createdAt: 1,
              removedCount: 0,
              keptCount: 1,
              trigger: "switch",
              kind: "switch",
              segmentSeq: 1,
            }),
          },
        ],
      },
    });
    setStoragePort(port);

    const original = port.data.command.bind(port.data);
    let failSet = true;
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (failSet && cmd === "display_state.set" && String(params?.session_id) === U) {
        throw new Error("injected: display_state.set failed");
      }
      return original(cmd, params);
    }) as never);

    const first = await backfillDisplayViewFacts({ maxSessions: 4 });
    expect(first.supported).toBe(true);
    expect(first.scanned, "落库失败不许算成 scanned（否则调度方以为这一片处理完了）").toBe(0);
    expect(first.unresolved, "落库失败必须计入 unresolved").toBeGreaterThan(0);
    expect(first.unresolved, "attempts 预算有界：不会对同一个写不进去的会话无限自旋").toBeLessThanOrEqual(4);
    expect(first.failed, "写失败不是『扫描抛错』，不许混进 failed").toBe(0);

    const stillUnknown = await port.data.command<{ total: number }>("display_state.list_unknown", {
      limit: 10,
      offset: 0,
    });
    expect(stillUnknown.total, "写失败的会话必须留在缺行列表（这就是可续跑）").toBe(1);

    // 条件恢复 + 把该会话打回 unknown（生产续跑入口）⇒ 下一轮必须成功清空
    failSet = false;
    resetSessionDisplayFacts(U);
    await __awaitPendingDisplayStateWrites();
    const second = await backfillDisplayViewFacts({ maxSessions: 4 });
    expect(second.supported).toBe(true);
    expect(second.unresolved, "恢复后的下一轮不许再把可写会话记成 unresolved").toBe(0);
    expect(second.scanned, "成功后必须算 scanned").toBe(1);
    const cleared = await port.data.command<{ total: number }>("display_state.list_unknown", {
      limit: 10,
      offset: 0,
    });
    expect(cleared.total, "落库成功后从缺行列表消失（天然续跑）").toBe(0);
  }, 30_000);

  /**
   * H8-LIMIT（P2-2）：把"原始 limit 的夹取"从**命令层观察**里拆出来。
   *
   * H8 以前在 `data.command` 里记录页大小，却写成"请求的原始 limit" —— 实际记录的是
   * `pageLimitOf` 夹取**之后**的值（断言恒真）。这里直接单测纯函数：
   * 原始 501 / 100000 ⇒ 500；并钉住"扫描页大小常量 === 引擎硬上限 === 500"。
   * H8 只保留它真正能观察到的断言：**到达 command 层的页大小 ≤500**。
   */
  it("H8-LIMIT：原始 501/100000 由 pageLimitOf 夹到 500；扫描页大小 === MAX_MESSAGE_PAGE_LIMIT === 500", () => {
    expect(MAX_MESSAGE_PAGE_LIMIT, "引擎硬上限").toBe(500);
    /*
     * `DISPLAY_VIEW_SCAN_LIMIT` 是模块私有（别名导出会撞 knip duplicates 棘轮），
     * 所以相等关系从源码钉：它必须是 `MAX_MESSAGE_PAGE_LIMIT` 的别名，且后者 = 500。
     * H8/H8b 的页数断言从行为侧复核同一个数（500k/500=1000 页、20k/500=40 页）。
     */
    const messageSource = readFileSync(join(__dirname, "..", "core", "storage", "message.ts"), "utf8");
    expect(messageSource, "扫描页大小必须是 MAX_MESSAGE_PAGE_LIMIT 的别名（不许各写一个数）").toMatch(
      /const DISPLAY_VIEW_SCAN_LIMIT = MAX_MESSAGE_PAGE_LIMIT;/,
    );
    expect(MAX_MESSAGE_PAGE_LIMIT).toBe(500);

    expect(pageLimitOf(501), "原始 501 必须夹到 500（不是透传）").toBe(500);
    expect(pageLimitOf(100_000), "原始 100000 必须夹到 500").toBe(500);
    expect(pageLimitOf(MAX_MESSAGE_PAGE_LIMIT + 1)).toBe(500);
    expect(pageLimitOf(1), "合法小值原样保留").toBe(1);
    expect(pageLimitOf(MAX_MESSAGE_PAGE_LIMIT), "边界值原样保留").toBe(500);
    expect(pageLimitOf(undefined), "缺省值仍是默认页大小").toBe(DEFAULT_MESSAGE_PAGE_LIMIT);
    // 非法值仍然显式报错（夹取不是"什么都收"）
    expect(() => pageLimitOf(0)).toThrow(/limit/);
    expect(() => pageLimitOf(Number.NaN)).toThrow(/limit/);
  });

  it("H8 500k 合成分页（synthetic：command 层伪页，不是 500k 真实行）：known ≤2/≤1 页、command 层页大小 ≤500", async () => {
    const G = "sess-hardening-500k";
    const TOTAL = 500_000;
    port = createFakeStoragePort({
      seed: {
        sessions: [{ id: G, project_id: PROJECT, title: "big", created_at: 0, last_message_at: TOTAL, message_count: TOTAL }],
      },
    });
    setStoragePort(port);
    /*
     * ⚠️ 这是**合成的分页替身**（命令层直接按时间戳算一页），不是 500k 真实行：
     * 假端口 `messages.page` 每次调用都要对全表 filter+sort ⇒ 500k×1000 页会拖死用例。
     *
     * 诚实边界：这里记录的是**到达 command 层**的页大小 —— 它已经被被测代码的
     * `pageLimitOf` 夹取过了，所以只能断言"command 层 ≤500"，**不能**声称观察到了
     * 调用方传的原始 limit（旧注释就是在这里说了假话）。原始 501/100000 ⇒ 500 的
     * 夹取由 H8-LIMIT 直接单测纯函数证明。真实行数的有界性由 H8b（20k 真实 fake-port）守。
     */
    const original = port.data.command.bind(port.data);
    let pageCalls = 0;
    const commandLimits: number[] = [];
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd === "messages.page" && String(params?.session_id) === G) {
        pageCalls += 1;
        const commandLimit = Number(params?.limit ?? 500);
        commandLimits.push(commandLimit);
        if (!Number.isFinite(commandLimit) || commandLimit < 1) throw new Error("messages.page limit 非法");
        const before = params?.before_timestamp === undefined ? TOTAL + 1 : Number(params.before_timestamp);
        const end = Math.min(TOTAL, before - 1);
        const start = Math.max(1, end - commandLimit + 1);
        const items: Array<Record<string, unknown>> = [];
        for (let t = start; t <= end; t += 1) {
          items.push({ id: `g${t}`, session_id: G, role: "user", content: "x", timestamp: t, status: "done" });
        }
        return { items, has_more: start > 1, oldest_timestamp: items[0]?.timestamp ?? null, total: TOTAL } as never;
      }
      return original(cmd, params);
    }) as never);

    // 已知 yes：1 页时间线（≤2 页，含可能的探测）
    await port.data.command("display_state.set", { session_id: G, has_switch: "yes" });
    __resetSessionDisplayStateForTests();
    pageCalls = 0;
    const yes = await listDisplayMessagesPage(G, { limit: 500 });
    expect(yes.view).toBe("timeline");
    expect(yes.items.length).toBe(500);
    expect(pageCalls, "已知 yes ≤2 页").toBeLessThanOrEqual(2);

    // 已知 no：1 页（≤1 页，含 token 验证）—— 先 reset 掉 yes（引擎单调：yes 不可降级）
    await port.data.command("display_state.reset", { session_id: G });
    await port.data.command("display_state.set", {
      session_id: G,
      has_switch: "no",
      verified_through_ts: TOTAL,
      verified_through_id: `g${TOTAL}`,
    });
    __resetSessionDisplayStateForTests();
    pageCalls = 0;
    const no = await listDisplayMessagesPage(G, { limit: 500 });
    expect(no.view).toBe("model");
    expect(pageCalls, "已知 no ≤1 页").toBeLessThanOrEqual(1);

    // unknown：有界 ≈ total/500，绝不整份数组；第二读回到 ≤1 页
    await port.data.command("display_state.reset", { session_id: G });
    __resetSessionDisplayStateForTests();
    pageCalls = 0;
    commandLimits.length = 0;
    const first = await listDisplayMessagesPage(G, { limit: 500 });
    expect(first.view).toBe("model");
    expect(pageCalls, "未知扫描必须有界（500k/500=1000 页 + 探测）").toBeLessThanOrEqual(1002);
    expect(pageCalls).toBeGreaterThanOrEqual(1000);
    expect(
      commandLimits.every((l) => l <= MAX_MESSAGE_PAGE_LIMIT),
      `到达 command 层的页大小必须 ≤${MAX_MESSAGE_PAGE_LIMIT}（实际 ${commandLimits.slice(0, 5)}…）`,
    ).toBe(true);
    expect(commandLimits, "扫描必须真的以 500 为页大小（不是更小的值磨蹭）").toContain(MAX_MESSAGE_PAGE_LIMIT);
    await __awaitPendingDisplayStateWrites();
    pageCalls = 0;
    const second = await listDisplayMessagesPage(G, { limit: 500 });
    expect(second.view).toBe("model");
    expect(pageCalls, "扫描落库后第二读 ≤1 页").toBeLessThanOrEqual(1);
  }, 120_000);

  it("H8b 真实 fake-port 20k 行：unknown 扫描有界、页大小请求值 ≤500、落库后第二读 ≤1 页", async () => {
    const G = "sess-hardening-20k-real";
    const TOTAL = 20_000;
    port = createFakeStoragePort({
      seed: {
        sessions: [{ id: G, project_id: PROJECT, title: "real20k", created_at: 0, last_message_at: TOTAL, message_count: TOTAL }],
        messages: Array.from({ length: TOTAL }, (_, i) => ({
          id: `r${i + 1}`, session_id: G, role: "user", content: "x", timestamp: i + 1, status: "done",
        })),
      },
    });
    setStoragePort(port);
    const original = port.data.command.bind(port.data);
    let pageCalls = 0;
    const requestedLimits: number[] = [];
    vi.spyOn(port.data, "command").mockImplementation((async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd === "messages.page" && String(params?.session_id) === G) {
        pageCalls += 1;
        requestedLimits.push(Number(params?.limit ?? 500));
      }
      return original(cmd, params);
    }) as never);

    // unknown：真实行数分页（20k/500 = 40 页 + 探测余量）
    const first = await listDisplayMessagesPage(G, { limit: 500 });
    expect(first.view).toBe("model");
    expect(pageCalls, "20k 未知扫描页数有界").toBeGreaterThanOrEqual(40);
    expect(pageCalls).toBeLessThanOrEqual(43);
    expect(requestedLimits.every((l) => l <= 500), "请求的页大小必须 ≤500").toBe(true);
    await __awaitPendingDisplayStateWrites();
    expect((await fetchPersistedSessionFacts(G))?.hasSwitch, "可证明的 negative 落库").toBe("no");
    pageCalls = 0;
    const second = await listDisplayMessagesPage(G, { limit: 500 });
    expect(second.view).toBe("model");
    expect(pageCalls, "落库后第二读 ≤1 页（真实分页）").toBeLessThanOrEqual(1);
  }, 120_000);
});
