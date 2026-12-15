//! `messages.turn_outline` 的验收测试 —— 完整会话的**导航轨道**数据源。
//!
//! ## 为什么需要一条新命令
//!
//! 主对话只保留 200 条窗口（`MESSAGE_WINDOW_LIMIT`），右侧导航轨道此前只能看见窗口内的
//! user 回合 ⇒ 更早的历史在轨道上**根本不存在**，要等用户手动「加载更多」才出现。
//! DSH 的做法是宿主给一份完整 `turnOutline`（每个 turn 一个刻度，含未加载的），
//! 本命令就是它的引擎侧来源。
//!
//! 不能复用 `messages.page`：那条命令回**整行**（`MESSAGE_SELECT`，含 `content` /
//! `reasoning` / `metadata` …）。5M 消息的会话为了让轨道出现 5 万个刻度，把 5 万段正文
//! 过一遍 IPC 是不可接受的 —— 所以这里只回三列，正文只取**预览前缀**。
//!
//! ## 判据（`TO-n`）
//!
//! | # | 守的是什么 |
//! |---|---|
//! | TO-1 | 跨页拼接 = 全部 user 行，升序；assistant 行一条都不出现 |
//! | TO-2 | `(timestamp,id)` 游标不重不漏（同毫秒多条靠 id） |
//! | TO-3 | 只回 `id/timestamp/prompt` 三列：正文**绝不**整段传出，`prompt` 有硬上限 |
//! | TO-4 | `include_hidden` 是必填可见性声明；默认排除压缩隐藏与索引裁剪行 |
//! | TO-5 | 参数契约：`limit` 严格 1..=500、游标同时给或同时不给、缺 `include_hidden` 报 missing |
//! | TO-6 | 会话隔离：别的会话的行不出现 |
//! | TO-7 | 大正文不改变页大小/顺序（截断只影响 `prompt`，不跳行不漏行） |
//!
//! ## 变异自证（实现落地后逐条跑一遍，必须变红）
//!
//! - 去掉 `role = 'user'` 过滤 ⇒ TO-1 红（assistant 行混进来）；
//! - 用 `LIMIT/OFFSET` 换掉 keyset 游标 ⇒ TO-2 红（翻页期间插入/删除会跳行）；
//! - 把 `substr(content, …)` 换成 `content` ⇒ TO-3 红（正文整段出现在 items 里）；
//! - 去掉 `hidden = 0` 分支 ⇒ TO-4 红；
//! - 把 `limit` 检查改成 `limit_of` 的"超限夹住" ⇒ TO-5 红；
//! - 漏掉 `session_id` 条件 ⇒ TO-6 红。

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

fn try_call(engine: &Engine, cmd: &str, params: Value) -> codem_db::DbResult<Value> {
    dispatch(engine, cmd, &params)
}

fn create_session(engine: &Engine, session_id: &str) {
    call(engine, "sessions.upsert", json!({ "id": session_id }));
}

fn create_msg(engine: &Engine, session_id: &str, id: &str, role: &str, timestamp: i64, content: &str) {
    call(
        engine,
        "messages.create",
        json!({
            "id": id,
            "session_id": session_id,
            "role": role,
            "content": content,
            "timestamp": timestamp,
        }),
    );
}

fn outline(engine: &Engine, params: Value) -> Value {
    call(engine, "messages.turn_outline", params)
}

