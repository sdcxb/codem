/**
 * WS5 结构性闸门：大会话 OOM 的修复必须保持“数据层有界”，不能回退到全量读。
 *
 * 这些判据故意读源码而不是只测行为：只要有人在 ChatPanel/store 里重新引入
 * `readContextHistory()`、`listMessages(sessionId)` 或 `warmSessionMessageMirror()`，
 * 行为测试可能仍然绿（假端口很小），但真机 2 万条会话会重新爆内存。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
function src(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}
/** 去掉注释再查“代码里有没有调用”；注释里解释旧实现不算回退 */
function code(rel: string): string {
  return src(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

describe("MEM-WIN：大会话内存窗口的静态闸门", () => {
  it("ChatPanel 不再全量读时间线/日志/消息镜像", () => {
    const chat = code("src/components/ChatPanel.tsx");
    expect(chat).not.toContain("readContextHistory(");
    expect(chat).not.toContain("warmSessionMessageMirror(");
    expect(chat).not.toMatch(/MessageStorage\.listMessages\s*\(/);
    expect(chat).toContain("warmSessionMessageCounts(");
    expect(chat).toContain("historyWindowTruncated");
  });

  it("store 的翻页只走 messages.page，不再全量 listMessages", () => {
    const store = code("src/store.ts");
    expect(store).not.toMatch(/MessageStorage\.listMessages\s*\(/);
    expect(store).toContain("listMessagesPage(");
    expect(store).toContain("MESSAGE_WINDOW_LIMIT");
    expect(store).toContain("historyLoadCursor");
  });

  it("FullHistoryPanel 使用分页 API，不回到 readContextHistory", () => {
    const panel = code("src/components/FullHistoryPanel.tsx");
    expect(panel).not.toContain("readContextHistory(");
    expect(panel).toContain("readContextHistoryPage(");
    expect(panel).toContain("timelineHasMore");
  });

  it("分页读不自动回填旧历史 —— 回填只能由完整历史面板显式触发", () => {
    const history = code("src/core/storage/context-history.ts");
    expect(
      history,
      "分页/兼容读里不许再出现自动回填（打开/滚页会扫完整索引 + 读整份旧日志）",
    ).not.toContain("migrateSessionLegacyHistory");
    expect(history).not.toContain("scheduleLegacyBackfill");
    const panel = code("src/components/FullHistoryPanel.tsx");
    expect(panel, "显式按钮仍是唯一入口").toContain("migrateSessionLegacyHistory");
    expect(panel).toContain("confirmDialog");
  });

  it("store 消费 sessionLogCachePartial，索引空 + 日志尾部 partial 不许说「到头了」", () => {
    const store = code("src/store.ts");
    expect(store).toContain("sessionLogCachePartial");
    expect(store).toContain("loadMoreUnavailableReason");
    expect(store).toContain("historyReadSource");
  });

  it("日志/附件缓存有硬预算与 stats，而不是无界 Map", () => {
    const msg = src("src/core/storage/message.ts");
    expect(msg).toContain("MAX_LOG_CACHE_BYTES");
    expect(msg).toContain("MAX_LOG_MESSAGES_PER_SESSION");
    expect(msg).toContain("sessionLogCachePartial");
    expect(msg).toContain("ATTACHMENT_CONTENT_CACHE_BUDGET_BYTES");
    expect(msg).toContain("attachmentContentCacheStats");
  });

  it("隐藏状态权威判据不再靠全量镜像触发", () => {
    const msg = src("src/core/storage/message.ts");
    const authority = msg.slice(msg.indexOf("export function isHiddenStateAuthoritative"));
    const body = authority.slice(0, authority.indexOf("\n}", authority.indexOf("export function")));
    expect(body).not.toContain("ensureLoaded(");
    expect(msg).toContain("warmSessionMessageCounts");
  });

  it("Rust 有 messages.page 命令且按 keyset 分页", () => {
    const repo = src("src-tauri/codem-db/src/repo.rs");
    expect(repo).toContain("pub fn messages_page");
    expect(repo).toContain("before_timestamp");
    expect(repo).toContain("before_id");
    expect(repo).toContain("total");
    const lib = src("src-tauri/codem-db/src/lib.rs");
    expect(lib).toContain("\"messages.page\"");
  });
});
