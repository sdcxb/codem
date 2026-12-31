# 01 · 产品总览：Codem 是什么、能做什么、边界在哪

> 基线：1.18.37 ｜ 2026-12-31（按当前源码核对；运行/测试证据见 `09-CURRENT-STATE.md`）
> 本文回答“产品层”的问题；实现细节见 `02`–`08`，当前状态见 `09`。
> 本轮源码修复与验证范围另见 [`TECHNICAL-DEBT-AUDIT.md`](TECHNICAL-DEBT-AUDIT.md)；该报告明确区分定向判据与尚未完成的集成验证。

---

## 1. 一句话

**Codem 是一个 Windows 优先的桌面 AI 编程助手**：把「对话 → 计划 → 工具调用（读写文件 / 跑命令 / 终端 / 浏览器）→ 验证」整条 Agent 循环做成图形界面，对标 Codex / Claude Code / DeepSeek Harness（DSH）。

- 产品名：**Codem**（包名 `com.codem.app`）
- 仓库：`github.com/sdcxb/codem`，主分支 `master`
- 技术形态：**Tauri v2（Rust）+ React 18 + TypeScript**，WebView2 渲染，SQLite（WAL）本地存储
- 分发：NSIS `.exe` + WiX `.msi`，GitHub Releases + minisign 自动更新
- 作者自述：十年没敲代码、全程用 Codem / MiMoCode 自己开发自己 ⇒ 仓库里大量中文注释在解释“为什么”，改动前先读注释

---

## 2. 目标用户与典型场景

**目标用户**

- 单人开发者、小团队中的“全栈/独立开发者”；
- 希望把代码、密钥、会话留在本机，不接受把仓库整体交给云端 Agent；
- 需要长任务、跨天任务、多任务并行，但不想自己当“人肉调度器”。

**典型场景**

| 场景 | Codem 的做法 |
|---|---|
| 让 AI 改一个真实仓库的 bug | 对话 → 计划 → `read/grep/glob` 侦查 → `edit/write` → `bash` 跑测试 → 收尾门禁 |
| 长会话上下文不够 | 水位监测 → 工具输出/参数折叠 → 后台软压缩或前台检查点 → 原文仍可回查，长轮受预算限制 |
| 拆成多个并行任务 | 项目工作台：协调者会话 + 并行 thread + 独立 git worktree + `project_report` 证据 |
| 把重复工作自动化 | 任务中心：定时/文件监听触发器、Issues、看板、收件箱、团队模板 |
| 在手机/微信上继续 | **桌面远程网关**（一次性配对码或符合条件的 Tailscale Serve 身份）：手机直接看/操作桌面自己的项目、会话与历史，数据仍由桌面拥有；Android 手机也可用**本机模式**跑自己的 Host 与数据；Agents Anywhere（登录后在它的应用里操作桌面会话）；微信走 ClawBot 桥 |
| 让 AI 用外部能力 | MCP 服务器、技能（SKILL.md）、插件（Cordis/YAML 装配）、CodeGraph、语义检索 |
| 做演示/文档 | 内置 PPT 生成与编辑器、知识笔记本（NotebookLM 风格）、富内容渲染 |
| 摸鱼 | 桌面宠物（独立窗口、精灵动画、市场）、三套皮肤；大富翁插件刻意无入口 |

**非目标（至少当前版本）**

- 云端沙箱 / 云端长跑 / 多用户团队权限；
- PR 自动创建、CI 自动修复、review 评论自动处理（PR/CI 只读）；
- 把所有会话强制纳入“项目协调者”；
- 用提示词替代结构（本项目的明确工程取向）。

---

## 3. 差异化（相对通用 CLI Agent）

