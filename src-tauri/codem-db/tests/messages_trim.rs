//! 索引裁剪的**引擎侧**契约（2026-12：`messages.trim_candidates` / `messages.trim`）。
//!
//! ## 这一组守的是什么
//!
//! 旧实现把"哪些行该裁"放在渲染进程里算：先把整个会话的消息镜像载入 JS（含正文），
//! 再排序取旧行。于是"裁索引"的内存代价与会话大小成正比，上一版只能按
//! `message_count > 5000` **跳过**超大会话 —— 用户明确指出：跳过不是解决，
//! 那些会话将永远不被维护。
//!
//! 现在候选由 SQL 算（`trim_candidates` 只回 `(id, timestamp)`），写入由
//! `trim` 批量标记。本文件把三条判据钉在**生产实现**（`dispatch` → `repo.rs`）上：
//!
//! 1. **候选是 O(page) 且不含正文**：返回行只有 id/timestamp 两列；
//! 2. **分页/游标不重不漏**：5 万行会话 → 100 批 → 恰好裁掉"除最新 keep 条之外"的全部；
//! 3. **不硬删除、不误伤压缩**：行留在库里（`message_feedback` 外键目标），
//!    且 `messages.trim` 只把 `hidden = 0` 的行改成 `hidden = 1, trimmed = 1` ——
//!    上下文压缩的行（`hidden = 1, trimmed = 0`）绝不能被"升级"成裁剪（否则历史会复活、
//!    压缩失效）。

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

fn create_messages(engine: &Engine, session_id: &str, rows: &[(String, i64)]) {
    let items: Vec<Value> = rows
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
    assert_eq!(out["written"], json!(rows.len()), "create_many 必须写全");
    /*
     * 2026-12：裁剪只认**耐久已标记**的行（消息成功写进权威 JSONL 之后才标记）。
     * 引擎侧契约测试不跑渲染侧的日志写入，所以这里显式补标记 —— 与真实写路径
     * （`appendSessionMessage` 成功后 `messages.mark_log_durable`）同一形态。
     * 未标记的行**不许被裁**由 `messages_durable.rs` 单独守。
     * 单次标记上限 500，与真实写路径一样分块。
     */
    for chunk in rows.chunks(500) {
        call(
            engine,
            "messages.mark_log_durable",
            json!({
                "session_id": session_id,
                "ids": chunk.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>(),
            }),
        );
    }
}

fn candidates(engine: &Engine, params: Value) -> Value {
    call(engine, "messages.trim_candidates", params)
}

fn candidate_ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .map(|m| m["id"].as_str().expect("候选必须有 id").to_string())
        .collect()
}

/// 1️⃣ 基本契约：候选 = "比第 keep 新的可见行更旧"的行，升序、只含 id/timestamp。
#[test]
fn trim_candidates_returns_only_ids_and_timestamps() {
    let (_d, engine) = temp_engine("trim-basic");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..5).map(|i| (format!("m{i}"), 1_700_000_000_000 + i)).collect();
    create_messages(&engine, "s1", &rows);

    let page = candidates(
        &engine,
        json!({ "session_id": "s1", "keep": 2, "limit": 10, "with_total": true }),
    );
    assert_eq!(candidate_ids(&page), vec!["m0", "m1", "m2"], "只裁最新 2 条之外的 3 条");
    assert_eq!(page["total"], json!(3), "total 是整会话剩余候选数");
    assert_eq!(page["has_more"], json!(false));

    // 契约：不回正文/推理/附件 —— 只有 id 与 timestamp 两列
    let first = &page["items"][0];
    assert_eq!(first["id"], json!("m0"));
    assert!(first["timestamp"].is_i64());
    assert!(first.get("content").is_none(), "候选页不许带正文");
    assert!(first.get("reasoning").is_none());
    assert!(first.get("metadata").is_none());

    // 可见行不足 keep：没有候选（且 total = 0）
    let none = candidates(
        &engine,
        json!({ "session_id": "s1", "keep": 5, "limit": 10, "with_total": true }),
    );
    assert!(candidate_ids(&none).is_empty());
    assert_eq!(none["total"], json!(0));
}

