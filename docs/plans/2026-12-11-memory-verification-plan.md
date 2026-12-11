# 大会话内存与文档验证改进计划

日期：2026-12-11  
状态：执行中  
目标：彻底消除「滚动历史导致 WebView 渲染进程 OOM」与「文档任务误报未验证」两类问题。

## 0. 结论与边界

这次 OOM 的直接原因是渲染进程持有并处理了整会话数据，最终达到 4.1GB：

- 渲染进程：4,143 MB
- Tauri host：68 MB
- `reason=OUT_OF_MEMORY(5)`，`exit_code=-536870904 (0xE0000008)`

不是 SQLite 锁死。新存储解决写放大、迁移停顿和数据库争用，但不解决渲染侧全量读。
本计划不把「虚拟滚动」当作解药；数据层、缓存层、UI 层都必须有界。

文档任务提示“没有跑过任何验证 / 未经证实”不合理。文档验收标准是文件存在、可打开、
结构/内容正确，不是测试或构建。该误报来自交付物分类与验证命令 scope 混在一起。

## 1. 非目标

- 不删除 JSONL 权威日志。
- 不改变“日志是权威、SQLite 是索引”的既有契约。
- 不把历史静默截断成“看起来只有这么多”。
- 不用提示词补丁替代结构修复。
- 不在本计划里重做整个聊天 UI 视觉。

## 2. 工作流与文件所有权

并行执行时严格按文件所有权，避免同一文件被两个 agent 同时改。

| 工作流 | 负责人 | 主要文件 | 依赖 |
|---|---|---|---|
| WS1 验证 scope | Agent V | `src/core/llm/change-scope.ts`, `src/core/llm/agentic-loop.ts`, `src/test/verification-guard-behavior.test.ts` | 无 |
| WS2 存储分页 API | Agent S | `src-tauri/codem-db/src/repo.rs`, `engine.rs`/`lib.rs` only if needed, `src/core/storage/rust-port.ts`, `src/core/storage/message.ts` page API | 无 |
| WS3 UI 数据窗口 | Agent U | `src/store.ts`, `src/core/storage/context-history.ts`, `src/components/ChatPanel.tsx`, `src/components/FullHistoryPanel.tsx` | WS2 contract |
| WS4 缓存/维护 | Agent C | `src/core/storage/maintenance.ts`, `src/core/storage/session-jsonl.ts`, `src/components/assistant-group-merge.ts`, `src/core/storage/attachment-files.ts` | 无（不碰 `message.ts`） |
| WS5 集成/压测 | Agent T + 主控 | 测试、脚本、报告 | WS1–WS4 |

主控负责：计划维护、合并冲突、跑全量闸门、真机验证、最终报告。

## 3. WS1：验证 scope（P1，可先落地）

### 3.1 问题

- `looksLikeDocumentTask` 用 `DOCUMENT_TASK_RE && !CODE_TASK_RE`，文档里出现
  “接口/API/代码示例/测试”就被否掉。
- `requiresCodeVerification` 先看 `touchedCode`，导致生成文档的 helper `.py`
  把整轮判成代码任务。
- `looksLikeVerificationCommand` 把 `npm run build:doc` 当代码验证。
- 每轮重置 `verificationNudgeIssued`，所以文档轮会反复出现提示。

### 3.2 设计

新增纯类型：

```ts
type DeliverableKind = "code" | "document" | "mixed" | "unknown";
type VerificationKind = "code" | "document" | "mixed" | "none";

interface TurnScope {
  productCode: string[];
  helperCode: string[];
  documents: string[];
  unknown: string[];
  deliverable: DeliverableKind;
}
```

规则：

