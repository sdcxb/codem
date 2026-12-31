# 07 · Rust 后端与 IPC 命令面

> 基线：1.18.37 ｜ 2026-12-31（按当前源码核对；运行/测试证据见 `09-CURRENT-STATE.md`）
> 代码：`src-tauri/src/main.rs` 只调用 `codem_lib::run()`；`src-tauri/src/lib.rs` 配置应用并在 `generate_handler!` 注册命令。按模块读功能，不依赖会漂移的行数。
> 口径：注解、handler 注册、存储仓储命令是不同计数；本文件不复述旧 116 / 139 数字，当前基线见 `BASELINE.json`、08 / 09。
> 本轮存储归档、Host 文件/取消契约、base64 读上限与后端风险修复见 [`TECHNICAL-DEBT-AUDIT.md`](TECHNICAL-DEBT-AUDIT.md)；其中明确列有仍待集成验证的事项。

---

## 1. 文件地图

| 文件 | 职责 |
|---|---|
| `src-tauri/src/lib.rs` | 应用入口与 `generate_handler!`；窗口、进程、PTY、MCP、HTTP、托盘 |
| `src-tauri/src/storage.rs` | 数据根解析；存储调用分流至主库、内容、搜索、文档库 |
| `src-tauri/src/secret.rs` | Windows DPAPI 凭据封存（`dsh1:`） |
| `src-tauri/src/child_job.rs` | Windows Job Object 进程生命周期 |
| `src-tauri/src/runtime_log.rs`、`crash_evidence.rs` | Rust 日志、WebView 崩溃/心跳取证 |
| `src-tauri/src/legacy_cleanup.rs` | **已移除 OFM** 的旧进程、目录与随包残留升级清理；不再托管模型服务 |
| `src-tauri/src/http_stream.rs` | Weilai API 兼容流代理及取消 |
| `src-tauri/src/documents/` | 项目文档摄取、抽取、PDF 页渲染及 OCR |
| `src-tauri/src/js_sandbox*.rs` | Boa 单次 / 会话 JS 沙箱 |
| `src-tauri/src/ilink/` | 微信 iLink 传输层 |
| `src-tauri/src/phone/` | PC 网关、AA 回环引擎桥与 gateway client；**不是 Android 本机 Host** |
| `src-tauri/src/phone/gateway/` | PC 远程唯一入口，服务桌面自己的项目/会话 |
| `src-tauri/src/main.rs` | 只调用 `codem_lib::run()` |
| `src-tauri/codem-db/src/{engine,repo,crud,migrate}.rs` | SQLite 引擎、仓储、白名单 CRUD、迁移 |
| `src-tauri/codem-db/src/{content,search,docs}.rs` | 消息内容、会话全文搜索、项目文档索引侧车 |
| `src-tauri/codem-db/src/{lib,config,audit,schema,error,fts,authorizer}.rs` | 命令白名单/配置/删除审计/schema/错误码/FTS/SQL 白名单 |
| `src-tauri/codem-db/sql/` | 主库及各独立库基础结构、迁移、FTS 定义，与 `schema.rs` 合读 |

> `#[tauri::command]` 分布于多个模块；被注解不自动等于已在 `generate_handler!` 注册，注册了也不代表前端有调用入口。勿再找已经删除的 `ofm.rs`。

---

## 2. 命令面（按 handler 与调用分层）

