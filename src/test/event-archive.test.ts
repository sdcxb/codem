/**
 * EVENT-ARCHIVE：事件保留的 TS 半边（先归档、再让引擎按 keep_types 删除）。
 *
 * 钉住：
 * 1. 归档循环按批预读、写文件、确认删除，keep_types 必须原样传给引擎；
 * 2. 每批先写归档文件（appendFile），再进入下一批；
 * 3. 关闭开关 / 24h 节流时不跑；
 * 4. 引擎没有 `data.command` 时跳过（测试双/旧端口），不抛。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => {
  const calls: Array<{ cmd: string; params: any }> = [];
  const batches: any[] = [];
  const settings = new Map<string, any>();
  const state = {
    hasPort: true,
    command: true,
    rows: [] as any[],
    queryItems: [{ id: "s1" }],
  };
  const data = {
    async command(cmd: string, params: any) {
      calls.push({ cmd, params });
      if (cmd === "events.archive_prepare") return { rows: batches[0]?.rows ?? [], removed: 0 };
      if (cmd === "events.archive_commit") return { removed: batches.shift()?.rows?.length ?? 0 };
      return batches.shift() ?? { removed: 0, rows: [] };
    },
    async query(cmd: string, params: any) {
      calls.push({ cmd, params });
      return { items: state.queryItems };
    },
  };
  return { calls, batches, settings, state, data };
});

vi.mock("../core/storage/port", () => ({
  hasStoragePort: () => h.state.hasPort,
  getStoragePort: () => ({ data: h.state.command ? h.data : { query: h.data.query } }),
}));
vi.mock("../core/storage/settings", () => ({
  getSettingJSON: (key: string, fallback: any) => (h.settings.has(key) ? h.settings.get(key) : fallback),
  setSettingJSON: (key: string, value: any) => h.settings.set(key, value),
  // 这些是同一模块的其它导出（sandbox-acl 等经 settings 传递导入时会查 mock 面）
  getSetting: vi.fn(() => null),
  setSetting: vi.fn(),
  removeSetting: vi.fn(),
}));
vi.mock("../core/storage/data-root", () => ({
  resolveDataRoot: async () => ({ root: "C:/tmp/root" }),
}));
vi.mock("../core/file-api", () => ({
  appendFile: vi.fn(async () => {}),
}));

import { appendFile } from "../core/file-api";
import {
  archiveSessionEventsBefore,
  runEventArchiveMaintenance,
  DEFAULT_EVENT_KEEP_TYPES,
} from "../core/storage/event-archive";

describe("EVENT-ARCHIVE：事件归档", () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.batches.length = 0;
    h.settings.clear();
    h.state.hasPort = true;
    h.state.command = true;
    vi.mocked(appendFile).mockClear();
  });

  it("EA-6: 启动不能绕过耐久归档直接物理删除旧事件，兼容存储 API 仍保留", () => {
    const rustRoot = resolve(process.cwd(), "src-tauri/src");
    const lib = readFileSync(resolve(rustRoot, "lib.rs"), "utf8");
    const storage = readFileSync(resolve(rustRoot, "storage.rs"), "utf8");
    expect(lib, "Tauri setup 不得在归档提交前调用旧 prune_all 清理").not.toContain("storage::prune_old_events(&state");
    expect(storage, "旧命令 wrapper 为兼容保留，不能随启动调用一起删除").toContain('"events.prune_all"');
  });

  it("EA-1: 分批归档，keep_types 原样传给引擎，每批都写文件", async () => {
    h.batches.push(
      { removed: 2, rows: [{ seq: 1, type: "user_message", payload: "{}", timestamp: 1 }, { seq: 2, type: "assistant_text", payload: "{}", timestamp: 2 }] },
      { removed: 1, rows: [{ seq: 3, type: "assistant_reasoning", payload: "{}", timestamp: 3 }] },
      { removed: 0, rows: [] },
    );
    const n = await archiveSessionEventsBefore("s1", 1000);
    expect(n).toBe(3);
    const cmds = h.calls.filter((c) => c.cmd === "events.archive_prepare");
    expect(cmds).toHaveLength(3);
    expect(cmds[0].params.keep_types).toEqual([...DEFAULT_EVENT_KEEP_TYPES]);
    expect(cmds[0].params.before_ts).toBe(1000);
    expect(vi.mocked(appendFile)).toHaveBeenCalledTimes(2);
    const first = String(vi.mocked(appendFile).mock.calls[0][1]);
    expect(first).toContain('"type":"user_message"');
    expect(first.endsWith("\n")).toBe(false); // append_file_impl adds exactly one newline
    const commits = h.calls.filter((c) => c.cmd === "events.archive_commit");
    expect(commits).toHaveLength(2);
    expect(commits[0].params.archived_rows).toEqual(first.trim().split("\n").map((line) => JSON.parse(line)));
    expect(commits[0].params.keep_types).toEqual([...DEFAULT_EVENT_KEEP_TYPES]);
  });

  it("EA-4: 归档写失败不删行，重试时先等耐久写完成再提交同一批", async () => {
    const rows = [{ seq: 42, type: "turn_end", payload: "{}", timestamp: 3 }];
    h.batches.push({ removed: 1, rows });
    vi.mocked(appendFile).mockRejectedValueOnce(new Error("disk full"));
    await expect(archiveSessionEventsBefore("s1", 1000)).rejects.toThrow("disk full");
    expect(h.batches).toHaveLength(1);
    expect(h.calls.map((c) => c.cmd)).toEqual(["events.archive_prepare"]);
    vi.mocked(appendFile).mockImplementationOnce(async () => {
      expect(h.batches).toHaveLength(1);
      expect(h.calls.at(-1)?.cmd).toBe("events.archive_prepare");
    });
    expect(await archiveSessionEventsBefore("s1", 1000)).toBe(1);
    expect(h.batches).toHaveLength(0);
    expect(h.calls.map((c) => c.cmd)).toEqual([
      "events.archive_prepare", "events.archive_prepare", "events.archive_commit", "events.archive_prepare",
    ]);
  });

  it("EA-5: 失败不记成功水位，自定义保留类型不能移除核心语义类型", async () => {
    h.settings.set("codem-event-retention", { keepTypes: ["other"] });
    h.batches.push({ rows: [{ seq: 42, type: "turn_end", payload: "{}", timestamp: 3 }] });
    vi.mocked(appendFile).mockRejectedValueOnce(new Error("disk full"));
    const result = await runEventArchiveMaintenance(10_000);
    expect(result.skipped).toContain("partial");
    expect(h.settings.has("codem-event-archive-last-run")).toBe(false);
    expect(h.calls.find((c) => c.cmd === "events.archive_prepare")?.params.keep_types)
      .toEqual([...DEFAULT_EVENT_KEEP_TYPES, "other"]);
    expect(await runEventArchiveMaintenance(10_001)).toEqual({ sessions: 1, archived: 1 });
  });

  it("EA-2: 开关关闭 / 24h 内已跑过 → 跳过", async () => {
    h.settings.set("codem-event-retention", { enabled: false });
    expect((await runEventArchiveMaintenance(10_000)).skipped).toBe("disabled");

    h.settings.set("codem-event-retention", { enabled: true, days: 90 });
    h.settings.set("codem-event-archive-last-run", 9_000);
    const r = await runEventArchiveMaintenance(10_000);
    expect(r.skipped).toBe("throttled");
    expect(h.calls.length).toBe(0);
  });

  it("EA-3: 端口没有 command 能力 → 跳过而不是抛", async () => {
    h.state.command = false;
    const r = await runEventArchiveMaintenance(10_000, { force: true });
    expect(r.skipped).toBe("no-command");
  });
});
