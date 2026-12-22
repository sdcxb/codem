/**
 * 交付物路径的共享口径（`present` 工具与卡片去重共用）。
 *
 * 只做字符串归一化，不访问文件系统 —— 因此渲染侧也可以 import。
 */

/** 路径最后一段；不依赖 node:path（渲染进程不能保证 polyfill 存在）。 */
export function fileBasename(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at < 0 ? path : path.slice(at + 1);
}

/**
 * 去重键：Windows 盘符路径大小写不敏感，斜杠方向不应让同一文件被算两次。
 * 非盘符路径保持原大小写（POSIX 语义）。
 */
export function presentPathKey(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  return /^[A-Za-z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}