| 域 | 数 | 命令 |
|---|---:|---|
| 文件系统 | 22 | `read_file` `read_file_lines` `read_text_window` `read_file_base64` `write_file` `append_file` `list_directory` `list_directory_sandboxed` `delete_file` `rename_file` `make_directory` `path_exists` `file_version` `get_system_temp_dir` `get_app_data_dir` `get_default_cwd` `glob_search` `delete_directory` `delete_directory_permanent` `open_folder_dialog` `open_file_external` `reveal_item_in_dir` |
| 沙箱判定 | 4 | `check_path_in_workspace` `get_process_token_info` `resolve_canonical_path` `resolve_canonical_paths` |
| 命令执行 / PTY | 6 | `execute_command` `kill_session_processes` `spawn_pty` `write_pty` `resize_pty` `close_pty` |
| 存储 | 8 | `storage_invoke` `storage_batch` `storage_health` `storage_integrity_check` `storage_checkpoint` `storage_capabilities` `storage_info` `storage_migrate_progress` |
| 文档字节 / 摄取 / OCR | 15 | `documents_blob_begin` `documents_blob_append` `documents_blob_finish` `documents_blob_abort` `documents_ingest` `documents_cancel` `documents_jobs` `documents_rebuild` `documents_read` `documents_pdf_probe` `documents_ocr_pending` `documents_render_page` `documents_ocr_write` `documents_ocr_finish` `documents_ocr_mark_failed` |
| MCP / HTTP / 解压 | 11 | `mcp_stdio_connect` `mcp_stdio_request` `mcp_stdio_disconnect` `dsh_cua_mcp_info` `http_get` `http_post` `http_stream` `http_stream_cancel` `http_download` `http_download_ext` `extract_zip` |
| 窗口 / 托盘 / 宠物 / 材质 | 13 | `create_pet_window` `show_pet_menu` `close_pet_window` `resize_pet_window` `set_pet_window_geometry` `resize_pet_window_anchored` `hide_to_tray` `show_from_tray` `quit_app` `update_tray_language` `create_browser_window` `close_browser_window` `native_material` |
| 认证 / 密钥 | 7 | `secret_backend_available` `secret_seal` `secret_unseal` `set_secret_env_policy` `mimo_read_auth` `mimo_delete_auth` `mimo_login` |
| 配置 / provider / 消息桩 | 8 | `get_providers` `add_provider` `remove_provider` `get_default_model` `set_default_model` `get_default_agent` `set_default_agent` `send_message` |
| JS 沙箱 | 6 | `js_run_sandboxed` `jsvm_host_reply` `js_sandbox_open` `js_sandbox_eval` `js_sandbox_call_function` `js_sandbox_close` |
| 微信 iLink | 5 | `ilink_status` `ilink_start_login` `ilink_login_submit_verify` `ilink_logout` `ilink_send_text` |
| 桌面网关与设备同步 | 11 | `gateway_start` `gateway_stop` `gateway_status` `gateway_pair_start` `gateway_devices` `gateway_device_revoke` `gateway_publish_event` `gateway_workspace_list` `gateway_workspace_stat` `gateway_workspace_read` `gateway_client_rpc` |
| 回环桥 / AA | 9 | `remote_respond` `aa_account_login` `aa_account_send_code` `aa_account_logout` `aa_account_status` `aa_connect` `aa_connector_start` `aa_connector_stop` `aa_connector_status` |
| 旧插件升级清理 | 1 | `cleanup_legacy_free_model_plugin` |
| 日志 / 崩溃 | 3 | `log_renderer_event` `log_renderer_heartbeat` `take_renderer_crash_marker` |
| 系统 / 安装 / 其它 | 3 | `get_system_info` `get_installer_default_lang` `codegraph_install` |

> **内存桩**：`send_message` 只 `emit` 后返回 `Ok(())`；`get_providers/add_provider/...` 的初始 `api_key` 是空串、默认模型硬编码 `gpt-4o`。不要据这些命令推断后端有 LLM 客户端。

---

## 3. `execute_command`：进程模型

**入参**：`command`、`cwd`、`timeout_ms`、`shell`、`bash_path`、`session_id`、`allow_secret_env`。前端按 camelCase 传参。`secret_env.rs` 默认对命令、PTY 和 MCP 子进程过滤宿主环境敏感项；显式策略与 MCP 自配环境另算。Shell 执行器先设置 `stdin(null)`，以便交互式 CLI 不等待桌面输入。

### 3.1 执行器选择（不静默回退）

- `bash`：走 `-c`；只认显式路径 / 环境变量 `CODEM_SHELL_OPS_BASH` / `CODEM_BASH_PATH` / Git 三个标准位置；找不到返回 `E_SHELL_OPS_NO_BASH`，**不退回 PowerShell**。
- 否则 PowerShell：`-NoProfile -NonInteractive` + `chcp 65001` + 4 条 .NET 编码设置 + `PYTHON*` 三件套。
- `CREATE_NO_WINDOW 0x08000000`（避免黑框）。

### 3.2 超时 / 杀树 / 输出

