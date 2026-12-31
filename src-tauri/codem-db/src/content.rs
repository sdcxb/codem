//! 会话**内容库**（独立 SQLite：`<dataRoot>/content/index.db`）—— 正文物理拆分
//!
//! ## 为什么把 messages / tool_calls / attachments 拆到第二个文件
//!
//! 这三张表是**只追加、体量大、按会话局部读**的内容面：消息正文（可达几百 MB）、
//! 工具调用的 args/result、附件正文。而主库里是**小而热**的元数据面
//! （sessions / projects / settings / session_events / 审计）。
//!
//! 拆开之后：
//! - 主库的写锁不再被逐 token 的流式消息写入占住（`messages.upsert_index` 是热路径）；
//! - 正文的损坏/迁移失败只影响内容面，**回落主库仍然可读**（见 `Engine::open_with_content_and_search`）；
//! - 主库备份/VACUUM/checkpoint 不再被正文体积拖住。
//!
//! ## 与 `search.rs` / `docs.rs` 的关系
//!
//! 结构上刻意镜像它们（`conn: Mutex<Connection>` + `path` + `open` / `open_in_memory` /
//! `with_conn` / `write_tx` / `health` / `checkpoint` / `open_or_recover`）：
//! 三个侧车库应当长得一样，排查时不需要为第三个库再学一套生命周期。
//!
//! ## 与主库的**结构性**差别：没有跨文件外键
//!
//! `messages.session_id -> sessions(id)` 在 SQLite 里**做不到**（两个文件）。
//! 所以：
//! - 内容库内部的 `tool_calls -> messages`、`attachments -> messages` 保留外键与级联；
//! - `messages.session_id` 的"会话必须存在"由**命令层**在主库里校验
//!   （`messages.create` 缺会话时返回与单文件形态同 code 的 `CONSTRAINT` 错误，
//!   见 `repo::require_session_in_main`）；
//! - 删会话时由 `sessions.delete` 在主库删除成功后显式删内容行。
//!
//! ## 默认启用（`DEFAULT_CONTENT_SPLIT = true`）
//!
//! 只有 `content_state.migrated_at` 存在时读路径才切到内容库；迁移失败/未迁移
//! 一律回退主库。环境变量 `CODEM_CONTENT_ENGINE=main|content` 控制。
//!
//! ## 锁纪律（与 search.rs 同一条规则，扩展成三库）
//!
//! 任何一条命令都**不许**同时持有两个库的连接锁。全局加锁顺序是
//! **主库 → 内容库 → 搜索库**；需要跨库的动作一律拆成"读一个库、放锁、写另一个库"。
//! 本模块的 [`ContentTarget`] 只保证"同一时刻只有一把锁"，不做跨库事务。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicI64, AtomicU8, Ordering};
use std::time::Instant;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Value};

use crate::engine::Engine;
use crate::error::{DbError, DbResult, ErrorCode};

/// 内容库 schema 版本（`PRAGMA user_version`）。改 schema 必须 +1。
pub const CONTENT_SCHEMA_VERSION: i64 = 1;

/// 内容库建表语句（`sql/content.sql`）。
pub const CONTENT_SCHEMA_SQL: &str = include_str!("../sql/content.sql");

/// 内容拆分是否**默认**启用。
///
/// **当前为 `true`**：默认拆分；`content_target()` 在迁移标记缺失时仍读主库，
/// 所以首次升级/迁移失败不会显示空历史。`CODEM_CONTENT_ENGINE=main` 可回滚。
pub const DEFAULT_CONTENT_SPLIT: bool = true;

/// 环境变量：`CODEM_CONTENT_ENGINE=main|content`。
pub const CONTENT_ENGINE_ENV: &str = "CODEM_CONTENT_ENGINE";

/// 内容库负责的表（顺序即迁移顺序：父表在前，子表外键才有目标）。
pub const CONTENT_TABLES: &[&str] = &["messages", "tool_calls", "attachments"];

/// `content_state` 里"一次性迁移已完成"的键（存在即永不重做）。
pub const MIGRATED_AT_KEY: &str = "migrated_at";

/// 迁移状态里的来源路径键
pub const MIGRATED_FROM_KEY: &str = "migrated_from";

/// 迁移状态里的对账摘要键（JSON 文本，只读证据）
pub const MIGRATED_FINGERPRINT_KEY: &str = "migrated_fingerprint";

/// 这张表是否归内容库管（`counts` / `import.table` / `crud` 的分流判据）。
pub fn is_content_table(table: &str) -> bool {
    CONTENT_TABLES.contains(&table)
}

/// 内容库的健康快照（`content.health` 的数据面）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct ContentHealth {
    pub engine: &'static str,
    pub ready: bool,
    pub path: String,
    pub size_bytes: i64,
    pub journal_mode: String,
    pub wal_size_bytes: i64,
    pub tables: usize,
    pub messages: i64,
    pub tool_calls: i64,
    pub attachments: i64,
    /// 一次性迁移完成的时间戳（毫秒）；`None` = 尚未迁移
    pub migrated_at: Option<i64>,
    /// 迁移来源主库路径（`migrated_from`）
    pub migrated_from: Option<String>,
    pub schema_version: i64,
}

/// 影子 message 的 `model` 标记（主库里的"只为入站外键存在"的行）。
///
/// 为什么需要标记：迁移后主库会为每条内容消息留一条 `content = ''` 的影子行
/// （`message_feedback` / `todo_lists` 的外键目标）。如果内容库文件丢失、重新
/// 迁移时把影子行也当成"历史正文"搬回去，用户会看到一串**正文为空**的幽灵消息。
/// 迁移复制与源端对账都按这个标记排除影子行；内容库 pristine 且无迁移标记时
/// （= 内容库被重建/丢失），打开引擎会把主库影子行清掉，再迁移只搬真实历史。
pub const SHADOW_MODEL: &str = "__content_shadow__";

/// 迁移源端（主库）需要排除影子行的表过滤条件。
const SHADOW_FILTER: &str = "COALESCE(model, '') <> '__content_shadow__'";

