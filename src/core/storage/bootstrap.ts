/**
 * 存储迁移的启动引导（P3）：把 Rust 端口注册进端口注册表，并**如实上报**失败。
 *
 * ## 回滚开关（这是本文件存在的第二个理由）
 *
 * 迁移期必须能"一键退回 WASM"。开关是 **localStorage**（而不是数据库里的设置）——
 * 这是刻意选择：如果开关存在数据库里，那么"数据库读不出来"时你就无法回退，
 * 而那恰好是最需要回退的时刻。存储层的开关必须住在存储层之外。
 *
 *   localStorage.setItem("codem-storage-engine", "wasm")   // 强制回退（改完刷新即生效）
 *   localStorage.setItem("codem-storage-engine", "rust")   // 强制走 Rust
 *   删除该键 = 默认（迁移期间由 DEFAULT_ENGINE 决定）
 *
 * ## 失败为什么要上报而不是静默
 *
 * 如果 Rust 引擎打不开（磁盘满、库损坏、被别的进程锁住），而代码只是 `catch {}`，
 * 那么所有走端口的读写都会变成"同步读拿到默认值 + 写入静默丢失" ——
 * 这正是本项目一直在消灭的 B 类"假成功"。所以这里统一走 `reportActionFailure`，
 * 让用户和日志都能看见。
 */

import { getStoragePort, hasStoragePort, setStoragePort, type StoragePort } from "./port";
import { RustStoragePort, type StorageTransport } from "./rust-port";
import { reportActionFailure, reportAdvisory, reportPersistFailure } from "./persist-failure";
import { domainEnsureLoaded } from "./domain-store";

/**
 * 默认引擎（P5 第 2 段：已切到 `rust`）。
 *
 * ## 为什么现在敢切
 *
 * 切换的前提不是"代码写完了"，而是**默认路径上不再有只能靠 WASM 才能工作的域**。
 * 切之前逐条查过并补上了：
 * - `projects` 域（真机上 `createProject` 直接抛 sql.js 的
 *   "tried to bind a value of an unknown type (undefined)" —— 它一直没接过端口）；
 * - `message_feedback` 的四列（`note` / `version` / `created_at` / `updated_at`）
 *   原来只在 `llm/feedback.ts` 里运行期 ALTER，真源与 Rust 侧都没有 →
 *   宽松版反馈在 Rust 引擎下**写不进去**（真机复现，已修）；
 * - `llm/feedback.ts` 的四个操作全部改走域端口。
 *
 * ## ✅ 回滚开关与"引擎选择"都已退役（第 15 轮退役开关，第 18 轮删掉最后一点痕迹）
 *
 * 迁移期靠 `localStorage["codem-storage-engine"] = "wasm"` 一键回退到旧引擎。
 * 现在 **SQLite 引擎已经完全从渲染进程移除**（L1 清零：`sql.js` 依赖与 wasm 资源都已删除），
 * 那个开关没有可回退的目标了 —— 继续留着它只会制造一个**假的**安全感：
 * 用户以为"切回去还能用"，实际切过去没有任何引擎可用。
 *
 * 所以**"选择引擎"这件事本身不存在了**：`selectedEngine()` / `DEFAULT_ENGINE` /
 * `STORAGE_ENGINE_KEY` 三个符号在这一轮一起删除（留着的唯一理由是"清理历史 localStorage 键"，
 * 而那件事由 `settings` 的启动清理按字符串直接做，不需要这个常量）。
 *
 * 真正的回退手段是**应用级**的：装回上一版安装包 + 旧库 `codem-db.bin` 始终只读不改。
 */

/**
 * ⚠️ **第 139 波：这张表已经搬到端口里**（`rust-port.ts::DOMAIN_MIRROR_ROW_LIMITS`）✗→✓。
 *
 * 原因是真机教训 ✓：放在这里时，只有**预取**这一条路径带着覆盖 ✓，
 * 而 `messages` / `telemetry_events` 根本不在预取清单里 ✓ ——
 * 它们走 `domainPort()`（**不传覆盖** ✗）⇒ 真机上照旧报
 * 「表 messages 超过镜像上限 5000 行」✗（用户第二次报障：测试都在空转 ✗）。
 *
 * 结论：**安全默认值必须由拥有数据的层兜住** ✓。
 */
export type StorageBootResult =  | {
      kind: "registered";
      engine: "rust";
      /** 本次调用是否真的完成了打开与预热（false = 复用已注册的端口） */
      opened: boolean;
      /** 健康快照。复用已注册端口时为 undefined —— 调用方不得据此判断"引擎坏了" */
      health?: { ready: boolean; path?: string; tables?: number; journalMode?: string };
    }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; error: unknown };

/**
 * **存储端口就绪的单飞承诺**（第 233 轮审计 · P1 启动顺序）。
 *
 * ## 缺陷形态（每次启动都发生，不是偶发）
 *
 * `App.tsx` 里两条 effect 并行起跑：
 * - 「Cordis 初始化」→ `getLLMEngine()` → `getMemoryService()` → **同步** `load()`；
 * - 「存储引导」→ `registerRustStoragePort()` → `await port.start()`（开库 + 预热，异步）。
 *
 * 于是记忆**必然**先读、端口**必然**后到，每次启动都会打出：
 *
 * ```
 * [Advisory] memory.load：记忆尚未就绪（启动期暂时状态…）：没有可用的存储端口
 * [memory] 迁移推迟（不写标记、不覆盖）：没有可用的存储端口
 * ```
 *
 * 后果有三条，都不是"看起来吵"这么简单：
 * 1. **fail-closed 窗口**：`loadState.ok=false` 期间所有记忆写入被拒（`save()` 只兜一次重试）；
 * 2. **迁移被推迟**：这段时间打开记忆面板会看到"为什么没迁移"的解释，而它只是启动顺序问题；
 * 3. **真故障被噪声淹没**：真正的"没有存储"与这个启动竞态**输出一模一样**，排查时无法区分。
 *
 * ## 修法
 *
 * 把"端口就绪"变成**一个可以被 await 的事实**：`ensureStoragePortRegistered()` 单飞缓存
 * 同一个注册承诺；`getCordisContext()` 先 await 它、再构造引擎 ⇒ 记忆的第一次 `load()`
 * 一定看得见端口（或看见一个**确定的**失败）。
 *
 * 幂等：重复调用返回同一个承诺；注册失败也缓存结果（不反复重试开库 —— 那是启动期的抖动放大器）。
 */
let storagePortRegistration: Promise<StorageBootResult> | null = null;

/**
 * @param transport 仅判据/测试使用（注入假的 IPC）；生产调用不传，走真实 `invoke`。
 *   单飞语义：**第一次**调用的 transport 生效，后续调用复用同一个承诺。
 */
export function ensureStoragePortRegistered(transport?: StorageTransport): Promise<StorageBootResult> {
  if (hasStoragePort()) return Promise.resolve({ kind: "registered", engine: "rust", opened: false });
  if (!storagePortRegistration) {
    storagePortRegistration = registerRustStoragePort(transport).catch(
      (error): StorageBootResult => ({ kind: "failed", error }),
    );
  }
  return storagePortRegistration;
}

/** 仅判据/测试使用：清掉单飞缓存（生产代码不许调） */
export function __resetStoragePortRegistrationForTests(): void {
  storagePortRegistration = null;
}

/**
 * 注册 Rust 存储端口并预热配置面。
 *
 * - 已经注册过 → 幂等复用（热重载 / StrictMode 双调用不会重复预热）
 * - 打开失败 → 上报 + 返回 `failed`，**绝不注册一个半死的端口**
 *   （注册了但不可用最危险：调用方以为有后端，实际全部静默失败）
 */
