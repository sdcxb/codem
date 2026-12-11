// @ts-nocheck
/**
 * @codem/session-persistence-sqlite — SQLite 会话持久化插件
 *
 * 将会话数据持久化到 SQLite，替代直接 import SessionStorage。
 * 可独立加载/卸载/热替换。
 *
 * 功能链路融入（文档 6.2 链路 E: 会话恢复链 + 链路 A: LLM 调用链）：
 * - 启动时：注册会话持久化服务，buildMessages() 可读取历史消息
 * - 停止时：消息不持久化，刷新后丢失 → 文档 6.4 核心链路: ❌ 消息丢失
 */
import type { Plugin } from '../cordis/src/index.ts'
import * as SessionStorage from '../storage/session'
import * as MessageStorage from '../storage/message'

export const sessionPersistenceSqliteProvider: Plugin = (ctx: any) => {
  const dispose = ctx.provide('sessionPersistence', {
    // Session CRUD
    createSession(session: any) { return SessionStorage.createSession(session) },
    listSessions(projectId: string) { return SessionStorage.listSessions(projectId) },
    getSession(sessionId: string) { return SessionStorage.getSession(sessionId) },
    updateSession(sessionId: string, updates: any) { return SessionStorage.updateSession(sessionId, updates) },
    /*
     * 第 44 轮：把 `confirmBulk` 透传出去。
     *
     * 删会话是**级联删除的源头**（sessions → messages / tool_calls / session_events），
     * Rust 侧按**真实影响行数**判定：超过 50 行必须显式声明"我知道这是批量删除"。
     * 这个 provider 是扩展点，调用方是插件 —— 它才知道自己是在响应用户的破坏性操作
     * （该传 true）还是在做对账/清理（不该传）。
     * **缺省不传**是刻意的：安全默认必须是"不确认"，否则闸门对插件路径形同不存在。
     */
    deleteSession(sessionId: string, opts?: { confirmBulk?: boolean }) {
      return SessionStorage.deleteSession(sessionId, opts)
    },

    // Message CRUD
    createMessage(msg: any, sessionId: string) { return MessageStorage.createMessage(msg, sessionId) },
    /*
     * 分页读（R3，无界会话收尾）：扩展点对外**优先**暴露有界读法。
     *
     * `listMessages(sessionId)` 会把整会话（日志合并 + 索引镜像 + 排序）读进内存，
     * 大会话上正是 WS2/WS3 要消灭的形态。新增的两个方法只读**一页**（≤500 条），
     * 与 UI/引擎同一条 keyset 契约；插件消费者应改用它们。
     */
    listMessagesPage(sessionId: string, opts?: any) {
      return MessageStorage.listMessagesPage(sessionId, opts)
    },
    listTimelinePage(sessionId: string, opts?: any) {
      return MessageStorage.listTimelinePage(sessionId, opts)
    },
    /*
     * 保留 `listMessages` 是**显式兼容**，不是默认读法：本仓库内没有消费者
     * （只有插件注册元数据），外部插件可能仍在用它。契约上它仍是"整会话读"，
     * 新增代码一律用上面的分页方法 —— 不要在这里悄悄改语义。
     *
     * @deprecated 用 `listMessagesPage` / `listTimelinePage`（有界）。
     */
    listMessages(sessionId: string) { return MessageStorage.listMessages(sessionId) },
    deleteMessagesByIds(ids: string[]) { return MessageStorage.deleteMessagesByIds(ids) },
    messagesToLLMMessages(messages: any[]) { return MessageStorage.messagesToLLMMessages(messages) },
  })

  return dispose
}
