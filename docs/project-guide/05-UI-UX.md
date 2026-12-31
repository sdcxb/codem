# 05 · UI/UX：外壳、导航、对话区、设计系统

> 基线：1.18.38 ｜ 2027-01-01（运行和测试证据见 `09-CURRENT-STATE.md`）

设置 → API 配置中，Weilai API 只显示一张卡片。六个分组分别填写 Key，共用 Base URL。刷新仅请求已配置的分组。清空并保存后，模型选择器和动态模型计数不再列出该来源。

设置→高级→事件归档提供启用和保留天数，复用维护模块同一配置读写并等待落盘确认。当前项目路径在高级→分层设置显示，本轮纠正了表达式优先级导致的未选择误报。
> 代码坐标：`src/App.tsx`、`src/main.tsx`、`src/styles.css`、`src/styles/*`、`src/components/*`、`src/core/theme/*`、`src/core/ui/*`、`packages/ui/src/ui.css`。
> 设计口径：`docs/UI-DESIGN-SYSTEM.md`（877 行，历史较全但部分计数过时）、`docs/ui-spec.md`（4 KB，当前令牌/交互常数唯一口径）。
> 本轮 UI 状态隔离、选择时序与设置保存修复及验证分层见 [`TECHNICAL-DEBT-AUDIT.md`](TECHNICAL-DEBT-AUDIT.md)；别据组件接线推断最终集成已验。

---

## 1. 两个窗口入口

| 入口 | HTML | JS | 说明 |
|---|---|---|---|
| 主窗 | `index.html` | `src/main.tsx` | 完整 SPA；1200×800，最小 800×600，`decorations:false`、`transparent:true` |
| 宠物窗 | `pet.html` | `src/pet-main.tsx` | 独立轻量 bundle：React + `PetWindowApp` + `pet-window.css`；透明/无边框/置顶/不入任务栏 |

主窗初始最大化。`main.tsx` 先应用外观镜像及 `applyUiLayer()`，再由 `startWithMaterialHint` 协调首帧和异步材质探测；不再阻塞等待 400ms。`AppErrorBoundary` 包住 `App`，`BootSplash` 可显示内容库迁移进度。

---

## 2. 三套皮肤与外壳

| 皮肤 | 判定 | 布局 | 样式 | 主题 |
|---|---|---|---|---|
| **default** | 非 hub/dream | `App.tsx`、`workspace/WorkspaceFrame.tsx`、主区及右栏 | `styles.css` + v2 覆盖层，亮色另见 `light-refresh.css` | 跟随 `codem-theme`：light / dark |
| **hub** | `skin === "hub"` | `HubLayout`：TopNavbar + 三栏（sidebar / main / right） | `skin-hub.css`（深色科技 + 橙 `#ff6b00`） | 强制 dark |
| **dream** | `skin === "dream"` | `DreamLayout`：背景图层 + 叠加 + 装饰 + children；右栏另挂 | `skin-dream.css`（浅色梦幻 + `--dream-c*` 调色板） | 按背景图色板 `isDark` 自适应 |

三种皮肤共用 `WorkspaceMainColumn`，由 `WorkspaceFrame` 分别应用布局包裹；`App.tsx` 构造共用侧栏和右栏。共用外壳：

```text
TooltipProvider
└─ .app
   ├─ BootSplash
   ├─ WorkspaceBackdrop
   ├─ ToastContainer
   ├─ FileLinkContextMenu
   ├─ TitleBar（44px）
   └─ .app-content
      ├─ 皮肤布局（Sidebar + 主区 + 右栏）
      ├─ SettingsPanel（模态）
      ├─ TaskCenter / 各管理器（模态）
      └─ NotebookWorkspace（整屏）
```

**皮肤切换**：`ThemeManager.setSkin()` 会清/加 `data-skin`、清 dream 背景变量、切主题；`useSkin()` 订阅变更。皮肤契约要求插件 UI 只用主题令牌，禁止硬编码色值（`skin-tokens.ts` + `skin-compat-plugin.test.ts`）。

---

## 3. 视图状态（App.tsx 内）

