//! 仓储命令（P1 第一切片：配置面 + 只追加面 + 消息/会话核心）
//!
//! 渲染侧**只**能通过这些语义化命令访问数据（`src/core/storage/port.ts` 的 `StorageDataPort`）。
//! 命令清单与 `tools/audit/storage-inventory.mjs` 的归类一一对应，后续按 P3 顺序补齐到 82 个。
//!
//! 约定：
//! - 参数是结构化 JSON（不接受 SQL 片段）；
//! - 列表读一律分页（`limit` 被 `MAX_ROWS_PER_QUERY` 夹住），返回 `{ items, has_more, next_cursor }`；
//! - 写一律走 `Engine::write_tx`（单事务、全成或全败）。

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, OptionalExtension, Row};
use serde::Serialize;
use serde_json::{json, Value};

use crate::content::is_content_table;
use crate::engine::{Engine, MAX_BYTES_PER_QUERY, MAX_ROWS_PER_QUERY};
use crate::error::{DbError, DbResult, ErrorCode};
use crate::schema::now_ms;

// ========== 小工具 ==========
//
// 参数取值一律**严格**：类型不对就报错，不做静默强转。
// （迁移前渲染侧大量使用 `String(x ?? "")`，那种静默兜底正是 A 类"静默空写"的温床；
//   存储边界上宁可返回 UNSUPPORTED/OTHER 让调用方看见，也不要写进一行看起来成功的垃圾数据。）

/// 取可选字符串：非字符串一律报错（`null` 视为"未提供"）
pub fn opt_text(v: &Value, key: &str) -> DbResult<Option<String>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(other) => Err(DbError::invalid(key, format!("期望字符串，收到 {other}"))),
    }
}

/// 取必填字符串
pub fn req_text(v: &Value, key: &str) -> DbResult<String> {
    opt_text(v, key)?.ok_or_else(|| DbError::missing(key))
}

pub fn opt_i64(v: &Value, key: &str) -> DbResult<Option<i64>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(
            n.as_i64()
                .ok_or_else(|| DbError::invalid(key, format!("期望整数，收到 {n}")))?,
        )),
        Some(other) => Err(DbError::invalid(key, format!("期望整数，收到 {other}"))),
    }
}

/// 必填的整数参数（缺了就是参数错误，不静默取默认值 —— 删除类命令靠它拿到水位线）
pub fn req_i64(v: &Value, key: &str) -> DbResult<i64> {
    opt_i64(v, key)?.ok_or_else(|| DbError::missing(key))
}

/// 取可选的字符串数组（严格：出现即必须是非空字符串数组；`null` 视为未提供）。
///
/// 用途：`events.latest` 的 `event_types` 过滤。类型不对就报错 ——
/// 静默忽略过滤条件会让调用方拿到"全类型最大值"却以为拿到了子集最大值
/// （时间上下文就会因此把工具/维护事件的时间当成"上一条消息"的时间）。
pub fn opt_text_list(v: &Value, key: &str) -> DbResult<Option<Vec<String>>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for (i, item) in items.iter().enumerate() {
                match item {
                    Value::String(s) => out.push(s.clone()),
                    other => {
                        return Err(DbError::invalid(
                            key,
                            format!("第 {i} 项期望字符串，收到 {other}"),
                        ))
                    }
                }
            }
            if out.is_empty() {
                return Err(DbError::invalid(key, "不能为空数组（省略即不过滤）"));
            }
            Ok(Some(out))
        }
        Some(other) => Err(DbError::invalid(
            key,
            format!("期望字符串数组，收到 {other}"),
        )),
    }
}

pub fn limit_of(v: &Value) -> DbResult<usize> {
    let raw = opt_i64(v, "limit")?.unwrap_or(100);
    if raw < 1 {
        return Err(DbError::invalid("limit", "必须 ≥ 1"));
    }
    // 超上限不是错误：夹住即可（渲染侧分页可能按"要 10000 条"来试，实际给 5000 条 + has_more）
    Ok(raw.min(MAX_ROWS_PER_QUERY as i64) as usize)
}

pub fn offset_of(v: &Value) -> DbResult<usize> {
    let raw = opt_i64(v, "offset")?.unwrap_or(0);
    if raw < 0 {
        return Err(DbError::invalid("offset", "必须 ≥ 0"));
    }
    Ok(raw as usize)
}

/// JSON → SQLite 绑定值（**拥有所有权**，不用 `Box::leak`，也不依赖借用生命周期）
pub fn to_sql_value(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else {
                SqlValue::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        // 对象/数组按 JSON 文本存（与渲染侧 `JSON.stringify` 落库的既有约定一致）
        other => SqlValue::Text(other.to_string()),
    }
}

#[derive(Serialize)]
struct PageOut {
    items: Vec<Value>,
    has_more: bool,
    next_cursor: Option<String>,
}

/// 分页收尾：查询时多取一行用来判断 `has_more`，这里丢掉多的那行。
///
/// ## 字节预算（第 44 轮：把 `MAX_BYTES_PER_QUERY` 真正实施起来）
///
/// `engine.rs` 里 `MAX_BYTES_PER_QUERY = 16 MiB` 从第 20 轮起就存在，
/// 但它**只被导出、只被 `capabilities()` 当卖点广告出去**，全 crate 没有任何执行点
/// —— 唯一真正生效的上限是行数（`MAX_ROWS_PER_QUERY`）。
/// 而行数上限挡不住大 payload：审计用真机实测**单行返回 204,963 B**，
/// 于是应用内 `messages.list limit=5000` 已经返回过 **7,801,077 B**，
/// 推算 5000 条 × 200 KB 的会话一次读可达 **约 1 GB** ——
/// 这个数字要穿过 IPC 序列化、穿过 WebView 桥、再在渲染进程里驻留。
/// 也就是说：**被公开承诺的上限是假的**，而在"库是索引、正文可以很大"的设计下，
/// 这个假承诺迟早会以"打开大会话就卡死/爆内存"的形态暴露。
///
/// 所以按**累计字节**截断，并把 `has_more = true` 交给调用方继续翻页
/// （与行数上限共用同一套分页语义，调用方不需要区分是被哪种上限截断的）。
/// 至少保留一行：否则"单行就超预算"会让每一页都为空 → 调用方永远翻不到它，成为死循环。
fn paged(mut items: Vec<Value>, limit: usize, offset: usize) -> PageOut {
    let mut has_more = items.len() > limit;
    if has_more {
        items.truncate(limit);
    }
    if cap_by_bytes(&mut items) {
        has_more = true;
    }
    let kept = items.len();
    PageOut {
        items,
        has_more,
        next_cursor: if has_more {
            // 注意：`next_cursor` 是**偏移量**语义，按行数推进。
            // 字节截断时"这一页少给了几行"，但偏移必须按**实际给出的行数**推进，
            // 否则会跳过数据（按 `offset + limit` 推进会漏掉被字节截断的那部分）。
            Some((offset + kept).to_string())
        } else {
            None
        },
    }
}

/// 按 `MAX_BYTES_PER_QUERY` 截断，返回"是否发生了截断"。
///
/// **唯一的字节预算实现**：`paged`（所有分页读）与 `fts.search` 都走它 ——
/// 两处各写一份的话，迟早会出现"某条读路径忘了实施"，
/// 而 `MAX_BYTES_PER_QUERY` 之所以值得单独抽出来讲，正是因为它**曾经只被广告、从未实施**。
///
/// 至少保留一行：否则"单行就超预算"会让每一页都为空 → 调用方永远翻不到它，成为死循环。
pub fn cap_by_bytes(items: &mut Vec<Value>) -> bool {
    let mut used = 0usize;
    let mut kept = 0usize;
    for it in items.iter() {
        // 序列化长度 ≈ 实际过线的字节量（key 与分隔符的差异在 16 MiB 量级下可忽略）
        let n = serde_json::to_string(it).map(|s| s.len()).unwrap_or(0);
        if kept > 0 && used + n > MAX_BYTES_PER_QUERY {
            items.truncate(kept);
            return true;
        }
        used += n;
        kept += 1;
    }
    false
}

// ========== 配置面 ==========

pub fn settings_get_all(engine: &Engine) -> DbResult<Value> {
    engine.with_conn(|conn| {
        let mut stmt = conn
            .prepare("SELECT key, value FROM settings")
            .map_err(DbError::from)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(DbError::from)?;
        let mut map = serde_json::Map::new();
        for row in rows {
            let (k, v) = row.map_err(DbError::from)?;
            map.insert(k, json!(v));
        }
        Ok(Value::Object(map))
    })
}

pub fn settings_set(engine: &Engine, p: &Value) -> DbResult<Value> {
    let key = req_text(p, "key")?;
    // `value` 列是 NOT NULL：`null` 的语义是"保留原值、只刷新 updated_at"（与渲染侧 `INSERT OR REPLACE` 一致）
    let text = match p.get("value") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => Some(other.to_string()),
    };
    let now = now_ms();
    engine.write_tx(|tx| {
        let n = match text {
            Some(v) => tx.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, v, now],
            ),
            None => tx.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, '', ?2) \
                 ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at",
                params![key, now],
            ),
        }
        .map_err(DbError::from)?;
        Ok(json!({ "written": n, "key": key }))
    })
}

pub fn settings_remove(engine: &Engine, p: &Value) -> DbResult<Value> {
    let key = req_text(p, "key")?;
    engine.write_tx(|tx| {
        let n = tx
            .execute("DELETE FROM settings WHERE key = ?1", params![key])
            .map_err(DbError::from)?;
        if n == 0 {
            return Err(DbError::new(
                ErrorCode::NotFound,
                format!("settings.remove 未命中任何行：key={key}"),
            ));
        }
        Ok(json!({ "written": n, "key": key }))
    })
}

// ========== 只追加面 ==========
//
// ## seq 由谁分配（第 92 波的重要发现）
//
// `session_events.seq` 是 SQLite 的 `INTEGER PRIMARY KEY AUTOINCREMENT` —— 一个**全局**单调计数，
// 不是每会话从 1 开始（实测生产库：两个会话的事件 seq 交替递增，最大 2197）。因此：
// - 渲染侧**不能**本地预分配 seq（不知道全局水位，会撞主键）；
// - 必须由这边在事务里让表自己分配，并把**真实 seq 返回**给调用方。
//
// 返回真实 seq 的额外好处：渲染侧的内存镜像（事件回放用）能精确对齐数据库，
// 于是"本地刚追加的事件"和"从库读回的事件"顺序完全一致。

pub fn events_append(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let event_type = req_text(p, "event_type")?;
    let payload = p.get("payload").cloned().unwrap_or_else(|| json!({}));
    let payload_str = payload.to_string();
    let ts = opt_i64(p, "timestamp")?.unwrap_or_else(now_ms);
    engine.write_tx(|tx| {
        tx.execute(
            "INSERT INTO session_events (session_id, event_type, payload, timestamp) VALUES (?1, ?2, ?3, ?4)",
            params![session_id, event_type, payload_str, ts],
        )
        .map_err(DbError::from)?;
        let seq = tx.last_insert_rowid();
        Ok(json!({ "written": 1, "seq": seq }))
    })
}

/// 批量追加事件（单事务，seq 连续分配）。
///
/// 与逐条 `events.append` 的区别不只是性能：批量在一个事务里分配 seq，
/// 因此**这一批**事件的 seq 一定连续（中间不会被别的写入插进来）。
///
/// ⚠️ 第 60 轮修正：这里原来还有一句"渲染侧的回放逻辑靠连续性判断'有没有缺口'"——
/// **是假的**，渲染侧没有任何地方用 seq 连续性做判断（全仓搜 `seq + 1` 只有
/// `rust-port.ts` 的"下一页从哪读"，不是缺口检测）。而且这个判据本身也不可能成立：
/// 压缩（`events_compact`）与维护删行都会留下**永久** seq 空洞，
/// 实测生产库 3112 条事件、364 个空洞、seq 最大 3476 —— "连续"从来不是不变量。
/// 真正要守的是**顺序单调**（seq 全表 AUTOINCREMENT，见上），不是连续。
pub fn events_append_batch(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let events = p
        .get("events")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("events（数组）"))?;
    if events.is_empty() {
        return Err(DbError::invalid("events", "不能为空数组"));
    }
    // 事务外先解析校验（参数错误不该留下半个事务）
    let mut parsed: Vec<(String, String, i64)> = Vec::with_capacity(events.len());
    for (i, e) in events.iter().enumerate() {
        let ty = req_text(e, "type")?;
        let payload = e.get("payload").cloned().unwrap_or_else(|| json!({}));
        let ts = opt_i64(e, "timestamp")?.unwrap_or_else(|| now_ms() + i as i64);
        parsed.push((ty, payload.to_string(), ts));
    }
    engine.write_tx(|tx| {
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO session_events (session_id, event_type, payload, timestamp) VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(DbError::from)?;
        let mut seqs: Vec<i64> = Vec::with_capacity(parsed.len());
        for (ty, payload, ts) in &parsed {
            stmt.execute(params![session_id, ty, payload, ts])
                .map_err(DbError::from)?;
            seqs.push(tx.last_insert_rowid());
        }
        Ok(json!({ "written": seqs.len(), "seqs": seqs }))
    })
}

/// 事件行的列 → 值映射（`events.list` / `events.page` 共用**一份**）。
///
/// 抽成函数的理由与 `MESSAGE_SELECT` 相同：两条读路径各写一份 JSON 形状，
/// 迟早会出现"一条命令多返回/少返回一列"而调用方只对其中一条写了断言。
fn event_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "seq": r.get::<_, i64>(0)?,
        "session_id": r.get::<_, String>(1)?,
        "type": r.get::<_, String>(2)?,
        "payload": r.get::<_, String>(3)?,
        "timestamp": r.get::<_, i64>(4)?,
    }))
}

/// 读事件（分页；`from_seq` 用于"从某个水位之后读"，回放与增量同步都靠它）
pub fn events_list(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = limit_of(p)?;
    let from_seq = opt_i64(p, "from_seq")?;
    let to_seq = opt_i64(p, "to_seq")?;
    let order_desc = p.get("order").and_then(|x| x.as_str()) == Some("desc");
    engine.with_conn(|conn| {
        let mut sql = String::from(
            "SELECT seq, session_id, event_type, payload, timestamp FROM session_events WHERE session_id = ?1",
        );
        let mut idx = 2;
        if from_seq.is_some() {
            sql.push_str(&format!(" AND seq >= ?{idx}"));
            idx += 1;
        }
        if to_seq.is_some() {
            sql.push_str(&format!(" AND seq <= ?{idx}"));
            idx += 1;
        }
        sql.push_str(if order_desc {
            " ORDER BY seq DESC"
        } else {
            " ORDER BY seq ASC"
        });
        sql.push_str(&format!(" LIMIT ?{idx}"));

        // 绑定：按占位符顺序拼参数
        let mut vals: Vec<rusqlite::types::Value> = vec![rusqlite::types::Value::Text(session_id.clone())];
        if let Some(f) = from_seq {
            vals.push(rusqlite::types::Value::Integer(f));
        }
        if let Some(t) = to_seq {
            vals.push(rusqlite::types::Value::Integer(t));
        }
        // 多取一行判断 has_more
        vals.push(rusqlite::types::Value::Integer((limit + 1) as i64));

        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(vals.iter()), event_row)
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        let has_more = items.len() > limit;
        if has_more {
            items.truncate(limit);
        }
        Ok(json!({ "items": items, "has_more": has_more, "next_cursor": Value::Null }))
    })
}

/// `events.page` 的 `limit` 硬上限（与 `messages.page` 同一契约：1..=500）。
///
/// 与 `MAX_ROWS_PER_QUERY`（5000）分开：分页 API 的上限是**契约**，
/// 调用方按它决定"翻多少轮"，不该被松紧不同的夹取悄悄改变。
const EVENTS_PAGE_MAX_LIMIT: i64 = 500;

/// 事件的最新时间戳/水位（**只回聚合，不回事件行**）。
///
/// ## 为什么需要它
///
/// `time-context` 每轮都要回答"距上一条模型可见消息过了多久"。它原来用
/// `readAll(sessionId)` 把**整会话事件**读进内存再从尾部扫 —— 大会话上这是每轮一次
/// 无界读（事件 payload 里还有工具输出，单条可达数百 KB）。
/// 这里用一次 `MAX(timestamp)` 聚合回答同一个问题：引擎侧内存 O(1)、返回 O(1)。
///
/// ## 参数
///
/// - `session_id`：必填；
/// - `event_types`：可选（非空字符串数组）。给了就只在这些类型上取最大值 ——
///   `time-context` 必须显式给 `["user_message","assistant_text","tool_result"]`，
///   否则 `tool_call` / `session_meta` / 维护事件的更晚时间戳会把"上次活动"算错。
///
/// ## 返回
///
/// `{ max_timestamp, max_seq, count }`：
/// - `max_timestamp`：过滤范围内的最大时间戳；没有事件 → `null`（**不是 0**：
///   0 是一个合法时间戳，用它表示"没有"会把 1970 年的事件和空会话混为一谈）；
/// - `max_seq`：过滤范围内的最大 seq（会话内水位；没有事件 → 0）；
/// - `count`：过滤范围内的行数（调用方据此区分"空"与"读不到"）。
///
/// ⚠️ `max_timestamp` 与 `max_seq` 是**两条独立聚合**，可能来自不同的行：
/// 时间戳允许由调用方写入（`events.append` 的 `timestamp` 参数），seq 才是插入顺序。
/// 需要"最新那条的 seq 与时间戳"时不能用它。
pub fn events_latest(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let event_types = opt_text_list(p, "event_types")?;
    engine.with_conn(|conn| {
        let mut sql = String::from(
            "SELECT MAX(timestamp), MAX(seq), COUNT(*) FROM session_events WHERE session_id = ?1",
        );
        let mut vals: Vec<SqlValue> = vec![SqlValue::Text(session_id)];
        if let Some(types) = &event_types {
            let mut marks = Vec::with_capacity(types.len());
            for t in types {
                vals.push(SqlValue::Text(t.clone()));
                marks.push(format!("?{}", vals.len()));
            }
            sql.push_str(&format!(" AND event_type IN ({})", marks.join(",")));
        }
        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let (max_timestamp, max_seq, count): (Option<i64>, Option<i64>, i64) = stmt
            .query_row(params_from_iter(vals.iter()), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(DbError::from)?;
        Ok(json!({
            "max_timestamp": max_timestamp,
            "max_seq": max_seq.unwrap_or(0),
            "count": count,
        }))
    })
}

/// 会话事件的 **keyset 分页**（`after_seq` 游标，页内按 seq 升序）。
///
/// ## 与 `events.list` 的关系
///
/// 两者读同一张表、共用 `event_row`；区别只在游标语义：
/// - `events.list` 的 `from_seq` 是**闭区间**（`seq >= from`），调用方自己算下一页起点；
/// - 本命令的 `after_seq` 是**开区间**（`seq > after_seq`），下一页直接传回
///   `next_after_seq`（本页最后一行的 seq）即可 —— 并发插入/删除不会造成跳行或重读。
///
/// ## 参数
///
/// - `session_id`：必填；
/// - `limit`：必填，**严格** 1..=500（不沿用 `limit_of` 的"超限夹住"：游标推进依赖
///   调用方与引擎对"一页最多多少行"有同一个数）；
/// - `after_seq`：可选，必须 ≥ 0（给 0 等价于从头读）。
///
/// ## 返回
///
/// `{ items, has_more, next_after_seq, total }`：
/// - `items`：升序的一页（不是整会话）；
/// - `has_more`：`n+1` 行或**字节预算**截断时为 true（至少保留一行，
///   用 `next_after_seq` 继续，不会出现空页死循环）；
/// - `next_after_seq`：本页最后一行的 seq（空页 → `null`）；
/// - `total`：整个会话的行数（COUNT，**不随游标变化**，与 `messages.page` 同口径）。
pub fn events_page(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = req_i64(p, "limit")?;
    if !(1..=EVENTS_PAGE_MAX_LIMIT).contains(&limit) {
        return Err(DbError::invalid(
            "limit",
            format!("必须是 1..={EVENTS_PAGE_MAX_LIMIT}，收到 {limit}"),
        ));
    }
    let after_seq = opt_i64(p, "after_seq")?;
    if let Some(after) = after_seq {
        if after < 0 {
            return Err(DbError::invalid("after_seq", "必须 ≥ 0"));
        }
    }
    engine.with_conn(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM session_events WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        let mut sql = String::from(
            "SELECT seq, session_id, event_type, payload, timestamp FROM session_events WHERE session_id = ?1",
        );
        let mut vals: Vec<SqlValue> = vec![SqlValue::Text(session_id)];
        if let Some(after) = after_seq {
            vals.push(SqlValue::Integer(after));
            sql.push_str(&format!(" AND seq > ?{}", vals.len()));
        }
        let limit_ph = vals.len() + 1;
        // 多取一行判断 has_more（比再跑一次 COUNT 便宜，且与字节截断共用同一套语义）
        sql.push_str(&format!(" ORDER BY seq ASC LIMIT ?{limit_ph}"));
        vals.push(SqlValue::Integer(limit + 1));

        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter()), event_row)
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        let mut has_more = items.len() > limit as usize;
        if has_more {
            items.truncate(limit as usize);
        }
        // 字节预算：与 all 分页读共用 `cap_by_bytes`（至少保留一行）
        if cap_by_bytes(&mut items) {
            has_more = true;
        }
        let next_after_seq = items
            .last()
            .and_then(|v| v.get("seq"))
            .cloned()
            .unwrap_or(Value::Null);
        Ok(json!({
            "items": items,
            "has_more": has_more,
            "next_after_seq": next_after_seq,
            "total": total,
        }))
    })
}

/// 事件计数（诊断与"权威副本是否齐全"的判断）
pub fn events_count(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    engine.with_conn(|conn| {
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM session_events WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        Ok(json!({ "count": n }))
    })
}

/// 全局 seq 水位（渲染侧的内存镜像启动时用它对齐；注意它是**全局**水位，不是每会话）
pub fn events_watermark(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = opt_text(p, "session_id")?;
    engine.with_conn(|conn| {
        let (max_seq, count): (Option<i64>, i64) = match &session_id {
            Some(s) => conn
                .query_row(
                    "SELECT MAX(seq), COUNT(*) FROM session_events WHERE session_id = ?1",
                    params![s],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(DbError::from)?,
            None => conn
                .query_row("SELECT MAX(seq), COUNT(*) FROM session_events", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .map_err(DbError::from)?,
        };
        Ok(json!({
            "max_seq": max_seq.unwrap_or(0),
            "count": count,
            "scope": session_id.unwrap_or_else(|| "<all>".to_string()),
        }))
    })
}

/// 删除会话的全部事件（级联清理时用）
///
/// ## ⚠️ 第 45 轮：这里原来**绕过了批量删除闸门**（Z-6）
///
/// 审计实测（真 CLI，`session_events` 4000 行）：
/// ```text
/// crud.delete { table: "session_events", where: { session_id: "s1" } }
///   → 被闸门拒绝（上限 50）
/// events.delete_session { session_id: "s1" }
///   → {"ok":true,"result":{"written":4000}}      # 无条件删光
/// ```
/// 而它**是生产路径**：`rust-port.ts` 的 `EventsPort.deleteSession` 直连这条命令。
/// 也就是说"闸门装了，但装的不是生产路径"—— 这正是第 44 轮装闸门时要防的那类事故形态
/// （规模不体现在参数里 + 后果不可逆）。
///
/// 现在复用与 `crud.delete` / `sessions.delete` **同一份**判据
/// （`measure_delete_impact` + `guard_cascade_scope`），`confirmed` 取参数里的 `confirm_bulk`。
/// 于是"删 4000 条事件"这件事要么被拒绝（并报出规模），要么调用方显式说"我确认"。
pub fn events_delete_session(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);
    engine.write_tx(|tx| {
        let (n, impact) = crate::crud::measure_delete_impact(tx, || {
            tx.execute("DELETE FROM session_events WHERE session_id = ?1", params![session_id])
                .map_err(DbError::from)
        })?;
        crate::crud::guard_cascade_scope(
            &format!("删除会话 {session_id} 的全部事件"),
            impact,
            confirmed,
        )?;
        // 规模如实给出（即使被拒绝，调用方在错误文案里也已经看到 impact 这个数）
        Ok(json!({ "written": n, "affected_rows": impact }))
    })
}

/// 压缩：把一段事件替换为一条快照，**占用锚点事件自己的 seq**。
///
/// 为什么必须保留锚点 seq（而不是用新的最大 seq）：回放逻辑靠 seq 单调来保证
/// "快照排在被它覆盖的事件之后"。用新 seq 会让快照跑到未来，删掉旧事件后投影就缺段了
/// —— 渲染侧早先正是踩了这个坑（所以裁剪默认关掉过）。
///
/// ## ⚠️ 第 45 轮：这里也**绕过了批量删除闸门**（Z-6），现在的口径是"内部维护路径 + 如实报账"
///
/// 审计实测：它一次能删掉任意规模的事件而**不受 `BULK_DELETE_LIMIT` 约束**。
/// 与 `events.delete_session` 的处理**刻意不同**，理由必须写清楚（否则就是"留一条无判据的删除路径"）：
///
/// - `events.compact` **不是**"把语料删掉"，而是**有损替换**：删掉的 `seq < cutoff_seq` 段
///   先被 `snapshot_seq` 上那条 `session_snapshot` 覆盖（锚点必须真实存在，否则直接 `not_found`）。
///   也就是说"删多少"这件事由**快照**兜住 —— 这正是它存在的意义，
///   而要求调用方再传一次 `confirm_bulk` 只会让维护路径在正常场景下报错（闸门的作用域
///   必须等于它要防的事故的作用域，见 `CASCADE_GUARD_ROOTS` 的说明）。
/// - 但"内部路径"**不等于**"无判据"：这里做了两件事让规模可见：
///   ① 返回里**如实给出** `affected_rows`（含级联、已剔除审计行的净影响），
///      调用方与审计日志都能看到"这一次删了多少行"；
///   ② `enforce_limit: true` 时按与 `crud.delete` **同一份**判据拒绝
///      （想让维护路径也受闸门约束的调用方可以显式打开；默认关，因为维护路径本身是合法的）。
/// - 删掉的**不是 meta 事件**（`event_type <> 'session_meta'`）：会话身份必须留下，
///   这与"整会话删光"（`events.delete_session`，受闸门约束）是完全不同的量级。
pub fn events_compact(
    engine: &Engine,
    p: &Value,
) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let snapshot_seq = req_i64(p, "snapshot_seq")?;
    let payload = p.get("payload").cloned().unwrap_or_else(|| json!({}));
    let cutoff_seq = req_i64(p, "cutoff_seq")?;
    let ts = opt_i64(p, "timestamp")?.unwrap_or_else(now_ms);
    // 维护路径默认放行；显式 `enforce_limit: true` 时按 crud.delete 同一份判据拒绝
    let enforce_limit = p.get("enforce_limit").and_then(|x| x.as_bool()).unwrap_or(false);
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);
    engine.write_tx(|tx| {
        // 锚点必须真实存在，否则"压缩"会凭空造出一条孤立快照
        let exists: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM session_events WHERE session_id = ?1 AND seq = ?2",
                params![session_id, snapshot_seq],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        if exists == 0 {
            return Err(DbError::not_found(format!(
                "锚点事件不存在：session={session_id} seq={snapshot_seq}"
            )));
        }
        tx.execute(
            "INSERT OR REPLACE INTO session_events (seq, session_id, event_type, payload, timestamp) \
             VALUES (?1, ?2, 'session_snapshot', ?3, ?4)",
            params![snapshot_seq, session_id, payload.to_string(), ts],
        )
        .map_err(DbError::from)?;
        // 删掉锚点之前的非 meta 事件（meta 必须保留：它承载会话身份）
        let (removed, impact) = crate::crud::measure_delete_impact(tx, || {
            tx.execute(
                "DELETE FROM session_events WHERE session_id = ?1 AND seq < ?2 AND event_type <> 'session_meta'",
                params![session_id, cutoff_seq],
            )
            .map_err(DbError::from)
        })?;
        if enforce_limit {
            crate::crud::guard_cascade_scope(
                &format!("压缩会话 {session_id} 的历史事件（替换为快照）"),
                impact,
                confirmed,
            )?;
        }
        Ok(json!({
            "removed_events": removed,
            // `snapshot_seq` 保持既有形状（调用方可能已经依赖它）
            "snapshot_seq": snapshot_seq,
            // 规模**如实给出**：这是"内部路径放行"的前提（见函数头说明）
            "affected_rows": impact,
            "enforce_limit": enforce_limit,
        }))
    })
}

