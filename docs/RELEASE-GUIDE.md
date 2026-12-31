# Codem 发布指南（构建 + 签名 + GitHub Release）

> 来源：v1.9.0 发布成功经验（2026-09-01）。**直接跑 `npm run tauri:build` 会卡死**——updater 签名需要解密密钥，密钥是加密的（`rsign encrypted secret key`），tauri CLI 会等交互输入密码，超时无响应。

## 标准发布流程

### 1. 版本号 + 文档基线（同一提交）

修改三处（`src-tauri/Cargo.lock` 由构建自动更新，需单独 commit）：

- `package.json` → `version`
- `src-tauri/tauri.conf.json` → `version`
- `src-tauri/Cargo.toml` → `[package] version`

同步更新 `CHANGELOG.md`（顶部加 `## [x.y.z] - 日期` 条目）、`docs/PROJECT-GUIDE.md` 版本历史。

**然后刷新文档基线**（2026-10-26 起）：

```powershell
npm run docs:sync
# 按输出清单手改：
#   docs/project-guide/README.md          版本 / 发布 / HEAD / 测试基线
#   docs/project-guide/00-AGENT-HANDBOOK.md 基线表
#   docs/project-guide/01-PRODUCT-OVERVIEW.md 版本 / 规模
#   docs/project-guide/09-CURRENT-STATE.md §1/§3/§5/§7
#   CHANGELOG.md、docs/PROJECT-GUIDE.md 版本表
npm run audit:docs
```

- `docs:sync` 刷新 `docs/project-guide/BASELINE.json` 与逐文件职责目录，打印叙述性文档手改清单。
- `audit:docs` 检查当前入口首屏基线、必读文档、BOM、索引、必要章节与文件职责目录漂移。
- `npm run verify`、`npm run audit` 都已包含 `audit:docs`；不要绕过。
- 本仓 `.github/` 目前被 `.gitignore` 忽略；若以后启用 CI，把 `npm run audit:docs` 接到 CI 即可。
- **用户看的 Release Notes 不写“更新文档”**——这是维护者流程，写在本指南与门禁里即可。
- 文档更新必须和版本号在**同一个发布提交**里；不要等发版后再补。

### 2. 构建 + 签名（关键）

**必须设置签名环境变量后跑 tauri build**，否则卡在密码输入：

```powershell
cd C:\mimo-gui
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content .tauri\codem-updater.key -Raw).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "dummy"
node node_modules\@tauri-apps\cli\tauri.js build
```

关键点：

- 密钥是**加密的**（base64 头部 `untrusted comment: rsign encrypted secret key`），密码固定为 **`dummy`**（见 `build-release.ps1:38`）
- 空密码也会卡死（CLI 等交互输入）
- 项目根有 `build-release.ps1`（已 git 跟踪）封装了完整流程，可 `.\build-release.ps1` 直接跑

### 3. 生成 latest.json（updater 清单）

签名完成后生成 `latest.json`（tauri 不会自动生成）。
**别手写**，用现成的生成器 + 校验器（两者都在仓库里）：

```powershell
node tools/release/make-latest-json.mjs <x.y.z> "<本次更新说明>"
node tools\release\verify-update-manifest.mjs            # 本地四步：键/清单/签名/产物
node tools\release\verify-update-manifest.mjs --remote   # 外加比对 GitHub 上的 sha256
```

> ⚠️ **`platforms` 的键必须是 `windows-x86_64`**（第 54 轮真机查实的坑，见 `CHANGELOG` 1.16.85）。
>
> 这份文档**原来写的是 `platforms = @{ windows = ... }`** —— 那是 Tauri **v1** 的写法，
> v2 的更新器按 `{os}-{arch}-{installer}` / `{os}-{arch}` 找键
> （`tauri-plugin-updater-2.10.1/src/updater.rs:578-597`），两个候选都找不到就报
> `None of the fallback platforms ["windows-x86_64"] were found in the response platforms object`。
> 于是**从这份文档照抄出来的每一个版本，"检查更新"都是坏的**（界面显示"更新失败: …"，
> 诚实但不工作），而开发机上完全看不出来：清单能生成、资产能上传、端点也返回 200。
>
> 现在要**两个键都给**（同一个包、同一份签名）：
> - `windows-x86_64-nsis`：装成 NSIS 包时更新器**先**找它；
> - `windows-x86_64`：兜底（直接跑 `target/release/codem.exe` 时只找这一个）。
>
> **不要**再留 `windows` 这种 v1 键：它在这条链路上永远不会被读到，只会让下一个人以为写全了。
> `VERSION-5`（`src/test/version-consistency.test.ts`）已经把这个契约变成机器约束。

