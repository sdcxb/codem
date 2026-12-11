/**
 * 可视区虚拟窗口计算（**有界窗口内的消息块**）。
 *
 * 输入每条消息块的高度（已测量用测量值，未测量用估算），输出应挂载的区间与上下留白。
 * 纯函数，便于对边界做判据；实际测量由组件用 ref 回填高度。
 *
 * ## WS3：这里的高度是「**模型坐标**」，必须自洽
 *
 * 组件用同一份 `heights` 同时算三件事：① 可视区间；② 上留白 `top`；③ 下留白 `bottom`。
 * 只要三者同源，即使估算不精确，也**不会**出现"滚到某个位置什么都没有"的错位；
 * 锚点（`captureScrollAnchor` / `scrollTopForAnchor`）也建立在同一坐标系上。
 *
 * 这也解释了为什么"旧页前插后要保持阅读位置"不能只靠浏览器：前插的旧消息在视口**上方**、
 * 根本没挂载过（没有测量值），只有把它们在模型坐标里的高度加回 `scrollTop`，
 * 正在看的那一条才会停在原来的视觉位置。
 */

export interface VirtualWindow {
  start: number;
  end: number;
  top: number;
  bottom: number;
  totalHeight: number;
}

/** 消息块高度的下限/上限（估算与测量共用；太小的行会让虚拟窗口一次挂太多） */
export const MESSAGE_BLOCK_MIN_HEIGHT = 96;
export const MESSAGE_BLOCK_MAX_HEIGHT = 900;

/** 估算高度时只需要这几个字段（不依赖 `Message` 具体类型，纯函数好测） */
export interface MessageHeightInput {
  content?: unknown;
  reasoning?: unknown;
  toolCalls?: unknown;
}

function safeHeight(height: number): number {
  return Number.isFinite(height) && height > 0 ? height : 1;
}

/**
 * 估算一条消息块的高度（**未测量时的唯一口径**）。
 *
 * 与 `MessageBubble` 的实际排版只是近似 —— 但近似是允许的：见文件头，
 * 留白/偏移/锚点都从同一份高度算出来。
 */
export function estimateMessageHeight(msg: MessageHeightInput): number {
  const contentLen = typeof msg.content === "string" ? msg.content.length : 0;
  const reasoningLen = typeof msg.reasoning === "string" ? msg.reasoning.length : 0;
  const tools = Array.isArray(msg.toolCalls) ? msg.toolCalls.length : 0;
  return Math.max(
    MESSAGE_BLOCK_MIN_HEIGHT,
    Math.min(
      MESSAGE_BLOCK_MAX_HEIGHT,
      120 + contentLen * 0.25 + reasoningLen * 0.1 + tools * 40,
    ),
  );
}

/** 累计高度（`offsets[i]` = 第 i 条块的顶边；长度 = heights.length + 1，纯函数） */
export function computeOffsets(heights: readonly number[]): number[] {
  const offsets: number[] = new Array(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + safeHeight(heights[i]);
  return offsets;
}

export function computeVirtualWindow(
  heights: number[],
  scrollTop: number,
  viewportHeight: number,
  overscan = 4,
): VirtualWindow {
  const total = heights.length;
  if (total === 0) return { start: 0, end: 0, top: 0, bottom: 0, totalHeight: 0 };

  const offsets = computeOffsets(heights);
  const totalHeight = offsets[total];
  // 视口未知（jsdom/隐藏面板）⇒ fail-open 全量渲染，不能把历史藏掉。
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return { start: 0, end: total, top: 0, bottom: 0, totalHeight };
  }

  const top = Math.max(0, Math.min(Number(scrollTop) || 0, Math.max(0, totalHeight - viewportHeight)));
  const viewEnd = top + viewportHeight;

  // 第一个“底边 > 视口顶部”的项
  let start = 0;
  while (start < total && offsets[start + 1] <= top) start++;
  // 最后一个“顶边 < 视口底部”的项
  let end = start;
  while (end < total && offsets[end] < viewEnd) end++;

  start = Math.max(0, start - Math.max(0, Math.floor(overscan)));
  end = Math.min(total, end + Math.max(0, Math.floor(overscan)));

  return {
    start,
    end,
    top: offsets[start],
    bottom: totalHeight - offsets[end],
    totalHeight,
  };
}

/** 「视口顶部那条 + 它被滚过去的距离」——跨前插/测量变化保住阅读位置的最小锚点 */
export interface ScrollAnchor {
  index: number;
  delta: number;
}

/**
 * 记录当前阅读锚点。
 *
 * - 返回 `null`：**没有可信锚点**（空列表 / 视口未知 / 非有限 scrollTop）——
 *   调用方不得据此改动 `scrollTop`，否则会把"不知道"当成"顶部"。
 * - `delta` 是锚点那条内容已经被滚过去的像素（`0 ≤ delta < 其高度`）。
 */
export function captureScrollAnchor(
  heights: readonly number[],
  scrollTop: number,
  viewportHeight: number,
): ScrollAnchor | null {
  if (heights.length === 0) return null;
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return null;
  if (!Number.isFinite(scrollTop)) return null;
  const offsets = computeOffsets(heights);
  const totalHeight = offsets[heights.length];
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - viewportHeight)));
  let index = 0;
  while (index < heights.length && offsets[index + 1] <= top) index++;
  if (index >= heights.length) index = heights.length - 1;
  return { index, delta: Math.max(0, top - offsets[index]) };
}

/** 反算：让锚点那条内容回到视口里的同一相对位置（高度变了也成立） */
export function scrollTopForAnchor(heights: readonly number[], anchor: ScrollAnchor): number {
  if (heights.length === 0) return 0;
  const offsets = computeOffsets(heights);
  const rawIndex = Math.floor(Number(anchor.index));
  const index = Number.isFinite(rawIndex) ? Math.max(0, Math.min(rawIndex, heights.length - 1)) : 0;
  const rawDelta = Number(anchor.delta);
  const delta = Number.isFinite(rawDelta) ? Math.max(0, rawDelta) : 0;
  return Math.max(0, offsets[index] + delta);
}

/**
 * 旧页前插后：锚点条目的下标整体后移 `prependedCount`，`delta` 不变。
 *
 * 前插的旧消息在视口上方、没有测量值，所以这里用的是**估算高度**算出的偏移 ——
 * 这正是"前插不跳"能成立的原因：留白与偏移同一坐标系。
 */
export function scrollTopForPrepend(
  heights: readonly number[],
  anchor: ScrollAnchor,
  prependedCount: number,
): number {
  const raw = Math.floor(Number(prependedCount));
  const shift = Number.isFinite(raw) && raw > 0 ? raw : 0;
  return scrollTopForAnchor(heights, { index: anchor.index + shift, delta: anchor.delta });
}
