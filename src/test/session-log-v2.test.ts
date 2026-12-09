/**
 * Phase 2 staging: v2 delta log, legacy snapshot migration, and projector fold.
 *
 * These are pure contracts; production still writes v1. The tests must prove:
 * - legacy compaction keeps last-writer-wins and preserves tool calls;
 * - delta + patch + done reconstruct the same final message;
 * - tombstones remove messages;
 * - seq ordering is deterministic and cursor advances.
 */
import { describe, expect, it } from "vitest";
import {
  SESSION_LOG_V2_VERSION,
  compactLegacySessionLogToV2,
  foldSessionLogV2,
  foldSessionLogV2Incremental,
  SessionLogV2Projector,
  verifyLegacySessionLogMigration,
  type JsonlMessageRecord,
  type SessionLogV2Record,
} from "../core/storage/session-jsonl";

const base = {
  v: 1,
  id: "m1",
  sessionId: "s1",
  role: "assistant",
  content: "",
  timestamp: 1,
  status: "streaming",
} as JsonlMessageRecord;

describe("session log v2 contract", () => {
  it("V2-1: legacy compaction keeps only the latest snapshot and preserves tool calls", () => {
    const legacy: JsonlMessageRecord[] = [
      base,
      { ...base, content: "半截", toolCalls: [{ id: "tc1", tool: "write", args: {}, status: "running" }] },
      {
        ...base,
        content: "最终正文",
        status: "done",
        toolCalls: [{ id: "tc1", tool: "write", args: {}, status: "done", result: "ok" }],
      },
    ];

    const migrated = compactLegacySessionLogToV2(legacy);
    expect(migrated).toHaveLength(1);
    expect(migrated[0]).toMatchObject({ v: SESSION_LOG_V2_VERSION, kind: "snapshot", seq: 1 });

    const projection = foldSessionLogV2(migrated);
    expect(projection.cursor).toBe(1);
    expect(projection.messages).toHaveLength(1);
    expect(projection.messages[0].content).toBe("最终正文");
    expect(projection.messages[0].status).toBe("done");
    expect(projection.messages[0].toolCalls).toEqual([
      { id: "tc1", tool: "write", args: {}, status: "done", result: "ok" },
    ]);
  });

  it("V2-2: delta + patch + done reconstructs the final message", () => {
    const records: SessionLogV2Record[] = [
      { v: 2, kind: "snapshot", seq: 1, message: { ...base } },
      { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "你" },
      { v: 2, kind: "delta", seq: 3, sessionId: "s1", messageId: "m1", field: "content", text: "好" },
      { v: 2, kind: "delta", seq: 4, sessionId: "s1", messageId: "m1", field: "reasoning", text: "想" },
      {
        v: 2,
        kind: "patch",
        seq: 5,
        sessionId: "s1",
        messageId: "m1",
        patch: { status: "done", toolCalls: [{ id: "tc1", tool: "read", args: {}, status: "done" }] },
      },
    ];

    const projection = foldSessionLogV2(records);
    expect(projection.cursor).toBe(5);
    expect(projection.messages[0]).toMatchObject({
      id: "m1",
      content: "你好",
      reasoning: "想",
      status: "done",
    });
    expect((projection.messages[0].toolCalls as any[])[0].tool).toBe("read");
  });

  it("V2-3: seq order wins over file order; tombstone removes the message", () => {
    const records: SessionLogV2Record[] = [
      { v: 2, kind: "delta", seq: 3, sessionId: "s1", messageId: "m1", field: "content", text: "B" },
      { v: 2, kind: "snapshot", seq: 1, message: { ...base, content: "A" } },
      { v: 2, kind: "tombstone", seq: 4, sessionId: "s1", messageId: "m1" },
    ];

    const projection = foldSessionLogV2(records);
    expect(projection.messages).toHaveLength(0);
    expect(projection.cursor).toBe(4);
  });

  it("V2-4: delta without a snapshot is skipped, not turned into a ghost message", () => {
    const projection = foldSessionLogV2([
      { v: 2, kind: "delta", seq: 1, sessionId: "s1", messageId: "ghost", field: "content", text: "x" },
    ] as unknown[]);
    expect(projection.messages).toEqual([]);
    expect(projection.cursor).toBe(1);
  });

  it("V2-5: compactLegacy keeps tombstones for deleted latest records", () => {
    const migrated = compactLegacySessionLogToV2([
      { ...base, deleted: true, timestamp: 2 },
    ] as Array<JsonlMessageRecord & { deleted?: boolean }>);
    expect(migrated[0]).toMatchObject({ kind: "tombstone", messageId: "m1" });
    expect(foldSessionLogV2(migrated).messages).toEqual([]);
  });

  it("V2-6: incremental fold is idempotent and does not double-apply old deltas", () => {
    const firstBatch: SessionLogV2Record[] = [
      { v: 2, kind: "snapshot", seq: 1, message: { ...base } },
      { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "你" },
    ];
    const first = foldSessionLogV2(firstBatch);
    expect(first.messages[0].content).toBe("你");

    const second = foldSessionLogV2Incremental(
      [
        // 旧 seq 重放：必须被 cursor 挡掉，不能再追加一次
        { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "你" },
        { v: 2, kind: "delta", seq: 3, sessionId: "s1", messageId: "m1", field: "content", text: "好" },
        { v: 2, kind: "patch", seq: 4, sessionId: "s1", messageId: "m1", patch: { status: "done" } },
      ],
      first,
    );

    expect(second.messages[0].content).toBe("你好");
    expect(second.messages[0].status).toBe("done");
    expect(second.cursor).toBe(4);
  });

  it("V2-7: projector feed is incremental and reset returns to empty cursor", () => {
    const projector = new SessionLogV2Projector();
    projector.feed([
      { v: 2, kind: "snapshot", seq: 1, message: { ...base } },
      { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "A" },
    ]);
    expect(projector.cursor).toBe(2);

    projector.feed([
      { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "A" },
      { v: 2, kind: "delta", seq: 3, sessionId: "s1", messageId: "m1", field: "content", text: "B" },
    ]);
    expect(projector.snapshot().messages[0].content).toBe("AB");
    expect(projector.cursor).toBe(3);

    projector.reset();
    expect(projector.cursor).toBe(0);
    expect(projector.snapshot().messages).toEqual([]);
  });

  it("V2-8: legacy-to-v2 verification compares final state and preserves tombstones", () => {
    const result = verifyLegacySessionLogMigration([
      base,
      { ...base, content: "最终", status: "done", toolCalls: [{ id: "tc1", tool: "read" }] },
      { ...base, id: "gone", content: "删掉", deleted: true },
    ] as Array<JsonlMessageRecord & { deleted?: boolean }>);

    expect(result.ok).toBe(true);
    expect(result.compared).toBe(2);
    expect(result.mismatches).toEqual([]);
  });

  it("V2-9: 终态之后到达的 delta 不得再改写正文", () => {
    const projection = foldSessionLogV2([
      { v: 2, kind: "snapshot", seq: 1, message: { ...base } },
      { v: 2, kind: "delta", seq: 2, sessionId: "s1", messageId: "m1", field: "content", text: "A" },
      { v: 2, kind: "patch", seq: 3, sessionId: "s1", messageId: "m1", patch: { status: "done" } },
      { v: 2, kind: "delta", seq: 4, sessionId: "s1", messageId: "m1", field: "content", text: "幽灵" },
    ]);
    expect(projection.messages[0].content).toBe("A");
    expect(projection.cursor).toBe(4);
  });
});
