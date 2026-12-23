# 09 · 当前状态、未完成项与风险（2026-12-23 快照）

> 基线：`master` @ 代码提交见 `git log -1`（v1.18.32 已发布）｜ **1.18.32**（2026-12-23，稳定版；上一版 1.18.31）

---

## 0. 2026-12-23 接手快照（本段优先于下方旧章节）

- **版本/发布**：1.18.32，已发布为 GitHub `Latest`；上一版 1.18.31 也已发布。
- **测试**：1076 文件 / 10946 用例（10928 通过、18 skipped、0 失败）；`tsc` 0；上报点 324/324；变异波次 70。
- **1.18.32 已交付**：
  - 粘贴/上传的文档不再只按无扩展名的内部 blob 路径判断类型，改为按原始文件名与 MIME 识别；图片可正常进入视觉转录；
  - 同步修复图片 OCR 页面渲染与 PDF 续跑判断的同类路径。
- **1.18.31 已交付**：
  - 普通自动压缩不再弹大横幅、压缩状态横幅或宠物气泡；同一会话每累计 5 次成功自动压缩，才显示一次可关闭的关键压缩提示，之后重新静默；
  - 上下文状态面板顶部新增「收起」按钮；
  - 水位与上下文面板按会话自己的模型窗口读取，修复 1M 会话被其他会话残留的 128k 窗口误报 140% 的问题。
- **1.18.30 已交付**：
  - DSH 风格逐轮交付卡片：新增 `present` 工具，只展示成功工具声明、真实存在的普通文件；单文件整行、多文件双列、超过 4 个折叠，点击右侧预览/文件夹定位；
  - 上下文压缩死循环修复：单用户长回合的轮次保底受 token 预算约束；GPT-5/6 动态模型按 400k 识别并升级旧 128k 缓存；marker 使用实际压缩时间、旧 marker 显式排除；
  - 沙箱路径扫描按 shell token 与 workdir 解析；目标规划改流式聚合并恢复 8192 上限；默认暗色停止键/失败胶囊去掉粉色块；
  - 最终回答文件提及修复（`path` 参数与 `present` 产物）。
- **1.18.29 已交付**：
  - AI Code With 新增请求级图片预算：单次请求默认最多 50 个图片出现、base64 总量 20 MiB；超出时只在当前请求内把最老的图片替换为文本占位，保留最新图片，不修改会话历史和界面；vision proxy 转换后的文字与记忆提取请求也遵循同一预算；修复长会话多图导致的 AI Code With 413。
- **1.18.28 已交付**：
  - 模型输出上限默认不限制；只有用户显式填写「设置 → 通用 → 最大输出 Tokens」或智能体/模型槽位设置时才发送 `max_tokens`，模型目录的 16k/8k 不再覆盖模型能力；Anthropic 原生协议按模型能力发送上限，未知 Claude 走 OpenAI 兼容端点；
  - Gemini 的 thinking/缓存 token 纳入用量与费用；AI Code With 增加主要模型参考价格，费用按实际 provider/model 计算；新增按模型、按供应商的每日预算，会话/每日/总额限额统一在下一轮请求前执行；
  - Gemini 4 的系统指令改为内联到首条用户内容，修复此前系统提示词被网关忽略的问题。
- **1.18.27 已交付**：
  - 完整会话导航轨道：导航点覆盖会话内全部用户轮次（含未加载历史），未加载为空心刻度，点击以目标为中心加载 200 条窗口，可回到最新；
  - 5M / 20GB 首次升级：存储命令离开 UI 线程，启动屏显示真实迁移进度（统计/已整理条数/索引/核对），冷库实测就绪约 356s（原 427s），窗口全程响应；
  - 首次升级误报修复：启动期派生设置写入等存储端口就绪后再落盘；存储命令排队不再被误判为「操作没有生效」「超过 60 秒」。
- **1.18.24–1.18.26 已交付**：
  - 会话 DisplayView 切换事实落库（`session_display_fact` / `session_display_epoch`），无换段会话不再扫整条时间线；yes 先于 marker，no 带 verified token；
  - 存储错误静默聚合到 `<project>/.codem/logs/storage-errors.jsonl`，同指纹聚合，只有可操作错误提示一次；`WRITE_LOST` 不再被静默；
  - 5M/20GB 首屏优化：能力 seam 注册移出启动路径；首次升级约 54s，热启动约 6.2s；
  - 右侧导航圆点：点击统一走 ChatPanel（虚拟列表 fallback + 百分比兜底）；折叠/虚拟卸载的 turn 不再被跳过，按消息顺序给稳定位置。
