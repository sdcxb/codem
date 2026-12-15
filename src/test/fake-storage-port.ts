/**
 * 纯内存存储端口（测试基座，P5 第 10 段）
 *
 * ## 为什么需要它
 *
 * 删掉 L3 回退分支（22 个模块、约 150 处旧库句柄调用）的前置条件是：
 * **测试必须跑在端口上**，而不是跑在即将被删掉的旧引擎路径上。
 *
 * 否则会出现最坏的一种情况：测试全绿，但它们验证的是我们马上就要删掉的那条路，
 * 而生产走的是端口那条路 —— 这是"假传输掩盖真实契约"在存储层的版本。
 *
 * 第一版（只实现通用域 + 配置 + 只追加）跑全量套件的结果：**29 个文件 / 194 个用例失败**。
 * 而且它不是噪声 —— 失败集中在消息链路上，指向一个**真实的生产读写分裂**：
 * `createMessage` 把索引写发往 Rust，`getMessage` 却只读旧库。已修（见 message.ts）。
 * 这正是这个基座的价值：它逼出了回退分支一直在掩盖的东西。
 *
 * ## ⚠️ 就绪时机：**真端口是异步的**（A-7，第 20 轮）
 *
 * 真实端口（`rust-port.ts` 的 `RustDomainMirror` / `RustMessageMirror`）的
 * `ensureLoaded` 会发一次 **IPC**，所以"调用 `ensureLoaded`"与"`isReady` 为真"
 * 之间**隔着一段真实的时间** —— 这就是"加载窗口"。
 *
 * 本假端口默认**同步就绪**（`ensureLoaded` 立刻就绪）。这是刻意的取舍：
 * 5194 个既有用例都建立在"端口即时可用"之上，一次性改成异步会把基线整体打红，
 * 而那些用例验证的本来**不是**加载窗口的语义。
 *
 * 代价必须说清楚：**默认（同步）模式下，测试在结构上看不见"加载窗口"这一类缺陷**
 * （`domainWrite` 的首触必丢就是这一类，见 A-1）。所以：
 *
 * - 新增的、与"加载窗口 / 首触写 / 就绪时机"有关的用例**必须显式切到异步**：
 *   `createFakeStoragePort({ asyncLoad: true })` 或构造后 `port.__setAsyncLoad(true)`；
 * - 改动任何写/读路径的就绪判据时，顺手加一条异步模式用例 —— 否则修好的东西没人守。
 *
 * ## 它不是什么
 *
 * - **不是** wire 契约的替身：Rust 侧真实契约由 `cargo test` 的契约测试 + 真机验证守住。
 * - **不是**"让测试变绿"的开关：写穿失败会真抛、镜像未加载会如实 `isLoaded=false`，
 *   所以路由层与上报层的 bug 照样暴露。
 *
 * ## 命令清单的边界（L1 收尾，第 19 轮）
 *
 * 这里实现的命令名**逐一对照** `src-tauri/codem-db/src/lib.rs` 的 `COMMANDS`
 * （真引擎只认白名单里的名字，渲染侧发别的名字会拿到 `UNSUPPORTED`）。
 * 本文件早先还实现过两条**引擎里根本不存在**的命令（`crud.replace_table` /
 * `crud.delete_where`，是 `domain-store.ts` 的**审计标签**，没有任何调用点真的发它们）——
 * 那等于"假端口接受真引擎会拒绝的命令"，已删除。
 */

import type {
  Page,
  PageRequest,
  StorageAppendPort,
  StorageConfigPort,
  StorageEnginePort,
  StorageHealth,
  StoragePort,
  StorageDataPort,
} from "../core/storage/port";
// 运行时值（不是 type）：假端口要能抛出与真引擎同码的错误（`CONSTRAINT`），
// 否则"主键冲突"在测试里只能是一句普通 Error，`retryable` 分类会与真机分叉。
import { StorageError } from "../core/storage/port";

/**
 * 整会话耐久标记的 id 集合摘要（假端口的**本地**实现）。
 *
 * 刻意不从 `message.ts` import：那会给测试基座加一条"假端口 → 生产模块"的
 * 模块图边，改变既有用例的初始化顺序（实测会让 `message-port-coverage` 的
 * `vi.mock` 夹具失效）。算法与 `repo.rs::id_set_digest` /
 * `message.ts::logIdSetDigest` 逐字节一致，跨语言一致性由 Rust 用例的固定向量
 * 与 TS 用例 DGV-4 的同一组常量钉住；这里若漂移，DGV-1 的 `verified: true`
 * 会当场变红（不会静默通过）。
 */
function fakeIdSetDigest(ids: readonly string[]): { count: number; xor: string; sum: string } {
  const encoder = new TextEncoder();
  const OFFSET = 0xcbf29ce484222325n;
  const PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  let count = 0;
  let xor = 0n;
  let sum = 0n;
  for (const id of ids) {
    let h = OFFSET;
    for (const byte of encoder.encode(id)) {
      h ^= BigInt(byte);
      h = (h * PRIME) & MASK;
    }
    count += 1;
    xor ^= h;
    sum = (sum + h) & MASK;
  }
  return {
    count,
    xor: xor.toString(16).padStart(16, "0"),
    sum: sum.toString(16).padStart(16, "0"),
  };
}

type Row = Record<string, unknown>;

/** 深拷贝一行，避免测试之间通过引用串味（真实端口的行总是新对象） */
function cloneRow<T>(row: T): T {
  if (row === null || typeof row !== "object") return row;
  return JSON.parse(JSON.stringify(row)) as T;
}

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

/** 主键列名（upsert / delete 用） */
function primaryKeyOf(table: string): string {
  if (table === "settings") return "key";
  if (table === "recovery_data") return "session_id";
  if (table === "cost_records") return "id";
  if (table === "session_events") return "seq";
  return "id";
}

export interface FakeStoragePortOptions {
  /** 预置表数据（`表名 → 行数组`） */
  seed?: Record<string, Row[]>;
  /** 模拟落库失败（验证"写穿失败必须如实上报"的反向用例） */
  failWrites?: boolean;
  /**
   * **只让这些命令失败**（其余命令照常成功）。
   *
   * 为什么需要它（第 187 波 R1）：最危险的形态不是"全都写不进去"，而是
   * **数据写失败、而另一条写（迁移标记）成功** —— 磁盘上就变成「数据没落、标记落了」，
   * 下次启动直接 `ran:false`，旧作用域条目**永久**不注入。
   * `failWrites` 是全局开关，造不出这个组合；这里按命令名精确失败。
   */
  failCommands?: string[];
  /**
   * 这些表**永不就绪**：`isReady` 恒为 false。
   *
   * 用来模拟"端口在、但镜像没就绪"（加载中 / 超上限被拒 / LRU 逐出 / 被截断）——
   * 也就是 B0-1 里的 **B 态**。它是"必须由端口接手、不能回退旧库"那条规则的反向用例载体。
   */
  neverReady?: string[];
  /**
   * 配置面扩展域是否已预热（默认 `true`）。
   *
   * 真实端口 `RustDataPort.configDomain` 在 `open()` 里 `warmup()` 一次，之后 `read()`
   * 永远命中快照；未预热时 `read()` 返回 fallback 并留痕。设为 `false` 用来覆盖
   * "端口在、配置面还没预热"那条路径（`settings.ts` 的扩展域据此返回默认值）。
   */
  configWarmed?: boolean;
  /**
   * **设置面（`settings` 表）是否已预热**（默认 `true`）。
   *
   * 为什么默认是 `true`，以及为什么必须能设成 `false`（第 62 轮补的保真度缺口）：
   *
   * - 真端口的不变量是"**注册那一刻设置面已经预热完毕**"——`port.ts:280-284` 写明
   *   `RustStoragePort.start()` 先 `await config.warmup()` 再 `setStoragePort(port)`，
   *   所以"端口在"等价于"设置读得到"（默认 true 与生产同形）；
   * - 但假端口的 `config.get` 早先**根本不看 `configWarmed`**，直接查内存表 ——
   *   比实现**宽松**。于是"端口在、设置面还没预热"这个状态（此时真端口会返回兜底值
   *   并留痕，而**不是**"这个键不存在"）在测试里**造不出来**，
   *   而"把读失败当成没有数据"正是本仓库反复踩的那类缺陷。
   *   凭据解封的水合判据必须能挡住这个状态，所以这里补上开关（`credential-seal.test.ts` SEAL-12）。
   */
  settingsWarmed?: boolean;
  /**
   * "旧库里有多少条消息" —— 只用于 `migration.auto` 的测试双语义
   * （`self-heal` 的判据要求"旧库确有可恢复内容"才会恢复）。
   */
  legacyMessageRows?: number;
  /**
   * **异步就绪模式**（默认 `false`，A-7）。
   *
   * 打开后 `domains.ensureLoaded` 不再同步就绪，而是把"完成加载"排到下一个微任务，
   * 于是"调用 ensureLoaded"与"isReady 为真"之间真的存在一个窗口 —— 与真端口的
   * 异步 IPC 同形。**验证"加载窗口"语义的用例必须打开它**；
   * 既有用例默认保持同步（理由见文件头）。
   */
  asyncLoad?: boolean;
  /**
   * **这些表"正在加载、但最终加载失败"**（FIX-X，第 46 轮）。
   *
   * ## 为什么必须补这个状态（测试双不得比实现宽松）
   *
   * 真端口 `RustDomainMirror.ensureLoaded` 的 `.catch` 只做三件事：计数、
   * `onFailure(...)` 上报、`finally` 里 `loading.delete(table)` —— **它不置 `loaded`**。
   * 也就是说"加载失败"之后的准确状态是：
   *
   * - `isLoading(table)` → **false**（`finally` 已清掉）；`isReady` → false；`onLoaded` → **永不触发**。
   *
   * 而 `neverReady` 表达不了这个状态（它连"进过 loading"都没有，
   * `ensureLoaded` 一进门就 `return`）—— 于是"**排队排进去了、然后这张表再也没就绪**"
   * 这条路径在测试里**根本造不出来**，写队列的滞留缺陷（X-2）也就无从守起。
   *
   * 所以这里补一个独立状态：`ensureLoaded` 照常进入 `loading`（于是写路径会判定
   * "正在加载 → 排队"），随后**失败**：清掉 `loading`、**不回调**、此后 `isReady` 恒 false
   * （走 `neverReady` 那套判据，因为两者对调用方是同一个观测态）。
   */
  domainsFailLoading?: string[];
  /**
   * `storage.compact` 的测试双开关：**要模拟"真的回收了 N 字节"就设它**
   * （默认 `0` = `performed: false`，与真机小库的实际形态一致）。
   */
  compactReclaims?: number;
  /**
   * 是否让假端口支持 `messages.trim_session`（**默认 false**）。
   *
   * 默认关闭是刻意的：既有裁剪用例（`trim-bounded-batches` / `trim-hidden-marker` /
   * `trim-durable-mark` 等）钉的是**候选页循环**的契约 —— 它们必须继续走那条路径
   * （`trimIndexedMessages` 看到 `UNSUPPORTED` 会退回候选页），否则那一整批判据
   * 会被"换了一条实现"掩盖掉。要验证单语句批量路径的用例显式打开它。
   */
  supportTrimSession?: boolean;
  /**
   * `integrity_check` 的测试双开关：设成一段细节文本即表示**检查失败**
   * （用来验"页损坏 → 写索引重建标记 + 如实上报"那条路径）。
   */
  integrityFailure?: string;
}

export interface FakeStoragePort extends StoragePort {
  /** 直接读某张表的原始行（断言用） */
  __table(name: string): Row[];
  /** 端口记录到的落库失败次数 */
  __writeFailures(): number;
  /** 端口累计落库的写命令（断言"确实写穿了"，而不是只改了内存） */
  __writes(): Array<{ command: string; params?: Record<string, unknown> }>;
  /**
   * 某会话**当前**的耐久标记集合（断言用）。
   *
   * 为什么需要它（2026-12）：整会话摘要核验路径用**一条 SQL** 落标记，
   * 不再有逐批 `messages.mark_log_durable` 的 ids 参数可供"从写日志里反推"。
   * 只从 `__writes()` 数 id 会把新路径下的标记数看成 0（假红）。
   */
  __durable(sessionId: string): string[];
  /**
   * 运行期切换"异步就绪"（A-7）。
   *
   * 为什么要有 setter 而不只是构造参数：部分用例的形状是"先建端口 → 塞数据 →
   * 切模式 → 触发一次写"，构造参数在这一类里用不上。
   */
  __setAsyncLoad(on: boolean): void;
  /**
   * 直接往 `messages` 表塞行（测试前置用，**不**进 `__writes()`）。
   *
   * 等价于构造参数 `seed.messages`，但允许"先建端口再按用例造数据"；
   * 不走 `messages.create` 是因为那条写路径会触发 FTS / 计数等副作用，
   * 而只读命令（`turn_outline` / `page_after`）的判据不该依赖它们。
   */
  __seedMessages(rows: Row[]): void;
}

