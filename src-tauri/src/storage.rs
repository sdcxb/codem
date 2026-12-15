//! 存储引擎的 Tauri 命令层（第 92 波 P3 前置）
//!
//! ## 定位
//!
//! 这一层**只做三件事**：解析参数 → 调 `codem_db::dispatch` → 序列化结果。
//! 没有业务逻辑，也没有 SQL —— 渲染进程能表达的一切都必须是 `codem-db` crate 里的
//! 类型化仓储命令（`docs/ARCH-SQLITE-TO-RUST.md` §2.1）。
//!
//! ## 为什么错误要"包一层"而不是直接 `Result<T, String>`
//!
//! 渲染侧要按 `code` 决定"重试 / 降级 / 上报"。把错误序列化成
//! `{code, message, retryable}` 交给前端，前端才能复用统一的失败通道；
//! 如果只给一个字符串，渲染侧只能靠正则猜，等于把"错误是值"又退回"错误是文本"。
//!
//! ## 阻塞与并发
//!
//! ⚠️ **Tauri 2 下，没有 `async` 的 `#[tauri::command]` 在主线程（UI 线程）执行**；
//! Windows 上 WebView2 的 IPC 回调本身就在 UI 线程，命令执行期间窗口不能重绘、也不响应输入。
//! （旧注释写的是「默认在独立线程池」—— 那是 Tauri 1 的行为，2.x 不成立。）
//!
//! 真机后果（2026-12-14，5M 冷库升级路径）：`content.migrate` 在一次 `storage_invoke` 里
//! 同步跑 7 分钟，`Responding=False` 持续 416s，启动屏停在 15%，用户以为卡死。
//! 所以本文件里**每个会触达引擎的命令**都离开 UI 线程（判据 `storage-ipc-off-main-thread.test.ts`）。
//!
//! ⚠️ 只标 `#[tauri::command(async)]` **还不够**（第一步就是这么改的）：已查实
//! tauri-macros 2.6.3 `src/command/wrapper.rs:389` 与 tauri 2.11.5 `src/ipc/mod.rs:375`，
//! `(async)` 修饰的**同步** fn 是在 `async move {}` 里直接调用、由 `tauri::async_runtime::spawn`
//! 跑在 **tokio worker 线程**上，不是阻塞线程池。于是迁移那 7 分钟占住一个 worker，
//! 被引擎锁挡住的其它存储命令也各占一个 worker 等锁；worker 数≈CPU 核数，排队一多，
//! 窗口操作、`ofm_start`、文件读写这些 async 命令就拿不到 worker。
//! 所以现在的形态是：命令是 `async fn`，只负责 `tauri::async_runtime::spawn_blocking` + 等结果；
//! 函数体抽成同步的 `*_blocking(&StorageState, …)`，等锁与长命令占的是**阻塞线程池**（IPCM-4）。
//! `State<'_>` 是借用、进不了 `'static` 闭包，所以命令取 `tauri::AppHandle`、闭包里再
//! `app.state::<StorageState>()`。`storage_migrate_progress`（无锁读原子量）与
//! `storage_capabilities`（常量）不触达引擎，保持同步。
//!
//! 同步的 `Mutex<Option<Engine>>` 照旧安全：所有写都经 `Engine::write_tx` 的同一把锁串行化，
//! 这正是"单写者"的落点。`Engine::open` 很轻（PRAGMA + schema 幂等检查），
//! 首次调用时惰性打开，之后复用连接。
//!
//! ## 库文件位置
//!
//! `<app_data_dir>/codem-db-rust.bin`。
//! 与 WASM 侧用的 `codem-db.bin` **刻意分开**：迁移期两个引擎可以并存对照，
//! 互不锁文件；数据搬迁由 P4 的迁移/对账工具负责，而不是"两个引擎抢同一个文件"。
//!
//! ## ⚠️ 给后来者：新增仓储命令后**必须重建 Tauri 二进制**
//!
//! 这个坑实测踩过**两次**（新增 `config_warmup`、`events.list` 之后）：
//! - 在 `codem-db` crate 里加了命令、`cargo test` 全绿、TS 契约测试（假 transport）也全绿；
//! - 但**没有重建应用二进制**，于是真机上每条新命令都报"未实现的仓储命令"。
//!
//! 原因：`cargo test` 测的是 crate 自己的 `dispatch`，TS 契约测试用的是假 transport，
//! **两者都看不见"应用里注册的 dispatch 表"**。只有真机会暴露。
//! 所以：`cargo build`（from `src-tauri`）之后再上真机。
//! `src/test/storage-command-parity.test.ts` 守着"源码层面"的一致性（声明/分支/注册），
//! 但"二进制是否是最新的"只能靠这条流程纪律。

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use codem_db::{capabilities, dispatch, DbError, Engine};
use serde_json::{json, Value};
use tauri::{Manager, State};

/// 存储命令的统一返回体：**成功与失败都自描述**，渲染侧不需要猜字段。
#[derive(serde::Serialize)]
pub struct StorageReply {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<StorageErrorPayload>,
    /// 引擎种类（迁移期渲染侧据此决定"读哪边"）
    pub engine: &'static str,
}

#[derive(serde::Serialize)]
pub struct StorageErrorPayload {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
    /// 给渲染侧的可读处置建议（日志与界面直接用）
    pub hint: &'static str,
}

impl From<DbError> for StorageErrorPayload {
    fn from(e: DbError) -> Self {
        Self {
            code: e.code.as_str(),
            message: e.message,
            retryable: e.retryable,
            hint: e.code.hint(),
        }
    }
}

/// 全文索引落点的默认值（第 230 轮）。
///
/// ## 为什么默认是 `true`（拆分）
///
/// 拆分的正确性依赖一次历史回填：侧车初始是空的，`search.backfill` 会把主库消息
/// 逐会话重建进去。渲染侧启动已接 `repairSearchStoreOnce()`；回填期间搜索返回
/// “索引重建中”，不会伪装成“没有结果”。主库 `session_fts` 保留，`CODEM_FTS_ENGINE=main`
/// 可随时回滚。
///
/// - **默认 = 拆分**：升级后搜索走侧车；渲染侧必须先跑 `search.backfill`（App 启动已接）；
/// - `CODEM_FTS_ENGINE=main` = 显式回滚到主库单文件；
/// - `CODEM_FTS_ENGINE=search` = 显式启用拆分（与默认相同）。
///
/// 主库 `session_fts` 一直保留，所以切换/回滚都不需要迁移数据。
pub const DEFAULT_SPLIT: bool = true;

/// 环境变量：`CODEM_FTS_ENGINE=main|search`（也接受 single/split/0/1/false/true）。
pub const FTS_ENGINE_ENV: &str = "CODEM_FTS_ENGINE";

/// 本次进程是否启用拆分形态（全文索引独立文件）。
///
/// 未知取值按默认处理并打一行 stderr —— 拼错环境变量名/值不允许变成"静默切了一半"。
pub fn fts_engine_split_enabled() -> bool {
    match std::env::var(FTS_ENGINE_ENV) {
        Ok(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "" => DEFAULT_SPLIT,
            "main" | "single" | "0" | "false" => false,
            "search" | "split" | "1" | "true" => true,
            other => {
                eprintln!(
                    "[codem-db] 未知的 {FTS_ENGINE_ENV}={other}（可用：main/search），按默认（{}）处理",
                    if DEFAULT_SPLIT { "search" } else { "main" }
                );
                DEFAULT_SPLIT
            }
        },
        Err(_) => DEFAULT_SPLIT,
    }
}

/// 内容面拆分的**默认值**（当前 `true`：默认拆分）。
///
/// 真源在 crate 里（`codem_db::content::DEFAULT_CONTENT_SPLIT`），这里只做重导出。
/// 只有 `content_state.migrated_at` 存在时读路径才切内容库；首次启动由
/// `ensureContentMigratedOnce()` 复制主库历史并校验，失败/未迁移仍读主库。
pub const DEFAULT_CONTENT_SPLIT: bool = codem_db::content::DEFAULT_CONTENT_SPLIT;

/// 环境变量：`CODEM_CONTENT_ENGINE=main|content`。
pub const CONTENT_ENGINE_ENV: &str = codem_db::content::CONTENT_ENGINE_ENV;

/// 本次进程是否启用内容拆分（messages/tool_calls/attachments 独立文件）。
///
/// 未知取值按默认处理并打一行 stderr —— 拼错值不许变成"静默切了一半"。
pub fn content_engine_split_enabled() -> bool {
    match std::env::var(CONTENT_ENGINE_ENV) {
        Ok(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "" => DEFAULT_CONTENT_SPLIT,
            "main" | "single" | "0" | "false" => false,
            "content" | "split" | "1" | "true" => true,
            other => {
                eprintln!(
                    "[codem-db] 未知的 {CONTENT_ENGINE_ENV}={other}（可用：main/content），按默认（{}）处理",
                    if DEFAULT_CONTENT_SPLIT { "content" } else { "main" }
                );
                DEFAULT_CONTENT_SPLIT
            }
        },
        Err(_) => DEFAULT_CONTENT_SPLIT,
    }
}