/// 迁移/校验用的表规格：列清单 + 指纹 SQL。
///
/// `columns` 必须与 `sql/content.sql` 的建表列**逐字同序**（迁移按列名插入，顺序只影响
/// 语句可读性）；`fingerprint` 返回 `(行数, 最大时间戳, 主文本长度和, 次文本长度和)`，
/// 用于"源=目标"的对账。`source_filter` 只作用于**源端**（主库）读数：
/// `messages` 要排除影子行（见 [`SHADOW_MODEL`]），否则"源比目标多 N 条"会让对账
/// 永远失败、迁移标记永远写不上。
struct TableSpec {
    name: &'static str,
    columns: &'static [&'static str],
    fingerprint: &'static str,
    source_filter: Option<&'static str>,
}

const TABLE_SPECS: &[TableSpec] = &[
    TableSpec {
        name: "messages",
        columns: &[
            "id",
            "session_id",
            "role",
            "content",
            "reasoning",
            "timestamp",
            "model",
            "prompt_tokens",
            "completion_tokens",
            "cost",
            "status",
            "generated_files",
            "retrieved_sources",
            "parent_message_id",
            "metadata",
            "hidden",
            "trimmed",
        ],
        // 行数 + 最大消息时间 + 正文长度和 + reasoning 长度和
        fingerprint: "SELECT COUNT(*), COALESCE(MAX(timestamp), 0), \
                      COALESCE(SUM(LENGTH(content)), 0), \
                      COALESCE(SUM(LENGTH(COALESCE(reasoning, ''))), 0) FROM messages",
        // 源端排除影子行（它们只为主库入站外键存在，不是历史正文）
        source_filter: Some(SHADOW_FILTER),
    },
    TableSpec {
        name: "tool_calls",
        columns: &["id", "message_id", "tool", "args", "result", "status", "metadata"],
        // 工具调用没有时间列：最大时间戳位恒 0，用 args/result 长度和做内容指纹
        fingerprint: "SELECT COUNT(*), 0, \
                      COALESCE(SUM(LENGTH(args)), 0), \
                      COALESCE(SUM(LENGTH(COALESCE(result, ''))), 0) FROM tool_calls",
        source_filter: None,
    },
    TableSpec {
        name: "attachments",
        columns: &[
            "id",
            "session_id",
            "message_id",
            "name",
            "type",
            "path",
            "content",
            "preview",
            "sandbox_path",
            "mime_type",
            "size",
            "added_at",
        ],
        // 行数 + 最大 added_at + content 长度和 + name 长度和
        fingerprint: "SELECT COUNT(*), COALESCE(MAX(added_at), 0), \
                      COALESCE(SUM(LENGTH(COALESCE(content, ''))), 0), \
                      COALESCE(SUM(LENGTH(name)), 0) FROM attachments",
        source_filter: None,
    },
];

/// 一张表的对账指纹（源与目标必须逐字段相等）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TableFingerprint {
    pub rows: i64,
    pub max_ts: i64,
    pub sum_len: i64,
    pub sum_len2: i64,
}

impl TableFingerprint {
    /// `source = true` = 读**主库**（源端）：`messages` 排除影子行（见 [`SHADOW_MODEL`]）。
    fn read(conn: &Connection, table: &str, source: bool) -> DbResult<Self> {
        let spec = TABLE_SPECS
            .iter()
            .find(|s| s.name == table)
            .ok_or_else(|| DbError::other(format!("未知的内容表：{table}")))?;
        let sql = match (source, spec.source_filter) {
            (true, Some(filter)) => format!("{} WHERE {filter}", spec.fingerprint),
            _ => spec.fingerprint.to_string(),
        };
        conn.query_row(&sql, [], |r| {
            Ok(TableFingerprint {
                rows: r.get(0)?,
                max_ts: r.get(1)?,
                sum_len: r.get(2)?,
                sum_len2: r.get(3)?,
            })
        })
        .map_err(DbError::from)
    }
}

/// 单文件内容库的句柄（单写者：内部一把互斥锁包住连接）。
pub struct ContentEngine {
    conn: Mutex<Connection>,
    path: PathBuf,
    /// 显式导入事务是否开着（与 `Engine` 的 `import_open` 同义）。
    ///
    /// 迁移（`migrate_from_main`）也借用它：迁移期间**不允许**普通 `write_tx`
    /// 插进那个未提交的事务里（否则 COMMIT 会把别人的写入一起提交）。
    import_open: Mutex<bool>,
    /// 导入事务里累计写入的**批次**数（与主库同一口径）
    import_written: Mutex<usize>,
    /// 一次性迁移的**可见进度**（`content.migrate_progress`）。
    ///
    /// 必须是无锁原子量：迁移全程持有内容库连接锁（一个大事务），若进度也放在
    /// 连接里或用同一把锁保护，读进度就会被迁移挡住 —— 5M 冷库上那就是 7 分钟没有回应。
    progress: MigrateProgress,
}

/// 迁移阶段（写进 `AtomicU8`；数值只在本文件内有意义）。
const PHASE_IDLE: u8 = 0;
const PHASE_COUNTING: u8 = 1;
const PHASE_COPYING: u8 = 2;
const PHASE_INDEXING: u8 = 3;
const PHASE_VERIFYING: u8 = 4;
const PHASE_DONE: u8 = 5;
const PHASE_FAILED: u8 = 6;

fn phase_name(p: u8) -> &'static str {
    match p {
        PHASE_COUNTING => "counting",
        PHASE_COPYING => "copying",
        PHASE_INDEXING => "indexing",
        PHASE_VERIFYING => "verifying",
        PHASE_DONE => "done",
        PHASE_FAILED => "failed",
        _ => "idle",
    }
}

/// 迁移进度（无锁）。`error` 只在失败时写一次，用小互斥锁即可（不与连接锁嵌套）。
struct MigrateProgress {
    phase: AtomicU8,
    copied: AtomicI64,
    total: AtomicI64,
    started_ms: AtomicI64,
    error: Mutex<Option<String>>,
}

