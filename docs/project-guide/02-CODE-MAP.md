# 02 · 代码地图：目录、分层、core 子域

> 基线：1.18.37 ｜ 2026-12-31（按当前源码核对；目录/测试规模以 `09-CURRENT-STATE.md` 为准）｜ 所有路径相对仓库根 `C:\mimo-gui`
> 目的：让接手者 10 分钟内知道“东西在哪、改哪里、哪些文件别硬读”。

---

## 1. 顶层目录

```text
C:\mimo-gui\
├─ src\                     React 前端（含测试）
├─ src-tauri\               Tauri v2 / Rust + codem-db
├─ config\                  插件装配清单（codem.base.yml / codem.desktop.yml）
├─ tools\                   审计 / 变异 / 评测 / 发布 / UI 审计 / 维护 / 迁移 / 基准
├─ docs\                    文档（当前手册与历史稿分开）
├─ scripts\                 PowerShell / Node 运维脚本
├─ public\                  Vite 静态资源
├─ icos\、src-tauri\icons\  应用图标
├─ prototype\               **未跟踪**：Godot 2.5D 重制实验（shenman / wealth-island…）
├─ art\                     **未跟踪**：游戏美术源与 rebuild 数据
├─ .preview-shot\           **gitignored**：真机/评测/截图脚手架与产物
├─ node_modules\、dist\     依赖与构建产物
├─ mobile\                  Flutter 原生 Android 客户端（远程与本机模式）
├─ packages\ui\             桌面和 Web 端复用的界面组件/样式
├─ packages\host\           Android 本机 Host 协议、工具与存储
├─ android-shell\            独立 WebView 壳与设备验证脚本（非桌面 sidecar）
├─ package.json             scripts + 前端依赖（name=codem, version=1.18.37）
├─ AGENTS.md                仓库操作规程
├─ CHANGELOG.md             1.2 MB 版本说明（按版本 grep）
├─ README.md                产品介绍、安装与文档入口
├─ 项目功能树-全量.md        532 KB / 2779 条功能叶子（2026-09-09 生成）
└─ latest.json              更新器清单（版本以文件为准）
```

**注意**：`prototype/`、`art/`、`docs/ref-analysis/`、`.edge-ref-profile*/` 都是未跟踪内容。不要把“仓库根有什么”当成“产品包含什么”。

---

## 2. 前端 `src/` 结构

```text
src\
├─ main.tsx                 主窗入口：polyfill → 非阻塞材质提示 → App
├─ pet-main.tsx             宠物窗入口（独立轻量 bundle：React + PetWindowApp + pet-window.css）
├─ App.tsx                  应用外壳：Cordis 启动、DB 引导、布局、发送/流式/事件消费
├─ store.ts                 useAppStore：消息、流式缓冲、工具卡、状态
├─ styles.css               全局样式 + 设计令牌
├─ styles\                  skin-hub / skin-dream / codem-ui / notebook-workspace / task-center / pet-window
├─ components\              顶层组件与子目录；另见 chat/、workspace/
│  ├─ ui\                   原语：dialog / dropdown / popover / tooltip / switch / badge / card…
│  ├─ task-center\          TaskCenter + 8 Tab + IssueBoard/IssueCard/IssueDetailPanel
│  ├─ ppt\                  PPTAdapter / PPTEditor / SlideCanvas / PropertyPanel / EditorToolbar…
│  ├─ rich-content\         RichContent / CodeBlockView / MermaidCanvasView / ImagePreviewView…
│  ├─ plugin-market\        PluginMarketTab / DshExternalPluginsCard
│  └─ zvec\                 ZvecGrepMarketCard
├─ core\                    按职责分域；以当前源码目录为准（数量会变化）
├─ plugins\                 内置前端插件：monopoly-game、library-ops、shell-ops
├─ hooks\                   useDomainReady / useDismissableLayer / useRovingFocus / useWindowState…
├─ lib\                     1 个（轻量工具）
├─ stubs\                   process / buffer polyfill（浏览器环境）
├─ types\                   共享类型
├─ utils\                   file-mentions / auto-link-paths / file-link
├─ assets\                  logo 等
└─ test\                    行为判据与 fixtures；测试数字见 09
```

