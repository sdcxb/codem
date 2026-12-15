/**
 * 交接脚本（2026-12-15）—— 给新对话接手 P0-1 / P0-2 用。
 *
 * 为什么要有它：本轮改动多、工作区是未提交状态，新对话需要一份**可运行**的现状与
 * 验收口径，而不是再读一遍长日志。三个子命令：
 *
 * | 子命令 | 做什么 |
 * |---|---|
 * | `status`（默认） | 只读：git 状态、关键新文件、冷库是否就位、交接文档位置、可直接粘贴的开场白 |
 * | `check` | 跑关键门禁：`tsc`、本轮判据（含 WRITE_LOST / 超时顺延 / 迁移进度 / 导航轨道）、
 *             上报点分诊、变异产物。任何一项失败退出码 1 |
 * | `retest` | **会启动应用**：在 5M 冷库上做一次首次启动复测并判定验收
 *              （Responding 全程 True、启动屏有进度、无失败横幅）。只按 PID 杀自己 spawn 的进程树 |
 *
 * 用法：
 *   node tools/handoff/handoff.mjs            # status
 *   node tools/handoff/handoff.mjs check
 *   node tools/handoff/handoff.mjs retest
 *
 * 纪律：
 * - `retest` 会删掉并重建 `C:\stress-codem\appdata5m-cold-run`（只放母本的旧主库），
 *   但**绝不动**母本 `C:\stress-codem\appdata5m-cold\`；开始前若有任何 Codem 在运行就拒绝。
 * - 它依赖 `.preview-shot/` 下的三个测量脚本（`_boot5m-phases.mjs` / `_boot5m-sampler.mjs` /
 *   `_r-splash-reader.mjs`，不进 git）；缺了会明确报错，不会静默跳过。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const COLD_BASE = "C:\\stress-codem\\appdata5m-cold";
const COLD_RUN = "C:\\stress-codem\\appdata5m-cold-run";
const SETUP_EXE = path.join(ROOT, "src-tauri", "target", "release", "bundle", "nsis", "Codem_1.18.27_x64-setup.exe");
const HANDOFF_DOC = path.join(ROOT, "docs", "HANDOFF-NEXT-SESSION.md");
const PREVIEW = path.join(ROOT, ".preview-shot");
const mode = process.argv[2] || "status";

/** 本轮新增/改动的关键判据（`check` 跑这一组；全量另跑 `npx vitest run`） */
const KEY_TESTS = [
  "src/test/turn-outline.test.ts",
  "src/test/jump-to-turn.test.ts",
  "src/test/scrollbar-markers-layout.test.tsx",
  "src/test/chat-panel-bounded-window.test.tsx",
  "src/test/storage-ipc-off-main-thread.test.ts",
  "src/test/storage-migrate-progress-wire.test.ts",
  "src/test/boot-migrate-progress.test.tsx",
  "src/test/ipc-timeout-during-migrate.test.ts",
  "src/test/ipc-timeout-hang.test.ts",
  "src/test/boot-derived-writes-no-writelost.test.ts",
  "src/test/storage-command-parity.test.ts",
];

/** 未跟踪/运行时噪音：不算「本轮改动」 */
const NOISE = [
  /^\.codem\//,
  /^\.review/,
  /^docs\/marketing\//,
  /^\.tmp-aicodewith\//,
  /^dsh-aicodewith-plugin\//,
  /^docs\/project-guide\/(21|22|22A|23|27|28)-/,
  /^\.preview-shot\//,
];

