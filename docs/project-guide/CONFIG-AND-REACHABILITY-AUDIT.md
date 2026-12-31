# 配置、可达性与重复实现审计

> 取证日期：2026-12-31。范围是配置/功能可达性、knip 差集与一方生产代码重复扫描。未运行全量测试/构建、真实库或外部服务。源码审计不是用户界面逐项验收。

## 1. 结论摘要

- 设置系统不是单一入口：普通设置写 DB `codem-settings`；分层设置另读 `~/.codem/settings.json`、项目 `.codem/settings.json`、`.codem/settings.local.json`；策略 `codem-policy` 从 DB 读。普通设置保存有写入确认，文件分层配置只在 Layered Settings 路径装载。
- Cordis 装配分 base YAML、desktop overlay、registry 映射和 UI 插件独立清单。注册、YAML 条目、插件管理器开关是不同事实，不可由缺一个入口直接判死。
- localStorage 有缓存/镜像、独立功能数据与遗留迁移数据。插件禁用列表明确 DB 权威、localStorage 镜像兼容；窗口/主题键是镜像；游戏/团队/布局等属于各自功能。未见统一迁移需求证据。
- OFM 已移除；升级清理器是迁移任务。Host 桌面 sidecar 已退役，但 Host 仍服务 Android 本机模式。两者是退役/平台取舍，不是“整个目录全死”。
- `knip-gate` 初测：exports 79/46、types 36/30、duplicates 9/9；文件/依赖类必须为零的项目均为 0。对 2026-11-21 历史提交 `aec71383` 用其源码快照复跑 Knip，得到 exports 46、types 30、duplicates 9；逐项 diff 确认本次增长是 33 个 exports 与 6 个 types，没有历史项消失。**未抬基线。**
- 最终指定文件 `git diff --unified=0` 实测 **19 文件、39 个具名导出收窄或删除**（22 const、11 function、3 interface、3 type）。按全仓搜索及无调用/无变异引用证据，实际删除其中 **6 个无消费者纯函数**（时间回退 getter、两个文档判断 helper、三个 quiet-log getter）和 **2 个无消费者常量**（价格日期、Weilai ID 派生列表），同步删除只供旧getter读取的 `lastFallbackReasons` Map及其维护。时间fallback原因继续通过 `onFallbackReason` 回调交给调用方。字段结构及三个测试消费的变更窗口常量保留。`tsc --noEmit` 与knip均通过，最终46 / 30 / 9，与历史基线相同。
- 一方生产源码 jscpd（不含 tests、参考项目、`.preview-shot`、skill 资源脚本；配置 `maxLines` 从默认 500 扩到 100000）扫描 1051 个源码，323652 行、398 个重复簇、4964 重复行（1.53%）。JSON/HTML 报告在忽略产物 `jscpd-report/prod-all/`；初始 knip 输出和原始 JSON 也在 `jscpd-report/`。报告本身不入库。

## 2. 配置与运维矩阵

