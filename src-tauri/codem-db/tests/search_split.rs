//! 会话 FTS 拆分（独立搜索库）判据。
//!
//! 守的是这几件**结构性**事实（每条都能在实现被改坏时变红）：
//!
//! 1. 拆分形态下全文索引真的落在侧车，主库没有 `session_fts`；
//! 2. 老库那份主库 `session_fts` **原样冻结**（回滚形态继续可用，绝不 DROP）；
//! 3. `search.backfill` 可续跑、幂等，且**不拷贝**旧 FTS 行（按 messages 重建）；
//! 4. 拆分与单文件的 `fts.search` 输出逐字段等价（含重复行 / 孤儿正文 / 标题缺失）；
//! 5. 侧车损坏只备份它自己，**主库数据一条不少**；侧车打不开时主库仍可用；
//! 6. 主库读与搜索库写并发时**不死锁**（锁纪律：任何时刻只持一把连接锁）。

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

fn search_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("search").join("index.db")
}

fn open_split(dir: &tempfile::TempDir) -> Engine {
    Engine::open_with_search(main_path(dir), search_path(dir)).expect("open split engine")
}

fn call(engine: &Engine, cmd: &str, p: Value) -> Value {
    dispatch(engine, cmd, &p).unwrap_or_else(|e| panic!("{cmd} 失败：{}", e.to_line()))
}

fn try_call(engine: &Engine, cmd: &str, p: Value) -> Result<Value, DbError> {
    dispatch(engine, cmd, &p)
}

/// 种子数据：一个会话 + 若干消息（`messages` 是 FTS 的唯一权威来源）。
fn seed(engine: &Engine, session_id: &str, title: &str, msgs: &[(&str, &str, i64)]) {
    call(
        engine,
        "sessions.upsert",
        json!({ "id": session_id, "title": title }),
    );
    for (id, content, timestamp) in msgs {
        call(
            engine,
            "messages.create",
            json!({
                "id": id,
                "session_id": session_id,
                "role": "user",
                "content": content,
                "timestamp": timestamp,
            }),
        );
    }
}

fn search_fts_rows(engine: &Engine) -> i64 {
    engine
        .search_engine()
        .expect("必须是拆分形态")
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get(0))
                .map_err(DbError::from)
        })
        .unwrap()
}

fn main_fts_rows(engine: &Engine) -> i64 {
    engine
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get(0))
                .map_err(DbError::from)
        })
        .unwrap()
}

fn main_has_fts_table(engine: &Engine) -> bool {
    engine
        .with_conn(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'session_fts'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(DbError::from)
        })
        .unwrap()
        > 0
}

/// 把搜索结果规范化成**与行序无关**的形状（tie 顺序在拆分形态下不承诺稳定）。
fn normalized_items(result: &Value) -> Vec<Value> {
    let mut items: Vec<Value> = result["items"].as_array().cloned().unwrap_or_default();
    items.sort_by_key(|v| {
        (
            v["message_id"].as_str().unwrap_or("").to_string(),
            v["session_id"].as_str().unwrap_or("").to_string(),
            v["content"].as_str().unwrap_or("").to_string(),
        )
    });
    items
}

// ========== 1. 拆分形态：索引落在侧车，主库没有 session_fts ==========

#[test]
fn split_open_puts_fts_in_sidecar_and_main_has_no_fts_table() {
    let dir = tmpdir();
    let engine = open_split(&dir);

    let h = engine.health().unwrap();
    assert_eq!(h.fts_engine, "search", "拆分形态必须报 search：{h:?}");
    assert_eq!(h.fts_module, "fts5", "侧车的 session_fts 必须是 fts5");
    assert!(
        h.search_path.as_deref().map(|p| p.contains("search")).unwrap_or(false),
        "health 必须报出侧车路径：{h:?}"
    );
    assert!(!main_has_fts_table(&engine), "拆分形态下主库不许有 session_fts");

    // 侧车存在同名的 session_fts（列定义与主库共用 schema::fts5_ddl）
    let sidecar_has: i64 = engine
        .search_engine()
        .unwrap()
        .with_conn(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'session_fts'",
                [],
                |r| r.get(0),
            )
            .map_err(DbError::from)
        })
        .unwrap();
    assert_eq!(sidecar_has, 1);

    // 写入落在侧车
    call(
        &engine,
        "fts.upsert",
        json!({ "session_id": "s1", "message_id": "m1", "content": "存储迁移", "role": "user", "timestamp": 1 }),
    );
    assert_eq!(search_fts_rows(&engine), 1);
    // 主库连表都没有 ⇒ 任何写入都不可能误落到主库
    let err = engine
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get::<_, i64>(0))
                .map_err(DbError::from)
        })
        .unwrap_err();
    assert!(
        format!("{err}").contains("no such table"),
        "主库不该有 session_fts：{err}"
    );
}

