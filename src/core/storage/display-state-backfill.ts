/**
 * DisplayView 事实的**后台回填调度**（2026-12，审计点 6）。
 *
 * ## 为什么单独一层
 *
 * 回填只是优化（正确性不依赖它：读路径遇到 unknown 会自己扫一次并落库）。
 * 所以它必须满足两条：
 * 1. **不阻塞启动** —— 调度函数同步返回，真正的扫描在微任务/后台跑；
 * 2. **不被 24 小时维护闸跳过** —— 它挂在 DB 就绪路径上独立运行，不跟着
 *    `runDatabaseMaintenance` 的"24 小时只跑一次"走（老库升级后第一次启动就该补齐）。
 *
 * ## 有界 / 可续跑
 *
 * 每轮最多 `maxSessions` 个会话（`display_state.list_unknown` 只返回缺行会话），
 * 落库成功的会话自然从该列表消失 ⇒ 下次启动从剩余会话继续，不需要游标表。
 * 单个会话失败只留日志，绝不影响其它会话或启动。
 */
import { backfillDisplayViewFacts } from "./message";

export interface DisplayStateBackfillResult {
  supported: boolean;
  /** 真的落库了可证明事实的会话数（不含 unverifiable / 落库失败） */
  scanned: number;
  failed: number;
  /** 扫过但没能留下可证明事实的会话数（索引/日志分叉、写失败）；仍在缺行列表里，下轮重试 */
  unresolved?: number;
}

export interface ScheduleDisplayStateBackfillOptions {
  /** 本轮最多处理多少个会话（默认 50：有界，不抢首屏） */
  maxSessions?: number;
  /** 注入点（测试用）：默认走真实 `backfillDisplayViewFacts` */
  run?: (options: { maxSessions?: number }) => Promise<DisplayStateBackfillResult>;
  /** 注入点（测试用）：失败日志 */
  onError?: (error: unknown) => void;
}

/**
 * 调度一次有界回填。**同步返回**（`done` 只是给测试/诊断用的句柄），
 * 调用方可以放心地在启动路径里 `schedule...()` 而不 await。
 */
export function scheduleDisplayStateBackfill(
  options: ScheduleDisplayStateBackfillOptions = {},
): { scheduled: true; done: Promise<DisplayStateBackfillResult | null> } {
  const maxSessions = Math.max(1, Math.floor(Number(options.maxSessions) || 50));
  const run = options.run ?? ((opts: { maxSessions?: number }) => backfillDisplayViewFacts(opts));
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.warn("[DisplayState] 后台回填失败（不影响读；下次启动会继续）:", error);
    });
  /**
   * 注意：`run()` 的同步部分也可能抛（例如端口未注册）——用 async IIFE 包住，
   * 保证调度本身永不抛、永不阻塞。
   */
  const done = (async (): Promise<DisplayStateBackfillResult | null> => {
    try {
      return await run({ maxSessions });
    } catch (error) {
      onError(error);
      return null;
    }
  })();
  return { scheduled: true, done };
}
