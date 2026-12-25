/**
 * 跨会话委派工具 — 5 个工具定义
 *
 * 1. delegate_to_session: 向另一个会话委派任务（非阻塞，返回 task_id）
 * 2. wait_for_delegation: 等待委派任务完成（**有预算**，到点带进度返回）
 * 3. query_session_result: 查询目标会话的最后输出
 * 4. list_sessions: 列出当前项目的所有会话
 * 5. cancel_delegation: 终止一个卡住/跑偏的委派任务（第 63 波加）
 *
 * 注册模式参考 tools.ts 中的 createSpawnSubagentTool / createWaitForSubagentTool。
 * 通过 setDelegationOrchestrator 注入单例。
 */

import type { ToolDef, ToolExecuteResult } from "../llm/tools";
import { getLang } from "../i18n/lang";
import { getDelegationOrchestrator } from "./orchestrator";
import { cancelSessionExecution, isSessionExecuting } from "./executor";
import { checkHandover } from "./handover";
import { openHandoverSession } from "./handoff-session";
import { requestSandboxAllowlist } from "./handoff-sandbox";
import { appendSessionBriefToDelegationTask } from "../context/session-brief";
import * as MessageStorage from "../storage/message";
import * as SessionStorage from "../storage/session";
import { useProjectStore } from "../store";

/**
 * 同一目标会话的"交接被拒次数"（第 63 波）。
 *
 * 校验必须**会放手**：如果模型始终写不出合规的交接，硬拦等于把"委派"这个功能彻底锁死 ——
 * 那比"交接写得不够好"严重得多。所以第 3 次起**放宽放行**，并把缺什么写在返回里，
 * 由接收方（executor 注入的兜底提示）自己报告缺信息，而不是靠大规模扫描去猜。
 */
const handoverRejections = new Map<string, number>();

/** 测试用：重置拒绝计数 */
function resetHandoverRejections(): void {
  handoverRejections.clear();
}

