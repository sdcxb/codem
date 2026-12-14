# 新会话开工说明（Codem）—— 先读这一页，再读交接包

> **基线**：2026-12-14 ｜ 版本 **1.18.26**（GitHub `Latest`）｜ `master` @ `git log -1`
> ｜ 全量测试 **1061 文件 / 10829 用例**（10811 通过 / 18 skipped / 0 失败）｜ `tsc` 0
> ｜ Rust `codem-db` **277 passed / 1 ignored / 0 failed**。
>
> 本文件只做入口。硬规则/坑看 `00-AGENT-HANDBOOK.md`；
> 当前绿/未验/别碰看 `09-CURRENT-STATE.md`；
> 重型任务交接看 `20-HEAVY-TASK-HANDOFF.md`；
> 判据/构建/发布看 `08-ENGINEERING-GATES.md`。
>
> ⚠️ `docs/PROJECT-GUIDE.md` 正文是历史总览（823KB），**不要通读**；当前状态以本文件 + `09` 为准。

---

## 0. 直接粘贴给新对话

```text
你在 C:\mimo-gui 接手 Codem。先不要改代码。

按顺序读：
1. docs/NEW-SESSION-START.md（本页）
2. docs/project-guide/09-CURRENT-STATE.md 顶部的「2026-12-14 接手快照」
3. docs/project-guide/00-AGENT-HANDBOOK.md（硬规则/基线/坑）
4. docs/project-guide/20-HEAVY-TASK-HANDOFF.md（重型任务）
5. 与任务相关的 03 / 05 / 06 / 07

然后跑：
git status -sb
git log --oneline -5
npx tsc --noEmit
npx vitest run <相关判据>        # 先单跑；全量放最后

硬规则：先写判据再做实现；能做结构修复就不要只加提示词；不要用 goal mode/自动续跑开发本仓库；
不要整树 git 操作；只按 PID 杀自己 spawn 的进程；发版前先问用户；中文引号用「」；新文件 UTF-8 无 BOM。
禁止为了“让测试变绿”而弱化完成门、验证门或删除既有判据。

先向我汇报：你读到了什么、任务边界、你准备先写哪条判据、有哪些不确定；我确认后再动手。
```

---

## 1. 项目一句话

**Codem**：Windows 优先的 Tauri v2 + Rust + React 18/TypeScript 桌面 AI 编程助手，把「对话 → 计划 → 工具调用（读写文件/命令/终端）→ 验证」做成 GUI。仓库 `github.com/sdcxb/codem`，分支 `master`。

- 应用外壳：`src/App.tsx`
- Agent 主循环：`src/core/llm/agentic-loop.ts`
- 工具注册/契约/执行：`src/core/llm/tools.ts` + `tool-pipeline.ts`
- Rust 主入口：`src-tauri/src/lib.rs`
- 存储：`src/core/storage/*` → `rust-port.ts` → `codem-db`
- 主对话/导航：`src/components/ChatPanel.tsx`、`src/components/ScrollbarMarkers.tsx`
- 完整历史：`src/components/FullHistoryPanel.tsx`、`src/core/storage/context-history.ts`

---

## 2. 当前状态（2026-12-14，只列会改变判断的）

| 项 | 值 |
|---|---|
| 版本/发布 | **1.18.26**，GitHub `Latest`（2026-12-13） |
| 安装包 | `Codem_1.18.26_x64-setup.exe`，sha256 `f6edc345…36244c` |
| 工作区 | 发布提交后应干净；只允许 `.codem/` 运行时文件、评审截图未跟踪 |
| 全量测试 | **1061 文件 / 10829 用例：10811 通过、18 skipped、0 失败**（约 190s） |
| Rust | `cargo test --manifest-path src-tauri/codem-db/Cargo.toml`：**277 passed / 1 ignored / 0 failed** |
| `tsc` | 0 错误 |
| 上报点门禁 | 322 命中 = 322 登记，pending 0 |
| 文档门禁 | `npm run audit:docs` 通过（version=1.18.26） |

### 1.18.24 → 1.18.26 的关键变化

1. **会话 DisplayView 切换事实落库**：`session_display_fact` / `session_display_epoch`，无换段会话不再扫整条时间线；标记 `yes` 先于 switch marker，`no` 带 `verified_through`。
2. **存储错误静默聚合**：`<project>/.codem/logs/storage-errors.jsonl`，同指纹聚合；只有磁盘满/权限/DB 损坏等可操作错误提示一次；`WRITE_LOST` 不再被静默。
3. **5M / 20GB 首屏优化**：能力 seam 注册移出启动路径（原先单次 46.8s）；首次升级约 54s，热启动约 6.2s。
4. **右侧导航圆点**：点击统一交给 ChatPanel（虚拟列表 fallback + 百分比兜底）；折叠/虚拟卸载 turn 不再被跳过，按消息顺序给稳定位置。