- **当前 P0**：无；原 P0-1 完整会话 turnOutline 与 P0-2 5M 首次升级已在 1.18.27 完成并有真机复测证据；1.18.28 完成模型输出上限、费用口径与 Gemini 4 系统指令修复；1.18.29 完成请求级图片预算与 AI Code With 413 修复；1.18.30 完成压缩循环、沙箱误报、目标规划超时、默认暗色配色与逐轮交付卡片；1.18.31 完成普通压缩静默、关键压缩节拍提示、上下文面板收起与每会话窗口隔离；1.18.32 修复粘贴/上传文档的类型识别与图片视觉转录入口。其他 P1/P2 见 §5 / §8。
- **不要重复**：下方 §5/§8 中已决定不做的项、旧 1.16/1.17 待办、以及“再加提示词”类修法。
>
> 1.18.0 包含：长任务目标模式（阶段契约 + 证据验收 + 重启/压缩恢复）+ Flutter 原生 Android 客户端预览 +
> Tailscale Serve 零配对码 + 远程新建项目/会话 + 交互式命令 stdin 修复；Funnel/公网仍保留配对码。
> 1.18.1/1.18.2 补：完成回合隐藏继续、继续条阅读列对齐、子代理长尾闸门、glob/grep 观察缓存、红判据停滞指纹；1.18.3/1.18.5 补：文档任务不再被误催测试/构建；1.18.4 补：会话切换时预热消息镜像；1.18.6 补：项目级文档索引与大规模向量检索；1.18.8 接入 AI Code With、修 OCR 冷启动误报与免费模型暂停列表。
> **重型任务交接先读 `20-HEAVY-TASK-HANDOFF.md`**；本文只回答“现在哪些绿、哪些没验、哪些别碰”。
> 本文是“现在到底能不能用、哪些没验、哪些别碰”的唯一当前口径。它**会过期**；每个版本更新一次。

---

## 1. 版本与发布

| 项 | 值 | 核对方式 |
|---|---|---|
| 版本 | **1.18.32**（2026-12-23，已发布） | `package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml` |
| 发布 | 已发布（v1.18.32 为 GitHub `Latest`） | `gh release list --limit 1` |
| 更新清单 | 已生成并指向 v1.18.32；远端校验通过 | 根目录文件 / `verify-update-manifest.mjs --remote` |
| HEAD | 以 `git log -1` 为准（1.18.32 发布提交） | `git rev-parse --short HEAD` |
| 分支 | `master`；发布提交与 `origin/master` 同步 | `git status -sb` |
| 本地 tag | 最新发布 tag 为 **v1.18.32** | `git tag --sort=-creatordate \| Select-Object -First 5` |

> **不要用本地 tag 判断发布状态**：以 `gh release list` 与 `latest.json` 为准。

---

## 2. 工作区状态（v1.18.32 已发布）

```text
## master...origin/master
# v1.18.32 发布提交已同步远端；仅 .codem/ 运行时文件与本地评审材料未跟踪
```

- v1.18.14 的 Context OS / 分层记忆 / 团队记忆 / 文档与 Goal / 多设备同步改动已提交并推送；v1.18.21 在其上重做默认亮色：中性纸面 + 填充/文字双琥珀 + 主对话气泡层次。
- v1.18.22 在 1.18.21 上修复宽屏正文列与发送区配色：1600px 以上正文铺满聊天区，只保留 gutter；发送键与快捷短语下拉改为墨色/中性面的主次关系。
- v1.18.26 在 1.18.22 上完成 v3 亮色语义层：紫罗兰品牌/当前/主操作、236 侧栏、Turn 密度与工具卡；右栏补本轮摘要、检查、上下文进度与内联 diff；高分辨率整页缩放（1680+ 最高 1.5x）。
- v1.18.27 在 1.18.26 上完成完整会话导航轨道与 5M 首次升级：导航点覆盖未加载历史轮次，点击以目标为中心加载窗口；冷库首次升级约 356s、全程响应并显示真实进度；修复首次升级误报的失败横幅。
- v1.18.28 在 1.18.27 上修复模型输出上限、Gemini 用量/费用、Gemini 4 系统指令与 AI Code With 费用统计，并新增按模型/供应商每日预算。
- v1.18.29 在 1.18.28 上为 AI Code With 增加请求级图片预算，修复长会话多图导致的 413（请求体积过大）；历史与界面不变。
- v1.18.30 在 1.18.29 上修复压缩循环、沙箱误报、目标规划超时、默认暗色配色，并新增 DSH 风格逐轮交付卡片。
- v1.18.31 在 1.18.30 上把普通自动压缩改为静默，按会话每 5 次成功压缩提示一次关键压缩，并给上下文面板补了顶部收起按钮；同时修复每会话模型窗口被全局值串用的问题。
- v1.18.32 在 1.18.31 上修复粘贴/上传文档因内部 blob 无扩展名而被判“不支持的文件类型”的问题；图片可进入视觉转录，OCR 渲染与 PDF 续跑使用同一套类型识别。
- `art/`、`prototype/`、`docs/ref-analysis/` 等未跟踪内容不属于本次发布，未提交。
- `docs/` 总计约 309 MB，根级 173 份 `.md` + 本套文档；混有大量历史稿与游戏美术。

