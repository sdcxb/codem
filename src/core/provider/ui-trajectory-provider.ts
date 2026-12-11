// @ts-nocheck
/**
 * @codem/ui-trajectory — 执行轨迹 UI 插件
 *
 * 对标 DSH packages/client/ui-trajectory/src/client/index.ts。
 * 注册 TrajectoryPanel 组件到 Slot，同时提供轨迹记录服务。
 * 关闭此 Provider 后，Slot 中的组件被移除，SlotBridge 回退到 fallback。
 *
 * 持久化（2026-09）：步骤批量写入事件日志（session_events，type=trajectory_step）。
 * 面板打开历史会话时从日志回放全量轨迹（llm/工具/结果/错误/轮次），
 * 重启后不再只剩消息回退的 user/assistant。
 *
 * inject: ['slots'] — 框架保证 ctx.get('slots') 可用后才执行。
 */
import type { Plugin } from '../cordis/src/index.ts'
import { getEventLog, isSessionEventsReadable } from '../storage/event-log'
import { forEachEventPage } from '../storage/event-page-reader'
import { TrajectoryPanel } from '../../components/TrajectoryPanel'

interface TrajectoryStep {
  id: string
  sessionId: string
  type: 'llm_call' | 'tool_call' | 'tool_result' | 'user_input' | 'assistant_output' | 'error' | 'turn_end'
  data: any
  timestamp: number
  duration?: number
}

/** 事件日志中的轨迹事件类型。 */
const TRAJECTORY_EVENT_TYPE = 'trajectory_step'
/** 批量落库间隔（ms）—— EventLog.append 每次全量持久化文件，逐条写会卡。 */
const FLUSH_INTERVAL_MS = 2000
/** 每会话内存步骤上限。 */
const MAX_STEPS_PER_SESSION = 1000

class TrajectoryService {
  private steps: Map<string, TrajectoryStep[]> = new Map()
  private listeners: Array<(sessionId: string, step: TrajectoryStep) => void> = []
  /** 待落库批次（sessionId → 步骤原始数据），DB 未就绪时保留重试。 */
  private pending: Map<string, Array<{ type: string; data: any; duration?: number; timestamp: number }>> = new Map()
  private flushTimer: ReturnType<typeof setInterval> | null = null
  /** 历史回放：已从事件日志分页加载完成的会话 / 正在加载的 promise / 已投递的 step id */
  private loadedSessions: Set<string> = new Set()
  private loadingSessions: Map<string, Promise<void>> = new Map()
  private deliveredStepIds: Map<string, Set<string>> = new Map()

  constructor() {
    // 周期 flush：把 pending 批量写事件日志（一次事务 + 一次文件持久化）。
    this.flushTimer = setInterval(() => { this.flushAll() }, FLUSH_INTERVAL_MS)
  }

  record(sessionId: string, type: TrajectoryStep['type'], data: any, duration?: number) {
    const step: TrajectoryStep = { id: crypto.randomUUID(), sessionId, type, data, timestamp: Date.now(), duration }
    // 内存（实时订阅推送；DB 异常时的兜底）
    if (!this.steps.has(sessionId)) this.steps.set(sessionId, [])
    const sessionSteps = this.steps.get(sessionId)!
    sessionSteps.push(step)
    if (sessionSteps.length > MAX_STEPS_PER_SESSION) sessionSteps.shift()
    this.notify(sessionId, step)

    // 持久化批次（异步周期落库，不阻塞主循环）
    if (!this.pending.has(sessionId)) this.pending.set(sessionId, [])
    const batch = this.pending.get(sessionId)!
    batch.push({ type, data, duration, timestamp: step.timestamp })
    if (batch.length > 200) this.flushSession(sessionId) // 批过大提前落
    return step.id
  }

  /** 落库单个会话的 pending 批次。DB 未就绪时保留待重试。 */
  flushSession(sessionId: string): void {
    const batch = this.pending.get(sessionId)
    if (!batch || batch.length === 0) return
    this.pending.delete(sessionId)
    try {
      getEventLog().appendBatch(
        sessionId,
        batch.map((b) => ({
          type: TRAJECTORY_EVENT_TYPE,
          payload: { step: { id: crypto.randomUUID(), sessionId, type: b.type, data: b.data, timestamp: b.timestamp, ...(b.duration === undefined ? {} : { duration: b.duration }) } },
        })),
      )
    } catch {
      // DB 未就绪（启动早期）/异常：放回队列下次再试；诊断数据可容忍延迟。
      const retained = this.pending.get(sessionId) ?? []
      this.pending.set(sessionId, [...batch, ...retained])
    }
  }

  flushAll(): void {
    for (const sessionId of [...this.pending.keys()]) this.flushSession(sessionId)
  }