// ========== 2. 老库的主库 session_fts 冻结（回滚形态继续可用） ==========

#[test]
fn legacy_main_fts_is_frozen_and_untouched_by_split_writes() {
    let dir = tmpdir();
    // 先用单文件形态建库并写一条索引（模拟升级前的老库）
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "历史内容", 1)]);
        call(
            &engine,
            "fts.upsert",
            json!({ "session_id": "s1", "message_id": "m1", "content": "历史内容", "role": "user", "timestamp": 1 }),
        );
        assert_eq!(main_fts_rows(&engine), 1);
        let _ = engine.checkpoint();
    }

    // 拆分打开：主库那张表必须**原样还在**
    let engine = open_split(&dir);
    assert!(main_has_fts_table(&engine), "老库的 session_fts 绝不能被 DROP（回滚要用）");
    assert_eq!(main_fts_rows(&engine), 1, "老库的索引行必须原样冻结");
    assert_eq!(search_fts_rows(&engine), 0, "新侧车初始为空（要靠 backfill/rebuild 填充）");

    // 拆分形态的写/删都只动侧车
    call(
        &engine,
        "fts.upsert",
        json!({ "session_id": "s1", "message_id": "m2", "content": "拆分后写入", "role": "user", "timestamp": 2 }),
    );
    assert_eq!(search_fts_rows(&engine), 1);
    assert_eq!(main_fts_rows(&engine), 1, "拆分后的写入不许改主库冻结表");

    let del = call(&engine, "fts.delete_session", json!({ "session_id": "s1" }));
    assert_eq!(del["written"], 1, "删的是侧车那 1 行");
    assert_eq!(search_fts_rows(&engine), 0);
    assert_eq!(main_fts_rows(&engine), 1, "主库冻结行必须仍然在（否则回滚后历史搜索就没了）");
}

// ========== 3. backfill：可续跑、幂等、按 messages 重建 ==========

