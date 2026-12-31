/** 从当前交接文档生成提示词，版本由 package.json 提供。只读运行。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const guide = fs.readFileSync(path.join(root, "docs/project-guide/11-HANDOFF-PROMPT.md"), "utf8");
const prompt = /^```text\r?\n([\s\S]*?)^```/m.exec(guide)?.[1];
if (!prompt) throw new Error("11-HANDOFF-PROMPT.md 缺少可复制的 text 提示词块");

process.stdout.write(`当前源码版本 ${version}\n\n${prompt.trim()}\n`);