---

## 3. 验证基线（2026-12-23 实测）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | **0 错误** |
| `npx vitest run` | **1076 文件 / 10946 用例（10928 通过、18 跳过、0 失败；2026-12-23 实测）** |
| `cargo test --lib`（src-tauri） | 288 passed / 6 ignored / 0 failed |
| `cargo test`（codem-db） | **295 passed / 1 ignored / 0 failed** |
| `cargo check` | exit 0（**0 error**） |
| `flutter analyze` / `flutter test` | 0 issue / **10 passed** |
| `npm run audit:docs` | 通过（version=1.18.32） |
| 已知失败 | **0** |

### 3.1 本轮没有已知失败

- 全量 1076 文件 / 10946 用例（10928 通过、18 跳过、0 失败；2026-12-23 实测）；`tsc` 0；
  Rust codem-db 295 passed / 1 ignored / 0 failed。
- 历史：2026-10-26 曾有两条**未跟踪文档**导致的失败（BOM / 缺历史横幅），随未跟踪内容清理而消失，不是产品代码修复。
- 纪律不变：新文档 UTF-8 **无 BOM**；新增 `*PLAN*` / `*GAP*` / `*TODO*` 文件要么加「历史文档（不再维护）」横幅，要么改名。

### 3.2 测试规模为什么与文档不一致

- 当前以 `npx vitest run` 为准：**1076 文件 / 10946 用例（10928 通过、18 跳过、0 失败；2026-12-23 实测）**。
- 历史：1.16.334 为 839/9147；1.17.0 为 865/9449；1.18.0 为 874/9527；1.18.13 为 965/10183；1.18.14 为 966/10186；1.18.15 为 999/10427；1.18.16 为 999/10425；本轮 UI 清理后为 1007/10455
- 计时敏感用例（如 `concurrency-three-sessions`）在全量并行满载时偶发超时；**先单跑确认**，不要改产品代码。
- 旧文档里的“699/8344”“722/8446”等数字是 1.16.3xx 时代，不要抄。

---

## 4. 当前可用的能力（已验证/可用）

| 能力 | 证据级别 | 备注 |
|---|---|---|
| 桌面远程网关（PC 远程唯一入口） | 判据 + Android 15 x86_64 模拟器设备用例 | 手动启动；loopback + adb reverse / 外部通道；发消息 / 流式 / 审批 / 取消 / 文件树 / 预览 / diff / 变更 / 新建项目与会话；附件按 Host 能力位开关，远程网关当前未开放 `attachment.put` |
| 长任务目标模式 | 判据 + 真机注入 | 多阶段契约、阶段验收、自动续跑、重启/压缩恢复、证据化重规划；不自动批准 |
| Flutter 原生 Android 客户端 | 判据 + x86_64 模拟器 | 会话/流式/工具/审批/项目/文件/改动/主题/主机切换；**arm64 未上真机** |
| Android 本机模式 | 判据 + Android 15 x86_64 模拟器 | 独立 Host / 数据 / 项目；本机模型 Keystore；随机端口 + 本地鉴权；**arm64 真机未验** |
| 共享 UI（手机 / 平板） | 判据 | 只读 / 可写由能力表决定；平板双列 / 三列；diff 渲染统一；手机端显示当前连的是 PC 还是本机 |
| 主对话 / 流式 / 工具调用 | 判据 + 真机 | 日常主路径 |
| 压缩（手动） | 判据 + 真机 | 回执“保留最近 20 条、最近 3 轮不切断” |
| 压缩（自动） | 判据 | **真机完整验证未完成**（见 §5.1） |
| 记忆（提取/审批/注入） | 判据 + 真机 | 一轮真实对话新增 2 条；审批降噪已验 |
| 项目工作台机制 | 判据 + 真实项目 | 3 thread / 3 worktree / 3 报告 / gate / 冲突 / 审批 |
| 项目工作台“真实模型 3 并发” | **未证明** | R3 机制通过，但真实模型 3 并发未产出报告 |
| 免费模型插件 | 判据 + 真机 | 上游硬拒 10 个；可见 13 个 |
| DeepSeek 搜索/抓取 | 判据 + 真机 200 | `web_search` 347/352/290ms；`web_fetch` 6,402 字 |
| Windows 真 bash（shell-ops） | 判据 + 真机 | 找不到 bash 会大声失败，不退回 PowerShell 5.1 |
| 三皮肤 / 23 设置分区 | 判据 + 真机走查 | UI 工艺 P2 已验 |
| 删除运行中会话 | 判据 + 真机 | 立即杀命令树 + 墓碑短路；无 FK/无残留 ping |
| 启动维护延迟 30s | 判据 + 真机 | 避开首屏与首条输入 |

