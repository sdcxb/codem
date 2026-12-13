# 超大会话读路径根治计划（推翻“跳过/截断”）

日期：2026-12-12
状态：执行中
前置：`docs/plans/2026-12-11-memory-verification-plan.md`

## 0. 为什么推翻上一版

上一版为了防 OOM 加了两个**语义上有损**的兜底：

- `RustMessageMirror` 超过 64MiB/5000 行就 `truncated`；
- 维护对 `message_count > 5000` 的会话直接跳过 trim/backfill。

用户指出：如果某个项目全是超大对话，这些会话将**永远不被维护、模型永远只看尾部**。这是绕开问题，不是解决问题。

本计划的目标不是“让峰值变小”，而是**让任意大小的会话都能被正确读取、维护、分页、组装上下文**。

## 1. 根因

1. 读 API 的正确性仍依赖“整会话驻留”：`listMessages` / `ensureLoaded` / `listMessagesFromIndex`。
2. 维护（trim/backfill/FTS）在渲染进程做，必须先把整会话读进 JS。
3. Agent 上下文一次 `listMessages` 拿全量，再在内存里压缩。
4. fork/手机/gateway/线程历史复用全量读。
5. 日志 hydrate 一次解析整份 JSONL。

## 2. 目标架构

### 2.1 读边界

- **UI**：只读 `messages.page`，永不整会话。
- **模型上下文**：只读“按预算从新到旧”的分页窗口；预算由 token/字节决定，不设存储上限。
- **维护**：Rust/SQL 直接对表操作，渲染进程零驻留。
- **回填/迁移**：流式扫描 → 每页 upsert/FTS，内存 O(page)。
- **fork/导出/手机/gateway**：流式复制/分页传输，不构造整会话数组。
- **镜像**：只是可选缓存，不是正确性前提；不再有“超过 N 行就不可用”的语义。

### 2.2 新增引擎能力

| 命令 | 作用 |
|---|---|
| `messages.trim` | 按 session 直接裁剪旧索引行（SQL），返回删除数/剩余数；不读正文 |
| `messages.scan` | 按 keyset 返回一页（已有 `messages.page`，扩展 `include_hidden/tool_calls`） |
| `messages.stats` | 总量/可见/隐藏/最早最晚，O(1) 索引 |
| `messages.context`（可选） | 引擎侧按预算返回上下文页，减少 IPC 往返 |

### 2.3 日志

- `session-jsonl` 增加**流式记录迭代器**（每行回调，不累积全量）。
- `backfill` 用流式迭代器写页；`hydrate` 只用尾部窗口，禁止整份 parse。
- FTS `keep_ids` 改为引擎侧按页重建，不再把全量 id 列表送 IPC。

## 3. 分阶段

### P0 维护去整会话化（本轮必须完成）

- Rust `messages.trim`。
- TS `trimIndexedMessages` 改为逐会话调用引擎命令；删除 `MAX_TRIM_SESSION_MESSAGES` 跳过。
- 维护仍可有“每轮处理数量上限”（资源调度），但**只允许推迟，不允许因大小跳过**；超大会话也必须在后续轮次被处理。
- 判据：10 万行会话 trim 成功；连续 3 轮能覆盖全部会话；渲染进程不加载正文。

### P1 回填流式化

- `readSessionMessages` 旁路新增 `forEachSessionLogRecord`。
- `backfillSessionLog` 批处理；删除 `MAX_BACKFILL_SESSION_MESSAGES`。
- 判据：5 万行日志回填，峰值只与 batch 有关；全部会话最终覆盖。

### P2 Agent 上下文分页

- `buildMessages` 改为 paged context window（从新到旧，token/字节预算）。
- 不再要求“整会话数组”；预算外由压缩/分段机制承担。
- 判据：100 万字符会话可发送；上下文包含最近完整轮次；无 `truncated` 语义。

### P3 内部读者分页

- fork/导出/手机/gateway/thread-history/context-switch/memory-extraction 改页/流。
- 判据：每个路径都有 10 万行夹具，内存 O(page)。

### P4 删掉有损兜底

- 删除 `MIRROR_SESSION_MAX_ROWS/BYTES` 的“不可用”语义（可保留缓存上限，但 miss 自动分页）。
- 删除 `skippedOversized` 相关字段/测试，改为 `deferred`（只推迟不跳过）。
- 删除 `listMessages` 在 UI/上下文热路径的使用。

## 4. 验收