/// 2️⃣ 写入契约：不硬删除、只标记；重复调用不重复计数；`unchanged` 如实回报。
#[test]
fn trim_marks_rows_without_deleting_them() {
    let (_d, engine) = temp_engine("trim-mark");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..4).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);

    let out = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m0", "m1", "m1"] }),
    );
    assert_eq!(out["hidden"], json!(2), "去重后隐藏 2 行");
    assert_eq!(out["requested"], json!(2), "requested 是去重后的数量");
    assert_eq!(out["unchanged"], json!(0));

    // 行必须还在库里（外键目标），只是 hidden=1, trimmed=1
    let row = call(&engine, "messages.get", json!({ "id": "m0" }));
    let item = &row["item"];
    assert!(!item.is_null(), "裁剪不是硬删除：行必须还在");
    assert_eq!(item["hidden"], json!(1));
    assert_eq!(item["trimmed"], json!(1));
    assert_eq!(item["content"], json!("正文 m0"), "正文仍在库里（只是不进上下文）");

    let counts = call(&engine, "messages.count", json!({ "session_id": "s1" }));
    assert_eq!(counts["total"], json!(4), "总行数不变（没有删行）");
    assert_eq!(counts["visible"], json!(2));

    // 候选不再返回已裁行
    let page = candidates(
        &engine,
        json!({ "session_id": "s1", "keep": 2, "limit": 10, "with_total": true }),
    );
    assert!(candidate_ids(&page).is_empty());
    assert_eq!(page["total"], json!(0));

    // 再次裁剪同一批：hidden=0（新裁 0 条），unchanged 如实回报
    let again = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m0", "m1"] }),
    );
    assert_eq!(again["hidden"], json!(0));
    assert_eq!(again["unchanged"], json!(2));
}

/// 3️⃣ 语义边界：**压缩隐藏**（`hidden=1, trimmed=0`）不能被裁剪"升级"成 trimmed。
///
/// 这是两条语义相反路径的分水岭：裁剪的行读路径要保留（历史仍读得到），
/// 压缩的行读路径要排除（否则 token 永远降不下来）。如果 `messages.trim` 少了
/// `hidden = 0` 这个条件，压缩行会被改成 `trimmed = 1`，历史当场复活、压缩失效。
#[test]
fn trim_never_touches_already_compressed_rows() {
    let (_d, engine) = temp_engine("trim-compressed");
    create_session(&engine, "s1");
    let rows: Vec<(String, i64)> = (0..3).map(|i| (format!("m{i}"), 100 + i)).collect();
    create_messages(&engine, "s1", &rows);
    call(&engine, "messages.delete", json!({ "ids": ["m1"], "soft": true }));

    let out = call(
        &engine,
        "messages.trim",
        json!({ "session_id": "s1", "ids": ["m1"] }),
    );
    assert_eq!(out["hidden"], json!(0), "已隐藏（压缩）的行不该被重复隐藏");
    assert_eq!(out["unchanged"], json!(1));

    let row = call(&engine, "messages.get", json!({ "id": "m1" }));
    assert_eq!(row["item"]["hidden"], json!(1));
    assert_eq!(
        row["item"]["trimmed"],
        json!(0),
        "压缩不是裁剪：trimmed 必须保持 0（否则读路径会把被压缩的消息当历史放回来）"
    );
}