/// 文本事件去重：把**载荷逐字节相同**的 `user_message` / `assistant_text` 收敛成一条。
///
/// ## 为什么需要它（O-31）
///
/// 1.16.175 及更早的版本里，页面每次重载都会把当前会话的消息**再落库一遍**
/// （`appendMessageTextEvent` 的指纹表是进程内内存态，重载即清空）。
/// 真机实测（2026-09，用户库副本）：`session_events` 共 8425 行，其中文本事件 6327 行，
/// **只有 253 条是不同的**（6073 行是完全重复，最大重数 218 次）。
/// 1.16.176 修好了"不再新增"，但**已经写进去的还在**。
///
/// ## 判据：为什么保留 `MIN(seq)` 而不是"最新一条"
///
/// `event-projection.ts` 的两条语义共同决定了这一点：
/// - `applyUserMessage`：`if (state.messages.some(m => m.id === payload.messageId)) return;`
///   —— **首次写入胜出**，且该消息在派生列表里的**位置**由首次那条的 seq 决定；
/// - `applyAssistantText`：位置同样由**首次**那条决定（`push`），只有正文是后写覆盖。
///
/// 本命令只删**载荷逐字节相同**的行，所以正文保留哪条都一样；真正会被改变的是**位置**。
/// 保留 `MIN(seq)` 才能让"删前回放"与"删后回放"产出**同一个消息序列**。
/// 若按"保留最新"删，消息会被整体往后挪 —— 那是静默的回放等价性破坏
/// （`events_dedup_text_keeps_replay_equivalent` 就是钉这件事的用例）。
///
/// ## 安全性（判据必须写在签名旁边，否则就是"一条没有判据的删除路径"）
///
/// - **类型范围刻意只有两种文本事件**：它们不携带被别的行引用的 id。
///   `tool_call` / `tool_result` 靠 `toolCallId` 互相引用，**不在范围内** ——
///   删掉较早的 `tool_call` 会让 `tool_result` 变成孤儿（`event-projection` 的结构检查会报）。
/// - 判据是**载荷逐字节相同**（`d.payload = session_events.payload`），不是"正文像"。
///   正文被改写过（同一 `messageId`、不同正文）的行**一条都不会被删**：
///   真机读数里这种行是 **0** 条，但那不等于可以顺手删掉 —— 它是正文被改写的合法历史。
/// - `apply` 默认 **false**（干跑）：调用方必须显式说要删才动库。
/// - 走 `measure_delete_impact` 如实报账；`enforce_limit: true` 时复用与 `crud.delete`
///   同一份规模闸门（口径与 `events.compact` 一致：维护路径默认放行，但规模永远可见）。
/// - 删除会被 `audit::install` 的 `AFTER DELETE` 触发器记进 `storage_audit`
///   （`audit.recent` 查得到"哪张表、哪个会话、什么时候"）。
/// 保留策略：删除某会话**早于 TTL 且不在最近 keep 条里**的事件（第 233 轮，用户拍板 B）。
///
/// ## 为什么不用 `events.compact`
///
/// `events.compact` 是"有损替换"：把旧事件换成一条投影快照。而 `maintenance.ts` 里
/// 已复核过的消费方（`runtime-invariants` 的缺口判定、`tool_call`/`tool_result` 配对、
/// `time-context` 的时间戳）读的是**事件**，不是投影 ⇒ 快照会让它们的输入悄悄变样。
/// 独立保留策略（按 TTL 删旧事件）是那段注释里推荐的方向：语义只有"旧事件没了"，
/// 没有"旧事件被换成别的东西"。
///
/// ## 两条下界（缺一不可）
///
/// - `event_type <> 'session_meta'`：会话身份事件**永不删**（与 `events.compact` 同口径）；
/// - `seq < (第 keep+1 新的那条)`：**活跃会话永远保留最近 keep 条**。
///   若该会话事件不足 keep 条，子查询返回 NULL ⇒ `seq < NULL` 为假 ⇒ **一条都不删**。
///
/// 判据：`engine_tests.rs::prune_older_than_keeps_tail_and_meta`（含反向对照：
/// 一律删光会把 `keep` 与 meta 的保证打破）。
pub fn events_prune_older_than(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    // OFFSET 从 0 开始：要保留 keep 条时，截点应是「第 keep 新的那条」⇒ OFFSET = keep − 1。
    // keep=0 会让语义变成「删光」，那不是保留策略，所以下界取 1。
    let keep = req_i64(p, "keep")?.max(1);
    let before_ts = req_i64(p, "before_ts")?;
    engine.write_tx(|tx| {
        let removed = tx
            .execute(
                "DELETE FROM session_events \
                  WHERE session_id = ?1 \
                    AND event_type <> 'session_meta' \
                    AND timestamp < ?2 \
                    AND seq < (SELECT seq FROM session_events \
                                WHERE session_id = ?1 AND event_type <> 'session_meta' \
                                ORDER BY seq DESC LIMIT 1 OFFSET ?3 - 1)",
                params![session_id, before_ts, keep],
            )
            .map_err(DbError::from)?;
        Ok(json!({ "removed": removed }))
    })
}

/// 按时间归档/删除事件，**但保留指定类型**（2026-10-29：事件保留策略的引擎半边）。
///
/// 与 `events_prune_older_than` 的差别：
/// - 它除 `session_meta` 外**全删**，适合“这些事件都不要了”；
/// - 本命令只删 `keep_types` **之外**的类型，并把被删行**返回**给调用方先写归档文件。
///   `compaction` / `tool_call` / `tool_result` 是不可重建的（快照压缩会丢配对与时间上下文），
///   所以保留清单必须由调用方显式给出，不能在这里猜。
///
/// 语义：
/// - `session_meta` 永远不返回、不删除（会话身份）；
/// - 按 `seq` 升序取一批（`limit` 夹在 1..=1000），返回后由调用方写盘；
/// - 删除与查询在**同一事务**里，返回的行就是实际被删的行。
pub fn events_archive_before(engine: &Engine, p: &Value) -> DbResult<Value> {
    // 仅兼容旧调用方；当前维护不能用这条先删后返回的命令。
    engine.write_tx(|tx| archive_batch(tx, p, ArchiveMode::Legacy))
}

pub fn events_archive_prepare(engine: &Engine, p: &Value) -> DbResult<Value> {
    engine.with_conn(|conn| archive_batch(conn, p, ArchiveMode::Prepare))
}

pub fn events_archive_commit(engine: &Engine, p: &Value) -> DbResult<Value> {
    let rows = p.get("archived_rows").and_then(Value::as_array)
        .ok_or_else(|| DbError::missing("archived_rows（已同步落盘的行数组）"))?;
        if rows.len() > limit_of(p)?.clamp(1, 1000) as usize {
            return Err(DbError::invalid("archived_rows", "归档确认不能超过批次上限"));
    }
    engine.write_tx(|tx| archive_batch(tx, p, ArchiveMode::Commit(rows)))
}

enum ArchiveMode<'a> {
    Legacy,
    Prepare,
    Commit(&'a [Value]),
}

/// 三条命令共用筛选规则。确认时限定到预读的最后一个 seq，不能删掉随后追加的旧时间戳事件。
/// 只在同一个写事务内重新读取、逐字段对齐后才删除；磁盘 I/O 不占用数据库锁。
fn archive_batch(tx: &rusqlite::Connection, p: &Value, mode: ArchiveMode<'_>) -> DbResult<Value> {
    const ARCHIVE_PAGE_BYTES: usize = 16 * 1024 * 1024;
    let session_id = req_text(p, "session_id")?;
    let before_ts = req_i64(p, "before_ts")?;
    let limit = limit_of(p)?.clamp(1, 1000) as i64;
    let keep_types: Vec<String> = p
        .get("keep_types")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    {
        let mut sql = String::from(
            "SELECT seq, event_type, payload, timestamp FROM session_events \
             WHERE session_id = ?1 AND timestamp < ?2 AND event_type <> 'session_meta'",
        );
        let mut vals: Vec<SqlValue> = vec![
            SqlValue::Text(session_id.clone()),
            SqlValue::Integer(before_ts),
        ];
        if !keep_types.is_empty() {
            let mut marks = Vec::with_capacity(keep_types.len());
            for t in &keep_types {
                vals.push(SqlValue::Text(t.clone()));
                marks.push(format!("?{}", vals.len()));
            }
            sql.push_str(&format!(" AND event_type NOT IN ({})", marks.join(",")));
        }
        if let ArchiveMode::Commit(rows) = &mode {
            let last = rows.last().and_then(|row| row["seq"].as_i64())
                .ok_or_else(|| DbError::invalid("archived_rows.seq", "缺少批次末尾序号"))?;
            vals.push(SqlValue::Integer(last));
            sql.push_str(&format!(" AND seq <= ?{}", vals.len()));
        }
        vals.push(SqlValue::Integer(limit));
        sql.push_str(&format!(" ORDER BY seq ASC LIMIT ?{}", vals.len()));

        let mut stmt = tx.prepare(&sql).map_err(DbError::from)?;
        let mapped = stmt
            .query_map(params_from_iter(vals.iter()), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(DbError::from)?;
        let mut collected = Vec::new();
        let mut selected_bytes = 0usize;
        for row in mapped {
            let row = row.map_err(DbError::from)?;
            // Budget the actual JSON wire representation (including escaping), plus
            // the IPC envelope reserve. Payload length alone undercounts quotes/control chars.
            let wire_row = json!({"seq":row.0,"type":row.1,"payload":row.2,"timestamp":row.3});
            let row_bytes = serde_json::to_vec(&wire_row).map_err(|e| DbError::other(e.to_string()))?.len()
                .saturating_add(128);
            if selected_bytes.saturating_add(row_bytes) > ARCHIVE_PAGE_BYTES {
                if collected.is_empty() {
                    return Err(DbError::invalid("archive page", "首条事件超过 16 MiB 归档页预算；事件保留在索引中"));
                }
                break;
            }
            selected_bytes += row_bytes;
            collected.push(row);
        }
        drop(stmt);
        if collected.is_empty() {
            return Ok(json!({ "removed": 0, "rows": [] }));
        }

        let seqs: Vec<i64> = collected.iter().map(|r| r.0).collect();
        let rows: Vec<Value> = collected
            .into_iter()
            .map(|(seq, ty, payload, ts)| {
                json!({ "seq": seq, "type": ty, "payload": payload, "timestamp": ts })
            })
            .collect();
        match mode {
            ArchiveMode::Prepare => return Ok(json!({ "removed": 0, "rows": rows })),
            ArchiveMode::Commit(archived) if archived != rows.as_slice() => {
                return Err(DbError::new(ErrorCode::Busy, "归档批次已变化，本次不删除任何事件"));
            }
            _ => {}
        }
        let mut delete_sql =
            String::from("DELETE FROM session_events WHERE session_id = ?1 AND seq IN (");
        let mut dvals: Vec<SqlValue> = vec![SqlValue::Text(session_id.clone())];
        let mut marks = Vec::with_capacity(seqs.len());
        for seq in &seqs {
            dvals.push(SqlValue::Integer(*seq));
            marks.push(format!("?{}", dvals.len()));
        }
        delete_sql.push_str(&marks.join(","));
        delete_sql.push(')');
        let removed = tx
            .execute(&delete_sql, params_from_iter(dvals.iter()))
            .map_err(DbError::from)?;

        if removed != rows.len() {
            return Err(DbError::new(ErrorCode::Busy, "归档删除数量不一致，已回滚"));
        }
        if matches!(mode, ArchiveMode::Commit(_)) {
            return Ok(json!({ "removed": removed }));
        }
        Ok(json!({ "removed": removed, "rows": rows }))
    }
}

/// ???????? 233 ?????? B???????????
///
/// ? `events_prune_older_than` ???????**???**???????????????
/// ????????**????**??????????????
///
/// ## ?????"???"???????
///
/// ????**???**??? TTL ????????? keep ????????"??"?
/// ????`runtime-invariants` / tool ?? / `time-context`?????"??????"?
/// ???"??????????" ?? ???? `events.compact` ?????????????
///
/// ## ????????
///
/// ???????? 16 ????? 16 ??????`row_number() OVER (PARTITION BY session_id)`
/// ????????"????????????"?SQLite 3.25+ ???????????
///
/// ???`engine_tests.rs::prune_all_keeps_per_session_tail`?
pub fn events_prune_all(engine: &Engine, p: &Value) -> DbResult<Value> {
    let keep = req_i64(p, "keep")?.max(1);
    let before_ts = req_i64(p, "before_ts")?;
    engine.write_tx(|tx| {
        /*
         * 两条规则（合起来才是"保留策略"的完整语义）：
         *
         * 1. **陈旧会话**（该会话最新事件都早于 TTL）⇒ 删掉它**全部**非 meta 事件。
         *    这是"30 天前的事件不该再占 500 MB"的真实诉求；只按"每会话保留 N 条"删，
         *    对"每个会话只有几百条、但都很老"的库**一条都删不掉**（本机实测就是这样：
         *    164 210 条事件、最大的会话才 1 516 条 ⇒ keep=5000 永不生效）。
         * 2. **活跃会话**（还有 TTL 内的事件）⇒ 只删超出 `keep` 的旧尾部，保护最近上下文。
         *
         * 都不碰 `session_meta`（会话在事件层的身份）。
         */
        let stale = tx
            .execute(
                "DELETE FROM session_events\n  WHERE event_type <> 'session_meta'\n    AND session_id IN (\n      SELECT session_id FROM session_events\n       GROUP BY session_id\n      HAVING MAX(timestamp) < ?1\n    )",
                params![before_ts],
            )
            .map_err(DbError::from)?;
        let beyond_keep = tx
            .execute(
                "DELETE FROM session_events WHERE seq IN (\n   SELECT seq FROM (\n     SELECT seq, timestamp,\n            row_number() OVER (PARTITION BY session_id ORDER BY seq DESC) AS rn\n       FROM session_events\n      WHERE event_type <> 'session_meta'\n   ) WHERE rn > ?1 AND timestamp < ?2)",
                params![keep, before_ts],
            )
            .map_err(DbError::from)?;
        Ok(json!({ "removed": stale + beyond_keep, "stale_sessions": stale, "beyond_keep": beyond_keep }))
    })
}

pub fn events_dedup_text(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = opt_text(p, "session_id")?;
    let apply = p.get("apply").and_then(|x| x.as_bool()).unwrap_or(false);
    let enforce_limit = p.get("enforce_limit").and_then(|x| x.as_bool()).unwrap_or(false);
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);

    /*
     * 作用域片段在两条 SQL 里必须**完全一致**。
     *
     * 这里有一个很容易写出来的灾难：若只给子查询加 `session_id` 过滤、外层 DELETE 不加，
     * 那么"只去重会话 A"会删光**其它所有会话**的文本事件 —— 因为别的会话的 seq
     * 永远不会出现在"会话 A 的 MIN(seq) 集合"里，于是全部命中 `NOT IN`。
     * 用例 `events_dedup_text_scoped_to_one_session_keeps_others` 钉的就是这一条。
     */
    const TEXT_TYPES: &str = "event_type IN ('user_message','assistant_text')";
    let (scope, scoped): (String, bool) = match &session_id {
        Some(_) => (format!(" AND session_id = ?1"), true),
        None => (String::new(), false),
    };

    engine.write_tx(|tx| {
        /* ---- 事前读数：总行数 / 不同载荷组数 / 可删行数 / 样例 ---- */
        let count_sql = format!(
            "SELECT COALESCE(SUM(c),0), COUNT(*) FROM (
                 SELECT COUNT(*) AS c FROM session_events
                 WHERE {TEXT_TYPES}{scope}
                 GROUP BY session_id, event_type, payload
             )"
        );
        let (before_rows, groups): (i64, i64) = if scoped {
            tx.query_row(&count_sql, params![session_id], |r| Ok((r.get(0)?, r.get(1)?)))
        } else {
            tx.query_row(&count_sql, [], |r| Ok((r.get(0)?, r.get(1)?)))
        }
        .map_err(DbError::from)?;

        /* 样例：只取重数最大的几组，用来让人一眼看出"重的是什么" */
        let sample_sql = format!(
            "SELECT session_id, event_type, MIN(seq), MAX(seq), COUNT(*) AS c
             FROM session_events WHERE {TEXT_TYPES}{scope}
             GROUP BY session_id, event_type, payload
             HAVING c > 1 ORDER BY c DESC LIMIT 5"
        );
        let samples: Vec<Value> = {
            let mut stmt = tx.prepare(&sample_sql).map_err(DbError::from)?;
            let map = |r: &Row<'_>| -> rusqlite::Result<Value> {
                Ok(json!({
                    "session_id": r.get::<_, String>(0)?,
                    "event_type": r.get::<_, String>(1)?,
                    "min_seq": r.get::<_, i64>(2)?,
                    "max_seq": r.get::<_, i64>(3)?,
                    "copies": r.get::<_, i64>(4)?,
                }))
            };
            let mut rows = if scoped {
                stmt.query(params![session_id]).map_err(DbError::from)?
            } else {
                stmt.query([]).map_err(DbError::from)?
            };
            let mut out = Vec::new();
            while let Some(r) = rows.next().map_err(DbError::from)? {
                out.push(map(r).map_err(DbError::from)?);
            }
            out
        };

        let removable = before_rows - groups;
        if !apply || removable <= 0 {
            return Ok(json!({
                "applied": false,
                "dry_run": !apply,
                "scope_session": session_id,
                "before_rows": before_rows,
                "distinct_groups": groups,
                "removable": removable,
                "removed": 0,
                "affected_rows": 0,
                "samples": samples,
            }));
        }

        /* ---- 真删：同会话 + 同类型 + 载荷逐字节相同 的行里，只留 MIN(seq) ---- */
        let delete_sql = format!(
            "DELETE FROM session_events
             WHERE {TEXT_TYPES}{scope}
               AND seq NOT IN (
                   SELECT MIN(seq) FROM session_events
                   WHERE {TEXT_TYPES}{scope}
                   GROUP BY session_id, event_type, payload
               )"
        );
        let (removed, impact) = crate::crud::measure_delete_impact(tx, || {
            let n = if scoped {
                tx.execute(&delete_sql, params![session_id]).map_err(DbError::from)?
            } else {
                tx.execute(&delete_sql, []).map_err(DbError::from)?
            };
            Ok(n as i64)
        })?;
        if enforce_limit {
            crate::crud::guard_cascade_scope(
                &format!("去重文本事件（删除 {removed} 行完全重复的文本事件）"),
                impact,
                confirmed,
            )?;
        }
        let after_rows: i64 = if scoped {
            tx.query_row(
                &format!("SELECT COUNT(*) FROM session_events WHERE {TEXT_TYPES}{scope}"),
                params![session_id],
                |r| r.get(0),
            )
        } else {
            tx.query_row(
                &format!("SELECT COUNT(*) FROM session_events WHERE {TEXT_TYPES}"),
                [],
                |r| r.get(0),
            )
        }
        .map_err(DbError::from)?;

        Ok(json!({
            "applied": true,
            "dry_run": false,
            "scope_session": session_id,
            "before_rows": before_rows,
            "distinct_groups": groups,
            "removable": removable,
            "removed": removed,
            "after_rows": after_rows,
            "affected_rows": impact,
            "samples": samples,
        }))
    })
}

/// 会话内事件整体复制（fork）
pub fn events_fork(engine: &Engine, p: &Value) -> DbResult<Value> {
    let source = req_text(p, "source_session_id")?;
    let target = req_text(p, "target_session_id")?;
    let ts = opt_i64(p, "timestamp")?.unwrap_or_else(now_ms);
    engine.write_tx(|tx| {
        let n = tx
            .execute(
                "INSERT INTO session_events (session_id, event_type, payload, timestamp) \
                 SELECT ?1, event_type, payload, ?2 FROM session_events WHERE session_id = ?3 ORDER BY seq ASC",
                params![target, ts, source],
            )
            .map_err(DbError::from)?;
        Ok(json!({ "written": n }))
    })
}

pub fn telemetry_append(engine: &Engine, p: &Value) -> DbResult<Value> {
    let items = p
        .get("items")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("items（数组）"))?;
    engine.write_tx(|tx| {
        let mut n = 0usize;
        for it in items {
            let id = req_text(it, "id")?;
            let session_id = opt_text(it, "session_id")?.unwrap_or_default();
            let name = req_text(it, "name")?;
            let data = it.get("data").cloned().unwrap_or_else(|| json!({})).to_string();
            let ts = opt_i64(it, "timestamp")?.unwrap_or_else(now_ms);
            tx.execute(
                "INSERT OR REPLACE INTO telemetry_events (id, session_id, event_name, event_data, timestamp) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, session_id, name, data, ts],
            )
            .map_err(DbError::from)?;
            n += 1;
        }
        Ok(json!({ "written": n }))
    })
}

pub fn telemetry_prune(engine: &Engine, p: &Value) -> DbResult<Value> {
    // 删除**必须**有明确水位线：没有 `before` 就报错，避免"以为传了条件其实全表清空"
    let before = req_i64(p, "before")?;
    engine.write_tx(|tx| {
        let n = tx
            .execute("DELETE FROM telemetry_events WHERE timestamp < ?1", params![before])
            .map_err(DbError::from)?;
        Ok(json!({ "written": n, "before": before }))
    })
}

// ========== 消息（数据面第一切片） ==========

/// 消息读路径的列清单（`messages.get` / `messages.list` 共用**一份**）。
///
/// 抽成常量是为了堵住"两条读路径漂移"：这个仓库已经因为"写路径加了列、读路径漏了"
/// 复发过三次（`hidden` / `generated_files` / `retrieved_sources`），而每次的形态都一样 ——
/// 单元测试用手写行对象，看不见真 SELECT 少了列。
/// 只要列清单只有一份，新增列就只需要改这里 + `message_row` 的索引。
const MESSAGE_SELECT: &str = "SELECT id, session_id, role, content, reasoning, timestamp, model, status, \
     hidden, generated_files, prompt_tokens, completion_tokens, cost, retrieved_sources, \
     parent_message_id, metadata, trimmed FROM messages";

fn message_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "session_id": r.get::<_, String>(1)?,
        "role": r.get::<_, String>(2)?,
        "content": r.get::<_, String>(3)?,
        "reasoning": r.get::<_, Option<String>>(4)?,
        "timestamp": r.get::<_, i64>(5)?,
        "model": r.get::<_, Option<String>>(6)?,
        "status": r.get::<_, Option<String>>(7)?,
        // ⚠️ `hidden` 必须返回：渲染侧的 `listMessagesMerged` 明确把"索引里的 hidden 状态"
        // 当作权威（软删除行只在索引里）。少返回这一列，读侧的镜像就会以为"没有隐藏行"，
        // 已压缩的消息会被**复活**（上下文永不缩小）。
        // 这个缺陷是**真机验证**抓到的：单元测试里我在假数据里带了 hidden 字段，
        // 而真实引擎的 SELECT 漏了这一列 —— 页面刷新后隐藏消息又出现了。
        //
        // ⚠️ 第 45 轮：**读成 `Option<i64>` 再 `unwrap_or(0)`**（与 `trimmed` 一致）。
        // 原来这里是 `r.get::<_, i64>(8)?`，而列定义是 `INTEGER DEFAULT 0`（**没有 NOT NULL**）
        // —— 于是一旦库里有一条 `hidden IS NULL` 的行（历史数据 / 手工 SQL / 迁移前的老库），
        // 这条读路径就整体失败：
        //   `messages.get` → Invalid column type Null at index: 8, name: hidden
        //   `messages.list { include_hidden: true }` → 同样报错，**整个会话读不出来**
        // 而 `crud.list` 会照样返回 `"hidden": null` —— 同一个库两条读路径给出两种答案。
        // 写侧的 `reject_null_semantic_columns` 挡的是**新**污染；这里挡的是**已有**的污染，
        // 两件事都要做（只做一边都会留下一个打不开的库）。
        // 语义上 `NULL` 与 `0` 等价：0 是"可见"，而 NULL 从来不是一种刻意表达的隐藏状态。
        "hidden": r.get::<_, Option<i64>>(8)?.unwrap_or(0),
        /*
         * `generated_files` 也必须返回（第 14 轮修正）。
         *
         * 与 `hidden` 同一类教训：列在库里、写路径也传了，但**读路径的 SELECT 漏了它** ——
         * 于是镜像行里没有这一列，`getMessage` / `listMessages` 在 rust 模式下永远拿不到
         * "生成了哪些文件"。用户可见形态：**重启后消息上的生成文件标记消失**，
         * fork / 复制时也一起丢。证据来自端口化测试（CHAT-025 / CHAIN-009）。
         */
        "generated_files": r.get::<_, Option<String>>(9)?,
        /*
         * 第 44 轮：把**库里已有、读路径却一直没返回**的列补齐。
         *
         * 这是同一个教训的第三次复发（前两次是 `hidden` 与 `generated_files`）：
         * 列在 schema 里、写路径也传了，但 SELECT 漏了它 —— 于是端口模式下
         * 这一列**永远读不出来**，而单元测试用的是手写行对象，看不见这个缺口。
         * 这次是审计用**真 CLI** 逐个命令读返回列时发现的：
         * `messages.get` 只回 10 列，而 messages 表有 16 列。
         *
         * 各列的后果：
         * - `retrieved_sources`：检索来源/引文。只写不读 → 引文只能靠会话日志镜像
         *   侥幸兜住，未 hydrate 时整批消失且无法重建（`prompt.ts` 会把它渲染成 `[1] name`）。
         * - `prompt_tokens` / `completion_tokens` / `cost`：token 与成本统计。
         * - `parent_message_id`：消息级谱系（编辑重发/fork 的追溯）。
         * - `metadata`：写入时保留的扩展面（回读不到就等于没存）。
         */
        "prompt_tokens": r.get::<_, Option<i64>>(10)?,
        "completion_tokens": r.get::<_, Option<i64>>(11)?,
        "cost": r.get::<_, Option<f64>>(12)?,
        "retrieved_sources": r.get::<_, Option<String>>(13)?,
        "parent_message_id": r.get::<_, Option<String>>(14)?,
        "metadata": r.get::<_, Option<String>>(15)?,
        /*
         * `trimmed`：**索引裁剪**专用的隐藏标记（第 44 轮新增的列）。
         *
         * ## 为什么需要它（`hidden` 一列被两条语义相反的路径共用）
         *
         * | 路径 | `hidden = 1` 的含义 | 读路径应当 |
         * | --- | --- | --- |
         * | 上下文压缩 | 这条消息**从上下文里移除** | 排除（否则"压缩 840 条、token 一点没降"死循环） |
         * | 索引裁剪（启动维护，为限制索引体积） | 行**留在库里**（满足 `message_feedback` 外键） | **保留**（"被裁的历史仍读得到"是裁剪的前提） |
         *
         * 两者在库里长得一模一样，而渲染侧的读路径必须给出**不同**的答案：
         * 靠"这次隐藏是谁做的"在进程内记账能骗过同一进程，**重启后就分不清了**
         * —— 于是要么历史消失（用户看不到自己的消息），要么压缩失效（token 不降）。
         * 加一列把它变成**库里的持久事实**，比在内存里记一笔靠谱。
         */
        "trimmed": r.get::<_, Option<i64>>(16)?.unwrap_or(0),
    }))
}

