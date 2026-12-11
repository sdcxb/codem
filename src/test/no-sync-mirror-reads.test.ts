/**
 * 第 144 波：**结构性边界 —— 数据层以外，不许使用"同步整表/整会话读"** ✓。
 *
 * ## 为什么需要这道门（用户的原话）
 *
 * > 我感觉你还是治标没治本，你这次【不搬数据 = 这 262 处改成按需异步查询】，
 * > 未来遇到其他情况，镜像遇到问题呢？
 *
 * 对 ✓。**逐个搬迁症状本身也是治标** ✗：模型没被禁掉 ✓，
 * 将来还会有人（包括我 ✗）为了让某处代码"同步拿到数据"而再加一个镜像 ✗。
 *
 * 真正治本要有**结构性的边界** ✓ —— 与本仓库既有的
 * 「`src/core/llm/**` 不许 import `node:fs`」（`no-node-fs-in-llm.test.ts` ✓）同一套路 ✓：
 * 不是靠"记得别这么写"✗，而是靠**判据让它写不成** ✓。
 *
 * ## 这道门钉什么
 *
 * `src/**` 里（**除数据层 `src/core/storage/**` 与测试** ✓）不许出现
 * **同步整表/整会话读**：
 * `readAll(`、`listMessages(`、`domainReadMany(`、`domainReadOne(` ✓ ——
 * 它们正是"必须有镜像驻留才能工作"的那些调用 ✗。
 *
 * 规则是**冻结基线 + 不许增长** ✓：
 * - **新文件**出现这些调用 ⇒ 红 ✓（这条拦住的正是"将来又加一个镜像" ✗）；
 * - 已存在的文件**数量增加** ⇒ 红 ✓；
 * - 数量减少 ⇒ ✅ **必须同步更新基线**（基线只能变小 ✓）——
 *   于是这场迁移是**单调的** ✓，不会来回反复 ✗。
 *
 * ## 终局（⚠️ 第 145 波按用户追问更正过一次 ✗→✓）
 *
 * **我们不禁用同步读** ✗ —— 禁的是**无界的**同步读 ✗。同步读的正当形式是 **领域投影** ✓：
 * DSH 的 `storage-domain` README 原文是「**内存具有最终决定权；介质是持久投影。
 * 读取同步取自经过校验的内存状态**」✓，写路径固定为
 * 「先到达后端持久状态，**再变更内存**，然后发出 `domain/changed`」✓
 * ⇒ 消费方拿到的是「**同步读取** + 发出变更事件的写入」✓。
 *
 * 因此本基线的两类条目**终局不同** ✓：
 *
 * | 类别 | 例子 | 终局 |
 * |---|---|---|
 * | **整会话读**（无界 ✗） | `readAll(` / `listMessages(` | **必须归 0** ✓（消息/事件镜像删掉 ✗→✓） |
 * | **领域读**（有界 ✓） | `domainReadMany(` / `domainReadOne(` | **本身不违规** ✓ —— 只要读的是**已声明的有界领域**（projects/settings/notes/squads ✓）。下一版门要按**表名白名单**判 ✓，而不是按函数名一刀切 ✗ |
 *
 * 换句话说：把"用户浏览史"这种无界对象搬进渲染进程才是错的 ✗；
 * 把"项目列表"这种小域投影进内存**就是对的** ✓。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * **数据层实现文件**（唯一允许直接使用这些接口的地方 ✓）。
 *
 * ## ⚠️ 第 147 波：这里原来是"排除整个 `src/core/storage/**`" ✗ —— 那是个**漏洞** ✗
 *
 * 因为**消费方也住在那个目录里** ✓：`maintenance.ts` 的
 * `domainReadMany(TELEMETRY_TABLE, …)`（`TELEMETRY_TABLE = "telemetry_events"` ✗）
 * 就是这样**逃过了这道门** ✓ —— 而它读的正是无界表 ✗。
 * 改成显式白名单之后，量出的面从 31 文件/119 处升到 **43 文件/158 处** ✓
 * （数字变大是**修正** ✓，不是退步 ✓：原来的少算是排除过宽造成的 ✗）。
 */
