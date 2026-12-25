/**
 * 后台软压缩（无感压缩）的纯判定逻辑。
 *
 * ## 为什么要有这一层
 *
 * 产品里的自动压缩原来只在下一次请求开始前同步执行：水位一旦跨过
 * `compactionThreshold`，用户要等模型把摘要跑完才能看到下一条回复。
 *
 * MiniMax Bunny 的实践给了一个更便宜的顺序：
 * 在用户还在读上一轮回复时，提前在后台做一次「软压缩」，真正到了硬阈值时
 * 多数情况下已经压完；用户不弹气泡、不点按钮、也不需要开新会话。
 *
 * ## 为什么用「提前 5 个百分点」而不是写死 60%
 *
 * Codem 的水位分母是「模型窗口 × 0.9」（还要给输出预留余量），不是裸窗口。
 * 默认压缩阈值 0.70 对应裸窗口约 63%，所以提前 0.05 后约 58.5%，
 * 与 Bunny 文章里的 60% 软水位基本对齐，同时仍保留约 10 个百分点的应急余量。
 * 用户把压缩阈值调高/调低时，软水位跟着移动，不制造第二套阈值。
 */

import type { TokenUsage } from "../llm/types";

/** 回合结束后等多久再开始后台软压缩；给「用户马上追问」留出取消窗口。 */
export const BACKGROUND_COMPACTION_DELAY_MS = 1_500;

/** 软水位比自动压缩阈值提前多少（按可用预算比例）。 */
export const BACKGROUND_COMPACTION_LEAD_RATIO = 0.05;

/** 软水位下限：压缩阈值被调到极低时，不要退化成「每轮都压」。 */
export const BACKGROUND_COMPACTION_MIN_SOFT_RATIO = 0.2;

export interface BackgroundCompactionGate {
  /** 自动压缩总开关（`enableCompaction`）。 */
  enabled: boolean;
  /** 显式开启的分段模式交给原有 switch 规则，不抢它的判断。 */
  segmentEpochs: boolean;
  /** 水位读数是否权威（索引镜像未就绪时不能据此压）。 */
  authoritative: boolean;
  /** 当前水位（0..1，基于可用预算）。 */
  ratio: number;
  /** 自动压缩阈值（0..1，基于可用预算）。 */
  compactionThreshold: number;
  /** 是否已有待执行/在途的后台任务。 */
  hasJob: boolean;
}

export function backgroundCompactionSoftThreshold(compactionThreshold: number): number {
  const threshold = Number.isFinite(compactionThreshold)
    ? Math.min(1, Math.max(0.05, compactionThreshold))
    : 0.7;
  return Math.min(
    threshold,
    Math.max(BACKGROUND_COMPACTION_MIN_SOFT_RATIO, threshold - BACKGROUND_COMPACTION_LEAD_RATIO),
  );
}

export function shouldRunBackgroundCompaction(gate: BackgroundCompactionGate): boolean {
  if (!gate.enabled || gate.segmentEpochs || gate.hasJob) return false;
  if (!gate.authoritative) return false;
  const ratio = Number(gate.ratio);
  if (!Number.isFinite(ratio)) return false;
  return ratio >= backgroundCompactionSoftThreshold(gate.compactionThreshold);
}

/**
 * 后台压缩自己的用量桶。
 *
 * 后台任务在回合结束之后才跑，不能复用 `state.compactionUsage`：那会把本轮
 * 已经记过账的摘要成本再记一次。单独一个桶，成功/取消都由调用方交还给引擎。
 */
export function createEmptyCompactionUsage(): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheReported: false,
    uncachedInputTokens: 0,
  };
}