export async function registerRustStoragePort(
  transport?: StorageTransport,
  label = "storage.bootstrap",
): Promise<StorageBootResult> {
  /**
   * 第 18 轮：这里原来先问一次 `selectedEngine()`（"本次要用哪个引擎"）。
   * 那个选择**已经不存在了** —— 旧引擎（sql.js）整体删除，端口是唯一实现。
   * 留着这个分支只会让读代码的人以为"还有另一种可能"。
   */
  if (hasStoragePort()) {
    /**
     * 第 19 轮：这里原来还有一次 `if (existing.kind === "rust")` 的判别，
     * 以及它后面那条"已注册为 wasm 却要求 rust → 如实上报 + 返回 failed"的分支。
     *
     * 那条分支**恒不成立**：`kind` 已收成字面量 `"rust"`（唯一实现），
     * 任何已注册的端口都必然是 rust 端口。也就是说"端口类型冲突"这个失败原因
     * 在这一版构建里不可能发生 —— 留着它只会让人以为"还有另一种端口会被注册"。
     *
     * 判据因此收成一条：**端口在不在**（在就复用、不在就注册）。
     */
    // 复用：**不重复预热**（StrictMode 双调用 / 热重载都会走到这里）。
    // 注意 `opened: false` + 无 health：调用方不得拿"没有 health"当成"引擎没就绪"。
    return { kind: "registered", engine: "rust", opened: false };
  }

  const port = new RustStoragePort(transport, (stream, e, note) => {
    reportActionFailure(`${label}.${stream}`, e, note);
  });

  try {
    /**
     * 第 18 轮：这里原来会 `markLegacyDbNotUsed()`（告诉最底层"本进程不用旧库"，
     * 好让那些"端口没接手就回退旧库"的分支拿到 null 而不是抛 `Database not initialized`）。
     *
     * 那个调用连同旧引擎一起删掉了：现在**没有任何回退分支、也没有旧库句柄** ——
     * 端口没注册就是没有存储（`storageUnavailable()` 为真），写入路径会如实上报。
     */
    const health = await port.start();
    setStoragePort(port);
    /**
     * ## R2（第 187 波复审）：**端口注册成功后立刻让记忆域重读一次**
     *
     * 现场：`MemoryService` 是懒单例，而它的构造点（`LLMEngine` 构造 → `getMemoryService()`）
     * 在生产里**早于**本函数 —— 那个时刻端口还不存在，于是 `load()` 把"读不到"记成
     * `loadState.ok === false`，此后**所有写入都被拒**（这是 I1 刻意要的 fail-closed）。
     * 而全仓唯一的 `reload()` 只在用户打开「记忆系统」面板时才被调用
     * ⇒ 用户不打开面板时，整个会话的记忆一条都存不下，每回合自动提取还会弹成可见失败
     * （表现为"时好时坏"）。
     *
     * 所以这里在**唯一的端口注册点**补一次重读：不依赖任何用户动作，也不依赖界面挂载。
     * （`MemoryService.save()` 里另有"未就绪时写前重试一次"的兜底，两条一起把这条路堵死。）
     *
     * 只动**已经存在**的单例（`hasMemoryServiceInstance()`），绝不在这里凭空构造它 ——
     * 否则每次注册端口都会多一个实例，而"单例"这个前提会被自己破坏。
     *
     * ## F2（第 188 波复审）：这里的 `catch` 与 memory 侧**同形**，必须一起说清
     *
     * `reload()` 会清表再 `load()`，而 `load()` 的迁移段是**读盘的后半段**。修复前
     * `MemoryService.load()` 在迁移之前就把 `loadState.ok` 置真 ⇒ `load()` 抛出时
     * 那个"读成功"的标记留在原处、`retryLoadIfPossible()` 的 merge-back 也不会执行。
     * 现在 memory 侧把迁移异常**收在 `load()` 内部**（降级成"读失败 + memory.load 上报"），
     * 所以：
     * - 走到这个 catch 说明是**更外层**的意外（模块加载失败等），此时记忆域**没有**被置成
     *   "读成功"——`loadState` 的降级由 memory 自己负责，这里**不**假装重读成功；
     * - 攒下的条目由 `retryLoadIfPossible()` 的 finally 保住（端口注册路径不经过它，见下）。
     */
    try {
      const { hasMemoryServiceInstance, getMemoryService } = await import("../memory/memory");
      /*
       * RELOAD-1：`reload()` 现在是异步的（先等在途写入落定、再读最新确认内容）——
       * 这里必须 `await`，否则紧随其后的启动流程会在"还没读回来"的窗口里读到空内存态。
       */
      if (hasMemoryServiceInstance()) await getMemoryService().reload();
    } catch (e) {
      /*
       * F2：这里**只留日志**是**刻意的**，但理由与修复前不同（原理由"失败不改变任何结论"
       * 在抛异常支不成立，已作废）。现在的理由是：`reload()` 内部的失败**全部**已经由
       * `load()` → `memory.load` 如实上报过（端口没就绪那类暂时性失败进 advisory、
       * 结论性失败走 action；迁移抛出 → action 上报 + `ok` 保持 false ⇒ 写入走
       * `memory.saveRefused`）。这里再报一条只会让同一次失败在界面上出现两遍
       * （同一区域的重复告警）。
       */
      console.warn("[Storage] 端口注册后重读记忆失败（记忆写入会如实拒绝并上报）:", e);
    }
    /**
     * **陈旧二进制守卫**（第 45 轮线协议审计 P2-8）。
     *
     * ## 这条守卫补的是什么
     *
     * `capabilities()`（`storage_capabilities`）在生产代码里**零消费者** —— 引擎能自省
     * 自己实现了哪些命令，但渲染侧从不问。于是"装了一个旧的（或被部分替换过的）引擎二进制"
     * 这件事没有任何运行时信号：渲染侧照常发命令，引擎逐条回 `UNSUPPORTED`，
     * 表现为"某些功能莫名其妙不生效"，而不是"引擎版本不对"。
     * `src-tauri/src/storage.rs` 的注释里记着这种事故**已经踩过两次**。
     *
     * 所以在这里问一次命令清单，并把"缺命令"变成一条**明确、可见、可诊断**的失败。
     *
     * ## 为什么只查一小组"长期存在"的命令
     *
     * 判据不是"重要"，而是"**任何一个健康的引擎都必然有**"：这一组从迁移完成起就在
     * `COMMANDS` 里，缺任何一条都意味着这个二进制不是本版本引擎（而不是"功能没实现"）。
     * 反过来，如果把新加的命令也塞进来，"老版本引擎"与"合法降级"就分不清了 ——
     * 守卫会开始误报，而误报会让真正的信号贬值（这条纪律在本仓库反复出现过）。
     *
     * ## 为什么用"动作失败上报"而不是 `notifyStorageUnavailable`
     *
     * 后者会触发 App 的会话抢救链（把当前会话导成 JSON 并提示用户）—— 那是"引擎完全起不来"
     * 的处置。命令缺失属于"引擎在、但版本不对"：上报 + 留痕就够，不该把用户的界面
     * 推进抢救流程（过度反应同样是一种失真）。
     */
    void assertEngineSupportsCriticalCommands(transport, label);
    /**
     * 诊断入口：在**应用自己的上下文里**跑一条仓储命令并打印结果。
     *
     * 为什么需要它：真机排查时"CLI 读得到、应用读不到"这种分歧最难查 ——
     * CLI 走的是另一个进程、另一次 `Engine::open`，看不见渲染侧端口的真实行为。
     * 这个入口让排查者（以及真机验收脚本，经 CDP）能直接问应用：
     * "你这条命令拿到了什么？"—— 与 `codem-db-cli` 的 `invoke` 同形，
     * 但不接受 SQL、只走白名单命令，所以不放松任何安全边界。
     */
    (globalThis as unknown as Record<string, unknown>).__codemDb = async (
      command: string,
      params: Record<string, unknown> = {},
    ) => {
      const probe = port.data as unknown as {
        command?: <T>(c: string, p?: Record<string, unknown>) => Promise<T>;
      };
      if (probe.command) return await probe.command(command, params);
      return await port.data.execute(command, params);
    };
    /**
     * ## 第 62 轮：**尽早把"数据根目录"解析一次**（预热 `resolveDataRoot()`）
     *
     * 数据根目录 = 引擎**实际使用**的那份库文件所在目录（见 `data-root.ts`），
     * 权威日志 / 附件正文 / 溢出文件 / 索引重建标记都按它落盘 —— 与库必须同属一份数据集。
     *
     * 为什么要预热而不是留给第一次用到时懒解析：
     * 1. **热路径**：第一次写会话日志会连带等一次 `storage_info` IPC；预热把它挪出用户路径；
     * 2. **确定性**：数据根目录在整个进程里是常量，应当在"存储已就绪"这个明确时刻定下来，
     *    而不是由"谁先用到"决定（越晚解析，越多代码在"根目录还没定"的窗口里跑）。
     *    实测这一条是**真的会咬**：单测里 CHAT-016 的追加写在飞行中时 CHAT-017 换掉了
     *    `__TAURI__` 桩，于是那条日志落进了新桩的内存文件系统 —— 解析越晚，窗口越宽。
     *    （生产里 `__TAURI__` 不会中途换，所以那是夹具问题；但它精确地说明了"越晚解析越危险"。）
     *
     * 失败**不抛**：这里的失败语义是"数据根目录解析不出来"，由存储层各自的写路径如实上报
     * （各自都会 catch 并报 `[PersistFailure]`），启动流程不该因此中断。
     */
    void import("./data-root")
      .then(({ resolveDataRoot }) => resolveDataRoot())
      .then(async (info) => {
        /**
         * 非标准位置**必须留下痕迹**（与引擎侧同一条纪律：库不在标准位置时 eprintln 告警）。
         * 否则"数据写到了别处"只能靠翻代码才知道 —— 第 55 轮那次事故就是没人能说出为什么。
         */
        if (info.origin === "app-data-dir") {
          console.warn(
            `[Storage] 数据根目录回退到应用数据目录（${info.fallbackWhy ?? "原因未知"}）：${info.root}`,
          );
        } else if (info.standard === false) {
          console.warn(
            `[Storage] ⚠️ 数据根目录不是标准位置：${info.root}（原因：${info.reason ?? "未说明"}）` +
              `—— 权威日志 / 附件 / 溢出文件都跟着它走`,
          );
        }

        /**
         * ## 第 62 轮：数据目录**台账**（对标 `dsh-desktop` 的 `desktop-data-directory.ts`）
         *
         * 为什么值得单独记一笔：库路径可以被 `CODEM_DB_PATH` 指到别处，而"用户换了数据目录
         * （新目录是空的）"与"用户的数据真的没了"在界面上**长得一模一样**（都是"没有会话、
         * 没有项目"）。台账把"当前在哪、上一处在哪、第几代、新目录当时是空是满"变成可查事实。
         *
         * 三条纪律（详见 `data-home-ledger.ts` 文件头）：**只记账、绝不复制**；
         * 台账放在**标准数据目录**（不是 active 目录，否则一切换就"重置"）；
         * 目录没变时**不重写**（mtime 就是"上次变化的时间"）。
         *
         * 失败**不抛**：台账是诊断设施，写不成也不能挡住启动 —— 但**必须留痕**（不许静默）。
         */
        try {
          const { recordActiveDataHome, describeDataHome } = await import("./data-home-ledger");
          const { getAppDataDir } = await import("../file-api");
          const standardDir = await getAppDataDir();
          if (!standardDir) throw new Error("拿不到标准数据目录");
          const outcome = await recordActiveDataHome(standardDir, info);
          if (outcome.ledgerUnreadable || !outcome.written && outcome.changed) {
            console.warn(`[Storage] ${describeDataHome(outcome)}`);
          } else if (outcome.changed) {
            console.warn(`[Storage] ${describeDataHome(outcome)}`);
          } else {
            console.log(`[Storage] ${describeDataHome(outcome)}`);
          }
        } catch (e) {
          console.warn(
            "[Storage] 数据目录台账不可用（不影响使用，但\"这次数据目录是哪来的\"会缺一条记录）:",
            e,
          );
        }
      })
      .catch((e) => {
        reportPersistFailure(
          "storage.dataRoot",
          e,
          "数据根目录解析失败：本次没有可信的数据落点（拒绝退回相对路径），文件类数据（权威日志 / 附件 / 溢出）将无法落盘",
        );
      });
    return {
      kind: "registered",
      engine: "rust",
      opened: true,
      health: {
        ready: health.ready,
        path: health.path,
        tables: health.tables,
        journalMode: health.journalMode,
      },
    };
  } catch (e) {
    /**
     * ⚠️ 第 18 轮：失败信息改了，并且**广播"存储不可用"**。
     *
     * 旧文案"已保持 WASM 数据库；设置项可能无法保存"是迁移期的话 —— 旧引擎已经不存在，
     * 现在引擎起不来就是**没有存储**。App 收到 `codem:storage-unavailable` 后会
     * 把当前会话抢救成 JSON 并提示用户（这正是旧 `codem:db-fatal` 那条抢救链，
     * 换了生产者而已）。
     */
    reportActionFailure(label, e, "Rust 存储引擎未能启动：本进程没有可用存储（写入会如实上报失败）");
    const { notifyStorageUnavailable } = await import("./health");
    notifyStorageUnavailable("存储引擎未能启动（Rust 侧打开失败）", e instanceof Error ? e.message : e);
    return { kind: "failed", error: e };
  }
}

