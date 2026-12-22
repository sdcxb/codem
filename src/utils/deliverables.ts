/**
 * 从工具调用元数据里还原本轮交付物。
 *
 * 数据来源只有一处：`present` 工具**成功**结果的 `metadata.deliverables`。
 * 不从 write/edit 推断、不扫描正文、不读文件系统 —— 这与 DSH 的
 * “显式 present 才产生交付卡片”一致。
 */

import { fileBasename, presentPathKey } from "./deliverable-paths";

export interface PresentedDeliverable {
  path: string;
  name: string;
  relativePath: string;
  description?: string;
}

export interface DeliverableToolCallLike {
  tool?: string;
  name?: string;
  status?: string;
  metadata?: Record<string, unknown> | string | null;
}

function metadataObject(tc: DeliverableToolCallLike): Record<string, unknown> | null {
  const raw = tc.metadata;
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" ? raw : null;
}

/**
 * 一轮（在桌面气泡里是合并后的连续 assistant 组）可能有多次 present：
 * 1. 同一路径保留首次出现的位置；
 * 2. 后续声明若带非空 description，则更新为最新说明；
 * 3. 只认 status === "done" 且 metadata.deliverables 为数组的调用。
 */
export function deliverablesFromToolCalls(
  toolCalls: readonly DeliverableToolCallLike[] | null | undefined,
): PresentedDeliverable[] {
  if (!toolCalls || toolCalls.length === 0) return [];
  const out: PresentedDeliverable[] = [];
  const byKey = new Map<string, PresentedDeliverable>();

  for (const tc of toolCalls) {
    const toolName = tc.tool ?? tc.name ?? "";
    if (toolName !== "present" || tc.status !== "done") continue;
    const metadata = metadataObject(tc);
    const rawFiles = metadata?.deliverables;
    if (!Array.isArray(rawFiles)) continue;

    for (const raw of rawFiles) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const path = typeof item.path === "string" ? item.path.trim() : "";
      if (!path) continue;
      const description =
        typeof item.description === "string" && item.description.trim()
          ? item.description.trim()
          : undefined;
      const key = presentPathKey(path);
      const existing = byKey.get(key);
      if (existing) {
        if (description) existing.description = description;
        continue;
      }
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : fileBasename(path);
      const relativePath =
        typeof item.relativePath === "string" && item.relativePath.trim()
          ? item.relativePath.trim()
          : name;
      const deliverable: PresentedDeliverable = {
        path,
        name,
        relativePath,
        ...(description ? { description } : {}),
      };
      out.push(deliverable);
      byKey.set(key, deliverable);
    }
  }
  return out;
}
