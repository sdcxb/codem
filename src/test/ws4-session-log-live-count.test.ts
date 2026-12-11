/**
 * WS4：会话日志「活消息数」的**流式计数**契约。
 *
 * ## 为什么单独立这一项
 *
 * 启动维护要拿「日志里的唯一消息数」和 `messages.count.total` 对账。
 * 老实现是 `ensureSessionLogHydrated` —— 为了一个数字把整份日志（可到几百 MB）
 * 解析进 `cachedLogMessages` 永久驻留。新实现 `countSessionLogLiveMessages` 分窗流式扫，
 * **只留 id，正文一进即弃**；本文件钉住它的三条性质：
 *
 * 1. **与权威读路径等价**：与 `readSessionMessages().messages.length` 做差分对照
 *    （重复 id 后写者胜、墓碑删除、delta 行、残尾抢救、坏行、hidden 计入 —— 全部覆盖）；
 * 2. **三态**：文件不存在 = 0（定论）；读失败 / 格式版本太新 = `readable:false`
 *    （**不是 0**，否则会把“读不到”伪造成“日志是空的”）；
 * 3. **不整行解析的边界**：残尾粘连行（一行里裹着下一条记录）不能被前缀骗出
 *    一个不存在的 id —— 必须与 `readSessionMessages` 一样只认抢救回来的那条。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { textWindowSlice } from "./helpers/tauri-fs-stub";

const SESSION = "sess-live-count";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;
const files = new Map<string, string>();
/** 为 true 时所有分窗读取抛错（模拟 IPC / 权限失败） */
let failReads = false;

function installFakeFs(): void {
  files.clear();
  failReads = false;
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null; // 让 data-root 走 app-data-dir 兜底
        if (cmd === "read_text_window") {
          if (failReads) throw new Error("IPC 读文件失败");
          return textWindowSlice(files, args);
        }
        if (cmd === "list_directory") return [];
        return null;
      },
    },
  };
}

/** 一条快照记录（写侧字段顺序：v/id 在最前，deleted 在最后） */
function rec(id: string, timestamp: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    id,
    sessionId: SESSION,
    role: "user",
    content: `内容-${id}`,
    timestamp,
    ...extra,
  });
}

function seed(content: string): void {
  files.set(LOG_PATH, content);
}

async function jsonlModule() {
  const mod = await import("../core/storage/session-jsonl");
  mod.__resetJsonlCache();
  return mod;
}

beforeEach(() => {
  installFakeFs();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).__TAURI__;
});

