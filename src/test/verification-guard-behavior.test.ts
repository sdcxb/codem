/**
 * 「改了文件却一次都没验证，不许安静地当作完成」守卫 —— **行为判据**（第 93 波补）。
 *
 * ## 为什么需要补（交接单 §3.2）
 *
 * 提交 `e8a89a0` 加了这个守卫（`agentic-loop.ts` 的 `turnModifiedFiles` /
 * `turnRanVerification` / `verificationNudgeIssued`），但**它当时没有自己的判据**，
 * 也没做变异自证 —— 按本仓库的规矩它只算「实现就绪」，不算「验证通过」。
 * 本文件把那条缺口补上：**用假 provider 驱动真循环**，判据落在
 * 「模型实际收到的提示文本」「迭代次数」这些可观测产物上（不看源码文本）。
 *
 * ## 判据
 *
 * | # | 造法 | 判据 |
 * | --- | --- | --- |
 * | VERIF-1 | 迭代 1 `write` 成功 → 迭代 2 只有文本、不调工具 | 出现「没有验证」提示，**并且**循环被推着多跑一个迭代（`requests.length === 3`）；仍然不验证 → 明说「未经证实」 |
 * | VERIF-2 反向对照 | 迭代 1 `write` → 迭代 2 跑一条 `npx vitest …`（`looksLikeVerificationCommand` 认的命令）→ 迭代 3 收尾 | **不许**出现任何「没有验证 / 未经证实」的提示；`requests.length === 3`（不被推着多跑） |
 *
 * ## 变异自证
 *
 * 删掉 `agentic-loop.ts` 里那行
 * `if (isBashLike && looksLikeVerificationCommand(cmd)) this.turnRanVerification = true;`
 * ⇒ **VERIF-2 必须变红**（它会开始提示"没有验证"，并且多跑一个迭代）。
 *
 * ## 顺手确认（交接单 §3.2 的最后一条）
 *
 * 这个守卫**对「停滞误杀」那个 bug 不生效**：`plan_stale` 是在迭代末尾
 * **直接 `return`** 杀掉循环的（见 `agentic-loop.ts` 的停滞停止分支），
 * 根本走不到 `completed` 分支里的这段守卫。所以它**不是** §3.1 的替代品 ——
 * 停滞那块的行为判据在 `stall-guard-loop-behavior.test.ts`（STALL-LOOP-*）。
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { looksLikeVerificationCommand } from "../core/llm/agentic-loop";
import {
  classifyTurnScope,
  classifyVerificationCommand,
  looksLikeDocumentCheckCommand,
  looksLikeDocumentTask,
  verificationKindForScope,
} from "../core/llm/change-scope";

const CWD = "C:\\verify-guard";
const SESSION = "test-verify-guard-session";
const FILE = `${CWD}\\src\\edit-matchers.ts`;

class ScriptedProvider {
  id = "verify-guard-provider";
  name = "Verify Guard Mock";
  config: any = { apiKey: "sk-test" };
  requests: any[] = [];
  private queue: any[][] = [];

  setScript(scripts: any[][]) {
    this.queue = scripts;
  }
  isConfigured() {
    return true;
  }
  async *stream(request: any): AsyncGenerator<any> {
    this.requests.push(request);
    const script = this.queue.shift();
    if (!script) throw new Error("脚本耗尽（不该发生的额外调用）");
    for (const item of script) {
      if (item instanceof Error) throw item;
      yield item;
    }
  }
  async complete() {
    return { content: "{}", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  async listModels() {
    return [];
  }
  async fetchModelsFromServer() {
    return [];
  }
}

function toolIteration(id: string, name: string, input: Record<string, unknown>): any[] {
  return [
    { type: "tool_use_start", id, name },
    { type: "tool_use_delta", id, input: JSON.stringify(input) },
    { type: "tool_use_end", id, input },
    { type: "end", finishReason: "tool_use" },
  ];
}

function textIteration(text: string): any[] {
  return [{ type: "text_delta", text }, { type: "end", finishReason: "stop" }];
}

/**
 * 夹具工具：`write` 与 `bash` 都换成不碰磁盘的实现。
 *
 * 契约刻意用 `sideEffectScope: "session"`（不是 "workspace"）：那会触发执行前快照
 * （`needsPreCallSnapshot`）——判据要的是"改了文件"这个**已登记的事实**，
 * 不是快照机制本身，别让判据被无关的磁盘/ git 状态带偏。
 */
