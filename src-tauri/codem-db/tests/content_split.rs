//! **内容面物理拆分**（messages / tool_calls / attachments → 独立内容库）判据。
//!
//! 守的是这几件**结构性**事实（每条都能在实现被改坏时变红）：
//!
//! 1. 拆分打开后：主库那三张表**冻结不动**，迁移后新写入只进内容库；
//! 2. 一次性迁移：逐字复制、逐表对账、写标记、幂等；**失败回滚且主库一个字节不改**；
//! 3. 路由后的命令输出与单文件形态**逐字段相同**（messages/tool_calls/attachments/counts）；
//! 4. `sessions.delete` 会清掉内容库里的行（内部级联带走 tool_calls/attachments），
//!    内容库清理失败时报**结构化部分失败**（主库删除仍是权威）；
//! 5. `fts.rebuild` / `rebuild_fts` / `search.backfill` / `fts.search` 读的是**内容库**，
//!    不是主库那份冻结副本；
//! 6. 内容库损坏/打不开时**回落主库**并报出原因，主库仍可打开、历史仍可读；
//! 7. 并发（内容库写 + 搜索读重建 + 元数据写）不死锁；
//! 8. `import.table` / `migration.auto` 在拆分形态下写进内容库。

use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use codem_db::{dispatch, DbError, Engine};
use serde_json::{json, Value};

fn tmpdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

fn main_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("codem-db-rust.bin")
}

fn content_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("content").join("index.db")
}

fn search_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("search").join("index.db")
}

/// 单文件形态（拆分前的行为）
fn open_single(dir: &tempfile::TempDir) -> Engine {
    Engine::open(main_path(dir)).expect("open single engine")
}

/// 内容拆分形态（FTS 仍在主库）
fn open_split(dir: &tempfile::TempDir) -> Engine {
    Engine::open_with_content(main_path(dir), content_path(dir)).expect("open content split engine")
}

/// 三库拆分（内容库 + 搜索侧车）
fn open_split3(dir: &tempfile::TempDir) -> Engine {
    Engine::open_with_content_and_search(main_path(dir), content_path(dir), search_path(dir))
        .expect("open 3-way split engine")
}

fn call(engine: &Engine, cmd: &str, p: Value) -> Value {
    dispatch(engine, cmd, &p).unwrap_or_else(|e| panic!("{cmd} 失败：{}", e.to_line()))
}

fn try_call(engine: &Engine, cmd: &str, p: Value) -> Result<Value, DbError> {
    dispatch(engine, cmd, &p)
}

/// 一次性迁移（拆分的"激活"动作；空主库也会立刻写标记）
fn migrate(engine: &Engine) -> Value {
    call(engine, "content.migrate", json!({}))
}

fn activate(engine: &Engine) {
    let rep = migrate(engine);
    assert_eq!(rep["migrated"], json!(true), "迁移必须成功：{rep}");
}

fn seed_session(engine: &Engine, sid: &str, title: &str) {
    call(
        engine,
        "sessions.upsert",
        json!({ "id": sid, "title": title }),
    );
}

fn seed_message(engine: &Engine, sid: &str, mid: &str, content: &str, ts: i64) {
    call(
        engine,
        "messages.create",
        json!({
            "id": mid,
            "session_id": sid,
            "role": "user",
            "content": content,
            "timestamp": ts,
        }),
    );
}

/// 内容库三张表的行数（messages, tool_calls, attachments）
fn content_counts(engine: &Engine) -> (i64, i64, i64) {
    let content = engine.content_engine().expect("必须是拆分形态");
    let rows = content.table_counts().expect("content table_counts");
    (
        rows.iter().find(|(t, _)| t == "messages").unwrap().1,
        rows.iter().find(|(t, _)| t == "tool_calls").unwrap().1,
        rows.iter().find(|(t, _)| t == "attachments").unwrap().1,
    )
}

/// 主库里某张表的行数（用于断言"冻结副本没被写入"）
fn main_count(engine: &Engine, table: &str) -> i64 {
    engine
        .with_conn(|conn| {
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .map_err(DbError::from)
        })
        .unwrap()
}

/// 主库的 `messages` 是否恰好是 `expected` 条 `content=''` 的影子行（不含正文）。
fn main_bodies_are_empty(engine: &Engine, expected: i64) -> bool {
    engine
        .with_conn(|conn| {
            let total: i64 = conn
                .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
                .map_err(DbError::from)?;
            let with_body: i64 = conn
                .query_row("SELECT COUNT(*) FROM messages WHERE content <> ''", [], |r| r.get(0))
                .map_err(DbError::from)?;
            Ok(total == expected && with_body == 0)
        })
        .unwrap_or(false)
}

// ========== 1. 拆分打开：主库冻结，迁移后路由内容库 ==========