<details>
<summary>手写时的样子（仅供对照，请用上面的生成器）</summary>

```powershell
$Version = "x.y.z"
$nsisSig = (Get-Content "src-tauri\target\release\bundle\nsis\Codem_${Version}_x64-setup.exe.sig" -Raw).Trim()
$entry = @{
    signature = $nsisSig
    url = "https://github.com/sdcxb/codem/releases/download/v$Version/Codem_${Version}_x64-setup.exe"
}
$latestJson = @{
    version = $Version
    notes = "Codem v$Version"
    pub_date = (Get-Date -Format "yyyy-MM-ddTHH:mm:ssZ")
    platforms = @{ "windows-x86_64-nsis" = $entry; "windows-x86_64" = $entry }
} | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText("$PWD\latest.json", $latestJson, (New-Object System.Text.UTF8Encoding($false)))
```

（⚠️ 别用 `Set-Content -Encoding UTF8`：它会写 BOM，JSON 解析端会踩坑。）
</details>

### 4. 提交 + 推送

```powershell
git add src-tauri/Cargo.lock   # 版本同步
git commit -m "chore: sync Cargo.lock version to x.y.z"
git push origin master
```

### 5. 创建 GitHub Release + 上传资产

```powershell
gh release create v$Version --repo sdcxb/codem --draft --target (git rev-parse HEAD) --title "Codem v$Version" --notes-file ".preview-shot/release-v$Version.md"
gh release upload v$Version --repo sdcxb/codem `
  "src-tauri\target\release\bundle\nsis\Codem_${Version}_x64-setup.exe" `
  "src-tauri\target\release\bundle\nsis\Codem_${Version}_x64-setup.exe.sig" `
  "src-tauri\target\release\bundle\msi\Codem_${Version}_x64_en-US.msi" `
  "src-tauri\target\release\bundle\msi\Codem_${Version}_x64_en-US.msi.sig" `
  "latest.json"
# 另上传已验签的 stacks-index.json 和 stacks-index.json.sig，以及本次两种 ABI 的预览 APK。
# 用 gh release view 的 assets 逐项核对名称、大小、SHA-256，齐全后再公开。
gh release edit v$Version --repo sdcxb/codem --draft=false --latest
```

Release notes 从 `CHANGELOG.md` 对应版本段落取。

### 6. 验证

```powershell
gh release view v$Version --repo sdcxb/codem --json assets,isDraft,isPrerelease   # 本次共 9 项
```

> ⚠️ **发布后不要立刻用「检查更新」下结论**（第 61 轮实测）：`releases/latest/download/latest.json`
> 这个入口走 GitHub 的 CDN，**传播有几秒到几分钟的滞后**。本轮刚发布 1.16.90 后，
> 已装的 1.16.89 立刻 `updater.check()` 返回的是 **no update**（拿到的是上一版清单的缓存），
> 45 秒后再查就正确返回 `1.16.90`。所以：
> ①`verify-update-manifest.mjs --remote` 认的是**资产与签名的字节一致**（那个是即时的），
> ②"更新器能不能发现新版本"要**隔一会儿再查一次**再下结论，别把它当成更新链路坏了。

产物完整性检查：

- `bundle\msi\Codem_<ver>_x64_en-US.msi` + `.msi.sig`
- `bundle\nsis\Codem_<ver>_x64-setup.exe` + `.exe.sig`
- `latest.json`（含 signature + url）

## 关键路径

| 项 | 路径 |
|---|---|
| 签名私钥 | `.tauri\codem-updater.key`（348B base64，加密） |
| 公钥 | `.tauri\codem-updater.key.pub`（152B） |
| 签名密码 | `dummy`（定义于 `build-release.ps1`） |
| 发布脚本 | `build-release.ps1` |
| updater 公钥 | `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` |

## 教训 / 陷阱

- **不要信构建日志里的版本号**——`.codem-cache\tauri-build.log` 可能是旧构建残留。验证版本要看磁盘产物的 `VersionInfo.FileVersion/ProductVersion` + 文件时间戳。
- 签名密钥 `codem-updater.key` 已被 git 跟踪（`.gitignore` 注释说 "NEVER commit" 但历史提交已含），当前不阻塞发布；建议后续从仓库移除并轮换。
- `npx tauri` 在 PowerShell 传参可能解析失败，用 `node node_modules\@tauri-apps\cli\tauri.js` 直接调 CLI。

---

## 发布政策与说明模板（2026-10-07 起）

### 只发布稳定版

**过程版本不要发布到 GitHub Releases。** 中间版本（每次修复/试验的构建）只留在本地与 CHANGELOG，
需要时用安装包直接分发即可。

- **稳定版**由维护者指定；发布前先把该版本的 CHANGELOG 段整理成"面向用户"的说明（见下方模板）。
- 已经误发的过程版本应删除，只保留稳定版：

  ```powershell
  # 列出现有 release，确认保留清单
  gh release list --repo sdcxb/codem --limit 300
  # 逐个删除（保留 tag，历史可追溯；要连 tag 一起删加 --cleanup-tag）
  gh release delete <tag> --repo sdcxb/codem --yes
  ```

- **删除 release 不影响自动更新**：更新器读的是 `releases/latest/download/latest.json`，
  只要最新稳定版的资产与 `latest.json` 完好即可（删完建议跑一次
  `node tools/release/verify-update-manifest.mjs --remote` 复核）。

### 发布说明必须用标准样式

**不要**写成内部叙事（"我查到…""第 N 波""AI 修复反馈"这类）✗。标题用 `Codem vX.Y.Z`，
正文按下面模板：

```markdown
# Codem vX.Y.Z

