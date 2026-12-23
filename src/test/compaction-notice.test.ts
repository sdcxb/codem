import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  COMPACTION_NOTICE_EVERY,
  advanceCompactionNotice,
  readCompactionNoticeCount,
  recordAutomaticCompaction,
  resetCompactionNoticeCount,
} from "../core/context/compaction-notice";

describe("普通压缩静默 / 关键压缩按会话节拍提示", () => {
  it("纯计数：前 4 次不提醒，第 5 次提醒并清零", () => {
    let current = 0;
    for (let i = 1; i <= COMPACTION_NOTICE_EVERY - 1; i += 1) {
      const d = advanceCompactionNotice(current);
      expect(d.critical, `第 ${i} 次不该提醒`).toBe(false);
      expect(d.nextCount).toBe(i);
      current = d.nextCount;
    }
    const threshold = advanceCompactionNotice(current);
    expect(threshold.critical).toBe(true);
    expect(threshold.reached).toBe(COMPACTION_NOTICE_EVERY);
    expect(threshold.nextCount).toBe(0);
  });

  it("第 5 次成功压缩触发一次关键提示；之后重新从 0 计数，普通压缩继续静默", () => {
    for (let i = 1; i < COMPACTION_NOTICE_EVERY; i += 1) {
      expect(recordAutomaticCompaction("s-notice").critical).toBe(false);
    }
    const critical = recordAutomaticCompaction("s-notice");
    expect(critical.critical).toBe(true);
    expect(critical.reached).toBe(COMPACTION_NOTICE_EVERY);
    expect(readCompactionNoticeCount("s-notice"), "提醒后计数必须清零").toBe(0);

    const next = recordAutomaticCompaction("s-notice");
    expect(next.critical, "关键提示后下一次压缩恢复无感").toBe(false);
    expect(next.nextCount).toBe(1);
  });

  it("计数按会话隔离；提醒一个会话不会清空另一个会话", () => {
    expect(recordAutomaticCompaction("s-a").critical).toBe(false);
    expect(recordAutomaticCompaction("s-b").critical).toBe(false);
    expect(readCompactionNoticeCount("s-a")).toBe(1);
    expect(readCompactionNoticeCount("s-b")).toBe(1);
    resetCompactionNoticeCount("s-a");
    expect(readCompactionNoticeCount("s-a")).toBe(0);
    expect(readCompactionNoticeCount("s-b")).toBe(1);
  });

  it("空会话/空 id 不触发提示", () => {
    expect(recordAutomaticCompaction("").critical).toBe(false);
    expect(advanceCompactionNotice(0, 0).every).toBe(COMPACTION_NOTICE_EVERY);
  });

  it("接线：普通自动压缩不再设置任何横幅/宠物气泡，只在压缩结束按节拍计数", () => {
    const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    expect(app, "旧的“正在压缩”宠物气泡已移除").not.toContain("正在压缩上下文");
    expect(app, "旧的 active/done 横幅状态已移除").not.toContain("setCompactionStatus");
    expect(app, "只在成功压缩后调用节拍器").toContain("recordAutomaticCompaction(session.id)");
    expect(app, "到达节拍才设置一次提示").toContain("setCriticalCompactionNotice");
    const chat = readFileSync(resolve(__dirname, "../components/ChatPanel.tsx"), "utf8");
    expect(chat, "普通水位提示必须被切到关键压缩模式（不再自动弹水位横幅）").toContain(
      'mode="compaction-notice"',
    );
    const frame = readFileSync(resolve(__dirname, "../components/workspace/WorkspaceFrame.tsx"), "utf8");
    expect(frame, "工作区外壳也不再承接普通压缩横幅").not.toContain("compaction-banner");
  });
});
