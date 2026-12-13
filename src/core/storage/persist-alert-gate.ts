/**
 * 常驻失败提示的**呈现闸门**（P0-2：App 侧去重不能是终身的）。
 *
 * ## 修的是什么
 *
 * 上一版在 `App.tsx` 里用一张 `Map<fingerprint, area>` **终身**挡住重复：
 * 同一个错误提示过一次之后，**这一辈子**都不再提示。后果有两个，方向相反、都很糟：
 *
 * - 用户在 1 分钟后关掉横幅，10 分钟后错误还在发生 —— 界面却再也不提示
 *   （用户以为已经好了，实际仍在丢数据）；
 * - 而 quiet-log 自己的 10 分钟通知窗口**形同虚设** —— App 比它更严，
 *   窗口外的"应当再次提示"永远到不了界面。
 *
 * 现在去重分成两件事：
 * - **窗口**由 `quiet-log.ts` 决定（`notify`：同一指纹 10 分钟内最多一次）；
 * - **App 闸门**只决定"这条事件变成新横幅 / 更新已有横幅 / 丢弃"，
 *   并且允许**用户关掉之后的下一次复发**重新出现一次。
 *
 * ## 三种决定
 *
 * - `renew`：界面上已经有这个 area 的横幅 ⇒ 只更新计数与文案（不新增一条）；
 * - `surface`：没有横幅 ⇒ 新建一条（`notify === false` 时只有"关掉后复发"才允许）；
 * - `drop`：安静丢掉（不可操作、且从没提示过；或复发已经提示过一次、窗口还没到）。
 */

export type PersistAlertDecision = "drop" | "renew" | "surface";

export interface PersistAlertGateInput {
  /** quiet-log 的结论：false = 只进日志（窗口内 / 不可操作） */
  notify?: boolean;
  /** 稳定指纹（没有指纹时退回 area） */
  fingerprint?: string;
  /** 上报区域（界面上横幅的去重键） */
  area: string;
  /** 当前界面上仍显示的横幅 area（用户没关掉的那些） */
  visibleAreas: ReadonlySet<string>;
  /** 曾经真的提示过的 fingerprint（不代表现在还显示） */
  surfaced: ReadonlySet<string>;
  /** 关掉之后已经"复发提示"过一次的 fingerprint（等窗口再放行） */
  resurfaced: ReadonlySet<string>;
}

export interface PersistAlertGateResult {
  decision: PersistAlertDecision;
  key: string;
  /** 本次是"关掉后复发"的提示 ⇒ 调用方要把它记进 resurfaced */
  markResurfaced: boolean;
}

/**
 * 决定一条失败事件怎么呈现。
 *
 * 纯函数：App 只负责把 store 里的当前状态传进来 —— 这样"关掉后多久会再提示"
 * 可以被判据直接钉住，而不必渲染整个 App。
 */
export function decidePersistAlertPresentation(input: PersistAlertGateInput): PersistAlertGateResult {
  const key = input.fingerprint || input.area;
  if (input.visibleAreas.has(input.area)) {
    // 横幅还在：重复失败只更新计数 / 最新文案，绝不叠第二条。
    return { decision: "renew", key, markResurfaced: false };
  }
  if (input.notify !== false) {
    // 窗口开放（或非 quiet-log 的旧通道）：正常提示。
    return { decision: "surface", key, markResurfaced: false };
  }
  // 窗口内 / 不可操作：只有"曾经提示过、随后被用户关掉/系统撤回"才允许复发一次。
  if (input.surfaced.has(key) && !input.resurfaced.has(key)) {
    return { decision: "surface", key, markResurfaced: true };
  }
  return { decision: "drop", key, markResurfaced: false };
}