### 2.1 从入口读代码（按符号定位，不依赖旧行号）

| 任务 | 入口 → 下一层 |
|---|---|
| 启动、切换会话与发送 | `src/main.tsx` → `App.tsx` 的 `configureEngine`、`handleSend`、`runAgenticLoop`；项目会话 `core/store.ts`，消息 `store.ts` |
| 推理、工具与权限 | `core/llm/index.ts` 的 `LLMEngine.process` → `agentic-loop.ts` 的 `run` / `executeIteration` → `streaming-executor.ts` / `tool-pipeline.ts`；默认工具查 `tools.ts::createDefaultToolRegistry` |
| 模型与网络 | `core/model-config.ts`、`core/llm/provider.ts`；Weilai API 查 `core/provider/llm-weilaiapi-provider.ts`、`core/llm/weilaiapi-catalog.ts`、`weilai-transport.ts` → Rust `http_stream.rs` |
| 视图与设置 | `ChatPanel.tsx` / `InputArea.tsx` / `MessageBubble.tsx`；`SettingsPanel.tsx` 的 `activeTab` 与 `handleSave`；插件、MCP、技能走 `Sidebar.tsx` 的回调 |
| 会话历史 | `core/storage/message.ts`、`session-jsonl.ts`、`turn-outline.ts`、`display-state.ts`、`thread-history.ts`；模型视图另查 `core/context/context-view.ts` |
| 手机 | Flutter `mobile/lib/main.dart` → `state/app_state.dart` / `data/host_client.dart`；本机 `platform/local_host.dart` → Android `MainActivity.kt` → `LocalHostRuntime.java` / `HostSupervisor.java` → `packages/host/src/server.ts`；PC 走 `core/remote/gateway-engine.ts` |

---

## 3. `src/core/` 子域

> 按目录名检索模块职责。逐文件职责与依据见 [FILE-INVENTORY.md](FILE-INVENTORY.md)，使用 `npm run docs:sync` 生成、`npm run audit:docs` 检查漂移。

### 3.1 引擎 / Agent

| 目录 | 职责 | 关键文件 |
|---|---|---|
| `llm/` | Agent 主循环、工具、provider、流式、压缩、成本、多模态、缓存 | `agentic-loop.ts`、`index.ts`、`tools.ts`、`provider.ts`、`streaming-executor.ts`、`tool-pipeline.ts` |
| `agent/` | Agent 定义、协作模式（default/plan）、预设发现 | `agent.ts`、`preset-discovery.ts` |
| `agent-teams/` | 运行时多智能体团队（成员、任务、通信） | `engine.ts`、`tools.ts` |
| `subagent/` | 子代理运行时：启动/继续/中断/结算、进程内 provider | `runtime.ts`、`subagent-session.ts`、`spawn-in-process-provider.ts` |
| `squad/` | 团队模板（蓝图）：成员、派发、状态 | `squad.ts`、`squad-tools.ts` |
| `session/` | 跨会话委派/交接、后台执行器、消息总线、并发上限、空闲看门狗 | `executor.ts`、`orchestrator.ts`、`bus.ts`、`handover.ts` |
| `goal/` | 长程目标：规划、阶段验收、恢复与文档联动 | `runtime.ts`、`planner.ts`、`runner.ts`、`doc-sync.ts` |
| `context/` | 模型视图、换段、原话锚点、后台软压缩 | `context-view.ts`、`segment-switch.ts`、`session-brief.ts`、`background-compaction.ts` |
| `prompt/` | 系统提示构建、i18n 模板、分层指令、缓存边界 | `prompt.ts`、`i18n-templates.ts`、`instruction-layers.ts` |
| `provider/` | Cordis 服务提供者，含模型服务与各供应商适配插件 | `llm-provider.ts`、`llm-weilaiapi-provider.ts`、`agent-loop-provider.ts`、`storage-*` |
| `side-session/` | 侧会话（并行预览/隔离） | `side-session.ts` |
| `consumer/` | `tryGetCtx()` / `getCtxService()`：插件消费者取服务 | `index.ts` |

