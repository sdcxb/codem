//! 会话全文检索**侧车库**（独立 SQLite，**可重建**）+ FTS 路由目标
//!
//! ## 为什么把 FTS 拆到第二个文件
//!
//! 全文索引是**派生数据**：它的大小（可达 GB 级）、写放大（每条消息一次倒排写入）、
//! 损坏形态（FTS5 影子表损坏）与用户数据（sessions/messages/settings）完全不同。
//! 塞在同一个库里意味着：搜索写入和消息写入抢同一把单写者锁；FTS 一侧损坏会触发
//! 整个主库的 `<db>.corrupt-<ts>` 恢复；`VACUUM`/checkpoint/备份都被索引体积拖住。
//!
//! 拆开之后：
//! - 主库保留**用户数据**，搜索库坏了只影响搜索（删掉即可重建）；
//! - 回滚开关 `CODEM_FTS_ENGINE=main` = **不打开这个文件**，主库里那张
//!   `session_fts` 原样冻结、继续可用（`schema::apply(false)` 既不建也不删它）；
//! - 迁移/重建命令都经 [`FtsTarget`] 路由，命令名与输出形状保持不变。
//!
//! ## 与 `docs.rs` 的关系
//!
//! 结构上刻意镜像 `DocsEngine`（`conn: Mutex<Connection>` + `path` + `open` /
//! `open_in_memory` / `with_conn` / `write_tx`）：两个「派生索引库」应当长得一样，
//! 排查时不需要为第二个库再学一套生命周期。
//!
//! ## 与主库共享什么
//!
//! - 同一套 `DbError`/`DbResult`；
//! - 同一套 CJK 切分（[`crate::fts::tokenize`] / [`crate::fts::query_expr`]）；
//! - 同一份 FTS5 列定义（[`crate::schema::fts5_ddl`]）—— 主库与侧车不可能出现
//!   「两边列不一样」的漂移。
//!
//! ## 锁纪律（防死锁的唯一规则）
//!
//! 任何一条命令都**不许**同时持有主库连接锁与搜索库连接锁。需要跨库的动作
//! （`fts.rebuild` / `rebuild_fts` / `fts.search`）一律拆成
//! 「主库读 → 放锁 → 搜索库写/读 → 放锁」，见 `migrate.rs` 的两阶段实现。
//! 本模块的 `FtsTarget` 只保证「同一时刻只有一把锁」，不做跨库事务。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::engine::Engine;
use crate::error::{DbError, DbResult, ErrorCode};
use crate::schema;

/// 侧车库 schema 版本（`PRAGMA user_version`）。改 schema 必须 +1 并提供迁移。
pub const SEARCH_SCHEMA_VERSION: i64 = 1;

/// 侧车建表语句（`sql/search.sql`，当前只有 `search_state`）。
pub const SEARCH_SCHEMA_SQL: &str = include_str!("../sql/search.sql");

/// `search.backfill` 单次最多回填多少个会话（防止一条 IPC 把启动拖到分钟级）。
pub const BACKFILL_SESSIONS_MAX: i64 = 500;

/// 单条 SQL 里 `IN (...)` 的绑定参数上限（保守值：老 SQLite 的 999 限制）。
pub const IN_CHUNK: usize = 400;

/// 搜索库的健康快照（`search.health` 的数据面）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchHealth {
    pub engine: &'static str,
    pub ready: bool,
    pub path: String,
    pub size_bytes: i64,
    pub journal_mode: String,
    pub wal_size_bytes: i64,
    pub tables: usize,
    /// 侧车 `session_fts` 使用的模块（正常是 fts5；none 说明库是空的/坏的）
    pub fts_module: String,
    /// FTS 行数（含重复行 —— 重复本身就是需要被看到的诊断事实）
    pub fts_rows: i64,
    /// 有索引行的会话数
    pub indexed_sessions: i64,
    /// `search.backfill` 的游标（`None` = 从未开始/已重置）
    pub backfill_cursor: Option<String>,
    /// 最近一次回填完成的时间戳（毫秒）
    pub backfill_done_at: Option<i64>,
    pub schema_version: i64,
}