// ========== 1. delegate_to_session ==========
export function createDelegateToSessionTool(): ToolDef {
  return {
    id: "delegate_to_session",
  guidance: "Use delegate_to_session to send a task to an EXISTING, visible session. For a throwaway subtask whose intermediate output you do not need, use subagent instead; to start a brand-new session for a handover, use handoff_to_new_session.",
    description:
      "Delegate a task to another session's agent. The target session will auto-start processing in the background. " +
      "Returns immediately with a delegation task ID. Use wait_for_delegation to get the result when the target session completes. " +
      "Use list_sessions first to find available session IDs.",
    parameters: {
      type: "object",
      properties: {
        target_session_id: {
          type: "string",
          description: "The target session ID to delegate to (use list_sessions to find available sessions)",
        },
        task: {
          type: "string",
          description: "The task description to delegate to the target session's agent",
        },
      },
      required: ["target_session_id", "task"],
    },
    async execute(args, ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const targetSessionId = args.target_session_id as string;
      const task = args.task as string;
      const orchestrator = getDelegationOrchestrator();

      /**
       * 第 83 波（真机验证时发现）：**目标会话必须先确认存在**，否则委派是"假成功"。
       *
       * 现场：A 委派到 `1788321681911-bzonm7mel`，工具返回"委派任务已创建"，但 App 侧的
       * 执行入口在 `useProjectStore.sessions` 里找不到这个会话（它属于另一个项目/作用域），
       * 于是刚创建的任务立刻被判 `Target session not found` 失败 —— 而 A 只看到"已创建"，
       * 要等到 `wait_for_delegation` 才知道根本没跑。用户感受就是"委派发出去了，对面没动"。
       *
       * 判存在要**两条路都查**：UI store（当前项目的会话）+ 持久层（任何会话）。
       */
      const inStore = useProjectStore.getState().sessions.some((s) => s.id === targetSessionId);
      let persisted: ReturnType<typeof SessionStorage.getSession> = null;
      if (!inStore) {
        try {
          persisted = SessionStorage.getSession(targetSessionId);
        } catch (e) {
          console.warn("[delegate_to_session] 查询目标会话失败:", e);
        }
      }
      if (!inStore && !persisted) {
        return {
          title: "delegate_to_session",
          output:
            (zh
              ? `错误：目标会话不存在（未创建委派任务）："${targetSessionId}"。\n` +
                `请用 list_sessions 拿当前项目里的会话 ID（注意：list_sessions 只列**当前项目**的会话）。`
              : `Error: target session not found (no task created): "${targetSessionId}".\n` +
                `Use list_sessions to get a session ID from the CURRENT project (it lists the current project only).`), isError: true,
        };
      }

      // 第 63 波：交接协议机械校验（这是第 62 波事故的根因，守卫只是安全网）。
      // 缺"产物绝对路径/完成判据"或正文过长 → 直接拒绝并给改写指引，而不是把一团
      // 自由文本丢给接收方，让它从零重新遍历文件系统。
      const check = checkHandover(task);
      const rejections = handoverRejections.get(targetSessionId) ?? 0;
      // 前两次：拒绝并给出改写指引；第三次起放宽放行（见 handoverRejections 的说明）
      const failOpen = !check.ok && rejections >= 2;
      if (!check.ok && !failOpen) {
        handoverRejections.set(targetSessionId, rejections + 1);
        console.warn(
          `[delegate_to_session] 交接正文不合规（第 ${rejections + 1} 次；${check.stats.chars} 字，绝对路径=${check.stats.hasAbsolutePath}，完成判据=${check.stats.hasDoneCriteria}）`,
        );
        return {
          title: "delegate_to_session",
          output:
            (zh ? "交接正文不合规，已拒绝（未创建委派任务）：\n\n" : "Handover rejected (no task created):\n\n") +
            check.error +
            (zh
              ? `\n\n（连续被拒 3 次后会放宽放行 —— 校验是为了让交接更有效，不是拦住你干活。）`
              : `\n\n(After 3 rejections this check will stand down — it exists to make handovers work, not to block you.)`), isError: true,
        };
      }
      if (check.ok && rejections > 0) handoverRejections.delete(targetSessionId);
      const relaxedNote = failOpen
        ? zh
          ? `\n\n⚠️ 已放宽放行：这份交接仍缺少必需内容（${check.error}）。接收方缺少信息时应先报告、不要盲目扫描。`
          : `\n\n⚠️ Passed in relaxed mode: this handover still lacks required content. The receiver is instructed to report missing info instead of scanning blindly.`
        : "";
      if (failOpen) {
        console.warn(`[delegate_to_session] 放宽放行（该目标会话已拒绝 ${rejections} 次）`);
        handoverRejections.delete(targetSessionId);
      }
      if (check.warning) {
        console.warn(`[delegate_to_session] ${check.warning}`);
      }

      // 获取当前项目 ID
      const project = useProjectStore.getState().currentProject;
      const projectId = project?.id || "";
      /**
       * 自动传递：校验通过后把来源会话的 Session Brief（用户原话锚点）原样附在任务后面。
       * 校验只看模型写的交接正文，不会被附加的 brief 抬高门槛；brief 为空时逐字不变。
       */
      const delegatedTask = appendSessionBriefToDelegationTask(ctx.sessionId, task);

      try {
        const delegationTask = await orchestrator.delegate({
          sourceSessionId: ctx.sessionId,
          targetSessionId,
          task: delegatedTask,
          projectId,
        });

        return {
          title: `delegate_to_session: ${targetSessionId.substring(0, 12)}...`,
          output:
            (zh ? "委派任务已创建" : "Delegation task created") +
            `\nTASK_ID: ${delegationTask.id}\n` +
            (zh ? `目标会话: ${targetSessionId}` : `Target session: ${targetSessionId}`) +
            `\n` +
            (zh ? "任务描述: " : "Task: ") +
            task.substring(0, 200) +
            relaxedNote +
            `\n\n` +
            (check.warning ? (zh ? `提醒：${check.warning}\n\n` : `Note: ${check.warning}\n\n`) : "") +
            (zh
              ? "目标会话已开始后台处理。使用 wait_for_delegation 获取结果（注意：等待有预算，到点会带着进度返回，不要反复空等）。"
              : "Target session is now processing in the background. Use wait_for_delegation (it returns with progress on budget — do not wait in a tight loop)."), isError: false,
          metadata: { delegationTaskId: delegationTask.id },
        };
      } catch (error: any) {
        return {
          title: "delegate_to_session",
          output: (zh ? "错误: " : "Error: ") + error.message, isError: true,
        };
      }
    },
  };
}

// ========== 1b. handoff_to_new_session ==========

/**
 * 把任务移交到**一个新建的会话**（不是已有会话）。
 *
 * ## 为什么必须单独有这个工具（2026-10-18 用户直报）
 *
 * 用户在一个很长、效果变差的对话里说「把这个任务移交给新对话」。agent 手里只有
 * `delegate_to_session(target_session_id)` —— **没有"新建会话"的能力**，于是它去
 * `list_sessions` 里挑了一条**标题相似的已有老会话**（「名词解释」还给了「名词解释啊」），
 * 任务被投进了那段旧上下文，用户看到的形态就是"移交给了名词解释的老对话"。
 *
 * 这个工具把"新会话"变成**唯一正确出口**：自己建会话（标题带时间戳、保证唯一）、
 * 再把交接正文委派过去；返回 `SESSION_ID` + `TASK_ID`。它**不接受**目标会话参数 ——
 * 从签名上就堵死"投给已有会话"。
 *
 * 判据 `HANDOFF-NEW-1..4`。
 */
