import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildInventory, renderInventory, checkRenderedInventory } from "./file-inventory.mjs";

test("从文件头、文档标题和测试组提取职责，排除运行材料", () => {
  const files = [
    "src/core/agent.ts",
    "src/test/agent.test.ts",
    "docs/guide.md",
    "src-tauri/resources/icon.png",
    ".codem/postmortem/private.json",
    "UsersabeeAppDataLocalTempdualdb-d0a99a/rust/rust.bin",
  ];
  const textByPath = new Map([
    ["src/core/agent.ts", "/** Agent loop coordinates tool execution. */\nexport class AgentLoop {}"],
    ["src/test/agent.test.ts", "describe('AgentLoop tool execution', () => {});"],
    ["docs/guide.md", "# Setup\nUse this guide to configure the app."],
  ]);
  const inventory = buildInventory(files, (file) => textByPath.get(file) ?? "");
  assert.deepEqual(inventory.entries.map((item) => item.path), [
    "docs/guide.md", "src-tauri/resources/icon.png", "src/core/agent.ts", "src/test/agent.test.ts",
  ]);
  const byPath = new Map(inventory.entries.map((item) => [item.path, item]));
  assert.match(byPath.get("docs/guide.md").description, /Setup/);
  assert.match(byPath.get("src/core/agent.ts").description, /Agent loop coordinates tool execution/);
  assert.match(byPath.get("src/test/agent.test.ts").description, /AgentLoop tool execution/);
  assert.match(byPath.get("src-tauri/resources/icon.png").evidence, /资源/);
  assert.match(renderInventory(inventory), /src-tauri\/resources\/icon\.png/);
});

test("检查清单正文漂移", () => {
  const inventory = buildInventory(["src/a.ts"], () => "export function startAgent() {}\n");
  const current = renderInventory(inventory);
  assert.deepEqual(checkRenderedInventory(current, current), { ok: true, changed: false });
  const drift = checkRenderedInventory(current, current + "\nmanual drift\n");
  assert.equal(drift.ok, false);
  assert.equal(drift.changed, true);
});

test("不读取二进制、依赖、运行数据、生成产物和清单自身；保留构建脚本、技能参考及测试样本", () => {
  const reads = [];
  const inventory = buildInventory([
    "tools/build/package.mjs", "src/core/skills/demo/references/examples.md",
    "tools/vendor/download.mjs", "src-tauri/gen/schemas/a.json", "tools/mutate/results/wave.json",
    "src/test/fixtures/deck.pptx", "public/m.onnx", "public/m.wasm", "imgs/logo.png",
    "docs/evidence/sample.png", "src/test/fixtures/example.json", "src/test/fixtures/third-party-deck.pptx", "test-spawn.ts",
    "mobile/build/cache.js", "src-tauri/build/intermediates.rs",
    "src-tauri/resources/node_modules/test.js", "test-results.json", "src/.env", "password.key",
    ".codem/postmortem/private.json",
    "artifacts/generated/report.json",
    "dsh-ref/vendor-copy.js",
    "docs/project-guide/FILE-INVENTORY.md",
  ], (file) => { reads.push(file); return "export function newFeature() {}\n"; });
  assert.deepEqual(reads.sort(), ["src/core/skills/demo/references/examples.md", "src/test/fixtures/example.json", "test-spawn.ts", "tools/build/package.mjs", "tools/vendor/download.mjs"]);
  assert.equal(inventory.entries.length, 11);
});

test("优先取判据、模块导出、Rust 定义与 JSON 字段；不搬运配置值或实现注释", () => {
  const sources = {
    "src/demo.test.ts": "// 临时笔记不是测试的主要目的\ndescribe('分区 A | B', () => {})",
    "src/demo.ts": "import { x } from './lib'\n// temporarily imported source detail\nexport async function publishResults() {}",
    "src-tauri/a.rs": "pub async fn open_session() {}",
    "config/b.json": '{"pluginMode":"not-for-output"}',
  };
  const output = renderInventory(buildInventory(Object.keys(sources), (file) => sources[file]));
  for (const clue of ["分区 A", "publishResults", "open_session", "pluginMode"]) assert.ok(output.includes(clue), clue);
  assert.doesNotMatch(output, /not-for-output|temporarily imported|临时笔记/);
  assert.match(output, /目录树/);
  assert.match(output, /[├└]─/);
  assert.match(output, /\]\(\.\.\/\.\.\/src\/demo\.test\.ts\)/);
});