#[test]
fn backfill_is_resumable_idempotent_and_does_not_copy_legacy_rows() {
    let dir = tmpdir();
    // 老库：两条会话 + 一条**只存在于主库 FTS**的孤儿行（证明 backfill 不拷贝它）
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "共同关键词存储迁移甲", 1)]);
        seed(&engine, "s2", "会话二", &[("m2", "共同关键词存储迁移乙", 2)]);
        call(
            &engine,
            "fts.upsert",
            json!({ "session_id": "s1", "message_id": "legacy-only", "content": "老索引独有", "role": "user", "timestamp": 9 }),
        );
        let _ = engine.checkpoint();
    }

    let engine = open_split(&dir);
    assert_eq!(search_fts_rows(&engine), 0);

    // 第一批：limit=1 → 只处理字典序第一个会话，done=false（还有下一批）
    let r1 = call(&engine, "search.backfill", json!({ "limit": 1 }));
    assert_eq!(r1["mode"], json!("search"));
    assert_eq!(r1["processed"], json!(1), "limit 必须生效：{r1}");
    assert_eq!(r1["done"], json!(false), "还有会话没回填完：{r1}");
    assert_eq!(r1["cursor"], json!("s1"));
    assert_eq!(r1["has_more"], json!(true));

    // 第二批：续跑到结束
    let r2 = call(&engine, "search.backfill", json!({}));
    assert_eq!(r2["processed"], json!(1));
    assert_eq!(r2["done"], json!(true), "全部会话处理完必须报 done：{r2}");
    assert_eq!(r2["failures"], json!([]));

    // 两个会话的正文都能搜到（中文 bigram 生效 = 真的走了 tokenize 重建）
    for (sid, mid) in [("s1", "m1"), ("s2", "m2")] {
        let hit = call(&engine, "fts.search", json!({ "session_id": sid, "query": "存储迁移" }));
        let ids: Vec<&str> = hit["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|x| x["message_id"].as_str())
            .collect();
        assert_eq!(ids, vec![mid], "会话 {sid} 应命中 {mid}：{hit}");
    }
    // **不拷贝**老 FTS 行：legacy-only 不在 messages 里，所以侧车里也不该有它
    assert!(
        try_call(
            &engine,
            "fts.search",
            json!({ "query": "老索引独有" })
        )
        .unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty(),
        "backfill 不许把主库旧 FTS 行拷进侧车（它按 messages 重建）"
    );
    assert_eq!(search_fts_rows(&engine), 2, "两个会话各一条（legacy-only 不进来）");

    // 幂等：再跑一次什么都不写，且仍报 done
    let r3 = call(&engine, "search.backfill", json!({}));
    assert_eq!(r3["processed"], json!(0), "游标已到末尾：{r3}");
    assert_eq!(r3["done"], json!(true));
    assert_eq!(r3["added"], json!(0));
    assert_eq!(search_fts_rows(&engine), 2, "重复回填不许产生重复行");

    // reset：从头再对齐一遍，仍然不产生重复行（fts.rebuild 的幂等性）
    let r4 = call(&engine, "search.backfill", json!({ "reset": true }));
    assert_eq!(r4["processed"], json!(2), "reset 后应重扫两个会话：{r4}");
    assert_eq!(r4["added"], json!(0), "内容已对齐，不该再写");
    assert_eq!(search_fts_rows(&engine), 2);
}

// ========== 4. 单文件 vs 拆分的搜索输出等价 ==========

fn parity_dataset(engine: &Engine) {
    seed(
        engine,
        "s1",
        "会话一",
        &[
            ("m1", "关于存储迁移的讨论，涉及索引与消息表", 1),
            ("m2", "完全无关的内容", 2),
        ],
    );
    seed(
        engine,
        "s2",
        "会话二",
        &[("m3", "另一会话也提到存储迁移", 3)],
    );
}

#[test]
fn fts_search_output_matches_between_single_file_and_split() {
    let single_dir = tmpdir();
    let split_dir = tmpdir();

    let single = Engine::open(main_path(&single_dir)).unwrap();
    parity_dataset(&single);
    let split = open_split(&split_dir);
    parity_dataset(&split);

    // 两条引擎各跑一遍重建（rebuild_fts 的输出形状也必须一致）
    let rb_single = call(&single, "rebuild_fts", json!({}));
    let rb_split = call(&split, "rebuild_fts", json!({}));
    assert_eq!(
        rb_single["indexed"], rb_split["indexed"],
        "rebuild_fts 的写入行数必须一致：{rb_single} vs {rb_split}"
    );
    for key in ["indexed", "unchanged", "orphans_removed", "skipped_null_id"] {
        assert!(
            rb_split.get(key).is_some(),
            "拆分形态的 rebuild_fts 必须保留输出字段 {key}：{rb_split}"
        );
    }
    // 幂等：第二次一条都不写
    let again_single = call(&single, "rebuild_fts", json!({}));
    let again_split = call(&split, "rebuild_fts", json!({}));
    assert_eq!(again_single["unchanged"], json!(3));
    assert_eq!(again_split["unchanged"], json!(3), "拆分形态同样必须幂等：{again_split}");

    for query in ["存储迁移", "存储", "无关", "量子计算", "索引"] {
        let a = call(&single, "fts.search", json!({ "query": query }));
        let b = call(&split, "fts.search", json!({ "query": query }));
        assert_eq!(
            normalized_items(&a),
            normalized_items(&b),
            "查询「{query}」的结果必须逐条相同：\nsingle={a}\nsplit={b}"
        );
        for key in ["has_more", "limit", "max_limit", "next_cursor", "scope"] {
            assert_eq!(a[key], b[key], "查询「{query}」的 {key} 必须一致");
        }
    }

    // 会话范围过滤 + 标题
    let a = call(&single, "fts.search", json!({ "session_id": "s2", "query": "存储" }));
    let b = call(&split, "fts.search", json!({ "session_id": "s2", "query": "存储" }));
    assert_eq!(normalized_items(&a), normalized_items(&b));
    assert_eq!(b["scope"], json!("s2"));
    assert_eq!(b["items"][0]["session_title"], json!("会话二"));

    // fts.rebuild（按会话）的输出形状也必须一致
    let ra = call(&single, "fts.rebuild", json!({ "session_id": "s1" }));
    let rb = call(&split, "fts.rebuild", json!({ "session_id": "s1" }));
    for key in ["removed", "added", "refreshed", "session_id"] {
        assert_eq!(ra[key], rb[key], "fts.rebuild 的 {key} 必须一致：{ra} vs {rb}");
    }
}

