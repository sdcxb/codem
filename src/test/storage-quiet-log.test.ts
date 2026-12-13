/**
 * 存储错误 UX：**安静落盘 + 指纹去重 + 只提示可操作/丢失的那一类**（P0 修复后的判据）。
 *
 * ## 现场
 *
 * 用户原话：存储错误"频繁、打断、并且没有任何可执行动作"。上一版把
 * `reportWriteNotAccepted`（约 30 个调用点）整类抑制成"只进日志"——
 * 但审计发现：`domainWrite` 返回 false 的那条路**不是 deferred**，
 * 是"没排队、也不会重放"的**写丢失**。抑制它 = 把真实数据丢失藏起来。
 *
 * ## 判据要钉住的事
 *
 * 1. **写丢失必须可见**：1 条界面提示 + 1 行 JSONL（`code=WRITE_LOST, retryable=false`）；
 * 2. **deferred/重试类只进日志**：0 条界面提示，日志 `retryable=true`；
 * 3. **100 次同一错误（跨多个 400ms 刷新）⇒ 1 行 count=100，没有 windowCount=0 重复**；
 * 4. **App 去重不是终身**：10 分钟窗口外再次提示；用户关掉后下一次复发再提示一次；
 *    横幅还在时重复只更新计数；
 * 5. **落点跟随上下文**：A→B 换项目、关闭项目后回退 appData，日志行反映**当前**项目/会话；
 * 6. **落盘通道健壮**：追加失败不覆盖已有文件、不永久关闭、不递归上报、flushedCount 只在成功后推进。
 *
 * 变异自证：把 `reportWriteNotAccepted` 改回 `new Error("端口…未接手")` ⇒ SQL-13 红；
 * 把 flush 改回"每次刷新都写" ⇒ SQL-15 的行数从 1 变多。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const fileWrites = vi.hoisted(() => [] as Array<{ path: string; content: string }>);
const fsState = vi.hoisted(() => ({
  exists: false,
  appendFail: false,
  writeFail: false,
  writeCalls: 0,
}));

vi.mock("../core/file-api", () => ({
  appendFile: async (path: string, content: string) => {
    if (fsState.appendFail) throw new Error("EACCES: permission denied");
    fsState.exists = true;
    fileWrites.push({ path, content });
  },
  writeFile: async (path: string, content: string) => {
    fsState.writeCalls += 1;
    if (fsState.writeFail) throw new Error("EACCES: permission denied");
    fsState.exists = true;
    fileWrites.push({ path, content });
  },
  exists: async () => fsState.exists,
  getAppDataDir: async () => "C:\\appdata\\com.codem.app",
}));

import {
  reportPersistFailure,
  reportActionFailure,
  reportAdvisory,
  withdrawFailure,
  getPersistFailures,
  hasPersistFailures,
  resetPersistFailures,
  setPersistFailureListener,
  type PersistFailureDetail,
} from "../core/storage/persist-failure";
import { reportWriteNotAccepted } from "../core/storage/domain-store";
import { decidePersistAlertPresentation } from "../core/storage/persist-alert-gate";
import {
  STORAGE_UNAVAILABLE_EVENT,
  notifyStorageUnavailable,
  resetStorageUnavailableNotifiedForTest,
} from "../core/storage/health";
import {
  StorageError,
  classifyStorageFailure,
  clearQuietStorageLogContext,
  configureQuietStoragePolicyForTest,
  flushQuietStorageLog,
  getQuietStorageFailures,
  getQuietStorageLogLineCount,
  getQuietStorageLogPath,
  getQuietStorageSinkState,
  isStorageFailureScope,
  noteStorageFailure,
  normalizeStorageMessage,
  resetQuietStorageLog,
  resolveQuietStorageLogPath,
  setQuietStorageLogContext,
  setQuietStorageLogFilePathForTest,
  storageFailureFingerprint,
} from "../core/storage/quiet-log";
import { setStoragePort } from "../core/storage/port";

/** 捕获界面真正收到的 detail（与 App 监听器同一个来源） */
function captureDetails(): PersistFailureDetail[] {
  const seen: PersistFailureDetail[] = [];
  window.addEventListener("codem:persist-failed", ((ev: Event) => {
    seen.push((ev as CustomEvent).detail as PersistFailureDetail);
  }) as EventListener);
  return seen;
}

/** 界面**会弹**的那些（`notify === false` 的在 App 里被丢弃/只更新已有横幅） */
function surfaced(details: PersistFailureDetail[]): PersistFailureDetail[] {
  return details.filter((d) => d.notify !== false);
}

/** 落盘行数（按换行数，跨多次 append） */
function loggedLines(): number {
  return fileWrites.reduce((n, w) => n + (w.content.match(/\n/g)?.length ?? 0), 0);
}

/** 最后一条落盘记录（JSONL 解析） */
function lastLine(): Record<string, any> | null {
  const all = fileWrites.flatMap((w) => w.content.split("\n").filter(Boolean));
  if (all.length === 0) return null;
  return JSON.parse(all[all.length - 1]);
}