**发布日期**：YYYY-MM-DD
**类型**：稳定版（Windows x64）
**下载**：`Codem_X.Y.Z_x64-setup.exe`（NSIS 安装包）· `Codem_X.Y.Z_x64_en-US.msi`（MSI）

## 本版要点
1. …（一句话一条，用户在意的结果，不写实现过程）

## 变更
### 新增与改进
### 修复

## 升级说明
- 是否需要手动操作、能否直接覆盖安装、能否回退

## 已知问题 / 后续

## 校验
- 附更新器签名 `.sig`；`latest.json` 平台键 `windows-x86_64-nsis`、`windows-x86_64`
```

写作纪律：

- **只写事实**：每条都能在 CHANGELOG 或真机取证里找到依据；不写"预计""应该已经"。
- **用户视角**：写"用户遇到什么、现在怎样"，而不是"改了哪个函数"。
- **不写内部编号**：波次号、内部测试代号、任务编号一律不进发布说明。
- **已知问题如实写**：包括"某类波动属模型侧方差、非构建缺陷"这种让用户少走弯路的结论。

### 发布命令

```powershell
# 说明写到文件（避免命令行长中文的引号问题）
gh release create vX.Y.Z --repo sdcxb/codem --title "Codem vX.Y.Z" --notes-file .preview-shot\_rn-X.Y.Z.md
gh release upload vX.Y.Z --repo sdcxb/codem `
  "src-tauri\target\release\bundle\nsis\Codem_X.Y.Z_x64-setup.exe" `
  "src-tauri\target\release\bundle\nsis\Codem_X.Y.Z_x64-setup.exe.sig" `
  "src-tauri\target\release\bundle\msi\Codem_X.Y.Z_x64_en-US.msi" `
  "src-tauri\target\release\bundle\msi\Codem_X.Y.Z_x64_en-US.msi.sig" `
  "latest.json"
# 改说明
gh release edit vX.Y.Z --repo sdcxb/codem --title "Codem vX.Y.Z" --notes-file .preview-shot\_rn-X.Y.Z.md
```


### 说明里**不许**出现什么（内部口径 ✗）

发布说明是给用户看的，不是给维护者看的。以下内容一律不写进 Release：

- **内部评测术语**：用例编号（`repo-06` 之类）、"采样波动 / 模型侧方差 / 翻盘率"、
  "阈值 / 判据 / 闸门"、内部测试代号与波次号 ✗
- **内部测量细节**：`ms/调用`、`ms/每 1k 输出`、"服务端占 99% / 客户端占 1%"、
  token 计量口径的变化 ✗
- **实现过程叙事**："我查到…"、"三次定位才到根因"、"单元测试没发现"、
  "此前借 X 绕开"之类 ✗ —— 用户关心的是**结果**，不是我们的排查过程。

### 说明里**应该**有什么