#[test]
fn split_open_keeps_main_frozen_and_routes_to_content_after_migration() {
    let dir = tmpdir();
    // 先造一份"历史"（单文件形态，也就是升级前的真实形态）
    {
        let single = open_single(&dir);
        seed_session(&single, "s1", "历史会话");
        seed_message(&single, "s1", "m1", "历史正文一", 10);
        single.checkpoint().unwrap();
    }

    let engine = open_split(&dir);
    let h = engine.health().unwrap();
    assert_eq!(h.content_engine, "main", "未迁移前必须读主库（不许读空内容库）：{h:?}");
    assert!(h.content_path.is_some(), "内容库文件已经打开，路径要报出来");
    assert!(h.content_migrated_at.is_none(), "未迁移时标记必须为空");

    // 迁移前写入仍然进主库（内容库路由未激活）
    seed_message(&engine, "s1", "m2", "迁移前新增", 11);
    assert_eq!(main_count(&engine, "messages"), 2);
    assert_eq!(content_counts(&engine).0, 0);

    // 迁移（此时会把主库那 2 条搬进内容库）
    let rep = migrate(&engine);
    assert_eq!(rep["migrated"], json!(true), "{rep}");
    let h = engine.health().unwrap();
    assert_eq!(h.content_engine, "content", "迁移后必须路由内容库：{h:?}");
    assert!(h.content_migrated_at.unwrap() > 0);
    assert_eq!(main_count(&engine, "messages"), 2, "主库那份必须原样冻结");
    assert_eq!(content_counts(&engine).0, 2);

    // 迁移后的写入只进内容库；主库只多一条 `content=''` 的**影子行**（入站外键用），
    // 迁移前的冻结正文必须原样保留
    seed_message(&engine, "s1", "m3", "迁移后新增", 12);
    assert_eq!(
        main_count(&engine, "messages"),
        3,
        "主库 = 2 条冻结正文 + 1 条影子行（不是把新正文写进主库）"
    );
    assert_eq!(content_counts(&engine).0, 3);
    let (frozen_body, shadow_body): (String, String) = engine
        .with_conn(|conn| {
            let frozen: String = conn
                .query_row("SELECT content FROM messages WHERE id = 'm1'", [], |r| r.get(0))
                .map_err(DbError::from)?;
            let shadow: String = conn
                .query_row("SELECT content FROM messages WHERE id = 'm3'", [], |r| r.get(0))
                .map_err(DbError::from)?;
            Ok((frozen, shadow))
        })
        .unwrap();
    assert_eq!(frozen_body, "历史正文一", "迁移前的冻结正文不许被覆盖");
    assert_eq!(shadow_body, "", "影子行只为主库外键存在，不存正文");

    // 会话计数仍在主库维护（3 条：m1 + m2 + m3）
    let sessions = call(&engine, "sessions.list", json!({}));
    assert_eq!(sessions["items"][0]["message_count"], json!(3), "{sessions}");
}

// ========== 2. 迁移保真：全部列 / 计数 / 时间戳 / 幂等 ==========

#[test]
fn migration_preserves_every_column_and_is_idempotent() {
    let dir = tmpdir();
    let (want_messages, want_tools, want_attachments, want_count);
    {
        let single = open_single(&dir);
        seed_session(&single, "s1", "迁移会话");
        call(
            &single,
            "messages.upsert_index",
            json!({
                "id": "m1", "session_id": "s1", "role": "assistant", "content": "正文一",
                "reasoning": "思考一", "timestamp": 10, "model": "mimo", "status": "done",
                "hidden": 0, "metadata": "{\"k\":1}", "parent_message_id": "p0",
                "generated_files": ["a.txt"], "retrieved_sources": [{"name": "n"}],
                "prompt_tokens": 3, "completion_tokens": 4, "cost": 0.5,
                "tool_calls": [
                    { "id": "t1", "tool": "read", "args": {"p": "a"}, "result": "ok", "status": "done" }
                ]
            }),
        );
        call(
            &single,
            "messages.create_many",
            json!({ "items": [
                { "id": "m2", "session_id": "s1", "role": "user", "content": "正文二", "timestamp": 20 },
                { "id": "m3", "session_id": "s1", "role": "user", "content": "正文三", "timestamp": 30 }
            ]}),
        );
        call(
            &single,
            "crud.upsert",
            json!({ "table": "attachments", "rows": [{
                "id": "a1", "session_id": "s1", "message_id": "m1", "name": "doc.txt",
                "type": "text/plain", "path": "C:/tmp/doc.txt", "content": "附件正文",
                "preview": "预览", "sandbox_path": "C:/sandbox/doc.txt",
                "mime_type": "text/plain", "size": 42, "added_at": 7
            }]}),
        );
        want_messages = call(
            &single,
            "messages.list",
            json!({ "session_id": "s1", "include_hidden": true, "limit": 50 }),
        );
        want_tools = call(&single, "tool_calls.list", json!({ "message_id": "m1" }));
        want_attachments = call(
            &single,
            "attachments.list",
            json!({ "session_id": "s1" }),
        );
        want_count = call(&single, "messages.count", json!({ "session_id": "s1" }));
        single.checkpoint().unwrap();
    }

    let engine = open_split(&dir);
    let rep = migrate(&engine);
    assert_eq!(rep["migrated"], json!(true), "{rep}");
    assert_eq!(rep["tables"]["messages"]["ok"], json!(true), "{rep}");
    assert_eq!(rep["tables"]["tool_calls"]["ok"], json!(true), "{rep}");
    assert_eq!(rep["tables"]["attachments"]["ok"], json!(true), "{rep}");

    assert_eq!(content_counts(&engine), (3, 1, 1));
    // 逐字段等价（列形状、正文、时间戳、hidden/metadata/tool_calls/附件正文）
    assert_eq!(
        call(&engine, "messages.list", json!({ "session_id": "s1", "include_hidden": true, "limit": 50 })),
        want_messages
    );
    assert_eq!(call(&engine, "tool_calls.list", json!({ "message_id": "m1" })), want_tools);
    assert_eq!(
        call(&engine, "attachments.list", json!({ "session_id": "s1" })),
        want_attachments
    );
    assert_eq!(call(&engine, "messages.count", json!({ "session_id": "s1" })), want_count);

    // 幂等：第二次调用什么都不做（标记存在 = 永不重做）
    let again = migrate(&engine);
    assert_eq!(again["skipped"], json!(true), "{again}");
    assert_eq!(content_counts(&engine), (3, 1, 1), "第二次迁移不许改变内容库");
    let health = call(&engine, "content.health", json!({}));
    assert_eq!(health["mode"], json!("content"));
    assert!(health["migrated_at"].as_i64().unwrap() > 0);
}

