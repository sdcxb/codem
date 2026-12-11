//! `events.page`（keyset 分页）与 `events.latest`（聚合）的验收测试。
//!
//! 这两条命令存在的唯一理由是：**事件读不再需要整会话 materialize**。
//! - `events.page`：调用方按 `after_seq` 一页页翻，页大小有硬契约（1..=500），
//!   游标只由"上一页最后一行的 seq"决定（并发插入/删除不跳行不重读）；
//! - `events.latest`：只回 `MAX(timestamp)/MAX(seq)/COUNT`，**一行事件都不回**
//!   （time-context 每轮只要一个时间戳，不该为此读整会话）。
//!
//! 判据用**真引擎**（`dispatch` → `repo`），不 mock SQL：分页契约的缺陷
//! （多取一行没截、游标 out-of-date、total 随页变化）只有真 SQL 才暴露得出来。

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

fn append_event(engine: &Engine, session_id: &str, ty: &str, timestamp: i64) {
    call(
        engine,
        "events.append",
        json!({
            "session_id": session_id,
            "event_type": ty,
            "payload": { "messageId": format!("m-{timestamp}") },
            "timestamp": timestamp,
        }),
    );
}

/// 2 万条事件 → 每页 500 → 40 页翻完：不重复、不跳过、行数上限严格。
#[test]
fn page_reads_20k_events_in_bounded_pages() {
    let (_d, engine) = temp_engine("events-20k");
    create_session(&engine, "s1");
    let total = 20_000usize;
    let events: Vec<Value> = (0..total)
        .map(|i| {
            json!({
                "type": "user_message",
                "payload": { "messageId": format!("m{i}"), "content": format!("第 {i} 条") },
                "timestamp": 1_000 + i as i64,
            })
        })
        .collect();
    call(
        &engine,
        "events.append_batch",
        json!({ "session_id": "s1", "events": events }),
    );

    let mut seen: Vec<i64> = Vec::new();
    let mut after_seq: Option<i64> = None;
    let mut rounds = 0usize;
    loop {
        rounds += 1;
        assert!(rounds <= 100, "翻页没有收敛（疑似游标不推进）");
        let mut params = json!({ "session_id": "s1", "limit": 500 });
        if let Some(after) = after_seq {
            params["after_seq"] = json!(after);
        }
        let page = call(&engine, "events.page", params);
        let items = page["items"].as_array().expect("items 必须是数组");
        assert!(!items.is_empty(), "只要 has_more=true 就不允许返回空页");
        assert!(items.len() <= 500, "单页绝不允许超过 500 行：{}", items.len());
        assert_eq!(
            page["total"], json!(total),
            "total 是整个会话的行数，不随游标/页大小变化"
        );
        let seqs: Vec<i64> = items
            .iter()
            .map(|e| e["seq"].as_i64().expect("每行必须有 seq"))
            .collect();
        assert!(
            seqs.windows(2).all(|w| w[0] < w[1]),
            "页内必须严格按 seq 升序：{seqs:?}"
        );
        assert_eq!(
            page["next_after_seq"],
            json!(seqs.last().copied()),
            "next_after_seq 必须是本页最后一行的 seq（下一页的游标）"
        );
        seen.extend(seqs.iter().copied());
        if page["has_more"] != json!(true) {
            assert_eq!(page["has_more"], json!(false));
            break;
        }
        after_seq = Some(*seqs.last().expect("非空页"));
    }

    assert_eq!(rounds, 40, "2 万条 / 每页 500 = 40 页");
    assert_eq!(seen.len(), total, "翻页必须覆盖全部事件");
    let mut unique = seen.clone();
    unique.dedup();
    assert_eq!(unique.len(), total, "翻页不得重复");
    assert!(
        seen.windows(2).all(|w| w[0] < w[1]),
        "跨页也必须严格升序（keyset 游标语义）"
    );
}

/// `events.latest`：只回聚合，且 `event_types` 过滤必须真的进 SQL。
#[test]
fn latest_returns_max_timestamp_without_rows() {
    let (_d, engine) = temp_engine("events-latest");
    create_session(&engine, "s1");
    create_session(&engine, "empty");
    // 时间戳刻意与 seq 顺序不一致：证明 latest 是 MAX，不是"最后一行"
    append_event(&engine, "s1", "user_message", 100);
    append_event(&engine, "s1", "assistant_text", 900);
    append_event(&engine, "s1", "tool_result", 5_000);
    append_event(&engine, "s1", "tool_call", 9_000); // time-context 不关心的类型
    append_event(&engine, "s1", "user_message", 200);

    let all = call(&engine, "events.latest", json!({ "session_id": "s1" }));
    assert_eq!(
        all["max_timestamp"],
        json!(9_000),
        "不传 event_types ⇒ 全类型 MAX(timestamp)"
    );
    assert_eq!(all["count"], json!(5), "count 是过滤范围内的行数");
    assert!(
        all.get("items").is_none(),
        "events.latest 绝不回事件行（那正是它要消灭的整会话 materialize）"
    );

    let visible = call(
        &engine,
        "events.latest",
        json!({
            "session_id": "s1",
            "event_types": ["user_message", "assistant_text", "tool_result"],
        }),
    );
    assert_eq!(
        visible["max_timestamp"],
        json!(5_000),
        "过滤后不能把更晚的 tool_call 时间算成'上一条消息'"
    );
    assert_eq!(visible["count"], json!(4));

    let users_only = call(
        &engine,
        "events.latest",
        json!({ "session_id": "s1", "event_types": ["user_message"] }),
    );
    assert_eq!(users_only["max_timestamp"], json!(200));
    assert_eq!(users_only["count"], json!(2));

    let empty = call(&engine, "events.latest", json!({ "session_id": "empty" }));
    assert_eq!(
        empty["max_timestamp"],
        Value::Null,
        "空会话必须是 null（0 是合法时间戳，不能拿它冒充'没有'）"
    );
    assert_eq!(empty["max_seq"], json!(0));
    assert_eq!(empty["count"], json!(0));
}

