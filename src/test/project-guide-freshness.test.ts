/** 当前入口的版本声明必须被门禁实际检查，正文出现新版本不能掩盖陈旧基线。 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkProjectGuide, REQUIRED_DOCS } from "../../tools/docs/project-guide-lib.mjs";

const roots: string[] = [];
const version = "1.18.36";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codem-guide-freshness-"));
  roots.push(root);
  const write = (name: string, text: string) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, "utf8");
  };
  write("package.json", JSON.stringify({ version }));
  write("src-tauri/tauri.conf.json", JSON.stringify({ version }));
  write("src-tauri/Cargo.toml", `[package]\nversion = "${version}"\n`);
  write("src-tauri/codem-db/sql/schema.sql", "CREATE TABLE sessions (id TEXT);\n");
  write("src-tauri/src/lib.rs", "");
  fs.mkdirSync(path.join(root, "src/test"), { recursive: true });
  fs.mkdirSync(path.join(root, "src/core"), { recursive: true });
  for (const name of REQUIRED_DOCS) {
    write(`docs/project-guide/${name}`, `# ${name}\n\n> 基线：${version} ｜ 源码核对\n`);
  }
  write("docs/project-guide/README.md", `# 文档集\n\n> 基线：${version}\n\n${REQUIRED_DOCS.join("\n")}\n`);
  write("docs/project-guide/09-CURRENT-STATE.md", `# 当前状态\n\n> 基线：${version}\n\n## 1. 版本与发布\n\n## 5. 未完成 / 未验证\n`);
  write("docs/project-guide/BASELINE.json", JSON.stringify({ version }));
  write("AGENTS.md", `# 操作规程\n\n> 基线：${version}\n`);
  write("docs/NEW-SESSION-START.md", `# 开工入口\n\n> 基线：${version}\n`);
  write("docs/project-guide/20-HEAVY-TASK-HANDOFF.md", `# 重型任务\n\n> 基线：${version}\n`);
  return { root, write };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("当前接手文档的新鲜度门禁", () => {
  it("允许完整、同版本的当前文档集", () => {
    expect(checkProjectGuide(fixture().root).problems).toEqual([]);
  });

  it("拒绝头部旧基线，即使正文已经提到当前版本", () => {
    const { root, write } = fixture();
    write("docs/project-guide/README.md", `# 文档集\n\n> 基线：1.18.27\n\n历史讨论提到 ${version}\n${REQUIRED_DOCS.join("\n")}\n`);
    expect(checkProjectGuide(root).problems).toContainEqual(expect.stringMatching(/README\.md.*基线.*1\.18\.27/));
  });

  it.each(["AGENTS.md", "docs/NEW-SESSION-START.md", "docs/project-guide/20-HEAVY-TASK-HANDOFF.md", "docs/project-guide/08-ENGINEERING-GATES.md", "docs/project-guide/11-HANDOFF-PROMPT.md", "docs/project-guide/12-DOC-MAINTENANCE.md"])("核对当前入口 %s 的头部声明", (name) => {
    const { root, write } = fixture();
    write(name, `# 入口\n\n> 基线：1.16.331\n\n下方历史提及 ${version}\n`);
    expect(checkProjectGuide(root).problems).toContainEqual(expect.stringContaining(name));
  });

  it("缺失头部基线也要失败，不能从历史正文取一个版本", () => {
    const { root, write } = fixture();
    write("docs/project-guide/03-RUNTIME-FLOWS.md", `# 运行链路\n\n历史正文 ${version}\n`);
    expect(checkProjectGuide(root).problems).toContainEqual(expect.stringMatching(/03-RUNTIME-FLOWS\.md.*基线/));
  });

  it("缺失当前接手入口必须给出可读错误", () => {
    const { root } = fixture();
    fs.unlinkSync(path.join(root, "docs/NEW-SESSION-START.md"));
    expect(checkProjectGuide(root).problems).toContainEqual(expect.stringMatching(/缺少.*NEW-SESSION-START/));
  });

  it("文档同步和检查都通过正式脚本覆盖逐文件目录", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
    expect(scripts["docs:sync"]).toContain("node tools/docs/file-inventory.mjs --write");
    expect(scripts["audit:docs"]).toContain("node tools/docs/file-inventory.mjs --check");
  });
});