| 状态 | 作用 | 呈现 |
|---|---|---|
| `bottomTab` | `chat` / `terminal` / `perf` / `files` / `jobs` / `cicd`（game 无入口） | 主区内容互斥；perf/files/jobs/cicd 共用 `renderBottomPanelBody()` |
| `showSettings` | 设置 | `SettingsPanel`（`settings-overlay` + `role=dialog`） |
| `showTaskCenter` / `taskCenterTab` | 任务中心 | 8 个 Tab；`codem:open-task-center` 事件可跳转 |
| `notebookWorkspaceId` | 笔记本工作区 | `.nb-workspace-overlay` 全屏 |
| 各管理器 | 项目/技能/插件/MCP/记忆/Agent/笔记本/宠物市场/GitHub 克隆/搜索/恢复 | 模态 `modal-overlay` + `modal-editor` |
| 计划审批 / 决策托盘 / 澄清 / 表单 | 运行中交互 | Portal/模态，Promise 挂起 |

**顶部页签栏已移除**：终端在标题栏、性能在设置、文件/任务/CI-CD 在右侧抽屉；成员与入口唯一登记在 `src/core/ui/bottom-tab-entries.ts`，判据 `BOTTOM-TAB-1..9` 守着“每个成员必须有可达入口”。

---

## 4. 导航与信息架构

### 4.1 标题栏 `TitleBar`

