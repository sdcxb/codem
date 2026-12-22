/**
 * `present` — 把本轮最终交付物显式交给用户（对标 DSH 的 present 工具）。
 *
 * ## 为什么需要显式工具，而不是从 `write` / `generatedFiles` 推断
 *
 * “改过哪些源码文件”与“这轮真正交付了什么”是两件事：
 * - `write` / `edit` 会产生大量中间修改，甚至只是修一个测试；
 * - 最终交付物可能由 bash、生成工具或脚本产出，根本不经过 `write`；
 * - 只有模型知道哪个文件是“给用户的结果”，也只有它能为卡片写出有意义的说明。
 *
 * 所以这里采用 DSH 的结构：模型显式调用 `present`，工具校验文件存在且是普通文件，
 * 把文件清单放进**成功工具结果的 metadata**。UI 只消费成功结果里的
 * `metadata.deliverables`（不猜正文、不扫描文件、不另建一张易失的表）。
 *
 * 约束：
 * - 最多 8 个文件/次（同路径去重；重复时保留第一次的顺序、更新说明）；
 * - 路径可以是绝对路径，也可以相对会话 cwd；
 * - 不接受目录、不存在的文件或无法确认类型的路径；
 * - 说明只保留短文本，避免把卡片变成正文摘要。
 *
 * 安全边界：`accessScope: "workspace"`，由 tool-pipeline 的 sandbox guard 检查
 * `args.files[].path`；它不会越过沙箱/允许目录规则去访问工作区外文件。
 */

import type { ToolContext, ToolDef, ToolExecuteResult } from "../tools";
import { exists, listDirectory } from "../../file-api";
import { fileBasename, presentPathKey } from "../../../utils/deliverable-paths";

export const MAX_PRESENT_FILES = 8;
const MAX_DESCRIPTION_CHARS = 240;

export interface PresentedFile {
  /** 绝对路径（或用户传入的绝对路径；相对路径已按会话 cwd 展开）。 */
  path: string;
  /** 文件名（basename），供卡片主标题使用。 */
  name: string;
  /** 相对会话 cwd 的路径；工作区外则回退为文件名。 */
  relativePath: string;
  /** 模型给的简短说明；可为空。 */
  description?: string;
}

export interface PresentOutputValue {
  files: PresentedFile[];
}

export const PRESENT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    files: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          name: { type: "string" },
          relativePath: { type: "string" },
          description: { type: "string" },
        },
        required: ["path", "name", "relativePath"],
      },
    },
  },
  required: ["files"],
};

function isAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\\\");
}

function relativeToCwd(absPath: string, cwd: string): string {
  if (!cwd) return fileBasename(absPath);
  const abs = absPath.replace(/\\/g, "/");
  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!base) return fileBasename(absPath);
  if (isAbsolutePath(cwd)) {
    const caseInsensitive = /^[A-Za-z]:/.test(base);
    const a = caseInsensitive ? abs.toLowerCase() : abs;
    const b = caseInsensitive ? base.toLowerCase() : base;
    if (a.startsWith(`${b}/`)) {
      const rel = abs.slice(base.length + 1);
      return cwd.includes("\\") ? rel.replace(/\//g, "\\") : rel;
    }
  }
  return fileBasename(absPath);
}

function resolvePresentPath(rawPath: string, cwd: string): string {
  const path = rawPath.trim();
  if (isAbsolutePath(path)) return path;
  if (!cwd) return path;
  const sep = cwd.includes("/") && !cwd.includes("\\") ? "/" : "\\";
  const rel = path.replace(/^[\\/]+/, "").replace(/[\\/]/g, sep);
  return `${cwd.replace(/[\\/]+$/, "")}${sep}${rel}`;
}

function cleanDescription(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.slice(0, MAX_DESCRIPTION_CHARS);
}

/**
 * 纯函数：把模型输入归一成待校验的文件清单。
 *
 * 接受 `{ path, description? }`（标准 schema）和裸字符串（模型常见偏差），
 * 但不做文件系统访问 —— 这样去重/上限/说明合并这些规则可以独立测试。
 */