export function createHandoffToNewSessionTool(): ToolDef {
  return {
    id: "handoff_to_new_session",
    contract: { readOnly: false, accessScope: "session", persistResult: true },
    guidance:
      "Use handoff_to_new_session when the user asks to hand the work over to a NEW conversation/session. " +
      "It creates a brand-new session and delegates the handover there. Do NOT reuse an existing session for this. " +
      "For an existing session use delegate_to_session; for a throwaway subtask use subagent.",
    description:
      "Hand the current work over to a BRAND-NEW session. Creates the session (unique title with a timestamp) " +
      "and delegates the handover text to it. Use this whenever the user says 新对话 / 新会话 / 移交 / hand off / start fresh. " +
      "Never pick an existing session by title similarity — if the user names an existing session explicitly, " +
      "use delegate_to_session with its id instead. Task text is validated as a handover (absolute path + definition of done).",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "The handover body for the new session: current state + absolute paths + definition of done (same rules as delegate_to_session).",
        },
      },
      required: ["task"],
    },
    async execute(args, ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const task = String(args.task ?? "").trim();

      const check = checkHandover(task);
      if (!check.ok) {
        return {
          title: "handoff_to_new_session",
          output:
            (zh ? "交接正文不合规，未新建会话：\n\n" : "Handover rejected, no session created:\n\n") +
            check.error +
            (zh ? "\n\n补齐后重新调用 handoff_to_new_session。" : "\n\nFix it and call handoff_to_new_session again."),
          isError: true,
        };
      }

      const store = useProjectStore.getState();
      const projectId = store.currentProject?.id || "";
      const orchestrator = getDelegationOrchestrator();
      let existingTitles: string[] = [];
      try {
        existingTitles = [
          ...store.sessions.map((s: any) => String(s.title ?? "")),
          ...SessionStorage.listSessions(projectId).map((s: any) => String(s.title ?? "")),
        ];
      } catch (e) {
        // 读不到已有标题不影响"新会话"这个动作本身：标题仍带时间戳，冲突概率极低
        console.warn("[handoff_to_new_session] 读已有标题失败（仍会生成带时间戳的标题）:", e);
        existingTitles = store.sessions.map((s: any) => String(s.title ?? ""));
      }

      try {
        const handoffTask = appendSessionBriefToDelegationTask(ctx.sessionId, task);
        const result = await openHandoverSession({
          zh,
          task: handoffTask,
          sourceSessionId: ctx.sessionId,
          projectId,
          existingTitles,
          createSession: (title) => useProjectStore.getState().createSession(title),
          delegate: (payload) => orchestrator.delegate(payload),
        });
        /**
         * 交接正文里的绝对路径若在工作区外，**提示**用户把它们所在目录加入沙箱允许目录。
         * 只提示、不自动放行（放行必须用户点确认）。见 `handoff-sandbox.ts` 的说明。
         */
        requestSandboxAllowlist(task, store.currentProject?.path || ctx.cwd || "");
        return {
          title: `handoff_to_new_session: ${result.title}`,
          output:
            (zh ? "已移交到一个**新建**的会话" : "Handed over to a NEW session") +
            `\nSESSION_ID: ${result.sessionId}` +
            `\nTASK_ID: ${result.delegationId}` +
            `\n` +
            (zh ? `新会话标题: ${result.title}` : `New session title: ${result.title}`) +
            `\n\n` +
            (zh
              ? "新会话已开始后台处理。用 wait_for_delegation 获取结果；需要给用户看时把 SESSION_ID 一起说出来。"
              : "The new session is now processing in the background. Use wait_for_delegation for the result; mention SESSION_ID to the user.") +
            (check.warning ? (zh ? `\n\n提醒：${check.warning}` : `\n\nNote: ${check.warning}`) : ""),
          isError: false,
          metadata: { delegationTaskId: result.delegationId, sessionId: result.sessionId, title: result.title },
        };
      } catch (error: any) {
        return {
          title: "handoff_to_new_session",
          output: (zh ? "移交失败: " : "Handoff failed: ") + (error?.message ?? String(error)),
          isError: true,
        };
      }
    },
  };
}