> `core/provider/` 负责 Cordis 服务装配，其中 `llm-*-provider.ts` 可注册具体供应商；模型协议和请求实现另查 `core/llm/provider.ts`，归属与选择查 `core/model-config.ts`。不要把 `core/llm/tools/` 当供应商目录。

### 3.2 存储 / 知识

| 目录 | 职责 | 关键文件 |
|---|---|---|
| `document/` | 项目文档上传、转录、检索、向量与台账 | `ingest-from-message.ts`、`pipeline.ts`、`ocr.ts`、`vector-index.ts` |
| `storage/` | 唯一存储抽象：Rust 端口、消息/会话/事件、设置、迁移、维护、附件、spill、凭据 | `rust-port.ts`、`message.ts`、`session.ts`、`event-log.ts`、`settings.ts`、`bootstrap.ts`、`maintenance.ts` |
| `memory/` | 记忆提取、分层检索、团队记忆、冲突合并、体检 | `memory.ts`、`candidate-merge.ts`、`pending-backlog.ts`、`checkup.ts` |
| `knowledge/` | 笔记本、来源、分块/嵌入、RAG、笔记/双链、图谱、闪卡、学习路径、PPT | `storage.ts`、`indexer.ts`、`retriever.ts`、`ppt-generator.ts` |
| `snapshot/` | 工作区快照与文件级记录 | `snapshot.ts` |
| `recovery/` | 中断恢复数据 | `recovery.ts` |

### 3.3 生态 / 扩展

| 目录 | 职责 | 关键文件 |
|---|---|---|
| `skill/` | 技能运行时：加载、安装、市场、注册表 | `skill.ts`、`installer.ts`、`skill-market-client.ts` |
| `skills/` | 内置技能资源（SKILL.md + 模板/HTML/字体） | 按技能名查 |
| `plugin-loader/` | 插件注册表、YAML 解析/装配、插件管理服务 | `builtin-registry.ts`、`yaml-loader.ts`、`plugin-manager-service.ts` |
| `plugin-market/` | DSH 插件市场目录、外部插件检查更新 | `dsh-market-catalog.ts`、`external-dsh-plugins.ts` |
| `mcp/` | MCP 服务器管理、目录、运行时桥 | `mcp.ts`、`mcp-registry-catalog.ts` |
| `slots/` | UI 槽位：single/list/keyed/chain + React bridge | `index.ts`、`SlotBridge.tsx`、`declare-slots.ts` |
| `ui-plugins/` | 内置 UI 插件包（sidebar/conversation/settings…） | `index.ts` |
| `cordis/` | 内置 Cordis DI 容器（Context/Fiber/Registry/Reflect） | `fiber.ts`、`registry.ts` |
| `dsh-compat/` | DSH 协议兼容别名（dshLlm/dshShell/dshFs/dshTools） | `index.ts` |
| `seam/` | Capability Seam：文件/Shell 能力的可替换边界 | `types.ts`、`local-fs-provider.ts`、`local-shell-provider.ts` |
| `portable-node/` | 可选运行时（如 zvec）的便携 Node 解析；与随包 CUA 独立 | `index.ts` |
| `zvec-grep/` | 语义检索（可选，zvec/embedding） | `service.ts`、`runtime.ts` |

### 3.4 安全 / 配置