/** 全部落盘记录（JSONL 解析） */
function allLines(): Array<Record<string, any>> {
  return fileWrites.flatMap((w) => w.content.split("\n").filter(Boolean)).map((line) => JSON.parse(line));
}

beforeEach(() => {
  resetPersistFailures();
  resetQuietStorageLog();
  resetStorageUnavailableNotifiedForTest();
  setPersistFailureListener(null);
  setQuietStorageLogFilePathForTest("C:\\ws\\.codem\\logs\\storage-errors.jsonl");
  fileWrites.length = 0;
  fsState.exists = false;
  fsState.appendFail = false;
  fsState.writeFail = false;
  fsState.writeCalls = 0;
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  resetQuietStorageLog();
});

describe("SQL：同一错误 100 次 ⇒ 1 条界面提示 + 1 行聚合日志", () => {
  it("SQL-1：可操作错误 100 次只提示一次，日志只有 1 行且 count=100", async () => {
    const details = captureDetails();

    for (let i = 0; i < 100; i++) {
      reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left on device"));
    }
    await flushQuietStorageLog();

    expect(surfaced(details), "100 次同一错误只许弹 1 次").toHaveLength(1);
    const [record] = getQuietStorageFailures();
    expect(record.count, "聚合计数必须保留全部 100 次（不是丢掉 99 次）").toBe(100);
    expect(record.code).toBe("DISK_FULL");
    expect(record.retryable, "磁盘满不会自己好，不是可重试").toBe(false);
    expect(getQuietStorageLogLineCount(), "一次刷新同一指纹只写 1 行").toBe(1);
    expect(loggedLines(), "文件里也只有 1 行").toBe(1);
    expect(lastLine()).toMatchObject({ event: "storage-error", code: "DISK_FULL", count: 100, retryable: false });
  });

  it("SQL-2：写丢失（domainWrite 没接手、也不会重试）⇒ 1 条界面提示 + 1 行 WRITE_LOST", async () => {
    const details = captureDetails();

    for (let i = 0; i < 100; i++) {
      reportWriteNotAccepted("notebook.create", "笔记本未保存");
    }
    await flushQuietStorageLog();

    expect(surfaced(details), "写丢失必须让用户看见一次（不是 100 次，也不是 0 次）").toHaveLength(1);
    const [record] = getQuietStorageFailures();
    expect(record.count).toBe(100);
    expect(record.code).toBe("WRITE_LOST");
    expect(record.retryable).toBe(false);
    expect(getQuietStorageLogLineCount()).toBe(1);
    expect(lastLine()).toMatchObject({ code: "WRITE_LOST", count: 100, retryable: false, notified: true });
  });

  it("SQL-3：不同指纹各自独立（同一区域下的两种错误不互相吞掉）", async () => {
    const details = captureDetails();

    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left on device"));
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    await flushQuietStorageLog();

    const records = getQuietStorageFailures();
    expect(records.map((r) => r.code).sort()).toEqual(["DISK_FULL", "PERMISSION_DENIED"]);
    expect(records.every((r) => r.count === 1)).toBe(true);
    expect(surfaced(details), "两种可操作错误各自提示一次").toHaveLength(2);
    expect(loggedLines(), "两个指纹各一行").toBe(2);
  });

  it("SQL-4：指纹对路径/数字/会话 id 稳定（同一种错误永远聚合到一起）", () => {
    const a = storageFailureFingerprint(
      "GENERIC",
      "写盘失败：C:\\ws\\sessions\\abc.jsonl 第 1024 行（session 9f8e7d6c5b4a39281706）",
      "store.saveMessages",
    );
    const b = storageFailureFingerprint(
      "GENERIC",
      "写盘失败：C:\\ws\\sessions\\zzz.jsonl 第 7 行（session 1234567890abcdef1234）",
      "store.saveMessages",
    );
    expect(a, "同种类错误必须落到同一个指纹").toBe(b);
    expect(normalizeStorageMessage("第 1024 行")).toBe("第 # 行");
    // 不同 scope / 不同 code 必须分开
    expect(b).not.toBe(storageFailureFingerprint("GENERIC", "写盘失败：第 7 行", "store.updateSession"));
    expect(b).not.toBe(storageFailureFingerprint("DISK_FULL", "写盘失败：第 7 行", "store.saveMessages"));
    // 分类表本身：真实引擎字符串
    expect(classifyStorageFailure("database disk image is malformed").code).toBe("DB_CORRUPT");
    expect(classifyStorageFailure("database disk image is malformed").actionability).toBe("actionable");
    expect(classifyStorageFailure("端口已注册但该域镜像未接手（未就绪 / 未镜像 / 被逐出）")).toMatchObject({
      code: "MIRROR_NOT_READY",
      suppress: true,
    });
  });
});