---

## 5. 未完成 / 未验证（不要写成“已完成”）

### 5.0 1.17.0 远程与 Android 本机（已交付 / 仍有缺口）

- 已完成：桌面远程网关 M1–M3（只读 → 写 / 审批 / 取消 / 事件流 → 文件树 / 预览 / diff / 变更）；共享 UI 与能力表；
  一次性 6 位配对码 + HttpOnly cookie + 设备上限 8；敏感文件读审批；旧 LAN/TLS/二维码配对与桌面 Host sidecar 删除。
- 已完成：Android 本机模式（自包含 APK、设备内 Host、本机回合、本机模型 Keystore + 保存后热重启 Host、随机端口 + 本地鉴权）。
- 自动化：`tsc` 0；网关/主机判据见 `src/test/host-*.test.ts`、`src/test/gateway-*.test.ts`、`src/test/remote-*.test.ts`、
  `src/test/ui-*.test.tsx`；Android 设备用例脚本在 `android-shell/`。
- **真机覆盖**：Android 15 x86_64 模拟器通过（`docs/architecture/ANDROID-VERIFICATION.md`）；
  arm64 的 PRoot / WebView / 厂商保活 **未验证**。
- **M2 剩余诚实缺口**（ADR-0005 §7）：`run.guidance`、`session.create`、`attachment.put`、
  `session.get` 的工具行形状与 `hasMore` ⇒ 手机暂不能新建会话、上传附件、运行中追加引导。
- **网关只绑 `127.0.0.1`**：手机需 adb reverse 或外部通道；跨网 / NAT / 公网场景未验证。
- **撤销粒度**：停止网关 = 撤销全部已配对设备；没有单设备撤销 UI（设备上限 8）。
- 旧上下文检查点（1.16.334）的证据仍有效，见 `18-CONTEXT-CHECKPOINT-DESIGN.md` / `19-CONTEXT-CHECKPOINT-CRITERIA.md` 与 `CHANGELOG.md`，本条不再重复。

### 5.1 自动压缩（2026-10-29 已真机验证）

- 已验两次（打包 exe + 隔离副本）：① 真实 256 条会话、副本窗口 200k —— 横幅、visible 23 / hidden 239、
  标记 1、刷新后仍在；② 默认 1M 窗口 + 600 条合成会话 —— visible 23 / hidden 581、标记 1、刷新后仍在。
- 仍然没验的一点：**真实用户的 80 万 token 长会话**（机制相同，只是没等到这种会话）。
- 成本面板：已补 `kind="compaction"` + 历史页标签「上下文压缩」（判据 `USAGE-LABEL` / `D6-D`）；
  老记录没有 `kind`，按普通对话显示，不编造。
- 历史说明：1.16.319 只验了手动压缩；1.16.328/329 改阈值与折叠后，旧真机证据不覆盖新形态 —— 上述两次是改后重验。

### 5.2 项目工作台的真实模型 3 并发

- `docs/PROJECTS-MVP-REVIEW.md` §9 明确：R3 用真实会话/worktree/代码任务/gate 跑通，但“真实模型 3 并发跑任务时连续失败/委派等待循环，没有产出报告”；上面的任务是用确定性命令完成并写报告的。
- 结论：**机制可收口；“真实模型多 thread 稳定性”仍未证明**。
- 在它通过前，不应把“项目工作台”标成完全可用。

### 5.3 免费模型的上游限制

