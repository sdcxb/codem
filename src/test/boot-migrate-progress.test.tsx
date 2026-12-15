/**
 * **启动屏显示一次性迁移的真实进度**（P0-2 · B2 渲染侧）。
 *
 * ## 守的缺陷（真机实测，2026-12-14）
 *
 * 5M 冷库升级：`content.migrate` 跑 7 分钟，启动屏全程「15% 正在初始化…」、没有任何变化 ——
 * 用户以为卡死并强制结束（迁移被打断，下次又从头搬）。
 *
 * ## 修法
 *
 * - 宿主新增无锁命令 `storage_migrate_progress`（不排在迁移那把引擎锁后面）；
 * - 渲染侧 `startMigrateProgressPoll` 在迁移期间每秒读一次，把阶段与 N/M 交给启动屏；
 * - `BootSplash` 有 `detail` 时显示它（阶段文案 + 已整理/总数 + 百分比）。
 *
 * ## 判据（`BMP-n`）
 *
 * | # | 守的是什么 |
 * |---|---|
 * | BMP-1 | 文案：copying 显示「已整理 N / M 条（P%）」；indexing/verifying 有各自文案；idle/done 不显示 |
 * | BMP-2 | 轮询真的调 `storage_migrate_progress`（**不是** `storage_invoke`：那条会被迁移锁挡住） |
 * | BMP-3 | 轮询把每次读数交给回调；`stop()` 后不再调用（启动完成后不留后台定时器） |
 * | BMP-4 | 读失败不打断轮询、也不编造进度（回调收不到假数） |
 * | BMP-5 | 启动屏渲染 `detail`；没有 detail 时与改前一致（反向对照） |
 * | BMP-6 | 接线：App 在 `ensureContentMigratedOnce` 前后启停轮询，并把 detail 传给启动屏 |
 *
 * 变异自证：
 * - 轮询改调 `storage_invoke` ⇒ BMP-2 红；
 * - `stop()` 不清定时器 ⇒ BMP-3 红；
 * - 失败时回调 `{copied:0,total:0}` ⇒ BMP-4 红；
 * - BootSplash 不渲染 detail ⇒ BMP-5 红；
 * - App 不启轮询 ⇒ BMP-6 红。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  formatMigrateDetail,
  startMigrateProgressPoll,
  type MigrateProgress,
} from "../core/boot/migrate-progress";
import { BootSplash } from "../components/BootSplash";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const p = (over: Partial<MigrateProgress>): MigrateProgress => ({
  mode: "content",
  phase: "copying",
  copied: 0,
  total: 0,
  started_at: null,
  error: null,
  ...over,
});

describe("BMP：一次性迁移的进度可见", () => {
  it("BMP-1: 文案按阶段给出，copying 带 N/M 与百分比", () => {
    expect(formatMigrateDetail(p({ phase: "copying", copied: 3_120_000, total: 5_000_000 }))).toBe(
      "正在整理历史数据：已整理 3,120,000 / 5,000,000 条（62%）",
    );
    expect(formatMigrateDetail(p({ phase: "counting" }))).toBe("正在统计历史数据…");
    expect(formatMigrateDetail(p({ phase: "indexing" }))).toBe("正在为历史数据建立索引…");
    expect(formatMigrateDetail(p({ phase: "verifying" }))).toBe("正在核对历史数据（确保一条不少）…");
    expect(formatMigrateDetail(p({ phase: "idle" })), "没开始就不显示").toBeNull();
    expect(formatMigrateDetail(p({ phase: "done" })), "做完了就不显示").toBeNull();
    expect(formatMigrateDetail(p({ mode: "main", phase: "idle" }))).toBeNull();
    // total 为 0（还没统计出来）时不许算出 NaN%
    expect(formatMigrateDetail(p({ phase: "copying", copied: 10, total: 0 }))).toBe(
      "正在整理历史数据：已整理 10 条",
    );
  });

  it("BMP-2/BMP-3: 轮询调 storage_migrate_progress，stop 后不再调用", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd !== "storage_migrate_progress") throw new Error(`不该调 ${cmd}`);
      return p({ phase: "copying", copied: invoke.mock.calls.length * 100, total: 1000 });
    });
    const seen: MigrateProgress[] = [];
    const handle = startMigrateProgressPoll(invoke, (v) => seen.push(v), { intervalMs: 1000 });

    await vi.advanceTimersByTimeAsync(3500);
    expect(invoke.mock.calls.every(([cmd]) => cmd === "storage_migrate_progress")).toBe(true);
    expect(seen.length, "每秒一次读数").toBeGreaterThanOrEqual(3);

    handle.stop();
    expect(vi.getTimerCount(), "stop 之后不许留着待触发的定时器（启动完成后不留后台定时器）").toBe(0);
    const callsAtStop = invoke.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(invoke.mock.calls.length, "stop 之后不许再轮询").toBe(callsAtStop);
  });

  it("BMP-4: 读失败不打断轮询，也不给回调编造进度", async () => {
    vi.useFakeTimers();
    let n = 0;
    const invoke = vi.fn(async () => {
      n += 1;
      if (n <= 2) throw new Error("命令还没注册（老宿主）");
      return p({ phase: "copying", copied: 500, total: 1000 });
    });
    const seen: MigrateProgress[] = [];
    const handle = startMigrateProgressPoll(invoke, (v) => seen.push(v), { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(3500);
    handle.stop();
    expect(seen.every((v) => v.copied === 500), "失败的那几次不许回调假数").toBe(true);
    expect(seen.length, "失败之后要继续轮询，拿到真读数").toBeGreaterThanOrEqual(1);
  });

  it("BMP-5: 启动屏渲染 detail；没有 detail 时与改前一致", () => {
    const { rerender } = render(<BootSplash visible phase="initializing" progress={15} />);
    expect(document.querySelector(".boot-splash-detail"), "没有 detail 就不渲染这一行").toBeNull();

    rerender(
      <BootSplash
        visible
        phase="initializing"
        progress={15}
        detail="正在整理历史数据：已整理 3,120,000 / 5,000,000 条（62%）"
      />,
    );
    expect(screen.getByText(/已整理 3,120,000 \/ 5,000,000/)).toBeTruthy();
  });

  it("BMP-6: App 在内容库迁移前后启停轮询，并把 detail 传给启动屏", () => {
    const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
    const at = app.indexOf("ensureContentMigratedOnce()");
    expect(at, "前置：App 仍在启动时调 ensureContentMigratedOnce").toBeGreaterThan(0);
    const before = app.slice(Math.max(0, at - 1500), at);
    const after = app.slice(at, at + 1500);
    expect(before, "迁移开始前必须启动进度轮询").toMatch(/startMigrateProgressPoll\(/);
    expect(after, "迁移结束后必须停止轮询（finally）").toMatch(/finally[\s\S]{0,300}\.stop\(\)/);
    // 启动屏经插槽渲染（`<SlotBridge name="app.boot-splash" fallback={BootSplash} …>`）
    expect(app, "启动屏必须拿到 detail").toMatch(
      /name="app\.boot-splash"\s+fallback=\{BootSplash\}[\s\S]{0,400}detail=\{bootSplashDetail\}/,
    );
  });
});
