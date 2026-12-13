//! `display_state.*`（会话级 DisplayView 事实）的契约测试。
//!
//! 守什么（每条都能变红）：
//! 1. 写进去的三态 + token + epoch 能原样读回，**重开库仍在**；
//! 2. 删会话时两张表都被外键级联删除；删除后回写**不会复活**状态行；
//! 3. `list_unknown` 只列缺行会话，分页 `has_more`/`total` 正确；
//! 4. `yes` 永不被 `no` / `unknown` 降级（并发扫描晚到的 no 不能覆盖换段）；
//! 5. `no` 必须带扫描 token：非空会话缺 token 直接拒绝（空会话允许 NULL token）；
//! 6. epoch 只在新于/等于当前时覆盖，`switch` 不被更晚的 `compact` 盖掉。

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

fn try_call(engine: &Engine, cmd: &str, params: Value) -> Result<Value, String> {
    dispatch(engine, cmd, &params).map_err(|e| e.to_line())
}

fn create_session(engine: &Engine, session_id: &str) {
    call(engine, "sessions.upsert", json!({ "id": session_id }));
}

fn create_message(engine: &Engine, session_id: &str, id: &str, timestamp: i64) {
    call(
        engine,
        "messages.create",
        json!({
            "id": id,
            "session_id": session_id,
            "role": "user",
            "content": format!("内容 {id}"),
            "timestamp": timestamp,
        }),
    );
}

fn epoch(id: &str, created_at: i64, kind: &str) -> Value {
    json!({
        "epochId": id,
        "seq": 1,
        "cutoffMessageId": "m0",
        "createdAt": created_at,
        "removedCount": 2,
        "keptCount": 3,
        "trigger": "test",
        "kind": kind,
        "segmentSeq": 1,
        "excludedMessageIds": [],
    })
}

#[test]
fn roundtrip_survives_reopen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("display-roundtrip.bin");
    {
        let engine = Engine::open(&path).expect("open");
        create_session(&engine, "s-roundtrip");
        create_message(&engine, "s-roundtrip", "m0", 1);
        let written = call(
            &engine,
            "display_state.set",
            json!({
                "session_id": "s-roundtrip",
                "has_switch": "no",
                "verified_through_ts": 1,
                "verified_through_id": "m0",
                "latest_epoch": epoch("e1", 100, "compact"),
            }),
        );
        assert_eq!(written["has_switch"], json!("no"));
        assert_eq!(written["has_epoch"], json!(true));
    }
    // 重开：同一份库，事实与 epoch 必须还在
    let engine = Engine::open(&path).expect("reopen");
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-roundtrip" }));
    assert_eq!(got["present"], json!(true), "重开后事实行必须还在");
    assert_eq!(got["has_switch"], json!("no"));
    assert_eq!(got["verified_through_ts"], json!(1));
    assert_eq!(got["verified_through_id"], json!("m0"));
    assert_eq!(got["latest_epoch"]["epochId"], json!("e1"));
    assert_eq!(got["latest_epoch"]["cutoffMessageId"], json!("m0"));

    // 缺行会话 = 结构化 unknown（不是 no）
    create_session(&engine, "s-missing");
    let missing = call(&engine, "display_state.get", json!({ "session_id": "s-missing" }));
    assert_eq!(missing["present"], json!(false));
    assert_eq!(missing["has_switch"], json!("unknown"), "缺行必须是 unknown，不能当成 no");
    assert_eq!(missing["latest_epoch"], Value::Null);
}

#[test]
fn delete_session_cascades_and_never_resurrects() {
    let (dir, engine) = temp_engine("display-cascade");
    create_session(&engine, "s-del");
    create_message(&engine, "s-del", "m0", 1);
    call(
        &engine,
        "display_state.set",
        json!({
            "session_id": "s-del",
            "has_switch": "yes",
            "latest_epoch": epoch("e1", 100, "switch"),
        }),
    );
    call(&engine, "sessions.delete", json!({ "id": "s-del" }));
    let gone = call(&engine, "display_state.get", json!({ "session_id": "s-del" }));
    assert_eq!(gone["present"], json!(false), "外键级联必须删掉事实行");
    assert_eq!(gone["latest_epoch"], Value::Null, "外键级联必须删掉 epoch 行");
    assert_eq!(gone["has_switch"], json!("unknown"));

    // 扫描晚到的回写：会话已删 ⇒ 外键拒绝，绝不复活状态行
    let resurrect = try_call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-del", "has_switch": "no", "verified_through_ts": 1, "verified_through_id": "m0" }),
    );
    assert!(resurrect.is_err(), "给已删会话写事实必须失败（不能复活）：{resurrect:?}");
    let again = call(&engine, "display_state.get", json!({ "session_id": "s-del" }));
    assert_eq!(again["present"], json!(false));
    drop(dir);
}

