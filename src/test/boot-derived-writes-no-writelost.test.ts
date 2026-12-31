/**
 * **启动期派生写入不许变成 `WRITE_LOST`**（2026-12-14，真机 5M 冷库取证）。
 *
 * ## 守的缺陷
 *
 * 5M 冷库冷启动，`<数据根>/.codem/logs/storage-errors.jsonl` 在进程启动后 +1.13s / +3.19s 各记一条：
 *
 * ```text
 * WRITE_LOST scope=settings.setSetting "写入未被接受且不会重试（本进程没有可用的存储端口，本次改动未保存）"
 * ```
 *
 * 而存储端口要到约 +14.6s 才注册（`App.tsx` 的 `ensureStoragePortRegistered()`）。
 * 排查结论（离线探针 `_probe-derived-writes` 逐个调用启动期入口取证）：
 * 这段时间里会真的写出设置的，全是**派生/生成型**写入 —— 用户没有做任何动作：
 *
 * | 入口 | 写的键 | 为什么算派生 |
 * |---|---|---|
 * | `sync-engine.ts::getDeviceId()` | `codem-device-id` | 第一次用到时生成的设备 id（丢了可再生） |
 * | `session-read-state.ts::ensureReadStateInitialized()` | 已读水位 + `codem-session-read-initialized` | 由"此刻的会话列表"算出来的一次性迁移 |
 * | `session/preferences.ts::loadDisabledPlugins()` | `codem-disabled-plugins` | 把 localStorage 镜像搬进 DB 的一次性迁移 / 首次播种 |
 *
 * ## 修法与**没有**动的东西
 *
 * 派生写入改走 `setSettingWhenPortReady()`：端口不在就攒着，端口注册那一刻一次落盘。
 * `setSetting()` 本身**一个字都没放松** —— 用户真的改了设置而端口又不在时，那条
 * `WRITE_LOST` 必须照旧报出来（W-3 就是这条的反向对照）。
 *
 * ## 判据
 * | # | 行为 |
 * |---|---|
 * | W-1 | 端口未注册时调用三个派生入口 ⇒ `settings.setSetting` 上报 **0 条**（红：修复前 4 条） |
 * | W-2 | 端口注册后 ⇒ 攒下的值**真的落盘**，且设备 id 与未注册时返回的**是同一个** |
 * | W-3 | 反向对照：端口未注册时**用户显式** `setSetting` ⇒ 仍然报 `WRITE_LOST`（不许弱化） |
 * | W-4 | 已读水位迁移：端口不在时**原地返回 false**（不写、不报）；端口在时照常迁移成功 |
 * | W-5 | 插件禁用列表：端口不在时**只读不写 DB**（镜像照旧可读）；端口在时照旧迁进 DB |
 * | W-6 | 旧版免费模型插件的设置清理**先等存储端口就绪**，再随 migrateFromLocalStorage() 执行（源码顺序，防回退） |
 *
 * W-6 的缺陷形态（2026-12-15 真机 5M 冷库复测，CDP 抓到的键名）：
 * 挂载后立即 `freeModelPlugin.start()` ⇒ `upsertManagedProvider()` 写
 * `codem-settings`（+1.53s WRITE_LOST）→ `registerProviderInEngine()` 调
 * `getLLMEngine()` 构造 `MemoryService`（同时打出 `memory.load` advisory）→
 * `refresh/loadHealth/autoProbe` 写 `codem-free-model-health`（+3.49s WRITE_LOST）。
 * 修法与 Cordis 初始化同一条：在启动钩子里先 await 单飞的
 * `ensureStoragePortRegistered()`（不阻塞界面）。
 *
 * 变异自证（见报告）：
 * - `getDeviceId` 改回"无端口也直接 `setSetting`" ⇒ W-1 红；
 * - `setSetting` 的 `reportWriteNotAccepted` 删掉（弱化）⇒ W-3 红；
 * - `ensureReadStateInitialized` 去掉端口判断 ⇒ W-1 红。
 * - 让启动流程在存储端口就绪前跑迁移 ⇒ W-6 红。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setStoragePort, hasStoragePort } from "../core/storage/port";
import { getSetting, setSetting, __resetDerivedSettingsForTests } from "../core/storage/settings";
import { createFakeStoragePort } from "./fake-storage-port";
import { getPersistFailures } from "../core/storage/persist-failure";

/** 端口未注册时，`settings.setSetting` 的上报条数（= 界面上会弹几次「数据保存失败」） */
function writeLostCount(): number {
  return getPersistFailures().filter((f) => f.area === "settings.setSetting").length;
}

function resetAll(): void {
  setStoragePort(null);
  __resetDerivedSettingsForTests();
}

afterEach(resetAll);