| 目录 | 职责 | 关键文件 |
|---|---|---|
| `settings/` | 分层设置、UI 偏好、自定义 provider、导出脱敏 | `settings.ts`、`ui-preferences.ts`、`custom-provider.ts` |
| `security/` | 子进程环境策略与敏感读取 | `secret-env.ts`、`sensitive-read.ts` |
| `privacy/` | 出网数据策略 | `egress.ts` |
| `permission/` | 三档安全模式、审批 broker、bash 命令分析、权限规则 | `permission.ts`、`security-mode.ts`、`approval-broker.ts`、`bash-analyzer.ts` |
| `sandbox/` | 沙箱开关 / 允许目录判定（进程内 ACL 已删） | `sandbox-acl.ts` |
| `auth/` | MiMo 账号登录/凭据 | `mimo.ts` |
| `config/` | 分层配置加载（global/project/local） | `loader.ts` |

### 3.5 工程 / 集成

| 目录 | 职责 | 关键文件 |
|---|---|---|
| `project/` | 项目工作台：文件、存储、报告契约、协调者 | `files.ts`、`storage.ts`、`report-contract.ts`、`coordinator/*` |
| `environment/` | 工作树、文件变更追踪、git 提交、自定义操作 | `worktree-manager.ts`、`file-change-tracker.ts`、`git-commit-service.ts` |
| `cicd/` | GitHub Actions 流水线（只读/重跑） | `pipeline.ts` |
| `automation/` | 定时/文件监听触发器 | `automation-manager.ts` |
| `issue/` | 结构化任务（Issues） | `issue.ts`、`issue-tools.ts`、`issue-storage.ts` |
| `inbox/` | 全局通知聚合 | `inbox.ts`、`inbox-storage.ts` |
| `remote/` | 桌面网关、设备同步与 AA 数据面 | `desktop-engine.ts`、`gateway-engine.ts`、`gateway-sync.ts` |
| `wechat-bridge/` | 微信 ClawBot 桥（iLink） | `wechat-bridge.ts` |
| `computer-use/` | 旧电脑工具与模式闸门；Next 通过 MCP 接入 | `computer-use.ts`、`../mcp/dsh-cua.ts`、`../llm/tools/dsh-cua-tool.ts` |
| `hooks/` | 工具钩子（PreToolUse/PostToolUse） | `hook-manager.ts` |
| `js/` | JS VM / 远程运行时（run_code、workflow） | `js-vm.ts`、`js-remote-runtime.ts` |

### 3.6 可观测 / 韧性

| 目录 | 职责 |
|---|---|
| `telemetry/` | 事件遥测（turn/tool/错误） |
| `diagnostics/` | 渲染侧取证 |
| `heartbeat/` | 会话心跳/活动检测 |
| `retry/` | 统一重试执行器 |
| `update/` | 更新检查/下载进度/重试 |

### 3.7 UI 支撑 / 其它

| 目录 | 职责 |
|---|---|
| `theme/` | 三皮肤、主题、对比度、取色、外观档 |
| `ui/` | 纯 UI 逻辑：滚动图钉、边缘渐隐、diff 模型、roving focus、提示音、原生对话框 |
| `icons/` | 图标映射 |
| `i18n/` | 中英文案 |
| `shortcuts/` | 全局快捷键 |
| `pet/` | 桌面宠物：store、manager、市场 |
| `time/` | 本地时间唯一口径 |
| `utils/` | 凭据形状、字节、脱敏 |
| `boot/` | 材质提示、启动计时和内容迁移进度 |
| `persona/` | 人设卡 |

---

## 4. Rust 侧 `src-tauri/`