- 高 44px（`--chrome-height`）；中间有专用拖拽区 `data-tauri-drag-region`。
- 左：Logo（1x/2x/3x srcset）、应用菜单（文件/视图/帮助）、执行模式（本地 ↔ 新工作树）、可选工作区页签。
- 右：搜索、设置、主题切换、终端；Windows 最小化/最大化/关闭；macOS 左红黄绿。
- 快捷键与菜单同源（`core/shortcuts/app-shortcuts.ts`）：`Ctrl/⌘+N` 新对话、`+K` 搜索、`+,` 设置、`+B` 侧栏、`` +` `` 终端。
- 执行模式切换会做脏工作区三态确认（`decideWorktreeDirtyGuard`）。

### 4.2 侧栏 `Sidebar`

```text
折叠 rail（图标 + tooltip + aria-label）
├─ 新建对话 / 知识笔记本 / 任务管理（未读徽章）
├─ 全局对话区（吸顶分组头 + 今天/更早）
├─ 项目区（排序：最近/名称 × 正倒；项目行：箭头/钉住/名称/+ /…）
└─ 会话行（拖拽排序、右键菜单、置顶、删除、未读）
```

- 宽度可拖拽（`codem-sidebar-width`，自实现）。
- 项目名用 `OverflowText` 完整显示；操作按钮收进溢出菜单（1.16.330）。
- 排序按钮是 `role=menu` + `menuitemradio` + `aria-checked`；点外面关闭用 `useDismissableLayer`。

### 4.3 右侧栏 / 抽屉

- `RightSidebar`：**改动 / 文件 / 子代理 / 浏览器**。拖动范围 300–800px；初始宽度按视口选 360 或 400px，持久化值优先，折叠为 24px 细轨。
- `FileEditor` 预览替换文件树，长路径放在悬停提示中；放大可铺满应用窗口，Esc 关闭并还原焦点；HTML 工具条可用默认浏览器打开。
- `PanelSidebar`：浮动抽屉（portal），页签 **Git / 文件 / 变更 / 工作台 / 任务 / CI-CD**（后两者按插件启用条件）；
- 位置读 `--chat-body-top/bottom`（兜底 48/140），宽 520（`--panel-sidebar-width`）。

### 4.4 任务中心

8 个 Tab：`overview / delegation / subagents / automation / issues / board / teams / inbox`。
看板、子智能体、概览会自动加宽；旧 id `squads → teams`、`library → board` 自动归一。

### 4.5 设置：24 个分区

按 `SettingsPanel.tsx` 的 `activeTab`、分组导航和实际渲染分支核对。下表为索引，不是屏幕顺序。技能、MCP、插件管理是 `Sidebar` → `App` 独立管理器，不是额外设置分区。

| # | 分区 | 主要内容 |
|---:|---|---|
| 1 | 通用 general | 运行模式（API/CLI）、Provider/模型、用户身份、语言、沙箱允许目录 |
| 2 | 外观 appearance | 皮肤选择、提示音、语言、字号、对比度、密度、字重、深浅色 |
| 3 | 安全 security | 权限规则、安全模式、允许目录、凭据状态 |
| 4 | Git | 分支前缀、合并方式、force push、commit/PR 文案 |
| 5 | 环境 environment | 环境变量、自定义操作 |
| 6 | 工作树 worktree | worktree 根、自动清理、合并策略 |
| 7 | 知识 knowledge | 笔记本/嵌入/检索设置 |
| 8 | 自动化 automation | **占位**：已移至任务管理面板 |
| 9 | 多模态 multimodal | Embedding/TTS/ImageGen |
| 10 | 语音 voice | STT/TTS 引擎与音色 |
| 11 | Ollama | 本地模型地址/模型 |
| 12 | 工具 tools | 工具启停、终端设置 |
| 13 | 人设 persona | 人设卡/激活 |
| 14 | 电脑操作 computer | 禁用、只读、手动批准、自动；手动模式通过 `/computer` 切换会话批准 |
| 15 | 微信 wechat | ClawBot 登录/开关 |
| 16 | 连接手机 phone | 桌面远程网关（自启、启停、配对码、设备列表、单台撤销）/ AA 登录 |
| 17 | 代码图谱 codegraph | CodeGraph 开关/启动器 |
| 18 | 宠物 pet | 宠物安装/大小/位置/气泡 |
| 19 | 用量统计 usage | token/成本、价格、限额及服务商/模型每日预算 |
| 20 | 性能 performance | DB/内存/耗时指标 |
| 21 | 记忆体检 memory-checkup | 相似重复/归属失效/迁移回退 |
| 22 | 高级 advanced | 智能体/心跳/重试/提示词/分层设置/纠偏/恢复/缓存统计 |
| 23 | 帮助 help | 快捷键/教程/关于/版本 |
| 24 | 设备同步 device-sync | 客户端配对、项目范围、自动/立即同步、可选记忆与冲突统计；默认关闭 |

**易混入口**：

- 设置 → 通用：Weilai API 的首张卡 `weilaiapi` 对应 OpenAI，其余分别是 Anthropic、DeepSeek、Kimi、智谱 GLM、MiniMax；各自填写 Key、刷新目录。模型选择器合并显示，不代表 Key 通用。Our Free Model 已移除。
- 设置 → 电脑操作控制模式；`dsh-cua` 是随包 MCP 服务，不要求先安装 DSH。`cua_run_code` 在禁用/只读模式不可执行；手动模式需会话批准。`cua_get_api_reference` 和 `cua_reset` 不走该代码执行闸门。
- 设置 → 连接手机提供本机桌面网关，手机看到电脑数据；设备同步是另一台电脑作为客户端向网关同步，不是手机本地模式。Flutter `mobile/lib/features/hosts/local_host_sheet.dart` 才是手机本机配置入口；本地工作区、模型与凭据在手机端管理。

- 结构：`settings-overlay` > `settings-panel`（`role=dialog`）；侧栏 `useRovingFocus`（方向键移动），内容列 `useEdgeFade`（边缘渐隐）。
- 标题栏内嵌搜索框：输入即过滤分区，命中跳转。
- **保存规范路径**：`SettingsPanel.tsx::handleSave()` → `buildSavePayload()`（以保存那刻库值为基座，只覆盖 dirty 字段）→ `beginSettingsWriteProbe()/flushSettingsWrites()` → 凭据封存 → `codem-settings-changed` 事件。裸 `setSettingJSON({...settings})` 是假保存，判据 `SAVE-REFRESH-1/2`。

---

## 5. 对话主区

### 5.1 结构

```text
chat-panel
├─ chat-header
│  ├─ 侧栏开关
│  ├─ 会话标题下拉（≤15 条）
│  ├─ jobs-badge 槽
│  ├─ 模型选择器 + 推理强度
│  ├─ HeaderViewActions：完整历史 / 推理 / 智能体 / 快照 / 上下文 / 轨迹
│  └─ 侧边面板 + 连接点
├─ 搜索弹窗 / 断连横幅 / WaterLevelBanner（仅通知模式，默认不弹）
├─ chat-body
│  ├─ messages-container（消息流）
│  │  ├─ 消息（user/assistant/system/机器注入/reasoning/tool/error/stats/turn/plan）
│  │  ├─ 回合末「任务完成」+ fork / regenerate
│  │  ├─ 步进胶囊 + 执行计划 tooltip
│  │  └─ 引导栏（运行中追加）
│  ├─ VirtualChatList / 消息导航轨 / 到底指示 / 滚动条标记
│  └─ SegmentDivider / FullHistoryPanel（分段与完整历史）
└─ GoalModeBar / ContinueBar / InputArea + 上下文、轨迹等浮层
```

### 5.2 消息类型

| 类型 | 呈现 |
|---|---|
| user | 用户气泡 + 头像 + 附件 + 运行中追加徽标 |
| assistant | Markdown（Shiki/KaTeX/Mermaid）、文件路径超链接、富内容卡片 |
| reasoning | 折叠行：首行摘要，流式时跟随，展开灰底缩进 |
| tool | `ToolCallGroup` 合并连续同工具；`ToolCallCard` 变体：Terminal/Diff/Read/Search/Web |
| error | `ErrorCard` + 状态 |
| stats | turns/steps、LLM/工具耗时、TTFT、tok/s、cache |
| turn | 最大 token / 重试倒计时 / 错误 |
| plan | `PlanApprovalCard`（exit_plan_mode；批准 = 真切 default） |
| 机器注入 | 居中的“系统说明”，无用户头像/编辑入口；轮次边界、总览、滚动条都不把它当用户提问 |

**历史与终态**：主对话持有有界窗口，导航轨以 `turnOutline` 覆盖未加载的历史轮次，点击经 `jumpToTurn` 加载目标附近消息，`returnToLatest` 回到最新；完整历史另有分页面板。压缩检查点只裁剪模型视图，不删除聊天原文，也不再弹自动压缩横幅。回合结束时 `MessageBubble` 按 `present` 结果挂 `TurnDeliverables`，可打开预览或定位文件。`metadata.turnOutcome` 为 completed 或缺失时隐藏普通继续条，暂停目标的继续入口是 `GoalModeBar`。

**工具卡细节**：

- 折叠行：图标 + 标题 + 摘要 + 状态 + 时长；展开体：IN/OUT gutter 或专用卡。
- 同工具连续合并，阈值 3；只读工具自动折叠。
- 容器查询：宽 < 420px 竖排；< 480px 分屏 diff 收窄行号列。
- 错误行折叠摘要显示错误首行。

### 5.3 滚动与边缘

- 贴底容差 40px；用户上滚 150ms 冷却；流式期间 `behavior:auto`（不追动画）；
- 上滚 200px 触发加载更早消息；
- 边缘渐隐 28px / 7 档 / `y≈x^1.5` / 触边归零；不挂聊天主列表（mask 会裁浮层），只挂设置内容列与引导栏；
- 图片画廊用共享元素转场（View Transitions，失败降级）。

---

## 6. 输入区（Composer）

```text
input-wrapper
├─ 引用上下文条 / 待发附件
├─ textarea 镜像层（高度自适应，展开模式）
├─ 左上：+ 菜单（附件/技能/快捷短语/草稿/自定义操作）
├─ 左下：/ 命令、@ 提及、技能选择、PlanModeChip、审批模式
├─ 右上：语音、展开、模型/推理、发送/停止/引导
└─ 底部：控制条（发送/停止同按钮状态机）
```

- **`/` 命令**：Portal 到 body，`--popover-origin: bottom center`；避免被输入框 `overflow:hidden` 裁掉。
- **`@` 提及**：`MentionMenuPortal`，同样 Portal；修复过“只露 9px”。
- **发送/停止/引导**：执行中同一按钮根据状态切换；`ChatPanel` 播 `sent` 提示音并分流。
- **附件**：拖拽/粘贴/文件选择；小文件内联，大文件外置；同步到工作区 `.attachments/` 供工具读取。
- **审批模式**：`PermissionPresetSelector`（ask/auto/full）。
- **语音**：STT 输入、TTS 朗读（设置 → 语音）。
- **草稿**：`useDraftPersistence` 按会话保存；输入历史/快速短语。

---

## 7. 设计系统（基础令牌、主题与覆盖层）

### 7.1 核心令牌

| 家族 | 令牌 | 说明 |
|---|---|---|
| 字号 | `--fs-2xs` … `--fs-hero` | 10/11/12/13/14/16/18/20/24/28/32，全部乘 `--ui-font-scale`；基准 13px |
| 字重 | `--weight-regular/medium/semibold/bold/heavy` | 400/500/560/620/700（可变字体真档） |
| 字体 | `--font-ui` / `--font-display` / `--font-mono` / `--font-family` | 中文优先、代码等宽 |
| 行高/字距 | `--lh-none` … `--lh-loose`、`--ls-tight/normal/wide` | 第 155 轮收口 |
| 圆角 | `--radius-xs/sm/radius/md/lg/xl/full` | 4/6/8/10/14/20/9999 |
| 间距 | `--space-1` … `--space-15` | 2/4/6/8/10/12/14/16/20/24/28/32/40/48/64（2px 网格） |
| 控件高 | `--control-xs/dense/md/std/form` | 26/30/34/38/44；紧凑档 24/26/30/34/40 |
| 外壳 | `--chrome-height` 44、`--panel-sidebar-width` 520、`--chat-body-top/bottom` | 运行时由 ChatPanel 写 |
| 图标 | `--icon-2xs` … `--icon-3xl` | 10/12/14/16/20/24/32/48 |
| 动效 | `--duration-fast/normal/slow` 150/200/300、`--duration-press` 120、`--ease-out/in-out/drawer/standard/swift/pop` | 禁裸 `cubic-bezier` |
| 层级 | `--z-chrome` 100 … `--z-toast` 20000、`--z-max` | 浮层/模态/通知统一梯子 |
| 颜色 | `--bg-primary/secondary/tertiary/hover`、`--text-primary/secondary/muted`、`--border-primary` 9%/`--border-secondary` 5%、`--accent`/`--success`/`--warning`/`--error`/`--info`、`--chart-cat-1..6` | 语义令牌，禁硬编码 |
| 阴影 | `--shadow-raise-1..4`、`--shadow-bubble`、`--shadow-popover`、`--shadow-glow` | 中性阶梯 |

> 完整值见 `docs/ui-spec.md` 与 `styles.css`。本文只列“名字与用途”，避免文档与实现数值漂移。

### 7.2 三皮肤差异

| 维度 | default | hub | dream |
|---|---|---|---|
| 基调 | 亮色 v5 墨白画廊；深色可选 | 深色科技 + 橙 | 浅色梦幻 + 背景图 |
| 强调 | 亮色主操作近黑、选中底中性，古铜用于当前项/焦点 | `#ff6b00` 橙 | `--dream-accent` 注入 |
| 明暗 | 用户可选 | 强制 dark | 按色板自适应 |
| 背景 | 光斑场景层 | `--backdrop-blob-*` 覆盖 | 背景图/视频 + 三 blob |
| 覆盖 | 宿主令牌 | 宿主 + `hub-*` 私有 | 宿主 + `--dream-c*` 编号调色板 |