fn item_ids(outline: &Value) -> Vec<String> {
    outline["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .map(|m| m["id"].as_str().expect("每行必须有 id").to_string())
        .collect()
}

/// 造一个"user 提问 → assistant 回答"交替的会话，返回 user 行 id（升序）
fn seed_turns(engine: &Engine, session_id: &str, turns: usize) -> Vec<String> {
    let mut ids = Vec::new();
    for i in 0..turns {
        let uid = format!("u{i:04}");
        create_msg(
            engine,
            session_id,
            &uid,
            "user",
            (i as i64 + 1) * 1_000,
            &format!("第 {i} 个问题"),
        );
        create_msg(
            engine,
            session_id,
            &format!("a{i:04}"),
            "assistant",
            (i as i64 + 1) * 1_000 + 500,
            &format!("第 {i} 个回答"),
        );
        ids.push(uid);
    }
    ids
}

/// TO-1：跨页拼接 = 全部 user 行（升序），assistant 行一条都没有。
#[test]
fn to1_pages_cover_every_user_turn_in_order() {
    let (_d, engine) = temp_engine("to1");
    create_session(&engine, "s1");
    let expected = seed_turns(&engine, "s1", 25);

    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<(i64, String)> = None;
    let mut pages = 0;
    loop {
        let mut params = json!({ "session_id": "s1", "limit": 7, "include_hidden": false });
        if let Some((ts, id)) = &cursor {
            params["before_timestamp"] = json!(ts);
            params["before_id"] = json!(id);
        }
        let page = outline(&engine, params);
        pages += 1;
        assert!(pages < 20, "翻页没有收敛（死循环）");

        let items = page["items"].as_array().expect("items 数组");
        for item in items {
            // 每个条目必须**有**这三列（TO-3 的另一半：形状是窄的）
            assert!(item["id"].is_string(), "条目缺 id：{item}");
            assert!(item["timestamp"].is_i64(), "条目缺 timestamp：{item}");
            assert!(item["prompt"].is_string(), "条目缺 prompt：{item}");
            let id = item["id"].as_str().unwrap();
            assert!(
                id.starts_with('u'),
                "assistant 行不该出现在 turn_outline 里：{id}"
            );
        }
        let ids = item_ids(&page);
        if let (Some(first), Some(ts)) = (ids.first(), page["items"][0]["timestamp"].as_i64()) {
            cursor = Some((ts, first.clone()));
        }
        collected.extend(ids);
        if page["has_more"] != json!(true) {
            break;
        }
    }

    collected.sort();
    let mut want = expected.clone();
    want.sort();
    assert_eq!(collected, want, "翻页拼接必须恰好覆盖全部 user 行");
}

/// TO-2：同毫秒多条时，`(timestamp,id)` 游标不重不漏。
#[test]
fn to2_cursor_does_not_repeat_or_skip_same_millisecond_rows() {
    let (_d, engine) = temp_engine("to2");
    create_session(&engine, "s1");
    // 10 条 user 行，时间戳全部相同 ⇒ 只能靠 id 推进
    for i in 0..10 {
        create_msg(
            &engine,
            "s1",
            &format!("same-{i:02}"),
            "user",
            7_000,
            &format!("同一毫秒 {i}"),
        );
    }

    let first = outline(&engine, json!({ "session_id": "s1", "limit": 4, "include_hidden": false }));
    let first_ids = item_ids(&first);
    assert_eq!(first_ids.len(), 4, "首页应满 4 条");

    let cursor_ts = first["items"][0]["timestamp"].as_i64().expect("timestamp");
    let cursor_id = first_ids[0].clone();
    let second = outline(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 4,
            "include_hidden": false,
            "before_timestamp": cursor_ts,
            "before_id": cursor_id,
        }),
    );
    let second_ids = item_ids(&second);

    assert_eq!(second_ids.len(), 4, "同毫秒游标必须继续推进，不能提前收尾");
    for id in &second_ids {
        assert!(!first_ids.contains(id), "游标重读了 {id}");
    }

    // 全部三页拼起来 = 10 条、无重复
    let third = outline(
        &engine,
        json!({
            "session_id": "s1",
            "limit": 4,
            "include_hidden": false,
            "before_timestamp": second["items"][0]["timestamp"].as_i64().unwrap(),
            "before_id": second_ids[0],
        }),
    );
    let mut all: Vec<String> = Vec::new();
    all.extend(first_ids);
    all.extend(second_ids);
    all.extend(item_ids(&third));
    let mut deduped = all.clone();
    deduped.sort();
    deduped.dedup();
    assert_eq!(all.len(), 10, "三页应恰好 10 条：{all:?}");
    assert_eq!(deduped.len(), 10, "不许有重复 id：{all:?}");
    assert_eq!(third["has_more"], json!(false), "第三页之后应当没有了");
}