| 面域 | 来源/优先级/装配 | 用户运维能力 | 证据与结论 |
|---|---|---|---|
| 普通应用设置 | `SettingsPanel` 以 `codem-settings` 等 DB 键为真源；credentials 经 provider 设置面板保存。 | 设置 UI；`handleSave` 等待 `flushSettingsWrites`，失败显示“未确认保存”。 | `src/components/SettingsPanel.tsx:550-621`；Provider 入口 `:2192-2247`。 |
| 分层 settings | 来源类型有 default/local/project/user/flag/policy/cli；文件层级在 manager 初始化；policy 是 DB `codem-policy`，不是文件。 | Layered Settings 有 `loadAll()` 路径；类型声明本身不代表每种来源可在常规设置 UI 编辑，也不证明 CLI/flag 生产注入路径。 | `src/core/settings/settings.ts:6-24,287-343`；`src/components/LayeredSettingsPanel.tsx:68-95`。 |
| 事件归档策略 | 既有DB键 `codem-event-retention`，维护与界面复用 `readEventRetentionConfig` / `setEventRetentionConfig`。 | 设置→高级→事件归档，可配置启用与保留天数，写队列确认后显示已保存。 | 本轮补齐的运维入口，失败保留可重试状态，核心语义事件保留策略独立生效。 |
| Cordis 插件装配 | `codem.base.yml` + `codem.desktop.yml` → `mergeYamlEntries` → platform/disabled 过滤 → registry 查找 → `ctx.plugin()`。 | 基本属于打包/应用模式配置；普通用户插件开关另走 PluginManagerService。 | `config/codem.base.yml:17-115`；`config/codem.desktop.yml:8-35`；`src/core/plugin-loader/yaml-loader.ts:593-706`。 |
| UI 插件装配 | UI 插件有 `loadUIPlugins()` 清单，与非 UI 插件 base YAML 不同。`ui-game` 是插件管理器的开关记录，实际游戏由 App 显隐。 | 插件启停 UI，但对部分 UI 插件是侧向 gating，不等于 Cordis YAML 装配。 | `src/core/plugin-loader/builtin-registry.ts:501-511`。 |
| 禁用插件状态 | DB 列表权威，localStorage 是旧消费者镜像；DB 无值才迁移镜像，首次运行播种默认值。 | PluginManager 可开关并持久化；不应把 DB+镜像认作两个同级设置源。 | `src/core/session/preferences.ts:94-163`；`src/core/plugin-loader/plugin-manager-service.ts:468-511`。 |
| localStorage 其他用途 | 窗口/主题镜像；输入历史、导航 pin、团队状态、游戏存档、Library Ops 设置、恢复数据等。 | 分散于不同子功能；“在 localStorage”不代表不可维护或都应搬 DB。 | 例 `src/core/settings/ui-preferences.ts:65-71`、`src/core/nav-pins.ts:25-51`、`src/core/provider/agent-teams-service.ts:130-192`、`src/plugins/monopoly-game/engine/SaveLoadSystem.ts:66-97`、`src/plugins/library-ops/store.ts:112-168`。 |
| 环境变量 / 文件 | shell-ops bash/pwsh 路径、部署指令、Rust 数据根、PDFium 等为部署/宿主输入；生产构建对部分 Node `process.env` 有静态替换。 | 多为部署/开发运维，不是应用设置页；必须逐变量追踪生产注入路径。 | `src/plugins/shell-ops/policy.ts:111-119`、`src/core/prompt/instruction-layers.ts:65,128,202`、`src-tauri/src/storage.rs:551-591`、`src/stubs/process-polyfill.ts:18-39`。 |
| 平台条件 | YAML `when` 支持平台比较；`pwsh-local`/`shell-ops` Windows 条件；其它模块探测 Tauri/平台能力。 | 产品多宿主适配边界；不是重复实现的充分证据。 | `config/codem.base.yml:80-97`、`src/core/plugin-loader/yaml-loader.ts:212-243`、`src/core/plugin-loader/builtin-registry.ts:519-525`。 |
| OFM | 插件实现已移除；升级迁移清理旧进程/扩展目录/设置/模型方案引用。 | 不是当前可配置能力；清理代码必须保留到旧数据迁移完备。 | `src/core/storage/legacy-free-model.ts:1-19`、`src/core/storage/migration.ts:219-220`、`docs/project-guide/00-AGENT-HANDBOOK.md:137`。 |
| Host / PC Remote | 桌面 Host sidecar 退役，PC remote 走桌面 gateway；Android 本机模式仍有独立 Host。Desktop YAML 禁用 Host web/CLI 服务。 | 是平台/产品边界，不应建议移除 Android Host。 | `docs/project-guide/00-AGENT-HANDBOOK.md:67-71`、`docs/project-guide/04-FEATURE-MODULES.md:256-271`、`config/codem.desktop.yml:33-35`。 |

## 3. Knip 差集与 39 项可见性收窄处置

