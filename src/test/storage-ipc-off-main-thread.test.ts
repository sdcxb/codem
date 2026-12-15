/**
 * **存储 IPC 不许跑在 UI 线程**（P0-2 · B1）。
 *
 * ## 守的缺陷（真机实测，2026-12-14）
 *
 * 1.18.26 安装版在 5M 冷库（升级路径：只有旧主库、content 库待迁移）上：
 * - 就绪 **426.7s**，其中 `boot:repairFts` 段 409.3s（内含 `content.migrate`）；
 * - 旁路采样 `Get-Process Codem | Responding` 从第 5s 到第 421s **全程 False** ——
 *   Windows 判「未响应」，启动屏停在 15%，用户以为卡死并强制结束；
 * - 同一窗口里 `plugin:window|is_maximized`、`ofm_start` 等 IPC 都挂了 408s。
 *
 * 根因：`storage_invoke` 是**同步** `#[tauri::command]`。Tauri 2 下同步命令在主线程执行，
 * 而 Windows 上 WebView2 的 IPC 回调本身就在 UI 线程 ⇒ 一条 7 分钟的命令把窗口消息泵整个停住。
 * （`storage.rs` 文件头那句「Tauri 命令默认在独立线程池上执行」是 Tauri 1 的行为，在 2.x 下不成立。）
 *
 * ## 修法
 *
 * 第一步 `#[tauri::command(async)]`：tauri-macros 把同步函数体放到 async 运行时执行，离开 UI 线程。
 * 单写者语义不变（仍由 `Engine::write_tx` 那把锁串行化）。第二步（spawn_blocking）见下文 IPCM-4。
 *
 * ## 判据
 *
 * | # | 守的是什么 |
 * |---|---|
 * | IPCM-1 | `storage.rs` 里**每个**会进引擎的命令（invoke/batch/health/integrity/checkpoint/info）都标了 `async` |
 * | IPCM-2 | 文件头不再声称「默认在独立线程池」（那句误导是这个缺陷能活下来的原因之一） |
 * | IPCM-3 | 护栏：解析器真的找到了这些命令（不许空跑假绿） |
 * | IPCM-4 | 这些命令的函数体经 `spawn_blocking` 跑，且签名里不再借 `State<'_, StorageState>` |
 *
 * 变异自证：去掉 `storage_invoke` 的 `(async)` ⇒ IPCM-1 红；把文件头那句改回去 ⇒ IPCM-2 红。
 *
 * ## IPCM-4：`(async)` 还不够（第二步修法）
 *
 * 已查实（tauri-macros 2.6.3 `src/command/wrapper.rs:389`、tauri 2.11.5 `src/ipc/mod.rs:375`）：
 * `#[tauri::command(async)]` 修饰的**同步** fn，函数体是在 `async move {}` 里直接调用、
 * 由 `tauri::async_runtime::spawn` 跑在 **tokio worker 线程**上的，不是阻塞线程池。
 * 于是迁移那 7 分钟占住一个 worker；被引擎锁挡住的其它存储命令也各占一个 worker 等锁。
 * worker 数≈CPU 核数，排队一多，窗口操作/`ofm_start`/文件读写这些 async 命令就拿不到 worker。
 *
 * 修法：命令改成 `async fn`，函数体抽成同步函数，用 `tauri::async_runtime::spawn_blocking`
 * 跑 ⇒ 等锁与长命令占的是阻塞线程池。`State<'_>` 是借用、进不了 `'static` 闭包，所以签名改取
 * `tauri::AppHandle`，闭包里再 `app.state::<StorageState>()`。
 *
 * 变异自证：`storage_invoke` 去掉 spawn_blocking（直接同步调用）⇒ IPCM-4 红；
 * `storage_batch` 改回 `State<'_, StorageState>` 签名 ⇒ IPCM-4 红。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const STORAGE_RS = readFileSync(join(process.cwd(), "src-tauri", "src", "storage.rs"), "utf8");

/** 找出每个 `#[tauri::command…]` 与紧随其后的 `fn 名字`，以及它是不是跑在 async 运行时 */
function commands(src: string): Array<{ name: string; offMainThread: boolean; attr: string }> {
  const lines = src.split(/\r?\n/);
  const out: Array<{ name: string; offMainThread: boolean; attr: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const attr = lines[i].trim();
    if (!/^#\[tauri::command/.test(attr)) continue;
    let j = i + 1;
    while (j < lines.length && j < i + 20 && !/\bfn\s+[A-Za-z0-9_]+/.test(lines[j])) j += 1;
    const m = /^\s*(?:pub\s+)?(async\s+)?fn\s+([A-Za-z0-9_]+)/.exec(lines[j] ?? "");
    if (!m) continue;
    const offMainThread = Boolean(m[1]) || /^#\[tauri::command\(\s*async\s*\)\]/.test(attr);
    out.push({ name: m[2], offMainThread, attr });
  }
  return out;
}

/** 去掉 Rust 行注释（判据只看代码；块注释里出现 `spawn_blocking` 字样不许骗过判据） */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/**
 * 取出命令 `fn name(…) -> … { … }` 的**签名**与**函数体**（花括号配平）。
 * 只认紧跟在 `#[tauri::command…]` 后面的那个定义 —— 同名的 `_blocking` 同步函数不算。
 */
function commandParts(src: string, name: string): { signature: string; body: string } | null {
  const re = new RegExp(`#\\[tauri::command[^\\]]*\\]\\s*(?:pub\\s+)?(?:async\\s+)?fn\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return null;
  const sigStart = m.index;
  const open = src.indexOf("{", m.index + m[0].length);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return { signature: src.slice(sigStart, open), body: src.slice(open, i + 1) };
    }
  }
  return null;
}

/** 会触达引擎（可能慢）的命令：必须离开 UI 线程 */
const MUST_BE_OFF_MAIN = [
  "storage_invoke",
  "storage_batch",
  "storage_health",
  "storage_integrity_check",
  "storage_checkpoint",
  "storage_info",
];

describe("IPCM：存储命令不许在 UI 线程执行", () => {
  it("IPCM-3（护栏）: 解析器找到了全部存储命令", () => {
    const names = commands(STORAGE_RS).map((c) => c.name);
    for (const n of MUST_BE_OFF_MAIN) expect(names, `没解析到 ${n}（解析器坏了 ⇒ 判据会空跑）`).toContain(n);
  });

  it("IPCM-1: 每个触达引擎的存储命令都跑在 async 运行时（不占 UI 线程）", () => {
    const byName = new Map(commands(STORAGE_RS).map((c) => [c.name, c]));
    const onMain = MUST_BE_OFF_MAIN.filter((n) => !byName.get(n)?.offMainThread);
    expect(
      onMain,
      `这些命令仍在 UI 线程执行 ⇒ 慢命令（content.migrate 7 分钟）会让窗口「未响应」：${onMain.join(", ")}。` +
        "改成 #[tauri::command(async)]（函数体不变）",
    ).toEqual([]);
  });

  it("IPCM-2: 文件头不再声称同步命令「默认在独立线程池」执行", () => {
    const header = STORAGE_RS.split(/\r?\n/).slice(0, 40).join("\n");
    expect(
      header,
      "这句是 Tauri 1 的行为；在 2.x 下同步命令跑在主线程。留着它会让下一个人以为同步命令是安全的",
    ).not.toMatch(/默认在\*{0,2}独立线程池\*{0,2}上执行/);
  });

  it("IPCM-4: 触达引擎/做 IO 的命令经 spawn_blocking 跑，且签名不再借 State<'_, StorageState>", () => {
    const bad: string[] = [];
    for (const n of MUST_BE_OFF_MAIN) {
      const parts = commandParts(STORAGE_RS, n);
      if (!parts) {
        bad.push(`${n}: 解析不到命令定义`);
        continue;
      }
      const body = stripComments(parts.body);
      if (!/\bspawn_blocking\s*\(/.test(body)) bad.push(`${n}: 函数体没有 spawn_blocking`);
      if (!/\.await\b/.test(body)) bad.push(`${n}: 没有等 spawn_blocking 的结果（.await）`);
      if (/State\s*<\s*'_\s*,\s*StorageState\s*>/.test(stripComments(parts.signature))) {
        bad.push(`${n}: 签名仍借 State<'_, StorageState>（借用进不了 'static 闭包）`);
      }
    }
    expect(
      bad,
      "#[tauri::command(async)] 的同步 fn 跑在 tokio worker 上；等引擎锁/长命令会占满 worker。" +
        "改成 async fn + tauri::async_runtime::spawn_blocking，签名取 AppHandle",
    ).toEqual([]);
  });
});