/**
 * **任何一个健康引擎都必然具备**的命令（陈旧二进制守卫的判据，见 `registerRustStoragePort`）。
 *
 * 刻意只收"迁移完成起就在 `COMMANDS` 里"的那几条：它们的缺失只可能意味着"这个二进制不是
 * 本版本引擎"，而不是"某个功能还没实现"。把新命令也塞进来会让守卫开始误报。
 */
const CRITICAL_ENGINE_COMMANDS: readonly string[] = [
  "settings.get_all",
  "settings.set",
  "events.append",
  "messages.create",
  "messages.upsert_index",
  "messages.get",
  "messages.list",
  "messages.delete",
  "messages.count",
  "sessions.upsert",
  "projects.upsert",
  "crud.list",
  "crud.upsert",
  "crud.delete",
  "crud.count",
  "health",
  "integrity_check",
  "checkpoint",
  "counts",
];

/**
 * 问一次引擎的命令清单，把"缺命令"变成一条明确、可见、可诊断的失败。
 *
 * 读不到清单**本身**不算致命（老引擎可能不回 `commands`），但必须留痕 ——
 * "校验不了"不能长得像"校验通过"。
 */
async function assertEngineSupportsCriticalCommands(
  transport: StorageTransport | undefined,
  label: string,
): Promise<void> {
  try {
    const { rustCapabilities } = await import("./rust-port");
    const caps = await rustCapabilities(transport);
    const missing = CRITICAL_ENGINE_COMMANDS.filter((c) => !caps.commands.includes(c));
    if (missing.length === 0) return;
    reportActionFailure(
      `${label}.capabilities`,
      new Error(`存储引擎缺少 ${missing.length} 条必需命令：${missing.join(", ")}`),
      "存储引擎与当前程序版本不匹配：请重新安装最新版本（相关功能会一直报 UNSUPPORTED）",
    );
  } catch (e) {
    reportActionFailure(
      `${label}.capabilities`,
      e,
      "未能读取存储引擎的命令清单（无法校验引擎版本是否匹配）",
    );
  }
}

/**
 * 首屏要用到的**热表**（域镜像预取的清单）。
 *
 * 判据是"首屏或首个交互会读到它"，而不是"重要"：漏一张，那张表对应的面板
 * 就还是会掉进"首次渲染读到空、之后没人重读"的坑里。
 */
