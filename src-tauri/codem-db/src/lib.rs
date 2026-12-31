//! `codem-db` —— Codem 存储引擎（Rust 原生 SQLite）
//!
//! 目的（见 `docs/ARCH-SQLITE-TO-RUST.md`）：把 SQLite 从渲染进程的 WASM 堆里搬出来，
//! 让持久化变成 **WAL 页级增量**、让错误变成 **可处理的值**、让渲染进程**不再持有整个语料**。
//!
//! 三层职责：
//! - `engine`：连接/PRAGMA/单写者事务/健康检查/checkpoint（没有整库导出）
//! - `schema`：schema 与迁移（真源仍是渲染侧 TS，由脚本生成，`check-schema-parity` 守住）
//! - `repo`：渲染侧唯一的访问面（类型化仓储命令；不接受 SQL 片段）
//!
//! Tauri 命令层（`src-tauri`）只是薄封装：解码参数 → 调 `dispatch` → 编码结果。

pub mod audit;
pub mod authorizer;
pub mod config;
/// 会话**内容库**（独立 SQLite：`<dataRoot>/content/index.db`）——正文物理拆分
/// （messages / tool_calls / attachments；默认关闭，见模块头与 `DEFAULT_CONTENT_SPLIT`）。
pub mod content;
pub mod crud;
/// 项目级文档索引库（独立 SQLite；见 `docs/architecture/ADR-0008-PROJECT-DOCUMENT-INDEX.md`）
pub mod docs;
pub mod engine;
pub mod fts;
pub mod error;
pub mod migrate;
/// 记忆独立表 + FTS 镜像（24 §P2；**权威仍是 settings 的 `memory` 字段**，见模块头）
pub mod memories;
pub mod repo;
pub mod schema;
/// 会话全文检索侧车库（独立 SQLite，**可重建**）+ FTS 路由目标（见模块头）。
pub mod search;
/// 常驻 stdio 行协议（`codem-db serve`）：给 `codem-host` 这类长驻进程用。
///
/// 与 `codem-db-cli` 的**一次一进程**相对：serve 里只有一条连接、一个 Engine，
/// 这就是"单写者"在跨进程边界上的落点（见模块头注释）。
pub mod serve;

pub use engine::{Engine, Health, Integrity, MAX_BYTES_PER_QUERY, MAX_ROWS_PER_QUERY};
pub use error::{DbError, DbResult, ErrorCode};

use serde_json::{json, Value};

