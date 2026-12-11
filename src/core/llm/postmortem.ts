/**
 * Postmortem Mechanism — 事后复盘机制
 *
 * 设计对标 DSH `docs/postmortem/` 机制。
 *
 * R3-4.2: 当会话出错或行为异常时，自动生成一份 postmortem 报告，
 * 记录：
 * - 会话 ID 和时间
 * - 错误描述
 * - 事件日志摘要（最后 N 个事件）
 * - 上下文压力状态
 * - 工具调用统计
 * - 可能的原因分析
 *
 * 报告存储在 `~/.codem/postmortem/` 目录下。
 */

import { whenSessionEventsLoaded } from "../storage/event-log";
import { forEachEventPage } from "../storage/event-page-reader";

// ========== Types ==========

export interface PostmortemReport {
  /** 报告 ID */
  id: string;
  /** 会话 ID */
  sessionId: string;
  /** 生成时间 */
  timestamp: number;
  /** 错误描述 */
  error: string;
  /**
   * 第 61 轮：**这份报告读事件时，事件镜像就绪了吗**。
   *
   * `false` 表示"当时的空/少不是事实，而是读不到" —— 报告里的 `totalEvents`、
   * 工具统计、`possibleCauses` 都**不完整**，读报告的人必须知道这一点。
   * （真机取证：这份报告是在**错误路径**上生成的，而错误往往就发生在启动后第一轮 ——
   * 那正是事件镜像最可能还没加载完的时刻。）
   */
  eventsReadable: boolean;
  /** 事件日志摘要 */
  eventSummary: {
    totalEvents: number;
    lastEvents: Array<{
      seq: number;
      type: string;
      timestamp: number;
      payloadPreview: string;
    }>;
  };
  /** 工具调用统计 */
  toolCallStats: {
    totalCalls: number;
    successfulCalls: number;
    failedCalls: number;
    toolBreakdown: Record<string, number>;
  };
  /** 可能的原因 */
  possibleCauses: string[];
}

// ========== Configuration ==========

/** postmortem 报告存储目录 */
function getPostmortemDir(): string {
  const home = process.env.USERPROFILE || process.env.HOME || ".";
  return `${home}/.codem/postmortem`;
}

/** 报告中包含的最后 N 个事件 */
const MAX_EVENTS_IN_REPORT = 20;

// ========== In-Memory Store (fallback when file I/O unavailable) ==========

const inMemoryReports: PostmortemReport[] = [];

// ========== Report Generation ==========

/**
 * R3-4.2: 为会话生成一份 postmortem 报告。
 *
 * @param sessionId 出问题的会话
 * @param error 错误描述
 * @returns 生成的报告（同时也尝试保存到文件，非关键路径失败不阻塞）
 */
