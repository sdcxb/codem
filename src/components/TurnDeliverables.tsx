/**
 * 逐轮交付卡片（对标 DSH 的 deliverable cards）。
 *
 * 与“本轮改动”不同：这里只显示模型通过 `present` 工具显式声明、
 * 且工具调用已经成功的最终交付物。文件说明来自工具参数，不猜测正文。
 *
 * 交互与 DSH 对齐：
 * - 点击卡片在右侧栏打开文件预览（复用侧边栏的文件打开事件）；
 * - 单独的文件夹按钮在系统文件管理器中定位文件；
 * - 超过 4 个默认折叠，按需展开。
 */

import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileCode,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Sheet,
  Video,
} from "lucide-react";
import { useLang } from "../core/i18n/lang";
import type { PresentedDeliverable } from "../utils/deliverables";
import { openFileLink } from "../utils/file-link";

const MAX_VISIBLE = 4;
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "ico"]);
const SHEET_EXTS = new Set(["xlsx", "xls", "csv"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "avi", "mov", "mkv", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "flac", "ogg", "aac", "m4a"]);
const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "css", "scss", "less",
  "py", "rs", "go", "java", "c", "cpp", "h", "hpp", "cs", "rb", "php",
  "swift", "kt", "sql", "sh", "bash", "ps1", "bat", "html", "htm", "xml",
  "yaml", "yml", "toml", "vue", "svelte", "lua",
]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function FileTypeIcon({ name }: { name: string }) {
  const ext = extensionOf(name);
  if (IMAGE_EXTS.has(ext)) return <ImageIcon className="icon-md" />;
  if (SHEET_EXTS.has(ext)) return <Sheet className="icon-md" />;
  if (VIDEO_EXTS.has(ext)) return <Video className="icon-md" />;
  if (AUDIO_EXTS.has(ext)) return <Music className="icon-md" />;
  if (CODE_EXTS.has(ext)) return <FileCode className="icon-md" />;
  return <FileText className="icon-md" />;
}

function descriptionOf(file: PresentedDeliverable, zh: boolean): string {
  if (file.description?.trim()) return file.description.trim();
  if (file.relativePath && file.relativePath !== file.name) return file.relativePath;
  const ext = extensionOf(file.name);
  if (ext) return ext.toUpperCase();
  return zh ? "文件" : "File";
}

export interface TurnDeliverablesProps {
  deliverables: readonly PresentedDeliverable[];
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
}

export function TurnDeliverables({
  deliverables,
  onOpenFile,
  onRevealFile,
}: TurnDeliverablesProps) {
  const lang = useLang();
  const zh = lang === "zh";
  const [expanded, setExpanded] = useState(false);
  if (!deliverables || deliverables.length === 0) return null;

  const visible = expanded ? deliverables : deliverables.slice(0, MAX_VISIBLE);
  const multiple = deliverables.length > 1;

  const open = (path: string) => {
    if (onOpenFile) onOpenFile(path);
    else window.dispatchEvent(new CustomEvent("codem:open-file", { detail: path }));
  };
  const reveal = (path: string) => {
    if (onRevealFile) onRevealFile(path);
    else void openFileLink(path);
  };

  return (
    <section className="turn-deliverables" data-testid="turn-deliverables" aria-label={zh ? "交付物" : "Deliverables"}>
      <div className="turn-deliverables-head">
        <span className="turn-deliverables-title">{zh ? "交付物" : "Deliverables"}</span>
        <span className="turn-deliverables-count">{deliverables.length}</span>
      </div>
      <div className={`turn-deliverables-grid${multiple ? " is-multi" : ""}`}>
        {visible.map((file) => {
          const description = descriptionOf(file, zh);
          return (
            <div className="deliverable-card" key={file.path} data-testid="deliverable-card">
              <button
                type="button"
                className="deliverable-main"
                onClick={() => open(file.path)}
                title={file.path}
                aria-label={`${zh ? "打开" : "Open"} ${file.name}`}
              >
                <span className="deliverable-icon" aria-hidden="true">
                  <FileTypeIcon name={file.name} />
                </span>
                <span className="deliverable-text">
                  <span className="deliverable-name">{file.name}</span>
                  <span className="deliverable-desc">{description}</span>
                </span>
              </button>
              <button
                type="button"
                className="deliverable-reveal"
                onClick={() => reveal(file.path)}
                title={zh ? "在文件夹中显示" : "Reveal in folder"}
                aria-label={`${zh ? "在文件夹中显示" : "Reveal in folder"}: ${file.name}`}
              >
                <FolderOpen className="icon-sm" />
              </button>
            </div>
          );
        })}
      </div>
      {deliverables.length > MAX_VISIBLE && (
        <button
          type="button"
          className="deliverables-toggle"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          {expanded
            ? zh
              ? "收起"
              : "Show less"
            : zh
              ? `显示全部（${deliverables.length}）`
              : `Show all (${deliverables.length})`}
          {expanded ? <ChevronUp className="icon-xs" /> : <ChevronDown className="icon-xs" />}
        </button>
      )}
    </section>
  );
}
