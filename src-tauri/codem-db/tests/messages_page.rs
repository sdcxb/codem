//! `messages.page`（WS2 keyset 分页）的验收测试。
//!
//! 这些用例直接驱动生产实现（`dispatch` → `repo::messages_page`），
//! 守的是**契约**而不只是某条 SQL：页内升序、游标不重不漏、hidden / tool_calls 过滤、
//! 字节预算至少保留一行、`total` 与过滤条件一致。
//!
//! 为什么用独立的集成测试文件而不是塞进 `engine_tests.rs`：
//! 这里需要造 >16 MiB 的单行（字节预算判据）与多页游标链，集中在一个文件里
//! 更容易看出"这一组守的是分页契约"；`engine_tests.rs` 已经很大，不再加长它。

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

fn create_session(engine: &Engine, session_id: &str) {
    call(engine, "sessions.upsert", json!({ "id": session_id }));
}

fn create_message(engine: &Engine, session_id: &str, id: &str, timestamp: i64, content: &str) {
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

fn create_messages(engine: &Engine, session_id: &str, rows: &[(String, i64)]) {
    let items: Vec<Value> = rows
        .iter()
        .map(|(id, timestamp)| {
            json!({
                "id": id,
                "session_id": session_id,
                "role": "user",
                "content": format!("消息 {id}"),
                "timestamp": timestamp,
            })
        })
        .collect();
    call(engine, "messages.create_many", json!({ "items": items }));
}

fn page(engine: &Engine, params: Value) -> Value {
    call(engine, "messages.page", params)
}

fn item_ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .map(|m| m["id"].as_str().expect("每行必须有 id").to_string())
        .collect()
}

fn item_timestamps(page: &Value) -> Vec<i64> {
    page["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .map(|m| m["timestamp"].as_i64().expect("每行必须有 timestamp"))
        .collect()
}

/// 25 条消息的首屏：只回**最新**的一窗，按时间升序；`has_more` 与 `oldest_timestamp`
/// 必须能让调用方直接接着往前翻。
#[test]
fn page_returns_newest_window_in_ascending_order() {
    let (_d, engine) = temp_engine("page-order");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..25).map(|i| (format!("m{i:03}"), 1000 + i)).collect();
    create_messages(&engine, "s1", &rows);

    let first = page(
        &engine,
        json!({ "session_id": "s1", "limit": 10, "include_hidden": false }),
    );
    let ids = item_ids(&first);
    assert_eq!(
        ids,
        vec!["m015", "m016", "m017", "m018", "m019", "m020", "m021", "m022", "m023", "m024"],
        "首屏必须是**最新** 10 条，且按 timestamp 升序（与 messages.list 的返回顺序一致）"
    );
    let timestamps = item_timestamps(&first);
    assert!(
        timestamps.windows(2).all(|w| w[0] < w[1]),
        "页内必须严格按时间升序：{timestamps:?}"
    );
    assert_eq!(
        first["has_more"],
        json!(true),
        "更旧的 15 条还在，必须 has_more=true"
    );
    assert_eq!(
        first["oldest_timestamp"],
        json!(1015),
        "oldest_timestamp 是本页最旧那一行的时间（下一游标的 before_timestamp）"
    );
    assert_eq!(
        first["total"],
        json!(25),
        "total 是整个会话的行数，不是本页行数"
    );
}

