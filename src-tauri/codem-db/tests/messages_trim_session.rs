//! **单会话批量裁剪**（`messages.trim_session`，500k soak 的 D2 后续）。
//!
//! ## 这一组守的是什么
//!
//! `trim_candidates` + `trim` 的组合是"每批 500 行一次 IPC"：10 万行 = 200 批，
//! 真机每批约 2.5 s（渲染侧循环 + 两次 IPC），单会话一轮 ~5 分钟 —— 500k 的
//! 单会话 soak 里这条维护链根本跑不完。
//!
//! 裁剪的判定条件本来就在 SQL 里（与候选页**同一个 WHERE**），所以本文件把判据钉在
//! 一条 `UPDATE` 上：
//!
//! 1. **10 万行一次调用**：单条语句、单事务，< 2 s（无批数上限、无大小跳过）；
//! 2. **保留最新 keep 条可见行**（与 `trim_candidates` 同一 cutoff 语义）；
//! 3. **带附件的消息不裁**（附件行不在 JSONL 里，裁掉会断归属）；
//! 4. **未标记耐久（`message_log_durable` 无行）的消息不裁**；
//! 5. **幂等**：再调一次 `hidden = 0`；
//! 6. **压缩隐藏（`hidden=1, trimmed=0`）不被升级**、会话作用域不越界。

use codem_db::{dispatch, Engine};
use serde_json::{json, Value};
use std::time::Instant;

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

/// 批量造消息（不标耐久）。
fn create_messages(engine: &Engine, session_id: &str, rows: &[(String, i64)]) {
    for chunk in rows.chunks(5_000) {
        let items: Vec<Value> = chunk
            .iter()
            .map(|(id, timestamp)| {
                json!({
                    "id": id,
                    "session_id": session_id,
                    "role": "user",
                    "content": format!("正文 {id}"),
                    "timestamp": timestamp,
                })
            })
            .collect();
        let out = call(engine, "messages.create_many", json!({ "items": items }));
        assert_eq!(out["written"], json!(chunk.len()), "create_many 必须写全");
    }
}

/// 把某会话**全部** id 标成耐久（走 D2 的摘要核验整会话路径，一条命令）。
///
/// 逐批 `mark_log_durable` 在 10 万行上要 200 次 IPC，会把用例时间浪费在铺数据上；
/// 这里用的正是生产侧的整会话快路径（`log_id_set_digest` → `mark_log_durable_verified`）。
fn mark_all_durable(engine: &Engine, session_id: &str) -> i64 {
    let digest = call(engine, "messages.log_id_set_digest", json!({ "session_id": session_id }));
    let out = call(
        engine,
        "messages.mark_log_durable_verified",
        json!({
            "session_id": session_id,
            "count": digest["count"],
            "xor": digest["xor"],
            "sum": digest["sum"],
        }),
    );
    assert_eq!(out["verified"], json!(true), "整会话摘要核验必须通过（否则标记没落）");
    out["marked"].as_i64().expect("marked")
}

fn trim_session(engine: &Engine, session_id: &str, keep: i64) -> Value {
    call(
        engine,
        "messages.trim_session",
        json!({ "session_id": session_id, "keep": keep }),
    )
}

fn counts(engine: &Engine, session_id: &str) -> (i64, i64) {
    let out = call(engine, "messages.count", json!({ "session_id": session_id }));
    (
        out["total"].as_i64().expect("total"),
        out["visible"].as_i64().expect("visible"),
    )
}