describe("SQL：分类策略（真实引擎串 + 结构化 code + 不变量）", () => {
  it("SQL-13：真实引擎/系统字符串被正确分类，普通解析错误不被误标成 DB_CORRUPT", () => {
    expect(classifyStorageFailure("database or disk is full").code).toBe("DISK_FULL");
    expect(classifyStorageFailure("attempt to write a readonly database").code).toBe("PERMISSION_DENIED");
    expect(classifyStorageFailure("UNIQUE constraint failed: sessions.id").code).toBe("GENERIC");
    const parse = classifyStorageFailure("Unexpected token < in JSON at position 0");
    expect(parse.code, "普通解析错误不许冒充数据库损坏").not.toBe("DB_CORRUPT");
    expect(parse.code).toBe("GENERIC");

    // 结构化错误码优先于文本
    expect(classifyStorageFailure("something odd", "NOMEM").code).toBe("DISK_FULL");
    expect(classifyStorageFailure("something odd", "SQLITE_READONLY").code).toBe("PERMISSION_DENIED");
    expect(classifyStorageFailure("something odd", "SQLITE_CORRUPT").code).toBe("DB_CORRUPT");
    expect(classifyStorageFailure("something odd", "WRITE_LOST").code).toBe("WRITE_LOST");
    expect(classifyStorageFailure("something odd", "DEFERRED")).toMatchObject({
      code: "MIRROR_NOT_READY",
      actionability: "unactionable",
      retryable: true,
    });
  });

  it("SQL-14：不变量 unactionable ⇒ notify=false；GENERIC 只窗口内提示一次", () => {
    let clock = 1_000_000;
    configureQuietStoragePolicyForTest({ now: () => clock, notifyWindowMs: 10 * 60 * 1000 });
    const details = captureDetails();

    const unavailable = noteStorageFailure({ scope: "memory.load", message: "没有可用的存储端口" });
    expect(unavailable.actionability).toBe("unactionable");
    expect(unavailable.notify, "不可操作 ⇒ 绝不通知（不变量）").toBe(false);

    clock += 1000;
    reportPersistFailure("store.saveMessages", new Error("Unexpected token < in JSON"));
    clock += 1000;
    reportPersistFailure("store.saveMessages", new Error("Unexpected token < in JSON"));
    expect(details.filter((d) => d.notify !== false), "GENERIC 窗口内只提示一次").toHaveLength(1);

    const generic = noteStorageFailure({ scope: "store.saveMessages", message: "Unexpected token < in JSON" });
    expect(generic.code).toBe("GENERIC");
    expect(generic.actionability).toBe("unknown");
    expect(generic.notify, "同一 GENERIC 指纹窗口内不重复提示").toBe(false);

    clock += 11 * 60 * 1000;
    const genericLater = noteStorageFailure({ scope: "store.saveMessages", message: "Unexpected token < in JSON" });
    expect(genericLater.notify, "窗口外 GENERIC 仍然允许提示（不许把真失败藏掉）").toBe(true);
  });
});

describe("SQL：deferred / 写丢失的分流", () => {
  it("SQL-16：deferred（已排队、会重放）⇒ 0 条界面提示，日志 retryable=true", async () => {
    const details = captureDetails();
    reportPersistFailure("domain.writeDeferred", new Error("写入已排队（deferred），镜像就绪后重放"));
    await flushQuietStorageLog();

    expect(surfaced(details), "deferred 会自己重试 ⇒ 不许打断用户").toHaveLength(0);
    expect(lastLine()).toMatchObject({ code: "MIRROR_NOT_READY", retryable: true });
    expect(lastLine()).not.toHaveProperty("notified");
  });

  it("SQL-17：结构化 StorageError（NOMEM/readonly）走可操作分支,并带 nextStep", () => {
    const details = captureDetails();
    reportPersistFailure("store.saveMessages", new StorageError("NOMEM", "disk unavailable"));
    reportPersistFailure("settings.setSetting", new StorageError("SQLITE_READONLY", "readonly db"));
    const [a, b] = details;
    expect(a.code).toBe("DISK_FULL");
    expect(a.consequence).toMatch(/磁盘/);
    expect(b.code).toBe("PERMISSION_DENIED");
    expect(b.consequence).toMatch(/权限/);
  });
});

describe("SQL：跨多次刷新聚合（不是每次刷新一行）", () => {
  it("SQL-15：100 次相同错误分布到多个 400ms 刷新 ⇒ 1 行 count=100，无 windowCount=0", async () => {
    vi.useFakeTimers();
    let clock = 5_000_000;
    configureQuietStoragePolicyForTest({ now: () => clock, notifyWindowMs: 10 * 60 * 1000 });
    resetQuietStorageLog();
    configureQuietStoragePolicyForTest({ now: () => clock, notifyWindowMs: 10 * 60 * 1000 });
    setQuietStorageLogFilePathForTest("C:\\ws\\.codem\\logs\\storage-errors.jsonl");

    for (let i = 0; i < 100; i++) {
      reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
      clock += 40;
      await vi.advanceTimersByTimeAsync(40);
    }
    // 突发结束后安静窗口过去，才落盘
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(loggedLines(), "跨多个 400ms 刷新仍只写 1 行").toBe(1);
    const line = lastLine()!;
    expect(line).toMatchObject({ code: "PERMISSION_DENIED", count: 100 });
    expect(line.windowCount, "windowCount 必须等于本次新增，不能是 0 的重复行").toBe(100);
  });
});