/// 沿 `(timestamp, id)` 游标一路往前翻：不重复、不跳过，并且最后一页如实收敛。
#[test]
fn cursor_pages_backwards_without_duplicates_or_gaps() {
    let (_d, engine) = temp_engine("page-cursor");
    create_session(&engine, "s1");
    let expected: Vec<String> = (0..25).map(|i| format!("m{i:03}")).collect();
    let rows: Vec<(String, i64)> = expected
        .iter()
        .enumerate()
        .map(|(i, id)| (id.clone(), 1000 + i as i64))
        .collect();
    create_messages(&engine, "s1", &rows);

    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<(i64, String)> = None;
    let mut rounds = 0;
    loop {
        rounds += 1;
        assert!(rounds <= 10, "翻页没有收敛（疑似游标不推进）");
        let mut params = json!({ "session_id": "s1", "limit": 7, "include_hidden": false });
        if let Some((timestamp, id)) = &cursor {
            params["before_timestamp"] = json!(timestamp);
            params["before_id"] = json!(id);
        }
        let res = page(&engine, params);
        let ids = item_ids(&res);
        assert!(!ids.is_empty(), "只要 has_more=true，就不允许返回空页");
        let timestamps = item_timestamps(&res);
        assert!(
            timestamps.windows(2).all(|w| w[0] <= w[1]),
            "页内必须按时间升序：{timestamps:?}"
        );
        assert_eq!(
            res["oldest_timestamp"],
            json!(timestamps[0]),
            "oldest_timestamp 必须等于本页最旧一行（游标从它继续）"
        );
        seen.extend(ids);
        if res["has_more"] != json!(true) {
            assert_eq!(res["has_more"], json!(false));
            break;
        }
        let oldest = res["items"].as_array().unwrap().first().expect("非空页");
        cursor = Some((
            oldest["timestamp"].as_i64().unwrap(),
            oldest["id"].as_str().unwrap().to_string(),
        ));
    }

    assert_eq!(seen.len(), 25, "翻页必须覆盖全部 25 条：{seen:?}");
    let mut sorted = seen.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), 25, "翻页不得重复：{seen:?}");
    assert_eq!(sorted, expected, "翻页不得跳过任何消息");
}

/// 时间戳相同的一批消息：`(timestamp, id)` 的第二列必须真的参与比较 ——
/// 否则同一毫秒内的行会重复或永久漏掉（keyset 分页最典型的缺陷）。
#[test]
fn cursor_tie_breaks_equal_timestamps_by_id() {
    let (_d, engine) = temp_engine("page-tie");
    create_session(&engine, "s1");
    let ids = ["a", "b", "c", "d", "e"];
    create_messages(
        &engine,
        "s1",
        &ids.iter()
            .map(|id| (format!("m-{id}"), 5000))
            .collect::<Vec<_>>(),
    );

    let first = page(
        &engine,
        json!({ "session_id": "s1", "limit": 2, "include_hidden": false }),
    );
    assert_eq!(
        item_ids(&first),
        vec!["m-d", "m-e"],
        "同一时间戳内按 id 升序返回最新的一页（DESC 取后反转）"
    );
    assert_eq!(first["has_more"], json!(true));

    let second = page(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 2,
            "include_hidden": false,
            "before_timestamp": 5000,
            "before_id": "m-d",
        }),
    );
    assert_eq!(item_ids(&second), vec!["m-b", "m-c"]);
    assert_eq!(second["has_more"], json!(true));

    let third = page(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 2,
            "include_hidden": false,
            "before_timestamp": 5000,
            "before_id": "m-b",
        }),
    );
    assert_eq!(item_ids(&third), vec!["m-a"]);
    assert_eq!(third["has_more"], json!(false), "已经到了最旧一行");
}

