/**
 * 持久化失败上报（第 87 波审计）。
 *
 * ## 为什么需要它
 *
 * B 类问题（假成功）机器扫描发现：全项目有 **31 处**"写/动作类函数"里的 catch
 * **只写一行 console.warn/error** 就继续往下走，调用方与界面完全看不出失败。典型：
 *
 * ```
 * updateSession: (sessionId, update) => {
 *   try { SessionStorage.updateSession(...); } catch (e) { console.warn('[store.ts]', e) }
 *   set({ sessions: updated, ... });   // ← 界面照常更新，像是保存成功了
 * }
 * ```
 * 用户看到标题改了、置顶了、项目删了，重启后一切照旧（或半新半旧）。
 *
 * ## 设计取舍
 *
 * - **不改控制流**：写失败仍然不抛（这些是 UI 高频路径，抛错会打断交互），
 *   但必须**可见**：统一走这里 → 一条 error 日志 + 一次窗口事件（界面提示用户）
 *   + 计数（诊断与测试可断言）。
 * - **按 area 去重告警**：同一个区域的失败第一次就提示，随后只累计次数，
 *   避免磁盘满时弹几百条提示。
 * - 事件名 `codem:persist-failed`，detail: `{ area, message, count, kind }`。
 *
 * ## 第 48 轮：`consequence` —— 后果那一句必须由**上报方**给，不能由通道瞎猜
 *
 * 通道原来在 `App.tsx` 里给 `persist` 类统一补一句固定后果：
 * "这次改动目前只在内存里，重启应用后会丢失；请检查磁盘空间与数据库文件占用。"
 * 大多数写失败确实如此，但**不是全部** —— 例如插件开关的介质对账
 * （`preferences.disabledPlugins.diverged`）在这一刻**已经把较新的那份恢复进 DB 了**，
 * 于是横幅上同时出现"已按较新的一份恢复"与"重启应用后会丢失"两句**互相矛盾**的话，
 * 还把原因指向磁盘空间（真实原因是一次没走完的写入）。
 *
 * 所以把"后果/建议"变成上报方可以覆盖的一个字段：给了就用它，没给就用通用那句
 * （既有调用点行为完全不变）。判据是"横幅上写的必须是真实情况"。
 */

import { StorageError, isStorageFailureScope, noteStorageFailure, storageErrorCode } from "./quiet-log";

export interface PersistFailureEntry {
  area: string;
  count: number;
  lastMessage: string;
  lastAt: number;
  /** persist = 落盘失败（重启会丢）；action = 动作失败（功能没生效）；advisory = 发现/提醒（没有东西失败） */
  kind: "persist" | "action" | "advisory";
}

/** 上报时可选的补充信息 */
export interface PersistFailureOptions {
  /**
   * 覆盖界面上那句"后果/建议"。
   *
   * 只在**通用那句不成立**时才传：通用句假定"改动只存在于内存、重启会丢"。
   * 例如"写入没落地但已按较新的一份恢复"就不成立。
   */
  consequence?: string;
  /**
   * 覆盖开头那句**标题**（第 52 轮）。
   *
   * 只在"两种 kind 的前缀都不成立"时才传：典型是维护自检发现并**已经修好**的不一致
   * —— 那不是"操作没有生效"，也不是"数据保存失败"。开头假 = 整条不可信。
   */
  title?: string;
}

/** 窗口事件的 detail 形状（`consequence` / `title` 见上） */
export interface PersistFailureDetail {
  area: string;
  message: string;
  count: number;
  kind: "persist" | "action" | "advisory";
  consequence?: string;
  title?: string;
  /**
   * **稳定失败指纹**（`code + 归一化 message + scope`，见 `quiet-log.ts`）。
   *
   * 界面侧用它做"同一错误只提示一次"的去重键 —— 区域（`area`）太粗
   * （同一个 `store.saveMessages` 下"磁盘满"和"权限不足"是两件不同的事），
   * 而消息原文太细（带路径/会话 id，同一种错误永远对不上）。
   */
  fingerprint?: string;
  /** 稳定错误码（`DISK_FULL` / `PERMISSION_DENIED` / `WRITE_LOST` …），诊断/测试用 */
  code?: string;
  /**
   * **是否允许界面弹提示**。
   *
   * `false` = 这条错误用户没有可做的动作（镜像未接手 / 写入未被接受 / 瞬时超时），
   * **只进 JSONL 日志**，不弹横幅。`undefined` / `true` = 照旧提示。
   *
   * ⚠️ 这不等于"把错误藏起来"：`getPersistFailures()`、error 日志与
   * `<workspace>/.codem/logs/storage-errors.jsonl` 一条都不少；控制流也不变
   * （写失败仍然如实返回给调用方）。
   */
  notify?: boolean;
}