- `src/main.rs` → `src/lib.rs::run()` → `generate_handler!`：处理窗口、文件、进程、PTY、MCP、网络、托盘和诊断等；`child_job.rs` 管 Windows Job Object，`secret_env.rs` 管子进程环境。
- `src/storage.rs` → `codem-db/src/{lib,engine,repo,crud,migrate,schema,authorizer}.rs`；`sql/schema.sql` 是主库基础结构，`content.rs` / `search.rs` / `docs.rs` 对应 `sql/content.sql`、`search.sql`、`documents.sql`。消息权威日志另在渲染侧 `storage/session-jsonl.ts`。详见 06。
- `src/documents/`：文件摄取、抽取、PDF 渲染与 OCR 接口；`resources/pdfium/` 是运行资源。
- `src/phone/gateway/`：PC 远程入口；`phone/gateway_client.rs` 是设备同步出站桥；`phone/aa_*` 是账号通道；`src/ilink/` 是微信传输层。
- `src/http_stream.rs`：流式 HTTP 代理；`src/lib.rs::dsh_cua_mcp_info` 定位随包 `resources/dsh-cua/`。`legacy_cleanup.rs` 与 `core/storage/legacy-free-model.ts` 只负责移除 Our Free Model 后的升级清理。
- `src/secret.rs`（DPAPI）、`js_sandbox*.rs`（Boa）、`runtime_log.rs`、`crash_evidence.rs`；窗口、资源、权限与更新查 `tauri.conf.json`、`capabilities/default.json`。命令分组见 07。

---

## 5. 配置、工具、文档

### 5.1 `config/`

- `codem.base.yml`：插件声明（core / inject / when / config / disabled）。
- `codem.desktop.yml`：桌面覆盖层，禁用 host-webserver / api-gateway / CLI 等 Web 模式插件。

> **装配 ≠ 注册**：`builtin-registry.ts` 只填表；真正生效走 `mergeYamlEntries` → `loadFromEntries` → `ctx.plugin()`。详见 `03` §2。

### 5.2 `tools/`

| 目录 | 用途 |
|---|---|
| `audit/` | 结构审计：上报点、可达性、静默写、假成功、存储边界、schema parity、命令 parity、knip、覆盖率、颜色角色、控制字节… |
| `mutate/` | 变异波次与产物校验（`specs/*.json`、`check-artifacts.mjs`） |
| `eval/` | 评测口径：配对报告、去重、repo 任务臂、selftest/mutation |
| `release/` | 更新清单校验、发布 tag 校验 |
| `ui-audit/` | CSS 契约、未定义类名、样式字面量、动效令牌、文档令牌 |
| `maintenance/` | 清理开发产物 / 只读钻取 DB / 孤儿进程 |
| `migrate/` | 存储迁移计划/执行/校验/回滚提示 |
| `bench/` | DB 规模 / 内存基准 |
| `vendor/` | PDFium 获取与版本信息 |
| `preview/` | 预览/截图脚手架（部分产物 gitignored） |

### 5.3 `docs/`

- 具体跟踪文件用 `git ls-files docs` 查；本地材料不等于交付内容。
- **当前真源**：`docs/project-guide/`（本套）。
- **历史但仍有用**：`docs/HANDOVER-2026-10-17.md`（三条主动脉/陷阱）、`docs/RELEASE-GUIDE.md`、`docs/manuals/*`。
- **功能叶子库**：`docs/CODEM-FEATURES.md`、根目录 `项目功能树-全量.md`。
- **已过期**：`docs/PROJECT-GUIDE.md`（823 KB，状态停在 1.16.305）、`docs/GAP-LIST.md`（1.16.305）、`docs/TODO.md`、大量 `*-PLAN/GAP/AUDIT` 稿。
- **游戏/美术稿**：`docs/MONOPOLY-*`、`ART-*`、`board-*.png` 等，属未跟踪实验线，见 `10`。

---

## 6. “我要加/改 X，去哪？”

