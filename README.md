<p align="center">
  <img src="src-tauri/icons/128x128.png" width="76" alt="Codem" />
</p>

<h1 align="center">Codem</h1>

<p align="center">
  <strong>Windows 桌面 AI 编程工作台</strong><br />
  对话、计划、工具调用、diff、检查，在一个窗口里完成。
</p>

<p align="center">
  <a href="https://github.com/sdcxb/codem/releases/latest"><img src="https://img.shields.io/github/v/release/sdcxb/codem?style=flat-square" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Rust-host-B7410E?style=flat-square" alt="Rust" />
  <img src="https://img.shields.io/badge/React-UI-61DAFB?style=flat-square" alt="React" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2EA44F?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://github.com/sdcxb/codem/releases/latest"><strong>下载 Windows 版</strong></a>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp;
  <a href="docs/project-guide/README.md">项目文档</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
  &nbsp;·&nbsp;
  <a href="AGENTS.md">开发者入口</a>
</p>

![Codem 工作台](screenshots/readme-workbench.png)

<p align="center"><sub>对话、计划步骤、工具调用、右栏 diff 与检查结果，在同一个工作台里完成。</sub></p>

---

## 为什么是 Codem

Codem 不是把终端输出套进一个聊天窗口。它把 Agent 循环做成可以看见、可以介入、可以复查的桌面工作台：

- **图形化 Agent 循环**：计划步骤、工具卡、上下文水位、错误、完成态都在界面里，不藏在日志里。
- **产物优先的右栏**：文件变更、行数统计、内联 diff、build / test / tsc 检查，和聊天分开。
- **长任务不是一次性问答**：Goal 模式、阶段证据、项目工作台、任务中心、子智能体和团队模板。
- **上下文是可见的**：Context OS、压缩水位、三层记忆、Memory Graph、Document OS、CodeGraph 和语义检索。
- **桌面原生**：独立宠物窗口、主题、终端、通知、托盘；本地 JSONL + SQLite 保存会话和工作区。
- **不只写代码**：PPT 生成与编辑、知识笔记本、富内容渲染，以及可安装的宠物市场。

## 界面

| 右栏：改动、检查与内联 diff | 任务中心：子智能体、团队与委派 |
|---|---|
| ![右栏 diff](screenshots/readme-diff.png) | ![任务中心](screenshots/readme-agents.png) |

| 宠物市场：安装、切换、按事件播放动画 |
|---|
| ![宠物市场](screenshots/readme-pets.png) |

