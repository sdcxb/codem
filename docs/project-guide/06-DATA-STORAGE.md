# 06 · 数据结构与存储

> 基线：1.18.38 ｜ 2027-01-01（运行和测试证据见 `09-CURRENT-STATE.md`）
> 供应商凭据：`apiKey` 显式为空字符串表示删除，不等于缺少明文字段。写回时清除对应密文和内存缓存，读取只对匹配的密文回填。异步补封存按最新设置核对原值，避免覆盖删除。
> 源码：`src-tauri/src/storage.rs`、`src-tauri/codem-db/src/{engine,repo,crud,migrate,content,search,docs}.rs`、`src/core/storage/*`。
> 语义：消息 JSONL 是会话消息权威日志；内容库是可恢复投影；搜索库和文档库是可重建索引；主库仍含业务事实，不能从消息日志整体重建。

---

## 1. 存储分层

| 层 | 载体 | 权威性 | 说明 |
|---|---|---|---|
| 会话消息权威副本 | `<数据根>/sessions/<sessionId>.jsonl` | **消息权威** | append-only 快照 / delta / tombstone；同 id 后写者胜；可重建消息投影与 FTS 输入，但不含其它主库业务域 |
| 元数据主库 | `<数据根>/codem-db-rust.bin`（SQLite/WAL） | **业务状态** | 项目、会话元数据、设置、事件、记忆、任务等；不能丢掉后仅靠 JSONL 还原 |
| 内容库 | `<数据根>/content/index.db`（SQLite/WAL） | 消息内容投影 | `messages`、`tool_calls`、`attachments`；迁移前/失败时读取回落主库；默认内容拆分 |
| 搜索库 | `<数据根>/search/index.db`（SQLite/WAL） | 可重建派生索引 | 独立 FTS5 `session_fts`，CJK bigram；`search.backfill` 可分批补建，未就绪要报告重建中 |
| 项目文档库 | `<数据根>/documents/index.db`（SQLite/WAL） | 可重建内容/检索 | 文档、页、块、分块、向量等；与会话消息内容库不同 |
| 特殊事件 | 主库 `session_events` | 事件记录 | 含压缩、工具配对等信息；默认保留语义事件，过期高频事件归档见 §7.2 |
| 镜像/缓存 | 设置、消息/事件/域镜像、`recovery_data`、`turn_file_changes`、`v2_sessions` | 按各域契约 | 仅把明确派生且具恢复源的数据当可丢；不可笼统称为缓存 |

### 1.1 数据流

```text
UI / AgenticLoop
 ├─ createMessage
 │   ├─ appendSessionMessage → sessions/<sid>.jsonl（消息权威日志）
 │   └─ writeMessageIndex → messages.upsert_index（内容投影；失败按错误策略处理）
 ├─ updateMessage
 │   ├─ 快照或 appendSessionDelta → JSONL
 │   ├─ 更新消息投影
 │   ├─ 仅正文变化 → 重写 FTS
 │   └─ status→done/error 补 assistant_text 事件
 ├─ deleteMessage
 │   ├─ ① 删索引（>50 行须 confirm_bulk）
 │   ├─ ② 删镜像 / FTS
 │   ├─ ③ 追加墓碑
 │   └─ ④ 清日志镜像
 └─ EventLog.append → 队列 → events.append → 主库 session_events

设置：setSetting → 同步镜像 + 写穿 → 主库 settings
文档：输入 → `documents.*` → documents/index.db
维护：消息 JSONL 恢复消息投影；搜索库分批回填 FTS；各库分别维护
```

---

## 2. 数据根与路径

### 2.1 库路径优先级（`src-tauri/src/storage.rs`）

