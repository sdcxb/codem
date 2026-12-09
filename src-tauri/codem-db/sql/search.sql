-- ═══════════════════════════════════════════════════════════════════════════
-- 会话全文检索侧车库（独立 SQLite，**可重建**）
--
-- 位置：<dataRoot>/search/index.db
-- 权威：主库 `messages` 表 + 会话 JSONL 日志。本库只存**索引**：
--       删掉/损坏后可由 `fts.rebuild` / `rebuild_fts` / `search.backfill` 重建。
--
-- 为什么从主库拆出来：
--   FTS5 的倒排索引是「派生数据」，它的大小、写放大、损坏恢复与用户数据
--   （sessions/messages/settings）完全是两种生命周期。拆开之后：
--   ① 搜索写入不再和消息写入争主库的单写者锁；
--   ② 搜索库损坏只影响搜索，不会触发主库的 `<db>.corrupt-<ts>` 恢复；
--   ③ 回滚开关（`CODEM_FTS_ENGINE=main`）就是「不打开这个文件」。
--
-- 主库的 `session_fts` **不删除**：回滚形态下它就是生产表（schema 阶段
-- `create_session_fts=false` 时只冻结、不清理，见 `schema::apply`）。
--
-- FTS5 虚拟表 `session_fts` **不在这里**：它的列定义真源是 `sql/fts.json`，
-- 由 `schema::fts5_ddl()` 生成（主库与侧车共用同一份 DDL，避免两套列定义漂移）。
-- ═══════════════════════════════════════════════════════════════════════════

-- 侧车自己的状态键值表。当前只用于**可续跑的 backfill 游标**：
--   backfill.cursor  = 最后一次成功重建的 session_id（按字典序推进）
--   backfill.started = 是否开始过（缺省不存在 = 从头发起）
--   backfill.done_at = 本轮全量回填完成的时间戳（毫秒）
--
-- 为什么游标要落盘而不是放内存：回填可能跨多次启动（几万个会话），
-- 而搜索索引是缓存 —— 崩溃后从上次的会话继续，比从头再来便宜得多。
-- 也正因为它是「进度记录」，重复执行必须是幂等的：fts_rebuild 本身按
-- 内容对齐（一致的跳过），所以同一会话重建两次不会产生重复行。
CREATE TABLE IF NOT EXISTS search_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
