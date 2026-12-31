/**
 * 外部 DSH 插件（当前以 dsh-ops 为真实用例）的「已安装 / 检查更新 / 升级」。
 *
 * 这里管理的是 **DSH profile 里安装的插件**，不是 Codem 自己的 Cordis 内置插件：
 * - 安装位置：`<home>/.dsh/profiles/desktop`
 * - 已安装版本：读 `node_modules/<name>/package.json`
 * - 最新版本：DSH 自带的 pnpm `view <name> version`（不是 npm）
 * - 升级：DSH 自带的 pnpm `add <name>@<version>`（不是 npm）
 *
 * 为什么必须用 pnpm，不能用 npm：
 * - DSH profile 由 pnpm 管理（`pnpm-lock.yaml` / `pnpm-workspace.yaml`；
 *   `.modules.yaml` 里写着 `packageManager: pnpm@x.y.z`）；
 * - profile 常含 `link:` / `file:` / 本地插件依赖，npm 不认 `link:`，
 *   会当场 `EUNSUPPORTEDPROTOCOL npm error Unsupported URL Type "link:"`；
 * - 用 npm 就算碰巧成功，也会绕开 pnpm-lock 和 DSH 自己的插件管理约定。
 * 所以这里只调用 DSH 运行时里的 pnpm；找不到时**如实报错，不退回 npm**。
 *
 * 纪律：
 * 1. 读不到 profile / pnpm 失败时返回 `error`，不把「没查成」伪装成「已是最新」；
 * 2. 本地/链接/非 registry 依赖不参与 `view` / `add`，避免把没有 registry 版本的插件当可升级；
 * 3. 升级后必须**回读** package.json 才算成功；
 * 4. 本模块不执行插件代码，也不把插件注入 Codem 运行时；停用只改 Codem 的管理状态，
 *    升级不会顺带把已停用的插件启用起来。
 */
import { executeCommand, exists, getAppDataDir, listDirectory, readFile } from "../file-api";
import { getSettingJSON, setSettingJSON } from "../storage/settings";

export type DshDependencySource = "registry" | "local" | "other";

export interface DshInstalledPlugin {
  name: string;
  installedVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  /** package.json 所在目录；读不到时为 null */
  path: string | null;
  enabled: boolean;
  /** registry 依赖才会检查/升级；link/file/本地路径及 git/tarball 等明确跳过 */
  source?: DshDependencySource;
  error?: string;
}

const DISABLED_KEY = "codem-external-dsh-disabled";
const NO_PNPM_ERROR =
  "找不到可用的 DSH pnpm 运行时（~/.dsh/dsh-runtimes/*/dependencies/pnpm）；Codem 不会退回 npm（npm 不支持 DSH profile 里的 link: 依赖）";

/** `<appData>` → 用户 home。Windows 是 `AppData/Roaming`，Linux 是 `~/.config`。 */
export function homeFromAppData(appData: string): string {
  const normalized = appData.replace(/[\\/]+$/, "");
  // getAppDataDir() 返回的是 **app 专属目录**：`%APPDATA%\com.codem.app`，不是 Roaming 本身。
  const win = normalized.match(/^(.*?)[\\/]AppData[\\/]Roaming(?:[\\/].*)?$/i);
  if (win?.[1]) return win[1];
  const linux = normalized.match(/^(.*?)[\\/]\.config(?:[\\/].*)?$/i);
  if (linux?.[1]) return linux[1];
  return normalized;
}

export function dshProfilePath(home: string): string {
  return `${home.replace(/[\\/]+$/, "")}/.dsh/profiles/desktop`;
}

/** 简单的 semver 比较；只处理数字段 + 可选 prerelease（够 npm 插件用）。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split("-")[0].split(".").map((x) => Number(x) || 0);
  const pb = b.replace(/^v/, "").split("-")[0].split(".").map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  const preA = a.includes("-");
  const preB = b.includes("-");
  if (preA !== preB) return preA ? -1 : 1;
  return 0;
}

/** DSH profile 的依赖来源分类：registry 之外的类型不做 view/add。 */
export function dependencySource(spec: string): DshDependencySource {
  const s = String(spec ?? "").trim();
  if (
    /^(link|file|workspace|portal):/i.test(s) ||
    /^\.{0,2}[\\/]/.test(s) ||
    /^[a-zA-Z]:[\\/]/.test(s) ||
    /^~[\\/]/.test(s)
  ) {
    return "local";
  }
  if (
    /^(git\+|git:|https?:|github:|gitlab:|bitbucket:)/i.test(s) ||
    /\.(tgz|tar\.gz)$/i.test(s)
  ) {
    return "other";
  }
  return "registry";
}