| 档 | 来源 | 语义 |
|---:|---|---|
| 优先 | `CODEM_DATA_HOME` | 整个数据根，优先于库路径覆盖 |
| 次优先 | `CODEM_DB_PATH` | 仅指定主库文件；不等于搬迁全部用户文件 |
| 默认 | Windows `dirs::data_dir()` | 通常为 `%APPDATA%\com.codem.app` 下的库 |
| 兜底 | XDG、用户目录与 `.codem-portable/` | 解析细节以 `src-tauri/src/storage.rs` 为准，不回退裸相对库文件 |

- 渲染层 `resolveDataRoot` 由 `storage_info.path` 得出库文件父目录，失败才回退 `getAppDataDir()`；JSONL、附件、spill、事件归档走这条路径。Rust `StorageState::data_root` 优先隔离根，否则取主库父目录。`CODEM_DB_PATH` 可改变这些新写入的落点，并不自动迁移旧文件或改变全部应用目录；
- 两个环境变量同时存在：取 `CODEM_DATA_HOME` 并告警；
- 非标准位置：告警 + `storage_info` 暴露 `standard/reason`；
- Rust `StorageState::data_root()` 对隔离根、数据库父目录作独立解析；已移除的 Our Free Model 只剩旧目录/进程的升级清理，不再有运行时数据路径。

### 2.2 `%APPDATA%\com.codem.app\`

| 路径 | 用途 |
|---|---|
| `codem-db-rust.bin` | Rust 引擎库（与旧 WASM `codem-db.bin` 刻意分开） |
| `codem-db-rust.bin-wal` / `-shm` | WAL / 共享内存 |
| `codem-db-rust.bin.corrupt-<ts>[,-wal,-shm]` | 判损坏时整组改名备份 |
| `sessions/<sid>.jsonl` | 权威会话日志 |
| `content/index.db`、`search/index.db`、`documents/index.db` | 消息内容、会话全文、项目文档三个独立库，各自考虑 WAL 与共享内存 |
| `archives/events/<本地日期>/<安全会话名>.jsonl` | 事件归档，不替代会话消息日志 |
| `phone-pairing.json` | 桌面网关配对设备与令牌摘要（应用数据目录） |
| `dsh-cua-home/`、`dsh-cua-workspace/` | `dsh_cua_mcp_info` 为随包 CUA 建立的运行目录，不是本机 DSH profile |
| `attachments/<id>-<name>`（+ `.tmp`） | 外置附件正文（>64 KB；DB 存 `file:<路径>`） |
| `spill/<sid>/` | 超大工具结果 `.txt` 和 MCP 二进制 `.bin`。默认永久保留，不随压缩删除；显式 `pruneSpillFiles` 可传正天数，删除会话会调用 `deleteSessionSpillFiles` |
| `.codem/skills/` | 技能安装目录 |
| `workspace/` + `AGENTS.md` | 全局对话默认工作目录 |
| `data-home.json`（+ `.tmp` / `.corrupt-*`） | 数据目录台账 |
| `codem-index-rebuild-needed.json` | 索引重建标记（自愈入口） |
| `codem-runtime-YYYY-MM-DD[.N].log` | Rust 运行日志（4 MB/段、24 MB 目录、14 天、脱敏） |
| `codem-crash.log` | panic 现场 |
| `active-run.json` | 崩溃检测标记（正常退出删除） |
| `codem-db.bin` | 旧 WASM 库（迁移源，只读打开） |

**不在主库表内**：`~/.codem/settings.json`、`<项目>/.codem/settings.json`、`.codem/settings.local.json` 是分层配置文件，别与 app data 下的 Rust 数据库混为一谈。被移除的 `extensions/our-free-model/` 不再作为设置或运行时位置；遗留清理实现见 `storage/legacy-free-model.ts` 与 `src-tauri/src/legacy_cleanup.rs`。各功能目录是否随 `CODEM_DB_PATH` 移动不等同于整根隔离；需要整根时使用 `CODEM_DATA_HOME`。

---

## 3. SQLite：主库、内容库、搜索库、文档库