impl MigrateProgress {
    fn new() -> Self {
        Self {
            phase: AtomicU8::new(PHASE_IDLE),
            copied: AtomicI64::new(0),
            total: AtomicI64::new(0),
            started_ms: AtomicI64::new(0),
            error: Mutex::new(None),
        }
    }
    fn set_phase(&self, p: u8) {
        self.phase.store(p, Ordering::Release);
    }
    fn fail(&self, message: &str) {
        if let Ok(mut g) = self.error.lock() {
            *g = Some(message.to_string());
        }
        self.set_phase(PHASE_FAILED);
    }
}

impl ContentEngine {
    /// 打开（不存在则创建）内容库并应用 schema。
    ///
    /// 打开顺序由调用方保证**主库先开**（见 `Engine::open_with_content_and_search`）：
    /// 内容库损坏/不可写时，主库文件一个字都不会被动过。
    pub fn open(path: impl AsRef<Path>) -> DbResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    DbError::new(
                        ErrorCode::Io,
                        format!("创建内容库目录失败 {}: {e}", parent.display()),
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
            import_open: Mutex::new(false),
            import_written: Mutex::new(0),
            progress: MigrateProgress::new(),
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
            import_open: Mutex::new(false),
            import_written: Mutex::new(0),
            progress: MigrateProgress::new(),
        })
    }

    /// 打开；遇到**损坏**时先备份坏文件（`<库>.corrupt-<ts>`）再建新库。
    ///
    /// 返回 `(engine, Some(备份路径))` = 发生过恢复。只碰内容库 ——
    /// 主库连接是调用方先开好的，这个函数没有能力改动它。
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
        // 与主库/搜索库同一组 PRAGMA（WAL + NORMAL + busy_timeout）。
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
        conn.execute_batch(CONTENT_SCHEMA_SQL).map_err(DbError::from)?;
        /*
         * 权威日志耐久标记表：**内容库也要有**。
         *
         * `messages.trim_candidates` / `messages.trim` 在拆分形态下跑在内容库连接上
         * （`engine.content_target()`），耐久性判定必须与 `messages` 同库同事务，
         * 否则就要跨文件 JOIN（做不到）。建表幂等，老内容库打开时自动补建。
         */
        crate::schema::ensure_message_log_durable(conn)?;
        /*
         * 删除审计：**内容库也要装**（否则拆分后删消息/隐藏消息完全不留痕）。
         *
         * `audit::install` 只会给"库里真实存在的被审计表"装触发器 —— 内容库有
         * `messages` / `tool_calls`（没有 sessions/projects/…），所以这里装出来的
         * 正是 `trg_messages_del/hide` 与 `trg_tool_calls_del/hide`，与主库同名同义。
         * 审计表也落在内容库本地（`storage_audit`）：触发器**不能**跨数据库写，
         * 而内容库与主库是两条连接/两个文件；`audit.*` 命令负责把两边合并读出。
         */
        crate::audit::install(conn)?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(DbError::from)?;
        if version < CONTENT_SCHEMA_VERSION {
            conn.execute_batch(&format!("PRAGMA user_version={CONTENT_SCHEMA_VERSION}"))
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
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        f(&guard)
    }

    /// 写事务：**所有普通写都走这里**。
    ///
    /// 导入/迁移事务开着时**拒绝**（与 `Engine::write_tx` 同一条理由：
    /// 交错写入会被那个事务的 COMMIT 一起提交，回滚就不再完整）。
    pub fn write_tx<T>(
        &self,
        f: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<T>,
    ) -> DbResult<T> {
        if self.import_in_progress() {
            return Err(DbError::new(
                ErrorCode::Unavailable,
                "内容库正在导入/迁移（import.begin 与 import.end 之间），此时不接受普通写入：\
                 导入事务提交时会把并发的写入一起提交，导致导入失败后无法完整回滚",
            ));
        }
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        let tx = guard.transaction().map_err(DbError::from)?;
        match f(&tx) {
            Ok(v) => {
                tx.commit().map_err(DbError::from)?;
                Ok(v)
            }
            Err(e) => {
                let _ = tx.rollback();
                Err(e)
            }
        }
    }

    pub fn checkpoint(&self) -> DbResult<()> {
        self.with_conn(|conn| {
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .map(|_| ())
                .map_err(DbError::from)
        })
    }

    /// 读 `content_state` 的一个键（不存在 = `None`，与"值为空串"区分开）。
    pub fn state_get(&self, key: &str) -> DbResult<Option<String>> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT value FROM content_state WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(DbError::from(other)),
            })
        })
    }

    /// 写 `content_state` 的一个键（upsert）。**注意**：导入/迁移事务期间不能走这里
    /// （会被 `write_tx` 拒绝）；迁移内部用原始连接写标记。
    pub fn state_set(&self, key: &str, value: &str) -> DbResult<()> {
        self.write_tx(|tx| {
            tx.execute(
                "INSERT INTO content_state (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, value, crate::schema::now_ms()],
            )
            .map_err(DbError::from)?;
            Ok(())
        })
    }

    pub fn state_delete(&self, key: &str) -> DbResult<()> {
        self.write_tx(|tx| {
            tx.execute("DELETE FROM content_state WHERE key = ?1", params![key])
                .map_err(DbError::from)?;
            Ok(())
        })
    }

    /// 一次性迁移完成的标记（毫秒时间戳）
    pub fn migrated_at(&self) -> DbResult<Option<i64>> {
        Ok(self
            .state_get(MIGRATED_AT_KEY)?
            .and_then(|s| s.parse::<i64>().ok()))
    }

    /// 三张内容表的行数（健康检查/对账）。
    pub fn table_counts(&self) -> DbResult<Vec<(String, i64)>> {
        self.with_conn(|conn| {
            let mut out = Vec::new();
            for t in CONTENT_TABLES {
                let n: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
                    .unwrap_or(0);
                out.push((t.to_string(), n));
            }
            Ok(out)
        })
    }

    pub fn fingerprints(&self) -> DbResult<Vec<(String, TableFingerprint)>> {
        self.with_conn(|conn| {
            let mut out = Vec::new();
            for t in CONTENT_TABLES {
                out.push((t.to_string(), TableFingerprint::read(conn, t, false)?));
            }
            Ok(out)
        })
    }

    /// 内容库 pristine（三张表都空）且没有迁移标记时，清掉主库残留的**影子 message**。
    ///
    /// ## 为什么必须清（否则会把"空正文"当成历史搬回来）
    ///
    /// 拆分激活后，每条内容消息在主库都有一条 `content = ''` 的影子行
    /// （入站外键用，见 `repo::ensure_shadow_message_in`）。如果内容库文件被删/损坏后
    /// 重建，标记也没了，此时主库 = 冻结正文 + 影子行。若直接迁移，影子行会被当成
    /// 真实消息复制进内容库 —— 用户看到一串**正文为空**的幽灵消息。
    ///
    /// 判据刻意收得很紧：**标记缺失 + 内容库全空**才清。内容库有数据时绝不动主库
    /// （那可能是"迁移进行到一半"或用户手工库，清理必须由人决定）。
    pub fn purge_shadow_messages(&self, main: &Engine) -> DbResult<usize> {
        if self.migrated_at()?.is_some() {
            return Ok(0);
        }
        let pristine = self.table_counts()?.iter().all(|(_, n)| *n == 0);
        if !pristine {
            return Ok(0);
        }
        main.with_conn(|conn| {
            let n = conn
                .execute("DELETE FROM messages WHERE model = ?1", params![SHADOW_MODEL])
                .map_err(DbError::from)?;
            Ok(n)
        })
    }

    /// 健康检查（只读；不做 checkpoint）。
    pub fn health(&self) -> DbResult<ContentHealth> {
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
            let count_of = |t: &str| -> i64 {
                conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
                    .unwrap_or(0)
            };
            let schema_version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0);
            let migrated_at: Option<i64> = conn
                .query_row(
                    "SELECT value FROM content_state WHERE key = 'migrated_at'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|s| s.parse::<i64>().ok());
            let migrated_from: Option<String> = conn
                .query_row(
                    "SELECT value FROM content_state WHERE key = 'migrated_from'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            Ok(ContentHealth {
                engine: "content",
                ready: true,
                path: self.path.to_string_lossy().to_string(),
                size_bytes: page_count.saturating_mul(page_size),
                journal_mode,
                // SQLite 的 WAL 文件名 = 库路径 + "-wal"
                wal_size_bytes: {
                    let wal = format!("{}-wal", self.path.to_string_lossy());
                    std::fs::metadata(&wal).map(|m| m.len() as i64).unwrap_or(0)
                },
                tables: tables as usize,
                messages: count_of("messages"),
                tool_calls: count_of("tool_calls"),
                attachments: count_of("attachments"),
                migrated_at,
                migrated_from,
                schema_version,
            })
        })
    }

    // ===== 显式导入事务（import.begin/end/rollback 在内容库这一半） =====

    pub fn import_begin(&self) -> DbResult<()> {
        let mut open = self
            .import_open
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库导入状态锁已中毒"))?;
        if *open {
            return Ok(());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        conn.execute_batch("BEGIN IMMEDIATE").map_err(DbError::from)?;
        *open = true;
        if let Ok(mut n) = self.import_written.lock() {
            *n = 0;
        }
        Ok(())
    }

    pub fn import_commit(&self) -> DbResult<usize> {
        let mut open = self
            .import_open
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库导入状态锁已中毒"))?;
        if !*open {
            return Err(DbError::other(
                "内容库没有进行中的导入事务（import.end 必须先 import.begin）",
            ));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        conn.execute_batch("COMMIT").map_err(DbError::from)?;
        *open = false;
        Ok(self.import_written.lock().map(|g| *g).unwrap_or(0))
    }

    pub fn import_rollback(&self) -> DbResult<()> {
        let mut open = self
            .import_open
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库导入状态锁已中毒"))?;
        if !*open {
            return Ok(());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        let rollback = conn.execute_batch("ROLLBACK").map_err(DbError::from);
        *open = false;
        rollback
    }

    /// 导入期间写一批行（走显式导入事务，不自己 BEGIN）。
    pub fn import_write<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        {
            let open = self
                .import_open
                .lock()
                .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库导入状态锁已中毒"))?;
            if !*open {
                return Err(DbError::other(
                    "内容库 import.table 必须在 import.begin 之后调用\
                     （否则每批各行独立提交，中途失败会留下半个库）",
                ));
            }
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::new(ErrorCode::Unavailable, "内容库互斥锁已中毒"))?;
        let out = f(&conn);
        if out.is_ok() {
            if let Ok(mut w) = self.import_written.lock() {
                *w += 1;
            }
        }
        out
    }

    pub fn import_in_progress(&self) -> bool {
        self.import_open.lock().map(|g| *g).unwrap_or(false)
    }

    // ===== 一次性迁移：主库 → 内容库 =====

    /// 把主库的 `messages` / `tool_calls` / `attachments` **逐字**复制进内容库。
    ///
    /// ## 语义（每一条都有判据，见 `tests/content_split.rs`）
    ///
    /// - **幂等**：`content_state.migrated_at` 存在 ⇒ 直接 no-op（即使内容库现在是空的：
    ///   那些行是后来被用户/命令删掉的，重新灌回去等于复活已删数据）；
    /// - **绝不覆盖**：没有标记但内容库里已有行 ⇒ 结构化错误，一行都不写；
    /// - **单事务**：复制 + 对账 + 写标记在同一个事务里；任一步失败 ⇒ `ROLLBACK`，
    ///   标记不写、内容库回到迁移前，**主库一个字节都不动**（只读复制）；
    /// - **对账口径**：每张表的 `行数 / 最大时间戳 / 两列长度和` 源与目标必须逐字段相等
    ///   （见 [`TableFingerprint`]）；
    /// - **列清单**：从 `TABLE_SPECS` 显式列出（不用 `SELECT *`），列名与 `sql/content.sql`
    ///   逐字对应。
    ///
    /// ## 为什么要临时关闭外键
    ///
    /// 主库的 `attachments.message_id` **本来就没有外键**，历史数据里可能存在指向
    /// 已不存在消息的行（真实形态）。迁移的目标是"逐字复制 + 数量对账"，不是"顺手清理
    /// 用户数据"。复制期间 `PRAGMA foreign_keys=OFF`，提交/回滚后**立刻恢复 ON**；
    /// 运行期的级联删除仍然完整。`PRAGMA foreign_keys` 在事务内是 no-op，所以必须在
    /// `BEGIN` 之前设置。
    ///
    /// ## 锁纪律
    ///
    /// 迁移期间**不持有主库锁**：主库只按页读（每次 `with_conn` 读一页即放锁），
    /// 内容库的写事务保持打开但每次只在使用连接时加锁。因此不会出现
    /// "主库等内容库、内容库等主库"的环。代价：迁移进行中别的内容库写入被
    /// `import_in_progress` 拒绝、读可能看到部分行 —— 标记在提交前不存在，
    /// 调用方（App 启动或显式命令）必须把"未迁移完成"当作未完成处理。
    pub fn migrate_from_main(&self, main: &Engine) -> DbResult<Value> {
        /*
         * 进度簿记包在外层：内层任何 `?` 早退都会落到这里，统一写 `failed`
         * （否则"中途失败"会停在 copying，看起来像还在跑）。
         * 幂等跳过（已有标记）不算失败，也不是"这次完成了迁移"——保持阶段不变。
         */
        let result = self.migrate_from_main_inner(main);
        match &result {
            Ok(v) if v.get("migrated").and_then(Value::as_bool) == Some(true) => {
                self.progress.set_phase(PHASE_DONE);
            }
            Ok(_) => {}
            Err(e) => self.progress.fail(&e.message),
        }
        result
    }

    /// 读迁移进度（**不取任何连接锁**；迁移进行中随时可读）。
    pub fn migrate_progress(&self) -> Value {
        let p = &self.progress;
        let phase = p.phase.load(Ordering::Acquire);
        let started = p.started_ms.load(Ordering::Acquire);
        let error = p.error.lock().ok().and_then(|g| g.clone());
        json!({
            "mode": "content",
            "phase": phase_name(phase),
            "copied": p.copied.load(Ordering::Acquire),
            "total": p.total.load(Ordering::Acquire),
            "started_at": if started > 0 { Value::from(started) } else { Value::Null },
            "error": error,
        })
    }

    fn migrate_from_main_inner(&self, main: &Engine) -> DbResult<Value> {
        let started = Instant::now();
        let source_path = main.path().to_string_lossy().to_string();

        // ① 幂等：标记存在 ⇒ no-op
        if let Some(at) = self.migrated_at()? {
            return Ok(json!({
                "mode": "content",
                "migrated": false,
                "skipped": true,
                "reason": format!("内容库已有迁移标记（migrated_at={at}）：不重复迁移（幂等）"),
                "marker": at,
            }));
        }

        // ② 绝不覆盖非空内容库
        let existing: Vec<(String, i64)> = self.table_counts()?;
        if existing.iter().any(|(_, n)| *n > 0) {
            return Err(DbError::new(
                ErrorCode::Constraint,
                format!(
                    "内容库里已经有数据但没有迁移标记（{}）：拒绝覆盖。\
                     覆盖会让内容库里已有的新数据悄悄消失；请人工核对这两个库之后再做决定",
                    existing
                        .iter()
                        .map(|(t, n)| format!("{t}={n}"))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            ));
        }

        if self.import_in_progress() {
            return Err(DbError::new(
                ErrorCode::Unavailable,
                "内容库已有进行中的导入事务，拒绝同时迁移",
            ));
        }

        /*
         * 内容库空但主库有残留影子行（内容库被删/重建过）⇒ 先清掉。
         * 不清的话影子行会被当成"正文为空的历史消息"迁移进来。
         */
        let purged_shadows = self.purge_shadow_messages(main).unwrap_or(0);

        // ③ 迁移前从主库读一次源指纹（只持有主库锁，读完即放）
        self.progress.copied.store(0, Ordering::Release);
        self.progress.total.store(0, Ordering::Release);
        self.progress
            .started_ms
            .store(crate::schema::now_ms(), Ordering::Release);
        if let Ok(mut g) = self.progress.error.lock() {
            *g = None;
        }
        self.progress.set_phase(PHASE_COUNTING);
        let source_before = Self::main_fingerprints(main)?;
        // 总量 = 三张表源行数之和（指纹里本来就有，不额外 COUNT）
        let total_rows: i64 = source_before.iter().map(|(_, fp)| fp.rows).sum();
        self.progress.total.store(total_rows, Ordering::Release);

        // ④ 关外键 → 批量模式 → BEGIN → 复制 → 对账 → 写标记 → COMMIT（失败则全部回滚）
        // 大批量导入时先关掉自动 checkpoint、降同步级别并移除二级索引：
        // 5M 消息的 WAL 会到 10GB，逐页 checkpoint 和随机索引维护会把一次性迁移拖到 20 分钟。
        // 这些设置只影响迁移窗口；失败/成功后都恢复，主库不参与。
        self.bulk_prepare().map_err(|e| {
            DbError::new(
                e.code,
                format!("内容库迁移：进入批量模式失败（未开始复制）：{}", e.message),
            )
        })?;
        self.set_foreign_keys(false)
            .map_err(|e| {
                DbError::new(
                    e.code,
                    format!("内容库迁移：关闭外键校验失败（未开始复制）：{}", e.message),
                )
            })?;
        let begun = self.import_begin();
        if let Err(e) = begun {
            let _ = self.bulk_finish();
            let _ = self.set_foreign_keys(true);
            return Err(DbError::new(
                e.code,
                format!("内容库迁移：开启迁移事务失败（未开始复制）：{}", e.message),
            ));
        }

        let outcome = (|| -> DbResult<Value> {
            self.progress.set_phase(PHASE_COPYING);
            for spec in TABLE_SPECS {
                self.copy_table_from_main(main, spec)?;
            }
            // 索引在复制完成后重建：复制期间不维护二级索引，避免 5M 行随机写放大。
            self.progress.set_phase(PHASE_INDEXING);
            self.recreate_indexes()?;
            // 对账：主库**现在**的指纹 vs 内容库**现在**的指纹
            self.progress.set_phase(PHASE_VERIFYING);
            let source_after = Self::main_fingerprints(main)?;
            let target = self.fingerprints()?;
            let mut per_table = serde_json::Map::new();
            for ((table, src), (tgt_table, tgt)) in
                source_after.iter().zip(target.iter())
            {
                debug_assert_eq!(table, tgt_table);
                if src != tgt {
                    return Err(DbError::new(
                        ErrorCode::Constraint,
                        format!(
                            "内容库迁移对账失败（{table}）：源 {src:?} ≠ 目标 {tgt:?}；\
                             已回滚，主库未改动，迁移标记未写入"
                        ),
                    ));
                }
                per_table.insert(
                    table.clone(),
                    json!({
                        "source": src,
                        "target": tgt,
                        "ok": true,
                    }),
                );
            }
            // 源在复制期间被改动 ⇒ 复制结果不是任何时刻的一致快照（单写者下不该发生）。
            // 如实失败，而不是"看起来对上了"。
            if source_before != source_after {
                return Err(DbError::new(
                    ErrorCode::Busy,
                    "内容库迁移期间主库内容发生变化：这次复制不是一致快照，已回滚\
                     （主库未改动、迁移标记未写入）。请在没有并发写入的时候重试",
                ));
            }

            let now = crate::schema::now_ms();
            let fingerprint_json = serde_json::to_string(&per_table)
                .map_err(|e| DbError::other(e.to_string()))?;
            // 标记必须与数据在**同一个事务**里（否则"标记写了但数据没提交"是第二种真相）
            self.with_conn(|conn| {
                for (k, v) in [
                    (MIGRATED_AT_KEY, now.to_string()),
                    (MIGRATED_FROM_KEY, source_path.clone()),
                    (MIGRATED_FINGERPRINT_KEY, fingerprint_json.clone()),
                ] {
                    conn.execute(
                        "INSERT INTO content_state (key, value, updated_at) VALUES (?1, ?2, ?3) \
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                        params![k, v, now],
                    )
                    .map_err(DbError::from)?;
                }
                Ok(())
            })?;

            Ok(json!({
                "mode": "content",
                "migrated": true,
                "skipped": false,
                "source": source_path,
                "tables": Value::Object(per_table),
                "marker": now,
                "purged_shadows": purged_shadows,
                "elapsed_ms": started.elapsed().as_millis() as i64,
            }))
        })();

        match outcome {
            Ok(report) => {
                // 先提交内容库，再恢复外键（顺序无关紧要，但提交失败必须让标记一并回滚）
                self.import_commit().map_err(|e| {
                    DbError::new(
                        e.code,
                        format!("内容库迁移：提交失败（已回滚，主库未改动）：{}", e.message),
                    )
                })?;
                let _ = self.bulk_finish();
                let _ = self.set_foreign_keys(true);
                Ok(report)
            }
            Err(e) => {
                let _ = self.import_rollback();
                let _ = self.bulk_finish();
                let _ = self.set_foreign_keys(true);
                Err(DbError::new(
                    e.code,
                    format!(
                        "内容库迁移失败（已回滚，主库未改动，迁移标记未写入）：{}",
                        e.message
                    ),
                ))
            }
        }
    }

    /// 迁移批量模式：关闭自动 checkpoint、降同步级别、移除二级索引。
    ///
    /// 只用于 `migrate_from_main` 的一次性复制窗口。失败/成功后 `bulk_finish` 恢复。
    fn bulk_prepare(&self) -> DbResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(
                "PRAGMA journal_mode=DELETE;\
                 PRAGMA synchronous=OFF;\
                 PRAGMA wal_autocheckpoint=0;\
                 PRAGMA cache_size=-65536;\
                 DROP INDEX IF EXISTS idx_messages_session;\
                 DROP INDEX IF EXISTS idx_messages_session_ts;\
                 DROP INDEX IF EXISTS idx_tool_calls_message;\
                 DROP INDEX IF EXISTS idx_attachments_session;",
            )
            .map_err(DbError::from)
        })
    }

    /// 迁移批量模式收尾：重建索引、恢复同步级别与自动 checkpoint。
    fn bulk_finish(&self) -> DbResult<()> {
        self.recreate_indexes()?;
        self.with_conn(|conn| {
            conn.execute_batch(
                "PRAGMA journal_mode=WAL;\
                 PRAGMA synchronous=NORMAL;\
                 PRAGMA wal_autocheckpoint=1000;\
                 PRAGMA cache_size=-2000;",
            )
            .map_err(DbError::from)
        })?;
        let _ = self.with_conn(|conn| {
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .map(|_| ())
                .map_err(DbError::from)
        });
        Ok(())
    }

    fn recreate_indexes(&self) -> DbResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(
                "CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);\
                 CREATE INDEX IF NOT EXISTS idx_messages_session_ts ON messages(session_id, timestamp, id);\
                 CREATE INDEX IF NOT EXISTS idx_tool_calls_message ON tool_calls(message_id);\
                 CREATE INDEX IF NOT EXISTS idx_attachments_session ON attachments(session_id);",
            )
            .map_err(DbError::from)
        })
    }

    /// 切换本连接的 `PRAGMA foreign_keys`（迁移用；必须在事务之外调用）。
    fn set_foreign_keys(&self, on: bool) -> DbResult<()> {
        let sql = if on {
            "PRAGMA foreign_keys=ON"
        } else {
            "PRAGMA foreign_keys=OFF"
        };
        self.with_conn(|conn| conn.execute_batch(sql).map_err(DbError::from))
    }

    /// 主库三张内容表的指纹（源端语义：`messages` 排除影子行，见 [`SHADOW_MODEL`]）。
    fn main_fingerprints(main: &Engine) -> DbResult<Vec<(String, TableFingerprint)>> {
        main.with_conn(|conn| {
            let mut out = Vec::new();
            for t in CONTENT_TABLES {
                out.push((t.to_string(), TableFingerprint::read(conn, t, true)?));
            }
            Ok(out)
        })
    }

    /// 单表分页复制：按 `rowid` keyset 推进（不用 OFFSET：那是 O(n²)）。
    ///
    /// 用 `rowid` 而不是主键 `id` 分页：SQLite 的 `TEXT PRIMARY KEY` **允许 NULL**
    /// （真库里出现过 `messages.id IS NULL` 的行），按 id 做 keyset 会静默漏掉它们。
    fn copy_table_from_main(&self, main: &Engine, spec: &TableSpec) -> DbResult<()> {
        const PAGE: i64 = 500;
        let cols = spec.columns.join(", ");
        let placeholders = (1..=spec.columns.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let insert_sql = format!(
            "INSERT INTO \"{}\" ({cols}) VALUES ({placeholders})",
            spec.name
        );
        let filter_clause = match spec.source_filter {
            Some(f) => format!(" AND ({f})"),
            None => String::new(),
        };
        let select_sql = format!(
            "SELECT {cols}, rowid FROM \"{}\" WHERE rowid >= ?1{filter_clause} ORDER BY rowid ASC LIMIT ?2",
            spec.name
        );

        // SQLite 的 rowid 覆盖整个有符号 64 位区间。用闭下界保留最小值，也保留索引 seek。
        let mut first_rowid = i64::MIN;
        loop {
            // 读一页（只持有主库锁）
            let page: Vec<(i64, Vec<SqlValue>)> = main.with_conn(|conn| {
                let mut stmt = conn.prepare(&select_sql).map_err(DbError::from)?;
                let ncols = spec.columns.len();
                let rows = stmt
                    .query_map(params![first_rowid, PAGE], |r| {
                        let mut vals: Vec<SqlValue> = Vec::with_capacity(ncols);
                        for i in 0..ncols {
                            vals.push(r.get::<_, SqlValue>(i)?);
                        }
                        let rowid: i64 = r.get(ncols)?;
                        Ok((rowid, vals))
                    })
                    .map_err(DbError::from)?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row.map_err(DbError::from)?);
                }
                Ok(out)
            })?;
            if page.is_empty() {
                return Ok(());
            }
            let last = page[page.len() - 1].0;
            // 写一页（只持有内容库锁；事务由 import_begin 管）
            self.with_conn(|conn| {
                let mut stmt = conn.prepare_cached(&insert_sql).map_err(DbError::from)?;
                for (_, vals) in &page {
                    stmt.execute(params_from_iter(vals.iter()))
                        .map_err(DbError::from)?;
                }
                Ok(())
            })?;
            // 进度：每页写完才前进（单调不减；`content.migrate_progress` 无锁读取）
            self.progress
                .copied
                .fetch_add(page.len() as i64, Ordering::AcqRel);
            let Some(next) = last.checked_add(1) else { return Ok(()) };
            first_rowid = next;
        }
    }
}

