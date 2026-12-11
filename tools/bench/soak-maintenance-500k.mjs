/**
 * 500k / 201 MB 单会话 soak 的**物理下界**基准（不进应用、不经过 IPC）。
 *
 * 目的：把维护链上的三段成本分开量出来，判断"修完之后还剩多少是物理成本"：
 *   1. 日志扫描（产品 `scanSessionLogLiveIds` 的同一套行首快路径）；
 *   2. 耐久标记自举（`messages.mark_log_durable` 的同等 SQL：每 500 条一个事务）；
 *   3. 索引裁剪（`messages.trim_candidates` + `messages.trim` 的同等 SQL）。
 *
 * 明确边界：**这是 Node + 本机磁盘的下界**，不是 Tauri IPC 的端到端时延。
 * 引擎侧每条命令还有一次 IPC / 序列化成本；真机数字以应用内
 * `performance.getEntriesByType('measure')` 的 `maint:*` 为准。
 *
 * 用法：node tools/bench/soak-maintenance-500k.mjs
 * 夹具：.preview-shot/_soak-500k（只读日志；数据库复制到临时目录再写）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOT = process.cwd();
const LOG = path.join(ROOT, ".preview-shot/_soak-500k/data/sessions/soak-single-500k.jsonl");
const DB = path.join(ROOT, ".preview-shot/_soak-500k/data/content/index.db");
const SESSION = "soak-single-500k";
const KEEP = 500;
const WINDOW = 8 * 1024 * 1024;

if (!fs.existsSync(LOG) || !fs.existsSync(DB)) {
  console.error("fixture missing: .preview-shot/_soak-500k");
  process.exit(2);
}

const t = (label, fn) => {
  const t0 = performance.now();
  const out = fn();
  const ms = performance.now() - t0;
  console.log(`${label}: ${ms.toFixed(0)} ms`);
  return { out, ms };
};

/** 产品快路径的等价物：行首 512 字符里取 id / delta / deleted */
function fastHeader(line) {
  const prefix = line.length > 512 ? line.slice(0, 512) : line;
  const id = /^\s*\{\s*(?:"v"\s*:\s*\d+\s*,\s*)?"id"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(prefix);
  if (id) return { id: id[1], delta: false };
  if (/^\s*\{\s*(?:"v"\s*:\s*\d+\s*,\s*)?"kind"\s*:\s*"delta"/.test(prefix)) return { id: null, delta: true };
  return null;
}

const scan = t("1) log scan (unique live ids)", () => {
  const ids = new Set();
  const deleted = new Set();
  const fd = fs.openSync(LOG, "r");
  const buf = Buffer.allocUnsafe(WINDOW);
  let carry = "";
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, WINDOW, null);
      if (n <= 0) break;
      const text = carry + buf.toString("utf8", 0, n);
      const parts = text.split("\n");
      carry = parts.pop() ?? "";
      for (const line of parts) {
        if (!line) continue;
        const h = fastHeader(line);
        if (h && !h.delta && h.id) {
          if (line.endsWith('"deleted":true}') || line.endsWith('"deleted":1}')) {
            ids.delete(h.id);
            deleted.add(h.id);
          } else {
            ids.add(h.id);
            deleted.delete(h.id);
          }
        }
      }
    }
    if (carry) {
      const h = fastHeader(carry);
      if (h && !h.delta && h.id) ids.add(h.id);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { ids, deleted };
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "soak-bench-"));
const dbCopy = path.join(tmp, "index.db");
const copy = t("2) copy content DB (232 MB)", () => {
  fs.copyFileSync(DB, dbCopy);
  return fs.statSync(dbCopy).size;
});
const db = new DatabaseSync(dbCopy);
db.exec("PRAGMA journal_mode=WAL");
db.exec("PRAGMA synchronous=NORMAL");
db.exec(`CREATE TABLE IF NOT EXISTS message_log_durable (
  message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, marked_at INTEGER NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_message_log_durable_session ON message_log_durable(session_id)");

const ids = [...scan.out.ids];
const mark = t(`3) durable bootstrap (${ids.length} ids, 500/tx)`, () => {
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO message_log_durable (message_id, session_id, marked_at) " +
      "SELECT id, ?, ? FROM messages WHERE session_id = ? AND id IN (" +
      Array.from({ length: 500 }, () => "?").join(",") + ")",
  );
  let marked = 0;
  db.exec("BEGIN");
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    marked += stmt.run(SESSION, Date.now(), SESSION, ...chunk).changes;
    // 引擎是"每次 mark 一个 write_tx"：这里每 500 条 commit 一次，等价
    db.exec("COMMIT");
    if (i + 500 < ids.length) db.exec("BEGIN");
  }
  return marked;
});

const trim = t("4) trim candidates + trim (keep=500, 500/tx)", () => {
  const cutoff = db
    .prepare(
      "SELECT timestamp, id FROM messages WHERE session_id = ?1 AND hidden = 0 " +
        "ORDER BY timestamp DESC, id DESC LIMIT 1 OFFSET ?2",
    )
    .get(SESSION, KEEP - 1);
  const total = db
    .prepare(
      "SELECT COUNT(*) c FROM messages WHERE session_id = ?1 AND hidden = 0 AND COALESCE(trimmed,0) <> 1 " +
        "AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id) " +
        "AND (timestamp, id) < (?, ?)",
    )
    .get(SESSION, cutoff.timestamp, cutoff.id).c;
  const page = db.prepare(
    "SELECT id, timestamp FROM messages WHERE session_id = ?1 AND hidden = 0 " +
      "AND COALESCE(trimmed,0) <> 1 AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id) " +
      "AND (timestamp, id) < (?, ?) ORDER BY timestamp ASC, id ASC LIMIT 501",
  );
  const trimStmt = db.prepare(
    "UPDATE messages SET hidden = 1, trimmed = 1 WHERE session_id = ?1 AND hidden = 0 AND id IN (" +
      Array.from({ length: 500 }, () => "?").join(",") +
      ") AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id)",
  );
  let deleted = 0;
  let pages = 0;
  let cursor = null;
  for (;;) {
    const rows = cursor
      ? page.all(SESSION, cursor.timestamp, cursor.id)
      : page.all(SESSION, cutoff.timestamp, cutoff.id);
    if (rows.length === 0) break;
    const batch = rows.slice(0, 500);
    pages += 1;
    const last = batch[batch.length - 1];
    cursor = { timestamp: last.timestamp, id: last.id };
    db.exec("BEGIN");
    deleted += trimStmt.run(SESSION, ...batch.map((r) => r.id)).changes;
    db.exec("COMMIT");
    if (rows.length <= 500) break;
  }
  return { total, deleted, pages };
});

const counts = db.prepare("SELECT COUNT(*) c FROM messages WHERE session_id = ?").get(SESSION);
console.log(
  JSON.stringify(
    {
      fixture: { bytes: fs.statSync(LOG).size, indexMessages: counts.c, logLiveIds: scan.out.ids.size, logTombstones: scan.out.deleted.size },
      timingsMs: { scan: Math.round(scan.ms), copyDb: Math.round(copy.ms), durableBootstrap: Math.round(mark.ms), trim: Math.round(trim.ms) },
      durableMarked: mark.out,
      trimTotal: trim.out.total,
      trimDeleted: trim.out.deleted,
      trimPages: trim.out.pages,
      note: "Node + local disk lower bound; excludes Tauri IPC/serialization.",
    },
    null,
    2,
  ),
);
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
