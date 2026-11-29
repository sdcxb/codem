import { describe, expect, it } from "vitest";
import { getUiZoomScale } from "../core/theme/ui-scale";

describe("整页缩放", () => {
  it("1400 以下保留旧的缩小行为", () => {
    expect(getUiZoomScale(1280)).toBeCloseTo(1280 / 1400);
    expect(getUiZoomScale(1000)).toBeCloseTo(1000 / 1400);
  });

  it("桌面基准宽度不放大", () => {
    expect(getUiZoomScale(1400)).toBe(1);
    expect(getUiZoomScale(1600)).toBe(1);
    expect(getUiZoomScale(1680)).toBe(1);
  });

  it("2K/4K 按宽度放大并封顶 1.5", () => {
    expect(getUiZoomScale(1920)).toBeCloseTo(1920 / 1680);
    expect(getUiZoomScale(2831)).toBe(1.5);
    expect(getUiZoomScale(3840)).toBe(1.5);
  });

  it("非法宽度回退到 1", () => {
    expect(getUiZoomScale(0)).toBe(1);
    expect(getUiZoomScale(Number.NaN)).toBe(1);
  });
});
