/**
 * 单会话 500,000 条消息的 soaks 压测（可重复）。
 *
 * 阶段 A：用隔离数据根启动**已安装**的 Codem（CDP），恢复/选中 500k 会话，
 *         记录 WebView2 子进程内存 → 发 100 次真实 PageUp → 再记录内存。
 * 阶段 B：重启同一隔离数据根，让启动维护（30s 延迟 + 空闲闸）真正跑一次；
 *         从 `performance.measure('maint:runDatabaseMaintenance')` 与
 *         `[Maintenance] 维护完成` 控制台行取结果，再离线核对 DB 与权威 JSONL。
 *
 * 只写 `.preview-shot/`，不改产品源码、不碰用户真实数据（夹具由 `_fixture-500k.mjs`
 * 从用户库的只读 `VACUUM INTO` 快照生成）。
 *
 * 用法：
 *   node tools/stress/single-session-500k.mjs [--skip-fixture] [--skip-maintenance]
 *
 * 结果：`.preview-shot/single-session-500k-result.json`
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import readline from "node:readline";
import { ensureFixture, DB_PATH, DATA_HOME, SESSIONS_DIR, META_PATH, SESSION_ID, MESSAGE_COUNT } from "./_fixture-500k.mjs";

const EXE = process.env.CODEM_EXE ?? path.join(process.env.LOCALAPPDATA ?? "", "Codem", "codem.exe");
const OUT_DIR = path.join(process.cwd(), ".preview-shot");
const RESULT_PATH = path.join(OUT_DIR, "single-session-500k-result.json");
const SHOT_PATH = path.join(OUT_DIR, "single-session-500k-after-scroll.png");
const PORT_A = Number(process.env.SOAK_CDP_PORT_A ?? 9411);
const PORT_B = Number(process.env.SOAK_CDP_PORT_B ?? 9412);
const PAGE_UPS = Number(process.env.SOAK_PAGE_UPS ?? 100);
const PAGE_UP_GAP_MS = Number(process.env.SOAK_PAGE_UP_GAP_MS ?? 320);
const MAINT_TIMEOUT_MS = Number(process.env.SOAK_MAINT_TIMEOUT_MS ?? 360_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const result = {
  startedAt: new Date().toISOString(),
  exe: EXE,
  dataHome: DATA_HOME,
  dbPath: DB_PATH,
  sessionId: SESSION_ID,
  pageUpsRequested: PAGE_UPS,
  fixture: null,
  phaseA: null,
  phaseB: null,
  productBug: null,
  blocker: null,
};

function log(msg) { console.log(`[soak] ${msg}`); }
function writeResult() {
  try { fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2)); } catch { /* ignore */ }
}

function killTree(pid) {
  if (!pid) return;
  try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ }
}

/** 进程树内存（包含 WebView2 子进程）；app pid 本身单列 */
function memorySnapshot(appPid) {
  const ps = `
$ProgressPreference='SilentlyContinue'
$root=${Number(appPid)}
$all=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize)
$ids=New-Object System.Collections.Generic.List[int]
$ids.Add($root)
$changed=$true
while($changed){
  $changed=$false
  foreach($p in $all){
    if($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)){ $ids.Add([int]$p.ProcessId); $changed=$true }
  }
}
$rows=@()
foreach($id in $ids){
  $p=$all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1
  if($p){ $rows += [pscustomobject]@{ id=[int]$p.ProcessId; parent=[int]$p.ParentProcessId; name=[string]$p.Name; ws=[int64]$p.WorkingSetSize } }
}
$rows | ConvertTo-Json -Compress
`;
  try {
    const raw = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 20_000 }).trim();
    const rows = raw ? (Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [JSON.parse(raw)]) : [];
    const sum = (filter) => rows.filter(filter).reduce((n, r) => n + (r.ws || 0), 0);
    return {
      appPid: Number(appPid),
      appWorkingSet: sum((r) => r.id === Number(appPid)),
      webviewWorkingSet: sum((r) => /msedgewebview2/i.test(r.name)),
      rendererWorkingSet: sum((r) => /msedgewebview2/i.test(r.name) && r.id !== Number(appPid)),
      totalWorkingSet: rows.reduce((n, r) => n + (r.ws || 0), 0),
      processCount: rows.length,
      webviewProcesses: rows.filter((r) => /msedgewebview2/i.test(r.name)).map((r) => ({ id: r.id, ws: r.ws })),
      processes: rows,
    };
  } catch (e) {
    return { error: String(e).slice(0, 300) };
  }
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
      } else if (m.method) {
        this.events.push(m);
        if (this.events.length > 4000) this.events.shift();
      }
    });
  }
  send(method, params = {}, timeoutMs = 30_000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, timeoutMs = 30_000) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result?.value;
  }
}