> 表/列和迁移随拆库持续演进；不要把旧「40 张」口径套到四种库。`schema.sql` 是业务主库真源；`content.sql` 描述消息、工具、附件；搜索库含 `search_state` 与 FTS5 `session_fts`；`documents.sql` 描述独立文档索引。

### A. 会话 / 消息 / 事件

| 表 | 用途 | 关键列/说明 |
|---|---|---|
| `projects` | 项目 | `id/name/path/description/pinned/created_at/last_accessed_at`；`""` 行是“全局对话”种子 |
| `sessions` | 会话目录 | `id/project_id/title/model/created_at/last_message_at/message_count/pinned/is_internal`；+迁移列 `parent_id/sort_order/execution_mode/worktree_path/worktree_branch/correction_mode/deep_thinking_mode/preserve_executor` |
| `messages` | 单文件兼容/影子行；拆分后消息正文在内容库 | 规范行投影；主库表结构不能代表正文实际落点 |
| `context_epochs` | 检查点派生索引 | `id/session_id/seq/cutoff_message_id/removed_count/kept_count/trigger_kind/created_at`；权威仍是 marker metadata，表只供查询/审计 |
| `tool_calls` | 工具调用 | `id/message_id/tool/args/result/status/metadata`（args/result/metadata 为 JSON 文本） |
| `attachments` | 内容库附件元数据/正文引用 | `id/session_id/message_id/name/type/path/content/preview/sandbox_path/mime_type/size/added_at`；大正文可外置文件 |
| `message_feedback` | 赞/踩 + 备注 | `feedback CHECK('like'\|'dislike')`、`note/version/created_at/updated_at` |
| `session_events` | 追加式事件，另有归档维护 | `seq AUTOINCREMENT/session_id/event_type/payload/timestamp`；`idx(session_id,seq)` |
| `turn_file_changes` | 回合文件变更 | `before_tree/after_tree/patch/patch_sha256/changed_files/current_brief/status` |
| `needs_you_pending` | “待你确认”提问 | 通用 CRUD 写穿、storage port 注册后回填；勿按旧代码注释认为未使用 |
| `agent_messages` | 智能体间消息 | `pending-persistence.ts` 通用 CRUD 写穿、端口就绪时回填 |
| `v2_sessions` | 整会话 JSON | `messages/total_usage` 为 JSON 文本，见 `storage/v2-session.ts` |
| `message_log_durable` | 存储引擎耐久标记 | 主库与内容库均可建；只有确认已写入 JSONL 的记录才能进入索引裁剪候选 |
| `session_display_fact`、`session_display_epoch` | 显示视图换段事实及版本 | 未知不能直接视为无切换；见 `display-state.ts`、`display-state-backfill.ts` |

### B. 恢复 / 草稿 / 待办（3）

| 表 | 用途 |
|---|---|
| `recovery_data` | `PK=session_id` 的恢复快照（`storage/settings.ts`） |
| `prompt_drafts` | 提示词草稿/版本 |
| `todo_lists` | Todo 列表（`todos` JSON） |

### C. 知识库 / 笔记 / 图谱（10）

| 表 | 用途 |
|---|---|
| `notebooks` | 笔记本（名称/描述/摘要/来源数/分块数） |
| `notebook_sources` | 来源（PDF/DOCX/文本/URL；`status/chunk_count/error_message`） |
| `notebook_chunks` | 分块 + `embedding BLOB` + token 数 |
| `notes` | Markdown 笔记（`content/tags/pin_order`） |
| `note_links` | 笔记双链 |
| `note_versions` | 笔记版本历史 |
| `flashcards` | 闪卡（SM-2：`ease_factor/interval_days/repetitions/next_review`） |
| `graph_nodes` | 知识图谱节点（`entity_type/description/source_ids/chunk_ids/community_id`） |
| `graph_edges` | 图谱边（`relation_type/weight`；无唯一约束） |
| `notebook_groups` | 笔记本分组（自引用 `parent_id`） |