pub struct StorageState {
    /// 库文件路径（惰性打开时使用；诊断与迁移工具也要读它）
    path: PathBuf,
    engine: Mutex<Option<Engine>>,
    /// 项目级文档索引库（**独立文件** `<dataRoot>/documents/index.db`）。
    ///
    /// 为什么不并进主库：见 `codem-db/src/docs.rs` 模块头（1GB 文档的索引是缓存、
    /// 可重建；主库是用户数据、不可重建）。两边各有自己的连接与单写者锁。
    docs: Mutex<Option<codem_db::docs::DocsEngine>>,
    /// 本次进程里若发生过"损坏库自动重建"，这里是那份坏文件的备份路径
    ///
    /// 渲染侧必须知道这件事（写"索引需要重建"标记 + 提示用户）：
    /// 悄悄恢复等于用户永远不知道自己丢过一次索引。
    recovered_from: Mutex<Option<String>>,
    /// 搜索侧车（`<dataRoot>/search/index.db`）若被单独重建，这里是它的备份路径。
    ///
    /// 与 `recovered_from` **分开记录**：主库恢复与"只是搜索缓存重建"是两件事，
    /// 前者要提示用户重建索引，后者只需要在诊断里可见。合并会谎报严重程度。
    search_recovered_from: Mutex<Option<String>>,
    /// 侧车打开失败时的原因（此时已回落到主库单文件形态；**必须能说出来**）
    search_open_error: Mutex<Option<String>>,
    /// 内容库（`<dataRoot>/content/index.db`）若被单独重建，这里是它的备份路径。
    ///
    /// 与主库恢复分开记录：内容库是"正文换了个文件"，重建它意味着**内容行丢了**
    /// （不可从日志重建整个内容库），所以必须比搜索侧车报得更醒目。
    content_recovered_from: Mutex<Option<String>>,
    /// 内容库打开失败时的原因（此时已回落主库单文件形态）
    content_open_error: Mutex<Option<String>>,
    /// 打开时自动迁移失败的说明（主库仍完整；内容表命令继续读写主库）
    content_migrate_error: Mutex<Option<String>>,
    /// 内容库的共享句柄（只用于**无锁**读迁移进度；见 `storage_migrate_progress`）。
    ///
    /// 不能经 `engine()` 取：`content.migrate` 全程持有 `engine` 那把锁。
    content_progress: Mutex<Option<std::sync::Arc<codem_db::content::ContentEngine>>>,
    /**
     * 库路径**是不是标准位置**（`%APPDATA%\com.codem.app`），以及若不是则为什么。
     *
     * 第 55 轮新增：非标准位置原来是"静默"的 —— 数据目录解析失败时应用会
     * 在**工作目录**里建一个新库，用户看到的却是"另一个库"（真机事故：用户数据
     * 落进仓库工作目录，差点被提交）。现在这两个字段由 `storage_health` 暴露，
     * 界面/诊断能直接看到"这次的库不在标准位置，原因是 X"。
     */
    db_path_standard: bool,
    db_path_reason: Option<String>,
}

impl StorageState {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            engine: Mutex::new(None),
            docs: Mutex::new(None),
            recovered_from: Mutex::new(None),
            search_recovered_from: Mutex::new(None),
            search_open_error: Mutex::new(None),
            content_recovered_from: Mutex::new(None),
            content_open_error: Mutex::new(None),
            content_migrate_error: Mutex::new(None),
            content_progress: Mutex::new(None),
            db_path_standard: true,
            db_path_reason: None,
        }
    }

    /// 数据根（文档索引/侧车/页图的落点）。
    ///
    /// 与库路径同源：`CODEM_DATA_HOME` 优先（它定义**整个**数据根），
    /// 否则取库文件的父目录（标准位置下即 `%APPDATA%\com.codem.app`）。
    /// 刻意**不**复制一份 `resolveDataRoot` 逻辑（那是渲染侧的 TS 实现）。
    pub fn data_root(&self) -> PathBuf {
        if let Some(root) = isolated_data_home() {
            return root;
        }
        self.path
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("."))
    }

    /// 惰性打开文档索引库（幂等）。
    ///
    /// 引擎不可用时**不**降级成"空索引"：错误原样上抛，UI 显示可行动状态
    /// （见 ADR-0008 §13「不伪装」）。
    pub fn docs_engine(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, Option<codem_db::docs::DocsEngine>>, DbError> {
        let mut guard = self
            .docs
            .lock()
            .map_err(|_| DbError::new(codem_db::ErrorCode::Unavailable, "文档索引状态锁已中毒"))?;
        if guard.is_none() {
            let path = self.data_root().join("documents").join("index.db");
            *guard = Some(codem_db::docs::DocsEngine::open(path)?);
        }
        Ok(guard)
    }

    /// 搜索侧车库的路径：`<dataRoot>/search/index.db`（与文档库同一层布局）。
    pub fn search_path(&self) -> PathBuf {
        self.data_root().join("search").join("index.db")
    }

    /// 内容库的路径：`<dataRoot>/content/index.db`（与搜索侧车/文档库同一层布局）。
    pub fn content_path(&self) -> PathBuf {
        self.data_root().join("content").join("index.db")
    }

    /// 惰性打开引擎（幂等；已打开则直接复用）
    ///
    /// 第 19 轮：改用 `Engine::open_with_recovery` —— 库文件损坏时**先备份坏文件再重建**，
    /// 而不是让"本进程没有存储"。备份路径记在 state 里，由 `storage_health` 报给渲染侧。
    ///
    /// ## 全文索引落点（`CODEM_FTS_ENGINE`，第 230 轮）
    ///
    /// - 默认：**拆分形态**，全文索引写 `<dataRoot>/search/index.db`；
    /// - `CODEM_FTS_ENGINE=main`：回滚到单文件形态（主库 `session_fts` 一直冻结保留，
    ///   改回开关即可继续用，不需要迁移数据）。
    ///
    /// ⚠️ 拆分依赖**一次历史回填**（`search.backfill`，由渲染侧启动的
    /// `repairSearchStoreOnce()` 驱动）：侧车初始为空，回填完成前 `search.health`
    /// 会如实报 `fts_rows`/`backfill_done_at`，界面据此提示"索引重建中"，
    /// 而不是把"还没回填"伪装成"没有历史"。
    ///
    /// 侧车打开失败时**回落**到主库单文件形态（而不是让整个存储不可用）：
    /// 搜索是能力、不是数据；但失败原因会记进 `search_open_error` 并由 health 报出。
    fn engine(&self) -> Result<std::sync::MutexGuard<'_, Option<Engine>>, DbError> {
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| DbError::new(codem_db::ErrorCode::Unavailable, "存储状态锁已中毒"))?;
        if guard.is_none() {
            let fts_split = fts_engine_split_enabled();
            let content_split = content_engine_split_enabled();
            let search_path = self.search_path();
            let content_path = self.content_path();

            /*
             * 四条打开路径（内容库 / 搜索库各自可开可关）。
             *
             * 顺序永远是 **主库 → 内容库 → 搜索库**；任一侧车失败都只回落它自己：
             * 内容库失败 ⇒ 内容表继续在主库（`content_open_error` 记录原因）；
             * 搜索库失败 ⇒ FTS 继续在主库（`search_open_error` 记录原因）。
             * 只有主库失败才是真正的"存储不可用"。
             */
            let open_plain = |state: &Self| -> Result<Engine, DbError> {
                Engine::open_with_recovery(&state.path).map(|(engine, recovered)| {
                    state.record_recovery(recovered, None);
                    engine
                })
            };

            let opened: Result<Engine, DbError> = if content_split {
                // 先试"内容库 + 搜索库"（FTS 拆分时）
                let combined: Result<(Engine, codem_db::engine::Recovery), DbError> = if fts_split {
                    Engine::open_with_content_and_search_recovery(
                        &self.path,
                        &content_path,
                        &search_path,
                    )
                } else {
                    Engine::open_with_content_recovery(&self.path, &content_path)
                };
                match combined {
                    Ok((engine, recovery)) => {
                        self.record_recovery(recovery.main, recovery.search);
                        self.record_content_recovery(recovery.content, recovery.content_open_error);
                        Ok(engine)
                    }
                    Err(e) => {
                        /*
                         * 组合打开失败。要区分是哪一侧失败：
                         * - `content_split && fts_split` 的组合错误文案带"搜索索引库"前缀；
                         * - 无论哪侧，都退到"只剩内容库"再试一次（搜索是缓存、内容不是）。
                         */
                        eprintln!(
                            "[codem-db] 拆分打开失败（将逐级回落）：{}",
                            e.message
                        );
                        if fts_split {
                            if let Ok(mut slot) = self.search_open_error.lock() {
                                *slot = Some(e.message.clone());
                            }
                        }
                        match Engine::open_with_content_recovery(&self.path, &content_path) {
                            Ok((engine, recovery)) => {
                                self.record_recovery(recovery.main, None);
                                self.record_content_recovery(
                                    recovery.content,
                                    recovery.content_open_error,
                                );
                                Ok(engine)
                            }
                            Err(e2) => {
                                // 内容库这一路也走不通 ⇒ 按引擎给出的原因回落主库单文件形态
                                if let Ok(mut slot) = self.content_open_error.lock() {
                                    *slot = Some(e2.message.clone());
                                }
                                eprintln!(
                                    "[codem-db] 内容库打开失败，已回落主库单文件形态：{}",
                                    e2.message
                                );
                                open_plain(self)
                            }
                        }
                    }
                }
            } else if fts_split {
                match Engine::open_with_search_recovery(&self.path, &search_path) {
                    Ok((engine, recovery)) => {
                        self.record_recovery(recovery.main, recovery.search);
                        Ok(engine)
                    }
                    Err(e) => {
                        /*
                         * 侧车不可用（权限/磁盘/路径问题）⇒ 回落单文件形态。
                         *
                         * 不回落的代价是"整个存储打不开"，而侧车只是缓存 ——
                         * 那等于让一个可重建的索引把用户数据一起锁上。
                         * 但**不许沉默**：原因写进 state，health 会报出来。
                         */
                        eprintln!(
                            "[codem-db] 搜索侧车打开失败，已回落主库单文件形态：{}",
                            e.message
                        );
                        if let Ok(mut slot) = self.search_open_error.lock() {
                            *slot = Some(e.message.clone());
                        }
                        open_plain(self)
                    }
                }
            } else {
                open_plain(self)
            };
            let engine = opened?;
            /*
             * 显式要求自动迁移时才迁移（默认**不**迁移：迁移有明确的对账语义，
             * 由 App 调 `content.migrate` 或设 `CODEM_CONTENT_AUTO_MIGRATE=1`）。
             * 迁移失败**不影响打开**（主库仍完整），原因由 health 报出。
             */
            let auto_migrate = std::env::var_os("CODEM_CONTENT_AUTO_MIGRATE")
                .map(|v| {
                    let s = v.to_string_lossy().trim().to_ascii_lowercase();
                    s == "1" || s == "true" || s == "content"
                })
                .unwrap_or(false);
            if auto_migrate {
                if let Some(content) = engine.content_engine() {
                    if let Err(e) = content.migrate_from_main(&engine) {
                        eprintln!(
                            "[codem-db] 内容库自动迁移失败（主库未被改动，内容表命令继续读写主库）：{}",
                            e.message
                        );
                        if let Ok(mut slot) = self.content_migrate_error.lock() {
                            *slot = Some(e.message);
                        }
                    }
                }
            }
            if let Ok(mut slot) = self.content_progress.lock() {
                *slot = engine.content_engine_shared();
            }
            *guard = Some(engine);
        }
        Ok(guard)
    }

    /// 记住"哪个库被重建过"（主库与搜索侧车**分开**记）。
    fn record_recovery(&self, main: Option<PathBuf>, search: Option<PathBuf>) {
        if let Some(backup) = main {
            if let Ok(mut slot) = self.recovered_from.lock() {
                *slot = Some(backup.to_string_lossy().to_string());
            }
        }
        if let Some(backup) = search {
            if let Ok(mut slot) = self.search_recovered_from.lock() {
                *slot = Some(backup.to_string_lossy().to_string());
            }
        }
    }

    /// 内容库的恢复/打开失败（与主库、搜索侧车**分开**记）。
    fn record_content_recovery(&self, backup: Option<PathBuf>, open_error: Option<String>) {
        if let Some(backup) = backup {
            if let Ok(mut slot) = self.content_recovered_from.lock() {
                *slot = Some(backup.to_string_lossy().to_string());
            }
        }
        if let Some(err) = open_error {
            if let Ok(mut slot) = self.content_open_error.lock() {
                *slot = Some(err);
            }
        }
    }

    /// 本次进程是否发生过损坏恢复（诊断/健康检查用）
    pub fn recovered_from(&self) -> Option<String> {
        self.recovered_from.lock().ok().and_then(|g| g.clone())
    }

    /// 搜索侧车是否被单独重建过（与主库恢复分开）
    pub fn search_recovered_from(&self) -> Option<String> {
        self.search_recovered_from.lock().ok().and_then(|g| g.clone())
    }

    /// 侧车打开失败的原因（已回落单文件形态时非空）
    pub fn search_open_error(&self) -> Option<String> {
        self.search_open_error.lock().ok().and_then(|g| g.clone())
    }

    /// 内容库是否被单独重建过（正文库，重建意味着内容行丢失）
    pub fn content_recovered_from(&self) -> Option<String> {
        self.content_recovered_from.lock().ok().and_then(|g| g.clone())
    }

    /// 内容库打开失败的原因（已回落单文件形态时非空）
    pub fn content_open_error(&self) -> Option<String> {
        self.content_open_error.lock().ok().and_then(|g| g.clone())
    }

    /// 打开时自动迁移失败的原因（只在显式启用自动迁移时非空）
    pub fn content_migrate_error(&self) -> Option<String> {
        self.content_migrate_error.lock().ok().and_then(|g| g.clone())
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }
}