/// 单条消息的列 → 值映射（**一处定义**：`create`/`create_many` 共用，避免两条写入路径漂移）
fn message_fields(p: &Value) -> DbResult<MessageFields> {
    let id = req_text(p, "id")?;
    let session_id = req_text(p, "session_id")?;
    let role = req_text(p, "role")?;
    // `content` 可空列但 NOT NULL：缺省给空串（与既有渲染侧行为一致），类型不对则报错
    let content = opt_text(p, "content")?.unwrap_or_default();
    Ok(MessageFields {
        id,
        session_id,
        role,
        content,
        reasoning: opt_text(p, "reasoning")?,
        model: opt_text(p, "model")?,
        status: opt_text(p, "status")?.unwrap_or_else(|| "done".to_string()),
        timestamp: opt_i64(p, "timestamp")?.unwrap_or_else(now_ms),
        // 缺省 0（可见）。索引重建会显式传日志里的真实值。
        hidden: opt_i64(p, "hidden")?.unwrap_or(0),
        parent_message_id: opt_text(p, "parent_message_id")?,
        metadata: match p.get("metadata") {
            None | Some(Value::Null) => None,
            Some(other) => Some(other.to_string()),
        },
    })
}

struct MessageFields {
    id: String,
    session_id: String,
    role: String,
    content: String,
    reasoning: Option<String>,
    model: Option<String>,
    status: String,
    timestamp: i64,
    /// 可选：索引重建要还原压缩状态；普通写入不传时按 0（可见）落库。
    hidden: i64,
    /// 可选：消息链（fork）用；索引重建要还原
    parent_message_id: Option<String>,
    /// 可选：消息元数据（JSON 文本）；索引重建要还原
    metadata: Option<String>,
}

/// 语义上 NOT NULL 的列：**拒绝写入 SQL NULL**（第 45 轮）。
///
/// ## 为什么必须在写入边界就把 NULL 挡掉（真缺陷，审计实测）
///
/// `messages.update { "id": "m1", "hidden": null }` 原来"成功"了 —— 它把
/// **SQL NULL** 写进 `hidden`（列定义是 `INTEGER DEFAULT 0`，没有 NOT NULL 约束），
/// 于是：
/// - `messages.get` → `Invalid column type Null at index: 8, name: hidden`（读路径崩）；
/// - `messages.list { include_hidden: true }` → 同样报错 —— **整个会话都读不出来了**；
/// - 而 `crud.list` 照样返回 `"hidden": null` —— **两条读路径给出两种答案**。
///
/// 更糟的是它不可自愈：那条行会一直毒住读路径，除非再显式写回一个整数。
/// 所以这里做两件事（缺一不可）：
/// ① 写侧拒绝：语义上非 0 即 1 的列收到 `null` 直接 `invalid`，文案说清是哪一列；
/// ② 读侧防御：`message_row` 把 `hidden` 读成 `Option<i64>` 再 `unwrap_or(0)`，
///    这样**库里已经有 NULL**（历史数据 / 手工 SQL）也不会打崩读路径。
/// 只做①挡不住历史数据，只做②挡不住新的污染 —— 两条都要。
/*
 * 语义上不可为空的列：**显式写 `null`** 一律拒绝（缺省由 DEFAULT/unwrap_or 兜底）。
 *
 * ## `sort_order` 为什么**不在**这个清单里（第 45 轮真机回归的修正）
 *
 * 它曾经被收进来（"0 表示未指定"），结果**新建会话直接写不进去**：
 * 渲染侧的 `sessionToWire` 对"从未拖拽过"的会话写的是 `sort_order: null`，
 * 而这条判据把整笔 `sessions.upsert` 拒掉 ——
 * `[PersistFailure] session.create 写盘失败：参数 sort_order 不合法…拒绝写入 NULL`
 * → 会话行不存在 → 该会话的消息索引 / 事件 / 遥测**全部因外键被拒**。
 * 真机实测：消息只进权威 JSONL 日志，`messages` 表 0 行、搜索搜不到、重启后会话可能消失。
 *
 * 而 `sort_order` 的 `NULL` 是**有含义的值**，不是"缺省"：渲染侧的排序把"没有排序键"
 * 当成"排在所有已拖拽会话之后、组内按时间倒序"（`session.ts` 的 `?? Number.MAX_SAFE_INTEGER`），
 * 旧实现就是这么排的。把 NULL 换成 0 会**改变既有用户的列表顺序**（0 会和"第一个被拖拽的会话"撞）。
 *
 * 判据的边界因此是：**NULL 会让读路径崩掉或让语义变歧义的列才拒绝**
 * （`hidden`/`trimmed` 是被读路径直接解成整数、`message_count`/`pinned` 是计数与布尔），
 * 而 `sort_order` 的读取侧本来就显式处理 NULL（`Number.isFinite` 检查 + 兜底）。
 */
const SEMANTIC_NOT_NULL_COLUMNS: &[(&str, &str)] = &[
    ("hidden", "0=可见 / 1=隐藏（压缩或裁剪）"),
    ("trimmed", "0=普通隐藏 / 1=索引裁剪"),
    ("message_count", "会话消息数（引擎是唯一写入者）"),
    ("pinned", "0/1 置顶标记"),
];

/// 对一次写入涉及的列逐个检查"语义上非空"的列有没有被显式写成 `null`。
///
/// 只检查**调用方显式给出的**列（`p.get(col)` 命中且值为 `Value::Null`）：
/// 缺省（没给这一列）是正常形态，由各自的 `unwrap_or(0)` / `DEFAULT 0` 兜底。
pub fn reject_null_semantic_columns(p: &Value) -> DbResult<()> {
    for (col, why) in SEMANTIC_NOT_NULL_COLUMNS {
        if let Some(Value::Null) = p.get(*col) {
            return Err(DbError::invalid(
                *col,
                format!("列 {col} 语义上不可为空（{why}）：拒绝写入 NULL。要表示\"无\"请显式写 0"),
            ));
        }
    }
    Ok(())
}

/// **裁剪标记的不变量**（第 45 轮）：`hidden = 0 ⇒ trimmed = 0`。
///
/// ## 为什么这一条必须写进 SQL，而不能靠调用方自觉
///
/// `trimmed = 1` 的含义是"**这一行是被索引裁剪掉的**"（行还在库里，只是不进上下文）。
/// 它与 `hidden = 1` 是同一个事实的两半：裁剪必然隐藏。
/// 于是 `hidden = 0, trimmed = 1` 是**矛盾态** —— 行是可见的，却被标着"被裁过"。
///
/// 审计实测：光照下三条路径都能造出这个矛盾态（`messages.create` 覆盖写、
/// `messages.upsert_index` 的显式 `hidden: 0`、`messages.rebuild_index` 的日志重放），
/// 因为**每条路径都在改 `hidden`，而没有人负责清 `trimmed`**。
/// 与其在 N 个调用点各清一次（下次加第 N+1 条写路径就会再漏一次），
/// 不如把不变量放进唯一那份 upsert SQL：**只要 `hidden` 被写成 0，`trimmed` 一定归 0**。
const MESSAGE_UPSERT: &str = "INSERT INTO messages \
     (id, session_id, role, content, reasoning, timestamp, model, status, hidden) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
     ON CONFLICT(id) DO UPDATE SET content = excluded.content, reasoning = excluded.reasoning, \
       model = excluded.model, status = excluded.status, timestamp = excluded.timestamp, \
       hidden = excluded.hidden, \
       trimmed = CASE WHEN excluded.hidden = 0 THEN 0 ELSE trimmed END";

/// 单行 `hidden` 写入时的配套 `trimmed` 维护（SQL 片段，供 `messages.upsert_index` /
/// `messages.update` 这类**自己拼 UPDATE** 的路径复用，保证与 `MESSAGE_UPSERT` 同一条不变量）。
///
/// 形态刻意与 `MESSAGE_UPSERT` 里那句 `CASE WHEN …` 完全一致：
/// 两处规则不同 = 两条写路径给出两种状态，正是这类缺陷的成因。
const HIDDEN_WRITE_SQL: &str = "hidden = ?{hidden}, trimmed = CASE WHEN ?{hidden} = 0 THEN 0 ELSE trimmed END";

/// 把 `HIDDEN_WRITE_SQL` 展开成带编号占位符的片段。
fn hidden_write_clause(idx: usize) -> String {
    HIDDEN_WRITE_SQL.replace("{hidden}", &idx.to_string())
}

/// 维护 `sessions.message_count`（第 44 轮）。
///
/// ## 为什么必须由引擎自己维护
///
/// 真机实测同一个会话有三个互相矛盾的数：**权威 JSONL 612 条 / 索引 544 行 /
/// `sessions.message_count` 写的是 27**。第三个数是"谁都不想维护它"的结果 ——
/// 渲染侧只在极少数地方显式 `updateSession({ messageCount })`，
/// 于是这个列一直停在上一次有人记得写它的时刻，而侧边栏就把它显示给用户。
/// **一个由多个写入者"有空才更新"的计数列，必然会漂移**；要么让它只有一个写入者，
/// 要么不要有这一列。这里选前者：**引擎是唯一的写入者**，因为只有引擎知道
/// 消息写入时的**会话行维护**（引擎是这两列的唯一写入者）。
///
/// 一次 UPDATE 同时维护两列：
/// - `message_count`：按调用方给的增量加减（见下面"为什么是增量"）；
/// - `last_message_at`：**只增不减**地抬到 `message_at`
///   （`MAX(COALESCE(旧值, 0), 消息 timestamp)`）—— 侧栏按它倒序
///   （`src/core/storage/session.ts::listSessions` 的 `pinned DESC, sort_order ASC,
///   last_message_at DESC`），所以它必须跟着**消息**走（GAP-LIST `O-57`）。
///
/// ## 为什么时间列要在这里维护（真机库对账定下来的）
///
/// 这一列过去**只有渲染侧**在写（`App.tsx` 的发送路径 / `store.ts::updateSession`），
/// 而引擎写入的消息里有一大类**不经过**那条路径：引擎自己注入的 nudge、后台委派的续跑、
/// 工具结果与助手的流式写入 —— 于是"昨天建的会话今天又聊了"这一列纹丝不动，
/// 侧栏把它排到「更早」组里（用户报的就是这个）。
/// 真机副本库（2026-10-10，561 个会话）对账：**222 个多次发送的会话里只有 6 个**
/// 的 `last_message_at` 等于"最后一条消息的时间"，其余 216 个停在**第一次**发送那一刻
/// —— 因为后续那些消息是 nudge / 后台续跑写进去的，渲染侧那条写路径根本没被走到。
/// ⇒ 归属只有一个：**引擎在消息写入的同一个事务里维护它**。
///
/// `message_at` 为 `None` = 这次调用没有可用的消息时间（只有 `messages.delete`）：
/// 删除**不**让时间列回退 —— 回退要现算 `MAX(messages.timestamp)`，而"最后消息时间"
/// 的单调性正是读侧（侧栏排序）需要的东西（删掉最新一条消息把会话踢回「更早」组，
/// 不是任何人想要的语义）。所以这一列**只增不减**，全部写入点共用这一条规则。
///
/// ## 为什么是增量而不是每次 COUNT(*)
///
/// 流式响应里 `messages.upsert_index` 是**逐 token** 调的（见 `session/executor.ts`），
/// 每次都 `COUNT(*)` 一个 5000 条消息的会话是每次写都要扫 5000 行 —— 而计数要的是 O(1)。
/// 所以：调用方已经知道"这次是新增还是覆盖/删除了几行"，把增量传进来即可。
///
/// 负增量用 `MAX(0, …)` 夹住：删除路径的计数可能因为历史漂移而偏小，
/// **不能让它变成负数**（负的"消息数"比偏小更难解释）。
/// `COALESCE` 同理：老库这一列可能是 NULL。
///
/// ## ⚠️ 第 45 轮：夹断必须**被上报**，不能静默（Z-10）
///
/// 审计实测：把 `message_count` 人为写成 1（库里其实 5 条）→ 硬删 3 条 →
/// 计数走 `MAX(0, 1-3)` 变成 **0**，而库里还剩 2 条 —— 于是库里出现
/// "0 条消息的会话里躺着 2 条"，**没有任何告警**，用户与后续维护都看不到这件事。
/// 夹断本身是对的（负的计数更糟），错的是"夹了却不说"：
/// 夹断**恰好**意味着这个计数已经漂移过，那正是需要被看见的信息。
///
/// 所以返回值里带 `clamped`：调用方把它转发到结果里（见 `messages.delete` 的 `count_clamped`），
/// 维护对账（`maintenance.ts` 的 `reconcileMessageCounts`）也正是靠这个信号
/// 知道"这个会话的计数不可信，该按索引真值重算一次"。
fn touch_session_on_message_write(
    tx: &rusqlite::Transaction<'_>,
    session_id: &str,
    count_delta: i64,
    message_at: Option<i64>,
) -> DbResult<bool> {
    if count_delta == 0 && message_at.is_none() {
        return Ok(false);
    }
    // 先取现值：`MAX(0, x + d)` 到底夹断了没有，只有拿 x 比一次才知道
    let before: Option<i64> = tx
        .query_row(
            "SELECT message_count FROM sessions WHERE id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(DbError::from)?
        .flatten();
    let clamped = matches!(before, Some(b) if b + count_delta < 0);
    /*
     * 两列一次 UPDATE（流式响应里这条语句**逐 token** 跑，见上面"为什么是增量"）：
     * - 计数：`MAX(0, COALESCE(计数, 0) + 增量)`；
     * - 时间：`MAX(COALESCE(旧值, 0), COALESCE(?3, 旧值, 0))`。
     *
     * ⚠️ 时间那一列**必须**用 `COALESCE` 兜住 NULL 再做 `MAX`：
     * SQLite 的标量 `max(a, b)` 只要有一个参数是 NULL 就返回 NULL ——
     * 不兜的话，"老库里这一列是 NULL"的那一行会被 `?3` 为 NULL 的调用（删除路径）
     * 写成 NULL，而这一列是 `NOT NULL`（写进去当场报约束错）。
     */
    tx.execute(
        "UPDATE sessions SET message_count = MAX(0, COALESCE(message_count, 0) + ?2), \
           last_message_at = MAX(COALESCE(last_message_at, 0), COALESCE(?3, last_message_at, 0)) \
         WHERE id = ?1",
        params![session_id, count_delta, message_at],
    )
    .map_err(DbError::from)?;
    Ok(clamped)
}

/// 这一行消息**是否已存在**（用于判断 upsert 是"新增"还是"覆盖"，从而决定计数加减）
fn message_exists(tx: &rusqlite::Transaction<'_>, id: &str) -> DbResult<bool> {
    let n: i64 = tx
        .query_row("SELECT COUNT(*) FROM messages WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .map_err(DbError::from)?;
    Ok(n > 0)
}

// ===== 内容拆分的会话侧校验 / 维护（跨文件外键不存在，由命令层维持不变量）=====

/// 拆分形态下：`messages.session_id` 指向的会话**必须已经在主库存在**。
///
/// 内容库里没有 `sessions` 表（跨文件外键做不到），所以单文件形态里那句
/// `FOREIGN KEY constraint failed` 必须由引擎自己判。返回**同一个错误码**
/// （`CONSTRAINT`）并在文案里保留 `FOREIGN KEY constraint failed` 前缀 ——
/// 调用方按 code 分支、按文案排查两种形态都不能分叉。
///
/// 为什么不在内容库里放一份 `sessions` 镜像：那会多出第二个真相源
/// （会话标题/归属/计数在主库，镜像一漂移就会出现"两条读路径两个答案"）。
pub(crate) fn require_session_in_main(engine: &Engine, session_id: &str) -> DbResult<()> {
    let exists: i64 = engine.with_conn(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM sessions WHERE id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .map_err(DbError::from)
    })?;
    if exists == 0 {
        return Err(DbError::new(
            ErrorCode::Constraint,
            format!(
                "FOREIGN KEY constraint failed：messages.session_id={session_id} 在 sessions 里不存在\
                 （内容拆分形态下由引擎在主库校验；单文件形态由 SQLite 外键拒绝）"
            ),
        ));
    }
    Ok(())
}

/// 批量版本：先去重再逐条校验（`messages.create_many` / `rebuild_index` 用）。
pub(crate) fn require_sessions_in_main<'a>(
    engine: &Engine,
    session_ids: impl IntoIterator<Item = &'a str>,
) -> DbResult<()> {
    let mut seen = std::collections::HashSet::new();
    for sid in session_ids {
        if !seen.insert(sid) {
            continue;
        }
        require_session_in_main(engine, sid)?;
    }
    Ok(())
}

/// 拆分形态下：把"消息写入对会话行的维护"补在主库做。
///
/// ## 为什么必须是**第二段事务**
///
/// 跨文件事务不存在：正文写进内容库、`sessions.message_count/last_message_at`
/// 必须写进主库。两段事务之间进程崩溃会留下"正文写进去了、计数没加"的漂移 ——
/// 这与本仓库既有的口径一致：`message_count` 有 `count_clamped` 信号与维护对账
/// （`reconcileMessageCounts`）兜底，而 `last_message_at` 只增不减（下次写入会再次抬高）。
/// 反过来（先加计数再写正文）会在失败时把计数**永久抬高**，更难收敛，所以顺序是
/// **正文先落、计数后补**。
///
/// 失败**不让已提交的正文写入变成错误**：调用方会重试同一条消息，而重试时
/// `is_new` 已是 false ⇒ 计数永远不会补上。所以这里返回 `Ok(false)` 由调用方
/// 在结果里如实标注 `counter_synced: false`（形状是"只增字段"）。
///
/// ## 同一次主库事务里还要写**影子 message**（入站外键）
///
/// 主库的 `message_feedback.message_id` 与 `todo_lists.message_id` 都是
/// `REFERENCES messages(id)`。拆分后新消息只在内容库，于是"给新消息点反馈/写待办"
/// 会撞 `FOREIGN KEY constraint failed`（功能直接不可用）。
/// 所以每条内容消息都要在主库留一条**影子行**：`id/session_id/role/timestamp`
/// 相同、`content = ''`（NOT NULL 列必须有值，但绝不复制正文）。
/// `INSERT OR IGNORE` 保证**已有的冻结行不被覆盖**（迁移前的正文原样保留）。
fn sync_session_counter_in_main(
    engine: &Engine,
    session_id: &str,
    count_delta: i64,
    message_at: Option<i64>,
    shadow: Option<ShadowMessage<'_>>,
) -> bool {
    match engine.write_tx(|tx| {
        if let Some(s) = shadow {
            ensure_shadow_message_in(tx, s.id, s.session_id, s.role, s.timestamp)?;
        }
        touch_session_on_message_write(tx, session_id, count_delta, message_at)
    }) {
        Ok(_) => true,
        Err(e) => {
            eprintln!(
                "[codem-db] 内容拆分：会话 {session_id} 的计数/影子行维护失败（正文已写入，待维护对账）：{}",
                e.message
            );
            false
        }
    }
}

/// 影子 message 的四个必需字段（只用于满足主库入站外键，不含正文）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct ShadowMessage<'a> {
    pub id: &'a str,
    pub session_id: &'a str,
    pub role: &'a str,
    pub timestamp: i64,
}

/// 在主库事务里写一条**影子 message**：`INSERT OR IGNORE`，绝不覆盖冻结正文。
///
/// `model` 打上 [`crate::content::SHADOW_MODEL`] 标记：迁移复制与源端对账都按它排除
/// 影子行，避免"内容库丢失后重新迁移把空正文当成历史消息"。
pub(crate) fn ensure_shadow_message_in(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    session_id: &str,
    role: &str,
    timestamp: i64,
) -> DbResult<()> {
    tx.execute(
        "INSERT OR IGNORE INTO messages (id, session_id, role, content, timestamp, model) \
         VALUES (?1, ?2, ?3, '', ?4, ?5)",
        params![id, session_id, role, timestamp, crate::content::SHADOW_MODEL],
    )
    .map_err(DbError::from)?;
    Ok(())
}