| 目标 | 主文件 | 必须同步 |
|---|---|---|
| 加一个 LLM 工具 | `core/llm/tools/<name>.ts` + `core/llm/tools.ts` 的 `createDefaultToolRegistry` | 并发白名单 `concurrency-policy.ts`；`outputSchema` + `renderOutput`；上报点登记；测试 |
| 加一个设置项 | `core/storage/settings.ts`（读写键） + `SettingsPanel.tsx` 对应分区 | 读写两侧、`SKEY-2`、保存走 `handleSave` |
| 加一个设置分区 | `SettingsPanel.tsx` 的联合类型 + 导航 + 搜索索引 + 渲染分支 | 含设备同步的导航、三皮肤、aria |
| 加一个 DB 表/列 | `src-tauri/codem-db/sql/schema.sql` + `migrations.json` + `schema.rs`（种子） | `tables.json`、`gen-schema-sql.mjs --check`、契约测试、迁移 |
| 加一个 Rust 命令 | `lib.rs`（或 phone/documents/storage 模块）的 `#[tauri::command]` + `generate_handler!` | 前端 `invoke` 参数、Rust 测试、`TAURI-ARITY` |
| 加一个 provider | `core/provider/*-provider.ts` + `config/codem.base.yml` | `builtin-registry.ts`、注入依赖、启停 |
| 加一个 UI 槽位 | `core/slots/declare-slots.ts` + 消费点 `SlotBridge` | 槽位契约、fallback、三皮肤 |
| 加一个服务 | `core/provider/<svc>-provider.ts` + YAML 条目 | 消费者 `getCtxService`、激活校验 |
| 加一个技能 | `core/skills/<name>/SKILL.md` 或用户技能目录 | `skills` 索引、market、`load_skill` |
| 加一个 MCP 能力 | `core/mcp/mcp.ts` + 设置面板 | 工具同步、资源同步、审批 |
| 改系统提示 | `core/prompt/prompt.ts` + `i18n-templates.ts` | 缓存边界、记忆段序、判据 `MEM-PLACE-*` |

---

## 7. 大文件怎么读（不要通读）

1. **先 grep 关键词**：`Select-String -Path <file> -Pattern '...'`，或 `grep` 工具。
2. **读文件头 80 行**：这些文件顶部通常有“为什么这样写”的长注释。
3. **按导出符号读**：`export function` / `export class` / `private async` 的骨架比正文更有用。
4. **优先读判据**：`src/test/*<关键词>*.test.ts` 常比实现更清楚地说明契约。
5. **看 git blame/log**：大段注释里的波次号可以 `git log --grep` 找到当时的事故记录。

改动大文件先确认调用者、行为判据和 UI 契约，避免无关重排。

---

## 8. 别沿用旧入口

- `ChatPanel.showWorkbench` 分屏状态与 `SpaceSwitcher` 组件已删除；`PanelSidebar` 中的 `Workbench` 是另一条入口。
- `needs_you_pending`、`agent_messages` 有写穿与重启回填，查 `needs-you-queue.ts` / `agent-message-queue.ts`，不是仅内存队列。
- 电脑远程用网关；`resources/host/web` 是静态 UI，不代表起桌面 Host。设备同步称网关提供端为 Host，别与 Android 本机宿主混淆。
- `src/core/provider/index.ts` 已在 1.16.321 删除；不要再找 `loadDefaultProviders`。
- 顶部页签栏已整体移除；终端在标题栏、性能在设置、文件/任务/CI-CD 在右侧抽屉（`bottom-tab-entries.ts:1-21`）。

---

## 9. 命名与目录约定

- **`core/` 不依赖 React**（除 `slots/SlotBridge.tsx`、`ui-plugins` 等明确 UI 包）；组件只通过 `core` 的服务/端口访问后端。
- **`provider/` = Cordis 服务提供者**；**`llm/provider.ts` = 模型供应商**。两者不是一个概念。
- **`storage/` 是唯一数据访问层**：组件/引擎不要直接 `invoke("storage_invoke")`；走 `storage/*` 的语义函数。
- **`tools/` 不是产品代码**：审计/变异/评测/发布脚本，改动不影响安装包，但门禁依赖它们。
- **`src/test/` 是判据**：不是“可选测试”；新增行为必须有对应用例。
- **`src/plugins/` 是内置插件**：`monopoly-game` / `library-ops` / `shell-ops`；与 `config/codem.base.yml` 的插件不是同一层（前者是前端功能包，后者是 Cordis 服务装配）。
