/**
 * 搜索侧车回填的启动接线。
 *
 * 历史用户升级到拆分形态时，`search/index.db` 是空的；只有在渲染侧启动时
 * 调 `search.backfill`，历史对话才搜得到。这里钉住：
 * - 单文件形态不调用回填；
 * - 已回填（done_at + rows）不重复扫；
 * - 回填分批直到 done，失败必须如实报错而不是“没有历史”。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { repairSearchStoreOnce, ensureContentMigratedOnce } from "../core/storage/bootstrap";
import { setStoragePort } from "../core/storage/port";

function installPort(handler: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>) {
  const command = vi.fn(handler);
  setStoragePort({ data: { command } } as any);
  return command;
}

afterEach(() => setStoragePort(null));

describe("搜索侧车回填", () => {
  it("CM-1: 内容拆分开启但未迁移时必须调用 content.migrate", async () => {
    let migrated = false;
    const command = installPort(async (cmd) => {
      if (cmd === "content.health") return { mode: "content", migrated_at: null };
      if (cmd === "content.migrate") {
        migrated = true;
        return { migrated: true, counts: { messages: 2 } };
      }
      return {};
    });
    const result = await ensureContentMigratedOnce();
    expect(result.kind).toBe("migrated");
    expect(migrated).toBe(true);
    expect(command.mock.calls.some(([c]) => c === "content.migrate")).toBe(true);
  });

  it("CM-2: 单文件形态不调用 content.migrate", async () => {
    const command = installPort(async (cmd) => {
      if (cmd === "content.health") return { mode: "main" };
      return {};
    });
    const result = await ensureContentMigratedOnce();
    expect(result.kind).toBe("skipped");
    expect(command.mock.calls.some(([c]) => c === "content.migrate")).toBe(false);
  });
  it("SB-1: 单文件形态直接跳过，不调 search.backfill", async () => {
    const command = installPort(async (cmd) => {
      if (cmd === "search.health") return { mode: "main" };
      return {};
    });
    const result = await repairSearchStoreOnce();
    expect(result.kind).toBe("skipped");
    expect(command.mock.calls.some(([c]) => c === "search.backfill")).toBe(false);
  });

  it("SB-2: 拆分形态分批回填到 done", async () => {
    let batch = 0;
    const command = installPort(async (cmd) => {
      if (cmd === "search.health") {
        return { mode: "search", fts_rows: 0, backfill_done_at: null };
      }
      if (cmd === "search.backfill") {
        batch++;
        return batch === 1
          ? { processed: 40, done: false, has_more: true, failures: [] }
          : { processed: 12, done: true, has_more: false, failures: [] };
      }
      return {};
    });
    const result = await repairSearchStoreOnce();
    expect(result).toEqual({ kind: "backfilled", processed: 52 });
    expect(command.mock.calls.filter(([c]) => c === "search.backfill")).toHaveLength(2);
    expect(command.mock.calls.some(([c]) => c === "settings.set")).toBe(false);
  });

  it("SB-3: 回填失败必须报 failed，不能伪装成空历史", async () => {
    installPort(async (cmd) => {
      if (cmd === "search.health") return { mode: "search", fts_rows: 0, backfill_done_at: null };
      if (cmd === "search.backfill") {
        return { processed: 0, done: false, has_more: true, failures: ["session x: boom"] };
      }
      return {};
    });
    const result = await repairSearchStoreOnce();
    expect(result.kind).toBe("failed");
  });
});
