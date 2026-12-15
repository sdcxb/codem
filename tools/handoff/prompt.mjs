/**
 * 交接提示词脚本（2026-12-15）—— 打印一段**可直接粘贴给下个对话**的开场提示词。
 *
 * 用法：
 *   node tools/handoff/prompt.mjs            # 打印到终端（复制即可）
 *   node tools/handoff/prompt.mjs > handoff-prompt.txt   # 或重定向到文件
 *
 * 只读：不改任何文件。提示词里的行号来自 `docs/HANDOFF-NEXT-SESSION.md` 的现状扫描；
 * 文档不存在时仍会打印提示词（只是不带行号）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOC = path.join(ROOT, "docs", "HANDOFF-NEXT-SESSION.md");

function sectionLines() {
  if (!fs.existsSync(DOC)) return "";
  const lines = fs.readFileSync(DOC, "utf8").split(/\r?\n/);
  const hits = [];
  lines.forEach((l, i) => {
    if (/^## 2026-12-1[45]/.test(l)) hits.push(`L${i + 1} ${l.replace(/^##\s*/, "")}`);
  });
  return hits.length ? `（${hits.join("；")}）` : "";
}

const prompt = `你在 C:\\mimo-gui 接手 Codem。先不要改代码，先读 docs/HANDOFF-NEXT-SESSION.md 末尾两节交接记录${sectionLines()}，再读 docs/project-guide/00-AGENT-HANDBOOK.md，然后用不超过 10 行向我汇报你读到了什么、准备先做什么。

当前状态（2026-12-15，v1.18.27 已提交并发版）：
- v1.18.27 已提交并推送、已发布 GitHub `Latest`；工作区仅剩运行时/评审材料未跟踪，不要整树 git 操作。
- 已完成并带判据 + 变异自证：
  1. P0-1 完整会话导航轨道（对标 DSH turnOutline）：messages.turn_outline / messages.page_after、
     turn-outline.ts、store jumpToTurn / returnToLatest / windowAt、ScrollbarMarkers 合并大纲与未加载刻度、
     ChatPanel「回到最新」条；判据 TO-1..7 / PA-1..6 / TP-1..6 / JT-1..8 / SBM-7,7b,8 / CPW-7,7b,8。
  2. P0-2 5M 冷启动修复：存储命令改 async + spawn_blocking（IPCM-1..4）、
     content.migrate_progress 无锁进度 + 宿主 storage_migrate_progress + 启动屏进度条（MP-1..6 / MPW-1..3 / BMP-1..6）、
     content.migrate 在途时顺延 60s IPC 超时（ITM-1..5）。
  3. 端口注册前的派生型设置写入误报 WRITE_LOST 修复（boot-derived-writes-no-writelost.test.ts W-1..6）。
- 最近一次门禁：tsc 0；全量 vitest 1068 文件 / 10890 用例（10872 通过 / 18 skipped / 0 失败）；
  cargo test codem-db 295 passed / 1 ignored；上报点 324/324；变异产物 67 波有效。
- 已知超基线但未处理：knip（exports 67/46、types 35/30，来自本轮未改的文件；本轮文件无新增）。

下一步（按顺序）：
1. 先跑 node tools/handoff/handoff.mjs check（tsc + 关键判据 + 上报点 + 变异产物）确认现状。
2. 先读 docs/project-guide/09-CURRENT-STATE.md 的 2026-12-15 快照，确认当前未完成项；不要重做已发布的 1.18.27 修复。

硬规则：先写判据 + 变异自证；不弱化完成门 / 验证门 / 删除既有判据；不用 goal mode / 自动续跑；
不要整树 git 操作；只按 PID 杀自己 spawn 的进程；中文引号用「」；新文件 UTF-8 无 BOM。`;

process.stdout.write(prompt + "\n");