describe("WS4-COUNT：流式活消息数（不 hydrate、不驻留正文）", () => {
  it("COUNT-1: 与 readSessionMessages 的条数**逐条等价**（更新/墓碑/delta/hidden/残尾/坏行）", async () => {
    const mod = await jsonlModule();
    const delta = JSON.stringify({
      v: 1,
      kind: "delta",
      seq: 1,
      sessionId: SESSION,
      messageId: "m2",
      field: "content",
      text: "追加",
    });
    const tornPrefix = `{"v":1,"id":"torn","cont`; // 写到一半崩掉的前缀
    const glued = `${tornPrefix}${rec("m4", 6)}`; // 残尾粘住下一条真实记录
    seed(
      [
        rec("m1", 1),
        rec("m2", 2, { hidden: 1 }), // hidden 也必须计数（messages.count.total 含 hidden）
        rec("m1", 3), // 同一 id 的更新：后写者胜，只算一条
        delta, // delta 不产生新 id（只给已有快照追加正文）
        rec("m3", 4),
        rec("m3", 5, { deleted: true }), // 消息墓碑：m3 不应计数
        glued, // 坏行里抢救出 m4
        "not-json-at-all", // 纯坏行
        JSON.stringify({
          v: 1,
          id: `__session_deleted__:${SESSION}`,
          sessionId: SESSION,
          role: "tombstone",
          content: "",
          timestamp: 7,
          deleted: true,
        }), // 会话墓碑：不影响消息集合
      ].join("\n") + "\n",
    );

    const counted = await mod.countSessionLogLiveMessages(SESSION);
    const { messages } = await mod.readSessionMessages(SESSION);

    expect(counted.readable, "夹具前提：日志读得出来").toBe(true);
    expect(counted.count, "计数必须与权威读路径完全一致").toBe(messages.length);
    expect(messages.map((m) => m.id).sort(), "夹具前提：m1/m2/m4 三条").toEqual(["m1", "m2", "m4"]);
    expect(counted.count, "m1 更新只算一条、m3 墓碑不计、m4 从残尾里救回").toBe(3);
    expect(counted.salvagedLines, "残尾粘连的抢救计数与读路径同口径").toBe(1);
    expect(counted.count, "读路径的集合里同样的 id").toBe(
      new Set(messages.map((m) => m.id)).size,
    );
    // 诊断字段：都应有价值（不是永远 0）
    expect(counted.lines).toBeGreaterThanOrEqual(9);
    expect(counted.skippedLines).toBe(1);
  });

  it("COUNT-2: 文件末尾**没有换行但内容合法**的最后一行照样计数（不误判成残尾）", async () => {
    const mod = await jsonlModule();
    seed([rec("m1", 1), rec("m2", 2)].join("\n")); // 最后一行没有 "\n"
    const counted = await mod.countSessionLogLiveMessages(SESSION);
    const { messages, tornTailLines } = await mod.readSessionMessages(SESSION);
    expect(tornTailLines, "夹具前提：这条不是残尾（JSON 完整）").toBe(0);
    expect(counted.readable).toBe(true);
    expect(counted.count).toBe(2);
    expect(counted.count).toBe(messages.length);
  });

  it("COUNT-3: 读失败 ⇒ readable:false（**不是 0**）—— 三态不许把读不到伪装成没有", async () => {
    const mod = await jsonlModule();
    seed(rec("m1", 1) + "\n");
    failReads = true;

    const counted = await mod.countSessionLogLiveMessages(SESSION);
    expect(counted.readable, "读失败必须是定论，不能返回 0 条冒充空日志").toBe(false);
    expect(counted.count, "readable=false 时 count 无意义（恒 0），调用方必须先看 readable").toBe(0);
    expect(counted.error).toBeInstanceOf(Error);

    await expect(
      mod.readSessionMessages(SESSION),
      "对照：权威读路径同样要抛（不允许把读失败说成空）",
    ).rejects.toThrow(/IPC 读文件失败/);
    await expect(mod.durableMessageIds(SESSION), "耐久性未知时不许返回空集合").rejects.toThrow(
      /IPC 读文件失败/,
    );
  });

  it("COUNT-4: 文件不存在 ⇒ readable:true + count 0（缺失是一次定论，不是读失败）", async () => {
    const mod = await jsonlModule();
    const counted = await mod.countSessionLogLiveMessages(SESSION);
    expect(counted.readable).toBe(true);
    expect(counted.count).toBe(0);
    expect(counted.error).toBeNull();
    expect((await mod.readSessionMessages(SESSION)).messages).toEqual([]);
    expect((await mod.durableMessageIds(SESSION)).size).toBe(0);
  });

  it("COUNT-5: 行格式版本太新 ⇒ readable:false（与读路径的 E_SESSION_LOG_VERSION 同一条门禁）", async () => {
    const mod = await jsonlModule();
    seed(JSON.stringify({ v: 2, id: "m1", sessionId: SESSION, role: "user", content: "x", timestamp: 1 }) + "\n");
    const counted = await mod.countSessionLogLiveMessages(SESSION);
    expect(counted.readable, "读不懂的新格式不能被数成 1 条").toBe(false);
    await expect(mod.readSessionMessages(SESSION)).rejects.toMatchObject({
      code: mod.SESSION_LOG_VERSION_ERROR_CODE,
    });
  });

  it("COUNT-6: 大正文行 / 嵌套对象行也走同一条等价路径（快路径不靠猜）", async () => {
    const mod = await jsonlModule();
    const big = "x".repeat(300 * 1024); // 行首 512 字符之外全是正文
    const withNestedToolCalls = JSON.stringify({
      v: 1,
      id: "m2",
      sessionId: SESSION,
      role: "assistant",
      content: "调用工具",
      timestamp: 2,
      toolCalls: [{ id: "t1", type: "function", function: { name: "read_file" } }],
    });
    seed([rec("m1", 1, { content: big }), withNestedToolCalls].join("\n") + "\n");

    const counted = await mod.countSessionLogLiveMessages(SESSION);
    const { messages } = await mod.readSessionMessages(SESSION);
    expect(counted.readable).toBe(true);
    expect(counted.count).toBe(2);
    expect(counted.count).toBe(messages.length);
    expect(messages.find((m) => m.id === "m1")?.content.length, "夹具前提：大正文完整读回").toBe(
      big.length,
    );
  });
});