// ========== 2. wait_for_delegation ==========

export function createWaitForDelegationTool(): ToolDef {
  return {
    id: "wait_for_delegation",
  guidance: "Use wait_for_delegation to block until a delegated session task completes.",
    description:
      "Wait for a delegation task to complete and get its result. Blocks until the target session finishes. " +
      "Use after delegate_to_session with the task_id returned by it.",
    parameters: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "The delegation task ID from delegate_to_session",
        },
      },
      required: ["task_id"],
    },
    async execute(args, ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const taskId = args.task_id as string;
      const orchestrator = getDelegationOrchestrator();

      // 验证任务存在
      const task = orchestrator.getTask(taskId);
      if (!task) {
        return {
          title: "wait_for_delegation",
          output: zh
            ? `错误：未找到委派任务 "${taskId}"。请确保使用 delegate_to_session 返回的 task_id。`
            : `Error: Delegation task "${taskId}" not found. Make sure to use the task_id returned by delegate_to_session.`, isError: true,
        };
      }

      try {
        // 轮询等待完成（复用 orchestrator.waitForCompletion）
        // 第 64 波：等待**按活动返回**（它安静了才返回），没有钟表预算
        const completed = await orchestrator.waitForCompletion(taskId, ctx.abort);
        const zh = getLang() === "zh";

        // 仍在运行：给父会话「已跑多久 + 安静了多久 + 调了多少次工具 + 最新输出」，并给出可选动作。
        // 第 64 波：返回的触发条件不是"等够了几分钟"，而是**子会话安静了**（连续无进度上报）。
        if (completed.status === "running" || completed.status === "pending") {
          const elapsedSec = Math.round((Date.now() - (completed.startedAt ?? completed.createdAt)) / 1000);
          const quietSec = Math.round((Date.now() - (completed.progress?.updatedAt ?? completed.startedAt ?? completed.createdAt)) / 1000);
          const p = completed.progress;
          const lines = [
            zh
              ? `状态: 仍在运行（已 ${elapsedSec} 秒）—— 它已经安静 ${quietSec} 秒没有任何进展上报，所以这次等待返回了；任务没有失败。`
              : `Status: still running (${elapsedSec}s elapsed) — it has been quiet for ${quietSec}s with no progress, which is why this wait returned; the task is NOT failed.`,
            zh ? `目标会话: ${completed.targetSessionId}` : `Target session: ${completed.targetSessionId}`,
            p ? (zh ? `已完成工具调用: ${p.toolCalls} 次` : `Tool calls so far: ${p.toolCalls}`) : "",
            p?.lastTool ? (zh ? `最近一次工具: ${p.lastTool}` : `Last tool: ${p.lastTool}`) : "",
            p?.lastText ? (zh ? `子会话最新输出:\n${p.lastText}` : `Latest child output:\n${p.lastText}`) : "",
            "",
            zh
              ? `你可以：① 再等一次 wait_for_delegation("${taskId}")（只要它又开始产出，等待就会继续跟下去）；② 先做别的事，结果到了会通过会话消息总线送到你这里；③ 用 query_session_result 看它写到哪了。`
              : `You can: (1) wait again via wait_for_delegation("${taskId}") — the wait follows real activity, not a clock; (2) do other work; the result will arrive through the session message bus; (3) use query_session_result to peek.`,
            zh
              ? `「安静」通常意味着它卡住了：如果最近一次工具看起来在反复做同一件事，不要继续干等 —— 用 cancel_delegation 终止它，然后告诉用户发生了什么、已有部分产出是什么。`
              : `Silence usually means it is stuck: if the last tool looks like it repeats the same action, do NOT keep waiting — cancel it and report what happened plus what partial output exists.`,
          ].filter(Boolean);
          return {
            title: `wait_for_delegation: ${taskId.substring(0, 16)}... (running)`,
            output: lines.join("\n"), isError: false,
          };
        }

        const statusL = zh ? "状态" : "Status";
        const resultL = zh ? "结果" : "Result";
        const sessionL = zh ? "来源会话" : "From session";

        return {
          title: `wait_for_delegation: ${taskId.substring(0, 16)}...`,
          output: `${statusL}: ${completed.status}\n${sessionL}: ${completed.targetSessionId}\n${resultL}:\n${completed.result || "(empty)"}`, isError: false,
        };
      } catch (error: any) {
        // 如果是 abort 导致的取消
        if (ctx.abort?.aborted) {
          return {
            title: "wait_for_delegation",
            output: zh ? "等待已取消（主任务被中断）" : "Wait cancelled (parent task aborted)", isError: false,
          };
        }
        return {
          title: "wait_for_delegation",
          output: (zh ? "错误: " : "Error: ") + error.message, isError: true,
        };
      }
    },
  };
}