/// 4️⃣ **5 万行会话**：候选按 500 一批、游标推进，恰好裁掉"除最新 100 条之外"的全部。
///
/// 这是本任务的核心判据：会话再大也只按页处理，既不整会话载入，也不因大小跳过。
#[test]
fn trim_handles_50k_row_session_in_batches() {
    let (_d, engine) = temp_engine("trim-50k");
    create_session(&engine, "big");

    const TOTAL: usize = 50_000;
    const KEEP: usize = 100;
    // 分批 create_many：一批 5000 行，避免单次 IPC 参数过大（生产也是流式批处理）
    for chunk_start in (0..TOTAL).step_by(5_000) {
        let rows: Vec<(String, i64)> = (chunk_start..(chunk_start + 5_000).min(TOTAL))
            .map(|i| (format!("m{i:06}"), 1_700_000_000_000 + i as i64))
            .collect();
        create_messages(&engine, "big", &rows);
    }

    let first = candidates(
        &engine,
        json!({ "session_id": "big", "keep": KEEP, "limit": 500, "with_total": true }),
    );
    assert_eq!(candidate_ids(&first).len(), 500, "第一页必须是 limit 条");
    assert_eq!(first["has_more"], json!(true));
    assert_eq!(
        first["total"],
        json!(TOTAL - KEEP),
        "total 必须精确 = 5 万 - keep（不是估算）"
    );

    let mut cursor: Option<(i64, String)> = None;
    let mut pages = 0usize;
    let mut trimmed_total = 0usize;
    loop {
        let mut params = json!({
            "session_id": "big",
            "keep": KEEP,
            "limit": 500,
            // 只有第一页要 total：之后每页再算一次精确 COUNT 是纯浪费
            "with_total": cursor.is_none(),
        });
        if let Some((timestamp, id)) = &cursor {
            params["after_timestamp"] = json!(timestamp);
            params["after_id"] = json!(id);
        }
        let page = candidates(&engine, params);
        if cursor.is_some() {
            assert!(page["total"].is_null(), "with_total=false 时 total 必须明确为 null（不是 0）");
        }
        let ids = candidate_ids(&page);
        if ids.is_empty() {
            assert_eq!(page["has_more"], json!(false));
            break;
        }
        assert!(ids.len() <= 500, "单页不许超过 limit");
        let out = call(
            &engine,
            "messages.trim",
            json!({ "session_id": "big", "ids": ids }),
        );
        trimmed_total += out["hidden"].as_u64().expect("hidden 必须是数字") as usize;
        let items = page["items"].as_array().expect("items");
        let last = items.last().expect("非空页必有最后一行");
        cursor = Some((
            last["timestamp"].as_i64().expect("timestamp"),
            last["id"].as_str().expect("id").to_string(),
        ));
        pages += 1;
        assert!(pages <= 200, "5 万行 / 500 = 100 页；游标若不推进这里会兜底失败");
        if page["has_more"] == json!(false) {
            break;
        }
    }

    assert_eq!(trimmed_total, TOTAL - KEEP, "恰好裁掉除最新 keep 之外的全部");
    assert_eq!(pages, 100, "5 万行 / 500 = 100 批（不多不少）");

    let counts = call(&engine, "messages.count", json!({ "session_id": "big" }));
    assert_eq!(counts["total"], json!(TOTAL as i64), "行一条都没少（软标记）");
    assert_eq!(counts["visible"], json!(KEEP as i64));

    let empty = candidates(
        &engine,
        json!({ "session_id": "big", "keep": KEEP, "limit": 500, "with_total": true }),
    );
    assert!(candidate_ids(&empty).is_empty());
    assert_eq!(empty["total"], json!(0));
}

/// 5️⃣ 参数契约：游标必须成对、limit 严格 1..=500、空 ids 拒绝、超过 500 个 id 拒绝。
#[test]
fn trim_parameter_contract_is_strict() {
    let (_d, engine) = temp_engine("trim-params");
    create_session(&engine, "s1");
    create_messages(&engine, "s1", &[("m0".to_string(), 1)]);

    let half_cursor = dispatch(
        &engine,
        "messages.trim_candidates",
        &json!({ "session_id": "s1", "keep": 1, "limit": 10, "after_timestamp": 1 }),
    );
    assert!(half_cursor.is_err(), "只给一半游标必须报错（替调用方猜边界只会重复/漏行）");

    let bad_limit = dispatch(
        &engine,
        "messages.trim_candidates",
        &json!({ "session_id": "s1", "keep": 1, "limit": 501 }),
    );
    assert!(bad_limit.is_err(), "limit 必须严格 ≤ 500");

    let empty_ids = dispatch(&engine, "messages.trim", &json!({ "session_id": "s1", "ids": [] }));
    assert!(empty_ids.is_err(), "空 ids 必须拒绝（裁剪是破坏性维护）");

    let ids: Vec<String> = (0..501).map(|i| format!("x{i}")).collect();
    let too_many = dispatch(&engine, "messages.trim", &json!({ "session_id": "s1", "ids": ids }));
    assert!(too_many.is_err(), "单次最多 500 个 id");
}
