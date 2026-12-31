import { describe, expect, it } from "vitest";
import { waitForSettlementOrAbort } from "../core/llm/subagent-settlement-wait";
import { AgenticLoop } from "../core/llm/agentic-loop";
import { ToolRegistry } from "../core/llm/tools";

class SettlementProvider {
  id = "settlement-provider";
  name = "Settlement Provider";
  config = { apiKey: "sk-test" };
  private turn = 0;

  isConfigured() { return true; }
  async *stream(): AsyncGenerator<any> {
    this.turn++;
    if (this.turn === 1) {
      yield { type: "tool_use_start", id: "child-call", name: "subagent" };
      yield { type: "tool_use_delta", id: "child-call", input: JSON.stringify({ task: "background" }) };
      yield { type: "tool_use_end", id: "child-call", input: { task: "background" } };
      yield { type: "end", finishReason: "tool_use" };
      return;
    }
    yield { type: "text_delta", text: "done" };
    yield { type: "end", finishReason: "stop" };
  }
  async complete() { return { content: "{}", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } }; }
  async listModels() { return []; }
}

describe("子代理 settlement 等待可取消", () => {
  it("父回合中止时不必等未完成的子代理", async () => {
    const controller = new AbortController();
    let releaseChild!: () => void;
    const child = new Promise<void>((resolve) => { releaseChild = resolve; });

    const waiting = waitForSettlementOrAbort([child], controller.signal);
    controller.abort();

    await expect(Promise.race([
      waiting,
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 25)),
    ])).resolves.toBe("aborted");
    releaseChild();
  });

  it("正常结算时保持 settlement 语义", async () => {
    const controller = new AbortController();
    await expect(waitForSettlementOrAbort([Promise.resolve()], controller.signal)).resolves.toBe("settled");
  });

  it("AgenticLoop 在等待 settlement 时把回合 abort signal 传入等待门", async () => {
    const fs = require("fs");
    const path = require("path");
    const source = fs.readFileSync(path.join(__dirname, "../core/llm/agentic-loop.ts"), "utf8");
    expect(source).toContain("waitForSettlementOrAbort(");
    expect(source).toContain("this.abortController!.signal");
  });

  it("真实 AgenticLoop.run：等待 child 后 abort 会及时以 aborted 终态结束", async () => {
    const registry = new ToolRegistry();
    registry.register({
      id: "subagent",
      description: "start background child",
      parameters: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
      contract: { sideEffectScope: "session", accessScope: "none" },
      async execute() {
        return { title: "child started", output: "started", metadata: { subagentId: "child-pending" } };
      },
    } as any);
    const loop = new AgenticLoop(new SettlementProvider() as any, registry, {
      maxIterations: 4,
      model: "settlement-model",
      securityMode: "full",
    } as any);
    const run = loop.run("settlement-abort-e2e", "start child", "C:/test", "system");
    const pending = (loop as any).pendingBackgroundSubagents as Map<string, Promise<void>>;
    await expect(Promise.race([
      (async () => {
        let step = await run.next();
        while (!pending.has("child-pending")) {
          expect(step.done).toBe(false);
          step = await run.next();
        }
        return "waiting";
      })(),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1000)),
    ])).resolves.toBe("waiting");

    let blockedNext: Promise<IteratorResult<any, any>> | null = null;
    for (let tries = 0; tries < 12 && !blockedNext; tries++) {
      const next = run.next();
      const probe = await Promise.race([
        next.then((step) => ({ kind: "event" as const, step })),
        new Promise<{ kind: "blocked" }>((resolve) => setTimeout(() => resolve({ kind: "blocked" }), 25)),
      ]);
      if (probe.kind === "blocked") blockedNext = next;
      else if (probe.step.done) throw new Error("run unexpectedly ended before settlement wait");
    }
    expect(blockedNext, "run.next() 必须真的阻塞在 pending child settlement").not.toBeNull();
    loop.abort();
    const outcome = await Promise.race([
      (async () => {
        let step = await blockedNext!;
        while (!step.done) step = await run.next();
        return step.value;
      })(),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1000)),
    ]);
    expect(outcome).not.toBe("timeout");
    expect((outcome as any).type).toBe("aborted");
    expect((outcome as any).reason).not.toBe("completed");
    expect(pending.has("child-pending"), "取消父回合不能伪造 child 已结算").toBe(true);
  });
});
