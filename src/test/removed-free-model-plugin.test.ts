/**
 * Our Free Model（免费模型插件）已从 Codem 移除：
 * 1. 打包配置、运行时代码与内置资源不能再把它带回来；
 * 2. 升级用户启动时必须停掉旧进程、删除旧扩展目录，并清掉设置里指向它的
 *    供应商 / 当前选中模型 / 动态模型缓存 / 健康缓存 / 模型配置方案槽位。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createSettingsMock, settingsMockStore } from "./settings-mock";

vi.mock("../core/storage/settings", async () => (await import("./settings-mock")).createSettingsMock());

import * as settingsModule from "../core/storage/settings";
import {
  purgeRemovedFreeModelState,
  migrateRemovedFreeModelPlugin,
} from "../core/storage/legacy-free-model";

const ROOT = path.resolve(__dirname, "../..");
const settingsMock = settingsModule as unknown as Record<string, any>;
const store = settingsMockStore(settingsMock).raw;

function readJson(key: string): any {
  const raw = store.get(key);
  return raw ? JSON.parse(raw) : null;
}

function writeJson(key: string, value: unknown): void {
  store.set(key, JSON.stringify(value));
}

describe("Our Free Model 移除后的升级清理", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    (window as any).__TAURI__ = {
      core: {
        invoke: vi.fn(async () => ({
          killedPid: null,
          extensionRemoved: true,
          bundledResourcesRemoved: true,
          errors: [],
        })),
      },
    };
  });

  afterEach(() => {
    delete (window as any).__TAURI__;
    vi.restoreAllMocks();
  });

  it("纯函数：移除插件供应商、当前选中模型、动态目录、健康缓存与配置方案槽位，其他供应商原样保留", () => {
    const result = purgeRemovedFreeModelState({
      settings: {
        mode: "api",
        provider: "free-model",
        model: "ling-3.1-flash-free",
        providers: [
          { id: "openai", name: "OpenAI", apiKey: "sk-test" },
          {
            id: "free-model",
            name: "Our Free Model（免费模型插件）",
            baseUrl: "http://127.0.0.1:18937/v1",
            custom: true,
            managedBy: "free-model-plugin",
          },
        ],
      },
      dynamicModels: {
        "free-model": [{ id: "ling-3.1-flash-free", name: "Ling Free" }],
        openai: [{ id: "gpt-4o", name: "GPT-4o" }],
      },
      modelProfiles: {
        activeProfileId: "custom",
        profiles: [
          {
            id: "custom",
            name: "Custom",
            slots: {
              chat: { provider: "free-model", model: "ling-3.1-flash-free" },
              vision: { provider: "openai", model: "gpt-4o" },
            },
          },
        ],
      },
      health: { "ling-3.1-flash-free": { ok: false, at: 123 } },
    });

    expect(result.changed).toBe(true);
    expect(result.settings.providers.map((p: any) => p.id)).toEqual(["openai"]);
    expect(result.settings.provider, "当前供应商指向已移除插件时必须清空").toBeUndefined();
    expect(result.settings.model, "当前模型是免费模型时必须清空，让引擎回退到已配置供应商").toBeUndefined();
    expect(result.dynamicModels["free-model"]).toBeUndefined();
    expect(result.dynamicModels.openai).toHaveLength(1);
    expect(Object.keys(result.modelProfiles.profiles[0].slots)).toEqual(["vision"]);
    expect(result.removedProviders).toBe(1);
    expect(result.removedModels).toBe(1);
    expect(result.removedProfileSlots).toBe(1);
  });

  it("API 启动迁移：先调用 Rust 清理命令，再清掉所有持久化设置；第二次运行不重复写库", async () => {
    writeJson("codem-settings", {
      mode: "api",
      provider: "free-model",
      model: "ling-3.1-flash-free",
      providers: [
        { id: "deepseek", name: "DeepSeek", apiKey: "sk-test" },
        {
          id: "free-model",
          name: "Our Free Model（免费模型插件）",
          managedBy: "free-model-plugin",
          custom: true,
        },
      ],
    });
    writeJson("codem-dynamic-models", {
      "free-model": [{ id: "ling-3.1-flash-free", name: "Ling Free" }],
      deepseek: [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
    });
    writeJson("codem-model-profiles", {
      activeProfileId: "custom",
      profiles: [
        {
          id: "custom",
          name: "Custom",
          slots: {
            chat: { provider: "free-model", model: "ling-3.1-flash-free" },
          },
        },
      ],
    });
    writeJson("codem-free-model-health", { "ling-3.1-flash-free": { ok: false, at: 123 } });
    writeJson("codem-free-model-plugin", { enabled: true, pausedAt: 123 });

    const first = await migrateRemovedFreeModelPlugin();
    expect(first.changed).toBe(true);
    expect((window as any).__TAURI__.core.invoke).toHaveBeenCalledWith("cleanup_legacy_free_model_plugin");
    expect(readJson("codem-settings").providers.map((p: any) => p.id)).toEqual(["deepseek"]);
    expect(readJson("codem-settings").provider).toBeUndefined();
    expect(readJson("codem-settings").model).toBeUndefined();
    expect(readJson("codem-dynamic-models")["free-model"]).toBeUndefined();
    expect(readJson("codem-dynamic-models").deepseek).toHaveLength(1);
    expect(readJson("codem-model-profiles").profiles[0].slots).toEqual({});
    expect(store.has("codem-free-model-health")).toBe(false);
    expect(store.has("codem-free-model-plugin")).toBe(false);

    const writesAfterFirst = settingsMock.setSettingJSON.mock.calls.length;
    const removalsAfterFirst = settingsMock.removeSetting.mock.calls.length;
    const second = await migrateRemovedFreeModelPlugin();
    expect(second.changed).toBe(false);
    expect(settingsMock.setSettingJSON.mock.calls.length, "幂等：第二次不得再写库").toBe(writesAfterFirst);
    expect(settingsMock.removeSetting.mock.calls.length, "幂等：第二次不得再删键").toBe(removalsAfterFirst);
    expect((window as any).__TAURI__.core.invoke, "文件清理命令可重复调用（不存在时是 no-op）").toHaveBeenCalledTimes(2);
  });

  it("没有旧插件数据时不写设置", async () => {
    writeJson("codem-settings", {
      mode: "api",
      provider: "deepseek",
      model: "deepseek-v4-flash",
      providers: [{ id: "deepseek", name: "DeepSeek", apiKey: "sk-test" }],
    });
    writeJson("codem-dynamic-models", {
      deepseek: [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
    });
    await migrateRemovedFreeModelPlugin();
    expect(settingsMock.setSettingJSON).not.toHaveBeenCalled();
    expect(settingsMock.removeSetting).not.toHaveBeenCalled();
    expect(readJson("codem-settings").model).toBe("deepseek-v4-flash");
  });
});

describe("Our Free Model 已从构建与运行时移除", () => {
  it("插件实现、内置副本与构建配置都不再随安装包提供", () => {
    for (const rel of [
      "src/core/free-model-plugin",
      "src/components/FreeModelPluginCard.tsx",
      "src/components/FreeModelNodePrompt.tsx",
      "src-tauri/src/ofm.rs",
      "tools/vendor/ofm",
      "tools/vendor/fetch-ofm.mjs",
      "tools/vendor/fetch-node.mjs",
    ]) {
      expect(fs.existsSync(path.join(ROOT, rel)), `${rel} 必须不存在（否则安装包/运行时会重新带出插件）`).toBe(false);
    }

    const conf = JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
    const resources: string[] = conf.bundle?.resources ?? [];
    expect(resources.some((r) => /resources\/(ofm|node)/.test(r)), "bundle.resources 不能再打包 ofm / 为插件准备的内置 Node").toBe(false);

    const lib = fs.readFileSync(path.join(ROOT, "src-tauri/src/lib.rs"), "utf8");
    expect(lib).not.toMatch(/\bmod ofm\b|ofm::|OfmState|shutdown_ofm/);
    expect(lib).toMatch(/^\s*legacy_cleanup::cleanup_legacy_free_model_plugin,\s*$/m);

    const app = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    expect(app).not.toContain("freeModelPlugin");
    expect(app).not.toContain("FreeModelNodePrompt");
    expect(app).not.toContain("isFreeModelId");
  });

  it("生产源码不再引用插件运行时；只允许两处旧版清理/迁移代码提到它", () => {
    const allowed = new Set([
      "src/core/storage/legacy-free-model.ts",
      "src/core/llm/model-selection.ts", // 注释里说明历史来源
    ]);
    const forbidden = /freeModelPlugin|FreeModelPluginCard|FreeModelNodePrompt|isFreeModelId|MANAGED_FREE_MODEL_PROVIDER_ID|free-model-plugin\/service|free-model-plugin\/model-index/;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "test" || entry.name === "node_modules" || entry.name === "skills" || entry.name === "plugins") continue;
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const rel = path.relative(ROOT, full).replace(/\\/g, "/");
        if (allowed.has(rel)) continue;
        const src = fs.readFileSync(full, "utf8");
        if (forbidden.test(src)) hits.push(rel);
      }
    };
    walk(path.join(ROOT, "src"));
    expect(hits, "生产源码里还能看到已移除插件的入口").toEqual([]);
  });
});
