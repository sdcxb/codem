import { describe, expect, it } from "vitest";
import {
  captureScrollAnchor,
  computeOffsets,
  computeVirtualWindow,
  estimateMessageHeight,
  scrollTopForAnchor,
  scrollTopForPrepend,
} from "../core/ui/virtual-window";

describe("computeVirtualWindow", () => {
  it("VW-1: 空列表 / 未知视口 fail-open", () => {
    expect(computeVirtualWindow([], 0, 0)).toEqual({ start: 0, end: 0, top: 0, bottom: 0, totalHeight: 0 });
    const all = computeVirtualWindow([10, 10, 10], 0, 0);
    expect(all).toMatchObject({ start: 0, end: 3, top: 0, bottom: 0, totalHeight: 30 });
  });

  it("VW-2: 滚动到中间只挂可视区 + overscan，上下留白正确", () => {
    const heights = Array.from({ length: 100 }, () => 10);
    const w = computeVirtualWindow(heights, 500, 100, 1);
    expect(w.start).toBe(49);
    expect(w.end).toBe(61);
    expect(w.top).toBe(490);
    expect(w.bottom).toBe(390);
    expect(w.totalHeight).toBe(1000);
  });

  it("VW-3: 负/越界 scrollTop 被夹紧；坏高度按 1 处理", () => {
    const heights = [10, Number.NaN, -5, 10];
    const top = computeVirtualWindow(heights, -100, 20, 0);
    expect(top.start).toBe(0);
    const bottom = computeVirtualWindow(heights, 99999, 20, 0);
    expect(bottom.end).toBe(4);
  });
});

describe("estimateMessageHeight —— 未测量时的唯一高度口径", () => {
  it("VW-4: 下限/上限夹紧，长内容与工具调用会变高", () => {
    expect(estimateMessageHeight({})).toBe(120);
    expect(estimateMessageHeight({ content: "x".repeat(100_000) })).toBe(900);
    const short = estimateMessageHeight({ content: "hi" });
    const long = estimateMessageHeight({ content: "x".repeat(2000) });
    expect(long).toBeGreaterThan(short);
    const withTools = estimateMessageHeight({ content: "x".repeat(200), toolCalls: [1, 2] });
    const without = estimateMessageHeight({ content: "x".repeat(200) });
    expect(withTools).toBeGreaterThan(without);
    // 非字符串字段按 0 处理，不抛
    expect(estimateMessageHeight({ content: 42 })).toBe(120);
  });
});

describe("computeOffsets —— 累计高度", () => {
  it("VW-5: offsets[i] 是第 i 条顶边，末项等于总高", () => {
    expect(computeOffsets([10, 20, 30])).toEqual([0, 10, 30, 60]);
    expect(computeOffsets([])).toEqual([0]);
    // 坏高度按 1 处理（与 computeVirtualWindow 同一规则）
    expect(computeOffsets([10, Number.NaN])).toEqual([0, 10, 11]);
  });
});

describe("滚动锚点 —— 旧页前插/高度变化都不许让阅读位置跳", () => {
  it("VW-6: 捕获→反算回到同一 scrollTop（夹紧范围内）", () => {
    const heights = Array.from({ length: 100 }, () => 10);
    for (const scrollTop of [0, 5, 500, 937, 99999]) {
      const anchor = captureScrollAnchor(heights, scrollTop, 100);
      expect(anchor, String(scrollTop)).not.toBeNull();
      expect(scrollTopForAnchor(heights, anchor!), "scrollTop=" + scrollTop).toBe(
        Math.max(0, Math.min(scrollTop, 1000 - 100)),
      );
    }
  });

  it("VW-7: 视口未知 / 空列表 / 非有限 scrollTop ⇒ 没有可信锚点", () => {
    expect(captureScrollAnchor([], 0, 100)).toBeNull();
    expect(captureScrollAnchor([10, 10], 0, 0)).toBeNull();
    expect(captureScrollAnchor([10, 10], 0, -5)).toBeNull();
    expect(captureScrollAnchor([10, 10], Number.NaN, 100)).toBeNull();
  });

  it("VW-8: 前插旧页后锚点整体后移，正在看的那条位置不变", () => {
    const oldHeights = Array.from({ length: 10 }, () => 100);
    const anchor = captureScrollAnchor(oldHeights, 250, 100);
    expect(anchor).toEqual({ index: 2, delta: 50 });

    // 前插 3 条旧消息（各 80px），原第 2 条现在排第 5 条
    const prepended = [80, 80, 80];
    const newHeights = [...prepended, ...oldHeights];
    const nextTop = scrollTopForPrepend(newHeights, anchor!, prepended.length);
    expect(nextTop).toBe(80 * 3 + 2 * 100 + 50);

    // 反算之后，新坐标里的锚点仍是「原第 2 条 + 50px」
    expect(captureScrollAnchor(newHeights, nextTop, 100)).toEqual({ index: 5, delta: 50 });
  });

  it("VW-9: 前插 0 条 / 非法条数 ⇒ 位置不动", () => {
    const heights = Array.from({ length: 10 }, () => 100);
    const anchor = captureScrollAnchor(heights, 250, 100)!;
    expect(scrollTopForPrepend(heights, anchor, 0)).toBe(250);
    expect(scrollTopForPrepend(heights, anchor, Number.NaN)).toBe(250);
  });

  it("VW-10: 高度被测量修正后，锚点仍钉在「第一条内容」上（delta 不变）", () => {
    const estimated = [96, 96, 96, 96];
    const anchor = captureScrollAnchor(estimated, 50, 100)!;
    expect(anchor).toEqual({ index: 0, delta: 50 });
    // 第一条实测比估算高 200px：它的顶边不变，delta 也应为 50（而不是被吃掉）
    const measured = [296, 96, 96, 96];
    expect(scrollTopForAnchor(measured, anchor)).toBe(50);
  });
});
