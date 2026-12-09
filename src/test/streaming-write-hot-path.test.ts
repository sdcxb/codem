/**
 * 流式热路径结构判据。
 *
 * BUF-* 只测缓冲器；如果没有这条判据，`executor.ts` 以后又改回
 * “每个 text_delta 直接 updateMessage”，缓冲器会变成孤岛，真机写放大复发。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./helpers/settings-key-scan";

const SRC = stripComments(
  readFileSync(join(process.cwd(), "src/core/session/executor.ts"), "utf8"),
);

describe("streaming write hot path", () => {
  it("HOT-1: text/reasoning delta 走缓冲，不再直接 updateMessage", () => {
    expect(SRC).toContain("bufferStreamingMessageUpdate(currentAssistantMsgId, { reasoning:");
    expect(SRC).toContain("bufferStreamingMessageUpdate(currentAssistantMsgId, { content:");
    expect(SRC).not.toContain("updateMessage(currentAssistantMsgId, { reasoning:");
    expect(SRC).not.toContain("updateMessage(currentAssistantMsgId, { content:");
  });

  it("HOT-2: 工具完成、迭代定稿、回合收尾都有显式 flush", () => {
    expect((SRC.match(/flushStreamingMessageUpdate\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(SRC).toContain("flushAllStreamingMessageUpdates()");
  });
});