#[test]
fn migration_copies_full_signed_rowid_range_across_pages() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    seed_session(&engine, "s", "历史会话");
    // SQLite 允许显式写入非正 rowid；首页没有游标，不能拿 0 或 i64::MIN 当排他下界。
    engine.with_conn(|conn| {
        conn.execute_batch(
            "WITH RECURSIVE seq(n) AS (VALUES(-498) UNION ALL SELECT n+1 FROM seq WHERE n<2) \
             INSERT INTO messages(rowid,id,session_id,role,content,timestamp) \
             SELECT n,'m'||n,'s','user','body'||n,n+500 FROM seq; \
             INSERT INTO messages(rowid,id,session_id,role,content,timestamp) VALUES \
             (-9223372036854775808,'min','s','user','first',1), \
             (9223372036854775807,'max','s','user','last',999);",
        ).map_err(DbError::from)
    }).unwrap();
    activate(&engine);
    assert_eq!(content_counts(&engine), (503, 0, 0));
    for (id, body) in [("min", "first"), ("m0", "body0"), ("max", "last")] {
        let row = call(&engine, "messages.get", json!({"id": id}));
        assert_eq!(row["item"]["content"], json!(body), "{row}");
    }
    assert_eq!(migrate(&engine)["skipped"], json!(true));
}

// ========== 3. 迁移失败：回滚、标记不写、主库不动 ==========

#[test]
fn migration_failure_rolls_back_and_leaves_marker_absent() {
    let dir = tmpdir();
    /*
     * 造一个"合法但内容不可拷贝"的主库：手工建 messages 表（没有 NOT NULL），
     * 放一条 `content IS NULL` 的历史行。
     *
     * 这是真实的旧库形态（sql.js 时代的 DDL 没有 NOT NULL，且历史上出现过 NULL 行）——
     * 而内容库的 messages.content 是 NOT NULL（与当前主库 DDL 一致），于是复制必然失败。
     * 这正是"迁移失败"要覆盖的路径：**失败必须整体回滚，而不是搬一半**。
     */
    {
        let conn = rusqlite::Connection::open(main_path(&dir)).unwrap();
        // 只保留 schema.sql 里**原本就有、迁移不会补**的那些列（旧库就是这种 DDL），
        // 其余列（reasoning / generated_files / metadata / hidden / trimmed …）由引擎打开时补。
        conn.execute_batch(
            "CREATE TABLE messages (\
               id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, \
               model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL, status TEXT\
             );\
             INSERT INTO messages (id, session_id, role, content, timestamp) VALUES ('m-bad','s1','user',NULL,1);",
        )
        .unwrap();
    }
    // 打开一次让 schema/迁移补齐列（旧表定义保留 —— CREATE TABLE IF NOT EXISTS 不重建）
    drop(open_single(&dir));

    let engine = open_split(&dir);
    let err = try_call(&engine, "content.migrate", json!({}))
        .expect_err("content 为 NULL 的行必须让迁移失败（内容库是 NOT NULL）");
    assert_eq!(err.code, codem_db::ErrorCode::Constraint, "错误码：{err:?}");
    assert!(err.message.contains("回滚"), "错误文案必须说清已回滚：{}", err.message);

    // 标记没写、内容库一行都没有
    let content = engine.content_engine().expect("内容库已打开");
    assert!(content.migrated_at().unwrap().is_none(), "失败后不许留下迁移标记");
    assert_eq!(content_counts(&engine), (0, 0, 0), "失败后内容库必须为空");
    // 主库原样（仍是唯一可读的那份）
    assert_eq!(main_count(&engine, "messages"), 1, "主库不许被迁移过程改动");
    assert_eq!(
        call(&engine, "messages.count", json!({ "session_id": "s1" }))["total"],
        json!(1),
        "未迁移 ⇒ 读主库，历史仍可读"
    );
}

// ========== 4. 路由后的命令输出与单文件逐字段相同 ==========

