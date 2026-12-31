/**
 * 一次性清理已移除的 Our Free Model（免费模型插件）。
 *
 * 新版本不再内置、不再启动该插件；但升级用户可能还留着：
 * - `<appData>/extensions/our-free-model`（数据 / 运行时 / 日志）；
 * - 仍在运行的旧 Node 进程（由 Rust 清理命令按锁文件与命令行确认后结束）；
 * - 旧安装目录里随包带的 `resources/ofm` 与 `resources/node`；
 * - `codem-settings` 中标记为 `free-model-plugin` 的供应商与当前选中的免费模型；
 * - `codem-dynamic-models["free-model"]`、`codem-free-model-health` 与插件开关设置；
 * - 模型配置方案（`codem-model-profiles`）里指向免费模型的槽位。
 *
 * 清理是幂等的：没有旧数据时不写任何东西；清理失败也不会阻断启动，但会如实留下警告。
 */
import { getSetting, getSettingJSON, removeSetting, setSettingJSON } from "./settings";
import { reportAdvisory } from "./persist-failure";

const FREE_MODEL_PROVIDER_ID = "free-model";
const FREE_MODEL_PROVIDER_TAG = "free-model-plugin";
const PLUGIN_SETTING_KEYS = ["codem-free-model-plugin", "codem-free-model-health"];

export interface LegacyFreeModelCleanupReport {
  killedPid?: number | null;
  extensionRemoved?: boolean;
  bundledResourcesRemoved?: boolean;
  errors?: string[];
}

export interface RemovedFreeModelState {
  settings: Record<string, any>;
  dynamicModels: Record<string, any>;
  modelProfiles: any;
  changed: boolean;
  removedProviders: number;
  removedModels: number;
  removedProfileSlots: number;
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isRemovedFreeModelProvider(provider: unknown): boolean {
  if (!isRecord(provider)) return false;
  return (
    provider.id === FREE_MODEL_PROVIDER_ID ||
    provider.managedBy === FREE_MODEL_PROVIDER_TAG ||
    (typeof provider.name === "string" && provider.name.includes("Our Free Model"))
  );
}

/**
 * 纯函数：从已读出的设置中移除免费模型插件留下的一切引用。
 * 调用方负责检测 `changed` 并写回（只读无变更时不要制造一次设置写入）。
 */
export function purgeRemovedFreeModelState(input: {
  settings?: unknown;
  dynamicModels?: unknown;
  modelProfiles?: unknown;
  health?: unknown;
}): RemovedFreeModelState {
  const settings: Record<string, any> = isRecord(input.settings) ? { ...input.settings } : {};
  const dynamicModels: Record<string, any> = isRecord(input.dynamicModels) ? { ...input.dynamicModels } : {};
  let modelProfiles: any = isRecord(input.modelProfiles) ? input.modelProfiles : null;
  let changed = false;
  let removedProviders = 0;
  let removedModels = 0;
  let removedProfileSlots = 0;

  /** 收集免费模型 id 的所有可证明来源（动态模型缓存 / 健康缓存 / 配置方案）。 */
  const removedModelIds = new Set<string>();
  const dynamicFree = dynamicModels[FREE_MODEL_PROVIDER_ID];
  if (Array.isArray(dynamicFree)) {
    for (const m of dynamicFree) {
      if (isRecord(m) && typeof m.id === "string" && m.id) removedModelIds.add(m.id);
    }
    delete dynamicModels[FREE_MODEL_PROVIDER_ID];
    removedModels = dynamicFree.length;
    changed = true;
  }
  if (isRecord(input.health)) {
    for (const id of Object.keys(input.health)) {
      if (id) removedModelIds.add(id);
    }
  }
  if (isRecord(input.modelProfiles) && Array.isArray(input.modelProfiles.profiles)) {
    for (const profile of input.modelProfiles.profiles) {
      if (!isRecord(profile) || !isRecord(profile.slots)) continue;
      for (const slot of Object.values(profile.slots)) {
        if (
          isRecord(slot) &&
          slot.provider === FREE_MODEL_PROVIDER_ID &&
          typeof slot.model === "string" &&
          slot.model
        ) {
          removedModelIds.add(slot.model);
        }
      }
    }
  }

  if (Array.isArray(settings.providers)) {
    const kept = settings.providers.filter((p: unknown) => !isRemovedFreeModelProvider(p));
    removedProviders = settings.providers.length - kept.length;
    if (removedProviders > 0) {
      settings.providers = kept;
      changed = true;
    }
  }
  const selectedProviderRemoved = settings.provider === FREE_MODEL_PROVIDER_ID;
  if (selectedProviderRemoved) {
    delete settings.provider;
    changed = true;
  }
  if (
    typeof settings.model === "string" &&
    (selectedProviderRemoved || removedModelIds.has(settings.model))
  ) {
    delete settings.model;
    changed = true;
  }

  if (modelProfiles && Array.isArray(modelProfiles.profiles)) {
    let profilesChanged = false;
    const profiles = modelProfiles.profiles.map((profile: unknown) => {
      if (!isRecord(profile) || !isRecord(profile.slots)) return profile;
      const slots: Record<string, any> = { ...profile.slots };
      let slotChanged = false;
      for (const [slotName, slot] of Object.entries(slots)) {
        if (
          isRecord(slot) &&
          (slot.provider === FREE_MODEL_PROVIDER_ID ||
            (typeof slot.model === "string" && removedModelIds.has(slot.model)))
        ) {
          delete slots[slotName];
          slotChanged = true;
          removedProfileSlots++;
        }
      }
      if (!slotChanged) return profile;
      profilesChanged = true;
      return { ...profile, slots };
    });
    if (profilesChanged) {
      modelProfiles = { ...modelProfiles, profiles };
      changed = true;
    }
  }

  return {
    settings,
    dynamicModels,
    modelProfiles,
    changed,
    removedProviders,
    removedModels,
    removedProfileSlots,
  };
}

async function cleanupLegacyFreeModelFiles(): Promise<LegacyFreeModelCleanupReport | null> {
  const invoke =
    typeof window !== "undefined" ? (window as any).__TAURI__?.core?.invoke : undefined;
  if (typeof invoke !== "function") return null;
  try {
    return (await invoke("cleanup_legacy_free_model_plugin")) ?? null;
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : String(e)] };
  }
}