// ========== 5. 重复 FTS 行必须分别成条（不被 search 去重） ==========

#[test]
fn duplicate_fts_rows_are_preserved_by_search_and_collapsed_by_rebuild() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    seed(&engine, "s1", "会话一", &[("m1", "重复内容甲乙丙", 1)]);
    call(
        &engine,
        "fts.upsert",
        json!({ "session_id": "s1", "message_id": "m1", "content": "重复内容甲乙丙", "role": "user", "timestamp": 1 }),
    );
    // 直接往侧车里塞一条重复行（模拟历史 bug 留下的形态）
    let tokenized = codem_db::fts::tokenize("重复内容甲乙丙");
    engine
        .search_engine()
        .unwrap()
        .write_tx(|tx| {
            tx.execute(
                "INSERT INTO session_fts (session_id, message_id, content, role, timestamp) \
                 VALUES ('s1', 'm1', ?1, 'user', 1)",
                rusqlite::params![tokenized],
            )
            .map_err(DbError::from)?;
            Ok(())
        })
        .unwrap();

    let hit = call(&engine, "fts.search", json!({ "session_id": "s1", "query": "重复内容" }));
    let items = hit["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "两条重复 FTS 行必须分别成条（不按 message_id 去重）：{hit}");
    assert!(items.iter().all(|i| i["message_id"] == json!("m1")));
    assert!(
        items.iter().all(|i| i["content"] == json!("重复内容甲乙丙")),
        "两条都要补上真实正文：{hit}"
    );

    // 全库重建把重复行收敛回一行（与单文件版同一语义）
    let rb = call(&engine, "rebuild_fts", json!({}));
    assert_eq!(rb["indexed"], json!(1), "重复行要被收敛：{rb}");
    assert_eq!(search_fts_rows(&engine), 1);
}

// ========== 6. 孤儿行：正文 "" / 标题 null（与单文件版一致） ==========

#[test]
fn orphan_fts_rows_report_empty_content_and_null_title() {
    let dir = tmpdir();
    let engine = open_split(&dir);
    seed(&engine, "s1", "会话一", &[("m1", "会被删掉的正文甲乙", 1)]);
    call(
        &engine,
        "fts.upsert",
        json!({ "session_id": "s1", "message_id": "m1", "content": "会被删掉的正文甲乙", "role": "user", "timestamp": 1 }),
    );

    // ① 索引里有、messages 里没有 ⇒ content ""（不是 null），标题仍能取到
    call(&engine, "messages.delete", json!({ "ids": ["m1"] }));
    let hit = call(&engine, "fts.search", json!({ "session_id": "s1", "query": "正文甲乙" }));
    let item = &hit["items"][0];
    assert_eq!(item["message_id"], json!("m1"));
    assert_eq!(item["content"], json!(""), "缺失消息的正文必须是空串：{hit}");
    assert_eq!(item["session_title"], json!("会话一"));

    // ② 会话也不存在 ⇒ session_title null（不是空串）
    let tokenized = codem_db::fts::tokenize("幽灵会话里的内容");
    engine
        .search_engine()
        .unwrap()
        .write_tx(|tx| {
            tx.execute(
                "INSERT INTO session_fts (session_id, message_id, content, role, timestamp) \
                 VALUES ('no-such-session', 'ghost', ?1, 'user', 2)",
                rusqlite::params![tokenized],
            )
            .map_err(DbError::from)?;
            Ok(())
        })
        .unwrap();
    let hit = call(&engine, "fts.search", json!({ "query": "幽灵会话" }));
    let item = &hit["items"][0];
    assert_eq!(item["content"], json!(""));
    assert_eq!(item["session_title"], Value::Null, "缺失会话的标题必须是 null：{hit}");
}

