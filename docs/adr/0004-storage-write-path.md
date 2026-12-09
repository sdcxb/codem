# ADR-0004: 流式写入热路径与 Log-first 读模型

**Date**: 2026-12-09
**Status**: Accepted — Phase 1 + v1-compatible delta bridge implemented; full v2 migration staged
**Decision Maker**: Engineering Team
**Supersedes**: ADR-0001 的 Phase 2/3（消息从事件投影重建并删除 CRUD 表）

## Context

真机出现一批同时超时的存储错误：

```text
message.fts.upsert 超过 60 秒没有返回（IPC 疑似挂死）
message.updateMessage.index ...
events.append ...
settings.set ...
crud.upsert ...
```

这不是模型/供应商错误，也不是单个功能损坏。排查确认是**写入热路径的 O(n²) 放大 + 单写者排队**：

1. `executor.ts` 在**每个** `text_delta` / `reasoning_delta` 上调用 `updateMessage`。
2. `updateMessage` 每次追加**完整消息快照**到权威 JSONL（[message.ts:3189](../../src/core/storage/message.ts)），一条长回复反复追加越来越长的正文。
3. 正文变化时同步重写 FTS（[message.ts:3213](../../src/core/storage/message.ts)）；中文 bigram 索引进一步放大。
4. `messages.upsert_index` 在流式路径上被逐 token 调用（[repo.rs:1183](../../src-tauri/codem-db/src/repo.rs)）。
5. 所有写共用一个 Rust `Mutex<Connection>`（[engine.rs](../../src-tauri/codem-db/src/engine.rs)）；FTS/内容写一慢，`settings.set`、`events.append`、`goal.*` 全部排在后面。
6. 60 秒只是渲染侧 IPC 超时（[rust-port.ts](../../src/core/storage/rust-port.ts)），不是实际执行时间。

ADR-0001 曾把“消息从事件投影重建、删除 CRUD 表”定为最终方向；该 Phase 2/3 从未落地，且已被明确否决。当前事实是：

- **每会话 JSONL 是消息权威副本**
- SQLite 是查询索引/读模型
- `session_events` 既非权威也不可重建，不能当作消息真相源
- settings、goals、attachments、session 元数据仍有部分只存在于 SQLite

因此本 ADR 修正决策记录，并把“流式写入”与“读模型”分开处理。

## Decision

### 1. 保留 JSONL 权威 + SQLite 读模型，不换存储引擎

问题不在 SQLite。单写者在事务短、批量时足够。禁止用“换 DuckDB/RocksDB/全量重写”解决写放大。

### 2. Phase 1（已落地）：零迁移热修复

- 流式 `text` / `reasoning` 先进入 `message-write-buffer`，同一消息在固定窗口（300ms）内合并。
- 工具完成、工具错误、迭代定稿、回合收尾显式 flush。
- FTS 只在**非 streaming** / 定稿时写；创建流式空壳不写 FTS。
- 回合收尾 `await flushSessionLogWrites()`，让“本轮已落盘”成为可观察事实，而不是只排进队列。
- 工具结果先写索引缓存，再 flush 快照，确保权威 JSONL 在工具边界带上结果。

Phase 1 **不改 JSONL 格式、不拆库、不迁移数据**，因此可以独立回滚。

### 3. Phase 2（目标）：Log-first + 异步 projector

目标数据流：

```text
Session Log（权威，delta + snapshot）
   │
   ├─ Meta Store（settings / goals / session 元数据）
   ├─ Content Store（messages / tool calls / events）
   └─ Search Store（FTS，可重建）
```

约束：

- **模型上下文只读 live buffer / session log**，绝不读可能落后的 content/search 投影。
- settings 有同步内存镜像，**不得**走异步 projector；它是关键写入。
- `session_events` 在 Phase 2 前必须决定归属：要么进入权威日志，要么明确作为第二权威存储并备份。不得继续停留在“不可重建、无 TTL”。
- 跨库没有原子事务：以 log 为提交点，projector 幂等 + offset；删除/级联改用补偿任务。
- FTS、telemetry 是可降级写；不得阻塞 settings/goals。