test("区分空文件、分组导出、三级标题、属性键和仅作资源分类的历史证据", () => {
  const examples = {
    "src/a.rs": "", "src/ui.tsx": "export { Alert, Button }",
    "docs/n.md": "### 设计复核", "mobile/a.properties": "distributionUrl=private-value",
    "docs/marketing/evidence/real.png": "do not read", "docs/marketing/evidence/real.txt": "do not read",
  };
  const { entries } = buildInventory(Object.keys(examples), (file) => {
    assert.ok(!file.includes("evidence/"));
    return examples[file];
  });
  const output = renderInventory({ entries });
  for (const clue of ["空文件", "Alert", "设计复核", "distributionUrl"]) assert.ok(output.includes(clue), clue);
  assert.doesNotMatch(output, /private-value|do not read/);
  assert.match(output, /real\.png/);
  assert.match(output, /real\.txt/);
});

test("不带标题的表格取字段，中文及特殊字符的相对链接指向准确路径", () => {
  const file = "docs/project-guide/新 窗口(#1).md";
  const result = renderInventory(buildInventory([file], () => "| 视口 | 横向溢出 |\n|---|---|\n| 390 | 0 |"));
  assert.ok(result.includes("横向溢出"));
  const link = result.match(/^\| \[.*?\]\(([^)]+)\)/m)?.[1];
  assert.equal(decodeURIComponent(link), path.posix.basename(file));
});

test("临时 Git 仓库：白名单新增、删除、职责变化和清单篡改均令只读检查失败", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codem-inventory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "docs/project-guide/FILE-INVENTORY.md");
  const cli = fileURLToPath(new URL("./file-inventory.mjs", import.meta.url));
  const put = (file, contents) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), contents);
  };
  const run = (mode, code = 0) => {
    const r = spawnSync(process.execPath, [cli, mode, "--root", root], { encoding: "utf8" });
    assert.equal(r.status, code, r.stderr);
    if (code) assert.match(r.stderr, /漂移/);
  };
  execFileSync("git", ["init", "-q"], { cwd: root });
  put("docs/文档.md", "# 仓库指引");
  put("src/旧模块.ts", "export function oldEntry() {}\n");
  execFileSync("git", ["-c", "core.autocrlf=false", "add", "docs/文档.md", "src/旧模块.ts"], { cwd: root });
  put("docs/project-guide/27-PRIVATE.md", "# PRIVATE");
  put("docs/project-guide/TECHNICAL-DEBT-AUDIT.md", "# 债务审计");
  put(".review.png", "PRIVATE");
  put("dsh-demo-plugin/unknown.js", "export const PRIVATE=1");
  put(".gitignore", "src/ignored.ts\n");
  put("src/ignored.ts", "export const PRIVATE=1");
  run("--check", 1);
  run("--write");
  const initial = fs.readFileSync(output, "utf8");
  assert.match(initial, /仓库指引/);
  assert.match(initial, /债务审计/);
  assert.doesNotMatch(initial, /PRIVATE|\.review|unknown\.js|ignored\.ts/);
  put("docs/project-guide/FILE-INVENTORY.md", initial.replaceAll("\n", "\r\n"));
  run("--check");
  put("src/fresh.ts", "export const newFeature=1");
  run("--check", 1);
  run("--write");
  const fresh = fs.readFileSync(output, "utf8");
  assert.match(fresh, /newFeature/);
  put("src/旧模块.ts", "export function renamedEntry() {}\n");
  run("--check", 1);
  assert.equal(fs.readFileSync(output, "utf8"), fresh);
  run("--write");
  fs.unlinkSync(path.join(root, "src/旧模块.ts"));
  run("--check", 1);
  run("--write");
  assert.doesNotMatch(fs.readFileSync(output, "utf8"), /旧模块/);
  fs.appendFileSync(output, "drift");
  run("--check", 1);
  run("--write");
  run("--check");
});
