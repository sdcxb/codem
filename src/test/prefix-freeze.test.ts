/**
 * 压缩窗口内工具目录冻结判据（PF-*）。
 *
 * 目标：同一压缩窗口里，system 里的 deferred 工具目录文本逐字节不变；
 * 窗口中途新增的工具目录项只作为尾部通知出现；换到新 checkpoint 才重建目录快照。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AgenticLoop } from "../core/llm/agentic-loop";
import { createDefaultToolRegistry } from "../core/llm/tools";
import { activateDeferredTool } from "../core/llm/deferred-activation";
import {
  contextWindowKeyOf,
  planDeferredCatalogFreeze,
  renderDeferredCatalogNotice,
  renderDeferredCatalogPrompt,
} from "../core/llm/prefix-freeze";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

class PrefixRecordingProvider {
  id = "pf-provider";
  name = "Prefix Freeze Mock";
  requests: any[] = [];
  isConfigured() {
    return true;
  }
  async *stream(request: any) {
    this.requests.push(request);
    yield { type: "text_delta", text: "收到" };
    yield { type: "end", finishReason: "stop" };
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

describe("prefix freeze：窗口标识", () => {
  it("PF-1: 无 checkpoint 时是 initial；压缩/换段 marker 的 id 决定窗口", () => {
    expect(contextWindowKeyOf([{ id: "u1", role: "user", content: "hello" }])).toBe("initial");
    expect(
      contextWindowKeyOf([
        { id: "m1", role: "user", content: "hello" },
        { id: "compact-1", role: "user", content: "[上下文已自动压缩] 摘要" },
      ]),
    ).toBe("epoch:compact-1");
    expect(
      contextWindowKeyOf([
        { id: "switch-2", role: "user", content: "[段切换 handoff] segment 2" },
        { id: "u2", role: "user", content: "新段消息" },
      ]),
    ).toBe("epoch:switch-2");
    expect(
      contextWindowKeyOf([
        { id: "compact-old", role: "user", content: "[上下文已手动压缩] 旧摘要" },
        { id: "switch-new", role: "user", content: "[段切换 handoff] segment 3" },
      ]),
    ).toBe("epoch:switch-new");
  });
});

describe("prefix freeze：目录快照", () => {
  const base = { name: "lsp", searchHint: "code navigation" };
  const added = { name: "browser_automate", searchHint: "drive the browser" };

  it("PF-2: 同一窗口沿用冻结文本；中途新增项只产生尾部通知", () => {
    const first = planDeferredCatalogFreeze(undefined, "epoch:w1", [base]);
    expect(first.snapshot.prompt).toContain("lsp");
    expect(first.added).toEqual([]);

    const second = planDeferredCatalogFreeze(first.snapshot, "epoch:w1", [base, added]);
    expect(second.snapshot, "同窗口的目录快照对象沿用，不重写字节日录").toBe(first.snapshot);
    expect(second.snapshot.prompt).toBe(first.snapshot.prompt);
    expect(second.snapshot.prompt).not.toContain("browser_automate");
    expect(second.added).toEqual([added]);
    expect(renderDeferredCatalogNotice(second.added)).toContain("browser_automate");

    const third = planDeferredCatalogFreeze(second.snapshot, "epoch:w1", [base, added]);
    expect(third.added, "尾部上下文每轮重建，必须继续带上窗口内的新增通知，否则模型下一轮会忘记").toEqual([
      added,
    ]);
  });

  it("PF-3: 工具被激活（从 deferred 目录移除）也不会改写冻结前缀", () => {
    const first = planDeferredCatalogFreeze(undefined, "epoch:w1", [base]);
    const afterActivation = planDeferredCatalogFreeze(first.snapshot, "epoch:w1", []);
    expect(afterActivation.snapshot.prompt).toBe(first.snapshot.prompt);
    expect(afterActivation.added).toEqual([]);
  });

  it("PF-4: 新 checkpoint 出现才重建目录快照", () => {
    const first = planDeferredCatalogFreeze(undefined, "epoch:w1", [base]);
    const next = planDeferredCatalogFreeze(first.snapshot, "epoch:w2", [base, added]);
    expect(next.snapshot.windowKey).toBe("epoch:w2");
    expect(next.snapshot.entries.map((e) => e.name)).toEqual(["lsp", "browser_automate"]);
    expect(next.snapshot.prompt).toContain("browser_automate");
    expect(next.added).toEqual([]);
  });

  it("PF-5: 同一目录的提示正文逐字节稳定；空目录不产生段落", () => {
    expect(renderDeferredCatalogPrompt([])).toBe("");
    const a = renderDeferredCatalogPrompt([base, added]);
    const b = renderDeferredCatalogPrompt([base, added]);
    expect(a).toBe(b);
    expect(a).toContain("Deferred Tools");
    expect(a).toContain("browser_automate: drive the browser");
  });
});

describe("prefix freeze：接线", () => {
  it("PF-6: AgenticLoop 使用窗口目录快照，技能指令走尾部而不是 system", () => {
    const src = read("src/core/llm/agentic-loop.ts");
    expect(src).toContain("planDeferredCatalogFreeze(");
    expect(src).toContain("extraSystemPrompt += catalogPlan.snapshot.prompt");
    expect(src, "技能指令不再拼进 system").not.toContain("extraSystemPrompt += pendingSkillPrompt");
    expect(src, "技能指令不再拼进 system").not.toContain("extraSystemPrompt += activeSkillPrompt");
    expect(src).toContain("trailingTurnContext += (trailingTurnContext ? \"\\n\\n\" : \"\") + pendingSkillPrompt");
  });

  it("PF-7: 同一窗口激活 deferred 工具后，system 前缀仍逐字节不变", async () => {
    const SESSION = `pf-window-${Date.now()}`;
    const provider = new PrefixRecordingProvider();
    const loop = new AgenticLoop(provider as any, createDefaultToolRegistry(), {
      maxIterations: 1,
      model: "pf-model",
      securityMode: "full",
    } as never);

    for await (const _e of loop.run(SESSION, "第一轮", "C:\\pf-window", "系统提示")) {
      /* drain */
    }
    const first = provider.requests[0]?.messages?.[0]?.content;
    expect(String(first), "首轮目录里应包含一个 deferred 工具（lsp）").toContain("lsp");

    activateDeferredTool(SESSION, "lsp");
    for await (const _e of loop.run(SESSION, "第二轮", "C:\\pf-window", "系统提示")) {
      /* drain */
    }
    const second = provider.requests[1]?.messages?.[0]?.content;
    expect(second, "同一压缩窗口内激活工具后 system 前缀必须不变").toBe(first);
  });
});
