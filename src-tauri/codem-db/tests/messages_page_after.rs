//! `messages.page_after` 的验收测试 —— 「点导航轨道上的未加载 turn」时，
//! 以目标为起点**向新的方向**取一页，替换主对话窗口。
//!
//! ## 为什么不扩展 `messages.page`
//!
//! `messages.page` 的契约是「从新往旧翻」（`(timestamp,id) < 游标`、`DESC` 取后反转），
//! 已有十多条判据与三处调用方依赖这一语义。往它身上加「方向」参数，会让同一个命令
//! 有两套 `has_more` 含义（更旧 / 更新）—— 调用方传错一个布尔就静默读反。
//! 所以新开一条命令，`has_more` 在这里**只**表示「更新的方向还有」。
//!
//! ## 判据（`PA-n`）
//!
//! | # | 守的是什么 |
//! |---|---|
//! | PA-1 | `inclusive=true`：第一行就是游标行；之后按时间升序取 `limit` 条；`has_more` 指更新方向 |
//! | PA-2 | `inclusive=false`：游标行不出现（续翻用） |
//! | PA-3 | 同毫秒多条：靠 id 推进，不重不漏；沿游标续翻覆盖到最新一行 |
//! | PA-4 | `include_hidden=false` 排除隐藏行；会话隔离 |
//! | PA-5 | 参数契约：游标必填（两项都要）、`limit` 严格 1..=500、缺 `include_hidden` 报 missing |
//! | PA-6 | 字节预算截断的是**更新那一端**：游标行一定保留（不会因为后面有大行而丢掉目标） |
//!
//! ## 变异自证
//!
//! - `>=` 换成 `>`（忽略 inclusive）⇒ PA-1 红；
//! - `ORDER BY ... ASC` 换成 `DESC` ⇒ PA-1 红（取到的是最新的一窗而不是游标之后）；
//! - 去掉 id 参与比较 ⇒ PA-3 红；
//! - 去掉 `hidden = 0` ⇒ PA-4 红；
//! - 字节截断先反转再截 ⇒ PA-6 红。

use codem_db::{dispatch, Engine};
use serde_json::{json, Value};

fn temp_engine(name: &str) -> (tempfile::TempDir, Engine) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join(format!("{name}.bin"));
    let engine = Engine::open(&path).expect("open engine");
    (dir, engine)
}

fn call(engine: &Engine, cmd: &str, params: Value) -> Value {
    dispatch(engine, cmd, &params).unwrap_or_else(|e| panic!("{cmd} 失败：{}", e.to_line()))
}

fn create_msg(engine: &Engine, session_id: &str, id: &str, timestamp: i64, content: &str) {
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

fn ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .map(|m| m["id"].as_str().expect("id").to_string())
        .collect()
}

fn seed(engine: &Engine, n: usize) {
    call(engine, "sessions.upsert", json!({ "id": "s1" }));
    for i in 0..n {
        create_msg(engine, "s1", &format!("m{i:03}"), 1_000 + i as i64, &format!("第 {i} 条"));
    }
}

/// PA-1：inclusive 时第一行是游标行，升序，`has_more` 指更新方向。
#[test]
fn pa1_inclusive_starts_at_cursor_and_ascends() {
    let (_d, engine) = temp_engine("pa1");
    seed(&engine, 30);
    let page = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 5, "include_hidden": false,
            "after_timestamp": 1_010, "after_id": "m010", "inclusive": true,
        }),
    );
    assert_eq!(ids(&page), vec!["m010", "m011", "m012", "m013", "m014"]);
    assert_eq!(page["has_more"], json!(true), "m015..m029 还在更新方向");
    assert_eq!(page["newest_timestamp"], json!(1_014), "newest_timestamp = 本页最新一行（续翻游标）");

    let tail = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 50, "include_hidden": false,
            "after_timestamp": 1_025, "after_id": "m025", "inclusive": true,
        }),
    );
    assert_eq!(ids(&tail), vec!["m025", "m026", "m027", "m028", "m029"]);
    assert_eq!(tail["has_more"], json!(false), "已到最新一行");
}

/// PA-2：非 inclusive 时游标行不出现。
#[test]
fn pa2_exclusive_skips_cursor_row() {
    let (_d, engine) = temp_engine("pa2");
    seed(&engine, 10);
    let page = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 3, "include_hidden": false,
            "after_timestamp": 1_004, "after_id": "m004",
        }),
    );
    assert_eq!(ids(&page), vec!["m005", "m006", "m007"], "缺省 inclusive=false：游标行不重复返回");
}