/// 数据目录的解析结果：路径 + **它是怎么来的**。
///
/// 「怎么来的」必须一起返回，因为"库文件在哪"这件事**不能靠猜**：
/// 第 55 轮真事故就是解析退到当前目录之后，用户数据落进了仓库工作目录，
/// 而没有任何一处能说出"这次用的是非标准位置"。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedDbPath {
    pub path: PathBuf,
    /// `true` = 标准位置（`%APPDATA%\com.codem.app`）
    pub standard: bool,
    /// 非标准时必须能说清原因（写进日志 / 健康检查，别让它静默）
    pub reason: Option<String>,
}

/// 解析库文件路径：**标准位置是** `%APPDATA%\com.codem.app\codem-db-rust.bin`
///
/// 刻意**不依赖 `AppHandle`**：Tauri 的 `.manage(state)` 必须在 `.build()` 之前调用，
/// 而 AppHandle 那时才存在。所以这里自行解析，但**必须与 Tauri 用同一条规则**。
///
/// ## 第 55 轮修正（两件事）
///
/// ### ① 优先用"已知文件夹"，而不是 `APPDATA` 环境变量
///
/// 原实现读 `std::env::var_os("APPDATA")`，而 Tauri 的 `app_data_dir()` 走的是
/// Windows 的 `SHGetKnownFolderPath(FOLDERID_RoamingAppData)`（`dirs` crate 同款）。
/// **两者不等价**：环境变量缺失（自定义环境启动、被清掉、被改）时，
/// 渲染侧（走 Tauri）照样拿到真实的数据目录，而引擎（走环境变量）解析失败——
/// **同一个事实两个来源**，真机后果就是"渲染侧把日志写进真目录、引擎把库建到别处"。
/// 现在引擎也用 `dirs::data_dir()`，两边**按构造一致**。
///
/// ### ② 绝不再退回"当前目录里的裸文件名"
///
/// 原来的兜底是 `PathBuf::from(DB_FILE_NAME)`（相对路径 = 工作目录），理由是
/// "宁可可用也不要存储层直接不可用"。真机后果（2026-09-18 实测）：`APPDATA` 缺失时
/// 应用**静默**在 `C:\mimo-gui\`（仓库工作目录）建了一个**全新的库** ——
/// 用户看到的是另一个库、数据写进任意目录（那次还差点被 `git add -A` 提交进公开仓库）、
/// 两个库就此分叉而没有任何信号。
///
/// 现在的顺序（每一步都能说清"为什么是这里"，非标准一律告警 + 由 `storage_info` 暴露）：
///
/// 0. `CODEM_DATA_HOME`（**隔离数据根**：库 / 日志 / 台账 / 附件 / 溢出全跟着走；见下）；
/// 1. `CODEM_DB_PATH`（显式覆盖，**唯一**受支持的"把库放到别处"的方式）；
/// 2. `dirs::data_dir()`（**与 Tauri 同源**：Windows = Roaming AppData）；
/// 3. `XDG_DATA_HOME` / `HOME`（非 Windows 习惯）；
/// 4. `%USERPROFILE%\.codem`（Windows 上连已知文件夹都取不到时的**私有**目录）；
/// 5. 全都没有 → 工作目录下的 **`.codem-portable/`** 子目录（名字自带说明）＋ 大声告警。
///
/// ⚠️ 第 0 档（`CODEM_DATA_HOME`）**排在 `CODEM_DB_PATH` 前面**：前者定义"整个数据根"，
/// 后者只定义"库文件在哪"；两个都设是**自相矛盾**的配置，这时按范围更大的那个取，
/// 并由 `resolve_db_path_warned()` 大声告警 —— 绝不静默挑一个。
pub fn resolve_db_path() -> ResolvedDbPath {
    resolve_db_path_full(
        isolated_data_home(),
        std::env::var_os("CODEM_DB_PATH"),
        dirs::data_dir(),
        std::env::var_os("XDG_DATA_HOME"),
        std::env::var_os("HOME"),
        std::env::var_os("USERPROFILE"),
    )
}

/**
 * **隔离数据根**的环境变量名（第 230 波 · 测试便利性开关）。
 *
 * 语义（刻意只有一条）：设了它 ⇒ **所有**落在"应用数据根"下的东西都进这个目录。
 * 没设（或设成空串）⇒ 与今天**逐字节相同**，一个分支都不多走。
 */
pub const DATA_HOME_ENV: &str = "CODEM_DATA_HOME";

/**
 * 隔离数据根（**唯一**读取 `CODEM_DATA_HOME` 的地方）。
 *
 * ## 为什么要有这个开关（被守的形态：验记忆面板时"没地方可站"）
 *
 * 记忆面板的取证需要一个**能被随意写坏**的数据根：待批准积压要造 5 条以上、候选合并要造
 * 同主题两条…… 而这些只能用**可丢弃的数据**做。原来唯一的手段是 `CODEM_DB_PATH`，但它只挪
 * **库文件**：库在副本目录，而运行日志 / 崩溃标记 / 数据目录台账 / 功能目录（`.codem/skills`、
 * `workspace/`、附件与溢出）仍然写在 `%APPDATA%\com.codem.app` —— 于是"隔离钻取"实际上
 * **在写用户的真目录**（第 229 波真机实测：`data-home.json` 的代次真的被顶掉了一代，
 * 而那次启动自以为是隔离的；第 230 波复现见 `.preview-shot/_iso-probe-a.json`）。
 * 隔离必须**以目录为单位**，才谈得上"用完清理、且能断言没碰真库"。
 *
 * ## 为什么**不**让 `CODEM_DB_PATH` 顺带重定位整个数据根（二选一的理由）
 *
 * | 方案 | 为什么没选 |
 * | --- | --- |
 * | 让 `CODEM_DB_PATH` 连带重定位数据根 | 它是**已发布**的开关，语义被文档、判据（`data-root-single-source` / `resolve_db_path_rules_are_reproducible`）与"非标准位置告警"钉着："库文件放在哪个**文件**"（便携 / U 盘的用法）。给它加"顺带把日志、台账、技能目录也搬走"的副作用，等于**静默改掉老用户已有的行为**，而且他们没有任何办法回到旧行为 —— 便携模式里"库在 U 盘、日志在本机"是**有意**的（见 `data-root.ts` 文件头：功能目录要不要跟进是产品决策）。 |
 * | **新增 `CODEM_DATA_HOME`（选它）** ✓ | 默认（无环境变量）走进来的路径一个字节都没变；语义是"**整根**放在这里"，与"隔离开一次钻取"这个真实需求同粒度；它可以被静态断言（"只有一处读它"），也可以被行为断言（"真目录逐字节不变"）。 |
 *
 * ⚠️ 它**不是**给普通用户用的功能（不是便携模式）：没有任何界面入口、没有文档指引，
 * 只在环境变量显式存在时生效。便携模式仍然是 `CODEM_DB_PATH`。
 */
