# Codem 新会话开工入口

> 基线：1.18.37 ｜ 2026-12-31，Windows 稳定版与 Android 预览包，验证范围见 09。

## 先读与核对

1. `docs/project-guide/00-AGENT-HANDBOOK.md` 提供开发规则和任务路由。
2. `docs/project-guide/09-CURRENT-STATE.md` 提供当前验证、已知问题和未验边界。
3. `docs/project-guide/02-CODE-MAP.md` 提供源码模块地图。
4. `docs/project-guide/08-ENGINEERING-GATES.md` 提供检查、测试和构建命令。
5. 重型审计与长任务再读 `docs/project-guide/20-HEAVY-TASK-HANDOFF.md`。

```powershell
pwd
git status -sb
git log --oneline -3
npx tsc --noEmit
npm run audit:docs
```

当前版本从 `package.json`、`src-tauri/tauri.conf.json` 和 `src-tauri/Cargo.toml` 核对。测试通过数取完整运行结果，记录日期和退出码。发布时的测试规模与后续开发工作区分别记录于 `09-CURRENT-STATE.md`。

## 项目与主链路

Codem 是 Windows 优先的 Tauri v2 + Rust + React/TypeScript 桌面 AI 编程助手。

- Agent 主链从 `App.tsx` 经 `LLMEngine`、`AgenticLoop` 到工具管线和事件落盘。
- 插件服务从 `config/codem.base.yml` 与平台 overlay 装配，UI 插件由 `loadUIPlugins` 装配。注册表与实际装配都要核对。
- 消息 JSONL 是权威追加日志，SQLite 提供索引与投影。主库、`content/index.db`、`search/index.db` 分别承担元数据、内容和搜索职责。
- 主聊天使用 200 条窗口，完整历史与事件走分页。跨窗口导航由完整 turn outline 提供。
- 桌面远程网关服务 PC 远程访问，Host 服务 Android 本机模式。Flutter 客户端和 Android 调试壳的证据边界见当前状态文档。
- 1.18.37 改进事件归档、消息历史窗口、会话删除、任务完成态、取消链路和 Android Host 文件预览；v1.18.36 新增 Weilai API 六组Key与随包Computer Use（Next）。

## 改动与验证

先为确认的缺陷写可复现判据，再修实现，以旧实现或变异证明判据能够失败。定向测试通过后运行全量和相关结构门禁，按需做隔离数据的应用验证。

存储改动须核对日志耐久标记、删除墓碑、分页上限、失败重试和旧数据。界面异步操作须核对切换会话、关闭面板及旧请求迟到。模型、插件和设置须追踪真实读写键及运行时刷新路径。

工作区可能含用户的未跟踪评审图、运行记录和外部插件工程。只操作明确归属本任务的文件。真实库钻取使用 `tools/maintenance/read-only-db.mjs` 创建副本。

历史版本故事留在 CHANGELOG 与工程交接日志，当前功能查 `04-FEATURE-MODULES.md`，文件职责查当前目录清单。发布前要核对本地资产、签名、锁文件、当前工作区来源与远端状态；发现差异不可默认为通过。