/// 在主库事务里删掉一批影子/冻结 message（内容行已删之后调用）。
///
/// 删主库行会按主库外键**级联**清掉 `message_feedback` / `todo_lists` /
/// 主库 `tool_calls` —— 与单文件形态的删除语义一致（否则反馈/待办会变成指向
/// 已不存在消息的孤儿）。分块绑定，避开 SQLite 参数上限。
pub(crate) fn delete_shadow_messages_in(
    tx: &rusqlite::Transaction<'_>,
    ids: &[String],
) -> DbResult<usize> {
    let mut n = 0usize;
    for chunk in ids.chunks(400) {
        let ph = (1..=chunk.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("DELETE FROM messages WHERE id IN ({ph})");
        n += tx
            .execute(&sql, params_from_iter(chunk.iter()))
            .map_err(DbError::from)?;
    }
    Ok(n)
}

/// 拆分形态下单独删主库影子行（失败**不推翻**已完成的内容删除，但如实返回错误）。
pub(crate) fn delete_shadow_messages_in_main(
    engine: &Engine,
    ids: &[String],
) -> DbResult<usize> {
    if ids.is_empty() {
        return Ok(0);
    }
    engine.write_tx(|tx| delete_shadow_messages_in(tx, ids))
}

/// 拆分形态下：主库删除会话/项目**之后**，清掉内容库里这些会话的消息行。
///
/// - 内部外键 `tool_calls -> messages`、`attachments -> messages` 都是
///   `ON DELETE CASCADE`，所以只需删 `messages`；
/// - 返回 `None` = 单文件形态（内容表就在主库，主库删除已经级联处理）；
/// - 返回 `Some((deleted, Some(err)))` = 主库删成功但内容库清理失败
///   （调用方报**结构化部分失败**，而不是让整条命令报错：主库删除是不可逆的，
///   报错只会让调用方以为"没删掉"并重试，重试得到 not_found）。
pub(crate) fn delete_content_for_sessions(
    engine: &Engine,
    session_ids: &[String],
) -> Option<(i64, Option<String>)> {
    let content = engine.content_engine()?;
    if session_ids.is_empty() {
        return Some((0, None));
    }
    let mut deleted = 0i64;
    // 分块绑定（保守值 400，避开老 SQLite 的 999 参数上限）
    for chunk in session_ids.chunks(400) {
        let ph = (1..=chunk.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("DELETE FROM messages WHERE session_id IN ({ph})");
        match content.write_tx(|tx| {
            let n = tx
                .execute(&sql, params_from_iter(chunk.iter()))
                .map_err(DbError::from)?;
            Ok(n)
        }) {
            Ok(n) => deleted += n as i64,
            Err(e) => return Some((deleted, Some(e.message))),
        }
    }
    Some((deleted, None))
}

/// 结构化部分失败：把"主库删除成功、内容库清理失败"如实写进结果对象。
///
/// 只在失败时加字段（正常路径的输出形状与单文件形态逐字相同）。
pub(crate) fn mark_content_partial(out: &mut Value, deleted: i64, error: Option<String>) {
    if let Value::Object(ref mut map) = out {
        map.insert("content_deleted".to_string(), json!(deleted));
        if let Some(err) = error {
            map.insert("partial".to_string(), Value::Bool(true));
            map.insert("content_delete_error".to_string(), Value::String(err));
        }
    }
}

pub fn messages_create(engine: &Engine, p: &Value) -> DbResult<Value> {
    reject_null_semantic_columns(p)?;
    let f = message_fields(p)?;
    /*
     * 拆分形态：正文进内容库、计数进主库（两段事务，见 `sync_session_counter_in_main`）。
     *
     * 先校验会话存在（主库）——内容库没有跨文件外键，这一步替代 SQLite 的 FK 拒绝。
     */
    if engine.content_engine().is_some() {
        require_session_in_main(engine, &f.session_id)?;
        let target = engine.content_target();
        let (n, is_new) = target.write_tx(|tx| {
            let is_new = !message_exists(tx, &f.id)?;
            let n = tx
                .execute(
                    MESSAGE_UPSERT,
                    params![f.id, f.session_id, f.role, f.content, f.reasoning, f.timestamp, f.model, f.status, f.hidden],
                )
                .map_err(DbError::from)?;
            Ok((n, is_new))
        })?;
        let synced = sync_session_counter_in_main(
            engine,
            &f.session_id,
            if is_new { 1 } else { 0 },
            Some(f.timestamp),
            Some(ShadowMessage {
                id: &f.id,
                session_id: &f.session_id,
                role: &f.role,
                timestamp: f.timestamp,
            }),
        );
        let mut out = json!({ "written": n, "id": f.id });
        if !synced {
            // 只增字段（正常路径不出现，形状与单文件形态逐字相同）
            if let Value::Object(ref mut map) = out {
                map.insert("counter_synced".to_string(), Value::Bool(false));
            }
        }
        return Ok(out);
    }
    engine.write_tx(|tx| {
        let is_new = !message_exists(tx, &f.id)?;
        let n = tx
            .execute(
                MESSAGE_UPSERT,
                params![f.id, f.session_id, f.role, f.content, f.reasoning, f.timestamp, f.model, f.status, f.hidden],
            )
            .map_err(DbError::from)?;
        touch_session_on_message_write(tx, &f.session_id, if is_new { 1 } else { 0 }, Some(f.timestamp))?;
        Ok(json!({ "written": n, "id": f.id }))
    })
}

/// 批量 upsert（**大文档与批量导入的主路径**）：单事务、单事务提交 = 一次 WAL 顺序写。
/// 逐条 `messages.create` 会让 N 条消息产生 N 次事务与 N 次 IPC 往返，这是 10 万条级别不可接受的。
pub fn messages_create_many(engine: &Engine, p: &Value) -> DbResult<Value> {
    let items = p
        .get("items")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("items（数组）"))?;
    // 先在事务外把参数全部解析校验完：参数错误不应产生半个事务
    let parsed: Vec<MessageFields> = items.iter().map(message_fields).collect::<DbResult<Vec<_>>>()?;
    // 同上：语义上不可为空的列不许被写成 NULL（`create_many` 与 `create` 共用 MESSAGE_UPSERT）
    for it in items {
        reject_null_semantic_columns(it)?;
    }
    /*
     * 拆分形态：先校验这批消息涉及的会话都在主库存在（等价于单文件形态的外键），
     * 再写内容库，最后在主库补会话计数（两段事务）。
     */
    if engine.content_engine().is_some() {
        require_sessions_in_main(engine, parsed.iter().map(|f| f.session_id.as_str()))?;
        let target = engine.content_target();
        let (n, new_per_session, max_at_per_session) = target.write_tx(|tx| {
            let mut exists_stmt = tx
                .prepare_cached("SELECT COUNT(*) FROM messages WHERE id = ?1")
                .map_err(DbError::from)?;
            let mut stmt = tx.prepare_cached(MESSAGE_UPSERT).map_err(DbError::from)?;
            let mut n = 0usize;
            let mut new_per_session: std::collections::HashMap<String, i64> =
                std::collections::HashMap::new();
            let mut max_at_per_session: std::collections::HashMap<String, i64> =
                std::collections::HashMap::new();
            for f in &parsed {
                let already: i64 = exists_stmt
                    .query_row(params![f.id], |r| r.get(0))
                    .map_err(DbError::from)?;
                stmt.execute(params![
                    f.id,
                    f.session_id,
                    f.role,
                    f.content,
                    f.reasoning,
                    f.timestamp,
                    f.model,
                    f.status,
                    f.hidden
                ])
                .map_err(DbError::from)?;
                if already == 0 {
                    *new_per_session.entry(f.session_id.clone()).or_insert(0) += 1;
                }
                let slot = max_at_per_session.entry(f.session_id.clone()).or_insert(f.timestamp);
                if f.timestamp > *slot {
                    *slot = f.timestamp;
                }
                n += 1;
            }
            Ok((n, new_per_session, max_at_per_session))
        })?;
        /*
         * 一次主库事务里做完两件事（跨文件事务不存在，但主库内部必须原子）：
         * ① 每条内容消息写一条影子行（入站外键：message_feedback / todo_lists）；
         * ② 逐会话维护 message_count / last_message_at。
         */
        let mut all_synced = true;
        if let Err(e) = engine.write_tx(|tx| {
            for f in &parsed {
                ensure_shadow_message_in(tx, &f.id, &f.session_id, &f.role, f.timestamp)?;
            }
            for (sid, at) in &max_at_per_session {
                let delta = new_per_session.get(sid).copied().unwrap_or(0);
                touch_session_on_message_write(tx, sid, delta, Some(*at))?;
            }
            Ok(())
        }) {
            all_synced = false;
            eprintln!(
                "[codem-db] 内容拆分：一批消息的计数/影子行维护失败（正文已写入，待维护对账）：{}",
                e.message
            );
        }
        let mut out = json!({ "written": n, "count": parsed.len() });
        if !all_synced {
            if let Value::Object(ref mut map) = out {
                map.insert("counter_synced".to_string(), Value::Bool(false));
            }
        }
        return Ok(out);
    }
    engine.write_tx(|tx| {
        let mut exists_stmt = tx
            .prepare_cached("SELECT COUNT(*) FROM messages WHERE id = ?1")
            .map_err(DbError::from)?;
        let mut stmt = tx.prepare_cached(MESSAGE_UPSERT).map_err(DbError::from)?;
        let mut n = 0usize;
        // 每个会话的**新增**行数（覆盖写不该让计数变大）
        let mut new_per_session: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        /*
         * 每个会话写入行里的**最大**消息时间（`messages.create_many` 是导入/重建的主路径，
         * 一批里可能有多条新消息）。与计数一样按会话聚合，最后逐会话一次 UPDATE ——
         * 逐行 UPDATE 会让"导入 10 万条"多出 10 万条语句。
         */
        let mut max_at_per_session: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        for f in &parsed {
            let already: i64 = exists_stmt
                .query_row(params![f.id], |r| r.get(0))
                .map_err(DbError::from)?;
            stmt.execute(params![
                f.id,
                f.session_id,
                f.role,
                f.content,
                f.reasoning,
                f.timestamp,
                f.model,
                f.status,
                f.hidden
            ])
            .map_err(DbError::from)?;
            if already == 0 {
                *new_per_session.entry(f.session_id.clone()).or_insert(0) += 1;
            }
            // 覆盖写也带上时间：它与计数不同（计数只在新增时涨），而"这一行最近被谁写过"
            // 对排序没有意义 —— 排序要的是**消息自己的时间戳**，覆盖写不改它。
            let slot = max_at_per_session.entry(f.session_id.clone()).or_insert(f.timestamp);
            if f.timestamp > *slot {
                *slot = f.timestamp;
            }
            n += 1;
        }
        drop(stmt);
        drop(exists_stmt);
        /*
         * 逐会话维护（一次一条 UPDATE）——遍历 `max_at_per_session` 而不是 `new_per_session`：
         * 每个被写到的会话在这一张表里都有一条（每一行都有自己的 `timestamp`），
         * 所以它同时覆盖"只新增""只覆盖""两者都有"三种形态；
         * 计数增量从 `new_per_session` 取（只覆盖的会话取不到 ⇒ 0，正是"计数不变"）。
         */
        for (sid, at) in &max_at_per_session {
            let delta = new_per_session.get(sid).copied().unwrap_or(0);
            touch_session_on_message_write(tx, sid, delta, Some(*at))?;
        }
        Ok(json!({ "written": n, "count": parsed.len() }))
    })
}

pub fn messages_update(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    // 语义上非空的列不许被写成 SQL NULL（见 `reject_null_semantic_columns` 的说明：
    // `hidden: null` 曾经让 `messages.get` / `messages.list` 把**整个会话**读崩）
    reject_null_semantic_columns(p)?;
    // 列白名单：只有这些列可以通过 `messages.update` 改（其它列必须走各自的语义化命令）
    //
    // 第 44 轮补上 `prompt_tokens` / `completion_tokens` / `cost`：这三列在 schema 里
    // （`messages` 建表语句就有），读路径现在也会返回它们，但**没有任何一条命令能写**
    // （既不在 `MessageFields` 里、也不在这个白名单里）—— 也就是说它们恒为 0，
    // 是"看着有、其实没有"的第三种形态：**列在、永远填不上**。
    // 渲染侧目前把 token/成本记在 `cost_records` 与 settings 里，所以这三列仍可能是 0；
    // 但至少"想写就能写"，而不是留一个谁都改不了的列。
    const UPDATABLE: &[&str] = &[
        "content",
        "reasoning",
        "model",
        "status",
        "hidden",
        "metadata",
        "generated_files",
        "retrieved_sources",
        "parent_message_id",
        "prompt_tokens",
        "completion_tokens",
        "cost",
        // 索引裁剪标记：可写是为了让"清掉陈旧的裁剪标记"成为可能
        // （例如这条消息后来又被写回成可见的，`trimmed` 不该再挂着）。
        "trimmed",
    ];
    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    for col in UPDATABLE {
        if let Some(v) = p.get(*col) {
            /*
             * `hidden` 这一列**不能**只写它自己（第 45 轮）。
             *
             * `hidden = 0` 意味着"这一行是可见的"，而 `trimmed = 1` 意味着"这一行被索引裁剪过"
             * —— 两者同时成立是矛盾态（审计实测：三条写路径都能造出来）。
             * 于是这里把 `trimmed` 的维护**绑在 `hidden` 的写入上**：
             * 写 0 就必然清标记，写 1 则不动它（裁剪/压缩各自的语义由调用方决定）。
             * 判据与 `MESSAGE_UPSERT` 里那句 `CASE WHEN excluded.hidden = 0` 完全一致
             * （两处规则必须一样，否则"同一件事走两条路给出两种状态"）。
             */
            if *col == "hidden" {
                vals.push(to_sql_value(v));
                sets.push(hidden_write_clause(vals.len()));
                continue;
            }
            sets.push(format!("{col} = ?{}", vals.len() + 1));
            vals.push(to_sql_value(v));
        }
    }
    if sets.is_empty() {
        return Err(DbError::invalid(
            "fields",
            "没有任何可更新字段（content/reasoning/model/status/hidden/metadata/…）",
        ));
    }
    vals.push(SqlValue::Text(id.clone()));
    let sql = format!(
        "UPDATE messages SET {} WHERE id = ?{}",
        sets.join(", "),
        vals.len()
    );
    engine.content_target().write_tx(|tx| {
        let n = tx
            .execute(&sql, params_from_iter(vals.iter()))
            .map_err(DbError::from)?;
        // A 类防线：`UPDATE` 影响 0 行意味着目标不存在，调用方必须知道（而不是收到"成功"）
        if n == 0 {
            return Err(DbError::new(
                ErrorCode::NotFound,
                format!("messages.update 未命中任何行：id={id}"),
            ));
        }
        Ok(json!({ "written": n, "id": id }))
    })
}

// ========== 消息索引的复合写（P3 第 6 段） ==========
//
// 渲染侧的 `writeMessageIndex` / `writeMessageUpdateIndex` 不是"一次简单 upsert"：
// 它要同时处理 messages 主行 + `generated_files` / `retrieved_sources` 两个 JSON 列
// + **整批替换 tool_calls**（先 DELETE 再 INSERT）。拆成多条命令的话，
// 中途失败会留下"消息更新了但工具调用只写了一半"这种不一致状态。
// 所以这里做成**单事务的复合命令**，与渲染侧原语义一一对应。

/// upsert 一条消息的索引行（含 JSON 列与 tool_calls 的整体替换）
///
/// 参数与 `messages.create` 兼容，另加：
/// - `generated_files` / `retrieved_sources`：数组或 null（内部按 JSON 文本存）
/// - `tool_calls`：数组（**给了就整体替换**：先删该消息的旧记录再插入）
/// - `prompt_tokens` / `completion_tokens` / `cost`：可选，缺省不动（更新时）或 0（新建时）
pub fn messages_upsert_index(engine: &Engine, p: &Value) -> DbResult<Value> {
    /*
     * 语义上非空的列拒绝 NULL（第 45 轮 Z-3）。
     *
     * ⚠️ 这一条对 `trimmed` 尤其重要：它**不在** `MessageFields` 里，
     * 所以下面 `hidden_arg` 那段 `match` 管不到它 —— 而 `messages.upsert_index`
     * 又是流式响应的热路径。审计实测 `messages.upsert_index { …, "hidden": 0 }`
     * 能把一行裁剪过的行（`hidden=1, trimmed=1`）改成矛盾态 `hidden=0, trimmed=1`。
     * `trimmed` 本身在这里没有"写 0/写 1"的语义（那是 `messages.delete { trim: true }`
     * 与 `messages.update` 的事），所以对它最正确的处理是：**一律不许在这里写 NULL**。
     */
    reject_null_semantic_columns(p)?;
    let f = message_fields(p)?;
    // JSON 列：数组 → JSON 文本；null/缺省 → NULL
    let generated_files = json_col(p, "generated_files")?;
    let retrieved_sources = json_col(p, "retrieved_sources")?;
    let prompt_tokens = opt_i64(p, "prompt_tokens")?;
    let completion_tokens = opt_i64(p, "completion_tokens")?;
    let cost = p.get("cost").and_then(|x| x.as_f64());
    // `hidden` 是**可选**参数，语义与其它可选列不同（不能用 COALESCE 一把梭）：
    //
    // - 普通写路径（渲染侧 writeIndexViaRust）**不传**它 —— 更新时必须保留库里已有的
    //   hidden，否则一次普通的内容更新就会把"已压缩隐藏"的消息复活（历史上修过的一类 bug）。
    // - 索引重建路径（session-log-bridge 的 rebuildSessionLogs）**要传**它 ——
    //   它的目标就是把日志里的 hidden 还原进索引。而 `hidden = 0` 是合法值，
    //   用 `COALESCE(?n, hidden)` 会把它误判成"没给"，所以这里显式区分"给了/没给"。
    let hidden_arg: Option<i64> = match p.get("hidden") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => n.as_i64(),
        Some(other) => {
            return Err(DbError::invalid("hidden", format!("期望整数，收到 {other}")))
        }
    };

    // tool_calls 在事务外先解析校验（参数错误不该留下半个事务）
    let tool_calls: Option<Vec<ToolCallRow>> = match p.get("tool_calls") {
        None | Some(Value::Null) => None,
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for (i, tc) in arr.iter().enumerate() {
                let id = req_text(tc, "id")?;
                let tool = req_text(tc, "tool")?;
                let args = tc.get("args").cloned().unwrap_or_else(|| json!({})).to_string();
                let result = opt_text(tc, "result")?;
                let status = opt_text(tc, "status")?.unwrap_or_else(|| "running".to_string());
                let metadata = match tc.get("metadata") {
                    None | Some(Value::Null) => None,
                    Some(other) => Some(other.to_string()),
                };
                let _ = i;
                out.push(ToolCallRow { id, tool, args, result, status, metadata });
            }
            Some(out)
        }
        Some(other) => {
            return Err(DbError::invalid("tool_calls", format!("期望数组，收到 {other}")))
        }
    };

    /*
     * 拆分形态：正文行在内容库，会话计数在主库（`upsert_index` 是流式热路径，
     * 同样是"正文先落、计数后补"两段事务，见 `sync_session_counter_in_main`）。
     */
    let split = engine.content_engine().is_some();
    let split_session_id = f.session_id.clone();
    let split_timestamp = f.timestamp;
    // `f.role` 会被移进内容库写入的 `params!`/JSON；影子行要用同一份 role
    let split_role = f.role.clone();
    let split_id = f.id.clone();
    if split {
        require_session_in_main(engine, &split_session_id)?;
    }
    let mut out = engine.content_target().write_tx(|tx| {
        // 1) messages 主行：存在则更新（只更动给出的列），不存在则插入
        //    顺带把当前 hidden 取出来：没显式传 hidden 时要原样保留它。
        let (exists, current_hidden): (i64, i64) = tx
            .query_row(
                "SELECT COUNT(*), COALESCE(MAX(hidden), 0) FROM messages WHERE id = ?1",
                params![f.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(DbError::from)?;
        let hidden_next = hidden_arg.unwrap_or(current_hidden);

        /*
         * `metadata` 在两条分支都必须落地（真机缺陷）。
         *
         * 它是上下文检查点的唯一索引载体（`metadata.contextEpoch` 决定读侧 cutoff），
         * 而 `messages.upsert_index` 是渲染侧 `createMessage` 的唯一索引写路径。
         * 第一版 `message_fields()` 解析了它、两条 SQL 却都没写 ⇒ 真机上
         * `messages.metadata` **恒为 NULL**：JSONL 权威日志里有、`context_epochs` 里有，
         * 只有查询索引里没有 —— 用 SQL 按 `"kind":"switch"` 查 epoch 会查不到，
         * 也让"同步读才拿得到 cutoff"（message.ts 的注释）变成空头承诺。
         *
         * 更新分支用 `COALESCE(?13, metadata)`：与其它可选列同语义 ——
         * **没给就不动**，否则一次普通内容更新会把已有 epoch 抹掉。
         */
        let written = if exists > 0 {
            /*
             * `hidden = ?6` 这一处**必须走 `hidden_write_clause`**（第 45 轮）。
             *
             * 这条路径是"日志重建"的主路径（`session-log-bridge` 的 `rebuildSessionLogs`），
             * 它显式带着日志里的 `hidden` —— 审计实测：一条被裁剪过的行
             * （`hidden=1, trimmed=1`）经这里重放后变成 `hidden=0, trimmed=1`，
             * 即"裁剪被静默撤销"，而 `trimmed = 1` 这个矛盾标记还挂着。
             * 现在的规则是 `hidden` 写 0 ⇒ `trimmed` 一起清 0；写 1 ⇒ 不动 `trimmed`
             * （裁剪路径自己在 `messages.delete { trim: true }` 里设它）。
             */
            tx.execute(
                &format!(
                    "UPDATE messages SET content = ?1, reasoning = ?2, model = ?3, status = ?4, \
                       timestamp = ?5, {}, \
                       generated_files = COALESCE(?7, generated_files), \
                       retrieved_sources = COALESCE(?8, retrieved_sources), \
                       prompt_tokens = COALESCE(?9, prompt_tokens), \
                       completion_tokens = COALESCE(?10, completion_tokens), \
                       cost = COALESCE(?11, cost), \
                       metadata = COALESCE(?13, metadata) \
                     WHERE id = ?12",
                    hidden_write_clause(6)
                ),
                params![
                    f.content,
                    f.reasoning,
                    f.model,
                    f.status,
                    f.timestamp,
                    hidden_next,
                    generated_files,
                    retrieved_sources,
                    prompt_tokens,
                    completion_tokens,
                    cost,
                    f.id,
                    f.metadata
                ],
            )
            .map_err(DbError::from)?
        } else {
            tx.execute(
                "INSERT INTO messages (id, session_id, role, content, reasoning, timestamp, model, status, \
                   generated_files, retrieved_sources, prompt_tokens, completion_tokens, cost, hidden, metadata) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    f.id,
                    f.session_id,
                    f.role,
                    f.content,
                    f.reasoning,
                    f.timestamp,
                    f.model,
                    f.status,
                    generated_files,
                    retrieved_sources,
                    prompt_tokens.unwrap_or(0),
                    completion_tokens.unwrap_or(0),
                    cost.unwrap_or(0.0),
                    hidden_next,
                    f.metadata
                ],
            )
            .map_err(DbError::from)?
        };

        // 2) tool_calls：给了就**整体替换**（与渲染侧 `DELETE` + 逐条 `INSERT` 等价）
        if let Some(calls) = &tool_calls {
            tx.execute("DELETE FROM tool_calls WHERE message_id = ?1", params![f.id])
                .map_err(DbError::from)?;
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO tool_calls (id, message_id, tool, args, result, status, metadata) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(DbError::from)?;
            for tc in calls {
                stmt.execute(params![tc.id, f.id, tc.tool, tc.args, tc.result, tc.status, tc.metadata])
                    .map_err(DbError::from)?;
            }
        }

        /*
         * 3) 会话行（第 44 轮 + GAP-LIST `O-57`）：**计数只在真正新增行时** +1
         *    （覆盖写不该让计数变大）；而 `last_message_at` **每一次**都要抬到这条消息的
         *    `timestamp`（只增不减）。
         *
         *    为什么时间不受"是否新增"约束：这条命令是**流式响应与引擎注入消息**的共同落点
         *    （助手逐 token 更新同一条行、nudge / 后台续跑写新行），而侧栏排序要的正是
         *    "这个会话最近一次真的动过是什么时候"。真机库对账（第 195 波）显示：
         *    只按新增行处理时，222 个多次发送的会话里只有 6 个的时间列跟上了最后一条消息
         *    —— 剩下的全停在**第一次**发送，因为后续那些消息不走渲染侧那条写路径。
         */
        if !split {
            touch_session_on_message_write(
                tx,
                &f.session_id,
                if exists == 0 { 1 } else { 0 },
                Some(f.timestamp),
            )?;
        }

        /*
         * ## GAP-LIST `O-42`：把**权威计数**随结果回传（渲染侧读模型不再需要猜）
         *
         * 渲染侧（`src/core/storage/session.ts::getSession`）要回答的是"这个会话现在有几条消息"，
         * 而这一列**只有引擎知道**（`touch_session_on_message_write` 的注释：引擎是唯一写入者）。
         * 渲染侧镜像隔着一次 IPC，于是"刚写进去的这条算进去了没有"在写路径上看不出来 ——
         * 未读徽标只能靠"宁可多显示 1 条"兜住（`session-read-state.ts` 的长注释记的就是这个取舍）。
         *
         * 这里把同一个事务里刚维护好的值一并回传：渲染侧拿到它就把本地那笔**有界增量**归零
         * （`message.ts::noteMessageCountAuthoritative`），于是"写消息 → 读计数"在
         * **一次 IPC 往返之内**收敛到引擎真值，而不是靠猜。
         *
         * ⚠️ 契约是**只增字段**：`written` / `id` / `inserted` / `tool_calls` 一字不动，
         * 老的渲染侧（不认识这个字段）行为完全不变 —— 加字段不是改语义。
         * 它**不是**让渲染侧写这一列：这一列的唯一写入者仍然只有引擎自己。
         */
        let session_message_count: i64 = if split {
            // 拆分形态：会话行不在这个库里；提交后从主库补读（见闭包外的收尾）
            0
        } else {
            tx.query_row(
                "SELECT COALESCE(message_count, 0) FROM sessions WHERE id = ?1",
                params![f.session_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(DbError::from)?
            .unwrap_or(0)
        };

        Ok(json!({
            "written": written,
            "id": f.id,
            "inserted": exists == 0,
            "tool_calls": tool_calls.as_ref().map(|c| c.len()).unwrap_or(0),
            "session_message_count": session_message_count,
        }))
    })?;

    /*
     * 拆分形态的收尾：主库补会话计数 + 权威计数（`session_message_count`），
     * 并把"计数维护失败"如实标在结果里（正文写入已经提交，不能把整条命令变成错误）。
     */
    if split {
        let inserted = out
            .get("inserted")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        /*
         * 一次主库事务：影子行（入站外键）+ 会话计数 + 权威计数读取。
         * 影子行 `INSERT OR IGNORE`：迁移前的冻结正文不会被覆盖。
         */
        let main_result = engine.write_tx(|tx| {
            ensure_shadow_message_in(
                tx,
                &split_id,
                &split_session_id,
                &split_role,
                split_timestamp,
            )?;
            touch_session_on_message_write(
                tx,
                &split_session_id,
                if inserted { 1 } else { 0 },
                Some(split_timestamp),
            )?;
            let count: Option<i64> = tx
                .query_row(
                    "SELECT COALESCE(message_count, 0) FROM sessions WHERE id = ?1",
                    params![split_session_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(DbError::from)?;
            Ok(count.unwrap_or(0))
        });
        match main_result {
            Ok(count) => {
                if let Value::Object(ref mut map) = out {
                    map.insert("session_message_count".to_string(), json!(count));
                }
            }
            Err(e) => {
                eprintln!(
                    "[codem-db] 内容拆分：消息 {split_id} 的计数/影子行维护失败（正文已写入，待维护对账）：{}",
                    e.message
                );
                if let Value::Object(ref mut map) = out {
                    map.insert("counter_synced".to_string(), Value::Bool(false));
                    map.insert("shadow_synced".to_string(), Value::Bool(false));
                }
            }
        }
    }
    Ok(out)
}

struct ToolCallRow {
    id: String,
    tool: String,
    args: String,
    result: Option<String>,
    status: String,
    metadata: Option<String>,
}

/// JSON 列取值：数组/对象 → JSON 文本；null/缺省 → None（表示"不动"）
fn json_col(p: &Value, key: &str) -> DbResult<Option<String>> {
    match p.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(other) => Ok(Some(other.to_string())),
    }
}

/// 只替换某条消息的 tool_calls（渲染侧"更新工具调用结果"的高频路径）
pub fn tool_calls_replace(engine: &Engine, p: &Value) -> DbResult<Value> {
    let message_id = req_text(p, "message_id")?;
    let arr = p
        .get("tool_calls")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("tool_calls（数组）"))?;
    let mut rows = Vec::with_capacity(arr.len());
    for tc in arr {
        rows.push(ToolCallRow {
            id: req_text(tc, "id")?,
            tool: req_text(tc, "tool")?,
            args: tc.get("args").cloned().unwrap_or_else(|| json!({})).to_string(),
            result: opt_text(tc, "result")?,
            status: opt_text(tc, "status")?.unwrap_or_else(|| "running".to_string()),
            metadata: match tc.get("metadata") {
                None | Some(Value::Null) => None,
                Some(other) => Some(other.to_string()),
            },
        });
    }
    engine.content_target().write_tx(|tx| {
        // 目标消息必须存在：否则会写出"孤儿工具调用"（外键会拦，但错误信息不直观）
        let exists: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE id = ?1",
                params![message_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        if exists == 0 {
            return Err(DbError::not_found(format!(
                "messages 里没有 id={message_id}（不能写入孤儿工具调用）"
            )));
        }
        tx.execute("DELETE FROM tool_calls WHERE message_id = ?1", params![message_id])
            .map_err(DbError::from)?;
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO tool_calls (id, message_id, tool, args, result, status, metadata) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(DbError::from)?;
        for tc in &rows {
            stmt.execute(params![tc.id, message_id, tc.tool, tc.args, tc.result, tc.status, tc.metadata])
                .map_err(DbError::from)?;
        }
        Ok(json!({ "written": rows.len(), "message_id": message_id }))
    })
}

/// 读某条消息的 tool_calls（索引读；按 id 稳定排序）
pub fn tool_calls_list(engine: &Engine, p: &Value) -> DbResult<Value> {
    let message_id = req_text(p, "message_id")?;
    engine.content_target().with_conn(|conn| {
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, tool, args, result, status, metadata FROM tool_calls \
                 WHERE message_id = ?1 ORDER BY id ASC",
            )
            .map_err(DbError::from)?;
        let rows = stmt
            .query_map(params![message_id], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "tool": r.get::<_, String>(1)?,
                    "args": r.get::<_, Option<String>>(2)?,
                    "result": r.get::<_, Option<String>>(3)?,
                    "status": r.get::<_, Option<String>>(4)?,
                    "metadata": r.get::<_, Option<String>>(5)?,
                }))
            })
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        Ok(json!({ "items": items, "has_more": false, "next_cursor": Value::Null }))
    })
}

/// 批量按 id 更新（`create_many` 的对称操作：上下文压缩/批量改写走这里）
pub fn messages_update_many(engine: &Engine, p: &Value) -> DbResult<Value> {
    let items = p
        .get("items")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("items（数组）"))?;
    let mut prepared: Vec<(String, String)> = Vec::new(); // (id, sql)
    let mut all_vals: Vec<Vec<SqlValue>> = Vec::new();
    for it in items {
        let id = req_text(it, "id")?;
        // 语义上非空的列不许被写成 SQL NULL（与 `messages.update` 同一条防线）
        reject_null_semantic_columns(it)?;
        let mut sets: Vec<String> = Vec::new();
        let mut vals: Vec<SqlValue> = Vec::new();
        for col in ["content", "reasoning", "model", "status", "hidden", "metadata"] {
            if let Some(v) = it.get(col) {
                // `hidden` 同 `messages.update`：写 0 必须顺带清掉裁剪标记（不变量只有一份）
                if col == "hidden" {
                    vals.push(to_sql_value(v));
                    sets.push(hidden_write_clause(vals.len()));
                    continue;
                }
                sets.push(format!("{col} = ?{}", vals.len() + 1));
                vals.push(to_sql_value(v));
            }
        }
        if sets.is_empty() {
            return Err(DbError::invalid("items[].fields", format!("{id} 没有任何可更新字段")));
        }
        vals.push(SqlValue::Text(id.clone()));
        let sql = format!("UPDATE messages SET {} WHERE id = ?{}", sets.join(", "), vals.len());
        prepared.push((id, sql));
        all_vals.push(vals);
    }
    engine.content_target().write_tx(|tx| {
        let mut n = 0usize;
        for (i, (id, sql)) in prepared.iter().enumerate() {
            let hit = tx
                .execute(sql, params_from_iter(all_vals[i].iter()))
                .map_err(DbError::from)?;
            if hit == 0 {
                return Err(DbError::new(
                    ErrorCode::NotFound,
                    format!("messages.update_many 未命中任何行：id={id}"),
                ));
            }
            n += hit;
        }
        Ok(json!({ "written": n, "count": prepared.len() }))
    })
}

pub fn messages_get(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    engine.content_target().with_conn(|conn| {
        let mut stmt = conn
            .prepare_cached(&format!("{MESSAGE_SELECT} WHERE id = ?1"))
            .map_err(DbError::from)?;
        let out = stmt
            .query_row(params![id], message_row)
            .optional()
            .map_err(DbError::from)?;
        Ok(json!({ "item": out }))
    })
}