fn run_routed_sequence(engine: &Engine) -> Vec<(&'static str, Value)> {
    let mut out: Vec<(&'static str, Value)> = Vec::new();
    out.push(("sessions.upsert", call(engine, "sessions.upsert", json!({ "id": "s1", "title": "对照会话" }))));
    out.push(("messages.create", call(engine, "messages.create", json!({
        "id": "m1", "session_id": "s1", "role": "user", "content": "正文一", "timestamp": 10
    }))));
    out.push(("messages.create_many", call(engine, "messages.create_many", json!({ "items": [
        { "id": "m2", "session_id": "s1", "role": "assistant", "content": "正文二", "timestamp": 20 },
        { "id": "m3", "session_id": "s1", "role": "user", "content": "正文三", "timestamp": 30 }
    ]}))));
    out.push(("messages.upsert_index", call(engine, "messages.upsert_index", json!({
        "id": "m4", "session_id": "s1", "role": "assistant", "content": "正文四", "timestamp": 40,
        "metadata": "{\"x\":1}",
        "tool_calls": [{ "id": "t1", "tool": "read", "args": {"p":"a"}, "result": "ok", "status": "done" }]
    }))));
    out.push(("messages.update", call(engine, "messages.update", json!({ "id": "m1", "content": "改过的正文一" }))));
    out.push(("messages.update_many", call(engine, "messages.update_many", json!({ "items": [
        { "id": "m2", "content": "改过的正文二", "hidden": 0 }
    ]}))));
    out.push(("messages.get", call(engine, "messages.get", json!({ "id": "m3" }))));
    out.push(("messages.list", call(engine, "messages.list", json!({ "session_id": "s1", "include_hidden": true, "limit": 50 }))));
    out.push(("messages.count", call(engine, "messages.count", json!({ "session_id": "s1" }))));
    out.push(("tool_calls.replace", call(engine, "tool_calls.replace", json!({
        "message_id": "m4",
        "tool_calls": [{ "id": "t2", "tool": "write", "args": {"p":"b"}, "result": "done", "status": "done" }]
    }))));
    out.push(("tool_calls.list", call(engine, "tool_calls.list", json!({ "message_id": "m4" }))));
    out.push(("crud.upsert.attachments", call(engine, "crud.upsert", json!({ "table": "attachments", "rows": [{
        "id": "a1", "session_id": "s1", "message_id": "m1", "name": "doc.txt", "type": "text/plain",
        "content": "附件正文", "size": 42, "added_at": 7
    }]}))));
    out.push(("attachments.list", call(engine, "attachments.list", json!({ "session_id": "s1" }))));
    out.push(("attachments.content", call(engine, "attachments.content", json!({ "id": "a1" }))));
    out.push(("attachments.update", call(engine, "attachments.update", json!({ "id": "a1", "preview": "新预览" }))));
    out.push(("counts", call(engine, "counts", json!({ "tables": ["messages", "tool_calls", "attachments"] }))));
    out.push(("messages.delete", call(engine, "messages.delete", json!({ "ids": ["m2"] }))));
    out.push(("messages.count.after_delete", call(engine, "messages.count", json!({ "session_id": "s1" }))));
    out
}

#[test]
fn messages_create_without_session_fails_like_single_file_fk() {
    // 单文件形态：由 SQLite 外键拒绝
    let single_dir = tmpdir();
    let single = open_single(&single_dir);
    let single_err = try_call(
        &single,
        "messages.create",
        json!({ "id": "orphan", "session_id": "no-such", "role": "user", "content": "x", "timestamp": 1 }),
    )
    .expect_err("单文件形态必须由外键拒绝孤儿消息");
    assert_eq!(single_err.code, codem_db::ErrorCode::Constraint, "{single_err:?}");
    drop(single);

    // 拆分形态：内容库没有跨文件外键 ⇒ 由引擎在主库校验，错误码必须相同
    let split_dir = tmpdir();
    let split = open_split(&split_dir);
    activate(&split);
    let split_err = try_call(
        &split,
        "messages.create",
        json!({ "id": "orphan", "session_id": "no-such", "role": "user", "content": "x", "timestamp": 1 }),
    )
    .expect_err("拆分形态不许写出孤儿内容");
    assert_eq!(split_err.code, codem_db::ErrorCode::Constraint, "{split_err:?}");
    assert!(
        split_err.message.contains("FOREIGN KEY constraint failed"),
        "错误文案必须保留 FK 失败前缀（调用方按它排查）：{}",
        split_err.message
    );
    assert_eq!(content_counts(&split).0, 0, "失败后不许留下孤儿内容行");
}

#[test]
fn routed_command_outputs_match_single_file_mode() {
    let single_dir = tmpdir();
    let split_dir = tmpdir();

    // 单文件形态
    let single = open_single(&single_dir);
    let want = run_routed_sequence(&single);
    drop(single);

    // 拆分形态（先激活，再跑**同一串**命令）
    let split = open_split(&split_dir);
    activate(&split);
    let got = run_routed_sequence(&split);

    assert_eq!(want.len(), got.len());
    for ((cmd, a), (_, b)) in want.iter().zip(got.iter()) {
        assert_eq!(a, b, "命令 {cmd} 在拆分形态下的输出与单文件不一致");
    }
    // 拆分形态下内容库是真实落点：正文/tool_calls/附件都在内容库；
    // 主库只剩 3 条影子 message（m1/m3/m4，m2 已删）——没有正文
    assert_eq!(content_counts(&split), (3, 1, 1));
    assert_eq!(main_count(&split, "messages"), 3, "主库 = 每条内容消息一条影子行");
    assert!(main_bodies_are_empty(&split, 3), "影子行不许带正文");
    assert_eq!(main_count(&split, "tool_calls"), 0);
    assert_eq!(main_count(&split, "attachments"), 0);
}

// ========== 5. sessions.delete 清内容行；失败时报结构化部分失败 ==========

#[test]
fn sessions_delete_removes_content_rows_and_reports_partial_failure() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    activate(&engine);
    seed_session(&engine, "s1", "要删的会话");
    seed_message(&engine, "s1", "m1", "正文一", 10);
    seed_message(&engine, "s1", "m2", "正文二", 20);
    call(
        &engine,
        "tool_calls.replace",
        json!({ "message_id": "m1", "tool_calls": [
            { "id": "t1", "tool": "read", "args": {}, "status": "done" }
        ]}),
    );
    call(
        &engine,
        "crud.upsert",
        json!({ "table": "attachments", "rows": [{
            "id": "a1", "session_id": "s1", "message_id": "m1", "name": "x", "type": "text/plain",
            "content": "c", "added_at": 1
        }]}),
    );
    assert_eq!(content_counts(&engine), (2, 1, 1));

    let out = call(&engine, "sessions.delete", json!({ "id": "s1", "confirm_bulk": true }));
    assert_eq!(out["written"], json!(1), "{out}");
    assert_eq!(content_counts(&engine), (0, 0, 0), "删会话必须清掉内容库的行（内部级联）");
    assert_eq!(main_count(&engine, "messages"), 0, "主库影子行随会话外键级联删除");
    let sessions = call(&engine, "sessions.list", json!({}));
    assert!(sessions["items"].as_array().unwrap().is_empty(), "{sessions}");

    /*
     * 内容库清理失败 ⇒ 主库删除已提交，结果必须是**结构化部分失败**而不是整条报错。
     * 用触发器制造一次真实的失败（不是 mock）。
     */
    let dir2 = tmpdir();
    let engine2 = open_split(&dir2);
    activate(&engine2);
    seed_session(&engine2, "s2", "半删会话");
    seed_message(&engine2, "s2", "m3", "正文三", 30);
    engine2
        .content_engine()
        .unwrap()
        .with_conn(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER no_del BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'content delete blocked'); END;",
            )
            .map_err(DbError::from)
        })
        .unwrap();

    let out = call(&engine2, "sessions.delete", json!({ "id": "s2", "confirm_bulk": true }));
    assert_eq!(out["written"], json!(1), "主库删除仍必须成功：{out}");
    assert_eq!(out["partial"], json!(true), "内容清理失败必须如实标注：{out}");
    assert!(
        out["content_delete_error"].as_str().unwrap_or("").contains("content delete blocked"),
        "必须带出真实原因：{out}"
    );
    assert_eq!(content_counts(&engine2).0, 1, "内容行还在（失败已回滚）");
    let sessions = call(&engine2, "sessions.list", json!({}));
    assert!(sessions["items"].as_array().unwrap().is_empty(), "主库会话已删：{sessions}");
}