pub fn isolated_data_home() -> Option<PathBuf> {
    isolated_data_home_from(std::env::var_os(DATA_HOME_ENV))
}

/**
 * 纯函数形态（每一条都能被单测覆盖）：**空串与未设置同义**。
 *
 * 为什么空串必须算"没设"：`set CODEM_DATA_HOME=` 在 Windows 脚本里会留下一个**存在的空变量**，
 * 而那时把数据根解析成 `""`（相对的当前目录）就是第 55 轮真事故的形态（数据落进工作目录）。
 */
pub(crate) fn isolated_data_home_from(v: Option<std::ffi::OsString>) -> Option<PathBuf> {
    v.filter(|s| !s.is_empty()).map(PathBuf::from)
}

/**
 * 隔离根里**必需**的子目录（第 230 波）—— **以代码为准**列在这里，一处一份。
 *
 * 为什么需要"补齐"：盘上现成的数据根（真目录、或从别处拷来的半份）都有这些目录，
 * 而一个**全新的空目录**什么都没有。应用各条写路径大多会自己 `create_dir_all`，但
 * ① 目录写不进去时表现为"某个功能悄悄失败"，② 取证脚本没法先断言"这个根是齐的"。
 * 所以设了隔离根就**主动补齐**，并把结果写进日志。
 *
 * 这张表的来源（逐个在代码里核过）：
 * - `sessions/`     —— 权威追加日志 `<base>sessions/<sid>.jsonl`（`core/storage/session-jsonl.ts`）
 * - `attachments/`  —— 大附件正文 `<base>attachments/<id>-<name>`（`core/storage/attachment-files.ts`）
 * - `spill/`        —— 超大工具结果溢出 `<base>spill/<sid>/…`（`core/storage/spill.ts`）
 * - `.codem/skills` —— 技能安装目录 `<base>.codem/skills`（`core/skill/installer.ts`）
 *
 * 刻意**不**包括 `workspace/`：那是"全局对话的默认工作目录"，由 `get_default_cwd` 按需创建
 * （它不是数据，先建出来反而会让人以为那里有东西）。
 */
pub const ISOLATED_ROOT_SUBDIRS: &[&str] = &["sessions", "attachments", "spill", ".codem/skills"];

/**
 * 补齐隔离根的必要结构（**只在设了 `CODEM_DATA_HOME` 时被调用**）。
 *
 * 返回这次真的创建出来的路径（已存在的跳过）。失败**不 panic**：返回 `Err` 由调用方
 * **如实告警**（隔离根写不进去 = 这次钻取的取证不作数，必须让人看见）。
 */
pub fn ensure_isolated_root(root: &std::path::Path) -> Result<Vec<PathBuf>, String> {
    let mut made: Vec<PathBuf> = Vec::new();
    let mut ensure = |p: PathBuf| -> Result<(), String> {
        if !p.exists() {
            std::fs::create_dir_all(&p)
                .map_err(|e| format!("创建 {} 失败：{e}", p.to_string_lossy()))?;
            made.push(p);
        }
        Ok(())
    };
    ensure(root.to_path_buf())?;
    for sub in ISOLATED_ROOT_SUBDIRS {
        let mut p = root.to_path_buf();
        // 逐段 join：不依赖平台对 "a/b" 这种混合分隔符的处理
        for part in sub.split('/') {
            p = p.join(part);
        }
        ensure(p)?;
    }
    Ok(made)
}

/**
 * 纯函数形态的完整解析：`data_home` 非空 ⇒ **整个数据根**用它（库就在它下面）；
 * 否则与第 55 轮的规则**逐字节相同**（委托给 `resolve_db_path_from`）。
 *
 * 抽成纯函数是为了让"默认路径不变"这条能**被断言**，而不是靠读代码相信：
 * `resolve_db_path_full(None, a, b, c, d, e) == resolve_db_path_from(a, b, c, d, e)`。
 */
pub(crate) fn resolve_db_path_full(
    data_home: Option<PathBuf>,
    explicit: Option<std::ffi::OsString>,
    known_folder: Option<PathBuf>,
    xdg: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
    userprofile: Option<std::ffi::OsString>,
) -> ResolvedDbPath {
    if let Some(root) = data_home {
        return ResolvedDbPath {
            path: root.join(DB_FILE_NAME),
            standard: false,
            reason: Some(format!("由环境变量 {DATA_HOME_ENV} 指定（隔离数据根）")),
        };
    }
    resolve_db_path_from(explicit, known_folder, xdg, home, userprofile)
}

/// 纯函数形态：把"各种候选来源"作为参数传进来，**每一档都可被单测覆盖**。
///
/// 抽出来的理由很直接：真机上的分支（已知文件夹取不到、环境变量全缺）在测试里造不出来，
/// 而"造不出来的分支"恰恰是最容易写错、也最没人复核的那种。
pub(crate) fn resolve_db_path_from(
    explicit: Option<std::ffi::OsString>,
    known_folder: Option<PathBuf>,
    xdg: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
    userprofile: Option<std::ffi::OsString>,
) -> ResolvedDbPath {
    let identifier = "com.codem.app";
    let non_empty = |v: Option<std::ffi::OsString>| -> Option<PathBuf> {
        v.filter(|s| !s.is_empty()).map(PathBuf::from)
    };

    // ① 显式覆盖
    if let Some(p) = non_empty(explicit) {
        return ResolvedDbPath {
            path: p,
            standard: false,
            reason: Some("由环境变量 CODEM_DB_PATH 指定".to_string()),
        };
    }

    // ② 与 Tauri 同源的已知文件夹（这是"标准位置"）
    if let Some(base) = known_folder {
        return ResolvedDbPath {
            path: base.join(identifier).join(DB_FILE_NAME),
            standard: true,
            reason: None,
        };
    }

    // ③ XDG / HOME（非 Windows 习惯）
    if let Some(xdg) = non_empty(xdg) {
        return ResolvedDbPath {
            path: xdg.join(identifier).join(DB_FILE_NAME),
            standard: false,
            reason: Some("取不到系统数据目录，退回 XDG_DATA_HOME".to_string()),
        };
    }
    if let Some(home) = non_empty(home) {
        return ResolvedDbPath {
            path: home.join(".local/share").join(identifier).join(DB_FILE_NAME),
            standard: false,
            reason: Some("取不到系统数据目录，退回 $HOME/.local/share".to_string()),
        };
    }

    // ④ Windows 上连已知文件夹都取不到时的私有目录（**仍不在工作目录里**）
    if let Some(profile) = non_empty(userprofile) {
        return ResolvedDbPath {
            path: profile.join(".codem").join(DB_FILE_NAME),
            standard: false,
            reason: Some("取不到系统数据目录，退回 %USERPROFILE%\\.codem（用户私有目录）".to_string()),
        };
    }

    // ⑤ 最后兜底：**带名字的子目录**（不是裸相对文件名），并在下面统一告警
    ResolvedDbPath {
        path: PathBuf::from(".codem-portable").join(DB_FILE_NAME),
        standard: false,
        reason: Some(
            "系统数据目录与 APPDATA / XDG_DATA_HOME / HOME / USERPROFILE 全部不可用：\
             退回工作目录下的 .codem-portable/"
                .to_string(),
        ),
    }
}

/// 解析并**把非标准位置说出来**（供 `init_state` 与诊断使用）
pub fn resolve_db_path_warned() -> ResolvedDbPath {
    // 两个"把数据放到别处"的开关同时设 = 自相矛盾的配置：按范围更大的那个取，
    // 但**必须说出来**（静默挑一个正是这个仓库反复吃过亏的形态）。
    if isolated_data_home().is_some() && std::env::var_os("CODEM_DB_PATH").is_some() {
        eprintln!(
            "[Storage] ⚠️ {DATA_HOME_ENV} 与 CODEM_DB_PATH 同时存在：以 {DATA_HOME_ENV}（整个数据根）为准，\
             库文件不再取 CODEM_DB_PATH 指定的那个文件。请只设其中一个。"
        );
    }
    let resolved = resolve_db_path();
    if let Some(reason) = &resolved.reason {
        eprintln!(
            "[Storage] ⚠️ 库文件不在标准位置：{} —— 原因：{reason}。\
             若这不是你想要的，请设置 CODEM_DB_PATH 指定库路径（或用标准环境启动，让 APPDATA 可用）。",
            resolved.path.to_string_lossy()
        );
    }
    resolved
}