### 4. Phase 3（可选）：物理拆库，搜索优先

只按指标触发，不按架构洁癖：

- 搜索库先拆（纯派生数据，已有 `fts.rebuild`）
- meta 库最后拆（FK/trigger 耦合最多）
- 每次只切一个边界，保留旧库只读回滚

物理拆库必须在**一次目标迁移**里完成日志格式 + projector + 目标库回填，不做“先迁日志、明年再迁库”的两次迁移。

### 5. 持久性契约

```text
durable = buffer flushed + JSONL append promise resolved（Rust sync_all）
index / FTS / event = best-effort / async
```

- 回合结束必须等待一次 `flushSessionLogWrites()`。
- 工具结果必须在工具完成边界进入权威 JSONL，不能只留在索引。
- 索引/FTS 失败应显示“索引落后”，不能伪装成“消息已丢”。

## Consequences

### Positive

- 流式写次数从“每 chunk”降到“每 300ms / 边界”，长回复不再 O(n²) 增长。
- 设置、Goal、事件不再被 FTS 长写堵住。
- 搜索索引可独立重建/降级。
- 保留 JSONL 权威与现有恢复链路。
- Phase 1 可单独发布、单独回滚。

### Negative / 未决

- 仍有一个 content 单写者；高并发多会话需要 P2 才能进一步隔离。
- 异步读模型带来最终一致性；必须实现 read-your-writes 的模型路径。
- 物理拆库会失去跨库 FK/级联，需要应用层补偿。
- `session_events` 归属、日志序号、幂等键尚未决定；在这些决定前不得启动 meta 拆库。
- 流式崩溃最多丢一个 300ms 窗口；通过回合收尾 flush 保证正常结束不丢。

## Implementation (Phase 1)

- `src/core/storage/message-write-buffer.ts` — 固定窗口合并 + 显式 flush
- `src/core/session/executor.ts` — delta 走 buffer；工具/迭代/收尾边界 flush；回合结束等待日志
- `src/core/storage/message.ts` — FTS 只在非 streaming / 定稿写
- `src/test/streaming-message-write-buffer.test.ts` — 合并、固定窗口、显式 flush、多会话
- `src/test/streaming-write-hot-path.test.ts` — 防止 executor 回退到逐 delta 直写
- `src/test/message-port-coverage.test.ts::PC-4b` — 流式 0 次 FTS、定稿 1 次
- `src/test/delegated-turn-persistence.test.ts::EXEC-1b` — 工具结果在边界进入 JSONL

## Phase 2 bridge（2026-12-09，已进生产写路径）

生产不再每个流式 flush 都追加完整快照，而是追加 **v1 兼容的 delta 行**：

```json
{"v":1,"kind":"delta","seq":123,"sessionId":"...","messageId":"...","field":"content","text":"增量"}
```

- 旧版本读取器看不到 `id`，会按坏行跳过；create/final 的 v1 全量快照仍在，所以旧版本仍能读出**正常定稿**的消息。
  ⚠️ 流式中途崩溃且尚未写 final 快照时，旧版本只能看到 create 的空壳；delta 内容只有新版本能恢复。
- 新读取器识别 `kind:"delta"`，按文件顺序把 content/reasoning 增量折回快照；终态后的迟到 delta 被忽略。
- 工具开始/完成/错误边界显式写全量快照，工具结果继续在 JSONL 里。
- 定稿 `status:"done"` 仍写全量快照；这是回滚锚点。
- 含 delta 的日志压缩会先把 delta 折进完整快照，再按 id 去重；不能直接按原始行“每个 id 留最后一行”。
- 非前缀编辑/回写仍写全量快照，delta 只表达追加。

这使线上实际写入从“每 300ms 一条越来越长的完整快照”变成“每 300ms 一条短增量”，同时保留旧版本读取最终消息的能力。