1. 明确路径优先；`.docx/.md/.pdf/.xlsx/.pptx` = document。
2. `.py/.ts/...` 在 `.codem-cache/`、临时目录、生成脚本目录 = helperCode，不是产品代码。
3. 用户任务 + 最终产物 + 工具轨迹共同判 deliverable。
4. 文档词里的“接口/API/代码/测试”不再一票否决。
5. “继续第 4 章”“改一下这段”继承本会话上一轮的文档交付物。
6. mixed 同时要求代码验证和文档检查。

验证策略：

- productCode 非空 → code；同时有 documents → mixed。
- 只有 documents/helperCode → document。
- document 检查：文件存在、非空、能打开、标题/章节合理、无占位符。
- document 不要求测试/构建；不输出“未经证实”。
- code 仍按“最后一次代码改动之后跑过验证”判定。
- `build:doc`/pandoc/python build_doc.py = document 验证，不算 code 验证。

### 3.3 验收

- 直接写 `.docx` 后收尾：不提示测试/构建。
- 写 `build_doc.py` 再生成 `.docx`：不提示测试/构建。
- `.md` 含代码块/API/测试字样：不提示。
- “继续第 4 章”“改一下这段”：继承文档任务。
- 文档 + 产品 `.ts`：只对代码部分提示。
- `npm run build:doc`：不算代码验证。
- `npm test`：仍算代码验证。
- 纯代码改动不验证：仍提示“未经证实”。

## 4. WS2：存储分页 API（P0）

### 4.1 后端

`messages.list` 已支持 `limit/offset/include_hidden` 和 16MiB 字节截断，但 UI 从未传 limit。
新增/完善 page 语义，避免 UI 自己算 offset 时竞态：

```text
messages.page {
  session_id: string,
  before_timestamp?: number,
  before_id?: string,
  limit: number,          // 1..500
  include_hidden?: boolean,
  include_tool_calls?: boolean
}
→ {
  items: Message[],
  has_more: boolean,
  oldest_timestamp: number | null,
  total: number
}
```

要求：

- keyset 分页，不用 offset（避免消息插入/删除时跳行）。
- SQL：`WHERE session_id=? AND (timestamp,id) < (?,?) ORDER BY timestamp DESC,id DESC LIMIT n+1`，
  返回前反转成时间升序。
- 只返回这一页；`include_tool_calls` 默认 false，避免工具结果全量。
- 字节预算沿用 `cap_by_bytes`，至少保留一行。
- `total` 用 `messages.count` 或同查询 COUNT；不能全表读。

### 4.2 前端数据层

新增异步 API（不替换旧同步 API，先并存）：

```ts
interface MessagePage {
  items: Message[];
  hasMore: boolean;
  oldestTimestamp: number | null;
  total: number;
}

listMessagesPage(sessionId, opts): Promise<MessagePage>
listTimelinePage(sessionId, opts): Promise<MessagePage>
```

- 走 `port.data.command("messages.page")`，**不走** `RustMessageMirror.ensureLoaded` 全量镜像。
- 保留旧 `listMessages` 给 agent 上下文/内部调用；UI 禁止再用无 limit 的 `listMessages`。
- 附件只返回元数据；正文懒加载。
- 失败必须抛出可区分错误，不能返回空数组冒充“没有更多”。

### 4.3 验收

- 2 万条会话 `listMessagesPage(limit=50)` 不加载全部；返回 50 条。
- 向上翻页无重复、无跳过；`has_more` 与总数一致。
- 单页 >16MiB 时仍能推进，不出现空页死循环。
- 旧同步 API 行为不变（回归）。

## 5. WS3：UI 数据窗口（P0）

### 5.1 store

- `loadMessages` 首屏只取最后 50 条。
- `loadMoreMessages` 用 `before_timestamp/before_id` 取上一页，不调用 `listMessages(sessionId)`。
- `messages` 窗口上限 200；超出时丢最旧页，保留滚动锚点。
- `hasMoreMessages` 来自 page。

### 5.2 ChatPanel