### D. 任务 / 团队

| 表 | 用途 |
|---|---|
| `squads` | 团队模板（leader/instructions/project/archived） |
| `squad_members` | 成员（agent/role） |
| `issues` | 结构化任务（status/priority/assignee/project/squad/session/labels） |
| `issue_comments` | 评论（author/is_system） |
| `inbox` | 全局通知（category/source/read/archived/priority） |
| `delegation_tasks` | 跨会话委派（source/target/task/status/result/project；4 索引） |
| `goals` | 目标（status/priority/parent/success_criteria；自引用） |
| `goal_contracts`、`goal_plans`、`goal_phases` | 长程契约、版本化计划和阶段状态 |
| `goal_evidence`、`goal_decisions` | 阶段验收证据及决策记录，见 `core/goal/store.ts` |

### E. 配置 / 凭据 / 账号

| 表 | 用途 |
|---|---|
| `settings` | `key/value/updated_at`，一行一键 |
| `mcp_servers` | MCP 服务器配置（JSON） |
| `quick_phrases` | 快速短语（category/usage_count） |
| `accounts` | 账号（`access_token/refresh_token` 明文列） |
| `agent_profiles` | Agent 画像（identity/domain/scope/skills/experience） |
| `memory` | `memory.get` / `memory.set` 读写的记忆 payload；正文、归属和状态以它为准 |
| `memories`、`memories_fts` | 按条检索镜像和全文索引，`memories.replace_all` 同步；可选向量检索，不是第二份权威记忆 |

### F. 成本 / 遥测（2）

| 表 | 用途 |
|---|---|
| `cost_records` | 每次调用 token/成本/时长；孤儿由触发器清理 |
| `telemetry_events` | turn/tool/错误事件；按水位裁剪 |

### 分库路由

- 搜索默认 `CODEM_FTS_ENGINE=search`；主库的旧索引冻结，`main` 可切兼容形态，搜索侧车打不开也会尝试降级并在 health 报告。老主库 FTS4 不代表当前搜索库形态。
- 内容默认 `CODEM_CONTENT_ENGINE=content`；只有 `content_state.migrated_at` 存在才切读，失败/未迁移回落主库。`main` 选择兼容路由，不能把切换当成反向数据迁移；`__content_shadow__` 是为入站外键保留的影子行，不是正文。
- `documents/index.db` 由文档模块独立打开；不能用会话 `session_fts` 代称项目文档索引。
- 引擎审计与级联范围以各库 schema 和实现为准，不由旧表数推算。

> 旧的「38/39/40 表」计数把不同口径混在一起，不作为当前分库的规模基线。

---

## 4. 核心数据模型（TypeScript）

| 类型 | 字段 | 位置 |
|---|---|---|
| `Message` | `id/role/content/reasoning?/timestamp/model?/toolCalls?/attachments?/status?/generatedFiles?/retrievedSources?/metadata?` | `src/store.ts:63` |
| `MessageAttachment` | `id/name/type(file/image/code/url/video/audio)/content?/preview?/mimeType?/size?/sandboxPath?` | `store.ts:80` |
| `ToolCall` | `id/tool/args/result?/status/metadata?` | `store.ts:93` |
| `RetrievedSource` | `sourceId/sourceName/chunkIndex/snippet/score` | `store.ts:55` |
| `Session` | `id/projectId/title/createdAt/lastMessageAt/messageCount/model?/attachments?/pinned?/worktreePath?/executionMode?/worktreeBranch?/correctionMode?/deepThinkingMode?/preserveExecutor?/parentId?/isInternal?` | `core/types.ts:11` |
| `Project` | `id/name/path/createdAt/lastAccessedAt/description?/pinned?` | `types.ts:1` |
| `SessionEvent` | `seq/sessionId/type/payload/timestamp` | `storage/event-types.ts:283` |
| `DelegationTask` | `id/source/target/task/status/result?/error?/projectId/createdAt/startedAt?/completedAt?/squadId?/memberId?/progress?/waitedMs?` | `session/types.ts:38` |
| `MessageRow`（线协议） | `id/session_id/role/content/reasoning/timestamp/model/prompt_tokens/completion_tokens/cost/status/generated_files/retrieved_sources` | `storage/message.ts:66` |
| `JsonlMessageRecord` | `v/id/sessionId/role/content/reasoning?/timestamp/model?/status?/toolCalls?/generatedFiles?/retrievedSources?/attachments?/metadata?/hidden?/trimmed?/deleted?` | `session-jsonl.ts:108` |