本轮的旧基线对比来自 `aec71383` 的源码归档，不是先前数字推断：旧版 46 exports / 30 types / 9 duplicate；当前初测 79 / 36 / 9。表列 33 个值/函数改为模块内声明，另 6 个 type 在 §3.2 列出；8 个无消费者声明后来实际删除（已注明）。

### 3.1 已收窄的 33 个值/函数导出

均在 `src/` 内无跨文件生产调用、无测试调用，也无 registry/YAML/动态公开入口证据；模块仍保留内部实现及使用：

| 路径 | 收窄导出 | 位置（改前） | 本地使用/证据 |
|---|---|---:|---|
| `src/core/context/background-compaction.ts` | `BACKGROUND_COMPACTION_LEAD_RATIO`, `BACKGROUND_COMPACTION_MIN_SOFT_RATIO` | 27, 30 | 内部软水位计算 line 53；仅内部用。 |
| `src/core/context/session-brief.ts` | `SESSION_BRIEF_VERSION`, `SESSION_BRIEF_STORAGE_PREFIX`, `SESSION_BRIEF_ENTRY_MAX_CHARS`, `SESSION_BRIEF_MAX_CONSTRAINTS` | 34, 36, 38, 40 | 内部 storage key、版本/截断/约束逻辑 lines 54-167；测试只 import prompt max chars 与 capture API，未引用这 4 项。prefix 注释称诊断导出，但全仓无消费者，按 lead 决策收窄。 |
| `src/core/llm/time-context.ts` | `lastTimeContextFallbackReason` | 242 | 删除 getter，并删除仅供该 getter、现无读取方的 `lastFallbackReasons` Map 写入/清理；fallback 原因仍通过调用方的 `onFallbackReason` 回调报告。 |
| `src/core/llm/change-scope.ts` | `isScratchPath`, `looksLikeDocumentBuildScriptText`, `isHelperCodePath`, `looksLikeDocumentContinuation`, `requiresDocumentCheck` | 182, 197, 234, 298, 464 | 保留前三项（同文件 237、410、378/400 有使用）；删除后两项（无调用）。主分类函数继续直接使用文档续写规则。 |
| `src/core/llm/model-output-limit.ts` | `CODEM_SETTINGS_KEY` | 13 | 内部 `getSettingJSON` 使用 line 36；无外部 consumer。 |
| `src/core/llm/context-window.ts` | `contextWindowMessageChars` | 131 | 内部预算函数使用 line 137、195、203；外部没有引用。 |
| `src/core/llm/request-image-budget.ts` | `REQUEST_IMAGE_BUDGET` | 19 | `applyRequestImageBudget` 内部默认值 lines 52-53；未见外部直接消费。 |
| `src/core/llm/weilaiapi-catalog.ts` | `WEILAIAPI_ANTHROPIC_MODELS`, `WEILAIAPI_DEEPSEEK_MODELS`, `WEILAIAPI_PROVIDER_IDS` | 136, 137, 162 | 保留两个 model lists（`WEILAIAPI_CHANNELS` 155-156 使用）；删除无消费的派生 `WEILAIAPI_PROVIDER_IDS`。渠道/模型仍经 Channels 与目录测试使用。 |
| `src/core/llm/aicodewith-prices.ts` | `AICODEWITH_PRICES_AS_OF` | 17 | 价格日期常量无任何消费，已删除；保留模型价格表与来源说明。 |
| `src/core/storage/context-history.ts` | `CONTEXT_HISTORY_COMPAT_WINDOW` | 44 | 同文件兼容读取默认值 lines 130-132；无外部消费。 |
| `src/core/storage/thread-history.ts` | `TIMELINE_PAGE_LIMIT` | 51 | 同文件两处分页调用 lines 73、464；无外部消费。 |
| `src/core/storage/display-state.ts` | `normalizeStoredEpoch` | 109 | 同模块读取/规范化缓存 line 245；无外部调用。 |
| `src/core/storage/memory-extraction-source.ts` | `EXTRACTION_SOURCE_MAX_MESSAGES`, `EXTRACTION_SOURCE_MAX_CHARS` | 26, 28 | 同模块 options 默认值 lines 65-69；无外部消费。 |
| `src/core/storage/quiet-log.ts` | `DEFAULT_NOTIFY_WINDOW_MS`, `getQuietStorageLogContext`, `getQuietStorageFailure`, `getQuietStorageNotifyWindowMs` | 212, 319, 838, 904 | 保留通知窗口默认值（内部初始化/重置 lines 267,874）；删除三个无消费者诊断 getter。测试使用复数 `getQuietStorageFailures`，未动。 |
| `src/core/theme/ui-scale.ts` | `UI_ZOOM_BASE_WIDTH`, `UI_ZOOM_UPSCALE_FROM`, `UI_ZOOM_MAX` | 8-10 | `getUiZoomScale` 内部使用 lines 12-15；外部使用函数，不依赖阈值常量。 |
| `src/core/ui/virtual-window.ts` | `MESSAGE_BLOCK_MIN_HEIGHT`, `MESSAGE_BLOCK_MAX_HEIGHT` | 27-28 | 同模块估算使用 line 52+；外部消费测量/估算 API，不需直接阈值。 |