/// Rust 引擎的库文件名。与 WASM 侧 `codem-db.bin` **刻意分开**：
/// 迁移期两个引擎可并存对照、互不锁文件；数据搬迁由 P4 的迁移/对账工具负责。
pub const DB_FILE_NAME: &str = "codem-db-rust.bin";

/// 初始化存储态（在 `run()` 里构造并 `manage`）。
///
/// 走 `resolve_db_path_warned()`：**非标准位置必须留下一行告警**（第 55 轮）。
///
/// 第 230 波补充：设了 `CODEM_DATA_HOME` 时**先把隔离根的必要结构补齐**
/// （`ensure_isolated_root`）—— 它是这次进程里最早的一处"数据根已定"的时刻，
/// 而各条写路径都假设根是齐的。补齐失败**不挡住启动**（那会让钻取变成"应用起不来"），
/// 但必须留下告警 + 一行运行日志。
pub fn init_state() -> StorageState {
    if let Some(root) = isolated_data_home() {
        match ensure_isolated_root(&root) {
            Ok(made) => {
                eprintln!(
                    "[Storage] 🧪 隔离数据根（{DATA_HOME_ENV}）：{}（本次新建 {} 个目录）",
                    root.to_string_lossy(),
                    made.len()
                );
                crate::runtime_log::append_line(
                    "INFO",
                    &format!(
                        "isolated data home = {} (env {DATA_HOME_ENV}); created {} dir(s): {}",
                        root.to_string_lossy(),
                        made.len(),
                        made.iter()
                            .map(|p| p.to_string_lossy().to_string())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                );
            }
            Err(e) => {
                eprintln!("[Storage] ⚠️ 隔离数据根不可用：{e}（本次取证不作数）");
                crate::runtime_log::append_line("WARN", &format!("isolated data home unusable: {e}"));
            }
        }
    }
    let resolved = resolve_db_path_warned();
    let mut state = StorageState::new(resolved.path);
    state.db_path_standard = resolved.standard;
    state.db_path_reason = resolved.reason;
    state
}

/// ???????**????**?? 233 ?????? B???????????
///
/// ????? storage.rs?`StorageState::engine()` ?????????? ?? ????
/// ??????????????????**????**????????
/// ?????"?????????"??????????????
///
/// ???**??**?????????`EVENT_RETENTION_KEEP` / `EVENT_RETENTION_DAYS`?
/// ???`codem-db` ? `prune_all_keeps_per_session_tail`????????? keep ??
/// ???? `session_meta` ????
pub fn prune_old_events(state: &StorageState, keep: i64, before_ts: i64) -> Result<i64, String> {
    let guard = state.engine().map_err(|e| e.to_string())?;
    let Some(engine) = guard.as_ref() else {
        return Err("???????".to_string());
    };
    match dispatch(engine, "events.prune_all", &json!({ "keep": keep, "before_ts": before_ts })) {
        Ok(v) => Ok(v.get("removed").and_then(|x| x.as_i64()).unwrap_or(0)),
        Err(e) => Err(e.to_string()),
    }
}

/// IPC 计数（第 8 轮）：`storage_invoke` 是**所有仓储命令的唯一入口**，
/// 在这里按命令名计数，就能在真机上量出"空闲时到底有没有在偷偷读库"。
///
/// 为什么必须放在 Rust 侧：渲染侧的 `window.__TAURI__.core` 是 `Object.freeze` 的
/// （`invoke` 不可写、`configurable:false`），前端包不住 IPC 入口 —— 实测装 wrapper 后
/// 计数恒为 0。而 `storage_invoke` 在宿主进程里，绕不过去。
///
/// 边界（写清楚，免得被当成性能剖析器）：只统计**命令次数**，不含耗时；
/// 不统计文档库分流前的那一条判断（`documents.*` 也照样计数，方便看文档索引的调用量）。
fn ipc_counter() -> &'static Mutex<std::collections::HashMap<String, u64>> {
    static COUNTER: OnceLock<Mutex<std::collections::HashMap<String, u64>>> = OnceLock::new();
    COUNTER.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn note_storage_command(command: &str) {
    if let Ok(mut map) = ipc_counter().lock() {
        *map.entry(command.to_string()).or_insert(0) += 1;
    }
}

/// 读/清 IPC 计数（`storage_invoke` 的特例命令，不进 `codem-db` 的 dispatch）。
fn storage_ipc_stats(reset: bool) -> Value {
    let mut map = match ipc_counter().lock() {
        Ok(m) => m,
        Err(_) => return json!({ "items": [], "error": "counter poisoned" }),
    };
    let mut items: Vec<Value> = map
        .iter()
        .map(|(k, v)| json!({ "command": k, "count": v }))
        .collect();
    /* 稳定顺序：按次数降序、再按名字升序 —— 同一份数据两次读出来的形状必须一样 */
    items.sort_by(|a, b| {
        let ca = a.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        let cb = b.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        cb.cmp(&ca).then_with(|| {
            a.get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .cmp(b.get("command").and_then(|v| v.as_str()).unwrap_or(""))
        })
    });
    let total: u64 = map.values().sum();
    if reset {
        map.clear();
    }
    json!({ "total": total, "items": items, "reset": reset })
}

fn reply(result: Result<Value, DbError>) -> StorageReply {
    match result {
        Ok(v) => StorageReply {
            ok: true,
            result: Some(v),
            error: None,
            engine: "rust",
        },
        Err(e) => StorageReply {
            ok: false,
            result: None,
            error: Some(e.into()),
            engine: "rust",
        },
    }
}

/// `spawn_blocking` 的执行线程异常结束（函数体 panic 或运行时关闭）时的统一回复。
///
/// 为什么不 unwrap：命令层 panic 会让这次 IPC 永远拿不到回包，渲染侧只能等超时；
/// 转成自描述的错误体，渲染侧照常走 `code` 决定的失败通道。
fn join_failed(e: impl std::fmt::Display) -> StorageReply {
    reply(Err(DbError::new(
        codem_db::ErrorCode::Unavailable,
        format!("存储命令执行线程异常结束：{e}"),
    )))
}

/// 统一的仓储命令入口。
///
/// **不接受 SQL**：`command` 是仓储命令名（`codem_db::COMMANDS` 白名单），
/// `params` 是结构化 JSON。越界的一律 `UNSUPPORTED`。
///
/// 函数体在阻塞线程池上跑（见文件头「阻塞与并发」）：`content.migrate` 这类长命令
/// 与等引擎锁的命令都不占 tokio worker。
#[tauri::command]
pub async fn storage_invoke(
    app: tauri::AppHandle,
    command: String,
    params: Option<Value>,
) -> StorageReply {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_invoke_blocking(&state, command, params)
    })
    .await
    {
        Ok(r) => r,
        Err(e) => join_failed(e),
    }
}

/// `storage_invoke` 的同步函数体（在阻塞线程池上执行；会等引擎锁）。
fn storage_invoke_blocking(state: &StorageState, command: String, params: Option<Value>) -> StorageReply {
    let params = params.unwrap_or_else(|| json!({}));
    /* 第 8 轮：IPC 计数（真机量「空闲时到底有没有在读库」）*/
    if command == "ipc_stats" {
        return reply(Ok(storage_ipc_stats(false)));
    }
    if command == "ipc_stats_reset" {
        return reply(Ok(storage_ipc_stats(true)));
    }
    note_storage_command(&command);
    /*
     * 文档索引命令**先分流**：它们用的是独立库，不依赖主库是否就绪。
     *
     * 为什么在宿主分流而不是放进 `codem_db::dispatch`：`dispatch` 绑定主库 `Engine`
     * （一份 schema、一套 authorizer）；文档库是另一个文件、另一套 schema。
     * 这样分流还让「主库损坏时文档检索仍可用」成为可能。
     */
    if command.starts_with("documents.") {
        return reply(dispatch_documents(state, &command, &params));
    }
    let guard = match state.engine() {
        Ok(g) => g,
        Err(e) => return reply(Err(e)),
    };
    let Some(engine) = guard.as_ref() else {
        return reply(Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "存储引擎未就绪",
        )));
    };
    reply(dispatch(engine, &command, &params))
}

/// 文档索引命令的执行点（独立库）。
fn dispatch_documents(
    state: &StorageState,
    command: &str,
    params: &Value,
) -> Result<Value, DbError> {
    let guard = state.docs_engine()?;
    let Some(engine) = guard.as_ref() else {
        return Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "文档索引引擎未就绪",
        ));
    };
    codem_db::docs::invoke(engine, command, params)
}

/// 批量写：顺序执行、每步一个独立事务、失败即停并如实回报"已完成几步"。
///
/// 之所以不是"整批一个事务"：渲染侧的批量写调用点跨不同领域（会话 / 消息 / 事件），
/// 把它们绑成一个事务会让"一条消息写失败"回滚掉整个会话的写入 —— 那不是调用方要的语义。
/// 需要真正原子性的批次用 `messages.create_many` 这类**单命令内的多行事务**。
#[tauri::command]
pub async fn storage_batch(
    app: tauri::AppHandle,
    commands: Vec<StorageBatchItem>,
) -> StorageReply {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_batch_blocking(&state, commands)
    })
    .await
    {
        Ok(r) => r,
        Err(e) => join_failed(e),
    }
}