// ========== 7. 侧车损坏/缺失/打不开：主库永不受损 ==========

#[test]
fn corrupt_search_sidecar_is_backed_up_and_main_stays_intact() {
    let dir = tmpdir();
    // 老库（主库）里放真实数据
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "主库里的要害数据", 1)]);
        let _ = engine.checkpoint();
    }
    // 造一个"看起来像 SQLite、实际坏掉"的侧车（与 engine_tests 的手法一致）
    std::fs::create_dir_all(search_path(&dir).parent().unwrap()).unwrap();
    let mut bytes = Vec::from(&b"SQLite format 3\0"[..]);
    bytes.extend(std::iter::repeat(0x7au8).take(4096));
    std::fs::write(search_path(&dir), &bytes).unwrap();

    let (engine, recovery) =
        Engine::open_with_search_recovery(main_path(&dir), search_path(&dir))
            .expect("侧车损坏不该让整体打开失败");
    let backup = recovery.search.expect("侧车损坏必须留下备份路径");
    assert!(backup.exists(), "备份文件必须真的存在：{}", backup.display());
    assert_eq!(recovery.main, None, "主库没坏，不该报主库恢复");
    assert_eq!(
        std::fs::metadata(&backup).unwrap().len(),
        bytes.len() as u64,
        "备份必须与坏文件同内容（改名，不改写）"
    );

    let h = engine.health().unwrap();
    assert_eq!(h.fts_engine, "search");
    assert_eq!(
        h.search_recovered_from.as_deref().map(|p| p.contains("corrupt")).unwrap_or(false),
        true,
        "health 必须报出侧车恢复这件事：{h:?}"
    );
    // 主库数据一条不少
    let list = call(&engine, "messages.list", json!({ "session_id": "s1", "limit": 10, "include_hidden": false }));
    assert_eq!(list["items"][0]["content"], json!("主库里的要害数据"));
    // 侧车重建后仍可工作
    call(&engine, "rebuild_fts", json!({}));
    assert_eq!(search_fts_rows(&engine), 1);
}

#[test]
fn missing_search_file_is_created_without_a_recovery_report() {
    let dir = tmpdir();
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "内容", 1)]);
    }
    assert!(!search_path(&dir).exists());
    let (engine, recovery) =
        Engine::open_with_search_recovery(main_path(&dir), search_path(&dir)).unwrap();
    assert_eq!(recovery.main, None);
    assert_eq!(recovery.search, None, "首次建侧车不是损坏恢复");
    assert_eq!(engine.health().unwrap().fts_engine, "search");
}

#[test]
fn unusable_search_path_never_touches_main_and_main_still_opens() {
    let dir = tmpdir();
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "侧车打不开也要能读", 1)]);
        let _ = engine.checkpoint();
    }
    // 侧车路径是个目录 ⇒ Connection::open 必然失败（不是损坏，是 IO/CannotOpen）
    std::fs::create_dir_all(search_path(&dir)).unwrap();
    let err = match Engine::open_with_search(main_path(&dir), search_path(&dir)) {
        Ok(_) => panic!("侧车路径不可用时必须报错，而不是静默降级"),
        Err(e) => e,
    };
    assert!(
        format!("{err}").contains("搜索索引库打开失败"),
        "错误必须指出是侧车的问题：{err}"
    );

    // 主库文件完好：用单文件形态重新打开，数据还在
    let engine = Engine::open(main_path(&dir)).unwrap();
    assert!(main_has_fts_table(&engine), "主库仍是单文件形态（回滚形态）");
    let list = call(&engine, "messages.list", json!({ "session_id": "s1", "limit": 10, "include_hidden": false }));
    assert_eq!(list["items"][0]["content"], json!("侧车打不开也要能读"));
}