范围内共19文件、39个export收窄或删除。已删无消费者的6个函数、2个常量，`lastFallbackReasons`随唯一无用getter一并移除。其余声明因仍在模块内使用，保留实现。精确符号在 `src`、`packages`、`tools` 均无外部引用，这8个删除项亦无变异依赖。三个window常量和 `familyFilter` 属旧基线存量。

### 3.2 收窄的 6 个类型名与保留的测试契约

六个类型名在 `src/`、`packages/`、`tools/` 未见跨文件直接引用。类型用于同文件其他导出接口的结构，不要求另行导出其名称。调用者仍能通过外层接口得到原字段类型；仓外若直接按名导入内部源码则不兼容。本轮未动外层接口与三个测试契约常量。

| 路径 | 名称 | 证据与处置 |
|---|---|---|
| `src/core/llm/context-window.ts:70` | `ContextWindowPageOptions` | 收窄；`ContextWindowPageReader` 第二参数（80）结构不变。 |
| `src/core/storage/display-state.ts:44` | `DisplaySwitchState` | 收窄；`SessionDisplayFacts.hasSwitch`（52）仍为同一联合类型。 |
| `src/core/storage/rust-port.ts:1861,1867` | `MessagesPageItem`, `MessagesPageToolCall` | 收窄；`MessagesPage.items`（1884）及嵌套 `tool_calls`（1863）结构不变。 |
| `src/core/llm/cost-tracker.ts:158` | `BudgetScope` | 收窄；`BudgetViolation.scope`（162）类型不变。 |
| `src/core/storage/persist-alert-gate.ts:26` | `PersistAlertDecision` | 收窄；`PersistAlertGateResult.decision`（44）类型不变。 |
| `src/core/storage/file-change-storage.ts:100,108,119` | 三个 `TURN_FILE_CHANGE_WINDOW_*` 常量 | `src/test/turn-file-change-window.test.ts:173-453` 直接消费；列清单是与 rust-port 投影列的同源契约检查。明确不改。 |

**补充核验：**`familyFilter` 仍是本模块内部使用的导出（`src/core/llm/task-keyword-search.ts:832` 定义、867 调用）；它和三个 `TURN_FILE_CHANGE_WINDOW_*` 都是旧基线的存量，未改动。

### 3.3 最终静态门禁状态

- `node node_modules/typescript/bin/tsc --noEmit`：成功、无输出。
- `node tools/audit/knip-gate.mjs`：退出 0。`files/unlisted/binaries/unresolved/dependencies/devDependencies = 0`；exports `46/46`；duplicates `9/9`；types `30/30`。原始结果见 `jscpd-report/knip-gate.log`；最终结果见 `jscpd-report/knip-final.log`。
- 定向测试通过：`change-scope.test.ts`、`time-context-fallback.test.ts`、`weilaiapi-catalog.test.ts`、`cost-tracker-aicodewith.test.ts`、`storage-quiet-log.test.ts`，共 5 文件 / 60 用例。
- 未改 `knip-baseline.json`、`knip.json` 或检测脚本，也没有新增白名单。指定源码 `git diff --check` 通过。