function run(file, args, opts = {}) {
  const r = spawnSync(file, args, { cwd: ROOT, encoding: "utf8", ...opts });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function git(args) {
  return run("git", args).out.trim();
}

function status() {
  console.log("== 交接状态（只读）==");
  console.log(git(["status", "-sb"]).split(/\r?\n/).slice(0, 1).join("\n"));
  const lines = git(["status", "--porcelain"]).split(/\r?\n/).filter(Boolean);
  const relevant = lines.filter((l) => !NOISE.some((re) => re.test(l.slice(3))));
  console.log(`本轮相关改动（排除运行时/评审噪音）：${relevant.length} 个`);
  for (const l of relevant) console.log("  " + l);
  console.log("\n== 关键新文件 ==");
  const files = [
    "src/core/storage/turn-outline.ts",
    "src/core/boot/migrate-progress.ts",
    "src-tauri/codem-db/tests/turn_outline.rs",
    "src-tauri/codem-db/tests/messages_page_after.rs",
    "src-tauri/codem-db/tests/content_migrate_progress.rs",
    "src/test/boot-derived-writes-no-writelost.test.ts",
  ];
  for (const f of files) console.log(`  ${fs.existsSync(path.join(ROOT, f)) ? "✓" : "✗"} ${f}`);
  console.log("\n== 冷库与安装包 ==");
  console.log(`  母本旧主库 ${fs.existsSync(path.join(COLD_BASE, "codem-db-rust.bin")) ? "✓" : "✗"} ${COLD_BASE}`);
  console.log(`  复测副本运行目录 ${fs.existsSync(COLD_RUN) ? "存在（retest 会重建）" : "不存在（retest 会创建）"}`);
  console.log(`  安装包 ${fs.existsSync(SETUP_EXE) ? "✓ " + SETUP_EXE : "✗（需要重新构建）"}`);
  console.log("\n== 交接文档 ==");
  if (fs.existsSync(HANDOFF_DOC)) {
    const ls = fs.readFileSync(HANDOFF_DOC, "utf8").split(/\r?\n/);
    ls.forEach((l, i) => {
      if (/^## 2026-12-1[45]/.test(l)) console.log(`  L${i + 1}: ${l}`);
    });
  }
  console.log(`
== 下一步 ==
1. node tools/handoff/handoff.mjs check      # tsc + 本轮判据 + 上报点 + 变异产物
2. 构建安装包并静默安装（见 AGENTS.md §3；发版前先问用户）
3. node tools/handoff/handoff.mjs retest     # 冷库首次启动复测（约 6–8 分钟；期间别开 Codem）
4. 通过后只加显式路径提交，不整树 git

== 新对话开场白（可直接粘贴） ==
你在 C:\\mimo-gui 接手 Codem。先读 docs/HANDOFF-NEXT-SESSION.md 最后两节
（2026-12-14 与 2026-12-15 09:50 的移交记录），或直接跑：
  node tools/handoff/handoff.mjs status
  node tools/handoff/handoff.mjs check
当前工作区有未提交改动（P0-1 完整会话导航轨道 + P0-2 5M 冷启动修复，均已带判据与变异自证）。
下一步：重建安装包 → node tools/handoff/handoff.mjs retest 复测
（验收：Responding 全程 True、启动屏有进度、无「数据保存失败 / 操作没有生效 / 超过 60 秒」横幅）。
通过后按用户指示提交（只加显式路径，不整树 git）；发版前先问用户。
硬规则：先写判据 + 变异自证；不弱化完成门/验证门；不用 goal mode；只按 PID 杀自己 spawn 的进程；
中文引号用「」；新文件 UTF-8 无 BOM。`);
}

function check() {
  let failed = 0;
  const report = (name, ok, detail) => {
    console.log(`${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
    if (!ok) failed += 1;
  };

  console.log("== tsc ==");
  const tsc = run("npx", ["tsc", "--noEmit"], { shell: process.platform === "win32" });
  report("npx tsc --noEmit", tsc.code === 0, tsc.code === 0 ? "" : tsc.out.slice(0, 600));

  console.log("\n== 本轮关键判据 ==");
  const tmp = path.join(os.tmpdir(), `codem-handoff-${Date.now()}.json`);
  const vt = run("npx", ["vitest", "run", ...KEY_TESTS, "--reporter=json", `--outputFile=${tmp}`], {
    shell: process.platform === "win32",
  });
  try {
    const j = JSON.parse(fs.readFileSync(tmp, "utf8"));
    const bad = [];
    for (const tr of j.testResults) {
      for (const a of tr.assertionResults) if (a.status !== "passed") bad.push(`${path.relative(ROOT, tr.name)} :: ${a.title}`);
    }
    report(
      "关键判据",
      bad.length === 0,
      `${j.numPassedTests}/${j.numTotalTests} 通过` + (bad.length ? `；失败：${bad.slice(0, 5).join(" | ")}` : ""),
    );
  } catch (e) {
    report("关键判据", false, `无法解析 vitest 结果（exit=${vt.code}）：${vt.out.slice(-400)}`);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }

  console.log("\n== 结构门禁 ==");
  const sites = run("node", ["tools/audit/scan-report-sites.mjs", "--check"]);
  report("上报点分诊", sites.code === 0, sites.code === 0 ? sites.out.split(/\r?\n/).slice(-2).join(" ") : sites.out.slice(-400));
  const mut = run("node", ["tools/mutate/check-artifacts.mjs"]);
  report("变异产物", mut.code === 0, mut.code === 0 ? mut.out.split(/\r?\n/).slice(-1)[0] : mut.out.slice(-400));

  console.log(`\n${failed === 0 ? "通过" : `失败 ${failed} 项`}`);
  process.exit(failed === 0 ? 0 : 1);
}

function powershell(cmd) {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" });
  return (r.stdout ?? "").trim();
}

function codemPids() {
  const out = powershell(`Get-Process -Name Codem -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }`);
  return out.split(/\r?\n/).map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
}

async function retest() {
  const phases = path.join(PREVIEW, "_boot5m-phases.mjs");
  const sampler = path.join(PREVIEW, "_boot5m-sampler.mjs");
  const splash = path.join(PREVIEW, "_r-splash-reader.mjs");
  for (const f of [phases, sampler, splash]) {
    if (!fs.existsSync(f)) throw new Error(`缺少测量脚本：${f}（见 HANDOFF-NEXT-SESSION.md 2026-12-14 节）`);
  }
  if (codemPids().length > 0) throw new Error("有 Codem 在运行：先关掉（不要用本脚本杀别人的进程）");
  const coldMain = path.join(COLD_BASE, "codem-db-rust.bin");
  if (!fs.existsSync(coldMain)) throw new Error(`缺冷库母本：${coldMain}`);

  console.log("== 重建冷库运行副本（只放旧主库）==");
  if (fs.existsSync(COLD_RUN)) {
    const resolved = path.resolve(COLD_RUN);
    if (resolved !== COLD_RUN) throw new Error(`路径不符，拒绝删除：${resolved}`);
    fs.rmSync(COLD_RUN, { recursive: true, force: true });
  }
  fs.mkdirSync(COLD_RUN, { recursive: true });
  console.log("复制母本 codem-db-rust.bin（约 22GB，10–30s）…");
  fs.copyFileSync(coldMain, path.join(COLD_RUN, "codem-db-rust.bin"));
  const left = fs.readdirSync(COLD_RUN);
  if (left.length !== 1 || left[0] !== "codem-db-rust.bin") throw new Error(`运行副本不止一个文件：${left.join(", ")}`);

  const samples = path.join(PREVIEW, "_r-samples.jsonl");
  const splashOut = path.join(PREVIEW, "_r-splash.jsonl");
  const phasesLog = path.join(PREVIEW, "_r-phases.log");
  for (const f of [samples, splashOut, phasesLog]) try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }

  const spawnTs = (script, args, env, outFile) => {
    const fd = outFile ? fs.openSync(outFile, "w") : "ignore";
    return spawn("node", [script, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  console.log("== 启动测量（约 6–8 分钟；期间不要开 Codem）==");
  const pSampler = spawnTs(sampler, [COLD_RUN, samples, "45"], {}, null);
  await sleep(3000);
  const pSplash = spawnTs(splash, ["9431", splashOut, "45"], {}, null);
  const pPhases = spawnTs(phases, [], {
    CODEM_BOOT_DATA: COLD_RUN,
    CODEM_BOOT_CDP_PORT: "9431",
    CODEM_BOOT_BUDGET_MS: "2400000",
  }, phasesLog);

  const code = await new Promise((resolve) => pPhases.on("exit", (c) => resolve(c ?? 1)));
  console.log(`phases 退出码=${code}（等待采样器收尾，最多 40s）`);
  const waitExit = (ch, ms) =>
    new Promise((resolve) => {
      const t = setTimeout(() => { try { ch.kill(); } catch { /* ignore */ } resolve(); }, ms);
      ch.on("exit", () => { clearTimeout(t); resolve(); });
    });
  await Promise.all([waitExit(pSampler, 40_000), waitExit(pSplash, 40_000)]);

  const log = fs.existsSync(phasesLog) ? fs.readFileSync(phasesLog, "utf8") : "";
  const m = /RESULT (\{.*\})/.exec(log);
  if (!m) {
    console.log("✗ 没找到 RESULT（phases 日志尾部）：\n" + log.slice(-1500));
    process.exit(1);
  }
  const r = JSON.parse(m[1]);
  const sampleRows = fs.existsSync(samples)
    ? fs.readFileSync(samples, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const withProcs = sampleRows.filter((x) => Array.isArray(x.procs) && x.procs.length > 0);
  const notResponding = withProcs.filter((x) => x.procs.some((p) => p.Responding === false)).length;
  const splashRows = fs.existsSync(splashOut)
    ? fs.readFileSync(splashOut, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const progressTexts = splashRows.map((x) => x.detail).filter((d) => typeof d === "string" && d.length > 0);
  const toasts = [...new Set([...(r.toastsAtReady ?? []), ...(r.toastsAfter ?? [])])];

  const checks = [
    ["就绪", r.ok === true, r.ok ? `readySeconds=${r.readySeconds}` : `未就绪：${r.error}`],
    ["Responding 全程 True", withProcs.length > 0 && notResponding === 0, `False ${notResponding} / ${withProcs.length}`],
    ["启动屏有迁移进度", progressTexts.length > 0, progressTexts.slice(0, 6).join(" → ") || "（没有读到）"],
    ["无失败横幅", toasts.length === 0, toasts.join("、") || "无"],
  ];
  let bad = 0;
  console.log("\n== 验收 ==");
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${name}  ${detail}`);
    if (!ok) bad += 1;
  }
  const summary = {
    at: new Date().toISOString(),
    passed: bad === 0,
    readySeconds: r.readySeconds ?? null,
    measures: r.phases?.measures ?? [],
    respondingFalse: notResponding,
    respondingSamples: withProcs.length,
    toasts,
    progressTexts,
    checks,
  };
  const out = path.join(PREVIEW, "_handoff-retest-summary.json");
  fs.writeFileSync(out, JSON.stringify(summary, null, 2), "utf8");
  console.log(`\n摘要已写入 ${out}`);
  process.exit(bad === 0 ? 0 : 1);
}

if (mode === "status") status();
else if (mode === "check") check();
else if (mode === "retest") retest().catch((e) => { console.error("✗ " + (e?.message ?? e)); process.exit(1); });
else {
  console.log("用法：node tools/handoff/handoff.mjs [status|check|retest]");
  process.exit(1);
}