/// PA-3：同毫秒多条靠 id 推进，续翻覆盖到最新。
#[test]
fn pa3_same_millisecond_rows_advance_by_id() {
    let (_d, engine) = temp_engine("pa3");
    call(&engine, "sessions.upsert", json!({ "id": "s1" }));
    for c in ["a", "b", "c", "d", "e", "f", "g"] {
        create_msg(&engine, "s1", &format!("x-{c}"), 5_000, c);
    }
    let mut seen: Vec<String> = Vec::new();
    let mut cursor = (5_000_i64, "x-b".to_string());
    let mut inclusive = true;
    for _ in 0..10 {
        let page = call(
            &engine,
            "messages.page_after",
            json!({
                "session_id": "s1", "limit": 2, "include_hidden": false,
                "after_timestamp": cursor.0, "after_id": cursor.1, "inclusive": inclusive,
            }),
        );
        let got = ids(&page);
        if let Some(last) = got.last() {
            cursor = (5_000, last.clone());
        }
        seen.extend(got);
        inclusive = false;
        if page["has_more"] != json!(true) {
            break;
        }
    }
    assert_eq!(seen, vec!["x-b", "x-c", "x-d", "x-e", "x-f", "x-g"], "不重不漏：{seen:?}");
}

/// PA-4：隐藏行排除 + 会话隔离。
#[test]
fn pa4_hidden_and_session_scoping() {
    let (_d, engine) = temp_engine("pa4");
    seed(&engine, 6);
    call(&engine, "sessions.upsert", json!({ "id": "s2" }));
    create_msg(&engine, "s2", "other", 1_002, "别的会话");
    call(&engine, "messages.update", json!({ "id": "m003", "hidden": 1 }));

    let visible = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 10, "include_hidden": false,
            "after_timestamp": 1_001, "after_id": "m001", "inclusive": true,
        }),
    );
    assert_eq!(ids(&visible), vec!["m001", "m002", "m004", "m005"]);

    let all = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 10, "include_hidden": true,
            "after_timestamp": 1_001, "after_id": "m001", "inclusive": true,
        }),
    );
    assert_eq!(ids(&all), vec!["m001", "m002", "m003", "m004", "m005"]);
}

/// PA-5：参数契约。
#[test]
fn pa5_parameter_contract() {
    let (_d, engine) = temp_engine("pa5");
    seed(&engine, 3);
    let bad = [
        json!({ "session_id": "s1", "limit": 5, "include_hidden": false }),
        json!({ "session_id": "s1", "limit": 5, "include_hidden": false, "after_timestamp": 1 }),
        json!({ "session_id": "s1", "limit": 5, "include_hidden": false, "after_id": "m0" }),
        json!({ "session_id": "s1", "limit": 0, "include_hidden": false, "after_timestamp": 1, "after_id": "m0" }),
        json!({ "session_id": "s1", "limit": 501, "include_hidden": false, "after_timestamp": 1, "after_id": "m0" }),
        json!({ "limit": 5, "include_hidden": false, "after_timestamp": 1, "after_id": "m0" }),
    ];
    for params in bad {
        assert!(
            dispatch(&engine, "messages.page_after", &params).is_err(),
            "必须报参数错误：{params}"
        );
    }
    let missing = dispatch(
        &engine,
        "messages.page_after",
        &json!({ "session_id": "s1", "limit": 5, "after_timestamp": 1, "after_id": "m0" }),
    )
    .expect_err("缺 include_hidden 必须报错");
    assert!(missing.to_line().contains("include_hidden"), "{}", missing.to_line());
}

/// PA-6：字节预算从**更新那一端**截断 —— 游标行（跳转目标）一定在页里。
#[test]
fn pa6_byte_budget_keeps_the_cursor_row() {
    let (_d, engine) = temp_engine("pa6");
    call(&engine, "sessions.upsert", json!({ "id": "s1" }));
    create_msg(&engine, "s1", "target", 1_000, "目标");
    // 三条各 ~7 MiB：总量超过 16 MiB 页字节预算
    let big = "y".repeat(7 * 1024 * 1024);
    for i in 0..3 {
        create_msg(&engine, "s1", &format!("big{i}"), 2_000 + i, &big);
    }
    let page = call(
        &engine,
        "messages.page_after",
        json!({
            "session_id": "s1", "limit": 10, "include_hidden": false,
            "after_timestamp": 1_000, "after_id": "target", "inclusive": true,
        }),
    );
    let got = ids(&page);
    assert_eq!(got.first().map(String::as_str), Some("target"), "跳转目标必须保留：{got:?}");
    assert!(got.len() < 4, "超字节预算必须截断：{got:?}");
    assert_eq!(page["has_more"], json!(true), "被截断时 has_more 必须为真（还能续翻）");
}