## 4. reachability / 死功能证据分级

- Reachability 门禁只证明静态不可达集合必须在白名单，白名单本身也检查过期；测试含活 `MessageBubble` 与死 `MessageActions` 两个可信度对照。见 `src/test/reachability-gate.test.ts:37-65`。
- 已登记真正未接线项：`MessageActions.tsx`（共享 `packages/ui` 已有气泡工具栏；旧组件留历史）、`RegenerateModelPopover.tsx`（缺少宿主）、`file-edit-capture.ts`（E1/E2 前置能力，事件时序阻塞）。见 `tools/audit/reachability-allowlist.json:4-6,30`。应列为删除/接线候选，不直接删除。
- 白名单中 barrel、测试缝、build alias、技能脚本、插件入口等条目是静态扫描盲区/独立入口；不可达不等于产品死功能。Knip 对 exported API 的数量是棘轮发现，不代表每个 export 是应删对象。
- `SpaceSwitcher`/Workbench、GoalBar 等旧功能不可达线索在 `docs/project-guide/02-CODE-MAP.md:289-299` / `04-FEATURE-MODULES.md:352-363`，本轮未重验 UI 宿主，作为历史已知候选引用，不升级为新确认结论。

## 5. jscpd 重复簇与候选

报告范围排除了测试、参考项目、`.preview-shot` 与第三方资源，保留项目源码；console 初扫发现 TSX 44、TS 84、JS 1 簇（默认 500 行上限）。扩到 100000 行后落 JSON 的完整扫共 398 簇、4964 行重复（1.53%）。下列是优先人工审查候选，不等于已确认可删除：

