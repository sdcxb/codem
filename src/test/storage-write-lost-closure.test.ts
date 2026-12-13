/**
 * P2-1 收口：**抑制类写丢失**的调用点判据（feedback.delete / sessionIdsForMessages /
 * deleteMessagesByIds / fileChange.revert）。
 *
 * ## 被守的缺陷
 *
 * 这些站点原来用 `new Error("端口未注册")` / `new Error("镜像未就绪")` /
 * `new Error("没有可用的存储端口")` 上报。quiet-log 会把它们归成
 * `STORAGE_UNAVAILABLE` / `MIRROR_NOT_READY`（`unactionable`）并**只进日志**，
 * 于是"这次写真的没落盘、也不会重试"在界面上完全不可见：
 *
 *   · 取消点赞随后重启又复活；
 *   · 压缩删掉的会话归属查不到 ⇒ 墓碑不写 ⇒ 下次从日志重建时消息复活；
 *   · 索引里的隐藏没应用 ⇒ "移除了 N 条"但读路径仍能看到；
 *   · 回滚读了不到记录 ⇒ 点了回滚什么都没发生。
 *
 * ## 判据
 *
 * 每个站点都必须给出**结构化 `WRITE_LOST`**（`code === "WRITE_LOST"`、
 * `notify !== false`），并且调用方仍能读到失败（返回值 / `getLastDeleteReport()`）。
 * 变异自证：把任一站点改回旧文案，对应断言变红（SQL-34 的类扫描另守"不许再引入"）。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setStoragePort } from "../core/storage/port";
import { resetPersistFailures, getPersistFailures, type PersistFailureDetail } from "../core/storage/persist-failure";
import { resetQuietStorageLog, setQuietStorageLogFilePathForTest } from "../core/storage/quiet-log";
import { deleteMessageFeedback } from "../core/llm/feedback";
import {
  deleteMessagesByIds,
  getLastDeleteReport,
  sessionIdsForMessagesForTests,
} from "../core/storage/message";
import { FileChangeTracker } from "../core/environment/file-change-tracker";
import { createFakeStoragePort } from "./fake-storage-port";

/** 捕获界面真正收到的 detail（与 App 监听器同一个来源） */
function captureDetails(): PersistFailureDetail[] {
  const seen: PersistFailureDetail[] = [];
  window.addEventListener("codem:persist-failed", ((ev: Event) => {
    seen.push((ev as CustomEvent).detail as PersistFailureDetail);
  }) as EventListener);
  return seen;
}

beforeEach(() => {
  resetPersistFailures();
  resetQuietStorageLog();
  // 落盘通道关掉：这些用例只关心"上报了什么"，quiet-log 的落盘由 storage-quiet-log.test.ts 守
  setQuietStorageLogFilePathForTest(null);
  setStoragePort(null);
});

afterEach(() => {
  setStoragePort(null);
});

