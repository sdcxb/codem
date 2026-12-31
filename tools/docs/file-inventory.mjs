#!/usr/bin/env node
/** 从 Git 路径和工作树中的职责证据生成逐文件目录，或只读检查漂移。 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUTPUT = "docs/project-guide/FILE-INVENTORY.md";
const NEW_GUIDES = ["CONFIG-AND-REACHABILITY-AUDIT.md", "TECHNICAL-DEBT-AUDIT.md"].map(name => `docs/project-guide/${name}`);
const CODE_DIRS = ["src", "src-tauri", "packages", "mobile", "android-shell", "config", "scripts", "tests", "tools"];
const SOURCE = /\.(?:[cm]?[jt]sx?|rs|kt[s]?|java|dart|css|html|py|ps1|sh|sql|toml|ya?ml|xml)$/i;
const EXCLUDE = [
  /^(?:\.codem|artifacts|dsh-ref|docs\/ref-analysis|src-tauri\/gen|tools\/mutate\/results|external|references?|vendor|third_party)\//i,
  /^(?:Users[^/]*AppDataLocalTemp|\.review[^/]*|test-results\.json$)/i,
  /^(?!tools\/build\/)(?:.*\/)?build\//i,
  /(?:^|\/)(?:node_modules|target|dist|\.preview-shot|\.git|coverage|\.dart_tool|\.gradle)\//i,
  /(?:^|\/)\.env(?:\.|$)|\.(?:bak|log|db|sqlite3?|bin|key|pfx|p12|keystore)$/i,
];

export function isEligible(file) {
  return file && file !== OUTPUT && !EXCLUDE.some(rule => rule.test(file));
}

// 只向 Git 查询指定目录中的新增源码；不遍历用户的本地工作材料。
function candidatePaths(root) {
  const list = (...args) => execFileSync("git", ["ls-files", "-z", ...args], {
    cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  const tracked = list("--cached");
  const extra = list("--others", "--exclude-standard", "--", ...CODE_DIRS, ...NEW_GUIDES)
    .filter(file => NEW_GUIDES.includes(file) || (SOURCE.test(file) && !/(?:^|\/)\.|\b(?:private|local|tmp|scratch)\b/i.test(file)));
  return [...tracked, ...extra].filter(file => isEligible(file) &&
    fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile());
}

// 不解析未知格式或二进制；目录只表明资源归属，不推断实际画面、内容或加载状态。
function resource(file) {
  const ext = path.posix.extname(file).slice(1).toLowerCase();
  const role = {
    ttf: "字体", otf: "字体", woff2: "网页字体", ogg: "音频素材", webm: "视频素材",
    wasm: "WebAssembly 运行模块", onnx: "推理模型权重", pptx: "演示文稿", exe: "随包可执行程序",
    sig: "签名文件", pub: "公钥", pem: "PEM 密钥材料", svg: "矢量图形", ico: "应用图标", icns: "应用图标",
  }[ext];
  if (role) return `${file.includes("/fixtures/") ? "测试样本：" : ""}${role}（${ext}）`;
  if (/^(?:gif|png|jpe?g|webp)$/.test(ext)) {
    if (/^(?:src-tauri\/icons|icos|mobile\/android)\//.test(file)) return "平台图标与界面图像";
    if (file.startsWith("public/library-ops/")) return "图书馆场景或角色贴图";
    if (file.startsWith("docs/evidence/")) return "验证记录配图";
    if (file.startsWith("docs/")) return "文档插图或设计参考图";
    if (file.startsWith("screenshots/")) return "产品截图";
    if (file.startsWith("src/assets/")) return "应用界面图像";
    return `图像素材（${ext}）`;
  }
  if (file.startsWith("public/wasm/")) return "WebAssembly 加载脚本";
  if (file.startsWith("public/models/")) return "模型配套资源";
  if (/(?:^|[/-])(?:LICENSE(?:-CODE)?|OFL)(?:\.txt)?$/.test(file)) return "许可条款";
  if (file.includes("/evidence/") && /\.(?:txt|jsonl?)$/.test(file)) return "归档验证记录（不摘录运行数据）";
  if (file === ".art-inbox/README.txt") return "素材收件说明";
  if (file.endsWith(".lock") || file.endsWith("package-lock.json")) return "锁定依赖解析版本";
  if (file.endsWith(".gitignore")) return "指定 Git 忽略规则";
  if (!SOURCE.test(file) && !/\.(?:md|jsonl?|txt|properties|metadata)$/i.test(file)) return `其他资源（${ext || "无扩展名"}）`;
}

// 关键入口用实际标识符约束人工注释；锚点消失就回到通用提取，交给 --check 报漂移。
const ENTRY_POINTS = {
  "src/main.tsx": ["createRoot", "挂载 React 主窗口"],
  "src/pet-main.tsx": ["PetWindowApp", "启动桌面宠物独立窗口"],
  "src/App.tsx": ["function App", "组装应用外壳，启动对话并消费流式事件"],
  "src/styles.css": [":root", "定义全局界面令牌、主题和布局样式"],
  "src/core/storage/message.ts": ["MessageAttachment", "处理会话消息写入、附件与历史分页"],
  "src/store.ts": ["useAppStore", "管理消息、工具卡和流式更新状态"],
  "src/core/llm/agentic-loop.ts": ["AgenticLoop", "驱动模型迭代、工具执行、上下文压缩与收尾"],
  "src/core/llm/index.ts": ["LLMEngine", "组装模型、工具、提示与会话循环"],
  "src/core/llm/tools.ts": ["ToolRegistry", "定义工具接口、注册表和内置工具"],
  "src/core/llm/provider.ts": ["OpenAICompatibleProvider", "处理兼容模型请求、重试与流式响应"],
  "src/core/storage/rust-port.ts": ["storage_invoke", "连接前端存储与 Rust 命令端口"],
  "src/components/ChatPanel.tsx": ["MessageBubble", "编排对话区消息、分段与滚动"],
  "src/components/SettingsPanel.tsx": ["SettingsPanel", "显示设置分区并协调保存"],
  "src/components/InputArea.tsx": ["InputArea", "处理消息输入、附件和发送控制"],
  "src/components/MessageBubble.tsx": ["MessageBubble", "适配桌面消息气泡渲染"],
  "src-tauri/src/lib.rs": ["tauri", "启动原生应用并装配窗口、服务和 IPC 命令"],
  "src-tauri/src/main.rs": ["codem_lib::run", "进入 Rust 应用主流程"],
  "src-tauri/codem-db/sql/schema.sql": ["CREATE TABLE", "定义 SQLite 表、列和约束"],
  "src-tauri/codem-db/sql/migrations.json": ["ALTER TABLE", "按顺序定义 SQLite 增量迁移语句"],
  "src/core/skills/archify/renderers/workflow/render-workflow.mjs": ["compileWorkflow", "编译并输出工作流程图"],
  "docs/marketing/context-os-detail.js": ["IntersectionObserver", "按滚动位置更新页面目录高亮"],
  "docs/evidence/deepseek-web-200-2026-10-17/scripts/_launch-cdp.ps1": ["Start-Process", "为历史真机验证启动 Codem 调试实例"],
  "docs/evidence/deepseek-web-200-2026-10-17/scripts/_probe-type.js": ["web_search", "输入网页搜索与抓取验证任务"],
  "docs/evidence/deepseek-web-200-2026-10-17/scripts/_probe-install.js": ["__dsProbe", "安装历史网页工具验证探针"],
  "test-spawn.ts": ["spawn", "验证通过管道启动命令行子进程"],
  "test-spawn2.ts": ["shell: true", "验证经 Shell 启动命令行子进程"],
  "test-spawn3.ts": ["stdin?.end", "验证关闭子进程标准输入后的行为"],
  "test-ws.ts": ["WebSocket", "测试本地 WebSocket 连接与消息发送"],
  "vite.config.ts": ["defineConfig", "配置 Vite 开发服务器与前端构建"],
  "vitest.config.ts": ["defineConfig", "配置 Vitest 默认测试环境与收集范围"],
  "vitest.e2e.config.ts": ["defineConfig", "配置端到端测试"],
  "vitest.snapshot.config.ts": ["defineConfig", "配置快照测试"],
  "mobile/android/settings.gradle.kts": ["pluginManagement", "配置移动端 Gradle 插件解析"],
  "mobile/android/app/build.gradle.kts": ["android {", "配置 Android 应用模块构建"],
  "mobile/android/build.gradle.kts": ["repositories", "配置 Android 子项目依赖仓库与构建目录"],
  "config/codem.base.yml": ["plugins", "声明基础插件装配、配置和依赖"],
  "config/codem.desktop.yml": ["plugins", "覆盖桌面插件启停和装配参数"],
  "package.json": ["scripts", "声明工作区依赖与开发、验证、发布命令"],
  "src-tauri/tauri.conf.json": ["bundle", "配置桌面应用、打包与更新"],
  "latest.json": ["platforms", "提供各平台更新下载清单"],
};

function short(value) {
  const s = value.replace(/[\u0000-\u001f`*]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > 82 ? s.slice(0, 81).trimEnd() + "…" : s;
}
function leadingComment(text) {
  // 只接受文件开头，不能把 import 后的某个局部实现注释当成模块职责。
  for (const raw of text.split("\n", 12)) {
    const line = raw.trim();
    if (!line || /^(?:#!|\/\/\s*@ts-|["']use strict)/.test(line)) continue;
    if (!/^(?:\/\*|\/\/|\*|# |-- )/.test(line)) break;
    const note = line.replace(/^(?:[/*#!]+|--)\s*/, "").replace(/\*\/$/, "").trim();
    if (note.length > 5 && /[a-zA-Z\u4e00-\u9fff]/.test(note) && !/^(?:@(?:ts-|license|param)|eslint|Copyright|SPDX|[-=━─]{2,}|用法[:：]|.{0,8}\.\w+\s*$)/i.test(note)) return note;
  }
}
function symbols(text, pattern) {
  const names = new Set();
  for (const match of text.matchAll(pattern)) {
    names.add(match[1]);
    if (names.size === 3) break;
  }
  return [...names].join("、");
}

