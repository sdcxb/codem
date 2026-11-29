/**
 * 整页缩放的单一判据。
 *
 * 设计基准是 1400×875；窄窗口继续按旧行为缩小，避免 14px 字在 1280 里显得更大。
 * 1680 以上开始放大，让 2K/4K 不被 15px 正文和 28px 控件占成一张“小字大画布”。
 * 上限 1.5：再大只会让单行过长、侧栏/工具条失去比例，不会更易读。
 */
export const UI_ZOOM_BASE_WIDTH = 1400;
export const UI_ZOOM_UPSCALE_FROM = 1680;
export const UI_ZOOM_MAX = 1.5;

export function getUiZoomScale(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  if (width < UI_ZOOM_UPSCALE_FROM) return Math.min(1, width / UI_ZOOM_BASE_WIDTH);
  return Math.min(UI_ZOOM_MAX, width / UI_ZOOM_UPSCALE_FROM);
}