/// 命令清单（用于 `commands` 子命令自省与契约测试覆盖检查）
pub const COMMANDS: &[&str] = &[
    "settings.get_all",
    "settings.set",
    "settings.remove",
    "events.append",
    "events.append_batch",
    "events.list",
    // 2026-12：事件读的**有界形态**（整会话 `readAll` 的引擎侧替代）。
    // `events.page` 是 `after_seq` keyset 分页（严格 1..=500，回 rows + has_more + total）；
    // `events.latest` 只回 `MAX(timestamp)/MAX(seq)/COUNT` 三个聚合，**不回事件行**
    // （time-context 每轮只需要「上一条可见消息的时间」，不该为此读整会话）。
    "events.page",
    "events.latest",
    "events.count",
    "events.watermark",
    "events.delete_session",
    "events.compact",
    "events.dedup_text",
    "events.prune_older_than",
    "events.prune_all",
    "events.archive_before",
    "events.archive_prepare",
    "events.archive_commit",
    "events.fork",
    "telemetry.append",
    "telemetry.prune",
    "messages.create",
    "messages.create_many",
    "messages.upsert_index",
    "messages.rebuild_index",
    "messages.update",
    "messages.update_many",
    "tool_calls.replace",
    "tool_calls.list",
    "messages.get",
    "messages.list",
    // WS2：keyset 分页（`(timestamp,id)` 游标）。与 `messages.list` 的
    // offset/ASC 契约**并存**，旧调用方行为不变。
    "messages.page",
    // 2026-12：完整会话**轮次大纲**（右侧导航轨道）。只回 user 行的 (id, timestamp, 截断 prompt)，
    // 不过整行正文 —— 主对话 200 条窗口外的 turn 也能在轨道上出现。
    "messages.turn_outline",
    // 2026-12：**向新的方向**分页（导航轨道跳到未加载 turn：以目标为起点替换主窗口）。
    "messages.page_after",
    "messages.delete",
    // 2026-12：索引裁剪的**引擎侧**两条命令（渲染进程不再整会话载入后筛候选）。
    // `trim_candidates` 只回 O(page) 的 (id, timestamp)；`trim` 只改标记、不删行。
    "messages.trim_candidates",
    "messages.trim",
    // 2026-12：**整会话单语句裁剪**（500k soak：200 批 × 2.5 s/批 → 一条 UPDATE）。
    // 判定条件与 `trim_candidates` 逐字一致，返回只有计数 —— 不再有批数上限。
    "messages.trim_session",
    // 2026-12：耐久事实（追加成功后逐批写标记）。裁剪候选只认已标记的行 ——
    // 渲染侧不再需要为「哪些 id 已耐久」扫整份日志建 Set。
    "messages.mark_log_durable",
    // 2026-12：**整会话**耐久标记的引擎侧核验（500k soak：逐 id 标记 766 次 IPC → 1 次）。
    // `log_id_set_digest` 是只读指纹（count/xor/sum），`mark_log_durable_verified`
    // 在同一写事务里重算并比对 —— 不一致**绝不标记**（调用方退回逐批路径）。
    "messages.log_id_set_digest",
    "messages.mark_log_durable_verified",
    "messages.count",
    "context_epochs.upsert",
    "context_epochs.list",
    "sessions.upsert",
    "sessions.list",
    "sessions.delete",
    // 2026-12：会话级 DisplayView 事实（三态 has_switch + 最新 epoch 缓存）。
    // 读路径据此避免「没有换段也要扫完整条时间线」；缺行/`unknown` 必须走一次扫描并回写。
    "display_state.get",
    "display_state.set",
    "display_state.list_unknown",
    "display_state.reset",
    "projects.upsert",
    "projects.list",
    "projects.delete",
    "counts",
    "audit.recent",
    "audit.summary",
    "audit.clear",
    "audit.prune",
    "audit.stats",
    "storage.compact",
    "health",
    "integrity_check",
    "checkpoint",
    // ===== 配置面（P3 第 3 段）：小表 → 同步读内存镜像 + 写穿 =====
    "quick_phrases.save",
    "quick_phrases.list",
    "quick_phrases.delete",
    "quick_phrases.touch",
    "mcp_servers.list",
    "mcp_servers.save",
    "mcp_servers.remove",
    "memory.get",
    "memory.set",
    // ===== 记忆独立表 + FTS 镜像（24 §P2；settings 仍是权威）=====
    // `replace_all` 是渲染侧在记忆保存成功路径后台发的**全量**镜像写；
    // `search` 是跨作用域检索的唯一读面（**必须**带 projectId 或 sessionId，否则拒绝）。
    // `upsert_embeddings` / `vector_search` 是 24 号文 P2-C 的**持久化向量**读写
    // （24 号文写作 `memories_upsert_embeddings` / `memories_vector_search`；本仓命令名统一用点号）。
    "memories.replace_all",
    "memories.search",
    "memories.upsert_embeddings",
    "memories.vector_search",
    "config_warmup",
    // ===== 通用仓储命令（P3 第 10 段：表定义驱动，覆盖剩余域）=====
    "crud.list",
    "crud.upsert",
    "crud.delete",
    "crud.count",
    // ===== 数据面补充（P3 第 8 段）=====
    // 第 72 轮审计：`feedback.set` / `feedback.get` / `feedback.delete` 已删除
    // （渲染侧零调用者 + 5 列窄写在域写之外形成第二条写路径），
    // `message_feedback` 现在只走上面的通用仓储命令 `crud.*`。
    "attachments.list",
    "attachments.update",
    "attachments.content",
    "attachments.externalized",
    // ===== P4 迁移原语（受控的结构化通道，非裸 SQL）=====
    "import.begin",
    "import.table",
    "import.end",
    "import.rollback",
    "import.tables",
    "legacy.read_table",
    "migration.status",
    "migration.mark",
    "migration.auto",
    "digest.tables",
    "digest.rows",
    "rebuild_fts",
    "fts.rebuild",
    "fts.rebuild_all",
    "fts.delete_session",
    "fts.search",
    "fts.upsert",
    "fts.remove",
    // ===== 搜索侧车（拆分形态；独立库 `<dataRoot>/search/index.db`）=====
    // `health` 回答：这次 FTS 落在哪个库（单文件形态也合法，报 mode=main）；
    // `backfill` 逐会话 `fts.rebuild` 把历史消息补进侧车（可续跑、幂等）。
    "search.health",
    "search.backfill",
    // ===== 内容库（拆分形态；独立库 `<dataRoot>/content/index.db`）=====
    // `health` 回答：这次 messages/tool_calls/attachments 落在哪个库（单文件形态也合法，报 mode=main）；
    // `migrate` 把主库那三张表一次性复制进内容库（幂等、逐表对账、失败回滚且不动主库）。
    "content.health",
    "content.migrate",
    // 2026-12：迁移进度（只读、无锁；5M 冷库迁移 7 分钟，启动屏据此显示进度）
    "content.migrate_progress",
    // ===== 项目级文档索引（独立库 `documents/index.db`）=====
    // 登记在这里是为了让渲染侧命令字面量与白名单**双向可对账**（`check-command-parity`）；
    // 执行在宿主的文档引擎里（`StorageState::docs_engine()`），不在主库 dispatch。
    "documents.upsert_document",
    "documents.get",
    "documents.list",
    "documents.update_status",
    "documents.write_batch",
    "documents.search",
    "documents.outline",
    "documents.chunks",
    "documents.pages",
    "documents.delete",
    "documents.stats",
    "documents.reset",
    "documents.health",
    "documents.vector_upsert",
    "documents.vector_train",
    "documents.vector_search",
    "documents.vector_status",
];

