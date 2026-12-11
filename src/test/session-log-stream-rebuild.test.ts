/**
 * STR —— 会话日志的**流式读取 + 索引重建**（2026-12，Agent L）
 *
 * ## 它守的残余（用户已明确否决"按大小放弃"）
 *
 * | 旧形态 | 后果 |
 * | --- | --- |
 * | `hydrateSessionLog` 见 `size > 64MiB` 就 `return 0` + `failed` | 索引缺失/落后时**这个会话永久读不到**（权威副本完好无损） |
 * | `readSessionMessages` 把整份日志拼成 `records[]` / `entries[]` / `byId` | 解析峰值 ≈ 日志体积 ×2–3（真机 600 MB） |
 * | `rebuildIndexFromSessionLogs` 先把**每个会话的全部消息**读进数组 | "修索引"本身要付整份日志的内存代价 |
 *
 * 现在：8 MB 分窗 + 按批（≤500）流出，常驻 = 一批记录 + id 级簿记。
 *
 * ## 这些用例怎么做到"可证伪"
 *
 * - **20k 条 / 200 MB 的日志是虚拟的**：`read_text_window` 的桩按固定行长**按需生成**
 *   请求的那一窗（真相只有一条 `lineFor(i)`），所以测试进程里**不会**出现 200 MB 字符串。
 *   这同时也证明了产品代码只按窗读（它拿不到别的形态）。
 * - **批上界**断言在回调里直接量 `batch.records.length`：把批量调大 / 把流式改回
 *   "先攒整份再切批"，这条立刻红。
 * - **索引条数**用假端口的 `messages.count` 真值（不是"我们调了几次 upsert"）。
 * - **墓碑**用"重建前索引里有一条已删消息"的种子：不删它，总数就对不上。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { resetPersistFailures } from "../core/storage/persist-failure";
import { setStoragePort, type StoragePort } from "../core/storage/port";

type FakePort = ReturnType<typeof createFakeStoragePort>;

const SESSION = "sess-stream-20k";
const APP_DIR = "C:/fake-appdata/";
const LOG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;

/** 20k 条消息 */
const TOTAL = 20_000;
/** 每条消息的正文体量：让整份日志 ≈ 200 MB（10 KB × 20k） */
const PAD_LEN = 10 * 1024;
const TOOL_CALLS = [{ id: "tc-1", tool: "read_file", args: { path: "a.ts" }, status: "done" }];

const idOf = (i: number) => `m${String(i).padStart(5, "0")}`;

/**
 * 第 i 行的**唯一真相**。
 *
 * 所有行**等长**是刻意的前提：虚拟文件按 `offset / LINE_LEN` 定位，
 * 行长不固定就没有 O(1) 的窗口定位（真实文件是字节偏移，本来就 O(1)）。
 * 时间戳取 10 位定宽、id 定宽、正文用 'x' 填充 ⇒ ASCII 下字符数 == 字节数。
 */
function lineFor(i: number): string {
  const withTool = i === 7;
  const extra = withTool ? ',"toolCalls":'.length + JSON.stringify(TOOL_CALLS).length : 0;
  const record: Record<string, unknown> = {
    v: 1,
    id: idOf(i),
    sessionId: SESSION,
    role: "user",
    content: "x".repeat(PAD_LEN - extra),
    timestamp: 1_700_000_000 + i,
  };
  if (withTool) record.toolCalls = TOOL_CALLS;
  return JSON.stringify(record);
}

const LINE_LEN = lineFor(0).length;
const TOTAL_SIZE = LINE_LEN * TOTAL;

/** 小日志（墓碑 / delta 语义用）——真的放进内存里的那份 */
const smallFiles = new Map<string, string>();