| 两端位置 | 报告长度 | 初步分类 |
|---|---:|---|
| `src/core/plugin-loader/yaml-loader.ts:299-399` 与 `:637-737` | 101 | 解析/装配路径相似，最大重复簇。需检查错误报告/side effect/插件 fiber 注册语义，两路径可能是测试解析与生产装配不同契约。 |
| `src/plugins/library-ops/components/library/LibraryScene.tsx:193+` 与 `PixelLibraryScene.tsx:371+` | 76 | 同插件两渲染视图；候选抽共享纯布局/scene model，避免删掉渲染差异。 |
| `src/core/subagent/runtime.ts:537+` 与 `:727+` | 70 | 同文件重复流程；候选抽公共状态/settlement helper，先确认分支语义差别。 |
| `src/core/storage/rust-port.ts:1371+` 与 `:2134+` | 64 | 存储适配重复，须确认不同 repo 类型/读取写入边界，不可整块合并。 |
| `src/core/skill/skill-market-client.ts:2299+` 与 `:3252+` | 53 | 市场安装/升级处理相似；优先查错误/确认步骤与来源策略。 |
| `src/core/llm/tools.ts:733+` 与 `:947+` | 39 | 工具注册/创建辅助重复。 |
| `src/components/DocxViewer.tsx:134-174` ↔ `PdfViewer.tsx:210-252`，且与 SourceViewer 多处重合 | 6-15 | Viewer 加载/错误/空态 UI 共用候选；各自 renderer/文件类型仍应独立。 |
| `src/components/HeartbeatMonitor.tsx:151-161,226-234,256-262,300-305` ↔ `RetryConfigPanel.tsx` 同类位置 / `PromptDebugger.tsx:127-141` | 6-11 | Settings card 状态/提示块重复；可考虑呈现原语，非功能删除。 |
| `src/core/llm/dynamic-plugin-tools.ts:90-102` ↔ `:145-157,187-203,233-248` | 13+ | 多个 dynamic tool 操作共用防护/参数整理模式，候选小 helper。 |
| `src/core/llm/tools/run-code.ts:54-69` ↔ `src/core/llm/workflow-engine.ts:56-78` | 16-23 | 两个 SDK 的接口描述同形；workflow 有 spawn/wait，功能不同，不建议删接口；可共用类型/contract。 |
| `src/core/portable-node/index.ts:55-75` ↔ 原 `src/core/zvec-grep/service.ts:55-75` | 21 | 已核对深度、目录失败、大小写及首个命中语义一致。zvec四条路径改为复用findPortableNode，重复函数已删除，定向21项通过并有变异证据。 |
| `src/core/provider/cordis-client-runner-provider.ts:7-15` ↔ `cordis-host-runner-provider.ts:7-15` | 9 | 确实同形但服务名/语义不同；可共用 runner factory；保留不同 provider 暴露名。 |
| `src/core/provider/subagent-fork-in-process-provider.ts:28-49` ↔ `subagent-spawn-in-process-provider.ts:20-41` | 22 | 两种启动方式有真实契约差异；适合抽共用 plumbing，不可把 fork/spawn 合并成一种功能。 |
| `src/core/remote/aa-protocol-ids.ts:59-81` ↔ `dsh-selection-id.ts:42-58` | 23 | ID 编码/规范化相似；需确认协议/兼容性不同再抽公用低层 codec。 |
| `src/core/remote/gateway-sync-host.ts:98-114` ↔ `src/core/storage/sync-local-store.ts:65-81` | 17 | 同步桥逻辑可能双写；候选检查事务/不同宿主语义，才是较强重复去重对象。 |
| `src/core/knowledge/chunker.ts:74+` ↔ `local-embedding.ts:286+` | 31 | 仅部分片段，可能通用切块/字符裁剪；需确认 token/Unicode 口径。 |
| `src/core/memory/similarity.ts:229-332` ↔ `:355-454` | 多段 6-20 | 同文件不同模式的相似度计算重复；函数/参数的可选边界可能不同。 |
| `src/core/llm/tools/github-tool.ts:87-134` | 三段 12 行 | 多个 Github 子操作重复参数/请求构造；可抽公共 request helper。 |
| `src/core/llm/agentic-loop.ts:3690+` ↔ `:5998+` | 33 | 大循环局部路径相似；需特别谨慎，分支结算语义不同的风险高。 |
| task-center Tabs（`InboxTab.tsx`, `OverviewTab.tsx`, `IssuesTab.tsx`, `DelegationTab.tsx`, `SubagentsTab.tsx`） | 多段 6-16 | 列表空态/状态卡重复，可抽呈现组件，业务映射保留。 |

**重复扫描范围说明：**第一次扩展扫误含 `android-shell/*.mjs` spike/研究脚本，报告 200 簇；它们不是一方产品运行源码，故最终报告用明确生产目录 `src/`、`packages/{host,ui,protocol,agent}/src` 扫描，不计 spike 脚本。报告原始 jscpd JSON 有 `sources=1051`，含 5MB 文件上限内的项目生产文件。全部报告被根 `.gitignore:181-183` 忽略。

## 6. 审计启动时的文档差异与设计取舍

- 已复核本轮并行文档修订：`docs/project-guide/04-FEATURE-MODULES.md:3,344` 已更新至 1.18.36，标明 OFM 已移除，保留升级清理。
- `docs/project-guide/02-CODE-MAP.md:3,266` 已修正旧版本基线及两队列“仅内存”的旧说法；其部分文件清单/LOC 仍属导航估计，不当作构建输入或死代码证据。
- `docs/project-guide/06-DATA-STORAGE.md:82` 已将旧 OFM 目录标记为遗留清理对象，不再列作有效配置位置。
- Host/Android 与 PC gateway 的分工在 handbook/04 §12 已明确；“Host 桌面禁用”是 desktop target 配置，不支持推断 Host 全功能死。
- localStorage 多介质是缓存/兼容和子功能自治设计；base+desktop YAML 与 UI 插件独立加载是装配模型设计。单纯追求统一存储/单入口会引入迁移与能力边界风险，非本轮建议。