function describe(file, text) {
  const entry = ENTRY_POINTS[file];
  if (entry && text.includes(entry[0])) return [entry[1], `入口：${entry[0]}`];
  if (!text.trim()) return ["空文件，无可执行定义", "文件为空"];
  if (/\.md$/i.test(file)) {
    const title = text.match(/^#{1,3}\s+(.+)$/m)?.[1] ?? text.match(/^description:\s*(.+)$/m)?.[1];
    if (title) return [title, "文档标题/描述"];
    const table = text.match(/^\|(.+)\|\s*\n\|[-:| ]+\|/m)?.[1];
    if (table) return [`记录：${table.split("|").map(value => value.trim()).join("、")}`, "表头"];
  }
  if (/\.html$/i.test(file)) {
    const title = text.match(/<title[^>]*>([^<]+)/i)?.[1] ?? text.match(/<h1[^>]*>([^<]+)/i)?.[1];
    if (title) return [title, "页面标题"];
  }
  if (/\.jsonl?$/i.test(file)) {
    if (file.startsWith("tools/mutate/specs/")) {
      const spec = text.match(/"description"\s*:\s*"([^"\n]+)/)?.[1];
      if (spec) return [`变异验证：${spec}`, "description"];
    }
    const keys = symbols(text, /^\s*"([\w.$-]{1,48})"\s*:/gm) || symbols(text, /"([\w.$-]{1,48})"\s*:/g);
    if (keys) return [`${file.endsWith(".jsonl") ? "场景记录" : "配置或数据字段"}：${keys}`, "字段名"];
    return [text.trimStart().startsWith("[") ? "JSON 数组清单" : "JSON 配置或数据对象", "格式归类"];
  }
  if (/\.(?:test|spec|selftest)\.|_test\.dart$|\/tests?\//.test(file)) {
    const suite = text.match(/^\s*(?:describe|suite|group)(?:\.\w+)?\(\s*["'`]([^"'`\r\n]+)/m)?.[1];
    const test = text.match(/^\s*(?:it|test|testWidgets)(?:\.\w+)?\(\s*["'`]([^"'`\r\n]+)/m)?.[1];
    if (suite || test) return [`验证：${suite ?? test}`, suite ? "测试组" : "用例"];
  }
  const note = leadingComment(text);
  const declared = text.match(/^declare module ["']([^"']+)["']/m)?.[1];
  if (declared) return [`声明模块类型：${declared}`, "类型声明"];
  const exports = symbols(text, /^export\s+(?:default\s+)?(?:(?:async|abstract)\s+)?(?:function|class|const|let|enum)\s+([\w$]+)/gm)
    || symbols(text, /^export\s+(?:interface|type)\s+([\w$]+)/gm)
    || text.match(/^export\s*\{([^}]+)\}/m)?.[1]?.split(",").map(value => value.trim().split(/\s+as\s+/)[0]).filter(Boolean).slice(0, 3).join("、");
  if (note) return [note, exports ? `文件头 · ${exports.split("、")[0]}` : "文件头"];
  if (exports) {
    const purpose = file.startsWith("src/core/provider/") ? "提供 Cordis 服务" : file.endsWith(".tsx") ? "界面模块导出" : "提供接口";
    return [`${purpose}：${exports}`, "导出"];
  }
  if (file.endsWith(".rs")) {
    const names = symbols(text, /^\s*pub(?:\(\w+\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|mod)\s+(\w+)/gm);
    if (names) return [`Rust 接口：${names}`, "公开定义"];
  }
  if (file.endsWith(".css")) {
    const selectors = symbols(text, /^([.#:\w-]+)[\s,{]/gm);
    if (selectors) return [`设置样式：${selectors}`, "选择器"];
  }
  if (/\.(?:xml|svg)$/.test(file)) {
    const root = text.match(/<([a-zA-Z][\w.-]+)/)?.[1];
    if (root) return [`资源或布局定义：${root}`, "根元素"];
  }
  const reexports = symbols(text, /^export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["']/gm);
  if (reexports) return [`转出模块：${reexports}`, "重导出"];
  const names = symbols(text, /^(?:(?:public|final|abstract|async|private|static)\s+)*(?:class|function|fn|def|interface|enum|struct|void|fun)\s+([\w$]+)/gm);
  if (names) return [`定义：${names}`, "声明"];
  const funcs = symbols(text, /^\s*(?:export\s+)?(?:async\s+)?function\s+([\w$]+)/gm)
    || symbols(text, /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function|\()/gm);
  if (funcs) return [`定义：${funcs}`, "函数声明"];
  if (/\.dart$/.test(file)) {
    const names = symbols(text, /^(?:class|enum|mixin|extension)\s+([A-Za-z_]\w*)/gm);
    if (names) return [`Dart 类型：${names}`, "声明"];
    const fn = text.match(/^(?:(?:Future<[^>]+>|void|String|int|double|bool|Widget)\s+)([A-Za-z_]\w*)\s*\(/m)?.[1];
    if (fn) return [`Dart 函数：${fn}`, "声明"];
  }
  if (/\.sql$/i.test(file)) {
    const names = symbols(text, /^\s*(?:CREATE\s+(?:TABLE|INDEX|VIEW)|ALTER\s+TABLE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?\w+"?\.)?"?(\w+)/gim);
    if (names) return [`SQL schema/查询对象：${names}`, "SQL 声明"];
  }
  const keys = symbols(text, /^\s*([\w.-]+)\s*(?::|=)/gm);
  if (keys && /\.(?:toml|ya?ml|properties|metadata)$/.test(file)) return [`配置项：${keys}`, "字段名"];
  const imports = symbols(text, /^(?:import|from)\s+(?:.*?from\s+)?["']([^"']+)["']/gm);
  if (imports) return [`引用模块：${imports}`, "依赖推断"];
  return [`${path.posix.extname(file).slice(1)} 文件，未提取到具体职责`, "待复核"];
}

function readPrefix(file, root) {
  const fd = fs.openSync(path.join(root, file), "r");
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    return buf.toString("utf8", 0, fs.readSync(fd, buf)).replace(/\r\n/g, "\n");
  } finally { fs.closeSync(fd); }
}

export function buildInventory(files, readText = readPrefix, root = ROOT) {
  const paths = [...new Set(files.map(file => file.replaceAll("\\", "/")))].filter(isEligible).sort();
  const entries = paths.map(file => {
    const role = resource(file);
    const [description, evidence] = role ? [role, "资源归类"] : describe(file, readText(file, root));
    return { path: file, description: short(description), evidence: short(evidence) };
  });
  return { entries };
}

const GROUPS = {
  ".": "项目入口、构建配置和根文档", "src": "桌面应用、状态与样式", "src/components": "桌面组件",
  "src/core": "核心服务与内置技能", "src/plugins": "内置功能插件", "src/test": "测试判据与夹具",
  "src-tauri": "原生宿主、数据库与打包资源", packages: "共享包及本地 Host", "android-shell": "Android 本地宿主与真机脚本",
  mobile: "移动端界面与判据", config: "插件装配", tools: "工程工具与验证规则", scripts: "运维与资源处理",
  public: "静态资源及模型", docs: "设计、交接、发布和验证记录", "docs/project-guide": "当前项目指南",
  screenshots: "产品截图", stacks: "工作流目录与清单", tests: "项目级测试", icos: "图标", "example-config": "配置示例",
  ".art-inbox": "素材收件说明", ".github": "仓库自动化", ".tauri": "更新器公钥",
};
function directoryTree(entries) {
  const root = { children: new Map(), count: entries.length };
  for (const item of entries) {
    let node = root;
    for (const name of item.path.split("/").slice(0, -1)) {
      if (!node.children.has(name)) node.children.set(name, { children: new Map(), count: 0 });
      node = node.children.get(name);
      node.count++;
    }
  }
  const lines = [`./  ${root.count}`];
  function walk(node, prefix) {
    let i = 0;
    for (const [name, child] of node.children) {
      const last = ++i === node.children.size;
      lines.push(`${prefix}${last ? "└─" : "├─"} ${name}/  ${child.count}`);
      walk(child, prefix + (last ? "   " : "│  "));
    }
  }
  walk(root, "");
  return lines;
}
function escapeCell(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("|", "\\|").replaceAll("[", "\\[");
}
function markdownPath(file) {
  return path.posix.relative(path.posix.dirname(OUTPUT), file).split("/").map(part =>
    encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29")).join("/");
}
export function renderInventory({ entries }) {
  const groups = new Map();
  const count = evidence => entries.filter(item => item.evidence === evidence).length;
  for (const item of entries) {
    const [top, next] = item.path.split("/");
    const group = !next ? "." : GROUPS[`${top}/${next}`] ? `${top}/${next}` : top;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(item);
  }
  const lines = ["# 文件职责目录树", "", `共 **${entries.length}** 个文件。路径相对仓库根；按分组跳转，或搜索完整路径。目录树数字包含子目录，分组数字互不重叠。`, "",
    "[代码地图](02-CODE-MAP.md) 解释子域与链路；[历史总览](../PROJECT-GUIDE.md) 第三章保留早期目录。此表按工作树重建，不沿用旧版行号或可达性结论。", "",
    "## 范围和维护", "",
    "- 以 Git 跟踪的现存普通文件为主。另查未被忽略的新源码、脚本与部分配置（`" + CODE_DIRS.join("/`、`") + "/`），以及指南下的 " + NEW_GUIDES.map(f => "`" + path.posix.basename(f) + "`").join("、") + "。其他新增文件先确认可入库，按路径单独纳入 Git 后重建。",
    "- 排除依赖树、外部参考、构建/变异结果、临时库、运行材料和清单自身；保留已跟踪的文档配图、内置技能参考、随包资源及工程脚本。收录不代表一方版权、运行时已接线或已通过测试。",
    `- 自动提取文本前 64 KiB 的短证据；入口注释以标识符为锚。测试只摘首组或用例，字段、接口、注释可能不完整。资源归类 ${count("资源归类")} 项（仅按路径/格式，不读内容），依赖推断 ${count("依赖推断")} 项，待复核 ${count("待复核")} 项。`,
    "- `node tools/docs/file-inventory.mjs --write` 生成，`node tools/docs/file-inventory.mjs --check` 只读检查路径和已提取职责。仅实现细节变化而摘要未变时不会报错。请修改源文件头或生成规则，不直接改本表。", "",
    "## 分组索引", ""];
  const index = [...groups.keys()].sort();
  for (const [i, name] of index.entries()) lines.push(`- [${name === "." ? "根目录" : name + "/"}](#files-${i}) · ${GROUPS[name] ?? "其他文件"}（${groups.get(name).length}）`);
  lines.push("", "## 目录树", "", "```text", ...directoryTree(entries), "```");
  for (const [i, name] of index.entries()) {
    lines.push("", `<a id="files-${i}"></a>`, "", `## ${name === "." ? "根目录" : name + "/"} · ${GROUPS[name] ?? "其他文件"}`, "", "| 文件 | 作用或职责线索 | 证据 |", "|---|---|---|");
    for (const item of groups.get(name)) lines.push(`| [\`${item.path.replaceAll("|", "\\|")}\`](${markdownPath(item.path)}) | ${escapeCell(item.description)} | ${escapeCell(item.evidence)} |`);
  }
  return lines.join("\n") + "\n";
}

export function checkRenderedInventory(expected, actual) {
  const changed = expected !== actual.replace(/\r\n/g, "\n");
  return { ok: !changed, changed };
}

export function syncFileInventory(root = ROOT, { write = false } = {}) {
  const output = path.join(root, OUTPUT);
  const inventory = buildInventory(candidatePaths(root), readPrefix, root);
  const expected = renderInventory(inventory);
  const actual = fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "";
  const { changed } = checkRenderedInventory(expected, actual);
  if (write && changed) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, expected);
  }
  return { ok: write || !changed, changed, count: inventory.entries.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode = "--check", flag, root, ...extra] = process.argv.slice(2);
  if (!["--check", "--write"].includes(mode) || (flag && (flag !== "--root" || !root)) || extra.length) {
    console.error("用法：node tools/docs/file-inventory.mjs --write|--check [--root <仓库>]");
    process.exitCode = 2;
  } else {
    const result = syncFileInventory(root, { write: mode === "--write" });
    if (!result.ok) {
      console.error(`[file-inventory] 路径/职责漂移或清单缺失，请运行 node tools/docs/file-inventory.mjs --write 更新 ${OUTPUT}`);
      process.exitCode = 1;
    } else console.log(`[file-inventory] ${result.changed ? "已更新" : "无漂移"}：${result.count} 个文件`);
  }
}