`skin-dream.css` 已在亮、暗分支定义 `--success/--warning/--error/--info/--dropdown-bg/--text-on-accent`。问题排查要看 CSS 级联及运行时调色板，不要沿用早期「六个变量缺失」结论。

### 7.3 外观档与原生材质

- **对比度** `data-contrast="normal|high"`：高对比提高文字/边框对比、焦点环 3px 实色、外壳/浮层回实色；
- **密度** `data-density="comfortable|compact"`：只覆盖 `--control-*`，不动 `--space-*`，下限 24px；
- 真相源 `core/theme/appearance-modes.ts`：DB（真相）→ localStorage 镜像（首屏）→ 默认；`main.tsx` 首帧前应用，`TitleBar` 在 DB 就绪后校正。
- **原生材质**：Win11 Mica → 失败退 Acrylic；macOS vibrancy。后端返回材质类型，前端在首帧前打 `data-native-material`；CSS 只让外壳透明，主内容面保持不透明。

### 7.4 响应式与容器

- 媒体查询：768 / 1024 / 900 / 600；
- 容器查询：`@container settings` 520px（设置行换行）、`@container toolcard` 420px（工具卡竖排）/480px（diff 行号列收窄）；
- 规则：同一视口下可用宽度能差 3 倍（对话区 ↔ 抽屉），所以窄容器必须用 `@container`，不能用媒体查询。