1. **本地优先**：会话、附件、索引、密钥都在本机；数据库是自研 Rust SQLite 引擎（WAL、单写者、类型化仓储、不接受裸 SQL）。
2. **图形化 Agent 循环**：计划步骤、工具卡、Diff、审批、上下文水位、轨迹、任务中心都是可见的；不是“黑盒流式文本”。
3. **项目工作台**：协调者 + thread + worktree + 可重验 gate，混合模式（普通会话仍可用）。
4. **插件/技能/MCP 三层扩展**：Cordis 依赖注入 + YAML 装配清单 + UI 槽位；技能是文件系统里的 `SKILL.md`。
5. **长会话工程**：按距离分档压缩、工具结果/参数折叠、前缀缓存稳定性、原始 token 水位。
6. **可核查的工程纪律**：判据 + 变异 + 真机取证 + 结构审计 + 评测对照；发布说明面向用户、不写内部编号。
7. **桌面集成**：托盘、宠物窗、Mica/Acrylic 材质、终端 PTY、浏览器窗口、系统通知。

---

## 4. 能力地图（16 个域）

> 成熟度仅作导航：**稳定**指常规路径，**可用**指有入口但边界明确，**受限**依赖外部条件，**实验**指入口或稳定性未收口。实际验证范围见 09；不能据此推断本轮已做真机或模型测试。

| # | 域 | 关键能力 | 成熟度 |
|---|---|---|---|
| 1 | 对话与 Agent 循环 | 流式、推理、工具调用、计划步骤、引导（运行中追加）、中止/重试、收尾门禁 | 稳定 |
| 2 | 工具系统 | 文件读写/编辑、glob/grep、bash/PowerShell、终端、LSP、web 搜索/抓取、MCP、子代理、任务、文档检索、present 交付卡、技能、PPT、浏览器、GitHub、Figma、图片/TTS、run_code | 稳定（部分工具默认关闭/延迟加载） |
| 3 | 模型与供应商 | MiMo、OpenAI、Anthropic、DeepSeek、Moonshot、Gemini、Ollama、AI Code With、自定义 OpenAI 兼容、Weilai API 六组独立 Key | 可用；Weilai 按各组 Key 获取模型目录，依赖上游可用性 |
| 4 | 上下文与记忆 | token 预算、水位、折叠、压缩、前缀缓存、平台/项目/会话记忆、团队记忆、记忆体检、Session Brief | 稳定；自动压缩真机边界见 `09` |
| 5 | 技能 / 插件 / MCP | 技能市场与安装、Cordis 插件、YAML 装配、UI 槽位、MCP 市场/运行时、CodeGraph、zvec-grep | 稳定（生态质量参差） |
| 6 | 知识笔记本 | 笔记本、来源、分块/向量索引、RAG、笔记/双链、知识图谱、闪卡（SM-2）、学习路径、导出 | 可用 |
| 7 | 任务与自动化 | 任务中心、委派、子智能体、自动化触发器、Issues、看板、收件箱、长程目标（阶段计划、验收、恢复）、团队模板 | 可用 |
| 8 | 多智能体 | 子代理（后台、可继续）、跨会话委派/交接、Agent Teams、Squad 模板 | 可用；真实模型并发稳定性未证明 |
| 9 | 项目工作台 | 协调者、thread、worktree、`project_report`、gate 重验、Overview、审批、项目记忆/指令、PR/CI 只读 | 可用（MVP）；真实模型 3 并发未证明 |
| 10 | Git / 工作树 / CI-CD | Git 面板、分支、worktree 创建/合并/冲突选边、回合级文件变更、Actions 只读/重跑 | 可用；合并冲突无逐文件 UI |
| 11 | 安全与权限 | 三档安全模式（ask/auto/full）、审批、受保护路径、沙箱模式（工作区/允许目录）、DSH 风格 `dsh1:` 凭据封存、导出脱敏 | 可用；命令执行与写文件是两套边界 |
| 12 | 连接与远程 | **桌面远程网关**（PC 远程唯一入口）、**Android 本机模式**（手机自己的 Host/数据/项目）、Agents Anywhere、微信 ClawBot、随包 DSH Computer Use（Next）、浏览器自动化；旧 LAN 扫码配对与桌面 Host sidecar 已删除 | 可用但环境依赖强；CUA 仍受权限/模式/审批闸门约束 |
| 13 | UI/UX 与个性化 | 三皮肤（default/hub/dream）、24 个设置分区（含设备同步）、命令面板、@提及、/命令、Diff、图片画廊、边缘渐隐、提示音、桌面宠物 | 稳定 |
| 14 | 内容生产 | PPT 生成/编辑/放映、PDF/DOCX/XLSX/图片/视频查看、Mermaid/KaTeX/Shiki 渲染 | 可用 |
| 15 | 可观测与运维 | 用量/成本、遥测、轨迹、性能面板、恢复、心跳、重试、日志、崩溃取证、更新器 | 可用 |
| 16 | 内置游戏 / 重制实验 | 大富翁 Phaser 插件（5 地图）、Godot 2.5D 财富岛原型 | 实验（插件刻意无入口；Godot 未接主应用） |