- 默认命令超时 600s，夹在 1s–1h；命令执行轮询约 50ms；
- 超时/取消：`taskkill /T /F` 杀进程树（退出码 128 视为已死）；
- 进程 stdin 为空，避免交互提示挂住。Windows `child_job.rs` 启用 `KILL_ON_JOB_CLOSE`，`execute_command` 与 `mcp_stdio_connect` 分别尝试 `assign` / `assign_pid`；失败记录警告，不等于所有子进程必然回收；
- 输出上限 50,000 / 10,000 字符；**读取阶段**即丢弃超额（不读会堵管道），截断如实标注；
- stdout/stderr 各一读线程，防互等死锁；超时路径 `abandon + 有界 join 2s + WARN`；
- 会话→pid 表 `exec_processes`；`kill_session_processes` 杀树；
- 返回 `{ stdout, stderr, exitCode }`；日志 mask + 截断。

> ⚠️ `execute_command` 函数体内**没有 sandbox/workspace 判定**；`cwd` 任意。写文件有沙箱判定，跑命令没有——这是明确的安全边界差异。

---

## 4. PTY 终端

- `portable-pty 0.8`；`PtyMap = Arc<Mutex<HashMap<String, PtySession>>>`；
- `spawn_pty`：id `pty-<uuid>`；Windows 恒 `cmd.exe`；初始 24×80；
- 读线程 emit `pty-output` / `pty-exit`；
- `write_pty` 直接 `write_all`；`resize_pty` 走 `MasterPty::resize`；
- `close_pty` 先杀树再 `child.kill`；
- 隔离仅按 id；Rust 侧无 TTL / 无每会话上限，回收靠前端；
- `quit_app` 排空全部并 no-wait 杀树。

---

## 5. 存储引擎（Rust 视角）

```text
storage_invoke(command, params)
  → storage.rs 参数解码（不接受 SQL）
  → documents.* 单独交给 DocsEngine；其它走 codem-db COMMANDS 白名单
  → dispatch（未登记 = UNSUPPORTED）
  → repo/crud（表/列双白名单）
  → Engine::write_tx / read
```

- `storage.rs` 把阻塞工作交给后台线程；每库各有连接锁，不提供跨库事务。主库保存项目、设置、事件等，`content/index.db` 在迁移确认后承载消息、工具和附件，`search/index.db` 承载可重建 FTS，`documents/index.db` 按需打开。消息权威日志仍是 `sessions/<sid>.jsonl`；
- `storage_migrate_progress` 不排队等待持锁迁移。`storage_info` 报位置和配置；真实路由、恢复或降级还要看 `storage_health`、`content.health`、`search.health`；
- 分页 5000 行 / 16 MiB；limit 夹住；字节预算截断 + `has_more`；
- authorizer 禁 `ATTACH/DETACH`、`load_extension`、`writable_schema` 读写、12 个危险 PRAGMA 写；
- 重试依据宿主返回的 `retryable` 和命令幂等性；`storage_batch` 顺序执行，失败可部分完成；
- 删除审计与触发器见 `codem-db/src/audit.rs`，不能据 `schema.sql` 的业务表数推断实际物理表数。

> 数据模型/表/迁移/维护的完整说明见 `06-DATA-STORAGE.md`。

---

## 6. 安全边界

### 6.1 凭据（`secret.rs`）

- 裸 FFI `CryptProtectData/UnprotectData`；`dwFlags=0` 绑当前用户；
- 格式 `dsh1:<hex>`；失败必 `UNAVAILABLE`，不降级；
- 空串拒绝封存；非 Windows 明确不可用；
- 换机/换账户解不开，但密文保留、不丢数据；调用方若误判“未配置”会丢 Key。

### 6.2 路径沙箱