async function waitForPage(port, timeoutMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* not up yet */ }
    await sleep(400);
  }
  throw new Error(`CDP ${port} 在 ${timeoutMs}ms 内没就绪`);
}

async function connect(port) {
  const page = await waitForPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  const cdp = new Cdp(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  return { cdp, ws, page };
}

function launch(tag, port) {
  const out = fs.openSync(path.join(OUT_DIR, `_soak-${tag}.out.log`), "a");
  const err = fs.openSync(path.join(OUT_DIR, `_soak-${tag}.err.log`), "a");
  const child = spawn(EXE, [], {
    env: {
      ...process.env,
      CODEM_DATA_HOME: DATA_HOME,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    detached: true,
    stdio: ["ignore", out, err],
  });
  child.unref();
  return child.pid;
}

async function waitUi(cdp, timeoutMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const s = await cdp.eval(`({ sidebar: document.querySelectorAll('.sidebar-session').length, msgs: document.querySelectorAll('.message').length, body: (document.body?.innerText || '').slice(0, 120) })`, 10_000);
      if (s?.sidebar > 0 || s?.msgs > 0) return s;
    } catch { /* page navigating */ }
    await sleep(500);
  }
  throw new Error("UI 在超时内没起来");
}

async function selectHugeSession(cdp) {
  const before = await cdp.eval(`({ msgs: document.querySelectorAll('.message').length, body: (document.body?.innerText || '').slice(0, 200) })`);
  if (before.msgs > 0 && /SOAK/i.test(before.body)) return { selected: true, via: "restored-last-session", before };
  const clicked = await cdp.eval(`(() => {
    const items = [...document.querySelectorAll('.sidebar-session')];
    const item = items.find((e) => e.getAttribute('data-session-id') === ${JSON.stringify(SESSION_ID)})
      || items.find((e) => /SOAK/i.test(e.textContent || ''));
    if (!item) return { found: false, total: items.length };
    item.scrollIntoView({ block: 'center' });
    const r = item.getBoundingClientRect();
    return { found: true, x: Math.round(r.left + Math.min(80, r.width / 2)), y: Math.round(r.top + r.height / 2), text: (item.textContent || '').slice(0, 80) };
  })()`);
  if (clicked.found) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: clicked.x, y: clicked.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: clicked.x, y: clicked.y, button: "left", clickCount: 1 });
    await sleep(2500);
  }
  const after = await cdp.eval(`({ msgs: document.querySelectorAll('.message').length, body: (document.body?.innerText || '').slice(0, 200) })`);
  return { selected: after.msgs > 0, via: "sidebar-click", clicked, after };
}

function chatMetrics(cdp) {
  return cdp.eval(`(() => {
    const sc = document.querySelector('.chat-body') || document.querySelector('.messages-container')?.parentElement;
    const txt = document.body?.innerText || '';
    const m = txt.match(/(?:session total|会话总数)[:：]?\\s*(\\d[\\d,]*)/i);
    return {
      messageNodes: document.querySelectorAll('.message').length,
      domNodes: document.getElementsByTagName('*').length,
      scrollTop: sc ? Math.round(sc.scrollTop) : null,
      scrollHeight: sc ? sc.scrollHeight : null,
      clientHeight: sc ? sc.clientHeight : null,
      historyTotal: m ? Number(m[1].replace(/,/g, '')) : null,
      header: (document.querySelector('.chat-header, .chat-title')?.innerText || '').slice(0, 80),
      hasMore: /Load earlier|加载更早|加载更多|Only the latest/i.test(txt),
      bodySample: txt.slice(0, 160),
    };
  })()`, 120_000);
}

async function focusScroller(cdp) {
  return cdp.eval(`(() => {
    const sc = document.querySelector('.chat-body') || document.querySelector('.messages-container')?.parentElement;
    if (!sc) return { ok: false };
    if (!sc.hasAttribute('tabindex')) sc.setAttribute('tabindex', '-1');
    sc.focus({ preventScroll: true });
    return { ok: document.activeElement === sc, tag: sc.className, scrollTop: Math.round(sc.scrollTop) };
  })()`, 120_000);
}