> 截图使用本地示例项目与演示数据；宠物预览来自 [Petdex](https://petdex.dev) 市场公开 API，角色版权归原作者。

## 能力全景（16 个域）

| # | 域 | 能力 |
|---:|---|---|
| 1 | 对话与 Agent 循环 | 流式回答、推理、工具调用、计划步骤、运行中引导、中止/重试、完成态收尾门禁 |
| 2 | 工具系统 | 文件读写/编辑、glob/grep、bash/PowerShell、终端 PTY、LSP、Web 搜索/抓取、MCP、子代理、任务、技能、PPT、浏览器、GitHub、Figma、图片/TTS、run_code |
| 3 | 模型与供应商 | MiMo、OpenAI、Anthropic、DeepSeek、Moonshot、Gemini、Ollama、AI Code With、Weilai API 六组 Key、自定义兼容接口 |
| 4 | 上下文与记忆 | token 预算、水位、后台软压缩、工具输出/参数折叠、Session Brief、混合原话检索、前缀缓存、三层记忆 |
| 5 | 技能 / 插件 / MCP | 技能市场与安装、Cordis 插件、YAML 装配、UI 槽位、MCP 市场/运行时、CodeGraph、zvec-grep |
| 6 | 知识笔记本 | 笔记本、来源导入、分块/向量索引、RAG、笔记/双链、知识图谱、闪卡 SM-2、学习路径、导出 |
| 7 | 任务与自动化 | 任务中心（8 个页签）、委派、子智能体、自动化触发器、Issues、看板、收件箱、目标、团队模板 |
| 8 | 多智能体 | 子代理（后台、可继续）、跨会话委派/交接、Agent Teams、Squad 模板 |
| 9 | 项目工作台 | 协调者、thread、独立 worktree、`project_report`、gate 重验、Overview、审批、项目记忆/指令、PR/CI 只读 |
| 10 | Git / 工作树 / CI-CD | Git 面板、分支、worktree 创建/切换/清理/合并、冲突选边、回合级文件变更、Actions 只读/重跑 |
| 11 | 安全与权限 | 三档安全模式（ask/auto/full）、审批、受保护路径、工作区/允许目录沙箱、`dsh1:` 凭据封存、导出脱敏 |
| 12 | 连接与远程 | 桌面远程网关（6 位配对码）、Android 本机模式、Agents Anywhere、微信 ClawBot（iLink）、Computer Use、浏览器自动化 |
| 13 | UI / UX 与个性化 | 默认（亮/暗）、Hub（深色三栏）、梦幻（背景图/透明卡片/毛玻璃/装饰）；24 个设置分区、命令面板、@ 提及、/ 命令、Diff、图片画廊、提示音、桌面宠物 |
| 14 | 内容生产 | PPT 生成/编辑/放映、PDF/DOCX/XLSX/图片/视频查看、Mermaid/KaTeX/Shiki 渲染 |
| 15 | 可观测与运维 | 用量/成本、遥测、轨迹、性能面板、恢复、心跳、重试、日志、崩溃取证、更新器 |
| 16 | 实验与原型 | 大富翁 Phaser 插件（5 地图）、Godot 2.5D 财富岛原型（实验，未接主入口） |

![Codem 16 域能力全景](screenshots/readme-capabilities.png)

<p align="center"><sub>16 个能力域对应到实际界面：Agent 循环、工具、模型、上下文、Skills/MCP、知识库、任务、多智能体、项目、Git、安全、远程、皮肤/宠物、内容、运维、实验。</sub></p>

## 核心能力

### Agent 运行时

- ReAct 循环：读文件、写文件、编辑、glob/grep、bash/PowerShell、终端、LSP、Web 搜索/抓取、run_code、浏览器、GitHub、Figma、图片/TTS。
- Plan / Goal：Plan 模式过滤写工具，审批后才进入执行；Goal 模式把长任务拆成阶段 DAG，用 `command / test / artifact` 证据验收。
- 审批与安全：三档安全模式、工具权限、命令确认、写操作范围、受保护路径、可中断与继续。
- 子智能体：后台运行、干净上下文、父会话只收 settlement；10 分钟 8 次启动、同 prompt 去重、最多 2 个活跃；支持跨会话委派、Agent Teams、Squad 模板。
- 工具调用不是黑盒：每一步都有状态、结果、耗时和可展开的详细参数；完成态有收尾门禁。

### 上下文与记忆

- **Context OS**：token 预算、水位、工具结果/参数折叠、按距离压缩、稳定前缀与用户原话锚点。
- **Compaction**：长会话压力压缩与回合结束后的后台软压缩，聊天历史继续保留，完整历史可分页回查。
- **三层记忆**：平台 / 项目 / 会话；自动提取、同批合并、相似查重、待批准/批量批准、拒绝记录、记忆体检、导出脱敏。
- **Memory Graph**：事实抽取、合并、去重、作用域检索、团队记忆。
- **Document OS**：项目文档索引、doc ledger、引用与产物。
- **CodeGraph + 语义检索**：符号图、引用边、代码搜索、zvec-grep，减少“重新读一遍仓库”。
- **历史与恢复**：会话历史搜索、恢复、分叉/重新生成、会话置顶、快照与回退。

### 项目工作台

- 多项目、多会话、项目级指令与项目记忆；工作区文件树、全局搜索、命令面板。
- 任务中心：概览、看板、收件箱、子智能体、运行轨迹；任务可以人工发起，也可以由自动化触发。
- Issues（状态/优先级/标签/评论/看板）、收件箱、团队模板、定时/文件监听自动化。
- 项目工作台：协调者会话、并行 thread、独立 git worktree、`project_report`、gate 重验、审批。
- Git 面板、分支、worktree 创建/切换/清理/合并、冲突选边、回合级文件变更、CI/CD 只读与重跑。
- 右栏产物：diff、检查、上下文水位、token/成本、会话日志。

### 扩展与模型

- 模型供应商：MiMo、OpenAI、Anthropic、DeepSeek、Moonshot、Gemini、Ollama、AI Code With、Weilai API与自定义兼容接口；支持多套配置、独立Key、模型目录刷新和方案面板。
- **Skills**：`SKILL.md` 文件系统技能，技能市场浏览/搜索/安装/卸载、增量搜索、从 URL/ZIP 安装。
- **MCP**：MCP 市场、服务器配置、工具运行时、资源读取。
- **Plugins**：Cordis 依赖注入 + YAML 装配清单 + UI 槽位；插件可以带自己的工具、面板和命令。
- 命令面板、@ 提及、/ 命令、快速短语、草稿、输入历史、图片画廊、提示音、边缘渐隐。

### 桌面与内容

- **宠物市场**：Petdex（MIT，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）包格式，市场浏览/搜索/安装/卸载；9 状态精灵动画、独立窗口、拖拽/置顶/透明度、任务事件驱动的气泡。
- **三套皮肤**：默认（亮/暗）、Hub（深色三栏）、梦幻（背景图、透明卡片、毛玻璃、装饰元素）；24 个设置分区。
- **PPT**：生成、编辑、放映。
- **知识笔记本**：笔记本、来源/PDF/DOCX/文本/URL/音视频转写、分块/向量索引、RAG、笔记/双链、知识图谱、闪卡 SM-2、学习路径、导出。
- **富内容**：PDF / DOCX / XLSX / 图片 / 视频查看，Mermaid / KaTeX / Shiki 渲染。
- 原生通知、托盘、Mica/Acrylic 材质、终端 PTY、实验性大富翁 Phaser 插件。

### 远程与移动

- **桌面远程网关**：6 位一次性配对码，手机直接查看/操作桌面自己的项目、会话与历史；数据仍由桌面拥有。
- **Android 本机模式 / APK（预览）**：手机自己的 Host、数据和项目，本机模型用 Android Keystore 加密；与桌面库独立。
- **多终端**：桌面 PTY 终端工具（open/send/read/signal/close/list）、手机共享 UI、远程网关；会话和审批在手机上继续。
- **微信 ClawBot（iLink）**：扫码登录后可在微信里收发消息，接入同一个 Agent。
- **Agents Anywhere**、浏览器自动化、随包 Computer Use（Next）。
- 远程不是另一套数据：优先复用桌面工作区和会话。

### 安全、可观测与运维

- 三档安全模式：`ask` / `auto` / `full`；命令确认、写操作边界、受保护路径、工作区/允许目录沙箱。
- 凭据封存（`dsh1:`）、导出脱敏、权限预设、敏感文件读审批。
- 用量/成本统计、遥测、轨迹、性能面板、心跳、重试、运行日志、崩溃取证、恢复、更新器。
- 会话日志 JSONL + SQLite 索引；关键操作和工具调用可回看、可审计。

## 快速开始

### 下载安装

1. 打开 [最新 Release](https://github.com/sdcxb/codem/releases/latest)，下载 Windows 安装包。
2. 支持 Windows 10 / 11 x64。
3. 首次启动进入 **设置**：
   - **CLI 模式**：登录小米账号，使用 MiMo 模型。
   - **API 模式**：配置 OpenAI / Anthropic / DeepSeek / Moonshot 等 API Key。
4. 新建项目，选择代码目录，开始对话。

### 从源码运行

```bash
git clone https://github.com/sdcxb/codem.git
cd codem
npm install
npm run tauri:dev
```

生产构建：

```bash
npm run tauri:build
```

构建产物在 `src-tauri/target/release/bundle/`。

更完整的安装、配置和常见问题见 [项目文档](docs/project-guide/README.md)。

## 架构

```text
React + TypeScript UI
        │
        ▼
Tauri v2 / Rust host
  ├─ 窗口、命令、终端、沙箱
  ├─ SQLite 索引
  └─ JSONL 会话日志（权威副本）
        │
        ▼
Agent runtime
  ├─ Context OS / compaction
  ├─ tools / skills / MCP / plugins
  ├─ subagents / teams / task center
  └─ Memory Graph / Document OS / CodeGraph
```

- 会话日志以 JSONL 为权威副本，SQLite 做索引与查询。
- 模型请求、工具执行、上下文水位、检查结果都走同一条可观测链路。
- 详细代码地图见 [02-CODE-MAP.md](docs/project-guide/02-CODE-MAP.md)，运行时流程见 [03-RUNTIME-FLOWS.md](docs/project-guide/03-RUNTIME-FLOWS.md)。

## 项目状态

- **桌面端**：核心 Agent、工具、右栏、任务中心、Goal、子智能体可用。
- **移动端**：Android 本机模式为预览；远程网关与手机端持续验证。
- **长任务**：Goal 模式、项目工作台、真实模型并发仍在验证中。
- **已知限制**：部分能力依赖模型服务商；远程/移动端受网络和系统权限影响。

当前状态与未完成项以 [09-CURRENT-STATE.md](docs/project-guide/09-CURRENT-STATE.md) 为准。

## 最新版本

**v1.18.38** — Weilai API 的六组 Key 现在共用一个设置面板，可统一保存和刷新。清空某个供应商的 API Key 并保存后，模型列表不再显示该来源的模型，其他来源不受影响。

[下载 Windows 安装包](https://github.com/sdcxb/codem/releases/latest) · [Release notes](https://github.com/sdcxb/codem/releases) · [完整 CHANGELOG](CHANGELOG.md)

## 文档与参与

- [AGENTS.md](AGENTS.md)：开发者 / Agent 接手入口
- [项目文档](docs/project-guide/README.md)：产品、代码地图、运行时、存储、UI、门禁
- [当前状态](docs/project-guide/09-CURRENT-STATE.md)：已完成 / 未完成 / 已知边界
- [发布指南](docs/RELEASE-GUIDE.md)：构建、签名、发布流程
- [历史更新存档](docs/archive/README-UPDATES-2026.md)：迁移前的作者说明与逐版本记录

## 背景

<details>
<summary>项目是怎么来的</summary>

Codem 最初是为 MiMoCode 做的一个 Windows GUI，方便非程序员使用；后来在对标 Codex / Claude Code 的过程中，逐渐长成一个带上下文、任务中心、子智能体和产物评审的桌面工作台。名字也从 `mimo-gui` 变成了 `Codem`。

更完整的早期说明和逐版本记录在 [历史更新存档](docs/archive/README-UPDATES-2026.md)。

</details>

## License

Codem 以 [MIT License](LICENSE) 发布。

允许商用、修改、分发和私有衍生；再分发时请保留版权声明与许可声明。MIT 不提供担保；已经按 MIT 发布的版本不能被收回或改成更严格的许可。
