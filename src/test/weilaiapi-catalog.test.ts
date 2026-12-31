/**
 * Weilai 多服务商目录判据：设置页刷新与引擎加载都统一走 mergeModelsWithCatalog。
 * 它必须过滤 DeepSeek 的 search/fetch 伪模型，并为 Claude/DeepSeek 补回
 * 线上 /models 不返回的上下文、输出上限和名称；没有元数据的旧 Claude id 保留。
 */
import { describe, expect, it, vi } from "vitest";
import { createSettingsMock } from "./settings-mock";

vi.mock("../core/storage/settings", () => ({
  ...createSettingsMock(),
  getSettingJSON: () => ({}),
}));

import { mergeModelsWithCatalog } from "../core/llm/model-catalog";

describe("WEILAIAI 多分组目录合并", () => {
  it("为 Weilai Anthropic 分组补 Claude 元数据，未知旧 Claude id 也不丢", () => {
    const raw = [
      { id: "claude-sonnet-5-6", name: "claude-sonnet-5-6", contextWindow: 200000, maxOutputTokens: 16384 },
      { id: "claude-opus-5", name: "claude-opus-5", contextWindow: 200000, maxOutputTokens: 16384 },
    ];
    const merged = mergeModelsWithCatalog("weilaiapi-anthropic", raw);
    expect(merged.map((m) => m.id)).toEqual(["claude-sonnet-5-6", "claude-opus-5"]);
    expect(merged.find((m) => m.id === "claude-sonnet-5-6")).toMatchObject({
      name: "Claude Sonnet 5.6", contextWindow: 1000000, maxOutputTokens: 128000,
    });
    expect(merged.find((m) => m.id === "claude-opus-5")).toMatchObject({
      name: "claude-opus-5", contextWindow: 200000, maxOutputTokens: 16384,
    });
  });

  it("为 Weilai DeepSeek 分组过滤 search/fetch 并补回元数据", () => {
    const raw = [
      { id: "deepseek-fetch", name: "deepseek-fetch" },
      { id: "deepseek-search", name: "deepseek-search" },
      { id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash", contextWindow: 1000000, maxOutputTokens: 16384 },
    ];
    const merged = mergeModelsWithCatalog("weilaiapi-deepseek", raw);
    expect(merged.map((m) => m.id)).toEqual(["deepseek-v4.1-flash"]);
    expect(merged[0]).toMatchObject({
      name: "DeepSeek V4.1 Flash", contextWindow: 1048576, maxOutputTokens: 384000,
    });
  });

  it("不影响其他供应商及其原有目录", () => {
    const raw = [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }];
    const merged = mergeModelsWithCatalog("deepseek", raw);
    expect(merged.some((m) => m.id === "deepseek-v4-flash")).toBe(true);
    expect(merged.some((m) => m.id === "deepseek-search")).toBe(false);
  });
});