const failures = new Map<string, PersistFailureEntry>();
let listener: ((detail: PersistFailureDetail) => void) | null = null;

/** 注册一个上报回调（App 用它把失败变成用户可见的提示）。返回取消函数。 */
export function setPersistFailureListener(cb: ((detail: PersistFailureDetail) => void) | null): void {
  listener = cb;
}

/**
 * 上报一次"被吞掉的失败"（**通道的内部原语**，第 191 波起不再对外导出）。
 *
 * 为什么不导出（O-51 的死代码棘轮逐条定性）：
 * - 全仓**没有任何 import** 它（只有注释与一条 mock 白名单里的字符串）—— 它是下面三个
 *   通道包装（`reportPersistFailure` / `reportActionFailure` / `reportAdvisory`）的实现细节；
 * - "导出但没人用"会一直挂在 knip 棘轮上，让真正的死代码混在噪声里（这正是 O-51 说的问题）；
 * - 将来若真需要"自定义 kind"的调用方，把它重新 `export` 即可 —— 那时 knip 会看到真实使用方。
 *
 * @param area 区域标识（例如 "store.updateSession" / "recovery.saveState"）
 * @param error 原始异常
 * @param extra 额外上下文（会拼进日志/事件消息）
 * @param kind persist = 写盘失败（重启后会丢）；action = 动作没生效（功能静默缺失）
 * @param options 见 `PersistFailureOptions`（目前只有 `consequence`：覆盖"后果"那一句）
 */
function reportFailure(
  area: string,
  error: unknown,
  extra?: string,
  kind: "persist" | "action" | "advisory" = "persist",
  options?: PersistFailureOptions,
): PersistFailureEntry {
  const message = error instanceof Error ? error.message : String(error ?? "unknown error");
  const prev = failures.get(area);
  const entry: PersistFailureEntry = {
    area,
    count: (prev?.count ?? 0) + 1,
    lastMessage: message,
    lastAt: Date.now(),
    kind,
  };
  failures.set(area, entry);

  const detail: PersistFailureDetail = { area, message, count: entry.count, kind };
  if (options?.consequence) detail.consequence = options.consequence;
  if (options?.title) detail.title = options.title;

  /**
   * ## 安静落盘 + 通知策略（本波）
   *
   * 每个上报**先**过一遍 `quiet-log.ts`：
   * - 落一行 JSONL（同一 fingerprint 的重复**只累加计数**，一次刷新 1 行）；
   * - 拿到"要不要允许界面提示"的结论（不可操作的存储失败 ⇒ 只进日志）。
   *
   * 为什么放在这里：`reportPersistFailure` / `reportActionFailure` /
   * `reportWriteNotAccepted` / `reportAdvisory` **全部**经过本函数 —— 放在这里
   * 才是"一处策略、全仓生效"；放在任何调用点都会漏。
   *
   * ⚠️ 循环防护：`quiet-log` 自己**不调用**上报通道（它只写文件），
   * 所以"日志写失败"不会绕回来再触发一次上报。
   */
  let notifyAllowed = true;
  if (isStorageFailureScope(area)) {
    /**
     * P0-5：结构化错误码优先（`StorageError` / Node `err.code`），消息正则只是兜底。
     * 只靠文本会把真实引擎的 `database or disk is full` / `attempt to write a readonly
     * database` 错分类，也会把普通解析错误误标成数据库损坏。
     */
    const structuredCode = storageErrorCode(error);
    const quiet = noteStorageFailure({
      scope: area,
      message,
      kind,
      ...(structuredCode ? { code: structuredCode } : {}),
    });
    detail.fingerprint = quiet.fingerprint;
    detail.code = quiet.code;
    /**
     * 提醒（advisory）**永远**允许提示：它是"我们查到了什么"，不是操作失败，
     * 而且既有判据（MEM-LOAD-QUIET-1）要求这条链路必须走到界面（随后由撤回摘掉）。
     */
    notifyAllowed = kind === "advisory" ? true : quiet.notify;
    detail.notify = notifyAllowed;
    /**
     * 可操作失败要给出**下一步**（"检查磁盘空间"这类）。
     * 只在调用方没自己给 `consequence` 时补 —— 调用方最清楚后果。
     */
    if (!detail.consequence && quiet.nextStep) detail.consequence = quiet.nextStep;
  }

  /**
   * 控制台那一行也要**说真话**：`advisory`（发现/提醒）不是失败，
   * 所以既不该打 `error`，也不该印「写盘失败 / 操作失败」。
   * （第 88 轮实测抓到：一条"发现明文凭据 1 处"的**安全提醒**，
   *  在控制台里长成 `[PersistFailure] … 操作失败（第 1 次）` —— 读日志的人会以为普查坏了。）
   */
  if (kind === "advisory") {
    console.warn(
      `[Advisory] ${area}：${message}` +
        (extra ? `（${extra}）` : "") +
        (options?.consequence ? ` —— ${options.consequence}` : ""),
    );
  } else {
    /**
     * 第 88 轮：**控制台那段也要是真的**。
     *
     * `persist` 的默认标签是「写盘失败」，可这只是"两种默认里比较像的那个" ——
     * 维护里的裁剪没跑成、完整性检查没跑成、空间回收没跑成，**没有任何写盘动作失败**；
     * 真机取证就是这么印的：`[PersistFailure] maintenance.integrityCheck 写盘失败（第 1 次）：…`
     * 而消息正文写的是"完整性检查失败"。
     * 调用方给了 `title`（它本来就是"开头那句真实的话"）时就用它当控制台标签，
     * 否则保持原样（既有调用点行为不变）。
     */
    const label = options?.title ?? (kind === "persist" ? "写盘失败" : "操作失败");
    console.error(
      `[PersistFailure] ${area} ${label}（第 ${entry.count} 次）：${message}` +
        (extra ? `（${extra}）` : "") +
        (options?.consequence
          ? ` —— ${options.consequence}`
          : kind === "persist"
            ? " —— 本次改动只存在于内存，重启后可能丢失。"
            : " —— 该功能本次没有生效。"),
    );
  }

  try {
    listener?.(detail);
  } catch {
    /* 上报回调自身出错不能反过来影响主流程 */
  }
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("codem:persist-failed", { detail }));
    }
  } catch {
    /* 非浏览器环境（测试/SSR）忽略 */
  }

  return entry;
}