/// 参数边界必须报错，不许静默夹取：limit 是硬契约，event_types 不许静默忽略。
#[test]
fn rejects_out_of_range_limit_and_bad_event_types() {
    let (_d, engine) = temp_engine("events-page-params");
    create_session(&engine, "s1");
    append_event(&engine, "s1", "user_message", 1);

    for params in [
        json!({ "session_id": "s1" }),                       // 缺 limit
        json!({ "session_id": "s1", "limit": 0 }),           // 下界
        json!({ "session_id": "s1", "limit": 501 }),         // 上界
        json!({ "session_id": "s1", "limit": -1 }),          // 负数
        json!({ "session_id": "s1", "limit": 10, "after_seq": -1 }),
    ] {
        let err = dispatch(&engine, "events.page", &params).unwrap_err();
        assert!(
            err.message.contains("limit") || err.message.contains("after_seq"),
            "越界参数必须报错：{}",
            err.to_line()
        );
    }

    // 合法上限 500 不该被拒绝
    let max_limit = call(
        &engine,
        "events.page",
        json!({ "session_id": "s1", "limit": 500 }),
    );
    assert_eq!(max_limit["has_more"], json!(false));

    for params in [
        json!({ "session_id": "s1", "event_types": "user_message" }),
        json!({ "session_id": "s1", "event_types": [] }),
        json!({ "session_id": "s1", "event_types": [1] }),
    ] {
        let err = dispatch(&engine, "events.latest", &params).unwrap_err();
        assert!(
            err.message.contains("event_types"),
            "event_types 形状不对必须报错：{}",
            err.to_line()
        );
    }
}

/// 单行超过 16 MiB 字节预算：页至少保留一行，`has_more=true`，游标必须能继续推进。
#[test]
fn page_byte_cap_keeps_one_row_and_cursor_advances() {
    let (_d, engine) = temp_engine("events-page-bytes");
    create_session(&engine, "s1");
    // 17 MiB 的 payload：序列化后的单行 > MAX_BYTES_PER_QUERY（16 MiB）
    let big = "x".repeat(17 * 1024 * 1024);
    call(
        &engine,
        "events.append",
        json!({
            "session_id": "s1",
            "event_type": "tool_result",
            "payload": { "messageId": "big", "result": big },
            "timestamp": 2_000,
        }),
    );
    append_event(&engine, "s1", "user_message", 1_000);

    let first = call(
        &engine,
        "events.page",
        json!({ "session_id": "s1", "limit": 10 }),
    );
    let first_items = first["items"].as_array().expect("items");
    assert_eq!(
        first_items.len(),
        1,
        "字节预算必须真的截断到一行（共享的 cap_by_bytes）"
    );
    assert_eq!(first_items[0]["type"], json!("tool_result"));
    assert_eq!(
        first["has_more"],
        json!(true),
        "被字节预算截断时必须 has_more=true（否则更旧的事件静默消失）"
    );
    assert_eq!(
        first["next_after_seq"],
        first_items[0]["seq"],
        "超预算那一行仍要能当游标（不出现空页死循环）"
    );

    let second = call(
        &engine,
        "events.page",
        json!({
            "session_id": "s1",
            "limit": 10,
            "after_seq": first["next_after_seq"],
        }),
    );
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["items"][0]["type"], json!("user_message"));
    assert_eq!(second["has_more"], json!(false));
}

/// `after_seq` 是**开区间**、`total` 是整个会话：两者一起保证"翻页不重不漏"。
#[test]
fn after_seq_is_exclusive_and_total_ignores_cursor() {
    let (_d, engine) = temp_engine("events-page-cursor");
    create_session(&engine, "s1");
    for i in 0..5 {
        append_event(&engine, "s1", "user_message", i);
    }
    let all = call(
        &engine,
        "events.page",
        json!({ "session_id": "s1", "limit": 10 }),
    );
    let seqs: Vec<i64> = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["seq"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs.len(), 5);

    let after_second = call(
        &engine,
        "events.page",
        json!({ "session_id": "s1", "limit": 10, "after_seq": seqs[1] }),
    );
    let rest: Vec<i64> = after_second["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["seq"].as_i64().unwrap())
        .collect();
    assert_eq!(
        rest,
        seqs[2..].to_vec(),
        "after_seq 必须排除游标那一行本身（开区间），否则翻页会重复"
    );
    assert_eq!(
        after_second["total"],
        json!(5),
        "total 是整会话计数，不随 after_seq 缩小"
    );

    // 空会话：items=[]、next_after_seq=null、total=0（不是缺键）
    create_session(&engine, "empty");
    let empty = call(
        &engine,
        "events.page",
        json!({ "session_id": "empty", "limit": 10 }),
    );
    assert_eq!(empty["items"], json!([]));
    assert_eq!(empty["has_more"], json!(false));
    assert_eq!(empty["next_after_seq"], Value::Null);
    assert_eq!(empty["total"], json!(0));
}