- 上游 `/v1/models` 给 26 个；真机可见 13 个；另 13 个被可用性结论隐藏——其中 10 个是上游硬拒（`OpenCode's free tier can only be used from within OpenCode…`），3 个是其它失败/超时。
- `catalog.json` 只对 `kiloRows` 16 条给 `vision`；**没有模态依据的 10 个恰好就是被硬拒/隐藏的那 10 个** ⇒ 真机看不到 `【未知】`。
- 用户已裁定“超时标成不可用没问题”；不要按“瞬时失败被当不可用”去改探测口径。
- 可选：给没有依据的模型发极小图片实测模态（接受=多模态、明确拒绝=文本、其它=未知）。

### 5.4 托盘退出 / 黑框

- 托盘“退出”是否一下就退、还有没有黑框：端到端计时**未验**；退出路径已改成“发出去不等”（有判据+变异）。

### 5.5 297 波遗留四项

- Job Object `KILL_ON_JOB_CLOSE`；
- WebView2 去节流；
- 回退/假绿守卫；
- npx 税。
- 这些是已知未做项；不要重复“发现”，先看是否有新的用户授权。

### 5.7 v1.18.1/1.18.8 长尾与完成态（已交付，但因果未钉死）

- **已完成并发布**：完成回合隐藏继续、继续条阅读列对齐、子代理启动配额/去重/活跃上限、`glob/grep` 精确观察缓存、红判据停滞指纹。
- **单任务 A/B（repo-06）**：修复前 1 轮 = 104.46M total / 4.25M input / 200k output / 283 tools / 234 iter / 2,611s；候选 2 轮均值 = 8.30M / 293.6k / 42.8k / 84 tools / 55.5 iter / 869s；两轮均通过。
- **归因边界**：候选 r1 没有任何非 heartbeat `loopStops`，r2 只触发既有 `completed_unverified`；`red_fingerprint` 两轮都没有真正拦停。因此“token 下降”是观察事实，**不能全部归因于新闸门**；方差和模型采样仍可能是主因。
- **完整 12 任务没有重跑**；1.18.0 的 10/12 vs 9/12 仍是单轮方向性结论。下一批重型任务应先做完整配对评测，见 `20-HEAVY-TASK-HANDOFF.md`。

### 5.6 其他已知限制

- **worktree 合并冲突**：已有「冲突文件列表 + 逐个打开 + 选一边合并/回滚」，**逐文件选 ours/theirs/both 未做**；
- **PR/CI**：只读同步；不创建/合并/修 CI；
- **真实模型并发**：自动化重复触发已加并发上限，但“3 并发稳定产出报告”未证明；
- **`needs_you_pending` / `agent_messages`**：**已补（2026-10-29）**——走通用 `crud.upsert/list/delete` 写穿与重启回填（表早就有，之前只写内存）；判据 `PENDING-PERSIST` PP-1..4；
- **`session_events`**：**已补（2026-10-29）**——`events.archive_before` 按 `keep_types` 保留语义事件
  （`session_meta` / `compaction` / `tool_call` / `tool_result`），其余 >90 天事件先写
  `archives/events/<date>/<session>.jsonl` 再删；维护每天最多一次、每次最多 100 会话；
  可回退：设置 `codem-event-retention { enabled:false }`；
- **`execute_command` 的工作区校验：已决定不做**（不是缺口）。只读越界是必要能力（用户明确裁定）；
  历史上 5–6 次用 `cwd`/字符串判定收紧，都因误伤正常命令（git/npm/跨目录只读）而回退。
  要做只能是 OS 级沙箱（Job Object / 受限令牌），属独立产品决策；**不要再按“加一个工作区校验”重试**。
- **`read_file` base64 分支**：绕过 50 MB 上限；
- **宠物窗 capability**：与主窗共用，自定义命令理论上可调全部（推断，未运行验证）。

---

## 6. 结构债与风险（按影响排序）