describe("P2-1：抑制类写丢失改为结构化 WRITE_LOST", () => {
  it("feedback.delete：端口未注册 ⇒ delete 未执行，但必须是一条可见的 WRITE_LOST", () => {
    const details = captureDetails();
    const res = deleteMessageFeedback("m-feedback-1");

    expect(res.ok, "写没落地 ⇒ 不许回 ok（更不能回 absent:true 说『本来就没有』）").toBe(false);
    expect(res.ok ? "" : res.error, "调用方仍拿到可重试的错误文案").toMatch(/暂不可用|稍后重试/);

    const lost = details.filter((d) => d.area === "feedback.delete");
    expect(lost, "取消反馈没落库必须上报一次").toHaveLength(1);
    expect(lost[0].code, "必须是结构化 WRITE_LOST（不许退化成 STORAGE_UNAVAILABLE）").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lost[0].message, "文案必须说清『不会重试』").toContain("不会重试");
    expect(getPersistFailures().some((f) => f.area === "feedback.delete")).toBe(true);
  });

  it("feedback.delete：端口在但镜像未就绪 ⇒ 同样是 WRITE_LOST（不是可重试的 MIRROR_NOT_READY）", () => {
    const port = createFakeStoragePort({ asyncLoad: true });
    setStoragePort(port);
    const details = captureDetails();
    const res = deleteMessageFeedback("m-feedback-2");

    expect(res.ok).toBe(false);
    const lost = details.filter((d) => d.area === "feedback.delete");
    expect(lost).toHaveLength(1);
    expect(lost[0].code).toBe("WRITE_LOST");
    expect(lost[0].notify).not.toBe(false);
  });

  it("sessionIdsForMessages：镜像查不到归属 ⇒ 墓碑不写必须变可见失败，调用方读到 unresolved", () => {
    const port = createFakeStoragePort({
      seed: {
        sessions: [{ id: "s-1", project_id: "p", title: "会话", created_at: 1, last_message_at: 1, message_count: 0 }],
      },
    });
    setStoragePort(port);

    // 没有 knownSessionId：镜像里查不到这两个 id 的归属 ⇒ 空 Map ⇒ 一个墓碑都写不出去
    expect(sessionIdsForMessagesForTests(["ghost-1", "ghost-2"]).size, "前提：确实分不出会话").toBe(0);
    resetQuietStorageLog(); // 上面那次直接调用也报了同一个 area；重开通知窗口，验证 delete 这条真的可见
    const details = captureDetails();
    const requested = deleteMessagesByIds(["ghost-1", "ghost-2"]);

    expect(requested, "契约不变：返回请求删除的条数").toBe(2);
    const report = getLastDeleteReport();
    expect(report.requested).toBe(2);
    expect(report.unresolved, "调用方必须能读到『这些 id 什么都没发生』").toBe(2);

    const lost = details.filter((d) => d.area === "message.sessionIdsForMessages");
    expect(lost, "查不到归属必须上报（老实现静默 continue）").toHaveLength(1);
    expect(lost[0].code, "墓碑不写 = 写丢失，不是可重试的镜像未就绪").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lost[0].message, "文案必须点名『墓碑未写入 / 不会重试』").toMatch(/墓碑未写入|不会重试/);
  });

  it("sessionIdsForMessages：端口在但没有 messages 能力 ⇒ 会话归属无法查询且不会重试（WRITE_LOST）", () => {
    /**
     * 第二支（端口已注册、但没有 `messages` 能力）：连按 id 反查的机会都没有，
     * 所以这不是"镜像未就绪、稍后会重试"，而是一次真的写丢失。旧实现用裸 Error
     * 上报「无法判定消息归属」，会被 quiet-log 归成 MIRROR_NOT_READY 并静默。
     */
    const port = createFakeStoragePort();
    setStoragePort(port);
    (port as unknown as { messages?: unknown }).messages = undefined;

    const details = captureDetails();
    const requested = deleteMessagesByIds(["no-cap-1", "no-cap-2"]);

    expect(requested, "契约不变：返回请求删除的条数").toBe(2);
    const report = getLastDeleteReport();
    expect(report.unresolved, "调用方 unresolved：这两条一条墓碑都没写").toBe(2);
    expect(report.sessions, "没有归属可分组 ⇒ 空").toEqual([]);

    const lost = details.filter((d) => d.area === "message.sessionIdsForMessages");
    expect(lost, "缺能力必须上报（老实现静默返回空 Map）").toHaveLength(1);
    expect(lost[0].code, "没有能力可等 = 写丢失，不是可重试的 MIRROR_NOT_READY").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lost[0].message, "文案必须点名『会话归属无法查询』").toContain("会话归属无法查询");
    expect(lost[0].message, "文案必须说清『不会重试』").toContain("不会重试");
  });

  it("deleteMessagesByIds：没有存储端口 ⇒ 索引隐藏未应用必须可见（softDeleteResponded=false）", () => {
    const details = captureDetails();
    const n = deleteMessagesByIds(["m-1", "m-2"], "s-1");

    expect(n).toBe(2);
    expect(getLastDeleteReport().softDeleteResponded, "索引侧没回应，调用方必须能读到").toBe(false);

    const lost = details.filter((d) => d.area === "message.deleteMessagesByIds");
    expect(lost, "索引隐藏没落地必须上报").toHaveLength(1);
    expect(lost[0].code, "不是可重试的 STORAGE_UNAVAILABLE").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lost[0].message).toMatch(/隐藏未应用|不会重试/);
  });

  it("fileChange.revert：端口未注册 ⇒ 回滚未执行且不会重试，必须是 WRITE_LOST", async () => {
    const details = captureDetails();
    const ok = await FileChangeTracker.revert("art-1", "C:\\ws");

    expect(ok, "回滚没执行 ⇒ false（调用方据此提示）").toBe(false);
    const lost = details.filter((d) => d.area === "fileChange.revert");
    expect(lost, "回滚未执行必须上报").toHaveLength(1);
    expect(lost[0].code, "不是可重试的 STORAGE_UNAVAILABLE").toBe("WRITE_LOST");
    expect(lost[0].notify, "写丢失不许静默").not.toBe(false);
    expect(lost[0].message).toContain("不会重试");
  });

  it("trimIndexedMessages：镜像未就绪是**真**可重跑 ⇒ DEFERRED（retryable=true），不是丢失", async () => {
    const { classifyStorageFailure, StorageError } = await import("../core/storage/quiet-log");
    const declared = new StorageError(
      "DEFERRED",
      "sessions 域镜像未就绪（本次索引裁剪跳过；裁剪幂等，下次启动维护会重跑）",
    );
    const c = classifyStorageFailure(declared.message, declared.code);
    expect(c).toMatchObject({ code: "MIRROR_NOT_READY", retryable: true, suppress: true });
    /**
     * 这条分类的合法性来自"真的会重跑"：`runDatabaseMaintenance` 每次启动都会走到
     * `bridge.trimIndexedMessages`（默认 keepIndexedMessages > 0），且裁剪幂等
     * （软删 + trimmed 标记，重复执行只会把同样的行再标一次）。源码级锚点已在
     * SQL-34 里钉住。
     */
    expect(declared.message).toMatch(/下次启动维护会重跑/);
  });
});