function buildRegistry() {
  const registry = createDefaultToolRegistry();
  const executed: string[] = [];
  registry.register({
    id: "write",
    description: "假 write（判据夹具：不写磁盘，只回成功）",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path"],
    },
    contract: {
      readOnly: false,
      concurrencySafe: false,
      sideEffectScope: "session",
      accessScope: "workspace",
      persistResult: false,
    },
    async execute(args: any) {
      executed.push(`write:${args?.path}`);
      return { title: "write", output: `Successfully wrote 1 file to ${args?.path}` };
    },
  } as any);
  registry.register({
    id: "bash",
    description: "假 bash（判据夹具：不跑真命令）",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
    contract: {
      readOnly: false,
      concurrencySafe: false,
      sideEffectScope: "session",
      accessScope: "workspace",
      persistResult: false,
    },
    async execute(args: any) {
      executed.push(`bash:${args?.command}`);
      return { title: "bash", output: "Test Files 1 passed | Tests 12 passed (12)" };
    },
  } as any);
  return { registry, executed };
}

async function drain(loop: AgenticLoop, userMessage = "修掉 edit 的二义性"): Promise<any[]> {
  const events: any[] = [];
  for await (const e of loop.run(SESSION, userMessage, CWD, "system prompt")) {
    events.push(e);
  }
  return events;
}

function textOf(events: any[]): string {
  return events
    .filter((e) => e.type === "text_delta")
    .map((e) => String(e.text ?? ""))
    .join("");
}

function endResult(events: any[]): any {
  const ends = events.filter((e) => e.type === "end");
  expect(ends.length, "每一轮都必须以恰好一个 end 事件收场").toBe(1);
  return ends[0].result;
}