/// `include_hidden` 是**必填**的可见性声明（与 `messages.list` 同一约定）：
/// `false` 只返回可见行且 `total` = 可见行数；`true` 返回全部行且 `total` = 全部行数。
/// 缺参数必须报错，不能替调用方猜"默认只看可见"（历史面板会因此静默少行）。
#[test]
fn include_hidden_is_required_and_total_matches_filter() {
    let (_d, engine) = temp_engine("page-hidden");
    create_session(&engine, "s1");
    create_message(&engine, "s1", "v1", 1, "可见 1");
    create_message(&engine, "s1", "v2", 2, "可见 2");
    create_message(&engine, "s1", "h1", 3, "隐藏 1");
    create_message(&engine, "s1", "h2", 4, "隐藏 2");
    call(
        &engine,
        "messages.update",
        json!({ "id": "h1", "hidden": 1 }),
    );
    call(
        &engine,
        "messages.update",
        json!({ "id": "h2", "hidden": 1 }),
    );

    // 缺 include_hidden：参数错误（与 messages.list 逐字一致），不是"默认可见"
    let missing = dispatch(
        &engine,
        "messages.page",
        &json!({ "session_id": "s1", "limit": 10 }),
    )
    .unwrap_err();
    assert!(
        missing.message.contains("include_hidden"),
        "include_hidden 必填：{}",
        missing.to_line()
    );

    // include_hidden=false：只有可见行，total = 可见数（不是全量 4，也不是本页行数）
    let visible_only = page(
        &engine,
        json!({ "session_id": "s1", "limit": 10, "include_hidden": false }),
    );
    assert_eq!(item_ids(&visible_only), vec!["v1", "v2"]);
    assert_eq!(
        visible_only["total"],
        json!(2),
        "include_hidden=false 时 total 必须是可见行数"
    );

    // include_hidden=true：全部行（含隐藏），total = 全部行数
    let with_hidden = page(
        &engine,
        json!({ "session_id": "s1", "limit": 10, "include_hidden": true }),
    );
    assert_eq!(item_ids(&with_hidden), vec!["v1", "v2", "h1", "h2"]);
    assert_eq!(
        with_hidden["total"],
        json!(4),
        "include_hidden=true 时 total 必须是全部行数"
    );
    let hidden_flags: Vec<i64> = with_hidden["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["hidden"].as_i64().unwrap())
        .collect();
    assert_eq!(hidden_flags, vec![0, 0, 1, 1], "hidden 列必须随页返回");
}

/// `total` 是**整个会话**按同一过滤条件的计数：不随 limit 变小，也不随游标变化。
#[test]
fn total_tracks_include_hidden_and_not_page_size() {
    let (_d, engine) = temp_engine("page-total");
    create_session(&engine, "s1");
    for i in 0..5 {
        create_message(&engine, "s1", &format!("m{i}"), 100 + i, "x");
    }
    call(
        &engine,
        "messages.update",
        json!({ "id": "m0", "hidden": 1 }),
    );

    let first = page(
        &engine,
        json!({ "session_id": "s1", "limit": 2, "include_hidden": false }),
    );
    assert_eq!(first["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        first["total"],
        json!(4),
        "include_hidden=false：5 条里 1 条隐藏 → total 是可见行数 4"
    );

    let second = page(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 2,
            "include_hidden": false,
            "before_timestamp": first["oldest_timestamp"],
            "before_id": first["items"][0]["id"],
        }),
    );
    assert_eq!(
        second["total"],
        json!(4),
        "total 是整个会话的计数，不随翻页变化"
    );

    let with_hidden = page(
        &engine,
        json!({ "session_id": "s1", "limit": 2, "include_hidden": true }),
    );
    assert_eq!(with_hidden["total"], json!(5));

    // 空会话：total=0、oldest_timestamp=null（不是 undefined / 缺键）
    create_session(&engine, "empty");
    let empty = page(
        &engine,
        json!({ "session_id": "empty", "limit": 10, "include_hidden": false }),
    );
    assert_eq!(empty["items"], json!([]));
    assert_eq!(empty["has_more"], json!(false));
    assert_eq!(empty["oldest_timestamp"], Value::Null);
    assert_eq!(empty["total"], json!(0));
}

/// 单行就超过 16 MiB 字节预算时：页**至少保留一行**，`has_more=true`，
/// 且用这一行作为游标能继续往前翻 —— 不能出现"永远空页"的死循环。
#[test]
fn byte_cap_keeps_one_row_and_page_advances() {
    let (_d, engine) = temp_engine("page-bytes");
    create_session(&engine, "s1");
    // 17 MiB 的正文：序列化后的单行 > MAX_BYTES_PER_QUERY（16 MiB）
    let big = "x".repeat(17 * 1024 * 1024);
    create_message(&engine, "s1", "big", 2000, &big);
    create_message(&engine, "s1", "small-old", 1000, "旧的小消息");

    let first = page(
        &engine,
        json!({ "session_id": "s1", "limit": 10, "include_hidden": false }),
    );
    assert_eq!(
        item_ids(&first),
        vec!["big"],
        "字节预算只能截掉更旧的行，不能把最新一行也截掉"
    );
    assert_eq!(
        first["has_more"],
        json!(true),
        "被字节预算截断时必须 has_more=true（否则更旧的历史静默消失）"
    );
    assert_eq!(first["oldest_timestamp"], json!(2000));
    assert_eq!(first["total"], json!(2));

    let second = page(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "before_timestamp": 2000,
            "before_id": "big",
        }),
    );
    assert_eq!(
        item_ids(&second),
        vec!["small-old"],
        "用超预算那一行当游标必须能继续推进（不出现空页死循环）"
    );
    assert_eq!(second["has_more"], json!(false));
    assert_eq!(second["oldest_timestamp"], json!(1000));
}