/// 1️⃣ **10 万行、一次调用、< 2 s** —— 本任务的核心判据。
///
/// 同一条语句先裁掉 99,900 行；再调一次必须 `hidden = 0`（幂等）。
#[test]
fn trim_session_trims_100k_rows_in_one_call() {
    let (_d, engine) = temp_engine("trim-session-100k");
    create_session(&engine, "big");

    const TOTAL: usize = 100_000;
    const KEEP: i64 = 100;
    let rows: Vec<(String, i64)> = (0..TOTAL)
        .map(|i| (format!("m{i:06}"), 1_700_000_000_000 + i as i64))
        .collect();
    create_messages(&engine, "big", &rows);
    assert_eq!(mark_all_durable(&engine, "big"), TOTAL as i64, "全部 id 必须标成耐久");

    /*
     * 5000 条附件（每 20 行一条）：附件排除必须**不是**"每个候选行全表扫一遍"。
     * 实测：相关 `NOT EXISTS` 在这一组数据上要 17.5 s（`SCAN attachments` per row），
     * `NOT IN (…)` 物化一次只要 ~0.1 s —— 这条用例就是那个数量级的判据。
     */
    for chunk_start in (0..TOTAL).step_by(20 * 500) {
        let attach: Vec<Value> = (chunk_start..TOTAL)
            .step_by(20)
            .take(500)
            .map(|i| {
                json!({
                    "id": format!("a{i:06}"),
                    "session_id": "big",
                    "message_id": format!("m{i:06}"),
                    "name": "doc.txt",
                    "type": "file",
                    "added_at": 1,
                })
            })
            .collect();
        if attach.is_empty() {
            continue;
        }
        call(
            &engine,
            "crud.upsert",
            json!({ "table": "attachments", "rows": attach }),
        );
    }

    let started = Instant::now();
    let out = trim_session(&engine, "big", KEEP);
    let elapsed = started.elapsed();

    /*
     * 期望值：候选 = 最新 100 之外的全部（99,900），其中 4,995 条带附件（每 20 行一条、
     * 且落在旧区）必须留下 ⇒ 裁 99,900 - 4,995 = 94,905。
     */
    const ATTACHED_OLD: i64 = 4_995;
    let expected_hidden = (TOTAL as i64) - KEEP - ATTACHED_OLD;
    assert_eq!(
        out["hidden"],
        json!(expected_hidden),
        "恰好裁掉「除最新 keep 条与附件消息之外」的全部：一条 UPDATE，无批次上限"
    );
    assert_eq!(out["written"], out["hidden"], "written 与 hidden 同值");
    assert_eq!(out["session_id"], json!("big"));
    assert!(
        !out.get("items").is_some(),
        "批量裁剪只回计数，不回 id（500k 个 id 跨 IPC 就是 20 MB）"
    );
    assert!(
        elapsed.as_secs_f64() < 2.0,
        "10 万行必须在一次调用里 < 2 s（实际 {:?}）",
        elapsed
    );
    // 报数（`cargo test -- --nocapture` 可见）：单条 UPDATE 的实测耗时
    eprintln!("[trim_session] 100k 行单语句裁剪耗时 {:?}", elapsed);

    let (total, visible) = counts(&engine, "big");
    assert_eq!(total, TOTAL as i64, "软标记：行一条都不许少（外键目标）");
    assert_eq!(
        visible,
        KEEP + ATTACHED_OLD,
        "最新 keep 条 + 带附件的旧行仍然可见"
    );

    // 幂等：第二次没有任何行可裁
    let again = trim_session(&engine, "big", KEEP);
    assert_eq!(again["hidden"], json!(0), "幂等：第二次 hidden 必须为 0");
    assert_eq!(counts(&engine, "big"), (TOTAL as i64, KEEP + ATTACHED_OLD));
}

/// 2️⃣ 保留窗口：`keep = n` 时只裁第 n 新的可见行**之前**的行（与候选页同一切法）。
#[test]
fn trim_session_keeps_newest_visible_rows() {
    let (_d, engine) = temp_engine("trim-session-keep");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..5).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);
    mark_all_durable(&engine, "s1");

    let out = trim_session(&engine, "s1", 2);
    assert_eq!(out["hidden"], json!(3), "5 行保留最新 2 条 ⇒ 裁 3 条");
    assert_eq!(counts(&engine, "s1"), (5, 2));

    // keep = 0 ⇒ 没有保留窗口：可见行全部裁掉
    let all = trim_session(&engine, "s1", 0);
    assert_eq!(all["hidden"], json!(2), "keep=0 时剩余 2 条可见行也要裁");
    assert_eq!(counts(&engine, "s1"), (5, 0));
}