- 单会话 50 万消息：打开/滚动/发送/trim/backfill 全通过。
- 所有会话都是 10 万+ 时，维护连续 3 轮覆盖 100%，无跳过。
- 渲染进程峰值 < 500MB（5M 库、100 次滚动、发送一轮）。
- 无“超大就不可用/只显示尾部”的用户可见状态。
- 全量测试 + tsc + 安装版真机。

## 5. 纪律

- 不用“调大阈值/跳过”代替分页。
- 每个阶段先有红判据，再实现；变异自证。
- 每阶段独立提交，失败可回退。

## 6. 执行状态（2026-12-12）

| 阶段 | 状态 | 证据 |
|---|---|---|
| P0 维护去整会话化 | 完成 | Rust `messages.trim_candidates` + `messages.trim`；50k 行 100×500 批；20k TS 零 `ensureLoaded/list`；trim 不再按大小跳过 |
| P1 回填流式化 | 完成 | `backfillSessionLogFromIndex` 一页一 IPC；20k 行测试；删除 `MAX_BACKFILL_SESSION_MESSAGES`/`skippedOversized`；持久化 rotation cursor 覆盖全部会话 |
| P2 Agent 上下文分页 | 完成 | `context-window.ts` 4M 字符预算；20k/50万条惰性分页；`buildMessages` 零整会话读 |
| P3 内部读者分页 | 完成 | fork/thread-history/context-switch/memory-extraction/runtime-invariants/time-context/gateway snapshot/subagent parent window 全部改页；20k 夹具断言零全量读 |
| P4 删除有损兜底 | 完成（消息路径） | 维护/回填/上下文不再有“超大就跳过/不可用”；镜像 64MiB/5000 行只作为显式缓存上限，不再是正常读的正确性前提 |
| P5 事件日志 | 完成（消费路径） | `events.page`（keyset，1..500）+ `events.latest`（SQL MAX）；time-context 只读最大时间戳，runtime-invariants 流式分页；20k 事件测试 |
| P6 日志镜像大文件 | 完成 | `readSessionLogTail` 从 EOF 反向读（1MB 起、16MB 硬预算，201MB 日志实测 1,048,576B / 7.4ms）；>64MiB 不再 failed，hydrate 返回尾部窗口 + 后台流式重建 |
| P7 耐久事实 | 完成 | `message_log_durable` + `messages.mark_log_durable`；D2 摘要核验后单条 SQL 落 500k 标记（1.2s）；trim 不再建 id Set |
| P8 单语句裁剪 | 完成 | `messages.trim_session`：一个写事务、一条 UPDATE、只回计数；100k 行 399ms（debug），500k 实测 90s 内裁 499,500 条 |
| UI 默认亮色 | 完成 | 暖纸四层、828 阅读列、右栏卡片、16px composer；`light-v2-visual-contract` 25 条、`scan-ui` 0/0 |

### 最终验证（2026-12-12，1.18.22）

- 全量：**1057 文件 / 10757 passed / 18 skipped**
- Rust：**270 passed / 0 failed / 1 ignored**
- `tsc --noEmit`：0；上报点 324/324
- 500k 单会话（安装版，201MB JSONL）：
  - 打开/选择会话：无 34.8s 阻塞；100 次 PageUp 后 renderer **506.2MB**，宿主 91.8MB，无 OOM
  - 耐久自举：500,000 条在 60s 内完成（摘要核验 + 单条 SQL）
  - 裁剪：**499,500 条在 90s 内完成**（`messages.trim_session` 单语句）
  - 主对话仍按 200 条窗口虚拟化；完整历史走 FullHistory 分页（100 次 PageUp 在窗口尽头是 no-op，不是数据丢失）
- 5M / 20GB 库（安装版）：
  - BootSplash ready **约 40s**（81s→40s；根因是 seam 动态 import 46.8s，已移到 ready 后；旧版曾 15% 卡死/75% 卡 2 分钟）
  - 100 次 PageUp 后 renderer **357MB**，宿主 87MB，无 OOM、无失败横幅
  - 搜索侧车回填改为首屏 ready 后每批 5 会话、批间让出，搜索工具在回填完成前如实说“索引重建中”
- 500k 库（非单会话）：renderer 416MB → 100 次 PageUp 后 464MB，宿主 87MB
- 亮色截图：`.preview-shot/light-final-root.png`（实机安装版）；5M 截图：`.preview-shot/light-5m-ready2.png`

### 最终验证（2026-12-13，1.18.23 安装版复验）

本版把两项此前已接受、未提交的改动一起收口，并在真机复验：