- 三处共用：`resolve_sandbox_path`（存在 canonicalize；不存在解析最近已存在祖先）+ `path_within_workspace`（逐组件 + Windows 大小写折叠；剥 `\\?\`）；
- `write_file` 缺省按开；`allowed_roots`；三处调用点；
- 原子写：tmp + fsync + rename；
- 删除守卫：空路径/盘根拒绝；
- zip-slip：`enclosed_name`。

### 6.3 CSP / capabilities

- `tauri.conf.json` CSP：无 `unsafe-eval`，含 `wasm-unsafe-eval` / `unsafe-inline`；
- `withGlobalTauri: true`；主窗 `transparent`、`decorations:false`、`devtools:false`；
- `capabilities/default.json`：windows `["main","pet"]`，含 `shell:allow-execute`、`fs:read-all`、`fs:write-all`；
- 两窗共用 capability 不等于已实测每条自定义命令的可达性；还要核对注册和命令内的限制。

### 6.4 参数校验

- `execute_command` timeout clamp；
- `glob` limit 1..200000 / 深度 32 / 结果 20000；
- 当前开发树的 `read_file` 文本、base64 与 `read_file_base64` 整读共享编码前 50 MiB 限制，超大文本改用窗口读取；
- `storage` limit 夹住。

---

## 7. 随包 Computer Use（Next）、模型传输与升级清理

- `tauri.conf.json` 打包 `resources/dsh-cua/`、`resources/pdfium/` 与 `resources/host/web/`。前者内含 Node、DSH 与 Windows helper；后者是网关静态 UI，**不是桌面 Host 进程**。
- `dsh_cua_mcp_info` 解析随包路径与 `dsh-cua-home` / `dsh-cua-workspace`，返回启动描述；TS `core/mcp/dsh-cua.ts` 优先尊重已有同名 `dsh-cua` 配置，否则通过 stdio 启动随包服务。`cua_get_api_reference` / `cua_run_code` / `cua_reset` 是 MCP 工具而非 Tauri 命令；`cua_run_code` 还要过 Codem 电脑操作模式和会话审批。无需用户另装 DSH。
- Weilai API 在 TS 侧注册六组独立 provider，`weilai-transport.ts` 的 HTTPS 域名匹配与 Rust `http_stream.rs` 的 URL 校验是两层职责；流和取消分别走 `http_stream` / `http_stream_cancel`。
- 历史 Our Free Model 已删除。`legacy_cleanup.rs` 仅按旧进程归属证据回收并清理旧扩展及资源；`core/storage/legacy-free-model.ts` 移除历史设置、动态目录及方案引用。该清理与随包 CUA 的 Node 无关。

---

## 8. 桌面远程网关 / 桌面引擎桥 / AA / iLink

### 8.0 桌面远程网关（`phone/gateway/`）—— PC 远程唯一入口

- 拓扑：Flutter 客户端或浏览器 → 网关 HTTP（回环优先 `127.0.0.1:41873`，端口占用时退随机端口）→ `remote-request` → 桌面 WebView `desktop-engine.ts` / `gateway-engine.ts`。数据属于桌面；跨设备连接需外部通道或调试转发。
- `App.tsx` 按 `codem-gateway-autostart` 默认自启。设备记录在 `phone-pairing.json`，保存设备信息与 token 摘要；正常重启可恢复，单台撤销由 `gateway_device_revoke` 处理。手动 `gateway_stop` 清空配对，不等同桌面重启。
- `gateway_pair_start` 生成 6 位一次性码（5 分钟），认领后使用 HttpOnly 设备 cookie。符合回环、`*.ts.net`、有效登录头且非 Funnel 等条件的 Tailscale Serve 可自动登记；Funnel 与普通反代仍需配对。网关检查 Host 与 Origin；RPC 和事件流需设备身份，公开静态页不是数据权限。
- `host.hello` 返回实际能力；已接 `project.list/create`、`session.list/get/create`、`prompt.send`、`run.cancel`、审批、事件、工作区只读、变更与 diff。敏感读取走审批。`run.guidance`、`plugins.list`、`attachment.put` 未开放，不能从 Android 本机能力推断网关能力。
- 设备同步使用 `sync.pull/push/memory/snapshot`；另一台桌面客户端通过 `phone/gateway_client.rs` 发起 RPC。设置页的同步 Host 指网关提供端电脑，不是 Android Host。
- 安全边界：旧 LAN/TLS/二维码配对与**桌面 Host sidecar 已退役**；不要在这里加回第二套“连电脑”地址/配对码。

### 8.1 桌面引擎桥（AA 数据面，`phone/mod.rs`）

- 拓扑：只绑 `127.0.0.1:0` 的 bridge；**没有** LAN/TLS/0.0.0.0/静态手机页/配对 cookie；
- 准入：每次 `start_bridge` 随机生成 32 字节内部 token（`x-codem-bridge`），只有 AA connector 拿得到；恒定时间比对；
- 配对：旧 LAN 配对（二维码/批准/自签 CA/中继）已移除；AA 账号不共用网关配对设备列表；
- 引擎缺席返回 504；`remote_respond` 是唯一回填命令；
- AA connector 把 AA 服务端请求转给 bridge；账号/设备凭据落 `phone/aa-account.json`（目录名沿用，避免破坏已登录用户）；
- 换环境即失效：AA 需要重新登录。**这条桥只是 AA 的数据面，不是 PC 远程入口**；Host 也不再承担 PC 远程。

### 8.2 iLink（`ilink/`）

- 只做传输层：登录/轮询/收发/登出；
- 微信桥（renderer 侧 `wechat-bridge.ts`）负责 peer→会话→agent 回合→回复。

### 8.3 Android 本机模式不是桌面 IPC

`mobile/lib/platform/local_host.dart` 经 `codem/local_host` MethodChannel → `MainActivity.kt` → `LocalHostRuntime.java` / `HostSupervisor.java` → 设备内 PRoot 与 `packages/host/`。模型密钥由 `LlmSecretStore.java` 对接 Android Keystore；本机工作区、数据和端口鉴权都在手机端。`android-shell/` 是另一个 WebView 壳。静态接线不证明 arm64 真机保活或真实模型调用通过。

---

## 9. JS 沙箱

- `boa_engine 0.22`，动机：CSP 无 `unsafe-eval` + asyncify 只能挂起一次；
- 预算：1e6 循环 / 200 宿主调用；
- 会话级：一线程一 VM；
- 闸门只在 TS 侧（Rust 侧不判）；
- 用于 `run_code` / `workflow`。

---

## 10. 窗口 / 托盘 / 宠物 / 日志 / 更新

- **窗口**：主窗初始最大化，配置 1200×800，min 800×600；宠物窗透明/无边框/置顶/不入任务栏。`run()` 设置 WebView2 取消后台节流参数，实际运行效果要单独观察；
- **材质**：Win11 Mica → 失败 Acrylic(18,18,18,100) → 不透明；`native_material` 命令返回类型；macOS vibrancy；
- **托盘**：失败不阻塞；退出 2.5s flush 兜底；主窗 `prevent_close` 交前端，宠物窗直关；
- **日志**：按日、4 MB/段、目录 24 MB、14 天、脱敏、单行 8 KB；`active-run.json` 正常退出删除；
- **崩溃**：`ProcessFailed` → 崩溃标记；`log_renderer_event` / `log_renderer_heartbeat` / `take_renderer_crash_marker`；
- **WebView2**：`run()` 创建环境前补充三个后台计时/遮挡降频参数；存在参数时追加，已有禁用开关时不覆盖。
- **更新**：GitHub `latest.json` + minisign 公钥；`createUpdaterArtifacts`；NSIS 简中/英。

---

## 11. 风险（按影响排序）

1. **权限边界不同**：`execute_command` 不按 cwd 限制工作区是现有设计；前端审批和文件操作沙箱不等于 OS 级隔离。
2. **进程回收**：检查 Job Object 绑定结果、PTY 关闭和异常退出分别走哪条路径；不能根据部分入口推断整机无孤儿。
3. **内存桩**：`send_message`、provider 增删、默认模型和默认 agent 不是实际模型请求链。
4. **存储**：`storage_batch` 不是跨文件事务；内容/元数据/搜索须逐层校验，不能只检查主库行数。
5. **凭据可移植性**：DPAPI 依赖当前 Windows 用户环境，AA 可能需要重新登录；勿将换机后不可解封当作未配置。

---

## 12. 改 Rust / IPC 的检查清单

- [ ] 新命令：`#[tauri::command]` + `generate_handler!` 注册；前端 `invoke` 参数与 Rust 形参数量一致（`TAURI-ARITY-1/2`）。
- [ ] 新存储命令：`codem-db/src/lib.rs` 的 `COMMANDS` 白名单 + 对应仓储模块 + `storage.rs` + 前端 `rust-port.ts` + 契约测试。
- [ ] 改数据根：只读 `storage.rs` 的 `resolve_db_path` / `isolated_data_home`；不要新增第二个 `app_data_dir_path()` 调用点。
- [ ] 改凭据：只走 `secret_seal/unseal`；失败不降级；不要把明文写日志。
- [ ] 改执行器：同步 `shell-ops` 策略（拒绝 PowerShell 5.1）、超时 clamp、杀树、输出上限、`CREATE_NO_WINDOW`。
- [ ] 改窗口/宠物：同步 capability、`tauri.conf.json`、前端多页构建 `vite.config.ts`。
- [ ] 跑 `cargo test --lib`（Rust 单测）+ `npm run db:test`（存储金样本）+ `npm run audit:command-parity`。