/// 单文件搜索库的句柄（单写者：内部一把互斥锁包住连接）。
pub struct SearchEngine {
    conn: Mutex<Connection>,
    path: PathBuf,
}

impl SearchEngine {
    /// 打开（不存在则创建）搜索库，并应用 schema。
    ///
    /// 打开顺序由调用方保证**主库先开**（见 `Engine::open_with_search`）：
    /// 侧车损坏/不可写时，主库文件一个字都不会被动过。
    pub fn open(path: impl AsRef<Path>) -> DbResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    DbError::new(
                        ErrorCode::Io,
                        format!("创建搜索索引目录失败 {}: {e}", parent.display()),
                    )
                })?;
            }
        }
        let conn = Connection::open(&path).map_err(DbError::from)?;
        Self::configure(&conn)?;
        Self::apply(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path,
        })
    }

    /// 内存形态（判据用）。
    pub fn open_in_memory() -> DbResult<Self> {
        let conn = Connection::open_in_memory().map_err(DbError::from)?;
        Self::configure(&conn)?;
        Self::apply(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: PathBuf::from(":memory:"),
        })
    }

    /// 打开；遇到**损坏**时先备份坏文件（`<库>.corrupt-<ts>`）再建新库。
    ///
    /// 返回 `(engine, Some(备份路径))` = 发生过恢复。**只碰搜索库**：
    /// 主库的连接是调用方先开好的，这个函数没有能力改动它 ——
    /// 这正是「侧车损坏永远不能污染/替换主库」的结构性保证。
    pub fn open_or_recover(path: impl AsRef<Path>) -> DbResult<(Self, Option<PathBuf>)> {
        let path = path.as_ref().to_path_buf();
        match Self::open(&path) {
            Ok(engine) => Ok((engine, None)),
            Err(e) if e.code == ErrorCode::Corrupt => {
                let backup = crate::engine::backup_corrupt_file(&path)?;
                let engine = Self::open(&path)?;
                Ok((engine, Some(backup)))
            }
            Err(e) => Err(e),
        }
    }

    fn configure(conn: &Connection) -> DbResult<()> {
        // 与主库/文档库同一组 PRAGMA（WAL + NORMAL + busy_timeout）。
        let pragmas = [
            "PRAGMA journal_mode=WAL",
            "PRAGMA synchronous=NORMAL",
            "PRAGMA busy_timeout=5000",
            "PRAGMA foreign_keys=ON",
            "PRAGMA temp_store=MEMORY",
        ];
        for p in pragmas {
            conn.execute_batch(p).map_err(DbError::from)?;
        }
        Ok(())
    }

    fn apply(conn: &Connection) -> DbResult<()> {
        conn.execute_batch(SEARCH_SCHEMA_SQL).map_err(DbError::from)?;
        // FTS5 列定义与主库共用同一份 DDL（`schema::fts5_ddl`）
        conn.execute_batch(&schema::fts5_ddl()?).map_err(DbError::from)?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(DbError::from)?;
        if version < SEARCH_SCHEMA_VERSION {
            conn.execute_batch(&format!("PRAGMA user_version={SEARCH_SCHEMA_VERSION}"))
                .map_err(DbError::from)?;
        }
        Ok(())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        let guard = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "搜索索引库互斥锁已中毒"))?;
        f(&guard)
    }

    pub fn write_tx<T>(
        &self,
        f: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<T>,
    ) -> DbResult<T> {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "搜索索引库互斥锁已中毒"))?;
        let tx = guard.transaction().map_err(DbError::from)?;
        let out = f(&tx)?;
        tx.commit().map_err(DbError::from)?;
        Ok(out)
    }

    pub fn checkpoint(&self) -> DbResult<()> {
        self.with_conn(|conn| {
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .map(|_| ())
                .map_err(DbError::from)
        })
    }

    /// 读 `search_state` 的一个键（不存在 = `None`，与「值为空串」区分开）。
    pub fn state_get(&self, key: &str) -> DbResult<Option<String>> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT value FROM search_state WHERE key = ?1",
                rusqlite::params![key],
                |r| r.get::<_, String>(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(DbError::from(other)),
            })
        })
    }

    /// 写 `search_state` 的一个键（upsert）。
    pub fn state_set(&self, key: &str, value: &str) -> DbResult<()> {
        self.write_tx(|tx| {
            tx.execute(
                "INSERT INTO search_state (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![key, value, crate::schema::now_ms()],
            )
            .map_err(DbError::from)?;
            Ok(())
        })
    }

    pub fn state_delete(&self, key: &str) -> DbResult<()> {
        self.write_tx(|tx| {
            tx.execute(
                "DELETE FROM search_state WHERE key = ?1",
                rusqlite::params![key],
            )
            .map_err(DbError::from)?;
            Ok(())
        })
    }

    /// 健康检查（只读；不做 checkpoint）。
    pub fn health(&self) -> DbResult<SearchHealth> {
        self.with_conn(|conn| {
            let page_count: i64 = conn
                .query_row("PRAGMA page_count", [], |r| r.get(0))
                .unwrap_or(0);
            let page_size: i64 = conn
                .query_row("PRAGMA page_size", [], |r| r.get(0))
                .unwrap_or(0);
            let journal_mode: String = conn
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap_or_else(|_| "unknown".to_string());
            let tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let fts_rows: i64 = conn
                .query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get(0))
                .unwrap_or(0);
            let indexed_sessions: i64 = conn
                .query_row(
                    "SELECT COUNT(DISTINCT session_id) FROM session_fts",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let schema_version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0);
            let backfill_cursor: Option<String> = conn
                .query_row(
                    "SELECT value FROM search_state WHERE key = 'backfill.cursor'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            let backfill_done_at: Option<i64> = conn
                .query_row(
                    "SELECT value FROM search_state WHERE key = 'backfill.done_at'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|s| s.parse::<i64>().ok());
            Ok(SearchHealth {
                engine: "search",
                ready: true,
                path: self.path.to_string_lossy().to_string(),
                size_bytes: page_count.saturating_mul(page_size),
                journal_mode,
                // SQLite 的 WAL 文件名 = 主库路径 + "-wal"
                wal_size_bytes: {
                    let wal = format!("{}-wal", self.path.to_string_lossy());
                    std::fs::metadata(&wal).map(|m| m.len() as i64).unwrap_or(0)
                },
                tables: tables as usize,
                fts_module: schema::fts_module(conn).unwrap_or_else(|_| "unknown".to_string()),
                fts_rows,
                indexed_sessions,
                backfill_cursor,
                backfill_done_at,
                schema_version,
            })
        })
    }
}