// ========== 6. 搜索/回填读内容库，不读冻结主库 ==========

#[test]
fn search_rebuild_and_backfill_read_content_not_frozen_main() {
    let dir = tmpdir();
    {
        let single = open_single(&dir);
        seed_session(&single, "s1", "历史会话");
        seed_message(&single, "s1", "m1", "OLDTOKEN 历史正文", 10);
        seed_message(&single, "s1", "m2", "第二段历史", 20);
        single.checkpoint().unwrap();
    }

    let engine = open_split3(&dir);
    activate(&engine);
    // 迁移之后写入的新消息只进内容库；主库是 2 条冻结正文 + 1 条影子行
    seed_message(&engine, "s1", "m3", "NEWTOKEN 迁移后的新正文", 30);
    assert_eq!(
        main_count(&engine, "messages"),
        3,
        "主库 = 冻结的 2 条历史 + 新消息的影子行"
    );
    assert_eq!(
        engine
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM messages WHERE content <> ''",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(DbError::from)
            })
            .unwrap(),
        2,
        "只有冻结的历史带正文；影子行 content 为空"
    );
    assert_eq!(content_counts(&engine).0, 3);

    // 全库重建必须遍历内容库（3 条），而不是主库（2 条）
    let rebuilt = call(&engine, "rebuild_fts", json!({}));
    assert!(rebuilt["indexed"].as_u64().unwrap() >= 3, "必须索引内容库的全部消息：{rebuilt}");
    let search = call(&engine, "fts.search", json!({ "query": "NEWTOKEN" }));
    assert!(
        search["items"].as_array().unwrap().iter().any(|it| it["message_id"] == json!("m3")),
        "迁移后的新消息必须能被搜到：{search}"
    );

    // search.backfill 的会话清单也必须来自内容库
    let backfill = call(&engine, "search.backfill", json!({ "reset": true, "limit": 10 }));
    assert_eq!(backfill["skipped"], json!(false), "{backfill}");
    assert!(backfill["processed"].as_i64().unwrap() >= 1, "{backfill}");
    assert_eq!(backfill["done"], json!(true), "{backfill}");
    let after = call(&engine, "fts.search", json!({ "query": "NEWTOKEN" }));
    assert!(
        after["items"].as_array().unwrap().iter().any(|it| it["message_id"] == json!("m3")),
        "回填后仍必须能搜到内容库的新消息：{after}"
    );
    // 单会话重建同样读内容库
    let one = call(&engine, "fts.rebuild", json!({ "session_id": "s1" }));
    assert_eq!(one["added"], json!(0), "已对齐时不应重复写：{one}");
}