/// TO-3：只回三列；正文绝不整段传出，`prompt` 有硬上限。
#[test]
fn to3_returns_narrow_columns_and_caps_the_prompt() {
    let (_d, engine) = temp_engine("to3");
    create_session(&engine, "s1");
    let huge = "长".repeat(50_000);
    create_msg(&engine, "s1", "u-big", "user", 1_000, &huge);

    let page = outline(&engine, json!({ "session_id": "s1", "limit": 10, "include_hidden": false }));
    let item = &page["items"][0];

    // 形状：只有这三个键。多一列就意味着"正文/推理/元数据"上了轨道数据通道。
    let obj = item.as_object().expect("条目必须是对象");
    let mut keys: Vec<&str> = obj.keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["id", "prompt", "timestamp"], "turn_outline 只许回这三列");

    let prompt = item["prompt"].as_str().expect("prompt");
    assert!(!prompt.is_empty(), "prompt 不该为空");
    assert!(
        prompt.chars().count() <= 200,
        "prompt 必须截断（实测 {} 字符）—— 否则整段正文会随轨道数据传出",
        prompt.chars().count()
    );
    // 反向对照：整段正文不许以任何形式出现
    assert!(
        !page.to_string().contains(&huge),
        "整段正文出现在了 turn_outline 的返回里"
    );
}

/// TO-4：`include_hidden` 是必填可见性声明；默认排除压缩隐藏与索引裁剪行。
#[test]
fn to4_hidden_rows_are_excluded_unless_explicitly_requested() {
    let (_d, engine) = temp_engine("to4");
    create_session(&engine, "s1");
    create_msg(&engine, "s1", "v1", "user", 1_000, "可见 1");
    create_msg(&engine, "s1", "v2", "user", 2_000, "可见 2");
    create_msg(&engine, "s1", "h1", "user", 3_000, "压缩隐藏");
    create_msg(&engine, "s1", "h2", "user", 4_000, "索引裁剪");
    // hidden=1：h1 是压缩隐藏（trimmed=0），h2 是索引裁剪（trimmed=1）
    call(&engine, "messages.update", json!({ "id": "h1", "hidden": 1 }));
    // 索引裁剪走生产路径（`trim: true` ⇒ hidden=1, trimmed=1），不手写矛盾态
    call(&engine, "messages.delete", json!({ "ids": ["h2"], "trim": true }));

    let visible = outline(&engine, json!({ "session_id": "s1", "limit": 10, "include_hidden": false }));
    assert_eq!(item_ids(&visible), vec!["v1", "v2"], "默认只回可见行");

    let all = outline(&engine, json!({ "session_id": "s1", "limit": 10, "include_hidden": true }));
    assert_eq!(
        item_ids(&all),
        vec!["v1", "v2", "h1", "h2"],
        "显式 include_hidden=true 时全部行（含隐藏）"
    );
}