/// `storage_batch` 的同步函数体（在阻塞线程池上执行；会等引擎锁）。
fn storage_batch_blocking(state: &StorageState, commands: Vec<StorageBatchItem>) -> StorageReply {
    let guard = match state.engine() {
        Ok(g) => g,
        Err(e) => return reply(Err(e)),
    };
    let Some(engine) = guard.as_ref() else {
        return reply(Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "存储引擎未就绪",
        )));
    };
    let mut done: Vec<Value> = Vec::new();
    for item in &commands {
        let params = item.params.clone().unwrap_or_else(|| json!({}));
        // 文档索引命令同样分流（批里混用也不出错；见 storage_invoke 的说明）。
        let result = if item.command.starts_with("documents.") {
            dispatch_documents(state, &item.command, &params)
        } else {
            dispatch(engine, &item.command, &params)
        };
        match result {
            Ok(v) => done.push(json!({ "command": item.command, "ok": true, "result": v })),
            Err(e) => {
                /*
                 * 错误信息里**不再内嵌已完成步骤的完整 JSON**（第 44 轮）。
                 *
                 * 原来这里把 `done` 整个序列化进 message，于是"第 3 步失败"这条错误会带上
                 * 前两步的**完整结果** —— 一条 `messages.list` 的结果就能是几 MB，
                 * 而这段文本会原样出现在：
                 * ① 用户看到的告警（"数据保存失败：batch 在第 2 步失败…已完成 1 步：[{…7MB…}]"）；
                 * ② 日志文件；③ 渲染侧的错误对象里。
                 * 实测形态就是"界面上弹出一坨 JSON"。
                 *
                 * 排查真正需要的是"第几步、哪条命令、为什么失败、前面成功了几步"，
                 * 不是一个可复现的结果快照。要结果快照的调用方应当改用**逐条调用**
                 * （那也是它本来就能做到的事）。所以这里只留**命令名清单**：
                 * 足够回答"前面那几步做了什么"，且长度与数据量无关。
                 *
                 * ⚠️ 第 45 轮 Z-7：这段格式化**搬进 `codem_db::batch_failure_message`** 了。
                 * 起因：CLI 那份 batch 有一份**自己的**文案（仍在内嵌完整结果 JSON），
                 * 而两边的注释都写着"与另一侧对齐"却已经分歧 —— 说明"同一件事写两份"
                 * 靠注释是维持不住的。现在两处调用同一个函数，形状不可能再分叉；
                 * 这里只负责把"已完成的命令名"收集起来。
                 */
                let completed: Vec<String> = done
                    .iter()
                    .filter_map(|d| d.get("command").and_then(|c| c.as_str()))
                    .map(|s| s.to_string())
                    .collect();
                return reply(Err(DbError::new(
                    e.code,
                    codem_db::batch_failure_message(
                        done.len() + 1,
                        &item.command,
                        &e.message,
                        &completed,
                    ),
                )));
            }
        }
    }
    reply(Ok(json!({ "count": done.len(), "results": done })))
}

#[derive(serde::Deserialize)]
pub struct StorageBatchItem {
    pub command: String,
    #[serde(default)]
    pub params: Option<Value>,
}

/// 健康与规模（诊断面板 / 迁移对账 / 渲染侧判断"读哪边"）
#[tauri::command]
pub async fn storage_health(app: tauri::AppHandle) -> StorageReply {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_health_blocking(&state)
    })
    .await
    {
        Ok(r) => r,
        Err(e) => join_failed(e),
    }
}

/// `storage_health` 的同步函数体（在阻塞线程池上执行；会等引擎锁、读抢救旁路文件）。
fn storage_health_blocking(state: &StorageState) -> StorageReply {
    let guard = match state.engine() {
        Ok(g) => g,
        Err(e) => return reply(Err(e)),
    };
    let Some(engine) = guard.as_ref() else {
        return reply(Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "存储引擎未就绪",
        )));
    };
    reply(engine.health().and_then(|h| {
        let mut v = serde_json::to_value(h).map_err(|e| DbError::other(e.to_string()))?;
        // 第 55 轮：**库路径的来源**也要附着在 health 上（与下面的"损坏恢复"同理）。
        //
        // 渲染侧每次启动都调 `health`，所以"这次的库不在标准位置"会自动被看到。
        // `db_path_standard` 只有 `init_state()` 走过 `resolve_db_path_warned()`
        // 才会是 `false`；直接 `StorageState::new(路径)`（测试/工具）默认按标准处理。
        if let Value::Object(ref mut map) = v {
            map.insert("db_path".to_string(), Value::String(state.path().to_string_lossy().to_string()));
            map.insert("db_path_standard".to_string(), Value::Bool(state.db_path_standard));
            if let Some(reason) = &state.db_path_reason {
                map.insert("db_path_reason".to_string(), Value::String(reason.clone()));
            }
        }
        /* 把"是否发生过损坏恢复"附在健康检查上（第 19 轮）。
         *
         * 为什么放在这里而不是单开一条命令：渲染侧**每次启动都会调 health**（端口预热的第一步），
         * 而恢复这事只在打开引擎时发生一次 —— 附着在 health 上就自动被看到，
         * 不需要调用方记得"额外问一句"（那种设计一定会有人忘）。 */
        if let Some(backup) = state.recovered_from() {
            if let Value::Object(ref mut map) = v {
                map.insert("recovered".to_string(), Value::Bool(true));
                map.insert("recovered_from".to_string(), Value::String(backup.clone()));
                /*
                 * 第 47 轮补：附上**从损坏库抢救出来的项目 / 会话归属**。
                 *
                 * 为什么必须由引擎这边给：损坏恢复之后新库里 `sessions` 表是空的，
                 * 而渲染侧重建索引时要知道"每个会话属于哪个项目"（否则所有复活的
                 * 会话都落到"全局项目"）。这个映射只存在于那份坏文件的备份里。
                 *
                 * 为什么走 health 而**不新增一条命令**：渲染侧启动时一定会调 health，
                 * 附着上去就不会有人忘；而且新增命令要同步改渲染侧的命令清单与
                 * 双向对齐门禁，为一个只在"库损坏过"时才非空的字段加一条永久契约不划算。
                 *
                 * 读一次就缓存（`health` 会被反复调用，而抢救文件在进程内不会变）。
                 */
                if let Some(salvaged) = recovered_projects_cached(&backup) {
                    map.insert("recovered_projects".to_string(), salvaged);
                }
            }
        }
        /* 搜索侧车的两个事实（第 230 轮）：被重建过 / 打开失败已回落。
         *
         * 与主库恢复**分开报**：侧车是缓存，用户不需要为它重建索引；
         * 但排查"搜索为什么不对"时，"这次用的是哪个库、有没有回落到单文件"是第一个问题。
         * `fts_engine` / `search_path` 由引擎的 health 直接带上。 */
        if let Value::Object(ref mut map) = v {
            if let Some(backup) = state.search_recovered_from() {
                map.insert("search_recovered".to_string(), Value::Bool(true));
                map.insert("search_recovered_from".to_string(), Value::String(backup));
            }
            if let Some(err) = state.search_open_error() {
                map.insert("search_open_error".to_string(), Value::String(err));
            }
        }
        /* 内容库的三个事实（与搜索侧车分开报）：被重建过 / 打开失败已回落 / 自动迁移失败。
         *
         * `content_engine`/`content_path` 由引擎 health 直接带上；这里补的是
         * **state 层**才知道的"打开时发生过什么"，因为内容库是正文库 ——
         * 它的失败/重建比搜索侧车严重，必须让渲染侧看见。 */
        if let Value::Object(ref mut map) = v {
            if let Some(backup) = state.content_recovered_from() {
                map.insert("content_recovered".to_string(), Value::Bool(true));
                map.insert("content_recovered_from".to_string(), Value::String(backup));
            }
            if let Some(err) = state.content_open_error() {
                map.insert("content_open_error".to_string(), Value::String(err));
            }
            if let Some(err) = state.content_migrate_error() {
                map.insert("content_migrate_error".to_string(), Value::String(err));
            }
        }
        Ok(v)
    }))
}

/// 读一次"损坏抢救"旁路文件并缓存。
///
/// 文件由引擎在 `open_with_recovery` 里写成（`<db>.recovered-projects.json`），
/// 形状：`{ "projects": [...], "sessions": [{"id","project_id"}], "settings": [{"key","value","updated_at"}] }`。
///
/// ⭐ 第 57 轮加了 `settings` 一节（审计里「损坏库备份**无等价物**」的闭合动作）：
/// 消息有权威日志、归属有 `projects`/`sessions` 这两节，而**设置原本一个等价物都没有** ——
/// 库损坏建新库之后，用户的偏好就永久没了。**写不写回由渲染侧的策略决定**
/// （`recovery-restore.ts::BLOCKED_RESTORE_KEYS` 逐条写着哪些不许继承），
/// 引擎这边只负责"如实抄出来"。
///
/// 读不到 / 解析不了 → `None`：**这不是错误**（库损坏到读不出这些表时就没有这个文件，
/// 或者它被用户删了）。渲染侧会走原来的路径（落到全局项目 + `withoutProject` 告警），
/// 也就是说这条路径**只可能把归属与设置救回来，不可能让恢复变坏**。
fn recovered_projects_cached(backup: &str) -> Option<Value> {
    use std::sync::OnceLock;
    static CACHE: OnceLock<Option<Value>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let path = format!("{backup}.recovered-projects.json");
            // 备选路径：引擎写的是"**库**路径 + .recovered-projects.json"，
            // 而这里的 backup 是"**备份**路径"，两者不同 —— 两个都试
            let candidates = [path, format!("{}.recovered-projects.json", backup.replace(".corrupt-", ""))];
            for p in candidates {
                let Ok(text) = std::fs::read_to_string(&p) else {
                    continue;
                };
                let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                return Some(parsed);
            }
            None
        })
        .clone()
}