describe("「改了但没验证」守卫的行为判据（第 93 波补 §3.2）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("VERIF-1: 改了文件、一次都没验证就想收尾 → 必须先提示「没有验证」，仍不改就明说「未经证实」", async () => {
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: FILE, content: "export const x = 1;\n" }),
      textIteration("改完了。"),
      textIteration("真的改完了。"),
    ]);
    const { registry, executed } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(loop);
    const text = textOf(events);

    expect(executed, "前置：write 必须真的执行过（否则'改过文件'这个自变量不成立）").toEqual([
      `write:${FILE}`,
    ]);
    expect(
      provider.requests.length,
      "守卫必须把循环**推着多跑一个迭代**去验证（不是只打印一句就收尾）",
    ).toBe(3);
    expect(text, "第一次必须提示「没有验证」并说明要跑测试/构建").toContain("没有验证");
    expect(text, "第二次仍然不验证 → 必须明说这一轮「未经证实」").toContain("未经证实");
    expect(
      endResult(events).reason,
      "这个守卫故意**不改** reason（下游很多地方按 completed 匹配）—— 它是提示，不是终态",
    ).toBe("completed");
  });

  it("VERIF-2 反向对照: 跑过验证（npx vitest）就不该有任何「没有验证」提示", async () => {
    const cmd = "npx vitest run src/test/stall-guard.test.ts";
    // 前置：夹具命令必须真的被判据认成「验证命令」，否则这条反向对照测的是别的东西
    expect(looksLikeVerificationCommand(cmd), "夹具命令必须被 looksLikeVerificationCommand 认出").toBe(
      true,
    );

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: FILE, content: "export const x = 2;\n" }),
      toolIteration("b1", "bash", { command: cmd }),
      textIteration("改完并跑过测试了。"),
      // 变异路径（把 turnRanVerification 的赋值删掉）会多跑一个迭代，给它留个脚本，
      // 免得测试因为"脚本耗尽"这种无关原因变红 —— 变异必须在**判据那一行**变红。
      textIteration("（变异路径的收尾）"),
    ]);
    const { registry, executed } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(loop);
    const text = textOf(events);

    expect(executed, "前置：write 与验证命令都必须真的执行过").toEqual([
      `write:${FILE}`,
      `bash:${cmd}`,
    ]);
    expect(
      provider.requests.length,
      "跑过验证就正常收尾，不该被守卫推着多跑",
    ).toBe(3);
    expect(text, "跑过验证却还在提示「没有验证」= 误报，会白烧一个迭代").not.toContain("没有验证");
    expect(text, "跑过验证却还说「未经证实」= 误报").not.toContain("未经证实");
    expect(endResult(events).reason).toBe("completed");
  });

  it("VERIF-3 文档任务：写 .docx 后收尾，不催测试/构建", async () => {
    const DOC = `${CWD}\\任务三_实施方案.docx`;
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: DOC, content: "doc bytes" }),
      textIteration("文档已写入。"),
    ]);
    const { registry, executed } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(loop, "写一份任务三实施方案文档（docx），按章节整理");
    const text = textOf(events);

    expect(executed).toEqual([`write:${DOC}`]);
    expect(provider.requests.length, "文档任务不该被推着多跑一轮").toBe(2);
    expect(text, "文档任务不该出现“没有验证”").not.toContain("没有验证");
    expect(text, "文档任务不该出现“未经证实”").not.toContain("未经证实");
    expect(endResult(events).reason).toBe("completed");
  });

  it("VERIF-4 文档任务：不透明 python 生成文档，也不催测试/构建", async () => {
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("b1", "bash", { command: "python -X utf8 .codem-cache/build_doc.py" }),
      textIteration("材料已生成。"),
    ]);
    const { registry, executed } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(loop, "把任务三材料整理成 docx 文档，按目录拆章节");
    const text = textOf(events);

    expect(executed).toEqual(["bash:python -X utf8 .codem-cache/build_doc.py"]);
    expect(provider.requests.length, "文档任务不该被“没有验证”推多一轮").toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("VERIF-5 文档任务里出现「接口/Word/验证」也不能被当成代码任务", async () => {
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("b1", "bash", { command: "python -X utf8 .codem-cache/build_section4.py" }),
      textIteration("第（4）项已按同体例单独出 Word。"),
    ]);
    const { registry } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(
      loop,
      "继续第（4）项接口与闭环，把检索结果按同体例单独出 Word，并在两个验证场景下核对",
    );
    const text = textOf(events);

    expect(provider.requests.length, "文档交付物不该被推着跑测试/构建").toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("VERIF-6 用户只说“继续”，但最终文本列出 .docx/.md：仍按文档任务处理", async () => {
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("b1", "bash", { command: "python -X utf8 .codem-cache/build_doc.py" }),
      textIteration("已生成 任务三_实施方案.docx 和 分册_故障知识推送.md。"),
    ]);
    const { registry } = buildRegistry();

    const loop = new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
    const events = await drain(loop, "继续");
    const text = textOf(events);

    expect(provider.requests.length, "最终文本已点明文档交付物，不该再催测试/构建").toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });
});

/**
 * WS1（2026-12-11）：文档交付物判定的回归判据。
 *
 * 覆盖计划 §3.3 的验收形态：直接 docx / 先写 build_doc.py 再 docx / 含代码块与
 * API 的 md / 「继续第 4 章」继承 / 文档 + 产品 .ts / `npm run build:doc` /
 * `npm test` / 文档缺失。
 *
 * 判据口径与 VERIF-1..6 一致：**用假 provider 驱动真循环**，看模型实际收到的
 * text_delta 与迭代次数，不看源码文本。
 */