/// 内容写入的**路由目标**（镜像 `search::FtsTarget`）。
///
/// - [`ContentTarget::Main`] = 单文件形态（默认 / 回滚）：内容表仍在主库；
/// - [`ContentTarget::Content`] = 拆分形态：内容表在内容库。
///
/// 「写到哪」由引擎的打开方式决定一次，而不是散在每条命令里各判断一次
/// （分散判断必然会漏掉某条，那就会写出两份真相）。
pub enum ContentTarget<'a> {
    Main(&'a Engine),
    Content(&'a ContentEngine),
}

impl<'a> ContentTarget<'a> {
    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        match self {
            ContentTarget::Main(e) => e.with_conn(f),
            ContentTarget::Content(c) => c.with_conn(f),
        }
    }

    pub fn write_tx<T>(
        &self,
        f: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<T>,
    ) -> DbResult<T> {
        match self {
            ContentTarget::Main(e) => e.write_tx(f),
            ContentTarget::Content(c) => c.write_tx(f),
        }
    }

    /// 诊断标签：`"main"` / `"content"`（回给调用方，便于确认这次写到了哪个文件）。
    pub fn label(&self) -> &'static str {
        match self {
            ContentTarget::Main(_) => "main",
            ContentTarget::Content(_) => "content",
        }
    }

    pub fn is_content(&self) -> bool {
        matches!(self, ContentTarget::Content(_))
    }

    pub fn as_content(&self) -> Option<&'a ContentEngine> {
        match self {
            ContentTarget::Content(c) => Some(*c),
            ContentTarget::Main(_) => None,
        }
    }

    pub fn as_main(&self) -> Option<&'a Engine> {
        match self {
            ContentTarget::Main(e) => Some(*e),
            ContentTarget::Content(_) => None,
        }
    }

    // ===== 显式导入事务（`import.begin/table/end/rollback` 的路由）=====
    //
    // 迁移旧库时，messages/tool_calls/attachments 必须写进**内容库**，其余表写主库。
    // 两个库各有一个跨调用的事务；`import.begin` 会同时开启，`import.end` 先提交
    // 内容库再提交主库（顺序理由见 `migrate::import_end` 的注释）。

    pub fn import_begin(&self) -> DbResult<()> {
        match self {
            ContentTarget::Main(e) => e.import_begin(),
            ContentTarget::Content(c) => c.import_begin(),
        }
    }

    pub fn import_commit(&self) -> DbResult<usize> {
        match self {
            ContentTarget::Main(e) => e.import_commit(),
            ContentTarget::Content(c) => c.import_commit(),
        }
    }

    pub fn import_rollback(&self) -> DbResult<()> {
        match self {
            ContentTarget::Main(e) => e.import_rollback(),
            ContentTarget::Content(c) => c.import_rollback(),
        }
    }

    pub fn import_write<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        match self {
            ContentTarget::Main(e) => e.import_write(f),
            ContentTarget::Content(c) => c.import_write(f),
        }
    }

    pub fn import_in_progress(&self) -> bool {
        match self {
            ContentTarget::Main(e) => e.import_in_progress(),
            ContentTarget::Content(c) => c.import_in_progress(),
        }
    }
}