/**
 * 启动迁移入口：先停掉旧插件进程并删除旧文件，再清掉设置里的插件状态。
 * 文件清理失败不会阻止设置清理；两者失败都只留告警，不阻断启动。
 */
export async function migrateRemovedFreeModelPlugin(): Promise<{
  changed: boolean;
  cleanup: LegacyFreeModelCleanupReport | null;
}> {
  const cleanup = await cleanupLegacyFreeModelFiles();
  if (cleanup?.errors?.length) {
    reportAdvisory("legacyFreeModel.cleanup", cleanup.errors.join("；"), {
      title: "旧版免费模型插件未能完全删除",
      nextStep: "重启 Codem 后会再次尝试自动清理；若仍失败，请检查该目录是否被其他程序占用。",
    });
  }

  const settingsRaw = getSettingJSON<unknown>("codem-settings", {});
  const dynamicRaw = getSettingJSON<unknown>("codem-dynamic-models", {});
  const profilesRaw = getSettingJSON<unknown>("codem-model-profiles", null);
  const healthRaw = getSettingJSON<unknown>("codem-free-model-health", null);
  const purged = purgeRemovedFreeModelState({
    settings: settingsRaw,
    dynamicModels: dynamicRaw,
    modelProfiles: profilesRaw,
    health: healthRaw,
  });

  if (purged.changed) {
    setSettingJSON("codem-settings", purged.settings);
    setSettingJSON("codem-dynamic-models", purged.dynamicModels);
    if (purged.modelProfiles) setSettingJSON("codem-model-profiles", purged.modelProfiles);
    console.log(
      `[Migration] 已移除旧版免费模型插件状态：供应商 ${purged.removedProviders} 个、模型 ${purged.removedModels} 个、配置方案槽位 ${purged.removedProfileSlots} 个`,
    );
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("codem-settings-changed"));
    }
  }

  let removedKeys = false;
  for (const key of PLUGIN_SETTING_KEYS) {
    if (getSetting(key) !== null) {
      removeSetting(key);
      removedKeys = true;
    }
  }
  try {
    if (typeof localStorage !== "undefined") {
      for (const key of [...PLUGIN_SETTING_KEYS, "mimo-free-model-plugin", "mimo-free-model-health"]) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    /* localStorage 不可用不影响主清理 */
  }

  return { changed: purged.changed || removedKeys, cleanup };
}