/**
 * 撤回事件的窗口事件名（App 侧监听它来摘掉横幅）。
 *
 * ⚠️ **必须 export、且由消费方 import**（第 190 波）：这个名字原来只在本文件里当常量用，
 * 而 `App.tsx` 的监听器自己抄了一遍字面量 —— 于是"改常量"这个动作**不会**被任何判据拦住：
 * dispatch 发新名、App 听旧名，撤回通道**静默失效**（横幅再也摘不掉，而旧测试只钉字面量、照样绿）。
 * 现在两侧走同一个来源，`memory-load-visibility.test.ts::MEM-LOAD-QUIET-2b` 同时钉住
 * "值不变"（线上契约）与"App 侧用常量"（消费方不许再抄一遍）。
 */
export const PERSIST_WITHDRAWN_EVENT = "codem:persist-failed-withdrawn";

/**
 * **撤回**一条上报（第 189 波：MEM-LOAD-QUIET-2）。
 *
 * ## 为什么上报通道需要"撤回"
 *
 * 真机取证（装机版 1.16.299）：启动期 `MemoryService` 构造**早于**存储端口注册 ⇒ `memory.load`
 * 报了一条「没有可用的存储端口」，界面弹出一条常驻横幅；随后端口就绪、自动重载**成功**了 ——
 * 但那条横幅**留在原处**：用户看到一条陈旧、且不可操作（"请重试"是假建议）的错误。
 *
 * 上报通道原来只有"报"没有"撤"，于是"系统自己恢复"这件事在界面上没有出口。
 *
 * 语义（**只对自恢复的那一类用**）：
 * - 把 `area` 从失败表里删掉（连同累计次数）——下次再报就是全新的一条；
 * - 发一条 `codem:persist-failed-withdrawn` 事件，界面据此**摘掉横幅**
 *   （并重置"同一区域只提示一次"的去重，否则后面那条该报的会被挡掉）。
 *
 * ⚠️ 只有**确认恢复/不再成立**时才允许调用：这不等于"把错误藏起来"，
 * 真正的持久失败必须继续走 `reportFailure`（`MEM-LOAD-VISIBLE-1` 钉的就是这一条）。
 *
 * @returns 之前确实有一条被撤回（`false` = 本来就没有，什么都不发）
 */
export function withdrawFailure(area: string): boolean {
  if (!failures.delete(area)) return false;
  const detail = { area };
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(PERSIST_WITHDRAWN_EVENT, { detail }));
    }
  } catch {
    /* 非浏览器环境（测试/SSR）忽略 */
  }
  return true;
}