/// 会话内消息分页读（**默认包含 hidden**：索引层不该替调用方隐藏数据，
/// 是否隐藏由 `include_hidden=false` 显式表达 —— 渲染侧的上下文裁剪是业务决策）
pub fn messages_list(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = limit_of(p)?;
    let offset = offset_of(p)?;
    let include_hidden = p
        .get("include_hidden")
        .and_then(|x| x.as_bool())
        .ok_or_else(|| DbError::missing("include_hidden（布尔，显式声明是否需要 hidden 消息）"))?;
    engine.content_target().with_conn(|conn| {
        let hidden_clause = if include_hidden { "" } else { " AND hidden = 0" };
        let sql = format!(
            "{MESSAGE_SELECT} WHERE session_id = ?1{hidden_clause} \
             ORDER BY timestamp ASC, id ASC LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        // 多取一行判断 has_more（避免额外 COUNT(*) 全表扫描）
        let rows = stmt
            .query_map(params![session_id, (limit + 1) as i64, offset as i64], message_row)
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        serde_json::to_value(paged(items, limit, offset)).map_err(|e| DbError::other(e.to_string()))
    })
}

/// `messages.page` 的 `limit` 硬上限（WS2 契约：1..=500）。
///
/// 与 `MAX_ROWS_PER_QUERY`（5000）分开：分页 API 的行数上限是**契约的一部分**，
/// 调用方（UI 数据窗口）按它决定"一屏最多多少行"，不该被松紧不同的夹取悄悄改变。
const MESSAGES_PAGE_MAX_LIMIT: i64 = 500;

/// `messages.trim_candidates` 的单页硬上限。
///
/// 与 `MESSAGES_PAGE_MAX_LIMIT` 分开：裁剪页只回 `(id, timestamp)` 两列，但它是
/// **维护的写前读**，调用方会循环调用 —— 页太大只会拉长单次 IPC，页太小则 10 万行
/// 会话要发上千次往返。500 与 `messages.delete` 的批量同量级，也是维护侧批次大小。
const TRIM_CANDIDATES_MAX_LIMIT: i64 = 500;

/// `messages.trim` 单次最多接受多少 id（与候选页上限一致）。
///
/// 上限存在的理由与 `messages.delete` 相同：一次 IPC 的 id 数组大小必须有界，
/// 否则"批量"会变成"把整会话 id 列表塞进一次调用"—— 那正是本命令要消灭的整会话驻留。
const TRIM_MAX_IDS: usize = 500;

/// `messages.trim` 的 UPDATE 分块大小（保守值 400，避开老 SQLite 的 999 参数上限）。
const TRIM_UPDATE_CHUNK: usize = 400;

/// 会话消息的 **keyset 分页**（`messages.page`，WS2 契约）。
///
/// ## 与 `messages.list` 的关系：同一条读路径，不同的游标语义
///
/// - `messages.list` 用 `LIMIT/OFFSET`，偏移由调用方自己算 —— 翻页期间只要有消息
///   插入/删除（流式写、压缩隐藏），下一页就会**跳行或重读**；
/// - 这里用 `(timestamp, id)` 复合游标：查询条件是 `(timestamp, id) < (?, ?)`，
///   结果只由"上一页最旧的那一行"决定，与插入/删除无关。
///
/// 两条命令的**列清单与行映射共用** `MESSAGE_SELECT` / `message_row`（列漂移已经
/// 复发过三次，见那里的注释）；不能直接复用 `messages.list` 的实现，因为它的
/// `OFFSET` + `ORDER BY timestamp ASC` 正是这里要避开的语义。
///
/// ## 参数
///
/// - `session_id`：必填；
/// - `limit`：必填，**严格** 1..=500（不沿用 `limit_of` 的"超限夹住"：游标推进依赖
///   调用方与引擎对"一页最多多少行"有同一个数）；
/// - `before_timestamp` + `before_id`：上一页**最旧**那一行的游标，**同时给或同时不给**。
///   只给一半会得到 `invalid` —— 单给时间戳无法表达"同一毫秒内按 id 继续往前"，
///   替调用方猜一个边界只会重复或漏行；
/// - `include_hidden`：**必填**（与 `messages.list` 同一约定：索引层不替调用方猜可见性；
///   压缩隐藏的行默认不返回，完整时间线要显式要求）；
/// - `include_tool_calls`：默认 false —— 工具结果可能是整页里最大的字段，
///   只有调用方明确要时才随页返回（形状与 `tool_calls.list` 一致）。
///   **false 时 `items` 里不会出现 `tool_calls` 字段**（消息列清单本身不含工具调用，
///   不存在"总是 join 进来再丢弃"的隐藏成本）。
///
/// ## SQL 与字节预算
///
/// `ORDER BY timestamp DESC, id DESC LIMIT n+1` 多取一行判断 `has_more`，
/// 截断后再反转成升序（与 `messages.list` 的返回顺序一致，UI 不需要两套处理）。
/// 字节预算走 `cap_by_bytes`（16 MiB，**至少保留一行**）：先按"从新到旧"截断、
/// 再反转，顺序反了会把最新的一行截掉。被字节截断时 `has_more = true`，
/// 调用方用返回页的 `items[0]`（最旧）继续往前翻，不会出现空页死循环。
///
/// `total` 是与本次过滤条件（`include_hidden`）一致的**整个会话**行数（COUNT），
/// 不是本页行数、也不随游标变化：`include_hidden=false` 时是**可见行数**，
/// `include_hidden=true` 时是全部行数。历史计数用它，不要用数组长度。
pub fn messages_page(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = req_i64(p, "limit")?;
    if !(1..=MESSAGES_PAGE_MAX_LIMIT).contains(&limit) {
        return Err(DbError::invalid(
            "limit",
            format!("必须是 1..={MESSAGES_PAGE_MAX_LIMIT}，收到 {limit}"),
        ));
    }
    // 与 `messages.list` 逐字同一约定：`include_hidden` 是**必填的可见性声明**。
    // 缺了它就是参数错误 —— 不能替调用方猜"默认只看可见"（历史面板会因此静默少行）。
    let include_hidden = p
        .get("include_hidden")
        .and_then(|x| x.as_bool())
        .ok_or_else(|| DbError::missing("include_hidden（布尔，显式声明是否需要 hidden 消息）"))?;
    let include_tool_calls = p
        .get("include_tool_calls")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let cursor = match (opt_i64(p, "before_timestamp")?, opt_text(p, "before_id")?) {
        (None, None) => None,
        (Some(timestamp), Some(id)) => Some((timestamp, id)),
        _ => {
            return Err(DbError::invalid(
                "before_timestamp/before_id",
                "游标必须同时提供 before_timestamp 与 before_id（或两者都不提供）",
            ))
        }
    };

    engine.content_target().with_conn(|conn| {
        let hidden_clause = if include_hidden { "" } else { " AND hidden = 0" };
        // `total` 与页使用**同一过滤条件**：`include_hidden=false` 时总数是可见总数，
        // 否则 UI 拿"含隐藏的总数"去对"只看可见的页"，数字永远对不上。
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM messages WHERE session_id = ?1{hidden_clause}"),
                params![session_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;

        let mut sql = format!("{MESSAGE_SELECT} WHERE session_id = ?1{hidden_clause}");
        let mut vals: Vec<SqlValue> = vec![SqlValue::Text(session_id.clone())];
        if let Some((timestamp, id)) = &cursor {
            sql.push_str(" AND (timestamp, id) < (?2, ?3)");
            vals.push(SqlValue::Integer(*timestamp));
            vals.push(SqlValue::Text(id.clone()));
        }
        let limit_ph = vals.len() + 1;
        // 多取一行判断 has_more（比再跑一次 COUNT 便宜，且与字节截断共用同一套语义）
        sql.push_str(&format!(
            " ORDER BY timestamp DESC, id DESC LIMIT ?{limit_ph}"
        ));
        vals.push(SqlValue::Integer(limit + 1));

        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter()), message_row)
            .map_err(DbError::from)?;
        let mut newest_first = Vec::new();
        for r in rows {
            newest_first.push(r.map_err(DbError::from)?);
        }

        // ① 行数：n+1 行说明还有更旧的
        let mut has_more = newest_first.len() > limit as usize;
        if has_more {
            newest_first.truncate(limit as usize);
        }
        /*
         * ② 工具调用挂在**字节预算之前**：它同样要过 IPC、同样在渲染进程里驻留，
         *    不该成为"预算之外"的第三块大字段（默认关闭，只有显式要求时才带上）。
         */
        if include_tool_calls {
            attach_page_tool_calls(conn, &mut newest_first)?;
        }
        // ③ 字节预算：按"从新到旧"截断——顺序反了会把最新的一行截掉
        if cap_by_bytes(&mut newest_first) {
            has_more = true;
        }
        // ④ 反转成升序（与 `messages.list` 的返回顺序一致）
        newest_first.reverse();

        let oldest_timestamp = newest_first
            .first()
            .and_then(|m| m.get("timestamp"))
            .and_then(Value::as_i64);
        Ok(json!({
            "items": newest_first,
            "has_more": has_more,
            "oldest_timestamp": oldest_timestamp,
            "total": total,
        }))
    })
}

/// **向新的方向**分页（`messages.page_after`）—— 导航轨道「跳到未加载的 turn」用。
///
/// ## 为什么不是 `messages.page` 加个方向参数
///
/// `messages.page` 的 `has_more` 只有一个含义（更旧的方向还有），十多条判据与三处调用方
/// 依赖它。同一条命令里出现两种 `has_more` 语义，调用方传错一个布尔就会静默读反 ——
/// 所以新开一条，这里的 `has_more` **只**表示「更新的方向还有」。
///
/// ## 用途
///
/// 主对话窗口有 200 条上限。点轨道上窗口外的 turn 时，不能像 DSH 那样一路往前追加到目标
/// （DSH 的窗口无上限；Codex 桌面版就因整段历史读进渲染进程而在 825MB 会话上卡 253s）。
/// 正确形态是：以目标为**起点**取一窗（`inclusive=true`），**替换**主窗口，再落到目标行。
///
/// ## 参数
///
/// - `session_id` / `limit`（严格 1..=500）/ `include_hidden`（必填）：与 `messages.page` 同一契约；
/// - `after_timestamp` + `after_id`：**必填**（没有游标就是「取最新一页」，那是 `messages.page` 的事）；
/// - `inclusive`：缺省 false；true 时游标行本身是第一行（跳转目标）。
///
/// ## 字节预算
///
/// 升序取回后直接 `cap_by_bytes`：截掉的是**更新那一端**，游标行（第一行）永远保留 ——
/// 截断方向反了，就会"跳转目标因为后面有大行而被丢掉"。被截断时 `has_more = true`。
pub fn messages_page_after(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = req_i64(p, "limit")?;
    if !(1..=MESSAGES_PAGE_MAX_LIMIT).contains(&limit) {
        return Err(DbError::invalid(
            "limit",
            format!("必须是 1..={MESSAGES_PAGE_MAX_LIMIT}，收到 {limit}"),
        ));
    }
    let include_hidden = p
        .get("include_hidden")
        .and_then(|x| x.as_bool())
        .ok_or_else(|| DbError::missing("include_hidden（布尔，显式声明是否需要 hidden 消息）"))?;
    let (after_ts, after_id) = match (opt_i64(p, "after_timestamp")?, opt_text(p, "after_id")?) {
        (Some(ts), Some(id)) => (ts, id),
        _ => {
            return Err(DbError::invalid(
                "after_timestamp/after_id",
                "messages.page_after 必须同时提供 after_timestamp 与 after_id（取最新一页请用 messages.page）",
            ))
        }
    };
    let inclusive = p.get("inclusive").and_then(|x| x.as_bool()).unwrap_or(false);

    engine.content_target().with_conn(|conn| {
        let hidden_clause = if include_hidden { "" } else { " AND hidden = 0" };
        let cmp = if inclusive { ">=" } else { ">" };
        let sql = format!(
            "{MESSAGE_SELECT} WHERE session_id = ?1{hidden_clause} \
             AND (timestamp, id) {cmp} (?2, ?3) \
             ORDER BY timestamp ASC, id ASC LIMIT ?4"
        );
        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(params![session_id, after_ts, after_id, limit + 1], message_row)
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        let mut has_more = items.len() > limit as usize;
        if has_more {
            items.truncate(limit as usize);
        }
        // 升序 ⇒ 截掉的是更新那一端；游标行（第一行）永远保留
        if cap_by_bytes(&mut items) {
            has_more = true;
        }
        let newest_timestamp = items
            .last()
            .and_then(|m| m.get("timestamp"))
            .and_then(Value::as_i64);
        Ok(json!({
            "items": items,
            "has_more": has_more,
            "newest_timestamp": newest_timestamp,
        }))
    })
}

/// `messages.turn_outline` 的 `prompt` 前缀上限（字符数）。
///
/// 导航轨道只需要一眼能认出「这是哪一轮」，卡片宽约 276px、单行 13px ⇒ 50 字足够；
/// 这里给到 200 是**留出空白/换行折叠的余量**（渲染侧先 `\s+` 折叠再截到 50）。
///
/// 为什么必须在 SQL 侧截断而不是"取回来再截"：`content` 单行可能是几十万字符
/// （判据 TO-3 用 5 万字符、TO-7 用 20 万字符）。整段过 IPC 再丢弃，是纯粹的带宽浪费，
/// 而且会让"轨道数据"这条通道的字节数与正文大小挂钩 —— 那正是本命令要避免的形态。
const TURN_OUTLINE_PROMPT_CHARS: i64 = 200;

/// 会话的**完整轮次大纲**（`messages.turn_outline`）—— 右侧导航轨道的数据源。
///
/// ## 为什么需要它（缺陷形态）
///
/// 主对话只保留 `MESSAGE_WINDOW_LIMIT`（200）条窗口，轨道此前只能看见窗口内的 user
/// 回合：更早的历史在轨道上**根本不存在**，要等用户一路「加载更多」才出现。
/// 对照 DSH 的 `turnOutline`：宿主给一份完整大纲（每个 turn 一个刻度，含未加载的），
/// 只靠**已加载窗口**画轨道的装配会退化。本命令是它的引擎侧来源。
///
/// ## 为什么不能复用 `messages.page`
///
/// 那条命令回**整行**（`MESSAGE_SELECT`：`content` / `reasoning` / `metadata` / …）。
/// 为了让 5 万轮的长会话画出 5 万条刻度而过一遍整行数据，与分页 API 存在的理由相悖。
/// 这里只回三列（`id` / `timestamp` / 截断后的 `prompt`），且只回 `role = 'user'`。
///
/// ## 参数
///
/// - `session_id`：必填；
/// - `limit`：必填，**严格** 1..=`MESSAGES_PAGE_MAX_LIMIT`（与 `messages.page` 同一个页上限
///   契约：游标推进依赖调用方与引擎对"一页最多多少行"有同一个数，所以超限**报错**而不是夹住）；
/// - `before_timestamp` + `before_id`：上一页**最旧**那一行的游标，**同时给或同时不给**；
/// - `include_hidden`：**必填**可见性声明（与 `messages.list` / `messages.page` 逐字同一约定：
///   索引层不替调用方猜可见性）。`false` 排除压缩隐藏（`hidden=1, trimmed=0`）与
///   索引裁剪（`hidden=1, trimmed=1`）—— 库里 `trimmed=1` 必然 `hidden=1`，所以
///   `hidden = 0` 一条条件就把两者都排除了，不需要再判 `trimmed`。
///
/// ## 机器注入的 user 行
///
/// 引擎**不**按 id 前缀过滤（`verify-nudge-` / `goal-phase-` / `settlement-` … 的清单
/// 在渲染侧 `SYSTEM_INJECTED_MESSAGE_ID_PREFIXES`，是那张表的唯一归属）。
/// 这里忠实返回 `role = 'user'` 的行，由渲染侧用 `isMachineInjectedMessage()` 剔掉 ——
/// 判定规则只有一份，不会在 Rust 与 TS 之间漂移。
///
/// ## 返回
///
/// `{ items: [{ id, timestamp, prompt }], has_more, oldest_timestamp }`。
/// **刻意不回 `total`**：`role='user'` 的行数含机器注入的那些，而轨道显示的是剔除后的刻度，
/// 两者天然对不上；轨道也不需要总数（位置由列表自身顺序决定）。少一个会被误读的数字，
/// 就少一处"两个口径各自算一遍"的漂移。
pub fn messages_turn_outline(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = req_i64(p, "limit")?;
    if !(1..=MESSAGES_PAGE_MAX_LIMIT).contains(&limit) {
        return Err(DbError::invalid(
            "limit",
            format!("必须是 1..={MESSAGES_PAGE_MAX_LIMIT}，收到 {limit}"),
        ));
    }
    let include_hidden = p
        .get("include_hidden")
        .and_then(|x| x.as_bool())
        .ok_or_else(|| DbError::missing("include_hidden（布尔，显式声明是否需要 hidden 消息）"))?;
    let cursor = match (opt_i64(p, "before_timestamp")?, opt_text(p, "before_id")?) {
        (None, None) => None,
        (Some(timestamp), Some(id)) => Some((timestamp, id)),
        _ => {
            return Err(DbError::invalid(
                "before_timestamp/before_id",
                "游标必须同时提供 before_timestamp 与 before_id（或两者都不提供）",
            ))
        }
    };

    engine.content_target().with_conn(|conn| {
        let hidden_clause = if include_hidden { "" } else { " AND hidden = 0" };
        let mut sql = format!(
            "SELECT id, timestamp, substr(content, 1, {TURN_OUTLINE_PROMPT_CHARS}) \
             FROM messages WHERE session_id = ?1 AND role = 'user'{hidden_clause}"
        );
        let mut vals: Vec<SqlValue> = vec![SqlValue::Text(session_id.clone())];
        if let Some((timestamp, id)) = &cursor {
            sql.push_str(" AND (timestamp, id) < (?2, ?3)");
            vals.push(SqlValue::Integer(*timestamp));
            vals.push(SqlValue::Text(id.clone()));
        }
        let limit_ph = vals.len() + 1;
        // 多取一行判断 has_more（与 `messages.page` 同一手法：一次查询，不额外 COUNT）
        sql.push_str(&format!(
            " ORDER BY timestamp DESC, id DESC LIMIT ?{limit_ph}"
        ));
        vals.push(SqlValue::Integer(limit + 1));

        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter()), |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    // `timestamp` 读成 Option 再兜底：历史行/迁移行里出现过 NULL，
                    // 一条 NULL 不该让整条轨道读不出来（与 `hidden` 那次踩的坑同源）。
                    "timestamp": r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                    "prompt": r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                }))
            })
            .map_err(DbError::from)?;

        let mut newest_first = Vec::new();
        for row in rows {
            newest_first.push(row.map_err(DbError::from)?);
        }

        let has_more = newest_first.len() > limit as usize;
        if has_more {
            newest_first.truncate(limit as usize);
        }
        // 反转成升序（与 `messages.page` / `messages.list` 的返回顺序一致：
        // 调用方不需要为两条读路径写两套顺序处理）
        newest_first.reverse();

        let oldest_timestamp = newest_first
            .first()
            .and_then(|m| m.get("timestamp"))
            .and_then(Value::as_i64);
        Ok(json!({
            "items": newest_first,
            "has_more": has_more,
            "oldest_timestamp": oldest_timestamp,
        }))
    })
}

/// 给一页消息批量挂上 `tool_calls`（`messages.page { include_tool_calls: true }`）。
///
/// 一次 `IN (...)` 查询按消息分组，避免"每行一条 SELECT"的 N+1：
/// 页上限 500 行，500 条语句会比这一页本身还慢。
/// 行的形状与 `tool_calls.list` **逐字段相同**（args/metadata 是 JSON 文本），
/// 于是调用方不需要为两条读路径写两种解析。
fn attach_page_tool_calls(conn: &rusqlite::Connection, items: &mut [Value]) -> DbResult<()> {
    if items.is_empty() {
        return Ok(());
    }
    let ids: Vec<String> = items
        .iter()
        .filter_map(|m| m.get("id").and_then(|x| x.as_str()).map(str::to_string))
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let placeholders = (1..=ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT message_id, id, tool, args, result, status, metadata FROM tool_calls \
         WHERE message_id IN ({placeholders}) ORDER BY message_id ASC, id ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(DbError::from)?;
    let rows = stmt
        .query_map(params_from_iter(ids.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                json!({
                    "id": r.get::<_, String>(1)?,
                    "tool": r.get::<_, String>(2)?,
                    "args": r.get::<_, Option<String>>(3)?,
                    "result": r.get::<_, Option<String>>(4)?,
                    "status": r.get::<_, Option<String>>(5)?,
                    "metadata": r.get::<_, Option<String>>(6)?,
                }),
            ))
        })
        .map_err(DbError::from)?;
    let mut by_message: std::collections::HashMap<String, Vec<Value>> =
        std::collections::HashMap::new();
    for row in rows {
        let (message_id, call) = row.map_err(DbError::from)?;
        by_message.entry(message_id).or_default().push(call);
    }
    for item in items.iter_mut() {
        let id = item
            .get("id")
            .and_then(|x| x.as_str())
            .unwrap_or_default()
            .to_string();
        let Some(object) = item.as_object_mut() else {
            continue;
        };
        // 形状恒定：即使没有工具调用也给空数组，调用方不必区分"缺字段"与"没有"
        object.insert(
            "tool_calls".to_string(),
            Value::Array(by_message.remove(&id).unwrap_or_default()),
        );
    }
    Ok(())
}

/// 会话索引裁剪的**候选页**（`messages.trim_candidates`）—— 只回 `(id, timestamp)`，不回正文。
///
/// ## 为什么候选必须由引擎算（2026-12 推翻"载入整会话再筛"）
///
/// 旧实现（渲染侧 `trimIndexedMessages`）为了知道"哪些行该裁"，必须先把整个会话的消息
/// 镜像载入渲染进程（`ensureLoaded` → 逐页 `messages.list`，**含正文**）—— 于是
/// "裁掉前 N 条旧索引"这件纯维护动作，代价与"会话有多大"成正比：
/// 几万条 / 几百 MB 的会话为了裁索引要把整份正文搬进 JS，维护链因此有了 OOM 路径，
/// 上一版只能按 `message_count` 跳过这些会话（用户指出：跳过 = 它们永远不被维护）。
///
/// 现在候选完全在 SQL 里算：条件是"**可见（`hidden = 0`）且比第 keep 新的可见行更旧**"，
/// 返回的每一行只有 id 与 timestamp，内存是 O(page)。
///
/// ## 边界（与 `messages.page` 同一套 keyset 语义）
///
/// - `keep`：保留最新多少条**可见**行；`keep = 0` 表示没有保留窗口（全部可见行都是候选）；
/// - `limit`：**严格** 1..=500（游标推进依赖调用方与引擎对"一页最多多少行"有同一个数）；
/// - `after_timestamp` + `after_id`：上一页**最后一行**的游标，**同时给或同时不给**
///   （只给一半会 `invalid`：单给时间戳无法表达"同一毫秒内按 id 继续往后"）；
/// - `with_total`：默认 true。为 true 时 `total` 是**整会话剩余候选数**（与游标无关的
///   精确 COUNT）。调用方只需要在第一页要它 —— 之后每页再算一次 COUNT 是纯浪费；
///   为 false 时 `total` 明确回 `null`（不是 0，也不是"没有候选"）。
///
/// ## 不重复返回已裁行
///
/// `hidden = 0` 已经把裁剪过的行（`trimmed = 1` 必然 `hidden = 1`）排除；
/// 这里再显式加 `COALESCE(trimmed, 0) <> 1`，是为了连**矛盾态**（历史数据里
/// `hidden = 0, trimmed = 1`）也不重复选中 —— 它已经被读路径当成"被裁过"，
/// 再返回一次只会让调用方反复请求同一批 id。
///
/// 返回：
/// ```json
/// { "items": [ { "id": "...", "timestamp": 123 } ], "has_more": true, "total": 12345 }
/// ```
pub fn messages_trim_candidates(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let keep = req_i64(p, "keep")?;
    if keep < 0 {
        return Err(DbError::invalid("keep", format!("必须 ≥ 0，收到 {keep}")));
    }
    let limit = req_i64(p, "limit")?;
    if !(1..=TRIM_CANDIDATES_MAX_LIMIT).contains(&limit) {
        return Err(DbError::invalid(
            "limit",
            format!("必须是 1..={TRIM_CANDIDATES_MAX_LIMIT}，收到 {limit}"),
        ));
    }
    let with_total = p.get("with_total").and_then(|x| x.as_bool()).unwrap_or(true);
    let cursor = match (opt_i64(p, "after_timestamp")?, opt_text(p, "after_id")?) {
        (None, None) => None,
        (Some(timestamp), Some(id)) => Some((timestamp, id)),
        _ => {
            return Err(DbError::invalid(
                "after_timestamp/after_id",
                "游标必须同时提供 after_timestamp 与 after_id（或两者都不提供）",
            ))
        }
    };

    engine.content_target().with_conn(|conn| {
        /*
         * 保留窗口的边界 = "第 keep 新的可见行"的 `(timestamp, id)`。
         *
         * 用 `LIMIT 1 OFFSET keep-1` 取它，而不是在 Rust 里先数一遍：后者要一次
         * `SELECT id, timestamp ... ORDER BY timestamp DESC` 的全会话扫描，正好是
         * 本命令要消灭的 O(会话) 驻留。子查询命中 `idx_messages_session_ts`
         * `(session_id, timestamp, id)`，按索引倒序走 keep 步就停。
         *
         * `keep = 0` 不取边界：所有可见行都是候选（调用方要求"一条都不保留"）。
         *
         * ⚠️ 子查询返回空行时 `(timestamp, id) < (NULL, NULL)` 为 NULL ⇒ 没有候选 ——
         * 这正是"可见行不足 keep 条"的正确答案，不需要额外的 COUNT 判断。
         */
        let cutoff_sql = if keep > 0 {
            format!(
                " AND (timestamp, id) < (SELECT timestamp, id FROM messages \
                   WHERE session_id = ?1 AND hidden = 0 \
                   ORDER BY timestamp DESC, id DESC LIMIT 1 OFFSET {})",
                keep - 1
            )
        } else {
            String::new()
        };
        // 候选条件只有一份：COUNT 与页查询共用，避免"总数和页对不上"（那会表现为永远删不完）
        //
        // **耐久性过滤**（2026-12）：只有 `message_log_durable` 里有标记的行才是候选。
        // 标记由渲染侧在 JSONL 追加成功之后写（`messages.mark_log_durable`）——
        // 于是"日志里到底有哪些 id"不再需要渲染进程扫整份日志建 Set：
        // 没标记 = 耐久未知 ⇒ 不进候选 ⇒ 永远不裁（`has_unmarked` 如实回报推迟原因）。
        let base = format!(
            " FROM messages WHERE session_id = ?1 AND hidden = 0 AND COALESCE(trimmed, 0) <> 1 \
               AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id){cutoff_sql}"
        );

        let total = if with_total {
            let sql = format!("SELECT COUNT(*){base}");
            Some(
                conn.query_row(&sql, params![session_id.as_str()], |r| r.get::<_, i64>(0))
                    .map_err(DbError::from)?,
            )
        } else {
            None
        };

        let mut sql = format!("SELECT id, timestamp{base}");
        let mut vals: Vec<SqlValue> = vec![SqlValue::Text(session_id.clone())];
        if let Some((timestamp, id)) = &cursor {
            sql.push_str(" AND (timestamp, id) > (?2, ?3)");
            vals.push(SqlValue::Integer(*timestamp));
            vals.push(SqlValue::Text(id.clone()));
        }
        // 多取一行判断 has_more（与 messages.page 同一条约定：不靠"返回行数 == limit"猜）
        sql.push_str(&format!(" ORDER BY timestamp ASC, id ASC LIMIT {}", limit + 1));

        let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter()), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(DbError::from)?;
        let mut items: Vec<Value> = Vec::new();
        for row in rows {
            let (id, timestamp) = row.map_err(DbError::from)?;
            items.push(json!({ "id": id, "timestamp": timestamp }));
        }
        let has_more = items.len() > limit as usize;
        if has_more {
            items.truncate(limit as usize);
        }
        /*
         * 这一页为空时，如实回答"是不是有**未标记（耐久未知）**的候选被挡住"。
         *
         * 为什么只在本页为空时算：有候选时调用方直接裁，不必付这笔探测；
         * 空页时一次 `LIMIT 1`（命中索引，通常立即结束）就能把
         * 「确实没什么可裁」与「老库还没标记，本轮推迟」区分开 ——
         * 少了这个字段，后者会被维护日志说成"0 条"（正是本仓反复消灭的假成功）。
         */
        let has_unmarked = if items.is_empty() {
            let sql = format!(
                "SELECT 1 FROM messages WHERE session_id = ?1 AND hidden = 0 \
                   AND COALESCE(trimmed, 0) <> 1{cutoff_sql} \
                   AND NOT EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id) \
                 LIMIT 1"
            );            conn.query_row(&sql, params![session_id.as_str()], |r| r.get::<_, i64>(0))
                .optional()
                .map_err(DbError::from)?
                .is_some()
        } else {
            false
        };
        Ok(json!({
            "items": items,
            "has_more": has_more,
            "total": total,
            "has_unmarked": has_unmarked,
        }))
    })
}