const DATA_LAYER_FILES = new Set([
  "src/core/storage/domain-store.ts",
  "src/core/storage/rust-port.ts",
  "src/core/storage/port.ts",
  "src/core/storage/event-log.ts",
  "src/core/storage/message.ts",
  "src/core/storage/context-history.ts",
  /**
   * P0-0：上下文回退（rollback）也是**数据层实现**，与 `context-history.ts` 同类
   * （读时间线、算回退点、写墓碑）。原来漏登记，靠"它只调 listTimelineMessages、
   * 不在 FORBIDDEN 里"逃过统计 —— 那是漏洞，不是豁免。
   */
  "src/core/storage/context-rollback.ts",
  /**
   * P0-0：分叉下标换算的**会话级入口**（`resolveForkIndexForSession`）。
   *
   * 它必须读整个会话才能算出绝对下标，而且必须与 `forkSession` 的切片用同一个视图
   * （`listDisplayMessages`）。把它登记成数据层实现，是为了不让"新增一个 helper"
   * 变成绕开本门的方式 —— 纯函数 `resolveSessionAbsoluteIndex` 仍在
   * `src/core/session/fork-index.ts`，但它自己不做 IO（reader 由调用方注入）。
   */
  "src/core/session/fork-index.ts",
  /**
   * P0-3：段切换的写入侧。写 epoch marker 前必须读整个时间线算 cutoff，
   * 属于「数据层实现」而不是业务层 —— 放进 `context/` 会让本门的边界失效，
   * 所以它被单独放在 `storage/context-switch.ts` 并在允许清单里显式登记。
   */
  "src/core/storage/context-switch.ts",
  /**
   * P0-2：thread history 的检索/分段/分隔锚点/诊断。整会话同步读在这里，
   * 业务层只拿**有界结果**（FAIL 3：不许用"语义别名"把整份时间线交给工具层）。
   */
  "src/core/storage/thread-history.ts",
  /** P0-1：记忆提取源（模型视图 ∪ 时间线里更完整的那个） */
  "src/core/storage/memory-extraction-source.ts",
  /**
   * P1-4 收尾：**群会话消息的读取实现**。
   *
   * 群聊页要回读群会话里的 `metadata.groupMessage` 记录（面板展示 / 待审批判定 /
   * 导出三条路径都读它），而业务层不许做整会话同步读 —— 所以整会话读收在这里，
   * 业务层只拿到**有界**的结构化行（见文件头）。
   */
  "src/core/storage/group-message-log.ts",
  "src/core/storage/event-projection.ts",
  /**
   * ADR-0006 的五张目标表适配器：小域（一个会话最多一个 active goal + 十来个阶段），
   * 同步读的是**有界领域投影**，与 `project.ts` / `account.ts` 同类；
   * 它只是把行读写和失败上报收在数据层，业务规则仍在 `goal/store.ts`。
   */
  "src/core/storage/goal-domain.ts",
  /**
   * 多设备同步的**两个端口实现**（任务 A/B/C）：它们各只有一处整会话读 ——
   * 宿主侧把会话时间线交给 `sync.snapshot`（分页 ≤200 条/≤2MB，业务层只拿页），
   * 客户端侧在写快照前建一次「已有消息 id」集合做幂等（不重复写）。
   * 两者都是"数据层适配器"而不是业务逻辑：纯逻辑在 `gateway-sync.ts` /
   * `sync-engine.ts` 里，那里一次整会话读都没有。登记在这张表里是为了让
   * 「无界读只能出现在数据层」这条边界不因"多设备同步"开一个暗门。
   */
  "src/core/remote/gateway-sync-host.ts",
  "src/core/storage/sync-local-store.ts",
]);

/**
 * **冻结基线**（第 144 波的真机实测值 ✓）：文件 → 该文件里这类调用的出现次数。
 *
 * 只能变小 ✓：迁移一处就把它减一 ✓；减到 0 就把这一行删掉 ✓。
 */