/** 写盘失败上报（reportFailure 的 persist 简写，保留旧名以便既有调用点不改） */
export function reportPersistFailure(
  area: string,
  error: unknown,
  extra?: string,
  options?: PersistFailureOptions,
): PersistFailureEntry {
  return reportFailure(area, error, extra, "persist", options);
}

/**
 * **一次性写操作未被接手**时的错误（结构化 `WRITE_LOST`，第 QF-3 轮）。
 *
 * ## 为什么必须在调用点给结构化码（而不是靠 quiet-log 的文案正则）
 *
 * `domainWrite` / `domainDelete` 返回 `false` 的调用点（`goal.create`、`inbox.unarchive`、
 * `issue.*`、`squad.*` …）原来传的是 `new Error("端口未接手（该域镜像未注册或未就绪）")`。
 * quiet-log 看到"未就绪/未镜像"这类**通用措辞**会把它归成 `MIRROR_NOT_READY`
 * （`unactionable` + `suppress`）—— 但这条路**没有排队、也不会重放**，
 * 语义与 deferred 相反：这是一次**真的写丢失**，必须让用户看见一次。
 *
 * 所以"是不是丢失"由**生产者**声明（结构化 code），quiet-log 不猜；
 * deferred（`写入已排队` / `deferWrite` 成功入队）仍然保持安静。
 *
 * @param message 可选覆盖原因句；默认句明确写出"不会重试/本次改动未保存"
 */
export function writeLostError(
  message = "写入未被接受且不会重试（本次改动未保存：端口未注册或该域镜像未接手）",
): StorageError {
  return new StorageError("WRITE_LOST", message);
}

/** 动作失败上报（功能没生效，不涉及落盘） */
export function reportActionFailure(
  area: string,
  error: unknown,
  extra?: string,
  options?: PersistFailureOptions,
): PersistFailureEntry {
  return reportFailure(area, error, extra, "action", options);
}

/**
 * **提醒/发现**上报（第 88 轮）：既不是"写盘失败"，也不是"操作没生效"，
 * 而是"我们查到了某件事，你要知道"。
 *
 * ## 为什么必须单独一条通道（真机实测的现场）
 *
 * 凭据普查发现"设置里有疑似明文凭据"、自检发现"本次新产生 N 条双写缺口" ——
 * 这些都是**功能正常跑完**之后的**发现**。它们原来借用失败通道，于是界面上印出：
 *
 * - 横幅：`安全提示：设置里存在明文凭据：设置里存在疑似凭据 1 处。该功能本次不可用，请重试或检查日志。`
 *   —— **"请重试"是假建议**（再跑一次还是同样的发现），"不可用"是假陈述（功能刚跑成功了）；
 * - 控制台：`[PersistFailure] maintenance.credentialCensus 操作失败（第 1 次）`、
 *   `[PersistFailure] maintenance.invariantAudit.new 写盘失败（第 1 次）`
 *   —— 后者更是把"审计发现"印成了"写盘失败"。
 *
 * 判据就一条：**印出来的必须是真的**。发现类消息需要一个不假装失败的语气，
 * 而"发现"的严重程度也不该被失败通道的措辞稀释掉（用户会以为重试一下就好）。
 *
 * @param area 区域标识（例如 `maintenance.credentialCensus`）
 * @param finding 发现了什么（**陈述事实**，不要写成错误消息）
 * @param options `title` 覆盖标题；`nextStep` 写"建议怎么做"（会印在横幅上）；`sample` 是给日志的样例/位置
 */
export function reportAdvisory(
  area: string,
  finding: string,
  options?: { title?: string; nextStep?: string; sample?: string },
): PersistFailureEntry {
  return reportFailure(area, new Error(finding), options?.sample, "advisory", {
    ...(options?.title ? { title: options.title } : {}),
    ...(options?.nextStep ? { consequence: options.nextStep } : {}),
  });
}

/**
 * 折叠**重复的句末标点**（第 90 轮）。
 *
 * 现场：装机版 1.16.136 的隔离钻取里，提示条印出来的原文末尾是
 * 「…「设置 → 安全」里有同一处状态与入口**。。**」——
 * 原因是模板固定拼一个「。」，而调用方给的 `reason` / `consequence` 自己**已经以句号结尾**。
 * 这不是孤例：**任何**以句末标点收尾的 reason 都会这样（本仓库的中文文案大多这么写）。
 *
 * 边界（刻意保守，写在判据里）：
 * - 只折叠**同一句末标点连续重复**（`。。` `；；` `！！` `？？` `，，`），以及中英混排的 `。。.`；
 * - **不动**省略号 `……`（它是刻意的）与单点句号；
 * - 不做跨标点归并（`。；` 这种"两种都出现"的情况保留原样 —— 那可能是有意的写法）。
 */
