/**
 * Weilai API settings UI: six provider-scoped key slots live in ONE pane.
 * Shared Base URL / refresh / save controls must render once, not per provider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { readFileSync } from "node:fs";

import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort } from "./fake-storage-port";
import { setSettingJSON } from "../core/storage/settings";
import { __resetSecretStoreForTests } from "../core/storage/secret-store";
import { SettingsPanel } from "../components/SettingsPanel";
import { WeilaiApiSettingsGroup } from "../components/WeilaiApiSettingsGroup";
import { WEILAIAPI_CHANNELS } from "../core/llm/weilaiapi-catalog";

const providers = WEILAIAPI_CHANNELS.map((channel, index) => ({
  id: channel.id,
  name: channel.label,
  apiKey: index === 0 || index === 1 ? "sk-test-" + index : "",
  baseUrl: "https://weilaiapi.xyz/v1",
}));

beforeEach(() => {
  setStoragePort(createFakeStoragePort());
  __resetSecretStoreForTests();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setSettingJSON("codem-settings", {
    mode: "api", model: "", fontSize: 13, language: "zh",
    providers: [{ id: "openai", name: "OpenAI", apiKey: "", baseUrl: "https://api.openai.com/v1" }],
  });
});

afterEach(() => {
  cleanup();
  setStoragePort(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Weilai API 单窗格设置", () => {
  it("WEILAI-UI-1 one pane, six key rows, one shared Base URL and one refresh/save pair", async () => {
    render(createElement(SettingsPanel, { onClose: () => {} }));
    await act(async () => {});
    const pane = screen.getByTestId("weilai-api-settings");
    expect(screen.getAllByTestId("weilai-api-settings")).toHaveLength(1);
    expect(pane.querySelectorAll(".weilai-key-row")).toHaveLength(providers.length);
    for (const channel of WEILAIAPI_CHANNELS) {
      expect(within(pane).getByTestId(`weilai-key-row-${channel.id}`)).toBeTruthy();
    }
    expect(within(pane).getByLabelText("Weilai API Base URL（全部分组共用）")).toBeTruthy();
    expect(within(pane).getAllByRole("button", { name: "刷新模型列表" })).toHaveLength(1);
    expect(within(pane).getAllByRole("button", { name: "保存并刷新模型" })).toHaveLength(1);
    expect(within(pane).getAllByRole("button", { name: /显示 .* API Key/ })).toHaveLength(6);
    // No provider-group nested inside the consolidated pane (old per-provider cards are gone).
    expect(pane.querySelectorAll(".provider-group")).toHaveLength(0);
  });

  it("WEILAI-UI-2 shared base URL input changes once and points to all six providers in source", () => {
    const panelSrc = readFileSync("src/components/SettingsPanel.tsx", "utf8");
    expect(panelSrc).toContain("onUpdateSharedBaseUrl={updateWeilaiSharedBaseUrl}");
    expect(panelSrc).toMatch(/isWeilaiApiProviderId\(provider\.id\)\s*\?\s*\{ \.\.\.provider, baseUrl \}/);
    expect(panelSrc).toContain("<WeilaiApiSettingsGroup");
    expect(panelSrc).toContain("if (provider.id !== \"weilaiapi\") return null;");
    const groupSrc = readFileSync("src/components/WeilaiApiSettingsGroup.tsx", "utf8");
    expect(groupSrc).toContain("const sharedBaseUrl");
    expect(groupSrc).toContain("onUpdateSharedBaseUrl(event.target.value)");
  });

  it("WEILAI-UI-3 only Weilai rows are grouped; ordinary providers keep their own cards", async () => {
    render(createElement(SettingsPanel, { onClose: () => {} }));
    await act(async () => {});
    // regular OpenAI provider card still exists beside the pane's own OpenAI key row
    const openAiInputs = screen.getAllByPlaceholderText("输入 OpenAI API Key");
    expect(openAiInputs).toHaveLength(1);
    expect(openAiInputs[0].closest(".provider-group")?.getAttribute("data-testid")).not.toBe("weilai-api-settings");
    expect(screen.getByPlaceholderText("输入 Weilai API · OpenAI API Key")).toBeTruthy();
  });

  it("WEILAI-UI-4 shared refresh fetches every configured Weilai group with its own key", async () => {
    setSettingJSON("codem-settings", {
      mode: "api", model: "", fontSize: 13, language: "zh",
      providers: providers.map((provider) => ({
        ...provider,
        apiKey: provider.id === "weilaiapi"
          ? "sk-test-openai"
          : provider.id === "weilaiapi-anthropic"
            ? "sk-test-anthropic"
            : "",
        baseUrl: "https://weilaiapi.xyz/v1",
      })),
    });
    const calls: Array<{ url: string; auth: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      return new Response(JSON.stringify({ data: [{ id: "gpt-6.3-astra" }] }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }));
    render(createElement(SettingsPanel, { onClose: () => {} }));
    await act(async () => {});
    const pane = screen.getByTestId("weilai-api-settings");
    expect(within(pane).getByText("✓ 2/6 已配置")).toBeTruthy();
    calls.length = 0;
    fireEvent.click(within(pane).getByRole("button", { name: "刷新模型列表" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(new Set(calls.map((call) => call.auth))).toEqual(new Set([
      "Bearer sk-test-openai", "Bearer sk-test-anthropic",
    ]));
    expect(calls.every((call) => call.url.endsWith("/models"))).toBe(true);
    vi.unstubAllGlobals();
  });

  it("WEILAI-UI-5 空 Key 分组不显示残留缓存模型计数", () => {
    const onClick = vi.fn();
    const ui = render(createElement(WeilaiApiSettingsGroup, {
      providers: WEILAIAPI_CHANNELS.map((channel) => ({ id: channel.id, apiKey: channel.id === "weilaiapi" ? "sk-configured" : "", baseUrl: "https://weilaiapi.xyz/v1" })),
      lang: "zh",
      showKeys: {},
      dynamicModels: { "weilaiapi-anthropic": [{ id: "claude-cached" }] },
      refreshingModels: {},
      refreshStatus: {},
      onUpdateApiKey: vi.fn(),
      onToggleShowKey: vi.fn(),
      onUpdateSharedBaseUrl: vi.fn(),
      onRefreshAll: onClick,
      onSaveAndRefreshAll: vi.fn(),
    }));
    expect(ui.queryByText("Anthropic：✓ 1 个动态模型")).toBeNull();
    expect(ui.queryByText("✓ 1/6 已配置")).toBeTruthy();
  });
});