function installFakeFs(): void {
  smallFiles.clear();
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "read_text_window") {
          const path = String(args?.path ?? "");
          const offset = Math.max(0, Number(args?.offset ?? 0));
          const max = Math.min(Math.max(Number(args?.maxBytes ?? 8 * 1024 * 1024), 64 * 1024), 8 * 1024 * 1024);
          const small = smallFiles.get(path);
          if (small !== undefined) {
            if (offset >= small.length) return { text: "", nextOffset: small.length, eof: true, size: small.length };
            let end = Math.min(small.length, offset + max);
            while (end < small.length && small[end] !== "\n") end++;
            if (end < small.length) end++;
            return { text: small.slice(offset, end), nextOffset: end, eof: end >= small.length, size: small.length };
          }
          if (path !== LOG_PATH) throw new Error(`not found: ${path}`);
          // ---- 虚拟 200 MB 日志：只生成被请求的那一窗 ----
          let i = Math.floor(offset / LINE_LEN);
          let text = "";
          let bytes = 0;
          while (i < TOTAL) {
            const line = lineFor(i);
            if (bytes > 0 && bytes + line.length + 1 > max) break;
            text += line + "\n";
            bytes += line.length + 1;
            i++;
          }
          return { text, nextOffset: i * LINE_LEN, eof: i >= TOTAL, size: TOTAL_SIZE };
        }
        if (cmd === "list_directory") {
          const dir = String(args?.path ?? "");
          const out: Array<{ name: string; path: string; isDirectory: boolean; size: number }> = [];
          if (LOG_PATH.startsWith(dir)) {
            out.push({ name: `${SESSION}.jsonl`, path: LOG_PATH, isDirectory: false, size: TOTAL_SIZE });
          }
          for (const [path, content] of smallFiles) {
            if (!path.startsWith(dir)) continue;
            const rest = path.slice(dir.length);
            if (rest.includes("/")) continue;
            out.push({ name: rest, path, isDirectory: false, size: content.length });
          }
          return out;
        }
        if (cmd === "append_file") throw new Error("STR：只读重建，不该写日志");
        return null;
      },
    },
  };
}

/**
 * 轻量端口：只实现重建路径真正用到的三条命令（`upsert_index` / `delete` / `count`），
 * 用 `Map` 记账。
 *
 * ## 为什么这里不用 `createFakeStoragePort`
 *
 * 那个替身是**保真**用的（域镜像、写日志、外键级联…），代价是 `upsert_index` 里
 * `findIndex` 走数组 ⇒ 20k 次 upsert 是 O(n²)（实测 21 s）。本文件量的是
 * "20k 条能不能**被流式写进索引**"，不是端口的保真度（那由 STR-4 与其它文件守）。
 * 所以这里用 O(1) 的 Map 记账，把时间花在被测路径上。
 */
interface LeanPort {
  rows: Map<string, Record<string, unknown>>;
  commands: string[];
  /** 每次 `messages.delete` 的 id 列表（墓碑必须真的发出去） */
  deletes: string[][];
}

function createLeanPort(): LeanPort {
  const rows = new Map<string, Record<string, unknown>>();
  const commands: string[] = [];
  const deletes: string[][] = [];
  const port = {
    data: {
      command: async (cmd: string, params?: Record<string, unknown>) => {
        commands.push(cmd);
        const p = (params ?? {}) as Record<string, any>;
        if (cmd === "messages.upsert_index") {
          rows.set(String(p.id), p);
          return { session_message_count: rows.size };
        }
        if (cmd === "messages.delete") {
          let written = 0;
          const ids = ((p.ids ?? []) as string[]).map(String);
          deletes.push(ids);
          for (const id of ids) if (rows.delete(id)) written++;
          return { written, affected_rows: written, missing: 0, count_clamped: false };
        }
        if (cmd === "messages.count") {
          return { total: rows.size, count: rows.size, visible: rows.size, hidden: 0 };
        }
        throw new Error(`lean-port: 未实现 ${cmd}`);
      },
      execute: async () => ({ written: 0 }),
    },
    kind: "rust",
    ready: async () => true,
    health: () => ({ ok: true }),
    query: async () => ({ items: [], next_cursor: null, has_more: false }),
    execute: async () => ({ written: 0 }),
    append: async () => ({ written: 0 }),
    config: { get: async () => undefined, set: async () => undefined },
    messages: { isLoaded: () => false },
  };
  setStoragePort(port as unknown as StoragePort);
  return { rows, commands, deletes };
}

