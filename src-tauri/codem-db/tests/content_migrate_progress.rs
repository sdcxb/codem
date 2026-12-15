//! **内容库迁移的可见进度**（`content.migrate_progress`，P0-2 · B2）。
//!
//! ## 守的缺陷（真机实测，2026-12-14）
//!
//! 5M 冷库升级路径：`content.migrate` 一次跑 7 分钟（复制约 3.5 分钟 + 对账/建索引约 2 分钟），
//! 全程不回报任何进度 ⇒ 启动屏停在「15% 正在初始化」，用户以为卡死并强制结束（迁移被打断，
//! 下次启动又从头搬）。
//!
//! ## 修法
//!
//! 迁移把进度写进**无锁原子量**（`MigrateProgress`）：阶段 + 已复制行数 + 源总行数。
//! 新增只读命令 `content.migrate_progress`：**不取**内容库/主库连接锁（迁移正持有它们），
//! 只读原子量 ⇒ 迁移中途随时可读、立刻返回。
//!
//! ## 判据（`MP-n`）
//!
//! | # | 守的是什么 |
//! |---|---|
//! | MP-1 | 迁移前：`phase=idle`，计数为 0；迁移后：`phase=done`，`copied == total == 源行数` |
//! | MP-2 | **迁移进行中**能从另一线程读到进度，且 `copied` 单调不减、最终到达 `total` |
//! | MP-3 | 读进度**不阻塞**：迁移正在跑时单次读取 < 200ms（证明它不等迁移那把锁） |
//! | MP-4 | 阶段顺序可见：至少观察到 `copying` → `done`（中间可能有 `verifying`/`indexing`） |
//! | MP-5 | 失败时 `phase=failed`，不伪装成 `done` |
//! | MP-6 | 单文件形态（无内容库）：命令如实回 `mode=main`，不编造进度 |
//!
//! ## 变异自证
//!
//! - 复制循环里不更新 `copied` ⇒ MP-2 红；
//! - `migrate_progress` 改成先 `with_conn` 再读 ⇒ MP-3 红（被迁移锁挡住）；
//! - 迁移成功后不设 `done` ⇒ MP-1/MP-4 红；
//! - 失败分支不设 `failed` ⇒ MP-5 红。

use std::sync::Arc;
use std::time::{Duration, Instant};

use codem_db::{dispatch, Engine};
use serde_json::{json, Value};

fn tmpdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

fn main_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("codem-db-rust.bin")
}

fn content_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("content").join("index.db")
}

fn call(engine: &Engine, cmd: &str, p: Value) -> Value {
    dispatch(engine, cmd, &p).unwrap_or_else(|e| panic!("{cmd} 失败：{}", e.to_line()))
}

/// 在**单文件形态**下造 n 条历史消息（升级前的真实形态），再关闭
fn seed_history(dir: &tempfile::TempDir, n: usize) {
    let single = Engine::open(main_path(dir)).expect("open single");
    call(&single, "sessions.upsert", json!({ "id": "s1", "title": "历史" }));
    let mut batch = Vec::new();
    for i in 0..n {
        batch.push(json!({
            "id": format!("m{i:06}"),
            "session_id": "s1",
            "role": if i % 2 == 0 { "user" } else { "assistant" },
            "content": format!("第 {i} 条历史消息，正文有一定长度以便复制需要一点时间"),
            "timestamp": 1_000 + i as i64,
        }));
        if batch.len() == 500 {
            call(&single, "messages.create_many", json!({ "items": std::mem::take(&mut batch) }));
        }
    }
    if !batch.is_empty() {
        call(&single, "messages.create_many", json!({ "items": batch }));
    }
}

fn open_split(dir: &tempfile::TempDir) -> Engine {
    Engine::open_with_content(main_path(dir), content_path(dir)).expect("open split")
}

fn progress(engine: &Engine) -> Value {
    call(engine, "content.migrate_progress", json!({}))
}

/// MP-1：迁移前 idle；迁移后 done 且 copied == total == 源行数。
#[test]
fn mp1_idle_before_and_done_after() {
    let dir = tmpdir();
    seed_history(&dir, 1_200);
    let engine = open_split(&dir);

    let before = progress(&engine);
    assert_eq!(before["mode"], json!("content"));
    assert_eq!(before["phase"], json!("idle"), "迁移前必须是 idle：{before}");
    assert_eq!(before["copied"], json!(0));

    let rep = call(&engine, "content.migrate", json!({}));
    assert_eq!(rep["migrated"], json!(true), "{rep}");

    let after = progress(&engine);
    assert_eq!(after["phase"], json!("done"), "迁移后必须是 done：{after}");
    let total = after["total"].as_i64().expect("total");
    assert!(total >= 1_200, "total 必须覆盖源行数（messages 至少 1200）：{after}");
    assert_eq!(after["copied"], after["total"], "完成时 copied 必须等于 total：{after}");
}