// ========== 8. 回滚形态：六条命令全部走主库 ==========

#[test]
fn single_file_mode_routes_every_fts_command_to_main() {
    let dir = tmpdir();
    let engine = Engine::open(main_path(&dir)).unwrap();
    seed(&engine, "s1", "会话一", &[("m1", "回滚形态的索引", 1)]);

    assert!(engine.search_engine().is_none());
    assert_eq!(engine.health().unwrap().fts_engine, "main");

    call(
        &engine,
        "fts.upsert",
        json!({ "session_id": "s1", "message_id": "m1", "content": "回滚形态的索引", "role": "user", "timestamp": 1 }),
    );
    assert_eq!(main_fts_rows(&engine), 1, "单文件形态必须写主库 session_fts");

    let hit = call(&engine, "fts.search", json!({ "session_id": "s1", "query": "回滚形态" }));
    assert_eq!(hit["items"].as_array().unwrap().len(), 1);

    // search.health 在单文件形态下**不报错**，而是如实回答 mode:main
    let sh = call(&engine, "search.health", json!({}));
    assert_eq!(sh["mode"], json!("main"));
    assert_eq!(sh["engine"], json!("main"));

    // backfill 在单文件形态下无事可做（不是错误）
    let bf = call(&engine, "search.backfill", json!({}));
    assert_eq!(bf["mode"], json!("main"));
    assert_eq!(bf["skipped"], json!(true));
    assert_eq!(bf["done"], json!(true));

    let _ = call(&engine, "fts.delete_session", json!({ "session_id": "s1" }));
    assert_eq!(main_fts_rows(&engine), 0);
}

// ========== 10. CLI：`--search-db` 是显式开关，缺省仍是单文件 ==========

/// 跑一次 `codem-db-cli`，返回退出码 + stdout 的 JSON（协议：stdout 只有一行 JSON）。
fn run_cli(
    bin: &str,
    db: &std::path::Path,
    search: Option<&std::path::Path>,
    args: &[&str],
) -> (i32, Value) {
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("--db").arg(db);
    if let Some(s) = search {
        cmd.arg("--search-db").arg(s);
    }
    cmd.args(args);
    let out = cmd.output().expect("必须能启动 codem-db-cli");
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let v: Value = serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("CLI stdout 不是 JSON（{e}）：{text}"));
    (out.status.code().unwrap_or(-1), v)
}

