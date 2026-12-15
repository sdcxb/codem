/**
 * **迁移进度的宿主接线**（P0-2 · B2）。
 *
 * 引擎侧 `content.migrate_progress` 无锁读原子量（Rust 判据 `content_migrate_progress.rs`）。
 * 但宿主的 `storage_invoke` 先要拿 `StorageState.engine` 那把锁 —— 而 `content.migrate`
 * 正是在一次 `storage_invoke` 里持有它 7 分钟（5M 冷库实测）。所以进度**不能**经
 * `storage_invoke` 读，必须有一条绕开引擎锁的专用命令，并在打开引擎时缓存内容库句柄。
 *
 * 这些都是"源码里写对了才成立"的结构事实（`cargo test` 测的是 crate，看不见宿主注册表），
 * 所以用结构判据守：
 *
 * | # | 守的是什么 |
 * |---|---|
 * | MPW-1 | `storage_migrate_progress` 存在，且函数体**不调** `state.engine()`（不等迁移那把锁） |
 * | MPW-2 | 打开引擎时把内容库共享句柄存进 `content_progress`（否则进度命令永远读到 idle） |
 * | MPW-3 | 命令已在 `lib.rs` 的 `generate_handler!` 里注册（否则真机报"命令不存在"） |
 *
 * 变异自证：函数体里加一句 `state.engine()` ⇒ MPW-1 红；不缓存句柄 ⇒ MPW-2 红；
 * 删掉注册 ⇒ MPW-3 红。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const STORAGE_RS = readFileSync(join(process.cwd(), "src-tauri", "src", "storage.rs"), "utf8");
const LIB_RS = readFileSync(join(process.cwd(), "src-tauri", "src", "lib.rs"), "utf8");

/** 取出 `pub fn name(...)` 的函数体（花括号配平；不处理字符串里的花括号 —— 本函数体内没有） */
function fnBody(src: string, name: string): string | null {
  const m = new RegExp(`\\bfn ${name}\\(`).exec(src);
  if (!m) return null;
  const at = m.index;
  const open = src.indexOf("{", src.indexOf(")", at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

/** 去掉 Rust 行注释（判据只看代码） */
const stripComments = (s: string) => s.replace(/\/\/[^\n]*/g, "");

describe("MPW：迁移进度的宿主接线", () => {
  it("MPW-1: 专用命令存在，且不取引擎锁", () => {
    const body = fnBody(STORAGE_RS, "storage_migrate_progress");
    expect(body, "storage.rs 必须定义 storage_migrate_progress").not.toBeNull();
    expect(
      stripComments(body!),
      "进度命令里出现了 state.engine() ⇒ 会排在 content.migrate 那 7 分钟后面",
    ).not.toMatch(/\.engine\(\)/);
    expect(stripComments(body!), "必须读缓存的内容库句柄").toMatch(/content_progress/);
  });

  it("MPW-2: 打开引擎时缓存内容库共享句柄", () => {
    const body = fnBody(STORAGE_RS, "engine") ?? "";
    expect(
      stripComments(body),
      "打开引擎后必须把 content_engine_shared() 存进 content_progress（否则进度永远是 idle）",
    ).toMatch(/content_progress[\s\S]{0,200}content_engine_shared\(\)/);
  });

  it("MPW-3: 命令已注册进 generate_handler!", () => {
    expect(LIB_RS).toMatch(/storage::storage_migrate_progress\s*,/);
  });
});