| # | 风险 | 影响 | 证据 |
|---:|---|---|---|
| 1 | `session_events` 增长 | **已缓解（2026-10-29）**：90 天前的高频事件先归档 JSONL 再删，语义事件永久保留；见 `event-archive.ts` / `events.archive_before` | `maintenance.ts`、`event-archive.ts` |
| 2 | `execute_command` 不做工作区校验（**设计取舍，非缺口**） | 只读越界是必要能力；写文件的沙箱仍独立生效；历史上多次收紧均误伤正常命令后回退（见 §9） | `lib.rs:2243-2491` |
| 3 | 无 Job Object，只 `taskkill /T /F` | 退出/超时可能留孤儿进程 | 全仓 0 命中 `JobObject` |
| 4 | 桌面网关只绑 `127.0.0.1` | 手机开箱不能跨网访问；需要 adb reverse / 外部通道，跨网未验证 | `phone/gateway/mod.rs` `BIND_ADDR` |
| 5 | `message_count` 多口径 | 计数可能偏差，靠维护对账自愈 | `repo.rs:1052/1964`、`session.ts:686` |
| 6 | 软删三态易分叉 | `hidden=0,trimmed=1` 矛盾态；压缩消息可能复活 | `repo.rs:1255`、`session-jsonl.ts:184` |
| 7 | 中文 FTS 依赖一次性重建 | 老 FTS4 库不重建则中文搜索 0 条 | `bootstrap.ts:584-638` |
| 8 | 镜像预算可把“读不到”伪装成“没内容” | 面板空列表；用户以为数据丢了 | `rust-port.ts:2928-2955` |
| 9 | 数据根两来源 | `CODEM_DATA_HOME` 与 `legacyDbPath` / 设置文件不一致 | `bootstrap.ts:863-870` |
| 10 | 设置分区 23 vs 文档 22 | 文档/走查口径不一致 | `SettingsPanel.tsx` |
| 11 | 网关设备撤销只有“停止 = 全部撤销” | 单台设备丢失只能全部重配 | `phone/gateway/pairing.rs` |
| 12 | Android arm64 未验证 | PRoot / WebView / 厂商保活可能失败 | `docs/architecture/ANDROID-VERIFICATION.md` |
| 13 | dream 皮肤缺 6 个语义令牌 | 状态色/浮层底不随梦幻皮肤 | `skin-dream.css` 0 处 |
| 14 | 巨型单文件 | 改 CSS/App/Settings 风险高、review 难 | `styles.css` 21.5k 行、`App.tsx` 6.4k |
| 15 | 视觉回归资产在 `.preview-shot/` | 干净 clone 无法复跑像素/CDP 取证 | `.gitignore:143` |

---

## 7. 文档债（这次重编要解决的）

| 文档 | 最后口径 | 问题 |
|---|---|---|
| `docs/PROJECT-GUIDE.md` | 823 KB；头部已更新为 2026-11-05（v1.18.16 已发布），正文“当前状态”仍是 1.16.305 | 版本/测试数/目录树/文档导航都过时；太大，没人通读 |
| `AGENTS.md` | 2026-11-23，v1.18.16 | 命令/发版规程仍权威；详细状态以本套与 `20` 为准 |
| `docs/NEW-SESSION-START.md` | 2026-11-04 重写 | 只作短入口，指向 `20`/`00`/`09`；旧 1.16 待办已清除 |
| `docs/HANDOVER-2026-10-17.md` | 1.16.329 | 三条主动脉仍有效；命令面“全在 lib.rs”等细节过时 |
| `docs/GAP-LIST.md` | 最高记录 1.16.305 | 声称“唯一当前缺口清单”，但 1.16.306–330 未回填；机器状态停在 1.16.181 |
| `docs/TODO.md` | 旧 | 与 GAP-LIST 重复；多数已做完 |
| `docs/CODEM-FEATURES.md` / `项目功能树-全量.md` | 2026-09-09/10-22 | 2779 条叶子仍有用，但不含 10 月项目工作台/OFM 等新增 |
| `docs/UI-DESIGN-SYSTEM.md` | 877 行 | 至少 3 处计数过时（1.4 万行、22 分区） |
| `docs/` 根目录 | 根级 173 md + 本套文档 / 309 MB | 大量历史稿、游戏美术、截图；文件名像“当前待办”的很多已过期 |

**本次处理**：新增/刷新 `20-HEAVY-TASK-HANDOFF.md`（重型任务交接）、`NEW-SESSION-START.md`（短入口）与 `AGENTS.md` 的当前基线；旧 `PROJECT-GUIDE` 仍保留历史正文，不整本重写。新对话以 `20` + `00` + `09` 为准。

---

## 8. 建议的下一步（按优先级，供接手者参考）

### P0：v1.18.16 已发布，下一批重型任务先做完整评测

