/**
 * 笔记链接管理器 — WikiLinks 解析与双向链接同步
 *
 * 借鉴思路来源: Lumina Note (https://github.com/blueberrycongee/lumina-note)
 * 该项目使用 CodeMirror 插件解析 [[wiki links]] 并建立双向链接;
 * 我们自研实现: 正则解析 + SQLite note_links 表同步, 不依赖 CodeMirror 插件
 *
 * 核心功能:
 * 1. 从笔记内容中解析 [[笔记标题]] 和 [[笔记标题|显示文本]] 语法
 * 2. 保存笔记时自动同步双向链接关系到 SQLite
 * 3. 提供按标题查找笔记的能力
 */

import {
  listNotes,
  addNoteLink,
  getBacklinks,
  getNoteLinks,
} from './storage';
import type { Note, NoteLink } from './types';
import { reportPersistFailure, writeLostError } from "../storage/persist-failure";
import { domainDeleteWhere } from "../storage/domain-store";

/** `note_links` 表名（与 knowledge/storage.ts 里的常量保持一致） */
const LINK_TABLE = "note_links";

/** WikiLinks 正则: 匹配 [[标题]] 或 [[标题|显示文本]] */
const WIKILINK_REGEX = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

/** WikiLink 提取结果 */
export interface ParsedWikiLink {
  /** 原始匹配文本, 如 [[笔记A]] */
  raw: string;
  /** 链接目标标题 */
  target: string;
  /** 显示文本 (可选, 等于 target 如果未指定) */
  display: string;
  /** 在原文中的起始位置 */
  index: number;
}

/**
 * 从笔记内容中解析所有 WikiLinks
 *
 * 支持两种语法:
 * - [[笔记标题]]        → display = 笔记标题
 * - [[笔记标题|显示文本]] → display = 显示文本
 */
export function parseWikiLinks(content: string): ParsedWikiLink[] {
  const links: ParsedWikiLink[] = [];
  let match: RegExpExecArray | null;

  // 重置 regex 的 lastIndex (因为使用了 g flag)
  WIKILINK_REGEX.lastIndex = 0;

  while ((match = WIKILINK_REGEX.exec(content)) !== null) {
    links.push({
      raw: match[0],
      target: match[1].trim(),
      display: (match[2] || match[1]).trim(),
      index: match.index,
    });
  }

  return links;
}

/**
 * 将笔记内容中的 WikiLinks 替换为标准 Markdown 链接
 * 用于 Markdown 预览渲染 (react-markdown 不支持 [[ ]] 语法)
 *
 * [[笔记A]] → [笔记A](#note:笔记A)
 * [[笔记A|显示]] → [显示](#note:笔记A)
 */
export function wikilinksToMarkdown(content: string): string {
  WIKILINK_REGEX.lastIndex = 0;
  return content.replace(WIKILINK_REGEX, (fullMatch, target, display) => {
    const t = (target || '').trim();
    const d = (display || target || '').trim();
    return `[${d}](#note:${encodeURIComponent(t)})`;
  });
}

/**
 * 查找笔记本内标题匹配的笔记
 *
 * 模糊匹配策略:
 * 1. 精确匹配 (大小写敏感)
 * 2. 大小写不敏感匹配
 * 3. 包含匹配 (标题包含目标文本)
 */
export function findNoteByTitle(
  notebookId: string,
  title: string,
): Note | null {
  const notes = listNotes(notebookId);

  // 1. 精确匹配
  const exact = notes.find((n) => n.title === title);
  if (exact) return exact;

  // 2. 大小写不敏感
  const lowerTitle = title.toLowerCase();
  const caseInsensitive = notes.find(
    (n) => n.title.toLowerCase() === lowerTitle,
  );
  if (caseInsensitive) return caseInsensitive;

  // 3. 包含匹配
  const contains = notes.find(
    (n) => n.title.toLowerCase().includes(lowerTitle),
  );
  if (contains) return contains;

  return null;
}

/**
 * 同步笔记的双向链接关系
 *
 * 当笔记保存时调用:
 * 1. 删除该笔记的所有旧出链 (source_note_id = noteId)
 * 2. 解析新内容中的 WikiLinks
 * 3. 为每个匹配到的目标笔记创建新的 note_links 记录
 *
 * @returns 创建的链接数量
 */
export function syncNoteLinks(noteId: string, notebookId: string, content: string): number {
  // 删除旧的出链
  deleteNoteLinksBySource(noteId);

  // 解析新内容中的 WikiLinks
  const parsed = parseWikiLinks(content);
  if (parsed.length === 0) return 0;

  // 获取当前笔记本所有笔记 (用于批量匹配)
  const notes = listNotes(notebookId);
  const notesByLowerTitle = new Map<string, Note>();
  for (const note of notes) {
    if (note.id === noteId) continue; // 不链接到自己
    notesByLowerTitle.set(note.title.toLowerCase(), note);
  }

  let createdCount = 0;
  const linkedIds = new Set<string>(); // 去重

  for (const link of parsed) {
    const lowerTarget = link.target.toLowerCase();

    // 尝试精确匹配 (大小写不敏感)
    let targetNote = notesByLowerTitle.get(lowerTarget);

    // 尝试包含匹配
    if (!targetNote) {
      for (const [, note] of notesByLowerTitle) {
        if (note.title.toLowerCase().includes(lowerTarget)) {
          targetNote = note;
          break;
        }
      }
    }

    if (targetNote && !linkedIds.has(targetNote.id)) {
      // 第 84 波：只有真的插入了新行才计入 createdCount（INSERT OR IGNORE 可能被忽略）
      const inserted = addNoteLink(noteId, targetNote.id, link.display);
      linkedIds.add(targetNote.id);
      if (inserted) createdCount++;
    }
  }

  return createdCount;
}