export function createFakeStoragePort(opts: FakeStoragePortOptions = {}): FakeStoragePort {
  // ===== 单一事实来源：按表存行 =====
  const tables = new Map<string, Row[]>();
  for (const [name, rows] of Object.entries(opts.seed ?? {})) {
    tables.set(name, rows.map(cloneRow));
  }
  const table = (name: string): Row[] => {
    let t = tables.get(name);
    if (!t) {
      t = [];
      tables.set(name, t);
    }
    return t;
  };

  const writeLog: Array<{ command: string; params?: Record<string, unknown> }> = [];
  let writeFailures = 0;
  /**
   * **全文索引的等价物**（第 45 轮线协议审计 P1-1 之后补的保真度缺口）。
   *
   * 为什么必须补：假端口原来对 `fts.upsert` 不做任何事（`persist` 末尾 `return 0`）、
   * 对 `fts.rebuild` 落到末尾的通用分支。于是：
   *   · "新消息进了全文索引"在测试里是**假成功**（一行都没进）；
   *   · `rebuildSessionFts` 的返回值恒为 `{0,0}`，而 `message-port-coverage.test.ts` 的 PC-6
   *     又把这个 0 断言成了**期望值** —— 也就是说"fts.rebuild 退化成恒 0"这件事
   *     CI 结构上不可能发现（真机上它意味着"搜索永远搜不到新消息"，而日志一声不响）。
   *
   * 结构：sessionId → (messageId → 索引里的正文)。字段名与 Rust 侧 `session_fts` 对齐。
   */
  const ftsIndex = new Map<string, Map<string, string>>();
  /**
   * **已经真的写过引擎**的行键（`table\u0000pk`）—— `crud.upsert` 的 `insert` 模式据此判主键冲突。
   *
   * 为什么要单独记一份：假端口的域镜像与"引擎"是**同一张内存表**，所以"表里有这一行"
   * 不能等价于"引擎里已经有这一行"（详见 `crud.upsert` 分支里那段说明）。
   */
  const writtenThrough = new Set<string>();
  const ftsOf = (sessionId: string): Map<string, string> => {
    let m = ftsIndex.get(sessionId);
    if (!m) {
      m = new Map();
      ftsIndex.set(sessionId, m);
    }
    return m;
  };
  /**
   * **权威日志耐久标记**（与 `repo.rs::message_log_durable` 同语义）。
   *
   * 只有出现在这里的 id 才是 `messages.trim_candidates` 的候选、`messages.trim` 才肯裁。
   * 老库（空集）= 耐久未知 ⇒ 候选为空 + `has_unmarked: true` ⇒ 裁剪推迟，绝不误删。
   */
  const durableIds = new Map<string, Set<string>>();
  const durableOf = (sessionId: string): Set<string> => {
    let s = durableIds.get(sessionId);
    if (!s) {
      s = new Set();
      durableIds.set(sessionId, s);
    }
    return s;
  };
  /** 本会话在索引里的全部 id（摘要核验与整会话标记都按集合语义用它） */
  const sessionMessageIds = (sessionId: string): string[] =>
    table("messages")
      .filter((r) => String(r.session_id) === sessionId)
      .map((r) => String(r.id));
  /** 全局事件 seq 水位（真实侧是 AUTOINCREMENT，这里用一个单调计数器等价替代） */
  let eventSeqWatermark = 0;
  const reportFakeFailure = (scope: string, e: unknown) => {
    writeFailures += 1;
    // 与产品一致：失败**不静默**（B 类假成功的反面），但也不打断调用方
    console.warn(`[fake-storage-port] ${scope} 落库失败：`, e);
  };

  /** 落库（写穿目标）：这里就是内存表本身 */
  function persist(command: string, params?: Record<string, unknown>): number {
    writeLog.push({ command, params });
    if (opts.failWrites || (opts.failCommands ?? []).includes(command)) {
      writeFailures += 1;
      throw new Error(`fake-port: 落库失败（${command}）`);
    }
    if (command === "crud.upsert") {
      const name = String(params?.table ?? "");
      const rows = (params?.rows as Row[] | undefined) ?? [];
      const replace = params?.mode === "replace";
      /**
       * 第 226 波：**`??` 改成 `||`** ✗→✓ —— 产品在 `crud.upsert` 里显式传 `primaryKey: ""`（空串 ✓），
       * 空串**不是 nullish** ✗ ⇒ `??` 保留空串 ⇒ `pk` 变空 ✗ ⇒ 该行**永远落不进假端口的表** ✗。
       * 实测链条：`crud.upsert` 到了 ✓、`removed=0` ✓、`表里现有id=[]` ✓ —— 全由这一处解释 ✓。
       * 用 `||` 让空串落到"按表名推断"的兜底 ✓（`notebook_chunks` ⇒ `"id"` ✓）。
       */
      const pk = String(params?.primaryKey || primaryKeyOf(name));
      const target = table(name);
      for (const row of rows) {
        const idx = target.findIndex((r) => r[pk] === row[pk]);
        const key = `${name}\u0000${String(row[pk])}`;
        /**
         * ⚠️ `mode !== "replace"` 是**裸 INSERT**，主键冲突必须**报错**（第 45 轮线协议审计 P2-1）。
         *
         * 真实现见 `crud.rs:518-527`：只有 `mode === "replace"` 才会走
         * "先 UPDATE 再 INSERT"，其余一律是 `INSERT INTO …` —— 同一主键写第二次会撞
         * `UNIQUE constraint failed`。
         *
         * 假端口原来把两种模式都当成 upsert（"有就合并、没有就插入"），于是
         * **"重放同一批行"在测试里永远成功、在真机上必然报错**。这不是理论问题：
         * `telemetry.ts` 的 `directWrite()` 探测就是"把同一批行再写一遍来观察错误码"，
         * 它传的正是 `mode: "insert"` —— 真机上每一次成功写入之后的那次探测都会撞主键，
         * 于是"写成功"被分类成"可重试失败"（详见该文件注释与同类遥测用例）。
         *
         * ### 判据是"**这一行是否已经真的写过引擎**"，而不是"表里有没有这一行"
         *
         * 这是必须说清的一点：假端口的域镜像是**同一张内存表**（`applyWrite` 直接把行放进去），
         * 所以"表里有这一行"可能只是镜像刚被更新，引擎那边其实还没有。
         * 若拿"表里有"当冲突条件，任何 `domainWrite`（默认 `mode: "insert"`）在镜像更新之后
         * 都会**假失败**（实测：每次 `session.fork` 都会打出
         * `[PersistFailure] session.fork 写盘失败 … UNIQUE constraint failed: sessions.id`，
         * 而行其实已经写进镜像了）。
         *
         * 所以这里只认 `writtenThrough`：**经 `crud.upsert` 成功写过一次**的行才算"引擎里已有"。
         * 已知的简化：**seed 出来的行**（代表"引擎里本来就有"）不在这个集合里，初次 INSERT 不会撞 ——
         * 这是留给基座的一条宽松处（收紧它会打红大量在旧模型下写成的用例），
         * 写在这里是为了让下一个读代码的人知道边界在哪。
         */
        if (idx >= 0 && !replace && writtenThrough.has(key)) {
          throw new StorageError("CONSTRAINT", `UNIQUE constraint failed: ${name}.${pk}`);
        }
        /*
         * ## 两种模式**都必须与引擎逐字对齐**（第 54 轮：这条差异造出过一个假缺陷）
         *
         * 真实现（`crud.rs:412-429`）：`mode: "replace"` **不是** `INSERT OR REPLACE`，
         * 而是"先 `UPDATE` 只写本次提供的列，0 行才 `INSERT`" —— 所以
         * **本次没提供的列保持原值**（引擎自己的用例就是这条判据：
         * `crud.rs::crud_upsert_replace_does_not_cascade_delete_children`，
         * 断言"只给 title 时 `project_id` 不能被清空"）。
         * 渲染侧的内存镜像同语义（`rust-port.ts:2063`：`{ ...list[i], ...row }`）。
         *
         * 假端口原来把 `replace` 写成**整行替换**（`cloneRow(row)`）—— 比引擎**更狠**。
         * 后果不是"更安全"，而是**凭空造出一个不存在的缺陷**：
         * `sessionToWire` 少写 `parent_id` 时，只有假端口会把它清成 NULL，真机上
         * 改名 / 置顶 / 排序都**不会**丢谱系。那一轮据此写了"改名会清空谱系"的结论、
         * 用例与注释（第 54 轮自查发现并撤回）。
         *
         * 教训与"假端口不能比真实现更宽松"是同一条的两面：**也不能更严格**。
         * 两边的差异只能来自"引擎有、假端口没有"的**真实机制**，不能来自解析实现时的想当然。
         */
        if (idx >= 0) target[idx] = { ...target[idx], ...cloneRow(row) };
        else target.push(cloneRow(row));
        writtenThrough.add(key);
      }
      return rows.length;
    }
    /*
     * `settings.set`：真引擎 `repo::settings_set` 是 `INSERT … ON CONFLICT(key) DO UPDATE`。
     *
     * ⚠️ 补它的理由（第 45 轮）：假端口原来对这条命令**什么都不做**（落到末尾 `return 0`），
     * 于是**任何"把状态写进 settings"的生产代码在测试里都静默不生效**。
     * 实测踩到：`self-heal` 的内容水位、完整性检查的节流时间戳都写不进去 ——
     * 于是"水位写下了没有""12 小时内不重复跑"这些契约在测试里根本验不了，
     * 而且用例红点看起来像被测代码的错（其实是基座缺了这条命令）。
     */
    if (command === "settings.set") {
      const key = String((params as { key?: unknown } | undefined)?.key ?? "");
      if (!key) throw new Error("fake-port: settings.set 需要 key");
      const value = String((params as { value?: unknown } | undefined)?.value ?? "");
      const target = table("settings");
      const idx = target.findIndex((r) => r.key === key);
      if (idx >= 0) target[idx] = { ...target[idx], value };
      else target.push({ key, value });
      return 1;
    }
    /**
     * 记忆域（配置面扩展域）的落库。**必须实现**（第 187 波）。
     *
     * 真引擎 `codem-db/src/config.rs::memory_set` 是一条单行 UPDATE（`memory` 表 `id='default'` 的
     * `content` 列）。假端口早先对这条命令**什么都不做**（落到末尾 `return 0`），于是：
     *   · "记忆写进了库"在测试里是**假成功**（表里一行都没变）；
     *   · 更关键的是，`memory.ts` 的"读失败时**绝不许覆盖**"这条判据**无法被钉子钉住** ——
     *     "旧字符串逐字仍在"在假端口上恒真（因为写根本不落表），判据会假绿。
     * 测试双不得比实现宽松：这里按同一语义落到 `memory` 表。
     */
    if (command === "memory.set") {
      const content = String((params as { content?: unknown } | undefined)?.content ?? "");
      const target = table("memory");
      const idx = target.findIndex((r) => r.id === "default");
      if (idx >= 0) target[idx] = { ...target[idx], content };
      else target.push({ id: "default", content });
      return 1;
    }
    if (command === "crud.delete") {
      const name = String(params?.table ?? "");
      const where = (params?.where as Record<string, unknown> | undefined) ?? {};
      const kept = table(name).filter((r) => !matches(r, where));
      const removed = table(name).length - kept.length;
      tables.set(name, kept);
      return removed;
    }
    /**
     * ⚠️ 第 72 轮审计：`feedback.set` 的处理器**已删除**，因为那条引擎命令本身已经删除
     * （渲染侧零调用者 + 5 列窄写会抹掉 `note` / `version`）。
     *
     * 保留它 = 假端口会继续"支持"一条真引擎不认识的命令 —— 测试双比实现**更宽**，
     * 正是本仓库明令禁止的方向（会让"写了却读不到"这类缺陷在测试基座里看不见）。
     * 现在 `message_feedback` 与其它域一样只走 `crud.upsert` / `crud.delete`。
     */
    /**
     * 索引写命令：真实 Rust 侧是单事务复合命令（主行 + 两个 JSON 列 + 整批替换 tool_calls）。
     * 这里按同一语义落到内存表：`messages` 存主行，`tool_calls` 整批替换。
     */
    if (command === "messages.upsert_index") {
      const p = (params ?? {}) as Row;
      const id = String(p.id ?? "");
      if (!id) throw new Error("fake-port: messages.upsert_index 缺少 id");
      const target = table("messages");
      const idx = target.findIndex((r) => r.id === id);
      const base = idx >= 0 ? target[idx] : {};
      const merged: Row = {
        ...base,
        id,
        session_id: String(p.session_id ?? base.session_id ?? ""),
        role: String(p.role ?? base.role ?? "user"),
        content: String(p.content ?? ""),
        reasoning: p.reasoning ?? null,
        timestamp: Number(p.timestamp ?? Date.now()),
        model: p.model ?? null,
        status: p.status ?? "done",
        hidden: Number(p.hidden ?? base.hidden ?? 0),
        generated_files: p.generated_files ?? null,
        retrieved_sources: p.retrieved_sources ?? null,
        /**
         * `metadata`：真引擎在 `messages.upsert_index` 的**两条分支**都写这一列
         * （`repo.rs` 的 insert 列出 `metadata`；update 分支是 `COALESCE(?13, metadata)`）。
         *
         * 假端口早先**没有**这一列 ⇒ 消息上的结构化事实（上下文检查点 epoch、
         * P1-4 群消息的 `metadata.groupMessage`）在测试里永远读不回来，
         * 「写了却读不到」这类缺陷于是**结构上不可见**（替身比实现更狭窄）。
         * 这里按 COALESCE 语义补上：`p.metadata` 为 null/undefined 时保留旧值。
         */
        metadata: p.metadata ?? base.metadata ?? null,
      };
      if (idx >= 0) target[idx] = merged;
      else target.push(merged);

      const calls = p.tool_calls as Row[] | undefined | null;
      if (calls !== undefined) {
        // null/undefined = 不动；数组 = 整批替换（与 Rust 侧一致）
        const kept = table("tool_calls").filter((r) => r.message_id !== id);
        tables.set("tool_calls", kept);
        if (Array.isArray(calls)) {
          for (const c of calls) table("tool_calls").push({ ...cloneRow(c), message_id: id });
        }
      }
      /**
       * 会话行的**活动时间**：与引擎同形（GAP-LIST `O-57`）。
       *
       * 真实现是 `repo.rs::touch_session_on_message_write`：消息写入的**同一个事务**里
       * `sessions.last_message_at = MAX(旧值, 这条消息的 timestamp)`（只增不减）。
       * 假端口原来完全不碰这一列 —— 那是"替身比实现更狭窄"，会让
       * "写完消息 ⇒ 侧栏顺序/活动时间跟着走"这类判据在 CI 里**结构上不可见**
       * （第 192 波那条教训：替身不同形 ⇒ 缺陷只在真机上出现）。
       *
       * ⚠️ 刻意**只补时间列，不补 `message_count`**：那一列的替身差异是**登记过的**
       * （见下面 `command()` 里 `messages.upsert_index` 的注释，`session-unread-count-visibility`
       * 的 UNREAD 家族正建立在"替身不维护计数"之上）。两列虽是同一条命令维护的，
       * 但改计数会同时改掉一批既有判据的前提 —— 那属于另一个波次要单独处理的事。
       */
      const sessRow = table("sessions").find((r) => r.id === merged.session_id);
      if (sessRow) {
        const ts = Number(merged.timestamp);
        if (Number.isFinite(ts)) {
          sessRow.last_message_at = Math.max(Number(sessRow.last_message_at ?? 0), ts);
        }
      }
      return 1;
    }
    /**
     * `attachments.update`：按 COALESCE 语义更新附件正文/预览（真 Rust 命令见
     * `codem-db/src/config.rs::attachments_update`）。假端口早先没实现它 →
     * "大附件外置后把标记写回库"这一步在测试里**静默丢行**（ATT-2 因此假红）。
     */
    if (command === "attachments.update") {
      const id = String(params?.id ?? "");
      const target = table("attachments");
      const idx = target.findIndex((r) => r.id === id);
      if (idx < 0) throw new Error(`fake-port: attachments 里没有 id=${id}`);
      const content = params?.content;
      const preview = params?.preview;
      target[idx] = {
        ...target[idx],
        content: content === undefined || content === null ? target[idx].content : content,
        preview: preview === undefined || preview === null ? target[idx].preview : preview,
      };
      return 1;
    }
    /**
     * `tool_calls.replace`：**整批替换**某条消息的工具调用（真 Rust 实现见
     * `codem-db/src/repo.rs::tool_calls_replace`，命令名在 `COMMANDS` 白名单里）。
     *
     * 为什么必须补齐（第 19 轮，L1 收尾）：
     *
     * 1. 产品的 `addToolCall` / `updateToolCall`（`message.ts`）走的就是它 ——
     *    假端口早先对这条命令**什么都不做**（`persist` 落到末尾 `return 0`），
     *    于是"工具调用写进了索引"在测试里是**假成功**：内存表里一行都没有；
     * 2. 配套的读命令 `tool_calls.list`（见 `command()`）正是从这张表读的 ——
     *    只补读不补写，假端口会自相矛盾（写完读不到），把产品路径引到"它坏了"的错觉上。
     *
     * 语义逐条对齐 Rust：目标消息**必须存在**（否则报 `not found`，绝不写孤儿行）；
     * 先删该消息的全部旧行，再整批插入（`tool_calls: []` = 清空）。
     */
    if (command === "tool_calls.replace") {
      const messageId = String(params?.message_id ?? "");
      if (!messageId) throw new Error("fake-port: tool_calls.replace 缺少 message_id");
      const calls = params?.tool_calls;
      if (!Array.isArray(calls)) throw new Error("fake-port: tool_calls.replace 的 tool_calls 必须是数组");
      if (!table("messages").some((r) => r.id === messageId)) {
        throw new Error(`fake-port: messages 里没有 id=${messageId}（不能写入孤儿工具调用）`);
      }
      tables.set(
        "tool_calls",
        table("tool_calls").filter((r) => r.message_id !== messageId),
      );
      for (const c of calls as Row[]) table("tool_calls").push({ ...cloneRow(c), message_id: messageId });
      return (calls as Row[]).length;
    }
    if (command === "messages.delete") {
      /*
       * 软删除（压缩走这条）：把 `hidden` 置 1；裁剪（`trim: true`）额外置 `trimmed = 1`。
       *
       * 为什么假端口必须实现它（第 39 轮）：Rust 侧 `messages_delete` 支持 `soft: true`，
       * 而假端口早先对这条命令**什么都不做** → 镜像里那些行仍是 `hidden=0` →
       * 读路径照常返回它们 → 一批"压缩后不该复活"的用例**假绿**
       * （掩盖了真实端口上的行为）。测试双不得比实现更宽松。
       *
       * `trim`（第 44 轮）必须逐字对齐真实现：真引擎写的是
       * `UPDATE messages SET hidden = 1, trimmed = 1` —— 因为它与"压缩隐藏"
       * （只设 hidden）**语义相反**（前者读路径要保留、后者要排除），
       * 而两者的区别是**库里的持久事实**。假端口若只设 `hidden`，
       * 那么"被裁的历史仍然读得到"这条不变量在测试里就永远测不出来。
       *
       * `soft` 未给或为 false 时按硬删除（与 Rust 侧默认一致）。
       */
      const ids = (params?.ids as string[] | undefined) ?? [];
      const trim = params?.trim === true;
      const soft = params?.soft === true || trim;
      const target = table("messages");
      let n = 0;
      for (const id of ids) {
        const idx = target.findIndex((r) => r.id === id);
        if (idx < 0) continue;
        if (soft) {
          target[idx] = trim
            ? { ...target[idx], hidden: 1, trimmed: 1 }
            : { ...target[idx], hidden: 1 };
        } else target.splice(idx, 1);
        n++;
      }
      return n;
    }
    /**
     * `messages.trim`（**写**命令，2026-12 引擎侧索引裁剪）。
     *
     * 与真实现（`repo.rs::messages_trim`）逐条对齐：
     * - 作用域是**单个会话**（`session_id`），不会误裁别的会话；
     * - 只把 `hidden = 0` 的行改成 `hidden = 1, trimmed = 1` ——
     *   已压缩（`hidden=1, trimmed=0`）的行**绝不能**被升级成裁剪（否则历史复活、压缩失效）；
     * - 行留在表里（软标记，`message_feedback` 外键目标）。
     *
     * 为什么假端口必须实现它：`trimIndexedMessages` 现在完全靠引擎算候选/写标记，
     * 假端口缺这条命令会让**整条裁剪在测试里不可达**（SLOG-4/5/6、TRIM-* 全都会变成
     * "未实现的命令"），那不是产品行为。
     */
    if (command === "messages.mark_log_durable") {
      const sid = String(params?.session_id ?? "");
      if (!sid) throw new Error("fake-port: messages.mark_log_durable 缺少 session_id");
      const ids = ((params?.ids as string[] | undefined) ?? []).map(String);
      if (ids.length === 0) throw new Error("fake-port: messages.mark_log_durable 的 ids 不能为空");
      const durable = durableOf(sid);
      // 先建本会话 id 集合：逐 id 做 `some()` 在 2 万行会话上是 O(n²)（会拖垮用例时限）
      const sessionIds = new Set(
        table("messages")
          .filter((r) => String(r.session_id) === sid)
          .map((r) => String(r.id)),
      );
      let marked = 0;
      for (const id of new Set(ids)) {
        // 只标记真实属于该会话、索引里存在的行（与 Rust 的 INSERT…SELECT 同语义）
        if (!sessionIds.has(id)) continue;
        if (durable.has(id)) continue;
        durable.add(id);
        marked++;
      }
      return marked;
    }
    /**
     * `messages.mark_log_durable_verified`（**写**，2026-12 整会话摘要核验）。
     *
     * 与 `repo.rs::messages_mark_log_durable_verified` 同语义：重算本会话 id 集合的
     * `(count, xor, sum)`，与入参**完全一致**才落标记（一条 `INSERT … SELECT` 的等价物），
     * 不一致**一行都不改**。
     *
     * 指纹与生产代码的 `logIdSetDigest` 逐字节一致（本文件顶部的 `fakeIdSetDigest`）：假端口的"假"只在表的形态上，不能在
     * 指纹算法上另写一套 —— 两边漂移只会表现为"永远 mismatch"，把批量路径
     * 测成假绿或假红。跨语言（TS/Rust）一致性由 Rust 用例里的固定向量钉住。
     */
    if (command === "messages.mark_log_durable_verified") {
      const sid = String(params?.session_id ?? "");
      if (!sid) throw new Error("fake-port: messages.mark_log_durable_verified 缺少 session_id");
      const ids = sessionMessageIds(sid);
      const digest = fakeIdSetDigest(ids);
      const verified =
        Number(params?.count) === digest.count &&
        String(params?.xor ?? "") === digest.xor &&
        String(params?.sum ?? "") === digest.sum;
      if (!verified) return 0;
      const durable = durableOf(sid);
      let marked = 0;
      for (const id of ids) {
        if (durable.has(id)) continue;
        durable.add(id);
        marked++;
      }
      return marked;
    }
    if (command === "messages.trim") {
      const sid = String(params?.session_id ?? "");
      if (!sid) throw new Error("fake-port: messages.trim 缺少 session_id");
      const ids = ((params?.ids as string[] | undefined) ?? []).map(String);
      if (ids.length === 0) throw new Error("fake-port: messages.trim 的 ids 不能为空");
      const target = table("messages");
      const durable = durableOf(sid);
      /**
       * id → 行下标：逐 id `findIndex` 在 2 万行会话上是 O(每批 × 全表)
       * （39 批 × 500 × 20k ≈ 4 亿次比较，测试会超时）。建一次映射即可。
       */
      const posOf = new Map<string, number>();
      for (let i = 0; i < target.length; i++) {
        if (String(target[i].session_id) !== sid) continue;
        posOf.set(String(target[i].id), i);
      }
      let hidden = 0;
      for (const id of new Set(ids)) {
        const idx = posOf.get(id);
        if (idx === undefined) continue;
        if (Number(target[idx].hidden ?? 0) !== 0) continue; // 已隐藏/已压缩：不动
        // 耐久闸门：未标记 = 耐久未知 ⇒ 拒绝裁（与 Rust 的 EXISTS 闸门一致）
        if (!durable.has(id)) continue;
        target[idx] = { ...target[idx], hidden: 1, trimmed: 1 };
        hidden++;
      }
      return hidden;
    }
    if (command === "messages.rebuild_index") {
      /**
       * ⚠️ 参数形状必须与**线上契约**一致（第 14 轮修正）：
       * `{ sessions: [{ id, messages: [...] }] }`（`repo.rs::messages_rebuild_index` 读的就是它），
       * 而这里原来只认 `{ rows: [...] }` —— 于是测试里"重建索引"根本没写进去，
       * `authority-first-storage` 的 AR-4 因此**假红**（产品真机上是对的）。
       * 同时保留对旧 `rows` 形状的兼容（早期用例可能仍在用）。
       */
      const p = (params ?? {}) as Row;
      const sessions = (p.sessions as Array<{ id?: string; messages?: Row[] }> | undefined) ?? [];
      const flat: Row[] =
        sessions.length > 0
          ? sessions.flatMap((s) => (s.messages ?? []).map((m) => ({ ...m, session_id: m.session_id ?? s.id })))
          : ((p.rows as Row[] | undefined) ?? []);
      const name = "messages";
      const target = table(name);
      const pk = "id";
      for (const row of flat) {
        const idx = target.findIndex((r) => r[pk] === row[pk]);
        /*
         * ⚠️ 必须**保留已有的 hidden**（第 40 轮修正）。
         *
         * Rust 侧 `messages_rebuild_index` 只把日志里的字段写回去，不会重置软删除状态；
         * 而日志本身**没有 hidden 语义**。早先这里直接用 `cloneRow(row)` **整行替换**，
         * 等于把 `hidden=1` 悄悄改回 0 —— 于是"压缩后重启又复活"
         * （CB-8/CB-9 那两个用例抓的就是这个）。
         */
        const hidden = idx >= 0 ? Number(target[idx].hidden ?? 0) : Number(row.hidden ?? 0);
        if (idx >= 0) target[idx] = { ...cloneRow(row), hidden };
        else target.push({ ...cloneRow(row), hidden });
      }
      // 会话行也要补（与 Rust 侧一致：先 upsert sessions 再写 messages，满足外键）
      for (const s of sessions) {
        if (!s.id) continue;
        const sessTarget = table("sessions");
        if (!sessTarget.some((r) => r.id === s.id)) {
          sessTarget.push({
            id: s.id,
            project_id: "",
            title: `会话 ${s.id}`,
            created_at: Number((s.messages?.[0] as Row | undefined)?.timestamp ?? 1),
            last_message_at: Number((s.messages?.[s.messages.length - 1] as Row | undefined)?.timestamp ?? 1),
            message_count: (s.messages ?? []).length,
            pinned: 0,
          });
        }
      }
      return flat.length;
    }
    /**
     * `fts.upsert`：把一条消息写进全文索引（真实现见 `migrate.rs::fts_upsert` /
     * `repo.rs` 的 `messages.upsert_index` 内的 FTS 维护）。
     *
     * 参数形状与线上契约对齐：`{ session_id, message_id, content }`。
     */
    if (command === "fts.upsert") {
      const sid = String(params?.session_id ?? "");
      const messageId = String(params?.message_id ?? "");
      if (!sid || !messageId) throw new Error("fake-port: fts.upsert 缺少 session_id/message_id");
      ftsOf(sid).set(messageId, String(params?.content ?? ""));
      return 1;
    }
    return 0;
  }

  // ===== 会话作用域镜像（messages / events / domains 共用这套语义）=====
  /**
   * 真实端口的"会话镜像"语义（`rust-port.ts` 的 `RustMessageMirror` / `RustEventMirror` /
   * `RustDomainMirror` 是同一个骨架）：
   * - `ensureLoaded(sid)` 触发异步拉取，拉到之前 `isLoaded=false` → 调用方继续走旧路径；
   * - 写入时 `applyWrite` 让镜像与刚写进 Rust 的行一致（避免"写完读不到"）。
   *
   * 内存端口里数据本来就在内存，所以这里**立即就绪** —— 语义等价于"Rust 已经持有这份数据"。
   */
  function sessionMirror(scope: string, sessionColumn: string) {
    const loaded = new Set<string>();
    /**
     * **哪些会话的镜像加载被上限截断**（按会话；第 184 波 S3）。
     * `truncatedAny` 保留旧的"全局"语义，只为兼容既有的 `__setTruncated(true)` 用法。
     */
    const truncatedSessions = new Set<string>();
    let truncatedAny = false;
    /** 正在加载的会话（`asyncLoad` 打开时的"加载窗口"） */
    const loadingSessions = new Set<string>();
    /** 加载窗口期内注册的回调：加载完成时**全部**触发（与域镜像同一条规则） */
    const pendingSessionCallbacks = new Map<string, Array<() => void>>();
    const rowsFor = (sid: string): Row[] => table(scope).filter((r) => r[sessionColumn] === sid);
    return {
      isLoaded: (sid: string) => loaded.has(sid),
      /**
       * 「**还没到**」这一态（第 49 轮补的保真度）。
       *
       * 真端口 `RustMessageMirror` 有 `isLoading`（内部 `loading` Map），
       * 被测代码用它把"加载中"与"读不到"分开 —— 假端口不暴露它的话，
       * 那个分支在测试里永远走不到（`isMessagesReadPending` 会退化成恒 false），
       * 于是"启动时误报读不到"这个缺陷在 CI 里不可见。
       */
      isLoading: (sid: string) => loadingSessions.has(sid),
      /**
       * **截断标记按会话**（第 184 波存储审计 S3）。
       *
       * 真端口原来是一个"全局且永不复位"的布尔：一个超大会话被截断之后，
       * 本进程内**所有**会话的索引读都被判为不可用（`listMessagesFromIndex` 一律空）。
       * 测试双必须同形，否则"一个会话截断波及其它会话"这个缺陷在 CI 里造不出来。
       */
      isTruncated: (sid: string) => truncatedSessions.has(sid) || truncatedAny,
      /**
       * 会话镜像的加载 —— **必须与域镜像一样尊重 `asyncLoad`**（第 44 轮补的保真度缺口）。
       *
       * ## 为什么这一条是"测试双比实现宽松"的典型
       *
       * 真端口的 `RustMessageMirror.ensureLoaded` 是**异步**的（内部 `loadSession`
       * 走 IPC 分页读）。而这里原来是无条件 `loaded.add(sid); onLoaded?.()` ——
       * 也就是**同步就绪**。后果：任何"先 `ensureLoaded()` 再在同一个同步 tick 里
       * 判 `isLoaded()`"的写法在测试里**永远是对的**，而真机上一律为 false。
       *
       * 实测代价：`trimIndexedMessages` 就是这样写的 —— 真机上**每个会话都被跳过**，
       * 索引裁剪这条维护步骤从未执行，而 CI 全绿。
       * （这正是 `trim-async-readiness.test.ts` 要守的东西；那个文件里有一条
       * `TRIM-ASYNC-3` 专门钉住"异步模式下同步判据必然为 false"这个前提。）
       *
       * 语义与域镜像逐条对齐：已就绪 → 立即回调；加载中 → 回调挂到在途那次加载上；
       * `asyncLoad` 关（默认）→ 同步就绪（保住既有基线）；开 → 排到下一个微任务。
       */
      ensureLoaded: (sid: string, onLoaded?: () => void) => {
        if (loaded.has(sid)) {
          onLoaded?.();
          return;
        }
        if (loadingSessions.has(sid)) {
          if (onLoaded) {
            const list = pendingSessionCallbacks.get(sid) ?? [];
            list.push(onLoaded);
            pendingSessionCallbacks.set(sid, list);
          }
          return;
        }
        if (!asyncLoad) {
          loaded.add(sid);
          onLoaded?.();
          return;
        }
        loadingSessions.add(sid);
        void Promise.resolve().then(() => {
          if (!loadingSessions.has(sid)) return;
          loadingSessions.delete(sid);
          loaded.add(sid);
          onLoaded?.();
          for (const cb of pendingSessionCallbacks.get(sid) ?? []) cb();
          pendingSessionCallbacks.delete(sid);
        });
      },
      list: (sid: string) => rowsFor(sid).map(cloneRow),
      count: (sid: string) => rowsFor(sid).length,
      byIdLookup: (id: string) => {
        const hit = table(scope).find((r) => r.id === id);
        return hit ? (cloneRow(hit) as any) : undefined;
      },
      /**
       * 只返回**上下文压缩隐藏**的 id（`hidden=1 && trimmed≠1`）—— 与真镜像逐字对齐。
       *
       * `hidden` 被两条语义相反的路径共用：压缩（读路径要排除）与索引裁剪
       * （读路径要**保留**，否则用户看不到自己的历史）。引擎把裁剪写成
       * `hidden=1, trimmed=1`，读路径据此区分；假端口若只认 `hidden`，
       * 就会把"被裁掉的历史"当成"已压缩"而从读集合里赶走 ——
       * 那正是 `session-jsonl-index.test.ts` 的 SLOG-6/SLOG-8 要守的东西
       * （实测：不区分时 12 条会变成 3 条）。
       */
      hiddenIds: (sid: string) =>
        new Set(
          rowsFor(sid)
            .filter((r) => Number(r.hidden ?? 0) === 1 && Number(r.trimmed ?? 0) !== 1)
            .map((r) => String(r.id)),
        ),
      /**
       * 索引裁剪的镜像同步（第 44 轮）：**改标记而不是移除行**。
       *
       * 真引擎只把行改成 `hidden = 1, trimmed = 1`（行还在库里，`message_feedback`
       * 的外键目标必须留着）；镜像若把行删掉就比引擎"更狠"，下一次整会话加载两边不一致。
       */
      applyTrim: (sid: string, ids: string[]) => {
        const wanted = new Set(ids);
        const target = table(scope);
        for (const r of target) {
          if (r[sessionColumn] === sid && wanted.has(String(r.id))) {
            r.hidden = 1;
            r.trimmed = 1;
          }
        }
      },
      applyWrite: (row: Row) => {
        const pk = primaryKeyOf(scope);
        const target = table(scope);
        const idx = target.findIndex((r) => r[pk] === row[pk]);
        /*
         * 同样按"未提供 = 保留已有值"合并（A-3/A-7）。
         *
         * `writeIndexViaRust` 不传 `hidden`（流式更新不该碰软删除状态），
         * 若这里把 `hidden: undefined` 展开进去，就等于"每次更新都把已压缩的消息复活" ——
         * 真实端口早先正是这么错的，而假端口当时是"合并进共享表、恰好保住了 hidden"，
         * 于是那个缺陷在测试里看不见（测试双比实现宽松的典型形态）。
         */
        const patch: Row = {};
        for (const [k, v] of Object.entries(row)) {
          if (v === undefined) continue;
          patch[k] = v;
        }
        if (idx >= 0) target[idx] = { ...target[idx], ...cloneRow(patch) };
        else target.push(cloneRow(patch));
        /*
         * ⚠️ **不要**在这里把会话标记为已加载（第 39 轮修正）。
         *
         * 真实端口（`RustMessageMirror.applyWrite`）只把行写进 `byId`，
         * 并**不**把会话加入 `loaded` —— "已加载"只由 `loadSession` 完成时设置。
         * 假端口早先顺手 `loaded.add(...)`，等于谎报"这个会话的镜像已完整"，
         * 于是 `isLoaded` 撒谎 → 读路径基于不完整集合做 hidden 判定，
         * 掩盖了"会话尚未加载"这一真实状态，让一批压缩用例假绿。
         * 这里只写行：与真实端口保持一致（测试双不得比实现更宽松）。
         */
      },
      removeByIds: (sid: string, ids: string[]) => {
        const set = new Set(ids);
        tables.set(
          scope,
          table(scope).filter((r) => !set.has(String(r.id))),
        );
      },
      /** 供 `applyMessageWrite` / `applyEventWrite` 这类按行同步的入口使用 */
      __markLoaded: (sid: string) => loaded.add(sid),
      /**
       * 测试用：标记某会话（或"所有会话"）的镜像加载被截断。
       *
       * 不传 `sid` 时按**全局**语义处理（只为兼容旧用法）；新用例必须传 `sid` ——
       * 否则就造不出"一个会话截断不该波及其它会话"这条判据。
       */
      __setTruncated: (v: boolean, sid?: string) => {
        if (sid === undefined) {
          truncatedAny = v;
          return;
        }
        if (v) truncatedSessions.add(sid);
        else truncatedSessions.delete(sid);
      },
    };
  }

  const messages = sessionMirror("messages", "session_id");
  const eventsBase = sessionMirror("session_events", "session_id");

  /**
   * 事件镜像（对齐 `rust-port.ts` 的 `RustEventMirror`）。
   *
   * 它比消息镜像多三件事，缺了任何一件 `EventLog` 就会在运行时炸
   * （这正是第一版基座漏掉的：端口只暴露了 `ensureLoaded`，产品探测到 `events`
   * 存在就整体切过来，然后在 `readAll` / `appendLocal` 上抛 TypeError）：
   * - `readAll` / `readFrom` / `readRange` / `latestSeq`（事件是按 seq 区间读的）；
   * - `appendLocal`：**本地占位 seq**（真实 seq 是全局 AUTOINCREMENT，本地预知不了），
   *   先给一个远大于真实水位的占位保证镜像内相对顺序，落库后由引擎回传真实 seq 修正；
   * - `replaceSession`：整会话重放（快照压缩用）。
   */
  /**
   * 事件行的真实列名是 `event_type`（不是 `type`）、主键是 `seq`（不是 `id`）——
   * 这里必须按**真实列名**映射，否则镜像读出来的 `type` 全是空串，
   * 于是 `session_meta` 保不住、`session_snapshot` 也认不出来。
   */
  const asEvent = (r: Row) => ({
    seq: Number(r.seq ?? 0),
    sessionId: String(r.session_id ?? r.sessionId ?? ""),
    type: String(r.event_type ?? r.type ?? ""),
    payload: typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload ?? {}),
    timestamp: Number(r.timestamp ?? 0),
  });
  const eventRows = (sid: string) => table("session_events").filter((r) => r.session_id === sid);
  const eventsSorted = (sid: string) => eventRows(sid).map(asEvent).sort((a, b) => a.seq - b.seq);

  const events = {
    isLoaded: eventsBase.isLoaded,
    isTruncated: eventsBase.isTruncated,
    ensureLoaded: eventsBase.ensureLoaded,
    count: (sid: string) => eventsSorted(sid).length,
    readAll: (sid: string) => eventsSorted(sid),
    readFrom: (sid: string, from: number) => eventsSorted(sid).filter((e) => e.seq >= from),
    readRange: (sid: string, from: number, to: number) =>
      eventsSorted(sid).filter((e) => e.seq >= from && e.seq <= to),
    latestSeq: (sid: string) => {
      const list = eventsSorted(sid);
      return list.length ? list[list.length - 1].seq : 0;
    },
    sessions: () => [...new Set(table("session_events").map((r) => String(r.session_id ?? "")))],
    appendLocal: (sid: string, type: string, payload: string, timestamp: number) => {
      /**
       * ⚠️ 与真实端口的**唯一刻意差异**：这里直接分配**真实的、从 1 递增的 seq**，
       * 而不是 `MAX_SAFE_INTEGER` 附近的占位值。
       *
       * 理由：真实端口的占位是"IPC 往返期间同步返回"的无奈之举（`seq` 是全局
       * AUTOINCREMENT，本地预知不了），测试环境里这个往返是同步完成的，没有窗口 ——
       * 用占位值只会让"seq 从 1 连续递增"这类断言失去意义（断言变成在验证占位机制）。
       * 落库时 `appendEventAsync` 会拿同一个 seq 对账，语义等价。
       */
      const list = eventsSorted(sid);
      const last = list.length ? list[list.length - 1].seq : 0;
      const seq = last + 1;
      table("session_events").push({
        seq,
        session_id: sid,
        event_type: type,
        payload,
        timestamp,
      });
      eventsBase.__markLoaded(sid);
      return { seq };
    },
    reconcile: (sid: string, placeholderSeq: number, realSeq: number) => {
      const hit = table("session_events").find(
        (r) => r.session_id === sid && Number(r.seq) === placeholderSeq,
      );
      if (hit) hit.seq = realSeq;
    },
    replaceSession: (sid: string, list: Array<Row>) => {
      tables.set(
        "session_events",
        table("session_events").filter((r) => r.session_id !== sid),
      );
      for (const e of list) {
        table("session_events").push({
          seq: Number(e.seq ?? 0),
          session_id: String(e.sessionId ?? e.session_id ?? sid),
          event_type: String(e.event_type ?? e.type ?? ""),
          payload: typeof e.payload === "string" ? e.payload : JSON.stringify(e.payload ?? {}),
          timestamp: Number(e.timestamp ?? 0),
        });
      }
      eventsBase.__markLoaded(sid);
    },
  };

  // ===== 配置面（同步读 + 写穿）=====
  const configMemory = new Map<string, unknown>();
  /**
   * 默认 `true`，且就地加载一次种子行 —— 与真端口注册时的不变量同形
   * （`port.ts:280-284`：先 `await config.warmup()`，再 `setStoragePort(port)`）。
   */
  let configWarmed = opts.settingsWarmed ?? true;
  if (configWarmed) {
    for (const row of table("settings")) configMemory.set(String(row.key), row.value);
  }
  let pendingWrites = 0;
  let configFailures = 0;
  /**
   * 写入尝试的可观测计数（2026-10-16 加，供"启动期不许写存储"的判据用）。
   *
   * `writes`：真的写进内存镜像的次数；`blockedWrites`：**未预热时被拒的写入尝试**次数。
   *
   * 为什么需要它：`failures` 是读/写混在一起的（未预热读也会 +1），
   * 而"启动期抢写设置"这类缺陷只能靠**写**的那一半分辨 —— 混在一起时判据分不清
   * "某个 provider 在 apply 期读了一次设置"（安全，返回兜底）与
   * "它在 apply 期写了一次设置"（危险：真机上必失败、用户设置永远存不下来）。
   */
  let configWrites = 0;
  let configBlockedWrites = 0;

  const config: StorageConfigPort = {
    async warmup() {
      configMemory.clear();
      for (const row of table("settings")) configMemory.set(String(row.key), row.value);
      configWarmed = true;
      return configMemory.size;
    },
    get<T>(key: string, fallback: T): T {
      /**
       * 未预热 ⇒ 返回兜底**并留痕**，绝不假装"这个键不存在"。
       * 与实现一致（`rust-port.ts:762-771` 的 `UNAVAILABLE: 配置面尚未预热`）。
       */
      if (!configWarmed) {
        configFailures += 1;
        return fallback;
      }
      if (!configMemory.has(key)) return fallback;
      return configMemory.get(key) as T;
    },
    set(key: string, value: unknown) {
      /**
       * ★ 第 185 波（复审 I-5）：**未预热拒写** —— 与真端口同形
       * （`rust-port.ts:859-867`：`if (!this.warmed) { failures++; onFailure(...); return; }`）。
       *
       * 改前这里无条件写内存 + 发 `crud.upsert`：于是 `settingsWarmed:false` 时迁移
       * （`migration.ts` 的「复制到新键 → 确认成功 → 删源键」）在替身上返回 `true` ⇒ **删源键**，
       * 在真端口返回 `false` ⇒ **保留源键** —— 判据跑的是与生产**相反**的行为，
       * S4 那条"复制没成功就不许删源"的数据丢失防线等于没被钉住。
       *
       * 内存镜像也不动（与真端口一致）：否则界面上"看起来保存了"、磁盘上却是空的。
       */
      if (!configWarmed) {
        configFailures += 1;
        configBlockedWrites += 1;
        return;
      }
      configMemory.set(key, value);
      configWrites += 1;
      pendingWrites += 1;
      try {
        persist("crud.upsert", {
          table: "settings",
          mode: "replace",
          primaryKey: "key",
          rows: [{ key, value, updated_at: Date.now() }],
        });
      } catch (e) {
        configFailures += 1;
        throw e;
      } finally {
        pendingWrites -= 1;
      }
    },
    /**
     * **确认式写入**（第 184 波存储审计 S4 的测试双）。
     *
     * 真端口等的是引擎对 `settings.set` 的确认；这里 `persist` 是同步的（内存表就是"引擎"），
     * 但它**会真的抛**（`failWrites` / 注入失败），所以"复制失败 ⇒ 源键必须还在"
     * 这条契约在测试里是可造、可断言的。失败返回 false（不抛）——
     * 与真端口的契约一致：调用方拿返回值判断，而不是靠异常。
     *
     * ★ 第 185 波（复审 I-5）：**未预热返回 false**（真端口 `rust-port.ts:926-934` 同形）——
     * 见上面 `set` 的长注释（这正是 S4 防线在 CI 里"绿"而在真机"红"的那条偏差）。
     */
    async setConfirmed(key: string, value: unknown): Promise<boolean> {
      if (!configWarmed) {
        configFailures += 1;
        configBlockedWrites += 1;
        return false;
      }
      try {
        config.set(key, value);
        return true;
      } catch {
        return false;
      }
    },
    remove(key: string) {
      // 计数与"未预热拒写"同形语义：未预热时真端口不会真的落库，这里如实记成 blocked
      if (!configWarmed) configBlockedWrites += 1;
      else configWrites += 1;
      configMemory.delete(key);
      pendingWrites += 1;
      try {
        persist("crud.delete", { table: "settings", where: { key } });
      } catch (e) {
        configFailures += 1;
        throw e;
      } finally {
        pendingWrites -= 1;
      }
    },
    stats() {
      return {
        warmed: configWarmed,
        keys: configMemory.size,
        pendingWrites,
        failures: configFailures,
        writes: configWrites,
        blockedWrites: configBlockedWrites,
      };
    },
  };

  // ===== 只追加面 =====
  const appendStats = { pending: 0, dropped: 0, failures: 0 };
  const append: StorageAppendPort = {
    append(stream: string, record: Record<string, unknown>) {
      try {
        persist("append", { stream, record });
        table(stream).push(cloneRow(record));
        return true;
      } catch {
        appendStats.failures += 1;
        return false;
      }
    },
    async flush() {
      appendStats.pending = 0;
    },
    stats() {
      return { ...appendStats };
    },
  };

  // ===== 数据面 =====
  /**
   * `execute` 的入口：真端口里 `execute` 与 `command` 是**同一条 dispatch**
   * （差别只在返回值的整形），而假端口的额外能力都实现在 `persist()` 里 ——
   * 所以这里保持"转发到 persist"这一层，不做别的事。
   */
  function writeCommand(command: string, params?: Record<string, unknown>): number {
    return persist(command, params);
  }

  /**
   * **接收者检查**（判据 `INDEX-CALL-1`，第 192 波真机回归的产物）。
   *
   * ## 为什么假端口必须自己"挑剔"这件事
   *
   * 真端口 `RustDataPort.command/execute` 的第一句是 `this.traceDestructive(...)` ——
   * 也就是说**它们依赖 `this`**。而假端口的方法是普通闭包转发，拆出来调用毫无问题。
   * 于是「把方法拆进变量再脱离对象调用」这个形态在测试里**完全正常、在真机上必然抛**：
   * 装机版 1.16.300 实测——每条消息的查询索引写入都抛
   * `Cannot read properties of undefined (reading 'traceDestructive')`（13 条 console error +
   * 用户可见的「数据保存失败」横幅），而全量单测 7882 条全绿。
   *
   * 这与文件头那条纪律是同一条：**测试双不得比实现宽松**。
   * 现在两边都如实：拆出来调用 ⇒ 当场 TypeError（而不是"悄悄成功了"）。
   */
  const assertBoundToData = (self: unknown, method: string): void => {
    if (self !== data) {
      throw new TypeError(
        `fake-port: data.${method} 必须带着端口对象调用（\`this\` 丢了）—— 真端口在这里会抛 ` +
          `"Cannot read properties of undefined (reading 'traceDestructive')"`,
      );
    }
  };

  const data: StorageDataPort = {
    async query<T>(command: string, params?: Record<string, unknown>, page?: PageRequest): Promise<Page<T>> {
      /**
       * `messages.count`：真引擎返回 `{count, total, visible, hidden}`（见 `repo.rs::messages_count`）。
       *
       * 为什么必须**在通用分支之前**实现（第 44 轮实测踩到）：
       * 通用分支用 `params.table ?? command.split("_")[0]` 猜表名，而这条命令的名字里
       * **没有下划线**（`messages.count`），于是 `split("_")[0]` 原样返回 `"messages.count"` ——
       * 表名不存在 → 命中空表 → `total` 恒为 **0**。
       * 后果不是"读不到"，而是 `maintenance.ts` 的会话计数对账会把
       * `sessions.message_count` **写成 0**（真值 5、写成 0），也就是"测试里看起来跑了、实际写坏数据"。
       * 这正是本仓库反复消灭的那类偏差：测试双必须与实现同语义，而不是"能跑就行"。
       */
      if (command === "messages.count") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.count 缺少 session_id");
        const all = table("messages").filter((r) => r.session_id === sid);
        const visible = all.filter((r) => Number(r.hidden ?? 0) === 0).length;
        return {
          count: all.length,
          total: all.length,
          visible,
          hidden: all.length - visible,
        } as unknown as Page<T>;
      }
      const name = String(params?.table ?? command.split("_")[0] ?? "");
      let rows = table(name).map(cloneRow) as T[];
      const where = params?.where as Record<string, unknown> | undefined;
      if (where) rows = rows.filter((r) => matches(r as Row, where)) as T[];
      /**
       * `columns` 参数必须**真的生效**（第 20 轮）。
       *
       * 真引擎的 `crud.list` 支持"只取指定列"，并在引擎侧核对列名
       * （`crud.rs::check_columns`，列不存在直接报错）。假端口早先**忽略这个参数** ——
       * 于是"按需只取某一列"（`file-change-tracker.ts::fetchPatchById` 取 `patch` 正文）
       * 在测试里看起来也对（整行返回、字段都在），而真机上"忘了传 columns"
       * 或"列名拼错"都不会被发现。测试双不得比实现宽松。
       */
      const columns = params?.columns;
      if (Array.isArray(columns) && columns.length > 0) {
        const wanted = columns.map(String);
        rows = rows.map((r) => {
          const src = r as Row;
          const picked: Row = {};
          for (const c of wanted) if (c in src) picked[c] = src[c];
          return picked as T;
        });
      }
      const total = rows.length;
      const limit = page?.limit ?? total;
      const offset = page?.offset ?? 0;
      return { items: rows.slice(offset, offset + limit), total, limit, offset };
    },
    async write(commands) {
      let written = 0;
      for (const c of commands) written += writeCommand(c.command, c.params);
      return { written };
    },
    async execute(command: string, params?: Record<string, unknown>) {
      // `INDEX-CALL-1`：与真端口同形 —— 拆出来调用必须当场失败，不许"悄悄成功"
      assertBoundToData(this, "execute");
      /*
       * ⚠️ **落库失败必须 reject，不能"记账 + 返回 {written:0}"**（第 20 轮修正）。
       *
       * 真端口的 `RustDataPort.execute` 在引擎报错时是 **reject**（`call()` 里
       * `unwrap` 直接抛）—— 而这里早先 catch 掉自己抛的错、只把计数加一就返回，
       * 于是"写穿失败"在测试里**永远走不到调用方的 `.catch`**：
       * 上报通道、重试、以及"失败要如实上报"这条纪律全都没有被真正执行过。
       * 测试双比实现宽松，正是本仓库一直在消灭的那类偏差。
       *
       * `writeFailures` 计数保留（既有用例用它断言"失败被记账"）。
       *
       * 第 45 轮：`settings.set` 改走 `writeCommand`（与 `command` 分支共用同一个实现）——
       * 真端口里 `execute` 与 `command` **是同一条 dispatch**，差别只在返回值的整形。
       * 假端口原来 `settings.set` 落到末尾的通用 `persist`（不动任何表），
       * 于是"把状态写进 settings"的生产代码在测试里**静默不生效**：
       * 实测踩到完整性检查的节流时间戳写不进去。
       */
      return { written: writeCommand(command, params) };
    },
    /**
     * **结构化命令**（与真实 `RustDataPort.command` 对应）。
     *
     * 假端口早先没有这个方法 —— 而产品代码里
     * `self-heal.ts` / `bootstrap.ts` / `session-log-bridge.ts` 都用它读**结构化结果**
     * （`crud.count` 的行数、`migration.auto` 的 per_table）。
     * 缺了它，那些调用在测试里只会走"能力缺失 → 返回 null"的分支，
     * 于是"自检判据"这条最关键的逻辑**在测试基座里从来没有被真正执行过**。
     */
    async command<T = Record<string, unknown>>(command: string, params?: Record<string, unknown>): Promise<T> {
      // `INDEX-CALL-1`：真端口的这一句就是 `this.traceDestructive(...)` ⇒ 接收者必须是端口对象
      assertBoundToData(this, "command");
      /**
       * `tool_calls.list`：**读**命令（真实现见 `codem-db/src/repo.rs::tool_calls_list`）。
       *
       * 必须补它的理由（第 19 轮，L1 收尾的"最后一处噪音"）：产品的
       * `warmToolCalls`（`message.ts`）用 `command`（而不是 `execute`）读工具调用 ——
       * 因为 `execute` 会把结果压成 `{written}`，永远拿不到 `items`（第 14 轮踩过）。
       * 而假端口早先对这条命令落到末尾的 `throw 未实现的命令` → 每次读工具调用都产出一批
       * "未实现的命令 tool_calls.list" 噪音，且**预热恒失败**（缓存永远空）——
       * 测试里看到的"读完读不到"是基座缺陷，不是产品行为。
       *
       * 返回形状与 Rust 逐字对齐：`{ items, has_more, next_cursor }`，items 按 `id ASC`
       * 稳定排序（`repo.rs` 的 `ORDER BY id ASC`）。
       *
       * ⚠️ 这是**读**命令：刻意不写 `writeLog`（否则 `__writes()` 会混进读调用，
       * 而它是"确实写穿了"的判据）。
       */
      /**
       * `messages.trim_candidates`（2026-12：索引裁剪的**读**侧，O(page) 候选）。
       *
       * 与 `repo.rs::messages_trim_candidates` 逐条对齐：
       * - 候选 = "比第 `keep` 新的**可见**行更旧"的行（`hidden = 0` 且 `trimmed ≠ 1`）；
       * - 时间升序、keyset 游标 `(timestamp, id) > (after_timestamp, after_id)`；
       * - `with_total` 为真时 `total` 是整会话剩余候选数，否则明确为 `null`；
       * - 每行只有 id/timestamp（没有正文）。
       *
       * 这是**读**命令：不写 `writeLog`（`__writes()` 只该出现真实写命令）。
       */
      if (command === "messages.trim_candidates") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.trim_candidates 缺少 session_id");
        const keepRaw = Number(params?.keep ?? 0);
        if (!Number.isFinite(keepRaw) || keepRaw < 0) {
          throw new Error("fake-port: messages.trim_candidates 的 keep 必须 ≥ 0");
        }
        const keep = Math.floor(keepRaw);
        const limitRaw = Number(params?.limit ?? 0);
        if (!Number.isFinite(limitRaw) || limitRaw <= 0) {
          throw new Error("fake-port: messages.trim_candidates 的 limit 必须是正整数");
        }
        const limit = Math.min(Math.floor(limitRaw), 500);
        const withTotal = params?.with_total !== false;
        const hasCursor =
          params?.after_timestamp !== undefined || params?.after_id !== undefined;
        if (
          hasCursor &&
          (params?.after_timestamp === undefined || params?.after_id === undefined)
        ) {
          throw new Error(
            "fake-port: 裁剪游标必须同时给 after_timestamp 与 after_id",
          );
        }
        const afterTs = hasCursor ? Number(params?.after_timestamp) : null;
        const afterId = hasCursor ? String(params?.after_id) : null;
        const cmp = (a: Row, b: Row): number => {
          const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
          if (dt !== 0) return dt;
          const ai = String(a.id ?? "");
          const bi = String(b.id ?? "");
          return ai < bi ? -1 : ai > bi ? 1 : 0;
        };
        const durable = durableOf(sid);
        const visibleAll = table("messages")
          .filter(
            (r) =>
              String(r.session_id) === sid &&
              Number(r.hidden ?? 0) === 0 &&
              Number(r.trimmed ?? 0) !== 1,
          )
          .map(cloneRow)
          .sort(cmp);
        /**
         * 保留窗口的边界 = 第 keep 新的**可见**行（**不过滤耐久**）。
         *
         * ⚠️ 必须与 Rust 同序：`cutoff` 子查询只看 `hidden=0`，耐久只筛候选。
         * 先按耐久过滤再取窗口会让"最新 keep 条恰好未标记"时把**更旧已标记**的行
         * 也一起排除（少数一条都裁不了），那是假端口的语义偏差。
         */
        let candidates: Row[];
        if (keep === 0) {
          candidates = visibleAll.slice();
        } else if (visibleAll.length <= keep) {
          candidates = [];
        } else {
          const cutoff = visibleAll[visibleAll.length - keep];
          candidates = visibleAll.filter((r) => cmp(r, cutoff) < 0);
        }
        // 耐久闸门：只有已标记的行才是候选（未标记 = 耐久未知 ⇒ 推迟）
        candidates = candidates.filter((r) => durable.has(String(r.id)));
        if (afterTs !== null && afterId !== null) {
          candidates = candidates.filter((r) => {
            const ts = Number(r.timestamp ?? 0);
            const id = String(r.id ?? "");
            return ts > afterTs || (ts === afterTs && id > afterId);
          });
        }
        const total = withTotal ? candidates.length : null;
        const items = candidates.slice(0, limit).map((r) => ({
          id: String(r.id),
          timestamp: Number(r.timestamp ?? 0),
        }));
        /**
         * 空页时如实回报"是否有**未标记**的候选被耐久闸门挡住"（老库 = 推迟，不是 0 条）。
         * 与 Rust 的 `has_unmarked` 同口径：只在空页时探测。
         */
        const hasUnmarked =
          items.length === 0 &&
          visibleAll.some((r) => !durable.has(String(r.id)));
        return {
          items,
          has_more: candidates.length > limit,
          total,
          has_unmarked: hasUnmarked,
        } as unknown as T;
      }
      /**
       * `events.page`（2026-12：事件读的有界形态）—— 与 Rust `repo.rs::events_page` 逐条对齐：
       * - `after_seq` **开区间**游标（`seq > after`），页内按 seq 升序；
       * - `limit` 严格 1..=500（不静默夹取：游标推进依赖两边对页大小有同一个数）；
       * - `has_more` 由候选总量判、`next_after_seq` 是本页最后一行的 seq；
       * - `total` 是**整会话**行数（不随游标变化）。
       *
       * 这是**读**命令：不写 `writeLog`。
       */
      if (command === "events.page") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: events.page 缺少 session_id");
        const rawLimit = Number(params?.limit ?? 0);
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 500) {
          throw new Error("fake-port: events.page 的 limit 必须是 1..=500 的整数");
        }
        const afterRaw = params?.after_seq;
        let after: number | undefined;
        if (afterRaw !== undefined && afterRaw !== null) {
          const n = Number(afterRaw);
          if (!Number.isInteger(n) || n < 0) {
            throw new Error("fake-port: events.page 的 after_seq 必须是 ≥ 0 的整数");
          }
          after = n;
        }
        const all = table("session_events")
          .filter((r) => String(r.session_id) === sid)
          .map(asEvent)
          .sort((a, b) => a.seq - b.seq);
        const filtered = after === undefined ? all : all.filter((e) => e.seq > after);
        const items = filtered.slice(0, rawLimit);
        return {
          items,
          has_more: filtered.length > rawLimit,
          next_after_seq: items.length > 0 ? items[items.length - 1].seq : null,
          total: all.length,
        } as unknown as T;
      }
      /**
       * `events.latest`（2026-12）：只回 `MAX(timestamp)/MAX(seq)/COUNT`，**不回事件行**。
       * `event_types` 给了就只在这些类型上取最大值（形状不合契约必须报错，不能静默忽略）。
       */
      if (command === "events.latest") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: events.latest 缺少 session_id");
        const rawTypes = params?.event_types;
        let types: string[] | null = null;
        if (rawTypes !== undefined && rawTypes !== null) {
          if (
            !Array.isArray(rawTypes) ||
            rawTypes.length === 0 ||
            rawTypes.some((t) => typeof t !== "string" || t.length === 0)
          ) {
            throw new Error("fake-port: events.latest 的 event_types 必须是非空字符串数组");
          }
          types = rawTypes as string[];
        }
        const rows = table("session_events").filter(
          (r) => String(r.session_id) === sid && (types === null || types.includes(String(r.event_type))),
        );
        let maxTimestamp: number | null = null;
        let maxSeq = 0;
        for (const r of rows) {
          const ts = Number(r.timestamp ?? 0);
          if (Number.isFinite(ts) && (maxTimestamp === null || ts > maxTimestamp)) maxTimestamp = ts;
          const seq = Number(r.seq ?? 0);
          if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
        }
        return {
          max_timestamp: maxTimestamp,
          max_seq: maxSeq,
          count: rows.length,
        } as unknown as T;
      }
      if (command === "events.count") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: events.count 缺少 session_id");
        return {
          count: table("session_events").filter((r) => String(r.session_id) === sid).length,
        } as unknown as T;
      }
      /**
       * `messages.page`（WS2/WS3 的 keyset 分页读）。
       *
       * 与 Rust 侧契约逐条对齐（见 `repo.rs::messages_page` 的实现）：
       * - `(timestamp,id) < (before_timestamp,before_id)` 的 keyset 过滤（不用 offset）；
       * - **只返回这一页**（取候选里最靠近游标的 limit 条），`has_more` 由候选总量判；
       * - `total` 与 `include_hidden` 过滤条件一致（不是本页行数）；
       * - 时间升序返回；`include_tool_calls` 才内联工具调用。
       *
       * 这是**读**命令：不写 `writeLog`（`__writes()` 只该出现真实写命令）。
       */
      if (command === "messages.page") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.page 缺少 session_id");
        const rawLimit = Number(params?.limit ?? 50);
        if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
          throw new Error("fake-port: messages.page 的 limit 必须是正整数");
        }
        const limit = Math.min(Math.floor(rawLimit), 500);
        const includeHidden = params?.include_hidden === true;
        const includeToolCalls = params?.include_tool_calls === true;
        const hasBefore = params?.before_timestamp !== undefined || params?.before_id !== undefined;
        if (hasBefore && (params?.before_timestamp === undefined || params?.before_id === undefined)) {
          throw new Error("fake-port: 分页游标必须同时给 before_timestamp 与 before_id");
        }
        const beforeTs = hasBefore ? Number(params?.before_timestamp) : null;
        const beforeId = hasBefore ? String(params?.before_id) : null;
        if (beforeTs !== null && !Number.isFinite(beforeTs)) {
          throw new Error("fake-port: before_timestamp 必须是有限数字");
        }
        const comparable = (a: Row, b: Row): number => {
          const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
          if (dt !== 0) return dt;
          const ai = String(a.id ?? "");
          const bi = String(b.id ?? "");
          return ai < bi ? -1 : ai > bi ? 1 : 0;
        };
        const all = table("messages")
          .filter((r) => r.session_id === sid)
          .filter((r) => includeHidden || Number(r.hidden ?? 0) === 0)
          .map(cloneRow)
          .sort(comparable);
        const candidates =
          beforeTs === null || beforeId === null
            ? all
            : all.filter((r) => {
                const ts = Number(r.timestamp ?? 0);
                const id = String(r.id ?? "");
                return ts < beforeTs || (ts === beforeTs && id < beforeId);
              });
        // 取**最靠近游标**的 limit 条（升序的尾部），has_more 看游标之前是否还有更多
        const items = candidates.slice(-limit);
        const hasMore = candidates.length > limit;
        const pageItems = items.map((row) => {
          if (!includeToolCalls) return row;
          const calls = table("tool_calls")
            .filter((r) => r.message_id === row.id)
            .map(cloneRow);
          return calls.length > 0 ? { ...row, tool_calls: calls } : row;
        });
        const oldestTimestamp =
          items.length > 0 ? Number(items[0].timestamp ?? 0) : null;
        return {
          items: pageItems,
          has_more: hasMore,
          oldest_timestamp: oldestTimestamp,
          total: all.length,
        } as unknown as T;
      }
      /**
       * `messages.turn_outline`（**读**，2026-12：完整会话导航轨道）。
       * 与 Rust `repo::messages_turn_outline` 逐条对齐：只回 user 行三列、`substr(content,1,200)`、
       * keyset `(timestamp,id) <` 游标、DESC 取 limit+1 再反转成升序；严格 limit 1..=500。
       */
      if (command === "messages.turn_outline") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.turn_outline 缺少 session_id");
        const limit = Number(params?.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw new Error(`fake-port: messages.turn_outline 的 limit 必须是 1..=500（收到 ${String(params?.limit)}）`);
        }
        if (typeof params?.include_hidden !== "boolean") {
          throw new Error("fake-port: messages.turn_outline 缺少 include_hidden");
        }
        const includeHidden = params.include_hidden === true;
        const hasTs = params?.before_timestamp !== undefined;
        const hasId = params?.before_id !== undefined;
        if (hasTs !== hasId) throw new Error("fake-port: 游标必须同时给 before_timestamp 与 before_id");
        const bTs = hasTs ? Number(params?.before_timestamp) : null;
        const bId = hasId ? String(params?.before_id) : null;
        const cmpRow = (a: Row, b: Row): number => {
          const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
          if (dt !== 0) return dt;
          const ai = String(a.id ?? "");
          const bi = String(b.id ?? "");
          return ai < bi ? -1 : ai > bi ? 1 : 0;
        };
        const candidates = table("messages")
          .filter((r) => r.session_id === sid && r.role === "user")
          .filter((r) => includeHidden || Number(r.hidden ?? 0) === 0)
          .filter((r) => {
            if (bTs === null || bId === null) return true;
            const ts = Number(r.timestamp ?? 0);
            const id = String(r.id ?? "");
            return ts < bTs || (ts === bTs && id < bId);
          })
          .sort(cmpRow);
        const pageRows = candidates.slice(-limit);
        const items = pageRows.map((r) => ({
          id: String(r.id),
          timestamp: Number(r.timestamp ?? 0),
          prompt: [...String(r.content ?? "")].slice(0, 200).join(""),
        }));
        return {
          items,
          has_more: candidates.length > limit,
          oldest_timestamp: items.length > 0 ? items[0].timestamp : null,
        } as unknown as T;
      }
      /**
       * `messages.page_after`（**读**，2026-12：以目标为起点向新的方向取一窗）。
       * 与 Rust `repo::messages_page_after` 对齐：游标必填、`inclusive` 决定 `>=`/`>`、
       * ASC 取 limit+1；`has_more` 只表示「更新方向还有」。
       */
      if (command === "messages.page_after") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.page_after 缺少 session_id");
        const limit = Number(params?.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw new Error(`fake-port: messages.page_after 的 limit 必须是 1..=500（收到 ${String(params?.limit)}）`);
        }
        if (typeof params?.include_hidden !== "boolean") {
          throw new Error("fake-port: messages.page_after 缺少 include_hidden");
        }
        if (params?.after_timestamp === undefined || params?.after_id === undefined) {
          throw new Error("fake-port: messages.page_after 必须同时给 after_timestamp 与 after_id");
        }
        const includeHidden = params.include_hidden === true;
        const aTs = Number(params.after_timestamp);
        const aId = String(params.after_id);
        const inclusive = params?.inclusive === true;
        const rows = table("messages")
          .filter((r) => r.session_id === sid)
          .filter((r) => includeHidden || Number(r.hidden ?? 0) === 0)
          .filter((r) => {
            const ts = Number(r.timestamp ?? 0);
            const id = String(r.id ?? "");
            if (ts !== aTs) return ts > aTs;
            return inclusive ? id >= aId : id > aId;
          })
          .map(cloneRow)
          .sort((a, b) => {
            const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
            if (dt !== 0) return dt;
            const ai = String(a.id ?? "");
            const bi = String(b.id ?? "");
            return ai < bi ? -1 : ai > bi ? 1 : 0;
          });
        const items = rows.slice(0, limit);
        return {
          items,
          has_more: rows.length > limit,
          newest_timestamp: items.length > 0 ? Number(items[items.length - 1].timestamp ?? 0) : null,
        } as unknown as T;
      }
      if (command === "tool_calls.list") {
        const messageId = String(params?.message_id ?? "");
        const items = table("tool_calls")
          .filter((r) => r.message_id === messageId)
          .map(cloneRow)
          .sort((a, b) => {
            const ai = String(a.id ?? "");
            const bi = String(b.id ?? "");
            return ai < bi ? -1 : ai > bi ? 1 : 0;
          });
        return { items, has_more: false, next_cursor: null } as unknown as T;
      }
      /**
       * `fts.rebuild`：**结构化结果**才是这条命令的契约（第 45 轮线协议审计 P1-1）。
       *
       * 真实现见 `migrate.rs::rebuild_fts`：删孤儿（索引里有、messages 里没有、且不在
       * `keep_ids` 里的）／补齐缺的／内容不符就重写，返回 `{removed, added, refreshed, …}`。
       *
       * 为什么这一条必须补：产品的 `rebuildSessionFts` 以前用 `data.execute` 调它，
       * 而 `execute` 只回 `{written}` —— 于是它**恒报** `{removed:0, added:0}`，
       * 那行"索引对齐"日志从不打印，而 PC-6 又把 0 断言成期望值。
       * 假端口现在返回**真实的三元组**，PC-6 随之改成断言真实数字：
       * "fts.rebuild 退化成恒 0" 从今往后是**可见的失败**，而不是沉默。
       */
      if (command === "fts.rebuild") {
        // 它是**写**命令（会改全文索引）→ 必须进 writeLog（`__writes()` 的判据）
        writeLog.push({ command, params });
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: fts.rebuild 缺少 session_id");
        const keepIds = new Set(((params?.keep_ids as string[] | undefined) ?? []).map(String));
        const msgs = table("messages").filter((r) => r.session_id === sid);
        const idx = ftsOf(sid);
        let removed = 0;
        let added = 0;
        let refreshed = 0;
        for (const key of [...idx.keys()]) {
          const alive = msgs.some((m) => String(m.id) === key) || keepIds.has(key);
          if (!alive) {
            idx.delete(key);
            removed += 1;
          }
        }
        for (const m of msgs) {
          const id = String(m.id);
          const content = String(m.content ?? "");
          if (!idx.has(id)) {
            idx.set(id, content);
            added += 1;
          } else if (idx.get(id) !== content) {
            idx.set(id, content);
            refreshed += 1;
          }
        }
        return { removed, added, refreshed, session_id: sid } as unknown as T;
      }
      /*
       * `memories.replace_all`（P2-C，**写**）：记忆独立表 + FTS 镜像的全量替换。
       *
       * 真实现见 `codem-db/src/memories.rs::replace_all`（单事务清空 + 重建）。
       * 假端口按同一语义落到 `memories` 表：整批替换、空数组 = 清空。
       * 走 `persist` 是为了与真机同形：它记 `__writes()`、并支持 `failCommands` 注入失败
       * （"镜像失败不阻断保存"那条判据需要一个能精确失败的替身）。
       *
       * ⚠️ 假端口**不做 CJK 切分**：`memories.search` 用"逐词子串 AND"近似 FTS 的 AND 语义
       * （见下面那条分支的说明）。切分/BM25 的真实语义由 Rust 用例守住
       * （`engine_tests.rs::memories_search_hits_cjk_and_ascii`），这里只证明**接线**。
       */
      if (command === "memories.replace_all") {
        const written = writeCommand(command, params);
        const list = (params?.memories as Row[] | undefined) ?? [];
        /*
         * 24 号文 P2-C：`embedding` / `embedding_dim` 两列**必须按 id 且有条件地保留**。
         *
         * 真实现（`memories.rs::replace_all`）在同一事务里先把旧行的这两列读出来，
         * 只有当 `key` 与 `content` 都没变时（向量仍然描述这段正文）才带回新行 ——
         * 否则任何一次记忆保存都会把已持久化的向量整批抹掉（"重启后向量检索还在"就成了假绿）。
         * 假端口必须同形：无条件保留会把"内容变了却还用旧向量"也变成绿的。
         */
        const previous = new Map(table("memories").map((r) => [String(r.id), r] as const));
        tables.set(
          "memories",
          list.map((row) => {
            const next = cloneRow(row);
            const prev = previous.get(String(row.id));
            if (
              prev &&
              String(prev.key ?? "") === String(row.key ?? "") &&
              String(prev.content ?? "") === String(row.content ?? "")
            ) {
              if (prev.embedding !== undefined) next.embedding = prev.embedding;
              if (prev.embedding_dim !== undefined) next.embedding_dim = prev.embedding_dim;
            }
            return next;
          }),
        );
        return { written, fts_rows: list.length, table: "memories" } as unknown as T;
      }
      /*
       * `memory.get`（**只读**）：并发写合并（24 号文 P2-A）的"读-改-写"读那一半。
       * 真实现见 `codem-db/src/config.rs::memory_get`（单行 `memory` 表 `id='default'`）。
       * 只读 ⇒ 不进 `writeLog`（`__writes()` 是"确实写穿了"的判据）。
       */
      if (command === "memory.get") {
        if ((opts.failCommands ?? []).includes(command)) {
          throw new Error(`fake-port: 读取失败（${command}）`);
        }
        const row = table("memory").find((r) => r.id === "default");
        const content = typeof row?.content === "string" ? row.content : "";
        return { content, present: !!row } as unknown as T;
      }
      /*
       * `memories.upsert_embeddings`（P2-C，**写**）：按 id 写向量 / 维度。
       *
       * 真实现是"先整批校验、再单事务写入"（`memories.rs::upsert_embeddings`）：
       * 非法向量整批拒绝；id 不存在的行**跳过并计数**（镜像允许滞后，不该整批失败）。
       * 假端口按同一语义落到 `memories.embedding` / `embedding_dim`（用数组代替 BLOB）。
       */
      if (command === "memories.upsert_embeddings") {
        writeLog.push({ command, params });
        if ((opts.failCommands ?? []).includes(command)) {
          throw new Error(`fake-port: 落库失败（${command}）`);
        }
        const list = Array.isArray(params?.embeddings) ? (params?.embeddings as Row[]) : null;
        if (!list) throw new Error("fake-port: memories.upsert_embeddings 缺少 embeddings 数组");
        const validated: Array<{ id: string; vector: number[] }> = [];
        for (const item of list) {
          const id = String(item?.id ?? "");
          const vector = item?.vector;
          if (!id) throw new Error("fake-port: 向量写入缺少 id");
          if (
            !Array.isArray(vector) ||
            vector.length === 0 ||
            !vector.every((n) => typeof n === "number" && Number.isFinite(n))
          ) {
            throw new Error(`fake-port: 向量形状非法（id=${id}）`);
          }
          validated.push({ id, vector: vector as number[] });
        }
        let writtenCount = 0;
        let skipped = 0;
        const target = table("memories");
        for (const item of validated) {
          const row = target.find((r) => String(r.id) === item.id);
          if (!row) {
            skipped += 1;
            continue;
          }
          row.embedding = [...item.vector];
          row.embedding_dim = item.vector.length;
          writtenCount += 1;
        }
        return { written: writtenCount, skipped } as unknown as T;
      }
      /*
       * `memories.vector_search`（P2-C，**只读**）：余弦检索。
       *
       * 可见性/状态过滤与 `memories.search` 逐条对齐（platform 恒可见、project/session 相等才可见、
       * archived/pending 不返回）。**维度不符**的行直接跳过（两个向量空间的余弦是噪声），
       * 而不是当成 0 分参与排序 —— 与 Rust 侧同一条判据。
       */
      if (command === "memories.vector_search") {
        if ((opts.failCommands ?? []).includes(command)) {
          throw new Error(`fake-port: 读取失败（${command}）`);
        }
        const projectId = String(params?.projectId ?? "").trim();
        const sessionId = String(params?.sessionId ?? "").trim();
        const teamId = String(params?.teamId ?? "").trim();
        if (!projectId && !sessionId && !teamId) {
          throw new Error("fake-port: memories.vector_search 必须给出 projectId、sessionId 或 teamId（fail-closed）");
        }
        const queryVector = params?.query_embedding;
        if (!Array.isArray(queryVector) || queryVector.length === 0) {
          throw new Error("fake-port: memories.vector_search 的 query_embedding 必须是非空数组");
        }
        const dim = queryVector.length;
        const limit = Number(params?.limit ?? 25);
        const cosine = (a: number[], b: number[]): number => {
          let dot = 0;
          let na = 0;
          let nb = 0;
          for (let i = 0; i < a.length; i += 1) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
          }
          if (na === 0 || nb === 0) return Number.NaN;
          return dot / (Math.sqrt(na) * Math.sqrt(nb));
        };
        const hits = table("memories")
          .filter((r) => {
            if (Number(r.archived ?? 0) === 1) return false;
            if (String(r.status ?? "") === "pending") return false;
            if (!Array.isArray(r.embedding) || Number(r.embedding_dim) !== dim) return false;
            const scope = String(r.scope ?? "");
            return (
              scope === "platform" ||
              (scope === "project" && projectId !== "" && String(r.project_id ?? "") === projectId) ||
              (scope === "team" &&
                teamId !== "" &&
                String(r.team_id ?? "") === teamId &&
                /* 25:668 项目收窄：两边都按「空 = 没有项目」比较（与 MemoryService.visibleIn 逐条对齐） */
                String(r.project_id ?? "") === projectId) ||
              (scope === "conversation" && sessionId !== "" && String(r.session_id ?? "") === sessionId)
            );
          })
          .map((r) => ({ row: r, score: cosine(queryVector as number[], r.embedding as number[]) }))
          .filter((hit) => Number.isFinite(hit.score))
          .sort((a, b) => b.score - a.score || String(a.row.id).localeCompare(String(b.row.id)))
          .slice(0, Math.max(1, limit))
          .map((hit) => ({ ...cloneRow(hit.row), score: hit.score }));
        return { items: hits, has_more: false, next_cursor: null } as unknown as T;
      }
      /*
       * `memories.search`（P2-C，**只读**）：跨作用域检索。
       *
       * 可见性口径与 `memories.rs::search` / `MemoryService.visibleIn` 对齐（含 25:668 的 team 轴与项目收窄）：
       * platform 恒可见；project 只在 `projectId` **相等**时可见；team 只在 `teamId` **相等**、且条目 project_id 与请求项目**都为空或相等**时可见；conversation 只在
       * `sessionId` **相等**时可见；`archived` / `pending` 一律不可见。
       * 一个过滤都不给 ⇒ 抛错（fail-closed，与真引擎同一个契约）。
       *
       * 匹配规则是**逐词子串 AND**（不是 FTS 的 bigram/BM25）：对测试足够，
       * 且比 FTS 更严格（要求词连续出现），不会把"实现搜不到"掩盖成"搜到了"。
       */
      if (command === "memories.search") {
        if ((opts.failCommands ?? []).includes(command)) {
          throw new Error(`fake-port: 落库失败（${command}）`);
        }
        const projectId = String(params?.projectId ?? "").trim();
        const sessionId = String(params?.sessionId ?? "").trim();
        const teamId = String(params?.teamId ?? "").trim();
        if (!projectId && !sessionId && !teamId) {
          throw new Error("fake-port: memories.search 必须给出 projectId、sessionId 或 teamId（fail-closed）");
        }
        const terms = String(params?.query ?? "")
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        const limit = Number(params?.limit ?? 25);
        const hits = table("memories")
          .filter((r) => {
            if (Number(r.archived ?? 0) === 1) return false;
            if (String(r.status ?? "") === "pending") return false;
            const scope = String(r.scope ?? "");
            const visible =
              scope === "platform" ||
              (scope === "project" && projectId !== "" && String(r.project_id ?? "") === projectId) ||
              (scope === "team" &&
                teamId !== "" &&
                String(r.team_id ?? "") === teamId &&
                String(r.project_id ?? "") === projectId) ||
              (scope === "conversation" && sessionId !== "" && String(r.session_id ?? "") === sessionId);
            if (!visible) return false;
            const haystack = `${String(r.key ?? "")}\n${String(r.content ?? "")}`.toLowerCase();
            return terms.length > 0 && terms.every((t) => haystack.includes(t));
          })
          .map((r) => ({ ...cloneRow(r), score: terms.length }));
        return {
          items: hits.slice(0, Math.max(1, limit)),
          has_more: hits.length > limit,
          next_cursor: null,
        } as unknown as T;
      }
      /**
       * `messages.log_id_set_digest`（**读**，2026-12）：真实现只回
       * `{session_id, count, xor, sum}`（见 `repo.rs::messages_log_id_set_digest`），
       * 扫的是**索引里该会话的全部 id**。
       *
       * 必须放在下面那条通用 `writeLog.push` **之前**：读命令不该出现在
       * `__writes()`（它是"确实写穿了"的判据，混进读调用就失去意义）——
       * 与 `messages.trim_candidates` / `tool_calls.list` 同一约定。
       */
      if (command === "messages.log_id_set_digest") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.log_id_set_digest 缺少 session_id");
        const digest = fakeIdSetDigest(sessionMessageIds(sid));
        return { session_id: sid, ...digest } as unknown as T;
      }
      /**
       * `messages.mark_log_durable_verified`（**写**，2026-12）：形状与
       * `repo.rs::messages_mark_log_durable_verified` 逐字对齐 —
       * `{verified, marked, count, xor, sum, session_id}`。
       *
       * 必须放在通用 `writeLog.push` 之前：**核验不通过就一行都不改**，
       * 也就不该在 `__writes()` 里留下一条"写过了"的记录。只有 `verified` 时
       * 才走 `persist`（既落表、又记日志、并支持 `failCommands` 注入失败）。
       */
      if (command === "messages.mark_log_durable_verified") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.mark_log_durable_verified 缺少 session_id");
        const digest = fakeIdSetDigest(sessionMessageIds(sid));
        const verified =
          Number(params?.count) === digest.count &&
          String(params?.xor ?? "") === digest.xor &&
          String(params?.sum ?? "") === digest.sum;
        if (!verified) {
          return {
            verified: false,
            marked: 0,
            count: digest.count,
            xor: digest.xor,
            sum: digest.sum,
            session_id: sid,
          } as unknown as T;
        }
        const marked = persist(command, params);
        return {
          verified: true,
          marked,
          count: digest.count,
          xor: digest.xor,
          sum: digest.sum,
          session_id: sid,
        } as unknown as T;
      }
      /**
       * `messages.trim_session`（**写**，2026-12：500k 单会话的单语句裁剪）。
       *
       * ## 默认**不**实现（`supportTrimSession: false`）⇒ 明确 `UNSUPPORTED`
       *
       * 既有裁剪用例钉的是**候选页循环**（`trim_candidates` + `trim`）的契约；
       * 假端口默认支持它会让那一整批用例改走另一条路径，判据就不再守原来的东西。
       * 产品代码的语义是：引擎回 `UNSUPPORTED` ⇒ 退回候选页循环（行为不变）。
       * 所以这里"默认未实现"恰好就是老引擎的形态 —— 而且必须**在通用
       * `writeLog.push` 之前**抛出：什么都没写就不该在 `__writes()` 里留下记录。
       *
       * 打开后语义与 `repo.rs::messages_trim_session` 逐条对齐：
       * - 只裁**可见**且 `trimmed ≠ 1` 的行（压缩隐藏绝不升级）；
       * - 保留窗口 = 第 keep 新的**可见**行（keep=0 无窗口）；
       * - 耐久闸门（`message_log_durable`）与附件排除（`attachments.message_id`）；
       * - 只回 `{ hidden, written, session_id }`（不回 id）。
       */
      if (command === "messages.trim_session") {
        if (opts.supportTrimSession !== true) {
          throw new StorageError("UNSUPPORTED", `未实现的命令：${command}`);
        }
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.trim_session 缺少 session_id");
        const keepRaw = Number(params?.keep ?? 0);
        if (!Number.isFinite(keepRaw) || keepRaw < 0) {
          throw new Error("fake-port: messages.trim_session 的 keep 必须 ≥ 0");
        }
        const keep = Math.floor(keepRaw);
        const cmp = (a: Row, b: Row): number => {
          const dt = Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0);
          if (dt !== 0) return dt;
          const ai = String(a.id ?? "");
          const bi = String(b.id ?? "");
          return ai < bi ? -1 : ai > bi ? 1 : 0;
        };
        const visible = table("messages")
          .filter(
            (r) =>
              String(r.session_id) === sid &&
              Number(r.hidden ?? 0) === 0 &&
              Number(r.trimmed ?? 0) !== 1,
          )
          .sort(cmp);
        // 保留窗口：第 keep 新的可见行（升序数组里下标 length - keep）。
        // 可见行不足 keep 时与 Rust 的 `(timestamp,id) < (NULL,NULL)` 同语义 ⇒ 一行都不裁。
        const keepWindow = keep > 0;
        const cutoff =
          keepWindow && visible.length >= keep ? visible[visible.length - keep] : null;
        const durable = durableOf(sid);
        const attached = new Set(
          table("attachments")
            .map((r) => String(r.message_id ?? ""))
            .filter((id) => id.length > 0),
        );
        let hidden = 0;
        for (const row of visible) {
          if (keepWindow) {
            // 没有边界（可见行不足 keep）⇒ 全部落在保留窗口里，一条都不裁
            if (!cutoff) continue;
            if (cmp(row, cutoff) >= 0) continue; // 落在保留窗口里
          }
          if (!durable.has(String(row.id))) continue; // 耐久未知 ⇒ 不裁
          if (attached.has(String(row.id))) continue; // 附件消息 ⇒ 不裁
          row.hidden = 1;
          row.trimmed = 1;
          hidden++;
        }
        // 与其它写命令一样进写日志（`__writes()` 是"确实写穿了"的判据）
        writeLog.push({ command, params });
        return { hidden, written: hidden, session_id: sid } as unknown as T;
      }
      writeLog.push({ command, params });
      /**
       * `messages.delete`（**结构化回报**）—— 第 45 轮线协议审计 P2-4。
       *
       * ## 为什么必须在这里补
       *
       * 真引擎的 `messages_delete`（`repo.rs:1510–1526`）返回
       * `{written, requested, missing, soft, trim, affected_rows, count_clamped}`，
       * 而渲染侧原来五个调用点都用 `data.execute` —— `execute` 把结果压成 `{written}`，
       * 那些字段**一个都读不到**（P2-4 的缺陷本身）。
       * 修完之后调用点改走 `data.command` 读它们，于是假端口必须让 `command` 也能跑这条命令：
       * 走 `persist` 拿到真实的删除行数（`persist` 早已实现软/硬删除语义），
       * 再补出结构化字段。否则测试只会得到一句"未实现的命令 messages.delete" ——
       * 那是**基座缺口**，不是产品行为（与本文件里 `fts.rebuild` / `crud.list` 补 `command`
       * 分支是同一类修正）。
       *
       * ## 字段形状逐条对齐 Rust
       *
       * - `missing = requested - written`（批量删除里"有些已经没了"是正常形态）；
       * - `affected_rows`：真实现含**外键级联**（`tool_calls` / `message_feedback`，都是
       *   `ON DELETE CASCADE`），软删除不删行所以等于 `written`；
       * - `count_clamped`：引擎按会话把 `message_count` 减到 0 以下时由 `MAX(0, …)` 夹断
       *   —— 假端口**不维护**那一列（没有 `bump_session_message_count` 的等价物），
       *   所以这里如实回 `false`，并**不假装**做过这件事（需要"夹断态"的用例
       *   应当自己构造前置漂移，见 `feature-wire-tail-fixes.test.ts` 的 FWT-4a）。
       */
      /**
       * `messages.upsert_index`（**写**命令，第 191 波 O-42 补）。
       *
       * 为什么必须给 `command` 也补上它：真引擎 `RustDataPort.command` 是**同一条 dispatch**
       * 且**回传结构化结果**（`repo.rs::messages_upsert_index` 在 `bump_session_message_count`
       * 之后把权威计数一并返回）。产品的写路径（`message.ts::writeIndexViaRust`）为了拿到
       * `session_message_count` 而**优先走 `command`** —— 假端口原来只给 `execute` 实现了它，
       * 于是经 `command` 发出时落到末尾 `throw 未实现的命令` ⇒ 测试里表现为
       * "消息索引更新失败"（`silent-write-guard` SWG-5 当场红），掩盖的是**假端口的缺口**，
       * 不是产品行为（这正是「测试双不得比实现更宽松/更狭窄」那条铁律）。
       *
       * 口径与真引擎逐条对齐：
       * - 落到 `messages` 表（同一个 `persist`，因此也进 `__writes()` 的写日志）；
       * - 返回 `{ written, session_message_count }`，其中计数 = 该会话在**索引里**的条数
       *   （真引擎给的是同一事务 bump 后的权威值；假端口不维护 `sessions.message_count`，
       *   用索引真值等价表达"引擎侧那一列的值"）。
       */
      if (command === "messages.upsert_index") {
        const written = writeCommand(command, params);
        const sid = String(params?.session_id ?? "");
        const sessionMessageCount = table("messages").filter((r) => String(r.session_id) === sid).length;
        return { written, session_message_count: sessionMessageCount } as unknown as T;
      }
      if (command === "messages.delete") {
        const ids = (params?.ids as string[] | undefined) ?? [];
        if (ids.length === 0) {
          // 真实现：`ids` 空数组直接报 invalid（"删除是危险操作，必须显式给出目标"）
          throw new StorageError("INVALID", "不能为空数组（删除是危险操作，必须显式给出目标）");
        }
        const target = table("messages");
        const before = new Set(target.map((r) => String(r.id)));
        const written = persist(command, params);
        const hard = params?.soft !== true && params?.trim !== true;
        let cascaded = 0;
        if (hard) {
          // 外键级联的等价物（真引擎按 ON DELETE CASCADE 真删这些行）
          for (const t of ["tool_calls", "message_feedback"]) {
            const rows = table(t);
            const kept = rows.filter((r) => {
              const key = t === "tool_calls" ? r.message_id : r.message_id;
              return !(before.has(String(key)) && !target.some((m) => String(m.id) === String(key)));
            });
            cascaded += rows.length - kept.length;
            tables.set(t, kept);
          }
        }
        return {
          written,
          requested: ids.length,
          missing: Math.max(0, ids.length - written),
          soft: params?.soft === true || params?.trim === true,
          trim: params?.trim === true,
          affected_rows: written + cascaded,
          count_clamped: false,
        } as unknown as T;
      }
      /**
       * `messages.trim`（结构化回报，2026-12）：真实现只回计数，不回正文。
       *
       * 形状与 `repo.rs::messages_trim` 逐字对齐：
       * `{ hidden, written, requested, unchanged, session_id }`。
       * 调用点在 `trimIndexedMessages` 里读 `hidden` —— 假端口少给这个字段，
       * 测试里就会退化成"裁了但计数 0"（正是 PC-7 要防的假绿）。
       */
      if (command === "messages.mark_log_durable") {
        const ids = ((params?.ids as string[] | undefined) ?? []).map(String);
        const sid = String(params?.session_id ?? "");
        const marked = persist(command, params);
        return { marked, requested: new Set(ids).size, session_id: sid } as unknown as T;
      }
      if (command === "messages.trim") {
        const ids = ((params?.ids as string[] | undefined) ?? []).map(String);
        const sid = String(params?.session_id ?? "");
        /*
         * `unmarked` 与真实现同口径：**可见但未标记**的 id 被耐久闸门拒绝。
         * 必须在 `persist`（真正改表）之前数，之后它们仍然是可见的，数不出来区别。
         */
        const durable = durableOf(sid);
        const target = table("messages");
        let unmarked = 0;
        for (const id of new Set(ids)) {
          const row = target.find(
            (r) => String(r.id) === id && String(r.session_id) === sid,
          );
          if (!row) continue;
          if (Number(row.hidden ?? 0) !== 0) continue;
          if (!durable.has(id)) unmarked++;
        }
        const hidden = persist(command, params);
        return {
          hidden,
          written: hidden,
          requested: new Set(ids).size,
          unchanged: Math.max(0, new Set(ids).size - hidden),
          unmarked,
          session_id: sid,
        } as unknown as T;
      }
      if (command === "crud.count") {
        const name = String(params?.table ?? "");
        return { count: table(name).length, table: name } as unknown as T;
      }
      /**
       * `crud.list`（**读**命令）：真实现见 `codem-db/src/crud.rs::crud_list`。
       *
       * 为什么必须给 `command` 也补上它（第 20 轮）：
       * 「按需只取某一列」这条路径（`file-change-tracker.ts::fetchPatchById` 用
       * `crud.list` + `columns: ["patch"]` + `where: { id }` 取补丁正文）走的是
       * `data.command`。假端口早先只给 `data.query` 实现了 `crud.list`，
       * 于是同一条命令经 `command` 发出时落到末尾的
       * `throw 未实现的命令 crud.list` —— 测试里表现为"取补丁失败"，
       * 掩盖的是**假端口的缺口**，不是产品的行为。
       *
       * 逐条对齐真引擎：`columns` 缺省 = 整行，给了就只返回那些列；
       * **列名必须真实存在**（真引擎 `check_columns` 会报错，这里同样报错，
       * 否则"列名拼错"在测试里被静默忽略）；`where` 只支持等值匹配；
       * 返回 `{items, has_more, next_cursor}`。
       *
       * ⚠️ **第 269 波补 `order_by` / `desc`**（假端口原来**忽略**这两个参数 ✗）：
       * 真引擎 `crud.rs::crud_list` 支持 `order_by`（真实列名，引擎侧逐字核对）+ `desc` ✓，
       * 而按需查询（`FileChangeStorage.loadBySession` ✓）**必须**靠它把"最新 N 行"
       * 取回来 ✓。假端口忽略参数 ⇒ 返回的是**插入顺序** ✗ ⇒ 判据会在
       * "假端口恰好按插入序"上**空转通过** ✗（而真机是 DESC ✗）——
       * 这正是本仓库那条铁律「夹具不许比实现更宽松」✓。
       */
      if (command === "crud.list") {
        const name = String(params?.table ?? "");
        const src = table(name);
        // 列名核对：只按"表里已有行"的键判断（空表无从核对，与真引擎的 schema 核对不同，
        // 但足以挡住拼错的列名）
        if (src.length > 0) {
          const known = new Set(Object.keys(src[0]));
          const check = (cols: string[]) => {
            for (const c of cols) {
              if (!known.has(c)) throw new Error(`fake-port: 表 ${name} 没有列 ${c}`);
            }
          };
          check(Object.keys((params?.where as Record<string, unknown> | undefined) ?? {}));
          if (Array.isArray(params?.columns)) check((params?.columns as unknown[]).map(String));
          // 真引擎对 order_by 的列名同样逐字核对（crud.rs::check_columns）
          if (typeof params?.order_by === "string") check([params.order_by]);
        }
        let rows = table(name).map(cloneRow);
        const where = (params?.where as Record<string, unknown> | undefined) ?? {};
        if (Object.keys(where).length > 0) rows = rows.filter((r) => matches(r, where));
        /**
         * ORDER BY **单列 + asc/desc**（与真引擎生成的 SQL 逐条对齐 ✓；真引擎也只给
         * 一个 `order_by` 入口 ✓）。并列时真引擎**不保证**顺序 ✓ ⇒ 判据不许依赖并列顺序 ✓
         * （那一层的稳定性由客户端排序保证 ✓）。
         */
        if (typeof params?.order_by === "string") {
          const key = params.order_by;
          const desc = params?.desc === true;
          rows = [...rows].sort((a, b) => {
            const av = a[key] as number | string | null | undefined;
            const bv = b[key] as number | string | null | undefined;
            if (av === bv) return 0;
            if (av === null || av === undefined) return desc ? 1 : -1;
            if (bv === null || bv === undefined) return desc ? -1 : 1;
            const cmp =
              typeof av === "number" && typeof bv === "number"
                ? av - bv
                : String(av).localeCompare(String(bv));
            return desc ? -cmp : cmp;
          });
        }
        const cols = params?.columns;
        if (Array.isArray(cols) && cols.length > 0) {
          const wanted = cols.map(String);
          rows = rows.map((r) => {
            const picked: Row = {};
            for (const c of wanted) if (c in r) picked[c] = r[c];
            return picked;
          });
        }
        const limit = Number(params?.limit ?? rows.length);
        const offset = Number(params?.offset ?? 0);
        const items = rows.slice(offset, offset + limit);
        return { items, has_more: offset + items.length < rows.length, next_cursor: null } as unknown as T;
      }
      /**
       * `messages.count`：真引擎返回 `{count, total, visible, hidden}`（见 `repo.rs::messages_count`）。
       *
       * 为什么必须实现（第 44 轮）：`maintenance.ts` 的"会话计数对账"用它把
       * `sessions.message_count` 修回索引真值。假端口原来对这条命令落到**通用列表分支**
       * （它把任何命令都当成"取某张表的行"），于是 `params.table` 缺失、`command.split("_")[0]`
       * 得到 `"messages"` —— 返回的是一**页消息行**而不是计数对象，
       * `counted.total` 因此恒为 `undefined` → 对账会把 `message_count` 写成 **0**。
       * 也就是说：假端口不实现它，这条对账在测试里会"看起来跑了、实际写坏数据"。
       */
      if (command === "messages.count") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: messages.count 缺少 session_id");
        const rows = table("messages").filter((r) => r.session_id === sid);
        const visible = rows.filter((r) => Number(r.hidden ?? 0) === 0).length;
        return {
          count: rows.length,
          total: rows.length,
          visible,
          hidden: rows.length - visible,
        } as unknown as T;
      }
      /**
       * `migration.auto`：测试双按"从旧库搬 N 条消息"的等价语义实现 ——
       * `dry_run` 只报数（旧库探测），真跑则把 N 行写进 messages 表
       * （真实侧是整库重灌；这里只需要"搬运后行数变了"这个可观测效果）。
       */
      if (command === "migration.auto") {
        const legacyMessages = opts.legacyMessageRows ?? 0;
        if (params?.dry_run === true) {
          return { dry_run: true, per_table: [{ table: "messages", rows: legacyMessages }] } as unknown as T;
        }
        if (legacyMessages > 0) {
          const target = table("messages");
          for (let i = 0; i < legacyMessages; i++) {
            const id = `legacy-${i}`;
            if (!target.some((r) => r.id === id)) {
              target.push({ id, session_id: "legacy-session", role: "user", content: "旧库内容", timestamp: i, hidden: 0 });
            }
          }
        }
        return {
          migrated: true,
          tables: 1,
          rows: legacyMessages,
          total_rows: legacyMessages,
          per_table: [{ table: "messages", rows: legacyMessages }],
        } as unknown as T;
      }
      /**
       * 会话级 DisplayView 事实（2026-12）：与 `repo.rs::display_state_*` 逐条对齐。
       *
       * - 缺行 = unknown（**不是** no）；
       * - `has_switch=0` 必须带 `(verified_through_ts, verified_through_id)` token；
       * - `has_switch=1` 不可降级；epoch 只在"不更旧"时覆盖；
       * - 写之前会话必须存在（模拟外键：删掉的会话不会被扫描回写复活）。
       */
      if (command === "display_state.get") {
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: display_state.get 缺少 session_id");
        const fact = table("session_display_fact").find((r) => String(r.session_id) === sid);
        const epochRow = table("session_display_epoch").find((r) => String(r.session_id) === sid);
        const epoch = epochRow?.epoch_json ? JSON.parse(String(epochRow.epoch_json)) : null;
        const switchText = epoch?.kind === "switch"
          ? "yes"
          : fact
            ? Number(fact.has_switch) === 1
              ? "yes"
              : Number(fact.has_switch) === 0
                ? "no"
                : "unknown"
            : "unknown";
        return {
          session_id: sid,
          present: Boolean(fact),
          has_switch: switchText,
          verified_through_ts: fact?.verified_through_ts ?? null,
          verified_through_id: fact?.verified_through_id ?? null,
          latest_epoch: epoch,
        } as unknown as T;
      }
      if (command === "display_state.set") {
        persist(command, params);
        const sid = String(params?.session_id ?? "");
        if (!sid) throw new Error("fake-port: display_state.set 缺少 session_id");
        const sessions = table("sessions");
        if (!sessions.some((r) => String(r.id) === sid)) {
          throw new Error(`fake-port: display_state.set 的会话 ${sid} 不存在（外键拒绝）`);
        }
        const rawSwitch = params?.has_switch;
        if (rawSwitch !== undefined && rawSwitch !== null) {
          if (rawSwitch !== "unknown" && rawSwitch !== "no" && rawSwitch !== "yes") {
            throw new Error(`fake-port: has_switch 非法值 ${String(rawSwitch)}`);
          }
        }
        const ts = params?.verified_through_ts;
        const id = params?.verified_through_id;
        if ((ts === undefined) !== (id === undefined)) {
          throw new Error("fake-port: verified_through_ts / verified_through_id 必须同时提供");
        }
        const facts = table("session_display_fact");
        const idx = facts.findIndex((r) => String(r.session_id) === sid);
        const old = idx >= 0 ? facts[idx] : null;
        const oldSwitch = old ? Number(old.has_switch) : -1;
        let nextSwitch = rawSwitch === "yes" ? 1 : rawSwitch === "no" ? 0 : rawSwitch === "unknown" ? -1 : oldSwitch;
        if (oldSwitch === 1 && nextSwitch !== 1) nextSwitch = 1;
        const epochs = table("session_display_epoch");
        const eidx = epochs.findIndex((r) => String(r.session_id) === sid);
        let oldEpoch: Record<string, unknown> | null = null;
        try {
          oldEpoch = eidx >= 0 ? JSON.parse(String(epochs[eidx].epoch_json)) as Record<string, unknown> : null;
        } catch {
          oldEpoch = null;
        }
        const hasEpochParam = Object.prototype.hasOwnProperty.call(params ?? {}, "latest_epoch");
        let epochValue: Record<string, unknown> | null = oldEpoch;
        if (hasEpochParam) {
          const raw = params?.latest_epoch;
          if (raw === null) epochValue = null;
          else if (raw && typeof raw === "object") epochValue = raw as Record<string, unknown>;
          else throw new Error("fake-port: latest_epoch 必须是对象或 null");
        }
        if (epochValue?.kind === "switch") nextSwitch = 1;
        if (nextSwitch === -1) {
          if (idx >= 0) facts.splice(idx, 1);
        } else {
          const next = {
            session_id: sid,
            has_switch: nextSwitch,
            verified_through_ts: ts ?? old?.verified_through_ts ?? null,
            verified_through_id: id ?? old?.verified_through_id ?? null,
            updated_at: Date.now(),
          };
          if (idx >= 0) facts[idx] = next; else facts.push(next);
        }
        /* epoch 只在"不更旧"时覆盖；switch 不被 compact 盖掉 */
        if (hasEpochParam) {
          let keepEpoch = epochValue;
          if (epochValue && oldEpoch) {
            const oldSwitchEpoch = oldEpoch.kind === "switch";
            const newSwitchEpoch = epochValue.kind === "switch";
            const rank = (e: Record<string, unknown>) => [Number(e.createdAt ?? 0), Number(e.seq ?? 0)] as const;
            const [nc, ns] = rank(epochValue);
            const [oc, os] = rank(oldEpoch);
            if (!newSwitchEpoch && oldSwitchEpoch) keepEpoch = oldEpoch;
            else if (!(nc > oc || (nc === oc && ns >= os))) keepEpoch = oldEpoch;
          }
          if (keepEpoch) {
            const row = { session_id: sid, epoch_json: JSON.stringify(keepEpoch), updated_at: Date.now() };
            if (eidx >= 0) epochs[eidx] = row; else epochs.push(row);
          } else if (eidx >= 0) {
            epochs.splice(eidx, 1);
          }
        }
        return {
          written: 1,
          session_id: sid,
          has_switch: nextSwitch === 1 ? "yes" : nextSwitch === 0 ? "no" : "unknown",
        } as unknown as T;
      }
      if (command === "display_state.reset") {
        persist(command, params);
        const sid = String(params?.session_id ?? "");
        const facts = table("session_display_fact");
        const fi = facts.findIndex((r) => String(r.session_id) === sid);
        if (fi >= 0) facts.splice(fi, 1);
        const epochs = table("session_display_epoch");
        const ei = epochs.findIndex((r) => String(r.session_id) === sid);
        if (ei >= 0) epochs.splice(ei, 1);
        return { reset: 1, session_id: sid } as unknown as T;
      }
      if (command === "display_state.list_unknown") {
        const limit = Number(params?.limit ?? 100);
        const offset = Number(params?.offset ?? 0);
        const facts = table("session_display_fact");
        const rows = table("sessions")
          .filter((s) => !facts.some((f) => String(f.session_id) === String(s.id)))
          .sort((a, b) => Number(b.last_message_at ?? 0) - Number(a.last_message_at ?? 0) || String(a.id).localeCompare(String(b.id)))
          .slice(offset, offset + limit + 1)
          .map((s) => ({ session_id: String(s.id), last_message_at: s.last_message_at ?? null }));
        const hasMore = rows.length > limit;
        return { items: rows.slice(0, limit), has_more: hasMore, total: rows.length, offset } as unknown as T;
      }
      /**
       * `sessions.upsert`（真引擎 `repo::sessions_upsert`，`bootstrap.ts` 的必需命令之一）。
       *
       * 为什么补它（R3）：索引重建改成**逐会话流式**之后，会话行缺失（空库恢复）
       * 要先建行再写消息（`messages` 对 `sessions` 有外键）。假端口原来落到末尾
       * `throw 未实现的命令` ⇒ 恢复路径在测试里只能走失败分支。
       *
       * 与真引擎逐条对齐：`INSERT … ON CONFLICT(id) DO UPDATE SET title,
       * last_message_at, message_count, pinned` —— **不更新 `project_id` / `created_at`**
       * （第 45 轮：重建不许把已有会话挪到别的项目）。
       */
      if (command === "sessions.upsert") {
        persist(command, params); // 写日志 / failWrites 注入与真端口同一口径
        const id = String(params?.id ?? "");
        if (!id) throw new Error("fake-port: sessions.upsert 缺少 id");
        const target = table("sessions");
        const idx = target.findIndex((r) => r.id === id);
        const projectId = String(params?.project_id ?? "");
        const title = String(params?.title ?? `会话 ${id}`);
        const now = Date.now();
        const createdAt = Number(params?.created_at ?? now);
        const lastMessageAt = Number(params?.last_message_at ?? createdAt);
        const messageCount = Number(params?.message_count ?? 0);
        const pinned = Number(params?.pinned ?? 0);
        if (idx >= 0) {
          target[idx] = {
            ...target[idx],
            title,
            last_message_at: lastMessageAt,
            message_count: messageCount,
            pinned,
          };
        } else {
          target.push({
            id,
            project_id: projectId,
            title,
            created_at: createdAt,
            last_message_at: lastMessageAt,
            message_count: messageCount,
            pinned,
          });
        }
        return { written: 1, id } as unknown as T;
      }
      /**
       * 其余命令：真端口里 `command` 与 `execute` 走同一条 dispatch，区别只在**返回值的整形**
       * （`execute` 压成 `{written}`，`command` 给结构化结果）。所以这里也让 `command`
       * 落到同一套 `persist()` 语义上，再补出结构化字段 ——
       * 否则"用 command 调一条已实现的命令"会在测试里报"未实现"（AR-4 踩到的就是它）。
       */
      const written = persist(command, params);
      /**
       * ⚠️ `settings.set` 在这里**不走 `persist`**（`persist` 对它什么都不做），
       * 而是就地更新 `settings` 表 —— 真引擎 `repo::settings_set` 是
       * `INSERT … ON CONFLICT(key) DO UPDATE`。
       *
       * 为什么要补（第 45 轮）：`settings.set` 原来落到末尾的通用 `persist`（返回 0、不动表），
       * 于是**任何"把状态写进 settings"的生产代码在测试里都静默不生效**。
       * 实测踩到：完整性检查的节流时间戳写不进去 → "12 小时内不重复"这条契约验不了，
       * 而且红点看起来像被测代码的错（其实是基座缺了这条命令）。
       */
      if (command === "settings.set") {
        const key = String((params as { key?: unknown } | undefined)?.key ?? "");
        if (!key) throw new Error("fake-port: settings.set 需要 key");
        const value = String((params as { value?: unknown } | undefined)?.value ?? "");
        const target = table("settings");
        const idx = target.findIndex((r) => r.key === key);
        if (idx >= 0) target[idx] = { ...target[idx], value };
        else target.push({ key, value });
        return { written: 1, key } as unknown as T;
      }
      if (command === "messages.rebuild_index") {
        const sessions = (params?.sessions as Array<{ messages?: unknown[] }> | undefined) ?? [];
        return { written, sessions: sessions.length, messages: written } as unknown as T;
      }
      if (command === "attachments.content") {
        const id = String(params?.id ?? "");
        const row = table("attachments").find((r) => r.id === id);
        if (!row) throw new Error(`fake-port: attachments 里没有 id=${id}`);
        return { id, content: (row.content as string | null) ?? null } as unknown as T;
      }
      if (command === "attachments.externalized") {
        const items = table("attachments")
          .filter((r) => typeof r.content === "string" && String(r.content).startsWith("file:"))
          .map((r) => ({ id: String(r.id), path: String(r.content).slice("file:".length) }));
        return { items, count: items.length } as unknown as T;
      }
      /*
       * ===== 第 45 轮接线的四条引擎命令 =====
       *
       * 它们原来在假端口里落到末尾的 `throw 未实现的命令` —— 于是"维护接了它们"
       * 这件事在测试里**只能测到失败分支**（真实语义一条都测不到）。
       * 这里按真引擎的返回形状逐条实现（`lib.rs::audit_prune` / `audit_stats` /
       * `storage_compact`、`engine.rs::integrity_check`），
       * 并保留"测试双不得比实现更宽松"这条要求：形状与字段名逐字对齐。
       */
      /*
       * `settings.set`：真引擎 `repo::settings_set` 是 `INSERT … ON CONFLICT(key) DO UPDATE`。
       *
       * ⚠️ 补它的理由（第 45 轮）：假端口原来对这条命令落到"通用 persist 返回 0"——
       * 于是**任何"把状态写进 settings"的生产代码在测试里都静默不生效**。
       * 实测踩到：完整性检查的节流时间戳写不进去 → 第二次维护又跑满一次 `quick_check`
       * （"12 小时内不重复"这条契约在测试里根本验不了），而且用例的红点是
       * "读不到时间戳"，看起来像被测代码的错。
       */
      if (command === "settings.set") {
        const key = String((params as { key?: unknown } | undefined)?.key ?? "");
        if (!key) throw new Error("fake-port: settings.set 需要 key");
        const value = String((params as { value?: unknown } | undefined)?.value ?? "");
        const target = table("settings");
        const idx = target.findIndex((r) => r.key === key);
        if (idx >= 0) target[idx] = { ...target[idx], value };
        else target.push({ key, value });
        return { written: 1, key } as unknown as T;
      }
      /**
       * `checkpoint`：真引擎 `lib.rs:222` → `engine.checkpoint()` =
       * `PRAGMA wal_checkpoint(TRUNCATE)`（成功不返回内容，失败才报错）。
       *
       * 为什么补它（第 62 轮）：凭据封存之后要回收"旧明文的字节残留"，第一步就是折 WAL；
       * 假端口原来落到末尾的 `未实现的命令 checkpoint`，于是这条路径在测试里
       * **只能测到失败分支**（与下面四条是同一个教训）。
       */
      if (command === "checkpoint") {
        return undefined as unknown as T;
      }
      if (command === "audit.prune") {
        const before = Number((params as { before?: unknown } | undefined)?.before ?? NaN);
        // 真引擎里 `before` 是**必填**（`repo::req_i64`），缺了直接报错
        if (!Number.isFinite(before)) {
          throw new Error("fake-port: audit.prune 需要 before（毫秒水位线，真引擎里是必填）");
        }
        /** `storage_audit` 的现状（真引擎 `audit.stats` 的等价实现：行数 / 最早 / 最晚） */
        const auditStats = () => {
          const rows = table("storage_audit");
          if (rows.length === 0) return { count: 0, oldest: null as number | null, newest: null as number | null };
          const times = rows.map((r) => Number(r.at ?? 0));
          return { count: rows.length, oldest: Math.min(...times), newest: Math.max(...times) };
        };
        const target = table("storage_audit");
        const kept = target.filter((r) => Number(r.at ?? 0) >= before);
        const removed = target.length - kept.length;
        tables.set("storage_audit", kept);
        const stats = auditStats();
        return {
          removed,
          before,
          remaining: stats.count,
          oldest: stats.oldest,
          newest: stats.newest,
        } as unknown as T;
      }
      if (command === "audit.stats") {
        const rows = table("storage_audit");
        if (rows.length === 0) {
          return { count: 0, oldest: null, newest: null } as unknown as T;
        }
        const times = rows.map((r) => Number(r.at ?? 0));
        return {
          count: rows.length,
          oldest: Math.min(...times),
          newest: Math.max(...times),
        } as unknown as T;
      }
      if (command === "storage.compact") {
        /**
         * 真引擎按阈值（默认 8 MiB 且 25%）决定做不做整库重写。
         *
         * 内存假端口没有页/空闲页的概念，用一个显式开关模拟两种形态 ——
         * **默认走 `performed: false`**（小库的正常形态，真机探针实测同一份库就是它）。
         * `opts.compactReclaims` 用来验"跑了并回收了 N 字节"那一条分支。
         */
        const reclaim = opts.compactReclaims ?? 0;
        if (reclaim <= 0) {
          return {
            performed: false,
            reason: "空闲页规模未达阈值（不做整库重写）",
            page_size: 4096,
            page_count: 0,
            freelist_count: 0,
            free_bytes: 0,
            free_ratio: 0,
            auto_vacuum: 2,
          } as unknown as T;
        }
        return {
          performed: true,
          before_bytes: reclaim * 2,
          after_bytes: reclaim,
          reclaimed_bytes: reclaim,
          freelist_before: Math.ceil(reclaim / 4096),
          freelist_after: 0,
          auto_vacuum_before: 0,
          auto_vacuum_after: 2,
          elapsed_ms: 10,
        } as unknown as T;
      }
      if (command === "integrity_check") {
        // 真引擎：`PRAGMA quick_check` → `{ ok, detail }`
        return (opts.integrityFailure
          ? { ok: false, detail: opts.integrityFailure }
          : { ok: true, detail: "ok" }) as unknown as T;
      }
      if (command === "context_epochs.upsert") {
        const row = { ...(params as Record<string, unknown>) };
        const rows = table("context_epochs");
        const idx = rows.findIndex((r) => String(r.id) === String(row.id));
        if (idx >= 0) rows[idx] = row; else rows.push(row);
        return { written: 1, id: row.id } as unknown as T;
      }
      if (command === "context_epochs.list") {
        /**
         * 排序必须与真引擎逐字同口径（`repo.rs::context_epochs_list`）：
         * `created_at DESC, seq DESC`。`seq` 对 compact 路径是进程内计数器，
         * 重启归零后新 epoch 的 seq 可能比老的小 —— 先比 seq 会把老 epoch 当"最新"。
         * 测试双比实现更宽松就等于没测（本仓既有纪律）。
         */
        const rows = table("context_epochs")
          .filter((r) => String(r.session_id) === String((params as Record<string, unknown>).session_id))
          .sort((a, b) => Number(b.created_at ?? 0) - Number(a.created_at ?? 0) || Number(b.seq ?? 0) - Number(a.seq ?? 0))
          .slice(0, Number((params as Record<string, unknown>).limit ?? 100));
        return { items: rows } as unknown as T;
      }
      throw new Error(`fake-port: 未实现的命令 ${command}（测试双不得比实现更宽松）`);
    },
  };

  // ===== 通用域镜像（`domainPort` 只认 rust，且要求 domains.ensureLoaded 存在）=====
  const ready = new Set<string>();
  /** 正在加载的表（异步就绪模式下的"加载窗口"） */
  const loading = new Set<string>();
  let asyncLoad = opts.asyncLoad ?? false;
  /**
   * 走完一次"加载"：标为就绪并通知**所有**等待者。
   *
   * ⚠️ **顺序有意为之**：先 `loading.delete` 再 `ready.add`，最后才回调 ——
   * 真端口里 `loading` 是在 `finally` 里清掉的，回调则在 `.then` 里按"isReady"
   * 过滤。三者顺序错了，"就绪回调"与"仍在加载"就会同时为真，
   * 写路径会既排队又当场写，重放就变成重复写。
   *
   * ⚠️ **回调必须攒起来、加载完成时全部触发**（第 20 轮修正）。
   * 真实端口的 `ensureLoaded` 在 `loading` 期间会把 `onLoaded` 挂到
   * **已经在途的那个 job** 上（`this.loading.get(table)?.then(...)`），
   * 所以"窗口期内再注册一个回调"同样是有效的。早先这里在 `loading` 时直接
   * `return`，那个回调就**永远不触发** —— 于是"我要等这批数据就绪"这类调用
   * （`domainEnsureLoaded`、以及写队列的重放）在假端口的异步模式下静默失效。
   */
  const pendingCallbacks = new Map<string, Array<() => void>>();
  const completeLoad = (name: string, onLoaded?: () => void) => {
    loading.delete(name);
    ready.add(name);
    onLoaded?.();
    for (const cb of pendingCallbacks.get(name) ?? []) cb();
    pendingCallbacks.delete(name);
  };
  /** 永不就绪的表（B 态载体）：见 FakeStoragePortOptions.neverReady */
  const neverReady = new Set(opts.neverReady ?? []);
  /**
   * "加载失败"的表（FIX-X）：`ensureLoaded` **先进入 `loading`**（让写路径正确判定
   * "正在加载 → 排队"），随后清掉 `loading` 但**不置就绪、不回调**，
   * 并把表挪进 `neverReady` —— 这就是真端口 `.catch` 之后的观测态。
   * 详见 `FakeStoragePortOptions.domainsFailLoading`。
   */
  const loadFailures = new Set(opts.domainsFailLoading ?? []);
  /**
   * ⚠️ `loading` **必须保持"曾经发起过加载"的痕迹**，不能在失败时删掉。
   *
   * 真端口失败后 `isLoading` 是 false，但它同时会把表从 `refused` 退避里放出来
   * （下次 `ensureLoaded` 会重新发起）。这里的等价物是：`isLoading` 报 false，
   * 但表**仍然"知道自己在加载中"** —— 否则 `applyWrite` 会以为"这张表已被就绪"，
   * 把镜像写当成成功（真实端口在 `byTable` 未建立时 `applyWrite` 是 no-op）。
   */
  const everLoading = new Set<string>();
  const domains = {
    isReady: (name: string) => ready.has(name) && !neverReady.has(name),
    /**
     * 真端口的 `isLoading`（A-1 的判据来源）。
     *
     * `neverReady` 的表**不算"加载中"**：它是"永远不会就绪"（超上限被拒 / 加载失败），
     * 写路径对这两种态的处置不同（前者排队、后者如实返回"未接手"）——
     * 假端口必须保住这条区分，否则它会比实现更宽松。
     *
     * `domainsFailLoading` 的表在**失败之后**同样报 false（与真端口的
     * `finally { loading.delete }` 一致）；失败之前报 true（那才是"加载窗口"）。
     */
    isLoading: (name: string) => loading.has(name) && !neverReady.has(name),
    ensureLoaded: (name: string, onLoaded?: () => void) => {
      if (neverReady.has(name)) return; // 永不就绪：不回调，与真端口"加载失败不回调"一致
      if (ready.has(name)) {
        onLoaded?.();
        return;
      }
      if (loading.has(name)) {
        // 已在加载：把回调挂到"这次加载完成时"（真端口挂的是在途 job，语义一致）
        if (onLoaded) {
          const list = pendingCallbacks.get(name) ?? [];
          list.push(onLoaded);
          pendingCallbacks.set(name, list);
        }
        return;
      }
      everLoading.add(name);
      if (loadFailures.has(name)) {
        /*
         * "加载失败"：与真端口 `.catch` + `.finally` 逐条对齐 ——
         * `loading` 清掉、`loaded` **不置位**、`onLoaded` **永不触发**；
         * 并把表挪进 `neverReady`（对调用方来说，两者的观测态是同一个）。
         */
        loading.add(name);
        void Promise.resolve().then(() => {
          loading.delete(name);
          neverReady.add(name);
        });
        return;
      }
      if (!asyncLoad) {
        completeLoad(name, onLoaded);
        return;
      }
      /*
       * **异步就绪**：把"完成加载"排到下一个微任务。
       *
       * 这就是 A-1 的复现条件 —— 同一次同步调用里先 `ensureLoaded()` 再判 `isReady()`，
       * 在真端口上必然拿到"还没好"。默认关掉它是为了不动既有基线（见文件头）。
       */
      loading.add(name);
      void Promise.resolve().then(() => {
        if (loading.has(name)) completeLoad(name, onLoaded);
      });
    },
    all<R>(name: string): R[] {
      return table(name).map(cloneRow) as R[];
    },
    find<R>(name: string, where: Record<string, unknown>): R[] {
      return table(name)
        .filter((r) => matches(r, where))
        .map(cloneRow) as R[];
    },
    findOne<R>(name: string, where: Record<string, unknown>): R | null {
      const hit = table(name).find((r) => matches(r, where));
      return hit ? (cloneRow(hit) as R) : null;
    },
    count: (name: string) => table(name).length,
    applyWrite(name: string, row: Row, primaryKey = primaryKeyOf(name)) {
      const target = table(name);
      const idx = target.findIndex((r) => r[primaryKey] === row[primaryKey]);
      /*
       * ⚠️ **未提供的列不许把已有值抹成 0/undefined**（A-7/A-3）。
       *
       * 早先这里直接 `{...target[idx], ...row}`：一旦某个调用点传进来的行里
       * 带着 `hidden: undefined`（"我没要改这一列"），展开就会**覆盖**掉已有值。
       * 真实端口在 `RustMessageMirror.applyWrite` 里的处置是"未提供 = 保留"，
       * 假端口必须与之一致 —— 测试双比实现宽松，缺陷就永远测不出来。
       */
      const patch: Row = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === undefined) continue;
        patch[k] = v;
      }
      if (idx >= 0) target[idx] = { ...target[idx], ...cloneRow(patch) };
      else target.push(cloneRow(patch));
      /*
       * ⚠️ 这里**只**把"曾经发起过加载"的表标成就绪（FIX-X）。
       *
       * 真端口 `RustDomainMirror.applyWrite` 的头两行是 `const list = this.byTable.get(table);
       * if (!list) return;` —— **镜像不存在时它是彻底的空操作**（`byTable` 只在
       * `loadTable` 成功后才建立）。而假端口早先无条件 `ready.add(name)`，
       * 等于"写一次就等于这张表已经加载完了"：加载失败之后的镜像写会**假装成功**
       * （真实端口那边什么都没发生），于是"加载失败 → 队列滞留"这条路径
       * 在测试里会被这个副作用掩盖（`isReady` 突然变真 → 队列被当成重放成功清掉）。
       *
       * `everLoading` 记录"这张表发起过加载"：正常路径下它必然为真（`ensureLoaded`
       * 先跑），所以既有用例的行为不变；只有"从未加载就写镜像"这种形态才被挡下。
       */
      if (everLoading.has(name)) ready.add(name);
    },
    applyWriteMany(name: string, rows: Row[], primaryKey = primaryKeyOf(name)) {
      for (const row of rows) domains.applyWrite(name, row, primaryKey);
    },
    applyDelete(name: string, where: Record<string, unknown>) {
      tables.set(
        name,
        table(name).filter((r) => !matches(r, where)),
      );
    },
    applyDeleteWhere(name: string, match: (row: Row) => boolean) {
      const before = table(name).length;
      tables.set(
        name,
        table(name).filter((r) => !match(r)),
      );
      return before - table(name).length;
    },
    replaceTable(name: string, rows: Row[]) {
      tables.set(name, rows.map(cloneRow));
      ready.add(name);
    },
  };

  // ===== 配置面扩展域（quick_phrases / mcp_servers / memory）=====
  //
  // 真实端口（`RustDataPort.configDomain`）在 `open()` 时 `warmup()` 一次，
  // 之后 `read()` 永远从快照取值、`patch()` 只改快照（落库靠 `writeThrough` 的命令）。
  //
  // 这里等价映射到内存表：**read 直接按表拼快照**（而不是在 warmup 时拷贝一份），
  // 这样"测试先往表里塞数据、再调 loadXxx"的既有写法仍然成立 ——
  // 快照式拷贝会让那一类用例突然读不到东西（那是测试基座的偏差，不是产品行为）。
  type ConfigSnapshotLike = { quickPhrases: Row[]; mcpServers: Row[]; memory: string };
  let configDomainWarmed = opts.configWarmed ?? true;
  const configSnapshots: Array<Partial<ConfigSnapshotLike>> = [];
  const readConfigSnapshot = (): ConfigSnapshotLike => {
    const fromPatches = Object.assign({}, ...configSnapshots) as Partial<ConfigSnapshotLike>;
    return {
      quickPhrases: (fromPatches.quickPhrases ?? table("quick_phrases")).map(cloneRow),
      mcpServers: (fromPatches.mcpServers ?? table("mcp_servers")).map(cloneRow),
      memory:
        fromPatches.memory ??
        String((table("memory").find((r) => r.id === "default") ?? {}).content ?? ""),
    };
  };
  const configDomain = {
    isWarmed: () => configDomainWarmed,
    async warmup(): Promise<ConfigSnapshotLike> {
      configDomainWarmed = true;
      return readConfigSnapshot();
    },
    read<T>(pick: (s: ConfigSnapshotLike) => T, fallback: T, scope: string): T {
      if (!configDomainWarmed) {
        reportFakeFailure(scope, new Error("配置面尚未预热"));
        return fallback;
      }
      try {
        return pick(readConfigSnapshot());
      } catch (e) {
        reportFakeFailure(scope, e);
        return fallback;
      }
    },
    /** 与真实端口一致：只改镜像；落库由调用方的 `writeThrough` 负责 */
    patch(patch: Partial<ConfigSnapshotLike>): void {
      configSnapshots.push(patch);
    },
    stats() {
      const s = readConfigSnapshot();
      return {
        warmed: configDomainWarmed,
        quickPhrases: s.quickPhrases.length,
        mcpServers: s.mcpServers.length,
        memoryBytes: s.memory.length,
        failures: writeFailures,
      };
    },
    bumpFailure() {
      writeFailures += 1;
    },
  };

  // ===== 引擎面 =====
  const health = (): StorageHealth =>
    ({ ok: true, tables: tables.size, engine: "rust", ftsModule: "fts5" }) as StorageHealth;
  const engine: StorageEnginePort = {
    async open() {
      return health();
    },
    async close() {
      /* 内存端口无资源可释放 */
    },
    async health() {
      return health();
    },
    async integrityCheck() {
      return { ok: true, detail: "fake-port" };
    },
    async checkpoint() {
      /* 无 WAL */
    },
  };

  return {
    kind: opts.kind ?? "rust",
    engine,
    data,
    config,
    append,
    // 下面这些不在 `StoragePort` 声明里（迁移期扩展能力），但产品代码会运行时探测它们。
    // 探测不到时产品会"继续走旧库"—— 那正是这套删除工作要消灭的分支，所以这里必须如实提供。
    ...({
      domains,
      messages,
      events,
      configDomain,
      /**
       * 遥测的**按需查询**（与真端口 `RustStoragePort.queryTelemetry` 同形：
       * 一页拉完、查完即弃、不驻留镜像）。
       *
       * 为什么必须补：`TelemetryCollector.query()` 只读 `refreshTelemetryProjection()`
       * 生成的投影，而投影的唯一来源就是这个方法。假端口原来没有它 ⇒
       * `refreshTelemetryProjection()` 直接返回 0 行 ⇒ **任何遥测读取在测试里恒为空**
       * （审计类判据只能改写成「看 flush 计数」，看不到事件内容）。
       *
       * 排序取 `timestamp` 升序：真端口走 `crud.list`（按行序/主键返回），
       * 投影的「尾部 = 最新」假设对两种实现都成立；这里不声称与真引擎逐字同序。
       */
      async queryTelemetry(options: { limit?: number; offset?: number } = {}) {
        const rows = [...table("telemetry_events")].sort(
          (a, b) => Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0),
        );
        const offset = Math.max(0, Number(options.offset ?? 0));
        const limit = options.limit === undefined ? rows.length : Math.max(0, Number(options.limit));
        return rows.slice(offset, offset + limit).map(cloneRow);
      },
      applyMessageWrite: (row: Row) => messages.applyWrite(row),
      applyMessageDelete: (sid: string, ids: string[]) => messages.removeByIds(sid, ids),
      applyMessageTrim: (sid: string, ids: string[]) => messages.applyTrim(sid, ids),
      appendEventAsync: (sid: string, type: string, payload: string, timestamp: number, placeholderSeq: number) => {
        try {
          /**
           * ⚠️ 落库用的 seq **必须就是 `appendLocal` 已分配的那个**。
           *
           * 这里起初另取了一个流水号，然后 `reconcile` 把镜像行从 `placeholderSeq` 改到它 ——
           * 而那个流水号在**另一个会话**里可能已被占用，于是两条行挤到同一个 seq 上，
           * 读出来就少了一条（实测症状：压缩后 `session_meta` 消失，而它本该"永不删除"）。
           * 真实端口用 `r.seq`（引擎分配的真实水位）对账，这里的等价物就是"占位即真实"。
           */
          const real = placeholderSeq;
          persist("events.append", {
            session_id: sid,
            event_type: type,
            payload,
            timestamp,
            seq: real,
          });
          events.reconcile(sid, placeholderSeq, real);
        } catch (e) {
          reportFakeFailure("appendEventAsync", e);
        }
      },
      appendEventBatchAsync: (
        sid: string,
        list: Array<{ type: string; payload: string; timestamp: number; placeholderSeq: number }>,
      ) => {
        for (const e of list) {
          try {
            // 同 appendEventAsync：落库 seq 必须等于已分配的那个（见那里的注释）
            const real = e.placeholderSeq;
            persist("events.append", {
              session_id: sid,
              event_type: e.type,
              payload: e.payload,
              timestamp: e.timestamp,
              seq: real,
            });
            events.reconcile(sid, e.placeholderSeq, real);
          } catch (err) {
            reportFakeFailure("appendEventBatchAsync", err);
          }
        }
      },
      /**
       * 与 Rust `events_compact` **逐字对齐**（`repo.rs`）：
       * 1. 锚点必须存在（否则报错，绝不凭空造一条孤立快照）；
       * 2. `INSERT OR REPLACE` 快照到 `snapshotSeq`（不是"再插一条"——是**替换那条事件**）；
       * 3. `DELETE ... WHERE seq < cutoff AND event_type <> 'session_meta'`。
       *
       * ⚠️ 这里先前写成了"再删一遍 seq < cutoff"，而 `replaceSession` 已经把镜像整理好了 ——
       * 同一条规则施加两次就把**刚写进去的快照**也删掉了（症状：压缩后整段历史消失）。
       * 镜像的乐观更新由调用方负责，这里只做与引擎等价的那两条。
       */
      compactEventAsync: (sid: string, snapshotSeq: number, cutoffSeq: number, payload: string) => {
        try {
          const anchor = table("session_events").find(
            (r) => r.session_id === sid && Number(r.seq) === snapshotSeq,
          );
          if (!anchor) throw new Error(`锚点事件不存在：session=${sid} seq=${snapshotSeq}`);
          anchor.event_type = "session_snapshot";
          anchor.payload = payload;
          anchor.timestamp = Date.now();
          persist("events.compact", { session_id: sid, snapshot_seq: snapshotSeq, cutoff_seq: cutoffSeq, payload });
          /*
           * ⚠️ 与真 SQL **逐字一致**（A-7，第 20 轮）。
           *
           * `repo.rs::events_compact` 的第二条只有两个条件：
           * ```sql
           * DELETE FROM session_events
           *  WHERE session_id = ?1 AND seq < ?2 AND event_type <> 'session_meta'
           * ```
           * 本假端口早先还多两条豁免（`seq !== snapshotSeq`、`event_type !== "session_snapshot"`），
           * 于是它**比真引擎宽松**：真机上"快照被自己的删除规则带走"（症状是压缩后
           * 整段历史消失）在测试里永远不会发生。测试双比实现宽松 = 缺陷测不出来，
           * 所以这两条豁免删除。
           */
          tables.set(
            "session_events",
            table("session_events").filter(
              (r) =>
                !(
                  r.session_id === sid &&
                  Number(r.seq) < cutoffSeq &&
                  r.event_type !== "session_meta"
                ),
            ),
          );
        } catch (e) {
          reportFakeFailure("compactEventAsync", e);
        }
      },
      deleteEventsAsync: (sid: string) => {
        try {
          /**
           * 落库标签用**真命令名** `events.delete_session`（`COMMANDS` 白名单里的那一个）。
           *
           * 早先这里写的是 `events.delete` —— 那个名字在真引擎里**不存在**
           * （会得到 `UNSUPPORTED`）。`__writes()` 是"确实写穿了"的判据，
           * 标签不能是假端口自己发明的名字，否则断言的是与真引擎无关的字符串。
           *
           * ⚠️ **这里刻意不复刻引擎的批量删除闸门**（>50 行要 `confirm_bulk`）：
           * 本方法在假端口里是"整个 `RustEventsPort.deleteEventsAsync` 的替身"，
           * 而"传不传 `confirm_bulk`"这件事发生在**被替掉的那段生产代码里** ——
           * 假端口看不到参数，也就无法据此判定。想守那条契约只能在**真端口 + 记录型
           * transport** 上断言（见 `rust-port-event-delete.test.ts`），
           * 或者去引擎侧（已有 Rust 用例 `events_delete_session_respects_the_cascade_gate`）。
           * 在这里假装复刻，只会得到一条**永远为真**的断言（第 55 轮试过这个写法）。
           */
          persist("events.delete_session", { session_id: sid });
          tables.set(
            "session_events",
            table("session_events").filter((r) => r.session_id !== sid),
          );
        } catch (e) {
          reportFakeFailure("deleteEventsAsync", e);
        }
      },
    } as object),
    __table(name: string) {
      return table(name).map(cloneRow);
    },
    __writeFailures() {
      return writeFailures;
    },
    __writes() {
      return writeLog.map((w) => ({ ...w }));
    },
    __durable(sessionId: string) {
      return [...durableOf(sessionId)];
    },
    __setAsyncLoad(on: boolean) {
      asyncLoad = on;
    },
    __seedMessages(rows: Row[]) {
      const t = table("messages");
      for (const r of rows) t.push(cloneRow(r));
    },
  } as FakeStoragePort;
}
