/**
 * WS4：渲染侧日志压缩必须有**内存上界**。
 *
 * ## 守的形态
 *
 * 压缩的语义是「读出全部行 → 整体重写」，峰值约为文件体积的 2–3 倍
 * （`lastById` 存原始行、`foldedById` 存解析后的记录）。会话日志出现过 600 MB 的形态，
 * 而压缩是**每次启动维护都跑**的步骤 —— 那是"滚动历史把渲染进程顶到 4.1 GB"的同一种病。
 *
 * 现在 `compactSessionLog` 在**第一窗**就拿到文件大小（`forEachLogLine` 的 `meta.size`），
 * 超过 32 MB 立刻停：
 * - 不读全文、不写原文件；
 * - 如实留痕（每个会话每进程只提醒一次），与"没有可压的"分得开。
 *
 * 判据：大日志返回 `compacted:false` 且**文件字节不变**；小日志照旧压缩（对照组，
 * 证明这道闸门是**按大小**生效的，不是把压缩整个关掉）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "sess-compact-budget";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;
const files = new Map<string, string>();
/** 假 fs 报告的“文件大小”（用来在不分配 400 MB 的前提下模拟大日志） */
let reportedSize = 0;

function installFakeFs(): void {
  files.clear();
  reportedSize = 0;
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null;
        if (cmd === "read_text_window") {
          const path = String(args?.path);
          const content = files.get(path);
          if (content === undefined) throw new Error(`not found: ${path}`);
          const offset = Number(args?.offset ?? 0);
          // 单窗返回全文；`size` 由测试控制（只影响“是否超上限”的判断）
          return {
            text: offset === 0 ? content : "",
            nextOffset: content.length,
            eof: true,
            size: reportedSize > 0 ? reportedSize : content.length,
          };
        }
        if (cmd === "write_file") {
          files.set(String(args?.path), String(args?.content ?? ""));
          return null;
        }
        if (cmd === "rename_file") {
          const content = files.get(String(args?.oldPath));
          files.delete(String(args?.oldPath));
          if (content !== undefined) files.set(String(args?.newPath), content);
          return null;
        }
        return null;
      },
    },
  };
}

/** 一份“同一批 id 被反复更新”的日志：行数 250、唯一 id 50 ⇒ 可压且不触发安全闸门 */
function seedCompressibleLog(): void {
  const lines: string[] = [];
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 50; i++) {
      lines.push(
        JSON.stringify({
          v: 1,
          id: `m${i}`,
          sessionId: SESSION,
          role: "user",
          content: `第 ${round} 版`,
          timestamp: i,
        }),
      );
    }
  }
  files.set(LOG_PATH, lines.join("\n") + "\n");
}

const warns: string[] = [];

beforeEach(async () => {
  installFakeFs();
  warns.length = 0;
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    warns.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
});

describe("WS4-COMPACT：日志压缩的源文件大小闸门", () => {
  it("COMPACT-1: 超过上限的日志**不读全文、不改写**，并如实留痕（只提醒一次）", async () => {
    seedCompressibleLog();
    const before = files.get(LOG_PATH)!;
    reportedSize = 400 * 1024 * 1024; // 模拟 400 MB 的大会话日志（真机见过 600 MB）

    const { compactSessionLog, MAX_COMPACT_SOURCE_BYTES } = await import("../core/storage/session-jsonl");
    const result = await compactSessionLog(SESSION);

    expect(MAX_COMPACT_SOURCE_BYTES, "上限是 64 MB（保留“刚过 50 MB 仍可压”的既有契约）").toBe(
      64 * 1024 * 1024,
    );
    expect(result.compacted, "超上限必须放弃压缩（宁可不省空间，也不 OOM）").toBe(false);
    expect(result.linesAfter).toBe(0);
    expect(files.get(LOG_PATH), "原文件必须一个字节都没动").toBe(before);
    expect(warns.join("\n"), "必须说明为什么没压（与“没有可压的”分得开）").toMatch(
      /超过渲染侧压缩上限/,
    );
    expect(warns.join("\n")).toMatch(/跳过压缩/);

    // 同一会话每进程只提醒一次（大日志会一直存在，不能每次启动刷同一行）
    warns.length = 0;
    await compactSessionLog(SESSION);
    expect(warns.join("\n"), "重复调用不该重复刷同一行").not.toMatch(/超过渲染侧压缩上限/);
  });

  it("COMPACT-2: 【对照】同样内容的**小日志**照旧压缩（闸门按大小生效，不是关掉压缩）", async () => {
    seedCompressibleLog();
    const before = files.get(LOG_PATH)!;
    reportedSize = 100 * 1024; // 100 KB：正常可压

    const { compactSessionLog } = await import("../core/storage/session-jsonl");
    const result = await compactSessionLog(SESSION);

    expect(result.compacted, "小日志必须仍然压缩（否则日志永远不会变小）").toBe(true);
    expect(result.linesBefore).toBe(250);
    expect(result.linesAfter).toBe(50);
    const after = files.get(LOG_PATH)!;
    expect(after, "压缩必须真的重写了文件").not.toBe(before);
    expect(after.split("\n").filter((l) => l.trim()), "只留每个 id 的最新一行").toHaveLength(50);
    expect(after, "后写者胜：保留的是最后一版").toContain("第 4 版");
    expect(after).not.toContain("第 0 版");
  });
});