> `MessageRow` 只覆盖一部分列。内容拆分查 `content.sql`，单文件兼容查 `schema.sql` 和 `migrations.json`。结构化字段如 `metadata`、`tool_calls.args/result/metadata` 为 JSON 文本列。日志还可有 `SessionLogDeltaRecord`，不能只读每个 id 最后一行；未来格式版本会报 `E_SESSION_LOG_VERSION`。

---

## 5. 写入路径与一致性

### 5.1 单写者与事务

- 每库分别持有连接锁；主库 → 内容库 → 搜索库分步操作，跨库先放锁再取下一把，不承诺跨库原子性；
- 导入事务期间拒绝普通写；
- `messages.upsert_index` 在内容目标内写主行、JSON 字段和工具行；跨文件的会话存在性、计数和删除由命令层维护，不依赖跨库外键；
- `messages.rebuild_index` 与 `rebuildSessionIndexFromLog` 用于恢复；只有确实持有的日志和外置文件可回放。

### 5.2 PRAGMA / authorizer

```text
journal_mode=WAL
synchronous=NORMAL
busy_timeout=5000
foreign_keys=ON
temp_store=MEMORY
auto_vacuum=INCREMENTAL（空库最先设置）
```

- **IPC 不接受裸 SQL**：`storage_invoke` 只接受仓储命令，文档命令在宿主单独分流；未登记 = `UNSUPPORTED`。
- authorizer 拒绝：`ATTACH/DETACH`、`load_extension`、`writable_schema` 读写、12 个危险 PRAGMA 写（读放）；
- `storage.compact` 走 VACUUM 且临时摘 authorizer。

### 5.3 软删三态

| 参数 | 行为 |
|---|---|
| `soft: true` | `hidden=1`（兼容隐藏；当前压缩写检查点，不隐藏历史） |
| `trim: true` | `hidden=1, trimmed=1`（索引裁剪，行保留） |
| 缺省 | 硬删 + 级联 |

- 硬删净影响 > 50 行须 `confirm_bulk`；
- 判定收口：`hiddenFlagOf/trimmedFlagOf/isRecordHidden/isCompressedHidden`；
- 矛盾态 `hidden=0,trimmed=1` 是可能的（repo 不禁止）。

### 5.4 计数

- 引擎 `MAX(0, message_count + delta)`，夹断回 `count_clamped`；
- 消息表投影重建按 JSONL 快照/delta 与耐久标记恢复；
- 渲染侧 `updateSession` **刻意不回写** `message_count`（单一写入者）；
- 维护任务对账；JSONL 不恢复设置、事件、项目、记忆等主库业务事实。

### 5.5 崩溃自愈

```text
各库独立检查（主库 / 内容 / 搜索 / 文档）
→ 损坏文件备份、health 报出，不假装“没有内容”
→ 内容库失败时回落主库；迁移状态确认后才切读
→ 搜索库丢失后按 search.backfill 分批回填 FTS
→ JSONL 增量/快照按 id 投影；墓碑使对应消息失效
```

### 5.6 附件 / spill