export function collapseDuplicatePunctuation(text: string): string {
  return text
    .replace(/([。；！？，、])\1+/g, "$1") // 中文句末/句中标点连续重复
    .replace(/。\.+/g, "。") // 「。。.」这类中英混排残留
    .replace(/\.{3,}/g, "…"); // 三个以上的点收敛成省略号（保留…与……两种写法）
}

/**
 * 把一条上报拼成**界面上显示的那一句话**（纯函数，便于用例直接断言文案）。
 *
 * 第 48 轮从 `App.tsx` 里抽出来：原来这段拼装写在事件监听器里，
 * 于是"横幅上到底印了什么"只能靠真机肉眼核验 —— 而本轮真机核验抓到的正是
 * **印出来的后果与真实情况矛盾**（"已按较新的一份恢复"+"重启应用后会丢失"）。
 * 抽成纯函数之后，文案本身成了可回归的契约
 * （见 `plugin-toggle-medium.test.ts::PLUGIN-MEDIUM-13`）。
 *
 * ⚠️ 第 90 轮：**出口统一过一遍标点折叠**（`collapseDuplicatePunctuation`）——
 * 拼装是"标题 + reason + 后果 + 次数后缀"四段拼的，每段都可能自带句末标点，
 * 在拼缝处必然出现重复（真机原文 `…入口。。`）。与其在四段各自防，不如在**唯一出口**收口。
 */
export function composePersistAlertText(detail: PersistFailureDetail): string {
  const isAction = detail.kind === "action";
  const isAdvisory = detail.kind === "advisory";
  const reason = detail.message || "未知原因";
  /**
   * 第 52 轮：`title` 可以**替换开头那句**。
   *
   * 为什么还需要它：`kind` 只有两种前缀（"数据保存失败" / "操作没有生效"），
   * 而有些被上报的事情**两者都不成立** —— 典型是维护里的对账发现
   * "索引落后于权威日志"：那不是用户的操作没生效，也不是数据保存失败，
   * 而是**自检发现了不一致并已经修好**。真机上那条横幅当时印的是
   * "操作没有生效（maintenance.indexBehindLog）：…" —— 一句话开头就是假的，
   * 而后半句（"已逐会话重建，补回 3 行"）才是真的。**开头假 = 整条不可信。**
   *
   * 第 88 轮：这一类被正式立成第三个 kind（`advisory`）—— 不再靠调用方各自传 title 打补丁，
   * 且**后缀也不再借用失败语气**（"请重试"这类假建议在提醒里不该出现）。
   */
  const head = detail.title
    ? detail.title
    : isAdvisory
      ? `提醒（${detail.area}）`
      : isAction
        ? `操作没有生效（${detail.area}）`
        : `数据保存失败（${detail.area}）`;
  if (isAdvisory) {
    // 提醒：没有"失败"，所以既不写后果也不写重试建议；给了 nextStep 就印建议本身。
    // 次数后缀也换说法 —— "已累计失败 N 次"对发现类消息是假的（它没失败）。
    return collapseDuplicatePunctuation(
      `${head}：${reason}。` +
        (detail.consequence ?? "") +
        (detail.count > 1 ? `（本次维护过程中同类提示 ${detail.count} 次）` : ""),
    );
  }
  if (isAction) {
    return collapseDuplicatePunctuation(
      `${head}：${reason}。` +
        (detail.consequence ?? "该功能本次不可用，请重试或检查日志") +
        (detail.count > 1 ? `（已累计失败 ${detail.count} 次）` : "") +
        `。`,
    );
  }
  return collapseDuplicatePunctuation(
    `${head}：${reason}。` +
      (detail.consequence ??
        "这次改动目前只在内存里，重启应用后会丢失；请检查磁盘空间与数据库文件占用。") +
      (detail.count > 1 ? `（该区域已累计失败 ${detail.count} 次）` : ""),
  );
}

/** 当前累计的失败（按次数倒序；诊断与测试用） */
export function getPersistFailures(): PersistFailureEntry[] {
  return [...failures.values()].sort((a, b) => b.count - a.count).map((e) => ({ ...e }));
}

/** 是否发生过持久化失败 */
export function hasPersistFailures(): boolean {
  return failures.size > 0;
}

/** 清空（测试与"重置诊断数据"用） */
export function resetPersistFailures(): void {
  failures.clear();
}