// ========== 3. query_session_result ==========

export function createQuerySessionResultTool(): ToolDef {
  return {
    id: "query_session_result",
  guidance: "Use query_session_result to retrieve the result of a completed session delegation.",
    description:
      "Query the latest assistant output from a target session without delegating. " +
      "Useful for checking what another session has produced so far. Does not trigger new execution.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session ID to query",
        },
        message_count: {
          type: "number",
          description: "Number of recent assistant messages to retrieve (default: 1, max: 5)",
        },
      },
      required: ["session_id"],
    },
    async execute(args, _ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const sessionId = args.session_id as string;
      const count = Math.min((args.message_count as number) || 1, 5);

      /**
       * ★ 2026-12 超大会话（P3）：**从最新往回分页**找最近 N 条 assistant 输出，
       * 不再 `listMessages(sessionId)` 整会话读。
       *
       * 预算：最多扫 `QUERY_RESULT_SCAN_BUDGET` 条 / 每次一页 `QUERY_RESULT_PAGE_SIZE`。
       * 到预算还没有输出 ⇒ **如实说"最近 N 条里没有"**（这不是"该会话没有输出"）。
       */
      const QUERY_RESULT_PAGE_SIZE = 100;
      const QUERY_RESULT_SCAN_BUDGET = 1000;
      const recent: Array<{ id: string; content: string; timestamp: number; toolCalls?: Array<{ tool: string }> }> = [];
      let scanned = 0;
      let hasOlder = false;
      let cursor: { beforeTimestamp: number; beforeId: string } | null = null;
      try {
        while (recent.length < count && scanned < QUERY_RESULT_SCAN_BUDGET) {
          const page = await MessageStorage.listMessagesPage(sessionId, {
            limit: QUERY_RESULT_PAGE_SIZE,
            includeToolCalls: true,
            ...(cursor ? { beforeTimestamp: cursor.beforeTimestamp, beforeId: cursor.beforeId } : {}),
          });
          if (page.items.length === 0) {
            hasOlder = page.hasMore === true;
            break;
          }
          for (let i = page.items.length - 1; i >= 0 && recent.length < count; i -= 1) {
            const m = page.items[i];
            if (m.role === "assistant" && typeof m.content === "string" && m.content) {
              recent.push({
                id: m.id,
                content: m.content,
                timestamp: m.timestamp,
                ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ tool: tc.tool })) } : {}),
              });
            }
          }
          scanned += page.items.length;
          hasOlder = page.hasMore === true;
          if (!hasOlder) break;
          const oldest = page.items[0];
          if (!oldest || typeof oldest.id !== "string" || !Number.isFinite(oldest.timestamp)) break;
          cursor = { beforeTimestamp: oldest.timestamp, beforeId: oldest.id };
        }
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        return {
          title: `query_session_result: ${sessionId.substring(0, 12)}...`,
          output: (zh ? "读取目标会话失败（不代表没有输出）：" : "Failed to read the target session (this does NOT mean there is no output): ") + text,
          isError: true,
        };
      }

      // 分页是"从新到旧"收集的，输出保持时间顺序（最新的在最后）
      const assistantMessages = recent.reverse();

      if (assistantMessages.length === 0) {
        const partial = hasOlder
          ? zh
            ? `（已扫描最近 ${scanned} 条消息，会话更早的部分没有读完。）`
            : ` (scanned the newest ${scanned} messages; older history was not read.)`
          : "";
        return {
          title: `query_session_result: ${sessionId.substring(0, 12)}...`,
          output:
            (zh ? "该会话暂无 assistant 输出。" : "No assistant output in this session yet.") + partial,
          isError: false,
        };
      }

      const output = assistantMessages
        .map((m, i) => {
          const header = `[${i + 1}/${assistantMessages.length}] ${zh ? "时间" : "Time"}: ${new Date(m.timestamp).toLocaleString()}`;
          const content = m.content.substring(0, 2000); // 限制单条 2000 字符
          const tools = m.toolCalls && m.toolCalls.length > 0
            ? `\n${zh ? "工具调用" : "Tool calls"}: ${m.toolCalls.map((tc) => tc.tool).join(", ")}`
            : "";
          return `${header}\n${content}${tools}`;
        })
        .join("\n\n---\n\n");

      return {
        title: `query_session_result: ${sessionId.substring(0, 12)}...`,
        output,
        isError: false,
      };
    },
  };
}

// ========== 4. list_sessions ==========