describe("启动期派生写入（端口未注册窗口）", () => {
  /**
   * ⚠️ W-3 刻意排在**第一个**：它统计的是"该区域新增的上报条数"，
   * 若前面的用例已经在这个区域报过一条（同区域去重窗口内），delta 会变成 0 而假绿。
   * 排第一 + 显式基线断言，保证它测的永远是"这一次显式写入有没有被报出来"。
   */
  it("W-3（反向对照）: 端口未注册时**用户显式**改设置仍然必须报 WRITE_LOST", () => {
    resetAll();
    const before = writeLostCount();
    expect(before, "基线必须是干净的（本用例排第一，见上面说明）").toBe(0);
    setSetting("codem-theme", "dark");
    expect(
      writeLostCount() - before,
      "这条是硬要求：用户改的设置确实没保存，必须让用户看见（不许为了消噪把它压掉）",
    ).toBe(1);
  });

  it("W-1: 三个派生入口在无端口时一次都不写设置 ⇒ 0 条 WRITE_LOST", async () => {
    resetAll();
    expect(hasStoragePort(), "前置条件：端口必须未注册").toBe(false);
    const before = writeLostCount();

    const sync = await import("../core/storage/sync-engine");
    const first = sync.getDeviceId();

    const readState = await import("../core/session/session-read-state");
    const migrated = readState.ensureReadStateInitialized([
      { id: "s-1", messageCount: 5 },
      { id: "s-2", messageCount: 7 },
    ]);

    const prefs = await import("../core/session/preferences");
    const state = prefs.loadDisabledPlugins();

    expect(
      writeLostCount() - before,
      "端口未注册时这些**派生**写入不该尝试写盘（真机就是它们在 +1.13s/+3.19s 弹出「数据保存失败」）",
    ).toBe(0);
    expect(first).toMatch(/^dev_/);
    expect(migrated, "无端口时 = 本次没迁移（下一次启动会重做）").toBe(false);
    expect(Array.isArray(state.list), "读语义不变：仍然给出可用答案").toBe(true);
  });

  it("W-2: 端口注册后攒下的派生值真的落盘，且设备 id 与之前返回的是同一个", async () => {
    resetAll();
    const sync = await import("../core/storage/sync-engine");
    const generated = sync.getDeviceId();
    expect(getSetting("codem-device-id"), "前置条件：未注册端口时读不到").toBeNull();

    // 真机上端口注册发生在 `App.tsx` 的 await 之后；这里直接注册一个可用端口
    setStoragePort(createFakeStoragePort());

    expect(getSetting("codem-device-id"), "端口注册那一刻必须把攒着的值落下").toBe(generated);
    expect(sync.getDeviceId(), "之后每次读到的是同一个 id（不是新生成）").toBe(generated);
  });

  it("W-4: 已读水位迁移在端口就绪时照旧成功（不许把缺陷修成「永远不迁移」）", async () => {
    resetAll();
    const readState = await import("../core/session/session-read-state");
    setStoragePort(createFakeStoragePort());

    const migrated = readState.ensureReadStateInitialized([{ id: "old-1", messageCount: 657 }]);
    expect(migrated).toBe(true);
    expect(readState.getSessionReadMark("old-1")).toBe(657);
    expect(getSetting("codem-session-read-initialized")).toBe("1");
    expect(
      readState.ensureReadStateInitialized([{ id: "old-2", messageCount: 10 }]),
      "只迁移一次（标记已落库）",
    ).toBe(false);
  });

  it("W-5: 插件禁用列表在端口就绪时照旧迁进 DB；未注册时只读不写", async () => {
    resetAll();
    const prefs = await import("../core/session/preferences");

    // ① 端口未注册：镜像值照旧可读，但不写 DB、不报 WRITE_LOST
    localStorage.setItem("codem:disabled-plugins", JSON.stringify(["skill-a"]));
    const before = writeLostCount();
    const offline = prefs.loadDisabledPlugins();
    expect(offline.list).toEqual(["skill-a"]);
    expect(writeLostCount() - before).toBe(0);
    expect(getSetting("codem-disabled-plugins"), "未注册端口时读不到（也就没写成）").toBeNull();

    // ② 端口注册后：照旧迁进 DB
    setStoragePort(createFakeStoragePort());
    const online = prefs.loadDisabledPlugins();
    expect(online.list).toEqual(["skill-a"]);
    expect(getSetting("codem-disabled-plugins"), "端口就绪后必须落库").not.toBeNull();
  });

  it("W-6: 旧版免费模型插件的设置清理必须在存储端口就绪之后通过 migrateFromLocalStorage() 执行", () => {
    const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
    const migration = readFileSync(join(__dirname, "..", "core", "storage", "migration.ts"), "utf8");
    const migrateIdx = app.indexOf("await migrateFromLocalStorage()");
    expect(migrateIdx, "找不到启动迁移调用（判据锚点过期）").toBeGreaterThan(-1);
    const waitIdx = app.lastIndexOf("await ensureStoragePortRegistered()", migrateIdx);
    expect(waitIdx, "必须先等待存储端口注册完成，再执行清理迁移（否则写 codem-settings 会 WRITE_LOST）").toBeGreaterThan(-1);
    expect(waitIdx, "端口等待必须**先于** migrateFromLocalStorage()").toBeLessThan(migrateIdx);
    expect(migration, "启动迁移必须调用旧免费模型插件的设置清理").toContain("migrateRemovedFreeModelPlugin()");
  });
});