// ========== 7. 内容库损坏/打不开 ⇒ 回落主库且历史仍可读 ==========

#[test]
fn unopenable_content_falls_back_to_main_and_keeps_history_readable() {
    let dir = tmpdir();
    seed_history(&dir, "s1");

    // 把内容库路径做成一个**目录**：SQLite 打不开（非损坏，属于路径/权限类失败）
    let cpath = content_path(&dir);
    std::fs::create_dir_all(&cpath).unwrap();
    let (engine, recovery) =
        Engine::open_with_content_recovery(main_path(&dir), &cpath).expect("主库仍必须能打开");
    assert!(engine.content_engine().is_none(), "内容库打不开时必须回落主库");
    assert!(recovery.content_open_error.is_some(), "回落原因必须由 Recovery 报出");
    let h = engine.health().unwrap();
    assert_eq!(h.content_engine, "main");
    assert!(h.content_open_error.is_some());
    // 历史仍可读（主库是唯一数据源）
    let list = call(&engine, "messages.list", json!({ "session_id": "s1", "include_hidden": true, "limit": 50 }));
    assert_eq!(list["items"].as_array().unwrap().len(), 1, "{list}");
    // 此时 content.migrate 必须**拒绝**（不能假装"无需迁移"）
    let err = try_call(&engine, "content.migrate", json!({})).expect_err("内容库没打开时不许迁移");
    assert_eq!(err.code, codem_db::ErrorCode::Unavailable, "{err:?}");
}

#[test]
fn missing_content_file_does_not_show_empty_history() {
    let dir = tmpdir();
    seed_history(&dir, "s1");

    // 迁移 + 写入一条"只存在于内容库"的新消息
    {
        let engine = open_split(&dir);
        activate(&engine);
        seed_message(&engine, "s1", "m2", "迁移后的新消息", 20);
        assert_eq!(content_counts(&engine).0, 2);
        engine.checkpoint().unwrap();
    }
    // 用户误删/磁盘丢文件：内容库三件套一起消失
    for suffix in ["", "-wal", "-shm"] {
        let p = std::path::PathBuf::from(format!("{}{suffix}", content_path(&dir).display()));
        if p.exists() {
            std::fs::remove_file(&p).unwrap();
        }
    }

    let engine = open_split(&dir);
    let h = engine.health().unwrap();
    assert_eq!(
        h.content_engine, "main",
        "内容库是全新的（没有迁移标记）⇒ 必须读主库，不能读空内容库把历史显示成空：{h:?}"
    );
    assert!(h.content_migrated_at.is_none());
    let list = call(&engine, "messages.list", json!({ "session_id": "s1", "include_hidden": true, "limit": 50 }));
    assert!(
        list["items"].as_array().unwrap().iter().any(|it| it["id"] == json!("m1")),
        "主库冻结副本里的历史必须仍可读：{list}"
    );
    // 重新迁移（把冻结副本再搬一次）后拆分恢复可用
    let rep = migrate(&engine);
    assert_eq!(rep["migrated"], json!(true), "{rep}");
    assert_eq!(engine.health().unwrap().content_engine, "content");
    assert_eq!(content_counts(&engine).0, 1, "冻结副本里的历史已恢复进内容库");
}

fn seed_history(dir: &tempfile::TempDir, sid: &str) {
    let single = open_single(dir);
    seed_session(&single, sid, "历史会话");
    seed_message(&single, sid, "m1", "历史正文", 10);
    single.checkpoint().unwrap();
}

// ========== 8. 并发：内容库写 + 搜索写/读 + 元数据写不死锁 ==========