export const HOT_DOMAIN_TABLES: readonly string[] = [
  "projects",
  "sessions",
  "v2_sessions",
  "notebooks",
  "notebook_groups",
  "goals",
  /**
   * ADR-0006：长程目标模式的五张表**必须预取**。
   *
   * 真机教训（G5 第一次跑）：不预取 ⇒ 建目标时 `domainWrite` 落在"加载中"⇒
   * 写进延迟队列、`savePlan` 的**读回验证**立刻读到空 ⇒ 目标被判"计划未能保存"并取消，
   * 而几十毫秒后延迟写又落库了（界面/库两边看起来互相矛盾）。
   * 这五张表很小（一个会话最多一个 active goal），预取代价可以忽略。
   */
  "goal_contracts",
  "goal_plans",
  "goal_phases",
  "goal_evidence",
  "goal_decisions",
  "inbox",
  // ⚠️ 第 72 轮补：**委派任务漏了这张表**，而漏它的后果正是清单注释里说的那件事 ——
  // 「委派」页签读的是编排器内存，内存只在构造时从这张表补一次；镜像没预取 ⇒
  // `domainReadMany` 返回 undefined ⇒ 存储层吞成 `[]` ⇒ "重启后委派页签空着"
  // （真机实测：库里 5 条任务，页签 `0 总计`）。
  "delegation_tasks",
  "issues",
  "squads",
  "squad_members",
  "flashcards",
  "agent_profiles",
  "prompt_drafts",
  /*
   * ⚠️ 第 269 波：`turn_file_changes` **已从本清单移除** ✗→✓（用户报障的治本处置 ✓）。
   *
   * 它原来在这里 ⇒ 启动就整表镜像 ✗ ⇒ 真机超过默认上限 5000 行 ⇒ `loadTable`
   * **拒载**✗（不是截断 ✗）⇒ 用户看到「表 turn_file_changes 超过镜像上限 5000 行。
   * 该功能本次不可用」✗（`docs/HANDOFF-NEXT-SESSION.md` §3 ✓）。
   *
   * 为什么不改成像 `messages` / `telemetry_events` 那样"在这里给一个更高的上限"✗：
   * 这张表是**追加型热表** ✓（每轮每文件若干行 ✓）⇒ 行数只增不减 ✓
   * ⇒ 任何固定上限 ✗ 迟早复发 ✗，只是把复发推后 ✓。而它**本来就在已声明的边界之外** ✓
   * —— `no-sync-mirror-reads.test.ts` 的 `UNBOUNDED_TABLES`（无界对象 ✗）里就有它 ✓。
   *
   * 现在它走**按需查询 + 有界"一屏"投影** ✓（`FileChangeStorage.loadBySession` ✓，
   * 与 `notebook_chunks` 同一套 ✓）：启动**一个字节都不拉** ✓，面板打开时按会话查最近
   * `TURN_FILE_CHANGE_WINDOW_ROWS` 行 ✓（**不含 `patch` 正文** ✗ —— 回滚时按 id 单独取 ✓）。
   */
  "recovery_data",
  "accounts",
  "notes",
  "mcp_servers",
  "quick_phrases",
  /*
   * ⚠️ 第 72 轮审计补：**读侧**也要预取 —— 判据是"首屏会不会读它"，不是"表重不重要"。
   *
   * `message_feedback`：每条消息渲染时 `FeedbackButtons` 都会读一次（`loadFeedback` →
   * `domainReadOne`），而那是**同步**接口且每条消息只读一次（effect 依赖 message.id）。
   * 镜像没预取 ⇒ 第一次渲染读到 null（界面显示"未评价"）⇒ 之后**没有人再为这条消息重读**，
   * 于是"给历史消息点过的赞/踩"在打开会话时显示不出来。表极小（只有点过反馈的消息才有行）。
   *
   * 其余同样不在清单里的表（`todo_lists` / `issue_comments` / `cost_records` /
   * `note_links` / `note_versions` / `graph_nodes` / `graph_edges` /
   * `notebook_sources` / `notebook_chunks` / `telemetry_events`）**故意不预取**：
   * 它们的读发生在"打开某个具体对象之后"（打开 Issue / 笔记 / 笔记本 / 图谱），不是首屏；
   * 而 `notebook_chunks` 这类每行带 embedding 的表预取反而会顶爆启动内存。
   * 这些表真正需要的是"就绪后重读"（见 `docs/audit-2026-09-23-boundary-class.md`）。
   */
  "message_feedback",
  /*
   * ⚠️ 第 72 轮审计补（**与 message_feedback 完全同类**）：`attachments` 也没预取，
   * 而消息列表里**每条消息都可能带附件**（`MessageBubble` 直接渲染 `message.attachments`，
   * 数据来自 `withMirrorAttachments` → `domainReadMany("attachments")`）⇒ 镜像没就绪时读到
   * `undefined`，那条消息就**渲染成没有附件**；而消息列表往往只读一次（翻页/切会话才重读），
   * 于是"有附件却看不见"。该表在域镜像里**只投影元数据列**（正文走 `attachments.content`
   * 单独取，见 rust-port），预取成本很小。
   */
  "attachments",
];

/**
 * **首屏之前把热表的域镜像拉齐**（第 12 轮）。
 *
 * ## 为什么必须在首屏之前做，而不是"就绪后重读"
 *
 * 域镜像的**读是同步的**（React 渲染路径里直接调 `listProjects()` 这类函数），
 * 而**加载是异步的**（一次 IPC）。两者之间那个窗口就是问题：
 *
 * - 面板首次渲染时读一次 → 镜像还没就绪 → 拿到"该域的合理空结果"（B 态的正确行为）；
 * - 而**没有任何东西会在稍后触发重读** —— 项目列表之所以没事，是因为
 *   `App.tsx` 里给它单独打了一个"端口就绪后重新加载"的补丁（第 24 轮），
 *   其余十几个域（目标 / 收件箱 / 问题 / 团队 / 闪卡 / 画像 / 草稿 / 轮次文件变更…）
 *   **一个都没有**。
 *
 * 真机实测（v1.16.57 启动日志）：`[Store] loadFromDB: found 0 "projects"` →
 * 紧接着（端口就绪后重读）`found 1 "projects"` —— 空读窗口是**可复现的**。
 *
 * 所以把就绪窗口挪到首屏之前：这里一次性触发全部热表加载并等它们就绪。
 * 超时/被拒的表不会被静默忽略 —— 返回的 `pending` 会进日志，调用方还可以据此
 * 注册"就绪后重读"作为兜底。
 *
 * ## 边界（为什么不会拖垮启动）
 *
 * - 单表超时 `perTableMs`（默认 1200ms）：一张坏表不会拖住整个启动；
 * - 总超时 `totalMs`（默认 2500ms）：即使全部超时，启动也只多花 2.5 秒；
 * - 表都小（几十到几百行）：正常情况下这一步是几十毫秒。
 */