let lean: LeanPort;

beforeEach(() => {
  resetPersistFailures();
  installFakeFs();
  lean = createLeanPort();
});

describe("STR —— 流式读取 + 索引重建（20k 条 / 200 MB）", () => {
  it(
    "STR-1: 逐批流出，任何一批都不超过 batchSize；后写者胜 / 工具调用原样带出",
    async () => {
      const { forEachSessionMessageBatch } = await import("../core/storage/session-jsonl");
      expect(TOTAL_SIZE, "夹具必须是 200 MB 量级，否则测的不是这件事").toBeGreaterThan(190 * 1024 * 1024);
      expect(lineFor(7).length, "夹具前提：等长行（虚拟窗口按行长定位）").toBe(LINE_LEN);

      const batchSizes: number[] = [];
      let deliveredWithToolCalls = 0;
      const result = await forEachSessionMessageBatch(
        SESSION,
        (batch) => {
          batchSizes.push(batch.records.length + batch.tombstones.length);
          for (const rec of batch.records) {
            if (Array.isArray((rec as { toolCalls?: unknown[] }).toolCalls) &&
              ((rec as { toolCalls?: unknown[] }).toolCalls as unknown[]).length > 0) {
              deliveredWithToolCalls++;
            }
          }
        },
        { batchSize: 200 },
      );

      expect(result.readable).toBe(true);
      expect(result.totalCount, "20k 条消息全部算作活消息").toBe(TOTAL);
      expect(result.delivered, "一条都不许丢").toBe(TOTAL);
      expect(result.batches).toBeGreaterThanOrEqual(TOTAL / 200);
      expect(
        Math.max(...batchSizes),
        `任何一批都不许超过 batchSize（实测最大 ${Math.max(...batchSizes)}）`,
      ).toBeLessThanOrEqual(200);
      expect(deliveredWithToolCalls, "工具调用必须随记录带出（重建要保住它）").toBe(1);
    },
    120_000,
  );

  it(
    "STR-2: rebuildSessionIndexFromLog 把 20k 条写进索引（含 tool_calls）；幂等",
    async () => {
      const mod = await import("../core/storage/message");
      const first = await mod.rebuildSessionIndexFromLog(SESSION, { batchSize: 200 });
      expect(first.readable).toBe(true);
      expect(first.failedWrites, "一次写失败都不许有").toBe(0);
      expect(first.upserted).toBe(TOTAL);
      expect(first.totalCount).toBe(TOTAL);

      expect(lean.rows.size, "索引里的真实条数必须与日志一致").toBe(TOTAL);
      expect(
        lean.rows.get(idOf(7))?.tool_calls,
        "工具调用必须随 upsert_index 一起进索引（同一条 IPC）",
      ).toHaveLength(1);

      // 幂等：再建一遍，条数不变、没有新增失败
      const second = await mod.rebuildSessionIndexFromLog(SESSION, { batchSize: 200 });
      expect(second.upserted).toBe(TOTAL);
      expect(second.failedWrites).toBe(0);
      expect(lean.rows.size, "重复重建不许把行数翻倍").toBe(TOTAL);
      expect(lean.commands.filter((c) => c === "messages.upsert_index")).toHaveLength(TOTAL * 2);
    },
    120_000,
  );

  it(
    "STR-3: >64MB 的日志不再「读不到」——hydrate 只读尾部、不整扫、partial 显式",
    async () => {
      const mod = await import("../core/storage/message");
      expect(TOTAL_SIZE).toBeGreaterThan(64 * 1024 * 1024);
      /**
       * 2026-12（L2）：总数不再由"整扫 200 MB"给出（那正是 500k soak 里阻塞 34.8 s 的动作）。
       * 尾部只有 500 条时：
       * - 索引可用 ⇒ 用 O(1) 的 `messages.count` 回答**真实总数**；
       * - 索引为空（本用例）⇒ 返回尾部条数这个**下界**，entry 强制 partial。
       * STR 文件这条用例要守的是"不再永久读不到 + 不整扫 + partial 显式"，不是"必须整扫出总数"。
       */
      const returned = await mod.hydrateSessionLog(SESSION);
      expect(returned, "索引为空时返回尾部窗口条数（下界），绝不为了总数整扫日志").toBe(
        mod.MAX_LOG_MESSAGES_PER_SESSION,
      );
      expect(returned).toBeLessThanOrEqual(TOTAL);
      expect(mod.sessionLogReadState(SESSION), "必须 hydrated（不是 failed）").toBe("hydrated");
      expect(mod.logLiveMessageCount(SESSION), "缓存记的是同一个可用计数").toBe(returned);
      const stats = mod.logCacheStats();
      expect(
        stats.messagesRetained,
        "只许驻留尾部窗口（≤ MAX_LOG_MESSAGES_PER_SESSION 条）",
      ).toBeLessThanOrEqual(mod.MAX_LOG_MESSAGES_PER_SESSION);
      expect(mod.sessionLogCachePartial(SESSION), "尾部窗口必须显式标 partial").toBe(true);
      expect(
        ["idle", "running", "done"],
        "大日志要在后台（或已完成）重建索引——绝不允许「永久读不到」",
      ).toContain(mod.sessionIndexRebuildState(SESSION));
      mod.clearSessionLogCache();
      mod.__resetSessionIndexRebuildStateForTests();
    },
    120_000,
  );

  it("STR-4: 墓碑进 tombstones、delta 折叠回快照；重建会把已删消息从索引里删掉", async () => {
    const SMALL = "sess-small-semantics";
    const path = `${APP_DIR}sessions/${SMALL}.jsonl`;
    const lines = [
      JSON.stringify({ v: 1, id: "a", sessionId: SMALL, role: "user", content: "a-v1", timestamp: 1 }),
      JSON.stringify({ v: 1, id: "a", sessionId: SMALL, role: "user", content: "a-v2-", timestamp: 1 }),
      JSON.stringify({ v: 1, kind: "delta", seq: 1, sessionId: SMALL, messageId: "a", field: "content", text: "delta" }),
      JSON.stringify({ v: 1, id: "b", sessionId: SMALL, role: "user", content: "b", timestamp: 2 }),
      JSON.stringify({ v: 1, id: "b", sessionId: SMALL, role: "user", content: "", timestamp: 3, deleted: true }),
      JSON.stringify({ v: 1, id: "c", sessionId: SMALL, role: "assistant", content: "c", timestamp: 4 }),
    ];
    smallFiles.set(path, lines.join("\n") + "\n");
    // 索引里先放两条：b 在日志里已被墓碑删掉 → 重建必须把它删掉（否则用户删过的消息复活）
    lean.rows.set("a", { id: "a", session_id: SMALL, content: "a-v1" });
    lean.rows.set("b", { id: "b", session_id: SMALL, content: "b" });

    const { forEachSessionMessageBatch } = await import("../core/storage/session-jsonl");
    const records: Array<{ id: string; content: string }> = [];
    const tombstones: string[] = [];
    const streamed = await forEachSessionMessageBatch(
      SMALL,
      (batch) => {
        records.push(...(batch.records as Array<{ id: string; content: string }>));
        tombstones.push(...batch.tombstones);
      },
      { batchSize: 2 },
    );
    expect(streamed.readable).toBe(true);
    expect(streamed.totalCount, "活消息是 a 与 c（b 被墓碑删掉）").toBe(2);
    expect(tombstones).toEqual(["b"]);
    const byId = new Map(records.map((r) => [r.id, r.content]));
    expect(byId.get("a"), "只交最后一条快照，且 delta 折叠进去").toBe("a-v2-delta");
    expect(byId.has("b"), "墓碑行不许当成消息交出去").toBe(false);
    expect(byId.get("c")).toBe("c");

    const mod = await import("../core/storage/message");
    const rebuilt = await mod.rebuildSessionIndexFromLog(SMALL, { batchSize: 2 });
    expect(rebuilt.failedWrites).toBe(0);
    expect(rebuilt.upserted, "a 与 c 两条快照").toBe(2);
    expect(rebuilt.deletedTombstones, "墓碑必须从索引里删掉").toBe(1);
    expect(lean.rows.size, "索引里只剩 a 与 c").toBe(2);
    expect(lean.rows.has("b"), "被墓碑删掉的消息不许留在索引里").toBe(false);
    expect(lean.deletes.at(-1), "删除必须真的发出去，且只删墓碑 id").toEqual(["b"]);
  });

  /**
   * STR-5（R3）：**桥接入口**也不再整批物化。
   *
   * 旧 `rebuildIndexFromSessionLogs` 把每个会话的全部消息读进 `batches[]`，
   * 再一次性发 `messages.rebuild_index`。本用例用同一份 20k / 200 MB 虚拟日志
   * 走**桥接入口**，要求：
   * - 索引真值 = 20k（不是"调了几次"）；
   * - 写入命令是**逐条 `messages.upsert_index`**，`messages.rebuild_index` 一次都不发
   *   （整批数组若回来，这条会同时破）；
   * - 源码层面不许再出现 `readSessionMessages(`（结构性判据：把整份读偷渡回来必红）。
   *
   * 用 O(1) 的 Map 记账，不把时间花在假端口的 O(n²) 上（理由同 STR-2）。
   */
  it(
    "STR-5: 桥接重建 20k 走逐会话流式（无整批数组、无 messages.rebuild_index）",
    async () => {
      const rows = new Map<string, Record<string, unknown>>();
      const commands: string[] = [];
      const port = {
        data: {
          command: async (cmd: string, params?: Record<string, unknown>) => {
            commands.push(cmd);
            const p = (params ?? {}) as Record<string, any>;
            if (cmd === "messages.upsert_index") {
              rows.set(String(p.id), p);
              return { session_message_count: rows.size };
            }
            if (cmd === "messages.delete") return { written: 0 };
            if (cmd === "messages.count") {
              return { total: rows.size, count: rows.size, visible: rows.size, hidden: 0 };
            }
            if (cmd === "sessions.upsert") return { written: 1, id: String(p.id ?? "") };
            throw new Error(`lean-port: 未实现 ${cmd}`);
          },
          execute: async () => ({ written: 0 }),
        },
        // 会话行存在 ⇒ 桥接不需要建行（建行路径由 FIXB-1f 守）
        domains: {
          isReady: (_table: string) => true,
          ensureLoaded: (_table: string, _onReady: () => void) => {},
          all: (table: string) =>
            table === "sessions"
              ? [{ id: SESSION, project_id: "p1", title: "t", created_at: 0, last_message_at: 0, message_count: 0 }]
              : [],
          find: () => [],
        },
        kind: "rust",
        ready: async () => true,
        health: () => ({ ok: true }),
        query: async () => ({ items: [], next_cursor: null, has_more: false }),
        execute: async () => ({ written: 0 }),
        append: async () => ({ written: 0 }),
        config: { get: async () => undefined, set: async () => undefined },
        messages: { isLoaded: () => false },
      };
      setStoragePort(port as unknown as StoragePort);
      const bridge = await import("../core/storage/session-log-bridge");
      const rebuilt = await bridge.rebuildIndexFromSessionLogs(undefined, { refreshMirror: false });

      expect(rebuilt.sessions, "20k 的会话必须被重建").toBe(1);
      expect(rebuilt.messages, "一条都不许丢").toBe(TOTAL);
      expect(rebuilt.skippedEmpty).toBe(0);
      expect(rows.size, "索引里的真值 = 20k").toBe(TOTAL);
      expect(
        commands.filter((c) => c === "messages.rebuild_index"),
        "整批命令必须一次都不发（整批数组若回来，这条会红）",
      ).toHaveLength(0);
      expect(commands.filter((c) => c === "messages.upsert_index")).toHaveLength(TOTAL);

      const src = readFileSync(join(__dirname, "..", "core", "storage", "session-log-bridge.ts"), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      expect(code, "重建不许再整份读会话消息").not.toMatch(/readSessionMessages\s*\(/);
      expect(code, "必须走逐会话流式重建").toMatch(/rebuildSessionIndexFromLog\(/);
    },
    180_000,
  );
});
