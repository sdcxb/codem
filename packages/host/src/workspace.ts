/**
 * 工作区只读访问（`workspace.list` / `workspace.read`）。
 *
 * 为什么从 `runtime.ts` 抽成纯函数：Host 到底在用哪个工作区，**唯一可观察证据**就是这两个
 * 接口；把根目录作为显式参数，判据才能直接对着临时项目断言（`--workspace <桌面项目>` ⇒
 * `workspace.list` 真的列出那个项目），而不必装配数据库、起整个 HostRuntime。
 *
 * 安全边界与工具层完全一致：所有路径先过 `resolveInsideRoot`（拒绝绝对路径、`..`、
 * 符号链接逃逸），手机端传入的任何路径都不能读到工作区之外。
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { TextDecoder } from "node:util";

import { HostError } from "./errors";
import { resolveInsideRoot } from "./tools";

export interface WorkspaceEntry {
  name: string;
  type: "file" | "dir";
  size?: number;
}

export interface WorkspaceListing {
  path: string;
  entries: WorkspaceEntry[];
}

export interface WorkspaceFileText {
  path: string;
  size: number;
  truncated: boolean;
  text: string;
  encoding: "utf8" | "binary";
}

/** 列出工作区目录（只读；目录逃逸由 `resolveInsideRoot` 拒绝） */
export async function listWorkspaceDir(root: string, path = "."): Promise<WorkspaceListing> {
  const abs = await resolveInsideRoot(root, path || ".");
  const info = await stat(abs);
  if (!info.isDirectory()) throw new HostError("INVALID_PARAMS", `不是目录：${path}`);
  const dirents = await readdir(abs, { withFileTypes: true });
  const entries: WorkspaceEntry[] = [];
  for (const d of dirents.slice(0, 500)) {
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) {
      entries.push({ name: d.name, type: "dir" });
    } else if (d.isFile()) {
      const s = await stat(join(abs, d.name)).catch(() => null);
      entries.push({ name: d.name, type: "file", ...(s ? { size: s.size } : {}) });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  return { path: path === "." ? "" : path.replace(/^\.\//, ""), entries };
}

/** 读工作区文件（只读预览；二进制只报 encoding=binary，不把字节塞进 JSON） */
export async function readWorkspaceFile(
  root: string,
  path: string,
  offset = 0,
  limit = 200_000,
): Promise<WorkspaceFileText> {
  const abs = await resolveInsideRoot(root, path);
  const info = await stat(abs);
  if (!info.isFile()) throw new HostError("INVALID_PARAMS", `不是普通文件：${path}`);
  const buf = await readFile(abs);
  const binary: WorkspaceFileText = { path, size: info.size, truncated: false, text: "", encoding: "binary" };
  if (buf.includes(0)) return binary;
  let text: string;
  try {
    // 与桌面网关一致：剥开头的 BOM，非法 UTF-8 不展示替换字符。
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return binary;
  }
  // Rust chars() 按码点计数；只扫描到窗口末尾，避免把整个文件展开成字符数组。
  const start = Math.max(0, offset);
  const end = start + Math.max(1, limit);
  let index = 0, from = 0, to = 0;
  for (const ch of text) {
    if (index >= end) break;
    to += ch.length;
    if (index++ < start) from = to;
  }
  return { path, size: info.size, truncated: to < text.length, text: text.slice(from, to), encoding: "utf8" };
}