/// FTS 写入/读取的**路由目标**。
///
/// 六条 `fts.*` 命令只认这个枚举，不认具体是哪个库：
/// - [`FtsTarget::Main`] = 单文件形态（回滚 / `Engine::open` / `CODEM_FTS_ENGINE=main`）；
/// - [`FtsTarget::Search`] = 拆分形态（`Engine::open_with_search`）。
///
/// 这样「写到哪」由引擎的打开方式决定一次，而不是散在六条命令里各判断一次
/// （分散判断必然会漏掉某条，那就会写出两份真相）。
pub enum FtsTarget<'a> {
    Main(&'a Engine),
    Search(&'a SearchEngine),
}

impl<'a> FtsTarget<'a> {
    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        match self {
            FtsTarget::Main(e) => e.with_conn(f),
            FtsTarget::Search(s) => s.with_conn(f),
        }
    }

    pub fn write_tx<T>(
        &self,
        f: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<T>,
    ) -> DbResult<T> {
        match self {
            FtsTarget::Main(e) => e.write_tx(f),
            FtsTarget::Search(s) => s.write_tx(f),
        }
    }

    /// 诊断标签：`"main"` / `"search"`（回给调用方，便于确认这次写到了哪个文件）。
    pub fn label(&self) -> &'static str {
        match self {
            FtsTarget::Main(_) => "main",
            FtsTarget::Search(_) => "search",
        }
    }

    pub fn is_search(&self) -> bool {
        matches!(self, FtsTarget::Search(_))
    }

    pub fn as_search(&self) -> Option<&'a SearchEngine> {
        match self {
            FtsTarget::Search(s) => Some(*s),
            FtsTarget::Main(_) => None,
        }
    }
}