/// MP-2 / MP-3 / MP-4：迁移进行中能从另一线程读到单调进度，读取不阻塞。
#[test]
fn mp2_progress_is_observable_and_monotonic_during_migration() {
    let dir = tmpdir();
    // 足够多的行，让复制持续一段可观测的时间（debug 构建下数百毫秒以上）
    seed_history(&dir, 60_000);
    let engine = Arc::new(open_split(&dir));

    let migrator = {
        let e = Arc::clone(&engine);
        std::thread::spawn(move || call(&e, "content.migrate", json!({})))
    };

    let mut samples: Vec<(String, i64, i64)> = Vec::new();
    let mut slowest = Duration::ZERO;
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let t = Instant::now();
        let p = progress(&engine);
        let took = t.elapsed();
        if took > slowest {
            slowest = took;
        }
        let phase = p["phase"].as_str().unwrap_or("").to_string();
        let copied = p["copied"].as_i64().unwrap_or(-1);
        let total = p["total"].as_i64().unwrap_or(-1);
        samples.push((phase.clone(), copied, total));
        if phase == "done" || phase == "failed" || Instant::now() > deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let rep = migrator.join().expect("迁移线程 panic");
    assert_eq!(rep["migrated"], json!(true), "{rep}");

    // MP-4：必须观察到 copying 阶段（证明进度在**迁移中途**就可读，而不是只在结束时出现）
    assert!(
        samples.iter().any(|(ph, _, _)| ph == "copying"),
        "迁移中途必须能读到 copying 阶段（否则读进度被迁移挡住了）：{:?}",
        samples.iter().map(|s| s.0.as_str()).collect::<std::collections::BTreeSet<_>>()
    );
    // MP-2：copying 期间看到过 0 < copied < total（真的是“中途”）
    assert!(
        samples
            .iter()
            .any(|(ph, c, t)| ph == "copying" && *c > 0 && *t > 0 && c < t),
        "必须观察到中途进度（0 < copied < total）：前几条 {:?}",
        &samples[..samples.len().min(8)]
    );
    // MP-2：单调不减
    for w in samples.windows(2) {
        assert!(w[1].1 >= w[0].1, "copied 不许倒退：{:?} → {:?}", w[0], w[1]);
    }
    let last = samples.last().unwrap();
    assert_eq!(last.0, "done", "最后必须到 done：{last:?}");
    assert_eq!(last.1, last.2, "完成时 copied == total：{last:?}");
    // MP-3：读进度不等迁移锁
    assert!(
        slowest < Duration::from_millis(200),
        "读进度最慢一次 {slowest:?}：超过 200ms 说明它在等迁移持有的连接锁"
    );
}

/// MP-3b：内容库连接锁**被长时间占住**时（真机上就是建索引/对账那 2 分钟），读进度仍立刻返回。
///
/// 为什么单独一条：复制阶段每页之间会放锁，"先取锁再读"的错误实现在 MP-2 里也能偶尔挤进去
/// （变异 MM2 在 MP-2 下存活过）。这里直接占住锁 1s，读进度必须 < 200ms。
#[test]
fn mp3b_progress_does_not_wait_for_content_connection_lock() {
    let dir = tmpdir();
    seed_history(&dir, 10);
    let engine = Arc::new(open_split(&dir));

    let (locked_tx, locked_rx) = std::sync::mpsc::channel::<()>();
    let holder = {
        let e = Arc::clone(&engine);
        std::thread::spawn(move || {
            e.content_engine()
                .expect("split")
                .with_conn(|_conn| {
                    locked_tx.send(()).ok();
                    std::thread::sleep(Duration::from_millis(1_000));
                    Ok(())
                })
                .expect("占锁");
        })
    };
    locked_rx.recv().expect("等占锁线程就位");

    let t = Instant::now();
    let p = progress(&engine);
    let took = t.elapsed();
    holder.join().expect("占锁线程 panic");

    assert_eq!(p["mode"], json!("content"), "{p}");
    assert!(
        took < Duration::from_millis(200),
        "连接锁被占住时读进度用了 {took:?}：它在等那把锁（5M 冷库上就是 2 分钟没回应）"
    );
}

/// MP-5：失败时 phase=failed（不伪装成 done）。
///
/// 造法与 `content_split.rs` 的"拒绝覆盖"一致：内容库里预先有行、但没有迁移标记 ⇒ 迁移拒绝。
#[test]
fn mp5_failure_is_reported_as_failed() {
    let dir = tmpdir();
    seed_history(&dir, 50);
    let engine = open_split(&dir);
    // 往内容库直接塞一行（绕过迁移），制造"非空但无标记"
    engine
        .content_engine()
        .expect("split")
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO messages (id, session_id, role, content, timestamp) VALUES ('x','s1','user','预置',1)",
                [],
            )
            .map(|_| ())
            .map_err(codem_db::DbError::from)
        })
        .expect("预置一行");

    let err = dispatch(&engine, "content.migrate", &json!({})).expect_err("非空无标记必须拒绝迁移");
    assert!(!err.message.is_empty());
    let p = progress(&engine);
    assert_eq!(p["phase"], json!("failed"), "失败必须报 failed：{p}");
    assert!(p["error"].as_str().map(|s| !s.is_empty()).unwrap_or(false), "失败必须带原因：{p}");
}

/// MP-6：单文件形态如实回 mode=main，不编造进度。
#[test]
fn mp6_single_file_mode_reports_main() {
    let dir = tmpdir();
    let single = Engine::open(main_path(&dir)).expect("open single");
    let p = progress(&single);
    assert_eq!(p["mode"], json!("main"), "{p}");
    assert_eq!(p["phase"], json!("idle"), "{p}");
}
