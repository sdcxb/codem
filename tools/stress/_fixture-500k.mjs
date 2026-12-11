/**
 * 500k 单会话压测夹具（只写 .preview-shot，不碰产品源码，不碰用户真实库）。
 *
 * 做法：对用户库做一次 `VACUUM INTO` 快照（只读源库），在快照里删掉其它会话、
 * 只留一个项目，然后插入 500,000 条消息（每 10 条挂一个 tool_calls）。
 * 源库只以 readOnly 打开，绝不写。
 *
 * 用法：node tools/stress/_fixture-500k.mjs [--force]
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openReadOnlyDb } from "../maintenance/read-only-db.mjs";

export const ROOT = path.join(process.cwd(), ".preview-shot", "_soak-500k");
export const DATA_HOME = path.join(ROOT, "data");
export const DB_PATH = path.join(DATA_HOME, "codem-db-rust.bin");
export const SESSIONS_DIR = path.join(DATA_HOME, "sessions");
export const META_PATH = path.join(ROOT, "fixture-meta.json");
export const SESSION_ID = "soak-single-500k";
export const MESSAGE_COUNT = 500_000;
export const TOOL_EVERY = 10;

const SOURCE_DB = path.join(process.env.APPDATA, "com.codem.app", "codem-db-rust.bin");

function rm(p) {
  try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
}

function bodyFor(i) {
  // 240 字符左右（任务要求 200-1000）：确定性内容，便于逐条核对。
  const seed = `#${String(i).padStart(6, "0")} single-session-500k soak line `;
  const unit = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu ";
  let s = seed;
  while (s.length < 232) s += unit;
  return s.slice(0, 240);
}

function toolCallFor(i) {
  const args = JSON.stringify({ path: `src/soak/file-${i}.ts`, offset: i % 997, limit: 64 });
  const result = JSON.stringify({ ok: true, line: `result for message ${i}`, bytes: 120 + (i % 80) });
  return { tool: "read_file", args, result, metadata: JSON.stringify({ soak: true }) };
}

export async function ensureFixture({ force = false, log = console.log } = {}) {
  fs.mkdirSync(ROOT, { recursive: true });
  if (!force && fs.existsSync(META_PATH) && fs.existsSync(DB_PATH)) {
    const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));
    if (meta.messageCount === MESSAGE_COUNT && meta.sessionId === SESSION_ID) {
      log(`[fixture] 复用已有夹具：${meta.messageCount} 条 / ${(meta.dbBytes / 1048576).toFixed(1)} MB`);
      return meta;
    }
  }
  if (!fs.existsSync(SOURCE_DB)) throw new Error(`找不到用户库（只读来源）：${SOURCE_DB}`);
  fs.mkdirSync(DATA_HOME, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  for (const suffix of ["-wal", "-shm"]) rm(DB_PATH + suffix);
  rm(DB_PATH);

  const t0 = Date.now();
  // ① 只读源库 → VACUUM INTO 快照（一致性快照，源库不被修改）
  {
    const src = openReadOnlyDb(SOURCE_DB);
    try {
      src.exec(`VACUUM INTO '${DB_PATH.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }
  }
  const tSnapshot = Date.now();

  // ② 快照里只留一个项目、清掉其它会话；再压实一次（否则会背着 300+ MB 空闲页）
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("BEGIN");
  const project = db.prepare("SELECT id, name, path FROM projects ORDER BY last_accessed_at DESC LIMIT 1").get()
    ?? { id: "soak-project", name: "Soak Project", path: "C:/mimo-gui" };
  if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id)) {
    db.prepare("INSERT INTO projects (id,name,path,description,pinned,created_at,last_accessed_at) VALUES (?,?,?,?,0,?,?)")
      .run(project.id, project.name, project.path, "500k soak fixture", Date.now(), Date.now());
  }
  db.prepare("DELETE FROM sessions").run();
  for (const table of [
    "agent_messages", "delegation_tasks", "cost_records", "telemetry_events",
    "v2_sessions", "recovery_data", "needs_you_pending", "inbox",
  ]) {
    try { db.prepare(`DELETE FROM ${table}`).run(); } catch { /* 表可能不存在 */ }
  }
  try { db.prepare("DELETE FROM session_fts").run(); } catch { /* ignore */ }
  db.exec("COMMIT");
  db.exec("VACUUM");
  const tClean = Date.now();

  // ③ 插入一个 500k 消息会话（单事务、批量 prepared statement）
  const base = Date.now() - MESSAGE_COUNT * 1000 - 86_400_000;
  db.exec("BEGIN");
  db.prepare(
    "INSERT INTO sessions (id,project_id,title,model,created_at,last_message_at,message_count,pinned,is_internal) VALUES (?,?,?,?,?,?,?,0,0)",
  ).run(SESSION_ID, project.id, "SOAK · single session 500,000 messages", "soak-model", base - 1000, base + (MESSAGE_COUNT - 1) * 1000, MESSAGE_COUNT);

  const insertMsg = db.prepare(
    "INSERT INTO messages (id,session_id,role,content,timestamp,model,status,metadata,hidden,trimmed) VALUES (?,?,?,?,?,?,?,?,0,0)",
  );
  const insertTool = db.prepare(
    "INSERT INTO tool_calls (id,message_id,tool,args,result,status,metadata) VALUES (?,?,?,?,?,?,?)",
  );
  const contentCache = [];
  for (let i = 0; i < MESSAGE_COUNT; i++) contentCache.push(bodyFor(i));
  for (let i = 0; i < MESSAGE_COUNT; i++) {
    const isTool = i % TOOL_EVERY === 0;
    const id = `soak-m-${String(i).padStart(7, "0")}`;
    const role = isTool ? "assistant" : (i % 2 === 0 ? "user" : "assistant");
    insertMsg.run(
      id,
      SESSION_ID,
      role,
      contentCache[i],
      base + i * 1000,
      "soak-model",
      "done",
      isTool ? JSON.stringify({ soak: true, toolCallsEvery: TOOL_EVERY }) : null,
    );
    if (isTool) {
      const tc = toolCallFor(i);
      insertTool.run(`soak-tc-${String(i).padStart(7, "0")}`, id, tc.tool, tc.args, tc.result, "done", tc.metadata);
    }
  }
  db.exec("COMMIT");
  const tInsert = Date.now();

  // ④ 让应用直接恢复到这个会话，并跳过 onboarding；同时清掉"24h 内已维护"标记
  const setSetting = db.prepare("INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,?)");
  setSetting.run("codem-last-session", JSON.stringify(SESSION_ID), Date.now());
  setSetting.run("codem-last-project", JSON.stringify(project.id), Date.now());
  setSetting.run("onboarding-completed", "true", Date.now());
  db.prepare("DELETE FROM settings WHERE key = 'codem-maintenance-last-auto-run'").run();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();

  const meta = {
    createdAt: new Date().toISOString(),
    sourceDb: SOURCE_DB,
    sessionId: SESSION_ID,
    projectId: project.id,
    messageCount: MESSAGE_COUNT,
    toolCallCount: Math.ceil(MESSAGE_COUNT / TOOL_EVERY),
    contentType: "240-char deterministic text",
    timingsMs: { snapshot: tSnapshot - t0, cleanVacuum: tClean - tSnapshot, insert: tInsert - tClean, total: Date.now() - t0 },
    dbBytes: fs.statSync(DB_PATH).size,
    dbPath: DB_PATH,
    dataHome: DATA_HOME,
  };
  fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2));
  log(`[fixture] ${MESSAGE_COUNT} 条插入完成：${(meta.dbBytes / 1048576).toFixed(1)} MB，耗时 ${meta.timingsMs.total} ms（快照 ${meta.timingsMs.snapshot} / 清理+VACUUM ${meta.timingsMs.cleanVacuum} / 插入 ${meta.timingsMs.insert}）`);
  return meta;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}`) {
  const force = process.argv.includes("--force");
  ensureFixture({ force }).catch((e) => { console.error(e); process.exit(1); });
}