describe("SQL：只提示可操作/丢失的那一类 + 带下一步", () => {
  it("SQL-5：磁盘满/权限/丢失给出 nextStep；deferred 没有 nextStep", () => {
    const details = captureDetails();
    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left on device"));
    reportWriteNotAccepted("notebook.create", "笔记本未保存");
    reportPersistFailure("domain.queue", new Error("写入已排队（deferred）"));

    const disk = details.find((d) => d.area === "store.saveMessages")!;
    expect(disk.consequence, "可操作错误必须告诉用户下一步").toMatch(/磁盘/);
    expect(disk.notify).not.toBe(false);

    const lost = details.find((d) => d.area === "notebook.create")!;
    expect(lost.code).toBe("WRITE_LOST");
    expect(lost.notify, "写丢失必须提示").not.toBe(false);
    expect(lost.consequence, "写丢失要给下一步（重试/查日志）").toMatch(/没有.*保存|重试/);

    const deferred = details.find((d) => d.area === "domain.queue")!;
    expect(deferred.notify, "deferred ⇒ 只进日志").toBe(false);
    expect(deferred.consequence).toBeUndefined();
  });

  it("SQL-6：通知窗口内只提示一次，窗口外允许再次提示（错误仍然计数）", async () => {
    let clock = 1_000_000;
    configureQuietStoragePolicyForTest({ now: () => clock, notifyWindowMs: 10 * 60 * 1000 });
    const details = captureDetails();

    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    clock += 60_000; // 1 分钟后：窗口内
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    expect(surfaced(details)).toHaveLength(1);

    clock += 10 * 60 * 1000; // 越过窗口
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    expect(surfaced(details), "窗口外的再次失败应当还能提示").toHaveLength(2);

    await flushQuietStorageLog();
    expect(getQuietStorageFailures()[0].count, "三次都记了账").toBe(3);
    expect(getQuietStorageLogLineCount()).toBe(1);
  });

  it("SQL-7：advisory（自检发现）不受抑制；撤回后复发仍然可见", () => {
    const details = captureDetails();
    reportAdvisory("memory.load", "暂无可用存储，系统会自动重试");
    const d = details[0];
    expect(d.area).toBe("memory.load");
    expect(d.kind).toBe("advisory");
    expect(d.notify, "提醒类不受安静策略影响（它有撤回通道）").not.toBe(false);

    expect(withdrawFailure("memory.load"), "撤回必须成功（横幅会被摘掉）").toBe(true);
    reportAdvisory("memory.load", "暂无可用存储，系统会自动重试");
    expect(details.filter((d) => d.kind === "advisory")).toHaveLength(2);
  });
});

describe("SQL：App 去重不是终身（窗口 / 关掉复发 / 计数）", () => {
  it("SQL-18：11 分钟窗口外 quiet-log 再次放行 ⇒ App 闸门 surface", () => {
    // quiet-log 的窗口结论
    let clock = 2_000_000;
    configureQuietStoragePolicyForTest({ now: () => clock, notifyWindowMs: 10 * 60 * 1000 });
    const first = noteStorageFailure({ scope: "store.saveMessages", message: "ENOSPC: no space left" });
    clock += 11 * 60 * 1000;
    const later = noteStorageFailure({ scope: "store.saveMessages", message: "ENOSPC: no space left" });
    expect(first.notify).toBe(true);
    expect(later.notify, "窗口外 quiet-log 必须再次放行").toBe(true);

    // App 闸门：没有可见横幅 ⇒ surface（而不是被终身 Map 挡掉）
    const gate = decidePersistAlertPresentation({
      notify: later.notify,
      fingerprint: later.fingerprint,
      area: "store.saveMessages",
      visibleAreas: new Set(),
      surfaced: new Set([later.fingerprint]),
      resurfaced: new Set(),
    });
    expect(gate.decision).toBe("surface");
  });

  it("SQL-19：用户关掉后下一次复发再提示一次；此后窗口内不再刷屏", () => {
    const fp = "fp-dismiss";
    const base = {
      notify: false,
      fingerprint: fp,
      area: "store.saveMessages",
      surfaced: new Set([fp]),
    };
    const first = decidePersistAlertPresentation({ ...base, visibleAreas: new Set(), resurfaced: new Set() });
    expect(first.decision, "关掉之后的下一次复发必须重新出现").toBe("surface");
    expect(first.markResurfaced).toBe(true);

    const neverSurfaced = decidePersistAlertPresentation({
      ...base,
      surfaced: new Set(),
      visibleAreas: new Set(),
      resurfaced: new Set(),
    });
    expect(neverSurfaced.decision, "从没提示过 + notify=false ⇒ 只进日志").toBe("drop");

    const again = decidePersistAlertPresentation({
      ...base,
      visibleAreas: new Set(),
      resurfaced: new Set([fp]),
    });
    expect(again.decision, "复发提示过一次后，窗口内不再刷屏").toBe("drop");
  });

  it("SQL-20：横幅还在 ⇒ renew（只更新计数，不叠第二条）", () => {
    const fp = "fp-renew";
    const decision = decidePersistAlertPresentation({
      notify: false,
      fingerprint: fp,
      area: "store.saveMessages",
      visibleAreas: new Set(["store.saveMessages"]),
      surfaced: new Set([fp]),
      resurfaced: new Set(),
    });
    expect(decision.decision).toBe("renew");
  });

  it("SQL-21：App 真的用闸门（不是又抄一张终身 Map）", () => {
    const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
    expect(app, "App 必须使用 decidePersistAlertPresentation").toContain("decidePersistAlertPresentation");
    expect(app).not.toMatch(/if \(reportedPersistAreas\.has\(dedupeKey\)\) return;/);
  });
});