/// `content.health`：当前内容拆分落在哪个库、那个库的规模与迁移状态。
///
/// 单文件形态**不报错**（它是默认形态），而是如实回答 `mode: "main"`。
pub fn health_command(engine: &Engine, _p: &Value) -> DbResult<Value> {
    match engine.content_engine() {
        Some(content) => {
            let h = content.health()?;
            let mut v = serde_json::to_value(h).map_err(|e| DbError::other(e.to_string()))?;
            if let Value::Object(ref mut map) = v {
                map.insert("mode".to_string(), json!("content"));
            }
            Ok(v)
        }
        None => {
            let h = engine.health()?;
            // 单文件形态：内容表在主库里（就是"冻结的主库副本"本身）
            let counts = engine.table_counts(&[                "messages".to_string(),
                "tool_calls".to_string(),
                "attachments".to_string(),
            ])?;
            let get = |t: &str| {
                counts
                    .iter()
                    .find(|(name, _)| name == t)
                    .map(|(_, n)| *n)
                    .unwrap_or(0)
            };
            let mut v = json!({
                "mode": "main",
                "engine": "main",
                "ready": true,
                "path": h.path,
                "size_bytes": h.size_bytes,
                "messages": get("messages"),
                "tool_calls": get("tool_calls"),
                "attachments": get("attachments"),
                "migrated_at": Value::Null,
                "note": "当前是单文件形态（未启用内容拆分）：messages/tool_calls/attachments 在主库；\
                         设置 CODEM_CONTENT_ENGINE=content 或给 CLI 传 --content-db 才启用拆分",
            });
            /*
             * ⚠️ 关键区分：`mode:main` 有两种来源 ——
             * ① **未启用**拆分（正常，主库是唯一真相）；
             * ② **启用了但内容库打不开**（已回落，主库只是**迁移那一刻的冻结副本**）。
             *
             * 第二种绝不能伪装成第一种：迁移之后写入内容库的消息不在主库里，
             * "读到的是旧历史"与"用户以为数据丢了"是同一件事的两面。所以这里
             * 显式带上 `unavailable` 与原因，让界面/诊断能区分"没开"与"开坏了"。
             */
            if let Some(err) = engine.content_open_error() {
                if let Value::Object(ref mut map) = v {
                    map.insert("unavailable".to_string(), Value::Bool(true));
                    map.insert(
                        "content_open_error".to_string(),
                        Value::String(err.to_string()),
                    );
                    map.insert(
                        "degraded".to_string(),
                        Value::Bool(true),
                    );
                }
            }
            Ok(v)
        }
    }
}