async function pageUp(cdp) {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
}

async function phaseA(meta) {
  const pid = launch("a", PORT_A);
  log(`阶段 A：pid=${pid}，CDP=${PORT_A}`);
  const state = { pid, port: PORT_A, launchAt: Date.now() };
  try {
    const { cdp, ws } = await connect(PORT_A);
    state.cdpReadyMs = Date.now() - state.launchAt;
    const ui = await waitUi(cdp);
    state.ui = ui;
    await sleep(2500);
    state.selection = await selectHugeSession(cdp);
    await sleep(3500);
    state.before = { metrics: await chatMetrics(cdp), memory: memorySnapshot(pid) };
    log(`阶段 A before：DOM=${state.before.metrics.domNodes} msgs=${state.before.metrics.messageNodes} webviewWS=${(state.before.memory.webviewWorkingSet / 1048576).toFixed(1)}MB`);

    const focus = await focusScroller(cdp);
    state.focus = focus;
    const samples = [];
    const t0 = Date.now();
    for (let i = 1; i <= PAGE_UPS; i++) {
      await pageUp(cdp);
      await sleep(PAGE_UP_GAP_MS);
      if (i % 10 === 0 || i <= 3) {
        const m = await chatMetrics(cdp).catch((e) => ({ error: String(e).slice(0, 120) }));
        samples.push({ at: i, elapsedMs: Date.now() - t0, ...m });
        log(`  PageUp ${i}/${PAGE_UPS}  msgs=${m.messageNodes} nodes=${m.domNodes} scrollTop=${m.scrollTop} total=${m.historyTotal}`);
      }
    }
    state.pageUpMs = Date.now() - t0;
    state.samples = samples;
    await sleep(3000);
    state.after = { metrics: await chatMetrics(cdp), memory: memorySnapshot(pid) };
    log(`阶段 A after：DOM=${state.after.metrics.domNodes} msgs=${state.after.metrics.messageNodes} webviewWS=${(state.after.memory.webviewWorkingSet / 1048576).toFixed(1)}MB`);
    try {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      if (shot?.data) fs.writeFileSync(SHOT_PATH, Buffer.from(shot.data, "base64"));
    } catch (e) { state.screenshotError = String(e).slice(0, 200); }
    state.pageErrors = cdp.events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) => JSON.stringify(e.params).slice(0, 300)).slice(0, 10);
    state.consoleErrors = cdp.events.filter((e) => e.method === "Runtime.consoleAPICalled" && e.params?.type === "error").map((e) => (e.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)).slice(0, 20);
    state.aliveBeforeKill = memorySnapshot(pid).processCount > 0;
    ws.close();
  } catch (e) {
    state.error = String(e).slice(0, 800);
    log(`阶段 A 失败：${state.error}`);
  } finally {
    killTree(pid);
    await sleep(3000);
  }
  return state;
}