/// 3️⃣ 附件消息不裁：附件行不在 JSONL 里，裁掉消息会断掉附件归属。
#[test]
fn trim_session_skips_messages_with_attachments() {
    let (_d, engine) = temp_engine("trim-session-attach");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..4).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);
    mark_all_durable(&engine, "s1");
    call(
        &engine,
        "crud.upsert",
        json!({
            "table": "attachments",
            "rows": [{
                "id": "a1",
                "session_id": "s1",
                "message_id": "m0",
                "name": "doc.txt",
                "type": "file",
                "added_at": 1,
            }],
        }),
    );

    let out = trim_session(&engine, "s1", 1);
    assert_eq!(out["hidden"], json!(2), "m0 有附件 ⇒ 不裁；m1/m2 裁掉（保留 m3）");
    let (total, visible) = counts(&engine, "s1");
    assert_eq!((total, visible), (4, 2), "带附件的 m0 必须仍然可见");

    let attached = call(&engine, "messages.get", json!({ "id": "m0" }));
    assert_eq!(attached["item"]["hidden"], json!(0), "附件消息绝不能被裁");
    let trimmed = call(&engine, "messages.get", json!({ "id": "m1" }));
    assert_eq!(trimmed["item"]["trimmed"], json!(1), "无附件的旧行正常裁剪");
}

/// 4️⃣ 未标记耐久（`message_log_durable` 无行）= 耐久未知 ⇒ 一行都不裁。
///
/// 只标记最新一条，`keep = 0`：只有它会被裁；其余未标记的仍然可见。
#[test]
fn trim_session_never_trims_unmarked_rows() {
    let (_d, engine) = temp_engine("trim-session-unmarked");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..3).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);
    call(
        &engine,
        "messages.mark_log_durable",
        json!({ "session_id": "s1", "ids": ["m2"] }),
    );

    let out = trim_session(&engine, "s1", 0);
    assert_eq!(out["hidden"], json!(1), "只有已标记的 m2 可裁");
    assert_eq!(counts(&engine, "s1"), (3, 2), "未标记的 m0/m1 必须仍然可见");
}

/// 5️⃣ 语义边界：压缩隐藏（`hidden=1, trimmed=0`）不能被批量裁剪"升级"成 trimmed；
/// 会话作用域不外溢。
#[test]
fn trim_session_is_scoped_and_never_upgrades_compressed_rows() {
    let (_d, engine) = temp_engine("trim-session-scope");
    create_session(&engine, "s1");
    create_session(&engine, "s2");
    let rows: Vec<(String, i64)> = (0..3).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);
    let other: Vec<(String, i64)> = (0..3).map(|i| (format!("o{i}"), 100 + i)).collect();
    create_messages(&engine, "s2", &other);
    mark_all_durable(&engine, "s1");
    mark_all_durable(&engine, "s2");
    call(&engine, "messages.delete", json!({ "ids": ["m0"], "soft": true }));

    let out = trim_session(&engine, "s1", 0);
    assert_eq!(out["hidden"], json!(2), "压缩的 m0 不算裁剪目标（hidden=0 闸门）");
    let compressed = call(&engine, "messages.get", json!({ "id": "m0" }));
    assert_eq!(compressed["item"]["hidden"], json!(1));
    assert_eq!(
        compressed["item"]["trimmed"],
        json!(0),
        "压缩不是裁剪：trimmed 必须保持 0（否则历史复活、压缩失效）"
    );
    assert_eq!(counts(&engine, "s2"), (3, 3), "别的会话一行都不许动");

    // 参数契约：keep 必须 ≥ 0；session_id 必填
    assert!(
        dispatch(&engine, "messages.trim_session", &json!({ "session_id": "s1", "keep": -1 })).is_err(),
        "keep 必须是 ≥ 0 的整数"
    );
    assert!(
        dispatch(&engine, "messages.trim_session", &json!({ "keep": 1 })).is_err(),
        "session_id 必填"
    );
}
