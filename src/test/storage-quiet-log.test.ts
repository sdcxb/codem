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
 * 把 flush 改回"每次刷新都写" ⇒ SQL-15 的行数从 1 变多；
 * 把任一次性写丢失哨兵改回 `new Error("端口未接手…")` ⇒ SQL-34 红（类扫描，不靠两条字面量）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, relative } from "path";
import ts from "typescript";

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

  /**
   * SQL-34（P2-1 加强）：**类扫描**，不是两条字面量。
   *
   * 现场：上一版只钉 `new Error("端口未接手（该域镜像未注册或未就绪）")` 与
   * `new Error("端口已注册但该域镜像未接手…")` 两条**逐字**文本 —— 换个域名的
   * 通用哨兵（`v2Session.save`、`flashcard.review`、`noteVersion.*`、`telemetry.clearAll`）
   * 照样漏过去，而它们都会被 quiet-log 归成可重试的 `MIRROR_NOT_READY` 并抑制。
   *
   * 现在扫 src 下全部 .ts / .tsx（含 `core/llm/tools` 等非 storage 路径）里
   * `new Error/StorageError(...)` 与 `report*(...)` 的**字符串实参/字符串分支**：
   * 含 `端口未接手 | 端口已注册但…镜像未接手 | 未被接受` 的，只有三种下场：
   * 1. 结构化 `new StorageError("WRITE_LOST", …)`（自动合法）；
   * 2. 调用 `writeLostError(...)`（不是 NewExpression，天然不在打击面）；
   * 3. 在 `tools/audit/storage-quiet-log-allowlist.json` 逐条登记且**理由成立**。
   *
   * 白名单反向断言：每条登记都必须**仍然命中**（陈旧条目 ⇒ 红），否则它会慢慢变成筐。
   */
  it("SQL-34：quiet-log 抑制类扫描（src/**/*.ts(x)）—— 写路径只许 WRITE_LOST / 真排队 DEFERRED / 白名单", () => {
    const hits = scanQuietWriteSentinels();
    // 变异只重新解析被替换的文件；用全仓结果中一个确有命中的文件校验两条路径逐项等价。
    const control = "src/core/storage/maintenance.ts";
    const controlAbs = join(__dirname, "..", "..", control);
    const expected = hits.filter((h) => h.file === control);
    expect(expected.length).toBeGreaterThan(0);
    expect(scanQuietWriteSentinels(new Map([[controlAbs, readFileSync(controlAbs, "utf8")]]))).toEqual(expected);
    const allowlist = JSON.parse(
      readFileSync(join(__dirname, "..", "..", "tools", "audit", "storage-quiet-log-allowlist.json"), "utf8"),
    ) as {
      entries: Array<{
        file: string;
        phrase: string;
        reasonKind: string;
        reason: string;
        evidence: { line: number; function: string; snippet: string };
      }>;
    };
    const allowed = new Set(allowlist.entries.map((e) => `${e.file}|${e.phrase}`));
    const keyOf = (h: QuietSentinelHit) => `${h.file}|${h.phrase}`;

    const offenders = hits
      .filter((h) => !h.structuredWriteLost && !allowed.has(keyOf(h)))
      .map((h) => `${h.file}:${h.line} [${h.phrase}] ${h.text}`);
    expect(
      offenders,
      `这些消息会被 quiet-log 归成可重试/不可操作并**抑制**，一次性写丢失必须改用 writeLostError()，` +
        `真排队必须给带重试证据的 StorageError("DEFERRED", …)（否则登记白名单并写清真实理由）：\n${offenders.join("\n")}`,
    ).toEqual([]);

    // 反向对照：扫描器必须真的在扫（否则"零违规"可能是恒真）
    expect(hits.length, "类扫描一条都没命中 ⇒ AST/分类器失效（假绿）").toBeGreaterThan(0);
    expect(
      hits.map(keyOf),
      "已知读路径/显式抛出命中必须仍在扫描结果里（证明抑制类分片都在打击面内）",
    ).toEqual(expect.arrayContaining(["src/core/session/executor.ts|port-not-taken"]));
    expect(
      hits.map(keyOf),
      "读路径的 MIRROR_NOT_READY 必须被分类扫到（只钉三条字面量会漏掉它）",
    ).toEqual(expect.arrayContaining(["src/core/llm/tools/show-todo.ts|mirror-not-ready"]));

    // 白名单不许有陈旧条目：登记了却扫不到 ⇒ 删掉它，别把筐越攒越大
    const used = new Set(hits.map(keyOf));
    const stale = allowlist.entries.filter((e) => !used.has(`${e.file}|${e.phrase}`)).map((e) => `${e.file}|${e.phrase}`);
    expect(stale, `白名单条目已不再命中（陈旧登记）：${stale.join(", ")}`).toEqual([]);

    const ROOT = join(__dirname, "..", "..");
    const REASON_KINDS = new Set([
      "non-write",
      "loud-throw",
      "test-only",
      "deferred",
      "non-sentinel",
      /** 非用户数据（遥测等）：写不进去不影响用户，抑制是刻意的；必须写清为什么不是用户数据 */
      "non-user-data",
    ]);
    for (const entry of allowlist.entries) {
      expect(entry.reason.trim().length, `白名单 ${entry.file} 必须写明理由`).toBeGreaterThan(20);
      expect([...REASON_KINDS], `白名单 ${entry.file} 的分类`).toContain(entry.reasonKind);
      /**
       * 理由必须**可验证**：不能只写"这里不会发生"。
       * 引用的函数必须仍在文件里、引用的代码片段必须仍在该行上 —— 否则半年后没人能确认
       * 这条登记还对得上任何一行（白名单会慢慢变成筐）。
       */
      expect(entry.evidence, `白名单 ${entry.file} 必须给出 line/function/snippet 证据`).toBeTruthy();
      const abs = join(ROOT, entry.file);
      const fileText = readFileSync(abs, "utf8");
      const fn = escapeRegExp(entry.evidence.function);
      expect(
        fileText,
        `白名单 ${entry.file} 的理由引用的函数 ${entry.evidence.function} 已不存在`,
      ).toMatch(new RegExp(`(?:function|const|let|var|class)\\s+${fn}\\b|\\b${fn}\\s*\\(`));
      const anchored = hits.some((h) => {
        if (h.file !== entry.file || h.phrase !== entry.phrase || h.line !== entry.evidence.line) return false;
        /**
         * snippet 允许落在命中行附近 ±3 行：report 调用的消息常常在下一行的
         * `new Error(...)` 里，但这条登记锚定的仍是**同一个调用**。
         */
        const around = linesAround(abs, entry.evidence.line, 3);
        return around.includes(entry.evidence.snippet);
      });
      expect(
        anchored,
        `白名单 ${entry.file} 的理由与代码对不上（line=${entry.evidence.line} / snippet=${entry.evidence.snippet}）`,
      ).toBe(true);
      /**
       * 这条纪律是任务里点名的假理由形态：report 通道对**存储 scope** 一律经过
       * `quiet-log.noteStorageFailure`，所以"不经过 quiet-log"这句话只对**真正的
       * throw（且没被 catch 后上报）**才可能成立，静态上无法证明 —— 直接禁止出现。
       * 要说不抑制，就只能落到 `GENERIC`（分类器 suppress=false）或写丢失。
       */
      expect(
        entry.reason,
        `白名单 ${entry.file} 的理由不许声称 report 通道"不经过 quiet-log"（存储 scope 会经过）`,
      ).not.toMatch(/不(?:经|走)过?\s*quiet-log|不进入\s*quiet-log/i);
    }

    // 本轮真正转换过的站点：一律结构化（源级断言，防止只改测试不改生产）
    for (const rel of [
      ["core", "storage", "v2-session.ts"],
      ["core", "llm", "tools", "show-todo.ts"],
      ["core", "knowledge", "flashcard-store.ts"],
      ["core", "knowledge", "storage.ts"],
      ["core", "telemetry", "telemetry.ts"],
      // QF-3 起的四个一次性写丢失站点（这条断言原来就在，不能因为换扫描器而丢）
      ["core", "goal", "goal.ts"],
      ["core", "inbox", "inbox-storage.ts"],
      ["core", "issue", "issue-storage.ts"],
      ["core", "squad", "squad-storage.ts"],
      // P2-1 本轮补的抑制类写丢失站点
      ["core", "llm", "feedback.ts"],
      ["core", "storage", "message.ts"],
      ["store.ts"],
      ["core", "environment", "file-change-tracker.ts"],
    ]) {
      const text = readFileSync(join(__dirname, "..", ...rel), "utf8");
      expect(text, `${rel.join("/")} 的写路径必须用 writeLostError()`).toContain("writeLostError(");
    }
    const trimSrc = readFileSync(join(__dirname, "..", "core", "storage", "message.ts"), "utf8");
    expect(
      trimSrc,
      "trimIndexedMessages 的镜像未就绪必须是显式 DEFERRED（消息里带重跑证据）",
    ).toMatch(/new (?:Quiet)?StorageError\(\s*"DEFERRED",\s*"sessions 域镜像未就绪（本次索引裁剪跳过；裁剪幂等，下次启动维护会重跑）"/);
  });

  /**
   * SQL-34b：**变异自证**。
   *
   * 只断言"现在没有违规"不够 —— 要证明把一行改回旧写法，扫描会**真的变红**。
   * 这里在内存里变异 `store.saveMessages` 的源码（不写盘），再喂给同一个扫描器。
   */
  it("SQL-34b：变异自证——还原任一转换站点的旧静默哨兵 ⇒ 扫描必红", () => {
    // ① storage-unavailable 类：store.saveMessages
    const storeAbs = join(__dirname, "..", "store.ts");
    const storeSrc = readFileSync(storeAbs, "utf8");
    const LOST = 'writeLostError("本进程没有可用存储（端口未注册；本次消息未保存且不会重试）")';
    expect(storeSrc, "变异前提：转换后的 writeLostError 必须还在").toContain(LOST);
    const storeMutated = storeSrc.replace(LOST, 'new Error("本进程没有可用存储（端口未注册）")');
    expect(storeMutated).not.toBe(storeSrc);
    const storeHits = scanQuietWriteSentinels(new Map([[storeAbs, storeMutated]]));
    expect(
      storeHits.filter((h) => h.file === "src/store.ts" && h.phrase === "storage-unavailable").length,
      "还原成旧哨兵后扫描器必须命中（否则 SQL-34 是假绿）",
    ).toBeGreaterThan(0);

    // ② mirror-not-ready 类：message.sessionIdsForMessages（墓碑不写的那条）
    const msgAbs = join(__dirname, "..", "core", "storage", "message.ts");
    const msgSrc = readFileSync(msgAbs, "utf8");
    const msgMutated = msgSrc.replace(
      /writeLostError\(\s*"镜像里查不到会话归属[^"]*",?\s*\)/,
      'new Error("镜像里查不到会话归属（会话可能已被逐出）")',
    );
    expect(msgMutated, "变异前提：墓碑未写的那条 writeLostError 必须还在").not.toBe(msgSrc);
    const msgHits = scanQuietWriteSentinels(new Map([[msgAbs, msgMutated]]));
    expect(
      msgHits.filter((h) => h.file === "src/core/storage/message.ts" && h.phrase === "mirror-not-ready").length,
      "MIRROR_NOT_READY 类也必须能被变异打红（只测 storage-unavailable 会漏）",
    ).toBeGreaterThan(0);
  });

  /**
   * SQL-34d：DEFERRED 的免登记资格只能来自**真的会自动重跑**。
   *
   * 旧正则收 `重试` / `稍后` / `下次`，于是 `StorageError("DEFERRED", "…不会重试")`、
   * `"请稍后手动重试"` 都被自动合法化 —— 把一次性写丢失说成排队。这里在内存里
   * 变异 `trimIndexedMessages` 的 DEFERRED 文案，喂给同一个扫描器，断言它必须红。
   */
  it("SQL-34d：DEFERRED 带否定/手动重试文案 ⇒ SQL-34 必红（不许自动合法化）", () => {
    const msgAbs = join(__dirname, "..", "core", "storage", "message.ts");
    const msgSrc = readFileSync(msgAbs, "utf8");
    const GENUINE = '"sessions 域镜像未就绪（本次索引裁剪跳过；裁剪幂等，下次启动维护会重跑）"';
    expect(msgSrc, "变异前提：真 DEFERRED 的源码锚点必须还在").toContain(GENUINE);

    const redVariants = [
      '"sessions 域镜像未就绪（不会重试）"',
      '"sessions 域镜像未就绪（请稍后手动重试）"',
      '"sessions 域镜像未就绪（写入已排队，但不会重试）"',
    ];
    for (const variant of redVariants) {
      const mutated = msgSrc.replace(GENUINE, variant);
      expect(mutated, `变异必须生效：${variant}`).not.toBe(msgSrc);
      const hits = scanQuietWriteSentinels(new Map([[msgAbs, mutated]]));
      expect(
        hits.filter((h) => h.file === "src/core/storage/message.ts" && h.phrase === "deferred").length,
        `声明 DEFERRED 却没有自动重跑证据（${variant}）⇒ SQL-34 必须红`,
      ).toBeGreaterThan(0);
    }
  }, 30_000);

  /** SQL-34e：真排队/下次维护仍然免登记（别把闸门焊死成"一律红"） */
  it("SQL-34e：DEFERRED 带已排队/下次启动维护证据 ⇒ 免登记（保持安静）", () => {
    const msgAbs = join(__dirname, "..", "core", "storage", "message.ts");
    const msgSrc = readFileSync(msgAbs, "utf8");
    const GENUINE = '"sessions 域镜像未就绪（本次索引裁剪跳过；裁剪幂等，下次启动维护会重跑）"';
    expect(msgSrc, "变异前提：真 DEFERRED 的源码锚点必须还在").toContain(GENUINE);

    const allowedVariants = [
      '"sessions 域镜像未就绪（写入已排队）"',
      '"sessions 域镜像未就绪（裁剪幂等，下次启动维护会重跑）"',
    ];
    for (const variant of allowedVariants) {
      const mutated = msgSrc.replace(GENUINE, variant);
      expect(mutated, `变异必须生效：${variant}`).not.toBe(msgSrc);
      const hits = scanQuietWriteSentinels(new Map([[msgAbs, mutated]]));
      expect(
        hits.filter((h) => h.file === "src/core/storage/message.ts" && h.phrase === "deferred"),
        `带明确重跑证据的 DEFERRED 应免登记（${variant}）`,
      ).toEqual([]);
    }
  }, 30_000);

  /**
   * SQL-34c：白名单里的读路径必须真的是读路径 —— 失败分支**之前**没有写调用。
   *
   * `notebook.refreshCounts` / `maintenance.invariantAudit` 是任务点名要保留安静的
   * 只读站点；这里不是靠理由文字自证，而是把函数体从函数头切到上报行，断言中间
   * 没有 `domainWrite` / `domainDelete` / 消息写入调用。
   */
  it("SQL-34c：读路径白名单（refreshCounts / invariantAudit）在失败分支之前没有写动作", () => {
    const root = join(__dirname, "..", "..");
    const allowSrc = readFileSync(join(root, "tools", "audit", "storage-quiet-log-allowlist.json"), "utf8");
    const allow = JSON.parse(allowSrc) as {
      entries: Array<{ file: string; phrase: string; reasonKind: string; evidence: { line: number; function: string } }>;
    };
    const cases = [
      { file: "src/core/knowledge/storage.ts", fn: "refreshNotebookCounts", phrase: "mirror-not-ready" },
      { file: "src/core/storage/maintenance.ts", fn: "auditInvariantsForSessions", phrase: "mirror-not-ready" },
    ];
    for (const c of cases) {
      const entry = allow.entries.find((e) => e.file === c.file && e.phrase === c.phrase);
      expect(entry, `${c.file} 必须逐条登记（读路径允许安静，但要可审查）`).toBeTruthy();
      expect(entry!.reasonKind, `${c.file} 的读路径理由必须是 non-write`).toBe("non-write");
      const text = readFileSync(join(root, c.file), "utf8");
      const lines = text.split(/\r?\n/);
      const fnStart = text.search(new RegExp(`(?:function|const|let|var|class)\\s+${c.fn}\\b`));
      expect(fnStart, `${c.file} 里找不到函数 ${c.fn}`).toBeGreaterThanOrEqual(0);
      const hitLineStart = lines.slice(0, entry!.evidence.line - 1).join("\n").length + 1;
      const branch = text.slice(fnStart, Math.max(fnStart, hitLineStart));
      expect(
        branch,
        `${c.file} 的上报在写动作之前吗？（读路径白名单必须验证它是读）`,
      ).not.toMatch(/domainWrite\s*\(|domainDelete\s*\(|writeMessageIndex\s*\(|appendMessage\s*\(/);
    }
  });

  it("SQL-35：v2Session.save 即使没有生产调用方，单元调用也必须是 WRITE_LOST；死的 delete 已删", async () => {
    setStoragePort(null); // 端口未注册 = domainWrite 未接手（一次性写，不会重试）
    const details = captureDetails();
    const { saveV2Session } = await import("../core/storage/v2-session");
    saveV2Session({
      id: "v2-1",
      projectId: "p1",
      title: "会话",
      messages: [],
      totalUsage: { promptTokens: 0, completionTokens: 0, cost: 0 },
      createdAt: 1,
      updatedAt: 2,
    } as never);
    await flushQuietStorageLog();

    const lost = details.filter((d) => d.area === "v2Session.save");
    expect(lost, "v2 会话未保存必须让用户看见一次").toHaveLength(1);
    expect(lost[0].code, "必须是结构化 WRITE_LOST（不许退化成 MIRROR_NOT_READY/GENERIC）").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lastLine()).toMatchObject({ scope: "v2Session.save", code: "WRITE_LOST", retryable: false });

    // 删除路径：模块私有、零调用 ⇒ 整段删除（instead of 留一条永远不执行的旧哨兵）
    const src = readFileSync(join(__dirname, "..", "core", "storage", "v2-session.ts"), "utf8");
    expect(src, "deleteV2Session 必须不存在（不是只有注释/无人调用）").not.toMatch(/\bfunction\s+deleteV2Session\b/);
    expect(src, "删除路径的旧哨兵也不许残留").not.toContain("v2Session.delete");
    expect(src, "不许再出现『会话域端口未接手』的通用文案").not.toMatch(/new Error\(\s*["'`]会话域端口未接手/);
    setStoragePort(null);
  });
});

/* ======================================================================
 * SQL-34 的 AST 类扫描器（P2-1：不再钉三条字面量，而是扫 quiet-log 的**抑制类**）
 * ====================================================================== */

interface QuietSentinelHit {
  file: string;
  line: number;
  /** 命中的短语分类（与白名单对齐） */
  phrase: string;
  /** 已经在 `new StorageError("WRITE_LOST", …)` 里显式声明丢失 ⇒ 合法 */
  structuredWriteLost: boolean;
  /** 命中形态：report 调用 / 显式 throw / 其它（赋值、返回对象等） */
  kind: "report" | "throw" | "other";
  /** 该行原文（白名单的 snippet 锚点要逐字对上它） */
  lineText: string;
  /** 供失败信息展示的调用形态 */
  text: string;
}

/**
 * 旧的三条"写丢失哨兵"短语。
 *
 * ⚠️ 它们只用于 `new Error(...)`（显式 throw / 兜底串）：report 调用已改由
 * `classifyStorageFailure` 做**整类**判定（见 `scanQuietWriteSentinels`）。
 * 保留它们是为了让"显式抛出的写丢失哨兵"仍然有扫描面（executor / fork）。
 */
const QUIET_SENTINEL_PHRASES: Array<{ id: string; re: RegExp }> = [
  { id: "port-not-taken", re: /端口未接手/ },
  { id: "mirror-not-taken", re: /端口已注册但.*镜像未接手/ },
  { id: "write-not-accepted", re: /未被接受/ },
];

/** 真正会进 quiet-log 的上报通道（advisory 永远允许提示，不在抑制面里） */
const REPORT_FAILURE_CALLS = new Set(["reportPersistFailure", "reportActionFailure", "reportWriteNotAccepted"]);

/**
 * 声明 DEFERRED 时，消息里必须有"确实会重跑"的证据（否则只是把丢失说成排队）。
 *
 * ⚠️ 刻意**不**收 `重试` / `稍后` / `下次` / `queued` / `deferred` / `retry` 这些泛词：
 * 它们既能描述"稍后自动重放"，也能描述"请稍后手动重试" —— 后者恰恰是**没人会替你重试**。
 * 否定词一旦出现（`不会` / `不再` / `无需` / `手动重试` / `放弃`），即使同时写了
 * `已排队` 也不放行（"已排队但不会重试"仍然是丢失）。
 */
const DEFERRED_EVIDENCE_RE = /已排队|写入已排队|重放|重跑|下次启动|下次维护|retry scheduled/i;
const DEFERRED_NEGATION_RE = /不会|不再|无需|手动重试|放弃/;

/** 是否真的是"会自动重跑"的 DEFERRED（否定/手动重试一律不认） */
function isGenuineDeferredEvidence(messageTexts: string[]): boolean {
  const text = messageTexts.join(" ");
  return DEFERRED_EVIDENCE_RE.test(text) && !DEFERRED_NEGATION_RE.test(text);
}

/** 生产代码（`src/**`，去掉 `src/test/**` 与 `*.test.ts(x)`；含 .tsx） */
function productionSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "test" || entry.name === "node_modules") continue;
      productionSources(abs, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

/** 一个节点下所有字符串/模板字面量的文本（AST 不含注释，所以文档里的旧写法不会误报） */
function literalTexts(node: ts.Node): string[] {
  const out: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) {
      out.push(n.head.text);
      for (const span of n.templateSpans) out.push(span.literal.text);
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return out;
}

/** 转义正则元字符（白名单里的函数名） */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 命中行附近 ±radius 行的源码（白名单 snippet 校验用） */
function linesAround(abs: string, line: number, radius: number): string {
  const lines = readFileSync(abs, "utf8").split(/\r?\n/);
  return lines.slice(Math.max(0, line - 1 - radius), line + radius).join("\n");
}

/** 该节点是否位于某个报告调用的"错误/发现消息"实参里（避免与 report 扫描重复计数） */
function insideReportMessage(node: ts.Node, sf: ts.SourceFile): boolean {
  let cur: ts.Node | undefined = node;
  for (;;) {
    const parent = cur.parent;
    if (!parent) return false;
    if (ts.isCallExpression(parent) && REPORT_FAILURE_CALLS.has(parent.expression.getText(sf))) {
      return parent.arguments[1] === cur;
    }
    if (ts.isFunctionLike(parent) || ts.isStatement(parent) || ts.isSourceFile(parent)) return false;
    cur = parent;
  }
}

/** 命中形态：显式 `throw`（响亮失败）还是别的 */
function hitKind(node: ts.Node): "throw" | "other" {
  let cur: ts.Node | undefined = node.parent;
  for (;;) {
    if (!cur) return "other";
    if (ts.isThrowStatement(cur)) return "throw";
    if (ts.isFunctionLike(cur) || ts.isStatement(cur) || ts.isSourceFile(cur)) return "other";
    cur = cur.parent;
  }
}

/**
 * 识别 `new StorageError("CODE", "message")`（含 `StorageError` 的别名，如
 * `telemetry.ts` 的 `QuietStorageError`）。
 *
 * 这是"是不是写丢失/是不是真排队"的**生产者声明**：声明为 WRITE_LOST 直接合法；
 * 声明为 DEFERRED 还必须带**重跑证据**（否则扫描器不认 —— "stays quiet only if
 * genuinely queued"）。声明为 MIRROR_NOT_READY / STORAGE_UNAVAILABLE / TRANSIENT
 * 等于自称可重试，同样是抑制类，必须走白名单审查。
 */
function structuredStorageCode(
  expr: ts.Expression,
  sf: ts.SourceFile,
): { code: string; messageTexts: string[] } | null {
  if (!ts.isNewExpression(expr)) return null;
  const ctor = expr.expression.getText(sf);
  if (!/StorageError$/.test(ctor)) return null;
  const args = expr.arguments ?? [];
  const codeArg = args[0];
  if (!codeArg || !ts.isStringLiteral(codeArg)) return null;
  return { code: codeArg.text, messageTexts: args.slice(1).flatMap((a) => literalTexts(a)) };
}

/**
 * 扫描生产代码里的 **quiet-log 抑制类**：
 *
 * 1. `new Error(...)` / `new StorageError(...)` 里的旧三条写丢失哨兵（显式 throw 也要能被看见，
 *    实际是否可见由白名单理由说明）—— 原来的打击面，不缩小；
 * 2. `reportPersistFailure` / `reportActionFailure` / `reportWriteNotAccepted` 的**消息实参**：
 *    只要 `classifyStorageFailure` 判成 `suppress=true`（MIRROR_NOT_READY /
 *    STORAGE_UNAVAILABLE / TRANSIENT / unactionable），就是**抑制类**；
 *    - 结构化 `WRITE_LOST` ⇒ 自动合法；
 *    - 结构化 `DEFERRED` 且消息带重跑证据 ⇒ 自动合法；
 *    - 其余一律违规（除非白名单逐条登记）。
 *
 * 为什么只扫 report 调用的消息：抑制只发生在 `reportFailure` 内部（`isStorageFailureScope`），
 * 一个从不被上报的 `new Error(...)` 再像写丢失也不会被静默。显式 throw 的哨兵由第 1 条守着。
 *
 * @param overrides 变异自证只解析指定文件（绝对路径 → 源码），不传时仍完整扫描生产目录。
 */
function scanQuietWriteSentinels(overrides?: ReadonlyMap<string, string>): QuietSentinelHit[] {
  const root = join(__dirname, "..");
  const hits: QuietSentinelHit[] = [];
  for (const abs of overrides?.keys() ?? productionSources(root)) {
    const text = overrides?.get(abs) ?? readFileSync(abs, "utf8");
    // 便宜的前置过滤：一个关键词都没有就不可能命中抑制类（中英词表都覆盖，
    // 否则 `new Error("write lost / queued / storage unavailable")` 这类英文消息会被漏扫）
    if (
      !/端口|镜像|未就绪|排队|超时|存储|写入|丢|quiet-log|mirror|storage|write|deferred|queued|retry|busy|locked|disk|space|permission|readonly|corrupt|timeout|timed out/i.test(
        text,
      )
    ) {
      continue;
    }
    const sf = ts.createSourceFile(
      abs,
      text,
      ts.ScriptTarget.ES2021,
      true,
      abs.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const file = relative(join(__dirname, "..", ".."), abs).replace(/\\/g, "/");
    const lines = text.split(/\r?\n/);
    const record = (
      node: ts.Node,
      phrase: string,
      structuredWriteLost: boolean,
      kind: QuietSentinelHit["kind"],
      textOfCall: string,
    ): void => {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      hits.push({
        file,
        line,
        phrase,
        structuredWriteLost,
        kind,
        lineText: (lines[line - 1] ?? "").trim(),
        text: textOfCall.length > 120 ? `${textOfCall.slice(0, 117)}…` : textOfCall,
      });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) {
        const ctor = node.expression.getText(sf);
        if (ctor === "Error" || /StorageError$/.test(ctor)) {
          const args = node.arguments ?? [];
          const texts = args.flatMap((a) => literalTexts(a));
          const first = args[0];
          const structured =
            /StorageError$/.test(ctor) && first !== undefined && ts.isStringLiteral(first) && first.text === "WRITE_LOST";
          // report 消息实参里的 new Error 由下面的 report 扫描统一判定，避免同一站点重复记账
          if (!insideReportMessage(node, sf)) {
            for (const phrase of QUIET_SENTINEL_PHRASES) {
              if (texts.some((t) => phrase.re.test(t))) {
                record(node, phrase.id, structured, hitKind(node), `new ${ctor}(${texts.join(" | ")})`);
              }
            }
          }
        }
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf);
        if (REPORT_FAILURE_CALLS.has(callee)) {
          const areaArg = node.arguments[0];
          const areaTexts = areaArg ? literalTexts(areaArg) : [];
          /**
           * 只对**存储 scope** 的 report 判定抑制（`quiet-log` 的入口条件）。
           * `area` 不是字面量时保守纳入（它的值可能来自存储域）；字面量且非存储面 ⇒ 跳过，
           * 例如 `reportActionFailure("app.forkSession", …)` 根本不会进 quiet-log。
           */
          const area = areaTexts.length > 0 ? areaTexts.join("") : null;
          if (area !== null && !isStorageFailureScope(area)) {
            ts.forEachChild(node, visit);
            return;
          }
          const msgArg = node.arguments[1];
          if (msgArg !== undefined) {
            const literalMsg = literalTexts(msgArg);
            const structured = structuredStorageCode(msgArg, sf);
            let suppressionCode: string | null = null;
            if (structured) {
              if (structured.code === "WRITE_LOST") {
                // 生产者显式声明丢失 ⇒ 合法（不管消息文本长什么样）
              } else if (structured.code === "DEFERRED" && isGenuineDeferredEvidence(structured.messageTexts)) {
                // 真排队：有重跑证据 ⇒ 合法（保持安静是 deferred 的语义）
              } else if (["MIRROR_NOT_READY", "STORAGE_UNAVAILABLE", "TRANSIENT", "DEFERRED"].includes(structured.code)) {
                suppressionCode = structured.code;
              } else {
                const c = classifyStorageFailure(structured.messageTexts.join(" "), structured.code);
                if (c.suppress) suppressionCode = c.code;
              }
            } else {
              for (const t of literalMsg) {
                const c = classifyStorageFailure(t);
                if (c.suppress) {
                  suppressionCode = c.code;
                  break;
                }
              }
            }
            if (suppressionCode) {
              const phrase = suppressionCode.toLowerCase().replace(/_/g, "-");
              record(
                node,
                phrase,
                false,
                "report",
                `${callee}(…${(structured?.messageTexts ?? literalMsg).join(" | ")}…)`,
              );
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