> 当前功能入口、文档检索及设备同步的边界见 `04-FEATURE-MODULES.md`。`docs/CODEM-FEATURES.md` 属历史快照（2779 条，2026-09-09/10-22 生成），不能作为当前可用项清单。

---

## 5. 架构一图

```text
┌─────────────────────────────────────────────────────────────────────┐
│ WebView2 / React 18                                                 │
│  main.tsx → App.tsx（外壳：TitleBar / Sidebar / ChatPanel / 面板）    │
│    ├─ Zustand：useAppStore（消息/流式/工具）、useProjectStore（项目/会话）│
│    ├─ components/：chat / workspace / task-center / ui / ppt / rich-content…  │
│    └─ core/：按当前源码目录划分（LLM、存储、记忆、技能、插件、MCP…） │
│         └─ storage/rust-port.ts ──invoke──┐                          │
├───────────────────────────────────────────┼──────────────────────────┤
│ Tauri v2 / Rust                           │ generate_handler! 注册    │
│  lib.rs：窗口/托盘/宠物/文件/命令/PTY/MCP/HTTP/沙箱                     │
│  storage.rs → codem-db（WAL SQLite、单写者、authorizer、类型化仓储）    │
│  phone/（桌面网关 + 回环桥 + AA）、ilink/（微信）、legacy_cleanup.rs       │
│  secret.rs（DPAPI）、js_sandbox（boa）、runtime_log/crash_evidence      │
└─────────────────────────────────────────────────────────────────────┘
        │ 权威追加日志                         │ 元数据、内容投影与派生索引
        ▼                                      ▼
   <数据根>/sessions/<sid>.jsonl          <数据根>/codem-db-rust.bin（主库）
   <数据根>/attachments/、spill/          <数据根>/content/index.db（内容库）
                                         <数据根>/search/index.db（可重建 FTS5 搜索库）

                                         <数据根>/documents/index.db（项目文档）
```

> Android 本机模式是**另一条**进程/数据链：Flutter `mobile/` → `codem/local_host` → `LocalHostRuntime` → `packages/host/`；`android-shell/` 保留独立 WebView 壳。
> 手机工作区和模型设置（Android Keystore）与桌面库分离；本机 Host 依赖移动端运行资源，源码接线不代表 arm64 真机通过。

---

## 6. 规模与版本

| 指标 | 值（2026-12-31 更新） |
|---|---|
| 版本 | 1.18.37（2026-12-31，Windows 稳定版已发布；Android 为侧载预览版） |
| 数据 | 主库、内容库、搜索库分层；精确计数以当前源码和 `09-CURRENT-STATE.md` 为准 |
| 命令 | 注解数以 `docs/project-guide/BASELINE.json` 为准；不沿用旧段落中的冲突计数 |
| 插件装配 | `config/codem.base.yml` + desktop 覆盖层；条目数以当前 YAML 为准 |
| 测试 | 数字与结果见 `09-CURRENT-STATE.md` §3 |
| 工具链 | Node 24.19 / npm 11.17 / rustc 1.97.1 |