/// `include_tool_calls` 默认关闭；显式开启时按消息挂上工具调用（形状与
/// `tool_calls.list` 逐字段一致，args/metadata 是 JSON 文本）。
#[test]
fn include_tool_calls_is_opt_in() {
    let (_d, engine) = temp_engine("page-tools");
    create_session(&engine, "s1");
    create_message(&engine, "s1", "m1", 1, "带工具调用的消息");
    call(
        &engine,
        "tool_calls.replace",
        json!({
            "message_id": "m1",
            "tool_calls": [
                { "id": "tc-b", "tool": "bash", "args": { "command": "ls" }, "result": "ok", "status": "done" },
                { "id": "tc-a", "tool": "read", "args": { "path": "a.txt" } }
            ]
        }),
    );

    let plain = page(
        &engine,
        json!({ "session_id": "s1", "limit": 10, "include_hidden": false }),
    );
    assert!(
        plain["items"][0].get("tool_calls").is_none(),
        "默认不返回 tool_calls（工具结果可能是整页最大的字段）"
    );

    let with_tools = page(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "include_tool_calls": true,
        }),
    );
    let calls = with_tools["items"][0]["tool_calls"]
        .as_array()
        .expect("include_tool_calls=true 必须给数组");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["id"], json!("tc-a"), "工具调用按 id 升序");
    assert_eq!(calls[1]["id"], json!("tc-b"));
    let args: Value = serde_json::from_str(calls[0]["args"].as_str().unwrap()).unwrap();
    assert_eq!(
        args,
        json!({ "path": "a.txt" }),
        "args 是 JSON 文本（与 tool_calls.list 同形状）"
    );
    assert_eq!(calls[0]["result"], Value::Null);
    assert_eq!(
        calls[0]["status"],
        json!("running"),
        "缺省 status 与写入语义一致"
    );
}

/// 参数边界要**报错**而不是悄悄夹取/猜游标：
/// limit 必须在 1..=500，游标的两个字段必须成对出现。
#[test]
fn rejects_out_of_range_limit_and_half_cursor() {
    let (_d, engine) = temp_engine("page-params");
    create_session(&engine, "s1");
    create_message(&engine, "s1", "m1", 1, "x");

    for params in [
        json!({ "session_id": "s1", "include_hidden": false }),
        json!({ "session_id": "s1", "limit": 0, "include_hidden": false }),
        json!({ "session_id": "s1", "limit": 501, "include_hidden": false }),
        json!({ "session_id": "s1", "limit": -1, "include_hidden": false }),
    ] {
        let err = dispatch(&engine, "messages.page", &params).unwrap_err();
        assert!(
            err.message.contains("limit"),
            "limit 越界/缺失必须报参数错误，实际：{}",
            err.to_line()
        );
    }

    let only_ts = dispatch(
        &engine,
        "messages.page",
        &json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "before_timestamp": 1,
        }),
    )
    .unwrap_err();
    assert!(
        only_ts.message.contains("before_id"),
        "只给时间戳必须报错（复合游标不能猜边界）：{}",
        only_ts.to_line()
    );

    let only_id = dispatch(
        &engine,
        "messages.page",
        &json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "before_id": "m1",
        }),
    )
    .unwrap_err();
    assert!(
        only_id.message.contains("before_timestamp"),
        "只给 id 必须报错：{}",
        only_id.to_line()
    );

    // 合法上限 500 不该被拒绝（空会话返回空页）
    let max_limit = page(
        &engine,
        json!({ "session_id": "s1", "limit": 500, "include_hidden": false }),
    );
    assert_eq!(max_limit["has_more"], json!(false));
}
