/**
 * 把 500k 会话的**权威 JSONL** 从内容索引里生成出来（夹具补齐，不是绕过产品维护）。
 *
 * 为什么需要：真实的大会话本来就有 `sessions/<id>.jsonl`；本夹具先只写索引，
 * 让首次启动维护去回填，实测回填吞吐只有 ~313 条/秒（500k 需 ~26 分钟），
 * 一次维护跑不完。为了让“维护在超大会话上分批处理”这件事能在时间盒内可重复地
 * 验证，这里按产品写侧的**逐字段形状**（取自真机回填出来的行）生成同一份日志；
 * 维护随后走“日志已覆盖 → 只裁剪索引”的路径。
 *
 * 用法：node tools/stress/_make-500k-jsonl.mjs [--force]
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_HOME, SESSIONS_DIR, SESSION_ID } from "./_fixture-500k.mjs";

const CONTENT_DB = path.join(DATA_HOME, "content", "index.db");
const LOG_PATH = path.join(SESSIONS_DIR, `${SESSION_ID}.jsonl`);
const force = process.argv.includes("--force");

if (!fs.existsSync(CONTENT_DB)) {
  console.error(`没有内容索引（先启动一次应用让它建出来）：${CONTENT_DB}`);
  process.exit(1);
}
if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > 1024 * 1024 * 100 && !force) {
  console.log(`[jsonl] 已存在 ${(fs.statSync(LOG_PATH).size / 1048576).toFixed(1)} MB，跳过（--force 重写）`);
  process.exit(0);
}

const t0 = Date.now();
const db = new DatabaseSync(CONTENT_DB, { readOnly: true });
const tcByMsg = new Map();
for (const r of db.prepare("SELECT message_id,id,tool,args,result,status,metadata FROM tool_calls").all()) {
  const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return s; } };
  const list = tcByMsg.get(r.message_id) ?? [];
  list.push({
    id: r.id,
    tool: r.tool,
    args: parse(r.args),
    ...(r.result != null ? { result: r.result } : {}),
    ...(r.status != null ? { status: r.status } : {}),
    ...(r.metadata != null ? { metadata: parse(r.metadata) } : {}),
  });
  tcByMsg.set(r.message_id, list);
}

let out;
try { fs.unlinkSync(LOG_PATH); } catch { /* ignore */ }
out = fs.openSync(LOG_PATH, "w");
const stmt = db.prepare("SELECT id,role,content,timestamp,model,status,metadata FROM messages WHERE session_id = ? ORDER BY timestamp ASC, id ASC");
let n = 0;
let buf = [];
const flush = () => {
  if (buf.length === 0) return;
  fs.writeSync(out, buf.join(""));
  buf = [];
};
for (const m of stmt.iterate(SESSION_ID)) {
  let metadata = null;
  if (m.metadata != null) { try { metadata = JSON.parse(m.metadata); } catch { metadata = null; } }
  const record = {
    v: 1,
    id: m.id,
    sessionId: SESSION_ID,
    role: m.role,
    content: m.content,
    timestamp: m.timestamp,
    ...(m.model ? { model: m.model } : {}),
    ...(m.status ? { status: m.status } : {}),
    ...(tcByMsg.has(m.id) ? { toolCalls: tcByMsg.get(m.id) } : {}),
    ...(metadata ? { metadata } : {}),
  };
  buf.push(JSON.stringify(record) + "\n");
  n += 1;
  if (buf.length >= 4000) {
    flush();
    if (n % 100000 === 0) console.log(`[jsonl] ${n} 行…`);
  }
}
flush();
fs.fsyncSync(out);
fs.closeSync(out);
db.close();
const bytes = fs.statSync(LOG_PATH).size;
console.log(`[jsonl] 生成完成：${n} 行 / ${(bytes / 1048576).toFixed(1)} MB，耗时 ${Date.now() - t0} ms`);