/// 把一批消息标记为**索引裁剪**（`hidden = 1, trimmed = 1`），一个事务内全成或全败。
///
/// ## 为什么必须是新命令（而不是继续用 `messages.delete { trim: true }`）
///
/// `messages.delete` 的契约是"按 id 删除/隐藏"：它接受任意 id（可以跨会话）、
/// 带删除闸门与计数维护，返回的是**删除**语义的回报。裁剪是另一件事 ——
/// 它属于某一个会话、只允许"可见 → 隐藏"，而且是维护流程的**批量写前读**的对侧。
/// 用删除命令做裁剪，调用方就得自己解释"哪些 id 属于这次会话、哪些已经被裁过"，
/// 而这些判断应该由 SQL 在库内完成（`session_id` 与 `hidden = 0` 两个条件）。
///
/// ## 三条不变量
///
/// 1. **不硬删除**：行必须留在库里 —— `message_feedback.message_id` 是外键指向
///    `messages(id)`，硬删会让"点赞/点踩"写入 `FOREIGN KEY constraint failed`
///    （真机实测过）。`hidden = 1, trimmed = 1` 只是让它不进上下文/索引视图。
/// 2. **只从"可见"转成"裁剪"**：`WHERE ... AND hidden = 0`。少了它就会把
///    **上下文压缩**的行（`hidden = 1, trimmed = 0`）改成 `trimmed = 1` ——
///    读路径会把"被压缩的消息"当成"被裁剪的历史"重新放回来，压缩当场失效
///    （那个著名死循环：压缩 840 条、token 一点没降）。
/// 3. **不读正文**：SQL 只写标记，不回任何 `content`/`reasoning`/附件字段；
///    返回体只有计数。调用方拿到的内存与"这一批有多大"无关。
///
/// ## 参数
///
/// - `session_id`：必填 —— 批量写的作用域，防止调用方拿错 id 集合裁到别的会话；
/// - `ids`：必填、非空、去重、**最多 500 个**（与候选页同量级；分块绑定避开老 SQLite
///   的 999 参数上限）。空数组直接 `invalid`：裁剪是破坏性维护，必须显式给出目标。
///
/// 返回：`{ hidden, written, requested, unchanged, session_id }`。
/// `hidden` = 本次**新**裁剪的行数（已经是 `hidden = 1` 的不重复计数），
/// `unchanged` = 没有变化的 id 数（不存在或已经隐藏）—— 两者相加等于 `requested`。
pub fn messages_trim(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let raw = p
        .get("ids")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("ids（字符串数组）"))?;
    if raw.is_empty() {
        return Err(DbError::invalid("ids", "不能为空数组（裁剪必须显式给出目标）"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut ids: Vec<String> = Vec::with_capacity(raw.len());
    for value in raw {
        let id = value
            .as_str()
            .ok_or_else(|| DbError::invalid("ids", "元素必须是字符串"))?;
        if seen.insert(id.to_string()) {
            ids.push(id.to_string());
        }
    }
    if ids.len() > TRIM_MAX_IDS {
        return Err(DbError::invalid(
            "ids",
            format!("单次最多 {TRIM_MAX_IDS} 个（收到 {} 个）", ids.len()),
        ));
    }

    let target = engine.content_target();
    target.write_tx(|tx| {
        let mut hidden = 0usize;
        let mut unmarked = 0usize;
        for chunk in ids.chunks(TRIM_UPDATE_CHUNK) {
            let placeholders = (2..=chunk.len() + 1)
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            /*
             * **耐久闸门**：只裁 `message_log_durable` 里已标记的行。
             *
             * 调用方（渲染侧）已经只从 `trim_candidates` 拿候选，这里再拦一次是
             * 刻意的纵深防御：命令是公开的，任何调用方都不该能删掉"日志里还没有"的消息
             * （那会让权威副本与索引同时失去它 —— 不可恢复）。
             */
            let durable_exists =
                " AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id)";
            let refuse_sql = format!(
                "SELECT COUNT(*) FROM messages \
                  WHERE session_id = ?1 AND hidden = 0 AND id IN ({placeholders}) \
                    AND NOT EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id)"
            );
            unmarked += tx
                .query_row(
                    &refuse_sql,
                    params_from_iter(std::iter::once(session_id.as_str()).chain(chunk.iter().map(String::as_str))),
                    |r| r.get::<_, i64>(0),
                )
                .map_err(DbError::from)? as usize;
            let sql = format!(
                "UPDATE messages SET hidden = 1, trimmed = 1 \
                 WHERE session_id = ?1 AND hidden = 0 AND id IN ({placeholders}){durable_exists}"
            );
            let vals = std::iter::once(session_id.as_str())
                .chain(chunk.iter().map(String::as_str));
            hidden += tx
                .execute(&sql, params_from_iter(vals))
                .map_err(DbError::from)?;
        }
        Ok(json!({
            "hidden": hidden,
            "written": hidden,
            "requested": ids.len(),
            "unchanged": ids.len() - hidden,
            "unmarked": unmarked,
            "session_id": session_id,
        }))
    })
}

/// 把**一个会话**里"该裁的可见行"一次性标成 `hidden = 1, trimmed = 1`
/// （`messages.trim_session`，500k soak 的单语句批量裁剪）。
///
/// ## 为什么需要它（而不是循环调用 `messages.trim`）
///
/// `trim_candidates` + `trim` 的组合是"每批 500 行一次 IPC"：10 万行 = 200 批，
/// 真机每批约 2.5 s（渲染侧循环 + 两次 IPC + 镜像同步），单会话一轮就要 ~5 分钟。
/// 500k 的单会话 soak 里这条维护链根本无法在启动窗口内跑完。
///
/// 裁剪的**判定条件**完全在 SQL 里（与 `trim_candidates` 逐字同一形态），所以
/// 候选页只是把同一个 WHERE 搬到客户端再搬回来 —— 中间那 200 次往返没有信息量。
/// 本命令把同一条 WHERE 直接放进**一条 UPDATE**：一个 `write_tx`、一次语句、
/// 行数由引擎回报。**没有批次、没有单次 id 上限、没有"超大会话跳过"** ——
/// 会话多大都只付一条语句的代价。
///
/// ## 裁剪条件（与 `trim_candidates` 必须逐字一致）
///
/// - `session_id = ?1`：作用域（绝不跨会话）；
/// - `hidden = 0`：只从"可见"转成"裁剪"（已压缩的行 `hidden=1, trimmed=0` 绝不能被升级）；
/// - `COALESCE(trimmed, 0) <> 1`：矛盾态（历史数据 `hidden=0, trimmed=1`）不重复选中；
/// - `(timestamp, id) < cutoff`：保留窗口 = 第 `keep` 新的**可见**行（`keep = 0` ⇒ 无窗口）；
/// - `EXISTS(message_log_durable)`：**耐久闸门** —— 没标记（耐久未知）的行绝不裁；
/// - `NOT IN (attachments.message_id)`：带附件的消息不裁（附件行不在 JSONL 里，
///   裁掉会断归属）。用 `NOT IN` 而不是相关 `NOT EXISTS` 的理由见 SQL 上方注释
///   （同一语义，10 万行 + 5000 附件：17.5 s → 95 ms）。
///
/// ## 返回
///
/// 只有 `{ session_id, hidden, written }`（`written` 与 `hidden` 同值，保留给
/// 写命令的通用口径）。**不返回 id**：调用方要的是计数，ids 数组正是 500k 场景里
/// 不该跨 IPC 的那份数据（500k 个字符串 ≈ 20 MB）。
///
/// 幂等：第二次调用时所有该裁的行已经 `hidden = 1` ⇒ `hidden = 0`。
pub fn messages_trim_session(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let keep = req_i64(p, "keep")?;
    if keep < 0 {
        return Err(DbError::invalid("keep", format!("必须 ≥ 0，收到 {keep}")));
    }
    /*
     * 保留窗口的边界与 `messages_trim_candidates` **逐字相同**：
     * 第 keep 新的可见行的 `(timestamp, id)`，`LIMIT 1 OFFSET keep-1`。
     *
     * `keep = 0` 不取边界（没有保留窗口，全部可见行都是候选）。
     * 子查询返回空行时 `(timestamp, id) < (NULL, NULL)` 为 NULL ⇒ 一行都不裁 ——
     * 这正是"可见行不足 keep 条"的正确答案，不需要额外 COUNT。
     */
    let cutoff_sql = if keep > 0 {
        format!(
            " AND (timestamp, id) < (SELECT timestamp, id FROM messages \
               WHERE session_id = ?1 AND hidden = 0 \
               ORDER BY timestamp DESC, id DESC LIMIT 1 OFFSET {})",
            keep - 1
        )
    } else {
        String::new()
    };
    /*
     * 收窄成 `&'static str`：`write_tx` 的闭包只借用，SQL 在事务外拼好（一条语句，
     * 不含任何用户字符串 —— 参数全部走绑定变量）。
     *
     * ### 附件排除为什么用 `NOT IN (SELECT …)` 而不是相关 `NOT EXISTS`
     *
     * 语义完全相同（附件消息不裁），但**代价不同一个数量级**：`attachments.message_id`
     * 上**没有索引**（只有 `session_id`），相关 `NOT EXISTS` 会对每个候选行全表扫一遍
     * `attachments`。实测 10 万行候选 + 5000 条附件：**17.5 s**（`SCAN a` per row）。
     * `NOT IN (SELECT … WHERE message_id IS NOT NULL)` 让 SQLite 把子查询**物化一次**
     * （bloom filter），同一数据集 **95 ms**，且不需要给内容库加索引/迁移。
     * `IS NOT NULL` 是必需的：子查询里出现 NULL 会让 `NOT IN` 恒为 unknown（一行都不裁）。
     */
    let sql = format!(
        "UPDATE messages SET hidden = 1, trimmed = 1 \
         WHERE session_id = ?1 AND hidden = 0 AND COALESCE(trimmed, 0) <> 1{cutoff_sql} \
           AND EXISTS (SELECT 1 FROM message_log_durable d WHERE d.message_id = messages.id) \
           AND id NOT IN (SELECT a.message_id FROM attachments a WHERE a.message_id IS NOT NULL)"
    );

    let target = engine.content_target();
    target.write_tx(|tx| {
        let hidden = tx
            .execute(&sql, params![session_id.as_str()])
            .map_err(DbError::from)?;
        Ok(json!({
            "session_id": session_id,
            "hidden": hidden,
            "written": hidden,
        }))
    })
}

/// 记录"这批消息**已经成功写进权威会话日志（JSONL）**"（`messages.mark_log_durable`）。
///
/// ## 为什么耐久事实要在库里（而不是渲染进程扫日志）
///
/// 旧实现（`durableMessageIds`）为了回答"哪些消息已经耐久"，必须在渲染进程里把
/// 整份会话日志扫一遍、建一个全量 id Set —— 会话日志可到几百 MB / 十几万条，
/// 而索引裁剪只需要"这一页候选能不能删"。现在追加成功之后逐批写标记，
/// 裁剪的候选 SQL 直接 `EXISTS` 标记表 ⇒ 渲染侧不再持有任何全量 id 集合。
///
/// ## 三条纪律
///
/// 1. **只标记真实属于该会话的、索引里存在的行**（`INSERT … SELECT … WHERE session_id`）：
///    调用方给错 id 时不会凭空造出一条"耐久"记录（标记表的语义必须能对上 `messages`）；
/// 2. **幂等**：`INSERT OR IGNORE`，重复标记不改 `marked_at`（第一次成功的时间才是事实）；
/// 3. **失败不抛给调用方**：标记失败只意味着"这批消息本轮裁剪会推迟"，
///    绝不能让追加/回填因为标记写不进去而回滚（日志已经写成功了，那是更高的权威）。
///
/// 返回：`{ marked, requested, session_id }`。`marked` = 本次**新增**的标记数。
pub fn messages_mark_log_durable(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let raw = p
        .get("ids")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("ids（字符串数组）"))?;
    if raw.is_empty() {
        return Err(DbError::invalid("ids", "不能为空数组（标记必须显式给出目标）"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut ids: Vec<String> = Vec::with_capacity(raw.len());
    for value in raw {
        let id = value
            .as_str()
            .ok_or_else(|| DbError::invalid("ids", "元素必须是字符串"))?;
        if seen.insert(id.to_string()) {
            ids.push(id.to_string());
        }
    }
    if ids.len() > TRIM_MAX_IDS {
        return Err(DbError::invalid(
            "ids",
            format!("单次最多 {TRIM_MAX_IDS} 个（收到 {} 个）", ids.len()),
        ));
    }

    let now = now_ms();
    let marked = engine.content_target().write_tx(|tx| {
        let mut marked = 0usize;
        for chunk in ids.chunks(TRIM_UPDATE_CHUNK) {
            let placeholders = (2..=chunk.len() + 1)
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "INSERT OR IGNORE INTO message_log_durable (message_id, session_id, marked_at) \
                 SELECT id, ?1, ?{} FROM messages \
                  WHERE session_id = ?1 AND id IN ({placeholders})",
                chunk.len() + 2
            );
            let mut vals: Vec<SqlValue> = Vec::with_capacity(chunk.len() + 2);
            vals.push(SqlValue::Text(session_id.clone()));
            vals.extend(chunk.iter().map(|id| SqlValue::Text(id.clone())));
            vals.push(SqlValue::Integer(now));
            marked += tx
                .execute(&sql, params_from_iter(vals.iter()))
                .map_err(DbError::from)?;
        }
        Ok(marked)
    })?;
    Ok(json!({
        "marked": marked,
        "requested": ids.len(),
        "session_id": session_id,
    }))
}

/// FNV-1a 64 位（id 集合摘要的基元）。
///
/// 与渲染侧 `message.ts::logIdSetDigest` **逐字节一致**：同样的 UTF-8 字节序列、
/// offset basis 与 prime。两边不一致的后果是"永远 mismatch" —— 不会错标，
/// 只会退化成逐批标记（慢但正确），所以这条一致性是**性能契约**，不是正确性前提。
fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        h ^= u64::from(*byte);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// 一个会话在 `messages` 里的 id 集合摘要：`(count, xor, sum)`。
///
/// 两种摘要都满足**交换律**（XOR / wrapping add）⇒ 与 SQL 返回顺序无关，
/// 不需要 `ORDER BY`（索引 `idx_messages_session` 直接给集合）。
///
/// ## 碰撞风险（如实记录，不是密码学证明）
///
/// 128 位联合空间对**随机** id 集合的碰撞概率可忽略；它能挡住"集合不同"
/// （丢行/多行/写错会话）这类真实缺陷，但**挡不住**蓄意构造的碰撞。
/// 威胁模型是本地单用户 SQLite 文件，碰撞不是可信威胁；命令名与文档都
/// 不声称这是加密证明。
fn id_set_digest(conn: &rusqlite::Connection, session_id: &str) -> DbResult<(i64, u64, u64)> {
    let mut stmt = conn
        .prepare_cached("SELECT id FROM messages WHERE session_id = ?1")
        .map_err(DbError::from)?;
    let mut rows = stmt.query(params![session_id]).map_err(DbError::from)?;
    let mut count: i64 = 0;
    let mut xor: u64 = 0;
    let mut sum: u64 = 0;
    while let Some(row) = rows.next().map_err(DbError::from)? {
        let id: String = row.get(0).map_err(DbError::from)?;
        let h = fnv1a64(id.as_bytes());
        count += 1;
        xor ^= h;
        sum = sum.wrapping_add(h);
    }
    Ok((count, xor, sum))
}

/// 解析十六进制 u64（渲染侧 `toString(16)` 的产物；接受可选的 `0x` 前缀与大小写）。
///
/// 严格：非字符串/非十六进制/超过 16 位一律报参数错误 —— 摘要参数**不能**靠
/// "解析失败就当成 0" 兜底，那会让一次格式错误变成"和空集合匹配"的灾难。
fn req_u64_hex(p: &Value, key: &str) -> DbResult<u64> {
    let raw = req_text(p, key)?;
    let trimmed = raw.trim();
    let digits = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    if digits.is_empty() || digits.len() > 16 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(DbError::invalid(
            key,
            format!("期望 16 进制 u64 字符串（最多 16 位），收到 {raw}"),
        ));
    }
    u64::from_str_radix(digits, 16)
        .map_err(|_| DbError::invalid(key, format!("不是合法的 u64 十六进制：{raw}")))
}

/// 读取一个会话的 id 集合摘要（`messages.log_id_set_digest`）。
///
/// 只回 `{session_id, count, xor, sum}`，不回任何正文 —— 渲染侧用它为
/// **整会话批量标记**算出与引擎一致的指纹（见 `messages.mark_log_durable_verified`）。
/// 纯读命令：不加写锁、不改任何行。
pub fn messages_log_id_set_digest(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let (count, xor, sum) = engine
        .content_target()
        .with_conn(|conn| id_set_digest(conn, &session_id))?;
    Ok(json!({
        "session_id": session_id,
        "count": count,
        "xor": format!("{xor:016x}"),
        "sum": format!("{sum:016x}"),
    }))
}

/// **整会话**耐久标记的引擎侧核验写入（`messages.mark_log_durable_verified`）。
///
/// ## 为什么需要它（500k soak 的现场）
///
/// `messages.mark_log_durable` 单次最多 500 个 id ⇒ 38 万条要 766 次 IPC，
/// 累计 360 s。而"这批 id = 该会话的**全部** id"这件事可以用集合摘要证明：
/// 调用方给出 `(count, xor, sum)`，引擎在同一写事务里重算并比对，
/// **完全一致**才用**一条** `INSERT … SELECT` 落全部标记。
///
/// ## 三条纪律（与逐批标记一致，不放宽任何闸门）
///
/// 1. **不匹配绝不标记**：返回 `{verified:false, marked:0}`，库里一行都不改
///    （调用方退回逐批标记，慢但同样正确）；
/// 2. 标记仍然只落在 `messages` 里**真实属于该会话的行**上
///    （`SELECT id, session_id FROM messages WHERE session_id = ?`）；
/// 3. 幂等：`INSERT OR IGNORE`，`marked` 只计**新增**，重复调用不改 `marked_at`。
///
/// 摘要与 INSERT 在**同一个写事务**里完成 —— 否则"算完摘要、别人删了几行、
/// 再标记"会标到与摘要不符的集合上（TOCTOU）。
pub fn messages_mark_log_durable_verified(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let expected_count = req_i64(p, "count")?;
    if expected_count < 0 {
        return Err(DbError::invalid(
            "count",
            format!("不能为负（收到 {expected_count}）"),
        ));
    }
    let expected_xor = req_u64_hex(p, "xor")?;
    let expected_sum = req_u64_hex(p, "sum")?;
    let now = now_ms();
    let (verified, marked, count, xor, sum) = engine.content_target().write_tx(|tx| {
        let (count, xor, sum) = id_set_digest(tx, &session_id)?;
        if count != expected_count || xor != expected_xor || sum != expected_sum {
            return Ok((false, 0usize, count, xor, sum));
        }
        /*
         * 一条 SQL 落全部标记（不再按 500 分块）。`?2` 是时间戳，
         * `?1` 同时用于 SELECT 的过滤与插入的 session_id —— 标记表里的
         * session_id 与 messages 行逐字相同，不会出现"跨会话标记"。
         */
        let marked = tx
            .execute(
                "INSERT OR IGNORE INTO message_log_durable (message_id, session_id, marked_at) \
                 SELECT id, session_id, ?2 FROM messages WHERE session_id = ?1",
                params![session_id, now],
            )
            .map_err(DbError::from)?;
        Ok((true, marked, count, xor, sum))
    })?;
    Ok(json!({
        "verified": verified,
        "marked": marked,
        "count": count,
        "xor": format!("{xor:016x}"),
        "sum": format!("{sum:016x}"),
        "session_id": session_id,
    }))
}

pub fn messages_delete(engine: &Engine, p: &Value) -> DbResult<Value> {
    let ids = p
        .get("ids")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("ids（字符串数组）"))?;
    let parsed: Vec<String> = ids
        .iter()
        .map(|id| {
            id.as_str()
                .map(|s| s.to_string())
                .ok_or_else(|| DbError::invalid("ids", "元素必须是字符串"))
        })
        .collect::<DbResult<Vec<_>>>()?;
    if parsed.is_empty() {
        return Err(DbError::invalid("ids", "不能为空数组（删除是危险操作，必须显式给出目标）"));
    }
    // `soft: true` = **隐藏**（`hidden = 1`），不删行。
    //
    // ## 为什么必须支持（真机缺陷修正）
    //
    // 渲染侧上下文压缩走的就是 `messages.delete { ids, soft: true }`
    // （`message.ts` 的 `deleteMessagesByIds`），而这里**原来完全忽略 `soft`** ——
    // 于是"隐藏"被实现成了**硬删除**。两者看着结果一样（都读不到），实际差别很大：
    //
    // - `hidden` 是会带外键级联的**行状态**：`messages.count` 的 hidden 计数、
    //   `list` 的 `include_hidden` 都依赖它；硬删除把这些信息直接抹掉；
    // - 硬删除会让"索引可由日志重建"这条不变量更难验证（重建时无法区分
    //   "本来就没有"与"曾经有、被压缩隐藏了"）；
    // - 测试双（`fake-storage-port`）按 `soft` 语义实现，而真实端口不实现 ——
    //   **测试绿、真机行为不同**，这正是最危险的一类偏差（假端口注释里写着
    //   "Rust 侧支持 soft: true"，而实际上一直不支持）。
    //
    // 现在两态齐备：`soft` 为真 → `UPDATE ... SET hidden = 1`；
    // 缺省/为假 → 原来的硬删除（`DELETE FROM messages`，tool_calls / 反馈按外键级联）。
    let soft = p.get("soft").and_then(|x| x.as_bool()).unwrap_or(false);
    // `trim: true` = 索引裁剪的隐藏（`hidden = 1` **且** `trimmed = 1`）。
    // 它蕴含软删除语义（行不删），所以调用方不必同时传 `soft`。
    let trim = p.get("trim").and_then(|x| x.as_bool()).unwrap_or(false);
    let soft = soft || trim;
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);
    /*
     * 拆分形态：正文在内容库、会话计数在主库。
     *
     * 计数必须在**删除提交之后**才减（`per_session` 是删之前采集的），而且失败
     * 不能让"已经删掉的正文"看起来像没删 —— 所以这里把计数维护的结果放进结果字段
     * （`counter_synced`，只在失败时出现），而不是把整条命令变成错误。
     */
    let split = engine.content_engine().is_some();
    let mut split_per_session: Option<std::collections::HashMap<String, i64>> = None;
    let target = engine.content_target();
    let mut out = target.write_tx(|tx| {
        // 会话计数是否被 `MAX(0, …)` 夹断过（见 `touch_session_on_message_write` 的说明）
        let mut count_clamped = false;
        /*
         * 硬删除的两件事（第 44 轮）：
         *
         * ① **批量删除闸门**。`BULK_DELETE_LIMIT` 的闸门原来只装在 `crud.delete` 与
         *    `sessions.delete` 上，而**真正做大范围删除的路径恰好不受保护**：
         *    启动维护的索引裁剪、`deleteMessagesBefore`（按时间清理）走的都是这里。
         *    判据与 `crud.delete` 共用同一份实现（`measure_delete_impact` +
         *    `guard_cascade_scope`）：先删、量净影响（含级联、已剔除审计行）、超限回滚。
         *    调用方**明确枚举了 id**时应当传 `confirm_bulk: true` —— 闸门要拦的是
         *    "规模不体现在参数里"的那类删除，不是"声明清楚的大删除"。
         *    隐藏（`soft`）不是破坏性操作，**不受**该闸门约束。
         *
         * ② **目标不存在时的假成功**。原来无论删掉 0 行还是 N 行都回 `ok`，
         *    于是"删一条不存在的消息"与"删成功"在调用方看来完全一样
         *    （`written: 0` 只体现在数字里，而渲染侧的 `.catch` 根本不会触发）。
         *    单目标删除（`ids` 只有一个元素）时，删不到就是**没删掉**，必须报 `not_found`；
         *    批量删除则如实回报 `written` / `missing` —— 批量里"有些已经没了"是正常形态，
         *    报错会让幂等重试变成永远失败。
         */
        let (n, impact, per_session) = if soft {
            /*
             * 软删除有两种语义，必须分得开（第 44 轮）。
             *
             * - `soft: true`（缺省语义）→ `hidden = 1`：**从上下文里移除**（压缩）。
             *   读路径必须把这条消息排除，否则就是"压缩了 840 条、token 一点没降"。
             * - `trim: true` → `hidden = 1, trimmed = 1`：**索引裁剪**。
             *   裁剪的目的是限制索引体积，而"被裁掉的历史仍能从权威日志读到"是它的前提 ——
             *   所以读路径把这一条**保留**在历史里，只是不再从索引里出。
             *
             * 两者原来在库里完全一样（都是 `hidden = 1`），渲染侧只能靠进程内记账区分，
             * 重启后必然分不清。`trimmed` 这一列把区别变成**库里的持久事实**。
             */
            let sql = if trim {
                "UPDATE messages SET hidden = 1, trimmed = 1 WHERE id = ?1"
            } else {
                "UPDATE messages SET hidden = 1 WHERE id = ?1"
            };
            let mut stmt = tx
                .prepare_cached(sql)
                .map_err(DbError::from)?;
            let mut n = 0usize;
            for id in &parsed {
                n += stmt.execute(params![id]).map_err(DbError::from)?;
            }
            // 隐藏不删行 → 计数不变
            (n, n as i64, std::collections::HashMap::new())
        } else {
            /*
             * 硬删除：**先记下每个 id 属于哪个会话，再删**。
             *
             * 顺序不能反：`session_id` 就在被删的那一行上，删完就查不到了 ——
             * 而"会话消息数"要按会话逐个减（第 44 轮消掉的正是这类"计数漂移"）。
             */
            let mut per_session: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
            let (n, impact) = crate::crud::measure_delete_impact(tx, || {
                let mut lookup = tx
                    .prepare_cached("SELECT session_id FROM messages WHERE id = ?1")
                    .map_err(DbError::from)?;
                let mut stmt = tx
                    .prepare_cached("DELETE FROM messages WHERE id = ?1")
                    .map_err(DbError::from)?;
                let mut n = 0usize;
                for id in &parsed {
                    if let Some((sid,)) = lookup
                        .query_row(params![id], |r| Ok((r.get::<_, String>(0)?,)))
                        .optional()
                        .map_err(DbError::from)?
                    {
                        *per_session.entry(sid).or_insert(0) += 1;
                    }
                    n += stmt.execute(params![id]).map_err(DbError::from)?;
                }
                Ok(n)
            })?;
            (n, impact, per_session)
        };
        if n == 0 {
            if parsed.len() == 1 {
                return Err(DbError::not_found(format!(
                    "messages 里没有 id={}（{}）",
                    parsed[0],
                    if soft { "无法隐藏不存在的消息" } else { "无法删除不存在的消息" }
                )));
            }
            // 批量：不报错，但让"一条都没命中"这件事在返回值里可见
            return Ok(json!({
                "written": 0,
                "requested": parsed.len(),
                "missing": parsed.len(),
                "soft": soft,
                "affected_rows": impact,
                // 这一支里 n == 0 → 一条都没删 → 计数不可能被夹断，字段仍然给出（形状恒定）
                "count_clamped": false,
                "note": "所有 id 都不存在（没有任何行被改动）",
            }));
        }
        if !soft {
            crate::crud::guard_cascade_scope(
                &format!("硬删除 {} 条消息", n),
                impact,
                confirmed,
            )?;
            if split {
                // 拆分形态：不在内容库事务里碰主库（跨库事务不存在），提交后补
                split_per_session = Some(per_session);
            } else {
                // 会话计数按会话逐个减（`per_session` 是在删除**之前**采集的）。
                // `message_at` 传 `None`：删除不让"最后消息时间"回退（见该函数的说明）。
                for (sid, delta) in &per_session {
                    if touch_session_on_message_write(tx, sid, -*delta, None)? {
                        count_clamped = true;
                    }
                }
            }
        }
        Ok(json!({
            "written": n,
            "requested": parsed.len(),
            "missing": parsed.len() - n.min(parsed.len()),
            "soft": soft,
            "trim": trim,
            "affected_rows": impact,
            /*
             * `count_clamped`（第 45 轮 Z-10）：会话消息计数被 `MAX(0, …)` 夹断过。
             *
             * 夹断**只可能**发生在"计数已经漂移过"的会话上（删除数 > 计数现值），
             * 所以它不是噪音，而是"这个会话的 `message_count` 不可信"的**唯一在线信号**。
             * 静默夹断的实测形态：计数 1、库里 5 条 → 硬删 3 条 → 计数 0、库里还剩 2 条
             * ——"0 条消息的会话里躺着 2 条"，没有任何地方能看到。
             */
            "count_clamped": count_clamped,
        }))
    })?;

    /*
     * 拆分形态的第二段：在主库按会话减计数（正文删除已提交）。
     *
     * `count_clamped` 是"计数已经漂移过"的唯一在线信号，必须如实回填；
     * 计数维护失败时补一个 `counter_synced: false`（正常路径不出现该字段）。
     */
    if let Some(per_session) = split_per_session {
        let mut clamped = false;
        /*
         * 一次主库事务里：删**影子行**（同时按主库外键级联清掉 message_feedback /
         * todo_lists / 主库 tool_calls —— 与单文件形态的删除语义一致），再按会话减计数。
         * 只删内容库已经删成功的那些 id（`parsed` 就是本次请求的 id 集合）。
         */
        let main_result = engine.write_tx(|tx| {
            delete_shadow_messages_in(tx, &parsed)?;
            for (sid, delta) in &per_session {
                if touch_session_on_message_write(tx, sid, -*delta, None)? {
                    clamped = true;
                }
            }
            Ok(())
        });
        if let Value::Object(ref mut map) = out {
            map.insert("count_clamped".to_string(), Value::Bool(clamped));
            if let Err(e) = main_result {
                eprintln!(
                    "[codem-db] 内容拆分：删除消息后的主库影子行/计数维护失败（正文已删除，待维护对账）：{}",
                    e.message
                );
                map.insert("counter_synced".to_string(), Value::Bool(false));
                map.insert("shadow_synced".to_string(), Value::Bool(false));
            }
        }
    }
    Ok(out)
}

