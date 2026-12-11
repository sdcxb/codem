/**
 * 回滚迁移：cutoff 之前的消息写回 hidden，旧版本可见视图 = 压缩后上下文。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeStoragePort } from "./fake-storage-port";
import { setStoragePort } from "../core/storage/port";
import { createMessage, listTimelineMessages } from "../core/storage/message";
import { buildContextEpochMetadata } from "../core/context/context-view";
import { rollbackSessionToClassicHidden } from "../core/storage/context-rollback";

const S = "sess-context-rollback";

function seedTimeline() {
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
}

describe("rollbackSessionToClassicHidden", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // RB-3 的 20k 夹具会用假端口（没有 Tauri 文件层）→ updateMessage 的日志追加会如实上报失败。
    // 那是测试环境缺文件层，不是被测行为：把噪声收掉，判据仍盯索引里的 hidden 真值。
    vi.spyOn(console, "error").mockImplementation(() => {});
    setStoragePort(createFakeStoragePort({
      seed: {
        sessions: [{ id: S, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
      },
    }));
    seedTimeline();
  });

  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("RB-1: dry-run 只统计 cutoff 之前的消息", async () => {
    const report = await rollbackSessionToClassicHidden(S, { dryRun: true });
    expect(report.epochId).toBe("compact-100-1");
    expect(report.cutoffMessageId).toBe("m3");
    expect(report.candidates).toBe(2);
    expect(report.hidden).toBe(0);
  });

  it("RB-2: apply 后 cutoff 之前的消息 hidden=1，marker 与 cutoff 之后保持可见", async () => {
    const report = await rollbackSessionToClassicHidden(S);
    expect(report.hidden).toBe(2);
    const timeline = listTimelineMessages(S);
    const hiddenIds = timeline
      .filter((m) => Number((m as unknown as { hidden?: number }).hidden ?? 0) === 1)
      .map((m) => m.id);
    expect(hiddenIds.sort()).toEqual(["m1", "m2"]);
    expect(timeline.find((m) => m.id === "compact-100-1")).toBeTruthy();
    expect(timeline.find((m) => m.id === "m3")).toBeTruthy();
  });

  /**
   * RB-3（R3）：**20k 行**也必须分页完成，不许整条时间线物化。
   *
   * 旧实现 `listTimelineMessages(sessionId)` 一次读 20k 行的完整时间线；
   * 现在两趟 keyset 分页（每页 ≤500）+ 只对 cutoff 之前的行写 hidden。
   * 判据：
   * - `candidates` / `hidden` 与旧 `slice(0, cutoffIndex)` 的集合一致；
   * - 源码里不再出现 `listTimelineMessages(`，且确实用 `listTimelinePage(`（变异即红）。
   */
  it("RB-3: 20k 行分页回滚（不再整条时间线物化）", async () => {
    const S20 = "sess-context-rollback-20k";
    const TOTAL = 20_000;
    const CUTOFF_INDEX = 1999; // cutoff 之前的行数（m0000..m1998）
    const messages = Array.from({ length: TOTAL }, (_, i) => ({
      id: `m${String(i).padStart(4, "0")}`,
      session_id: S20,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `第 ${i} 条`,
      timestamp: i + 1,
      status: "done",
      hidden: 0,
    }));
    messages.push({
      id: "compact-100-1",
      session_id: S20,
      role: "user",
      content: "[上下文已自动压缩]\n摘要",
      timestamp: TOTAL + 1,
      status: "done",
      hidden: 0,
      // 引擎/假端口的行里 metadata 是 JSON 文本；分页读必须能还原它（否则找不到 epoch）
      metadata: JSON.stringify(
        buildContextEpochMetadata({
          epochId: "compact-100-1",
          cutoffMessageId: `m${String(CUTOFF_INDEX).padStart(4, "0")}`,
          createdAt: 100,
          removedCount: CUTOFF_INDEX,
          keptCount: TOTAL - CUTOFF_INDEX,
          trigger: "auto",
        }),
      ),
    } as unknown as (typeof messages)[number]);
    const port = createFakeStoragePort({
      seed: {
        sessions: [{ id: S20, project_id: "", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }],
        messages,
      },
    });
    setStoragePort(port);

    const dry = await rollbackSessionToClassicHidden(S20, { dryRun: true });
    expect(dry.epochId, "分页读必须还原 metadata，否则 epoch 找不到").toBe("compact-100-1");
    expect(dry.candidates).toBe(CUTOFF_INDEX);
    expect(dry.hidden).toBe(0);

    const applied = await rollbackSessionToClassicHidden(S20);
    expect(applied.candidates).toBe(CUTOFF_INDEX);
    expect(applied.hidden).toBe(CUTOFF_INDEX);

    const rows = (port as unknown as { __table: (t: string) => Array<Record<string, unknown>> }).__table("messages");
    const hiddenBefore = rows.filter(
      (r) => Number(r.timestamp) <= CUTOFF_INDEX && Number(r.hidden ?? 0) === 1,
    ).length;
    expect(hiddenBefore, "cutoff 之前的行全部 hidden=1").toBe(CUTOFF_INDEX);
    expect(
      Number(rows.find((r) => r.id === `m${String(CUTOFF_INDEX).padStart(4, "0")}`)?.hidden ?? 0),
      "cutoff 自己保持可见",
    ).toBe(0);
    expect(Number(rows.find((r) => r.id === "compact-100-1")?.hidden ?? 0), "marker 保持可见").toBe(0);
    expect(
      rows.filter((r) => Number(r.timestamp) > CUTOFF_INDEX + 1 && Number(r.hidden ?? 0) === 1).length,
      "cutoff 之后的行一条都不许隐藏",
    ).toBe(0);

    const src = readFileSync(join(__dirname, "..", "core", "storage", "context-rollback.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    expect(code, "回滚不许再整条时间线物化").not.toMatch(/listTimelineMessages\s*\(/);
    expect(code, "必须走分页读").toMatch(/listTimelinePage\s*\(/);
  }, 180_000);
});