describe("WS1：文档/代码交付物分类（DOC-1..DOC-9）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeLoop(provider: ScriptedProvider, registry: any) {
    return new AgenticLoop(provider as any, registry, {
      maxIterations: 10,
      model: "verify-guard-model",
      securityMode: "full",
    });
  }

  it("DOC-1: 直接写 .docx 后收尾 → 不提示测试/构建，也不出现「未经证实」", async () => {
    const DOC = `${CWD}\\任务三_实施方案.docx`;
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: DOC, content: "doc bytes" }),
      textIteration("文档已写入。"),
    ]);
    const { registry, executed } = buildRegistry();

    const events = await drain(
      makeLoop(provider, registry),
      "写一份任务三实施方案文档（docx），按章节整理",
    );
    const text = textOf(events);

    expect(executed).toEqual([`write:${DOC}`]);
    expect(provider.requests.length, "直接产出文档就够，不该被推着多跑一轮").toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
    expect(text).not.toContain("测试");
    expect(text).not.toContain("构建");
    expect(endResult(events).reason).toBe("completed");
  });

  it("DOC-2: 先写 build_doc.py 再产出 docx → 脚本是 helper，不算产品代码", async () => {
    const BUILD_PY = `${CWD}\\build_doc.py`;
    const DOC = `${CWD}\\任务三_实施方案.docx`;
    const userMessage = "把任务三材料整理成文档：先写 build_doc.py，再生成 docx";

    // 纯函数先钉分类模型（脚本归 helper，最终交付物是文档）
    const scope = classifyTurnScope({
      writtenPaths: [BUILD_PY, DOC],
      userMessage,
    });
    expect(scope.productCode, "生成文档的脚本不该算产品代码").toEqual([]);
    expect(scope.helperCode).toEqual([BUILD_PY.replace(/\\/g, "/")]);
    expect(scope.documents).toEqual([DOC.replace(/\\/g, "/")]);
    expect(scope.deliverable).toBe("document");
    expect(verificationKindForScope(scope)).toBe("document");

    /**
     * 反向对照：脚本名字叫 build_doc.py，但用户任务是**修它的 bug** ——
     * 不能靠名字拿免检牌（这时它仍然是产品代码）。
     */
    const codeFixScope = classifyTurnScope({
      writtenPaths: [BUILD_PY],
      userMessage: "修复 build_doc.py 的 bug",
      assistantText: "另外 README.md 也顺手更新了。",
    });
    expect(codeFixScope.productCode).toEqual([BUILD_PY.replace(/\\/g, "/")]);
    expect(codeFixScope.helperCode).toEqual([]);
    expect(codeFixScope.deliverable, "明确代码任务不因脚本名/回执里的 .md 变成文档").toBe("code");

    /**
     * 自定义名字的生成脚本：只要它**真的被执行过**、且不在产品源码树下，
     * 文档交付时也应归 helper（不是只有 build_doc.py 这个名字才免检）。
     */
    const CUSTOM_PY = `${CWD}\\scripts\\gen.py`;
    const customScope = classifyTurnScope({
      writtenPaths: [CUSTOM_PY, DOC],
      userMessage,
      opaqueText: `python scripts/gen.py --out 任务三_实施方案.docx`,
    });
    expect(customScope.productCode).toEqual([]);
    expect(customScope.helperCode).toEqual([CUSTOM_PY.replace(/\\/g, "/")]);
    expect(customScope.deliverable).toBe("document");

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: BUILD_PY, content: "print('doc')" }),
      toolIteration("w2", "write", { path: DOC, content: "doc bytes" }),
      textIteration("已生成 任务三_实施方案.docx。"),
    ]);
    const { registry, executed } = buildRegistry();

    const events = await drain(makeLoop(provider, registry), userMessage);
    const text = textOf(events);

    expect(executed).toEqual([`write:${BUILD_PY}`, `write:${DOC}`]);
    expect(provider.requests.length, "helper 脚本 + 文档产出，不该被催代码验证").toBe(3);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("DOC-3: .md 里含代码示例/API/测试说明 → 文档意图不被代码词一票否决", async () => {
    const MD = `${CWD}\\api.md`;
    const userMessage = "写一份 API 接口文档，里面要有代码示例和测试说明，保存成 api.md";

    expect(
      looksLikeDocumentTask(userMessage),
      "文档里出现 接口/API/代码/测试 不能把文档意图否决掉",
    ).toBe(true);

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: MD, content: "# API\n\n```ts\nfoo()\n```\n" }),
      textIteration("接口文档已生成。"),
    ]);
    const { registry } = buildRegistry();

    const events = await drain(makeLoop(provider, registry), userMessage);
    const text = textOf(events);

    expect(provider.requests.length).toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("DOC-4: 「继续第4章」继承上一轮的文档交付物（会话粘性）", async () => {
    const DOC1 = `${CWD}\\任务三_实施方案.docx`;
    const DOC2 = `${CWD}\\任务三_实施方案_第四章.docx`;

    expect(looksLikeDocumentTask("继续第4章", "document"), "上一轮是文档 ⇒ 续写继承").toBe(true);
    expect(looksLikeDocumentTask("改一下这段", "document"), "「改一下这段」同样继承").toBe(true);
    expect(
      looksLikeDocumentTask("改一下这段代码", "document"),
      "「这段代码」是代码指代，不能借文档粘性洗成文档任务",
    ).toBe(false);
    expect(
      looksLikeDocumentTask("继续第4章", "code"),
      "上一轮是代码任务时，不能凭一句「继续第4章」洗成文档任务",
    ).toBe(false);

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: DOC1, content: "chapter 1-3" }),
      textIteration("前三章已写好。"),
      toolIteration("w2", "write", { path: DOC2, content: "chapter 4" }),
      textIteration("第 4 章已续写。"),
    ]);
    const { registry, executed } = buildRegistry();
    const loop = makeLoop(provider, registry);

    const first = await drain(loop, "写一份任务三实施方案文档（docx），按章节整理");
    const second = await drain(loop, "继续第4章");

    expect(executed).toEqual([`write:${DOC1}`, `write:${DOC2}`]);
    expect(provider.requests.length, "两轮各一次工具 + 一次收尾").toBe(4);
    for (const text of [textOf(first), textOf(second)]) {
      expect(text).not.toContain("没有验证");
      expect(text).not.toContain("未经证实");
    }
  });

  it("DOC-5: 文档 + 产品 .ts 是 mixed → 仍要求代码验证（文档不能当挡箭牌）", async () => {
    const DOC = `${CWD}\\任务三_实施方案.docx`;
    const TS = `${CWD}\\src\\core\\llm\\foo.ts`;

    const scope = classifyTurnScope({
      writtenPaths: [DOC, TS],
      userMessage: "写一份任务三实施方案文档（docx），并把接口实现补上",
    });
    expect(scope.productCode).toEqual([TS.replace(/\\/g, "/")]);
    expect(scope.documents).toEqual([DOC.replace(/\\/g, "/")]);
    expect(scope.deliverable).toBe("mixed");
    expect(verificationKindForScope(scope)).toBe("mixed");

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: DOC, content: "doc bytes" }),
      toolIteration("w2", "write", { path: TS, content: "export const x = 1;\n" }),
      textIteration("文档和代码都改完了。"),
      textIteration("真的都改完了。"),
    ]);
    const { registry, executed } = buildRegistry();

    const events = await drain(
      makeLoop(provider, registry),
      "写一份任务三实施方案文档（docx），并把接口实现补上",
    );
    const text = textOf(events);

    expect(executed).toEqual([`write:${DOC}`, `write:${TS}`]);
    expect(provider.requests.length, "mixed 必须被推着多跑一轮去验证代码部分").toBe(4);
    expect(text).toContain("没有验证");
    expect(text).toContain("未经证实");
  });

  it("DOC-6: npm run build:doc 是文档检查，不是代码验证", async () => {
    const cmd = "npm run build:doc";
    expect(classifyVerificationCommand(cmd), "build:doc 必须归类为文档检查").toBe("document");
    expect(looksLikeDocumentCheckCommand(cmd)).toBe(true);
    expect(
      looksLikeVerificationCommand(cmd),
      "旧名字只代表代码验证 ⇒ build:doc 不能算",
    ).toBe(false);
    expect(classifyVerificationCommand("npm test")).toBe("code");

    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("b1", "bash", { command: cmd }),
      textIteration("文档构建完成。"),
    ]);
    const { registry } = buildRegistry();

    const events = await drain(
      makeLoop(provider, registry),
      "写一份任务三实施方案文档（docx），用 npm run build:doc 生成",
    );
    const text = textOf(events);

    expect(provider.requests.length, "文档检查算验证证据，不该再催一轮").toBe(2);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("DOC-7: npm test 仍然是代码验证（代码任务不被削弱）", async () => {
    expect(classifyVerificationCommand("npm test"), "npm test 必须仍是代码验证").toBe("code");
    expect(looksLikeVerificationCommand("npm test")).toBe(true);

    const FILE_TS = `${CWD}\\src\\edit-matchers.ts`;
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: FILE_TS, content: "export const x = 3;\n" }),
      toolIteration("b1", "bash", { command: "npm test" }),
      textIteration("改完并跑过测试了。"),
      textIteration("（变异路径的收尾）"),
    ]);
    const { registry, executed } = buildRegistry();

    const events = await drain(makeLoop(provider, registry), "修掉 edit 的二义性");
    const text = textOf(events);

    expect(executed).toEqual([`write:${FILE_TS}`, "bash:npm test"]);
    expect(provider.requests.length, "跑过 npm test 就正常收尾").toBe(3);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
  });

  it("DOC-8: 文档任务没有任何产出 → 只做文档检查提醒，绝不提测试/构建/未经证实", async () => {
    const provider = new ScriptedProvider();
    provider.setScript([
      textIteration("文档已经写好了。"),
      textIteration("真的写好了。"),
    ]);
    const { registry } = buildRegistry();

    const events = await drain(
      makeLoop(provider, registry),
      "写一份任务三实施方案文档（docx），按章节整理",
    );
    const text = textOf(events);

    expect(provider.requests.length, "提醒一次、推它真去产出文档").toBe(2);
    expect(text, "必须先指出没有看到文档产出").toContain("没有看到文档产出");
    expect(text, "第二次仍然没有产出 → 明说没有可交付文档").toContain("没有产出可交付的文档");
    expect(text, "文档检查要落到具体动作（存在/非空/能打开/结构/占位符）").toContain("存在");
    expect(text).toContain("打开");
    expect(text).toContain("占位符");
    expect(text, "文档任务绝不能说测试").not.toContain("测试");
    expect(text, "文档任务绝不能说构建").not.toContain("构建");
    expect(text, "文档任务绝不能说未经证实").not.toContain("未经证实");
    expect(text).not.toContain("没有验证");
    expect(endResult(events).reason).toBe("completed");
  });

  it("DOC-9: mixed 里代码验证之后再 build:doc → 文档构建不让代码验证失效", async () => {
    const FILE_TS = `${CWD}\\src\\edit-matchers.ts`;
    const DOC = `${CWD}\\任务三_实施方案.docx`;
    const provider = new ScriptedProvider();
    provider.setScript([
      toolIteration("w1", "write", { path: FILE_TS, content: "export const x = 4;\n" }),
      toolIteration("w2", "write", { path: DOC, content: "doc bytes" }),
      toolIteration("b1", "bash", { command: "npm test" }),
      toolIteration("b2", "bash", { command: "npm run build:doc" }),
      textIteration("代码验证过、文档也生成了。"),
    ]);
    const { registry, executed } = buildRegistry();

    const events = await drain(
      makeLoop(provider, registry),
      "修掉 edit 的二义性，并生成 docx 文档",
    );
    const text = textOf(events);

    expect(executed).toEqual([
      `write:${FILE_TS}`,
      `write:${DOC}`,
      "bash:npm test",
      "bash:npm run build:doc",
    ]);
    expect(provider.requests.length, "代码验证之后再 build 文档不该被重新催验证").toBe(5);
    expect(text).not.toContain("没有验证");
    expect(text).not.toContain("未经证实");
    expect(endResult(events).reason).toBe("completed");
  });
});