1. v1.18.0 / v1.18.1 / v1.18.8 均已发布，`Latest` 为 1.18.8；工作区应保持干净。
2. **完整 12 任务跨实现评测**：旧构建 vs 新构建，至少 2 轮；跑批期间不构建、不跑全量测试；用官方 collect/dedupe 口径，区分通过率与 token/墙钟。
3. **长尾闸门因果验证**：同一长尾任务旧/新各 2 轮，解析 console 里 `subagent`、`[CACHE HIT]`、`red_fingerprint_*` 是否真的触发；没触发就不能归因。
4. 评测前先确认 repo-11/12 的 fixture 与判据一致；两侧同败不是模型问题。
5. 新对话的开场白、证据等级和验收口径见 `20-HEAVY-TASK-HANDOFF.md`。

### P1：远程与 Android 的关键“未验证”

4. arm64 Android 真机：PRoot / WebView / 厂商保活；
5. M2 诚实缺口：`run.guidance`、`session.create`、`attachment.put`、`session.get` 形状与 `hasMore`；
6. 单设备撤销 UI；跨网 / NAT 通道真机；
7. 自动压缩的“真实 80 万 token 会话”；项目工作台真实模型 3 并发；托盘退出计时；免费模型模态实测（可选项）。

### P2：结构债（需要产品/风险取舍）

8. ~~`execute_command` 的工作区/沙箱边界~~（**已决定不做**：只读越界必要，历史多次收紧回退；见 §5.6/§9）；
9. Job Object `KILL_ON_JOB_CLOSE`；
10. ~~`needs_you_pending` / `agent_messages` 落库~~（**已补**；见 §5.6，判据 `PENDING-PERSIST`）；
11. ~~`session_events` 的保留/归档策略~~（**已补**；90 天 + 语义事件保留 + JSONL 归档，见 §5.6）；
12. worktree 合并冲突逐文件选边 UI（列表/打开/整体选边已有，逐文件未做）；
13. dream 皮肤令牌：定义/注入/回退已有（`skin-dream.css` + `--dream-*`）；只剩「值优先编号 → 语义命名」可选；
14. ~~`ChatPanel.showWorkbench` / `SpaceSwitcher`~~（**已删除**；Sidebar 只剩一行注释，2026-10-29 核实）。

> 这些是建议，不是承诺。涉及产品取舍/发版的，先问用户。

---

## 9. 不要重复劳动（已被证否/已决定不做）

- **E1+E2（把变更追踪搬到回合边界）**：B 切片已吃掉大头收益，剩余约 0.6% ⇒ 不做。
- **持久 pwsh 会话**（对标 DSH 常驻 shell）：只影响每次命令 ~256ms 地板，落在客户端 1.1% 邻域 ⇒ 不做。
- **应用内自扫搜索性能**（约 1.9% 墙钟）：需 Rust 原生搜索/新增依赖，风险大于收益 ⇒ 暂不做。
- **297 波遗留四项**：见 §5.5；没有新授权不要动。
- **给 `execute_command` 加工作区校验**：已决定不做（§5.6）。只读越界必要；历史上 5–6 次收紧都因
  误伤 git/npm/跨目录只读而回退。要真做只能上 OS 级沙箱，别再写 cwd/字符串判定。
- **用提示词治本**：真机验证过提醒不是分水岭；不要用“再加一段提示词”代替结构修复。
- **短步目标模式 / 每轮改目标 / 用 DSH goal mode 开发本仓库**：仍然禁止（2026-10-15）。**长程里程碑目标模式**是产品能力，允许（ADR-0006）。
- **按标题相似度挑会话交接**：已修；必须用 `handoff_to_new_session`。
- **免费模型“超时=不可用”**：用户已裁定没问题；不要改探测口径。
- **恢复桌面 Host sidecar / 旧 LAN·TLS·二维码配对 / 自建中继当 PC 远程入口**：已删除；PC 远程只走桌面网关，Host 只服务 Android 本机。
- **让 Host 接管桌面数据 / 桌面与手机共用数据库**：ADR-0004 Phase 3 已取消（ADR-0005），不要再做迁移。
- **给手机再写一套聊天 UI**：共享 UI 是唯一实现，行为漂移无法测。

---

## 9.5 长程目标模式 + 远程新建/隧道（v1.18.0 已交付）

> 详细读数：`docs/architecture/GOAL-MODE-VERIFICATION.md`；设计：`ADR-0006`、`REMOTE-ACCESS-TUNNELS.md`。