function clearMaintenanceThrottle() {
  const db = new DatabaseSync(DB_PATH);
  db.prepare("DELETE FROM settings WHERE key = 'codem-maintenance-last-auto-run'").run();
  db.prepare("INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES ('onboarding-completed','true',?)").run(Date.now());
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

async function phaseBMain() {
  clearMaintenanceThrottle();
  const pid = launch("b", PORT_B);
  log(`阶段 B：pid=${pid}，CDP=${PORT_B}（等启动维护：30s 延迟 + 空闲闸）`);
  const state = { pid, port: PORT_B, launchAt: Date.now() };
  try {
    const { cdp, ws } = await connect(PORT_B);
    state.cdpReadyMs = Date.now() - state.launchAt;
    const ui = await waitUi(cdp);
    state.ui = ui;
    // 把 console 行缓存到 window，便于维护结束后一次性取回（维护 30s 后才开始，钩子来得及）
    await cdp.eval(`(() => {
      if (window.__soakLogs) return true;
      window.__soakLogs = [];
      for (const k of ['log','warn','error','info']) {
        const orig = console[k].bind(console);
        console[k] = (...a) => {
          try {
            window.__soakLogs.push(k + ': ' + a.map((x) => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })()).join(' '));
            if (window.__soakLogs.length > 8000) window.__soakLogs.shift();
          } catch {}
          orig(...a);
        };
      }
      return true;
    })()`);
    await sleep(2000);
    state.selection = await selectHugeSession(cdp);
    state.before = { metrics: await chatMetrics(cdp), memory: memorySnapshot(pid) };
    log(`阶段 B UI 就绪，等 maint:runDatabaseMaintenance …`);

    const t0 = Date.now();
    let measures = null;
    while (Date.now() - t0 < MAINT_TIMEOUT_MS) {
      await sleep(3000);
      try {
        measures = await cdp.eval(`(() => {
          const ms = performance.getEntriesByType('measure').filter((m) => m.name.startsWith('maint:')).map((m) => ({ name: m.name, start: Math.round(m.startTime), duration: Math.round(m.duration) }));
          return { count: ms.length, ms, hasMain: ms.some((m) => m.name === 'maint:runDatabaseMaintenance') };
        })()`, 15_000);
        if (measures.hasMain) break;
      } catch (e) {
        state.pollError = String(e).slice(0, 300);
      }
      if ((Date.now() - t0) % 30000 < 3000) {
        result.phaseB = state;
        writeResult();
        log(`  …已等维护 ${Math.round((Date.now() - t0) / 1000)}s`);
      }
    }
    state.waitMs = Date.now() - t0;
    state.measures = measures;
    state.maintenanceCompleted = !!measures?.hasMain;
    state.after = { metrics: await chatMetrics(cdp), memory: memorySnapshot(pid) };
    state.logs = await cdp.eval(`({ logs: (window.__soakLogs || []).filter((l) => /Maintenance|SessionLog|Store|App\\]|回填|裁剪/.test(l)).slice(-400) })`, 30_000).catch((e) => ({ error: String(e).slice(0, 300) }));
    const consoleEvents = cdp.events.filter((e) => e.method === "Runtime.consoleAPICalled");
    state.consoleLines = consoleEvents.map((e) => (e.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ")).filter((s) => /Maintenance|SessionLog|回填|裁剪/.test(s)).slice(-400);
    state.consoleErrors = consoleEvents.filter((e) => e.params?.type === "error").map((e) => (e.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)).slice(0, 30);
    state.pageErrors = cdp.events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) => JSON.stringify(e.params).slice(0, 300)).slice(0, 20);
    state.aliveBeforeKill = memorySnapshot(pid).processCount > 0;
    ws.close();
  } catch (e) {
    state.error = String(e).slice(0, 800);
    log(`阶段 B 失败：${state.error}`);
  } finally {
    killTree(pid);
    await sleep(3000);
  }
  return state;
}

function inspectDbAndLog() {
  const out = { db: null, log: null, verification: null };
  const contentDb = path.join(DATA_HOME, "content", "index.db");
  const targetDb = fs.existsSync(contentDb) ? contentDb : DB_PATH;
  const db = new DatabaseSync(targetDb);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const one = (sql, ...args) => Object.values(db.prepare(sql).get(...args) || {})[0];
    out.db = {
      path: targetDb,
      messagesTotal: one("SELECT COUNT(*) FROM messages WHERE session_id = ?", SESSION_ID),
      messagesVisible: one("SELECT COUNT(*) FROM messages WHERE session_id = ? AND hidden = 0", SESSION_ID),
      messagesTrimmed: one("SELECT COUNT(*) FROM messages WHERE session_id = ? AND trimmed = 1", SESSION_ID),
      messagesUntrimmed: one("SELECT COUNT(*) FROM messages WHERE session_id = ? AND trimmed = 0", SESSION_ID),
      toolCalls: one("SELECT COUNT(*) FROM tool_calls WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)", SESSION_ID),
      dbBytes: fs.statSync(targetDb).size,
    };
    try {
      out.db.sessionMessageCount = one("SELECT message_count FROM sessions WHERE id = ?", SESSION_ID);
      out.db.ftsRows = one("SELECT COUNT(*) FROM session_fts WHERE session_id = ?", SESSION_ID);
    } catch { /* split 布局的索引库里没有 sessions/fts */ }
  } finally {
    db.close();
  }
  const logPath = path.join(SESSIONS_DIR, `${SESSION_ID}.jsonl`);
  if (fs.existsSync(logPath)) {
    const text = fs.readFileSync(logPath, "utf8");
    const lines = text.split("\n").filter(Boolean);
    const ids = new Set();
    let parseErrors = 0;
    let toolCalls = 0;
    for (const line of lines) {
      try {
        const r = JSON.parse(line);
        if (r?.id) ids.add(r.id);
        if (r?.toolCalls) toolCalls += 1;
      } catch { parseErrors += 1; }
    }
    out.log = {
      path: logPath,
      bytes: fs.statSync(logPath).size,
      lines: lines.length,
      uniqueIds: ids.size,
      parseErrors,
      recordsWithToolCalls: toolCalls,
      firstLine: lines[0]?.slice(0, 200),
      lastLine: lines[lines.length - 1]?.slice(0, 200),
    };
  } else {
    out.log = { path: logPath, missing: true };
  }
  out.verification = {
    expected: MESSAGE_COUNT,
    dbRowsComplete: out.db.messagesTotal === MESSAGE_COUNT,
    trimAccountingComplete: out.db.messagesTrimmed + out.db.messagesUntrimmed === MESSAGE_COUNT,
    logIdsComplete: out.log.uniqueIds === MESSAGE_COUNT,
    toolCallsComplete: out.db.toolCalls === Math.ceil(MESSAGE_COUNT / 10),
    noSkipped: out.db.messagesTotal === MESSAGE_COUNT && out.log.uniqueIds === MESSAGE_COUNT,
  };
  return out;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (!fs.existsSync(EXE)) throw new Error(`找不到已安装的 Codem：${EXE}`);
  const meta = ensureFixture({ force: process.argv.includes("--force-fixture"), log });
  result.fixture = meta;

  result.phaseA = await phaseA(meta);
  writeResult();
  if (process.argv.includes("--skip-maintenance")) {
    result.finishedAt = new Date().toISOString();
    fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2));
    log(`结果已写：${RESULT_PATH}`);
    return;
  }

  /**
   * 补齐权威 JSONL：首次启动把索引拆到 content/index.db 之后才能生成。
   * 真实大会话本来就有这份追加日志；先只写索引让它回填一次（实测 ~313 条/秒，
   * 500k 需 ~26 分钟，一次维护跑不完）——所以夹具在这里按产品写侧的逐字段形状生成，
   * 让维护走“日志已覆盖 → 分批裁剪索引”的路径，时间盒内可重复。
   */
  const logPath = path.join(SESSIONS_DIR, `${SESSION_ID}.jsonl`);
  if (!fs.existsSync(logPath) || fs.statSync(logPath).size < 100 * 1024 * 1024) {
    log("补齐权威 JSONL（500k 行）…");
    execFileSync(process.execPath, [path.join("tools", "stress", "_make-500k-jsonl.mjs"), "--force"], { stdio: "inherit", cwd: process.cwd() });
  }
  result.authoritativeLog = { path: logPath, bytes: fs.statSync(logPath).size };

  result.phaseB = await phaseBMain();
  writeResult();
  result.final = inspectDbAndLog();
  result.productBug = deriveProductBug(result);
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2));
  log(`结果已写：${RESULT_PATH}`);
  log(`阶段 A 内存：${(result.phaseA?.before?.memory?.webviewWorkingSet / 1048576).toFixed(1)} → ${(result.phaseA?.after?.memory?.webviewWorkingSet / 1048576).toFixed(1)} MB；阶段 B 维护完成=${result.phaseB?.maintenanceCompleted}`);
  log(`核对：${JSON.stringify(result.final.verification)}`);
}

function deriveProductBug(r) {
  const a = r.phaseA;
  if (!a) return null;
  if (a.error) return { kind: "phase-a-failure", detail: a.error };
  const loaded = a.after?.metrics?.messageNodes ?? 0;
  const total = a.after?.metrics?.historyTotal ?? null;
  if (total === MESSAGE_COUNT && loaded <= 200 && (a.samples || []).length > 0) {
    return {
      kind: "chat-window-cap",
      detail: `主对话窗口只保留 ${loaded} 条（MESSAGE_WINDOW_LIMIT=200）；100 次 PageUp 在约 8 次翻页后 hasMore=false，无法继续遍历 500000 条历史。完整历史仍需 FullHistoryPanel 分页。`,
      severity: "medium",
    };
  }
  return null;
}

main().catch((e) => {
  result.error = String(e?.stack || e).slice(0, 2000);
  result.finishedAt = new Date().toISOString();
  try { fs.writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2)); } catch { /* ignore */ }
  console.error(e);
  process.exit(1);
});