export function createListSessionsTool(): ToolDef {
  return {
    id: "list_sessions",
    contract: { readOnly: true, accessScope: "session", persistResult: false },
  guidance: "Use list_sessions to see all active sessions and their statuses.",
    description:
      "List all sessions in the current project with their status. " +
      "Use this to find available target session IDs for delegate_to_session.",
    parameters: {
      type: "object",
      properties: {},
    },
    async execute(_args, ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";

      /**
       * ## 第 72 轮审计：把**全局会话**也列出来，并标出作用域
       *
       * 原来只读 `useProjectStore.getState().sessions`（= 当前作用域：某个项目，
       * 或者"没有项目"时的全局列表）。于是从**全局会话**发起委派时，agent 看不到任何
       * 项目里的会话；在项目里时，又看不到全局会话 —— 而 `delegate_to_session` 是允许
       * 跨这些作用域的（它只要求目标会话存在）。真机核对时我就撞上过：
       * agent 只能靠人把目标会话 id 手打给它。
       *
       * 现在：当前作用域的会话 + **另一侧作用域的会话**，每条标 `scope=`，并在表头说明
       * 目标可以是任意一条（只要它存在）。去重按 id（同一会话不会列两次）。
       */
      const store = useProjectStore.getState();
      const scoped = store.sessions;
      const currentProjectId = store.currentProject?.id ?? "";
      let other: Array<{ id: string; title: string; messageCount: number; scope: string }> = [];
      try {
        // 另一侧作用域：有当前项目 ⇒ 补全局会话；没有项目 ⇒ 补每个项目里的会话
        if (currentProjectId) {
          other = SessionStorage.listSessions("").map((s: any) => ({ ...s, scope: zh ? "全局" : "global" }));
        } else {
          for (const p of store.projects ?? []) {
            const list = store.getProjectSessions(p.id) ?? [];
            other.push(...list.map((s: any) => ({ ...s, scope: p.name || p.id })));
          }
        }
      } catch (e) {
        // 补不出另一侧不算失败：至少把当前作用域的会话如实列出来
        console.warn("[list_sessions] 读取另一侧作用域的会话失败（只列当前作用域）:", e);
        other = [];
      }

      const seen = new Set<string>();
      const rows = [
        ...scoped.map((s: any) => ({ s, scope: currentProjectId ? (store.currentProject?.name || currentProjectId) : (zh ? "全局" : "global") })),
        ...other.map((s: any) => ({ s, scope: s.scope })),
      ].filter(({ s }) => {
        if (!s?.id || seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
      });

      if (rows.length === 0) {
        return {
          title: "list_sessions",
          output: zh ? "没有任何会话可列（当前作用域与全局都是空的）。" : "No sessions to list (current scope and global are both empty).", isError: false,
        };
      }

      const orchestrator = getDelegationOrchestrator();
      /**
       * 第 83 波（审计修正）：这里原来是一个**永远为空**的 Set
       * （注释写着"可扩展：从 executor 模块导入 isSessionExecuting"但从未接上），
       * 于是模型看到的会话状态永远是"空闲/委派中"，永远看不到"执行中" ——
       * 它会因此把任务委派给一个正在跑的会话（随后被消费者拒绝，任务卡死）。
       * 现在接真的执行态。
       */
      const isExecuting = isSessionExecuting;

      /**
       * 同名会话在侧栏里很常见（`交接会话` 每次都会新建一条），标题**不是身份**。
       * 这里把标题重复数标出来，避免 agent 用一个模糊的标题做判断。
       */
      const titleCounts = new Map<string, number>();
      for (const { s } of rows) {
        const key = String(s.title ?? "");
        titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
      }

      const lines = rows.map(({ s, scope }) => {
        const delegations = orchestrator.getDelegationsByTarget(s.id);
        const pendingCount = delegations.filter((d) => d.status === "pending" || d.status === "running").length;
        const status = isExecuting(s.id)
          ? (zh ? "执行中" : "active")
          : pendingCount > 0
            ? (zh ? `委派中(${pendingCount})` : `delegated(${pendingCount})`)
            : (zh ? "空闲" : "idle");

        const dup = (titleCounts.get(String(s.title ?? "")) ?? 1) > 1
          ? (zh ? ` | ⚠同名${titleCounts.get(String(s.title ?? ""))}` : ` | ⚠same-title×${titleCounts.get(String(s.title ?? ""))}`)
          : "";
        return `  ${s.id} | ${s.title}${dup} | ${status} | ${s.messageCount ?? 0} msgs | scope=${scope}`;
      });

      const scopes = new Set(rows.map((r) => r.scope));
      const header = zh
        ? `会话列表 (${rows.length} 个，覆盖作用域 ${scopes.size} 个):\n  ID | 标题 | 状态 | 消息数 | 作用域\n` +
          `（委派目标可以是其中**任意一条**：跨作用域允许，只要该会话存在。）
` +
          `（⚠同名 = 标题重复：标题**不是身份**，要投给已有会话必须由用户点名，或使用 handoff_to_new_session 新建。）`
        : `Sessions (${rows.length}, ${scopes.size} scope(s)):\n  ID | Title | Status | Messages | Scope\n` +
          `(Any of these can be a delegation target — cross-scope is allowed as long as the session exists.)`;

      return {
        title: "list_sessions",
        output: header + "\n" + lines.join("\n"), isError: false,
      };
    },
  };
}

// ========== 5. cancel_delegation ==========

/**
 * 终止一个委派任务（第 63 波）。
 *
 * 为什么必须有它：第 62 波事故里，父会话发现子会话卡住之后**没有任何手段** ——
 * 只能继续等（或等到墙钟上限），用户看到的就是"卡住"。有了这个工具，父会话可以
 * 「发现原地打转 → 终止 → 报告」，而不是把时间耗在等待上。
 * 终止走的是编排器的取消 + executor 的 AbortController（子会话的循环会立刻 break）。
 */
export function createCancelDelegationTool(): ToolDef {
  return {
    id: "cancel_delegation",
    guidance:
      "Use cancel_delegation to stop a delegated task that is stuck (e.g. repeating the same action) or no longer needed.",
    description:
      "Cancel a delegation task by its task_id. Aborts the target session's background run immediately. " +
      "Use this when the child session looks stuck in a loop, or when the user says the delegated work is no longer needed.",
    parameters: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "The delegation task ID returned by delegate_to_session",
        },
        reason: {
          type: "string",
          description: "Short reason shown in logs and to the user (optional)",
        },
      },
      required: ["task_id"],
    },
    async execute(args, _ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const taskId = args.task_id as string;
      const reason = (args.reason as string) || (zh ? "调用方主动终止" : "cancelled by caller");
      const orchestrator = getDelegationOrchestrator();

      const task = orchestrator.getTask(taskId);
      if (!task) {
        return {
          title: "cancel_delegation",
          output: zh
            ? `错误：未找到委派任务 "${taskId}"。`
            : `Error: Delegation task "${taskId}" not found.`, isError: true,
        };
      }

      const alreadyDone = task.status === "completed" || task.status === "failed" || task.status === "cancelled";

      // 1) 先掐掉子会话正在跑的后台循环（这是真正"停手"的一步）
      cancelSessionExecution(task.targetSessionId);
      // 2) 再把编排器里的任务状态置为 cancelled（父会话后续 wait 会立刻拿到 cancelled）
      if (!alreadyDone) orchestrator.cancelTask(taskId);

      console.log(`[cancel_delegation] ${taskId} → 目标会话 ${task.targetSessionId} 已中止（${reason}）`);

      return {
        title: `cancel_delegation: ${taskId.substring(0, 16)}...`,
        output: alreadyDone
          ? zh
            ? `任务 "${taskId}" 已经是 ${task.status} 状态，无需终止。`
            : `Task "${taskId}" is already ${task.status}; nothing to cancel.`
          : zh
            ? `已终止委派任务 "${taskId}"（目标会话: ${task.targetSessionId}）。原因: ${reason}\n` +
              `子会话已完成的部分产出仍可用 query_session_result 查看。请向用户说明：任务被主动终止 + 终止原因 + 已经拿到的部分结果。`
            : `Cancelled delegation task "${taskId}" (target session: ${task.targetSessionId}). Reason: ${reason}\n` +
              `Partial output is still available via query_session_result. Tell the user: the task was cancelled, why, and what partial results exist.`, isError: false,
      };
    },
  };
}