- **长程目标模式**（不再禁止；仍禁止「短步目标 / 每轮改目标 / 用 DSH goal mode 开发本仓库」）：
  多阶段消息自动进入 → 只读深规划（3–12 阶段 DAG）→ 阶段执行复用 `executeSessionTurn` →
  确定性验收（命令/测试/工件）→ 证据触发重规划（保留已完成阶段）→ 预算默认无限。
  设置项：`codem-goal-mode` / `codem-goal-resume` / `codem-goal-budget`；状态条在输入区上方。
- **真机 G5 已通过**：3 阶段全部 done、契约验收 A1–A4 全过、340s / 2039 tokens / 11 条证据 / 8 条决策。
- **手机远程新建会话/项目**：`session.create` / `project.list` / `project.create` 写桌面同一份库；
  手机面板有项目选择、新建项目、失败原因可见。
- **网关 B2**：默认随桌面自启（`codem-gateway-autostart`）；设备表落盘（只存 token sha256）；
  优先 `127.0.0.1:41873`；设置页可看设备并单台撤销；**重启桌面后旧 cookie 仍有效**（真机 7/7）。
- **B4 跨网**：真实 Cloudflare quick tunnel、真实 Tailscale tailnet、TLS 反代两条 Host 分支全部通过；
  Tailscale 控制台已开启 HTTPS + **Serve + Funnel**，`tailscale serve/funnel --bg 41873` 后
  `https://win-6rsgb5ac85l.taile10bc6.ts.net/` 实测配对/建会话/撤销全过（`tailscale-live-report.json`）。
  Funnel 是公网入口；不需要时 `tailscale funnel --https=443 off`。
- **B3 Android**：x86_64 模拟器 **26/26** 设备用例通过（新建会话/真跑一轮/审批/继续/深链/附件/文件/响应式/无崩溃）；
  Doze `force-idle` 后 Host 进程仍存活；**arm64 无法在本机验证**（QEMU2 在 x86_64 主机拒绝 arm64 镜像）。
- **工具挂起已修**：`execute_command` 子进程 stdin = null（交互式 `npx` 不再等输入），
  判据 `exec_stdin_closed_so_interactive_prompts_fail_fast` + `exec_spawn_config_must_null_stdin`。
- **仍未验证/未做**：原生客户端第二台 Tailscale 手机闭环、相机/音频/富媒体、电池优化白名单引导、OEM 后台策略、arm64 真机。

---

## 9.6 Flutter 原生 Android 客户端（v1.18.0 预览）

> 设计：`docs/design/MOBILE-DESIGN.md`；ADR：`docs/architecture/ADR-0007-NATIVE-ANDROID-CLIENT.md`。

- 新增 `mobile/` Flutter 工程（包名 `io.codem.codem_mobile`），原生 UI 取代 WebView 作为主手机端；
  `android-shell` 保留为历史/调试壳。
- 已落地：设计 tokens/主题/组件、会话列表、聊天流式、工具卡、审批、停止、主机列表/切换、
  项目、改动 Sheet + diff、文件树/文件预览、系统通知、前台服务、系统分享、
  深/浅主题、演示数据；图片选择/上传在本地 Host/演示可用，远程网关未开放
  `attachment.put` 时入口会按能力位禁用（不画一个点了必失败的按钮）。
- 零配对码：Tailscale Serve 注入 `Tailscale-User-Login` 时，网关在
  loopback + `*.ts.net` + 非 Funnel 三项都满足时自动登记设备并下发 cookie；
  同一登录 + 同一设备名只保留一台，撤销后进 deny-list，需配对码重新认领。
  Funnel/公网/自定义反代仍走 6 位配对码。
- 协议复用：`host.hello`、`session.list/get/watch/changes/change.diff`、`project.list`、
  `prompt.send`、`run.cancel`、`approval.respond`、`workspace.list/read`；附件方法
  仅在 Host 能力位支持时使用。
- 验证：`flutter analyze` 0 issue；`flutter test` 10/10；x86_64 release APK 安装到模拟器并截图；
  Release 另附 `Codem-Mobile-1.0.0-arm64.apk`（arm64-v8a，debug 签名预览）；
  `CodemForegroundService` 实测 `isForeground=true`（通知渠道 `codem.connection`）。
- 已知限制：本机 Host 启动/发现未接；cookie 暂存 SharedPreferences
  （正式发布前换 Keystore）；arm64 预览包已提供但发布环境未做完整真机回归。

---

## 10. 30 秒核对命令

```powershell
git status -sb
git log --oneline -3
npx tsc --noEmit
npx vitest run
gh release list --limit 3
node tools/audit/scan-report-sites.mjs --check
```

如果这些与本文不一致：**以实测为准**，并更新本文。
