/**
 * 完整时间线 vs 模型视图（G0 第 3 步）。
 *
 * 必须分开：
 * - `listMessages` = 模型可见集合（cutoff + 旧 hidden 过滤）；
 * - `listTimelineMessages` = 完整时间线（含旧压缩 hidden / trimmed，不应用 cutoff）。
 *
 * 这里用假端口只测索引镜像路径：旧压缩行在索引里 hidden=1，模型视图看不到，
 * 但完整时间线必须还能读到。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import {
  createMessage,
  deleteMessage,
  listMessages,
  listMessagesPage,
  listTimelineMessages,
  listTimelinePage,
  MessagePageError,
  updateMessage,
} from "../core/storage/message";
import { buildContextEpochMetadata } from "../core/context/context-view";
import {
  CONTEXT_HISTORY_PAGE_SIZE,
  needsLegacyBackfill,
  readContextHistory,
  readContextHistoryCounts,
  readContextHistoryPage,
} from "../core/storage/context-history";

const S = "sess-context-timeline";

describe("listTimelineMessages — 完整历史不被 cutoff/hidden 抹掉", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setStoragePort(createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
      },
    }));
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("TL-1: 旧压缩 hidden 行在模型视图不可见，但在完整时间线可见", () => {
    createMessage({ id: "m-old", role: "user", content: "被压缩的旧消息", timestamp: 1, status: "done" }, S);
    createMessage({ id: "m-new", role: "assistant", content: "新消息", timestamp: 2, status: "done" }, S);
    updateMessage("m-old", { hidden: 1 } as never);

    const model = listMessages(S).map((m) => m.id);
    const timeline = listTimelineMessages(S).map((m) => m.id);
    expect(model, "模型视图排除 hidden").not.toContain("m-old");
    expect(model).toContain("m-new");
    expect(timeline, "完整时间线必须保留旧消息").toContain("m-old");
    expect(timeline).toContain("m-new");
  });

  it("TL-2: 有检查点时，cutoff 之前的历史只在完整时间线里", () => {
    createMessage({ id: "m1", role: "user", content: "第一轮", timestamp: 1, status: "done" }, S);
    createMessage({ id: "m2", role: "assistant", content: "第一轮回答", timestamp: 2, status: "done" }, S);
    createMessage({ id: "m3", role: "user", content: "第二轮", timestamp: 3, status: "done" }, S);
    createMessage({
      id: "compact-100-1",
      role: "user",
      content: "[上下文已自动压缩]\n摘要",
      timestamp: 4,
      status: "done",
      metadata: buildContextEpochMetadata({
        epochId: "compact-100-1",
        cutoffMessageId: "m3",
        createdAt: 100,
        removedCount: 2,
        keptCount: 1,
        trigger: "auto",
      }) ?? undefined,
    }, S);

    const model = listMessages(S).map((m) => m.id);
    const timeline = listTimelineMessages(S).map((m) => m.id);
    expect(model).toEqual(["compact-100-1", "m3"]);
    expect(timeline, "压缩前的提问/回答仍在完整时间线里").toEqual(["m1", "m2", "m3", "compact-100-1"]);
  });

  it("TL-3: 用户主动删除的消息不进完整时间线（只有压缩不删）", () => {
    createMessage({ id: "keep", role: "user", content: "保留", timestamp: 1, status: "done" }, S);
    createMessage({ id: "gone", role: "assistant", content: "用户删掉", timestamp: 2, status: "done" }, S);
    deleteMessage("gone");

    const timeline = listTimelineMessages(S).map((m) => m.id);
    expect(timeline).toContain("keep");
    expect(timeline, "用户删除是唯一允许的破坏性路径").not.toContain("gone");
  });

  it("TL-4: 只有 hidden=1 且 trimmed≠1 才算需要自动回填", () => {
    expect(needsLegacyBackfill([{ id: "a", hidden: 1 }] as never)).toBe(true);
    expect(needsLegacyBackfill([{ id: "a", hidden: 1, trimmed: 1 }] as never)).toBe(false);
    expect(needsLegacyBackfill([{ id: "a" }] as never)).toBe(false);
  });
});

// ==========================================================================
// WS2/WS3：`messages.page` 分页读（UI 唯一的历史读法）
// ==========================================================================

describe("listMessagesPage / listTimelinePage —— 真正页级、可续、可判错", () => {
  const S = "sess-page-api";
  /** 60 条消息：m-1 .. m-60（timestamp 1000..1059） */
  const rows = (n = 60) =>
    Array.from({ length: n }, (_, i) => ({
      id: `m-${i + 1}`,
      session_id: S,
      role: "user",
      content: `第 ${i + 1} 条`,
      reasoning: null,
      timestamp: 1_000 + i,
      model: null,
      status: "done",
      generated_files: null,
      retrieved_sources: null,
      metadata: i === 29
        ? JSON.stringify({ contextEpoch: { epochId: "compact-1", cutoffMessageId: "m-30" } })
        : null,
      // m-60 = 压缩隐藏（hidden=1，trimmed=0）；m-59 = 索引裁剪（hidden=1, trimmed=1）
      hidden: i >= 58 ? 1 : 0,
      trimmed: i === 58 ? 1 : 0,
    }));

  let port: ReturnType<typeof createFakeStoragePort>;

  beforeEach(() => {
    port = createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
        messages: rows(),
        tool_calls: [
          { id: "tc-1", message_id: "m-57", tool: "read_file", args: { path: "a.ts" }, result: "ok", status: "done", metadata: null },
        ],
        attachments: [
          {
            id: "att-in","message_id": "m-50","session_id": S,"name": "in.md","type": "file",
            content: "不要返回附件正文","preview": null,"path": null,"sandbox_path": null,
            mime_type: "text/markdown","size": 3,"added_at": 1,
          },
          {
            id: "att-out","message_id": "m-1","session_id": S,"name": "out.md","type": "file",
            content: "页外的附件","preview": null,"path": null,"sandbox_path": null,
            mime_type: "text/markdown","size": 3,"added_at": 2,
          },
        ],
      },
    });
    port.domains.ensureLoaded("attachments");
    setStoragePort(port);
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("PAGE-1: 只返回一页（默认 50），hasMore/total/oldestTimestamp 与库一致", async () => {
    const page = await listMessagesPage(S, { limit: 50 });
    expect(page.items).toHaveLength(50);
    // 可见 58 条（m-59 裁剪 / m-60 压缩都默认不可见）→ 最后一页 = m-9..m-58
    expect(page.items[0].id, "默认取最新的一页（时间升序返回）").toBe("m-9");
    expect(page.items[page.items.length - 1].id).toBe("m-58");
    expect(page.hasMore).toBe(true);
    expect(page.total, "total 是可见行总数（hidden/trimmed 均排除）").toBe(58);
    expect(page.oldestTimestamp).toBe(1_008);
  });

  it("PAGE-2: before 游标向上翻页无重复、无跳过", async () => {
    const first = await listMessagesPage(S, { limit: 20 });
    expect(first.items.map((m) => m.id), "第一页 = 可见的最后 20 条").toEqual(
      Array.from({ length: 20 }, (_, i) => `m-${i + 39}`),
    );
    const second = await listMessagesPage(S, {
      limit: 20,
      beforeTimestamp: first.oldestTimestamp!,
      beforeId: first.items[0].id,
    });
    const ids = [...second.items, ...first.items].map((m) => m.id);
    expect(new Set(ids).size, "不许重复").toBe(ids.length);
    expect(ids, "两页按时间升序连续").toEqual(
      Array.from({ length: 40 }, (_, i) => `m-${i + 19}`),
    );
    expect(second.hasMore).toBe(true);
  });

  it("PAGE-3: 默认排除 hidden（压缩）与 trimmed（索引裁剪）；listTimelinePage 两者都含", async () => {
    const model = await listMessagesPage(S, { limit: 58 });
    const modelIds = model.items.map((m) => m.id);
    expect(modelIds).not.toContain("m-60");
    expect(modelIds, "被索引裁剪的行默认不铺开").not.toContain("m-59");

    const timeline = await listTimelinePage(S, { limit: 60 });
    const timelineIds = timeline.items.map((m) => m.id);
    expect(timelineIds, "完整时间线必须含被压缩的 m-60").toContain("m-60");
    expect(timelineIds, "完整时间线必须含被裁剪的 m-59").toContain("m-59");
    expect(timeline.total, "timeline 的 total 含 hidden/trimmed").toBe(60);
  });

  it("PAGE-4: 工具调用只在请求时才返回（默认不带，避免工具结果全量驻留）", async () => {
    const plain = await listMessagesPage(S, { limit: 10 }); // m-49..m-58
    expect(plain.items.find((m) => m.id === "m-57")?.toolCalls ?? []).toHaveLength(0);

    const withTools = await listMessagesPage(S, { limit: 10, includeToolCalls: true });
    const target = withTools.items.find((m) => m.id === "m-57");
    expect(target?.toolCalls, "请求了才带").toHaveLength(1);
    expect(target?.toolCalls?.[0].tool).toBe("read_file");
    expect(target?.toolCalls?.[0].args).toEqual({ path: "a.ts" });
  });

  it("PAGE-5: 附件只返回元数据，且只补**页内**消息（不返回正文）", async () => {
    const page = await listMessagesPage(S, { limit: 10 }); // m-51..m-60
    const inPage = page.items.find((m) => m.id === "m-50" || m.id === "m-51");
    expect(inPage, "前置：页内应有 m-51").toBeDefined();
    // 把窗口扩到 m-50..m-60 再断言页内附件
    const wider = await listMessagesPage(S, { limit: 20 }); // m-41..m-60
    const withAtt = wider.items.find((m) => m.id === "m-50");
    expect(withAtt?.attachments, "页内附件元数据要带上").toHaveLength(1);
    expect(withAtt?.attachments?.[0].name).toBe("in.md");
    expect(
      (withAtt?.attachments?.[0] as unknown as { content?: string }).content,
      "正文必须留空（懒加载）",
    ).toBeUndefined();
    expect(
      wider.items.find((m) => m.id === "m-1"),
      "页外的消息根本不在这页里",
    ).toBeUndefined();
  });

  it("PAGE-6: 能力缺失 → 抛可区分错误，**不许**返回空数组冒充「没有更多」", async () => {
    const base = createFakeStoragePort({ seed: {} });
    const withoutCommand = {
      ...base,
      data: { ...base.data, command: undefined },
    } as unknown as typeof base;
    setStoragePort(withoutCommand);

    await expect(listMessagesPage(S, { limit: 10 })).rejects.toMatchObject({
      name: "MessagePageError",
      code: "unsupported",
    });
    await expect(listMessagesPage(S, { limit: 10 })).rejects.toBeInstanceOf(MessagePageError);
  });

  it("PAGE-7: 契约漂移（缺 items / 缺 has_more / 超页）必须抛 contract，不许猜", async () => {
    const cmd = port.data.command!;
    vi.spyOn(port.data, "command").mockImplementation(async (name: string, params?: Record<string, unknown>) => {
      if (name === "messages.page") return { items: "not-an-array" } as never;
      return cmd.call(port.data, name, params);
    });
    await expect(listMessagesPage(S, { limit: 10 })).rejects.toMatchObject({ code: "contract" });

    vi.spyOn(port.data, "command").mockResolvedValue({ items: [], total: 0 } as never);
    await expect(listMessagesPage(S, { limit: 10 })).rejects.toMatchObject({ code: "contract" });

    vi.spyOn(port.data, "command").mockResolvedValue({
      items: Array.from({ length: 3 }, (_, i) => ({ id: `x-${i}`, timestamp: i, role: "user" })),
      has_more: false,
      total: 3,
    } as never);
    await expect(listMessagesPage(S, { limit: 1 })).rejects.toMatchObject({ code: "contract" });
  });

  it("PAGE-8: 真空会话返回空页（total=0），不是错误；读失败才是错误", async () => {
    const empty = createFakeStoragePort({ seed: { sessions: [] } });
    setStoragePort(empty);
    const page = await listMessagesPage("sess-empty", { limit: 50 });
    expect(page).toEqual({ items: [], hasMore: false, oldestTimestamp: null, total: 0 });

    vi.spyOn(empty.data, "command").mockRejectedValue(new Error("引擎不可用"));
    await expect(listMessagesPage("sess-empty", { limit: 50 })).rejects.toMatchObject({ code: "read" });
  });
});