#[test]
fn concurrent_content_writes_search_and_meta_writes_do_not_deadlock() {
    let dir = tmpdir();
    let engine = open_split3(&dir);
    activate(&engine);
    seed_session(&engine, "s0", "并发 A");
    seed_session(&engine, "s1", "并发 B");
    let engine = Arc::new(engine);

    let (tx, rx) = mpsc::channel::<(usize, Result<(), DbError>)>();
    let mut handles = Vec::new();
    for t in 0..4usize {
        let engine = Arc::clone(&engine);
        let tx = tx.clone();
        handles.push(std::thread::spawn(move || {
            let mut outcome: Result<(), DbError> = Ok(());
            for i in 0..10i64 {
                let sid = format!("s{}", t % 2);
                let mid = format!("m-{t}-{i}");
                let body = format!("并发内容 {t} {i} TOKEN{t}");
                let step = (|| -> Result<(), DbError> {
                    match t % 4 {
                        0 => {
                            // 内容库写（正文） + 元数据写（settings，主库）
                            dispatch(
                                &engine,
                                "messages.create",
                                &json!({ "id": mid, "session_id": sid, "role": "user", "content": body, "timestamp": i }),
                            )?;
                            dispatch(
                                &engine,
                                "settings.set",
                                &json!({ "key": format!("concurrent-{t}-{i}"), "value": "v" }),
                            )?;
                        }
                        1 => {
                            // 流式热路径：正文 upsert（内容库）+ 会话计数（主库）
                            dispatch(
                                &engine,
                                "messages.upsert_index",
                                &json!({ "id": mid, "session_id": sid, "role": "assistant", "content": body, "timestamp": i }),
                            )?;
                            dispatch(
                                &engine,
                                "sessions.upsert",
                                &json!({ "id": sid, "title": format!("并发会话 {sid}") }),
                            )?;
                        }
                        2 => {
                            // 搜索读 + 内容读
                            dispatch(&engine, "fts.search", &json!({ "query": "并发" }))?;
                            dispatch(&engine, "messages.list", &json!({ "session_id": sid, "include_hidden": true, "limit": 20 }))?;
                            dispatch(&engine, "counts", &json!({}))?;
                        }
                        _ => {
                            // FTS 重建（读内容库）+ 回填（读内容库会话清单）
                            dispatch(&engine, "rebuild_fts", &json!({}))?;
                            dispatch(&engine, "search.backfill", &json!({ "limit": 3 }))?;
                            dispatch(&engine, "content.health", &json!({}))?;
                        }
                    }
                    Ok(())
                })();
                if let Err(e) = step {
                    outcome = Err(e);
                    break;
                }
            }
            let _ = tx.send((t, outcome));
        }));
    }
    drop(tx);

    for _ in 0..handles.len() {
        let (t, outcome) = rx
            .recv_timeout(Duration::from_secs(120))
            .expect("并发内容/搜索/元数据写入疑似死锁：120 秒内没有线程完成（锁纪律被破坏？）");
        outcome.unwrap_or_else(|e| panic!("线程 {t} 失败：{e}"));
    }
    for h in handles {
        h.join().unwrap();
    }
    // 收尾仍可用；内容库有写入，主库 session 计数被维护
    assert!(content_counts(&engine).0 > 0);
    let sessions = call(&engine, "sessions.list", json!({}));
    assert!(!sessions["items"].as_array().unwrap().is_empty());
}

// ========== 9. 导入/迁移路径写内容库 ==========

#[test]
fn import_table_and_auto_migrate_write_to_content() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    activate(&engine);

    // ① migration.auto（旧库 → 新库）：messages/tool_calls 同样写内容库。
    //    放在 import 之前：自动迁移有"目标库已有消息就拒绝"的守卫（这里内容库是空的）。
    let legacy_dir = tmpdir();
    {
        let legacy = open_single(&legacy_dir);
        seed_session(&legacy, "old-s1", "旧会话");
        seed_message(&legacy, "old-s1", "old-m1", "旧正文一", 1);
        seed_message(&legacy, "old-s1", "old-m2", "旧正文二", 2);
        call(
            &legacy,
            "tool_calls.replace",
            json!({ "message_id": "old-m1", "tool_calls": [
                { "id": "old-t1", "tool": "read", "args": {}, "status": "done" }
            ]}),
        );
        legacy.checkpoint().unwrap();
    }
    let auto = call(
        &engine,
        "migration.auto",
        json!({ "legacy_path": legacy_dir.path().join("codem-db-rust.bin").to_string_lossy() }),
    );
    assert_eq!(auto["migrated"], json!(true), "migration.auto 必须成功：{auto}");
    assert_eq!(content_counts(&engine), (2, 1, 0), "{auto}");
    assert_eq!(main_count(&engine, "messages"), 2, "自动迁移在主库留下 2 条影子行（入站外键）");
    assert!(
        main_bodies_are_empty(&engine, 2),
        "影子行不许携带正文（正文只在内容库）"
    );
    let list = call(&engine, "messages.list", json!({ "session_id": "old-s1", "include_hidden": true, "limit": 50 }));
    assert_eq!(list["items"].as_array().unwrap().len(), 2, "{list}");

    // ② import.begin/table/end：消息必须进内容库
    //    （影子行有 `session_id -> sessions` 主库外键，所以会话必须先存在）
    seed_session(&engine, "s1", "导入会话");
    call(&engine, "import.begin", json!({}));
    let written = call(
        &engine,
        "import.table",
        json!({
            "table": "messages",
            "columns": ["id", "session_id", "role", "content", "timestamp"],
            "rows": [["imp-1", "s1", "user", "导入正文", 100]],
            "mode": "insert"
        }),
    );
    assert_eq!(written["written"], json!(1), "{written}");
    let end = call(&engine, "import.end", json!({}));
    assert_eq!(end["ok"], json!(true), "{end}");
    assert_eq!(content_counts(&engine), (3, 1, 0), "import.table 必须写进内容库");
    assert_eq!(main_count(&engine, "messages"), 3, "导入的消息同样必须有主库影子行");
    assert!(main_bodies_are_empty(&engine, 3));
}


// ========== 10. 入站外键：主库影子 message（feedback / todo） ==========