/// 统一入口：命令名 + 结构化参数 → JSON 结果。
///
/// **不接受 SQL 字符串**（安全边界：仓储命令白名单之外一律 `UNSUPPORTED`）。
pub fn dispatch(engine: &Engine, command: &str, params: &Value) -> DbResult<Value> {
    /*
     * 破坏性命令的**执行点**留痕（第 36 轮，长期保留）。
     *
     * 为什么装在这里：真机排查已经把渲染侧 JS **全部插过桩**并逐一排除
     * （端口三层 / domain-store 五个写穿点 / write-audit / RustDataPort /
     * tauriTransport 最终出口 —— 全部 0 命中，且仪器有效性经过验证）。
     * 剩下的唯一未插桩执行点就是这里：`dispatch` 是**所有仓储命令的落地处**，
     * 无论调用来自 Tauri 命令、CLI、还是任何直接持有 Engine 的代码，
     * 都会经过这一行 —— 所以它能区分"JS 发的"与"进程内别处发的"。
     *
     * 打印到 stderr（CLI 与 Tauri 都会随进程输出可见），
     * 带上调用线程与命令名/参数摘要（不打印正文）。
     *
     * ⚠️ **第 44 轮：加开关，默认关闭**。这段留痕原本是**无条件**执行的，
     * 于是每一次 `*delete*` / `*replace*` / `*compact*` 都要：
     * ① 抓一次 `Backtrace::force_capture()`（要解析符号表）；② 往 stderr 写约 2.7 KB。
     * 真机基准实测：`tool_calls.replace` 中位 **56.7 ms** vs 对照 `messages.get` **27.0 ms**
     * —— **净增 29.7 ms**，而 `tool_calls.replace` 是流式响应的热路径（每次工具调用走一遍）。
     * 而且这些字节会进入打包版由安装器收集的日志，长期看是纯粹的噪音。
     *
     * 保留能力、去掉默认代价：需要时设 `CODEM_RUST_TRACE=1` 打开。
     * 排查"是谁在删数据"时它仍然是唯一能区分"JS 发的"与"进程内别处发的"的仪器，
     * 所以**不删**，只改成按需。
     */
    if std::env::var_os("CODEM_RUST_TRACE").is_some()
        && (command.contains("delete") || command.contains("replace") || command.contains("compact"))
    {
        eprintln!(
            "[RustTrace] dispatch {command} params={}",
            serde_json::to_string(params).unwrap_or_default()
        );
        let bt = std::backtrace::Backtrace::force_capture();
        eprintln!("[RustTrace] backtrace:\n{bt}");
    }
    match command {
        "settings.get_all" => repo::settings_get_all(engine),
        "settings.set" => repo::settings_set(engine, params),
        "settings.remove" => repo::settings_remove(engine, params),
        "events.append" => repo::events_append(engine, params),
        "events.append_batch" => repo::events_append_batch(engine, params),
        "events.list" => repo::events_list(engine, params),
        "events.page" => repo::events_page(engine, params),
        "events.latest" => repo::events_latest(engine, params),
        "events.count" => repo::events_count(engine, params),
        "events.watermark" => repo::events_watermark(engine, params),
        "events.delete_session" => repo::events_delete_session(engine, params),
        "events.compact" => repo::events_compact(engine, params),
        "events.dedup_text" => repo::events_dedup_text(engine, params),
        "events.prune_older_than" => repo::events_prune_older_than(engine, params),
        "events.prune_all" => repo::events_prune_all(engine, params),
        "events.archive_before" => repo::events_archive_before(engine, params),
        "events.archive_prepare" => repo::events_archive_prepare(engine, params),
        "events.archive_commit" => repo::events_archive_commit(engine, params),
        "events.fork" => repo::events_fork(engine, params),
        "telemetry.append" => repo::telemetry_append(engine, params),
        "telemetry.prune" => repo::telemetry_prune(engine, params),
        "messages.create" => repo::messages_create(engine, params),
        "messages.create_many" => repo::messages_create_many(engine, params),
        "messages.upsert_index" => repo::messages_upsert_index(engine, params),
    "messages.rebuild_index" => repo::messages_rebuild_index(engine, params),
        "tool_calls.replace" => repo::tool_calls_replace(engine, params),
        "tool_calls.list" => repo::tool_calls_list(engine, params),
        "messages.update" => repo::messages_update(engine, params),
        "messages.update_many" => repo::messages_update_many(engine, params),
        "messages.get" => repo::messages_get(engine, params),
        "messages.list" => repo::messages_list(engine, params),
        "messages.page" => repo::messages_page(engine, params),
        "messages.turn_outline" => repo::messages_turn_outline(engine, params),
        "messages.page_after" => repo::messages_page_after(engine, params),
        "messages.delete" => repo::messages_delete(engine, params),
        "messages.trim_candidates" => repo::messages_trim_candidates(engine, params),
        "messages.trim" => repo::messages_trim(engine, params),
        "messages.trim_session" => repo::messages_trim_session(engine, params),
        "messages.mark_log_durable" => repo::messages_mark_log_durable(engine, params),
        "messages.log_id_set_digest" => repo::messages_log_id_set_digest(engine, params),
        "messages.mark_log_durable_verified" => {
            repo::messages_mark_log_durable_verified(engine, params)
        }
        "messages.count" => repo::messages_count(engine, params),
        "context_epochs.upsert" => repo::context_epochs_upsert(engine, params),
        "context_epochs.list" => repo::context_epochs_list(engine, params),
        "sessions.upsert" => repo::sessions_upsert(engine, params),
        "sessions.list" => repo::sessions_list(engine, params),
        "sessions.delete" => repo::sessions_delete(engine, params),
        "display_state.get" => repo::display_state_get(engine, params),
        "display_state.set" => repo::display_state_set(engine, params),
        "display_state.list_unknown" => repo::display_state_list_unknown(engine, params),
        "display_state.reset" => repo::display_state_reset(engine, params),
        "projects.upsert" => repo::projects_upsert(engine, params),
        "audit.recent" => audit_recent(engine, params),
        "audit.summary" => audit_summary(engine, params),
        "audit.clear" => audit_clear(engine, params),
        "audit.prune" => audit_prune(engine, params),
        "audit.stats" => audit_stats(engine, params),
        "storage.compact" => storage_compact(engine, params),
        "projects.list" => repo::projects_list(engine, params),
        "projects.delete" => repo::projects_delete(engine, params),
        "counts" => repo::counts_of(engine, params),
        // ===== 配置面（P3 第 3 段）=====
        "quick_phrases.save" => config::quick_phrases_save(engine, params),
        "quick_phrases.list" => config::quick_phrases_list(engine, params),
        "quick_phrases.delete" => config::quick_phrases_delete(engine, params),
        "quick_phrases.touch" => config::quick_phrases_touch(engine, params),
        "mcp_servers.list" => config::mcp_servers_list(engine, params),
        "mcp_servers.save" => config::mcp_servers_save(engine, params),
        "mcp_servers.remove" => config::mcp_servers_remove(engine, params),
        "memory.get" => config::memory_get(engine, params),
        "memory.set" => config::memory_set(engine, params),
        "memories.replace_all" => memories::replace_all(engine, params),
        "memories.search" => memories::search(engine, params),
        "memories.upsert_embeddings" => memories::upsert_embeddings(engine, params),
        "memories.vector_search" => memories::vector_search(engine, params),
        "config_warmup" => config::config_warmup(engine, params),
        // ===== 通用仓储命令（P3 第 10 段）=====
        "crud.list" => crud::crud_list(engine, params),
        "crud.upsert" => crud::crud_upsert(engine, params),
        "crud.delete" => crud::crud_delete(engine, params),
        "crud.count" => crud::crud_count(engine, params),
        // ===== 数据面补充（P3 第 8 段）=====
        "attachments.list" => config::attachments_list(engine, params),
        "attachments.update" => config::attachments_update(engine, params),
        "attachments.content" => config::attachments_content(engine, params),
        "attachments.externalized" => config::attachments_externalized(engine, params),
        "health" => serde_json::to_value(engine.health()?).map_err(|e| DbError::other(e.to_string())),
        "integrity_check" => {
            serde_json::to_value(engine.integrity_check()?).map_err(|e| DbError::other(e.to_string()))
        }
        "checkpoint" => {
            engine.checkpoint()?;
            Ok(json!({ "ok": true }))
        }
        // ===== P4 迁移原语 =====
        "import.begin" => migrate::import_begin(engine, params),
        "import.table" => migrate::import_table(engine, params),
        "import.end" => migrate::import_end(engine, params),
        "import.rollback" => migrate::import_rollback(engine, params),
        "import.tables" => migrate::importable_existing(engine, params),
        "legacy.read_table" => migrate::legacy_read_table(engine, params),
        "migration.status" => migrate::migration_status(engine, params),
        "migration.mark" => migrate::mark_migrated(engine, params),
    "migration.auto" => migrate::auto_migrate(engine, params),
        "digest.tables" => migrate::table_digest(engine, params),
        "digest.rows" => migrate::digest_rows(params),
        "rebuild_fts" => migrate::rebuild_fts(engine, params),
        "fts.rebuild" => migrate::fts_rebuild(engine, params),
    "fts.rebuild_all" => migrate::fts_rebuild_all(engine, params),
        "fts.delete_session" => migrate::fts_delete_session(engine, params),
        "fts.search" => migrate::fts_search(engine, params),
        "fts.upsert" => migrate::fts_upsert(engine, params),
        "fts.remove" => migrate::fts_remove(engine, params),
        // ===== 搜索侧车（拆分形态；单文件形态下两者都如实报 mode=main）=====
        "search.health" => search::health_command(engine, params),
        "search.backfill" => search::backfill(engine, params),
        // ===== 内容库（拆分形态；单文件形态下两者都如实报 mode=main / skipped）=====
        "content.health" => content::health_command(engine, params),
        "content.migrate" => content::migrate_command(engine, params),
        "content.migrate_progress" => content::migrate_progress_command(engine, params),
        // ===== 项目级文档索引（独立库；由宿主进程的 `docs::invoke` 执行）=====
        // 这些名字登记在白名单里是为了让渲染侧命令与 `COMMANDS` **双向可对账**
        // （`check-command-parity`），实际执行不经过这里 —— 它们走
        // `StorageState::docs_engine()` 打开的 `<dataRoot>/documents/index.db`。
        //
        // 逐条显式列出（而不是 `c if c.starts_with("documents.")`）的原因：
        // 判据 `storage-command-parity` 的 DEPLOY-1 用**逐行** `"命令" =>` 解析 dispatch，
        // 或模式（`"a" | "b" =>`）虽然运行时正确，却让"声明了但没接线"这条检查失效。
        "documents.upsert_document" => documents_from_host(),
        "documents.get" => documents_from_host(),
        "documents.list" => documents_from_host(),
        "documents.update_status" => documents_from_host(),
        "documents.write_batch" => documents_from_host(),
        "documents.search" => documents_from_host(),
        "documents.outline" => documents_from_host(),
        "documents.chunks" => documents_from_host(),
        "documents.pages" => documents_from_host(),
        "documents.delete" => documents_from_host(),
        "documents.stats" => documents_from_host(),
        "documents.reset" => documents_from_host(),
        "documents.health" => documents_from_host(),
        "documents.vector_upsert" => documents_from_host(),
        "documents.vector_train" => documents_from_host(),
        "documents.vector_search" => documents_from_host(),
        "documents.vector_status" => documents_from_host(),
        other => Err(DbError::unsupported(format!(
            "未实现的仓储命令：{other}（迁移按 docs/ARCH-SQLITE-TO-RUST.md 的 P3 顺序补齐）"
        ))),
    }
}