// ========== 6. set_session_internal（第 190 轮） ==========
/**
 * 把某个会话标记为**内部会话**（`sessions.is_internal = 1`）—— 它从此不进对话目录。
 *
 * ## 为什么需要这个工具（用户报的问题 + 实测结论）
 *
 * 用户原话：「左侧栏里，原有聊天产生的子智能体对话还是在目录里没被收纳，有什么策略吗？」
 *
 * 实测（`.preview-shot/_audit-190-legacy-internal.mjs`，读真库 + 逐条读会话正文）后发现，
 * 这件事**不能靠自动判据解决**，两个事实决定了它必须由"知道真相的那一方"显式声明：
 *
 * 1. **188/189 之前，子智能体轨迹根本不建 `sessions` 行** —— 真机磁盘上有 16 个
 *    `sessions/*.jsonl` 在 `sessions` 表里没有对应行，而侧栏读的是表 ⇒ **它们从来没进过目录**。
 *    真正在目录里的是**委派目标会话**（见第 2 条）。
 * 2. **`delegate_to_session` 的目标是"已存在的会话"**（工具参数就是 `target_session_id`），
 *    它往往就是用户自己开的那个对话。实测本机 5 条委派关系里，有一条目标会话的首条用户消息是
 *    「我们正在对标 codex 开发本项目…」—— 那是**人打的**。
 *    ⇒ 任何"出现在 delegation_tasks 里就收纳"的自动判据都会**藏掉真对话**，
 *      后果（用户找不到自己的会话）比"没收纳干净"严重得多。
 *
 * ## 为什么是"由 agent 显式声明"而不是"应用猜"
 *
 * **谁开的会话，谁才知道它是不是用完即弃的**：
 *   · 用户自己开的对话 → agent 不该碰；
 *   · 用户明确说"你把这件事交给一个新会话去做，别占我的列表"→ agent 开完就标；
 *   · 子智能体轨迹 → 由 `ensureSubagentSession` 在建行时直接置 1（不需要这个工具）。
 * 判据是**声明**，不是**推测**。
 *
 * ## 可逆
 *
 * 传 `internal: false` 就撤销标记（会话回到目录里）。所以这一步**不是删除**，
 * 最坏情况是"标错了再标回来"，不存在丢数据。
 */