#[test]
fn cli_search_db_flag_enables_split_and_absent_keeps_single_file() {
    let dir = tmpdir();
    let bin = env!("CARGO_BIN_EXE_codem-db-cli");
    // 先用库 API 建主库数据（等价于升级前的老库）
    {
        let engine = Engine::open(main_path(&dir)).unwrap();
        seed(&engine, "s1", "会话一", &[("m1", "CLI 拆分开关", 1)]);
        let _ = engine.checkpoint();
    }

    // ① 不传 --search-db → 单文件形态（与拆分前一致）
    let (code, health) = run_cli(bin, &main_path(&dir), None, &["health"]);
    assert_eq!(code, 0, "health 应成功：{health}");
    assert_eq!(health["ok"], json!(true));
    assert_eq!(
        health["health"]["fts_engine"], json!("main"),
        "不传 --search-db 必须是单文件形态：{health}"
    );

    // ② 传 --search-db → 拆分形态，重建写进侧车
    let (code, health) = run_cli(bin, &main_path(&dir), Some(&search_path(&dir)), &["health"]);
    assert_eq!(code, 0, "拆分 health 应成功：{health}");
    assert_eq!(health["health"]["fts_engine"], json!("search"), "{health}");
    assert!(
        health["health"]["search_path"]
            .as_str()
            .map(|p| p.contains("search"))
            .unwrap_or(false),
        "health 必须报出侧车路径：{health}"
    );

    let (code, rebuilt) = run_cli(
        bin,
        &main_path(&dir),
        Some(&search_path(&dir)),
        &["invoke", "fts.rebuild", r#"{"session_id":"s1"}"#],
    );
    assert_eq!(code, 0, "拆分下的 fts.rebuild 应成功：{rebuilt}");
    assert_eq!(rebuilt["result"]["added"], json!(1), "{rebuilt}");

    // 侧车真的有一行；主库那张表（步骤 ① 以单文件形态打开时被建出来的）**一行都没写**。
    // 用只读裸连接核对，避免"检查动作本身又去建表"。
    let sidecar = codem_db::search::SearchEngine::open(search_path(&dir)).unwrap();
    let rows: i64 = sidecar
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get(0))
                .map_err(DbError::from)
        })
        .unwrap();
    assert_eq!(rows, 1);
    let raw = rusqlite::Connection::open_with_flags(
        main_path(&dir),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let main_rows: i64 = raw
        .query_row("SELECT COUNT(*) FROM session_fts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        main_rows, 0,
        "拆分形态的重建不许往主库冻结表写行（否则回滚后会读到一份半新半旧的索引）"
    );

    // ③ --search-db 缺路径 → 结构化错误（不是 panic / 不是静默忽略）
    let out = std::process::Command::new(bin)
        .arg("--db")
        .arg(main_path(&dir))
        .arg("--search-db")
        .output()
        .expect("必须能启动 codem-db-cli");
    assert_eq!(out.status.code(), Some(1));
    let v: Value = serde_json::from_slice(&out.stdout).expect("stdout 必须是 JSON");
    assert_eq!(v["ok"], json!(false));
    assert!(
        v["error"]["message"].as_str().unwrap_or("").contains("--search-db"),
        "错误必须指出缺的是什么：{v}"
    );
}

// ========== 9. 并发：主库读 + 搜索库写不许死锁 ==========

#[test]
fn concurrent_fts_writes_reads_and_rebuilds_do_not_deadlock() {
    let dir = tmpdir();
    let (engine, _recovery) =
        Engine::open_with_search_recovery(main_path(&dir), search_path(&dir)).unwrap();
    for sid in ["s0", "s1"] {
        seed(&engine, sid, "并发会话", &[]);
    }
    let engine = Arc::new(engine);

    let (tx, rx) = mpsc::channel::<(usize, Result<(), DbError>)>();
    let mut handles = Vec::new();
    for t in 0..4usize {
        let engine = Arc::clone(&engine);
        let tx = tx.clone();
        handles.push(std::thread::spawn(move || {
            let mut outcome: Result<(), DbError> = Ok(());
            for i in 0..20i64 {
                let sid = format!("s{}", t % 2);
                let mid = format!("m-{t}-{i}");
                let body = format!("并发内容 {t} {i}");
                let step = (|| -> Result<(), DbError> {
                    // 先写消息（主库），再写索引（侧车）—— 与渲染侧顺序一致
                    dispatch(
                        &engine,
                        "messages.create",
                        &json!({ "id": mid, "session_id": sid, "role": "user", "content": body, "timestamp": i }),
                    )?;
                    dispatch(
                        &engine,
                        "fts.upsert",
                        &json!({ "session_id": sid, "message_id": mid, "content": body, "role": "user", "timestamp": i }),
                    )?;
                    dispatch(&engine, "fts.search", &json!({ "query": "并发内容" }))?;
                    dispatch(&engine, "fts.rebuild", &json!({ "session_id": sid }))?;
                    dispatch(&engine, "rebuild_fts", &json!({}))?;
                    dispatch(&engine, "search.backfill", &json!({ "limit": 2 }))?;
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
            .recv_timeout(Duration::from_secs(90))
            .expect("并发 FTS 疑似死锁：90 秒内没有线程完成（锁纪律被破坏？）");
        outcome.unwrap_or_else(|e| panic!("线程 {t} 失败：{e}"));
    }
    for h in handles {
        h.join().unwrap();
    }
    // 收尾仍是可用状态
    let h = engine.health().unwrap();
    assert_eq!(h.fts_engine, "search");
    assert!(engine.integrity_check().unwrap().ok);
}
