/**
 * TAIL —— `readSessionLogTail` 必须**只读尾部**（2026-12，L2）
 *
 * ## 被治的形态（500k 单会话 soak）
 *
 * 201 MB / 500k 行的会话日志原来被 `readSessionLogTail` 从字节 0 整扫一遍（为了算
 * `totalCount` / `liveIds`），打开会话阻塞 **34.8 s**；而界面只需要最后 500 条正文。
 *
 * 现在的契约（本文件逐条钉住）：
 *
 * | 判据 | 语义 |
 * | --- | --- |
 * | TAIL-1 | 201 MB / 500k 行：只读 ≤ 4 MB、< 1 s，最后 500 条正确；`totalCount/liveIds = null`（不整扫就不知道） |
 * | TAIL-2 | 小日志（尾部覆盖整份）：后写者胜 / delta 折叠 / 墓碑删除照样精确 |
 * | TAIL-3 | 残尾（最后一行没换行）计数；残尾里粘着的合法记录要被抢救 |
 * | TAIL-4 | 基准快照在尾部窗口之外的 delta：**不折叠、不伪造**（`unresolvedDeltas`）；墓碑在尾部照删 |
 * | TAIL-5 | hydrate 201 MB：只读尾部、快速返回、显式 partial（**不整扫**） |
 *
 * ## 怎么做到"可证伪"
 *
 * - 201 MB 的日志是**虚拟**的：`read_text_window` 桩按 `offset / 行长` 按需生成请求的那一窗，
 *   测试进程里不会出现 201 MB 字符串；产品代码拿不到别的形态。
 * - 桩记录**实际返回的字节数**；把尾部读取改回"从 0 整扫"，TAIL-1/TAIL-5 的 bytes 判据立刻红。
 * - 500k 行夹具的 id 定宽、行等长，所以"最后 500 个 id"是确定的期望值。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setStoragePort } from "../core/storage/port";

const APP_DIR = "C:/fake-appdata/";
const SESSION = "sess-500k";
const MID_SESSION = "sess-mid-delta";
const BIG_PATH = `${APP_DIR}sessions/${SESSION}.jsonl`;

/* ─────────────── 虚拟 201 MB / 500k 行日志 ─────────────── */

const BIG_TOTAL = 500_000;
const PAD_CHARS = 330;

function bigId(i: number): string {
  return `m${String(i).padStart(6, "0")}`;
}

/** 第 i 行（ASCII：字符数 == 字节数） */
function bigLine(i: number): string {
  return JSON.stringify({
    v: 1,
    id: bigId(i),
    sessionId: SESSION,
    role: "user",
    content: "x".repeat(PAD_CHARS),
    timestamp: 1_700_000_000 + i,
  });
}

const BIG_LINE_LEN = bigLine(0).length;
/** 每行在文件里占的字节数（行 + 换行；ASCII ⇒ 字符数 == 字节数） */
const BIG_RECORD_BYTES = BIG_LINE_LEN + 1;
const BIG_TOTAL_BYTES = BIG_RECORD_BYTES * BIG_TOTAL;

/* ─────────────── 小日志（真的放进内存） ─────────────── */

const smallFiles = new Map<string, string>();

/** 桩实际返回给产品代码的字节数（证明"只读尾部"） */
let bytesServed = 0;
/** `read_text_window` 调用次数（诊断） */
let windowCalls = 0;

function sliceText(
  content: string,
  offset: number,
  max: number,
): { text: string; nextOffset: number; eof: boolean; size: number } {
  const size = content.length;
  if (offset >= size) return { text: "", nextOffset: size, eof: true, size };
  let end = Math.min(size, offset + max);
  // 补到行尾（与 Rust `read_text_window_impl` 同一不变量）
  while (end < size && content[end] !== "\n") end++;
  if (end < size) end++;
  const text = content.slice(offset, end);
  bytesServed += text.length;
  return { text, nextOffset: end, eof: end >= size, size };
}

function bigWindow(
  offset: number,
  max: number,
): { text: string; nextOffset: number; eof: boolean; size: number } {
  if (offset >= BIG_TOTAL_BYTES) {
    return { text: "", nextOffset: BIG_TOTAL_BYTES, eof: true, size: BIG_TOTAL_BYTES };
  }
  let text = "";
  let pos = offset;
  while (pos < BIG_TOTAL_BYTES) {
    const index = Math.floor(pos / BIG_RECORD_BYTES);
    const within = pos - index * BIG_RECORD_BYTES;
    const piece = bigLine(index).slice(within) + "\n";
    text += piece;
    pos += piece.length;
    if (text.length >= max) break;
  }
  bytesServed += text.length;
  return { text, nextOffset: pos, eof: pos >= BIG_TOTAL_BYTES, size: BIG_TOTAL_BYTES };
}