- 大附件正文可外置到 `attachments/<id>-<name>`；内容库存路径/正文投影；
- `spill.ts` 默认按 UTF-8 字节判断是否外置，`keepDays=0` 不按时间清除正文。压缩后 `thread_history_read` 仍按 locator 回读；缺文件需明确报错，不把提示文本当作全文；
- 会话消息与事件镜像有界；笔记本分块和项目文档库各有独立路径。

---

## 6. 设置与凭据

### 6.1 两种形态

- **块**：`codem-settings` 一个 JSON 键，含 `providers[]`（Weilai API 六组独立配置）、UI 偏好等；
- **扁平键**：策略、凭据、迁移/索引状态、预算及禁用工具等；被移除的免费模型健康键由一次性升级清理。

### 6.2 文件分层（不落 DB）

优先级：`cli > policy > flag > user > project > local > default`。
路径：`~/.codem/settings.json`、`<项目>/.codem/settings.json`、`.codem/settings.local.json`。

### 6.3 凭据封存

- 格式 `dsh1:<hex>`；Windows 裸 FFI DPAPI，密文绑当前用户/机器；未知版本 `UNAVAILABLE`；
- 解封失败应保留原密文；DPAPI 不可用时不能声称已经加密，检查启动报告和封存状态；
- `codem-secrets-plaintext` 是显式明文选项；关闭它也不能证明每项已完成封存（例如补封存失败）；
- 启动水合：`secret_unseal` → 内存缓存；设置面读出后才打标记；
- **唯一水合点**：`getSettingJSON("codem-settings")` 把 `providers[].apiKey` 换成缓存明文，磁盘不动；
- **写收口**：`setSettingJSON` → `gateSettingsWrite` 同步回封（原密钥换回自己的密文；新密钥先落盘再异步补封存）；
- **导出脱敏**：键名 + 值形状（`credential-shapes.ts`），只替换+计数，不打印值；记忆导出同口径。

> 重要：**原始库里 `apiKey` 是空串可能是封存Key，也可能是用户明确删除**。密文仍在表示已封存；写回闸门会在用户明确清除时删除密文与缓存。判断已配置与否要看设置层水合结果。

---

## 7. 迁移与维护

### 7.1 schema / 迁移

- 主库 `schema.rs` 采用幂等建表和列迁移；内容库、搜索库各自维护 `PRAGMA user_version`，不要混用；
- 种子：`projects` 的 `""` 行、`last_message_at` 只抬不降回填；
- 列级一致由 `tools/audit/gen-schema-sql.mjs --check` 守；
- 旧库迁移：目标库有消息则拒绝（除非 force）；旧库只读、不用 quick_check（FTS4 只读会失败）；逐表行数 + 列清单 + 多重集摘要对账；孤儿过滤；
- 启动 `migrateFromLegacyDb()` 后 `ensureContentMigratedOnce()`，进度从 `storage_migrate_progress` 读；`repairSearchIndexOnce` 处理主库兼容修复，独立搜索库回填 `repairSearchStoreOnce` 在 ready 后执行。

### 7.2 维护任务（`runDatabaseMaintenance`）

```text
索引重建标记 → 落后对账 → 日志回填 → 索引裁剪（keep 500，软删 trim）
→ 附件预热/孤儿清理 → 日志压缩 → 遥测裁剪（7 天）→ 审计裁剪/规模
→ storage.compact → 完整性检查（节流）→ 文本事件去重
→ 内部会话回填 → 计数对账 → 不变量审计
```

启动维护由 `maintenance-schedule.ts` 协调，避开首屏与活跃回合。事件归档默认保留 `session_meta`、`compaction`、`tool_call`、`tool_result`，处理超过90天的其他事件，`codem-event-retention`配置开关、天数及额外保留类型。当前 `event-archive.ts` 采用 `events.archive_prepare` 只读选批 → `appendFile` 耐久追加（Rust调用 `sync_all`）→ `events.archive_commit` 逐行精确确认后删除。追加失败保留在线记录，失败批次保留重试资格。写盘成功后、commit前退出可能重复追加，归档读取方可按会话与seq识别重复。Rust启动时绕过归档的固定14天 `prune_all` 调用已移除，旧API保留兼容。批次字节预算和完整验证结果见 [`TECHNICAL-DEBT-AUDIT.md`](TECHNICAL-DEBT-AUDIT.md)。