// ==========================================================================
// WS3：context-history 的分页/计数入口（不再整会话返回 timeline）
// ==========================================================================

describe("context-history 分页入口 —— 不再整会话返回 timeline", () => {
  const S = "sess-context-page";
  const rows = (n = 60) =>
    Array.from({ length: n }, (_, i) => ({
      id: `m-${i + 1}`,
      session_id: S,
      role: "user",
      content: `第 ${i + 1} 条`,
      reasoning: null,
      timestamp: 1_000 + i,
      model: null,
      status: "done",
      generated_files: null,
      retrieved_sources: null,
      metadata: null,
      hidden: i === 59 ? 1 : 0,
      trimmed: 0,
    }));

  let port: ReturnType<typeof createFakeStoragePort>;

  beforeEach(() => {
    port = createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
        messages: rows(),
      },
    });
    setStoragePort(port);
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("CH-1: readContextHistoryPage 只取一页；timeline 含 hidden、model 不含；总数来自 page.total", async () => {
    const page = await readContextHistoryPage(S, { limit: 10 });
    expect(page.model).toHaveLength(10);
    expect(page.timeline).toHaveLength(10);
    expect(page.model.map((m) => m.id)).not.toContain("m-60");
    expect(page.timeline.map((m) => m.id), "timeline 页同样含 hidden（m-60 在尾部页）").toContain("m-60");
    expect(page.modelTotal).toBe(59);
    expect(page.timelineTotal).toBe(60);
    expect(page.modelHasMore).toBe(true);
    expect(page.oldestTimestamp).not.toBeNull();
    expect(CONTEXT_HISTORY_PAGE_SIZE).toBeGreaterThan(0);
  });

  it("CH-2: readContextHistoryCounts 走 messages.count，不读正文", async () => {
    const counts = await readContextHistoryCounts(S);
    expect(counts).toEqual({ total: 60, visible: 59, hidden: 1 });
  });

  it("CH-3: 兼容入口 readContextHistory 只返回有界窗口，并如实标 windowed", () => {
    const snap = readContextHistory(S, { window: 5 });
    expect(snap.timeline).toHaveLength(5);
    expect(snap.model).toHaveLength(5);
    expect(snap.timelineCount).toBe(5);
    expect(snap.windowed, "调用方必须知道这不是整会话").toBe(true);
    // 关键：不许再返回全部 60 条
    expect(snap.timeline.length).toBeLessThan(60);
  });

  it("CH-4: 分页入口失败抛可区分错误（面板要区分「读不到」与「没有更多」）", async () => {
    const base = createFakeStoragePort({ seed: {} });
    setStoragePort({ ...base, data: { ...base.data, command: undefined } } as unknown as typeof base);
    await expect(readContextHistoryPage(S, { limit: 10 })).rejects.toMatchObject({
      name: "MessagePageError",
      code: "unsupported",
    });
  });
});