function installFakeFs(): void {
  smallFiles.clear();
  bytesServed = 0;
  windowCalls = 0;
  (globalThis as any).window = globalThis.window ?? ({} as any);
  (window as any).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "get_app_data_dir") return APP_DIR;
        if (cmd === "storage_info") return null; // data-root 走 app-data-dir 兜底
        if (cmd === "read_text_window") {
          windowCalls++;
          const path = String(args?.path ?? "");
          const offset = Math.max(0, Math.floor(Number(args?.offset ?? 0)));
          const max = Math.min(
            Math.max(Number(args?.maxBytes ?? 8 * 1024 * 1024), 64 * 1024),
            8 * 1024 * 1024,
          );
          if (path === BIG_PATH) return bigWindow(offset, max);
          const content = smallFiles.get(path);
          if (content === undefined) throw new Error(`not found: ${path}`);
          return sliceText(content, offset, max);
        }
        return null;
      },
    },
  };
  (globalThis as any).__TAURI__ = (window as any).__TAURI__;
}

/** 一行小日志 */
function line(record: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, role: "user", timestamp: 1, ...record });
}

function seed(sessionId: string, lines: string[], trailingNewline = true): void {
  smallFiles.set(
    `${APP_DIR}sessions/${sessionId}.jsonl`,
    lines.join("\n") + (trailingNewline ? "\n" : ""),
  );
}

beforeEach(async () => {
  setStoragePort(null);
  installFakeFs();
  const jsonl = await import("../core/storage/session-jsonl");
  jsonl.__resetJsonlCache();
  const dataRoot = await import("../core/storage/data-root");
  dataRoot.__resetDataRootCache();
});

afterEach(async () => {
  const mod = await import("../core/storage/message");
  mod.clearSessionLogCache();
});

