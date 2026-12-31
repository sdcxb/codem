# 09 · 当前状态、验证与未验边界

> 基线：1.18.38 ｜ 2027-01-01，Weilai API 设置面板和供应商凭据清除修复。

## 0. 接手快照

本版包含 Weilai API 单面板提交 `f6a87bf3`，以及清空 Key 后旧模型仍可见的修复。上版审计记录见 `TECHNICAL-DEBT-AUDIT.md`，逐文件职责见 `FILE-INVENTORY.md`。

先核对 `git status`，区分本轮源码改动与用户已有的未跟踪评审材料、运行记录和独立插件工程。

## 1. 版本与发布

| 项 | 当前事实 | 证据 |
|---|---|---|
| 源码版本 | 1.18.38 | package、Tauri配置和Cargo清单 |
| 发布入口 | [Codem v1.18.38](https://github.com/sdcxb/codem/releases/tag/v1.18.38)；发布成功后以GitHub Latest和远端资产核验为准 | `gh release view v1.18.38 --json targetCommitish,assets,isDraft,isPrerelease` |
| 发布资产 | Windows x64 NSIS/MSI与updater签名、latest.json、市场索引与签名、Android 1.1.0 build11838两ABI预览包，共9项 | updater manifest验签；公开后对比9项size/SHA |
| 发布源码 | 当前 tracked 改动与已提交的 Weilai 单面板改动 `f6a87bf3` | 仅精确审阅过的 tracked 路径可进入发布提交 |
| Node / npm / rustc | 24.19.0 / 11.17.0 / 1.97.1 | 本轮命令实测 |

上版 v1.18.37（`0ddd71d5`）发布后的 `market-sign` 工作流会更新索引签名。应下载线上签名并用仓库公钥验签，不能只比较签名字节。未做 Windows 整包隔离数据 GUI 回归或 Android arm64 真机验收。

### v1.18.38全量测试

| 检查 | 本轮结果 |
|---|---|
| 全量 Vitest（`--testTimeout 30000`） | **1081文件 / 11004用例：10986通过、18跳过、0失败** |
| 文档和文件目录 | `audit:docs`通过；文件职责目录3716项无漂移 |
| 可达性与上报点 | 1049生产文件/1010可达；325/325上报点通过 |
| 变异证据 | 89波全部有效、恢复且锚点不过期 |
| TypeScript | 主工程 `tsc --noEmit` 通过 |

## 2. 当前功能与架构

- Agent主链为 `App.tsx` → `LLMEngine` → `AgenticLoop` → provider/工具管线 → 消息和事件持久化。
- 非UI服务从base YAML与平台overlay装配，UI插件由 `loadUIPlugins` 装配。注册、装配、实际消费者均需核对。
- JSONL为消息权威日志。主库、内容库和搜索库承担不同职责，主聊天保持200条窗口，完整历史走分页，导航覆盖完整turn outline。
- 1.18.36已有Weilai API六组Key、随包Computer Use（Next）及DSH外部插件升级修复。Our Free Model已经退役，遗留清理用于升级。
- 设置有24个分区，`device-sync` 已纳入导航、搜索和渲染。
- PC远程使用桌面网关，Android本机使用设备自己的Host和数据。Flutter本机Host桥接已经实现。

详细功能与入口见04，数据协议见06，后端见07。

## 3. 本轮验证记录

### v1.18.37 技术债审计历史基线

| 检查 | 本轮结果 |
|---|---|
| 起点 `tsc --noEmit` | 通过，退出码0 |
| 起点完整Vitest | 1076文件，10934用例，10915通过、18跳过、1个SQL-34b并发时延超限 |
| 起点失败诊断 | `storage-quiet-log` SQL-34b超5000ms，定向40/40通过；同一变异重复全仓AST扫描造成资源敏感 |
| 文档新鲜度回归 | 11/11通过，初版10项判据中旧门禁9项失败 |
| 交接提示词命令 | 旧脚本语法错误已复现，修复后实际子进程输出判据通过 |
| 静态结构检查首轮 | 存储边界、未接线、schema/command parity、行构造器、写返回、样式/颜色/正则、服务分类、可达性、控制字节、CSS契约通过 |
| 脚本语法首轮 | 发现 `tools/handoff/prompt.mjs` 模板串语法错误，已修复并定向通过 |
| knip | 起点79/46、36/30，逐符号清理后恢复exports46/46、types30/30、duplicates9/9，无基线调整 |
| 完整audit整链 | 已执行到部分评测脚手架检查后停止，剩余按具体功能与静态门禁独立执行 |
| 桌面Rust完整库测试 | 293通过、6忽略、0失败，退出码0 |
| `npx vitest run --coverage --testTimeout 30000` | **1080文件 / 10991用例：10973通过、18跳过、0失败**，约253秒，退出码0 |
| 覆盖率全局 | 行74.06% / 分支62.24% / 函数66.33% / statements71.02%；现有阈值检查通过 |
| 覆盖率分区 | storage 行86.25% / llm80.55% / session81.79% / diagnostics100% |
| 按文件覆盖率地板 | **320个文件全部通过** |
| Rust `codem-db` 最终完整离线测试 | **298通过 / 1忽略 / 0失败**，退出码0 |
| Rust应用库完整离线测试 | **293通过 / 6忽略 / 0失败**，退出码0 |
| TypeScript：主工程、Host、UI | 3份tsc命令退出码0 |
| 变异产物检查 | **87波全部具备有效红变异且恢复** |
| 文档、文件目录与结构门禁 | 通过，发布清单纳入9个变异规格后共3712个文件 |
| TypeScript/Vite生产构建 | `npm run build` 通过，exit0；Vite约28秒，保留已有大chunk体积warning |

10934是起点完整测试用例数；新增判据后当前为10991。无Coverage的清洁全量也以10973通过、18跳过、0失败通过。默认5秒预算在Coverage插桩/8 worker满载下造成5条既有耗时判据超时；Coverage复跑为30秒单测预算后通过，测试断言、coverage ratchet、按文件地板均未更改。只消除了测试时延误报，不放宽验证内容。

### 最近发布的历史记录

此前发布文档记录1076文件 / 10934用例，10916通过、18跳过，Rust codem-db 295通过、1忽略，桌面Rust 288通过、6忽略。这些数字保留为历史基线，本轮结果由上表和审计报告提供。

## 4. 源码核实后纠正的旧结论

| 旧文档结论 | 当前核对结果 |
|---|---|
| 免费模型插件仍可用 | 1.18.36已退役 |
| 导航仅覆盖当前窗口、5M启动迁移仍是P0 | 完整turn outline与迁移进度已交付，性能读数保留原测量条件 |
| 没有Job Object | `child_job.rs`设置KILL_ON_JOB_CLOSE，exec与MCP尝试assign；PTY覆盖仍需单独核对 |
| WebView2去节流未做 | 启动参数已有实现，性能效果按真实运行验证 |
| Android Flutter本机Host未接 | Dart桥、MainActivity和LocalHostRuntime已接入 |
| 网关不能新建会话/项目 | `session.create`、`project.create`已开放 |
| 网关没有单设备撤销/跨网从未验 | 设备持久化/单台撤销与隧道已有历史证据，新增环境仍需回归 |
| 设置分区23或22 | 当前24个，含设备同步 |
| 事件归档先写后删 | 审计起点实现先删后写，本轮按耐久顺序修复 |
| 文档门禁能保证当前入口新鲜 | 原先仅搜索正文版本，本轮改为校验当前入口头部声明 |

## 5. 未完成 / 未验证

### 5.1 模型与长会话

- 完整12任务配对评测仍需在同任务、模型、推理强度和资源窗口下重跑。历史1.18.0单轮Codem10/12、DSH9/12，报告为 `insufficient-repetition`。
- 长尾候选两轮token下降是观察结果，新闸门未每轮触发，因果尚未建立。
- 真实模型3并发稳定完成项目报告仍未证明。
- 1.18.33后台软压缩已有确定性判据，真实80万token会话的完整持久化与交互观感仍有未验范围。

### 5.2 移动与网关

- Android arm64的PRoot、WebView、OEM保活仍缺完整真机证据。x86_64模拟器结果与arm64分别记录。
- 网关当前未开放 `run.guidance`、`plugins.list`、`attachment.put`。客户端按能力位控制入口。
- Flutter 本机 Host 已接入。两份 APK 均为调试签名侧载预览包，非商店版。以 `--build-number 11838` 分 ABI 构建，打包前须分别准备同架构的本机运行资源。
- 相机、音频、富媒体、电池优化引导、第二台Tailscale手机端到端等按实际设备继续验收。

### 5.3 运行与工程

- PTY与其他派生进程是否全部纳入异常退出回收，需要逐入口验证。已有exec/MCP Job实现应保留。
- 托盘退出端到端耗时和黑框复测尚缺当前版本读数。
- 大型App、Agent循环、Settings与CSS文件增加跨模块审查成本。拆分需要行为覆盖和清晰边界。
- 当前目录清单与静态可达性检查的覆盖范围见各自报告。动态注册、平台入口和测试缝需要单独核对。

## 6. 已有机制与边界

消息日志耐久标记、删除墓碑、分页字节限制、模型视图与显示视图区分、存储写丢失可见性、静默聚合日志、后台维护让路等已有实现和判据。改变这些路径时追踪上游写入和下游历史/检索/恢复消费。

事件语义类型 `session_meta`、`compaction`、`tool_call`、`tool_result` 的保留策略应与归档调用一起验证。消息正文可重建性与事件时间线可重建性分别核实。

## 7. 文档维护

当前接手入口、01–09功能架构、11/12/20与短入口已进入本轮核对。历史总览保留版本正文，旧GAP账本顶部导向当前状态。文档新鲜度门禁检查首屏基线，逐文件目录由生成器维护。

历史设计与对标建议保留原时间和证据。任何新施工结论先对照当前代码、判据和用户任务复核。

## 8. 后续验收顺序

本轮修复先完成红绿与变异证据，再执行完整Vitest、类型检查、Rust契约、静态门禁与前端构建。涉及应用生命周期和交互的改动，使用隔离数据验证并记录实际覆盖。

尚需设备、外部服务或真实模型才能证明的事项继续列在§5。产品能力或发布范围的取舍按用户授权执行。

## 9. 既有决策

- 工作区写文件与命令执行具有各自契约。历史上只用cwd/字符串全面收紧命令曾误伤合法跨目录读取，此取舍见历史工程记录。
- E1+E2、持久pwsh和应用内自扫搜索曾按当时收益/风险决定暂缓，有新证据时重新评估。
- 开发本仓库的任务组织遵守AGENTS约定。产品长程目标模式按ADR-0006实现稳定契约、阶段验收与受控重规划。
- PC远程继续使用桌面网关，Android本机Host持有自己的数据，跨设备复用通过显式协议完成。

## 10. 核对命令

```powershell
git status -sb
git log --oneline -3
npx tsc --noEmit
npx vitest run
cargo test --manifest-path src-tauri/codem-db/Cargo.toml
npm run audit:docs
node tools/audit/scan-report-sites.mjs --check
node tools/audit/reachability-scan.mjs --check
node tools/audit/knip-gate.mjs
```