describe("SQL：不许静默数据丢失（失败的可见性契约不变）", () => {
  it("SQL-8：写失败仍然如实返回给调用方，并留在诊断表里", () => {
    const entry = reportPersistFailure("store.saveMessages", new Error("磁盘已满（no space）"), "消息未保存");
    expect(entry.count).toBe(1);
    expect(entry.kind).toBe("persist");
    expect(entry.lastMessage).toMatch(/磁盘已满/);
    expect(hasPersistFailures()).toBe(true);
    const reported = getPersistFailures().find((f) => f.area === "store.saveMessages");
    expect(reported, "诊断表一条不少").toBeTruthy();
    expect(reported!.count).toBe(1);
  });

  it("SQL-9：deferred 也仍然进诊断表与日志（抑制只作用于横幅）", async () => {
    reportPersistFailure("domain.queue", new Error("写入已排队（deferred）"));
    await flushQuietStorageLog();
    expect(getPersistFailures().map((f) => f.area)).toContain("domain.queue");
    expect(getQuietStorageLogLineCount(), "日志一条不少").toBe(1);
  });

  it("SQL-22：session-persist-failed / storage-unavailable 也写 JSONL（且不可用横幅只弹一次）", async () => {
    // ① 存储不可用：运行时真的写一行；横幅事件由闩锁保证**只弹一次**
    let unavailableEvents = 0;
    window.addEventListener(STORAGE_UNAVAILABLE_EVENT, (() => {
      unavailableEvents += 1;
    }) as EventListener);
    notifyStorageUnavailable("存储引擎未能启动", "boom");
    notifyStorageUnavailable("存储引擎未能启动", "boom");
    await flushQuietStorageLog();
    expect(unavailableEvents, "不可操作但终态的横幅只弹一次（闩锁，不是刷屏）").toBe(1);
    expect(lastLine()).toMatchObject({ scope: "storage.unavailable", code: "STORAGE_UNAVAILABLE" });

    // ② 会话创建失败：事件生产者必须同时写日志（源码级钉住，避免"只发事件不落盘"）
    const src = readFileSync(join(__dirname, "..", "core", "store.ts"), "utf8");
    const anchor = src.indexOf('codem:session-persist-failed');
    expect(anchor).toBeGreaterThan(0);
    expect(src.slice(Math.max(0, anchor - 800), anchor), "事件之前必须有 noteStorageFailure").toContain(
      "noteStorageFailure",
    );
  });

  it("SQL-29：四个 void 公共 API 的写丢失都经收口点到达界面（不是只有 error 日志）", () => {
    const details = captureDetails();
    reportWriteNotAccepted("session.create", "会话未保存");
    reportWriteNotAccepted("settings.setSetting", "设置未保存");
    reportWriteNotAccepted("session.delete", "会话未删除");
    reportWriteNotAccepted("project.delete", "项目未删除");

    expect(details, "四次丢失 ⇒ 四条可诊断事件").toHaveLength(4);
    expect(details.every((d) => d.notify !== false), "每一条都必须是可见的写丢失").toBe(true);
    expect(details.map((d) => d.code)).toEqual([
      "WRITE_LOST",
      "WRITE_LOST",
      "WRITE_LOST",
      "WRITE_LOST",
    ]);
  });

  it("SQL-30：deferred 老化放弃 = 写丢失（不是 MIRROR_NOT_READY）", () => {
    const abandoned = classifyStorageFailure(
      "表 sessions 在 15000 ms 内未就绪，本次写放弃（已排队 16000 ms）",
    );
    expect(abandoned.code, "按文本会误判成 MIRROR（所以生产者必须给结构化码）").toBe("MIRROR_NOT_READY");
    expect(classifyStorageFailure("表 sessions 在 15000 ms 内未就绪，本次写放弃", "WRITE_LOST")).toMatchObject({
      code: "WRITE_LOST",
      actionability: "actionable",
      retryable: false,
    });
  });

  it("SQL-23：非存储动作失败不受安静策略影响（行为不变）", async () => {
    const details = captureDetails();
    reportActionFailure("app.forkSession", new Error("fork 失败"));
    expect(details).toHaveLength(1);
    expect(details[0].notify, "非存储面不参与 quiet 策略").toBeUndefined();
    await flushQuietStorageLog();
    expect(loggedLines(), "非存储面不写 storage-errors.jsonl").toBe(0);
  });
});

