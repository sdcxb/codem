import { describe, expect, it, vi, beforeEach } from "vitest";

const files = new Map<string, string>();
const commands: Array<{ cmd: string; cwd?: string }> = [];
const mockState = vi.hoisted(() => ({
  view: '"0.4.1"',
  installExit: 0,
  installVersion: "0.4.1",
  noRuntime: false,
  packageManager: "pnpm@11.28.5",
  runtimes: [
    { name: "dsh-plugin-desktop-primary-runtime", pnpm: "11.8.0", node: "24.21.0" },
    { name: "dsh-next-primary-runtime", pnpm: "11.28.5", node: "24.22.3" },
  ],
}));

vi.mock("../core/storage/settings", async () => (await import("./settings-mock")).createSettingsMock());

function norm(p: string): string {
  return p.replace(/\\/g, "/");
}

vi.mock("../core/file-api", () => ({
  getAppDataDir: vi.fn(async () => "C:/Users/tester/AppData/Roaming"),
  readFile: vi.fn(async (path: string) => {
    const key = norm(path);
    const v = files.get(key);
    if (v !== undefined) return v;
    if (key === "C:/Users/tester/.dsh/profiles/desktop/node_modules/.modules.yaml") {
      return `packageManager: ${mockState.packageManager}\n`;
    }
    const runtime = /^C:\/Users\/tester\/\.dsh\/dsh-runtimes\/([^/]+)\/runtime\.json$/.exec(key);
    if (runtime) {
      const found = mockState.runtimes.find((r) => r.name === runtime[1]);
      if (found) return JSON.stringify({ pnpm: found.pnpm, node: found.node });
    }
    throw new Error("ENOENT");
  }),
  exists: vi.fn(async (path: string) => {
    if (mockState.noRuntime) return false;
    return norm(path).includes("/.dsh/dsh-runtimes/");
  }),
  listDirectory: vi.fn(async (path: string) => {
    if (mockState.noRuntime) return [];
    if (norm(path) !== "C:/Users/tester/.dsh/dsh-runtimes") return [];
    return mockState.runtimes.map((r) => ({
      name: r.name,
      path: `C:/Users/tester/.dsh/dsh-runtimes/${r.name}`,
      isDirectory: true,
    }));
  }),
  executeCommand: vi.fn(async (cmd: string, cwd?: string) => {
    commands.push({ cmd, cwd });
    if (cmd === "pnpm --version") {
      return { stdout: mockState.noRuntime ? "" : "11.28.5", stderr: "", exitCode: mockState.noRuntime ? 1 : 0 };
    }
    if (/ view 'dsh-ops' version --json$/.test(cmd)) {
      return { stdout: mockState.view, stderr: "", exitCode: mockState.view ? 0 : 1 };
    }
    if (/ add 'dsh-ops@/.test(cmd)) {
      if (mockState.installExit !== 0) return { stdout: "", stderr: "npm ERR! install failed", exitCode: mockState.installExit };
      files.set(
        "C:/Users/tester/.dsh/profiles/desktop/node_modules/dsh-ops/package.json",
        JSON.stringify({ name: "dsh-ops", version: mockState.installVersion }),
      );
      return { stdout: "added 1 package", stderr: "", exitCode: 0 };
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  }),
}));

import {
  checkDshPluginUpdates,
  compareVersions,
  dependencySource,
  dshProfilePath,
  homeFromAppData,
  readDshInstalledPlugins,
  isExternalPluginEnabled,
  requiredPnpmVersion,
  upgradeDshPlugin,
} from "../core/plugin-market/external-dsh-plugins";
import { getSettingJSON, setSettingJSON } from "../core/storage/settings";

const PROFILE = "C:/Users/tester/.dsh/profiles/desktop";

beforeEach(() => {
  files.clear();
  commands.length = 0;
  mockState.view = '"0.4.1"';
  mockState.installExit = 0;
  mockState.installVersion = "0.4.1";
  mockState.noRuntime = false;
  mockState.packageManager = "pnpm@11.28.5";
  mockState.runtimes = [
    { name: "dsh-plugin-desktop-primary-runtime", pnpm: "11.8.0", node: "24.21.0" },
    { name: "dsh-next-primary-runtime", pnpm: "11.28.5", node: "24.22.3" },
  ];
  files.set(
    `${PROFILE}/package.json`.replace(/\\/g, "/"),
    JSON.stringify({ dependencies: { "dsh-ops": "0.4.0", "@deepseek-ai/dsh-base": "1.0.0" } }),
  );
  files.set(
    `${PROFILE}/node_modules/dsh-ops/package.json`.replace(/\\/g, "/"),
    JSON.stringify({ name: "dsh-ops", version: "0.4.0" }),
  );
});

describe("外部 DSH 插件更新", () => {
  it("EXT-1：home/profile 路径、semver、依赖来源与 pnpm 版本解析", () => {
    expect(homeFromAppData("C:\\Users\\tester\\AppData\\Roaming")).toBe("C:\\Users\\tester");
    expect(homeFromAppData("C:\\Users\\tester\\AppData\\Roaming\\com.codem.app\\")).toBe("C:\\Users\\tester");
    expect(dshProfilePath("C:\\Users\\tester")).toBe("C:\\Users\\tester/.dsh/profiles/desktop");
    expect(compareVersions("0.4.1", "0.4.0")).toBe(1);
    expect(compareVersions("0.4.0", "0.4.0")).toBe(0);
    expect(compareVersions("0.4.0-beta.1", "0.4.0")).toBe(-1);
    expect(requiredPnpmVersion("packageManager: pnpm@11.28.5\n")).toBe("11.28.5");
    expect(requiredPnpmVersion("")).toBeNull();
    expect(dependencySource("link:C:/mimo-gui/dsh-aicodewith-plugin")).toBe("local");
    expect(dependencySource("file:../local-plugin")).toBe("local");
    expect(dependencySource("workspace:*")).toBe("local");
    expect(dependencySource("^0.4.1")).toBe("registry");
    expect(dependencySource("github:owner/repo")).toBe("other");
  });

  it("EXT-2：只读 dependencies 里的插件，不把传递依赖/官方包当插件", async () => {
    const list = await readDshInstalledPlugins();
    expect(list.map((p) => p.name)).toEqual(["dsh-ops"]);
    expect(list[0].installedVersion).toBe("0.4.0");
    expect(list[0].path).toContain("node_modules/dsh-ops");
    expect(list[0].source).toBe("registry");
  });

  it("EXT-3：用 DSH 运行时里匹配 profile 版本的 pnpm 做 view，不用 npm", async () => {
    const list = await checkDshPluginUpdates();
    expect(list[0].latestVersion).toBe("0.4.1");
    expect(list[0].updateAvailable).toBe(true);
    const view = commands.find((c) => / view 'dsh-ops' version --json$/.test(c.cmd));
    expect(view, "必须走 pnpm view").toBeTruthy();
    expect(view!.cmd, "要选与 .modules.yaml 的 pnpm@11.28.5 一致的运行时").toContain("dsh-next-primary-runtime");
    expect(view!.cmd).toContain("/dependencies/node/bin/node.exe");
    expect(view!.cmd).toContain("/dependencies/pnpm/bin/pnpm.cjs");
    expect(commands.some((c) => /\bnpm (view|install|add)\b/.test(c.cmd)), "任何操作都不许退回 npm").toBe(false);
  });

  it("EXT-4：pnpm add 升级后必须回读 package.json 才算成功，且不启用插件", async () => {
    const r = await upgradeDshPlugin("dsh-ops", "0.4.1");
    expect(r).toMatchObject({ ok: true, from: "0.4.0", to: "0.4.1" });
    const add = commands.find((c) => / add 'dsh-ops@0\.4\.1' --no-color$/.test(c.cmd));
    expect(add, "必须走 pnpm add").toBeTruthy();
    expect(add!.cwd).toBe(PROFILE);
    expect(commands.some((c) => /\bnpm (view|install|add)\b/.test(c.cmd)), "任何操作都不许退回 npm").toBe(false);
    expect(commands.some((c) => /\b(enable|disable|allow-version)\b/.test(c.cmd)), "升级不许顺手启用/停用插件").toBe(false);
  });

  it("EXT-5：pnpm view 失败必须报 error，不许伪装成已是最新", async () => {
    mockState.view = "";
    const list = await checkDshPluginUpdates();
    expect(list[0].latestVersion).toBeNull();
    expect(list[0].updateAvailable).toBe(false);
    expect(list[0].error).toContain("pnpm view 失败");
  });

  it("EXT-6：pnpm add 非 0 退出必须返回 ok=false，且版本不变", async () => {
    mockState.installExit = 1;
    const r = await upgradeDshPlugin("dsh-ops", "0.4.1");
    expect(r.ok).toBe(false);
    expect(r.from).toBe("0.4.0");
    expect(r.to).toBe("0.4.0");
    expect(r.error).toContain("install failed");
  });

  it("EXT-7：profile 里的 link: 本地插件不是 registry 版本 —— 检查更新跳过它、不报 npm 错", async () => {
    files.set(
      `${PROFILE}/package.json`.replace(/\\/g, "/"),
      JSON.stringify({
        dependencies: {
          "dsh-ops": "^0.4.1",
          "@local/dsh-aicodewith-llm": "link:C:/mimo-gui/dsh-aicodewith-plugin",
        },
      }),
    );
    files.set(
      `${PROFILE}/node_modules/@local/dsh-aicodewith-llm/package.json`.replace(/\\/g, "/"),
      JSON.stringify({ name: "@local/dsh-aicodewith-llm", version: "0.4.4" }),
    );
    const list = await checkDshPluginUpdates();
    const local = list.find((p) => p.name === "@local/dsh-aicodewith-llm")!;
    expect(local.source).toBe("local");
    expect(local.installedVersion).toBe("0.4.4");
    expect(local.latestVersion).toBeNull();
    expect(local.updateAvailable).toBe(false);
    expect(local.error).toBeUndefined();
    expect(commands.some((c) => c.cmd.includes("@local/dsh-aicodewith-llm")), "本地 link 依赖不能送去 pnpm view").toBe(false);
    const ops = list.find((p) => p.name === "dsh-ops")!;
    expect(ops.updateAvailable).toBe(true);
    expect(commands.some((c) => / add /.test(c.cmd)), "检查更新只读，不能执行 add").toBe(false);
  });

  it("EXT-8：本地 link 依赖拒绝升级，不执行任何包管理器命令", async () => {
    files.set(
      `${PROFILE}/package.json`.replace(/\\/g, "/"),
      JSON.stringify({
        dependencies: { "@local/dsh-aicodewith-llm": "link:C:/mimo-gui/dsh-aicodewith-plugin" },
      }),
    );
    files.set(
      `${PROFILE}/node_modules/@local/dsh-aicodewith-llm/package.json`.replace(/\\/g, "/"),
      JSON.stringify({ name: "@local/dsh-aicodewith-llm", version: "0.4.4" }),
    );
    const r = await upgradeDshPlugin("@local/dsh-aicodewith-llm", "0.5.0");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("本地");
    expect(commands.length).toBe(0);
  });

  it("EXT-9：找不到 DSH pnpm 时明确报错，绝不退回 npm", async () => {
    mockState.noRuntime = true;
    const list = await checkDshPluginUpdates();
    expect(list[0].error).toContain("找不到可用的 DSH pnpm");
    expect(list[0].error).toContain("不会退回 npm");
    expect(commands.every((c) => c.cmd === "pnpm --version")).toBe(true);
    const r = await upgradeDshPlugin("dsh-ops", "0.4.1");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("找不到可用的 DSH pnpm");
    expect(commands.some((c) => /\bnpm (view|install|add)\b/.test(c.cmd))).toBe(false);
  });

  it("EXT-10：profile 指定的 pnpm 版本决定优先选哪个运行时", async () => {
    mockState.packageManager = "pnpm@11.8.0";
    await checkDshPluginUpdates();
    const view = commands.find((c) => / view 'dsh-ops' version --json$/.test(c.cmd))!;
    expect(view.cmd).toContain("dsh-plugin-desktop-primary-runtime");
  });

  it("EXT-11：升级不改动停用状态（原本停用的 dsh-ops 升级后仍然停用）", async () => {
    setSettingJSON("codem-external-dsh-disabled", ["dsh-ops"]);
    expect(isExternalPluginEnabled("dsh-ops")).toBe(false);
    const r = await upgradeDshPlugin("dsh-ops", "0.4.1");
    expect(r.ok).toBe(true);
    expect(isExternalPluginEnabled("dsh-ops")).toBe(false);
    expect(getSettingJSON("codem-external-dsh-disabled", [])).toEqual(["dsh-ops"]);
  });
});