const BASELINE: Record<string, number> = {
  "src/core/knowledge/storage.ts": 28,
  "src/core/session/delegation-storage.ts": 8,
  "src/core/squad/squad-storage.ts": 8,
  "src/core/storage/session.ts": 7,
  "src/core/inbox/inbox-storage.ts": 6,
  "src/core/issue/issue-storage.ts": 6,
  /**
   * WS3（2026-12）：`store.ts` 的整会话读已归 0 —— `loadMessages` 走 `messages.page`
   * 尾部一页、`loadMoreMessages` 走 before 游标，窗口上限 200。
   * 基线只能变小：这一行删除之后，`saveMessages`/`loadMessages` 再出现 `listMessages(`
   * 就是新增依赖，SYNC-1 会直接判红。
   */
  "src/core/knowledge/flashcard-store.ts": 4,
  "src/core/llm/index.ts": 3,
  "src/core/storage/account.ts": 4,
  "src/core/storage/project.ts": 4,
  "src/core/storage/prompt-draft.ts": 4,
  "src/core/goal/goal.ts": 3,
  "src/core/llm/agentic-loop.ts": 3,
  "src/core/llm/feedback.ts": 3,
  "src/core/llm/runtime-invariants.ts": 3,
  "src/core/llm/tools/show-todo.ts": 3,
  "src/core/storage/agent-profile-storage.ts": 3,
  "src/App.tsx": 1,
  "src/core/llm/time-context.ts": 2,
  "src/core/remote/desktop-engine.ts": 1,
  "src/core/provider/session-persistence-sqlite-provider.ts": 2,
  "src/core/agent/preset-discovery.ts": 1,
  "src/core/llm/compaction-control.ts": 1,
  "src/core/llm/postmortem.ts": 1,
  "src/core/llm/tools/read-attachment.ts": 1,
  "src/core/llm/tools/session-search.ts": 1,
  "src/core/provider/ui-trajectory-provider.ts": 1,
  "src/core/session/tools.ts": 1,
  "src/core/storage/session-log-bridge.ts": 1,
  "src/core/storage/settings.ts": 1,
  "src/core/storage/v2-session.ts": 1,
  /**
   * P0-0（D1/E5/D11）：`store.forkSession` 是**契约允许的**无界同步读
   * （分叉的切片本身，必须读完整 DisplayView）。
   *
   * 注意：
   * - `src/core/storage/context-rollback.ts` 与 `src/core/session/fork-index.ts`
   *   不在这里 —— 它们是数据层实现，见 `DATA_LAYER_FILES`；
   * - `FullHistoryPanel` 也不在这里：它的数据源是外部传进来的列表，自己不读会话。
   */
  "src/core/store.ts": 1,
  "src/test/r3-snapshot-tests.ts": 1,
};

/**
 * 这些调用 = "必须有镜像驻留才能工作" ✗
 *
 * P0-0（D1/D11）：把 `listTimelineMessages(` / `listDisplayMessages(` 也纳进来。
 *
 * 为什么：这两个入口读的都是**整个会话**（含被压缩隐藏的行），比 `listMessages(`
 * 更重。原来它们不在名单里 ⇒ 把 `listMessages(` 换成 `listDisplayMessages(`
 * 就能**无声脱离**这道门 —— 那不是迁移，是绕门。纳入之后，每一处调用都在基线里
 * 显式列名（只允许真实需要的少量调用点，其余出现即红）。
 */