  /** 返回会话轨迹：先落库，再从事件日志回放（含历史+本次运行）。 */
  getSessionTrajectory(sessionId: string): TrajectoryStep[] {
    this.flushSession(sessionId)
    /**
     * ## 第 61 轮：**读不到事件时不许返回空**（面板会说"没有轨迹"，而运行内的步骤就在内存里）
     *
     * `readAll(sid)` 在该会话的事件镜像没加载完时返回空数组（读路由的既定行为），
     * 而原来那条路径**成功返回 `[]`** —— 比 `catch` 分支还糟：`catch` 至少会退回内存里的
     * 本次运行步骤，正常路径反而把它们丢掉了。启动后第一次打开轨迹面板就是这个形态。
     *
     * 处置：**读不到 → 退回内存**（并保留 `catch` 的同一条退路）。
     * 这里不改"事件是权威"的结论：能读到就仍然以事件日志为准（含历史 + 本次运行）。
     * 本方法是**同步**的（面板直接渲染返回值），所以这里不能用 `whenSessionEventsLoaded`
     * 去等 —— 等的版本属于"把面板改成异步"，那是产品改动，不在本轮范围。
     *
     * ## 2026-12 事件读收口：同步 API + 后台分页回放
     *
     * UI 调用方是同步的（`TrajectoryPanel` 直接渲染返回值），所以签名不能改成 Promise。
     * 但读事件日志**不能**再走 `readAll`：首次调用返回内存里的本次运行步骤，同时在后台
     * 用 `forEachEventPage` 逐页回放历史；回放完成后合并进内存缓存，并通过既有的
     * `subscribe` 通道**只投递尚未交付过的步骤**（面板按增量 append）。
     * 后续调用直接返回合并后的完整列表；`loadSessionTrajectory()` 可等待回放完成（测试/诊断）。
     */
    if (!isSessionEventsReadable(sessionId)) {
      return this.steps.get(sessionId) || []
    }
    const current = this.steps.get(sessionId) || []
    const delivered = this.deliveredIds(sessionId)
    for (const s of current) delivered.add(s.id)
    if (!this.loadedSessions.has(sessionId)) {
      void this.loadSessionTrajectory(sessionId)
    }
    return current
  }

  /** 等待某会话的历史回放完成（幂等；错误时返回已缓存的内存步骤） */
  loadSessionTrajectory(sessionId: string): Promise<void> {
    const existing = this.loadingSessions.get(sessionId)
    if (existing) return existing
    if (this.loadedSessions.has(sessionId)) return Promise.resolve()
    const p = this.loadTrajectoryPages(sessionId).finally(() => {
      this.loadingSessions.delete(sessionId)
    })
    this.loadingSessions.set(sessionId, p)
    return p
  }

  private deliveredIds(sessionId: string): Set<string> {
    let set = this.deliveredStepIds.get(sessionId)
    if (!set) {
      set = new Set()
      this.deliveredStepIds.set(sessionId, set)
    }
    return set
  }

  /** 逐页回放历史轨迹；输出本身是列表，但只保留轨迹步骤（不是事件数组）。 */
  private async loadTrajectoryPages(sessionId: string): Promise<void> {
    const fromLog: TrajectoryStep[] = []
    try {
      await forEachEventPage(sessionId, (items) => {
        for (const ev of items) {
          if (ev.type !== TRAJECTORY_EVENT_TYPE) continue
          const step = ev.payload?.step
          if (step && typeof step.type === 'string' && step.timestamp != null) {
            fromLog.push({
              id: step.id ?? `ev-${ev.seq}`,
              sessionId,
              type: step.type,
              data: step.data ?? {},
              timestamp: step.timestamp,
              ...(step.duration === undefined ? {} : { duration: step.duration }),
            })
          }
        }
      })
    } catch {
      // 事件表不可用：保留内存缓存（本次运行内），下次调用可重试
      return
    }
    const existing = this.steps.get(sessionId) || []
    const byId = new Map<string, TrajectoryStep>()
    for (const s of fromLog) byId.set(s.id, s)
    for (const s of existing) if (!byId.has(s.id)) byId.set(s.id, s)
    const merged = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp)
    this.steps.set(sessionId, merged)
    const delivered = this.deliveredIds(sessionId)
    for (const s of merged) {
      if (delivered.has(s.id)) continue
      delivered.add(s.id)
      this.notify(sessionId, s)
    }
    this.loadedSessions.add(sessionId)
  }
  getAllSessions(): string[] { return [...this.steps.keys()] }
  clearSession(sessionId: string) { this.steps.delete(sessionId); this.pending.delete(sessionId); this.loadedSessions.delete(sessionId); this.loadingSessions.delete(sessionId); this.deliveredStepIds.delete(sessionId) }
  subscribe(listener: (sessionId: string, step: TrajectoryStep) => void) { this.listeners.push(listener); return () => { this.listeners = this.listeners.filter(l => l !== listener) } }
  private notify(sessionId: string, step: TrajectoryStep) { this.listeners.forEach(l => { try { l(sessionId, step) } catch (e) { console.warn('[uiTrajectory] listener failed', e) } }) }
  dispose(): void {
    if (this.flushTimer) { clearInterval(this.flushTimer); this.flushTimer = null }
    this.flushAll()
  }
}

export const uiTrajectoryProvider: Plugin = Object.assign(
  (ctx: any) => {
    const service = new TrajectoryService()

    const dispose = ctx.provide('uiTrajectory', {
      record: (sessionId: string, type: any, data: any, duration?: number) => service.record(sessionId, type, data, duration),
      getSessionTrajectory: (sessionId: string) => service.getSessionTrajectory(sessionId),
      loadSessionTrajectory: (sessionId: string) => service.loadSessionTrajectory(sessionId),
      getAllSessions: () => service.getAllSessions(),
      clearSession: (sessionId: string) => service.clearSession(sessionId),
      subscribe: (listener: any) => service.subscribe(listener),
    })

    // Register React component to Slot — inject 保证 slots 可用
    const slots = ctx.get('slots')
    const unreg = slots.register({ name: 'app.trajectory-panel', id: 'r8-trajectorypanel', priority: 5 }, TrajectoryPanel)

    /**
     * 第 62 轮（清理第 4 包）：删掉 `conversation.session` 那条 `-sub` 注册 ——
     * 全仓复核后：`conversation.session` 这个槽位**没有任何出口**
     * （挂载点只存在于从未被渲染的 `components/ConversationSession.tsx`），
     * 真正在用的是上面 `app.trajectory-panel`。
     */

    return () => {
      if (dispose) dispose()
      service.dispose()
      unreg()
    }
  },
  { inject: ['slots'] }
)