export async function prefetchDomainMirrors(
  opts: { tables?: readonly string[]; perTableMs?: number; totalMs?: number } = {},
): Promise<{ ready: string[]; pending: string[]; ms: number }> {
  const tables = opts.tables ?? HOT_DOMAIN_TABLES;
  const perTableMs = opts.perTableMs ?? 1200;
  const totalMs = opts.totalMs ?? 2500;
  const started = Date.now();

  if (!hasStoragePort()) return { ready: [], pending: [...tables], ms: 0 };
  const port = getStoragePort();
  // 第 19 轮：原来这里还有 `if (port.kind !== "rust") return …` —— 恒不成立（`kind` 已收成 "rust"）。
  const probe = port as unknown as {
    domains?: {
      isReady?: (t: string) => boolean;
      beginLoadCycle?: () => void;
      retryRefusedTables?: () => string[];
      refusedSince?: () => Record<string, number>;
    };
  };
  if (!probe.domains?.isReady) return { ready: [], pending: [...tables], ms: 0 };

  /**
   * **开一个新的加载周期，并立刻重试上一轮"因超限被拒"的表**（A-2，第 20 轮）。
   *
   * ## 为什么放在这里（而不是只靠退避）
   *
   * `RustDomainMirror` 的 `refused` 原来**只进不出**（清理它的 `replaceTable` 零调用者），
   * 于是"这张表太大"一旦成立，就成了**进程内永久结论**：该域读路径永远拿到空结果。
   * 而"太大"很可能只是**那一刻**太大 —— 用户删掉旧会话、维护清理跑过之后，
   * 同一张表早就不超限了。启动/预取是唯一一个"上一轮判断可能已过时"的确定时刻，
   * 所以在这里把被拒的表放出来重新加载一次。
   *
   * 失败**不抛**：重试仍然超限就再记一次时间（退避窗口翻倍），与首次被拒同一条路。
   */
  if (probe.domains.beginLoadCycle) {
    probe.domains.beginLoadCycle();
    const retried = probe.domains.retryRefusedTables?.() ?? [];
    if (retried.length > 0) {
      console.info(`[Storage] 重试上一轮超限被拒的域镜像：${retried.join(", ")}`);
    }
  }

  const jobs = tables.map(
    (t) =>
      new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        /**
         * 上限由**端口自己**决定 ✓（`DOMAIN_MIRROR_ROW_LIMITS`，第 139 波）——
         * 这是 139 波的真教训：把「安全默认值」放在调用方 ✗ 时，
         * 只要有**一条**路径忘了传（`domainPort()` → `ensureLoaded(table, cb)` ✗），
         * 真机上就照旧报「表 messages 超过镜像上限 5000 行」✗（测试全在空转 ✗）。
         */
        domainEnsureLoaded(t, finish);
        setTimeout(finish, perTableMs);
      }),
  );
  await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, totalMs))]);

  const ready: string[] = [];
  const pending: string[] = [];
  for (const t of tables) {
    (probe.domains.isReady(t) ? ready : pending).push(t);
  }
  return { ready, pending, ms: Date.now() - started };
}

/** 退出前的收尾：排空写队列 + checkpoint（不是整库导出） */
export async function shutdownRustStoragePort(): Promise<void> {
  if (!hasStoragePort()) return;
  const port = getStoragePort();
  // 第 19 轮：`if (port.kind !== "rust") return;` 已删（恒不成立）。
  try {
    await (port as RustStoragePort).stop();
  } catch (e) {
    // 退出阶段失败只记录，不阻塞退出（数据仍在 WAL 里，下次打开会继续）
    reportActionFailure("storage.shutdown", e, "存储收尾未完成，数据仍在 WAL 中，下次启动会继续");
  }
}

/**
 * **首次启动自动迁移**（P5 第 6 段）：把旧库（WASM/sql.js 落盘的 `codem-db.bin`）
 * 搬进 Rust 库。
 *
 * ## 为什么必须自动（而不是让用户手工跑脚本）
 *
 * 引擎默认切到 rust 之后，**渲染进程不再加载 WASM 库** —— 那是"内存不再放大"的前提。
 * 但也因此：用户的会话/消息只存在于旧库里，新库是空的 → 界面会显示"暂无对话"。
 * 让用户自己跑 `node tools/migrate/storage-migrate.mjs` 不是产品该有的行为，
 * 所以这一步由应用自己做，而且**由 Rust 侧做**（在 Rust 里直接只读打开旧库文件；
 * 渲染侧读会把整库拉回内存，把省下的全花回去）。
 *
 * ## 触发条件（三条同时满足才搬，避免误搬）
 *
 * 1. 端口是 rust 且已预热（否则谈不上搬）；
 * 2. **新库里没有任何会话**（`sessions = 0`）—— 有会话就说明用户已经在新库上工作过，
 *    绝不能再用旧库覆盖（那会丢掉新库里的数据）；
 * 3. 旧库文件存在、且**没有迁移标记**（`codem-storage-migrated-at`）。
 *
 * ## 为什么可以放心 `replace`（清空再导入）
 *
 * 条件 2 保证"新库里没有用户数据"：schema 阶段只种了一行全局项目，设置也可能是
 * 上一版 `importSettingsFromLegacyDb` 搬过的。旧库才是权威源，
 * 所以"先清空再导入"不会丢任何东西 —— 而且这避免了主键冲突（实测踩到过
 * `UNIQUE constraint failed: projects.id`）。
 *
 * ## 失败怎么办
 *
 * Rust 侧对账不通过就**不写标记**，这里如实上报。下次启动会再试 ——
 * 半成品不会被当成"迁移完成"，用户的旧库也一直在（只读打开，从不修改）。
 */
/**
 * **一次性搜索索引修复**（第 25 轮）：给"已经迁移过"的用户补上 FTS 重建。
 *
 * ## 为什么需要单独一步
 *
 * 中文搜索依赖 CJK bigram 切分，而**迁移搬进来的 `session_fts` 是老库那份
 * unicode61 时代的原始文本** → 英文能搜、**中文恒为 0 条**
 * （真机实测：`消息` 在库里 LIKE 命中 21 行、FTS 查询 0 条）。
 *
 * 修法是在自动迁移末尾加 `fts.rebuild_all` —— 但**已经跑过迁移的库有标记**，
 * 迁移会（按设计）跳过，于是这些用户永远拿不到修复。
 * 所以这里再补一个**独立的**标记与一次重建：只在"已迁移但还没修过索引"时执行一次。
 *
 * 用独立标记而不是每次启动都重建：重建代价与消息数成正比，
 * 每次启动都做等于把启动时间绑在语料大小上。
 */
export async function repairSearchIndexOnce(
  label = "storage.fts-repair",
): Promise<{ kind: "skipped"; reason: string } | { kind: "repaired"; sessions: number; refreshed: number } | { kind: "failed"; error: unknown }> {
  if (!hasStoragePort()) return { kind: "skipped", reason: "端口未注册" };
  // 第 19 轮：`if (port.kind !== "rust") return { kind:"skipped", reason:`引擎为 ${port.kind}` }`
  // 已删 —— `kind` 收成 "rust" 后它恒不成立，且"引擎为 rust"这条 skipped 原因自相矛盾。
  const port = getStoragePort();

  // 拆分布局由 `search.backfill` 负责；不要在这里再做一遍主库 fts.rebuild_all
  // （那会把同一批会话扫两次，且可能把“部分失败”写成已修标记）。
  try {
    const data = port.data as unknown as {
      command: <T>(
      cmd: string,
      params?: Record<string, unknown>,
      opts?: { timeoutMs?: number },
    ) => Promise<T>;
    };
    const health = await data.command<{ mode?: string }>("search.health", {});
    if (health?.mode === "search") {
      return { kind: "skipped", reason: "拆分布局由 search.backfill 负责" };
    }
  } catch {
    /* 老二进制没有 search.health：继续走单文件修复 */
  }

  const MARKER = "codem-fts-bigram-rebuilt";
  try {
    const settings = await port.data.query<{ key: string; value: string }>("crud.list", {
      table: "settings",
      limit: 2000,
    });
    if (settings.items?.some((s) => s.key === MARKER)) {
      return { kind: "skipped", reason: "已修过搜索索引" };
    }
  } catch {
    /* 读不到设置不阻塞：宁可多修一次，也不要漏修 */
  }

  try {
    // `command` 是 P5 第 6 段加的结构化结果入口（`execute` 会压成 {written}）；
    // 类型上它在 StorageDataPort 里还没声明，所以这里显式标注一次。
    const data = port.data as unknown as {
      command: <T>(
      cmd: string,
      params?: Record<string, unknown>,
      opts?: { timeoutMs?: number },
    ) => Promise<T>;
    };
    const res = await data.command<{ sessions?: number; refreshed?: number }>("fts.rebuild_all", {});
    const sessions = res?.sessions ?? 0;
    const refreshed = res?.refreshed ?? 0;
    // 写标记（走端口；失败也不影响本次修复的效果）
    try {
      await data.command("settings.set", { key: MARKER, value: String(Date.now()) });
    } catch { /* 标记没写上 → 下次启动会再修一遍（幂等、只是多花一次时间） */ }
    console.log(`[Storage] 已重建搜索索引（中文搜索修复）：${sessions} 个会话 / 重写 ${refreshed} 条`);
    return { kind: "repaired", sessions, refreshed };
  } catch (e) {
    reportActionFailure(label, e, "搜索索引重建未完成（中文搜索可能仍搜不到；下次启动会重试）");
    return { kind: "failed", error: e };
  }
}