- 删除 `readContextHistory` 的完整 timeline 依赖。
- `sourceMessages` 来自窗口，不来自完整 timeline。
- `renderList`/`displayMessages` 用 `useMemo`，滚动不重建全量。
- 虚拟窗口按窗口内高度计算；滚动状态隔离到虚拟组件/ref。
- 旧消息加载失败保留“读不到 ≠ 没有”的既有三态。

### 5.3 FullHistoryPanel

- 按页加载，不再 `readContextHistory` 一次性取完整 timeline/model。
- 顶部历史计数来自 `total`，不是数组长度。
- 搜索/跳转用 id 定位附近页。
- `syncContextEpochs` 只处理已加载页；需要全量时显式后台任务，不在渲染进程全读。

### 5.4 验收

- 2 万条消息滚动 1000 次，窗口 ≤200，DOM ≤50 条。
- 滚动无 >200ms 长任务；无重复/跳消息。
- 历史计数、顺序与 JSONL 一致。

## 6. WS4：缓存与维护（P0）

### 6.1 日志镜像

- `cachedLogMessages` 改为尾部窗口 + 显式 `partial`：
  - 只 hydrate 最近 200 条；
  - 更早内容按 page 读；
  - 全局 `MAX_LOG_CACHE_BYTES=64MB`，LRU 释放非当前会话；
  - `partial=true` 必须让调用方触发补读，不能静默少历史。
- `detectSessionsBehindLog` 不再 `ensureSessionLogHydrated` 全文：
  - 流式数 id / 读文件行数 / 用索引计数；
  - 不保留正文；
  - 对账失败不把日志装进渲染进程。

### 6.2 其他缓存

- `assistant-group-merge` 缓存按字节预算（建议 8MB），不是 240 条。
- 附件正文缓存 LRU（建议 32MB）；图片 object URL 用完 revoke。
- 工具结果默认摘要，展开再取；列表不返回完整大字段。

### 6.3 验收

- 打开 10 个大会话后 `cachedLogMessages` 总字节 <64MB。
- 启动维护不触发完整日志 hydrate。
- 附件/工具结果不因“折叠”仍全量驻留。

## 7. WS5：集成与真机压测

### 7.1 内存压测

生成/使用 2 万条消息、约 400MB 工具结果的会话：

- 首屏 <1s
- 每页 <100ms
- 滚动 1000 次
- renderer heap <500MB
- 无 OOM、无 >200ms 长任务
- 历史不静默缺失

### 7.2 旧版会话

模拟 500MB JSONL 旧会话升级：

- 打开不解析完整日志
- 分页可读
- 不因 compaction/迁移 OOM

### 7.3 文档验证

20 个文档场景 + 10 个代码场景 + 5 个 mixed 场景，按 WS1 验收。

### 7.4 发布门禁

- `npx tsc --noEmit`
- 全量 `npx vitest run`
- `cargo test`（codem-db）
- `node tools/audit/scan-report-sites.mjs --check`
- 安装包构建/静默安装/真机 smoke
- 更新清单签名验证

## 8. 执行顺序

1. WS1（验证 scope）与 WS2（存储 page）并行。
2. WS4（缓存/维护）与 WS2 并行，严格不碰 `message.ts`。
3. WS2 合入后，WS3（UI 窗口）开始。
4. WS5 集成压测；未达标则回到对应工作流修，不降低验收标准。

## 9. 完成定义

- 上述验收全部有证据（测试输出/真机日志/内存采样）。
- 文档任务提示误报为零；代码验证提示仍有效。
- 大会话不再因滚动 OOM。
- 不出现“历史静默变少”或“读不到当没有”。
- 计划文件中的 checkbox/证据表由主控更新。

## 10. 执行状态（2026-12-11）