/// 完整性检查（迁移对账 / 损坏后判断是否重建索引）
#[tauri::command]
pub async fn storage_integrity_check(app: tauri::AppHandle) -> StorageReply {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_integrity_check_blocking(&state)
    })
    .await
    {
        Ok(r) => r,
        Err(e) => join_failed(e),
    }
}

/// `storage_integrity_check` 的同步函数体（在阻塞线程池上执行；整库扫描，可能很慢）。
fn storage_integrity_check_blocking(state: &StorageState) -> StorageReply {
    let guard = match state.engine() {
        Ok(g) => g,
        Err(e) => return reply(Err(e)),
    };
    let Some(engine) = guard.as_ref() else {
        return reply(Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "存储引擎未就绪",
        )));
    };
    reply(
        engine
            .integrity_check()
            .and_then(|r| serde_json::to_value(r).map_err(|e| DbError::other(e.to_string()))),
    )
}

/// WAL checkpoint（退出前调用；不是整库导出）
#[tauri::command]
pub async fn storage_checkpoint(app: tauri::AppHandle) -> StorageReply {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_checkpoint_blocking(&state)
    })
    .await
    {
        Ok(r) => r,
        Err(e) => join_failed(e),
    }
}

/// `storage_checkpoint` 的同步函数体（在阻塞线程池上执行；会等引擎锁）。
fn storage_checkpoint_blocking(state: &StorageState) -> StorageReply {
    let guard = match state.engine() {
        Ok(g) => g,
        Err(e) => return reply(Err(e)),
    };
    let Some(engine) = guard.as_ref() else {
        return reply(Err(DbError::new(
            codem_db::ErrorCode::Unavailable,
            "存储引擎未就绪",
        )));
    };
    reply(engine.checkpoint().map(|_| json!({ "ok": true })))
}

/// 命令清单与硬上限（自省；契约测试也用它做覆盖校验）
#[tauri::command]
pub fn storage_capabilities() -> Value {
    capabilities()
}

/// 内容库迁移进度（**不取引擎锁**；P0-2 · B2）。
///
/// 为什么不走 `storage_invoke`：`content.migrate` 在一次 `storage_invoke` 里持有
/// `StorageState.engine` 那把锁 7 分钟（5M 冷库实测）。走同一入口的进度读会排在它后面，
/// 启动屏照样 7 分钟看不到第一条进度。这里只读打开引擎时缓存下来的内容库 `Arc`
/// 上的原子量 —— 与迁移并发、立刻返回。
///
/// 引擎还没打开（或单文件形态）时如实回 `mode=main / phase=idle`，不编造进度。
/// 判据：`src/test/storage-migrate-progress-wire.test.ts`（命令存在、绕开引擎锁、已注册）。
#[tauri::command]
pub fn storage_migrate_progress(state: State<'_, StorageState>) -> Value {
    let shared = state.content_progress.lock().ok().and_then(|g| g.clone());
    match shared {
        Some(content) => content.migrate_progress(),
        None => json!({
            "mode": "main",
            "phase": "idle",
            "copied": 0,
            "total": 0,
            "started_at": Value::Null,
            "error": Value::Null,
        }),
    }
}

/// 库文件路径 + 是否存在（迁移工具与诊断用）
///
/// 第 55 轮加了**路径来源**两个字段：`standard` 与 `reason`。
/// 为什么必须暴露：数据目录解析失败时应用会在别处建库（旧实现是工作目录），
/// 而"库在哪、为什么在那儿"如果只有 stderr 一行日志，界面与诊断面板都看不到 ——
/// 用户看到的只是"我的历史不见了"。有了这两个字段，UI 才有办法把真相说出来。
///
/// 不取引擎锁，但有两次文件系统 `exists()`（库文件与内容库），
/// 盘慢/网络盘时同样会卡住线程 ⇒ 也放阻塞线程池。线程异常结束时**不给 `path`**，
/// 渲染侧 `data-root.ts` 会如实走「storage_info 没有给出 path」的兜底。
#[tauri::command]
pub async fn storage_info(app: tauri::AppHandle) -> Value {
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        storage_info_blocking(&state)
    })
    .await
    {
        Ok(v) => v,
        Err(e) => json!({
            "engine": "rust",
            "error": format!("存储命令执行线程异常结束：{e}"),
        }),
    }
}