/**
 * 获取笔记的所有出链 (当前笔记链接到的其他笔记)
 */
export function getOutgoingLinks(noteId: string): NoteLink[] {
  const links = getNoteLinks(noteId);
  // getNoteLinks 返回 source 或 target 的链接, 过滤出 source = noteId 的
  return links.filter((l) => l.sourceNoteId === noteId);
}

/**
 * 获取笔记的所有反向链接 (其他笔记链接到当前笔记)
 * 直接复用 storage 层的 getBacklinks
 */
export function getIncomingLinks(noteId: string): NoteLink[] {
  return getBacklinks(noteId);
}

/**
 * 删除指定笔记的所有出链
 *
 * 注意: SQLite 的 ON DELETE CASCADE 只在删除笔记行时触发,
 * 这里需要在更新笔记内容时手动清理旧链接
 */
function deleteNoteLinksBySource(noteId: string): void {
  /**
   * 第 83 波（审计修正）：这里原来用 `import('../storage/database').then(...)` ——
   * 删链接被排进**微任务**，必然排在 `syncNoteLinks` 里那次**同步**的新链接插入**之后**：
   * 保存一篇带 `[[WikiLink]]` 的笔记 → 先建 N 条链接、紧接着把 N 条全删掉
   * → 反向链接面板**永远是空的**（而函数仍返回"创建了 N 条"）。
   *
   * `knowledge/storage.ts` 本来就静态 import 了旧库的读写入口
   * （同一个模块图，没有循环依赖问题），所以这里改成**同步删除**：
   * 顺序确定，删旧在前、插新在后。
   *
   * P5 第 2 段：接入域端口后，**"同步"这条性质必须继续成立** ——
   * `domainDeleteWhere` 也是先把**本地镜像**里的行删掉（同步），写穿才在后台进行。
   * 因此"删旧在前、插新在后"的顺序不受影响；而紧接着的 `addNoteLink` 也会因为
   * 镜像里旧行已消失而正常判重（它按镜像判"是否已存在"）。
   */
  try {
    const removed = domainDeleteWhere(
      LINK_TABLE,
      (row) => row.source_note_id === noteId,
      "id",
      { scope: "noteManager.deleteNoteLinksBySource", note: "旧出链未清除，笔记链接可能出现重复" },
    );
    /*
     * ⚠️ 为什么这里**必须保留**旧库回退（第 42 轮实测推翻了我最初的"直接删"）：
     *
     * `domainDeleteWhere` 在**端口未注册**（回滚到 wasm）时返回 `null` —— 那时旧库
     * 就是唯一数据源，回退是**唯一正确的做法**。而我一度把它删成"只上报"，
     * 结果基线套件（`CODEM_TEST_PORT=0`，正是这个形态）立刻红了一条
     * （`note-links-order.test.ts` NL-2：旧链接没被删掉）。
     *
     * 教训（已记入 docs/L3-DELETION-PLAN.md）：**"端口未注册"与"端口在但镜像没就绪"
     * 是两件完全不同的事**，前者必须回退旧库，后者才该由端口接手（等就绪或如实上报）。
     * 删回退的前提，是先把这两种状态分开表达 —— 而不是把回退整段删掉。
     */
    if (removed !== null) return;
    /**
     * **两态门控**（第 12 轮补上：第 42 轮曾把回退整段删掉，结果基线立刻红了一条 ——
     * 那次的结论是"判据缺了两态区分"，而不是"回退不该存在"）。
     *
     * - A 态（端口未注册 / 回滚 wasm）：`domainDeleteWhere` 返回 `null`，旧库是唯一数据源
     *   → `writeShouldFallBackToLegacy` 返回 true → 照原样删旧库（`note-links-order.test.ts`
     *   的 NL-2 正是这条路径，必须继续绿）；
     * - B 态（端口在 rust、该表镜像未就绪）：**不回退**，如实上报 ——
     *   写进旧库而随后的读/删都走镜像 = 本进程内读写分裂（"刚写的链接读不到、也删不掉"）。
     */
    /**
     * **旧库回退已删除**（第 16 轮，L4）：回滚开关退役后，A 态（端口未注册）在生产里
     * 已不可能出现；唯一还会走到这里的是 `CODEM_TEST_PORT=0` 那个对照测试基座，
     * 它本身也要在 L4 收尾时下线。
     *
     * 语义保持不变：`domainDeleteWhere` 返回 `null` 时**如实上报**（绝不静默当成删成功）。
     */
    reportPersistFailure(
      "noteManager.deleteNoteLinksBySource",
      writeLostError(),
      "旧出链未清除，笔记链接可能出现重复",
    );
  } catch (e) {
    // 第 87 波：删旧出链失败会让旧链接残留（与刚重建的链接叠加成重复/错误图谱）
    reportPersistFailure("noteManager.deleteNoteLinksBySource", e, "旧出链未清除，笔记链接可能出现重复");
  }
}

/**
 * 获取笔记的链接统计信息
 */
export function getLinkStats(noteId: string): {
  outgoing: number;
  incoming: number;
} {
  return {
    outgoing: getOutgoingLinks(noteId).length,
    incoming: getIncomingLinks(noteId).length,
  };
}
