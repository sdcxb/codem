//! 索引裁剪的**耐久事实**契约（2026-12：`messages.mark_log_durable` + 候选/写入闸门）。
//!
//! ## 这一组守的是什么
//!
//! 裁剪只允许删"权威会话日志（JSONL）里已经有"的消息 —— 否则索引是唯一副本，
//! 裁掉即不可恢复。旧实现让渲染进程为这件事把整份日志扫一遍、建全量 id Set
//! （会话日志可到几百 MB）。现在耐久性是**库内事实**（`message_log_durable`）：
//!
//! - 追加/回填**成功之后**逐批写标记；
//! - `trim_candidates` 只返回已标记的行（SQL `EXISTS`），空页时用 `has_unmarked`
//!   区分"确实没什么可裁"与"老库还没标记 ⇒ 推迟"；
//! - `messages.trim` 再拦一次：未标记的 id 一律不裁（纵深防御）。
//!
//! 三条判据：①未标记永不裁；②标记之后可裁；③标记幂等且只接受真实属于该会话的行。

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

fn seed(engine: &Engine, session_id: &str, ids: &[&str], ts0: i64, n: i64) {
    call(engine, "sessions.upsert", json!({ "id": session_id }));
    let items: Vec<Value> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            json!({
                "id": id,
                "session_id": session_id,
                "role": "user",
                "content": format!("正文 {id}"),
                "timestamp": ts0 + i as i64,
            })
        })
        .collect();
    let out = call(engine, "messages.create_many", json!({ "items": items }));
    assert_eq!(out["written"], json!(n), "create_many 必须写全");
}

/// ① 老库形态：没有任何耐久标记 ⇒ 候选为空 + `has_unmarked: true`，`trim` 一条都不裁。
#[test]
fn unmarked_messages_are_never_trimmed() {
    let (_dir, engine) = temp_engine("durable-legacy");
    seed(&engine, "s1", &["m0", "m1", "m2", "m3"], 1000, 4);

    let page = call(
        &engine,
        "messages.trim_candidates",
        json!({ "session_id": "s1", "keep": 0, "limit": 10 }),
    );
    assert_eq!(page["items"], json!([]), "未标记 = 耐久未知 ⇒ 没有候选");
    assert_eq!(page["total"], json!(0));
    assert_eq!(
        page["has_unmarked"], json!(true),
        "空页必须如实回报「有未标记候选被挡住」（否则维护日志把推迟说成 0 条）"
    );

    let out = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m0", "m1", "m2", "m3"] }),
    );
    assert_eq!(out["hidden"], json!(0), "未标记的消息绝不能被裁");
    assert_eq!(out["unmarked"], json!(4));
}

/// ② 标记成功后才有候选，且 `trim` 真的裁剪。
#[test]
fn marked_messages_become_trim_candidates() {
    let (_dir, engine) = temp_engine("durable-mark");
    seed(&engine, "s1", &["m0", "m1", "m2", "m3"], 1000, 4);
    let marked = call(
        &engine,
        "messages.mark_log_durable",
        json!({ "session_id": "s1", "ids": ["m0", "m1"] }),
    );
    assert_eq!(marked["marked"], json!(2));

    let page = call(
        &engine,
        "messages.trim_candidates",
        json!({ "session_id": "s1", "keep": 0, "limit": 10 }),
    );
    let ids: Vec<String> = page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|m| m["id"].as_str().expect("id").to_string())
        .collect();
    assert_eq!(ids, vec!["m0".to_string(), "m1".to_string()]);
    assert_eq!(page["has_unmarked"], json!(false), "有候选时不做额外探测");

    let out = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m0", "m1", "m2"] }),
    );
    assert_eq!(out["hidden"], json!(2), "只有已标记的两条能裁");
    assert_eq!(out["unmarked"], json!(1), "m2 未标记 ⇒ 拒绝（不是 unchanged）");
}

/// ③ 标记幂等；跨会话/不存在的 id 不会被标记（不凭空造出耐久事实）。
#[test]
fn mark_is_idempotent_and_scoped_to_real_session_rows() {
    let (_dir, engine) = temp_engine("durable-idempotent");
    seed(&engine, "s1", &["a0", "a1"], 1000, 2);
    seed(&engine, "s2", &["b0"], 2000, 1);

    let first = call(
        &engine,
        "messages.mark_log_durable",
        json!({ "session_id": "s1", "ids": ["a0", "b0", "missing", "a0"] }),
    );
    assert_eq!(first["marked"], json!(1), "只标记真实属于 s1 的 a0");
    assert_eq!(first["requested"], json!(3), "入参去重后的数量");

    let again = call(
        &engine,
        "messages.mark_log_durable",
        json!({ "session_id": "s1", "ids": ["a0"] }),
    );
    assert_eq!(again["marked"], json!(0), "重复标记是幂等的（不改事实）");

    // s2 的 b0 没有被 s1 的标记污染
    let s2 = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s2", "ids": ["b0"] }),
    );
    assert_eq!(s2["hidden"], json!(0));
    assert_eq!(s2["unmarked"], json!(1));
}