/// `storage_info` 的同步函数体（在阻塞线程池上执行；只做路径解析与 `exists()`）。
fn storage_info_blocking(state: &StorageState) -> Value {
    json!({
        "engine": "rust",
        "path": state.path().to_string_lossy(),
        "exists": state.path().exists(),
        "standard": state.db_path_standard,
        "reason": state.db_path_reason,
        // 内容库（拆分形态）的位置与存在性：诊断/迁移工具要能确认"正文在哪"
        "content_path": state.content_path().to_string_lossy(),
        "content_exists": state.content_path().exists(),
        "content_engine": if content_engine_split_enabled() { "content" } else { "main" },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// IPC 计数（第 8 轮）：计数必须**按命令累加、按次数排序、reset 清零**。
    ///
    /// 这条判据守的是"测量本身可信"：如果计数不累加或 reset 不清零，
    /// 真机上量到的"空闲 0 次"就可能是假读数（恒 0 的计数器最容易骗人）。
    #[test]
    fn ipc_stats_counts_and_resets() {
        /* 用独立的计数器实例口径：先清空，再累加，再读 */
        let _ = storage_ipc_stats(true);
        note_storage_command("sessions.list");
        note_storage_command("sessions.list");
        note_storage_command("messages.list");
        let stats = storage_ipc_stats(false);
        assert_eq!(stats.get("total").and_then(|v| v.as_u64()), Some(3));
        let items = stats.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        assert_eq!(items.len(), 2, "两条命令应各自成一项");
        assert_eq!(items[0].get("command").and_then(|v| v.as_str()), Some("sessions.list"));
        assert_eq!(items[0].get("count").and_then(|v| v.as_u64()), Some(2));
        /* reset：读出的是清零前的数，之后归零 */
        let after_reset = storage_ipc_stats(true);
        assert_eq!(after_reset.get("total").and_then(|v| v.as_u64()), Some(3));
        let empty = storage_ipc_stats(false);
        assert_eq!(empty.get("total").and_then(|v| v.as_u64()), Some(0));
    }


    /// 改环境变量的用例**共用同一把锁**（进程级环境变量是两个用例之间唯一的共享可变状态；
    /// 各写各的 `static` 等于没锁 —— 第 230 波把原来函数内的那个锁提到模块级就是为了这个）。
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 临时目录（隔离根的行为判据用）：跑完自己删掉，绝不留在盘上。
    fn temp_root(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("codem-iso-root-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn search_paths_are_sane() {
        // 只验证路径拼接与状态构造，不依赖 Tauri 运行时
        let st = StorageState::new(PathBuf::from("x/codem-db-rust.bin"));
        assert!(st.path().ends_with("codem-db-rust.bin"));
        // 惰性打开：构造后还没打开任何连接
        assert!(st.engine.lock().unwrap().is_none());
    }

    /// ## 第 55 轮：解析规则必须满足两条**能复现**的判据
    ///
    /// 用纯函数 `resolve_db_path_from` 把每一档都造出来（真机上造不出的分支，
    /// 恰恰是最容易写错、最没人复核的那些）。
    ///
    /// ① **与 Tauri 同源**：有"已知文件夹"时就用它（真机事故的反面：
    ///    `APPDATA` 环境变量在不在，都不该改变库的位置）；
    /// ② **绝不退回"当前目录里的裸文件名"**：那是真事故的根因
    ///    （数据落进仓库工作目录，差点被提交）。
    #[test]
    fn resolve_db_path_rules_are_reproducible() {
        use std::ffi::OsString;

        // ① 显式覆盖优先，且不依赖其它任何来源
        let r = resolve_db_path_from(
            Some(OsString::from(r"C:\explicit\db.bin")),
            Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")),
            Some(OsString::from("/xdg")),
            Some(OsString::from("/home/t")),
            Some(OsString::from(r"C:\Users\t")),
        );
        assert_eq!(r.path, PathBuf::from(r"C:\explicit\db.bin"));
        assert!(!r.standard, "显式覆盖不算标准位置");
        assert!(r.reason.is_some(), "非标准位置必须能说清原因");

        // ② 标准位置 = 已知文件夹（**与 Tauri `app_data_dir()` 同源**）
        let r = resolve_db_path_from(None, Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")), None, None, None);
        assert_eq!(
            r.path,
            PathBuf::from(r"C:\Users\t\AppData\Roaming")
                .join("com.codem.app")
                .join(DB_FILE_NAME)
        );
        assert!(r.standard);
        assert!(r.reason.is_none(), "标准位置不该有'原因'");

        // ③ 空的环境变量**不算提供**（`Some("")` 与 `None` 同义）
        let r = resolve_db_path_from(
            Some(OsString::from("")),
            Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")),
            Some(OsString::from("")),
            None,
            None,
        );
        assert!(r.standard, "空 CODEM_DB_PATH 不该被当成覆盖");

        // ④ 已知文件夹取不到 → 逐级退回，但**每一级都不在工作目录里**
        let r = resolve_db_path_from(None, None, Some(OsString::from("/xdg")), None, None);
        assert_eq!(r.path, PathBuf::from("/xdg").join("com.codem.app").join(DB_FILE_NAME));
        assert!(!r.standard && r.reason.is_some());

        let r = resolve_db_path_from(None, None, None, Some(OsString::from("/home/t")), None);
        assert_eq!(
            r.path,
            PathBuf::from("/home/t").join(".local/share").join("com.codem.app").join(DB_FILE_NAME)
        );
        assert!(r.reason.is_some());

        let r = resolve_db_path_from(None, None, None, None, Some(OsString::from(r"C:\Users\t")));
        assert_eq!(r.path, PathBuf::from(r"C:\Users\t").join(".codem").join(DB_FILE_NAME));
        assert!(!r.path.is_relative(), "用户私有目录也必须是绝对路径");
        assert!(r.reason.is_some());

        // ⑤ **全部不可用** → 兜底也必须是"带名字的子目录"，绝不是裸文件名
        let r = resolve_db_path_from(None, None, None, None, None);
        assert!(
            r.path.starts_with(".codem-portable"),
            "最后的兜底必须是带名字的子目录（可辨认、可忽略），实际：{:?}",
            r.path
        );
        assert_ne!(
            r.path,
            PathBuf::from(DB_FILE_NAME),
            "绝不允许退回'当前目录里的裸文件名'（第 55 轮真事故的根因）"
        );
        assert!(r.reason.is_some(), "兜底档必须带原因（会被 eprintln 告警）");
    }

    /// 真机的那次事故：`APPDATA` 环境变量被清掉时，**库的位置不该变**。
    ///
    /// 这一条与上一条的区别：它真的去读环境变量与 `dirs::data_dir()`，
    /// 所以它守的是"引擎与 Tauri 同源"这个**接线**（纯函数测不到接线）。
    #[test]
    fn db_path_does_not_depend_on_appdata_env_var() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());

        let saved_appdata = std::env::var_os("APPDATA");
        let saved_explicit = std::env::var_os("CODEM_DB_PATH");
        std::env::remove_var("CODEM_DB_PATH");

        let with_appdata = resolve_db_path();
        std::env::remove_var("APPDATA");
        let without_appdata = resolve_db_path();

        assert_eq!(
            with_appdata.path, without_appdata.path,
            "清掉 APPDATA 之后库的位置变了 —— 那正是真事故（数据落进工作目录）的形态"
        );
        assert!(!without_appdata.path.is_relative(), "库路径必须是绝对路径或带名字的子目录");

        if let Some(v) = saved_appdata {
            std::env::set_var("APPDATA", v);
        }
        if let Some(v) = saved_explicit {
            std::env::set_var("CODEM_DB_PATH", v);
        }
    }

    // ================= 第 230 波：隔离数据根（CODEM_DATA_HOME） =================

    /// ① **默认一个字都不变**（判据 `ISO-1`）。
    ///
    /// 这一条是"绝不能影响正常启动路径"的落点：`data_home = None`（默认）时，完整解析
    /// 必须与第 55 轮的 `resolve_db_path_from` **逐字段相同** —— 路径、`standard`、`reason`
    /// 三样都比。变异自证：把 `resolve_db_path_full` 里的提前返回改成"无论如何都返回隔离根"
    /// （或把委托那行删掉自己重写一遍），这条立刻红。
    #[test]
    fn default_resolution_is_identical_to_pre_230_rules() {
        use std::ffi::OsString;
        let cases: Vec<(
            Option<OsString>,
            Option<PathBuf>,
            Option<OsString>,
            Option<OsString>,
            Option<OsString>,
        )> = vec![
            // 标准情形（已知文件夹可用）
            (None, Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")), None, None, None),
            // 便携/钻取：显式库路径
            (
                Some(OsString::from(r"D:\portable\codem-db-rust.bin")),
                Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")),
                None,
                None,
                None,
            ),
            // 逐级退回：连已知文件夹都取不到
            (None, None, Some(OsString::from("/xdg")), Some(OsString::from("/home/t")), None),
            // 全空（最后的兜底）
            (None, None, None, None, None),
        ];
        for (explicit, known, xdg, home, profile) in cases {
            let before = resolve_db_path_from(
                explicit.clone(),
                known.clone(),
                xdg.clone(),
                home.clone(),
                profile.clone(),
            );
            let after = resolve_db_path_full(None, explicit, known, xdg, home, profile);
            assert_eq!(after, before, "默认（无 CODEM_DATA_HOME）时解析结果必须逐字段不变");
        }
    }

    /// ②③ **设了就整根跟着走 / 空串等于没设**（判据 `ISO-2`）。
    #[test]
    fn data_home_env_moves_the_whole_root_and_empty_means_unset() {
        // 空串必须被当成"没设"（否则解析出相对路径 = 第 55 轮真事故的形态）
        assert_eq!(isolated_data_home_from(None), None);
        assert_eq!(isolated_data_home_from(Some(std::ffi::OsString::from(""))), None);
        assert_eq!(
            isolated_data_home_from(Some(std::ffi::OsString::from(r"E:\iso-root"))),
            Some(PathBuf::from(r"E:\iso-root"))
        );

        let r = resolve_db_path_full(
            Some(PathBuf::from(r"E:\iso-root")),
            Some(std::ffi::OsString::from(r"D:\portable\db.bin")), // 故意同时给 CODEM_DB_PATH
            Some(PathBuf::from(r"C:\Users\t\AppData\Roaming")),
            None,
            None,
            None,
        );
        assert_eq!(
            r.path,
            PathBuf::from(r"E:\iso-root").join(DB_FILE_NAME),
            "设了隔离根 ⇒ 库文件必须落在隔离根下（且压过 CODEM_DB_PATH）"
        );
        assert!(!r.standard, "隔离根不是标准位置");
        assert!(
            r.reason.as_deref().unwrap_or("").contains(DATA_HOME_ENV),
            "非标准位置必须点名是哪个环境变量造成的（第 55 轮纪律），实际：{:?}",
            r.reason
        );
    }

    /// ④ **补齐隔离根的必要结构**（判据 `ISO-3`）。
    ///
    /// 变异自证：把 `ISOLATED_ROOT_SUBDIRS` 里的 `sessions` 去掉 ⇒ 这条红；
    /// 把 `ensure` 里的 `create_dir_all` 短路（只在已存在时记一笔）⇒ 这条红。
    #[test]
    fn ensure_isolated_root_creates_every_required_dir() {
        let root = temp_root("ensure");
        let made = ensure_isolated_root(&root).expect("创建隔离根不该失败");
        assert!(root.is_dir(), "根目录本身也要建出来");
        for sub in ISOLATED_ROOT_SUBDIRS {
            let p = root.join(sub.replace('/', std::path::MAIN_SEPARATOR_STR));
            assert!(p.is_dir(), "隔离根缺少必需目录：{}", p.to_string_lossy());
            assert!(made.contains(&p), "新建出来的目录要如实列在返回值里：{}", sub);
        }
        // 幂等：第二次调用不该报错、也不该重复"新建"
        let again = ensure_isolated_root(&root).expect("重复补齐必须幂等");
        assert!(again.is_empty(), "已存在的目录不许再算成新建：{:?}", again);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// ⑤ **接线**（行为面）：真的设上环境变量之后，`resolve_db_path()` 走的就是隔离根；
    /// 清掉之后必须**回到**原来的解析结果。
    ///
    /// 这一条与 ① 的区别：① 测的是纯函数，这一条测的是**真的去读环境变量**这条接线
    /// （纯函数测不到"函数到底调没调它"）。
    #[test]
    fn resolve_db_path_reads_data_home_env_and_returns_when_unset() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved_home = std::env::var_os(DATA_HOME_ENV);
        let saved_db = std::env::var_os("CODEM_DB_PATH");

        let root = temp_root("env");
        std::env::remove_var("CODEM_DB_PATH");
        std::env::set_var(DATA_HOME_ENV, &root);
        let with_env = resolve_db_path();
        assert_eq!(
            with_env.path,
            root.join(DB_FILE_NAME),
            "设了 {DATA_HOME_ENV} ⇒ resolve_db_path() 必须落在隔离根下"
        );
        assert!(!with_env.standard);

        std::env::remove_var(DATA_HOME_ENV);
        let without = resolve_db_path();
        let expected = resolve_db_path_full(
            None,
            std::env::var_os("CODEM_DB_PATH"),
            dirs::data_dir(),
            std::env::var_os("XDG_DATA_HOME"),
            std::env::var_os("HOME"),
            std::env::var_os("USERPROFILE"),
        );
        assert_eq!(without, expected, "清掉环境变量后必须回到原来的解析结果");
        assert_ne!(without.path, root.join(DB_FILE_NAME), "清掉之后不许还指向隔离根");

        match saved_home {
            Some(v) => std::env::set_var(DATA_HOME_ENV, v),
            None => std::env::remove_var(DATA_HOME_ENV),
        }
        match saved_db {
            Some(v) => std::env::set_var("CODEM_DB_PATH", v),
            None => std::env::remove_var("CODEM_DB_PATH"),
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn error_payload_carries_code_and_hint() {
        let e = DbError::new(codem_db::ErrorCode::Busy, "database is locked");
        let p: StorageErrorPayload = e.into();
        assert_eq!(p.code, "BUSY");
        assert!(p.retryable, "BUSY 必须标记为可重试");
        assert!(!p.hint.is_empty());
    }

    #[test]
    fn unsupported_error_is_not_retryable() {
        let p: StorageErrorPayload = DbError::unsupported("未知命令").into();
        assert_eq!(p.code, "UNSUPPORTED");
        assert!(!p.retryable, "能力边界不该建议重试");
    }

    #[test]
    fn reply_shape_is_self_describing() {
        let ok = reply(Ok(json!({ "written": 1 })));
        assert!(ok.ok && ok.error.is_none());
        let err = reply(Err(DbError::new(
            codem_db::ErrorCode::NotFound,
            "messages.update 未命中任何行",
        )));
        assert!(!err.ok && err.result.is_none());
        assert_eq!(err.error.unwrap().code, "NOT_FOUND");
    }
}