/// `search.health`：当前 FTS 落在哪个库、那个库的规模与回填进度。
///
/// 单文件形态**不报错**（它是合法的回滚形态），而是如实回答 `mode: "main"`。
/// 这样诊断面板与启动预检不需要先判断环境变量。
pub fn health_command(engine: &Engine, _p: &Value) -> DbResult<Value> {
    match engine.search_engine() {
        Some(search) => {
            let h = search.health()?;
            let mut v =
                serde_json::to_value(h).map_err(|e| DbError::other(e.to_string()))?;
            if let Value::Object(ref mut map) = v {
                map.insert("mode".to_string(), json!("search"));
            }
            Ok(v)
        }
        None => {
            let h = engine.health()?;
            Ok(json!({
                "mode": "main",
                "engine": "main",
                "ready": true,
                "path": h.path,
                "size_bytes": h.size_bytes,
                "fts_module": h.fts_module,
                "note": "当前是单文件形态（未启用独立搜索库）：全文索引在主库 session_fts 里；\
                         设置 CODEM_FTS_ENGINE=search 或给 CLI 传 --search-db 才启用拆分",
            }))
        }
    }
}

/// `search.backfill`：把主库 `messages` 的正文**逐会话重建**进搜索侧车。
///
/// ## 为什么必须逐会话 `fts.rebuild`，而不是 `INSERT ... SELECT`
///
/// 索引里存的必须是 `fts::tokenize` 的 **CJK bigram 切分形式**（见 `fts.rs`）：
/// 直接拷原文会让中文搜索恒为 0 条。而切分只能发生在 Rust 侧，
/// 所以唯一正确的回填方式就是复用生产重建路径 `fts_rebuild`（它自带切分、
/// 孤儿清理、内容对齐与 keep_ids 语义）。
///
/// ## 游标与幂等
///
/// 进度存在侧车的 `search_state` 里（`backfill.cursor` = 最后重建完的 session_id，
/// 按字典序推进）。每次调用最多处理 `limit` 个会话：
/// - 崩溃/退出后从游标继续（不从头再来）；
/// - 单个会话失败**停在该会话**（游标不前进）并如实回报，下次重试同一会话；
/// - 重复调用是幂等的：`fts_rebuild` 对已对齐的行一行都不写。
///
/// `reset: true` 删掉游标、从头开始 —— 它是显式的「我要重扫一遍」，
/// 而不是隐式地每次启动都全量重扫（那会把启动变成分钟级）。
pub fn backfill(engine: &Engine, p: &Value) -> DbResult<Value> {
    let Some(search) = engine.search_engine() else {
        return Ok(json!({
            "mode": "main",
            "skipped": true,
            "processed": 0,
            "done": true,
            "cursor": Value::Null,
            "reason": "单文件形态没有独立搜索库（CODEM_FTS_ENGINE=main）：索引已经在主库 session_fts 里，无需回填",
        }));
    };
    let limit = p
        .get("limit")
        .and_then(|x| x.as_i64())
        .unwrap_or(50)
        .clamp(1, BACKFILL_SESSIONS_MAX);
    let reset = p.get("reset").and_then(|x| x.as_bool()).unwrap_or(false);
    if reset {
        search.state_delete("backfill.cursor")?;
        search.state_delete("backfill.done_at")?;
    }
    let cursor = search.state_get("backfill.cursor")?;

    /*
     * 消息所在库读：按 session_id 字典序取下一批会话（**不持有搜索库锁**）。
     *
     * 拆分形态下 messages 在内容库（`engine.content_target()`）—— 只读主库会拿到
     * **冻结副本**，回填出来的索引缺掉迁移后的全部新会话，而调用方看到"回填完成"。
     */
    let sessions: Vec<String> = engine.content_target().with_conn(|conn| {
        let mut out = Vec::new();
        match &cursor {
            Some(cur) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT DISTINCT session_id FROM messages WHERE session_id > ?1 \
                         ORDER BY session_id ASC LIMIT ?2",
                    )
                    .map_err(DbError::from)?;
                let rows = stmt
                    .query_map(rusqlite::params![cur, limit], |r| r.get::<_, String>(0))
                    .map_err(DbError::from)?;
                for r in rows {
                    out.push(r.map_err(DbError::from)?);
                }
            }
            None => {
                let mut stmt = conn
                    .prepare(
                        "SELECT DISTINCT session_id FROM messages ORDER BY session_id ASC LIMIT ?1",
                    )
                    .map_err(DbError::from)?;
                let rows = stmt
                    .query_map(rusqlite::params![limit], |r| r.get::<_, String>(0))
                    .map_err(DbError::from)?;
                for r in rows {
                    out.push(r.map_err(DbError::from)?);
                }
            }
        }
        Ok(out)
    })?;

    let more_possible = sessions.len() as i64 >= limit;
    let mut processed = 0i64;
    let mut totals = (0i64, 0i64, 0i64); // added / refreshed / removed
    let mut failures: Vec<String> = Vec::new();
    let mut current_cursor = cursor.clone();
    for sid in &sessions {
        match crate::migrate::fts_rebuild(engine, &json!({ "session_id": sid })) {
            Ok(v) => {
                processed += 1;
                totals.0 += v.get("added").and_then(|x| x.as_i64()).unwrap_or(0);
                totals.1 += v.get("refreshed").and_then(|x| x.as_i64()).unwrap_or(0);
                totals.2 += v.get("removed").and_then(|x| x.as_i64()).unwrap_or(0);
                // 每个会话成功就推进游标：崩溃最多丢这一个会话的重建（幂等，重跑即可）
                search.state_set("backfill.cursor", sid)?;
                current_cursor = Some(sid.clone());
            }
            Err(e) => {
                // 单个坏会话不能卡死全量回填：记下、推进游标、继续。
                // 失败随结果返回；游标已经越过它，下一次从后面继续。
                failures.push(format!("{sid}: {e}"));
                let _ = search.state_set("backfill.cursor", sid);
                current_cursor = Some(sid.clone());
            }
        }
    }
    let done = !more_possible;
    if done {
        let _ = search.state_set("backfill.done_at", &crate::schema::now_ms().to_string());
    }
    Ok(json!({
        "mode": "search",
        "skipped": false,
        "processed": processed,
        "added": totals.0,
        "refreshed": totals.1,
        "removed": totals.2,
        "done": done,
        "cursor": current_cursor.map(Value::String).unwrap_or(Value::Null),
        "failures": failures,
        // 如实报「还有没有下一批」：调用方按它决定是否再调一次，而不是猜
        "has_more": !done && sessions.len() as i64 >= limit,
        "limit": limit,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_open_creates_state_and_fts_tables() {
        let s = SearchEngine::open_in_memory().unwrap();
        let h = s.health().unwrap();
        assert_eq!(h.engine, "search");
        assert_eq!(h.fts_module, "fts5", "侧车必须自带 fts5 的 session_fts");
        assert_eq!(h.fts_rows, 0);
        assert!(h.backfill_cursor.is_none());
        assert_eq!(h.schema_version, SEARCH_SCHEMA_VERSION);
    }

    #[test]
    fn state_roundtrip_and_delete() {
        let s = SearchEngine::open_in_memory().unwrap();
        assert_eq!(s.state_get("k").unwrap(), None, "缺省必须是 None，而不是空串");
        s.state_set("k", "v1").unwrap();
        assert_eq!(s.state_get("k").unwrap().as_deref(), Some("v1"));
        s.state_set("k", "v2").unwrap();
        assert_eq!(s.state_get("k").unwrap().as_deref(), Some("v2"), "必须 upsert 而不是报主键冲突");
        s.state_delete("k").unwrap();
        assert_eq!(s.state_get("k").unwrap(), None);
    }
}