/**
 * 内容库一次性迁移（meta/content 拆分）。
 *
 * 必须在任何“读会话消息”之前执行：迁移标记写入前，`Engine::content_target()`
 * 仍读主库；写入后才切换。失败时保持主库读路径，历史对话不会消失。
 */
export async function ensureContentMigratedOnce(
  label = "storage.content-migrate",
): Promise<
  | { kind: "skipped"; reason: string }
  | { kind: "migrated"; counts?: Record<string, number> }
  | { kind: "failed"; error: unknown }
> {
  if (!hasStoragePort()) return { kind: "skipped", reason: "端口未注册" };
  const port = getStoragePort();
  const data = port.data as unknown as {
    command: <T>(
      cmd: string,
      params?: Record<string, unknown>,
      opts?: { timeoutMs?: number },
    ) => Promise<T>;
  };
  try {
    const health = await data.command<{
      mode?: string;
      migrated_at?: number | null;
    }>("content.health", {});
    if (health?.mode !== "content") {
      return { kind: "skipped", reason: "未启用内容拆分" };
    }
    if (health.migrated_at) {
      return { kind: "skipped", reason: "内容库已迁移" };
    }
    const res = await data.command<{
      migrated?: boolean;
      counts?: Record<string, number>;
      reason?: string;
    }>("content.migrate", {}, { timeoutMs: 20 * 60_000 });
    return { kind: "migrated", counts: res?.counts };
  } catch (e) {
    // 不把主库读路径切走：content_target 没标记时仍读主库。
    reportActionFailure(
      label,
      e,
      "内容库迁移未完成；本次仍从主库读取历史对话，修复后下次启动会重试",
    );
    return { kind: "failed", error: e };
  }
}

/**
 * 搜索侧车回填（拆库后的唯一一次性迁移）。
 *
 * - 只在 `search.health.mode === "search"` 时执行；单文件形态直接跳过。
 * - 不写 `settings` 标记：状态在 `search/index.db` 的 `search_state`，删侧车即回滚。
 * - `search.backfill` 是分批/可续的；这里循环到 done，失败不伪装成“没有历史”。
 */
export async function repairSearchStoreOnce(
  label = "storage.search-backfill",
): Promise<
  | { kind: "skipped"; reason: string }
  | { kind: "backfilled"; processed: number }
  | { kind: "failed"; error: unknown }
> {
  if (!hasStoragePort()) return { kind: "skipped", reason: "端口未注册" };
  const port = getStoragePort();
  const data = port.data as unknown as {
    command: <T>(
      cmd: string,
      params?: Record<string, unknown>,
      opts?: { timeoutMs?: number },
    ) => Promise<T>;
  };

  let health: {
    mode?: string;
    fts_rows?: number;
    backfill_done_at?: number | null;
    backfill_cursor?: string | null;
  };
  try {
    health = await data.command("search.health", {});
  } catch {
    // 老二进制没有 search.health：保持单文件行为，不是故障。
    return { kind: "skipped", reason: "search.health 不可用（单文件引擎）" };
  }
  if (health.mode !== "search") {
    return { kind: "skipped", reason: "单文件形态" };
  }
  if (health.backfill_done_at && (health.fts_rows ?? 0) > 0) {
    return { kind: "skipped", reason: "搜索侧车已回填" };
  }

  let processed = 0;
  let done = false;
  const failures: string[] = [];
  try {
    for (let i = 0; i < 100; i++) {
      const res = await data.command<{
        processed?: number;
        done?: boolean;
        has_more?: boolean;
        failures?: string[];
        cursor?: string | null;
      }>("search.backfill", { limit: 5 });
      processed += res?.processed ?? 0;
      if ((res?.failures ?? []).length > 0) failures.push(...res.failures!);
      if (res?.done) {
        done = true;
        break;
      }
      if (!res?.has_more) break;
      /**
       * 每批之间让出事件循环：5M/20GB 真机单批 5 个会话仍可能占引擎几十秒，
       * 不能让搜索回填把同一进程里的 messages.count / mark_log_durable 排到 60s 超时
       * （真机曾出现三条“IPC 疑似挂死”的假失败横幅）。
       */
      await new Promise((r) => setTimeout(r, 25));
    }
    if (failures.length > 0) {
      return {
        kind: "failed",
        error: new Error(`搜索回填有 ${failures.length} 个会话失败：${failures.slice(0, 3).join("; ")}`),
      };
    }
    if (!done) {
      console.log(`[Storage] 搜索侧车回填本批完成：${processed} 个会话，仍有剩余（下次启动继续）`);
      return { kind: "skipped", reason: `回填本批完成 ${processed} 个会话，仍有剩余` };
    }
    console.log(`[Storage] 搜索侧车回填完成：${processed} 个会话（分批）`);
    return { kind: "backfilled", processed };
  } catch (e) {
    reportActionFailure(label, e, "搜索侧车回填未完成；搜索可能暂时不完整，下次启动会继续");
    return { kind: "failed", error: e };
  }
}

/**
 * 新库的"关键表"是否**全部为空**（消息 / 会话 / 事件 / 工具调用）。
 *
 * 为什么单看 `messages` 不够：真机事故里这四张表是一起变空的，
 * 而"只有消息空、会话还在"也可能是正常的中间状态（用户刚开始用）。
 * 四张都空 + 旧库有数据 = 几乎可以确定是索引不完整，而不是用户真把东西删光了。
 */
async function newDbCoreTablesEmpty(port: StoragePort): Promise<boolean> {
  for (const table of ["messages", "sessions", "session_events", "tool_calls"]) {
    try {
      const page = await port.data.query<{ items?: unknown[] }>("crud.list", { table, limit: 1 });
      if ((page.items?.length ?? 0) > 0) return false;
    } catch {
      // 读不到（表不存在等）不算"空"：宁可不动，也不误判成需要重建
      return false;
    }
  }
  return true;
}

/**
 * 旧库里是否有**值得恢复的内容**（消息 > 0）。
 *
 * 只读、只数一行：这是"要不要允许自愈重建"的唯一依据 ——
 * 旧库也空的话，重跑迁移没有意义（也不该动任何东西）。
 */