---

## 8. 可访问性

| 项 | 现状 |
|---|---|
| 快捷键 | 全局表 `app-shortcuts.ts`；输入框内默认不抢键；close 不接管 |
| 焦点 | `:focus-visible`；一规则三态（hover/focus/expanded）；高对比焦点环 |
| Roving focus | 纯函数回绕/Home-End/步长 5/RTL 镜像；**只接入设置侧栏一处** |
| 浮层关闭 | `useDismissableLayer` 管理最上层弹窗和焦点恢复 |
| 可访问名 | 设置关闭、皮肤卡 `aria-pressed`、设置页签 `aria-current`、排序 `menuitemradio`、标题栏图标按钮均有 `aria-label` |
| 对话框 | 检查 `role=dialog`/`alertdialog` + `aria-modal` + 可访问名；历史覆盖量不代表新弹窗已接入 |
| 播报 | `aria-live` 少数；`StatusBanner` error assertive，其余 polite；流式正文故意不加 |
| RTL | 只实现 roving 的 rtl 参数，全仓无 `dir="rtl"` ⇒ **未接入** |
| 真渲染探针 | 无头 Edge 测弹窗几何/标签墙行数/窄容器/主题首帧；夹具在 `src/test/fixtures/*-probe.html` |
| 声音 | WebAudio 合成三音（sent/done/error），默认关，失败静默 |