describe("TAIL —— 只读尾部的会话日志读取", () => {
  it("TAIL-1: 201MB / 500k 行 ⇒ 只读 ≤4MB、<1s，最后 500 条正确、总数/全量 id 明确为未知", async () => {
    expect(BIG_TOTAL_BYTES, "夹具必须是 200MB 量级").toBeGreaterThan(200 * 1024 * 1024);
    const { readSessionLogTail } = await import("../core/storage/session-jsonl");

    const started = performance.now();
    const tail = await readSessionLogTail(SESSION, { maxMessages: 500, collectIds: true });
    const elapsedMs = performance.now() - started;

    // eslint-disable-next-line no-console
    console.log(
      `[TAIL-1] size=${tail.size} bytesRead=${tail.bytesRead} elapsedMs=${elapsedMs.toFixed(1)} ` +
        `messages=${tail.messages.length} complete=${tail.complete}`,
    );

    expect(tail.readable).toBe(true);
    expect(tail.size).toBe(BIG_TOTAL_BYTES);
    expect(tail.messages).toHaveLength(500);
    expect(tail.messages.map((m) => m.id)).toEqual(
      Array.from({ length: 500 }, (_, k) => bigId(BIG_TOTAL - 500 + k)),
    );
    expect(tail.complete, "只读了尾部 ⇒ 不能声称覆盖整份日志").toBe(false);
    expect(tail.truncated, "更早的历史没有正文").toBe(true);
    expect(tail.totalCount, "不整扫就拿不到总数 —— 必须明确是未知，不许拿窗口条数冒充").toBeNull();
    expect(tail.liveIds, "全量 id 同样未知（FTS 对齐据此跳过）").toBeNull();
    expect(tail.tailStart).toBeGreaterThan(0);
    expect(tail.bytesRead, `实际读了 ${tail.bytesRead} 字节，必须 ≤4MB`).toBeLessThanOrEqual(
      4 * 1024 * 1024,
    );
    expect(elapsedMs, `实测 ${elapsedMs.toFixed(1)}ms，必须 <1s`).toBeLessThan(1000);
  });

  it("TAIL-2: 小日志（尾部覆盖整份）⇒ 后写者胜 / delta 折叠 / 墓碑删除仍然精确", async () => {
    seed("sess-small", [
      line({ id: "a", content: "a-v1" }),
      line({ id: "a", content: "a-v2-" }),
      JSON.stringify({ v: 1, kind: "delta", seq: 1, sessionId: "sess-small", messageId: "a", field: "content", text: "delta" }),
      line({ id: "b", content: "b" }),
      line({ id: "b", content: "", deleted: true }),
      line({ id: "c", content: "c" }),
    ]);
    const { readSessionLogTail } = await import("../core/storage/session-jsonl");
    const tail = await readSessionLogTail("sess-small", { maxMessages: 500, collectIds: true });

    expect(tail.readable).toBe(true);
    expect(tail.complete, "文件小于初始窗口 ⇒ 一次读完，是完整视图").toBe(true);
    expect(tail.truncated).toBe(false);
    expect(tail.totalCount).toBe(2);
    expect(tail.liveIds).toEqual(["a", "c"]);
    expect(tail.messages.map((m) => m.id)).toEqual(["a", "c"]);
    expect(tail.messages[0].content, "后写者胜 + delta 折叠").toBe("a-v2-delta");
    expect(tail.messages.some((m) => m.id === "b"), "墓碑必须生效").toBe(false);
  });

  it("TAIL-3: 残尾计数；残尾里粘着的合法记录从坏行里抢救回来", async () => {
    // ① 纯残尾：最后一行没有换行、也解析不出任何记录
    seed("sess-torn", [line({ id: "a", content: "a" }), line({ id: "b", content: "b" })], false);
    smallFiles.set(
      `${APP_DIR}sessions/sess-torn.jsonl`,
      smallFiles.get(`${APP_DIR}sessions/sess-torn.jsonl`)! + '\n{"id":"d","content":"半截',
    );
    let tail = await (await import("../core/storage/session-jsonl")).readSessionLogTail("sess-torn", {
      maxMessages: 500,
    });
    expect(tail.complete).toBe(true);
    expect(tail.tornTailLines, "最后一行没有换行 = 崩在写入中途").toBe(1);
    expect(tail.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(tail.totalCount).toBe(2);

    // ② 残尾里粘着一条合法记录（历史事故的形态）：必须救回来，不能被整行丢掉
    const goodC = line({ id: "c", content: "c" });
    seed("sess-glued", [
      line({ id: "a", content: "a" }),
      '{"id":"bad","content":"半截' + goodC,
    ], false);
    tail = await (await import("../core/storage/session-jsonl")).readSessionLogTail("sess-glued", {
      maxMessages: 500,
      collectIds: true,
    });
    expect(tail.salvagedLines, "从坏行里救回 1 条").toBe(1);
    expect(tail.messages.map((m) => m.id)).toEqual(["a", "c"]);
    expect(tail.totalCount).toBe(2);
  });

  it("TAIL-4: 基准快照在窗口外的 delta ⇒ 不折叠、不伪造；尾部墓碑照删", async () => {
    const filler: string[] = [];
    // 基准快照在文件的**最开头**，之后是 ~1.7MB 的填充消息 —— 它必然落在尾部窗口外
    filler.push(line({ id: "long", content: "base-" }));
    for (let i = 0; i < 8000; i++) {
      filler.push(line({ id: `f${i}`, content: `filler-${i}-` + "y".repeat(160) }));
    }
    filler.push(
      JSON.stringify({ v: 1, kind: "delta", seq: 2, sessionId: MID_SESSION, messageId: "long", field: "content", text: "tail-delta" }),
      JSON.stringify({ v: 1, kind: "delta", seq: 3, sessionId: MID_SESSION, messageId: "f7998", field: "content", text: "+folded" }),
      line({ id: "f7999", content: "", deleted: true }),
    );
    seed(MID_SESSION, filler);
    const content = smallFiles.get(`${APP_DIR}sessions/${MID_SESSION}.jsonl`)!;
    expect(content.length, "夹具必须大于 1MB 初始窗口").toBeGreaterThan(1024 * 1024);

    const { readSessionLogTail } = await import("../core/storage/session-jsonl");
    const tail = await readSessionLogTail(MID_SESSION, {
      maxMessages: 500,
      collectIds: true,
      // 固定 1MB 预算：即使墓碑让窗口少一条也不许扩窗（本用例要的是"窗口外"这个边界）
      maxTailBytes: 1024 * 1024,
    });

    expect(tail.complete).toBe(false);
    expect(tail.totalCount).toBeNull();
    expect(tail.liveIds).toBeNull();
    expect(tail.truncated).toBe(true);
    expect(tail.unresolvedDeltas, "long 的基准快照在窗口外 ⇒ 这条 delta 不计入").toBe(1);
    expect(tail.messages.some((m) => m.id === "long"), "绝不伪造一条只有 delta 的消息").toBe(false);
    expect(tail.messages.some((m) => m.id === "f7999"), "尾部墓碑必须删掉该 id").toBe(false);
    const folded = tail.messages.find((m) => m.id === "f7998");
    expect(folded?.content.endsWith("+folded"), "基准在窗口内的 delta 必须折叠").toBe(true);
    expect(tail.bytesRead).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("TAIL-5: hydrate 201MB 日志只读尾部并快速返回（不整扫）", async () => {
    const mod = await import("../core/storage/message");
    mod.clearSessionLogCache();
    bytesServed = 0;
    windowCalls = 0;

    const started = performance.now();
    const returned = await mod.hydrateSessionLog(SESSION);
    const elapsedMs = performance.now() - started;

    // eslint-disable-next-line no-console
    console.log(
      `[TAIL-5] hydrate elapsedMs=${elapsedMs.toFixed(1)} bytesServed=${bytesServed} ` +
        `windowCalls=${windowCalls} returned=${returned}`,
    );

    expect(returned, "没有索引端口 ⇒ 窗口条数这个下界（绝不整扫）").toBe(500);
    expect(mod.sessionLogReadState(SESSION)).toBe("hydrated");
    expect(mod.sessionLogCachePartial(SESSION), "只有尾部 ⇒ 必须显式 partial").toBe(true);
    expect(mod.logLiveMessageCount(SESSION)).toBe(500);
    expect(mod.logCacheStats().messagesRetained).toBeLessThanOrEqual(500);
    expect(bytesServed, `hydrate 实际读了 ${bytesServed} 字节，必须 ≤4MB`).toBeLessThanOrEqual(
      4 * 1024 * 1024,
    );
    expect(elapsedMs, `实测 ${elapsedMs.toFixed(1)}ms，必须 <1s`).toBeLessThan(1000);
  });
});