/// 文档索引命令的**主库侧**回答：明确告诉调用方它该走宿主的文档引擎。
///
/// 为什么不是 `UNSUPPORTED`：那条错误会被调用方理解成"引擎版本太旧"，
/// 而事实是"走错库了"。这两件事的处置完全不同（升级 vs 改调用路径）。
fn documents_from_host() -> DbResult<Value> {
    Err(DbError::other(
        "文档索引命令必须经宿主进程的文档引擎执行（storage_invoke 会在到达主库前分流）",
    ))
}

// ===== 删除审计（第 31 轮事故排查：让数据库自己记账，见 audit.rs）=====
//
// ## 拆分形态：审计表在**两个库**里各有一份
//
// `audit::install` 会在内容库同样安装 `trg_messages_del/hide` 与
// `trg_tool_calls_del/hide`（触发器不能跨数据库写，所以内容库的审计落在内容库
// 自己的 `storage_audit`）。这里五条 `audit.*` 命令负责把两边**合并**读出：
// 只读主库会让"拆分后删消息/隐藏消息"在审计里完全看不见 —— 那正是静默丢失。

/// 最近若干条删除/隐藏记录（默认 100；拆分形态合并两个库）
fn audit_recent(engine: &Engine, p: &Value) -> DbResult<Value> {
    let limit = p.get("limit").and_then(|x| x.as_u64()).unwrap_or(100) as usize;
    let mut rows = engine.with_conn(|conn| audit::recent(conn, limit))?;
    if let Some(content) = engine.content_engine() {
        // 读失败**不吞**：吞掉就等于"内容库的删除在审计里消失了"
        let mut extra = content.with_conn(|conn| audit::recent(conn, limit))?;
        rows.append(&mut extra);
        rows.sort_by(|a, b| b.at.cmp(&a.at));
        rows.truncate(limit);
    }
    Ok(json!({ "items": rows, "limit": limit }))
}