- **goal1 · 持久化 DisplayView 切换事实**：新增 `display_state` 表与 `display-state.ts` / `display-state-backfill.ts`；读路径不再靠"扫完整时间线"去证明有没有 switch，老库缺行由启动后台回填（每轮 ≤50 会话、按缺行集合天然续跑，失败只留日志）。
- **goal2 · 静默不可操作的存储错误**：`quiet-log.ts` 给每个失败打稳定指纹与结构化错误码，`persist-alert-gate.ts` 决定"提示 / 只记 JSONL"；49 个 `writeLostError` 调用点把"真的写丢失"与"瞬时可重试"分开。诊断（`<workspace>/.codem/logs/storage-errors.jsonl`）与控制流一条不少，只是不再用"用户没有动作可做"的横幅打断。

数字（2026-12-13 实测）：

- `tsc --noEmit`：**0 错误**
- 全量 `npx vitest run`：**1060 文件 / 10811 passed / 18 skipped / 0 failed**（186.5s；无已知 load flake 复发，未单跑重试）
- Rust `cargo test --manifest-path src-tauri/codem-db/Cargo.toml`：**277 passed / 0 failed / 1 ignored**（15 个测试目标，含新增 `tests/display_state.rs`）
- NSIS：`Codem_1.18.23_x64-setup.exe`（75,235,159 B）sha256 `5cde2fd98830d01381682747a6cc1ba031991cdb5c09580c33be4520aca36ac3`；签名 key id `1214c3c700876359`；`verify-update-manifest.mjs` 五项全过
  - ⚠️ `--remote` 复核（问题 1 项）：GitHub 上 v1.18.23 现有资产 sha256 `658358c6ab1dcd250b7e4b08a19774dc1ed0d545d09a8eaafef6747403df0409`，与本机新构建**不是同一个文件** ⇒ 这份 `latest.json` 只有在**重新上传安装包**之后才能作为 release 资产发布。更新器读的是 `releases/latest/download/latest.json`（发布资产），不是仓库里的这份，所以本次提交本身不影响线上。
- 安装版 5M 库（`CODEM_DATA_HOME=C:\stress-codem\appdata5m`，库文件 22.1GB / 数据根 42.2GB，CDP 9428）：
  - 升级后**首次就绪 54.2s**：renderer **477MB** / 宿主 95MB；启动过程完整经过 15% → 75% → 就绪，无卡死
  - **热启动 6.2s**：renderer **205MB** / 宿主 89MB
  - 两次都**没有**「操作没有生效 / 数据保存失败 / 超过 60 秒」存储提示（就绪时与收尾各查一次）
  - 截图：`.preview-shot/final-accepted-5m.png`（安装版、浅色）
  - ⚠️ 首次 54.2s 比上一版记录的「约 40s」慢。本次**没有**把原因钉死：可能是升级后一次性迁移/回填，也可能是上一次启动在启动屏被强制结束后的恢复；热启动 6.2s 只能说明**稳定态没变慢**，不能反推首次的构成。
- P2/P3 残留（按验收口径记录，本轮未处理）：**死哨兵（dead sentinels）未清、H8 措辞、H7 未解决**。

### 仍然保留的边界

- **生产消息/事件的整会话数组调用 = 0**：
  - `agentic-loop` 请求前不再 `listVisibleMessages`，改用 `_lastRawMessagesForIteration` 的有界窗口；水位窗口标记 `visibleScope=window`。
  - fork/mobile 改 `listDisplayMessagesPage` / `forEachDisplayMessageAscending`：20k 分叉/手机测试零全量调用、每页 ≤500。
  - `App.tsx` 宠物 Token 气泡也改 `listMessagesPage(500)`。
  - `readContextHistory` 仅测试使用；生产只用 `readContextHistoryPage`。
  - `EventLog.readAll` 仅方法定义/测试替身 fallback，生产消费点 0。
- **no-switch DisplayView 仍要分页扫完整时间线来证明“没有 switch”**：内存 O(page)，IPC O(n)。没有可靠的廉价 switch 标记（`context_epochs` 可能陈旧、`segmentSeq` 对 compact epoch 不可靠），所以没有用错捷径；这是性能边界，不是不可读。
- 批量 trim 的镜像同步已补：resident tail 窗口按 keep 标记并保留 partial；窗口外由下一次加载与引擎对齐。
- 耐久摘要不一致时仍退回逐批 500-id 标记（慢但正确）；要再快需引擎侧 subset diff，未放宽闸门。
- 5M 启动约 40s（20GB 冷库）：已消除卡死/假失败横幅；仍不宣称 <10s。
- 主对话 200 条窗口是 UI 设计；完整历史走 FullHistory 分页。