describe("SQL：日志落点（项目 .codem/logs，退回 appData）", () => {
  it("SQL-10：有工作区 ⇒ <workspace>/.codem/logs/storage-errors.jsonl", async () => {
    resetQuietStorageLog();
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\demo", sessionId: "s-1", projectName: "demo" });
    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left on device"));
    await flushQuietStorageLog();

    expect(getQuietStorageLogPath()).toBe("C:\\projects\\demo\\.codem\\logs\\storage-errors.jsonl");
    expect(fileWrites).toHaveLength(1);
    expect(fileWrites[0].path).toBe("C:\\projects\\demo\\.codem\\logs\\storage-errors.jsonl");
    const line = JSON.parse(fileWrites[0].content.trim());
    expect(line).toMatchObject({ session: "s-1", project: "demo", code: "DISK_FULL", count: 1 });
    expect(typeof line.ts).toBe("string");
    expect(await resolveQuietStorageLogPath()).toBe("C:\\projects\\demo\\.codem\\logs\\storage-errors.jsonl");
  });

  it("SQL-11：没有工作区 ⇒ 退回 appData/.codem/logs/", async () => {
    resetQuietStorageLog();
    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left on device"));
    await flushQuietStorageLog();

    expect(getQuietStorageLogPath()).toBe("C:\\appdata\\com.codem.app\\.codem\\logs\\storage-errors.jsonl");
    expect(fileWrites[0].path).toBe("C:\\appdata\\com.codem.app\\.codem\\logs\\storage-errors.jsonl");
  });

  it("SQL-24：A→B 换项目、关闭项目 ⇒ 落点与日志行跟随当前上下文", async () => {
    resetQuietStorageLog();
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\A", sessionId: "sa", projectName: "A" });
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    await flushQuietStorageLog();
    expect(fileWrites[0].path).toBe("C:\\projects\\A\\.codem\\logs\\storage-errors.jsonl");
    expect(JSON.parse(fileWrites[0].content.trim())).toMatchObject({ project: "A", session: "sa" });

    // A → B（同一 fingerprint 继续聚合）
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\B", sessionId: "sb", projectName: "B" });
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    await flushQuietStorageLog();
    expect(getQuietStorageLogPath()).toBe("C:\\projects\\B\\.codem\\logs\\storage-errors.jsonl");
    expect(fileWrites[fileWrites.length - 1].path).toBe("C:\\projects\\B\\.codem\\logs\\storage-errors.jsonl");
    const bLine = JSON.parse(fileWrites[fileWrites.length - 1].content.trim());
    expect(bLine, "聚合记录必须反映当前项目/会话，而不是首次出现的 A").toMatchObject({
      project: "B",
      session: "sb",
      count: 2,
    });

    // 项目关闭 ⇒ 清空上下文 ⇒ 回退 appData
    clearQuietStorageLogContext();
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    await flushQuietStorageLog();
    expect(getQuietStorageLogPath()).toBe("C:\\appdata\\com.codem.app\\.codem\\logs\\storage-errors.jsonl");
    expect(fileWrites[fileWrites.length - 1].path).toBe(
      "C:\\appdata\\com.codem.app\\.codem\\logs\\storage-errors.jsonl",
    );
  });

  it("SQL-25：空 workspacePath 也作废旧路径（切到全局会话）", async () => {
    resetQuietStorageLog();
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\A", projectName: "A" });
    await resolveQuietStorageLogPath();
    expect(getQuietStorageLogPath()).toBe("C:\\projects\\A\\.codem\\logs\\storage-errors.jsonl");

    setQuietStorageLogContext({ workspacePath: "", projectName: "" });
    expect(getQuietStorageLogPath()).toBeNull();
    expect(await resolveQuietStorageLogPath()).toBe(
      "C:\\appdata\\com.codem.app\\.codem\\logs\\storage-errors.jsonl",
    );
  });
});