export function parsePresentInput(
  args: Record<string, unknown>,
  cwd: string,
): { ok: true; files: PresentedFile[] } | { ok: false; error: string } {
  const raw = args.files;
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "present needs a non-empty `files` array." };
  }

  const files: PresentedFile[] = [];
  const byKey = new Map<string, PresentedFile>();
  for (const item of raw) {
    const itemObject = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    const rawPath =
      typeof item === "string"
        ? item
        : typeof itemObject?.path === "string"
          ? itemObject.path
          : "";
    if (!rawPath.trim()) {
      return { ok: false, error: "Every item in `files` needs a non-empty `path`." };
    }
    const absolute = resolvePresentPath(rawPath, cwd);
    const key = presentPathKey(absolute);
    const description = cleanDescription(itemObject?.description);
    const existing = byKey.get(key);
    if (existing) {
      // 同路径重复声明：保留首次出现的位置；只有本次真的带了说明才更新。
      if (description) existing.description = description;
      continue;
    }
    if (files.length >= MAX_PRESENT_FILES) {
      return { ok: false, error: `At most ${MAX_PRESENT_FILES} files may be presented in one call.` };
    }
    const file: PresentedFile = {
      path: absolute,
      name: fileBasename(absolute),
      relativePath: relativeToCwd(absolute, cwd),
      ...(description ? { description } : {}),
    };
    files.push(file);
    byKey.set(key, file);
  }
  return { ok: true, files };
}

function splitParent(path: string): { parent: string; base: string } | null {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (at < 0) return null;
  const base = path.slice(at + 1);
  if (!base) return null;
  let parent = path.slice(0, at);
  if (/^[A-Za-z]:$/.test(parent)) parent += path[at] === "/" ? "/" : "\\";
  if (!parent) parent = "/";
  return { parent, base };
}

async function fileValidationError(absPath: string): Promise<string | null> {
  try {
    if (!pathEndsWithFile(absPath)) return `Not a file path: ${absPath}`;
    if (!(await exists(absPath))) return `File not found: ${absPath}`;
    const split = splitParent(absPath);
    if (!split) return `Not a file path: ${absPath}`;
    const entries = await listDirectory(split.parent);
    const hit = entries.find(
      (entry) => entry.name.toLowerCase() === split.base.toLowerCase(),
    );
    if (!hit) return `File not found: ${absPath}`;
    if (hit.isDirectory) return `Path is a directory, not a regular file: ${absPath}`;
    return null;
  } catch (e) {
    return `Cannot verify file "${absPath}": ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** 仅做字符串形状判断；真正的目录/文件类型由 listDirectory 确认。 */
function pathEndsWithFile(path: string): boolean {
  return !/[\\/]$/.test(path) && !!fileBasename(path);
}

export function renderPresentOutput(value: PresentOutputValue): string {
  const files = value?.files ?? [];
  if (files.length === 0) return "No deliverable files were presented.";
  return (
    `Presented ${files.length} deliverable file(s) to the user:\n` +
    files
      .map((file) => `- ${file.path}${file.description ? ` — ${file.description}` : ""}`)
      .join("\n")
  );
}

function failure(message: string): ToolExecuteResult {
  return { title: "present", output: `Error: ${message}`, isError: true };
}

export function createPresentTool(): ToolDef {
  return {
    id: "present",
    description:
      "Present final user-facing deliverable files (reports, decks, exports, generated media, etc.) as file cards in this turn. " +
      "Call this once the deliverables exist. Do NOT use it for source files you merely read or edited, logs, or intermediate artifacts. " +
      "Paths must point to existing regular files, either absolute or relative to the session cwd. At most 8 files per call; " +
      "provide a short user-facing description for each. After success, do not repeat the file list as a wall of text.",
    guidance:
      "Use `present` once at the end of a task when there are actual deliverables for the user. Pass at most 8 files. " +
      "It creates the deliverable cards shown under the final answer; it does not read file contents or modify anything. " +
      "Do not call it to announce ordinary source edits or to present the same file twice.",
    parameters: {
      type: "object",
      properties: {
        files: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PRESENT_FILES,
          description:
            "Final deliverable files. Each file must already exist and be a regular file. Relative paths resolve against the session cwd.",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Absolute path, or path relative to the session cwd." },
              description: {
                type: "string",
                description: "Short user-facing description of what this deliverable is (optional, keep it brief).",
              },
            },
            required: ["path"],
          },
        },
      },
      required: ["files"],
    },
    contract: {
      readOnly: true,
      sideEffectScope: "none",
      accessScope: "workspace",
      persistResult: false,
      outputSchema: PRESENT_OUTPUT_SCHEMA,
      renderOutput: (value) => renderPresentOutput(value as PresentOutputValue),
    },
    async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolExecuteResult> {
      const parsed = parsePresentInput(args, ctx.cwd);
      if (!parsed.ok) return failure(parsed.error);
      const files: PresentedFile[] = [];
      for (const file of parsed.files) {
        const problem = await fileValidationError(file.path);
        if (problem) return failure(problem);
        files.push(file);
      }
      const value: PresentOutputValue = { files };
      return {
        title: `present: ${files.length} file${files.length === 1 ? "" : "s"}`,
        output: renderPresentOutput(value),
        isError: false,
        value,
        metadata: { deliverables: files },
      };
    },
  };
}
