# ADR-0004: 流式写入热路径与 Log-first 读模型

**Date**: 2026-12-09
**Status**: Accepted — Phase 1 implemented; Phase 2/3 gated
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