/** 从 `.modules.yaml` 的 `packageManager: pnpm@11.28.5` 读取 profile 期望的 pnpm 版本。 */
export function requiredPnpmVersion(modulesYaml: string): string | null {
  const m = /^\s*packageManager:\s*pnpm@([^\s#]+)/m.exec(modulesYaml ?? "");
  return m?.[1] ?? null;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const SAFE_PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SAFE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

interface DshPnpmRuntime {
  runtime: string;
  nodePath: string;
  pnpmPath: string;
  pnpmVersion: string;
  nodeVersion: string;
}

interface DshPackageManager {
  /** 已加好引号的 shell 前缀（PowerShell 的 & 调用方式） */
  prefix: string;
  version: string;
  description: string;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return await exists(path);
  } catch {
    return false;
  }
}

async function firstExisting(paths: string[]): Promise<string | null> {
  for (const p of paths) {
    if (await fileExists(p)) return p;
  }
  return null;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/**
 * 找到 DSH profile 应使用的 pnpm。
 *
 * 优先用 DSH 自己运行时目录里的 pnpm + node（`~/.dsh/dsh-runtimes/<runtime>/dependencies/`），
 * 并按 `.modules.yaml` 的 `packageManager: pnpm@x.y.z` 优先选版本一致的运行时；
 * 没有运行时目录时才尝试 PATH 里的 `pnpm`。绝不使用 npm。
 */
async function resolveDshPackageManager(
  profile: string,
  home: string,
): Promise<DshPackageManager | null> {
  const required = requiredPnpmVersion((await readText(`${profile}/node_modules/.modules.yaml`)) ?? "");
  const runtimeRoot = `${home.replace(/[\\/]+$/, "")}/.dsh/dsh-runtimes`;

  let entries: Array<{ name: string; path: string; isDirectory: boolean }> = [];
  try {
    entries = await listDirectory(runtimeRoot);
  } catch {
    entries = [];
  }

  const runtimes: DshPnpmRuntime[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    const dir = entry.path || `${runtimeRoot}/${entry.name}`;
    const raw = await readText(`${dir}/runtime.json`);
    if (!raw) continue;
    let meta: { pnpm?: unknown; node?: unknown };
    try {
      meta = JSON.parse(raw);
    } catch {
      continue;
    }
    const pnpmVersion = typeof meta.pnpm === "string" ? meta.pnpm : "";
    const nodeVersion = typeof meta.node === "string" ? meta.node : "";
    const pnpmPath = await firstExisting([
      `${dir}/dependencies/pnpm/bin/pnpm.cjs`,
      `${dir}/dependencies/pnpm/bin/pnpm.mjs`,
    ]);
    const nodePath = await firstExisting([
      `${dir}/dependencies/node/bin/node.exe`,
      `${dir}/dependencies/node/bin/node`,
    ]);
    if (!pnpmPath || !nodePath) continue;
    runtimes.push({
      runtime: entry.name,
      nodePath,
      pnpmPath,
      pnpmVersion,
      nodeVersion,
    });
  }

  runtimes.sort((a, b) => {
    const aMatch = required && a.pnpmVersion === required ? 1 : 0;
    const bMatch = required && b.pnpmVersion === required ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    const nodeCmp = compareVersions(b.nodeVersion || "0.0.0", a.nodeVersion || "0.0.0");
    if (nodeCmp !== 0) return nodeCmp;
    return a.runtime.localeCompare(b.runtime);
  });

  const chosen = runtimes[0];
  if (chosen) {
    return {
      prefix: `& ${psQuote(chosen.nodePath)} ${psQuote(chosen.pnpmPath)}`,
      version: chosen.pnpmVersion,
      description: `pnpm ${chosen.pnpmVersion}（${chosen.runtime}）`,
    };
  }

  /* 没找到 DSH 运行时时的兜底：只在 PATH 里确实有可用的 pnpm 才用；仍然绝不退回 npm。 */
  try {
    const r = await executeCommand("pnpm --version", profile, 15_000);
    const v = (r.stdout || "").trim().split(/\r?\n/).pop()?.trim() ?? "";
    if (r.exitCode === 0 && /^\d+\.\d+\.\d+/.test(v)) {
      return { prefix: "pnpm", version: v, description: "pnpm（PATH）" };
    }
  } catch {
    /* fall through */
  }
  return null;
}

function disabledSet(): Set<string> {
  try {
    const raw = getSettingJSON<string[] | null>(DISABLED_KEY, null);
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function isExternalPluginEnabled(name: string): boolean {
  return !disabledSet().has(name);
}

export function setExternalPluginEnabled(name: string, enabled: boolean): void {
  const set = disabledSet();
  if (enabled) set.delete(name);
  else set.add(name);
  setSettingJSON(DISABLED_KEY, [...set]);
}

interface DshProfilePackage {
  dependencies?: Record<string, string>;
}

async function profileDependencies(profile: string): Promise<Record<string, string>> {
  const raw = await readText(`${profile}/package.json`);
  if (!raw) return {};
  try {
    const json = JSON.parse(raw) as DshProfilePackage;
    return json.dependencies && typeof json.dependencies === "object" ? json.dependencies : {};
  } catch {
    return {};
  }
}

async function readInstalledVersion(profile: string, name: string): Promise<string | null> {
  const raw = await readText(`${profile}/node_modules/${name}/package.json`);
  if (!raw) return null;
  try {
    const json = JSON.parse(raw) as { version?: unknown };
    return typeof json.version === "string" ? json.version : null;
  } catch {
    return null;
  }
}

/** 读取 DSH profile 中已安装的插件（只看 dependencies，不把传递依赖当插件）。 */
export async function readDshInstalledPlugins(): Promise<DshInstalledPlugin[]> {
  try {
    const appData = await getAppDataDir();
    const profile = dshProfilePath(homeFromAppData(appData));
    const deps = await profileDependencies(profile);
    const names = Object.keys(deps).filter((n) => !n.startsWith("@deepseek-ai/") && n !== "dsh-profile-desktop");
    const out: DshInstalledPlugin[] = [];
    for (const name of names) {
      const installedVersion = await readInstalledVersion(profile, name);
      if (!installedVersion) continue;
      out.push({
        name,
        installedVersion,
        latestVersion: null,
        updateAvailable: false,
        path: `${profile}/node_modules/${name}`,
        enabled: isExternalPluginEnabled(name),
        source: dependencySource(deps[name] ?? ""),
      });
    }
    return out;
  } catch (e) {
    return [
      {
        name: "dsh-ops",
        installedVersion: "",
        latestVersion: null,
        updateAvailable: false,
        path: null,
        enabled: isExternalPluginEnabled("dsh-ops"),
        error: e instanceof Error ? e.message : String(e),
      },
    ];
  }
}

async function pnpmViewLatest(
  profile: string,
  manager: DshPackageManager,
  name: string,
): Promise<string | null> {
  if (!SAFE_PACKAGE_NAME.test(name)) return null;
  const r = await executeCommand(`${manager.prefix} view ${psQuote(name)} version --json`, profile, 30_000);
  if (r.exitCode !== 0) return null;
  const value = (r.stdout || "").trim().replace(/^"|"$/g, "");
  return /^\d+\.\d+\.\d+/.test(value) ? value : null;
}

/** 检查所有已安装 DSH 插件的最新版本；pnpm 失败的 registry 插件保留 installedVersion + error。 */
export async function checkDshPluginUpdates(): Promise<DshInstalledPlugin[]> {
  const plugins = await readDshInstalledPlugins();
  const appData = await getAppDataDir();
  const home = homeFromAppData(appData);
  const profile = dshProfilePath(home);
  const hasRegistryPlugin = plugins.some((p) => p.installedVersion && (p.source ?? "registry") === "registry");
  const manager = hasRegistryPlugin ? await resolveDshPackageManager(profile, home) : null;

  for (const p of plugins) {
    /* 本地 link/file、git/tarball 等不是 registry 版本，不能 view；跳过而不是制造假错误。 */
    if ((p.source ?? "registry") !== "registry") {
      p.latestVersion = null;
      p.updateAvailable = false;
      p.error = undefined;
      continue;
    }
    if (!p.installedVersion) continue;
    if (!manager) {
      p.error = NO_PNPM_ERROR;
      continue;
    }
    try {
      const latest = await pnpmViewLatest(profile, manager, p.name);
      p.latestVersion = latest;
      p.updateAvailable = !!latest && compareVersions(latest, p.installedVersion) > 0;
      p.error = latest ? undefined : "pnpm view 失败或未返回版本";
    } catch (e) {
      p.error = e instanceof Error ? e.message : String(e);
    }
  }
  return plugins;
}

/** 升级一个已安装的 registry 插件到 latest，并回读版本确认；不会改变停用状态。 */
export async function upgradeDshPlugin(
  name: string,
  latestVersion?: string | null,
): Promise<{ ok: boolean; from: string; to: string; error?: string }> {
  const plugins = await readDshInstalledPlugins();
  const before = plugins.find((p) => p.name === name)?.installedVersion ?? "";
  const appData = await getAppDataDir();
  const home = homeFromAppData(appData);
  const profile = dshProfilePath(home);
  const deps = await profileDependencies(profile);
  const source = dependencySource(deps[name] ?? "");

  if (source !== "registry") {
    return {
      ok: false,
      from: before,
      to: before,
      error:
        source === "local"
          ? `${name} 是本地/link 依赖，没有可升级的 registry 版本`
          : `${name} 不是 registry 依赖，不能按 npm 版本升级`,
    };
  }
  if (!SAFE_PACKAGE_NAME.test(name)) {
    return { ok: false, from: before, to: before, error: `非法包名：${name}` };
  }

  const manager = await resolveDshPackageManager(profile, home);
  if (!manager) {
    return { ok: false, from: before, to: before, error: NO_PNPM_ERROR };
  }

  const version =
    latestVersion && SAFE_VERSION.test(String(latestVersion).trim())
      ? String(latestVersion).trim()
      : "latest";
  const spec = `${name}@${version}`;
  try {
    const r = await executeCommand(`${manager.prefix} add ${psQuote(spec)} --no-color`, profile, 180_000);
    if (r.exitCode !== 0) {
      return {
        ok: false,
        from: before,
        to: before,
        error: (r.stderr || r.stdout || "pnpm add 失败").trim().slice(-800),
      };
    }
    const after = (await readInstalledVersion(profile, name)) ?? "";
    return { ok: !!after && after !== before, from: before, to: after };
  } catch (e) {
    return { ok: false, from: before, to: before, error: e instanceof Error ? e.message : String(e) };
  }
}