pub fn messages_count(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    engine.content_target().with_conn(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        let visible: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE session_id = ?1 AND hidden = 0",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        Ok(json!({ "count": total, "total": total, "visible": visible, "hidden": total - visible }))
    })
}

// ========== 会话 / 项目（切换顺序里紧邻的一层） ==========

pub fn sessions_upsert(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    // `message_count` / `pinned` 语义上不可空（Z-3：`crud.list` 与 `messages.get` 对 NULL 的
    // 处理不一致，两条读路径给出两种答案）；写侧先把 NULL 挡住
    reject_null_semantic_columns(p)?;
    // `project_id` 缺省 = `""`（全局项目行由 schema 阶段种下，满足外键）
    let project_id = opt_text(p, "project_id")?.unwrap_or_default();
    let title = opt_text(p, "title")?.unwrap_or_else(|| format!("会话 {id}"));
    let created_at = opt_i64(p, "created_at")?.unwrap_or_else(now_ms);
    let last_message_at = opt_i64(p, "last_message_at")?.unwrap_or(created_at);
    let message_count = opt_i64(p, "message_count")?.unwrap_or(0);
    let pinned = opt_i64(p, "pinned")?.unwrap_or(0);
    engine.write_tx(|tx| {
        let n = tx
            .execute(
                "INSERT INTO sessions (id, project_id, title, created_at, last_message_at, message_count, pinned) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
                 ON CONFLICT(id) DO UPDATE SET title = excluded.title, last_message_at = excluded.last_message_at, \
                   message_count = excluded.message_count, pinned = excluded.pinned",
                params![id, project_id, title, created_at, last_message_at, message_count, pinned],
            )
            .map_err(DbError::from)?;
        Ok(json!({ "written": n, "id": id }))
    })
}

/// **索引自愈的核心命令**（P5 第 2 段）：把「权威会话日志」的内容整批写回查询索引。
///
/// ## 为什么必须是**一条**命令、一个事务
///
/// 渲染侧的 `rebuildSessionLogs()` 原来是对旧库执行
/// `BEGIN; INSERT sessions…; INSERT messages…; DELETE tool_calls…; INSERT tool_calls…; COMMIT`
/// 一整套裸 SQL。搬到端口后如果拆成多条 IPC，中途失败就会留下
/// "会话行在、消息只写了一半、工具调用还是旧的"这种半截索引 —— 比不重建更糟。
///
/// ## 参数形状
///
/// ```json
/// { "sessions": [ { "id": "...", "messages": [ { ...message..., "tool_calls": [...] } ] } ] }
/// ```
///
/// - `hidden` 会**显式还原**（日志里记着压缩状态，重建后必须一致，否则被压缩的消息会复活）；
/// - 每条消息的 `tool_calls` 是**整体替换**（先删后插），与渲染侧语义一致；
/// - 幂等：同 id 覆盖写，重复调用不会产生重复行。
pub fn messages_rebuild_index(engine: &Engine, p: &Value) -> DbResult<Value> {
    let sessions = p
        .get("sessions")
        .and_then(|x| x.as_array())
        .ok_or_else(|| DbError::missing("sessions（数组）"))?;

    // 先在事务外把参数解析校验完：参数错误不该留下半个事务
    struct Parsed {
        id: String,
        /// 归属项目。日志里通常没记 → 落到全局项目 `""`（schema 阶段已种下该行，满足外键）。
        ///
        /// ⚠️ 第 44 轮：这里原来是**硬编码 `''`**，于是"索引重建复活的会话"会全部掉进
        /// "全局对话"项目下（真机复现：删掉的会话自愈后回到全局项目、标题看起来像一句用户话）。
        /// 现在支持从参数里带 `project_id`；**已存在的会话行不会被改**（`ON CONFLICT` 不碰这一列），
        /// 所以这个参数只影响"新建的行" —— 正是需要它影响的那部分。
        project_id: String,
        title: String,
        first_ts: i64,
        last_ts: i64,
        messages: Vec<(MessageFields, Option<Vec<ToolCallRow>>)>,
    }
    let mut parsed: Vec<Parsed> = Vec::with_capacity(sessions.len());
    for s in sessions {
        let sid = req_text(s, "id")?;
        let items = s
            .get("messages")
            .and_then(|x| x.as_array())
            .ok_or_else(|| DbError::missing("sessions[].messages（数组）"))?;
        let mut msgs = Vec::with_capacity(items.len());
        for m in items {
            let f = message_fields(m)?;
            let calls = parse_tool_calls(m)?;
            msgs.push((f, calls));
        }
        // 项目归属：优先用参数里的 `project_id`；缺省仍是全局项目（保持既有语义）
        let project_id = opt_text(s, "project_id")?.unwrap_or_default();
        let first_user = items.iter().find(|m| {
            m.get("role").and_then(|r| r.as_str()) == Some("user")
        });
        let title_src = first_user
            .and_then(|m| m.get("content").and_then(|c| c.as_str()))
            .unwrap_or("");
        let title = title_src
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(60)
            .collect::<String>();
        let title = if title.trim().is_empty() { format!("会话 {sid}") } else { title };
        let first_ts = msgs.first().map(|(f, _)| f.timestamp).unwrap_or_else(now_ms);
        /*
         * `last_ts` 取这一批消息里**最大**的 `timestamp`（不是数组里最后一个）：
         * 日志重放是"从权威副本恢复索引"，而这条列的定义是
         * "`MAX(messages.timestamp)`，只增不减"（唯一规则写在
         * `touch_session_on_message_write` 与 `schema::backfill_last_message_at` 上）。
         * 数组顺序不保证等于时间顺序（分叉 / 回退重放会把旧消息接到后面），
         * 取"最后一个"会在那种日志上把时间列**往回**写。
         */
        let last_ts = msgs.iter().map(|(f, _)| f.timestamp).max().unwrap_or(first_ts);
        parsed.push(Parsed {
            id: sid,
            project_id,
            title,
            first_ts,
            last_ts,
            messages: msgs,
        });
    }

    /*
     * ===== 拆分形态（内容库写正文、主库写会话行）=====
     *
     * 与单文件分支的语义逐条对齐，但把"一个事务"拆成三段，每段只持一把锁：
     * ① 内容库快照（已有 hidden/trimmed —— 重建只改内容，不改变隐藏状态）；
     * ② 内容库写消息 + tool_calls（同时算最终计数）；
     * ③ 主库写 sessions（标题/项目/时间/最终计数）。
     *
     * 顺序刻意是"先内容、后主库"：内容库失败时主库一行都没动（不会留下
     * "有会话行、没有消息"的幽灵会话）；反过来则会留下幽灵。
     */
    if let Some(content) = engine.content_engine() {
        // ① 快照（内容库）
        let hidden_trim_keep: std::collections::HashMap<String, (i64, i64)> =
            content.with_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT id, COALESCE(hidden, 0), COALESCE(trimmed, 0) FROM messages")
                    .map_err(DbError::from)?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                        ))
                    })
                    .map_err(DbError::from)?;
                let mut m = std::collections::HashMap::new();
                for r in rows {
                    let (id, h, t) = r.map_err(DbError::from)?;
                    m.insert(id, (h, t));
                }
                Ok(m)
            })?;

        // ② 内容库写：消息 upsert + tool_calls 整体替换 + 最终计数
        let (msgs_written, tools_written, final_counts, index_total) = content.write_tx(|tx| {
            let mut msg_stmt = tx
                .prepare_cached(
                    "INSERT INTO messages \
                       (id, session_id, role, content, reasoning, timestamp, model, status, hidden, trimmed) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
                     ON CONFLICT(id) DO UPDATE SET content = excluded.content, reasoning = excluded.reasoning, \
                       model = excluded.model, status = excluded.status, timestamp = excluded.timestamp, \
                       hidden = CASE WHEN ?11 THEN hidden ELSE excluded.hidden END, \
                       trimmed = CASE WHEN ?11 THEN trimmed \
                                      WHEN excluded.hidden = 0 THEN 0 ELSE trimmed END",
                )
                .map_err(DbError::from)?;
            let mut del_tc = tx
                .prepare_cached("DELETE FROM tool_calls WHERE message_id = ?1")
                .map_err(DbError::from)?;
            let mut ins_tc = tx
                .prepare_cached(
                    "INSERT INTO tool_calls (id, message_id, tool, args, result, status, metadata) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(DbError::from)?;
            let mut meta_stmt = tx
                .prepare_cached(
                    "UPDATE messages SET parent_message_id = COALESCE(?2, parent_message_id), \
                       metadata = COALESCE(?3, metadata) WHERE id = ?1",
                )
                .map_err(DbError::from)?;
            let mut msgs_written = 0i64;
            let mut tools_written = 0i64;
            for s in &parsed {
                for (f, calls) in &s.messages {
                    let keep = hidden_trim_keep.get(&f.id).copied();
                    msg_stmt
                        .execute(params![
                            f.id,
                            f.session_id,
                            f.role,
                            f.content,
                            f.reasoning,
                            f.timestamp,
                            f.model,
                            f.status,
                            f.hidden,
                            keep.map(|(_, t)| t).unwrap_or(0),
                            keep.is_some()
                        ])
                        .map_err(DbError::from)?;
                    msgs_written += 1;
                    meta_stmt
                        .execute(params![f.id, f.parent_message_id, f.metadata])
                        .map_err(DbError::from)?;
                    if let Some(list) = calls {
                        del_tc.execute(params![f.id]).map_err(DbError::from)?;
                        for tc in list {
                            ins_tc
                                .execute(params![
                                    tc.id,
                                    f.id,
                                    tc.tool,
                                    tc.args,
                                    tc.result,
                                    tc.status,
                                    tc.metadata
                                ])
                                .map_err(DbError::from)?;
                            tools_written += 1;
                        }
                    }
                }
            }
            let final_counts = {
                let mut stmt = tx
                    .prepare("SELECT session_id, COUNT(*) FROM messages GROUP BY session_id")
                    .map_err(DbError::from)?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                    .map_err(DbError::from)?;
                let mut m = std::collections::HashMap::new();
                for r in rows {
                    let (sid, n) = r.map_err(DbError::from)?;
                    m.insert(sid, n);
                }
                m
            };
            let index_total: i64 = tx
                .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
                .map_err(DbError::from)?;
            Ok((msgs_written, tools_written, final_counts, index_total))
        })?;

        // ③ 主库写：sessions 行（最终计数来自内容库真值）+ 每条消息的**影子行**
        engine.write_tx(|tx| {
            let mut sess_stmt = tx
                .prepare_cached(
                    "INSERT INTO sessions (id, project_id, title, created_at, last_message_at, message_count, pinned) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0) \
                     ON CONFLICT(id) DO UPDATE SET last_message_at = MAX(last_message_at, excluded.last_message_at), \
                       message_count = excluded.message_count",
                )
                .map_err(DbError::from)?;
            for s in &parsed {
                sess_stmt
                    .execute(params![
                        s.id,
                        s.project_id,
                        s.title,
                        s.first_ts,
                        s.last_ts,
                        final_counts.get(&s.id).copied().unwrap_or(0)
                    ])
                    .map_err(DbError::from)?;
            }
            /*
             * 影子 message 行：重建出来的消息同样要能在主库被 `message_feedback` /
             * `todo_lists` 引用（见 `ensure_shadow_message_in` 的说明）。
             * 必须在 sessions 行之后插入（主库外键 session_id -> sessions）。
             */
            for s in &parsed {
                for (f, _) in &s.messages {
                    ensure_shadow_message_in(tx, &f.id, &f.session_id, &f.role, f.timestamp)?;
                }
            }
            Ok(())
        })?;

        return Ok(json!({
            "sessions": parsed.len(),
            "messages": msgs_written,
            "index_message_count": index_total,
            "tool_calls": tools_written,
        }));
    }

    engine.write_tx(|tx| {
        let mut sess_stmt = tx
            .prepare_cached(
                /*
                 * ⚠️ `message_count` **不能**写日志条数（第 45 轮，Z-9）。
                 *
                 * 原来这里写的是 `excluded.message_count`，也就是"这次请求里带了几条消息"。
                 * 审计实测：索引里 60 行、日志只给 5 条 → 重建后 `sessions.message_count = 5`，
                 * 而 `messages.count` 是 60 —— **两个真值当场分叉**，而且是无条件覆盖：
                 * 维护对账（`maintenance.ts` 的 `reconcileMessageCounts`）会按**索引真值**改回来，
                 * 下一次重建又按日志条数改回去，两个写入者来回打架，用户看到侧边栏数字跳。
                 *
                 * 现在写的是**索引真值**：`SELECT COUNT(*) FROM messages WHERE session_id = ?1`，
                 * 也就是这个会话在库里**真实存在多少行**（下面在事务内先算出 `index_counts`）。理由：
                 * ① 这一列的定义就是"这个会话有几条消息"，而 `messages` 表才是它的唯一载体；
                 * ② 维护对账用的正是同一个数 —— 于是"重建"与"对账"指向同一个不动点，
                 *    不再有两个写入者互相覆盖；
                 * ③ 日志条数少不等于"消息变少了"：日志可能是**部分**的
                 *    （`rebuildSessionLogs` 只喂它读到的那些会话/条数），
                 *    拿局部真相去覆盖全量真值必然错。
                 *
                 * 注意：**这次重放了多少条**仍然在返回值 `messages` 里如实汇报
                 * （另加 `index_message_count` 给出引擎看到的索引总行数），
                 * 调用方想知道"日志给了多少"看返回值，不要看这一列。
                 *
                 * ⚠️ `last_message_at` 与上面相反，**不能**无条件覆盖（第 195 波，O-57）：
                 * 它的唯一规则是"`MAX(messages.timestamp)`，只增不减"
                 * （见 `touch_session_on_message_write`）。日志只是**索引的一个副本**，
                 * 可能比索引旧（`rebuildSessionLogs` 只喂它读到的那些会话/条数），
                 * 无条件覆盖会把"今天真的聊过"的会话拉回日志那天的时刻 ——
                 * 那正是侧栏把它排进「更早」组的原因。所以这里取两边的较大值。
                 */
                "INSERT INTO sessions (id, project_id, title, created_at, last_message_at, message_count, pinned) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0) \
                 ON CONFLICT(id) DO UPDATE SET last_message_at = MAX(last_message_at, excluded.last_message_at), \
                   message_count = excluded.message_count",
            )
            .map_err(DbError::from)?;
        /*
         * 消息 upsert 用的**不是**全局那份 `MESSAGE_UPSERT`（第 45 轮）。
         *
         * 差别只有一处，但是关键的一处：库里**已存在**的行，`hidden` / `trimmed` 保持原值
         * （参数 `?11` 为真时）。
         *
         * 为什么：日志里**根本没有 `trimmed` 这一维**（`MessageFields` 没有它，
         * `distillMessageForLog` 也不写它），而 `hidden` 维度上日志可能比索引**旧** ——
         * 于是"日志说 hidden = 0"并不等于"这一行是可见的"。
         * 旧行为（`hidden = excluded.hidden`）实测有确切后果：一条裁剪过的行
         * （`hidden=1, trimmed=1`）经重建后变成 `hidden=0, trimmed=1` ——
         * ① 矛盾态（不变量被破坏）；② **"被裁过"这个事实被静默抹掉**；
         * ③ `messages.count` 的 visible 计数跟着变（用户看到的可见条数变了）。
         *
         * 那为什么不能只保留 `trimmed`、让 `hidden` 跟着日志走？因为那样**必然**造出
         * `hidden=0, trimmed=1` 的矛盾态（除非把 `trimmed` 清掉，而那正是要避免的）。
         * 两条不变量只能选一条守住，这里选"**重建不改变隐藏状态**"：
         * - 冲突（库里已有）：`hidden` 与 `trimmed` 都保持原值 —— 重建只负责**内容**；
         * - 新插入：按日志给的 `hidden`、`trimmed` 取默认 0（新行不可能"曾经被裁过"）。
         *
         * 这与"索引是权威、日志是历史副本"的分工一致：日志能补回索引里缺的**行**，
         * 但不该覆盖索引里更**新**的**状态**。撤销隐藏这件事只有语义化命令能做
         * （`messages.update { hidden: 0 }` / `messages.delete { soft: true }`）。
         */
        let mut msg_stmt = tx
            .prepare_cached(
                "INSERT INTO messages \
                   (id, session_id, role, content, reasoning, timestamp, model, status, hidden, trimmed) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
                 ON CONFLICT(id) DO UPDATE SET content = excluded.content, reasoning = excluded.reasoning, \
                   model = excluded.model, status = excluded.status, timestamp = excluded.timestamp, \
                   hidden = CASE WHEN ?11 THEN hidden ELSE excluded.hidden END, \
                   trimmed = CASE WHEN ?11 THEN trimmed \
                                  WHEN excluded.hidden = 0 THEN 0 ELSE trimmed END",
            )
            .map_err(DbError::from)?;
        let mut del_tc = tx
            .prepare_cached("DELETE FROM tool_calls WHERE message_id = ?1")
            .map_err(DbError::from)?;
        let mut ins_tc = tx
            .prepare_cached(
                "INSERT INTO tool_calls (id, message_id, tool, args, result, status, metadata) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(DbError::from)?;
        // 补回可能缺失的 `messages.parent_message_id` / `metadata`（日志里有就带上）
        let mut meta_stmt = tx
            .prepare_cached(
                "UPDATE messages SET parent_message_id = COALESCE(?2, parent_message_id), \
                   metadata = COALESCE(?3, metadata) WHERE id = ?1",
            )
            .map_err(DbError::from)?;

        let mut msgs_written = 0i64;
        let mut tools_written = 0i64;
        /*
         * 库里**已有的**隐藏/裁剪状态（第 45 轮）：重建**不产生、也不改变**它们。
         *
         * 为什么在事务里先查一遍而不是全用 SQL 表达式：
         * 需要在"这一行是否存在"上判断（存在 → 保留原状态；不存在 → 按日志新建），
         * 用 `HashMap` 表达最直白，也最容易被下一个人读懂。
         * 表不大（一次重建涉及的行数有限），一次全表扫描的代价可接受。
         */
        let hidden_trim_keep: std::collections::HashMap<String, (i64, i64)> = {
            let mut stmt = tx
                .prepare("SELECT id, COALESCE(hidden, 0), COALESCE(trimmed, 0) FROM messages")
                .map_err(DbError::from)?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(DbError::from)?;
            let mut m = std::collections::HashMap::new();
            for r in rows {
                let (id, h, t) = r.map_err(DbError::from)?;
                m.insert(id, (h, t));
            }
            m
        };
        /*
         * 每个会话的**索引真值**（库里真实行数，按 `session_id` 聚合，一次扫描算完）。
         *
         * ⚠️ 时机很重要：**必须在消息写完之后**算（第 45 轮实测踩到）。
         * 第一版放在写之前，于是"日志里的新消息本次才插进去"那一批没被算进 `message_count`
         * —— 计数又变成了一个错的数（比原来按日志条数写还隐蔽：它看起来"合理"）。
         * 索引真值的定义就是"写完这次重放之后，库里有多少行"，所以只能后算。
         */
        let index_counts = |tx: &rusqlite::Transaction<'_>| -> DbResult<std::collections::HashMap<String, i64>> {
            let mut stmt = tx
                .prepare("SELECT session_id, COUNT(*) FROM messages GROUP BY session_id")
                .map_err(DbError::from)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(DbError::from)?;
            let mut m = std::collections::HashMap::new();
            for r in rows {
                let (sid, n) = r.map_err(DbError::from)?;
                m.insert(sid, n);
            }
            Ok(m)
        };
        let pre_counts = index_counts(tx)?;
        for s in &parsed {
            /*
             * 会话行先按"当前索引真值"落一次（新建的会话必须存在，否则消息的外键不成立；
             * `INSERT ... ON CONFLICT DO UPDATE` 同时把标题/时间刷成日志里的值）。
             * 消息写完后会再刷一次计数 —— 那时才是最终真值（见下面的 `final_counts`）。
             */
            sess_stmt
                .execute(params![
                    s.id,
                    s.project_id,
                    s.title,
                    s.first_ts,
                    s.last_ts,
                    // 索引真值；该会话在 messages 里一行都没有时才落 0
                    pre_counts.get(&s.id).copied().unwrap_or(0)
                ])
                .map_err(DbError::from)?;
            for (f, calls) in &s.messages {
                // 库里已有这一行 → 保持它的 hidden/trimmed（重建只改内容）；
                // 新行 → 按日志的 hidden 落库，trimmed 默认 0
                let keep = hidden_trim_keep.get(&f.id).copied();
                msg_stmt
                    .execute(params![
                        f.id,
                        f.session_id,
                        f.role,
                        f.content,
                        f.reasoning,
                        f.timestamp,
                        f.model,
                        f.status,
                        f.hidden,
                        keep.map(|(_, t)| t).unwrap_or(0),
                        keep.is_some()
                    ])
                    .map_err(DbError::from)?;
                msgs_written += 1;
                meta_stmt
                    .execute(params![
                        f.id,
                        f.parent_message_id,
                        f.metadata
                    ])
                    .map_err(DbError::from)?;
                if let Some(list) = calls {
                    del_tc.execute(params![f.id]).map_err(DbError::from)?;
                    for tc in list {
                        ins_tc
                            .execute(params![tc.id, f.id, tc.tool, tc.args, tc.result, tc.status, tc.metadata])
                            .map_err(DbError::from)?;
                        tools_written += 1;
                    }
                }
            }
        }
        drop(msg_stmt);
        drop(meta_stmt);
        /*
         * **最终计数刷新**（第 45 轮 Z-9）：消息都写完之后再按索引真值写一次
         * `sessions.message_count`。
         *
         * 为什么必须再刷一次：上面的 `sess_stmt` 是在写消息**之前**执行的，
         * 那时"本次才新插入的消息"还不存在 —— 计数会少掉正好这一批。
         * 而这一列的定义是"这个会话在库里有多少行"，所以只能用**写完之后的**真值。
         *
         * 为什么这是"一个写入者"而不是"又一个写入者"：写的是
         * `SELECT COUNT(*) FROM messages WHERE session_id = ?1` —— 与
         * `maintenance.ts` 的对账（`reconcileMessageCounts`）**完全同一个数**。
         * 两个机制指向同一个不动点，因此不会你改过去我改回来。
         */
        {
            let final_counts = index_counts(tx)?;
            let mut touch = tx
                .prepare_cached("UPDATE sessions SET message_count = ?2 WHERE id = ?1")
                .map_err(DbError::from)?;
            for s in &parsed {
                touch
                    .execute(params![
                        s.id,
                        final_counts.get(&s.id).copied().unwrap_or(0)
                    ])
                    .map_err(DbError::from)?;
            }
        }
        /*
         * 返回值里如实报出**引擎当前看到的**消息总数（第 45 轮）。
         *
         * `messages` 字段是"这次重放写入的条数"（原来唯一的一个数），
         * 而它**不是** `sessions.message_count` 的来源 —— 恰恰因为两者不是一回事，
         * 原来看这一个数去写那一个列才会分叉。多给一个 `index_message_count`
         * 让调用方能一眼看出"日志 5 条 / 索引 60 行"这种局部真相，
         * 而不是从两个命令的返回值里自己去猜。
         */
        let index_total: i64 = tx
            .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
            .map_err(DbError::from)?;
        Ok(json!({
            "sessions": parsed.len(),
            "messages": msgs_written,
            "index_message_count": index_total,
            "tool_calls": tools_written,
        }))
    })
}

/// 解析消息的 `tool_calls`（与 `messages.upsert_index` 同一套校验）
fn parse_tool_calls(p: &Value) -> DbResult<Option<Vec<ToolCallRow>>> {
    match p.get("tool_calls") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for tc in arr {
                out.push(ToolCallRow {
                    id: req_text(tc, "id")?,
                    tool: req_text(tc, "tool")?,
                    args: tc.get("args").cloned().unwrap_or_else(|| json!({})).to_string(),
                    result: opt_text(tc, "result")?,
                    status: opt_text(tc, "status")?.unwrap_or_else(|| "running".to_string()),
                    metadata: match tc.get("metadata") {
                        None | Some(Value::Null) => None,
                        Some(other) => Some(other.to_string()),
                    },
                });
            }
            Ok(Some(out))
        }
        Some(other) => Err(DbError::invalid("tool_calls", format!("期望数组，收到 {other}"))),
    }
}
fn session_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "project_id": r.get::<_, String>(1)?,
        "title": r.get::<_, String>(2)?,
        "created_at": r.get::<_, i64>(3)?,
        "last_message_at": r.get::<_, i64>(4)?,
        "message_count": r.get::<_, i64>(5)?,
        "pinned": r.get::<_, i64>(6)?,
    }))
}