#[test]
fn split_new_message_supports_feedback_and_todos_then_delete_cascades() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    activate(&engine);
    seed_session(&engine, "s1", "反馈会话");
    seed_message(&engine, "s1", "m1", "正文一", 10);

    // 主库里必须已经有一条**影子行**（否则下面的外键插入会直接失败）
    assert_eq!(main_count(&engine, "messages"), 1, "拆分写入必须在主库留下影子 message");

    // 给内容库里的新消息写反馈与待办（两者都 REFERENCES 主库 messages(id)）
    call(
        &engine,
        "crud.upsert",
        json!({ "table": "message_feedback", "rows": [{
            "id": "f1", "message_id": "m1", "session_id": "s1", "feedback": "like", "timestamp": 11
        }]}),
    );
    call(
        &engine,
        "crud.upsert",
        json!({ "table": "todo_lists", "rows": [{
            "id": "td1", "session_id": "s1", "message_id": "m1", "todos": "[]",
            "created_at": 12, "updated_at": 12
        }]}),
    );
    assert_eq!(
        call(&engine, "crud.count", json!({ "table": "message_feedback", "where": { "message_id": "m1" } }))["count"],
        json!(1)
    );
    assert_eq!(
        call(&engine, "crud.count", json!({ "table": "todo_lists", "where": { "message_id": "m1" } }))["count"],
        json!(1)
    );

    // 删除消息：内容行删掉、主库影子行跟着删，反馈/待办按外键级联消失
    call(&engine, "messages.delete", json!({ "ids": ["m1"] }));
    assert_eq!(content_counts(&engine).0, 0, "内容库的行必须删掉");
    assert_eq!(main_count(&engine, "messages"), 0, "主库影子行必须一起删");
    assert_eq!(
        call(&engine, "crud.count", json!({ "table": "message_feedback" }))["count"],
        json!(0),
        "反馈必须按主库外键级联删除（不留孤儿）"
    );
    assert_eq!(
        call(&engine, "crud.count", json!({ "table": "todo_lists" }))["count"],
        json!(0),
        "待办必须按主库外键级联删除（不留孤儿）"
    );
}

// ========== 11. 审计触发器：内容库的删/隐藏也要记账 ==========

#[test]
fn split_deletes_are_audited_in_content_and_readable_via_audit_commands() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    activate(&engine);
    seed_session(&engine, "s1", "审计会话");
    seed_message(&engine, "s1", "m1", "正文一", 10);
    seed_message(&engine, "s1", "m2", "正文二", 20);
    call(
        &engine,
        "tool_calls.replace",
        json!({ "message_id": "m1", "tool_calls": [
            { "id": "t1", "tool": "read", "args": {}, "status": "done" }
        ]}),
    );

    // 硬删除（内容库）→ messages DELETE + tool_calls 级联 DELETE
    call(&engine, "messages.delete", json!({ "ids": ["m1"] }));
    // 软删除/隐藏（内容库）→ messages HIDE
    call(&engine, "messages.delete", json!({ "ids": ["m2"], "soft": true }));

    /*
     * 事实一：**内容库**的审计表必须有记录 —— 这才是这次修复要守的东西
     * （拆分前它恒为 0：删消息/隐藏消息在审计里完全消失）。
     * 主库也会有自己的记录（影子行清理会删主库 messages），所以这里不要求主库为 0，
     * 而是要求"内容库这份真的被写出来了"，并据此核对合并后的总量。
     */
    let content_audit = engine
        .content_engine()
        .unwrap()
        .with_conn(|conn| codem_db::audit::stats(conn))
        .unwrap()
        .0;
    assert!(content_audit > 0, "内容库的删/隐藏必须留下审计记录（不许静默丢失）");

    // 事实二：`audit.recent` 必须合并读出内容库的记录（否则就是静默丢失）
    let recent = call(&engine, "audit.recent", json!({ "limit": 50 }));
    let items = recent["items"].as_array().unwrap();
    let has = |table: &str, op: &str| {
        items.iter().any(|it| it["table_name"] == json!(table) && it["op"] == json!(op))
    };
    assert!(has("messages", "DELETE"), "删除消息必须被记账：{recent}");
    assert!(has("messages", "HIDE"), "隐藏消息必须被记账：{recent}");
    assert!(has("tool_calls", "DELETE"), "级联删除工具调用也要记账：{recent}");

    // 事实三：summary / stats 也要把两个库合起来
    let summary = call(&engine, "audit.summary", json!({}));
    assert!(
        summary["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["table"] == json!("messages") && it["op"] == json!("DELETE")),
        "{summary}"
    );
    let stats = call(&engine, "audit.stats", json!({}));
    assert!(
        stats["count"].as_i64().unwrap() >= content_audit,
        "合并后的 count 必须覆盖内容库那份：{stats}"
    );

    // 事实四：clear 两个库都清（否则内容库审计会无界增长）
    let cleared = call(&engine, "audit.clear", json!({}));
    assert!(cleared["removed"].as_i64().unwrap() >= content_audit, "{cleared}");
    let after = call(&engine, "audit.recent", json!({ "limit": 50 }));
    assert!(after["items"].as_array().unwrap().is_empty(), "{after}");
}