// ============================================================================
// 2026-12：**整会话**耐久标记的摘要核验（`messages.log_id_set_digest` +
// `messages.mark_log_durable_verified`）。
//
// 逐 id 标记对 500k soak 是 766 次 IPC / 360 s。摘要核验把"这批 id = 该会话
// 全部 id"变成一条 SQL 可证明的事实；不匹配**绝不标记**（退回逐批，慢但正确）。
// ============================================================================

/// 与 `seed` 同形，但只生成 `n` 条、正文为空（100k 量级用例的内存/时间都可控）。
fn seed_range(engine: &Engine, session_id: &str, n: usize) {
    call(engine, "sessions.upsert", json!({ "id": session_id }));
    let items: Vec<Value> = (0..n)
        .map(|i| {
            json!({
                "id": format!("{session_id}-m{i}"),
                "session_id": session_id,
                "role": "user",
                "content": "",
                "timestamp": 1_000 + i as i64,
            })
        })
        .collect();
    let out = call(engine, "messages.create_many", json!({ "items": items }));
    assert_eq!(out["written"], json!(n), "create_many 必须写全");
}

fn digest_of(engine: &Engine, session_id: &str) -> Value {
    call(
        engine,
        "messages.log_id_set_digest",
        json!({ "session_id": session_id }),
    )
}

fn verified(engine: &Engine, session_id: &str) -> Value {
    let d = digest_of(engine, session_id);
    call(
        engine,
        "messages.mark_log_durable_verified",
        json!({
            "session_id": session_id,
            "count": d["count"],
            "xor": d["xor"],
            "sum": d["sum"],
        }),
    )
}

/// ④ 跨语言固定向量：同一组 id 在 TS（`message.ts::logIdSetDigest`）与
/// Rust（`repo.rs::id_set_digest`）必须得到同一对 `(xor, sum)`。
///
/// 两边各写一份**相同的期望常量** ⇒ 任何一侧改算法/编码（UTF-8 vs UTF-16）
/// 都会让其中一边变红。这不是"自己和自己比"：常量是独立钉住的。
#[test]
fn digest_matches_fixed_cross_language_vector() {
    let (_dir, engine) = temp_engine("durable-digest-vector");
    // 插入顺序故意与字典序不同：摘要只认集合，不认顺序/rowid
    seed(&engine, "s1", &["m1", "a", "m0", "abc"], 1000, 4);

    let out = digest_of(&engine, "s1");
    assert_eq!(out["session_id"], json!("s1"));
    assert_eq!(out["count"], json!(4));
    assert_eq!(
        out["xor"], json!("487c7f558340b914"),
        "与 message.ts::logIdSetDigest 同一向量（FNV-1a 64 + XOR）"
    );
    assert_eq!(
        out["sum"], json!("a7d69374f5e478fa"),
        "与 message.ts::logIdSetDigest 同一向量（FNV-1a 64 + wrapping add）"
    );
}

/// ⑤ 摘要**顺序无关**：同样的 id 集合、相反的插入顺序（rowid/索引扫描顺序不同）
/// 必须得到完全相同的 `(count, xor, sum)`。
#[test]
fn digest_is_order_independent() {
    let (_dir, engine) = temp_engine("durable-digest-order");
    /*
     * 同一个 id 集合、相反的**写入顺序**：先正序插入 → 记摘要；硬删除后
     * 反序重插（rowid 全变 ⇒ `idx_messages_session` 的扫描顺序也变）→ 再记摘要。
     * 两次相等才说明聚合真的是交换律的（不依赖 SQL/索引的返回顺序）。
     */
    seed(&engine, "s1", &["p0", "p1", "p2", "p3"], 1000, 4);
    let d1 = digest_of(&engine, "s1");
    assert_eq!(d1["count"], json!(4));

    call(
        &engine,
        "messages.delete",
        json!({ "ids": ["p0", "p1", "p2", "p3"] }),
    );
    seed(&engine, "s1", &["p3", "p2", "p1", "p0"], 9000, 4);
    let d2 = digest_of(&engine, "s1");

    assert_eq!(d2["count"], json!(4));
    assert_eq!(d1["xor"], d2["xor"], "XOR 聚合必须交换律");
    assert_eq!(d1["sum"], d2["sum"], "wrapping add 聚合必须交换律");
}