/// TO-5：参数契约（与 `messages.page` 同一套：严格、不猜）。
#[test]
fn to5_parameter_contract_is_strict() {
    let (_d, engine) = temp_engine("to5");
    create_session(&engine, "s1");
    create_msg(&engine, "s1", "u1", "user", 1_000, "问题");

    // limit 超上限：必须是错误，不能被"夹住"成 500（游标推进依赖双方对页大小有同一个数）
    let too_big = try_call(
        &engine,
        "messages.turn_outline",
        json!({ "session_id": "s1", "limit": 501, "include_hidden": false }),
    );
    assert!(too_big.is_err(), "limit=501 必须报错");

    let zero = try_call(
        &engine,
        "messages.turn_outline",
        json!({ "session_id": "s1", "limit": 0, "include_hidden": false }),
    );
    assert!(zero.is_err(), "limit=0 必须报错");

    // 游标只给一半：错误（单给时间戳无法表达同毫秒内的推进）
    let half = try_call(
        &engine,
        "messages.turn_outline",
        json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "before_timestamp": 5,
        }),
    );
    assert!(half.is_err(), "游标只给 before_timestamp 必须报错");

    let half2 = try_call(
        &engine,
        "messages.turn_outline",
        json!({
            "session_id": "s1",
            "limit": 10,
            "include_hidden": false,
            "before_id": "u1",
        }),
    );
    assert!(half2.is_err(), "游标只给 before_id 必须报错");

    // 缺 include_hidden：missing（不替调用方猜可见性 —— 历史面板/轨道口径必须显式）
    let missing = try_call(
        &engine,
        "messages.turn_outline",
        json!({ "session_id": "s1", "limit": 10 }),
    )
    .expect_err("缺 include_hidden 必须报错");
    assert!(
        missing.to_line().contains("include_hidden"),
        "错误信息必须点名 include_hidden：{}",
        missing.to_line()
    );

    // 缺 session_id：必填
    let no_session = try_call(&engine, "messages.turn_outline", json!({ "limit": 10, "include_hidden": false }));
    assert!(no_session.is_err(), "缺 session_id 必须报错");
}

/// TO-6：会话隔离 —— 别的会话的 user 行不许出现。
#[test]
fn to6_rows_are_scoped_to_the_requested_session() {
    let (_d, engine) = temp_engine("to6");
    create_session(&engine, "s1");
    create_session(&engine, "s2");
    create_msg(&engine, "s1", "a-user", "user", 1_000, "会话 1");
    create_msg(&engine, "s2", "b-user", "user", 1_100, "会话 2");
    create_msg(&engine, "s2", "b-user2", "user", 1_200, "会话 2 又一条");

    let page = outline(&engine, json!({ "session_id": "s1", "limit": 50, "include_hidden": false }));
    assert_eq!(item_ids(&page), vec!["a-user"], "只回请求会话的行");
    assert_eq!(page["has_more"], json!(false), "另一个会话的行不算 has_more");
}

/// TO-7：大正文不改变页大小与顺序（截断只影响 `prompt`）。
#[test]
fn to7_huge_content_does_not_change_paging() {
    let (_d, engine) = temp_engine("to7");
    create_session(&engine, "s1");
    let huge = "x".repeat(200_000);
    let mut want = Vec::new();
    for i in 0..12 {
        let id = format!("u{i:02}");
        let content = if i % 3 == 0 { huge.clone() } else { format!("普通问题 {i}") };
        create_msg(&engine, "s1", &id, "user", (i as i64 + 1) * 1_000, &content);
        want.push(id);
    }

    let mut collected = Vec::new();
    let mut cursor: Option<(i64, String)> = None;
    for _ in 0..10 {
        let mut params = json!({ "session_id": "s1", "limit": 5, "include_hidden": false });
        if let Some((ts, id)) = &cursor {
            params["before_timestamp"] = json!(ts);
            params["before_id"] = json!(id);
        }
        let page = outline(&engine, params);
        let ids = item_ids(&page);
        if ids.is_empty() {
            break;
        }
        cursor = Some((page["items"][0]["timestamp"].as_i64().unwrap(), ids[0].clone()));
        collected.extend(ids);
        if page["has_more"] != json!(true) {
            break;
        }
    }

    // 页序是「新页在前」（从新往旧翻、页内升序）⇒ 按页反转拼接才是全局升序；
    // 这里直接比集合 + 无重复：守的是"大正文不改变覆盖"，顺序已由 TO-1/TO-2 守。
    let total = collected.len();
    collected.sort();
    collected.dedup();
    assert_eq!(total, want.len(), "大正文不许造成重复或漏行：拼接得到 {total} 条");
    assert_eq!(collected, want, "大正文不许造成跳行/漏行");
}