const FORBIDDEN = /readAll\(|listMessages\(|listDisplayMessages\(|listTimelineMessages\(|domainReadMany\(|domainReadOne\(/;

/**
 * **剥掉注释再扫**（第 150 波 ✓）。
 *
 * 为什么必须剥 ✗：注释里解释"这里原来用 `domainReadMany(...)` ✗"也会被算成依赖 ✗ ——
 * 实测就有一次：`maintenance.ts` 被记进"无界对象越界清单"，靠的**正是我刚写下的那句注释** ✗。
 * 反过来说：判断"代码依赖什么"必须**只看代码** ✓。
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/**
 * **无界对象**（第 146 波）：这些表**不许**经同步的领域读接口访问 ✗ ✓。
 *
 * 判据来自"它们会随用户使用无限增长" ✓：
 * 会话消息、会话事件、工具调用、遥测、审计、跨轮文件变更、笔记块（每行带 embedding ✓）。
 * 读它们必须走**按需查询**（`port.queryEvents/queryMessages` ✓）或**变更订阅** ✓ ——
 * 也就是 DSH 的模型 ✓（`session-query.zh.md`：「一次精确读取……而不是持续保留的订阅」✓）。
 *
 * 反过来 ✓：**不在这个集合里的表默认允许** ✓ —— 它们是"已声明的有界领域" ✓
 * （projects / goals / inbox / issues / squads / flashcards / settings ✓），
 * 把它们投影进内存**就是对的** ✓（DSH `storage-domain`：「读取同步取自经过校验的内存状态」✓）。
 */
const UNBOUNDED_TABLES = new Set([
  "messages",
  "session_events",
  "tool_calls",
  "telemetry_events",
  "storage_audit",
  "turn_file_changes",
  "notebook_chunks",
]);

/**
 * 解析同文件里的常量（`const TABLE = "goals"` ✓、`const A = B` ✓ 递归一层层跟 ✓）。
 * 解析不出来就返回 null ⇒ 记进 `UNRESOLVED_BASELINE` ✓（它也只许变小 ✓）。
 */
function resolveConst(text: string, name: string, depth = 0): string | null {
  if (depth > 4) return null;
  /**
   * ⚠️ 第 148 波：**只解析纯标识符** ✓ ——
   * 实参里可能是表达式（`foo()` / `(x as any).y` ✗），把它拼进正则会让分组错位 ✗
   * 甚至抛 TypeError ✓（实测就是这么崩的 ✗）。表达式一律算"解析不出来" ✓。
   */
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
  const m = text.match(new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*([^;\\n]+)`));
  if (!m) return null;
  const rhs = m[1].trim();
  const lit = rhs.match(/^["'`]([A-Za-z0-9_]+)["'`]$/);
  if (lit) return lit[1];
  const next = rhs.match(/^([A-Za-z_][A-Za-z0-9_]*)$/);
  if (next) return resolveConst(text, next[1], depth + 1);
  return null;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** 统计每个文件里这类调用的次数（不含数据层与测试 ✓） */
function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of walk("src")) {
    const rel = relative(process.cwd(), file).replace(/\\/g, "/");
    if (DATA_LAYER_FILES.has(rel)) continue;
    const text = stripComments(readFileSync(file, "utf8"));
    const n = (text.match(new RegExp(FORBIDDEN, "g")) ?? []).length;
    if (n > 0) counts[rel] = n;
  }
  return counts;
}

describe("第 144 波：数据层以外不许使用同步整表/整会话读（结构性边界）", () => {
  it("SYNC-1: **新文件**不许出现这类调用（这条拦住'将来又加一个镜像' ✗）", () => {
    const now = currentCounts();
    const newcomers = Object.keys(now).filter((f) => BASELINE[f] === undefined);
    expect(
      newcomers,
      `这些文件新增了对"同步整表/整会话读"的依赖 ✗ —— 它们必须有镜像驻留才能工作 ✓。\n` +
        `请改成按需查询（\`port.queryEvents/queryMessages\` 一类 ✓）或变更订阅 ✓，\n` +
        `而不是把它们加进基线 ✗（基线只能变小 ✓）：\n  ${newcomers.join("\n  ")}`,
    ).toEqual([]);
  });

  it("SYNC-2: 基线里的文件**不许增长**（迁移必须单调 ✓，不许来回反复 ✗）", () => {
    const now = currentCounts();
    const grown: string[] = [];
    for (const [file, base] of Object.entries(BASELINE)) {
      const n = now[file] ?? 0;
      if (n > base) grown.push(`${file}: ${base} → ${n}`);
    }
    expect(grown, `这些文件的依赖变多了 ✗（基线只能变小 ✓）：\n  ${grown.join("\n  ")}`).toEqual([]);
  });

  it("SYNC-3: 基线**必须与现状一致**（迁移完成一处就要如实收紧 ✓，免得基线变成一句空话 ✗）", () => {
    const now = currentCounts();
    const stale: string[] = [];
    for (const [file, base] of Object.entries(BASELINE)) {
      const n = now[file] ?? 0;
      if (n < base) stale.push(`${file}: 基线 ${base} → 现状 ${n}（请把基线改成 ${n}${n === 0 ? " 或删掉这一行" : ""}）`);
    }
    expect(
      stale,
      `迁移已经推进了，但基线还停在旧数字 ✗ —— 请如实收紧（这保证基线反映真实的剩余面 ✓）：\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("SYNC-5: **无界对象**不许经同步领域读接口访问（这一条按表名判 ✓，不是按函数名一刀切 ✗）", () => {
    /**
     * 第 146 波升级 ✓：`domainReadMany/One` 读**小域**（projects/goals/… ✓）是正当的领域投影 ✓，
     * 读**无界对象**（messages/session_events/telemetry_events/… ✗）才是错的 ✗。
     * 表名多半是文件里的常量（`const TABLE = "goals"` ✓）⇒ 这里解析同文件常量 ✓。
     */
    const offenders: string[] = [];
    for (const file of walk("src")) {
      const rel = relative(process.cwd(), file).replace(/\\/g, "/");
      if (DATA_LAYER_FILES.has(rel)) continue;
      const text = stripComments(readFileSync(file, "utf8"));
      for (const m of text.matchAll(/domainRead(?:Many|One)\b[^(]*\(\s*([^,)\n]+)/g)) {
        const raw = m[1].trim();
        const lit = raw.match(/^["'`]([A-Za-z0-9_]+)["'`]$/);
        const table = lit ? lit[1] : resolveConst(text, raw.replace(/!$/, ""));
        if (table && UNBOUNDED_TABLES.has(table)) {
          offenders.push(`${rel}: ${raw} → 表 ${table} ✗`);
        }
      }
    }
    /**
     * **迁移中的已知越界**（第 146 波实测 ✓）：只许变小 ✓，不许新增 ✓。
     *
     * ## ⚠️ 第 269 波：这份清单**已清空** ✓（用户报障的治本处置 ✓）
     *
     * 原来它**恰好**是三行 `file-change-storage.ts: TABLE → 表 turn_file_changes` ✗，
     * 而这三行就是用户第二次报障的那张表 ✓：
     * 「表 `turn_file_changes` 超过镜像上限 5000 行。该功能本次不可用」✗
     * （`docs/HANDOFF-NEXT-SESSION.md` §3 ✓）。
     *
     * 处置是**结构性退出镜像** ✗→✓（`DOMAIN_QUERY_ONLY_TABLES` ✓）
     * + **按需查询 + 有界一屏投影** ✓（`FileChangeStorage.loadBySession` ✓，
     * 判据 `TFC-1..8` ✓）⇒ 该文件再没有任何 `domainReadMany/One` ✓
     * ⇒ 越界清单归 **0** ✓（这正是这份清单存在的目的：**只许变小** ✓）。
     *
     * 剩下的两个已知面在**别的文件**里 ✓、且不在这份按表名判的清单里 ✗：
     * - `knowledge/storage.ts` 的 `T_CHUNKS`（= `notebook_chunks` ✓）——
     *   它现在**也不进镜像**了 ✓（同一个 `DOMAIN_QUERY_ONLY_TABLES` ✓），
     *   但那个文件里的 `domainReadMany` 调用点本身还没搬走 ✓（终局同样要归 0 ✓）；
     * - 遥测（`telemetry/telemetry.ts` ✓）：已有 `queryTelemetry` ✓，调用点搬迁同理 ✓。
     */
    expect(
      offenders.sort(),
      `已知越界清单必须**恰好**等于现状 ✓ —— 少了就请收紧这份清单 ✓，多了说明引入了新的无界同步读 ✗：\n` +
        `  现状：\n    ${offenders.join("\n    ") || "（无）"}`,
    ).toEqual([]);
  });

  it("SYNC-4: 基线总量有记录（终局目标 = 0 ✓，这个数字必须只降不升 ✓）", () => {
    const total = Object.values(BASELINE).reduce((a, b) => a + b, 0);
    expect(total, `当前剩余 ${total} 处（第 144 波按**与判据同一套扫描**测得的真实面 ✓）`).toBeLessThanOrEqual(132);
  });
});