/// ⑥ 100k 条：摘要核验通过后**一次调用**标记全部（不再是 200 次 IPC × 500）。
#[test]
fn verified_mark_bulk_marks_every_id_in_one_call() {
    let (_dir, engine) = temp_engine("durable-verified-bulk");
    let n = 100_000usize;
    seed_range(&engine, "big", n);

    let d = digest_of(&engine, "big");
    assert_eq!(d["count"], json!(n as i64));

    let out = verified(&engine, "big");
    assert_eq!(out["verified"], json!(true), "摘要一致必须核验通过");
    assert_eq!(out["marked"], json!(n as i64), "一条 SQL 标记全部");
    assert_eq!(out["count"], json!(n as i64));

    // 标记真的落地了：全部成为裁剪候选，且没有"未标记"残留
    let page = call(
        &engine,
        "messages.trim_candidates",
        json!({ "session_id": "big", "keep": 0, "limit": 10 }),
    );
    assert_eq!(page["total"], json!(n as i64));
    assert_eq!(page["has_unmarked"], json!(false));

    // 幂等：第二次一条都不新增
    let again = verified(&engine, "big");
    assert_eq!(again["verified"], json!(true));
    assert_eq!(again["marked"], json!(0), "重复标记不改事实");

    // 裁剪仍然只裁已标记的行（闸门没被放宽）
    let trimmed = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "big", "ids": ["big-m0", "big-m1", "missing"] }),
    );
    assert_eq!(trimmed["hidden"], json!(2));
    assert_eq!(trimmed["unmarked"], json!(0));
}

/// ⑦ 摘要不匹配 ⇒ `verified:false` 且**一行都不标记**（不匹配绝不标记）。
#[test]
fn verified_mismatch_marks_nothing() {
    let (_dir, engine) = temp_engine("durable-verified-mismatch");
    seed(&engine, "s1", &["m0", "m1", "m2", "m3"], 1000, 4);

    let d = digest_of(&engine, "s1");
    // ① XOR 错一位
    let wrong = call(
        &engine,
        "messages.mark_log_durable_verified",
        json!({
            "session_id": "s1",
            "count": d["count"],
            "xor": "0000000000000000",
            "sum": d["sum"],
        }),
    );
    assert_eq!(wrong["verified"], json!(false));
    assert_eq!(wrong["marked"], json!(0));
    assert_eq!(wrong["count"], json!(4), "回报引擎实际看到的集合规模");

    // ② count 错（少一条）
    let wrong_count = call(
        &engine,
        "messages.mark_log_durable_verified",
        json!({
            "session_id": "s1",
            "count": 3,
            "xor": d["xor"],
            "sum": d["sum"],
        }),
    );
    assert_eq!(wrong_count["verified"], json!(false));
    assert_eq!(wrong_count["marked"], json!(0));

    // 一行都没被标记：候选为空 + has_unmarked（老库形态原样保留）
    let page = call(
        &engine,
        "messages.trim_candidates",
        json!({ "session_id": "s1", "keep": 0, "limit": 10 }),
    );
    assert_eq!(page["items"], json!([]));
    assert_eq!(page["total"], json!(0));
    assert_eq!(page["has_unmarked"], json!(true));

    let trimmed = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m0", "m1", "m2", "m3"] }),
    );
    assert_eq!(trimmed["hidden"], json!(0), "摘要不匹配后仍然不能裁");
    assert_eq!(trimmed["unmarked"], json!(4));
}

/// ⑧ 跨会话作用域：拿 s2 的摘要去标 s1 ⇒ 不匹配、s1 一行不标。
#[test]
fn verified_is_scoped_to_one_session() {
    let (_dir, engine) = temp_engine("durable-verified-scope");
    seed(&engine, "s1", &["a0", "a1"], 1000, 2);
    seed(&engine, "s2", &["b0", "b1", "b2"], 2000, 3);

    let d2 = digest_of(&engine, "s2");
    let out = call(
        &engine,
        "messages.mark_log_durable_verified",
        json!({
            "session_id": "s1",
            "count": d2["count"],
            "xor": d2["xor"],
            "sum": d2["sum"],
        }),
    );
    assert_eq!(out["verified"], json!(false), "别的会话的摘要不能标本会话");
    assert_eq!(out["marked"], json!(0));

    // s1 仍然全部未标记；s2 自己的摘要照常工作
    let s1_trim = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["a0", "a1"] }),
    );
    assert_eq!(s1_trim["hidden"], json!(0));
    assert_eq!(s1_trim["unmarked"], json!(2));
    assert_eq!(verified(&engine, "s2")["marked"], json!(3));
}

/// ⑨ 参数严格：十六进制摘要格式错误必须是参数错误，不能"当成 0 去匹配空集合"。
#[test]
fn verified_rejects_malformed_digest() {
    let (_dir, engine) = temp_engine("durable-verified-invalid");
    seed(&engine, "s1", &["m0"], 1000, 1);
    let err = dispatch(
        &engine,
        "messages.mark_log_durable_verified",
        &json!({ "session_id": "s1", "count": 1, "xor": "zz", "sum": "0" }),
    )
    .unwrap_err();
    assert!(
        err.message.contains("16 进制"),
        "格式错误必须说清楚期望的格式：{:?}",
        err
    );
}
