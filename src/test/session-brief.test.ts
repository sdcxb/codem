/**
 * Session Brief（用户原话锚点）判据。
 *
 * 守的是压缩最怕丢的那几样东西：
 * - 第一条用户目标 + 最近的用户诉求（都不能被摘要模型改写）；
 * - 用户明确说过的约束/决定（带信号的原话）；
 * - 它不在 system 前缀里，也不参与压缩；有 checkpoint 后才注入（没压缩不白花 token）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort } from "./fake-storage-port";
import { removeSetting, setSetting } from "../core/storage/settings";
import {
  SESSION_BRIEF_PROMPT_MAX_CHARS,
  buildSessionBriefPrompt,
  captureSessionBriefUserMessage,
  forgetSessionBrief,
  hasSessionBriefConstraintSignal,
  readSessionBrief,
  sessionBriefStorageKey,
  appendSessionBriefToDelegationTask,
} from "../core/context/session-brief";

const SESSION_A = "sess-brief-a";
const SESSION_B = "sess-brief-b";

beforeEach(() => {
  setStoragePort(createFakeStoragePort());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  setStoragePort(null);
  vi.restoreAllMocks();
});

describe("Session Brief：原话锚点", () => {
  it("SB-1: 保留初始目标、当前诉求和明确的约束原话", () => {
    captureSessionBriefUserMessage(SESSION_A, "把设置页重构一下，不要改公共接口。");
    captureSessionBriefUserMessage(SESSION_A, "中间再明确一条：不能动后端。");
    captureSessionBriefUserMessage(SESSION_A, "继续，按刚才的约束做。");
    const state = readSessionBrief(SESSION_A);
    expect(state.initialGoal).toContain("不要改公共接口");
    expect(state.currentGoal).toContain("继续");
    expect(state.constraints.some((x) => x.includes("不能动后端")), "中间约束必须保留").toBe(true);
    expect(state.constraints.some((x) => x.includes("不要改公共接口")), "首条消息也是约束").toBe(true);
  });

  it("SB-2: 注入的简报是用户原话 + 明确标注，且总长受预算限制", () => {
    captureSessionBriefUserMessage(SESSION_A, "必须保持旧配置兼容，不要改 API。");
    captureSessionBriefUserMessage(SESSION_A, "中间约束：只能改前端。");
    captureSessionBriefUserMessage(SESSION_A, "继续。");
    const prompt = buildSessionBriefPrompt(SESSION_A);
    expect(prompt).toContain("Session Brief");
    expect(prompt).toContain("必须保持旧配置兼容");
    expect(prompt).toContain("只能改前端");
    expect(prompt).toContain("继续");
    expect(prompt).not.toContain("以下为模型摘要");
    expect(prompt.length).toBeLessThanOrEqual(SESSION_BRIEF_PROMPT_MAX_CHARS);
    expect(buildSessionBriefPrompt(SESSION_A, 180).length).toBeLessThanOrEqual(180);
  });

  it("SB-3: 同一条用户消息重复写入不重复堆约束；空消息忽略", () => {
    const msg = "不要删除旧数据库，必须兼容迁移。";
    captureSessionBriefUserMessage(SESSION_A, msg);
    captureSessionBriefUserMessage(SESSION_A, msg);
    captureSessionBriefUserMessage(SESSION_A, "   ");
    const state = readSessionBrief(SESSION_A);
    expect(state.constraints.filter((x) => x === msg)).toHaveLength(1);
    expect(state.currentGoal).toBe(msg);
  });

  it("SB-4: 约束措辞识别覆盖中英文；普通闲聊不塞进约束列表", () => {
    expect(hasSessionBriefConstraintSignal("不要改接口")).toBe(true);
    expect(hasSessionBriefConstraintSignal("you must keep the API stable")).toBe(true);
    expect(hasSessionBriefConstraintSignal("今天天气不错")).toBe(false);
    captureSessionBriefUserMessage(SESSION_A, "今天天气不错");
    expect(readSessionBrief(SESSION_A).constraints).toEqual([]);
  });

  it("SB-5: 会话隔离；坏数据按空处理，不抛异常", () => {
    captureSessionBriefUserMessage(SESSION_A, "A 的目标：不要动 A 的缓存。");
    captureSessionBriefUserMessage(SESSION_B, "B 的目标：不要动 B 的缓存。");
    expect(readSessionBrief(SESSION_A).initialGoal).toContain("A 的目标");
    expect(readSessionBrief(SESSION_B).initialGoal).toContain("B 的目标");
    setSetting(sessionBriefStorageKey(SESSION_A), "{bad json");
    expect(() => readSessionBrief(SESSION_A)).not.toThrow();
    expect(readSessionBrief(SESSION_A).initialGoal).toBeNull();
    expect(buildSessionBriefPrompt(SESSION_A)).toBe("");
  });

  it("SB-6: 删除会话时清掉 settings 键", () => {
    captureSessionBriefUserMessage(SESSION_A, "不要改部署脚本。");
    expect(buildSessionBriefPrompt(SESSION_A)).toContain("不要改部署脚本");
    forgetSessionBrief(SESSION_A);
    expect(buildSessionBriefPrompt(SESSION_A)).toBe("");
    expect(readSessionBrief(SESSION_A).initialGoal).toBeNull();
    expect(() => removeSetting(sessionBriefStorageKey(SESSION_A))).not.toThrow();
  });

  it("SB-7: 跨会话委派时确定性附带 brief；没有 brief 时逐字不变", () => {
    const task = "请到新会话继续处理，绝对路径 C:\\repo，完成判据是测试全绿。";
    expect(appendSessionBriefToDelegationTask(SESSION_A, task)).toBe(task);
    captureSessionBriefUserMessage(SESSION_A, "必须保留旧配置兼容，不要修改公共 API。");
    const delegated = appendSessionBriefToDelegationTask(SESSION_A, task);
    expect(delegated).toContain(task);
    expect(delegated).toContain("会话简报");
    expect(delegated).toContain("不要修改公共 API");
  });

  it("SB-8: 两个跨会话交接工具都把 brief 确定性附在任务后", () => {
    const src = readFileSync(join(process.cwd(), "src/core/session/tools.ts"), "utf8");
    const calls = src.split("appendSessionBriefToDelegationTask(ctx.sessionId, task)").length - 1;
    expect(calls, "delegate_to_session 与 handoff_to_new_session 都必须接线").toBe(2);
  });
});