## Phase 2 staging（2026-12-09）

生产仍写 v1 全量快照；v2 先以**纯数据契约**落地，避免在 projector/迁移/回滚未验证前改变磁盘格式：

- `compactLegacySessionLogToV2()` — 把 v1 后写者胜日志压成 v2 snapshot/tombstone，保留 toolCalls/附件元数据/metadata
- `foldSessionLogV2()` — 从 snapshot + delta + patch 折叠出最终消息与 cursor
- `foldSessionLogV2Incremental()` — 只消费 `seq > cursor`，重放幂等
- `SessionLogV2Projector` — 增量 feed / snapshot / reset 的最小 projector 内核
- `verifyLegacySessionLogMigration()` — v1 最终状态 vs v2 折叠结果逐字段核对（离线迁移 gate）
- `verifySessionLogV2Migration()` — 扫描真实 `sessions/<id>.jsonl` 后调用上面的核对，只读
- `migrateSessionLogToSnapshots()` / `migrateAllSessionLogsToSnapshots()` — 强制把含 delta 的日志折成快照（不依赖 200 行阈值）
- `SessionLogV2Record` / `SESSION_LOG_V2_VERSION`
- `src/test/session-log-v2.test.ts` — 迁移、delta、seq 排序、墓碑、无 snapshot 的 delta、增量重放

这部分的判据只证明**数据契约**；还没有接入生产写入器、读取器或 SQLite 迁移。

## Migration runbook（一次性切 v2 时执行）

1. **冻结写入**：停止新回合，等待 `flushSessionLogWrites()`；记录数据根、库、WAL、每个会话日志的摘要。
2. **备份**：整组复制 `codem-db-rust.bin*` 与 `sessions/*.jsonl`，保留只读副本；不覆盖原文件。
3. **离线转换**：对每个日志运行 `compactLegacySessionLogToV2()`，写到临时段；用 `foldSessionLogV2()` 对比 v1 后写者胜结果（正文、reasoning、toolCalls、附件元数据、metadata、hidden/trimmed、墓碑）。
4. **影子 projector**：从临时段折叠到 side table/临时库，按会话比较消息数、id 集合、内容摘要、工具调用摘要；不一致即中止，不动生产。
5. **切读**：feature flag 开启；读取优先 v2 段，v1 只读兜底；旧日志不删。
6. **切写**：只有切读稳定后才写 v2 delta；保留 v1 写入开关一个版本。
7. **回滚**：关 flag → 读回 v1；v2 临时段可丢弃；备份库不动。删除旧日志必须等到回滚窗口结束。

禁止：
- 在 v2 折叠结果未与 v1 逐会话比对前切换读取；
- 迁移时原地覆盖唯一一份日志；
- 先把 `session_events` 搬走再决定它的权威归属。

## 迁移压测（2026-12-09 本机）

数据结构 = 真实主库 schema + 真实消息内容放大；`content.migrate` 对账全部通过。

| 规模 | 消息 | tool_calls | 内容库 | 迁移耗时 |
|---|---:|---:|---:|---:|
| 本机真实历史 | 24,944 | 31,516 | — | 3.6 s |
| 500k | 500,000 | 269,044 | 2.2 GB | 34.9 s（CLI）/ 45.6 s（安装版首启） |
| 2M | 2,000,000 | 1,019,044 | 8.5 GB | 121 s |
| 5M | 5,000,000 | 2,519,044 | 20.5 GB | 403 s |

500k 安装版搜索回填实测 **507 s**，FTS 414,754 行；搜索回填是后台任务，不阻塞会话打开。
5M 搜索回填按 500k 的 817 行/秒线性外推约 **85 分钟**——**大库首启后搜索会持续重建，但历史对话正文已可用**。

## Meta/content physical split（2026-12-09）

`messages` / `tool_calls` / `attachments` 已拆到 `<dataRoot>/content/index.db`，默认启用；主库保留 sessions/projects/settings/events/审计等 meta。