export function createSetSessionInternalTool(): ToolDef {
  return {
    id: "set_session_internal",
    guidance:
      "Mark a session as internal so it does not appear in the conversation list. " +
      "Use this for sessions you create on the user's behalf for a throwaway task. " +
      "Reversible: pass internal=false to show it again.",
    description:
      "Set whether a session is internal (internal sessions are hidden from the project conversation list). " +
      "Use it right after creating a session for a task the user does not want cluttering their sidebar. " +
      "Do NOT mark the user's own conversations — they would disappear from the list.",
    parameters: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "The session ID to mark" },
        internal: {
          type: "boolean",
          description: "true = hide from the conversation list (internal), false = show it again",
        },
        reason: { type: "string", description: "Short reason (optional, recorded in logs)" },
      },
      required: ["session_id", "internal"],
    },
    async execute(args, _ctx): Promise<ToolExecuteResult> {
      const zh = getLang() === "zh";
      const sessionId = args.session_id as string;
      const internal = args.internal as boolean;
      const reason = (args.reason as string) || "";

      const session = SessionStorage.getSession(sessionId);
      if (!session) {
        return {
          title: "set_session_internal",
          output: zh
            ? `错误：找不到会话 "${sessionId}"。请用 list_sessions 拿当前项目里的会话 ID。`
            : `Error: session "${sessionId}" not found. Use list_sessions to get IDs from the current project.`, isError: true,
        };
      }

      SessionStorage.updateSession(sessionId, { isInternal: internal });
      /* 回读校验：`updateSession` 的契约是 void，写没写成只能回读一次（本仓库的既有做法）。 */
      const after = SessionStorage.getSession(sessionId);
      const ok = !!after && after.isInternal === internal;

      console.log(`[set_session_internal] ${sessionId} → ${internal ? "内部" : "普通"}${reason ? `（${reason}）` : ""} 生效=${ok}`);

      if (!ok) {
        return {
          title: `set_session_internal: ${sessionId}`,
          output: zh
            ? `标记**未生效**（回读仍是 ${after ? after.isInternal : "读不到"}）。会话在库里可能还没落盘 —— 请稍后重试，并把这件事告诉用户。`
            : `Marking did NOT take effect (read-back: ${after ? after.isInternal : "unreadable"}). The session may not be persisted yet — retry shortly and tell the user.`, isError: true,
        };
      }

      return {
        title: `set_session_internal: ${sessionId}`,
        output: zh
          ? `已把会话 "${session.title || sessionId}" 标记为**${internal ? "内部（不进对话目录）" : "普通（回到对话目录）"}**。` +
            (internal ? `\n它仍然可以按 ID 访问；要还原就再调一次并传 internal: false。` : "")
          : `Session "${session.title || sessionId}" is now ${internal ? "internal (hidden from the conversation list)" : "normal (visible again)"}.` +
            (internal ? `\nIt is still accessible by ID; pass internal: false to restore it.` : ""), isError: false,
      };
    },
  };
}