/// 按 (表, 操作) 聚合的审计摘要 —— "哪张表被删得最多"（两个库求和）
fn audit_summary(engine: &Engine, _p: &Value) -> DbResult<Value> {
    let main_rows = engine.with_conn(|conn| audit::summary(conn))?;
    let mut merged: std::collections::BTreeMap<(String, String), i64> = Default::default();
    for (t, op, n) in main_rows {
        *merged.entry((t, op)).or_insert(0) += n;
    }
    if let Some(content) = engine.content_engine() {
        for (t, op, n) in content.with_conn(|conn| audit::summary(conn))? {
            *merged.entry((t, op)).or_insert(0) += n;
        }
    }
    let items: Vec<Value> = merged
        .into_iter()
        .map(|((t, op), n)| json!({ "table": t, "op": op, "records": n }))
        .collect();
    Ok(json!({ "items": items }))
}

/// 清空审计（排查完成后收尾；清审计本身不写审计）—— 两个库都清
fn audit_clear(engine: &Engine, _p: &Value) -> DbResult<Value> {
    let mut removed = engine.with_conn(|conn| audit::clear(conn))?;
    if let Some(content) = engine.content_engine() {
        removed += content.write_tx(|tx| audit::clear(tx))?;
    }
    Ok(json!({ "removed": removed }))
}