- 首次升级由 `ensureContentMigratedOnce()` → `content.migrate` 单事务复制主库三表，逐表 `行数 / max(timestamp) / Σlen` 对账后写 `content_state.migrated_at`；失败回滚且不写标记，`content_target()` 继续读主库，历史对话不消失。
- 主库旧三表**不删不覆盖**，作为回滚/取证副本；新消息在内容库，主库只写一条 `content=''`、`model='__content_shadow__'` 的影子行，保住 `message_feedback` / `todo_lists` 的外键与级联。
- 删会话/项目/消息：主库先删（级联影子行）→ 内容库按 id/session_id 删；部分失败返回 `partial:true`，不回滚已成功的权威删除。
- 内容库有独立审计触发器（本地 `storage_audit`），`audit.*` 跨库合并。
- `sessions.message_count/last_message_at` 是主库派生列：内容写入后两段事务更新；失败只标记 `counter_synced:false`，由维护对账重算，不阻断消息。
- 搜索侧车从内容库重建；`fts.search` 两阶段读内容正文 + 主库标题。
- `CODEM_CONTENT_ENGINE=main` 回滚单文件；回滚/切换不会丢主库旧历史，但拆分期间新增消息只在内容库。

## Physical split decision（2026-12-09）

搜索库拆分已实现并**默认启用**：

- 独立 `<dataRoot>/search/index.db`，独立 `SearchEngine` 与写锁；主库 `session_fts` 保留冻结，供 `CODEM_FTS_ENGINE=main` 回滚。
- 历史消息不靠拷贝旧 FTS：`search.backfill` 按 `messages` 逐会话重建；启动由 `repairSearchStoreOnce()` 分批调用，`search_state` 记录 cursor，删侧车即重置。
- `search.health` 暴露路径、FTS 行数、backfill 进度；`fts.search` 两阶段查询保持输出形状与重复行语义。
- 宿主 `codem-host` 也传 `search/index.db`；旧版 CLI 不传该参数时仍是单文件形态。
- **meta/content 仍未物理拆分**。它们和消息/事件/设置强耦合，按 ADR 第 3 条要等 projector 目标迁移；本轮只拆派生搜索库。
- **历史会话兼容**：主库 `messages`/`sessions` 原样保留，搜索侧车只从它们重建；JSONL 日志仍按 v1 快照 + v1 兼容 delta 读取。`CODEM_FTS_ENGINE=main` 立即回到主库 `session_fts`（冻结副本），不需要迁移/回滚数据库。
- 旧日志中的纯 v1 快照无需迁移；含 delta 的日志可用 `migrateSessionLogToSnapshots()` 折叠成 v1 快照，但搜索拆库本身不依赖日志迁移。
- **回滚边界**：`CODEM_FTS_ENGINE=main` 回到冻结主 FTS，消息数据完整；但拆分期间新增/删除的消息不会自动补进主 FTS，搜索会缺这一段。需要无损回滚时，应先跑一次 `fts.rebuild_all`（主库目标）再切换。

Phase 3 的搜索库拆分设计评审结论仍是：独立 `search/index.db` + 第二个 `Engine`，不是 ATTACH（共享同一把写锁且 authorizer 禁止）。

## Open decisions before Phase 2

1. 权威日志是 per-session JSONL 还是 `session_events`；必须二选一或明确双权威。
2. 日志的持久序号 / producer id（compaction 后 cursor 仍有效）。
3. `session_events` 是否进入日志；它目前是唯一无等价物的数据。
4. 跨库删除/级联的补偿策略。
5. 双写预算、切读判据、回滚窗口。
6. settings/credentials 永不进入 projector。

## References

- [06 · 数据结构与存储](../project-guide/06-DATA-STORAGE.md)
- [ADR-0001](./0001-event-sourcing.md)（历史；Phase 2/3 未采纳）
- [ADR-0008](../architecture/ADR-0008-PROJECT-DOCUMENT-INDEX.md)（第二个 SQLite 文件的既有先例）