#[test]
fn list_unknown_pages_only_missing_rows() {
    let (_dir, engine) = temp_engine("display-list-unknown");
    for i in 0..5 {
        create_session(&engine, &format!("s{i}"));
    }
    // s0 / s2 有事实；其余缺行
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s0", "has_switch": "yes" }),
    );
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s2", "has_switch": "no", "verified_through_ts": 1, "verified_through_id": "m0" }),
    );

    let first = call(&engine, "display_state.list_unknown", json!({ "limit": 2, "offset": 0 }));
    let ids: Vec<&str> = first["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|r| r["session_id"].as_str().expect("session_id"))
        .collect();
    assert_eq!(ids.len(), 2, "limit=2");
    assert!(first["has_more"].as_bool().unwrap_or(false), "还有 3 个未解析会话");
    assert_eq!(first["total"], json!(3), "total 只算缺行会话");

    let second = call(&engine, "display_state.list_unknown", json!({ "limit": 2, "offset": 2 }));
    let ids2: Vec<&str> = second["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|r| r["session_id"].as_str().expect("session_id"))
        .collect();
    assert_eq!(ids2.len(), 1);
    assert_eq!(second["has_more"], json!(false), "最后一页 has_more=false");
    let mut all = ids.clone();
    all.extend(ids2.iter().copied());
    all.sort_unstable();
    assert_eq!(all, vec!["s1", "s3", "s4"], "已解析的会话不得出现在未知列表");

    // reset 后重新回到 unknown 列表
    call(&engine, "display_state.reset", json!({ "session_id": "s0" }));
    let after_reset = call(&engine, "display_state.list_unknown", json!({ "limit": 10, "offset": 0 }));
    assert_eq!(after_reset["total"], json!(4), "reset 必须把会话放回未知列表");
}

#[test]
fn yes_is_never_downgraded() {
    let (_dir, engine) = temp_engine("display-monotonic");
    create_session(&engine, "s-yes");
    create_message(&engine, "s-yes", "m0", 1);
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-yes", "has_switch": "yes", "latest_epoch": epoch("e1", 100, "switch") }),
    );
    // 晚到的 no（扫描先开始、换段后结束）不能覆盖 yes
    let late_no = call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-yes", "has_switch": "no", "verified_through_ts": 1, "verified_through_id": "m0" }),
    );
    assert_eq!(late_no["has_switch"], json!("yes"), "no 不得降级 yes");
    // unknown 也不能降级
    let unknown = call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-yes", "has_switch": "unknown" }),
    );
    assert_eq!(unknown["has_switch"], json!("yes"), "unknown 不得降级 yes");
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-yes" }));
    assert_eq!(got["has_switch"], json!("yes"));
}

#[test]
fn no_requires_verified_token_for_non_empty_session() {
    let (_dir, engine) = temp_engine("display-token");
    create_session(&engine, "s-token");
    create_message(&engine, "s-token", "m0", 1);
    // 非空会话：no 不带 token ⇒ 拒绝（这是"扫描确实扫到最新"的凭证）
    let rejected = try_call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-token", "has_switch": "no" }),
    );
    assert!(rejected.is_err(), "非空会话写 no 必须带 token：{rejected:?}");

    // 半截 token 同样拒绝
    let half = try_call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-token", "has_switch": "no", "verified_through_ts": 1 }),
    );
    assert!(half.is_err(), "ts/id 必须同时提供：{half:?}");

    // 空会话：NULL token 是合法的"没有消息可被标记"
    create_session(&engine, "s-empty");
    let empty = call(&engine, "display_state.set", json!({ "session_id": "s-empty", "has_switch": "no" }));
    assert_eq!(empty["has_switch"], json!("no"));
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-empty" }));
    assert_eq!(got["verified_through_ts"], Value::Null);
}

#[test]
fn epoch_is_newer_only_and_switch_wins() {
    let (_dir, engine) = temp_engine("display-epoch");
    create_session(&engine, "s-epoch");
    create_message(&engine, "s-epoch", "m0", 1);
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-epoch", "latest_epoch": epoch("new", 200, "compact") }),
    );
    // 更旧的 epoch 不得覆盖
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-epoch", "latest_epoch": epoch("old", 100, "compact") }),
    );
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-epoch" }));
    assert_eq!(got["latest_epoch"]["epochId"], json!("new"), "更旧的 epoch 不得覆盖");

    // switch 写入后，更晚的 compact 不得盖掉（换段事实不能因压缩丢失）
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-epoch", "latest_epoch": epoch("switch", 300, "switch") }),
    );
    call(
        &engine,
        "display_state.set",
        json!({ "session_id": "s-epoch", "latest_epoch": epoch("compact-later", 400, "compact") }),
    );
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-epoch" }));
    assert_eq!(got["latest_epoch"]["epochId"], json!("switch"), "compact 不得覆盖 switch epoch");
    assert_eq!(got["has_switch"], json!("yes"), "switch epoch 自证 yes");
}

#[test]
fn reset_returns_to_unknown() {
    let (_dir, engine) = temp_engine("display-reset");
    create_session(&engine, "s-reset");
    create_message(&engine, "s-reset", "m0", 1);
    call(
        &engine,
        "display_state.set",
        json!({
            "session_id": "s-reset",
            "has_switch": "no",
            "verified_through_ts": 1,
            "verified_through_id": "m0",
            "latest_epoch": epoch("e1", 100, "compact"),
        }),
    );
    call(&engine, "display_state.reset", json!({ "session_id": "s-reset" }));
    let got = call(&engine, "display_state.get", json!({ "session_id": "s-reset" }));
    assert_eq!(got["present"], json!(false));
    assert_eq!(got["has_switch"], json!("unknown"));
    assert_eq!(got["latest_epoch"], Value::Null);
}