/// **按水位线裁剪审计**（`{ before: <毫秒时间戳> }`，必填）。
///
/// 与 `audit.clear` 的区别是**语义**而不是程度：`clear` 是"我看完了，全清"，
/// `prune` 是"保留窗口内、丢掉窗口外"。启动维护走后者 —— 于是这张表不再无界增长
/// （真机实测它一度是库内最大的表：11.8 小时 61,416 行）。
/// 缺 `before` 直接报错：删除必须有明确水位线（与 `telemetry.prune` 同一条原则）。
///
/// 拆分形态下两个库都裁：只裁主库会让内容库的审计表无界增长。
fn audit_prune(engine: &Engine, p: &Value) -> DbResult<Value> {
    let before = repo::req_i64(p, "before")?;
    let (mut removed, mut remaining, mut min_at, mut max_at) = engine.write_tx(|tx| {
        let removed = audit::prune(tx, before)?;
        let (remaining, min_at, max_at) = audit::stats(tx)?;
        Ok((removed, remaining, min_at, max_at))
    })?;
    if let Some(content) = engine.content_engine() {
        let (r, (rem2, min2, max2)) = content.write_tx(|tx| {
            let removed = audit::prune(tx, before)?;
            let stats = audit::stats(tx)?;
            Ok((removed, stats))
        })?;
        removed += r;
        remaining += rem2;
        min_at = match (min_at, min2) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        max_at = match (max_at, max2) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
    }
    Ok(json!({
        "removed": removed,
        "before": before,
        "remaining": remaining,
        "oldest": min_at,
        "newest": max_at,
    }))
}

/// 审计表现状（行数 / 时间跨度）—— 维护汇总行据此如实报数（两个库求和）
fn audit_stats(engine: &Engine, _p: &Value) -> DbResult<Value> {
    let (mut count, mut min_at, mut max_at) = engine.with_conn(|conn| audit::stats(conn))?;
    if let Some(content) = engine.content_engine() {
        let (c, mn, mx) = content.with_conn(|conn| audit::stats(conn))?;
        count += c;
        min_at = match (min_at, mn) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        max_at = match (max_at, mx) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
    }
    Ok(json!({
        "count": count,
        "oldest": min_at,
        "newest": max_at,
    }))
}