export async function generatePostmortem(sessionId: string, error: string): Promise<PostmortemReport> {
  /**
   * ## 第 61 轮：**先等事件镜像就绪**，否则这份报告会写下一个假的原因
   *
   * 这个函数在**错误路径**上被调用（`agentic-loop.ts:2229`），而错误往往发生在
   * 启动后第一轮 —— 那正是该会话的事件镜像最可能还没加载完的时刻。此时
   * `readAll` 返回空数组，原来会被读成：
   *
   * ```text
   * No events in session log — session may not have started properly
   * totalEvents: 0
   * ```
   *
   * 两句都不是真的（事件在库里），而且这份报告**会落盘**
   * （`~/.codem/postmortem/<id>.json`）—— 假结论被持久化，事后排查时会被当成事实。
   * 本函数是 async，等得起：先等就绪，等不到就把 `eventsReadable: false` 写进报告，
   * 并明确写出"统计不完整"，而不是编一个原因。
   */
  const eventsReadable = await whenSessionEventsLoaded(sessionId);

  /**
   * 2026-12 事件读收口：**逐页统计**，不再 `readAll`。
   *
   * 需要的输出全是聚合量：总数、最后 N 条摘要、工具统计、abort/compaction 是否出现、
   * 未配对调用。单遍流式扫描只保留这些状态（lastEvents 是长度 20 的环形缓冲），
   * 内存 O(page + 20)，不是 O(events)。
   */
  const lastEvents: PostmortemReport["eventSummary"]["lastEvents"] = [];
  let totalEvents = 0;
  const toolBreakdown: Record<string, number> = {};
  let successfulCalls = 0;
  let failedCalls = 0;
  let sawAbort = false;
  let sawCompaction = false;
  const pendingCalls = new Set<string>();

  await forEachEventPage(sessionId, (items) => {
    for (const evt of items) {
      totalEvents += 1;
      const preview = {
        seq: evt.seq,
        type: evt.type,
        timestamp: evt.timestamp,
        payloadPreview: JSON.stringify(evt.payload).slice(0, 200),
      };
      lastEvents.push(preview);
      if (lastEvents.length > MAX_EVENTS_IN_REPORT) lastEvents.shift();

      if (evt.type === "tool_call") {
        const toolName = (evt.payload as any)?.tool as string;
        if (toolName) {
          toolBreakdown[toolName] = (toolBreakdown[toolName] || 0) + 1;
        }
        pendingCalls.add((evt.payload as any)?.toolCallId);
      }
      if (evt.type === "tool_result") {
        const status = (evt.payload as any)?.status as string;
        if (status === "completed") successfulCalls++;
        else if (status === "error") failedCalls++;
        pendingCalls.delete((evt.payload as any)?.toolCallId);
      }
      if (evt.type === "abort") sawAbort = true;
      if (evt.type === "compaction") sawCompaction = true;
    }
  });

  // 可能的原因分析
  const possibleCauses: string[] = [];
  /**
   * ⚠️ 第 61 轮：**"读不到"与"没有事件"必须说成两句话**。
   *
   * 原来只有一句 `events.length === 0` → "session may not have started properly"，
   * 而镜像未就绪时那句话是假的（见函数头）。现在：
   * - 读不到 → 如实说"事件日志读不到，本次统计不完整"（不猜原因）；
   * - 读得到且真的没有事件 → 才说"会话可能没有正常启动"。
   */
  if (!eventsReadable) {
    possibleCauses.push(
      "Event log was NOT readable when this report was generated (event index not loaded yet) — " +
        "event/tool statistics below are INCOMPLETE and MUST NOT be read as 'there were no events'",
    );
  } else if (totalEvents === 0) {
    possibleCauses.push("No events in session log — session may not have started properly");
  }
  if (failedCalls > 0) {
    possibleCauses.push(`${failedCalls} tool call(s) failed — check tool error messages`);
  }
  if (sawAbort) {
    possibleCauses.push("Session was aborted — check if user cancelled or timeout occurred");
  }
  if (sawCompaction) {
    possibleCauses.push("Context compaction occurred — important context may have been lost");
  }
  if (pendingCalls.size > 0) {
    possibleCauses.push(`${pendingCalls.size} unpaired tool call(s) — session may have crashed mid-call`);
  }

  const report: PostmortemReport = {
    id: `pm-${sessionId}-${Date.now()}`,
    sessionId,
    timestamp: Date.now(),
    error,
    eventsReadable,
    eventSummary: {
      totalEvents,
      lastEvents,
    },
    toolCallStats: {
      totalCalls: Object.values(toolBreakdown).reduce((a, b) => a + b, 0),
      successfulCalls,
      failedCalls,
      toolBreakdown,
    },
    possibleCauses,
  };

  // 保存到内存存储（文件 I/O 不可用时的回退路径）
  inMemoryReports.push(report);

  // 保存报告到文件（非关键路径，失败不阻塞）
  try {
    const { writeFile, exists } = await import("../file-api");
    const reportPath = `${getPostmortemDir()}/${report.id}.json`;
    // 确保目录存在（Tauri IPC 不支持 mkdir，但 writeFile 会自动创建父目录）
    if (!await exists(getPostmortemDir())) {
      // 尝试写入一个 .gitkeep 文件来创建目录
      await writeFile(`${getPostmortemDir()}/.gitkeep`, "").catch(() => {});
    }
    await writeFile(reportPath, JSON.stringify(report, null, 2));
  } catch {
    // 非关键路径 — 报告已生成在内存中
  }

  return report;
}

/**
 * 列出所有 postmortem 报告。
 */
export async function listPostmortems(): Promise<Array<{ id: string; sessionId: string; timestamp: number; error: string }>> {
  let fileReports: Array<{ id: string; sessionId: string; timestamp: number; error: string }> = [];
  try {
    const { listDirectory, readFile } = await import("../file-api");
    const dir = getPostmortemDir();
    const entries = await listDirectory(dir).catch(() => []);
    const jsonFiles = entries.filter((e) => e.name.endsWith(".json"));

    for (const entry of jsonFiles) {
      try {
        const content = await readFile(`${dir}/${entry.name}`);
        const report = JSON.parse(content);
        fileReports.push({
          id: report.id,
          sessionId: report.sessionId,
          timestamp: report.timestamp,
          error: report.error,
        });
      } catch {
        // 跳过损坏的报告
      }
    }
  } catch {
    // 文件 I/O 不可用
  }

  // 合并文件报告和内存报告（去重：文件优先）
  const fileIds = new Set(fileReports.map(r => r.id));
  const memReports = inMemoryReports
    .filter(r => !fileIds.has(r.id))
    .map(r => ({ id: r.id, sessionId: r.sessionId, timestamp: r.timestamp, error: r.error }));

  return [...fileReports, ...memReports].sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * 读取一份完整的 postmortem 报告。
 */
export async function getPostmortem(reportId: string): Promise<PostmortemReport | null> {
  try {
    const { readFile, exists } = await import("../file-api");
    const reportPath = `${getPostmortemDir()}/${reportId}.json`;
    if (await exists(reportPath)) {
      const content = await readFile(reportPath);
      return JSON.parse(content);
    }
  } catch {
    // 文件 I/O 不可用
  }
  // 回退到内存存储
  return inMemoryReports.find(r => r.id === reportId) || null;
}