const SESSION_COLS: &str =
    "SELECT id, project_id, title, created_at, last_message_at, message_count, pinned FROM sessions";

pub fn sessions_list(engine: &Engine, p: &Value) -> DbResult<Value> {
    let project_id = opt_text(p, "project_id")?;
    let limit = limit_of(p)?;
    let offset = offset_of(p)?;
    engine.with_conn(|conn| {
        let mut items = Vec::new();
        if let Some(pid) = project_id {
            let sql = format!(
                "{SESSION_COLS} WHERE project_id = ?1 ORDER BY last_message_at DESC, id ASC LIMIT ?2 OFFSET ?3"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
            let rows = stmt
                .query_map(params![pid, (limit + 1) as i64, offset as i64], session_row)
                .map_err(DbError::from)?;
            for r in rows {
                items.push(r.map_err(DbError::from)?);
            }
        } else {
            let sql = format!(
                "{SESSION_COLS} ORDER BY last_message_at DESC, id ASC LIMIT ?1 OFFSET ?2"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(DbError::from)?;
            let rows = stmt
                .query_map(params![(limit + 1) as i64, offset as i64], session_row)
                .map_err(DbError::from)?;
            for r in rows {
                items.push(r.map_err(DbError::from)?);
            }
        }
        serde_json::to_value(paged(items, limit, offset)).map_err(|e| DbError::other(e.to_string()))
    })
}

pub fn projects_upsert(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    let name = opt_text(p, "name")?.unwrap_or_else(|| id.clone());
    let path = opt_text(p, "path")?.unwrap_or_default();
    let description = opt_text(p, "description")?;
    let now = now_ms();
    engine.write_tx(|tx| {
        let n = tx
            .execute(
                "INSERT INTO projects (id, name, path, description, pinned, created_at, last_accessed_at) \
                 VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5) \
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, \
                   description = excluded.description, last_accessed_at = excluded.last_accessed_at",
                params![id, name, path, description, now],
            )
            .map_err(DbError::from)?;
        Ok(json!({ "written": n, "id": id }))
    })
}

/// 删除会话（级联删除其消息/工具调用/事件 —— 外键 ON DELETE CASCADE）
///
/// 故意**不允许删全局项目**（`projects.id = ''`）：它是全局会话的外键目标，
/// 删掉会让所有全局会话失去归属。所以 `projects.delete` 对空 id 直接报错。
pub fn sessions_delete(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);
    let mut out = engine.write_tx(|tx| {
        /*
         * 级联规模闸门（第 32 轮事故）。
         *
         * 这一步删的是 **1 行**，但外键级联会带走该会话的全部消息 / 工具调用 / 事件。
         * 实测事故：删 2 个会话 → 821 条消息 + 883 个工具调用 + 2131 条事件消失，
         * 而调用参数里完全看不出这个规模。
         *
         * 第 44 轮修正：原来这里只**预检 messages 的行数**，于是
         * ① 事件与工具调用的规模看不见（三个数只算了一个）；
         * ② 更要命的是**判据只装在这一条命令上**，而渲染侧删会话走的是 `crud.delete`
         *    → 防护在生产路径上等于不存在（真机复现 300 条消息静默消失）。
         * 现在两处都用 `crud::measure_delete_impact`：真删一次、量净影响、超限回滚。
         */
        let (n, impact) = crate::crud::measure_delete_impact(tx, || {
            let n = tx
                .execute("DELETE FROM sessions WHERE id = ?1", params![id])
                .map_err(DbError::from)?;
            if n == 0 {
                return Err(DbError::not_found(format!("sessions 里没有 id={id}")));
            }
            Ok(n)
        })?;
        crate::crud::guard_cascade_scope(&format!("删除会话 {id}"), impact, confirmed)?;
        Ok(json!({ "written": n, "affected_rows": impact }))
    })?;

    /*
     * 拆分形态：主库删除成功之后，删内容库里这个会话的消息行。
     *
     * 顺序不能反：主库删除是**权威**（会话行没了，内容行再多也读不到）；
     * 反过来先删内容再删主库，主库删除失败时会留下"会话还在、消息没了"的半截状态。
     * 内容库清理失败 ⇒ 结构化部分失败（`partial: true`），见
     * `delete_content_for_sessions` 的说明。
     */
    if let Some((deleted, err)) = delete_content_for_sessions(engine, &[id.clone()]) {
        mark_content_partial(&mut out, deleted, err);
    }
    Ok(out)
}

// ========== 会话级显示视图事实（2026-12：三态 has_switch + verified token + epoch 缓存） ==========
//
// 契约见 `schema::ensure_session_display_state`：
// - **缺行 = unknown**；`has_switch=1` 只能由换段路径在写 marker 之前写；
// - `has_switch=0` 必须带扫描时最新消息的 `(ts,id)` token，读侧只信「当前最新 ≤ token」；
// - `session_display_epoch` 缓存最新 epoch 元数据（点 5：有 compact 的会话仍要 marker/cutoff）。
//
// ## 单调保护（不是优化，是数据安全）
//
// 1. `yes` 永不被 `no`/`unknown` 覆盖（并发扫完写 no 晚于换段写 yes 时，yes 必须赢）；
// 2. token 只增：新的 `(ts,id)` 更旧时不覆盖旧 token（旧 token 覆盖的是更小范围）；
// 3. epoch 只在「不更旧」时覆盖，且 switch 的 epoch 不能被更晚的 compact 盖掉。

fn display_switch_to_text(v: i64) -> &'static str {
    if v == 1 { "yes" } else if v == 0 { "no" } else { "unknown" }
}

/// `has_switch` 参数：只接受三态字符串；缺失/id null = 不改
fn display_switch_from_param(p: &Value) -> DbResult<Option<i64>> {
    let Some(raw) = p.get("has_switch") else { return Ok(None) };
    if raw.is_null() {
        return Ok(None);
    }
    let text = raw
        .as_str()
        .ok_or_else(|| DbError::invalid("has_switch", "必须是 \"unknown\" / \"no\" / \"yes\""))?;
    match text {
        "unknown" => Ok(Some(-1)),
        "no" => Ok(Some(0)),
        "yes" => Ok(Some(1)),
        other => Err(DbError::invalid(
            "has_switch",
            &format!("只接受 unknown / no / yes，收到 {other}"),
        )),
    }
}

fn json_i64(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.floor() as i64))
            .unwrap_or(0),
        _ => 0,
    }
}

fn epoch_rank(v: &Value) -> (i64, i64) {
    (json_i64(v.get("createdAt")), json_i64(v.get("seq")))
}

fn epoch_is_newer(candidate: &Value, current: &Value) -> bool {
    let (c_created, c_seq) = epoch_rank(candidate);
    let (o_created, o_seq) = epoch_rank(current);
    c_created > o_created || (c_created == o_created && c_seq >= o_seq)
}

/// `(ts,id)` token 的「候选是否不早于当前」。`None` 表示"当前无 token"。
fn token_is_newer(cand_ts: Option<i64>, cand_id: Option<&str>, cur_ts: Option<i64>, cur_id: Option<&str>) -> bool {
    let (Some(c_ts), Some(c_id)) = (cand_ts, cand_id) else { return false };
    match (cur_ts, cur_id) {
        (Some(o_ts), Some(o_id)) => c_ts > o_ts || (c_ts == o_ts && c_id >= o_id),
        _ => true,
    }
}

fn read_fact(tx: &rusqlite::Connection, session_id: &str) -> DbResult<Option<(i64, Option<i64>, Option<String>)>> {
    tx.query_row(
        "SELECT has_switch, verified_through_ts, verified_through_id \
           FROM session_display_fact WHERE session_id = ?1",
        params![session_id],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<String>>(2)?)),
    )
    .optional()
    .map_err(DbError::from)
}

fn read_epoch(tx: &rusqlite::Connection, session_id: &str) -> DbResult<Option<Value>> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT epoch_json FROM session_display_epoch WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(DbError::from)?;
    Ok(raw.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()))
}

pub fn display_state_get(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    engine.with_conn(|conn| {
        let fact = read_fact(conn, &session_id)?;
        let epoch = read_epoch(conn, &session_id)?;
        let present = fact.is_some();
        let (switch, ts, id) = match fact {
            None => (-1, None, None),
            Some((v, t, i)) => (v, t, i),
        };
        /*
         * epoch 自证：缓存里的 epoch 是 switch 时，**即便事实表缺失/陈旧也报 yes**。
         * 方向永远允许偏向「多看到」：宁可读完整时间线，也不静默藏旧段。
         */
        let switch = if epoch.as_ref().and_then(|e| e.get("kind")).and_then(|k| k.as_str()) == Some("switch") {
            1
        } else {
            switch
        };
        Ok(json!({
            "session_id": session_id,
            "present": present,
            "has_switch": display_switch_to_text(switch),
            "verified_through_ts": ts,
            "verified_through_id": id,
            "latest_epoch": epoch.unwrap_or(Value::Null),
        }))
    })
}

/// 写状态（幂等）。参数：
/// - `session_id`（必填）
/// - `has_switch`：`"no"` / `"yes"` / `"unknown"`（可选；`unknown` = 删除事实行）
/// - `verified_through_ts` / `verified_through_id`（可选；**写 no 时必需**，否则拒绝）
/// - `latest_epoch`（可选；对象写入 epoch 缓存，`null` 清空，缺省不改）
pub fn display_state_set(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let requested = display_switch_from_param(p)?;
    let ts_param = opt_i64(p, "verified_through_ts")?;
    let id_param = opt_text(p, "verified_through_id")?;
    let epoch_param = p.get("latest_epoch");
    let epoch_given = epoch_param.is_some();
    let epoch_value: Option<Value> = match epoch_param {
        None => None,
        Some(Value::Null) => Some(Value::Null),
        Some(v @ Value::Object(_)) => Some(v.clone()),
        Some(_) => return Err(DbError::invalid("latest_epoch", "必须是 JSON 对象或 null")),
    };
    let now = now_ms();
    engine.write_tx(|tx| {
        let fact = read_fact(tx, &session_id)?;
        let (old_switch, old_ts, old_id) = match &fact {
            None => (-1, None, None),
            Some((v, t, i)) => (*v, *t, i.clone()),
        };
        let old_epoch = read_epoch(tx, &session_id)?;

        // ① has_switch：显式请求优先，但 yes 不可降级
        let mut next_switch = match requested {
            Some(v) => v,
            None => old_switch,
        };
        if old_switch == 1 && next_switch != 1 {
            next_switch = 1;
        }
        if epoch_value
            .as_ref()
            .and_then(|v| v.get("kind"))
            .and_then(|k| k.as_str())
            == Some("switch")
        {
            next_switch = 1;
        }

        // ② verified token：no 必须带 token（空会话允许 null token）；yes 不关心
        let mut next_ts = old_ts;
        let mut next_id = old_id.clone();
        if let (Some(t), Some(i)) = (ts_param, id_param.as_deref()) {
            if token_is_newer(Some(t), Some(i), old_ts, old_id.as_deref()) {
                next_ts = Some(t);
                next_id = Some(i.to_string());
            }
        }
        if requested == Some(0) || next_switch == 0 {
            /*
             * 写 no 的契约：必须带扫描时刻的最新消息 token。空会话（扫描时一条消息都没有）
             * 用 NULL token 表示「没有消息可被 switch 标记」，读侧只在 total=0 时信它。
             *
             * 「非空会话缺 token」必须拒绝：没有 token 的 no 无法在后续读里证明
             * 「扫描期间没换过段」—— 那正是会静默藏掉旧段的形态（审计点 3）。
             */
            if ts_param.is_some() != id_param.is_some() {
                return Err(DbError::invalid(
                    "verified_through",
                    "verified_through_ts 与 verified_through_id 必须同时提供",
                ));
            }
            if requested == Some(0) && ts_param.is_none() {
                let has_messages: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM messages WHERE session_id = ?1)",
                        params![session_id],
                        |r| r.get::<_, i64>(0),
                    )
                    .map(|v| v != 0)
                    .map_err(DbError::from)?;
                if has_messages {
                    return Err(DbError::invalid(
                        "verified_through",
                        "非空会话写 no 必须带 verified_through_ts / verified_through_id（扫描时刻最新消息）",
                    ));
                }
            }
        }

        // ③ epoch：显式 null 清空；对象只在「不更旧」时覆盖，switch 不被 compact 盖
        let next_epoch: Option<Value> = match epoch_value {
            None => old_epoch,
            Some(Value::Null) => None,
            Some(candidate) => match old_epoch {
                None => Some(candidate),
                Some(current) => {
                    let cur_switch = current.get("kind").and_then(|k| k.as_str()) == Some("switch");
                    let cand_switch = candidate.get("kind").and_then(|k| k.as_str()) == Some("switch");
                    if !cand_switch && cur_switch {
                        Some(current)
                    } else if epoch_is_newer(&candidate, &current) {
                        Some(candidate)
                    } else {
                        Some(current)
                    }
                }
            },
        };

        if next_switch == -1 {
            // unknown = 删行（缺行 = unknown 是唯一权威表示）
            tx.execute("DELETE FROM session_display_fact WHERE session_id = ?1", params![session_id])
                .map_err(DbError::from)?;
        } else {
            tx.execute(
                "INSERT INTO session_display_fact \
                   (session_id, has_switch, verified_through_ts, verified_through_id, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(session_id) DO UPDATE SET has_switch = excluded.has_switch, \
                   verified_through_ts = excluded.verified_through_ts, \
                   verified_through_id = excluded.verified_through_id, updated_at = excluded.updated_at",
                params![session_id, next_switch, next_ts, next_id, now],
            )
            .map_err(DbError::from)?;
        }
        let has_epoch = next_epoch.is_some();
        match next_epoch {
            Some(epoch) => {
                tx.execute(
                    "INSERT INTO session_display_epoch (session_id, epoch_json, updated_at) VALUES (?1, ?2, ?3) \
                     ON CONFLICT(session_id) DO UPDATE SET epoch_json = excluded.epoch_json, updated_at = excluded.updated_at",
                    params![session_id, epoch.to_string(), now],
                )
                .map_err(DbError::from)?;
            }
            None => {
                tx.execute("DELETE FROM session_display_epoch WHERE session_id = ?1", params![session_id])
                    .map_err(DbError::from)?;
            }
        }
        Ok(json!({
            "written": 1,
            "session_id": session_id,
            "has_switch": display_switch_to_text(next_switch),
            "verified_through_ts": next_ts,
            "verified_through_id": next_id,
            "has_epoch": has_epoch,
            "epoch_given": epoch_given,
        }))
    })
}

/// 列出「switch 事实仍未解析」的会话（老库 / 后台回填用）。缺行即 unknown。
pub fn display_state_list_unknown(engine: &Engine, p: &Value) -> DbResult<Value> {
    let limit = limit_of(p)?;
    let offset = offset_of(p)?;
    engine.with_conn(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sessions s \
                   LEFT JOIN session_display_fact f ON f.session_id = s.id \
                  WHERE f.session_id IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(DbError::from)?;
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.last_message_at FROM sessions s \
                   LEFT JOIN session_display_fact f ON f.session_id = s.id \
                  WHERE f.session_id IS NULL \
                  ORDER BY s.last_message_at DESC, s.id ASC LIMIT ?1 OFFSET ?2",
            )
            .map_err(DbError::from)?;
        let rows = stmt
            .query_map(params![(limit + 1) as i64, offset as i64], |r| {
                Ok(json!({
                    "session_id": r.get::<_, String>(0)?,
                    "last_message_at": r.get::<_, Option<i64>>(1)?,
                }))
            })
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        let mut out = serde_json::to_value(paged(items, limit, offset))
            .map_err(|e| DbError::other(e.to_string()))?;
        if let Value::Object(ref mut map) = out {
            map.insert("total".to_string(), json!(total));
            map.insert("offset".to_string(), json!(offset));
        }
        Ok(out)
    })
}

/// 回到 unknown（重建索引 / 日志与索引可能分叉之后调用）：删两行。
pub fn display_state_reset(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    engine.write_tx(|tx| {
        tx.execute("DELETE FROM session_display_fact WHERE session_id = ?1", params![session_id])
            .map_err(DbError::from)?;
        tx.execute("DELETE FROM session_display_epoch WHERE session_id = ?1", params![session_id])
            .map_err(DbError::from)?;
        Ok(json!({ "reset": 1, "session_id": session_id }))
    })
}
pub fn projects_delete(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    if id.is_empty() {
        return Err(DbError::invalid(
            "id",
            "不允许删除全局项目（projects.id='' 是全局会话的外键目标）",
        ));
    }
    let confirmed = p.get("confirm_bulk").and_then(|x| x.as_bool()).unwrap_or(false);
    /*
     * 拆分形态：删项目会在主库级联删掉它的全部会话，内容库里的消息行**不会**跟着消失
     * （跨文件外键不存在）。所以删除前先把会话 id 采集下来，删除成功后按 id 清理内容库。
     * 采集在主库锁内、内容库删除在主库锁释放后（锁纪律：任何时刻只持一把锁）。
     */
    let split_session_ids: Vec<String> = if engine.content_engine().is_some() {
        engine.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT id FROM sessions WHERE project_id = ?1")
                .map_err(DbError::from)?;
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(DbError::from)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(DbError::from)?);
            }
            Ok(out)
        })?
    } else {
        Vec::new()
    };
    let mut out = engine.write_tx(|tx| {
        /*
         * 删项目会级联删掉它的**全部会话 → 全部消息/工具调用/事件**，
         * 而 `written` 只显示 1。这是本系统里单条命令能造成的最大规模删除。
         * 判据与 `crud.delete` 完全共用（见 `crud::measure_delete_impact` 的说明）：
         * 先删、再量、超限回滚 —— 事务保证被拒绝时库里一行未动。
         */
        let (n, impact) = crate::crud::measure_delete_impact(tx, || {
            let n = tx
                .execute("DELETE FROM projects WHERE id = ?1", params![id])
                .map_err(DbError::from)?;
            if n == 0 {
                return Err(DbError::not_found(format!("projects 里没有 id={id}")));
            }
            Ok(n)
        })?;
        crate::crud::guard_cascade_scope(
            &format!("删除项目 {id}（连带其全部会话与消息）"),
            impact,
            confirmed,
        )?;
        Ok(json!({ "written": n, "affected_rows": impact }))
    })?;
    if let Some((deleted, err)) = delete_content_for_sessions(engine, &split_session_ids) {
        mark_content_partial(&mut out, deleted, err);
    }
    Ok(out)
}

pub fn projects_list(engine: &Engine, p: &Value) -> DbResult<Value> {    let limit = limit_of(p)?;
    let offset = offset_of(p)?;
    engine.with_conn(|conn| {
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, name, path, description, pinned, created_at, last_accessed_at \
                 FROM projects ORDER BY last_accessed_at DESC, id ASC LIMIT ?1 OFFSET ?2",
            )
            .map_err(DbError::from)?;
        let rows = stmt
            .query_map(params![(limit + 1) as i64, offset as i64], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "path": r.get::<_, String>(2)?,
                    "description": r.get::<_, Option<String>>(3)?,
                    "pinned": r.get::<_, i64>(4)?,
                    "created_at": r.get::<_, i64>(5)?,
                    "last_accessed_at": r.get::<_, i64>(6)?,
                }))
            })
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        serde_json::to_value(paged(items, limit, offset)).map_err(|e| DbError::other(e.to_string()))
    })
}

/// 写入/更新一个上下文检查点的运行时索引（权威仍是 JSONL marker metadata）
pub fn context_epochs_upsert(engine: &Engine, p: &Value) -> DbResult<Value> {
    let id = req_text(p, "id")?;
    let session_id = req_text(p, "session_id")?;
    let cutoff_message_id = req_text(p, "cutoff_message_id")?;
    let seq = opt_i64(p, "seq")?.unwrap_or(0);
    let removed_count = opt_i64(p, "removed_count")?.unwrap_or(0);
    let kept_count = opt_i64(p, "kept_count")?.unwrap_or(0);
    let trigger_kind = opt_text(p, "trigger_kind").unwrap_or_default();
    // P0-0（D1/D3）：旧调用点不带这两列 ⇒ 与 metadata 侧同一份默认值（compact / 1）
    let kind = opt_text(p, "kind")?.unwrap_or_else(|| "compact".to_string());
    let segment_seq = opt_i64(p, "segment_seq")?.unwrap_or(1);
    /*
     * P0-0（D1/E2）：handoff 摘要是可空列，且**原样透传**，不在这里解析 JSON。
     *
     * 为什么不在 Rust 侧校验/解析：
     * 1. 它是派生索引的副本，权威在 marker 正文/metadata；写坏一份索引不该让换段失败；
     * 2. 历史库可能手工插过任意文本 —— 读侧（`context_epochs.list`）只把它当字符串，
     *    一个坏 JSON 不许把整次 list 变成错误（真机诊断路径会因此看不到任何检查点）；
     * 3. 超限截断与「truncated」标注由写入侧（TS `buildHandoffJson`）负责，
     *    这里只存已裁好的串，避免两套口径。
     */
    let handoff_json = opt_text(p, "handoff_json")?;
    let created_at = opt_i64(p, "created_at")?.unwrap_or(0);
    engine.write_tx(|tx| {
        tx.execute(
            "INSERT INTO context_epochs \
             (id, session_id, seq, cutoff_message_id, removed_count, kept_count, trigger_kind, kind, segment_seq, handoff_json, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
             ON CONFLICT(id) DO UPDATE SET \
               session_id=excluded.session_id, seq=excluded.seq, \
               cutoff_message_id=excluded.cutoff_message_id, \
               removed_count=excluded.removed_count, kept_count=excluded.kept_count, \
               trigger_kind=excluded.trigger_kind, kind=excluded.kind, \
               segment_seq=excluded.segment_seq, handoff_json=excluded.handoff_json, \
               created_at=excluded.created_at",
            params![id, session_id, seq, cutoff_message_id, removed_count, kept_count, trigger_kind, kind, segment_seq, handoff_json, created_at],
        )
        .map_err(DbError::from)?;
        Ok(json!({ "written": 1, "id": id }))
    })
}

/// 按会话列出检查点（最新在前）；供完整历史/诊断读取
///
/// 排序口径与读侧 `context-view.ts::selectLatestContextEpoch` **必须一致**：
/// `created_at DESC, seq DESC`。为什么 createdAt 优先 —— `seq` 对 compact 路径是
/// **进程内计数器**（`nextCompactionMarkerId`，重启归零），重启后新写的 epoch 可能是
/// `seq=1` 而老会话里已有 `seq=9`；按 `seq DESC` 排会把老 epoch 排在「最新」位置，
/// 完整历史面板与诊断读到的检查点就是错的（与模型视图选错段同源）。
pub fn context_epochs_list(engine: &Engine, p: &Value) -> DbResult<Value> {
    let session_id = req_text(p, "session_id")?;
    let limit = limit_of(p).unwrap_or(100).clamp(1, 500);
    engine.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, seq, cutoff_message_id, removed_count, kept_count, \
                        trigger_kind, kind, segment_seq, handoff_json, created_at \
                 FROM context_epochs WHERE session_id = ?1 \
                 ORDER BY created_at DESC, seq DESC LIMIT ?2",
            )
            .map_err(DbError::from)?;
        let rows = stmt
            .query_map(params![session_id, limit], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "session_id": r.get::<_, String>(1)?,
                    "seq": r.get::<_, i64>(2)?,
                    "cutoff_message_id": r.get::<_, String>(3)?,
                    "removed_count": r.get::<_, i64>(4)?,
                    "kept_count": r.get::<_, i64>(5)?,
                    "trigger_kind": r.get::<_, Option<String>>(6)?,
                    /*
                     * 老库刚 ALTER 出来的行理论上已被 DEFAULT 填过，但历史库可能带着
                     * NULL（例如别的路径手工插过行）⇒ 这里按 Option 读再补默认，
                     * 绝不让一个 NULL 把整次 list 变成错误（D11 的读法保护）。
                     */
                    "kind": r.get::<_, Option<String>>(7)?.unwrap_or_else(|| "compact".to_string()),
                    "segment_seq": r.get::<_, Option<i64>>(8)?.unwrap_or(1),
                    /*
                     * handoff_json 可空，且**不解析**：历史库里可能有手工写入的坏 JSON。
                     * 读路径只把它当字符串返回；坏数据由读侧自行决定要不要解析（当前
                     * 面板只展示检查点元信息，不解析它）——一个坏串不许让整次 list 报错。
                     */
                    "handoff_json": r.get::<_, Option<String>>(9)?,
                    "created_at": r.get::<_, i64>(10)?,
                }))
            })
            .map_err(DbError::from)?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(DbError::from)?);
        }
        Ok(json!({ "items": items }))
    })
}

/// 一次性统计（迁移对账 / 诊断）
///
/// **拆分形态必须跨库读**：`messages` / `tool_calls` / `attachments` 在内容库，
/// 其余在主库。只读主库会让诊断报出"0 条消息"（而用户看到的会话里有内容）——
/// 那正是"两个真值"里最容易被当成数据丢失的一种。
pub fn counts(engine: &Engine, tables: &[String]) -> DbResult<Value> {
    let content_counts: Option<Vec<(String, i64)>> = match engine.content_engine() {
        Some(content) => Some(content.table_counts()?),
        None => None,
    };
    let mut main_tables: Vec<String> = Vec::new();
    for t in tables {
        if !t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(DbError::other(format!("非法表名：{t}")));
        }
        if content_counts.is_some() && is_content_table(t) {
            continue;
        }
        main_tables.push(t.clone());
    }
    let main_counts = engine.table_counts(&main_tables)?;
    let mut map = serde_json::Map::new();
    // 按调用方给的顺序输出（与单文件形态的键序一致；JSON 对象本身无序，但便于 diff）
    for t in tables {
        let n = if let Some(cc) = &content_counts {
            if is_content_table(t) {
                cc.iter().find(|(name, _)| name == t).map(|(_, n)| *n)
            } else {
                main_counts.iter().find(|(name, _)| name == t).map(|(_, n)| *n)
            }
        } else {
            main_counts.iter().find(|(name, _)| name == t).map(|(_, n)| *n)
        };
        if let Some(n) = n {
            map.insert(t.clone(), json!(n));
        }
    }
    Ok(Value::Object(map))
}

/// 从 `params` 里取表名列表并统计（供 `lib::dispatch("counts")` 与 CLI 共用）
pub fn counts_of(engine: &Engine, p: &Value) -> DbResult<Value> {
    let tables: Vec<String> = match p.get("tables") {
        None | Some(Value::Null) => DEFAULT_COUNT_TABLES.iter().map(|s| s.to_string()).collect(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| {
                x.as_str()
                    .map(|s| s.to_string())
                    .ok_or_else(|| DbError::invalid("tables", "元素必须是字符串"))
            })
            .collect::<DbResult<Vec<_>>>()?,
        Some(_) => return Err(DbError::invalid("tables", "期望字符串数组")),
    };
    counts(engine, &tables)
}

/// 默认统计的表（诊断/对账用；顺序固定便于 diff）
pub const DEFAULT_COUNT_TABLES: &[&str] = &[
    "projects",
    "sessions",
    "messages",
    "tool_calls",
    "attachments",
    "settings",
    "session_events",
    "telemetry_events",
    "notebooks",
    "notebook_sources",
];