**版本历程（只列结构性节点）**

```text
v0.70 基础存储 → v0.80 轮次架构 → v0.87 Worktree/并行 → v0.88 桌面宠物
→ v0.89 跨会话委派 → v0.90 P0-P4 全量 → v0.96 UI 大改版 → v0.97 Agentic Loop
→ v0.99 DSH 全量升级 → v1.0 插件系统 + UI 标准化 → v1.1 DSH 对标整改
→ v1.2–v1.5 Cordis / Slot / 工具发现 → v1.6 子代理重构 + 大富翁 + 宠物窗
→ v1.7 PPT → v1.8 知识图谱 → v1.9 压缩/超时/稳健性
→ v1.10–v1.13 团队体系 / 插件市场 / 审计
→ v1.14–v1.15 UI 工艺 / 记忆 / 项目
→ v1.16.3xx 免费模型 / DeepSeek 搜索 / 项目工作台 / 压缩分档
→ v1.17 桌面远程网关 + Android 本机模式（共享 UI / 能力表 / Keystore / 网关安全）
→ v1.18 长任务目标模式 + Flutter 原生客户端 + 零配对码；v1.18.1/2 补完成回合隐藏继续、继续条对齐、子代理/搜索长尾闸门
→ v1.18.31 普通自动压缩静默，只有累计 5 次成功后提示一次；上下文面板新增收起按钮
→ v1.18.32 修复粘贴/上传图片因内部 blob 无扩展名而被文档索引误判为不支持的问题
→ v1.18.33 自动压缩彻底无感（后台提前软压缩）；Session Brief 用户原话锚点；全文+精确混合原话检索；压缩窗口内工具目录/技能指令前缀冻结
→ v1.18.34 亮色 v5 墨白画廊：中性灰白壳层、近黑主操作、古铜小面积强调与中性选中态；暗色模式保持不变
→ v1.18.35 文件预览头部布局、全屏预览与 HTML 默认浏览器打开；宠物悬停气泡样式修复
→ v1.18.36 Weilai API 多服务商模型与独立 Key 配置；随包 Computer Use（Next）；DSH 外部插件升级修复；移除 Our Free Model
```

---

## 7. 历史对标记录（非本版复测）

- **12 个真实仓库修复任务**：Codem 通过 **10**，DSH 通过 **9**（1.18.0 单轮，同一套任务、同一模型、同一推理强度；仅作方向性参考，非统计显著结论）。
- **效率**：完成同样任务所需工具调用约为 DSH 的 **一半**；输出 token 明显更少。
- **仍弱的一项：单次响应时延（约慢 1.5 倍）**。已定性：310 次调用中 **99% 时间在等模型服务端**，客户端处理仅 **1.1%**，服务端速率批内极差仅 7% ⇒ 差异来自**账号/路由**，产品内改不动。
- **已接受的采样方差**：`repo-06` / `repo-09` 同一构建在不同轮次可能通过或不通过；曾尝试“零改动收尾闸”被两条既有判据证否并撤销。

> 这些是仓库内的评测口径，不是第三方认证。发布说明里不会出现“测试轮数/通过率/采样波动”等内部数字（用户要求）。

---

## 8. 产品原则（会影响你怎么改代码）

1. **结构优于提示词**：能靠代码/契约/门禁解决的，不加“再提醒模型一句”。
2. **诚实失败**：不把失败伪装成“已完成 / 已保存 / 已是最新”；用户无法介入的自检只进日志。
3. **证据可追踪**：完成必须有判据/真机证据；项目工作台用 `project_report` + gate 重验，不接受口头完成。
4. **本地优先**：本地保存不等于离线运行；选择远端模型时，请求上下文、相关文件内容与鉴权信息会发送给所选服务；搜索、插件及同步也可能出网。
5. **一次交付**：开发本仓库不用目标模式/自动续跑；产品内允许长程里程碑、证据验收和受控重规划，不自动审批。
6. **改动可回退**：版本、迁移、快照、worktree、撤销入口都尽量保留。