- **对标结果**（用户最关心的水平信息）：与参考实现（DSH）在**同一套任务、同一模型**下的水平对比，
  例如"12 个真实仓库修复任务 × 2 轮，本版 10/12，参考实现 9/12"；以及本版相对上一版的效率变化
  （如"长任务整体耗时下降约三成"）。结论要能一句话读懂，不附内部数据细节。
- **用户可观察的已知问题**：例如"首次打开曾被异常中断的会话会做一次日志抢救，可能多占用数秒"。
  与用户无关的评测细节不属于已知问题，写进工程交接文档即可。

> 判断标准一句话：**这条信息，用户读了能改变他的什么行为吗？**
> 不能（如"某评测用例采样有波动"），就别写进 Release。


### 「水平对比」怎么写（对标参考实现 DSH）

**不要**写：测试了多少轮、多少对、通过率百分比、"采样波动"✗ —— 用户读不出任何可用信息。

**要**写成三块，每块都能让用户判断"这版值不值得升级"：

1. **通过多少个真实仓库修复任务**（绝对数，不写轮数）：
   例如"在 12 个真实仓库修复任务上，本版通过 10 个，DSH 通过 9 个（同一套任务、同一模型）"。
2. **分档对比**（每条都要有依据，不许写没量过的东西 ✗）：
   - **已经优于 DSH**：如通过数、工具调用次数（同样任务更少来回）、输出 token 用量；
   - **与 DSH 齐平**：如模型与推理强度、多步工具调用与跨文件编辑这类基础编码能力；
   - **仍弱于 DSH**：如单次响应时延（如实写，并说明"取决于模型服务端"即可，不展开内部测量）。
3. **健壮性**（用户最关心的部分，写**用户可观察的性质**，不做无依据的横向比较 ✗）：
   例如"不谎报成功（把原先正常的检查改红时不会显示任务完成）"、
   "数据可恢复（会话日志是权威副本，索引可自动重建，被中断的日志可抢救且不改正文）"、
   "存储占用有上界"、"技能安装不需要重启"。

> 一句话：**用户只关心"能不能用、稳不稳、比对手强在哪"**。凡是回答不了这三问的内容，都别进 Release。


### ⚠️ 删除 release 的安全规程（2026-10-07 一次误删事故的教训 ✗）

**事故**：清理过程版本时，把 **v0.88.0 / v0.98.0 / v1.0.0** 一起删了 ✗（当时把"稳定版"理解成
只有 1.16.43 / 1.16.210 / 最新 ✗，而维护者认为**1.0 之前的版本全部是稳定版** ✓）。
删除 release 会**连同资产一起删** ✗，且 **GitHub 不支持恢复** ✗（tag 保留 ✓，但安装包不可恢复 ✗）。
重建 release 后，资产**只能靠重新构建** ✓。

**稳定版清单（以此为准 ✓）**：

- **1.0 之前的全部版本**（`v0.xx` ✓）
- `v1.16.43`、`v1.16.210`
- **最新稳定版**（发布时由维护者指定）

其余为过程版本，可删 ✓。

**删除前必须做（三条，缺一不可）**：

1. **导出待删清单**并把**说明正文**存到本地（`gh release view <tag> --json name,body,assets`
   → 存成文件 ✓）—— 误删后至少说明能原样恢复 ✓；
2. **确认保留清单**包含上面"稳定版清单"的全部条目 ✓（尤其是 `v0.xx` 与 `v1.0.0` ✗ 别再漏 ✓）；
3. **确认目标 release 的安装包在本机或别处另有留存** ✓（没有留存就等于永久丢失 ✗）。

**删除后必须复核（两条）**：

```powershell
# ① Latest 必须仍是当前稳定版 —— ⚠️ 重新创建 release 会把 Latest 抢走 ✗（GitHub 按"最新创建"标记）
gh release list --repo sdcxb/codem --limit 10
gh release edit <最新稳定版tag> --repo sdcxb/codem --latest          # 抢回来
gh release edit <其它tag> --repo sdcxb/codem --latest=false          # 让位
# ② 自动更新端点必须仍指向最新稳定版（否则用户端会 404）
node tools/release/verify-update-manifest.mjs --remote
```

> ⚠️ **重建旧 release 会让它变成 Latest** ✗（即使它的版本号很老）——
> 因为 GitHub 的 Latest 是按"最近发布"算的 ✓，而 `published_at` **不可写** ✗
> （重建后的日期只能是当天 ✓）。所以**每次重建后都要把 Latest 显式还给最新稳定版** ✓。