/// 库文件的**空间回收**（第 44 轮：真机实测 115,191,808 B 的库里活数据只有 16,392,192 B，
/// `freelist_count` = 98,799,616 B —— **85.8% 是永不回收的空闲页**，而全 crate `VACUUM` 零命中）。
///
/// ## 为什么需要一条命令而不是"打开时顺手 VACUUM"
///
/// `VACUUM` 会把整库重写一遍：需要与库等量的临时空间、在此期间占住单写者锁。
/// 对 115 MB 的库这是**秒级到十秒级**的操作，放在 `open` 里就等于"启动随机变慢"。
/// 所以做成显式命令，由渲染侧的维护流程按阈值触发（库大到值得做才做），
/// 并且**如实回报做了没有、回收了多少** —— "维护跑了但什么都没做"与"维护根本没跑"
/// 必须能区分（这是本模块维护汇总行的一贯要求）。
///
/// ## 阈值
///
/// `min_free_bytes`（默认 8 MiB）与 `min_free_ratio`（默认 0.25）**两个都要满足**才动手：
/// 小库不做（费劲又不省多少），碎片少也不做。返回里带 `performed` 与前后数字，
/// 调用方不需要猜。
///
/// `auto_vacuum=INCREMENTAL` 会在 `open` 时设置（对**新建**库立即生效；
/// 对老库，第一次 `VACUUM` 会顺便把它转成 auto_vacuum，之后 `incremental_vacuum`
/// 就能按页归还，不必再整库重写）。
fn storage_compact(engine: &Engine, p: &Value) -> DbResult<Value> {
    let min_free_bytes = p
        .get("min_free_bytes")
        .and_then(|x| x.as_i64())
        .unwrap_or(8 * 1024 * 1024);
    let min_free_ratio = p
        .get("min_free_ratio")
        .and_then(|x| x.as_f64())
        .unwrap_or(0.25);
    let force = p.get("force").and_then(|x| x.as_bool()).unwrap_or(false);

    let (page_size, page_count, freelist, auto_vacuum) = engine.with_conn(|conn| {
        let page_size: i64 = conn
            .query_row("PRAGMA page_size", [], |r| r.get(0))
            .unwrap_or(0);
        let page_count: i64 = conn
            .query_row("PRAGMA page_count", [], |r| r.get(0))
            .unwrap_or(0);
        let freelist: i64 = conn
            .query_row("PRAGMA freelist_count", [], |r| r.get(0))
            .unwrap_or(0);
        let av: i64 = conn
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap_or(0);
        Ok((page_size, page_count, freelist, av))
    })?;

    let free_bytes = freelist.saturating_mul(page_size);
    let ratio = if page_count > 0 {
        freelist as f64 / page_count as f64
    } else {
        0.0
    };
    let worth_it = force || (free_bytes >= min_free_bytes && ratio >= min_free_ratio);

    if !worth_it {
        return Ok(json!({
            "performed": false,
            "reason": "空闲页规模未达阈值（不做整库重写）",
            "page_size": page_size,
            "page_count": page_count,
            "freelist_count": freelist,
            "free_bytes": free_bytes,
            "free_ratio": ratio,
            "auto_vacuum": auto_vacuum,
            "min_free_bytes": min_free_bytes,
            "min_free_ratio": min_free_ratio,
        }));
    }

    let before_bytes = page_count.saturating_mul(page_size);
    let started = std::time::Instant::now();
    /*
     * `VACUUM` 不能在事务里执行（SQLite 明确禁止），所以走 `with_conn` 而不是 `write_tx`。
     * 单写者锁（`Mutex<Connection>`）保证 VACUUM 期间没有别的写插进来。
     *
     * ⚠️ 必须在 VACUUM 期间**临时摘掉 authorizer**：
     * `VACUUM` 内部会写 `PRAGMA auto_vacuum`（重建库时要保留/转换自动回收模式），
     * 而 `authorizer.rs` 的 `ENGINE_PRAGMAS` 把 `auto_vacuum` 的**写**一律拒绝
     * （那是给"渲染侧不得改变引擎落盘语义"设的边界）。
     * 于是不摘 authorizer 的话，VACUUM 会以
     * `[UNSUPPORTED] authorization denied（该能力尚未实现（迁移期））` 失败 ——
     * 一个完全指不到原因的错误（第 92 波 `data_version` 那次是同一类教训：
     * 引擎自己的内部操作被自己的边界挡住，报出来的却是"能力未实现"）。
     *
     * 摘掉是安全的：这里是**引擎自己的命令**、执行的是**固定 SQL 字面量**
     * （不来自参数），而且我们此刻握着连接锁、别的语句进不来。
     * 做完立刻装回来 —— 边界在这条命令之外仍然全程有效。
     */
    engine.with_conn(|conn| -> DbResult<()> {
        crate::authorizer::uninstall(conn);
        /*
         * 顺手把库转成 `auto_vacuum=INCREMENTAL`（第 44 轮）。
         *
         * 这个 pragma **只对空库立即生效**；老库上必须先设它、再 `VACUUM`，
         * 模式才会真正落进文件结构里。而这里正好就要做一次整库重写 ——
         * 于是"回收空闲页"和"开启之后按页归还的能力"一次付费同时拿到。
         * 之后 `incremental_vacuum` 就能小步归还，不必再整库重写。
         */
        let _ = conn.execute_batch("PRAGMA auto_vacuum=INCREMENTAL;");
        let out = conn.execute_batch("VACUUM").map_err(DbError::from);
        crate::authorizer::install(conn);
        out
    })?;
    let elapsed_ms = started.elapsed().as_millis() as i64;

    let (page_count_after, freelist_after, auto_vacuum_after) = engine.with_conn(|conn| {
        let pc: i64 = conn
            .query_row("PRAGMA page_count", [], |r| r.get(0))
            .unwrap_or(0);
        let fl: i64 = conn
            .query_row("PRAGMA freelist_count", [], |r| r.get(0))
            .unwrap_or(0);
        let av: i64 = conn
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap_or(0);
        Ok((pc, fl, av))
    })?;
    let after_bytes = page_count_after.saturating_mul(page_size);
    Ok(json!({
        "performed": true,
        "before_bytes": before_bytes,
        "after_bytes": after_bytes,
        "reclaimed_bytes": before_bytes.saturating_sub(after_bytes),
        "freelist_before": freelist,
        "freelist_after": freelist_after,
        "auto_vacuum_before": auto_vacuum,
        "auto_vacuum_after": auto_vacuum_after,
        "elapsed_ms": elapsed_ms,
    }))
}