async function legacyDbHasContent(
  port: StoragePort,
  legacyPath: string,
): Promise<boolean> {
  try {
    /**
     * 用 `migration.auto` 的 **`dry_run`**：它只**只读**扫一遍旧库并回报逐表行数，
     * 不写任何东西（`migrate.rs:1417`）。这是渲染侧能拿到的、最便宜也最安全的
     * "旧库有没有内容"的答案 —— 比在渲染进程里再开一个 sql.js 读旧库轻得多，
     * 也避开了 FTS4 只读连接上的 `quick_check` 陷阱。
     */
    const probe = port.data as unknown as {
      command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
    };
    if (!probe.command) return false;
    const res = await probe.command<{
      dry_run?: boolean;
      per_table?: Array<{ table: string; rows: number }>;
    }>("migration.auto", { legacy_path: legacyPath, dry_run: true });
    const messages = (res.per_table ?? []).find((t) => t.table === "messages");
    return (messages?.rows ?? 0) > 0;
  } catch {
    /**
     * 拿不到旧库统计时**保守处理**：不触发重建。
     * 宁可让用户看到空列表（并且日志里有明确告警），也不冒"误覆盖"的风险 ——
     * 覆盖是单向的，等一次人工确认的成本远低于把用户数据盖掉。
     */
    return false;
  }
}
export async function migrateFromLegacyDb(
  label = "storage.auto-migrate",
): Promise<{ kind: "skipped"; reason: string } | { kind: "migrated"; tables: number; rows: number } | { kind: "failed"; error: unknown }> {
  if (!hasStoragePort()) return { kind: "skipped", reason: "端口未注册" };
  const port = getStoragePort();
  // 第 19 轮：`if (port.kind !== "rust") return { kind:"skipped", reason:`引擎为 ${port.kind}` }` 已删
  // （恒不成立）；"没有可用存储"现在只有"端口未注册"这一种形态，已由上一行兜住。

  // 条件 2：**新库里既没有会话、也没有消息**才允许用旧库覆盖。
  //
  // ⚠️ 第 28 轮加固（真机事故后）：原来只判 `sessions > 0`，于是"用户把会话都删了"
  // （或者某次测试/清理把 sessions 清空）就会重新触发一次全量覆盖迁移 ——
  // 而 `migration.auto` 走的是 `replace: true`（**先清空目标表**），
  // 于是一次误触发就把新库里剩下的数据（消息/事件/工具调用）清掉、
  // 再从旧库导入**当时那份旧内容**。实测踩到：Rust 库只剩 1 个笔记本会话、
  // 821 条消息与 2131 条事件全没了（数据在旧库里保住了，但用户看到的是"空的"）。
  //
  // 判据必须是"新库**确实什么都没有**" —— 只看会话不够，因为消息可以比会话活得久。
  try {
    const sessions = await port.data.query<{ id: string }>("crud.list", { table: "sessions", limit: 1 });
    if ((sessions.items?.length ?? 0) > 0) {
      return { kind: "skipped", reason: "新库已有会话数据（不覆盖）" };
    }
    const messages = await port.data.query<{ id: string }>("crud.list", { table: "messages", limit: 1 });
    if ((messages.items?.length ?? 0) > 0) {
      return { kind: "skipped", reason: "新库已有消息数据（不覆盖）" };
    }
    const projects = await port.data.query<{ id: string }>("crud.list", { table: "projects", limit: 5 });
    const userProjects = (projects.items ?? []).filter((p) => p.id !== "" && !String(p.id).startsWith("notebook:"));
    if (userProjects.length > 0) {
      /**
       * ⚠️ 这里**不再直接返回 skipped**（第 31 轮真机事故后的修正）。
       *
       * 实测到的现场：新库里 `projects=3 / notebooks=1 / notebook_sources=8` 都搬好了，
       * 而 **`messages=0 / sessions=1 / session_events=0 / tool_calls=0`** ——
       * 也就是"导入事务在搬小表之后就回滚了"的半迁移状态。
       *
       * 旧库是**完好**的（`messages=821 / sessions=3 / session_events=2198 / projects=3`，
       * 数据没丢），但"有用户项目就不覆盖"这条守卫把重试**永久挡住了**：
       * 用户看到的是项目在、会话和消息全空，而且**再怎么重启也不会自愈**。
       *
       * 判据改成"**明显不完整**才允许再搬一次"：有项目却没有任何消息 ——
       * 正常库里不可能有这种形态（用户至少会有一条消息才会产生会话/项目）。
       * 真正"用户自己删光了消息"的情况由 `auto_migrate` 的 `replace: true` 兜住，
       * 而它搬运的正是旧库那份权威内容，不会造成新的丢失。
       */
      const probe = await port.data.query<{ id: string }>("crud.list", { table: "messages", limit: 1 });
      const hasAnyMessage = (probe.items?.length ?? 0) > 0;
      const sessionProbe = await port.data.query<{ id: string }>("crud.list", { table: "sessions", limit: 5 });
      const userSessions = (sessionProbe.items ?? []).filter(
        (s) => !String((s as { project_id?: string }).project_id ?? "").startsWith("notebook:"),
      );
      if (hasAnyMessage || userSessions.length > 0) {
        return { kind: "skipped", reason: "新库已有用户项目与会话数据（不覆盖）" };
      }
      // 落到这里：有用户项目、却一条用户消息都没有 → 半迁移，允许重搬（幂等覆盖）
    }
  } catch (e) {
    return { kind: "skipped", reason: `无法查询新库数据：${String(e)}` };
  }

  // 条件 3：旧库路径 + 迁移标记
  const legacyPath = await legacyDbPath();
  if (!legacyPath) return { kind: "skipped", reason: "拿不到应用数据目录" };
  /*
   * 首次安装/用户手动清理后，旧库文件**根本不存在**。
   * 这时继续调 `migration.auto` 只会得到"旧库不存在"的失败，再把
   * 「操作没有生效（storage.auto-migrate）」横幅弹给用户 —— 真机实测（隔离数据根首次启动）
   * 就会看到这条假失败。没有旧库 = 不需要迁移，直接跳过，不上报。
   */
  try {
    const { exists } = await import("../file-api");
    if (!(await exists(legacyPath))) {
      return { kind: "skipped", reason: "旧库不存在（首次安装或已清理）" };
    }
  } catch {
    // 查不了就按“存在”继续走原有守卫（迁移命令自己会再校验，绝不盲写）
  }

  const rust = port as unknown as {
    engine: { health?: () => Promise<unknown> };
    data: {
      execute: (cmd: string, params?: Record<string, unknown>) => Promise<unknown>;
      command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
    };
  };

  // 先看标记（在旧库里找过没有意义 —— 标记写在新库）：读一次新库的 settings
  try {
    const settings = await port.data.query<{ key: string; value: string }>("crud.list", {
      table: "settings",
      limit: 2000,
    });
    if (settings.items?.some((s) => s.key === "codem-storage-migrated-at")) {
      /**
       * ⚠️ 有标记 ≠ 数据还在（第 31 轮真机事故的修正）。
       *
       * 实测到的现场：迁移**对账通过、标记已写**（`codem-storage-migrated-at` 在），
       * 但之后新库的 `messages / sessions / session_events / tool_calls` 又变回了 0
       * —— 而旧库那份完好（`messages=821 / sessions=3`）。
       * 结果是：用户看到项目在、会话和消息全空，而且**重启永远不会自愈**
       * （标记把迁移彻底挡住了）。
       *
       * 所以这里加一道**对账自愈**：标记存在、但新库的关键表为空而旧库非空 →
       * 判定为"数据不完整"，允许重跑一次迁移（`replace: true` 幂等，内容是旧库那份权威副本）。
       * 判据刻意保守：只在「新库为空 + 旧库非空」时触发，绝不覆盖任何非空数据。
       */
      const stillEmpty = await newDbCoreTablesEmpty(port);
      const legacyHas = await legacyDbHasContent(port, legacyPath);
      if (!(stillEmpty && legacyHas)) {
        return { kind: "skipped", reason: "已有迁移标记" };
      }
      /**
       * 第 90 轮：这是**发现 + 自愈动作**，不是"操作没有生效" ⇒ 走 advisory。
       *
       * 原来借 `reportActionFailure`，横幅开头会是「操作没有生效（…）」——
       * 而事实恰好相反：对账**发现了**"新库关键表为空但旧库有数据"，
       * 并且**马上要从旧库重建一次**。用失败语气会让用户以为"恢复失败了"，
       * 而这条恰恰是"正在自愈"的通知（与 `maintenance.indexBehindLog` 同一类）。
       */
      reportAdvisory(label, "新库关键表为空但旧库有数据", {
        title: "存储自检：查询索引不完整，正在从旧库重建一次",
        nextStep:
          "检测到消息/会话查询索引为空，而旧库那份**有数据**（迁移标记挡不住这种情况，真机事故见过）——" +
          "本次会重跑一次旧库迁移（幂等，只在「新库为空 + 旧库非空」时触发，绝不覆盖非空数据）。",
        sample: "判据：stillEmpty && legacyHas（保守触发）",
      });
    }
  } catch (e) {
    /**
     * ⚠️ **读不到标记与守卫数据 → 本次不迁移**（第 11 轮修正，安全关键）。
     *
     * 原来这里是 `catch { /* 读不到设置不阻塞 *\/ }` —— 直接**继续往下走**去跑迁移。
     * 也就是说：`crud.list(settings)` 一次瞬时失败（引擎刚打开、命令超时、契约变化），
     * 所有守卫（标记在不在、新库是不是空的）**一个都没执行**，直接执行"整库重写"。
     *
     * 这与 `self-heal.ts` 里那处 `?? 0` 是同一类缺陷：**把"读不到"当成"是空的"**。
     * 两者的后果都是对一份完好的库执行破坏性操作，所以规则也统一：
     * 读不到就不动，如实说明，等下一次（数据本来就在那里）。
     */
    return { kind: "skipped", reason: `读不到迁移标记与守卫数据（本次不迁移）：${String(e)}` };
  }

  try {
    interface MigrateResult {
      migrated?: boolean;
      tables?: number;
      rows?: number;
      skipped?: Array<{ what: string; rows: number }>;
    }
    // 用 `command`（结构化结果）而不是 `execute`（会被压成 {written}）——
    // 否则 tables/rows 读不到、`?? 0` 兜底成 0，日志会打出"迁移了 0 张表"这种假成功。
    const res = rust.data.command
      ? await rust.data.command<MigrateResult>("migration.auto", { legacy_path: legacyPath })
      : ((await rust.data.execute("migration.auto", { legacy_path: legacyPath })) as MigrateResult);

    if (typeof res?.tables !== "number" || typeof res?.rows !== "number") {
      // 契约对不上就如实报错，**不猜**（猜出来的 0 会变成一条假成功日志）
      throw new Error(
        `migration.auto 的返回形状不符合契约（期望 {tables, rows}，收到 ${JSON.stringify(res)?.slice(0, 120)}）`,
      );
    }
    const dropped = (res.skipped ?? [])
      .filter((s) => s.what.includes("孤儿"))
      .reduce((a, s) => a + s.rows, 0);
    console.log(
      `[Storage] 已从旧库自动迁移：${res.tables} 张表 / ${res.rows} 行（对账通过` +
        (dropped > 0 ? `；丢弃 ${dropped} 行外键孤儿（父行不存在）` : "") +
        `）`,
    );
    return { kind: "migrated", tables: res.tables, rows: res.rows };
  } catch (e) {
    reportActionFailure(
      label,
      e,
      "旧数据自动迁移未完成（旧库未改动，下次启动会重试；本次仍可正常使用新库）",
    );
    return { kind: "failed", error: e };
  }
}