describe("SQL：落盘通道健壮性（不覆盖 / 不递归 / 不永久关闭）", () => {
  it("SQL-26：追加失败且文件已存在 ⇒ 绝不用 writeFile 覆盖；恢复后补写且 flushedCount 正确", async () => {
    fsState.exists = true;
    fsState.appendFail = true;
    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left"));
    await flushQuietStorageLog();

    expect(fsState.writeCalls, "文件已存在时 writeFile 会截断日志 ⇒ 一次都不许调").toBe(0);
    expect(loggedLines()).toBe(0);
    expect(getQuietStorageLogLineCount()).toBe(0);
    const record = getQuietStorageFailures()[0];
    expect(record.flushedCount, "写失败绝不能推进 flushedCount").toBe(0);
    expect(getQuietStorageSinkState().appendFailures).toBe(1);
    expect(hasPersistFailures(), "日志写失败不许反向触发上报（防自激）").toBe(true); // 只有业务失败那一条

    // 恢复：审计说"不许永久静默关闭"
    fsState.appendFail = false;
    await flushQuietStorageLog();
    expect(getQuietStorageLogLineCount()).toBe(1);
    const line = lastLine()!;
    expect(line).toMatchObject({ code: "DISK_FULL", count: 1, windowCount: 1 });
    const after = getQuietStorageFailures()[0];
    expect(after.flushedCount, "成功后才推进").toBe(1);
  });

  it("SQL-27：追加与创建都失败也不永久关闭（退避后仍可恢复）", async () => {
    fsState.exists = false;
    fsState.appendFail = true;
    fsState.writeFail = true;
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"));
    await flushQuietStorageLog();
    expect(getQuietStorageLogLineCount()).toBe(0);
    expect(getQuietStorageSinkState().appendFailures).toBeGreaterThanOrEqual(1);

    fsState.appendFail = false;
    fsState.writeFail = false;
    await flushQuietStorageLog();
    expect(getQuietStorageLogLineCount(), "重试成功 ⇒ 不是一次性永久关闭").toBe(1);
    expect(lastLine()).toMatchObject({ count: 1, windowCount: 1 });
  });

  it("SQL-28：行数上限按文件计（换项目重置），flushedCount 不重复", async () => {
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\A" });
    for (let i = 0; i < 3; i++) {
      reportPersistFailure("store.saveMessages", new Error(`EACCES: permission denied (#${i})`));
      await flushQuietStorageLog();
    }
    // 三个指纹（编号被归一化 ⇒ 同一个指纹！）——这里断言的是：换文件后行数从 0 重新计
    const before = getQuietStorageLogLineCount();
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\B" });
    reportPersistFailure("store.saveMessages", new Error("ENOSPC: no space left"));
    await flushQuietStorageLog();
    expect(before).toBeGreaterThan(0);
    expect(getQuietStorageLogLineCount(), "换文件后按新文件重新计数").toBe(1);
    expect(getQuietStorageSinkState().linesWritten).toBe(1);
  });
});

describe("SQL：界面接线（少一处就等于没做）", () => {
  it("SQL-12：App 必须按 notify 闸门 + 按指纹去重（不是按区域/终身）", () => {
    const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
    const anchor = app.indexOf('window.addEventListener("codem:persist-failed"');
    expect(anchor, "找不到 persist-failed 监听器").toBeGreaterThan(0);
    const listener = app.slice(anchor - 3000, anchor);
    expect(listener, "App 必须尊重 notify=false（否则抑制形同虚设）").toContain("notify === false");
    expect(listener, "去重键必须是指纹（区域去重会把另一种错误挡掉）").toContain("detail?.fingerprint");
    expect(app, "App 必须在切项目/会话时把日志落点注入 core").toContain("setQuietStorageLogContext");
    expect(app, "项目关闭/切换时必须清空旧上下文").toContain("clearQuietStorageLogContext");
    expect(app, "首条告警必须用异步解析的最终路径，而不是尚未生成").toContain("resolveQuietStorageLogPath");
  });
});

// ============================================================
// QF-3：一次性写丢失 / 权威日志 / 行数上限
// ============================================================

/** 递归收集 .ts 文件（源码扫描判据用） */
function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(p));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