### 7.3 备份 / 校验 / 回收

- 损坏库改名备份；坏 WAL 打开前备份；
- `PRAGMA quick_check`（命令 `storage_integrity_check`）；
- `storage.compact` = VACUUM（临时摘 authorizer）；
- `storage_checkpoint` = `wal_checkpoint(TRUNCATE)`。

### 7.4 只读钻取

`tools/maintenance/read-only-db.mjs` 是**库**，不是 CLI；它复制 `.bin` + `-wal` + `-shm` 到临时目录，再让调用方读副本：

```js
import { withReadOnlyDb } from "../../tools/maintenance/read-only-db.mjs";
const { result, changes } = await withReadOnlyDb(REAL_DB, (db) =>
  db.prepare("select count(*) as n from messages").all()
);
// changes 必须为空；非空会抛 ReadOnlyDbTouchedError
```

- 不要直接“只读打开”真库：会更新 `-shm` 的 mtime（内容不变但仍是痕迹）。
- 临时手工查看：先把三件套复制到临时目录，再对**副本**用 `codem-db-cli --db <副本>`；
- `codem-db-cli --db <path>` 是**读写打开**（会 apply schema/装触发器）；读旧库必须走 `legacy.read_table`（内部 READ_ONLY）。对旧库用 `--db` 可能毁掉唯一回滚副本。

---

## 8. 风险与已知缺口

1. **备份范围**：不能只拷主库或 JSONL。核对实际数据根、各库及 WAL、消息日志、附件、spill、归档和文档原始材料。设备同步按项目传事件、快照与可选记忆，不是原始文件备份。
2. **跨库一致性**：计数、外键影子行、墓碑、内容和 FTS 各有不同维护路径；排错先看 `storage_health`、`content.health`、`search.health`，不能靠文件存在判定迁移完成。
3. **异步状态**：队列写穿、消息索引、可选记忆检索镜像都有延迟；未就绪不是空，写入已排队不是已持久化。`quiet-log.ts` 聚合同指纹错误，`persist-alert-gate.ts` 负责可操作提示。
4. **历史与显示**：显式删除、索引裁剪、上下文检查点和显示换段是不同动作。Session Brief 保存在 `codem-session-brief:<sid>`，不是原始对话或长期记忆的替代物。
5. **原库保护**：`codem-db-cli --db` 可能建表和重装触发器；只读排查只用副本。按被查询的库分别传路径，查询主库的 `messages` 不等于查询实际内容。

---

## 9. 改存储时的检查清单

- [ ] schema 改了：`schema.sql` + `migrations.json` + `tables.json` + `schema.rs` 种子，跑 `gen-schema-sql.mjs --check`。
- [ ] 新增仓储命令：`codem-db/src/lib.rs` 的 `COMMANDS` 白名单 + 仓储实现 + 前端 `rust-port.ts` + 契约测试。
- [ ] 新增表：检查 `scan-unrouted-db.mjs`（有没有表没人读/写）、`storage-boundary`（渲染侧不许裸 SQL）。
- [ ] 新增列：老库 `ALTER` 幂等；`MessageRow` / 映射函数同步；migration 对账。
- [ ] 删除/软删：`confirm_bulk`、墓碑、FTS、镜像、事件日志、会话计数。
- [ ] 凭据：只走 `setSettingJSON`；不要在日志/导出/错误里打印明文。
- [ ] 测试：`npm run db:test`（Rust 金样本 `wire-fixtures.json`）必须真跑；`WIRE-0` 会检查最近是否真跑过。