/** 旧库（sql.js 落盘）的绝对路径 */
export async function legacyDbPath(): Promise<string | null> {
  try {
    const { getAppDataDir } = await import("../file-api");
    const base = await getAppDataDir();
    if (!base) return null;
    const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\";
    return `${base}${sep}codem-db.bin`;
  } catch {
    return null;
  }
}

/**
 * 一次性把配置面从旧库（WASM）搬进 Rust 库。
 *
 * ## 为什么需要它
 *
 * 切到 Rust 后，`getSetting` 读的是 Rust 库 —— 而 Rust 库刚创建时 `settings` 表是空的，
 * 于是用户所有偏好（主题、字号、语言、显示模式…）会**看起来全部重置**。
 * 用户不会认为"这是迁移"，只会认为"升级把设置弄丢了"。
 *
 * ## 触发条件（严格到不会误触发）
 *
 * 1. 端口是 rust 且**已预热**（预热过才知道 Rust 库到底有什么）；
 * 2. Rust 库里**一个设置都没有**（`keys === 0`）；
 * 3. 旧库可读、且 `settings` 表**确有内容**。
 *
 * 三条同时满足才搬。搬完写一个标记键，保证**只搬一次** ——
 * 否则用户以后"清空某个设置"会被下一次启动从旧库又搬回来（这才是真正难查的 bug）。
 */
export async function importSettingsFromLegacyDb(
  label = "storage.settings-import",
  /**
   * 旧库路径。
   *
   * 由**调用方传入**而不是内部自己解析：`legacyDbPath()` 依赖 `getAppDataDir()`（走 Tauri IPC），
   * 在测试里不可用，而把它放在模块内部会让这个函数**无法被独立测试** ——
   * 实测踩过：用 `vi.mock` 拦不住模块内部函数调用，测试只能看到"返回 0"。
   * 显式传参让依赖可见、可替身，也让调用点（启动流程）自己保证"只在 rust 模式下调用"。
   */
  legacyPathIn?: string | null,
): Promise<number> {
  if (!hasStoragePort()) return 0;
  const port = getStoragePort();
  // 第 19 轮：`if (port.kind !== "rust") return 0;` 已删（恒不成立）。

  const stats = port.config.stats();
  if (!stats.warmed) return 0;
  if (stats.keys > 0) return 0; // Rust 库已有设置：不是首次，绝不搬

  const MARKER = "codem-settings-imported-from-legacy";
  let legacy: Array<[string, string]> = [];
  try {
    /*
     * **通过 Rust 只读读旧库**（第 43 轮修正）。
     *
     * 原来这里直接读旧库 —— 而 rust 模式下旧库**从不加载**
     * （`markLegacyDbNotUsed()` 之后没有任何 `initDatabase()`），所以它必定抛
     * `Database not initialized`，被下面的 catch 吞成"返回 0（没搬）"。
     * 也就是说：**这条"配置面补搬"的能力从来没生效过**，是一处静默 no-op。
     * （用户当前没事，是因为全量迁移 `migration.auto` 本来就搬了 `settings` 表 ——
     *   实测 Rust 库 26 条 ≥ 旧库 24 条。但能力本身是坏的。）
     *
     * 现在改走 `legacy.read_table`（只读打开旧库、表名白名单、有行数上限），
     * 它不依赖 sql.js，因此在 rust 模式下真的能工作。
     */
    const legacyPath = legacyPathIn ?? (await legacyDbPath());
    if (!legacyPath) return 0;
    const probe = port.data as unknown as {
      command?: <T>(cmd: string, params?: Record<string, unknown>) => Promise<T>;
    };
    if (!probe.command) return 0;
    const res = await probe.command<{
      columns?: string[];
      rows?: Array<Array<unknown>>;
    }>("legacy.read_table", { legacy_path: legacyPath, table: "settings", limit: 5_000 });
    const cols = res.columns ?? [];
    const keyIdx = cols.indexOf("key");
    const valIdx = cols.indexOf("value");
    if (keyIdx >= 0 && valIdx >= 0) {
      legacy = (res.rows ?? [])
        .map((row) => [String(row[keyIdx] ?? ""), String(row[valIdx] ?? "")] as [string, string])
        .filter(([k, v]) => k.length > 0 && v.length > 0);
    }
  } catch (e) {
    // 旧库读不到（例如已被删除）：不搬，也不报成故障 —— 全新安装就是这个状态
    return 0;
  }
  if (legacy.length === 0) return 0;

  let imported = 0;
  for (const [key, value] of legacy) {
    // 标记键由这里自己写，不从旧库搬（旧库不会有它，防御性排除）
    if (key === MARKER) continue;
    port.config.set(key, value);
    imported++;
  }
  port.config.set(MARKER, String(Date.now()));
  await (port.config as { flush?: () => Promise<void> }).flush?.();
  console.log(`[Storage] 已从旧库导入 ${imported} 项配置到 Rust 库（仅此一次）`);
  void label;
  return imported;
}