/// 批量写的**错误文案**（第 45 轮 Z-7：抽成一处，两侧共用）。
///
/// ## 为什么必须共用（而不是各写一份）
///
/// 有**两条** batch 实现，各自有一条"部分成功"的错误文案：
/// - `codem-db-cli` 的 `batch` 子命令（契约测试、迁移工具走它）；
/// - `src-tauri` 的 `storage_batch`（Tauri 命令，渲染侧走它）。
///
/// 两边的注释都写着"与另一侧对齐"，但**形状已经分歧**：`storage.rs` 那份第 44 轮改成了
/// "只留命令名清单"，而 CLI 那份仍是 `format!("… 已完成 {} 步：{}", …, serde_json::to_string(&results))`
/// —— 于是一条 `messages.list` 的失败会把**几 MB 的完整结果 JSON** 塞进错误消息
/// （实测形态：界面上弹出一坨 JSON；同时进日志、进错误对象）。
/// 审计实测的 CLI 形态：
/// `{"error":{…,"message":"batch 在第 2 步失败（command=messages.create）：FOREIGN KEY constraint failed；已完成 1 步：[{\"command\":\"sessions.upsert\",\"ok\":true,\"result\":{\"id\":\"s1\",\"written\":1}}]"}}`
///
/// 这正是"同一件事写两份实现"的必然结果：改了一处，另一处看不出来。
/// 所以：**文案在这里，两侧都调它**。谁也不许再自己拼一份。
/// 返回的字符串长度与数据量无关（只含命令名），可以安全地进日志与告警。
///
/// 参数 `completed` 是**已成功步骤的命令名**（按执行顺序）；空切片表示第一步就失败。
pub fn batch_failure_message(step: usize, command: &str, cause: &str, completed: &[String]) -> String {
    let names = if completed.is_empty() {
        String::new()
    } else {
        format!("（依次为：{}）", completed.join(" → "))
    };
    format!(
        "batch 在第 {step} 步失败（command={command}）：{cause}；已完成 {} 步{names}",
        completed.len()
    )
}

/// 命令清单 + 当前实现（自省）
pub fn capabilities() -> Value {
    json!({
        "engine": "rust",
        "commands": COMMANDS,
        "max_rows_per_query": MAX_ROWS_PER_QUERY,
        "max_bytes_per_query": MAX_BYTES_PER_QUERY,
        "no_whole_file_export": true,
        "migration_primitives": {
            "note": "import.table 是受控的结构化通道：表名走白名单、列名与真实列定义逐字核对、值参数化绑定，不接受任何 SQL 片段",
            "tables": migrate::importable_tables().len(),
            "fts_shadow_excluded": true,
        },
    })
}

#[cfg(test)]
mod batch_message_tests {
    use super::batch_failure_message;

    /// Z-7：文案**必须**只含命令名 —— 已完成的**结果体**不许再进来（那是几 MB 的噪音）。
    #[test]
    fn batch_failure_message_lists_command_names_only() {
        let done = vec!["sessions.upsert".to_string(), "messages.create".to_string()];
        let msg = batch_failure_message(
            3,
            "tool_calls.replace",
            "FOREIGN KEY constraint failed",
            &done,
        );
        assert!(msg.contains("第 3 步"), "{msg}");
        assert!(msg.contains("command=tool_calls.replace"), "{msg}");
        assert!(msg.contains("已完成 2 步"), "{msg}");
        assert!(msg.contains("sessions.upsert → messages.create"), "{msg}");
        // 结果体不在这里（没有 `{` 这类形状）—— 这正是 CLI 那份原来违反的
        assert!(!msg.contains('{'), "错误文案不得内嵌结果 JSON：{msg}");
        assert!(!msg.contains("\"result\""), "{msg}");

        // 第一步就失败：不出现"依次为"
        let first = batch_failure_message(1, "sessions.upsert", "boom", &[]);
        assert!(first.contains("已完成 0 步"), "{first}");
        assert!(!first.contains("依次为"), "{first}");
    }
}