### 当前仍未完成 / 下一步 P0

1. **完整会话 turn outline（导航点）**：当前导航点只覆盖主对话窗口内的 turn。比 200 条窗口更早的历史 turn 仍要等“加载更多历史”后才出现。DSH 的做法是宿主直接给完整 `turnOutline`（每 turn 一个固定间距 mark，含 unloaded），点击先加载再跳。Codem 下一步应补一个轻量 `turnOutline`（只取 user turn id/索引，不读正文），并让点击走按 id 加载，而不是把整份消息数组拉回主窗口。
2. **5M 首次升级启动 54s**：能 ready、无假失败、无 OOM，但冷库仍慢；热启动 6.2s 不能代表冷启动。需要继续分解首次启动的一次性整理/回填。
3. 其他 P1/P2 见 `09-CURRENT-STATE.md` 的 §5 / §8；不要重复已决定不做的项。

---

## 3. 架构约束（改存储/会话前必须知道）

- **JSONL 是消息权威副本**：`sessions/*.jsonl`；SQLite 是索引/投影。`sessions` 表不是消息正文唯一来源。
- **内容库/搜索库已拆**：主库 + `content/index.db` + `search/index.db`；content 迁移只做一次，search 回填后台分批。
- **任何会话都可能很大**：禁止 `listMessages(sessionId)` / `listTimelineMessages(sessionId)` / `getEventLog().readAll(sessionId)` 这类整会话数组读。用 `listMessagesPage` / `listTimelinePage` / `forEachEventPage` / `forEachSessionMessageBatch`。
- 页上限：`MAX_MESSAGE_PAGE_LIMIT = 500`；事件页 ≤500；16MiB 页字节上限。
- 主对话只保留 200 条窗口；完整历史走 `FullHistoryPanel` 分页，不是数据丢失。
- 裁剪只裁“日志里确实存在且耐久已标记”的 id；耐久事实是 `message_log_durable`。
- 事件日志有 `events_latest` / `events_page`，不要恢复 `readAll` 消费。
- 存储错误不要直接弹重复 toast：走 `quiet-log` + `writeLostError` / `WRITE_LOST`，可操作错误才提示一次。

---

## 4. 最近的关键判据

- `src/test/scrollbar-markers-layout.test.tsx`：SBM-1..6（导航点布局、点击、折叠 turn 仍有 6 个点）
- `src/test/display-state-fact.test.ts` / `display-state-hardening.test.ts`：unknown/no/yes、并发换段、删除、分叉、500k 页数
- `src/test/storage-quiet-log.test.ts` / `storage-write-lost-closure.test.ts`：静默日志、WRITE_LOST、去重、类扫描
- `src/test/context-history-*` / `session-log-*`：分页历史/日志
- Rust：`src-tauri/codem-db/tests/display_state.rs`、`engine`、`schema_columns`

---

## 5. 常用命令

```powershell
npx tsc --noEmit
npx vitest run
npx vitest run src/test/scrollbar-markers-layout.test.tsx
cargo test --manifest-path src-tauri/codem-db/Cargo.toml
node tools/audit/scan-report-sites.mjs --check
npm run audit:docs

# 构建（签名）
$env:TAURI_SIGNING_PRIVATE_KEY=(Get-Content .tauri\codem-updater.key -Raw).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD='dummy'
node node_modules\@tauri-apps\cli\tauri.js build --bundles nsis,msi
```

构建退出码 1 可能只是 stderr warning，以产物为准。

---

## 6. 绝对不要做

1. 不要用 goal mode / 自动续跑开发本仓库（用户 2026-10-15 明确禁止）；多步用 `todo_write`，一次做完。
2. 不要弱化完成门/回归门/验证门来让测试变绿；不要删除或跳过既有判据。
3. 不要整树 `git add -A` / `git stash` / `reset --hard`；只加显式路径。
4. 不要 `taskkill /IM codem.exe`；只按 PID 杀自己 spawn 的进程。
5. 不要把 `.preview-shot/`、`dist/`、`art/`、`prototype/` 带进提交。
6. 不要通读 `docs/PROJECT-GUIDE.md`；用 `09` 的当前快照。

---

## 7. 下一步修改计划的建议顺序

1. **P0 turnOutline**：新增轻量 outline 读取（分页，只取 user turn id/时间/索引），`ScrollbarMarkers` 按 outline 生成固定间距轨道，未加载 mark 可点击加载；判据要覆盖“200 条窗口外仍有导航点”。
2. **P0 5M 冷启动分解**：给 `App.tsx` 各 await 段加 performance.measure，找出首次升级 54s 的剩余大头；不要用跳过/阈值绕开。
3. **P1 会话删除/重建**：确认 display fact 与 tombstone 的级联在真实 5M 库上无误。
4. 其余按 `09` §8，先问用户再动产品取舍。