---

## 9. 重要 UI 变化（历史节点）

| 日期 | 变化 |
|---|---|
| 1.18.36 | Weilai API 六组 Key；随包 DSH CUA 接入，复用电脑操作设置；移除旧免费模型 |
| 1.18.34–35 | 墨白画廊亮色、右栏预览全屏、HTML 浏览器打开与宠物悬停气泡样式 |
| 1.18.27–33 | 完整会话导航、迁移进度、交付卡与后台无感压缩 |
| 2026-10-23 | 侧栏项目名完整显示；操作按钮收进溢出菜单；修 BOM 与 CSS 快照 |
| 2026-10-18 | UI 工艺 P2 七项：边缘渐隐 / Diff 双视图 / 共享元素转场 / UI 文档与目录 / roving focus / 合成提示音 / 动效棘轮 |
| 2026-10-18 | 运行中追加可见 + 附件到模型；窄容器 `@container`；流式滚动图钉 |
| 2026-10-17 | 隐藏顶部页签栏（三皮肤），11 项成员补其它入口 |
| 2026-10-17 | 底部四页签恢复入口（性能/文件/任务/CI-CD）；Sidebar 死 prop 收尾 |
| 2026-10-08 | 梦幻皮肤毛玻璃被原生材质压掉、代码块双边框、侧栏配色语义 |
| 第 183 轮 | 撤销“圆角纸面 + 左缘阴影”（用户否决），回齐边矩形 |
| 第 159 轮 | 补 `data-contrast` / `data-density` 写入方（此前 CSS 写了无人触发） |
| 第 158 轮 | 原生材质档：把“是否生效”交前端，首帧前打属性 |
| 2026-09-26 | 26 个对话框补语义；皮肤几何 34 条规则体收进令牌块 |

---

## 10. UI 风险与“看起来有、其实没有”

1. **单文件职责多**：改 CSS 前先跑 `node tools/ui-audit/css-contract.mjs`。
2. **加载顺序**：`main.tsx` 静态导入 `styles.css → core/theme/unslop-tokens.css → packages/ui/src/ui.css → skin-hub → skin-dream → codem-ui → unslop-v2 → light-refresh`；同特异度以后加载者为准。
3. **覆盖范围**：`core/theme/ui-layer.ts` 默认 `data-ui=v2`；`?ui=v1` 仅本次回退，持久档由 `codem-ui-layer` 控制。
4. **宠物窗样式独立**：`pet-main.tsx` 不继承主窗的完整样式链，悬停气泡、字号和层级需单独检查。
5. **工作台**：`ChatPanel.showWorkbench` 已删除，查抽屉 `PanelSidebar` 的 `Workbench`。
6. **侧栏**：`SpaceSwitcher` 已移除；不要把残留注释当成挂载点。
7. **设置分区**：以分组导航及渲染分支为准；`automation` 是引导而不是第二套任务管理。
8. **内联样式未清零**：侧栏未读徽章、项目更多菜单 `backdropFilter: blur(20px)`、抽屉几何、TitleBar opacity ⇒ 不随皮肤/主题切换。
9. **视觉回归资产在仓库外**：`.preview-shot/` 被 gitignore；干净 clone 上无法复跑像素 diff/CDP 取证。
10. **文档陈旧**：`UI-DESIGN-SYSTEM.md` 至少 3 处计数（1.4 万行、22 分区）与现状不符；以本文件 + `ui-spec.md` 为准。

---

## 11. 改 UI 的最小流程

1. 先看 `docs/ui-spec.md` 的令牌/交互常数；不要新增裸值。
2. 改 CSS 后：`node tools/ui-audit/css-contract.mjs --write`（刷新契约），再跑 `--check`。
3. 跑 `node tools/ui-audit/scan-ui.mjs`（未定义类名应为 0）、`node tools/audit/scan-style-literals.mjs --check`。
4. 涉及三皮肤：default/hub/dream 都走一遍；涉及窄容器：320/384/480/576/760 五档。
5. 涉及交互：补真渲染探针或 `@testing-library` 用例；不要只写源码级断言。
6. 涉及删除/隐藏入口：同步 `bottom-tab-entries.ts` 与 `bottom-tab-entry-ratchet` 判据。
7. 要做系统性视觉优化：先读 `13-UI-BENCHMARK-OMP.md` 的 Phase 0（截图/契约工具）与对应 P 段；不要直接改全局 token。