| 工作流 | 状态 | 证据 |
|---|---|---|
| WS1 验证 scope | 完成 | `verification-guard-behavior` 15 passed；DOC-1..9；tsc 0 |
| WS2 存储分页 | 完成 | Rust `messages_page` 8 passed；full crate 246 passed；命令 parity 109 |
| WS3 UI 窗口 | 完成 | ChatPanel 无 `readContextHistory`/`warmMirror`；store 只走 page；FullHistory paged |
| WS4 缓存/维护 | 完成（有界稳态） | 日志缓存 64MB/500 条 + partial；附件 32MB；merge 8MB；backfill 默认不 hydrate |
| WS5 集成 | 真机窗口验收通过 | tsc 0；全量 **10643 passed / 18 skipped**；5M 安装版渲染进程 317.3MB → 100 次 PageUp 后 301.8MB，无 OOM |

### 追加收口（独立审计后的 P0/P1）

- 发送路径：`RustMessageMirror.loadSession` 增加 **64MiB / 5000 行硬上限**，不再只靠全局 192MB/20k 行预算；超限标 `truncated`，不再无界加载。
- 维护路径：trim 顺序执行、每轮最多 2 个、`message_count > 5000` 跳过并计数；backfill 跳过超大会话、镜像等待串行。避免 20+8 并发整会话加载。
- 回合结束：`AgenticLoop.run` finally 清 `_lastRawMessagesForIteration` 与 `msgCache`，不再把整轮全量消息常驻到会话删除。
- 索引缺口：移除自动 legacy backfill；FullHistoryPanel 只有用户确认后才迁移；store 消费 `sessionLogCachePartial`，日志尾部兜底明确标“索引不可用，只显示最近 N 条”，不再把“读不到”当“到头了”。
- UI：ChatPanel/NbChatPanel 显示 `loadMoreUnavailableReason` 的具体原因，而不是只有通用一句。

### 已发现并修复的集成问题

- `messages.page` total 必须按 `include_hidden` 同口径计数；U1/S 已对齐并测试。
- `document-check-nudge-` 未注册导致 SYSINJ-4 红；V 已补前缀与棘轮。
- `mutation-artifacts` 的 MUT-3 锚点被新前缀打断；已更新 spec 并重跑 6/6（含反向对照）。
- ChatPanel 主对话窗口达到 200 后旧逻辑会“加载但不前进”；已改为到上限明确收口 + 指向完整历史，并有判据。
- ChatPanel 的 `warmSessionMessageMirror` 已改为 O(1) `messages.count`，打开会话不再加载整份消息索引。

### 后续（2026-12-12）

上一版列的“镜像 64MiB/5000 行、维护跳过超大会话”已被用户否决并推翻。根治方案与执行证据见：[2026-12-12-unbounded-session-architecture.md](./2026-12-12-unbounded-session-architecture.md)。trim/backfill/context/内部读者已改分页；不再按会话大小跳过。

### 尚未关闭的残余（不掩盖）

1. **大日志峰值**：`hydrateSessionLog` 已加 **64MiB 硬护栏**：超过就不在渲染进程 `readSessionMessages`，标 `failed`（界面“读不到”，不是空会话），正文走 `messages.page`。64MiB 以内的日志仍可能有较大的 `allIds`（FTS keep_ids），尚未改成引擎侧重建。
2. **内部全量读者**：fork / 手机 `session.get` / gateway sync / thread-history / context-switch / memory-extraction 仍可能经 `listMessages` 全量读。镜像硬上限已保证不 OOM，但超过 64MiB/5000 行时会变成“不可用/尾部”而不是自动分页；这些路径要迁到 `messages.page`。
3. **Agent 上下文**：`agentic-loop.buildMessages` 仍调用 `listMessages`；镜像硬上限使其有界，但大会话超出上限时模型看到的是不可用/尾部，而不是完整分页上下文。需要模型侧分页/压缩预算。
4. **真机完整验收**：5M 是“库总量”（848 会话），不是单会话 5M；已在最终安装版上做 100 次 PageUp（renderer 317.3MB → 301.8MB），但尚未对单会话 30–50 万消息做发送+压缩+维护日的完整采样。