describe("SQL：一次性写丢失必须可见（QF-3）", () => {
  it("SQL-31：goal.create / inbox.unarchive 的写丢失 ⇒ 各 1 条横幅 + 各 1 行 WRITE_LOST", async () => {
    // 没有存储端口 = domainWrite/domainReadOne 未接手（一次性写，不会重试）
    setStoragePort(null);
    const details = captureDetails();
    const { createGoal } = await import("../core/goal/goal");
    const { InboxStorage } = await import("../core/inbox/inbox-storage");

    createGoal({ sessionId: "s1", title: "目标", status: "pending", priority: "normal" });
    expect(InboxStorage.unarchive("ghost"), "行不存在 ⇒ false（旧实现 UPDATE 影响 0 行）").toBe(false);
    await flushQuietStorageLog();

    const lost = details.filter((d) => d.area === "goal.create" || d.area === "inbox.unarchive");
    expect(lost, "两处一次性写丢失都必须让用户看见一次").toHaveLength(2);
    expect(lost.every((d) => d.code === "WRITE_LOST"), "必须是结构化 WRITE_LOST，不许退化成 GENERIC").toBe(true);
    expect(lost.every((d) => d.notify !== false), "WRITE_LOST 是可操作失败 ⇒ 不许静默").toBe(true);

    expect(loggedLines(), "两条丢失各 1 行 JSONL").toBe(2);
    const lines = allLines();
    expect(lines.map((l) => l.scope).sort()).toEqual(["goal.create", "inbox.unarchive"]);
    expect(lines.every((l) => l.code === "WRITE_LOST" && l.retryable === false)).toBe(true);
    setStoragePort(null);
  });

  it("SQL-32：src/core/storage 的每个上报 area 都被 isStorageFailureScope 覆盖（否则权威日志丢失不可诊断）", () => {
    const dir = join(__dirname, "..", "core", "storage");
    const re = /report(?:PersistFailure|ActionFailure|WriteNotAccepted)\(\s*["']([^"']+)["']/g;
    const missing: string[] = [];
    const seen: string[] = [];
    for (const file of walkTs(dir)) {
      const text = readFileSync(file, "utf8");
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        seen.push(m[1]);
        if (!isStorageFailureScope(m[1])) missing.push(`${file.slice(dir.length + 1)}: ${m[1]}`);
      }
    }
    expect(seen.length, "扫描本身必须真的扫到上报点（防止正则失效后假绿）").toBeGreaterThan(50);
    expect(missing, `这些 area 的失败不会进 storage-errors.jsonl：${missing.join(", ")}`).toEqual([]);
    expect(isStorageFailureScope("sessionLog.appendMessage"), "权威副本写路径必须在名单里").toBe(true);
    expect(isStorageFailureScope("sync.hostAppend"), "远端同步失败也属于存储面").toBe(true);
    expect(isStorageFailureScope("sessionRecovery.restore"), "恢复失败也属于存储面").toBe(true);
    expect(isStorageFailureScope("engine.updateLoopConfig"), "引擎配置落盘也属于存储面").toBe(true);
    expect(isStorageFailureScope("retry.setConfig"), "重试配置落盘也属于存储面").toBe(true);
    expect(isStorageFailureScope("toolCall.persistStart"), "工具调用落盘也属于存储面").toBe(true);
    expect(isStorageFailureScope("executor.flushTurnLog"), "回合定稿落盘也属于存储面").toBe(true);
  });

  it("SQL-32b：sessionLog.appendMessage 的失败落进 JSONL（权威副本丢失可事后查）", async () => {
    const details = captureDetails();
    reportPersistFailure(
      "sessionLog.appendMessage",
      new Error("EIO: i/o error"),
      "会话 s1 的一条消息没有写进权威日志",
    );
    await flushQuietStorageLog();

    expect(details, "权威副本写失败必须可见").toHaveLength(1);
    expect(details[0].notify, "GENERIC 也要提示（宁可多一条，不许藏真失败）").not.toBe(false);
    const line = lastLine()!;
    expect(line.scope).toBe("sessionLog.appendMessage");
    expect(String(line.message)).toContain("EIO");
  });

  it("SQL-33：行数上限 ⇒ 未写记录重新排队（不静默丢）+ 显式诊断，换文件后补写", async () => {
    configureQuietStoragePolicyForTest({ maxLogLines: 1 });
    const details = captureDetails();
    reportPersistFailure("store.saveMessages", new Error("EACCES: permission denied"), "消息未保存");
    reportPersistFailure("settings.setSetting", new Error("ENOSPC: no space left on device"), "设置未保存");
    await flushQuietStorageLog();

    expect(getQuietStorageLogLineCount(), "上限 = 1 行").toBe(1);
    expect(getQuietStorageSinkState().capReached).toBe(true);
    expect(getQuietStorageSinkState().capSkipped, "没写进去的那条必须有诊断计数").toBe(1);
    expect(getQuietStorageSinkState().pending, "没写进去的记录必须留在 pending（不是丢掉）").toBe(1);
    expect(getQuietStorageSinkState().lastError ?? "", "必须留下显式诊断").toContain("上限");
    expect(getQuietStorageFailures(), "两条聚合都还在（计数不丢）").toHaveLength(2);
    expect(details, "两条失败各提示一次（提示与落盘解耦）").toHaveLength(2);

    // 换项目/工作区 ⇒ 新文件、行数上限重置 ⇒ pending 的那条补写
    setQuietStorageLogContext({ workspacePath: "C:\\projects\\B" });
    await flushQuietStorageLog();
    expect(getQuietStorageLogLineCount(), "新文件第一行").toBe(1);
    expect(getQuietStorageSinkState().pending, "补写后 pending 清空").toBe(0);
    expect(allLines().map((l) => l.scope).sort()).toEqual(["settings.setSetting", "store.saveMessages"]);
  });

  it("SQL-34：一次性写丢失的调用点必须给结构化 WRITE_LOST（禁止再传通用『端口未接手』文本）", () => {
    const src = join(__dirname, "..");
    const offenders: string[] = [];
    for (const file of walkTs(src)) {
      if (file.endsWith(join("storage", "persist-failure.ts"))) continue; // 文档里保留旧写法作为解释
      const text = readFileSync(file, "utf8");
      if (/new Error\("端口未接手（该域镜像未注册或未就绪）"\)/.test(text)) offenders.push(file);
      if (/new Error\("端口已注册但该域镜像未接手/.test(text)) offenders.push(file);
    }
    expect(offenders, `这些调用点还会把写丢失交给文案分类（会被误判成可重试）：${offenders.join(", ")}`).toEqual([]);

    for (const rel of [
      ["core", "goal", "goal.ts"],
      ["core", "inbox", "inbox-storage.ts"],
      ["core", "issue", "issue-storage.ts"],
      ["core", "squad", "squad-storage.ts"],
    ]) {
      const text = readFileSync(join(src, ...rel), "utf8");
      expect(text, `${rel.join("/")} 必须用 writeLostError()`).toContain("writeLostError()");
    }
  });
});