/// `content.migrate`：把主库内容表一次性复制进内容库（幂等、可对账、失败不动主库）。
/// `content.migrate_progress`：迁移进度（只读、无锁）。
///
/// 启动屏在 `content.migrate` 进行中轮询它，显示「正在整理历史数据 N / M」。
/// 单文件形态如实回 `mode=main`（没有迁移这回事），不编造进度。
pub fn migrate_progress_command(engine: &Engine, _p: &Value) -> DbResult<Value> {
    if let Some(content) = engine.content_engine() {
        return Ok(content.migrate_progress());
    }
    Ok(json!({
        "mode": "main",
        "phase": "idle",
        "copied": 0,
        "total": 0,
        "started_at": Value::Null,
        "error": engine.content_open_error(),
    }))
}

pub fn migrate_command(engine: &Engine, _p: &Value) -> DbResult<Value> {
    if let Some(content) = engine.content_engine() {
        return content.migrate_from_main(engine);
    }
    /*
     * 内容库"本应打开但没打开"时不许回答"无需迁移"：
     * 那会让调用方以为一切正常，而实际上正文可能已经迁走过、只是这次读不到。
     */
    if let Some(err) = engine.content_open_error() {
        return Err(DbError::new(
            ErrorCode::Unavailable,
            format!(
                "内容库本次打开失败（已回落主库），不能迁移到未打开的内容库：{err}。\
                 请先修复内容库文件（或删掉它让引擎重建）再重试"
            ),
        ));
    }
    Ok(json!({
        "mode": "main",
        "migrated": false,
        "skipped": true,
        "reason": "当前是单文件形态（CODEM_CONTENT_ENGINE 未设为 content）：\
                   内容表本来就在主库，无需迁移",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_open_creates_content_tables() {
        let c = ContentEngine::open_in_memory().unwrap();
        let h = c.health().unwrap();
        assert_eq!(h.engine, "content");
        assert_eq!(h.messages, 0);
        assert_eq!(h.tool_calls, 0);
        assert_eq!(h.attachments, 0);
        assert!(h.migrated_at.is_none(), "新库不许带迁移标记");
        assert_eq!(h.schema_version, CONTENT_SCHEMA_VERSION);
        // 内部外键必须存在（tool_calls -> messages）
        assert_eq!(
            c.with_conn(|conn| {
                let n: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM pragma_foreign_key_list('tool_calls')",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(DbError::from)?;
                Ok(n)
            })
            .unwrap(),
            1
        );
    }

    #[test]
    fn state_roundtrip_and_delete() {
        let c = ContentEngine::open_in_memory().unwrap();
        assert_eq!(c.state_get("k").unwrap(), None, "缺省必须是 None，而不是空串");
        c.state_set("k", "v1").unwrap();
        assert_eq!(c.state_get("k").unwrap().as_deref(), Some("v1"));
        c.state_set("k", "v2").unwrap();
        assert_eq!(c.state_get("k").unwrap().as_deref(), Some("v2"));
        c.state_delete("k").unwrap();
        assert_eq!(c.state_get("k").unwrap(), None);
    }
}