---

## 9. 术语表（读代码前先统一）

| 术语 | 含义 |
|---|---|
| **Session / 会话** | 一条对话线程；有 `sessions` 行 + JSONL 日志 + 消息索引 |
| **Project / 项目** | 一个仓库目录；普通模式只是文件夹，项目工作台模式额外有 `.codem/project/` 状态 |
| **Thread** | 项目工作台里的并行会话；可绑定独立 git worktree |
| **Coordinator / 协调者** | 项目里的“负责人”会话；只读项目状态，拆任务/收报告/收口 |
| **Turn / 回合** | 一次用户输入到 Agent 停止（可能含多次 LLM 迭代） |
| **Iteration / 迭代** | 回合内的一次 LLM 请求 + 工具批次 |
| **Tool / 工具** | LLM 可调用的函数；有 `ToolDef`、契约、输出 schema、渲染器 |
| **Skill / 技能** | 文件系统里的 `SKILL.md` + 资源；按需加载，不是代码插件 |
| **Plugin / 插件** | Cordis 服务提供者；由 YAML 装配，可启停；UI 插件通过 Slot 提供组件 |
| **Slot / 槽位** | UI 扩展点；single/list/keyed/chain 四种 |
| **MCP** | Model Context Protocol 服务器；工具/资源由外部进程提供 |
| **Compaction / 压缩** | 检查点裁剪模型视图，不删聊天原文；保留集受预算约束 |
| **Fold / 折叠** | 只读地把旧工具输出/参数换成短存根，不改历史原文 |
| **Water level / 水位** | 按会话模型预算计算；默认前台阈值 70%，后台软水位提前 5 个百分点 |
| **Memory / 记忆** | 平台/项目/会话三层持久事实；自动提取 + 审批 |
| **Gate** | 项目验收命令；`project_report` 里的 passed gate 会被重跑 |
| **Weilai API** | 六组独立服务商 Key（OpenAI / Anthropic / DeepSeek / Kimi / GLM / MiniMax），由用户提供并分别刷新模型目录 |
| **DSH Computer Use (Next)** | 随包提供的 DSH CUA MCP runtime，暴露 `cua_get_api_reference`、`cua_run_code`、`cua_reset`；不依赖本机 DSH NEXT 安装 |
| **桌面远程网关** | PC 远程**唯一入口**：手机经配对（符合条件的 Tailscale Serve 可免码）访问桌面自己的项目/会话/历史；数据仍由桌面拥有（`src/core/remote/gateway-*.ts`、`src-tauri/src/phone/gateway/`） |
| **Android 本机模式** | 手机上的独立 Host + 数据 + 项目，不依赖电脑；本机模型用 Android Keystore 加密（`packages/host/`、`android-shell/`） |
| **Host** | `packages/host` 是 Android 本机宿主；设备同步界面的 Host 是提供网关的电脑，不是已退役的桌面 Host sidecar |
| **DSH** | DeepSeek Harness，主要对标对象 |

---

## 10. 继续读

- 想知道代码在哪：`02-CODE-MAP.md`
- 想知道一轮对话怎么跑：`03-RUNTIME-FLOWS.md`
- 想知道功能入口：`04-FEATURE-MODULES.md`
- 想知道界面：`05-UI-UX.md`
- 想知道数据和存储：`06-DATA-STORAGE.md`
- 想知道 Rust 命令：`07-BACKEND-IPC.md`
- 想知道怎么改/怎么验/怎么发：`08-ENGINEERING-GATES.md`
- 想知道现在能不能用/哪些没验：`09-CURRENT-STATE.md`
