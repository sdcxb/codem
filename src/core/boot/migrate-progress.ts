/**
 * 启动期**一次性迁移的进度**（P0-2 · B2）。
 *
 * ## 为什么需要它
 *
 * 5M 冷库升级时 `content.migrate` 要跑约 7 分钟（真机 2026-12-14：复制约 3.5 分钟 +
 * 建索引/对账约 2 分钟）。原来启动屏全程停在「15% 正在初始化…」，用户以为卡死并强制结束
 * —— 迁移被打断，下次启动又从头搬，形成"越等越久"的死循环。
 *
 * ## 为什么读的是 `storage_migrate_progress` 而不是 `storage_invoke`
 *
 * `content.migrate` 在一次 `storage_invoke` 里持有宿主的引擎锁。走同一入口的进度读会
 * **排在它后面**，7 分钟之后才回来 —— 那和没有进度一样。宿主为此单开了一条不取引擎锁的
 * 命令（判据 `storage-migrate-progress-wire.test.ts`）。
 *
 * ## 纪律
 *
 * - **不造数**：读失败（老宿主没有这条命令、IPC 抖动）就跳过这一次，不回调假进度；
 * - **不留尾巴**：`stop()` 清定时器；启动完成后不许有后台轮询；
 * - 文案只在 counting/copying/indexing/verifying 时出现，idle/done 返回 `null`。
 */

/** 宿主 `storage_migrate_progress` 的返回形状（与 `content.rs::migrate_progress` 一致） */
export interface MigrateProgress {
  mode: "content" | "main";
  phase: "idle" | "counting" | "copying" | "indexing" | "verifying" | "done" | "failed";
  copied: number;
  total: number;
  started_at: number | null;
  error: string | null;
}

const fmt = (n: number) => Math.max(0, Math.floor(n)).toLocaleString("en-US");

/** 把一次读数变成启动屏的一行说明；不需要显示时返回 `null` */
export function formatMigrateDetail(p: MigrateProgress | null | undefined): string | null {
  if (!p || p.mode !== "content") return null;
  switch (p.phase) {
    case "counting":
      return "正在统计历史数据…";
    case "copying": {
      if (!(p.total > 0)) return `正在整理历史数据：已整理 ${fmt(p.copied)} 条`;
      const pct = Math.max(0, Math.min(100, Math.floor((p.copied / p.total) * 100)));
      return `正在整理历史数据：已整理 ${fmt(p.copied)} / ${fmt(p.total)} 条（${pct}%）`;
    }
    case "indexing":
      return "正在为历史数据建立索引…";
    case "verifying":
      return "正在核对历史数据（确保一条不少）…";
    default:
      return null;
  }
}

function isProgress(v: unknown): v is MigrateProgress {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    (o.mode === "content" || o.mode === "main") &&
    typeof o.phase === "string" &&
    typeof o.copied === "number" &&
    typeof o.total === "number"
  );
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * 迁移期间每 `intervalMs` 读一次进度并回调。
 *
 * 用"上一次完成后再排下一次"的 setTimeout 链（不是 setInterval）：
 * IPC 慢的时候不会堆积多个并发请求。
 */
export function startMigrateProgressPoll(
  invoke: Invoke,
  onProgress: (p: MigrateProgress) => void,
  opts: { intervalMs?: number } = {},
): { stop: () => void } {
  const interval = opts.intervalMs ?? 1000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async () => {
    if (stopped) return;
    try {
      const v = await invoke("storage_migrate_progress");
      if (!stopped && isProgress(v)) onProgress(v);
    } catch {
      /* 老宿主没有这条命令 / IPC 抖动：跳过这一次，不造数 */
    }
    if (!stopped) timer = setTimeout(tick, interval);
  };
  timer = setTimeout(tick, interval);

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
