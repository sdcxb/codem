-- 内容库（`<dataRoot>/content/index.db`）—— 会话正文 / 工具调用 / 附件
--
-- ## 为什么是独立文件
--
-- 消息正文是**只追加、体量大、按会话局部读**的数据；主库里的会话元数据
-- （sessions / projects / settings / 审计）是**小而热**的数据。拆开之后：
-- 主库的写锁不再被逐 token 的流式消息写入占住；正文损坏/迁移失败时回落主库仍可读。
--
-- ## 列定义必须与主库**逐字相同**
--
-- 这里的列 = `schema.sql` 的建表列 + `migrations.json` 里对这三张表的 `ALTER TABLE`
-- 追加列，最终形态与主库运行时的 `PRAGMA table_info` 一致。列名/顺序/默认值
-- 一旦漂移，`messages.list` 之类的读路径就会出现"两条分支返回两种形状"
-- （`tests/content_split.rs` 的对照用例守这条）。
--
-- ## 为什么**没有** `session_id -> sessions` 外键
--
-- 跨文件外键在 SQLite 里不存在（sessions 在主库）。删会话时的清理由
-- `sessions.delete` 在主库删除成功后显式删内容行（见 `repo::sessions_delete`）；
-- 因此内容库里的行**不保证**一定有同 id 的 sessions 行 —— 这是拆分的代价，
-- 由命令层维持不变量。
--
-- `tool_calls -> messages` 与 `attachments -> messages` 是**库内外键**，保留级联：
-- 删一条消息时工具调用/附件必须一起消失（与主库单文件形态的行为一致）。
--
-- ## 迁移期的一个刻意的例外
--
-- 一次性迁移（`content.migrate`）在复制期间临时关闭外键校验（`PRAGMA foreign_keys=OFF`），
-- 因为主库的 `attachments.message_id` **本来就没有外键**，历史数据里可能存在指向
-- 已不存在消息的行。迁移的目标是**逐字复制**（数量/长度/时间戳对账），而不是
-- 在复制时替用户清理数据；复制完成提交后外键立即恢复 ON。

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  reasoning TEXT,
  timestamp INTEGER NOT NULL,
  model TEXT,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cost REAL DEFAULT 0,
  status TEXT DEFAULT 'done',
  generated_files TEXT,
  retrieved_sources TEXT,
  parent_message_id TEXT,
  metadata TEXT,
  hidden INTEGER DEFAULT 0,
  trimmed INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  result TEXT,
  status TEXT DEFAULT 'pending',
  metadata TEXT,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  message_id TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT,
  content TEXT,
  preview TEXT,
  sandbox_path TEXT,
  mime_type TEXT,
  size INTEGER,
  added_at INTEGER NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

-- 与主库同名同列的索引：读路径（messages.list / fts.rebuild）按这些列过滤/排序
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_session_ts ON messages(session_id, timestamp, id);
CREATE INDEX IF NOT EXISTS idx_tool_calls_message ON tool_calls(message_id);
CREATE INDEX IF NOT EXISTS idx_attachments_session ON attachments(session_id);

-- 迁移状态（键值对；与 search_state 同一形状）
--   migrated_at        = 一次性迁移完成的时间戳（存在 ⇒ 永不重做）
--   migrated_from      = 迁移来源主库的路径（排查"这份内容从哪来"）
--   migrated_fingerprint = 迁移时的对账摘要（JSON 文本，只读证据）
CREATE TABLE IF NOT EXISTS content_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
