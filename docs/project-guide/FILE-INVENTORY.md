# 文件职责目录树

共 **3716** 个文件。路径相对仓库根；按分组跳转，或搜索完整路径。目录树数字包含子目录，分组数字互不重叠。

[代码地图](02-CODE-MAP.md) 解释子域与链路；[历史总览](../PROJECT-GUIDE.md) 第三章保留早期目录。此表按工作树重建，不沿用旧版行号或可达性结论。

## 范围和维护

- 以 Git 跟踪的现存普通文件为主。另查未被忽略的新源码、脚本与部分配置（`src/`、`src-tauri/`、`packages/`、`mobile/`、`android-shell/`、`config/`、`scripts/`、`tests/`、`tools/`），以及指南下的 `CONFIG-AND-REACHABILITY-AUDIT.md`、`TECHNICAL-DEBT-AUDIT.md`。其他新增文件先确认可入库，按路径单独纳入 Git 后重建。
- 排除依赖树、外部参考、构建/变异结果、临时库、运行材料和清单自身；保留已跟踪的文档配图、内置技能参考、随包资源及工程脚本。收录不代表一方版权、运行时已接线或已通过测试。
- 自动提取文本前 64 KiB 的短证据；入口注释以标识符为锚。测试只摘首组或用例，字段、接口、注释可能不完整。资源归类 516 项（仅按路径/格式，不读内容），依赖推断 0 项，待复核 0 项。
- `node tools/docs/file-inventory.mjs --write` 生成，`node tools/docs/file-inventory.mjs --check` 只读检查路径和已提取职责。仅实现细节变化而摘要未变时不会报错。请修改源文件头或生成规则，不直接改本表。

## 分组索引

- [根目录](#files-0) · 项目入口、构建配置和根文档（33）
- [.art-inbox/](#files-1) · 素材收件说明（1）
- [.github/](#files-2) · 仓库自动化（1）
- [.tauri/](#files-3) · 更新器公钥（1）
- [android-shell/](#files-4) · Android 本地宿主与真机脚本（23）
- [config/](#files-5) · 插件装配（2）
- [docs/](#files-6) · 设计、交接、发布和验证记录（467）
- [docs/project-guide/](#files-7) · 当前项目指南（31）
- [example-config/](#files-8) · 配置示例（1）
- [icos/](#files-9) · 图标（3）
- [mobile/](#files-10) · 移动端界面与判据（77）
- [packages/](#files-11) · 共享包及本地 Host（76）
- [public/](#files-12) · 静态资源及模型（62）
- [screenshots/](#files-13) · 产品截图（9）
- [scripts/](#files-14) · 运维与资源处理（10）
- [src/](#files-15) · 桌面应用、状态与样式（48）
- [src-tauri/](#files-16) · 原生宿主、数据库与打包资源（143）
- [src/components/](#files-17) · 桌面组件（217）
- [src/core/](#files-18) · 核心服务与内置技能（905）
- [src/plugins/](#files-19) · 内置功能插件（239）
- [src/test/](#files-20) · 测试判据与夹具（1106）
- [stacks/](#files-21) · 工作流目录与清单（5）
- [tests/](#files-22) · 项目级测试（1）
- [tools/](#files-23) · 工程工具与验证规则（255）

## 目录树

```text
./  3716
├─ .art-inbox/  1
├─ .github/  1
│  └─ workflows/  1
├─ .tauri/  1
├─ android-shell/  23
│  ├─ lib/  1
│  └─ src/  7
│     └─ com/  7
│        └─ codem/  7
│           └─ remote/  7
├─ config/  2
├─ docs/  498
│  ├─ adr/  4
│  ├─ architecture/  63
│  │  └─ evidence/  31
│  ├─ archive/  1
│  ├─ art-prompts/  17
│  ├─ audit/  2
│  ├─ audits/  2
│  ├─ design/  35
│  │  └─ audit/  15
│  │     ├─ batch-0/  2
│  │     ├─ batch-4a/  4
│  │     ├─ batch-4b/  3
│  │     ├─ batch-6/  4
│  │     └─ batch-7/  2
│  ├─ evidence/  150
│  │  ├─ concurrency-real-2026-10-28/  2
│  │  ├─ deepseek-web-200-2026-10-17/  12
│  │  │  └─ scripts/  4
│  │  ├─ dream-skin-audit-2026-10-28-after/  7
│  │  ├─ dream-skin-audit-2026-10-28/  5
│  │  ├─ guidance-append-2026-10-18/  4
│  │  ├─ handoff-new-session-2026-10-18/  5
│  │  ├─ memory-pending-scroll-231/  4
│  │  ├─ realmachine-2026-10-17/  18
│  │  ├─ realmachine-compaction-2026-10-28/  4
│  │  ├─ release-1.16.324/  3
│  │  ├─ release-1.16.325/  2
│  │  ├─ release-1.16.326/  2
│  │  ├─ release-1.16.327/  2
│  │  ├─ release-1.16.328/  1
│  │  ├─ release-1.16.329/  1
│  │  ├─ second-benchmark-2026-10-28/  7
│  │  ├─ second-visual-upgrade-2026-10-28/  10
│  │  ├─ settings-tabs-2026-10-28/  8
│  │  ├─ settings-tabs-audit-2026-10-29/  25
│  │  ├─ tabbar-hidden-2026-10-17/  7
│  │  ├─ ui-benchmark-omp-2026-10-26/  12
│  │  ├─ ui-craft-p2-2026-10-18/  3
│  │  └─ visual-gate/  6
│  │     └─ 2026-10-26/  5
│  ├─ manuals/  14
│  │  └─ project-mode/  10
│  │     └─ images/  10
│  ├─ marketing/  55
│  │  ├─ evidence/  28
│  │  └─ readme-shots/  15
│  │     └─ pets/  7
│  ├─ otherprom/  4
│  ├─ plans/  2
│  ├─ postmortem/  1
│  ├─ project-guide/  31
│  ├─ releases/  50
│  └─ testing/  1
├─ example-config/  1
├─ icos/  3
├─ mobile/  77
│  ├─ android/  29
│  │  ├─ app/  22
│  │  │  └─ src/  21
│  │  │     ├─ debug/  1
│  │  │     ├─ main/  19
│  │  │     │  ├─ java/  5
│  │  │     │  │  └─ com/  5
│  │  │     │  │     └─ codem/  5
│  │  │     │  │        └─ remote/  5
│  │  │     │  ├─ kotlin/  3
│  │  │     │  │  └─ io/  3
│  │  │     │  │     └─ codem/  3
│  │  │     │  │        └─ codem_mobile/  3
│  │  │     │  └─ res/  10
│  │  │     │     ├─ drawable-v21/  1
│  │  │     │     ├─ drawable/  1
│  │  │     │     ├─ mipmap-hdpi/  1
│  │  │     │     ├─ mipmap-mdpi/  1
│  │  │     │     ├─ mipmap-xhdpi/  1
│  │  │     │     ├─ mipmap-xxhdpi/  1
│  │  │     │     ├─ mipmap-xxxhdpi/  1
│  │  │     │     ├─ values-night/  1
│  │  │     │     ├─ values/  1
│  │  │     │     └─ xml/  1
│  │  │     └─ profile/  1
│  │  ├─ gradle/  1
│  │  │  └─ wrapper/  1
│  │  └─ tools/  1
│  ├─ assets/  2
│  │  └─ fonts/  2
│  ├─ lib/  23
│  │  ├─ data/  3
│  │  ├─ design/  6
│  │  │  └─ components/  4
│  │  ├─ features/  8
│  │  │  ├─ chat/  1
│  │  │  ├─ files/  1
│  │  │  ├─ hosts/  2
│  │  │  ├─ projects/  1
│  │  │  ├─ sessions/  1
│  │  │  ├─ settings/  1
│  │  │  └─ shell/  1
│  │  ├─ platform/  2
│  │  ├─ state/  1
│  │  └─ utils/  1
│  └─ test/  16
│     ├─ failures/  8
│     └─ goldens/  3
├─ packages/  76
│  ├─ agent/  1
│  │  └─ src/  1
│  ├─ host/  39
│  │  ├─ scripts/  14
│  │  ├─ src/  23
│  │  │  └─ db/  2
│  │  └─ web/  1
│  ├─ protocol/  1
│  │  └─ src/  1
│  └─ ui/  35
│     └─ src/  34
├─ public/  62
│  ├─ fonts/  1
│  ├─ library-ops/  55
│  │  ├─ claw-library/  32
│  │  │  └─ actors/  26
│  │  │     ├─ capy/  13
│  │  │     └─ cat/  13
│  │  ├─ lobster-pet/  2
│  │  ├─ scenes/  3
│  │  └─ star-office/  17
│  ├─ models/  4
│  │  └─ Xenova/  4
│  │     └─ all-MiniLM-L6-v2/  4
│  │        └─ onnx/  1
│  └─ wasm/  2
├─ screenshots/  9
├─ scripts/  10
│  └─ lib/  1
├─ src-tauri/  143
│  ├─ capabilities/  1
│  ├─ codem-db/  43
│  │  ├─ sql/  8
│  │  ├─ src/  17
│  │  │  └─ bin/  1
│  │  └─ tests/  16
│  ├─ icons/  54
│  │  ├─ android/  17
│  │  │  ├─ mipmap-anydpi-v26/  1
│  │  │  ├─ mipmap-hdpi/  3
│  │  │  ├─ mipmap-mdpi/  3
│  │  │  ├─ mipmap-xhdpi/  3
│  │  │  ├─ mipmap-xxhdpi/  3
│  │  │  ├─ mipmap-xxxhdpi/  3
│  │  │  └─ values/  1
│  │  └─ ios/  18
│  ├─ probe-src/  1
│  ├─ resources/  3
│  │  └─ dsh-cua/  3
│  └─ src/  36
│     ├─ documents/  4
│     ├─ ilink/  5
│     └─ phone/  15
│        └─ gateway/  6
├─ src/  2515
│  ├─ assets/  4
│  ├─ components/  217
│  │  ├─ chat/  1
│  │  ├─ plugin-market/  2
│  │  ├─ ppt/  7
│  │  ├─ rich-content/  8
│  │  ├─ task-center/  15
│  │  ├─ ui/  14
│  │  ├─ workspace/  1
│  │  └─ zvec/  1
│  ├─ core/  905
│  │  ├─ agent-teams/  7
│  │  ├─ agent/  3
│  │  ├─ auth/  2
│  │  ├─ automation/  1
│  │  ├─ boot/  3
│  │  ├─ cicd/  2
│  │  ├─ computer-use/  2
│  │  ├─ config/  1
│  │  ├─ consumer/  1
│  │  ├─ context/  12
│  │  ├─ cordis/  15
│  │  │  ├─ cosmokit/  6
│  │  │  │  └─ src/  6
│  │  │  └─ src/  9
│  │  ├─ diagnostics/  1
│  │  ├─ document/  13
│  │  ├─ dsh-compat/  2
│  │  ├─ environment/  8
│  │  ├─ goal/  14
│  │  ├─ heartbeat/  2
│  │  ├─ hooks/  2
│  │  ├─ i18n/  1
│  │  ├─ icons/  2
│  │  ├─ inbox/  3
│  │  ├─ issue/  4
│  │  ├─ js/  2
│  │  ├─ knowledge/  109
│  │  │  └─ skills/  83
│  │  │     ├─ products/  9
│  │  │     │  ├─ oh-my-ppt-chart/  1
│  │  │     │  ├─ oh-my-ppt-data-anim/  1
│  │  │     │  ├─ oh-my-ppt-layout/  1
│  │  │     │  ├─ oh-my-ppt-source-reading/  1
│  │  │     │  ├─ red-layout-skill/  1
│  │  │     │  ├─ square-1-1-layout-skill/  1
│  │  │     │  ├─ standard-4-3-layout-skill/  1
│  │  │     │  ├─ vertical-3-4-layout-skill/  1
│  │  │     │  └─ vertical-9-16-layout-skill/  1
│  │  │     └─ styles/  74
│  │  │        ├─ academic-paper/  1
│  │  │        ├─ amber-aurora/  1
│  │  │        ├─ arctic-cool/  1
│  │  │        ├─ aurora/  1
│  │  │        ├─ bauhaus/  1
│  │  │        ├─ blue-white-chart/  1
│  │  │        ├─ blueprint/  1
│  │  │        ├─ burgundy-premium/  1
│  │  │        ├─ catppuccin-latte/  1
│  │  │        ├─ catppuccin-mocha/  1
│  │  │        ├─ children-warm-orange/  1
│  │  │        ├─ chinese-cream-blossom/  1
│  │  │        ├─ chinese-fresh-trio/  1
│  │  │        ├─ chinese-ink-landscape/  1
│  │  │        ├─ chinese-pastel-spring/  1
│  │  │        ├─ chinese-porcelain-rose/  1
│  │  │        ├─ classic-duo-blue/  1
│  │  │        ├─ cobalt-sunshine/  1
│  │  │        ├─ corporate-clean/  1
│  │  │        ├─ cream-pastel/  1
│  │  │        ├─ cyberpunk-neon/  1
│  │  │        ├─ dopamine-clash/  1
│  │  │        ├─ dracula/  1
│  │  │        ├─ dreamy-pink-gradient/  1
│  │  │        ├─ dreamy-romance/  1
│  │  │        ├─ editorial-serif/  1
│  │  │        ├─ engineering-whiteprint/  1
│  │  │        ├─ glassmorphism/  1
│  │  │        ├─ gold-ivory/  1
│  │  │        ├─ gradient-cosmic/  1
│  │  │        ├─ gruvbox-dark/  1
│  │  │        ├─ hand-drawn-autumn/  1
│  │  │        ├─ handdrawn-watercolor/  1
│  │  │        ├─ healing-color-card/  1
│  │  │        ├─ indigo-lotus/  1
│  │  │        ├─ industrial-kaizen/  1
│  │  │        ├─ ink-wash-jiangnan/  1
│  │  │        ├─ japanese-minimal/  1
│  │  │        ├─ macaron-mist/  1
│  │  │        ├─ magazine-bold/  1
│  │  │        ├─ memphis-pop/  1
│  │  │        ├─ midcentury/  1
│  │  │        ├─ minimal-white/  1
│  │  │        ├─ mint-fresh/  1
│  │  │        ├─ mountain-green-literary/  1
│  │  │        ├─ neo-brutalism/  1
│  │  │        ├─ neon-haze/  1
│  │  │        ├─ news-broadcast/  1
│  │  │        ├─ nord/  1
│  │  │        ├─ olive-elegant/  1
│  │  │        ├─ orange-sea/  1
│  │  │        ├─ oriental-poetic-illustration/  1
│  │  │        ├─ palace-ink-red/  1
│  │  │        ├─ pitch-deck-vc/  1
│  │  │        ├─ premium-color-blocking/  1
│  │  │        ├─ rainbow-gradient/  1
│  │  │        ├─ retro-tv/  1
│  │  │        ├─ rose-pine/  1
│  │  │        ├─ sakura-soft-healing/  1
│  │  │        ├─ sharp-mono/  1
│  │  │        ├─ soft-pastel/  1
│  │  │        ├─ solarized-light/  1
│  │  │        ├─ song-rain-poetic/  1
│  │  │        ├─ splash-abstract/  1
│  │  │        ├─ starlight-fireworks/  1
│  │  │        ├─ starry-dust/  1
│  │  │        ├─ summer-warm-color/  1
│  │  │        ├─ sunset-warm/  1
│  │  │        ├─ swiss-grid/  1
│  │  │        ├─ terminal-green/  1
│  │  │        ├─ tokyo-night/  1
│  │  │        ├─ vaporwave/  1
│  │  │        ├─ xiaohongshu-white/  1
│  │  │        └─ y2k-chrome/  1
│  │  ├─ llm/  137
│  │  │  └─ tools/  34
│  │  ├─ mcp/  4
│  │  ├─ memory/  18
│  │  ├─ permission/  5
│  │  ├─ persona/  1
│  │  ├─ pet/  6
│  │  ├─ plugin-loader/  5
│  │  ├─ plugin-market/  2
│  │  ├─ portable-node/  1
│  │  ├─ privacy/  1
│  │  ├─ project/  8
│  │  │  └─ coordinator/  7
│  │  ├─ prompt/  4
│  │  ├─ provider/  190
│  │  ├─ recovery/  2
│  │  ├─ remote/  11
│  │  ├─ retry/  2
│  │  ├─ sandbox/  1
│  │  ├─ seam/  3
│  │  ├─ security/  3
│  │  ├─ session/  17
│  │  ├─ settings/  4
│  │  ├─ shortcuts/  1
│  │  ├─ side-session/  1
│  │  ├─ skill/  13
│  │  │  └─ providers/  2
│  │  ├─ skills/  102
│  │  │  ├─ archify/  79
│  │  │  │  ├─ assets/  2
│  │  │  │  ├─ bin/  4
│  │  │  │  ├─ brand-marks/  2
│  │  │  │  ├─ delta/  1
│  │  │  │  ├─ examples/  19
│  │  │  │  ├─ migrations/  1
│  │  │  │  ├─ recipes/  1
│  │  │  │  ├─ references/  4
│  │  │  │  ├─ renderers/  29
│  │  │  │  │  ├─ architecture/  2
│  │  │  │  │  ├─ dataflow/  2
│  │  │  │  │  ├─ lifecycle/  2
│  │  │  │  │  ├─ sequence/  2
│  │  │  │  │  ├─ shared/  17
│  │  │  │  │  └─ workflow/  4
│  │  │  │  ├─ schemas/  7
│  │  │  │  └─ scripts/  4
│  │  │  ├─ code-review/  1
│  │  │  ├─ conversation-to-prompt/  1
│  │  │  ├─ find-simplifications/  1
│  │  │  ├─ interactive/  1
│  │  │  ├─ mermaid-diagram/  1
│  │  │  ├─ pre-push-checks/  1
│  │  │  ├─ prompt-optimization/  1
│  │  │  ├─ prose-standard/  2
│  │  │  │  └─ references/  1
│  │  │  ├─ skill-creator/  11
│  │  │  │  ├─ agents/  3
│  │  │  │  ├─ references/  1
│  │  │  │  └─ scripts/  6
│  │  │  └─ trim-cot-leakage/  3
│  │  │     └─ references/  2
│  │  ├─ slots/  4
│  │  ├─ snapshot/  2
│  │  ├─ squad/  4
│  │  ├─ storage/  61
│  │  ├─ subagent/  8
│  │  ├─ telemetry/  1
│  │  ├─ theme/  15
│  │  ├─ time/  1
│  │  ├─ ui-plugins/  14
│  │  │  ├─ ui-conversation/  1
│  │  │  ├─ ui-cordis/  1
│  │  │  ├─ ui-market/  1
│  │  │  ├─ ui-misc/  1
│  │  │  ├─ ui-panels/  1
│  │  │  ├─ ui-settings/  1
│  │  │  ├─ ui-sidebar/  1
│  │  │  ├─ ui-skin-default/  1
│  │  │  ├─ ui-skin-pet/  1
│  │  │  ├─ ui-theme/  1
│  │  │  └─ ui-tool/  1
│  │  ├─ ui/  15
│  │  ├─ update/  3
│  │  ├─ utils/  6
│  │  ├─ wechat-bridge/  1
│  │  └─ zvec-grep/  5
│  ├─ hooks/  14
│  ├─ lib/  1
│  ├─ plugins/  239
│  │  ├─ library-ops/  42
│  │  │  ├─ components/  22
│  │  │  │  ├─ library/  5
│  │  │  │  └─ monitor/  12
│  │  │  ├─ core/  11
│  │  │  ├─ data/  4
│  │  │  └─ styles/  1
│  │  ├─ monopoly-game/  194
│  │  │  ├─ assets/  148
│  │  │  │  └─ sprites/  148
│  │  │  │     ├─ audio/  9
│  │  │  │     ├─ buildings/  13
│  │  │  │     ├─ cards/  6
│  │  │  │     ├─ characters/  6
│  │  │  │     ├─ chips/  5
│  │  │  │     ├─ dice/  6
│  │  │  │     ├─ icons/  85
│  │  │  │     │  ├─ cards/  30
│  │  │  │     │  ├─ facilities/  12
│  │  │  │     │  ├─ tools/  23
│  │  │  │     │  └─ ui/  8
│  │  │  │     ├─ pawns/  6
│  │  │  │     └─ ui/  12
│  │  │  ├─ components/  14
│  │  │  ├─ data/  6
│  │  │  ├─ engine/  14
│  │  │  ├─ maps/  5
│  │  │  ├─ scenes/  3
│  │  │  ├─ styles/  1
│  │  │  └─ utils/  1
│  │  └─ shell-ops/  3
│  ├─ stubs/  6
│  ├─ styles/  8
│  ├─ test/  1106
│  │  ├─ fixtures/  6
│  │  │  └─ pptx/  1
│  │  └─ helpers/  11
│  ├─ types/  1
│  └─ utils/  6
├─ stacks/  5
│  └─ review-pack/  2
├─ tests/  1
└─ tools/  255
   ├─ audit/  59
   ├─ bench/  5
   ├─ build/  1
   ├─ docs/  4
   ├─ dsh-completion-gate/  3
   ├─ eval/  34
   │  ├─ drivers/  1
   │  ├─ real-machine/  3
   │  ├─ scenarios/  3
   │  └─ stubs/  2
   ├─ fixtures/  1
   ├─ handoff/  2
   ├─ library-ops/  3
   ├─ maintenance/  4
   ├─ market/  3
   ├─ marketing/  1
   ├─ migrate/  3
   │  └─ lib/  1
   ├─ mobile/  1
   ├─ mutate/  95
   │  └─ specs/  91
   ├─ preview/  9
   ├─ release/  7
   ├─ stress/  3
   ├─ ui-audit/  15
   └─ vendor/  2
      └─ pdfium/  1
```

<a id="files-0"></a>

## 根目录 · 项目入口、构建配置和根文档

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`.gitignore`](../../.gitignore) | 指定 Git 忽略规则 | 资源归类 |
| [`.jscpd.json`](../../.jscpd.json) | 配置或数据字段：threshold、reporters、output | 字段名 |
| [`AGENTS.md`](../../AGENTS.md) | AGENTS.md —— 快速操作规程（ 当前文档集： docs/project-guide/README.md ） | 文档标题/描述 |
| [`CHANGELOG.md`](../../CHANGELOG.md) | Changelog | 文档标题/描述 |
| [`CHANGES.md`](../../CHANGES.md) | Codem 更新日志 | 文档标题/描述 |
| [`LICENSE`](../../LICENSE) | 许可条款 | 资源归类 |
| [`README.md`](../../README.md) | 为什么是 Codem | 文档标题/描述 |
| [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md) | Third-Party Software Notices | 文档标题/描述 |
| [`build-release.ps1`](../../build-release.ps1) | Codem 发布构建脚本 (PowerShell) | 文件头 |
| [`codem.yml`](../../codem.yml) | codem.yml — Codem 插件清单 | 文件头 |
| [`index.html`](../../index.html) | Codem | 页面标题 |
| [`knip.json`](../../knip.json) | 配置或数据字段：$schema、entry、project | 字段名 |
| [`latest.json`](../../latest.json) | 提供各平台更新下载清单 | 入口：platforms |
| [`package-lock.json`](../../package-lock.json) | 锁定依赖解析版本 | 资源归类 |
| [`package.json`](../../package.json) | 声明工作区依赖与开发、验证、发布命令 | 入口：scripts |
| [`pet.html`](../../pet.html) | Pet | 页面标题 |
| [`release-notes-v0.89.3.md`](../../release-notes-v0.89.3.md) | v0.89.3 — 宠物窗口零漂移 + 多页打包 + 模型持久化修复 | 文档标题/描述 |
| [`test-all.ts`](../../test-all.ts) | 定义：test、testFileAPI、testFileContent | 声明 |
| [`test-login.ts`](../../test-login.ts) | Login flow test - run in browser console or attach to window | 文件头 |
| [`test-migration.ts`](../../test-migration.ts) | Test script to verify SQLite migration works | 文件头 |
| [`test-spawn.ts`](../../test-spawn.ts) | 验证通过管道启动命令行子进程 | 入口：spawn |
| [`test-spawn2.ts`](../../test-spawn2.ts) | 验证经 Shell 启动命令行子进程 | 入口：shell: true |
| [`test-spawn3.ts`](../../test-spawn3.ts) | 验证关闭子进程标准输入后的行为 | 入口：stdin?.end |
| [`test-subagent.ts`](../../test-subagent.ts) | Sub-agent system test cases | 文件头 |
| [`test-ws.ts`](../../test-ws.ts) | 测试本地 WebSocket 连接与消息发送 | 入口：WebSocket |
| [`tsconfig.json`](../../tsconfig.json) | 配置或数据字段：compilerOptions、target、useDefineForClassFields | 字段名 |
| [`tsconfig.node.json`](../../tsconfig.node.json) | 配置或数据字段：compilerOptions、composite、skipLibCheck | 字段名 |
| [`vite.config.ts`](../../vite.config.ts) | 配置 Vite 开发服务器与前端构建 | 入口：defineConfig |
| [`vitest.config.ts`](../../vitest.config.ts) | 配置 Vitest 默认测试环境与收集范围 | 入口：defineConfig |
| [`vitest.e2e.config.ts`](../../vitest.e2e.config.ts) | 配置端到端测试 | 入口：defineConfig |
| [`vitest.snapshot.config.ts`](../../vitest.snapshot.config.ts) | 配置快照测试 | 入口：defineConfig |
| [`项目功能树-全量.md`](../../%E9%A1%B9%E7%9B%AE%E5%8A%9F%E8%83%BD%E6%A0%91-%E5%85%A8%E9%87%8F.md) | Codem 项目功能树（全量·由代码生成） | 文档标题/描述 |
| [`项目功能说明介绍.md`](../../%E9%A1%B9%E7%9B%AE%E5%8A%9F%E8%83%BD%E8%AF%B4%E6%98%8E%E4%BB%8B%E7%BB%8D.md) | Codem — 项目功能说明介绍（全量版） | 文档标题/描述 |

<a id="files-1"></a>

## .art-inbox/ · 素材收件说明

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`.art-inbox/README.txt`](../../.art-inbox/README.txt) | 素材收件说明 | 资源归类 |

<a id="files-2"></a>

## .github/ · 仓库自动化

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`.github/workflows/market-sign.yml`](../../.github/workflows/market-sign.yml) | 配置项：name、on、push | 字段名 |

<a id="files-3"></a>

## .tauri/ · 更新器公钥

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`.tauri/codem-updater.key.pub`](../../.tauri/codem-updater.key.pub) | 公钥（pub） | 资源归类 |

<a id="files-4"></a>

## android-shell/ · Android 本地宿主与真机脚本

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`android-shell/AndroidManifest.xml`](../../android-shell/AndroidManifest.xml) | 资源或布局定义：abi | 根元素 |
| [`android-shell/README.md`](../../android-shell/README.md) | android-shell —— 自包含 Android 外壳 | 文档标题/描述 |
| [`android-shell/build.mjs`](../../android-shell/build.mjs) | 自包含 Android APK 构建（阶段 3 终态， 不需要 Gradle ）。 | 文件头 |
| [`android-shell/lib/host-endpoint.mjs`](../../android-shell/lib/host-endpoint.mjs) | 设备内 Host 的 端点发现 + RPC （只给 android-shell/spike- .mjs 用）。 | 文件头 · Cdp |
| [`android-shell/prepare-device.mjs`](../../android-shell/prepare-device.mjs) | 准备 Android 设备上的 PRoot 运行时（阶段 3， 可重复执行 ）。 | 文件头 |
| [`android-shell/run-device-cases.mjs`](../../android-shell/run-device-cases.mjs) | 真机操作用例（Android x86_64 模拟器）——按 docs/architecture/ANDROID-DEVICE-TEST-CASES.md 逐条执行。 | 文件头 |
| [`android-shell/spike-desktop-gateway.mjs`](../../android-shell/spike-desktop-gateway.mjs) | 真机用例： 手机访问 PC 桌面远程网关 | 文件头 |
| [`android-shell/spike-local-turn.mjs`](../../android-shell/spike-local-turn.mjs) | 本机配置 → 真实回合 （阶段 3 的可用性判据 LT-1..4）。 | 文件头 |
| [`android-shell/spike-ondevice-host.mjs`](../../android-shell/spike-ondevice-host.mjs) | 设备内 Host 的端到端验证（阶段 3 核心）。 | 文件头 |
| [`android-shell/spike-real-model.mjs`](../../android-shell/spike-real-model.mjs) | 真模型 Android 端到端判据（REAL-1..4）： | 文件头 |
| [`android-shell/spike-restart.mjs`](../../android-shell/spike-restart.mjs) | 设备内 Host 的 持久化 判据（RST-1..4）： | 文件头 |
| [`android-shell/spike-selfcontained.mjs`](../../android-shell/spike-selfcontained.mjs) | 自包含 APK 的端到端验证（阶段 3 终态判据 SC-1..5）。 | 文件头 |
| [`android-shell/spike-ui-shots.mjs`](../../android-shell/spike-ui-shots.mjs) | UI 取证脚本：按真实操作路径截取 Android 端共享 UI 的各状态，供设计对标评审。 | 文件头 |
| [`android-shell/spike-webview.mjs`](../../android-shell/spike-webview.mjs) | 阶段 3 的端上验证 ：真 Android WebView（手写 APK）加载共享 UI 并跑完一轮 Agent。 | 文件头 |
| [`android-shell/src/com/codem/remote/HostSupervisor.java`](../../android-shell/src/com/codem/remote/HostSupervisor.java) | 定义：HostSupervisor | 声明 |
| [`android-shell/src/com/codem/remote/KeepAliveService.java`](../../android-shell/src/com/codem/remote/KeepAliveService.java) | 定义：KeepAliveService | 声明 |
| [`android-shell/src/com/codem/remote/LlmConfig.java`](../../android-shell/src/com/codem/remote/LlmConfig.java) | 定义：LlmConfig | 声明 |
| [`android-shell/src/com/codem/remote/LlmSecretStore.java`](../../android-shell/src/com/codem/remote/LlmSecretStore.java) | 定义：LlmSecretStore | 声明 |
| [`android-shell/src/com/codem/remote/LlmSettingsDialog.java`](../../android-shell/src/com/codem/remote/LlmSettingsDialog.java) | 定义：LlmSettingsDialog | 声明 |
| [`android-shell/src/com/codem/remote/MainActivity.java`](../../android-shell/src/com/codem/remote/MainActivity.java) | 定义：MainActivity | 声明 |
| [`android-shell/src/com/codem/remote/WorkspacePaths.java`](../../android-shell/src/com/codem/remote/WorkspacePaths.java) | 定义：WorkspacePaths | 声明 |
| [`android-shell/verify-arm64.sh`](../../android-shell/verify-arm64.sh) | arm64（QEMU 模拟）可执行性验证 —— 在 linux/arm64 容器内 运行： | 文件头 |
| [`android-shell/verify-pairing-revoke.mjs`](../../android-shell/verify-pairing-revoke.mjs) | 真机（x86_64 模拟器）端到端验证：配对 → 会话 → 撤销 → 自动回配对门。 | 文件头 |

<a id="files-5"></a>

## config/ · 插件装配

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`config/codem.base.yml`](../../config/codem.base.yml) | 声明基础插件装配、配置和依赖 | 入口：plugins |
| [`config/codem.desktop.yml`](../../config/codem.desktop.yml) | Codem Desktop Bundle — 桌面应用（Tauri）覆盖层 | 文件头 |

<a id="files-6"></a>

## docs/ · 设计、交接、发布和验证记录

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`docs/26720-1.png`](../26720-1.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/26720-2.png`](../26720-2.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/26720-3.png`](../26720-3.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/7-6.png`](../7-6.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/AGENT-SYSTEMS-MATRIX.md`](../AGENT-SYSTEMS-MATRIX.md) | Codem 子智能体 / 团队体系盘点矩阵（对标 EAC 审计） | 文档标题/描述 |
| [`docs/ARCH-SQLITE-TO-RUST.md`](../ARCH-SQLITE-TO-RUST.md) | 架构整改：SQLite 从渲染进程迁移到 Rust 原生实现（路径 ①） | 文档标题/描述 |
| [`docs/ASSET-LICENSES.md`](../ASSET-LICENSES.md) | 美术资源许可声明（Art Asset Licenses） | 文档标题/描述 |
| [`docs/ASSET-PROMPT-PACK.md`](../ASSET-PROMPT-PACK.md) | 图书馆插件 · 美术素材生成提示词包（ASSET PROMPT PACK） | 文档标题/描述 |
| [`docs/AUDIT-ZERO-GAP.md`](../AUDIT-ZERO-GAP.md) | 零缺口审计结论（可复核） | 文档标题/描述 |
| [`docs/AlimamaFangYuanTiVF-Thin.ttf`](../AlimamaFangYuanTiVF-Thin.ttf) | 字体（ttf） | 资源归类 |
| [`docs/BENCH-EVIDENCE.md`](../BENCH-EVIDENCE.md) | 对标取证（带出处）：三家提示装配 / 记忆落点 / 前缀缓存 | 文档标题/描述 |
| [`docs/CLAUDE-PROJECTS-BENCHMARK.md`](../CLAUDE-PROJECTS-BENCHMARK.md) | 对标分析：Claude Code Projects vs Codem（2026-10-22） | 文档标题/描述 |
| [`docs/CODEM-FEATURES.md`](../CODEM-FEATURES.md) | Codem 全功能目录（网站需求基线） | 文档标题/描述 |
| [`docs/CODEM-SITE-REQUIREMENTS.md`](../CODEM-SITE-REQUIREMENTS.md) | Codem 官网 · 复杂用例需求与验收（2026-10-22） | 文档标题/描述 |
| [`docs/COORDINATOR-P0.md`](../COORDINATOR-P0.md) | 协调者 P0：项目状态 + 报告契约 + 协调者会话 | 文档标题/描述 |
| [`docs/CREDENTIALS-PLAN.md`](../CREDENTIALS-PLAN.md) | 凭据封存：改造面清单与回退方案（先方案、后动手） | 文档标题/描述 |
| [`docs/DB-SCALE-BENCH.json`](../DB-SCALE-BENCH.json) | 配置或数据字段：generatedAt、node、platform | 字段名 |
| [`docs/DEAD-CODE-TRIAGE.md`](../DEAD-CODE-TRIAGE.md) | 死代码分诊报告（knip「未使用文件」76 项） | 文档标题/描述 |
| [`docs/DSH-ALIGNMENT-FIX-PLAN.md`](../DSH-ALIGNMENT-FIX-PLAN.md) | DSH 对标修复计划（2026-10-02 · 起于 v1.16.221，落地 v1.16.222） | 文档标题/描述 |
| [`docs/DSH-PI-FEATURE-SUGGESTIONS.md`](../DSH-PI-FEATURE-SUGGESTIONS.md) | DSH / Pi 有、我们没有的功能与机制 —— 建议清单（2026-10-02） | 文档标题/描述 |
| [`docs/DSH-REMOTE-CONTROL-BENCHMARK.md`](../DSH-REMOTE-CONTROL-BENCHMARK.md) | DSH「远程控制」对标分析与改进计划 | 文档标题/描述 |
| [`docs/EAC-BENCHMARK-NOTES.md`](../EAC-BENCHMARK-NOTES.md) | EAC 对标调研笔记（工作文档，非交付物） | 文档标题/描述 |
| [`docs/EAC-GAP-ANALYSIS.md`](../EAC-GAP-ANALYSIS.md) | EAC 差距分析（DSH-Desktop-EAC vs Codem） | 文档标题/描述 |
| [`docs/EAC-PHASE2-STATUS.md`](../EAC-PHASE2-STATUS.md) | EAC 对标 第②③④项 — 实施记录（Phase 2 前半） | 文档标题/描述 |
| [`docs/EAC-VERIFICATION.md`](../EAC-VERIFICATION.md) | EAC 对标验证清单（v1.9.8 本地验证构建） | 文档标题/描述 |
| [`docs/FINAL-REPORT-CODING-PARITY.md`](../FINAL-REPORT-CODING-PARITY.md) | 最终报告：Codem 的编码能力对 DSH 的对照测量（同模型、同任务口径） | 文档标题/描述 |
| [`docs/GAP-LIST.md`](../GAP-LIST.md) | 历史缺口账本（原「唯一一份」清单） | 文档标题/描述 |
| [`docs/HANDOFF-DSH-PI-ALIGNMENT.md`](../HANDOFF-DSH-PI-ALIGNMENT.md) | 交接单：DSH / Pi Agent Harness 对标与修复（2026-10-02 · v1.16.221） | 文档标题/描述 |
| [`docs/HANDOFF-NEXT-SESSION.md`](../HANDOFF-NEXT-SESSION.md) | Codem 逐轮工程交接日志 | 文档标题/描述 |
| [`docs/HANDOFF-STALL-GUARD-AND-CODEM-EVAL.md`](../HANDOFF-STALL-GUARD-AND-CODEM-EVAL.md) | 交接单：停滞守卫误杀（根因已定位）+ Codem 编码能力评测（2026-10-02 · v1.16.223） | 文档标题/描述 |
| [`docs/HANDOVER-2026-10-17.md`](../HANDOVER-2026-10-17.md) | Codem 移交说明（2026-10-17，给下一个会话） | 文档标题/描述 |
| [`docs/LIBRARY-OPS-AUDIT.md`](../LIBRARY-OPS-AUDIT.md) | 图书馆运营监控插件 —— 全面审计报告（v1.12.0） | 文档标题/描述 |
| [`docs/LIBRARY-OPS-PLUGIN.md`](../LIBRARY-OPS-PLUGIN.md) | 图书馆运营监控插件（@codem/ui-library-ops）设计与实施记录 | 文档标题/描述 |
| [`docs/MARKET-SIGNING.md`](../MARKET-SIGNING.md) | Stack 市场签名（RSA-PSS / SHA-256） | 文档标题/描述 |
| [`docs/MEASUREMENT-PLAN-DSH-VS-CODEM.md`](../MEASUREMENT-PLAN-DSH-VS-CODEM.md) | 测量方案：把「水平与 token 消耗不差于 DSH」变成可判真假 | 文档标题/描述 |
| [`docs/NEW-SESSION-START.md`](../NEW-SESSION-START.md) | Codem 新会话开工入口 | 文档标题/描述 |
| [`docs/PI-1.0.4-ALIGNMENT-FIX-PLAN.md`](../PI-1.0.4-ALIGNMENT-FIX-PLAN.md) | Pi Agent Harness 1.0.4 对标修复计划（第 181 波 · 起于 v1.16.298） | 文档标题/描述 |
| [`docs/PI-ALIGNMENT-FIX-PLAN.md`](../PI-ALIGNMENT-FIX-PLAN.md) | Pi Agent Harness 1.0 对标修复计划（2026-10-02 · 起于 v1.16.221） | 文档标题/描述 |
| [`docs/PI-GAP-ANALYSIS-182.md`](../PI-GAP-ANALYSIS-182.md) | Codem vs Pi Agent Harness：差距分析（第 182 波 · 基于两轮源码取证 + 真机读数） | 文档标题/描述 |
| [`docs/PI-REAUDIT-183.md`](../PI-REAUDIT-183.md) | 再审计：Codem vs Pi Agent Harness（第 183 波末 · 基于 v1.1.0 ） | 文档标题/描述 |
| [`docs/PROJECT-GUIDE.md`](../PROJECT-GUIDE.md) | Codem 项目完整说明 | 文档标题/描述 |
| [`docs/PROJECT-WORKBENCH-RELIABILITY.md`](../PROJECT-WORKBENCH-RELIABILITY.md) | 项目工作台可靠性：并发与进程回收（2026-10-23） | 文档标题/描述 |
| [`docs/PROJECTS-ARCHITECTURE-DECISION.md`](../PROJECTS-ARCHITECTURE-DECISION.md) | ADR：Codem 要不要 Projects 化（2026-10-22） | 文档标题/描述 |
| [`docs/PROJECTS-GOAL-EVIDENCE.md`](../PROJECTS-GOAL-EVIDENCE.md) | Codem Projects 目标模式复验（2026-10-23） | 文档标题/描述 |
| [`docs/PROJECTS-MVP-REVIEW.md`](../PROJECTS-MVP-REVIEW.md) | Projects MVP 复盘与决策（2026-10-22） | 文档标题/描述 |
| [`docs/RELEASE-GUIDE.md`](../RELEASE-GUIDE.md) | Codem 发布指南（构建 + 签名 + GitHub Release） | 文档标题/描述 |
| [`docs/SIDEBAR-AUDIT-OPENBITFUN.md`](../SIDEBAR-AUDIT-OPENBITFUN.md) | 侧栏/外观对标审计（2026-09-26，第 166 轮） | 文档标题/描述 |
| [`docs/SKIN-BENCHMARK-OPENBITFUN.md`](../SKIN-BENCHMARK-OPENBITFUN.md) | 皮肤对标：OpenBitFun（亮色）vs 我们默认皮肤（亮色） | 文档标题/描述 |
| [`docs/STORAGE-COVERAGE.md`](../STORAGE-COVERAGE.md) | 仓储迁移覆盖率（P2 门禁，自动生成） | 文档标题/描述 |
| [`docs/STORAGE-INVENTORY.md`](../STORAGE-INVENTORY.md) | 存储调用面盘点（P0 自动生成） | 文档标题/描述 |
| [`docs/TASK-CENTER-MAP.md`](../TASK-CENTER-MAP.md) | 任务管理 · 功能结构树与去重决策（TASK-CENTER-MAP） | 文档标题/描述 |
| [`docs/TEAM-CONSOLIDATION-PLAN.md`](../TEAM-CONSOLIDATION-PLAN.md) | 团队体系深合并（B 方案）实施计划 — docs/TEAM-CONSOLIDATION-PLAN.md | 文档标题/描述 |
| [`docs/TODO.md`](../TODO.md) | Codem 待办事项 | 文档标题/描述 |
| [`docs/UI-DESIGN-SYSTEM.md`](../UI-DESIGN-SYSTEM.md) | UI 设计系统与一致性门禁（UI-DESIGN-SYSTEM） | 文档标题/描述 |
| [`docs/UI-OPTIMIZATION-SPEC.md`](../UI-OPTIMIZATION-SPEC.md) | UI 优化方案规格（第 166 轮，基于渲染/状态级审计） | 文档标题/描述 |
| [`docs/ZCODE-BENCHMARK-3.md`](../ZCODE-BENCHMARK-3.md) | 第三轮对标审计：工具契约维度（zcode / DSH / 我方） | 文档标题/描述 |
| [`docs/ZCODE-BENCHMARK.md`](../ZCODE-BENCHMARK.md) | zcode 对标分析：与 Codem / DSH 平台逐机制对比 | 文档标题/描述 |
| [`docs/adr/0001-event-sourcing.md`](../adr/0001-event-sourcing.md) | ADR-0001: 采用事件溯源作为会话存储架构 | 文档标题/描述 |
| [`docs/adr/0002-tool-pipeline.md`](../adr/0002-tool-pipeline.md) | ADR-0002: 5 层工具执行管线 | 文档标题/描述 |
| [`docs/adr/0003-plan-mode-alignment.md`](../adr/0003-plan-mode-alignment.md) | ADR-0003: Plan Mode 提示词对齐 dsh 6 段规范 | 文档标题/描述 |
| [`docs/adr/0004-storage-write-path.md`](../adr/0004-storage-write-path.md) | ADR-0004: 流式写入热路径与 Log-first 读模型 | 文档标题/描述 |
| [`docs/architecture/ADR-0001-host-extraction.md`](../architecture/ADR-0001-host-extraction.md) | ADR-0001 · Host 抽取边界与 codem-db serve 协议 | 文档标题/描述 |
| [`docs/architecture/ADR-0002-android-runtime.md`](../architecture/ADR-0002-android-runtime.md) | ADR-0002 · Android 本机运行时（Kotlin 壳 + PRoot + Node + codem-db） | 文档标题/描述 |
| [`docs/architecture/ADR-0003-shared-ui-transport.md`](../architecture/ADR-0003-shared-ui-transport.md) | ADR-0003 · 共享 UI 的 Transport 抽象与移动端功能矩阵 | 文档标题/描述 |
| [`docs/architecture/ADR-0004-DATA-PLANE.md`](../architecture/ADR-0004-DATA-PLANE.md) | ADR-0004：桌面与 Host 的数据面统一 | 文档标题/描述 |
| [`docs/architecture/ADR-0004-android-llm-settings.md`](../architecture/ADR-0004-android-llm-settings.md) | ADR-0004 · Android 本机模型设置（base URL / API Key / model）与 Host 热重启 | 文档标题/描述 |
| [`docs/architecture/ADR-0005-PC-REMOTE-GATEWAY.md`](../architecture/ADR-0005-PC-REMOTE-GATEWAY.md) | ADR-0005：PC 远程访问 = 桌面数据的网关（取代 ADR-0004 Phase 3） | 文档标题/描述 |
| [`docs/architecture/ADR-0006-LONG-HORIZON-GOAL.md`](../architecture/ADR-0006-LONG-HORIZON-GOAL.md) | ADR-0006：长程里程碑目标模式（Long-horizon Goal Mode） | 文档标题/描述 |
| [`docs/architecture/ADR-0007-NATIVE-ANDROID-CLIENT.md`](../architecture/ADR-0007-NATIVE-ANDROID-CLIENT.md) | ADR-0007：Codem 原生 Android 客户端（Flutter） | 文档标题/描述 |
| [`docs/architecture/ADR-0008-PROJECT-DOCUMENT-INDEX.md`](../architecture/ADR-0008-PROJECT-DOCUMENT-INDEX.md) | ADR-0008：项目级文档索引与检索优先（Document Index &amp; Retrieval-First） | 文档标题/描述 |
| [`docs/architecture/ANALYSIS-CONTINUATION-AND-COMPACTION.md`](../architecture/ANALYSIS-CONTINUATION-AND-COMPACTION.md) | 分析：为什么"任务跑一轮就停"与"水位满了自动压缩"，Codem 有没有同类问题 | 文档标题/描述 |
| [`docs/architecture/ANDROID-DEVICE-TEST-CASES.md`](../architecture/ANDROID-DEVICE-TEST-CASES.md) | Android 真机操作用例（设备内 Host / 共享 UI） | 文档标题/描述 |
| [`docs/architecture/ANDROID-UI-REVIEW.md`](../architecture/ANDROID-UI-REVIEW.md) | Android 端 UI 对标评审（真机截图 + 分析） | 文档标题/描述 |
| [`docs/architecture/ANDROID-VERIFICATION.md`](../architecture/ANDROID-VERIFICATION.md) | Android 本机验证报告（Windows 11 本机模拟器） | 文档标题/描述 |
| [`docs/architecture/AUTONOMY-PLAN.md`](../architecture/AUTONOMY-PLAN.md) | 自主执行（Run-scoped Autonomy）方案 | 文档标题/描述 |
| [`docs/architecture/BENCHMARK-1.18.0.md`](../architecture/BENCHMARK-1.18.0.md) | 1.18.0 跨实现评测记录（Codem vs DSH） | 文档标题/描述 |
| [`docs/architecture/COMPLIANCE-AUDIT.md`](../architecture/COMPLIANCE-AUDIT.md) | 设计对标审计（2026-11） | 文档标题/描述 |
| [`docs/architecture/DOC-INDEX-BENCH.md`](../architecture/DOC-INDEX-BENCH.md) | 文档索引基准（DOCI-B1） | 文档标题/描述 |
| [`docs/architecture/DOC-INDEX-P0-CRITERIA.md`](../architecture/DOC-INDEX-P0-CRITERIA.md) | DOC-INDEX P0 判据（项目级文档索引） | 文档标题/描述 |
| [`docs/architecture/GAP-ANALYSIS.md`](../architecture/GAP-ANALYSIS.md) | 与设计目标的偏差清单（2026-11 本轮收口） | 文档标题/描述 |
| [`docs/architecture/GATEWAY-M2-DEVICE-CASES.md`](../architecture/GATEWAY-M2-DEVICE-CASES.md) | 桌面网关真机用例（写 / 审批 / 取消 / 事件流 / 变更记录） | 文档标题/描述 |
| [`docs/architecture/GOAL-MODE-PLAN.md`](../architecture/GOAL-MODE-PLAN.md) | 长程目标模式（Long-horizon Goal Mode）设计 | 文档标题/描述 |
| [`docs/architecture/GOAL-MODE-VERIFICATION.md`](../architecture/GOAL-MODE-VERIFICATION.md) | 长程目标模式 + 远程新建/隧道（G0–G5、B1–B4）验收记录 | 文档标题/描述 |
| [`docs/architecture/MOBILE-INTENT-AUDIT.md`](../architecture/MOBILE-INTENT-AUDIT.md) | Codem Mobile 目标意图审计（2026-11-03） | 文档标题/描述 |
| [`docs/architecture/OPEN-DECISIONS.md`](../architecture/OPEN-DECISIONS.md) | 决策记录（按「不给用户加负担 + 稳健优先」定稿） | 文档标题/描述 |
| [`docs/architecture/README.md`](../architecture/README.md) | 架构决策记录（Host / Android / 共享 UI） | 文档标题/描述 |
| [`docs/architecture/REMOTE-ACCESS-TUNNELS.md`](../architecture/REMOTE-ACCESS-TUNNELS.md) | 桌面网关的跨网访问（隧道 / 反向代理） | 文档标题/描述 |
| [`docs/architecture/REMOTE-CHANGES.md`](../architecture/REMOTE-CHANGES.md) | 远程文件变更（Host / 桌面网关 → 手机）—— 只读取证与首版边界 | 文档标题/描述 |
| [`docs/architecture/SPIKE-REPORT.md`](../architecture/SPIKE-REPORT.md) | Spike 报告（2026-10-31） | 文档标题/描述 |
| [`docs/architecture/TASK-GOAL-MODE-ADDENDUM.md`](../architecture/TASK-GOAL-MODE-ADDENDUM.md) | TASK-GOAL-MODE 追加说明（2026-11-03） | 文档标题/描述 |
| [`docs/architecture/TASK-GOAL-MODE.md`](../architecture/TASK-GOAL-MODE.md) | 任务委派：实现 Codem 长程目标模式（Long-horizon Goal Mode） | 文档标题/描述 |
| [`docs/architecture/UI-UNIFY-PLAN.md`](../architecture/UI-UNIFY-PLAN.md) | UI 统一方案（A：一套组件 + 手机/平板适配） | 文档标题/描述 |
| [`docs/architecture/WORK-QUEUE.md`](../architecture/WORK-QUEUE.md) | 工作队列（按用户 2026-11 的排序） | 文档标题/描述 |
| [`docs/architecture/evidence/android-model-settings.png`](../architecture/evidence/android-model-settings.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/android-real-model.json`](../architecture/evidence/android-real-model.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/android-real-model.png`](../architecture/evidence/android-real-model.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/device-cases-final.png`](../architecture/evidence/device-cases-final.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/device-cases-report.json`](../architecture/evidence/device-cases-report.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/device-pairing-report.json`](../architecture/evidence/device-pairing-report.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/device-pairing-revoke.png`](../architecture/evidence/device-pairing-revoke.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/device-preview-diff.json`](../architecture/evidence/device-preview-diff.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/device-preview-diff.png`](../architecture/evidence/device-preview-diff.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/gateway-m2-report.json`](../architecture/evidence/gateway-m2-report.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/probe-intent.png`](../architecture/evidence/probe-intent.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-emulator.png`](../architecture/evidence/spike-android-emulator.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-local-turn.png`](../architecture/evidence/spike-android-local-turn.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-ondevice-host-run.png`](../architecture/evidence/spike-android-ondevice-host-run.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-ondevice-host.png`](../architecture/evidence/spike-android-ondevice-host.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-selfcontained-session.png`](../architecture/evidence/spike-android-selfcontained-session.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-selfcontained.png`](../architecture/evidence/spike-android-selfcontained.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-shell-launcher.png`](../architecture/evidence/spike-android-shell-launcher.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-android-shell.png`](../architecture/evidence/spike-android-shell.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/spike-c-mobile-390x844.png`](../architecture/evidence/spike-c-mobile-390x844.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-approval.png`](../architecture/evidence/ui-approval.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-chat.png`](../architecture/evidence/ui-chat.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-files.png`](../architecture/evidence/ui-files.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-info.png`](../architecture/evidence/ui-info.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-list.png`](../architecture/evidence/ui-list.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-shots.json`](../architecture/evidence/ui-shots.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/architecture/evidence/ui-wide-1200-diff.png`](../architecture/evidence/ui-wide-1200-diff.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-wide-1200-physical.png`](../architecture/evidence/ui-wide-1200-physical.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-wide-1200.png`](../architecture/evidence/ui-wide-1200.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-wide-900-collapsed.png`](../architecture/evidence/ui-wide-900-collapsed.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/architecture/evidence/ui-wide-900.png`](../architecture/evidence/ui-wide-900.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/archive/README-UPDATES-2026.md`](../archive/README-UPDATES-2026.md) | README 历史存档（2026-12-07） | 文档标题/描述 |
| [`docs/art-prompts/00-怎么用.md`](../art-prompts/00-%E6%80%8E%E4%B9%88%E7%94%A8.md) | 怎么用（30 秒看完） | 文档标题/描述 |
| [`docs/art-prompts/01-图书馆场景.md`](../art-prompts/01-%E5%9B%BE%E4%B9%A6%E9%A6%86%E5%9C%BA%E6%99%AF.md) | 01 图书馆场景（最重要，先画这个） | 文档标题/描述 |
| [`docs/art-prompts/02-队长.md`](../art-prompts/02-%E9%98%9F%E9%95%BF.md) | 02 队长（前台 · 调度台） | 文档标题/描述 |
| [`docs/art-prompts/03-研究员.md`](../art-prompts/03-%E7%A0%94%E7%A9%B6%E5%91%98.md) | 03 研究员（阅览大厅） | 文档标题/描述 |
| [`docs/art-prompts/04-编目员.md`](../art-prompts/04-%E7%BC%96%E7%9B%AE%E5%91%98.md) | 04 编目员（编目室） | 文档标题/描述 |
| [`docs/art-prompts/05-程序员.md`](../art-prompts/05-%E7%A8%8B%E5%BA%8F%E5%91%98.md) | 05 程序员（代码工坊） | 文档标题/描述 |
| [`docs/art-prompts/06-作家.md`](../art-prompts/06-%E4%BD%9C%E5%AE%B6.md) | 06 作家（写作工坊） | 文档标题/描述 |
| [`docs/art-prompts/07-档案员.md`](../art-prompts/07-%E6%A1%A3%E6%A1%88%E5%91%98.md) | 07 档案员（档案室） | 文档标题/描述 |
| [`docs/art-prompts/08-运维.md`](../art-prompts/08-%E8%BF%90%E7%BB%B4.md) | 08 运维（机房 · 后台） | 文档标题/描述 |
| [`docs/art-prompts/09-协调员.md`](../art-prompts/09-%E5%8D%8F%E8%B0%83%E5%91%98.md) | 09 协调员（会议厅） | 文档标题/描述 |
| [`docs/art-prompts/10-快递员.md`](../art-prompts/10-%E5%BF%AB%E9%80%92%E5%91%98.md) | 10 快递员（借还台 · 交付） | 文档标题/描述 |
| [`docs/art-prompts/11-休息员.md`](../art-prompts/11-%E4%BC%91%E6%81%AF%E5%91%98.md) | 11 休息员（静思角） | 文档标题/描述 |
| [`docs/art-prompts/12-走路动作.md`](../art-prompts/12-%E8%B5%B0%E8%B7%AF%E5%8A%A8%E4%BD%9C.md) | 12 走路动作（可选，给某个角色加行走动画） | 文档标题/描述 |
| [`docs/art-prompts/13-工作动作.md`](../art-prompts/13-%E5%B7%A5%E4%BD%9C%E5%8A%A8%E4%BD%9C.md) | 13 工作动作（可选，敲键盘/写字） | 文档标题/描述 |
| [`docs/art-prompts/14-读书动作.md`](../art-prompts/14-%E8%AF%BB%E4%B9%A6%E5%8A%A8%E4%BD%9C.md) | 14 读书动作（可选，看书/翻页） | 文档标题/描述 |
| [`docs/art-prompts/15-睡觉动作.md`](../art-prompts/15-%E7%9D%A1%E8%A7%89%E5%8A%A8%E4%BD%9C.md) | 15 睡觉动作（可选，打瞌睡） | 文档标题/描述 |
| [`docs/art-prompts/16-出错动作.md`](../art-prompts/16-%E5%87%BA%E9%94%99%E5%8A%A8%E4%BD%9C.md) | 16 出错动作（可选，报错/冒汗） | 文档标题/描述 |
| [`docs/audit-feature-context.md`](../audit-feature-context.md) | 功能上下文静态审计（fork / compaction / event projection / feedback / presets） | 文档标题/描述 |
| [`docs/audit-perf.md`](../audit-perf.md) | Codem 性能审计 — 测量部分（只测量，不改源码） | 文档标题/描述 |
| [`docs/audit-stability.md`](../audit-stability.md) | 稳定性审计 · 测量部分（Codem / mimo-gui） | 文档标题/描述 |
| [`docs/audit-ui-walk.md`](../audit-ui-walk.md) | Codem 1.16.109 桌面版逐面板走查（真机 / 打包版） | 文档标题/描述 |
| [`docs/audit/FULL-SYSTEM-AUDIT-HANDOFF.md`](../audit/FULL-SYSTEM-AUDIT-HANDOFF.md) | Codem 全量测试与审计 · 移交单 | 文档标题/描述 |
| [`docs/audit/dream-skin-token-gap.md`](../audit/dream-skin-token-gap.md) | Dream 皮肤令牌缺口 —— 复审（D4 第二步） | 文档标题/描述 |
| [`docs/audits/2026-10-23-plugin-update.md`](../audits/2026-10-23-plugin-update.md) | 插件更新真机验证（dsh-ops） | 文档标题/描述 |
| [`docs/audits/2026-10-23-session-delete-pr.md`](../audits/2026-10-23-session-delete-pr.md) | 审计报告：真实 PR + 删除运行中会话杀进程树 | 文档标题/描述 |
| [`docs/component-gallery.html`](../component-gallery.html) | Codem 组件目录（可视化对照） | 页面标题 |
| [`docs/design/DESIGN-DIRECTION.md`](../design/DESIGN-DIRECTION.md) | Codem Design Direction — Unslop v2 | 文档标题/描述 |
| [`docs/design/MOBILE-DESIGN.md`](../design/MOBILE-DESIGN.md) | Codem Mobile 设计基线（Flutter 原生客户端） | 文档标题/描述 |
| [`docs/design/README.md`](../design/README.md) | Codem UI benchmark mock | 文档标题/描述 |
| [`docs/design/UNSLOP-EVALUATION-2026-11-24.md`](../design/UNSLOP-EVALUATION-2026-11-24.md) | Codem × unslop 全面评估（2026-11-24） | 文档标题/描述 |
| [`docs/design/UNSLOP-IMPLEMENTATION-PLAN.md`](../design/UNSLOP-IMPLEMENTATION-PLAN.md) | Codem Unslop 视觉重构实施计划 | 文档标题/描述 |
| [`docs/design/UNSLOP-PROGRESS.md`](../design/UNSLOP-PROGRESS.md) | Unslop 进度与批次账本 | 文档标题/描述 |
| [`docs/design/audit/batch-0/README.md`](../design/audit/batch-0/README.md) | Batch 0 · 基线证据 | 文档标题/描述 |
| [`docs/design/audit/batch-0/capture.json`](../design/audit/batch-0/capture.json) | 配置或数据字段：note、capturedAt、target | 字段名 |
| [`docs/design/audit/batch-4a/README.md`](../design/audit/batch-4a/README.md) | 设置子页 · 界面缺陷审计（Batch 4A） | 文档标题/描述 |
| [`docs/design/audit/batch-4a/after-dialogs.md`](../design/audit/batch-4a/after-dialogs.md) | 弹窗（Batch 4A 续） | 文档标题/描述 |
| [`docs/design/audit/batch-4a/after-settings.md`](../design/audit/batch-4a/after-settings.md) | 设置子页 界面缺陷审计（2026-11-18T07:13:20.663Z） | 文档标题/描述 |
| [`docs/design/audit/batch-4a/before-settings-v1.md`](../design/audit/batch-4a/before-settings-v1.md) | 设置子页 界面缺陷审计（2026-11-18T07:03:51.557Z） | 文档标题/描述 |
| [`docs/design/audit/batch-4b/README.md`](../design/audit/batch-4b/README.md) | 覆盖面审计 · 设置页之外（Batch 4B） | 文档标题/描述 |
| [`docs/design/audit/batch-4b/after-settings.md`](../design/audit/batch-4b/after-settings.md) | 设置子页 界面缺陷审计（2026-11-19T01:33:42.621Z） | 文档标题/描述 |
| [`docs/design/audit/batch-4b/after-surfaces.md`](../design/audit/batch-4b/after-surfaces.md) | 记录：面、根尺寸、控件高度档、控件字号档、圆角种类、溢出、压缩、图标偏差 | 表头 |
| [`docs/design/audit/batch-6/README.md`](../design/audit/batch-6/README.md) | Batch 6 · 三套皮肤 / 窄视口 / 无障碍 | 文档标题/描述 |
| [`docs/design/audit/batch-6/after-a11y.md`](../design/audit/batch-6/after-a11y.md) | 记录：面、可交互、无可访问名、&lt;24px | 表头 |
| [`docs/design/audit/batch-6/after-android.md`](../design/audit/batch-6/after-android.md) | Android 模拟器验证（Batch 6B 续） | 文档标题/描述 |
| [`docs/design/audit/batch-6/after-mobile.md`](../design/audit/batch-6/after-mobile.md) | 记录：视口、横向溢出、越界元素、汉堡可见、输入区宽、主区宽、抽屉宽 | 表头 |
| [`docs/design/audit/batch-7/README.md`](../design/audit/batch-7/README.md) | Batch 7 · 收口（证据集与待决策项） | 文档标题/描述 |
| [`docs/design/audit/batch-7/after-a11y-final.md`](../design/audit/batch-7/after-a11y-final.md) | 记录：面、可交互、无可访问名、&lt;24px | 表头 |
| [`docs/design/codem-light-v1.html`](../design/codem-light-v1.html) | Codem 亮色方案 · 墨白画廊 | 页面标题 |
| [`docs/design/reference-user-bubble.png`](../design/reference-user-bubble.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/tokens.json`](../design/tokens.json) | 配置或数据字段：$comment、version、updatedAt | 字段名 |
| [`docs/design/ui-benchmark-mock-cmdk.jpg`](../design/ui-benchmark-mock-cmdk.jpg) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/ui-benchmark-mock-dark.jpg`](../design/ui-benchmark-mock-dark.jpg) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/ui-benchmark-mock-light.jpg`](../design/ui-benchmark-mock-light.jpg) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/ui-benchmark-mock-settings.jpg`](../design/ui-benchmark-mock-settings.jpg) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/ui-benchmark-mock-think.jpg`](../design/ui-benchmark-mock-think.jpg) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/ui-benchmark-mock.html`](../design/ui-benchmark-mock.html) | Codem · UI benchmark mock | 页面标题 |
| [`docs/design/unslop-chat.png`](../design/unslop-chat.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/unslop-codem-v1.html`](../design/unslop-codem-v1.html) | Codem — unslop draft 01 | 页面标题 |
| [`docs/design/unslop-memory.png`](../design/unslop-memory.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/unslop-settings.png`](../design/unslop-settings.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/design/unslop-tasks.png`](../design/unslop-tasks.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/dream-skin-reference.css`](../dream-skin-reference.css) | 设置样式：:root.codex-dream-skin、:root.codex-dream-skin.dream-theme-dark、html.codex-dr… | 选择器 |
| [`docs/evidence/concurrency-real-2026-10-28/README.md`](../evidence/concurrency-real-2026-10-28/README.md) | 真实模型 3 并发（2026-10-28 · 用户批准项 B4） | 文档标题/描述 |
| [`docs/evidence/concurrency-real-2026-10-28/readings.json`](../evidence/concurrency-real-2026-10-28/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/README.md`](../evidence/deepseek-web-200-2026-10-17/README.md) | DeepSeek Search / Fetch：HTTP 200 成功路径真机取证（2026-10-17） | 文档标题/描述 |
| [`docs/evidence/deepseek-web-200-2026-10-17/after-fetch-card-length.png`](../evidence/deepseek-web-200-2026-10-17/after-fetch-card-length.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/after-websrch-dedicated-card.png`](../evidence/deepseek-web-200-2026-10-17/after-websrch-dedicated-card.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/before-websrch-rendered-as-grep.png`](../evidence/deepseek-web-200-2026-10-17/before-websrch-rendered-as-grep.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/probe-http.json`](../evidence/deepseek-web-200-2026-10-17/probe-http.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/scripts/_extract-toolcalls.mjs`](../evidence/deepseek-web-200-2026-10-17/scripts/_extract-toolcalls.mjs) | 把一局会话里 工具调用的最终形态 （args / status / result / metadata）抽成一份 | 文件头 |
| [`docs/evidence/deepseek-web-200-2026-10-17/scripts/_launch-cdp.ps1`](../evidence/deepseek-web-200-2026-10-17/scripts/_launch-cdp.ps1) | 为历史真机验证启动 Codem 调试实例 | 入口：Start-Process |
| [`docs/evidence/deepseek-web-200-2026-10-17/scripts/_probe-install.js`](../evidence/deepseek-web-200-2026-10-17/scripts/_probe-install.js) | 安装历史网页工具验证探针 | 入口：__dsProbe |
| [`docs/evidence/deepseek-web-200-2026-10-17/scripts/_probe-type.js`](../evidence/deepseek-web-200-2026-10-17/scripts/_probe-type.js) | 输入网页搜索与抓取验证任务 | 入口：web_search |
| [`docs/evidence/deepseek-web-200-2026-10-17/session-toolcalls-run1.json`](../evidence/deepseek-web-200-2026-10-17/session-toolcalls-run1.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/session-toolcalls-run2.json`](../evidence/deepseek-web-200-2026-10-17/session-toolcalls-run2.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/deepseek-web-200-2026-10-17/tool-cards-expanded.png`](../evidence/deepseek-web-200-2026-10-17/tool-cards-expanded.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/README.md`](../evidence/dream-skin-audit-2026-10-28-after/README.md) | Dream 皮肤令牌补齐（D4 第二步，2026-10-28） | 文档标题/描述 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/dream-1-settings-appearance.png`](../evidence/dream-skin-audit-2026-10-28-after/dream-1-settings-appearance.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/dream-2-chat.png`](../evidence/dream-skin-audit-2026-10-28-after/dream-2-chat.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/dream-3-right-rail.png`](../evidence/dream-skin-audit-2026-10-28-after/dream-3-right-rail.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/readings.json`](../evidence/dream-skin-audit-2026-10-28-after/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/tokens-resolved-full.json`](../evidence/dream-skin-audit-2026-10-28-after/tokens-resolved-full.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28-after/tokens-resolved.json`](../evidence/dream-skin-audit-2026-10-28-after/tokens-resolved.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28/README.md`](../evidence/dream-skin-audit-2026-10-28/README.md) | Dream 皮肤审计取证（D4，2026-10-28） | 文档标题/描述 |
| [`docs/evidence/dream-skin-audit-2026-10-28/dream-1-settings-appearance.png`](../evidence/dream-skin-audit-2026-10-28/dream-1-settings-appearance.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28/dream-2-chat.png`](../evidence/dream-skin-audit-2026-10-28/dream-2-chat.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28/dream-3-right-rail.png`](../evidence/dream-skin-audit-2026-10-28/dream-3-right-rail.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/dream-skin-audit-2026-10-28/readings.json`](../evidence/dream-skin-audit-2026-10-28/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/guidance-append-2026-10-18/README.md`](../evidence/guidance-append-2026-10-18/README.md) | 运行中追加：可见性 + 附件（真机取证） | 文档标题/描述 |
| [`docs/evidence/guidance-append-2026-10-18/after-reload-still-there.png`](../evidence/guidance-append-2026-10-18/after-reload-still-there.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/guidance-append-2026-10-18/injected-badge-and-image.png`](../evidence/guidance-append-2026-10-18/injected-badge-and-image.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/guidance-append-2026-10-18/queued-with-attachment.png`](../evidence/guidance-append-2026-10-18/queued-with-attachment.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/handoff-new-session-2026-10-18/README.md`](../evidence/handoff-new-session-2026-10-18/README.md) | 「移交给新对话」真机取证（2026-10-18） | 文档标题/描述 |
| [`docs/evidence/handoff-new-session-2026-10-18/allowlist-read-succeeds.jpg`](../evidence/handoff-new-session-2026-10-18/allowlist-read-succeeds.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/handoff-new-session-2026-10-18/new-session-with-unique-title.jpg`](../evidence/handoff-new-session-2026-10-18/new-session-with-unique-title.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/handoff-new-session-2026-10-18/sandbox-allow-prompt.jpg`](../evidence/handoff-new-session-2026-10-18/sandbox-allow-prompt.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/handoff-new-session-2026-10-18/source-session-tool-result.jpg`](../evidence/handoff-new-session-2026-10-18/source-session-tool-result.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/memory-pending-scroll-231/README.md`](../evidence/memory-pending-scroll-231/README.md) | 记忆面板「待批准列表」滚不动 —— 真机取证（第 231 波） | 文档标题/描述 |
| [`docs/evidence/memory-pending-scroll-231/after-approve-12.png`](../evidence/memory-pending-scroll-231/after-approve-12.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/memory-pending-scroll-231/after-scroll-to-12.png`](../evidence/memory-pending-scroll-231/after-scroll-to-12.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/memory-pending-scroll-231/before-clipped.png`](../evidence/memory-pending-scroll-231/before-clipped.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/README.md`](../evidence/realmachine-2026-10-17/README.md) | 真机走查：下架的 4 个「假 UI 插件」没有带走任何用户可见能力（2026-10-17） | 文档标题/描述 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-00-before.jpg`](../evidence/realmachine-2026-10-17/mention-fix-00-before.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-01-open.jpg`](../evidence/realmachine-2026-10-17/mention-fix-01-open.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-02-keyboard.jpg`](../evidence/realmachine-2026-10-17/mention-fix-02-keyboard.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-03-mouse.jpg`](../evidence/realmachine-2026-10-17/mention-fix-03-mouse.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-04-preset-single.jpg`](../evidence/realmachine-2026-10-17/mention-fix-04-preset-single.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/mention-fix-05-scroll.jpg`](../evidence/realmachine-2026-10-17/mention-fix-05-scroll.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-01-skill-panel.jpg`](../evidence/realmachine-2026-10-17/walk-01-skill-panel.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-02-skill-detail.jpg`](../evidence/realmachine-2026-10-17/walk-02-skill-detail.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-03-slash-menu.jpg`](../evidence/realmachine-2026-10-17/walk-03-slash-menu.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-04-mention-menu.jpg`](../evidence/realmachine-2026-10-17/walk-04-mention-menu.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-05-agent-presets.jpg`](../evidence/realmachine-2026-10-17/walk-05-agent-presets.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-06-preset-open.jpg`](../evidence/realmachine-2026-10-17/walk-06-preset-open.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-07-preset-auto.jpg`](../evidence/realmachine-2026-10-17/walk-07-preset-auto.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-12-head-skill-detail.jpg`](../evidence/realmachine-2026-10-17/walk-12-head-skill-detail.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-13-head-slash.jpg`](../evidence/realmachine-2026-10-17/walk-13-head-slash.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-14-head-agents.jpg`](../evidence/realmachine-2026-10-17/walk-14-head-agents.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-2026-10-17/walk-15-head-preset-auto.jpg`](../evidence/realmachine-2026-10-17/walk-15-head-preset-auto.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-compaction-2026-10-28/README.md`](../evidence/realmachine-compaction-2026-10-28/README.md) | 自动压缩 / 退出路径 真机实验（2026-10-28） | 文档标题/描述 |
| [`docs/evidence/realmachine-compaction-2026-10-28/compaction-after-send.png`](../evidence/realmachine-compaction-2026-10-28/compaction-after-send.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-compaction-2026-10-28/compaction-pressure.png`](../evidence/realmachine-compaction-2026-10-28/compaction-pressure.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/realmachine-compaction-2026-10-28/readings.json`](../evidence/realmachine-compaction-2026-10-28/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/release-1.16.324/README.md`](../evidence/release-1.16.324/README.md) | 1.16.324 发版真机验证（2026-10-18） | 文档标题/描述 |
| [`docs/evidence/release-1.16.324/search-card-on-release-build.png`](../evidence/release-1.16.324/search-card-on-release-build.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/release-1.16.324/session-toolcalls.json`](../evidence/release-1.16.324/session-toolcalls.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/release-1.16.325/README.md`](../evidence/release-1.16.325/README.md) | Release 1.16.325 真机取证 | 文档标题/描述 |
| [`docs/evidence/release-1.16.325/custom-provider-saved.png`](../evidence/release-1.16.325/custom-provider-saved.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/release-1.16.326/README.md`](../evidence/release-1.16.326/README.md) | Release 1.16.326 真机取证 | 文档标题/描述 |
| [`docs/evidence/release-1.16.326/settings-allowlist.jpg`](../evidence/release-1.16.326/settings-allowlist.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/release-1.16.327/README.md`](../evidence/release-1.16.327/README.md) | Release 1.16.327 真机取证 | 文档标题/描述 |
| [`docs/evidence/release-1.16.327/memory-approval-panel.jpg`](../evidence/release-1.16.327/memory-approval-panel.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/release-1.16.328/README.md`](../evidence/release-1.16.328/README.md) | Release 1.16.328 真机取证 | 文档标题/描述 |
| [`docs/evidence/release-1.16.329/README.md`](../evidence/release-1.16.329/README.md) | Release 1.16.329 真机取证 | 文档标题/描述 |
| [`docs/evidence/second-benchmark-2026-10-28/README.md`](../evidence/second-benchmark-2026-10-28/README.md) | 二次视觉对标取证（2026-10-28） | 文档标题/描述 |
| [`docs/evidence/second-benchmark-2026-10-28/codem-1400-normalized.png`](../evidence/second-benchmark-2026-10-28/codem-1400-normalized.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-benchmark-2026-10-28/codem-1400.png`](../evidence/second-benchmark-2026-10-28/codem-1400.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-benchmark-2026-10-28/html-1400.png`](../evidence/second-benchmark-2026-10-28/html-1400.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-benchmark-2026-10-28/omp-real-1280.png`](../evidence/second-benchmark-2026-10-28/omp-real-1280.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-benchmark-2026-10-28/omp-real-ui-1280.png`](../evidence/second-benchmark-2026-10-28/omp-real-ui-1280.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-benchmark-2026-10-28/omp-reference-075.jpg`](../evidence/second-benchmark-2026-10-28/omp-reference-075.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/README.md`](../evidence/second-visual-upgrade-2026-10-28/README.md) | 二次升级 Phase A–F 真机验收证据（2026-10-28） | 文档标题/描述 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-a-b-1280.png`](../evidence/second-visual-upgrade-2026-10-28/phase-a-b-1280.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-a-b-1400.png`](../evidence/second-visual-upgrade-2026-10-28/phase-a-b-1400.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-a-b-1600.png`](../evidence/second-visual-upgrade-2026-10-28/phase-a-b-1600.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-d-narrow-520.png`](../evidence/second-visual-upgrade-2026-10-28/phase-d-narrow-520.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-e-1080-125.png`](../evidence/second-visual-upgrade-2026-10-28/phase-e-1080-125.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-e-1080-150.png`](../evidence/second-visual-upgrade-2026-10-28/phase-e-1080-150.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-f-rail-480.json`](../evidence/second-visual-upgrade-2026-10-28/phase-f-rail-480.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/phase-f-rail-480.png`](../evidence/second-visual-upgrade-2026-10-28/phase-f-rail-480.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/second-visual-upgrade-2026-10-28/readings.json`](../evidence/second-visual-upgrade-2026-10-28/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/README.md`](../evidence/settings-tabs-2026-10-28/README.md) | 设置页逐 tab 验收（2026-10-28 · Phase D） | 文档标题/描述 |
| [`docs/evidence/settings-tabs-2026-10-28/readings.json`](../evidence/settings-tabs-2026-10-28/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-1-通用.png`](../evidence/settings-tabs-2026-10-28/settings-1-%E9%80%9A%E7%94%A8.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-2-外观.png`](../evidence/settings-tabs-2026-10-28/settings-2-%E5%A4%96%E8%A7%82.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-3-工具.png`](../evidence/settings-tabs-2026-10-28/settings-3-%E5%B7%A5%E5%85%B7.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-4-知识.png`](../evidence/settings-tabs-2026-10-28/settings-4-%E7%9F%A5%E8%AF%86.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-5-记忆体检.png`](../evidence/settings-tabs-2026-10-28/settings-5-%E8%AE%B0%E5%BF%86%E4%BD%93%E6%A3%80.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-2026-10-28/settings-6-安全.png`](../evidence/settings-tabs-2026-10-28/settings-6-%E5%AE%89%E5%85%A8.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/README.md`](../evidence/settings-tabs-audit-2026-10-29/README.md) | 设置页 23 tab 逐项验收（2026-10-29 · 对标计划收口） | 文档标题/描述 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/readings.json`](../evidence/settings-tabs-audit-2026-10-29/readings.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-01-通用.png`](../evidence/settings-tabs-audit-2026-10-29/tab-01-%E9%80%9A%E7%94%A8.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-02-外观.png`](../evidence/settings-tabs-audit-2026-10-29/tab-02-%E5%A4%96%E8%A7%82.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-03-多模态.png`](../evidence/settings-tabs-audit-2026-10-29/tab-03-%E5%A4%9A%E6%A8%A1%E6%80%81.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-04-语音.png`](../evidence/settings-tabs-audit-2026-10-29/tab-04-%E8%AF%AD%E9%9F%B3.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-05-Ollama.png`](../evidence/settings-tabs-audit-2026-10-29/tab-05-Ollama.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-06-工具.png`](../evidence/settings-tabs-audit-2026-10-29/tab-06-%E5%B7%A5%E5%85%B7.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-07-知识.png`](../evidence/settings-tabs-audit-2026-10-29/tab-07-%E7%9F%A5%E8%AF%86.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-08-自动化.png`](../evidence/settings-tabs-audit-2026-10-29/tab-08-%E8%87%AA%E5%8A%A8%E5%8C%96.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-09-人设.png`](../evidence/settings-tabs-audit-2026-10-29/tab-09-%E4%BA%BA%E8%AE%BE.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-10-记忆体检.png`](../evidence/settings-tabs-audit-2026-10-29/tab-10-%E8%AE%B0%E5%BF%86%E4%BD%93%E6%A3%80.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-11-代码图谱.png`](../evidence/settings-tabs-audit-2026-10-29/tab-11-%E4%BB%A3%E7%A0%81%E5%9B%BE%E8%B0%B1.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-12-安全.png`](../evidence/settings-tabs-audit-2026-10-29/tab-12-%E5%AE%89%E5%85%A8.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-13-电脑操作.png`](../evidence/settings-tabs-audit-2026-10-29/tab-13-%E7%94%B5%E8%84%91%E6%93%8D%E4%BD%9C.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-14-Git.png`](../evidence/settings-tabs-audit-2026-10-29/tab-14-Git.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-15-环境.png`](../evidence/settings-tabs-audit-2026-10-29/tab-15-%E7%8E%AF%E5%A2%83.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-16-工作树.png`](../evidence/settings-tabs-audit-2026-10-29/tab-16-%E5%B7%A5%E4%BD%9C%E6%A0%91.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-17-微信ClawBot.png`](../evidence/settings-tabs-audit-2026-10-29/tab-17-%E5%BE%AE%E4%BF%A1ClawBot.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-18-连接手机.png`](../evidence/settings-tabs-audit-2026-10-29/tab-18-%E8%BF%9E%E6%8E%A5%E6%89%8B%E6%9C%BA.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-19-宠物.png`](../evidence/settings-tabs-audit-2026-10-29/tab-19-%E5%AE%A0%E7%89%A9.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-20-用量统计.png`](../evidence/settings-tabs-audit-2026-10-29/tab-20-%E7%94%A8%E9%87%8F%E7%BB%9F%E8%AE%A1.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-21-性能.png`](../evidence/settings-tabs-audit-2026-10-29/tab-21-%E6%80%A7%E8%83%BD.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-22-高级.png`](../evidence/settings-tabs-audit-2026-10-29/tab-22-%E9%AB%98%E7%BA%A7.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/settings-tabs-audit-2026-10-29/tab-23-帮助.png`](../evidence/settings-tabs-audit-2026-10-29/tab-23-%E5%B8%AE%E5%8A%A9.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/README.md`](../evidence/tabbar-hidden-2026-10-17/README.md) | 主对话区顶部页签栏隐藏 —— 真机复核（2026-10-17，第 233 波） | 文档标题/描述 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-01-hidden.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-01-hidden.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-02-terminal.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-02-terminal.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-03-perf-settings.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-03-perf-settings.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-04-drawer-files.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-04-drawer-files.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-05-drawer-jobs.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-05-drawer-jobs.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/tabbar-hidden-2026-10-17/tabbar-06-drawer-cicd.jpg`](../evidence/tabbar-hidden-2026-10-17/tabbar-06-drawer-cicd.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/README.md`](../evidence/ui-benchmark-omp-2026-10-26/README.md) | UI benchmark：OMP Studio vs Codem（2026-10-26） | 文档标题/描述 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-cmdk.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-cmdk.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-dream.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-dream.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-hub.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-hub.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-light.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-light.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-main-dark.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-main-dark.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-model-menu.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-model-menu.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/codem-settings-dark.jpg`](../evidence/ui-benchmark-omp-2026-10-26/codem-settings-dark.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/omp-cmdk.jpg`](../evidence/ui-benchmark-omp-2026-10-26/omp-cmdk.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/omp-model-menu.jpg`](../evidence/ui-benchmark-omp-2026-10-26/omp-model-menu.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/omp-settings-dark.jpg`](../evidence/ui-benchmark-omp-2026-10-26/omp-settings-dark.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-benchmark-omp-2026-10-26/omp-workbench-dark.jpg`](../evidence/ui-benchmark-omp-2026-10-26/omp-workbench-dark.jpg) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-craft-p2-2026-10-18/README.md`](../evidence/ui-craft-p2-2026-10-18/README.md) | UI 工艺 P2 真机取证（2026-10-18） | 文档标题/描述 |
| [`docs/evidence/ui-craft-p2-2026-10-18/component-gallery.png`](../evidence/ui-craft-p2-2026-10-18/component-gallery.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/ui-craft-p2-2026-10-18/settings-appearance-edgefade-sound.png`](../evidence/ui-craft-p2-2026-10-18/settings-appearance-edgefade-sound.png) | 验证记录配图 | 资源归类 |
| [`docs/evidence/visual-gate/2026-10-26/README.md`](../evidence/visual-gate/2026-10-26/README.md) | 2026-10-26 视觉门证据 | 文档标题/描述 |
| [`docs/evidence/visual-gate/2026-10-26/computed-2026-10-27.json`](../evidence/visual-gate/2026-10-26/computed-2026-10-27.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/evidence/visual-gate/2026-10-26/html-vs-current-vs-omp.md`](../evidence/visual-gate/2026-10-26/html-vs-current-vs-omp.md) | Visual gate · HTML vs current vs OMP · 2026-10-26 | 文档标题/描述 |
| [`docs/evidence/visual-gate/2026-10-26/phase0-phase1.md`](../evidence/visual-gate/2026-10-26/phase0-phase1.md) | Phase 0 + Phase 1 验收证据（批次 2026-10-26 · 补测 2026-10-27） | 文档标题/描述 |
| [`docs/evidence/visual-gate/2026-10-26/phase2-phase3.md`](../evidence/visual-gate/2026-10-26/phase2-phase3.md) | Phase 2/3 运行态证据 | 文档标题/描述 |
| [`docs/evidence/visual-gate/README.md`](../evidence/visual-gate/README.md) | Visual gate evidence | 文档标题/描述 |
| [`docs/manuals/PLUGIN-INSTALL.md`](../manuals/PLUGIN-INSTALL.md) | Codem 插件安装手册（权威） | 文档标题/描述 |
| [`docs/manuals/PLUGIN-UPDATES.md`](../manuals/PLUGIN-UPDATES.md) | 插件更新（外部 DSH 插件） | 文档标题/描述 |
| [`docs/manuals/PROJECT-MODE.md`](../manuals/PROJECT-MODE.md) | Codem 类 Project 模式实战手册 | 文档标题/描述 |
| [`docs/manuals/SKILLS-INSTALL.md`](../manuals/SKILLS-INSTALL.md) | Codem 技能安装手册（权威） | 文档标题/描述 |
| [`docs/manuals/project-mode/images/01-project-sidebar.png`](../manuals/project-mode/images/01-project-sidebar.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/02-overview.png`](../manuals/project-mode/images/02-overview.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/03-approval-waiting.png`](../manuals/project-mode/images/03-approval-waiting.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/04-approval-working.png`](../manuals/project-mode/images/04-approval-working.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/05-use-cases-desktop.png`](../manuals/project-mode/images/05-use-cases-desktop.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/06-use-cases-mobile.png`](../manuals/project-mode/images/06-use-cases-mobile.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/07-use-cases-filter.png`](../manuals/project-mode/images/07-use-cases-filter.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/08-plugin-updates.png`](../manuals/project-mode/images/08-plugin-updates.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/09-plugin-list-compact.png`](../manuals/project-mode/images/09-plugin-list-compact.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/manuals/project-mode/images/10-plugin-detail.png`](../manuals/project-mode/images/10-plugin-detail.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/CONTEXT-OS-ACCEPTANCE.md`](../marketing/CONTEXT-OS-ACCEPTANCE.md) | Context OS 宣传页：承诺追溯与验收门禁 | 文档标题/描述 |
| [`docs/marketing/agent-delivery.html`](../marketing/agent-delivery.html) | Codem · 大任务分给几个 Agent，怎么收尾 | 页面标题 |
| [`docs/marketing/codem-logo.png`](../marketing/codem-logo.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/context-os-detail.css`](../marketing/context-os-detail.css) | 设置样式：:root | 选择器 |
| [`docs/marketing/context-os-detail.js`](../marketing/context-os-detail.js) | 按滚动位置更新页面目录高亮 | 入口：IntersectionObserver |
| [`docs/marketing/context-os-details.html`](../marketing/context-os-details.html) | Codem · 长对话与长文档的实现细节 | 页面标题 |
| [`docs/marketing/context-os.claims.json`](../marketing/context-os.claims.json) | 配置或数据字段：schema、page、pageSha256 | 字段名 |
| [`docs/marketing/context-os.html`](../marketing/context-os.html) | Codem · 一个对话，装得下整个项目 | 页面标题 |
| [`docs/marketing/context-os.verification.json`](../marketing/context-os.verification.json) | 配置或数据字段：schema、pageSha256、generatedAt | 字段名 |
| [`docs/marketing/context-thread.html`](../marketing/context-thread.html) | Codem · 聊到第 300 轮，为什么不用重开 | 页面标题 |
| [`docs/marketing/document-os.html`](../marketing/document-os.html) | Codem · 300 页文档，怎么写到最后一章还不散 | 页面标题 |
| [`docs/marketing/evidence/bot-peer-real.txt`](../marketing/evidence/bot-peer-real.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/bot-tool-real.txt`](../marketing/evidence/bot-tool-real.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-c13-real-machine-20261109.txt`](../marketing/evidence/c01-c13-real-machine-20261109.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-c13-real-machine-final-20261109.txt`](../marketing/evidence/c01-c13-real-machine-final-20261109.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-default-current.png`](../marketing/evidence/c01-default-current.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/c01-phone-session-get-final.json`](../marketing/evidence/c01-phone-session-get-final.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-phone-session-get.json`](../marketing/evidence/c01-phone-session-get.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-segment-switch-current.json`](../marketing/evidence/c01-segment-switch-current.json) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c01-switch-current-build.png`](../marketing/evidence/c01-switch-current-build.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/c01-switch-final-build.png`](../marketing/evidence/c01-switch-final-build.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/c11-jsonl-real.png`](../marketing/evidence/c11-jsonl-real.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/c11-jsonl-real.txt`](../marketing/evidence/c11-jsonl-real.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/c13-current-build.png`](../marketing/evidence/c13-current-build.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/cache-cross-minute.txt`](../marketing/evidence/cache-cross-minute.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/cache-hit-real-2.png`](../marketing/evidence/cache-hit-real-2.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/cache-hit-real-2.txt`](../marketing/evidence/cache-hit-real-2.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/cache-hit-real.png`](../marketing/evidence/cache-hit-real.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/cache-hit-real.txt`](../marketing/evidence/cache-hit-real.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/input-draft-switch-current.png`](../marketing/evidence/input-draft-switch-current.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/provider-routing-real-db.txt`](../marketing/evidence/provider-routing-real-db.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/provider-routing-real.png`](../marketing/evidence/provider-routing-real.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/segment-switch-completion-real-db.txt`](../marketing/evidence/segment-switch-completion-real-db.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/segment-switch-default-on-real-console.txt`](../marketing/evidence/segment-switch-default-on-real-console.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/segment-switch-default-on-real-db.txt`](../marketing/evidence/segment-switch-default-on-real-db.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/working-set-marker-real-console.txt`](../marketing/evidence/working-set-marker-real-console.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/working-set-marker-real-db.txt`](../marketing/evidence/working-set-marker-real-db.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/evidence/working-set-marker-real.png`](../marketing/evidence/working-set-marker-real.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/evidence/working-set-prefix-ab.txt`](../marketing/evidence/working-set-prefix-ab.txt) | 归档验证记录（不摘录运行数据） | 资源归类 |
| [`docs/marketing/memory-graph.html`](../marketing/memory-graph.html) | Codem · 不想每次重新解释，怎么办 | 页面标题 |
| [`docs/marketing/readme-shots/README.md`](../marketing/readme-shots/README.md) | README 演示图 | 文档标题/描述 |
| [`docs/marketing/readme-shots/agents.html`](../marketing/readme-shots/agents.html) | Codem agents | 页面标题 |
| [`docs/marketing/readme-shots/capabilities.html`](../marketing/readme-shots/capabilities.html) | 16 个能力域，一个工作台 | 页面标题 |
| [`docs/marketing/readme-shots/diff.html`](../marketing/readme-shots/diff.html) | Codem diff | 页面标题 |
| [`docs/marketing/readme-shots/pets.html`](../marketing/readme-shots/pets.html) | Codem pet market | 页面标题 |
| [`docs/marketing/readme-shots/pets/README.md`](../marketing/readme-shots/pets/README.md) | Petdex 预览素材 | 文档标题/描述 |
| [`docs/marketing/readme-shots/pets/batmeme.png`](../marketing/readme-shots/pets/batmeme.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/pets/chibi-goku.png`](../marketing/readme-shots/pets/chibi-goku.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/pets/dino-bubu.png`](../marketing/readme-shots/pets/dino-bubu.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/pets/goku.png`](../marketing/readme-shots/pets/goku.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/pets/line-dog.png`](../marketing/readme-shots/pets/line-dog.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/pets/mecha-xiaobai.png`](../marketing/readme-shots/pets/mecha-xiaobai.png) | 文档插图或设计参考图 | 资源归类 |
| [`docs/marketing/readme-shots/shot.css`](../marketing/readme-shots/shot.css) | 设置样式：:root、html、body | 选择器 |
| [`docs/marketing/readme-shots/social.html`](../marketing/readme-shots/social.html) | Agent workbench, | 页面标题 |
| [`docs/marketing/readme-shots/workbench.html`](../marketing/readme-shots/workbench.html) | Codem workbench | 页面标题 |
| [`docs/otherprom/Claude.md`](../otherprom/Claude.md) | System Prompt | 文档标题/描述 |
| [`docs/otherprom/codex.md`](../otherprom/codex.md) | Developer Prompt | 文档标题/描述 |
| [`docs/otherprom/hermes.md`](../otherprom/hermes.md) | System Prompt | 文档标题/描述 |
| [`docs/otherprom/kimi-code.md`](../otherprom/kimi-code.md) | System Prompt | 文档标题/描述 |
| [`docs/plans/2026-12-11-memory-verification-plan.md`](../plans/2026-12-11-memory-verification-plan.md) | 大会话内存与文档验证改进计划 | 文档标题/描述 |
| [`docs/plans/2026-12-12-unbounded-session-architecture.md`](../plans/2026-12-12-unbounded-session-architecture.md) | 超大会话读路径根治计划（推翻“跳过/截断”） | 文档标题/描述 |
| [`docs/postmortem/README.md`](../postmortem/README.md) | Postmortem 模板 | 文档标题/描述 |
| [`docs/releases/v0.31.md`](../releases/v0.31.md) | Codem v0.31 | 文档标题/描述 |
| [`docs/releases/v0.32.md`](../releases/v0.32.md) | Codem v0.32 | 文档标题/描述 |
| [`docs/releases/v0.52.md`](../releases/v0.52.md) | Codem v0.52 | 文档标题/描述 |
| [`docs/releases/v0.55.md`](../releases/v0.55.md) | Codem v0.55 | 文档标题/描述 |
| [`docs/releases/v0.56.md`](../releases/v0.56.md) | Codem v0.56 | 文档标题/描述 |
| [`docs/releases/v0.60.md`](../releases/v0.60.md) | Codem v0.60 | 文档标题/描述 |
| [`docs/releases/v0.70.0.md`](../releases/v0.70.0.md) | Codem v0.70.0 | 文档标题/描述 |
| [`docs/releases/v0.77.md`](../releases/v0.77.md) | Codem v0.77 | 文档标题/描述 |
| [`docs/releases/v0.79.9.md`](../releases/v0.79.9.md) | Codem v0.79.9 | 文档标题/描述 |
| [`docs/releases/v0.79.md`](../releases/v0.79.md) | Codem v0.79 | 文档标题/描述 |
| [`docs/releases/v0.80.0.md`](../releases/v0.80.0.md) | Codem v0.80.0 | 文档标题/描述 |
| [`docs/releases/v0.80.1.md`](../releases/v0.80.1.md) | Codem v0.80.1 | 文档标题/描述 |
| [`docs/releases/v0.80.2.md`](../releases/v0.80.2.md) | Codem v0.80.2 | 文档标题/描述 |
| [`docs/releases/v0.85.md`](../releases/v0.85.md) | Codem v0.85 | 文档标题/描述 |
| [`docs/releases/v0.86.0.md`](../releases/v0.86.0.md) | Codem v0.86.0 | 文档标题/描述 |
| [`docs/releases/v0.87.0.md`](../releases/v0.87.0.md) | Codem v0.87.0 | 文档标题/描述 |
| [`docs/releases/v0.89.0.md`](../releases/v0.89.0.md) | Codem v0.89.0 | 文档标题/描述 |
| [`docs/releases/v0.89.3.md`](../releases/v0.89.3.md) | Codem v0.89.3 | 文档标题/描述 |
| [`docs/releases/v0.90.0.md`](../releases/v0.90.0.md) | Codem v0.90.0 | 文档标题/描述 |
| [`docs/releases/v0.91.0.md`](../releases/v0.91.0.md) | Codem v0.91.0 | 文档标题/描述 |
| [`docs/releases/v0.93.0.md`](../releases/v0.93.0.md) | Codem v0.93.0 | 文档标题/描述 |
| [`docs/releases/v0.94.0.md`](../releases/v0.94.0.md) | Codem v0.94.0 | 文档标题/描述 |
| [`docs/releases/v0.95.0.md`](../releases/v0.95.0.md) | Codem v0.95.0 | 文档标题/描述 |
| [`docs/releases/v0.96.0.md`](../releases/v0.96.0.md) | Codem v0.96.0 | 文档标题/描述 |
| [`docs/releases/v0.96.2.md`](../releases/v0.96.2.md) | Codem v0.96.2 | 文档标题/描述 |
| [`docs/releases/v0.99.0.md`](../releases/v0.99.0.md) | Codem v0.99.0 | 文档标题/描述 |
| [`docs/releases/v1.16.304.md`](../releases/v1.16.304.md) | Codem v1.16.304 | 文档标题/描述 |
| [`docs/releases/v1.16.307.md`](../releases/v1.16.307.md) | Codem v1.16.307 | 文档标题/描述 |
| [`docs/releases/v1.16.308.md`](../releases/v1.16.308.md) | Codem v1.16.308 | 文档标题/描述 |
| [`docs/releases/v1.16.309.md`](../releases/v1.16.309.md) | Codem v1.16.309 | 文档标题/描述 |
| [`docs/releases/v1.16.310.md`](../releases/v1.16.310.md) | Codem v1.16.310 | 文档标题/描述 |
| [`docs/releases/v1.16.311.md`](../releases/v1.16.311.md) | Codem v1.16.311 | 文档标题/描述 |
| [`docs/releases/v1.16.312.md`](../releases/v1.16.312.md) | Codem v1.16.312 | 文档标题/描述 |
| [`docs/releases/v1.16.313.md`](../releases/v1.16.313.md) | Codem v1.16.313 | 文档标题/描述 |
| [`docs/releases/v1.16.314.md`](../releases/v1.16.314.md) | Codem v1.16.314 | 文档标题/描述 |
| [`docs/releases/v1.16.315.md`](../releases/v1.16.315.md) | Codem v1.16.315 | 文档标题/描述 |
| [`docs/releases/v1.16.316.md`](../releases/v1.16.316.md) | Codem v1.16.316 | 文档标题/描述 |
| [`docs/releases/v1.16.317.md`](../releases/v1.16.317.md) | Codem v1.16.317 | 文档标题/描述 |
| [`docs/releases/v1.16.318.md`](../releases/v1.16.318.md) | Codem v1.16.318 | 文档标题/描述 |
| [`docs/releases/v1.16.330.md`](../releases/v1.16.330.md) | Codem v1.16.330 | 文档标题/描述 |
| [`docs/releases/v1.16.332.md`](../releases/v1.16.332.md) | Codem v1.16.332 | 文档标题/描述 |
| [`docs/releases/v1.16.333.md`](../releases/v1.16.333.md) | Codem v1.16.333 | 文档标题/描述 |
| [`docs/releases/v1.18.10.md`](../releases/v1.18.10.md) | Codem v1.18.10 | 文档标题/描述 |
| [`docs/releases/v1.18.11.md`](../releases/v1.18.11.md) | Codem v1.18.11 | 文档标题/描述 |
| [`docs/releases/v1.18.12.md`](../releases/v1.18.12.md) | Codem v1.18.12 | 文档标题/描述 |
| [`docs/releases/v1.18.13.md`](../releases/v1.18.13.md) | Codem v1.18.13 | 文档标题/描述 |
| [`docs/releases/v1.18.6.md`](../releases/v1.18.6.md) | Codem v1.18.6 | 文档标题/描述 |
| [`docs/releases/v1.18.7.md`](../releases/v1.18.7.md) | Codem v1.18.7 | 文档标题/描述 |
| [`docs/releases/v1.18.8.md`](../releases/v1.18.8.md) | Codem v1.18.8 | 文档标题/描述 |
| [`docs/releases/v1.18.9.md`](../releases/v1.18.9.md) | Codem v1.18.9 | 文档标题/描述 |
| [`docs/systematic-revision-2026-10-18.md`](../systematic-revision-2026-10-18.md) | 系统优化计划（2026-10-18）—— 追加可见性 / 追加附件 / 窄容器自适应 / 流式滚动 | 文档标题/描述 |
| [`docs/testing/FULL-TEST-2026-11-10.md`](../testing/FULL-TEST-2026-11-10.md) | Codem 全面测试报告（2026-11-10） | 文档标题/描述 |
| [`docs/ui-spec.md`](../ui-spec.md) | Codem UI 规格（唯一口径） | 文档标题/描述 |
| [`docs/ui-walk-round72.md`](../ui-walk-round72.md) | UI/UX 真机走查（第 72 轮，装机版 1.16.124） | 文档标题/描述 |

<a id="files-7"></a>

## docs/project-guide/ · 当前项目指南

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`docs/project-guide/00-AGENT-HANDBOOK.md`](00-AGENT-HANDBOOK.md) | 00 · AI 接手手册（任何模型 / Agent 平台先读这份） | 文档标题/描述 |
| [`docs/project-guide/01-PRODUCT-OVERVIEW.md`](01-PRODUCT-OVERVIEW.md) | 01 · 产品总览：Codem 是什么、能做什么、边界在哪 | 文档标题/描述 |
| [`docs/project-guide/02-CODE-MAP.md`](02-CODE-MAP.md) | 02 · 代码地图：目录、分层、core 子域 | 文档标题/描述 |
| [`docs/project-guide/03-RUNTIME-FLOWS.md`](03-RUNTIME-FLOWS.md) | 03 · 运行时与调用链路：一轮对话到底怎么跑 | 文档标题/描述 |
| [`docs/project-guide/04-FEATURE-MODULES.md`](04-FEATURE-MODULES.md) | 04 · 功能模块全清单（按域） | 文档标题/描述 |
| [`docs/project-guide/05-UI-UX.md`](05-UI-UX.md) | 05 · UI/UX：外壳、导航、对话区、设计系统 | 文档标题/描述 |
| [`docs/project-guide/06-DATA-STORAGE.md`](06-DATA-STORAGE.md) | 06 · 数据结构与存储 | 文档标题/描述 |
| [`docs/project-guide/07-BACKEND-IPC.md`](07-BACKEND-IPC.md) | 07 · Rust 后端与 IPC 命令面 | 文档标题/描述 |
| [`docs/project-guide/08-ENGINEERING-GATES.md`](08-ENGINEERING-GATES.md) | 08 · 工程质量、门禁、构建发布与改造配方 | 文档标题/描述 |
| [`docs/project-guide/09-CURRENT-STATE.md`](09-CURRENT-STATE.md) | 09 · 当前状态、验证与未验边界 | 文档标题/描述 |
| [`docs/project-guide/10-GAME-AND-PROTOTYPE.md`](10-GAME-AND-PROTOTYPE.md) | 10 · 内置大富翁与 Godot 重制实验 | 文档标题/描述 |
| [`docs/project-guide/11-HANDOFF-PROMPT.md`](11-HANDOFF-PROMPT.md) | 11 · Codem 交接提示词 | 文档标题/描述 |
| [`docs/project-guide/12-DOC-MAINTENANCE.md`](12-DOC-MAINTENANCE.md) | 12 · 文档维护与新鲜度检查 | 文档标题/描述 |
| [`docs/project-guide/13-UI-BENCHMARK-OMP.md`](13-UI-BENCHMARK-OMP.md) | 13 · UI/UX 对标：OMP Studio vs Codem（可验收优化方案） | 文档标题/描述 |
| [`docs/project-guide/14-P26-AND-DENSITY.md`](14-P26-AND-DENSITY.md) | 14 · P2-6 复用矩阵与全局 spacing 密度计划 | 文档标题/描述 |
| [`docs/project-guide/15-TODO-STATE.md`](15-TODO-STATE.md) | 15 视觉重做 · 持久 Todo | 文档标题/描述 |
| [`docs/project-guide/15-VISUAL-REBUILD-PLAN.md`](15-VISUAL-REBUILD-PLAN.md) | 15 · 视觉重做施工计划（HTML 下限 → OMP 细节） | 文档标题/描述 |
| [`docs/project-guide/16-MCODE-STACK-AUDIT.md`](16-MCODE-STACK-AUDIT.md) | 16 · MCode Stack 外部审计与借鉴（P0/P1/P2 一次落地） | 文档标题/描述 |
| [`docs/project-guide/16-SECOND-VISUAL-UPGRADE-PLAN.md`](16-SECOND-VISUAL-UPGRADE-PLAN.md) | 16 · 二次对标升级计划（OMP / HTML / Codem） | 文档标题/描述 |
| [`docs/project-guide/17-MULTI-AGENT-INVENTORY.md`](17-MULTI-AGENT-INVENTORY.md) | 17 · 多智能体机制盘点：5 套到底是什么、谁在用、要不要合并 | 文档标题/描述 |
| [`docs/project-guide/18-CONTEXT-CHECKPOINT-DESIGN.md`](18-CONTEXT-CHECKPOINT-DESIGN.md) | 18 · 上下文检查点与完整历史（设计稿） | 文档标题/描述 |
| [`docs/project-guide/19-CONTEXT-CHECKPOINT-CRITERIA.md`](19-CONTEXT-CHECKPOINT-CRITERIA.md) | 19 · 上下文检查点：判据与施工清单 | 文档标题/描述 |
| [`docs/project-guide/20-HEAVY-TASK-HANDOFF.md`](20-HEAVY-TASK-HANDOFF.md) | 20 · Codem 重型任务交接 | 文档标题/描述 |
| [`docs/project-guide/22-DOCUMENT-INDEX-HANDOFF.md`](22-DOCUMENT-INDEX-HANDOFF.md) | 22 · 项目级文档索引：重型任务移交方案 | 文档标题/描述 |
| [`docs/project-guide/24-MEMORY-BENCHMARK-AND-ROADMAP.md`](24-MEMORY-BENCHMARK-AND-ROADMAP.md) | 24 · 记忆系统深度对标与演进规划 | 文档标题/描述 |
| [`docs/project-guide/25-INFINITE-CONTEXT-AND-BOT-TEAM.md`](25-INFINITE-CONTEXT-AND-BOT-TEAM.md) | 25 · 无限上下文与 Bot 团队：DS-Bot ICM 源码对标 + Codem 演进计划 | 文档标题/描述 |
| [`docs/project-guide/26-IMPLEMENTATION-HANDOFF.md`](26-IMPLEMENTATION-HANDOFF.md) | 26 · Context OS 改进计划交接单（新会话专用） | 文档标题/描述 |
| [`docs/project-guide/BASELINE.json`](BASELINE.json) | 配置或数据字段：_note、version、updatedAt | 字段名 |
| [`docs/project-guide/CONFIG-AND-REACHABILITY-AUDIT.md`](CONFIG-AND-REACHABILITY-AUDIT.md) | 配置、可达性与重复实现审计 | 文档标题/描述 |
| [`docs/project-guide/README.md`](README.md) | Codem 项目文档集（2027-01-01 更新） | 文档标题/描述 |
| [`docs/project-guide/TECHNICAL-DEBT-AUDIT.md`](TECHNICAL-DEBT-AUDIT.md) | Codem 功能、文档与技术债审计 | 文档标题/描述 |

<a id="files-8"></a>

## example-config/ · 配置示例

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`example-config/auth.json`](../../example-config/auth.json) | 配置或数据字段：xiaomi、type、key | 字段名 |

<a id="files-9"></a>

## icos/ · 图标

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`icos/codem.ico`](../../icos/codem.ico) | 应用图标（ico） | 资源归类 |
| [`icos/codem1.ico`](../../icos/codem1.ico) | 应用图标（ico） | 资源归类 |
| [`icos/codem_icon_transparent.ico`](../../icos/codem_icon_transparent.ico) | 应用图标（ico） | 资源归类 |

<a id="files-10"></a>

## mobile/ · 移动端界面与判据

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`mobile/.gitignore`](../../mobile/.gitignore) | 指定 Git 忽略规则 | 资源归类 |
| [`mobile/.metadata`](../../mobile/.metadata) | This file tracks properties of this Flutter project. | 文件头 |
| [`mobile/LOCAL_HOST_CONTRACT.md`](../../mobile/LOCAL_HOST_CONTRACT.md) | Flutter 本机 Host 集成契约（v1） | 文档标题/描述 |
| [`mobile/README.md`](../../mobile/README.md) | Codem Mobile（Flutter 原生 Android 客户端） | 文档标题/描述 |
| [`mobile/analysis_options.yaml`](../../mobile/analysis_options.yaml) | This file configures the analyzer, which statically analyzes Dart code to | 文件头 |
| [`mobile/android/.gitignore`](../../mobile/android/.gitignore) | 指定 Git 忽略规则 | 资源归类 |
| [`mobile/android/LOCAL_HOST_CONTRACT_ADDENDUM.md`](../../mobile/android/LOCAL_HOST_CONTRACT_ADDENDUM.md) | 内置本机 Host —— Android 原生侧补充说明（v1 + 扩展） | 文档标题/描述 |
| [`mobile/android/app/build.gradle.kts`](../../mobile/android/app/build.gradle.kts) | 配置 Android 应用模块构建 | 入口：android { |
| [`mobile/android/app/src/debug/AndroidManifest.xml`](../../mobile/android/app/src/debug/AndroidManifest.xml) | 资源或布局定义：manifest | 根元素 |
| [`mobile/android/app/src/main/AndroidManifest.xml`](../../mobile/android/app/src/main/AndroidManifest.xml) | 资源或布局定义：manifest | 根元素 |
| [`mobile/android/app/src/main/java/com/codem/remote/HostSupervisor.java`](../../mobile/android/app/src/main/java/com/codem/remote/HostSupervisor.java) | 定义：HostSupervisor | 声明 |
| [`mobile/android/app/src/main/java/com/codem/remote/LlmConfig.java`](../../mobile/android/app/src/main/java/com/codem/remote/LlmConfig.java) | 定义：LlmConfig | 声明 |
| [`mobile/android/app/src/main/java/com/codem/remote/LlmSecretStore.java`](../../mobile/android/app/src/main/java/com/codem/remote/LlmSecretStore.java) | 定义：LlmSecretStore | 声明 |
| [`mobile/android/app/src/main/java/com/codem/remote/LocalHostRuntime.java`](../../mobile/android/app/src/main/java/com/codem/remote/LocalHostRuntime.java) | 定义：LocalHostRuntime | 声明 |
| [`mobile/android/app/src/main/java/com/codem/remote/WorkspacePaths.java`](../../mobile/android/app/src/main/java/com/codem/remote/WorkspacePaths.java) | 定义：WorkspacePaths | 声明 |
| [`mobile/android/app/src/main/kotlin/io/codem/codem_mobile/CodemForegroundService.kt`](../../mobile/android/app/src/main/kotlin/io/codem/codem_mobile/CodemForegroundService.kt) | 定义：CodemForegroundService | 声明 |
| [`mobile/android/app/src/main/kotlin/io/codem/codem_mobile/LocalHostKeepAliveService.kt`](../../mobile/android/app/src/main/kotlin/io/codem/codem_mobile/LocalHostKeepAliveService.kt) | 定义：LocalHostKeepAliveService | 声明 |
| [`mobile/android/app/src/main/kotlin/io/codem/codem_mobile/MainActivity.kt`](../../mobile/android/app/src/main/kotlin/io/codem/codem_mobile/MainActivity.kt) | 定义：MainActivity | 声明 |
| [`mobile/android/app/src/main/res/drawable-v21/launch_background.xml`](../../mobile/android/app/src/main/res/drawable-v21/launch_background.xml) | 资源或布局定义：layer-list | 根元素 |
| [`mobile/android/app/src/main/res/drawable/launch_background.xml`](../../mobile/android/app/src/main/res/drawable/launch_background.xml) | 资源或布局定义：layer-list | 根元素 |
| [`mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.png`](../../mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher.png`](../../mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png`](../../mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png`](../../mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png`](../../mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`mobile/android/app/src/main/res/values-night/styles.xml`](../../mobile/android/app/src/main/res/values-night/styles.xml) | 资源或布局定义：resources | 根元素 |
| [`mobile/android/app/src/main/res/values/styles.xml`](../../mobile/android/app/src/main/res/values/styles.xml) | 资源或布局定义：resources | 根元素 |
| [`mobile/android/app/src/main/res/xml/network_security_config.xml`](../../mobile/android/app/src/main/res/xml/network_security_config.xml) | 资源或布局定义：network-security-config | 根元素 |
| [`mobile/android/app/src/profile/AndroidManifest.xml`](../../mobile/android/app/src/profile/AndroidManifest.xml) | 资源或布局定义：manifest | 根元素 |
| [`mobile/android/build.gradle.kts`](../../mobile/android/build.gradle.kts) | 配置 Android 子项目依赖仓库与构建目录 | 入口：repositories |
| [`mobile/android/gradle.properties`](../../mobile/android/gradle.properties) | 配置项：org.gradle.jvmargs、android.useAndroidX、android.newDsl | 字段名 |
| [`mobile/android/gradle/wrapper/gradle-wrapper.properties`](../../mobile/android/gradle/wrapper/gradle-wrapper.properties) | 配置项：distributionBase、distributionPath、zipStoreBase | 字段名 |
| [`mobile/android/settings.gradle.kts`](../../mobile/android/settings.gradle.kts) | 配置移动端 Gradle 插件解析 | 入口：pluginManagement |
| [`mobile/android/tools/stage-local-host.mjs`](../../mobile/android/tools/stage-local-host.mjs) | 把 android-shell 已经构建好的「本机运行时」搬进 Flutter Android 工程。 | 文件头 |
| [`mobile/assets/fonts/AlimamaFangYuanTiVF.ttf`](../../mobile/assets/fonts/AlimamaFangYuanTiVF.ttf) | 字体（ttf） | 资源归类 |
| [`mobile/assets/fonts/JetBrainsMono-Regular.ttf`](../../mobile/assets/fonts/JetBrainsMono-Regular.ttf) | 字体（ttf） | 资源归类 |
| [`mobile/lib/app.dart`](../../mobile/lib/app.dart) | 定义：CodemApp、_CodemAppState | 声明 |
| [`mobile/lib/data/host_client.dart`](../../mobile/lib/data/host_client.dart) | 定义：HostRpcException、HelloInfo、HostClient | 声明 |
| [`mobile/lib/data/host_store.dart`](../../mobile/lib/data/host_store.dart) | 定义：HostStore | 声明 |
| [`mobile/lib/data/models.dart`](../../mobile/lib/data/models.dart) | 定义：HostKind、HostProfile、SessionSummary | 声明 |
| [`mobile/lib/design/components/approval_card.dart`](../../mobile/lib/design/components/approval_card.dart) | 定义：ApprovalCard、StatusLine | 声明 |
| [`mobile/lib/design/components/common.dart`](../../mobile/lib/design/components/common.dart) | 定义：CodemMark、MonoText、CodemTopBar | 声明 |
| [`mobile/lib/design/components/composer.dart`](../../mobile/lib/design/components/composer.dart) | 定义：Composer、_ComposerState、_AttachmentChip | 声明 |
| [`mobile/lib/design/components/message_view.dart`](../../mobile/lib/design/components/message_view.dart) | 定义：MessageView、_Reasoning、ToolCard | 声明 |
| [`mobile/lib/design/theme.dart`](../../mobile/lib/design/theme.dart) | 定义：CodemTheme | 声明 |
| [`mobile/lib/design/tokens.dart`](../../mobile/lib/design/tokens.dart) | 定义：CodemPalette、CodemSpace、CodemRadius | 声明 |
| [`mobile/lib/features/chat/chat_page.dart`](../../mobile/lib/features/chat/chat_page.dart) | 定义：ChatPage、_ChatPageState、_DetailsSheet | 声明 |
| [`mobile/lib/features/files/workspace_sheet.dart`](../../mobile/lib/features/files/workspace_sheet.dart) | 定义：_WorkspaceSheet、_WorkspaceSheetState | 声明 |
| [`mobile/lib/features/hosts/host_sheets.dart`](../../mobile/lib/features/hosts/host_sheets.dart) | 定义：_HostsSheet、_HostRow、_AddHostSheet | 声明 |
| [`mobile/lib/features/hosts/local_host_sheet.dart`](../../mobile/lib/features/hosts/local_host_sheet.dart) | 定义：_LocalHostSheet、_LocalHostSheetState、_FieldLabel | 声明 |
| [`mobile/lib/features/projects/projects_page.dart`](../../mobile/lib/features/projects/projects_page.dart) | 定义：ProjectsPage | 声明 |
| [`mobile/lib/features/sessions/sessions_page.dart`](../../mobile/lib/features/sessions/sessions_page.dart) | 定义：SessionsPage、_DemoBanner、_LocalHostBanner | 声明 |
| [`mobile/lib/features/settings/settings_page.dart`](../../mobile/lib/features/settings/settings_page.dart) | 定义：SettingsPage、_SectionTitle、_ThemeChoice | 声明 |
| [`mobile/lib/features/shell/root_shell.dart`](../../mobile/lib/features/shell/root_shell.dart) | 定义：RootShell、_RootShellState、CodemNavBar | 声明 |
| [`mobile/lib/main.dart`](../../mobile/lib/main.dart) | 定义：main | 声明 |
| [`mobile/lib/platform/local_host.dart`](../../mobile/lib/platform/local_host.dart) | 定义：LocalHostStatus、LocalHostModelConfig、LocalHostStorageAccess | 声明 |
| [`mobile/lib/platform/native_bridge.dart`](../../mobile/lib/platform/native_bridge.dart) | 定义：NativeBridge | 声明 |
| [`mobile/lib/state/app_state.dart`](../../mobile/lib/state/app_state.dart) | 定义：CodemAppState | 声明 |
| [`mobile/lib/utils/format.dart`](../../mobile/lib/utils/format.dart) | Dart 函数：relativeTime | 声明 |
| [`mobile/pubspec.lock`](../../mobile/pubspec.lock) | 锁定依赖解析版本 | 资源归类 |
| [`mobile/pubspec.yaml`](../../mobile/pubspec.yaml) | 配置项：name、description、publish_to | 字段名 |
| [`mobile/test/failures/sessions_dark_isolatedDiff.png`](../../mobile/test/failures/sessions_dark_isolatedDiff.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_dark_maskedDiff.png`](../../mobile/test/failures/sessions_dark_maskedDiff.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_dark_masterImage.png`](../../mobile/test/failures/sessions_dark_masterImage.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_dark_testImage.png`](../../mobile/test/failures/sessions_dark_testImage.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_light_isolatedDiff.png`](../../mobile/test/failures/sessions_light_isolatedDiff.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_light_maskedDiff.png`](../../mobile/test/failures/sessions_light_maskedDiff.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_light_masterImage.png`](../../mobile/test/failures/sessions_light_masterImage.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/failures/sessions_light_testImage.png`](../../mobile/test/failures/sessions_light_testImage.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/golden_test.dart`](../../mobile/test/golden_test.dart) | 验证：sessions screen (dark) | 用例 |
| [`mobile/test/goldens/chat_dark.png`](../../mobile/test/goldens/chat_dark.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/goldens/sessions_dark.png`](../../mobile/test/goldens/sessions_dark.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/goldens/sessions_light.png`](../../mobile/test/goldens/sessions_light.png) | 图像素材（png） | 资源归类 |
| [`mobile/test/host_client_test.dart`](../../mobile/test/host_client_test.dart) | 验证：handshake, list sessions, get session, send prompt | 用例 |
| [`mobile/test/host_input_test.dart`](../../mobile/test/host_input_test.dart) | 验证：parses pair link and extracts code | 用例 |
| [`mobile/test/local_host_test.dart`](../../mobile/test/local_host_test.dart) | 验证：LocalHostConfig | 测试组 |
| [`mobile/test/widget_test.dart`](../../mobile/test/widget_test.dart) | 验证：Codem dark theme exposes brand tokens | 用例 |

<a id="files-11"></a>

## packages/ · 共享包及本地 Host

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`packages/agent/src/turn-writer.ts`](../../packages/agent/src/turn-writer.ts) | TurnWriter —— 一个回合的"落库契约"（阶段 1 抽出）。 | 文件头 · createTurnWriter |
| [`packages/host/scripts/build-ui.mjs`](../../packages/host/scripts/build-ui.mjs) | 把 packages/ui 的浏览器入口打成 packages/host/web/ui.js （IIFE，全局 CodemUI ）， | 文件头 |
| [`packages/host/scripts/build.mjs`](../../packages/host/scripts/build.mjs) | 把 codem-host 打成 单文件 ESM （ packages/host/dist/host.mjs ）。 | 文件头 |
| [`packages/host/scripts/mock-provider.mjs`](../../packages/host/scripts/mock-provider.mjs) | 本地 确定性 假模型（OpenAI 兼容），给 Spike A / C 与 parity 判据用。 | 文件头 · startMockProvider |
| [`packages/host/scripts/parity-db.mjs`](../../packages/host/scripts/parity-db.mjs) | Spike B / 线协议 parity ：证明 codem-db serve （Host 走的路）与 | 文件头 |
| [`packages/host/scripts/spike-a.mjs`](../../packages/host/scripts/spike-a.mjs) | Spike A ： codem-host 读取一个 真实会话 （用户数据根的副本）并跑完一轮 Agent。 | 文件头 |
| [`packages/host/scripts/spike-android.mjs`](../../packages/host/scripts/spike-android.mjs) | Spike C'（真机形态） ：Android 模拟器（API 35 / x86_64）里用系统浏览器打开共享 UI 壳， | 文件头 |
| [`packages/host/scripts/spike-auth.mjs`](../../packages/host/scripts/spike-auth.mjs) | Host 鉴权判据（AUTH-1..9，D-7）： | 文件头 |
| [`packages/host/scripts/spike-c.mjs`](../../packages/host/scripts/spike-c.mjs) | Spike C ：移动视口（390×844，DPR 3）的 Chromium（WebView 同引擎） 加载共享 UI 壳， | 文件头 |
| [`packages/host/scripts/spike-diff.mjs`](../../packages/host/scripts/spike-diff.mjs) | 只读 diff 判据（DIFF-1..2）： | 文件头 |
| [`packages/host/scripts/spike-guidance.mjs`](../../packages/host/scripts/spike-guidance.mjs) | 运行中引导判据（STEER-1..3）： | 文件头 |
| [`packages/host/scripts/spike-lease.mjs`](../../packages/host/scripts/spike-lease.mjs) | 租约的 线上契约 判据（LSE-1..4，D-5）： | 文件头 |
| [`packages/host/scripts/spike-seq.mjs`](../../packages/host/scripts/spike-seq.mjs) | 事件序号的 持久性 判据（SEQ-1..4）：Host 的 seq 必须来自 session_events.seq ， | 文件头 |
| [`packages/host/scripts/spike-workspace-shared.mjs`](../../packages/host/scripts/spike-workspace-shared.mjs) | Phase 1 C「桌面 Host 共用当前工作区」端到端判据（WS-S1..S7）。 | 文件头 |
| [`packages/host/scripts/spike-workspace.mjs`](../../packages/host/scripts/spike-workspace.mjs) | 工作区只读接口判据（WS-1..4）： | 文件头 |
| [`packages/host/src/bash-run.ts`](../../packages/host/src/bash-run.ts) | Host 的命令执行器（G-7）—— 与模型/循环解耦 ，可单测。 | 文件头 · executeBash |
| [`packages/host/src/changes.ts`](../../packages/host/src/changes.ts) | session.changes / session.change.diff 的 业务实现 （与 HTTP 面解耦，可单测）。 | 文件头 · HOST_CHANGES_PAGE_MAX |
| [`packages/host/src/cli.ts`](../../packages/host/src/cli.ts) | codem-host 入口。 | 文件头 · parseArgs |
| [`packages/host/src/config.ts`](../../packages/host/src/config.ts) | Host 配置解析 —— 纯函数 + 显式环境 （不在模块加载时读 process.env ）。 | 文件头 · isLocalAuthToken |
| [`packages/host/src/cookie.ts`](../../packages/host/src/cookie.ts) | 设备凭据的 Cookie 编解码 —— 纯函数 ：无 I/O、无日志、不读 process.env 。 | 文件头 · DEVICE_COOKIE_PREFIX |
| [`packages/host/src/db/node-transport.ts`](../../packages/host/src/db/node-transport.ts) | StorageTransport 的 Node 实现 —— 让 渲染侧那整套存储层 （ rust-port.ts 3416 行、 | 文件头 · NodeTransport |
| [`packages/host/src/db/serve-client.ts`](../../packages/host/src/db/serve-client.ts) | codem-db serve 的客户端 —— 一行一条 JSON （NDJSON），单进程单连接。 | 文件头 · ServeClient |
| [`packages/host/src/errors.ts`](../../packages/host/src/errors.ts) | Host 侧的错误模型 —— 与协议里的 HostErrorKind 一一对应。 | 文件头 · HostError |
| [`packages/host/src/file-ops.ts`](../../packages/host/src/file-ops.ts) | Host 的文件读写与检索（G-7 剩余工具）。 | 文件头 · resolveWorkspacePath |
| [`packages/host/src/git-exec.ts`](../../packages/host/src/git-exec.ts) | Host 的 git 命令通道 （ CommandInvoker 的 Node 实现）。 | 文件头 · runProcess |
| [`packages/host/src/lease.ts`](../../packages/host/src/lease.ts) | 单写者租约（D-5）： 后到者接管 + 二次确认 。 | 文件头 · LeaseManager |
| [`packages/host/src/llm-config.ts`](../../packages/host/src/llm-config.ts) | 本机模型配置（LLM）—— 解析、传递与 从环境里清除 。 | 文件头 · LLM_ENV_KEYS |
| [`packages/host/src/pairing.ts`](../../packages/host/src/pairing.ts) | 一次性配对 + 设备令牌（D-7）—— 纯 Host 侧 ，不依赖 HTTP / React。 | 文件头 · PAIR_CODE_TTL_MS |
| [`packages/host/src/provider.ts`](../../packages/host/src/provider.ts) | OpenAI 兼容的流式 provider（Host 侧）—— 与渲染侧 src/core/llm/provider.ts 的 | 文件头 · createToolCallAccumulator |
| [`packages/host/src/runtime.ts`](../../packages/host/src/runtime.ts) | Host 运行时 —— 把「存储端口 + Agent 循环 + 会话/运行/审批/事件」装配起来。 | 文件头 · HostRuntime |
| [`packages/host/src/sensitive-access.ts`](../../packages/host/src/sensitive-access.ts) | 敏感读取的 两阶段审批 （RPC 侧）与一次性授权（grant）。 | 文件头 · workspaceRelativePath |
| [`packages/host/src/sensitive-approvals.ts`](../../packages/host/src/sensitive-approvals.ts) | 敏感读取审批的 纯状态 （没有 Node import，桌面渲染层也能引）。 | 文件头 · SENSITIVE_APPROVAL_TTL_MS |
| [`packages/host/src/sensitive-paths.ts`](../../packages/host/src/sensitive-paths.ts) | 敏感路径判定（ 唯一来源 ，纯函数）。 | 文件头 · SENSITIVE_RULES |
| [`packages/host/src/server.ts`](../../packages/host/src/server.ts) | Host 的 HTTP 面 —— 只绑 loopback ，两件事：JSON-RPC 与事件流（SSE）。 | 文件头 · startHostServer |
| [`packages/host/src/tauri-compat.ts`](../../packages/host/src/tauri-compat.ts) | Tauri IPC 兼容层（Node 侧） —— 让渲染侧那套 file-api.ts （21 个 tauriInvoke | 文件头 · createNodeFileInvoker |
| [`packages/host/src/tools.ts`](../../packages/host/src/tools.ts) | Host 侧工具集（Spike 范围： 只读两件 read / glob ）。 | 文件头 · resolveInsideRoot |
| [`packages/host/src/workspace-artifacts.ts`](../../packages/host/src/workspace-artifacts.ts) | Host 内部产物（ .codem-attachments / .codem-snapshots / …）与 用户 git 的隔离。 | 文件头 · WORKSPACE_ARTIFACT_EXCLUDE_PATTERNS |
| [`packages/host/src/workspace.ts`](../../packages/host/src/workspace.ts) | 工作区只读访问（ workspace.list / workspace.read ）。 | 文件头 · listWorkspaceDir |
| [`packages/host/tsconfig.json`](../../packages/host/tsconfig.json) | 配置或数据字段：extends、compilerOptions、types | 字段名 |
| [`packages/host/web/index.html`](../../packages/host/web/index.html) | Codem Remote | 页面标题 |
| [`packages/protocol/src/index.ts`](../../packages/protocol/src/index.ts) | @codem/protocol —— Host ⇄ 客户端（桌面 / 手机 WebView / PWA）的 唯一 线上契约。 | 文件头 · PROTOCOL_VERSION |
| [`packages/ui/src/approval-card.tsx`](../../packages/ui/src/approval-card.tsx) | 共享审批卡（第 3 步：桌面与手机共用 同一张 决策卡）。 | 文件头 · DEFAULT_DECISION_LABELS |
| [`packages/ui/src/browser.tsx`](../../packages/ui/src/browser.tsx) | 浏览器入口（阶段 2）：挂载共享 React 应用。 | 文件头 |
| [`packages/ui/src/changes-list.tsx`](../../packages/ui/src/changes-list.tsx) | 文件变更列表 —— 桌面与手机的唯一展示实现 （只读）。 | 文件头 · ChangesList |
| [`packages/ui/src/changes-model.ts`](../../packages/ui/src/changes-model.ts) | 文件变更列表的 纯展示模型 （无 React、无传输）。 | 文件头 · changesEmptyKind |
| [`packages/ui/src/changes-pane.tsx`](../../packages/ui/src/changes-pane.tsx) | 手机/远程的 只读变更列表 （ session.changes + session.change.diff ）。 | 文件头 · SessionChangesPane |
| [`packages/ui/src/chat-platform.tsx`](../../packages/ui/src/chat-platform.tsx) | 聊天平台适配层（第 2 步）。 | 文件头 · ChatPlatformProvider |
| [`packages/ui/src/components.tsx`](../../packages/ui/src/components.tsx) | 共享 UI 组件（阶段 2 第一版）。 | 文件头 · Header |
| [`packages/ui/src/create-session-sheet.tsx`](../../packages/ui/src/create-session-sheet.tsx) | 「新建会话」面板（B1）：选项目 / 建项目 / 建会话。 | 文件头 · CreateSessionSheet |
| [`packages/ui/src/css.d.ts`](../../packages/ui/src/css.d.ts) | 声明模块类型： .css | 类型声明 |
| [`packages/ui/src/detail-pane.tsx`](../../packages/ui/src/detail-pane.tsx) | 第三列（宽屏）的页签容器 WorkspaceDetail ：文件 / 差异 / 变更。 | 文件头 · WorkspaceDetail |
| [`packages/ui/src/diff-view.tsx`](../../packages/ui/src/diff-view.tsx) | 差异视图 DiffView —— 桌面 DiffViewer 与本包宿主的 唯一 实现。 | 文件头 · DiffView |
| [`packages/ui/src/file-browser.tsx`](../../packages/ui/src/file-browser.tsx) | 工作区文件浏览/只读预览（ADR-0003 矩阵：文件树 + 只读预览）。 | 文件头 · loadWorkspaceDiff |
| [`packages/ui/src/file-tree-view.tsx`](../../packages/ui/src/file-tree-view.tsx) | 文件树视图 FileTree —— 桌面侧边栏/面板侧栏与手机壳文件浏览共用的 唯一 实现。 | 文件头 · FileTree |
| [`packages/ui/src/file-tree.ts`](../../packages/ui/src/file-tree.ts) | 文件树的 纯数据层 ：图标映射、目录优先排序、搜索过滤、Git 状态徽章、尺寸文案。 | 文件头 · EXT_ICON_MAP |
| [`packages/ui/src/host-client.ts`](../../packages/ui/src/host-client.ts) | 共享 UI 的 传输客户端 （阶段 2 的第一块）。 | 文件头 · HostRpcError |
| [`packages/ui/src/info-panel.tsx`](../../packages/ui/src/info-panel.tsx) | 只读“连接信息”面板（Phase 3 的第一块：让手机能看到自己连的是哪台 Host、能做什么）。 | 文件头 · InfoPanel |
| [`packages/ui/src/lcs-diff.ts`](../../packages/ui/src/lcs-diff.ts) | 逐行 LCS diff（纯函数，无 React / 无宿主依赖）。 | 文件头 · DIFF_RENDER_ROW_CAP |
| [`packages/ui/src/markdown.tsx`](../../packages/ui/src/markdown.tsx) | 共享 Markdown 渲染（A 阶段 1：把桌面同款渲染能力引入 packages/ui ）。 | 文件头 · Markdown |
| [`packages/ui/src/mermaid-diagram.tsx`](../../packages/ui/src/mermaid-diagram.tsx) | 共享 Mermaid 图表渲染（从桌面 MessageBubble 抽出的纯展示组件）。 | 文件头 · MermaidDiagram |
| [`packages/ui/src/message-bubble.tsx`](../../packages/ui/src/message-bubble.tsx) | 共享消息气泡（第 2 步：桌面默认渲染路径已切换到本实现）。 | 文件头 · MessageBubble |
| [`packages/ui/src/message-markdown.tsx`](../../packages/ui/src/message-markdown.tsx) | 共享消息 Markdown 渲染（第 1 步：从桌面 MessageBubble 抽出纯展示层）。 | 文件头 · messageMarkdownUrlTransform |
| [`packages/ui/src/message-model.ts`](../../packages/ui/src/message-model.ts) | 共享消息模型（第 2 步：桌面默认路径切到共享 MessageBubble ）。 | 文件头 · Lang |
| [`packages/ui/src/mobile-app.tsx`](../../packages/ui/src/mobile-app.tsx) | 移动端应用（阶段 2）：外壳只负责"列表/标题/布局"，会话交互全部交给 useSessionChat 。 | 文件头 · MobileApp |
| [`packages/ui/src/mobile-patch-diff-strings.ts`](../../packages/ui/src/mobile-patch-diff-strings.ts) | 手机壳的 patch 视图文案（ 唯一一份 ）。 | 文件头 · MOBILE_PATCH_DIFF_STRINGS |
| [`packages/ui/src/native-bridge.ts`](../../packages/ui/src/native-bridge.ts) | 原生桥（ 只有 Android 外壳会注入 ）—— 让共享 UI 能打开"本机模型设置"。 | 文件头 · NATIVE_BRIDGE_NAME |
| [`packages/ui/src/pairing-gate.tsx`](../../packages/ui/src/pairing-gate.tsx) | 手机端配对门（D-7）—— hello 被 401 拒绝时显示。 | 文件头 · PairingGate |
| [`packages/ui/src/patch-diff-view.tsx`](../../packages/ui/src/patch-diff-view.tsx) | Patch 差异视图 —— 桌面工具卡 DiffBlockCard 与手机（文件预览 / 差异页签 / 变更浮层） | 文件头 · PatchDiffModeBar |
| [`packages/ui/src/patch-diff.ts`](../../packages/ui/src/patch-diff.ts) | Patch（unified diff 文本）→ 行模型的纯函数。桌面 DiffBlockCard 与手机 | 文件头 · parsePatchLines |
| [`packages/ui/src/session-view.ts`](../../packages/ui/src/session-view.ts) | 共享 UI 的 纯视图模型 （阶段 2）。 | 文件头 · roleLabel |
| [`packages/ui/src/shell.tsx`](../../packages/ui/src/shell.tsx) | 外壳布局骨架 SplitLayout ：会话列表 / 对话 / 第三列。 | 文件头 · SplitLayout |
| [`packages/ui/src/tool-card.tsx`](../../packages/ui/src/tool-card.tsx) | 共享工具卡（第 2 步：桌面与其它宿主共用 同一个 工具行）。 | 文件头 · classifyTool |
| [`packages/ui/src/transport.ts`](../../packages/ui/src/transport.ts) | 共享 UI 的 传输抽象 （阶段 2 的核心）。 | 文件头 · getClientId |
| [`packages/ui/src/ui.css`](../../packages/ui/src/ui.css) | 共享 UI 样式表 —— 桌面（ src/main.tsx import）与手机壳（ packages/host/web/ui.css ） 同一份 。 | 文件头 |
| [`packages/ui/src/use-session-chat.ts`](../../packages/ui/src/use-session-chat.ts) | 共享会话交互 hook （阶段 2）：把"一个会话的完整交互"做成一份，供任何外壳复用。 | 文件头 · useSessionChat |
| [`packages/ui/tsconfig.json`](../../packages/ui/tsconfig.json) | 配置或数据字段：extends、compilerOptions、noEmit | 字段名 |

<a id="files-12"></a>

## public/ · 静态资源及模型

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`public/fonts/AlimamaFangYuanTiVF-Thin.ttf`](../../public/fonts/AlimamaFangYuanTiVF-Thin.ttf) | 字体（ttf） | 资源归类 |
| [`public/library-ops/README.md`](../../public/library-ops/README.md) | 图书馆插件美术资源 | 文档标题/描述 |
| [`public/library-ops/claw-library/LICENSE-ASSETS.md`](../../public/library-ops/claw-library/LICENSE-ASSETS.md) | Asset License | 文档标题/描述 |
| [`public/library-ops/claw-library/LICENSE-CODE.txt`](../../public/library-ops/claw-library/LICENSE-CODE.txt) | 许可条款 | 资源归类 |
| [`public/library-ops/claw-library/SOURCE.md`](../../public/library-ops/claw-library/SOURCE.md) | 美术资源来源：ClawLibrary | 文档标题/描述 |
| [`public/library-ops/claw-library/actors/capy/coffee.webp`](../../public/library-ops/claw-library/actors/capy/coffee.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/error.webp`](../../public/library-ops/claw-library/actors/capy/error.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/idea.webp`](../../public/library-ops/claw-library/actors/capy/idea.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/lie_flat.webp`](../../public/library-ops/claw-library/actors/capy/lie_flat.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/manifest.json`](../../public/library-ops/claw-library/actors/capy/manifest.json) | 配置或数据字段：variant、label、frameCanvas | 字段名 |
| [`public/library-ops/claw-library/actors/capy/read.webp`](../../public/library-ops/claw-library/actors/capy/read.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/repair.webp`](../../public/library-ops/claw-library/actors/capy/repair.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/rest.webp`](../../public/library-ops/claw-library/actors/capy/rest.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/sleep.webp`](../../public/library-ops/claw-library/actors/capy/sleep.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/stand_back.webp`](../../public/library-ops/claw-library/actors/capy/stand_back.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/stand_front.webp`](../../public/library-ops/claw-library/actors/capy/stand_front.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/walk.webp`](../../public/library-ops/claw-library/actors/capy/walk.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/capy/work.webp`](../../public/library-ops/claw-library/actors/capy/work.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/coffee.webp`](../../public/library-ops/claw-library/actors/cat/coffee.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/error.webp`](../../public/library-ops/claw-library/actors/cat/error.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/front.webp`](../../public/library-ops/claw-library/actors/cat/front.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/game.webp`](../../public/library-ops/claw-library/actors/cat/game.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/idea.webp`](../../public/library-ops/claw-library/actors/cat/idea.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/lie_side.webp`](../../public/library-ops/claw-library/actors/cat/lie_side.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/manifest.json`](../../public/library-ops/claw-library/actors/cat/manifest.json) | 配置或数据字段：variant、label、frameCanvas | 字段名 |
| [`public/library-ops/claw-library/actors/cat/repair.webp`](../../public/library-ops/claw-library/actors/cat/repair.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/sleep.webp`](../../public/library-ops/claw-library/actors/cat/sleep.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/stand_back.webp`](../../public/library-ops/claw-library/actors/cat/stand_back.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/stand_front.webp`](../../public/library-ops/claw-library/actors/cat/stand_front.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/walk.webp`](../../public/library-ops/claw-library/actors/cat/walk.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/actors/cat/work.webp`](../../public/library-ops/claw-library/actors/cat/work.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/scene-floor.webp`](../../public/library-ops/claw-library/scene-floor.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/scene-objects.webp`](../../public/library-ops/claw-library/scene-objects.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/claw-library/walkable-mask.webp`](../../public/library-ops/claw-library/walkable-mask.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/lobster-pet/LICENSE.txt`](../../public/library-ops/lobster-pet/LICENSE.txt) | 许可条款 | 资源归类 |
| [`public/library-ops/lobster-pet/SOURCE.md`](../../public/library-ops/lobster-pet/SOURCE.md) | 设计参考来源：lobster-pet | 文档标题/描述 |
| [`public/library-ops/scenes/SOURCE.md`](../../public/library-ops/scenes/SOURCE.md) | scenes/ —— 本项目内置的场景图（自有素材） | 文档标题/描述 |
| [`public/library-ops/scenes/ai-library-01-thumb.webp`](../../public/library-ops/scenes/ai-library-01-thumb.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/scenes/ai-library-01.webp`](../../public/library-ops/scenes/ai-library-01.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/LICENSE.txt`](../../public/library-ops/star-office/LICENSE.txt) | 许可条款 | 资源归类 |
| [`public/library-ops/star-office/SOURCE.md`](../../public/library-ops/star-office/SOURCE.md) | 美术资源来源：Star-Office-UI | 文档标题/描述 |
| [`public/library-ops/star-office/cats.webp`](../../public/library-ops/star-office/cats.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/coffee-machine.webp`](../../public/library-ops/star-office/coffee-machine.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/desk.webp`](../../public/library-ops/star-office/desk.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/error-bug.webp`](../../public/library-ops/star-office/error-bug.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/flowers.webp`](../../public/library-ops/star-office/flowers.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/office-bg-hd.webp`](../../public/library-ops/star-office/office-bg-hd.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/office-bg.webp`](../../public/library-ops/star-office/office-bg.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/plants.webp`](../../public/library-ops/star-office/plants.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/posters.webp`](../../public/library-ops/star-office/posters.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/serverroom.webp`](../../public/library-ops/star-office/serverroom.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/sofa-idle.webp`](../../public/library-ops/star-office/sofa-idle.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/sofa-shadow.webp`](../../public/library-ops/star-office/sofa-shadow.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/star-idle.webp`](../../public/library-ops/star-office/star-idle.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/star-working.webp`](../../public/library-ops/star-office/star-working.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/library-ops/star-office/sync-animation.webp`](../../public/library-ops/star-office/sync-animation.webp) | 图书馆场景或角色贴图 | 资源归类 |
| [`public/models/Xenova/all-MiniLM-L6-v2/config.json`](../../public/models/Xenova/all-MiniLM-L6-v2/config.json) | 模型配套资源 | 资源归类 |
| [`public/models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx`](../../public/models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx) | 推理模型权重（onnx） | 资源归类 |
| [`public/models/Xenova/all-MiniLM-L6-v2/tokenizer.json`](../../public/models/Xenova/all-MiniLM-L6-v2/tokenizer.json) | 模型配套资源 | 资源归类 |
| [`public/models/Xenova/all-MiniLM-L6-v2/tokenizer_config.json`](../../public/models/Xenova/all-MiniLM-L6-v2/tokenizer_config.json) | 模型配套资源 | 资源归类 |
| [`public/wasm/ort-wasm-simd-threaded.asyncify.mjs`](../../public/wasm/ort-wasm-simd-threaded.asyncify.mjs) | WebAssembly 加载脚本 | 资源归类 |
| [`public/wasm/ort-wasm-simd-threaded.asyncify.wasm`](../../public/wasm/ort-wasm-simd-threaded.asyncify.wasm) | WebAssembly 运行模块（wasm） | 资源归类 |

<a id="files-13"></a>

## screenshots/ · 产品截图

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`screenshots/26720-1.png`](../../screenshots/26720-1.png) | 产品截图 | 资源归类 |
| [`screenshots/26720-2.png`](../../screenshots/26720-2.png) | 产品截图 | 资源归类 |
| [`screenshots/26720-3.png`](../../screenshots/26720-3.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-agents.png`](../../screenshots/readme-agents.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-capabilities.png`](../../screenshots/readme-capabilities.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-diff.png`](../../screenshots/readme-diff.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-pets.png`](../../screenshots/readme-pets.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-social.png`](../../screenshots/readme-social.png) | 产品截图 | 资源归类 |
| [`screenshots/readme-workbench.png`](../../screenshots/readme-workbench.png) | 产品截图 | 资源归类 |

<a id="files-14"></a>

## scripts/ · 运维与资源处理

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`scripts/audit-services.mjs`](../../scripts/audit-services.mjs) | 定义：scanProvider、scanDir、scanConsumption | 声明 |
| [`scripts/audit-slots.mjs`](../../scripts/audit-slots.mjs) | 定义：scanConsumeFile、scanConsumeDir、scanFile | 声明 |
| [`scripts/build-library-ops-scene-preset.mjs`](../../scripts/build-library-ops-scene-preset.mjs) | build-library-ops-scene-preset.mjs | 文件头 |
| [`scripts/build-library-ops-scene.mjs`](../../scripts/build-library-ops-scene.mjs) | 场景图接入脚本 —— 把绘图模型产出的图书馆场景图变成插件可直接使用的地板层 + 家具层 + 可行走掩码。 | 文件头 |
| [`scripts/build-library-ops-sprites.mjs`](../../scripts/build-library-ops-sprites.mjs) | 角色精灵表接入脚本 —— 把绘图模型产出的角色图变成插件可直接使用的精灵表。 | 文件头 |
| [`scripts/build-zvec-runtime.ps1`](../../scripts/build-zvec-runtime.ps1) | build-zvec-runtime.ps1 — 构建 zvec-grep 发布产物（单合并包：Node + 运行时 + 模型） | 文件头 |
| [`scripts/export-library-ops-layout-guide.mjs`](../../scripts/export-library-ops-layout-guide.mjs) | 导出「图书馆场景布局参考图」——给绘图大模型做 img2img / ControlNet 的底图。 | 文件头 |
| [`scripts/lib/library-ops-asset-utils.mjs`](../../scripts/lib/library-ops-asset-utils.mjs) | 美术资源接入工具 —— 纯函数集合（无 IO，可单测）。 | 文件头 · parseColor |
| [`scripts/sync-library-ops-assets.mjs`](../../scripts/sync-library-ops-assets.mjs) | 图书馆插件美术资源同步脚本（开发工具，产物已提交到仓库） | 文件头 |
| [`scripts/verify-package-invariants.ts`](../../scripts/verify-package-invariants.ts) | D5: Package Invariants Checker — 包不变量检查脚本 | 文件头 |

<a id="files-15"></a>

## src/ · 桌面应用、状态与样式

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src/App.tsx`](../../src/App.tsx) | 组装应用外壳，启动对话并消费流式事件 | 入口：function App |
| [`src/assets/codem-logo-36.png`](../../src/assets/codem-logo-36.png) | 应用界面图像 | 资源归类 |
| [`src/assets/codem-logo-54.png`](../../src/assets/codem-logo-54.png) | 应用界面图像 | 资源归类 |
| [`src/assets/codem-logo-srcset.ts`](../../src/assets/codem-logo-srcset.ts) | 状态栏 logo 的 srcset （ 自动生成 ，见 .preview-shot/_gen-logo-sizes-192.mjs ）。 | 文件头 · CODEM_LOGO_SRCSET |
| [`src/assets/codem-logo.png`](../../src/assets/codem-logo.png) | 应用界面图像 | 资源归类 |
| [`src/audit.rs`](../../src/audit.rs) | 空文件，无可执行定义 | 文件为空 |
| [`src/engine.rs`](../../src/engine.rs) | 空文件，无可执行定义 | 文件为空 |
| [`src/hooks/use-domain-ready.ts`](../../src/hooks/use-domain-ready.ts) | useDomainReady —— 「镜像就绪后把这些数据重读一次」（第 72 轮审计新增） | 文件头 · useDomainReady |
| [`src/hooks/useDismissableLayer.ts`](../../src/hooks/useDismissableLayer.ts) | useDismissableLayer —— 浮层关闭的唯一实现（第 173 轮 P2-6）。 | 文件头 · useDismissableLayer |
| [`src/hooks/useDraftPersistence.ts`](../../src/hooks/useDraftPersistence.ts) | useDraftPersistence — 草稿持久化 Hook | 文件头 · useDraftPersistence |
| [`src/hooks/useMemoryPendingCount.ts`](../../src/hooks/useMemoryPendingCount.ts) | useMemoryPendingCount —— 外壳层读「有几条自动记忆正等着批准」的 唯一 实现（S4 / O-45）。 | 文件头 · useMemoryPendingCount |
| [`src/hooks/usePaneResize.ts`](../../src/hooks/usePaneResize.ts) | usePaneResize — 面板拖拽调整 Hook | 文件头 · usePaneResize |
| [`src/hooks/usePanelDrag.ts`](../../src/hooks/usePanelDrag.ts) | usePanelDrag — 浮层面板「按住标题栏拖动」的公共实现（P2-11）。 | 文件头 · usePanelDrag |
| [`src/hooks/useReducedMotion.ts`](../../src/hooks/useReducedMotion.ts) | 「系统减少动效」偏好（第 40 波）。 | 文件头 · prefersReducedMotion |
| [`src/hooks/useRovingFocus.ts`](../../src/hooks/useRovingFocus.ts) | 通用 roving focus 钩子（DOM 接线部分；键位语义在 core/ui/roving-focus.ts ）。 | 文件头 · useRovingFocus |
| [`src/hooks/useScrollState.ts`](../../src/hooks/useScrollState.ts) | 提供接口：useScrollState、useUnreadMessagesTracker | 导出 |
| [`src/hooks/useSessionAutosave.ts`](../../src/hooks/useSessionAutosave.ts) | useSessionAutosave —— 消息自动保存（ 订阅驱动 ，第 6 轮从 App 的 effect 里搬出来）。 | 文件头 · useSessionAutosave |
| [`src/hooks/useSpeechRecognition.ts`](../../src/hooks/useSpeechRecognition.ts) | P3-26: useSpeechRecognition — Web Speech API STT hook | 文件头 · useSpeechRecognition |
| [`src/hooks/useSpeechSynthesis.ts`](../../src/hooks/useSpeechSynthesis.ts) | P3-26: useSpeechSynthesis — Web Speech API TTS hook | 文件头 · getVoiceSettings |
| [`src/hooks/useStickySectionHeader.ts`](../../src/hooks/useStickySectionHeader.ts) | 侧栏分组标题的「吸顶」判定（第 166 轮 P1-3）。 | 文件头 · useStickySectionHeader |
| [`src/hooks/useWindowState.ts`](../../src/hooks/useWindowState.ts) | useWindowState — 窗口位置/大小持久化（对标 dsh main-window-state） | 文件头 · useWindowState |
| [`src/lib/utils.ts`](../../src/lib/utils.ts) | 提供接口：cn | 导出 |
| [`src/main.tsx`](../../src/main.tsx) | 挂载 React 主窗口 | 入口：createRoot |
| [`src/pet-main.tsx`](../../src/pet-main.tsx) | 启动桌面宠物独立窗口 | 入口：PetWindowApp |
| [`src/store.ts`](../../src/store.ts) | 管理消息、工具卡和流式更新状态 | 入口：useAppStore |
| [`src/stubs/buffer-polyfill.ts`](../../src/stubs/buffer-polyfill.ts) | Browser polyfill for Node.js Buffer. | 文件头 · Buffer |
| [`src/stubs/node-crypto-stub.ts`](../../src/stubs/node-crypto-stub.ts) | Browser stub for Node.js crypto module | 文件头 · createHash |
| [`src/stubs/node-fs-stub.ts`](../../src/stubs/node-fs-stub.ts) | 浏览器侧的 node:fs 桩。 | 文件头 · existsSync |
| [`src/stubs/node-os-stub.ts`](../../src/stubs/node-os-stub.ts) | Browser stub for Node.js os module | 文件头 · homedir |
| [`src/stubs/node-path-stub.ts`](../../src/stubs/node-path-stub.ts) | Browser stub for Node.js path module | 文件头 · join |
| [`src/stubs/process-polyfill.ts`](../../src/stubs/process-polyfill.ts) | 浏览器环境的最小 process shim —— 必须在 main.tsx 第一个导入 。 | 文件头 |
| [`src/styles.css`](../../src/styles.css) | 定义全局界面令牌、主题和布局样式 | 入口：:root |
| [`src/styles/codem-ui.css`](../../src/styles/codem-ui.css) | codem-ui.css — Codem UI 样式系统 | 文件头 |
| [`src/styles/light-refresh.css`](../../src/styles/light-refresh.css) | 亮色 v5 · 墨白画廊（light-only） | 文件头 |
| [`src/styles/notebook-workspace.css`](../../src/styles/notebook-workspace.css) | NotebookWorkspace 三栏工作区样式 | 文件头 |
| [`src/styles/pet-window.css`](../../src/styles/pet-window.css) | pet-window.css — 宠物窗口专用最小样式。 | 文件头 |
| [`src/styles/skin-dream.css`](../../src/styles/skin-dream.css) | 浅色梦幻氛围感，支持背景图自适应主题色 | 文件头 |
| [`src/styles/skin-hub.css`](../../src/styles/skin-hub.css) | 基于 1.html 设计稿：深色科技感 Hub 界面，三栏布局 | 文件头 |
| [`src/styles/task-center.css`](../../src/styles/task-center.css) | task-center.css — 任务管理面板（SquadsTab / IssueDetailPanel / AutomationTab …）的样式。 | 文件头 |
| [`src/styles/unslop-v2.css`](../../src/styles/unslop-v2.css) | unslop v2 · 覆盖层 | 文件头 |
| [`src/types/mammoth.d.ts`](../../src/types/mammoth.d.ts) | 声明模块类型：mammoth/mammoth.browser.js | 类型声明 |
| [`src/utils/auto-link-paths.ts`](../../src/utils/auto-link-paths.ts) | Auto-link local file paths in plain text. | 文件头 · autoLinkFilePaths |
| [`src/utils/clipboard.ts`](../../src/utils/clipboard.ts) | 复制到剪贴板（ 唯一入口 ）。 | 文件头 · copyText |
| [`src/utils/deliverable-paths.ts`](../../src/utils/deliverable-paths.ts) | 交付物路径的共享口径（ present 工具与卡片去重共用）。 | 文件头 · fileBasename |
| [`src/utils/deliverables.ts`](../../src/utils/deliverables.ts) | 从工具调用元数据里还原本轮交付物。 | 文件头 · deliverablesFromToolCalls |
| [`src/utils/file-link.ts`](../../src/utils/file-link.ts) | 提供接口：setGlobalCwd、openFileLink、openFileDirectly | 导出 |
| [`src/utils/file-mentions.ts`](../../src/utils/file-mentions.ts) | File-mention resolver — 借鉴 DSH 的 MarkdownFileMentions 设计。 | 文件头 · createFileMentions |
| [`src/vite-env.d.ts`](../../src/vite-env.d.ts) | 声明模块类型： .yml?raw | 类型声明 |

<a id="files-16"></a>

## src-tauri/ · 原生宿主、数据库与打包资源

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src-tauri/Cargo.lock`](../../src-tauri/Cargo.lock) | 锁定依赖解析版本 | 资源归类 |
| [`src-tauri/Cargo.toml`](../../src-tauri/Cargo.toml) | 配置项：name、version、description | 字段名 |
| [`src-tauri/build.rs`](../../src-tauri/build.rs) | 定义：main | 声明 |
| [`src-tauri/capabilities/default.json`](../../src-tauri/capabilities/default.json) | 配置或数据字段：identifier、description、windows | 字段名 |
| [`src-tauri/chart.py`](../../src-tauri/chart.py) | - - coding: utf-8 - - | 文件头 |
| [`src-tauri/codem-db/Cargo.lock`](../../src-tauri/codem-db/Cargo.lock) | 锁定依赖解析版本 | 资源归类 |
| [`src-tauri/codem-db/Cargo.toml`](../../src-tauri/codem-db/Cargo.toml) | 配置项：name、version、edition | 字段名 |
| [`src-tauri/codem-db/sql/SOURCE.json`](../../src-tauri/codem-db/sql/SOURCE.json) | 配置或数据字段：source、checkedBy、note | 字段名 |
| [`src-tauri/codem-db/sql/content.sql`](../../src-tauri/codem-db/sql/content.sql) | 内容库（ &lt;dataRoot&gt;/content/index.db ）—— 会话正文 / 工具调用 / 附件 | 文件头 |
| [`src-tauri/codem-db/sql/documents.sql`](../../src-tauri/codem-db/sql/documents.sql) | 项目级文档索引库（独立 SQLite， 可重建 ） | 文件头 |
| [`src-tauri/codem-db/sql/fts.json`](../../src-tauri/codem-db/sql/fts.json) | 配置或数据字段：columns | 字段名 |
| [`src-tauri/codem-db/sql/migrations.json`](../../src-tauri/codem-db/sql/migrations.json) | 按顺序定义 SQLite 增量迁移语句 | 入口：ALTER TABLE |
| [`src-tauri/codem-db/sql/schema.sql`](../../src-tauri/codem-db/sql/schema.sql) | 定义 SQLite 表、列和约束 | 入口：CREATE TABLE |
| [`src-tauri/codem-db/sql/search.sql`](../../src-tauri/codem-db/sql/search.sql) | 会话全文检索侧车库（独立 SQLite， 可重建 ） | 文件头 |
| [`src-tauri/codem-db/sql/tables.json`](../../src-tauri/codem-db/sql/tables.json) | 配置或数据字段：tables、source | 字段名 |
| [`src-tauri/codem-db/src/audit.rs`](../../src-tauri/codem-db/src/audit.rs) | 删除审计（第 31 轮事故排查用， 长期保留 ） | 文件头 |
| [`src-tauri/codem-db/src/authorizer.rs`](../../src-tauri/codem-db/src/authorizer.rs) | 安全边界：authorizer 白/黑名单（第 92 波 P1） | 文件头 |
| [`src-tauri/codem-db/src/bin/codem-db-cli.rs`](../../src-tauri/codem-db/src/bin/codem-db-cli.rs) | codem-db-cli —— 存储引擎的命令行入口 | 文件头 |
| [`src-tauri/codem-db/src/config.rs`](../../src-tauri/codem-db/src/config.rs) | 配置面仓储命令（P3 第 3 段）： quick_phrases / mcp_servers / memory 。 | 文件头 |
| [`src-tauri/codem-db/src/content.rs`](../../src-tauri/codem-db/src/content.rs) | 会话 内容库 （独立 SQLite： &lt;dataRoot&gt;/content/index.db ）—— 正文物理拆分 | 文件头 |
| [`src-tauri/codem-db/src/crud.rs`](../../src-tauri/codem-db/src/crud.rs) | 通用仓储命令（P3 第 10 段）：用 表定义驱动 覆盖剩余域的表。 | 文件头 |
| [`src-tauri/codem-db/src/docs.rs`](../../src-tauri/codem-db/src/docs.rs) | 项目级文档索引库（独立 SQLite， 可重建 ）—— 见 docs/architecture/ADR-0008-PROJECT-DOCUMENT-INDEX.md | 文件头 |
| [`src-tauri/codem-db/src/engine.rs`](../../src-tauri/codem-db/src/engine.rs) | 存储引擎：单写者 + WAL 增量落盘（第 92 波 P1） | 文件头 |
| [`src-tauri/codem-db/src/error.rs`](../../src-tauri/codem-db/src/error.rs) | 结构化存储错误 —— 错误是值，不是进程中毒 。 | 文件头 |
| [`src-tauri/codem-db/src/fts.rs`](../../src-tauri/codem-db/src/fts.rs) | CJK 全文检索切分（第 92 波 P3 第 8 段） | 文件头 |
| [`src-tauri/codem-db/src/lib.rs`](../../src-tauri/codem-db/src/lib.rs) | codem-db —— Codem 存储引擎（Rust 原生 SQLite） | 文件头 |
| [`src-tauri/codem-db/src/memories.rs`](../../src-tauri/codem-db/src/memories.rs) | 记忆独立表 + FTS 镜像（24 §P2，P2-C 的最小可用子集）。 | 文件头 |
| [`src-tauri/codem-db/src/migrate.rs`](../../src-tauri/codem-db/src/migrate.rs) | 迁移原语（P4）： 批量导入 与 对账 。 | 文件头 |
| [`src-tauri/codem-db/src/repo.rs`](../../src-tauri/codem-db/src/repo.rs) | 仓储命令（P1 第一切片：配置面 + 只追加面 + 消息/会话核心） | 文件头 |
| [`src-tauri/codem-db/src/schema.rs`](../../src-tauri/codem-db/src/schema.rs) | schema 与迁移（真源仍是渲染侧 TS，这里由 tools/audit/gen-schema-sql.mjs 生成） | 文件头 |
| [`src-tauri/codem-db/src/search.rs`](../../src-tauri/codem-db/src/search.rs) | 会话全文检索 侧车库 （独立 SQLite， 可重建 ）+ FTS 路由目标 | 文件头 |
| [`src-tauri/codem-db/src/serve.rs`](../../src-tauri/codem-db/src/serve.rs) | codem-db serve —— 长驻 的 stdio 行协议（一条 JSON 一行，NDJSON）。 | 文件头 |
| [`src-tauri/codem-db/tests/content_migrate_progress.rs`](../../src-tauri/codem-db/tests/content_migrate_progress.rs) | 内容库迁移的可见进度 （ content.migrate_progress ，P0-2 · B2）。 | 文件头 |
| [`src-tauri/codem-db/tests/content_split.rs`](../../src-tauri/codem-db/tests/content_split.rs) | 内容面物理拆分 （messages / tool_calls / attachments → 独立内容库）判据。 | 文件头 |
| [`src-tauri/codem-db/tests/display_state.rs`](../../src-tauri/codem-db/tests/display_state.rs) | display_state. （会话级 DisplayView 事实）的契约测试。 | 文件头 |
| [`src-tauri/codem-db/tests/engine_tests.rs`](../../src-tauri/codem-db/tests/engine_tests.rs) | P1 验收测试（Rust 侧）：引擎行为、安全边界、错误映射、幂等 schema、WAL、分页。 | 文件头 |
| [`src-tauri/codem-db/tests/events_page.rs`](../../src-tauri/codem-db/tests/events_page.rs) | events.page （keyset 分页）与 events.latest （聚合）的验收测试。 | 文件头 |
| [`src-tauri/codem-db/tests/messages_durable.rs`](../../src-tauri/codem-db/tests/messages_durable.rs) | 索引裁剪的 耐久事实 契约（2026-12： messages.mark_log_durable + 候选/写入闸门）。 | 文件头 |
| [`src-tauri/codem-db/tests/messages_page.rs`](../../src-tauri/codem-db/tests/messages_page.rs) | messages.page （WS2 keyset 分页）的验收测试。 | 文件头 |
| [`src-tauri/codem-db/tests/messages_page_after.rs`](../../src-tauri/codem-db/tests/messages_page_after.rs) | messages.page_after 的验收测试 —— 「点导航轨道上的未加载 turn」时， | 文件头 |
| [`src-tauri/codem-db/tests/messages_trim.rs`](../../src-tauri/codem-db/tests/messages_trim.rs) | 索引裁剪的 引擎侧 契约（2026-12： messages.trim_candidates / messages.trim ）。 | 文件头 |
| [`src-tauri/codem-db/tests/messages_trim_session.rs`](../../src-tauri/codem-db/tests/messages_trim_session.rs) | 单会话批量裁剪 （ messages.trim_session ，500k soak 的 D2 后续）。 | 文件头 |
| [`src-tauri/codem-db/tests/schema_columns.rs`](../../src-tauri/codem-db/tests/schema_columns.rs) | 列级 schema 契约：建一个全新库，逐表逐列比对"引擎真源声明的列"。 | 文件头 |
| [`src-tauri/codem-db/tests/search_split.rs`](../../src-tauri/codem-db/tests/search_split.rs) | 会话 FTS 拆分（独立搜索库）判据。 | 文件头 |
| [`src-tauri/codem-db/tests/serve_contract.rs`](../../src-tauri/codem-db/tests/serve_contract.rs) | codem-db serve 的 契约测试 （SERVE- ）。 | 文件头 |
| [`src-tauri/codem-db/tests/turn_outline.rs`](../../src-tauri/codem-db/tests/turn_outline.rs) | messages.turn_outline 的验收测试 —— 完整会话的 导航轨道 数据源。 | 文件头 |
| [`src-tauri/codem-db/tests/wire-fixtures.json`](../../src-tauri/codem-db/tests/wire-fixtures.json) | 配置或数据字段：_comment、_generatedAtMs、_generatedBy | 字段名 |
| [`src-tauri/codem-db/tests/wire_contract.rs`](../../src-tauri/codem-db/tests/wire_contract.rs) | 渲染侧 ↔ Rust 的 线协议 契约测试（P3）。 | 文件头 |
| [`src-tauri/icons/128x128.png`](../../src-tauri/icons/128x128.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/128x128@2x.png`](../../src-tauri/icons/128x128%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/256x256.png`](../../src-tauri/icons/256x256.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/32x32.png`](../../src-tauri/icons/32x32.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/64x64.png`](../../src-tauri/icons/64x64.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square107x107Logo.png`](../../src-tauri/icons/Square107x107Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square142x142Logo.png`](../../src-tauri/icons/Square142x142Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square150x150Logo.png`](../../src-tauri/icons/Square150x150Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square284x284Logo.png`](../../src-tauri/icons/Square284x284Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square30x30Logo.png`](../../src-tauri/icons/Square30x30Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square310x310Logo.png`](../../src-tauri/icons/Square310x310Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square44x44Logo.png`](../../src-tauri/icons/Square44x44Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square71x71Logo.png`](../../src-tauri/icons/Square71x71Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/Square89x89Logo.png`](../../src-tauri/icons/Square89x89Logo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/StoreLogo.png`](../../src-tauri/icons/StoreLogo.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-anydpi-v26/ic_launcher.xml`](../../src-tauri/icons/android/mipmap-anydpi-v26/ic_launcher.xml) | 资源或布局定义：adaptive-icon | 根元素 |
| [`src-tauri/icons/android/mipmap-hdpi/ic_launcher.png`](../../src-tauri/icons/android/mipmap-hdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-hdpi/ic_launcher_foreground.png`](../../src-tauri/icons/android/mipmap-hdpi/ic_launcher_foreground.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-hdpi/ic_launcher_round.png`](../../src-tauri/icons/android/mipmap-hdpi/ic_launcher_round.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-mdpi/ic_launcher.png`](../../src-tauri/icons/android/mipmap-mdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-mdpi/ic_launcher_foreground.png`](../../src-tauri/icons/android/mipmap-mdpi/ic_launcher_foreground.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-mdpi/ic_launcher_round.png`](../../src-tauri/icons/android/mipmap-mdpi/ic_launcher_round.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xhdpi/ic_launcher.png`](../../src-tauri/icons/android/mipmap-xhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xhdpi/ic_launcher_foreground.png`](../../src-tauri/icons/android/mipmap-xhdpi/ic_launcher_foreground.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xhdpi/ic_launcher_round.png`](../../src-tauri/icons/android/mipmap-xhdpi/ic_launcher_round.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxhdpi/ic_launcher.png`](../../src-tauri/icons/android/mipmap-xxhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxhdpi/ic_launcher_foreground.png`](../../src-tauri/icons/android/mipmap-xxhdpi/ic_launcher_foreground.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxhdpi/ic_launcher_round.png`](../../src-tauri/icons/android/mipmap-xxhdpi/ic_launcher_round.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher.png`](../../src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_foreground.png`](../../src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_foreground.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_round.png`](../../src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_round.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/android/values/ic_launcher_background.xml`](../../src-tauri/icons/android/values/ic_launcher_background.xml) | 资源或布局定义：resources | 根元素 |
| [`src-tauri/icons/codem-logo.svg`](../../src-tauri/icons/codem-logo.svg) | 矢量图形（svg） | 资源归类 |
| [`src-tauri/icons/icon.icns`](../../src-tauri/icons/icon.icns) | 应用图标（icns） | 资源归类 |
| [`src-tauri/icons/icon.ico`](../../src-tauri/icons/icon.ico) | 应用图标（ico） | 资源归类 |
| [`src-tauri/icons/icon.png`](../../src-tauri/icons/icon.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-20x20@1x.png`](../../src-tauri/icons/ios/AppIcon-20x20%401x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-20x20@2x-1.png`](../../src-tauri/icons/ios/AppIcon-20x20%402x-1.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-20x20@2x.png`](../../src-tauri/icons/ios/AppIcon-20x20%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-20x20@3x.png`](../../src-tauri/icons/ios/AppIcon-20x20%403x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-29x29@1x.png`](../../src-tauri/icons/ios/AppIcon-29x29%401x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-29x29@2x-1.png`](../../src-tauri/icons/ios/AppIcon-29x29%402x-1.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-29x29@2x.png`](../../src-tauri/icons/ios/AppIcon-29x29%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-29x29@3x.png`](../../src-tauri/icons/ios/AppIcon-29x29%403x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-40x40@1x.png`](../../src-tauri/icons/ios/AppIcon-40x40%401x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-40x40@2x-1.png`](../../src-tauri/icons/ios/AppIcon-40x40%402x-1.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-40x40@2x.png`](../../src-tauri/icons/ios/AppIcon-40x40%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-40x40@3x.png`](../../src-tauri/icons/ios/AppIcon-40x40%403x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-512@2x.png`](../../src-tauri/icons/ios/AppIcon-512%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-60x60@2x.png`](../../src-tauri/icons/ios/AppIcon-60x60%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-60x60@3x.png`](../../src-tauri/icons/ios/AppIcon-60x60%403x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-76x76@1x.png`](../../src-tauri/icons/ios/AppIcon-76x76%401x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-76x76@2x.png`](../../src-tauri/icons/ios/AppIcon-76x76%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/icons/ios/AppIcon-83.5x83.5@2x.png`](../../src-tauri/icons/ios/AppIcon-83.5x83.5%402x.png) | 平台图标与界面图像 | 资源归类 |
| [`src-tauri/probe-src/argv_probe.rs`](../../src-tauri/probe-src/argv_probe.rs) | 判据专用探针（ 只在 cargo test --lib 里用 ，不参与应用发布路径）。 | 文件头 |
| [`src-tauri/resources/dsh-cua/NODE-LICENSE.txt`](../../src-tauri/resources/dsh-cua/NODE-LICENSE.txt) | 许可条款 | 资源归类 |
| [`src-tauri/resources/dsh-cua/VENDORED.md`](../../src-tauri/resources/dsh-cua/VENDORED.md) | Vendored DSH Computer Use (Next) | 文档标题/描述 |
| [`src-tauri/resources/dsh-cua/node.exe`](../../src-tauri/resources/dsh-cua/node.exe) | 随包可执行程序（exe） | 资源归类 |
| [`src-tauri/src/child_job.rs`](../../src-tauri/src/child_job.rs) | Windows Job Object ：让工具子进程 随应用一起死 （297 波遗留 ①）。 | 文件头 |
| [`src-tauri/src/crash_evidence.rs`](../../src-tauri/src/crash_evidence.rs) | 渲染进程崩溃取证 —— 「窗口还在，但白屏 / 显示『页面已崩溃』」（第 71 轮） | 文件头 |
| [`src-tauri/src/documents/chunk.rs`](../../src-tauri/src/documents/chunk.rs) | 分块流水线： 流式 写正文侧车 + 结构块 + 分块 + FTS。 | 文件头 |
| [`src-tauri/src/documents/extract.rs`](../../src-tauri/src/documents/extract.rs) | 文档文本提取（Rust 侧， 流式 ）。 | 文件头 |
| [`src-tauri/src/documents/mod.rs`](../../src-tauri/src/documents/mod.rs) | 项目级文档索引 —— 宿主侧引擎（ADR-0008）。 | 文件头 |
| [`src-tauri/src/documents/pdf.rs`](../../src-tauri/src/documents/pdf.rs) | PDF 提取（PDFium，动态加载）。 | 文件头 |
| [`src-tauri/src/http_stream.rs`](../../src-tauri/src/http_stream.rs) | http_stream.rs — 渲染层的流式 HTTP 代理（Tauri Channel） | 文件头 |
| [`src-tauri/src/ilink/login.rs`](../../src-tauri/src/ilink/login.rs) | ilink/login.rs — QR 扫码登录状态机（官方 8 态 + 配对码） | 文件头 |
| [`src-tauri/src/ilink/mod.rs`](../../src-tauri/src/ilink/mod.rs) | ilink/mod.rs — 微信 ClawBot（iLink 协议）传输层门面 | 文件头 |
| [`src-tauri/src/ilink/poll.rs`](../../src-tauri/src/ilink/poll.rs) | ilink/poll.rs — getupdates 长轮询循环 + 入站消息分发 | 文件头 |
| [`src-tauri/src/ilink/proto.rs`](../../src-tauri/src/ilink/proto.rs) | ilink/proto.rs — iLink 协议基础：serde 模型、请求头、HTTP 原语 | 文件头 |
| [`src-tauri/src/ilink/store.rs`](../../src-tauri/src/ilink/store.rs) | ilink/store.rs — 会话文件读写（token/游标/历史 token） | 文件头 |
| [`src-tauri/src/js_sandbox.rs`](../../src-tauri/src/js_sandbox.rs) | Rust 侧 JS 沙箱 ：不经 eval 、也不经 WebView 的 CSP，跑 run_code / workflow 的脚本。 | 文件头 |
| [`src-tauri/src/js_sandbox_session.rs`](../../src-tauri/src/js_sandbox_session.rs) | Rust 侧 JS 沙箱的"会话"形态 ：给动态插件用（第 104 波）。 | 文件头 |
| [`src-tauri/src/legacy_cleanup.rs`](../../src-tauri/src/legacy_cleanup.rs) | 清理已被移除的 Our Free Model（免费模型插件）留下的旧文件与进程。 | 文件头 |
| [`src-tauri/src/lib.rs`](../../src-tauri/src/lib.rs) | 启动原生应用并装配窗口、服务和 IPC 命令 | 入口：tauri |
| [`src-tauri/src/main.rs`](../../src-tauri/src/main.rs) | 进入 Rust 应用主流程 | 入口：codem_lib::run |
| [`src-tauri/src/phone/aa_account.rs`](../../src-tauri/src/phone/aa_account.rs) | phone/aa_account.rs — 账号登录 + 把本机注册成一台设备（阶段 N1–N3） | 文件头 |
| [`src-tauri/src/phone/aa_connector.rs`](../../src-tauri/src/phone/aa_connector.rs) | phone/aa_connector.rs — 按 Agents Anywhere 私有协议出站的 connector（阶段 R2） | 文件头 |
| [`src-tauri/src/phone/aa_live_test.rs`](../../src-tauri/src/phone/aa_live_test.rs) | phone/aa_live_test.rs — 用 我们真正的 Rust connector 打真服务端（阶段 R6） | 文件头 |
| [`src-tauri/src/phone/aa_mock_test.rs`](../../src-tauri/src/phone/aa_mock_test.rs) | phone/aa_mock_test.rs — 对着 按同一份 spec 写的 mock AA 服务端 跑通（阶段 R2 判据） | 文件头 |
| [`src-tauri/src/phone/aa_protocol.rs`](../../src-tauri/src/phone/aa_protocol.rs) | phone/aa_protocol.rs — Agents Anywhere 私有协议的 规格层 （阶段 R1） | 文件头 |
| [`src-tauri/src/phone/gateway/assets.rs`](../../src-tauri/src/phone/gateway/assets.rs) | phone/gateway/assets.rs — 共享 UI 的静态资源 | 文件头 |
| [`src-tauri/src/phone/gateway/bridge.rs`](../../src-tauri/src/phone/gateway/bridge.rs) | phone/gateway/bridge.rs — 网关 → 渲染层的一次往返 | 文件头 |
| [`src-tauri/src/phone/gateway/events.rs`](../../src-tauri/src/phone/gateway/events.rs) | phone/gateway/events.rs — 网关事件枢纽 + /events SSE 事件流 | 文件头 |
| [`src-tauri/src/phone/gateway/mod.rs`](../../src-tauri/src/phone/gateway/mod.rs) | phone/gateway/mod.rs — PC 桌面远程网关（loopback；M3 事件 + 审批 + 只读文件面 + 变更记录） | 文件头 |
| [`src-tauri/src/phone/gateway/pairing.rs`](../../src-tauri/src/phone/gateway/pairing.rs) | phone/gateway/pairing.rs — 桌面网关的 6 位一次性配对 + 设备 cookie | 文件头 |
| [`src-tauri/src/phone/gateway/workspace.rs`](../../src-tauri/src/phone/gateway/workspace.rs) | phone/gateway/workspace.rs — 桌面远程网关的只读工作区命令 | 文件头 |
| [`src-tauri/src/phone/gateway_client.rs`](../../src-tauri/src/phone/gateway_client.rs) | phone/gateway_client.rs — 多设备同步的 客户端出站 通道（25 号文 P2） | 文件头 |
| [`src-tauri/src/phone/guard.rs`](../../src-tauri/src/phone/guard.rs) | phone/guard.rs — 回环 bridge 的准入判定 | 文件头 |
| [`src-tauri/src/phone/http.rs`](../../src-tauri/src/phone/http.rs) | phone/http.rs — 极简 HTTP/1.1 解析与响应（tokio 手写，零新依赖） | 文件头 |
| [`src-tauri/src/phone/mod.rs`](../../src-tauri/src/phone/mod.rs) | phone/mod.rs — 桌面引擎桥（AA 用）+ AA connector 命令 | 文件头 |
| [`src-tauri/src/runtime_log.rs`](../../src-tauri/src/runtime_log.rs) | Runtime log file — 对标 dsh-desktop log-files.ts LogFileSink。 | 文件头 |
| [`src-tauri/src/secret.rs`](../../src-tauri/src/secret.rs) | 凭据封存（第 62 轮；方案见 docs/CREDENTIALS-PLAN.md 阶段 1）。 | 文件头 |
| [`src-tauri/src/secret_env.rs`](../../src-tauri/src/secret_env.rs) | 子进程环境变量剥离（Part C）。 | 文件头 |
| [`src-tauri/src/storage.rs`](../../src-tauri/src/storage.rs) | 存储引擎的 Tauri 命令层（第 92 波 P3 前置） | 文件头 |
| [`src-tauri/tauri.conf.json`](../../src-tauri/tauri.conf.json) | 配置桌面应用、打包与更新 | 入口：bundle |

<a id="files-17"></a>

## src/components/ · 桌面组件

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src/components/AaRemoteSection.tsx`](../../src/components/AaRemoteSection.tsx) | 「手机远程」—— Agents Anywhere 登录入口（阶段 N1–N3）。 | 文件头 · AaRemoteSection |
| [`src/components/AgentDetail.tsx`](../../src/components/AgentDetail.tsx) | 界面模块导出：AgentDetail | 导出 |
| [`src/components/AgentManager.tsx`](../../src/components/AgentManager.tsx) | 界面模块导出：AgentManager | 导出 |
| [`src/components/AgentPanel.tsx`](../../src/components/AgentPanel.tsx) | 界面模块导出：AgentPanel | 导出 |
| [`src/components/AgentTeamsPanel.tsx`](../../src/components/AgentTeamsPanel.tsx) | AgentTeamsPanel — 团队活动面板（B3，对标 EAC agent-teams 活动面板/团队卡） | 文件头 · AgentTeamsPanel |
| [`src/components/AppErrorBoundary.tsx`](../../src/components/AppErrorBoundary.tsx) | AppErrorBoundary — 顶层渲染崩溃恢复边界。 | 文件头 · RENDERER_CRASH_KEY |
| [`src/components/AppMenuBar.tsx`](../../src/components/AppMenuBar.tsx) | AppMenuBar —— 应用级菜单栏（第 41 波）。 | 文件头 · AppMenuBar |
| [`src/components/AudioPlayer.tsx`](../../src/components/AudioPlayer.tsx) | AudioPlayer — 音频文件播放器 | 文件头 · AudioPlayer |
| [`src/components/BootSplash.tsx`](../../src/components/BootSplash.tsx) | BootSplash — 启动加载屏 | 文件头 · BootSplash |
| [`src/components/BootstrapWizard.tsx`](../../src/components/BootstrapWizard.tsx) | 界面模块导出：BootstrapWizard | 导出 |
| [`src/components/ChatPanel.tsx`](../../src/components/ChatPanel.tsx) | 编排对话区消息、分段与滚动 | 入口：MessageBubble |
| [`src/components/CicdPanel.tsx`](../../src/components/CicdPanel.tsx) | P3-29: CI/CD Management Panel | 文件头 · CicdPanel |
| [`src/components/ClarificationForm.tsx`](../../src/components/ClarificationForm.tsx) | ClarificationForm — AI 反问表单（第 3 步：只剩数据映射 + 文案） | 文件头 · ClarificationForm |
| [`src/components/CloseConfirmDialog.tsx`](../../src/components/CloseConfirmDialog.tsx) | 界面模块导出：CloseConfirmDialog | 导出 |
| [`src/components/ComposerBadges.tsx`](../../src/components/ComposerBadges.tsx) | ComposerBadges — 编辑窗引用标识芯片行 | 文件头 · ComposerBadges |
| [`src/components/ComputerUseSettings.tsx`](../../src/components/ComputerUseSettings.tsx) | ComputerUseSettings — 电脑操作设置卡（对标 EAC computer-user 设置） | 文件头 · ComputerUseSettings |
| [`src/components/ConfigEditor.tsx`](../../src/components/ConfigEditor.tsx) | 界面模块导出：resolveActiveLevel、levelIdentity、ConfigEditor | 导出 |
| [`src/components/ConfirmDialog.tsx`](../../src/components/ConfirmDialog.tsx) | 界面模块导出：ConfirmDialog | 导出 |
| [`src/components/ContextBadgeList.tsx`](../../src/components/ContextBadgeList.tsx) | ContextBadgeList — 上下文徽章 | 文件头 · ContextBadgeList |
| [`src/components/ContextMonitor.tsx`](../../src/components/ContextMonitor.tsx) | 界面模块导出：manualCompact、ContextMonitor | 导出 |
| [`src/components/ContinueBar.tsx`](../../src/components/ContinueBar.tsx) | 桌面端「继续」条（与共享 UI 的 ContinueBar 同形）。 | 文件头 · ContinueBar |
| [`src/components/ConversationOverview.tsx`](../../src/components/ConversationOverview.tsx) | ConversationOverview — 对话概览组件 | 文件头 · ConversationOverview |
| [`src/components/ConversationRoot.tsx`](../../src/components/ConversationRoot.tsx) | ConversationRoot — 会话区域根组件 | 文件头 · ConversationRoot |
| [`src/components/CorrectionModeToggle.tsx`](../../src/components/CorrectionModeToggle.tsx) | CorrectionModeToggle — 事实核查模式开关 | 文件头 · CorrectionModeToggle |
| [`src/components/CorrectionModelConfig.tsx`](../../src/components/CorrectionModelConfig.tsx) | CorrectionModelConfig — 纠偏模型配置面板（真实生效，非占位） | 文件头 · CorrectionModelConfig |
| [`src/components/CorrectionResultPanel.tsx`](../../src/components/CorrectionResultPanel.tsx) | CorrectionResultPanel — 事实核查结果对比面板 | 文件头 · CorrectionResultPanel |
| [`src/components/DecisionTray.tsx`](../../src/components/DecisionTray.tsx) | DecisionTray — 桌面前台审批托盘（第 3 步：只剩外壳与接线） | 文件头 · DecisionTray |
| [`src/components/DeliverableFiles.tsx`](../../src/components/DeliverableFiles.tsx) | DeliverableFiles — app.deliverable-files slot 的兼容出口 | 文件头 · DeliverableFiles |
| [`src/components/DeviceSyncSettings.tsx`](../../src/components/DeviceSyncSettings.tsx) | 设置 →「设备同步」（25 号文 P2 · 多设备 Host 同步）。 | 文件头 · DeviceSyncSettings |
| [`src/components/DiffBlockCard.tsx`](../../src/components/DiffBlockCard.tsx) | Diff 卡片（桌面适配器）—— 展示层只有一份，在 packages/ui/src/patch-diff-view.tsx 。 | 文件头 · DiffBlockCard |
| [`src/components/DiffViewer.tsx`](../../src/components/DiffViewer.tsx) | 桌面差异视图 —— 平台适配器 。 | 文件头 · DESKTOP_DIFF_STRINGS |
| [`src/components/DocxViewer.tsx`](../../src/components/DocxViewer.tsx) | DocxViewer — Word .docx 文件渲染与查看器 | 文件头 · DocxViewer |
| [`src/components/Drawer.tsx`](../../src/components/Drawer.tsx) | Drawer — 侧边抽屉组件 | 文件头 · Drawer |
| [`src/components/DreamLayout.tsx`](../../src/components/DreamLayout.tsx) | 梦幻皮肤布局 | 文件头 · DreamLayout |
| [`src/components/EdgeFade.tsx`](../../src/components/EdgeFade.tsx) | 滚动边缘渐隐的 React 接线（几何计算在 core/ui/edge-fade.ts ，判据在那里）。 | 文件头 · useEdgeFade |
| [`src/components/ErrorCard.tsx`](../../src/components/ErrorCard.tsx) | ErrorCard — 错误消息卡片 | 文件头 · ErrorCard |
| [`src/components/ExcelViewer.tsx`](../../src/components/ExcelViewer.tsx) | ExcelViewer — Excel 文件查看器 | 文件头 · ExcelViewer |
| [`src/components/FeedbackButtons.tsx`](../../src/components/FeedbackButtons.tsx) | 界面模块导出：FeedbackButtons | 导出 |
| [`src/components/FileChangesList.tsx`](../../src/components/FileChangesList.tsx) | FileChangesList（桌面适配器）—— 展示层是共享的 packages/ui/src/changes-list.tsx 。 | 文件头 · FileChangesList |
| [`src/components/FileEditor.tsx`](../../src/components/FileEditor.tsx) | FileEditor — 文件预览编辑器 | 文件头 · FileEditor |
| [`src/components/FileExplorer.tsx`](../../src/components/FileExplorer.tsx) | 文件树（桌面侧边栏 / 面板侧栏 / 插件槽）—— 平台适配器 。 | 文件头 · DESKTOP_FILE_TREE_STRINGS |
| [`src/components/FileLinkContextMenu.tsx`](../../src/components/FileLinkContextMenu.tsx) | FileLinkContextMenu — 自定义右键菜单，用于文件路径链接。 | 文件头 · FileLinkContextMenu |
| [`src/components/FileUpload.tsx`](../../src/components/FileUpload.tsx) | 界面模块导出：FileUpload | 导出 |
| [`src/components/FlashcardViewer.tsx`](../../src/components/FlashcardViewer.tsx) | FlashcardViewer — 闪卡学习与复习组件 | 文件头 · FlashcardViewer |
| [`src/components/FullHistoryPanel.tsx`](../../src/components/FullHistoryPanel.tsx) | 完整历史面板（检查点模式的第一步 UI）。 | 文件头 · FullHistoryPanel |
| [`src/components/GenerateModeSelector.tsx`](../../src/components/GenerateModeSelector.tsx) | GenerateModeSelector — 生成模式选择器（文本/图像/视频） | 文件头 · GenerateModeSelector |
| [`src/components/GitBranchSelector.tsx`](../../src/components/GitBranchSelector.tsx) | GitBranchSelector — Git 分支选择器 | 文件头 · GitBranchSelector |
| [`src/components/GitEnvSettings.tsx`](../../src/components/GitEnvSettings.tsx) | 界面模块导出：GitConfigSection、EnvironmentConfigSection | 导出 |
| [`src/components/GitHubCloneDialog.tsx`](../../src/components/GitHubCloneDialog.tsx) | GitHub Clone Dialog | 文件头 · GitHubCloneDialog |
| [`src/components/GitInfoPanel.tsx`](../../src/components/GitInfoPanel.tsx) | Git Info Panel — Environment monitoring | 文件头 · GitInfoPanel |
| [`src/components/GoalBar.tsx`](../../src/components/GoalBar.tsx) | GoalBar — 目标指示条 | 文件头 · GoalBar |
| [`src/components/GoalBarConnected.tsx`](../../src/components/GoalBarConnected.tsx) | GoalBarConnected — 把「目标」数据接到 GoalBar 上（第 5 轮修的 真缺陷 ）。 | 文件头 · readGoalSnapshot |
| [`src/components/GoalModeBar.tsx`](../../src/components/GoalModeBar.tsx) | 长程目标模式状态条 + 计划/证据/决策面板（桌面）。 | 文件头 · GoalModeBar |
| [`src/components/HeartbeatMonitor.tsx`](../../src/components/HeartbeatMonitor.tsx) | 界面模块导出：HeartbeatMonitor | 导出 |
| [`src/components/HubLayout.tsx`](../../src/components/HubLayout.tsx) | Hub 皮肤布局 | 文件头 · HubLayout |
| [`src/components/ImageGallery.tsx`](../../src/components/ImageGallery.tsx) | ImageGallery — 图片预览画廊 | 文件头 · ImageGallery |
| [`src/components/InlineDiffReview.tsx`](../../src/components/InlineDiffReview.tsx) | InlineDiffReview — 内嵌式文件变更审批面板 | 文件头 · InlineDiffReview |
| [`src/components/InlineMessageEdit.tsx`](../../src/components/InlineMessageEdit.tsx) | 界面模块导出：InlineMessageEdit | 导出 |
| [`src/components/InputArea.tsx`](../../src/components/InputArea.tsx) | 处理消息输入、附件和发送控制 | 入口：InputArea |
| [`src/components/InteractiveFormDialog.tsx`](../../src/components/InteractiveFormDialog.tsx) | InteractiveFormDialog — D3: 交互式表单对话框。 | 文件头 · InteractiveFormDialog |
| [`src/components/JobsBadge.tsx`](../../src/components/JobsBadge.tsx) | JobsBadge — 会话头部后台任务列表 | 文件头 · JobsBadge |
| [`src/components/JobsPanel.tsx`](../../src/components/JobsPanel.tsx) | JobsPanel —— 底部「任务」页签的 宿主兜底面板 （ app.jobs 槽位没有贡献者时渲染它）。 | 文件头 · JobsPanel |
| [`src/components/KnowledgeGraphView.tsx`](../../src/components/KnowledgeGraphView.tsx) | KnowledgeGraphView — 知识图谱可视化组件 (React Flow 版本) | 文件头 · KnowledgeGraphView |
| [`src/components/LayeredSettingsPanel.tsx`](../../src/components/LayeredSettingsPanel.tsx) | 界面模块导出：LayeredSettingsPanel | 导出 |
| [`src/components/McpManager.tsx`](../../src/components/McpManager.tsx) | 界面模块导出：McpManager | 导出 |
| [`src/components/McpMarketplace.tsx`](../../src/components/McpMarketplace.tsx) | 界面模块导出：McpMarketplace | 导出 |
| [`src/components/MemoryCheckupView.tsx`](../../src/components/MemoryCheckupView.tsx) | 「记忆体检」视图（设置 → 记忆体检）。 | 文件头 · MemoryCheckupView |
| [`src/components/MemoryManager.tsx`](../../src/components/MemoryManager.tsx) | 界面模块导出：MemoryManager | 导出 |
| [`src/components/MentionAutocomplete.tsx`](../../src/components/MentionAutocomplete.tsx) | MentionAutocomplete — @ 提及自动补全 | 文件头 · MentionAutocomplete |
| [`src/components/MentionMenuPortal.tsx`](../../src/components/MentionMenuPortal.tsx) | MentionMenuPortal — @ 提及候选的 Portal 宿主（第 232 波）。 | 文件头 · MentionMenuPortal |
| [`src/components/MessageActions.tsx`](../../src/components/MessageActions.tsx) | MessageActions — 消息操作栏 | 文件头 · MessageActions |
| [`src/components/MessageBubble.tsx`](../../src/components/MessageBubble.tsx) | 适配桌面消息气泡渲染 | 入口：MessageBubble |
| [`src/components/ModelProfilePanel.tsx`](../../src/components/ModelProfilePanel.tsx) | 界面模块导出：buildAvailableProviders、ModelProfilePanel | 导出 |
| [`src/components/ModelSelector.tsx`](../../src/components/ModelSelector.tsx) | ModelSelector — Composer 内嵌的模型选择下拉 | 文件头 · ModelSelector |
| [`src/components/MultimodalPanel.tsx`](../../src/components/MultimodalPanel.tsx) | F4: 多模态设置面板 | 文件头 · MultimodalPanel |
| [`src/components/NbChatPanel.tsx`](../../src/components/NbChatPanel.tsx) | NbChatPanel — 笔记本专用精简对话面板 | 文件头 · NbChatPanel |
| [`src/components/NeedsYouPanel.tsx`](../../src/components/NeedsYouPanel.tsx) | NeedsYouPanel — Precise question dialog for Agent→Human | 文件头 · NeedsYouPanel |
| [`src/components/NewChatPage.tsx`](../../src/components/NewChatPage.tsx) | NewChatPage — 新对话空状态引导页 | 文件头 · NewChatPage |
| [`src/components/NoteEditor.tsx`](../../src/components/NoteEditor.tsx) | NoteEditor — Markdown 笔记编辑器（实时预览 + WikiLinks + 反向链接） | 文件头 · NoteEditor |
| [`src/components/NotebookManager.tsx`](../../src/components/NotebookManager.tsx) | 笔记本管理组件 | 文件头 · NotebookManager |
| [`src/components/NotebookWorkspace.tsx`](../../src/components/NotebookWorkspace.tsx) | NotebookWorkspace — 笔记本三栏持久工作区 | 文件头 · NotebookWorkspace |
| [`src/components/OllamaSettingsPanel.tsx`](../../src/components/OllamaSettingsPanel.tsx) | P3-31: Ollama Settings Panel | 文件头 · OllamaSettingsPanel |
| [`src/components/OnboardingTour.tsx`](../../src/components/OnboardingTour.tsx) | OnboardingTour — 新手引导（driver.js 风格） | 文件头 · OnboardingTour |
| [`src/components/OverflowText.tsx`](../../src/components/OverflowText.tsx) | OverflowText —— 只在真的被截断时 才挂 title 的长文本（第 171 轮 P2-5）。 | 文件头 · OverflowText |
| [`src/components/PanelSidebar.tsx`](../../src/components/PanelSidebar.tsx) | 界面模块导出：PanelSidebar | 导出 |
| [`src/components/PdfViewer.tsx`](../../src/components/PdfViewer.tsx) | PdfViewer — PDF 原文渲染与批注查看器 | 文件头 · PdfViewer |
| [`src/components/PerformanceDashboard.tsx`](../../src/components/PerformanceDashboard.tsx) | P3-30: Performance Dashboard — 基于 Telemetry 的实时监控 UI | 文件头 · PerformanceDashboard |
| [`src/components/PermissionDialog.tsx`](../../src/components/PermissionDialog.tsx) | PermissionDialog — 桌面权限确认弹窗（第 3 步：只剩外壳 + 桌面口径的风险判定） | 文件头 · getToolDescription |
| [`src/components/PermissionPresetSelector.tsx`](../../src/components/PermissionPresetSelector.tsx) | PermissionPresetSelector — 权限预设快速选择器 | 文件头 · PermissionPresetSelector |
| [`src/components/PersistFailureBanner.tsx`](../../src/components/PersistFailureBanner.tsx) | 写盘/操作失败的 常驻提示条 （第 47 轮补，UI/UX 审计 P1） | 文件头 · PersistFailureBanner |
| [`src/components/PersonaManager.tsx`](../../src/components/PersonaManager.tsx) | PersonaManager — 人设卡管理（B2，对标 EAC dsh-soul-md 人设卡） | 文件头 · PersonaManager |
| [`src/components/PetErrorBoundary.tsx`](../../src/components/PetErrorBoundary.tsx) | PetErrorBoundary — 宠物窗口的渲染错误兜底（P2-14）。 | 文件头 · PetErrorBoundary |
| [`src/components/PetMarketDialog.tsx`](../../src/components/PetMarketDialog.tsx) | PetMarketDialog — 宠物市场浏览对话框。 | 文件头 · PetMarketDialog |
| [`src/components/PetSprite.tsx`](../../src/components/PetSprite.tsx) | PetSprite — 宠物精灵图渲染组件。 | 文件头 · PetSprite |
| [`src/components/PetWindowApp.tsx`](../../src/components/PetWindowApp.tsx) | PetWindowApp — 独立宠物窗口的根组件。 | 文件头 · sanitizePetStatePayload |
| [`src/components/PipelineNextStepDialog.tsx`](../../src/components/PipelineNextStepDialog.tsx) | PipelineNextStepDialog — Pipeline 下一步对话框 | 文件头 · PipelineNextStepDialog |
| [`src/components/PlanApprovalCard.tsx`](../../src/components/PlanApprovalCard.tsx) | PlanApprovalCard — 计划审批弹窗（第 3 步：只剩外壳 + 双语文案） | 文件头 · PlanApprovalCard |
| [`src/components/PlanModeChip.tsx`](../../src/components/PlanModeChip.tsx) | PlanModeChip — Composer 内嵌的计划模式切换按钮 | 文件头 · PlanModeChip |
| [`src/components/PluginManager.tsx`](../../src/components/PluginManager.tsx) | PluginManager — 插件市场 UI 组件。 | 文件头 · PluginManager |
| [`src/components/ProjectManager.tsx`](../../src/components/ProjectManager.tsx) | 界面模块导出：ProjectManager | 导出 |
| [`src/components/ProjectOverviewDialog.tsx`](../../src/components/ProjectOverviewDialog.tsx) | 界面模块导出：ProjectOverviewDialog | 导出 |
| [`src/components/PromptChangeReviewDialog.tsx`](../../src/components/PromptChangeReviewDialog.tsx) | PromptChangeReviewDialog — D2: 提示词修改审核对话框。 | 文件头 · PromptChangeReviewDialog |
| [`src/components/PromptDebugger.tsx`](../../src/components/PromptDebugger.tsx) | 界面模块导出：PromptDebugger | 导出 |
| [`src/components/PromptDraftPicker.tsx`](../../src/components/PromptDraftPicker.tsx) | PromptDraftPicker — Prompt 草稿版本选择器 | 文件头 · PromptDraftPicker |
| [`src/components/QuickAccessCards.tsx`](../../src/components/QuickAccessCards.tsx) | QuickAccessCards — Agent 快速访问卡片 | 文件头 · QuickAccessCards |
| [`src/components/QuickPhraseSelector.tsx`](../../src/components/QuickPhraseSelector.tsx) | QuickPhraseSelector — 快捷短语选择器 | 文件头 · QuickPhraseSelector |
| [`src/components/ReasoningRow.tsx`](../../src/components/ReasoningRow.tsx) | ReasoningRow — 助手推理/思考折叠行 | 文件头 · latestCompletedParagraphFirstLine |
| [`src/components/RecoveryPanel.tsx`](../../src/components/RecoveryPanel.tsx) | 界面模块导出：RecoveryPanel | 导出 |
| [`src/components/RegenerateModelPopover.tsx`](../../src/components/RegenerateModelPopover.tsx) | RegenerateModelPopover — 重新生成模型选择器 | 文件头 · RegenerateModelPopover |
| [`src/components/RemoteAccessSettings.tsx`](../../src/components/RemoteAccessSettings.tsx) | 远程访问设置卡（设置 → 连接手机）。 | 文件头 · RemoteAccessSettings |
| [`src/components/RemoteGatewaySection.tsx`](../../src/components/RemoteGatewaySection.tsx) | 桌面远程网关（ADR-0005）设置卡 —— M2：读 + 写 + 审批 + 事件流。 | 文件头 · RemoteGatewaySection |
| [`src/components/ResolutionSelector.tsx`](../../src/components/ResolutionSelector.tsx) | ResolutionSelector — 分辨率选择器 | 文件头 · ResolutionSelector |
| [`src/components/RetryConfigPanel.tsx`](../../src/components/RetryConfigPanel.tsx) | 界面模块导出：RetryConfigPanel | 导出 |
| [`src/components/RightSidebar.tsx`](../../src/components/RightSidebar.tsx) | RightSidebar — 上下文工具面板 | 文件头 · RightSidebar |
| [`src/components/RightSidebarResizeHandle.tsx`](../../src/components/RightSidebarResizeHandle.tsx) | RightSidebarResizeHandle —— 右栏左缘的宽度拖拽条（8px 命中区 + 2px 视觉线）。 | 文件头 · RightSidebarResizeHandle |
| [`src/components/RunStatusBar.tsx`](../../src/components/RunStatusBar.tsx) | RunStatusBar — 运行状态条 | 文件头 · RunStatusBar |
| [`src/components/SandboxAllowPrompt.tsx`](../../src/components/SandboxAllowPrompt.tsx) | 沙箱允许目录提示条（交接正文里的绝对路径在工作区外时出现）。 | 文件头 · SandboxAllowPrompt |
| [`src/components/ScrollToBottomIndicator.tsx`](../../src/components/ScrollToBottomIndicator.tsx) | 界面模块导出：ScrollToBottomIndicator | 导出 |
| [`src/components/ScrollbarMarkers.tsx`](../../src/components/ScrollbarMarkers.tsx) | 界面模块导出：ScrollbarMarkers | 导出 |
| [`src/components/SearchDialog.tsx`](../../src/components/SearchDialog.tsx) | 界面模块导出：SearchDialog | 导出 |
| [`src/components/SecretStorageSetting.tsx`](../../src/components/SecretStorageSetting.tsx) | 「设置 → 安全 → API 密钥存储」（第 62 轮）。 | 文件头 · SecretStorageSetting |
| [`src/components/SegmentDivider.tsx`](../../src/components/SegmentDivider.tsx) | 段分隔卡（P0-4 / D1）：换段处淡色分隔，默认 不打扰 。 | 文件头 · SegmentDivider |
| [`src/components/SelectionTooltip.tsx`](../../src/components/SelectionTooltip.tsx) | 界面模块导出：SelectionTooltip | 导出 |
| [`src/components/SessionRecovery.tsx`](../../src/components/SessionRecovery.tsx) | 界面模块导出：SessionRecovery | 导出 |
| [`src/components/SettingsPanel.tsx`](../../src/components/SettingsPanel.tsx) | 显示设置分区并协调保存 | 入口：SettingsPanel |
| [`src/components/SettingsParts.tsx`](../../src/components/SettingsParts.tsx) | SettingsParts — 可复用的设置面板组件 | 文件头 · SettingsNav |
| [`src/components/ShikiCodeBlock.tsx`](../../src/components/ShikiCodeBlock.tsx) | ShikiCodeBlock — 基于 Shiki 的代码高亮组件 | 文件头 · ShikiCodeBlock |
| [`src/components/SideSessionPanel.tsx`](../../src/components/SideSessionPanel.tsx) | SideSessionPanel — 临时会话悬浮窗（B1，对标 EAC dsh-side-session / Codex side session） | 文件头 · SideSessionPanel |
| [`src/components/Sidebar.tsx`](../../src/components/Sidebar.tsx) | 界面模块导出：Sidebar | 导出 |
| [`src/components/SkillManager.tsx`](../../src/components/SkillManager.tsx) | 界面模块导出：SkillManager | 导出 |
| [`src/components/SkinSelector.tsx`](../../src/components/SkinSelector.tsx) | 皮肤选择器组件 | 文件头 · SkinSelector |
| [`src/components/SlashCommandMenu.tsx`](../../src/components/SlashCommandMenu.tsx) | 界面模块导出：SlashCommandMenu | 导出 |
| [`src/components/SnapshotPanel.tsx`](../../src/components/SnapshotPanel.tsx) | 界面模块导出：SnapshotPanel | 导出 |
| [`src/components/SourceReferences.tsx`](../../src/components/SourceReferences.tsx) | SourceReferences — RAG 来源引用展示 | 文件头 · SourceReferences |
| [`src/components/SourceSelector.tsx`](../../src/components/SourceSelector.tsx) | SourceSelector — 知识库来源选择器 | 文件头 · SourceSelector |
| [`src/components/SourceViewer.tsx`](../../src/components/SourceViewer.tsx) | SourceViewer — 来源原文查看器 | 文件头 · SourceViewer |
| [`src/components/StackMarketSection.tsx`](../../src/components/StackMarketSection.tsx) | Stack 市场区块（技能市场页签顶部）。 | 文件头 · StackMarketSection |
| [`src/components/StatsLine.tsx`](../../src/components/StatsLine.tsx) | StatsLine — 助手消息的「运行详情」入口（compact） | 文件头 · StatsLine |
| [`src/components/StreamingWaitIndicator.tsx`](../../src/components/StreamingWaitIndicator.tsx) | StreamingWaitIndicator — 分阶段等待提示 | 文件头 · StreamingWaitIndicator |
| [`src/components/TaskCenter.tsx`](../../src/components/TaskCenter.tsx) | TaskCenter — 统一任务管理中心 | 文件头 · TASK_CENTER_BOARD_SLOT |
| [`src/components/TerminalPanel.tsx`](../../src/components/TerminalPanel.tsx) | 界面模块导出：TerminalPanel | 导出 |
| [`src/components/TitleBar.tsx`](../../src/components/TitleBar.tsx) | 自定义标题栏 | 文件头 · TitleBar |
| [`src/components/ToastNotification.tsx`](../../src/components/ToastNotification.tsx) | ToastNotification — 轻量级 Toast 通知组件 | 文件头 · showToast |
| [`src/components/TodoListDisplay.tsx`](../../src/components/TodoListDisplay.tsx) | TodoListDisplay — Todo 列表可视化组件 | 文件头 · TodoListDisplay |
| [`src/components/TokenPricesPanel.tsx`](../../src/components/TokenPricesPanel.tsx) | 设置 · 用量 · 模型成本价格表 （2026-11 边界补齐） | 文件头 · TokenPricesPanel |
| [`src/components/ToolCallCard.tsx`](../../src/components/ToolCallCard.tsx) | ToolCallCard — 工具调用行卡片（桌面专用明细的注入方） | 文件头 · ToolCallCard |
| [`src/components/ToolCallGroup.tsx`](../../src/components/ToolCallGroup.tsx) | ToolCallGroup — 工具调用组 | 文件头 · ToolCallGroup |
| [`src/components/ToolManager.tsx`](../../src/components/ToolManager.tsx) | ToolManager — 工具注册表查看与管理面板 | 文件头 · ToolManager |
| [`src/components/TopNavbar.tsx`](../../src/components/TopNavbar.tsx) | Hub 皮肤 - 顶部导航栏 | 文件头 · TopNavbar |
| [`src/components/TrajectoryPanel.tsx`](../../src/components/TrajectoryPanel.tsx) | TrajectoryPanel — 执行轨迹详情面板（侧边栏紧凑版） | 文件头 · TrajectoryPanel |
| [`src/components/TurnDeliverables.tsx`](../../src/components/TurnDeliverables.tsx) | 逐轮交付卡片（对标 DSH 的 deliverable cards）。 | 文件头 · TurnDeliverables |
| [`src/components/TurnEvidenceRail.tsx`](../../src/components/TurnEvidenceRail.tsx) | TurnEvidenceRail — 消息流末尾的「工作证据」rail | 文件头 · TurnEvidenceRail |
| [`src/components/TurnStatus.tsx`](../../src/components/TurnStatus.tsx) | TurnStatus — 助手 turn 级状态行 | 文件头 · TurnStatus |
| [`src/components/UsageStats.tsx`](../../src/components/UsageStats.tsx) | 界面模块导出：UsageStats | 导出 |
| [`src/components/UsageVisuals.tsx`](../../src/components/UsageVisuals.tsx) | UsageVisuals — 用量统计可视化组件 | 文件头 · TokenActivityGrid |
| [`src/components/VideoPlayer.tsx`](../../src/components/VideoPlayer.tsx) | VideoPlayer — 视频播放器 | 文件头 · VideoPlayer |
| [`src/components/VoiceSettingsPanel.tsx`](../../src/components/VoiceSettingsPanel.tsx) | P3-26: VoiceSettingsPanel — 语音设置面板 | 文件头 · VoiceSettingsPanel |
| [`src/components/WaterLevelBanner.tsx`](../../src/components/WaterLevelBanner.tsx) | 上下文水位的 常驻提示条 （第 122 轮）。 | 文件头 · WaterLevelBanner |
| [`src/components/WechatSettings.tsx`](../../src/components/WechatSettings.tsx) | WechatSettings — 微信 ClawBot 设置卡（对标 EAC/OpenClaw 微信通道 settings） | 文件头 · WechatSettings |
| [`src/components/WeilaiApiSettingsGroup.tsx`](../../src/components/WeilaiApiSettingsGroup.tsx) | 界面模块导出：WeilaiApiSettingsGroup | 导出 |
| [`src/components/Workbench.tsx`](../../src/components/Workbench.tsx) | Workbench — Code workbench + lightweight Overview | 文件头 · Workbench |
| [`src/components/WorkspaceBackdrop.tsx`](../../src/components/WorkspaceBackdrop.tsx) | WorkspaceBackdrop — macOS 风格材质背景 | 文件头 · WorkspaceBackdrop |
| [`src/components/approval-decision.ts`](../../src/components/approval-decision.ts) | 审批卡出口 → 引擎权限结果（ 唯一 映射点）。 | 文件头 · toPermissionResult |
| [`src/components/assistant-group-merge.ts`](../../src/components/assistant-group-merge.ts) | 合并连续 assistant 消息为 一个 可渲染对象（ChatPanel 的「统一模式」气泡）。 | 文件头 · ASSISTANT_GROUP_CACHE_BUDGET_BYTES |
| [`src/components/chat/HeaderViewActions.tsx`](../../src/components/chat/HeaderViewActions.tsx) | 聊天头部的 直接视图/面板按钮 （第 18 轮）。 | 文件头 · HeaderViewActions |
| [`src/components/model-menu-groups.ts`](../../src/components/model-menu-groups.ts) | 模型菜单的 来源分组 （P1-2）。 | 文件头 · MODEL_ROLE_ORDER |
| [`src/components/plugin-market/DshExternalPluginsCard.tsx`](../../src/components/plugin-market/DshExternalPluginsCard.tsx) | 外部 DSH 插件更新卡片（dsh-ops 真实用例）。 | 文件头 · DshExternalPluginsCard |
| [`src/components/plugin-market/PluginMarketTab.tsx`](../../src/components/plugin-market/PluginMarketTab.tsx) | PluginMarketTab — 【插件管理】弹窗里的"插件市场"页签。 | 文件头 · PluginMarketTab |
| [`src/components/ppt/EditorToolbar.tsx`](../../src/components/ppt/EditorToolbar.tsx) | EditorToolbar — PPT 编辑器顶部工具栏 | 文件头 · EditorToolbar |
| [`src/components/ppt/PPTAdapter.tsx`](../../src/components/ppt/PPTAdapter.tsx) | PPTAdapter — PPTEditor 适配器组件 | 文件头 |
| [`src/components/ppt/PPTEditor.tsx`](../../src/components/ppt/PPTEditor.tsx) | PPTEditor — PPT 可视化编辑器主组件 | 文件头 · PPTEditor |
| [`src/components/ppt/PresentationMode.tsx`](../../src/components/ppt/PresentationMode.tsx) | PresentationMode — 全屏演示模式 | 文件头 · PresentationMode |
| [`src/components/ppt/PropertyPanel.tsx`](../../src/components/ppt/PropertyPanel.tsx) | PropertyPanel — 元素属性面板 | 文件头 · PropertyPanel |
| [`src/components/ppt/SlideCanvas.tsx`](../../src/components/ppt/SlideCanvas.tsx) | SlideCanvas — PPT 可视化编辑器核心画布组件 | 文件头 · SlideCanvas |
| [`src/components/ppt/ppt-editor.css`](../../src/components/ppt/ppt-editor.css) | 所有颜色使用项目 CSS 变量驱动，自动适配三套皮肤（default/hub/dream） | 文件头 |
| [`src/components/rich-content/CodeBlockView.tsx`](../../src/components/rich-content/CodeBlockView.tsx) | CodeBlockView — 代码块视图 | 文件头 · CodeBlockView |
| [`src/components/rich-content/ContentFrame.tsx`](../../src/components/rich-content/ContentFrame.tsx) | ContentFrame — 富内容容器框架 | 文件头 · ContentFrame |
| [`src/components/rich-content/ImagePreviewView.tsx`](../../src/components/rich-content/ImagePreviewView.tsx) | ImagePreviewView — 图片预览视图 | 文件头 · ImagePreviewView |
| [`src/components/rich-content/MermaidCanvasView.tsx`](../../src/components/rich-content/MermaidCanvasView.tsx) | MermaidCanvasView — Mermaid 图表视图 | 文件头 · MermaidCanvasView |
| [`src/components/rich-content/RichContent.tsx`](../../src/components/rich-content/RichContent.tsx) | RichContent — 统一富内容 Markdown 渲染器 | 文件头 · __mathLoadCountForTests |
| [`src/components/rich-content/TableScrollView.tsx`](../../src/components/rich-content/TableScrollView.tsx) | TableScrollView — 表格滚动视图 | 文件头 · TableScrollView |
| [`src/components/rich-content/markdown-math.ts`](../../src/components/rich-content/markdown-math.ts) | KaTeX 的 按需加载壳 （第 233 轮审计 · 冷启动）。 | 文件头 · mathRemarkPlugins |
| [`src/components/rich-content/prism-languages.ts`](../../src/components/rich-content/prism-languages.ts) | Prism 语言注册表（ 只注册产品实际会遇到的 ）。 | 文件头 · PRISM_REGISTERED_LANGUAGES |
| [`src/components/task-center/AutomationTab.tsx`](../../src/components/task-center/AutomationTab.tsx) | AutomationTab — 自动化任务 Tab（任务管理） | 文件头 · AutomationTab |
| [`src/components/task-center/BoardTab.tsx`](../../src/components/task-center/BoardTab.tsx) | BoardTab — 看板页签。 | 文件头 · BoardTab |
| [`src/components/task-center/DelegationTab.tsx`](../../src/components/task-center/DelegationTab.tsx) | DelegationTab — 委派任务 Tab | 文件头 · DelegationTab |
| [`src/components/task-center/InboxTab.tsx`](../../src/components/task-center/InboxTab.tsx) | InboxTab — 全局通知中心 | 文件头 · InboxTab |
| [`src/components/task-center/IssueBoard.tsx`](../../src/components/task-center/IssueBoard.tsx) | IssueBoard — Issues 看板（按状态分列，可拖拽改状态）。 | 文件头 · IssueBoard |
| [`src/components/task-center/IssueCard.tsx`](../../src/components/task-center/IssueCard.tsx) | IssueCard — Issue 卡片组件（列表 + 看板共用） | 文件头 · IssueCard |
| [`src/components/task-center/IssueDetailPanel.tsx`](../../src/components/task-center/IssueDetailPanel.tsx) | IssueDetailPanel — Issue 详情面板 | 文件头 · IssueDetailPanel |
| [`src/components/task-center/IssuesTab.tsx`](../../src/components/task-center/IssuesTab.tsx) | IssuesTab — Issue 列表视图 | 文件头 · IssuesTab |
| [`src/components/task-center/OverviewTab.tsx`](../../src/components/task-center/OverviewTab.tsx) | OverviewTab — 任务管理概览页 | 文件头 · OverviewTab |
| [`src/components/task-center/SquadsTab.tsx`](../../src/components/task-center/SquadsTab.tsx) | SquadsTab — Squad 配置和管理 Tab | 文件头 · SquadsTab |
| [`src/components/task-center/SubagentsTab.tsx`](../../src/components/task-center/SubagentsTab.tsx) | SubagentsTab — 子智能体 Tab | 文件头 · SubagentsTab |
| [`src/components/task-center/TeamTab.tsx`](../../src/components/task-center/TeamTab.tsx) | TeamTab — 「团队」Tab（B 深合并：模板 + 运行时活动同视图） | 文件头 · TeamTab |
| [`src/components/task-center/delegation-scope.ts`](../../src/components/task-center/delegation-scope.ts) | 委派任务的显示边界 —— 唯一实现 （第 72 轮审计新增） | 文件头 · scopeDelegations |
| [`src/components/task-center/issue-status-meta.ts`](../../src/components/task-center/issue-status-meta.ts) | issue-status-meta —— Issue 状态元数据的 唯一真相源 。 | 文件头 · ISSUE_STATUS_META |
| [`src/components/task-center/use-current-project.ts`](../../src/components/task-center/use-current-project.ts) | useCurrentProjectId — 任务管理各页签共用的「当前项目」读取 | 文件头 · useCurrentProjectId |
| [`src/components/ui/IncrementalList.tsx`](../../src/components/ui/IncrementalList.tsx) | 分片渲染（IncrementalList）—— 长列表 不许一次性全渲染 （第 181 轮全面审计的内存/性能整改）。 | 文件头 · useIncrementalList |
| [`src/components/ui/Skeleton.tsx`](../../src/components/ui/Skeleton.tsx) | Skeleton —— 骨架占位（第 175 轮 P2-1）。 | 文件头 · Skeleton |
| [`src/components/ui/Spinner.tsx`](../../src/components/ui/Spinner.tsx) | Spinner —— 加载中的唯一实现（第 175 轮 P2-1）。 | 文件头 · Spinner |
| [`src/components/ui/StatusBanner.tsx`](../../src/components/ui/StatusBanner.tsx) | StatusBanner —— 状态提示条（第 175 轮 P2-1）。 | 文件头 · StatusBanner |
| [`src/components/ui/alert-dialog.tsx`](../../src/components/ui/alert-dialog.tsx) | 界面模块导出：AlertDialog、AlertDialogPortal、AlertDialogOverlay | 导出 |
| [`src/components/ui/badge.tsx`](../../src/components/ui/badge.tsx) | 界面模块导出：BadgeProps | 导出 |
| [`src/components/ui/card.tsx`](../../src/components/ui/card.tsx) | 界面模块导出：Card、CardHeader、CardTitle | 导出 |
| [`src/components/ui/dialog.tsx`](../../src/components/ui/dialog.tsx) | 界面模块导出：Dialog、DialogPortal、DialogOverlay | 导出 |
| [`src/components/ui/dropdown-menu.tsx`](../../src/components/ui/dropdown-menu.tsx) | 界面模块导出：DropdownMenu、DropdownMenuTrigger、DropdownMenuContent | 导出 |
| [`src/components/ui/popover.tsx`](../../src/components/ui/popover.tsx) | 界面模块导出：Popover、PopoverTrigger、PopoverContent | 导出 |
| [`src/components/ui/portal.ts`](../../src/components/ui/portal.ts) | 浮层共享入口（第 180 轮 P2-6 收口）。 | 文件头 · createPortal |
| [`src/components/ui/progress.tsx`](../../src/components/ui/progress.tsx) | 界面模块导出：ProgressProps | 导出 |
| [`src/components/ui/switch.tsx`](../../src/components/ui/switch.tsx) | 界面模块导出：Switch | 导出 |
| [`src/components/ui/tooltip.tsx`](../../src/components/ui/tooltip.tsx) | 界面模块导出：Tooltip、TooltipTrigger、TooltipContent | 导出 |
| [`src/components/useGoalView.ts`](../../src/components/useGoalView.ts) | 目标模式视图的 React 绑定（ useSyncExternalStore ）。 | 文件头 · useGoalView |
| [`src/components/useStableMessageHandlers.ts`](../../src/components/useStableMessageHandlers.ts) | 给 每一行消息 发一个稳定引用的回调（第 233 轮审计 · P1 流式卡顿）。 | 文件头 · useStableMessageHandlers |
| [`src/components/withSuspense.tsx`](../../src/components/withSuspense.tsx) | 给 lazy() 组件加一个 自己的 Suspense 边界（第 233 轮审计 · 冷启动分包）。 | 文件头 · withSuspense |
| [`src/components/workspace/WorkspaceFrame.tsx`](../../src/components/workspace/WorkspaceFrame.tsx) | 工作区外壳（Batch 1A）。 | 文件头 · WorkspaceMainColumn |
| [`src/components/zvec/ZvecGrepMarketCard.tsx`](../../src/components/zvec/ZvecGrepMarketCard.tsx) | ZvecGrepMarketCard — 插件市场「第三方运行时增强」卡片。 | 文件头 · ZvecGrepMarketCard |

<a id="files-18"></a>

## src/core/ · 核心服务与内置技能

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src/core/agent-teams/completion.ts`](../../src/core/agent-teams/completion.ts) | 任务完成门禁（C10：代码 + 文档 + 测试 + 引用，缺一不可）。 | 文件头 · completionSpecOf |
| [`src/core/agent-teams/doc-sync.ts`](../../src/core/agent-teams/doc-sync.ts) | C10 × C06 接线：把「任务引用的文档」接到 真实文档账本检查 。 | 文件头 · isDocumentRef |
| [`src/core/agent-teams/engine.ts`](../../src/core/agent-teams/engine.ts) | @codem/agent-teams — 引擎（纯逻辑层，不依赖 UI / subagent runtime） | 文件头 · genId |
| [`src/core/agent-teams/task-context.ts`](../../src/core/agent-teams/task-context.ts) | 任务切片（C10：Agent 只拿任务相关切片， 不拿父会话全文 ）。 | 文件头 · buildTaskSlice |
| [`src/core/agent-teams/tools.ts`](../../src/core/agent-teams/tools.ts) | @codem/agent-teams — LLM 工具面（对标 EAC dsh-agent-teams tools.js 10 工具） | 文件头 · createAgentTeamsCreateTool |
| [`src/core/agent-teams/types.ts`](../../src/core/agent-teams/types.ts) | @codem/agent-teams — 多智能体团队编排（B3，对标 EAC dsh-agent-teams / Claude Code AgentTeams） | 文件头 · TASK_TERMINAL |
| [`src/core/agent-teams/verifier.ts`](../../src/core/agent-teams/verifier.ts) | Verifier（C10）： 独立角色 + 独立上下文 检查任务产物与判据。 | 文件头 · runTaskVerification |
| [`src/core/agent/agent.ts`](../../src/core/agent/agent.ts) | Agent types | 文件头 · AgentRegistry |
| [`src/core/agent/index.ts`](../../src/core/agent/index.ts) | 提供接口：AgentRegistry、getAgentRegistry、type AgentDefinition | 导出 |
| [`src/core/agent/preset-discovery.ts`](../../src/core/agent/preset-discovery.ts) | Agent Preset Discovery — 目录发现 agent.cordis.yml | 文件头 · discoverPresets |
| [`src/core/auth/index.ts`](../../src/core/auth/index.ts) | 提供接口：MiMoAuth、getMiMoAuth | 导出 |
| [`src/core/auth/mimo.ts`](../../src/core/auth/mimo.ts) | 提供接口：isAuthFileMissing、MiMoAuth、getMiMoAuth | 导出 |
| [`src/core/automation/automation-manager.ts`](../../src/core/automation/automation-manager.ts) | Automation Manager — 自动任务触发器 | 文件头 · getAutomationConfig |
| [`src/core/boot/boot-timings.ts`](../../src/core/boot/boot-timings.ts) | 启动时序的真实打点（第 233 轮审计 · 冷启动收尾）。 | 文件头 · readBootTimings |
| [`src/core/boot/material-hint.ts`](../../src/core/boot/material-hint.ts) | 首帧与「系统材质探测」的时序（第 233 轮审计 · P2 冷启动）。 | 文件头 · DEFAULT_MATERIAL_HINT_LIMIT_MS |
| [`src/core/boot/migrate-progress.ts`](../../src/core/boot/migrate-progress.ts) | 启动期 一次性迁移的进度 （P0-2 · B2）。 | 文件头 · formatMigrateDetail |
| [`src/core/cicd/index.ts`](../../src/core/cicd/index.ts) | 转出模块：./pipeline | 重导出 |
| [`src/core/cicd/pipeline.ts`](../../src/core/cicd/pipeline.ts) | P3-29: CI/CD Integration — GitHub Actions pipeline 生成和监控 | 文件头 · PIPELINE_TEMPLATES |
| [`src/core/command-api.ts`](../../src/core/command-api.ts) | 命令层传输（CommandTransport）： 结构化 git 执行口 。 | 文件头 · setCommandInvoker |
| [`src/core/computer-use/computer-use.ts`](../../src/core/computer-use/computer-use.ts) | @codem/computer-use — 电脑操作（Codex-style computer use，对标 EAC computer-user） | 文件头 · setComputerPluginEnabled |
| [`src/core/computer-use/scripts-content.ts`](../../src/core/computer-use/scripts-content.ts) | Generated from EAC computer-user (MIT). PowerShell backends for capture/input. | 文件头 · CAPTURE_PS1 |
| [`src/core/config/loader.ts`](../../src/core/config/loader.ts) | 提供接口：initConfigDir、loadHierarchicalConfig、saveConfigFile | 导出 |
| [`src/core/consumer/index.ts`](../../src/core/consumer/index.ts) | Codem 核心工具 Consumer 包。 | 文件头 · onCtxReady |
| [`src/core/context/background-compaction.ts`](../../src/core/context/background-compaction.ts) | 后台软压缩（无感压缩）的纯判定逻辑。 | 文件头 · BACKGROUND_COMPACTION_DELAY_MS |
| [`src/core/context/context-view.ts`](../../src/core/context/context-view.ts) | 上下文检查点的 读侧契约 （第 1 步：只做投影，不改压缩写路径）。 | 文件头 · buildContextEpochMetadata |
| [`src/core/context/context.ts`](../../src/core/context/context.ts) | 提供接口：PRESSURE_THRESHOLDS、pressureLevelForRatio、summarizeDisplayPressure | 导出 |
| [`src/core/context/index.ts`](../../src/core/context/index.ts) | 提供接口：ContextManager、getContextManager、type CompactionConfig | 导出 |
| [`src/core/context/manifest.ts`](../../src/core/context/manifest.ts) | Context Manifest（C03/C04）： 每次请求 的上下文快照 + 两次请求的差异。 | 文件头 · computePrefixHash |
| [`src/core/context/segment-switch.ts`](../../src/core/context/segment-switch.ts) | 段式上下文： 规则版 compact/switch 决策 + handoff 生成 + 写入（P0-3 / D1 / D2 / D3 / D11）。 | 文件头 · epochActionForLoop |
| [`src/core/context/session-brief.ts`](../../src/core/context/session-brief.ts) | Session Brief —— 会话级的「用户原话锚点」。 | 文件头 · SESSION_BRIEF_PROMPT_MAX_CHARS |
| [`src/core/context/steward-policy.ts`](../../src/core/context/steward-policy.ts) | 自适应 steward 策略（25 号文 P2）：把「窗口 / 单轮体量 / 连压次数」折算成 | 文件头 · resolveStewardPolicy |
| [`src/core/context/thread-history.ts`](../../src/core/context/thread-history.ts) | Thread History（P0-2 / D1 / D11）：把「一个会话的完整时间线」切成 段 ，并提供 | 文件头 · segmentsOf |
| [`src/core/context/thread-notes.ts`](../../src/core/context/thread-notes.ts) | Thread Notes（ 会话级 笔记）—— 24 号文 P1-1 / 25 号文 P0-3 的落地。 | 文件头 · THREAD_NOTES_MAX_COUNT |
| [`src/core/context/water-level.ts`](../../src/core/context/water-level.ts) | 上下文水位的 唯一计算入口 （第 122 轮）。 | 文件头 · FALLBACK_CONTEXT_WINDOW |
| [`src/core/context/working-set.ts`](../../src/core/context/working-set.ts) | 最小工作集（C03「Working Set」）：把「这一轮请求到底带哪些历史消息」算成一份 可复查的计划 。 | 文件头 · DEFAULT_KEEP_RECENT |
| [`src/core/cordis/cosmokit/src/array.ts`](../../src/core/cordis/cosmokit/src/array.ts) | 提供接口：contain、intersection、difference | 导出 |
| [`src/core/cordis/cosmokit/src/index.ts`](../../src/core/cordis/cosmokit/src/index.ts) | Array set and normalization helpers. | 文件头 |
| [`src/core/cordis/cosmokit/src/misc.ts`](../../src/core/cordis/cosmokit/src/misc.ts) | String/symbol keyed dictionary type. | 文件头 · noop |
| [`src/core/cordis/cosmokit/src/string.ts`](../../src/core/cordis/cosmokit/src/string.ts) | Uppercase the first character of a string. | 文件头 · capitalize |
| [`src/core/cordis/cosmokit/src/time.ts`](../../src/core/cordis/cosmokit/src/time.ts) | Time constants plus parsing and formatting helpers. | 文件头 |
| [`src/core/cordis/cosmokit/src/types.ts`](../../src/core/cordis/cosmokit/src/types.ts) | 提供接口：is、base64ToArrayBuffer、arrayBufferToBase64 | 导出 |
| [`src/core/cordis/src/context.ts`](../../src/core/cordis/src/context.ts) | 提供接口：Context | 导出 |
| [`src/core/cordis/src/events.ts`](../../src/core/cordis/src/events.ts) | 声明模块类型：./context.ts | 类型声明 |
| [`src/core/cordis/src/fiber.ts`](../../src/core/cordis/src/fiber.ts) | 声明模块类型：./context.ts | 类型声明 |
| [`src/core/cordis/src/index.ts`](../../src/core/cordis/src/index.ts) | Core context type and root context implementation. | 文件头 |
| [`src/core/cordis/src/logger.ts`](../../src/core/cordis/src/logger.ts) | 声明模块类型：./context.ts | 类型声明 |
| [`src/core/cordis/src/reflect.ts`](../../src/core/cordis/src/reflect.ts) | 声明模块类型：./context.ts | 类型声明 |
| [`src/core/cordis/src/registry.ts`](../../src/core/cordis/src/registry.ts) | 声明模块类型：./context.ts | 类型声明 |
| [`src/core/cordis/src/service.ts`](../../src/core/cordis/src/service.ts) | 提供接口：Service | 导出 |
| [`src/core/cordis/src/utils.ts`](../../src/core/cordis/src/utils.ts) | 提供接口：DisposableList、symbols、isConstructor | 导出 |
| [`src/core/debug.ts`](../../src/core/debug.ts) | debug — 运行期诊断日志开关 + 「只报一次」的告警（第 58 波） | 文件头 · isDebugEnabled |
| [`src/core/diagnostics/renderer-evidence.ts`](../../src/core/diagnostics/renderer-evidence.ts) | 渲染侧崩溃取证 —— 心跳 + 全局异常 + 卸载留痕（第 71 轮） | 文件头 · HEARTBEAT_INTERVAL_MS |
| [`src/core/dialog-api.ts`](../../src/core/dialog-api.ts) | 原生文件对话框（Tauri v2 dialog 插件）。 | 文件头 · saveFileDialog |
| [`src/core/document/citation.ts`](../../src/core/document/citation.ts) | 引用格式（citation）—— 文档检索结果的 稳定坐标 。 | 文件头 · formatCitation |
| [`src/core/document/client.ts`](../../src/core/document/client.ts) | 项目级文档索引 —— 渲染侧客户端（ADR-0008）。 | 文件头 · DocumentIndexError |
| [`src/core/document/ingest-from-message.ts`](../../src/core/document/ingest-from-message.ts) | 入口 3.2：用户消息里 明确给出的本地路径 → 文档索引（ADR-0008 §12）。 | 文件头 · ingestDocumentPathsFromMessage |
| [`src/core/document/ledger.ts`](../../src/core/document/ledger.ts) | DocumentLedger —— 本轮「文档用法」的结构化记忆（ADR-0008 §11）。 | 文件头 · DOCUMENT_SYNC_MAX_FILES |
| [`src/core/document/ocr.ts`](../../src/core/document/ocr.ts) | 文档视觉转录（P1，ADR-0008 §15）：把图片页/扫描页交给 视觉模型 转成可检索文本。 | 文件头 · runDocumentOcr |
| [`src/core/document/path-ingest.ts`](../../src/core/document/path-ingest.ts) | 对话里「明确给出的本地路径」→ 文档索引候选（入口 3.2）。 | 文件头 · isDocumentExtension |
| [`src/core/document/pipeline.ts`](../../src/core/document/pipeline.ts) | 长文档编译流水线（C07）—— 大纲 → 分节 → 合并 → 一致性 → 引用验证 → 覆盖检查 → diff 。 | 文件头 · DOC_PIPELINE_STAGES |
| [`src/core/document/session-collection.ts`](../../src/core/document/session-collection.ts) | 会话 → 文档集合的映射（ADR-0008 §3）。 | 文件头 · collectionIdForSession |
| [`src/core/document/status-labels.ts`](../../src/core/document/status-labels.ts) | 文档索引状态的 展示标签 （纯函数，便于判据直接断言）。 | 文件头 · docBadgeOf |
| [`src/core/document/status-store.ts`](../../src/core/document/status-store.ts) | 文档索引状态（UI 用的小型外部 store）。 | 文件头 · useDocStatus |
| [`src/core/document/structure.ts`](../../src/core/document/structure.ts) | 文档结构状态（C05）—— 把「这是什么格式 / 有多少页要 OCR / 表格怎么入索引」 | 文件头 · resolveDocumentPageState |
| [`src/core/document/test-seams.ts`](../../src/core/document/test-seams.ts) | 文档索引的 测试注入缝 （只被 src/test/ 引用）。 | 文件头 · setDocumentBackend |
| [`src/core/document/vector-index.ts`](../../src/core/document/vector-index.ts) | 文档向量索引（可选能力，ADR-0008 §16）。 | 文件头 · isVectorIndexAvailable |
| [`src/core/dsh-compat/dsh-types.ts`](../../src/core/dsh-compat/dsh-types.ts) | dsh 标准类型定义 — 从 DeepSeek Harness 提取的核心类型。 | 文件头 · Message |
| [`src/core/dsh-compat/index.ts`](../../src/core/dsh-compat/index.ts) | 声明模块类型：../cordis/src/context.ts | 类型声明 |
| [`src/core/environment/environment-runner.ts`](../../src/core/environment/environment-runner.ts) | Environment Script Runner (ENV Series) | 文件头 · getEnvironmentConfig |
| [`src/core/environment/file-change-tracker.ts`](../../src/core/environment/file-change-tracker.ts) | FileChangeTracker — Per-turn file change tracking via 工作区快照 | 文件头 · onFileChangesTracked |
| [`src/core/environment/file-edit-capture.ts`](../../src/core/environment/file-edit-capture.ts) | 编辑前整文件捕获 （第 46 波 ✓，照 DSH 的 dsh-workspace-changes ✓）。 | 文件头 · FileEditCapture |
| [`src/core/environment/git-commit-service.ts`](../../src/core/environment/git-commit-service.ts) | GitCommitService — Auto-generate commit message via LLM and auto-commit | 文件头 · onAutoCommitted |
| [`src/core/environment/index.ts`](../../src/core/environment/index.ts) | 提供接口：runSetupScript、runCleanupScript、runCustomOperation | 导出 |
| [`src/core/environment/pre-call-snapshot.ts`](../../src/core/environment/pre-call-snapshot.ts) | 改动前快照的 前置判定 ：工作区不存在时跳过快照（不报错、不弹"操作没有生效"）。 | 文件头 · decidePreCallSnapshot |
| [`src/core/environment/verification-checks.ts`](../../src/core/environment/verification-checks.ts) | 「本轮检查」的数据源（第 233 轮 · 二次升级 Phase C）。 | 文件头 · MAX_CHECKS |
| [`src/core/environment/worktree-manager.ts`](../../src/core/environment/worktree-manager.ts) | Git Worktree Manager — Cross-Platform (Windows/PowerShell Compatible) | 文件头 · getWorktreeSettings |
| [`src/core/file-api.ts`](../../src/core/file-api.ts) | 统一文件 API 适配层（Tauri 模式） | 文件头 · setFileInvoker |
| [`src/core/file-mention.ts`](../../src/core/file-mention.ts) | file-mention — @提及文件列表辅助函数 | 文件头 · listFilesForMention |
| [`src/core/goal/checkpoint.ts`](../../src/core/goal/checkpoint.ts) | 压缩检查点（A2 / GOAL-17）。 | 文件头 · writeGoalCompactionCheckpoint |
| [`src/core/goal/context.ts`](../../src/core/goal/context.ts) | 目标上下文： 每轮注入 + 阶段提示词 + 状态视图 。 | 文件头 · buildGoalModeContext |
| [`src/core/goal/doc-sync.ts`](../../src/core/goal/doc-sync.ts) | Goal × C06 接线： 完成前的独立文档同步检查 。 | 文件头 · checkGoalPhaseDocumentSync |
| [`src/core/goal/events.ts`](../../src/core/goal/events.ts) | 目标模式事件（进程内广播）。 | 文件头 · subscribeGoalEvents |
| [`src/core/goal/goal.ts`](../../src/core/goal/goal.ts) | Goal Management — 目标驱动的自动续行 | 文件头 · createGoal |
| [`src/core/goal/plan-validate.ts`](../../src/core/goal/plan-validate.ts) | 计划校验： 防「短步目标」的硬门禁 。 | 文件头 · validatePlanDraft |
| [`src/core/goal/planner.ts`](../../src/core/goal/planner.ts) | 深规划器： 一次只读分析 → 一份覆盖整个目标的里程碑计划 。 | 文件头 · planGoal |
| [`src/core/goal/progress.ts`](../../src/core/goal/progress.ts) | 进展判定： 防「假忙」 （GOAL-7）。 | 文件头 · acceptanceFingerprint |
| [`src/core/goal/runner.ts`](../../src/core/goal/runner.ts) | Goal Runner —— 只调度，不实现第二个 agent 循环 。 | 文件头 · GoalRunner |
| [`src/core/goal/runtime.ts`](../../src/core/goal/runtime.ts) | 目标模式运行时（桌面接线层）—— App 只调这里的少数入口。 | 文件头 · looksMultiPhaseRequest |
| [`src/core/goal/settings.ts`](../../src/core/goal/settings.ts) | 目标模式设置（3 个键，全部有默认值 —— 不设置也能用）。 | 文件头 · getGoalModeSetting |
| [`src/core/goal/state.ts`](../../src/core/goal/state.ts) | 目标模式的 UI 状态投影（会话级缓存 + 订阅）。 | 文件头 · refreshGoalView |
| [`src/core/goal/store.ts`](../../src/core/goal/store.ts) | 目标存储： goal_contracts / goal_plans / goal_phases / goal_evidence / goal_decisions 。 | 文件头 · SqliteGoalStore |
| [`src/core/goal/types.ts`](../../src/core/goal/types.ts) | 长程目标模式（Long-horizon Goal Mode）—— 类型与不变量。 | 文件头 · DEFAULT_GOAL_BUDGET |
| [`src/core/heartbeat/heartbeat.ts`](../../src/core/heartbeat/heartbeat.ts) | 提供接口：ActivityHeartbeat、HeartbeatManager、getHeartbeatManager | 导出 |
| [`src/core/heartbeat/index.ts`](../../src/core/heartbeat/index.ts) | 提供接口：ActivityHeartbeat、HeartbeatManager、getHeartbeatManager | 导出 |
| [`src/core/hooks/hook-manager.ts`](../../src/core/hooks/hook-manager.ts) | Hook Manager — Registration, matching, and execution of hooks | 文件头 · HookManager |
| [`src/core/hooks/hook-types.ts`](../../src/core/hooks/hook-types.ts) | Hook Types — Type definitions for the hooks event system | 文件头 · DEFAULT_HOOK_CONFIG |
| [`src/core/i18n/lang.ts`](../../src/core/i18n/lang.ts) | Centralized language management for Codem | 文件头 · DEFAULT_LANG |
| [`src/core/icons/icon-map.ts`](../../src/core/icons/icon-map.ts) | 工具 / 技能 / MCP 管理界面图标映射表 | 文件头 · PanelIcons |
| [`src/core/icons/index.ts`](../../src/core/icons/index.ts) | 提供接口：PanelIcons、ToolIcons、SkillSourceIcons | 导出 |
| [`src/core/inbox/inbox-storage.ts`](../../src/core/inbox/inbox-storage.ts) | Inbox Storage — DB CRUD for inbox table | 文件头 · InboxStorage |
| [`src/core/inbox/inbox.ts`](../../src/core/inbox/inbox.ts) | Inbox Manager — 全局通知聚合中心 | 文件头 · getInboxManager |
| [`src/core/inbox/index.ts`](../../src/core/inbox/index.ts) | 提供接口：getInboxManager、type InboxItem、type InboxListener | 导出 |
| [`src/core/issue/index.ts`](../../src/core/issue/index.ts) | 提供接口：getIssueManager、type Issue、type IssueComment | 导出 |
| [`src/core/issue/issue-storage.ts`](../../src/core/issue/issue-storage.ts) | Issue Storage — DB CRUD for issues + issue_comments tables | 文件头 · IssueStorage |
| [`src/core/issue/issue-tools.ts`](../../src/core/issue/issue-tools.ts) | Issue Tools — LLM 工具注册 | 文件头 · createIssueCreateTool |
| [`src/core/issue/issue.ts`](../../src/core/issue/issue.ts) | Issue Manager — 结构化任务追踪 | 文件头 · getIssueManager |
| [`src/core/js/js-remote-runtime.ts`](../../src/core/js/js-remote-runtime.ts) | Rust 侧 JS 沙箱的前端适配层 ：把 guest 的工具调用接到 TS 的 SDK 实现上。 | 文件头 · runSandboxedInRust |
| [`src/core/js/js-vm.ts`](../../src/core/js/js-vm.ts) | 不经 eval 的 JS 运行时 ：QuickJS 编译成 WebAssembly，跑在应用自己的 JS 上下文里。 | 文件头 · __resetJsVmModuleCache |
| [`src/core/knowledge/chunker.ts`](../../src/core/knowledge/chunker.ts) | 笔记本式知识管理 — 文本分块器 | 文件头 · chunkText |
| [`src/core/knowledge/exporter.ts`](../../src/core/knowledge/exporter.ts) | 笔记本导出器 — 导出笔记本内容为 Markdown | 文件头 · exportNotebookAsMarkdown |
| [`src/core/knowledge/extractor.ts`](../../src/core/knowledge/extractor.ts) | 笔记本式知识管理 — 文本提取器 | 文件头 · extractText |
| [`src/core/knowledge/flashcard-store.ts`](../../src/core/knowledge/flashcard-store.ts) | Flashcard 存储与 SM-2 间隔重复算法 | 文件头 · createFlashcard |
| [`src/core/knowledge/graph-extractor.ts`](../../src/core/knowledge/graph-extractor.ts) | 知识图谱实体提取管道 | 文件头 · extractKnowledgeGraph |
| [`src/core/knowledge/importer.ts`](../../src/core/knowledge/importer.ts) | 笔记本导入器 — 从导出的 Markdown 重建笔记本结构 | 文件头 · importNotebookFromMarkdown |
| [`src/core/knowledge/index.ts`](../../src/core/knowledge/index.ts) | 笔记本式知识管理 — 模块导出 | 文件头 · DEFAULT_CONFIG |
| [`src/core/knowledge/indexer.ts`](../../src/core/knowledge/indexer.ts) | 笔记本式知识管理 — Embedding 索引管道 | 文件头 · getNotebookConfig |
| [`src/core/knowledge/local-embedding.ts`](../../src/core/knowledge/local-embedding.ts) | 本地 Embedding 引擎 — 基于 ONNX Runtime + 小型 BERT/MiniLM | 文件头 · getStatus |
| [`src/core/knowledge/note-manager.ts`](../../src/core/knowledge/note-manager.ts) | 笔记链接管理器 — WikiLinks 解析与双向链接同步 | 文件头 · parseWikiLinks |
| [`src/core/knowledge/pdf-extractor.ts`](../../src/core/knowledge/pdf-extractor.ts) | 笔记本式知识管理 — PDF 文本提取器（纯 TypeScript，零依赖） | 文件头 · extractPdfText |
| [`src/core/knowledge/ppt-chat.ts`](../../src/core/knowledge/ppt-chat.ts) | PPT 对话式修改 — 对标 oh-my-ppt 的对话修改功能 | 文件头 · chatModifySlide |
| [`src/core/knowledge/ppt-export-pptx.ts`](../../src/core/knowledge/ppt-export-pptx.ts) | PPTX 导出（图片型，OOXML）— 真实可打开的 .pptx | 文件头 · PPTX_SLIDE_WIDTH_EMU |
| [`src/core/knowledge/ppt-generator.ts`](../../src/core/knowledge/ppt-generator.ts) | PPT 幻灯片生成器 | 文件头 · generatePPTContent |
| [`src/core/knowledge/ppt-image.ts`](../../src/core/knowledge/ppt-image.ts) | PPT AI 生图与智能配图 | 文件头 · isImageGenAvailable |
| [`src/core/knowledge/ppt-math.ts`](../../src/core/knowledge/ppt-math.ts) | PPT 数学公式渲染 (P2-6) | 文件头 · renderMath |
| [`src/core/knowledge/ppt-notes.ts`](../../src/core/knowledge/ppt-notes.ts) | PPT 演讲稿生成 | 文件头 · generateSpeakerNotes |
| [`src/core/knowledge/ppt-skill-registry.ts`](../../src/core/knowledge/ppt-skill-registry.ts) | PPT 风格技能注册器 | 文件头 · registerOhMyPptSkills |
| [`src/core/knowledge/ppt-styles.ts`](../../src/core/knowledge/ppt-styles.ts) | PPT 风格系统 — 1:1 对标 oh-my-ppt 的 76 种风格 Skill | 文件头 · PPT_FONTS |
| [`src/core/knowledge/ppt-templates.ts`](../../src/core/knowledge/ppt-templates.ts) | PPT 模板库 (P2-5) | 文件头 · getTemplates |
| [`src/core/knowledge/ppt-types.ts`](../../src/core/knowledge/ppt-types.ts) | PPT 可视化编辑器 — 元素数据模型 | 文件头 · createElementId |
| [`src/core/knowledge/pptx-importer.ts`](../../src/core/knowledge/pptx-importer.ts) | PPTX 导入器 (P2-14) | 文件头 · importPPTX |
| [`src/core/knowledge/retriever.ts`](../../src/core/knowledge/retriever.ts) | 笔记本式知识管理 — 语义检索引擎 | 文件头 · setActiveSourceFilter |
| [`src/core/knowledge/skills/products/oh-my-ppt-chart/SKILL.md`](../../src/core/knowledge/skills/products/oh-my-ppt-chart/SKILL.md) | Oh My PPT Chart | 文档标题/描述 |
| [`src/core/knowledge/skills/products/oh-my-ppt-data-anim/SKILL.md`](../../src/core/knowledge/skills/products/oh-my-ppt-data-anim/SKILL.md) | Oh My PPT Data Anim | 文档标题/描述 |
| [`src/core/knowledge/skills/products/oh-my-ppt-layout/SKILL.md`](../../src/core/knowledge/skills/products/oh-my-ppt-layout/SKILL.md) | Oh My PPT Layout | 文档标题/描述 |
| [`src/core/knowledge/skills/products/oh-my-ppt-source-reading/SKILL.md`](../../src/core/knowledge/skills/products/oh-my-ppt-source-reading/SKILL.md) | Oh My PPT Source Reading | 文档标题/描述 |
| [`src/core/knowledge/skills/products/red-layout-skill/SKILL.md`](../../src/core/knowledge/skills/products/red-layout-skill/SKILL.md) | Red Layout Skill | 文档标题/描述 |
| [`src/core/knowledge/skills/products/square-1-1-layout-skill/SKILL.md`](../../src/core/knowledge/skills/products/square-1-1-layout-skill/SKILL.md) | Square 1:1 Layout Skill | 文档标题/描述 |
| [`src/core/knowledge/skills/products/standard-4-3-layout-skill/SKILL.md`](../../src/core/knowledge/skills/products/standard-4-3-layout-skill/SKILL.md) | Standard 4:3 Layout Skill | 文档标题/描述 |
| [`src/core/knowledge/skills/products/vertical-3-4-layout-skill/SKILL.md`](../../src/core/knowledge/skills/products/vertical-3-4-layout-skill/SKILL.md) | Vertical 3:4 Layout Skill | 文档标题/描述 |
| [`src/core/knowledge/skills/products/vertical-9-16-layout-skill/SKILL.md`](../../src/core/knowledge/skills/products/vertical-9-16-layout-skill/SKILL.md) | Vertical 9:16 Layout Skill | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/academic-paper/SKILL.md`](../../src/core/knowledge/skills/styles/academic-paper/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/amber-aurora/SKILL.md`](../../src/core/knowledge/skills/styles/amber-aurora/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/arctic-cool/SKILL.md`](../../src/core/knowledge/skills/styles/arctic-cool/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/aurora/SKILL.md`](../../src/core/knowledge/skills/styles/aurora/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/bauhaus/SKILL.md`](../../src/core/knowledge/skills/styles/bauhaus/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/blue-white-chart/SKILL.md`](../../src/core/knowledge/skills/styles/blue-white-chart/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/blueprint/SKILL.md`](../../src/core/knowledge/skills/styles/blueprint/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/burgundy-premium/SKILL.md`](../../src/core/knowledge/skills/styles/burgundy-premium/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/catppuccin-latte/SKILL.md`](../../src/core/knowledge/skills/styles/catppuccin-latte/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/catppuccin-mocha/SKILL.md`](../../src/core/knowledge/skills/styles/catppuccin-mocha/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/children-warm-orange/SKILL.md`](../../src/core/knowledge/skills/styles/children-warm-orange/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/chinese-cream-blossom/SKILL.md`](../../src/core/knowledge/skills/styles/chinese-cream-blossom/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/chinese-fresh-trio/SKILL.md`](../../src/core/knowledge/skills/styles/chinese-fresh-trio/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/chinese-ink-landscape/SKILL.md`](../../src/core/knowledge/skills/styles/chinese-ink-landscape/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/chinese-pastel-spring/SKILL.md`](../../src/core/knowledge/skills/styles/chinese-pastel-spring/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/chinese-porcelain-rose/SKILL.md`](../../src/core/knowledge/skills/styles/chinese-porcelain-rose/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/classic-duo-blue/SKILL.md`](../../src/core/knowledge/skills/styles/classic-duo-blue/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/cobalt-sunshine/SKILL.md`](../../src/core/knowledge/skills/styles/cobalt-sunshine/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/corporate-clean/SKILL.md`](../../src/core/knowledge/skills/styles/corporate-clean/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/cream-pastel/SKILL.md`](../../src/core/knowledge/skills/styles/cream-pastel/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/cyberpunk-neon/SKILL.md`](../../src/core/knowledge/skills/styles/cyberpunk-neon/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/dopamine-clash/SKILL.md`](../../src/core/knowledge/skills/styles/dopamine-clash/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/dracula/SKILL.md`](../../src/core/knowledge/skills/styles/dracula/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/dreamy-pink-gradient/SKILL.md`](../../src/core/knowledge/skills/styles/dreamy-pink-gradient/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/dreamy-romance/SKILL.md`](../../src/core/knowledge/skills/styles/dreamy-romance/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/editorial-serif/SKILL.md`](../../src/core/knowledge/skills/styles/editorial-serif/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/engineering-whiteprint/SKILL.md`](../../src/core/knowledge/skills/styles/engineering-whiteprint/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/glassmorphism/SKILL.md`](../../src/core/knowledge/skills/styles/glassmorphism/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/gold-ivory/SKILL.md`](../../src/core/knowledge/skills/styles/gold-ivory/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/gradient-cosmic/SKILL.md`](../../src/core/knowledge/skills/styles/gradient-cosmic/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/gruvbox-dark/SKILL.md`](../../src/core/knowledge/skills/styles/gruvbox-dark/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/hand-drawn-autumn/SKILL.md`](../../src/core/knowledge/skills/styles/hand-drawn-autumn/SKILL.md) | 手绘秋日旅行手账 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/handdrawn-watercolor/SKILL.md`](../../src/core/knowledge/skills/styles/handdrawn-watercolor/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/healing-color-card/SKILL.md`](../../src/core/knowledge/skills/styles/healing-color-card/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/indigo-lotus/SKILL.md`](../../src/core/knowledge/skills/styles/indigo-lotus/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/industrial-kaizen/SKILL.md`](../../src/core/knowledge/skills/styles/industrial-kaizen/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/ink-wash-jiangnan/SKILL.md`](../../src/core/knowledge/skills/styles/ink-wash-jiangnan/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/japanese-minimal/SKILL.md`](../../src/core/knowledge/skills/styles/japanese-minimal/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/macaron-mist/SKILL.md`](../../src/core/knowledge/skills/styles/macaron-mist/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/magazine-bold/SKILL.md`](../../src/core/knowledge/skills/styles/magazine-bold/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/memphis-pop/SKILL.md`](../../src/core/knowledge/skills/styles/memphis-pop/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/midcentury/SKILL.md`](../../src/core/knowledge/skills/styles/midcentury/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/minimal-white/SKILL.md`](../../src/core/knowledge/skills/styles/minimal-white/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/mint-fresh/SKILL.md`](../../src/core/knowledge/skills/styles/mint-fresh/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/mountain-green-literary/SKILL.md`](../../src/core/knowledge/skills/styles/mountain-green-literary/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/neo-brutalism/SKILL.md`](../../src/core/knowledge/skills/styles/neo-brutalism/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/neon-haze/SKILL.md`](../../src/core/knowledge/skills/styles/neon-haze/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/news-broadcast/SKILL.md`](../../src/core/knowledge/skills/styles/news-broadcast/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/nord/SKILL.md`](../../src/core/knowledge/skills/styles/nord/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/olive-elegant/SKILL.md`](../../src/core/knowledge/skills/styles/olive-elegant/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/orange-sea/SKILL.md`](../../src/core/knowledge/skills/styles/orange-sea/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/oriental-poetic-illustration/SKILL.md`](../../src/core/knowledge/skills/styles/oriental-poetic-illustration/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/palace-ink-red/SKILL.md`](../../src/core/knowledge/skills/styles/palace-ink-red/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/pitch-deck-vc/SKILL.md`](../../src/core/knowledge/skills/styles/pitch-deck-vc/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/premium-color-blocking/SKILL.md`](../../src/core/knowledge/skills/styles/premium-color-blocking/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/rainbow-gradient/SKILL.md`](../../src/core/knowledge/skills/styles/rainbow-gradient/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/retro-tv/SKILL.md`](../../src/core/knowledge/skills/styles/retro-tv/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/rose-pine/SKILL.md`](../../src/core/knowledge/skills/styles/rose-pine/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/sakura-soft-healing/SKILL.md`](../../src/core/knowledge/skills/styles/sakura-soft-healing/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/sharp-mono/SKILL.md`](../../src/core/knowledge/skills/styles/sharp-mono/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/soft-pastel/SKILL.md`](../../src/core/knowledge/skills/styles/soft-pastel/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/solarized-light/SKILL.md`](../../src/core/knowledge/skills/styles/solarized-light/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/song-rain-poetic/SKILL.md`](../../src/core/knowledge/skills/styles/song-rain-poetic/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/splash-abstract/SKILL.md`](../../src/core/knowledge/skills/styles/splash-abstract/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/starlight-fireworks/SKILL.md`](../../src/core/knowledge/skills/styles/starlight-fireworks/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/starry-dust/SKILL.md`](../../src/core/knowledge/skills/styles/starry-dust/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/summer-warm-color/SKILL.md`](../../src/core/knowledge/skills/styles/summer-warm-color/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/sunset-warm/SKILL.md`](../../src/core/knowledge/skills/styles/sunset-warm/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/swiss-grid/SKILL.md`](../../src/core/knowledge/skills/styles/swiss-grid/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/terminal-green/SKILL.md`](../../src/core/knowledge/skills/styles/terminal-green/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/tokyo-night/SKILL.md`](../../src/core/knowledge/skills/styles/tokyo-night/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/vaporwave/SKILL.md`](../../src/core/knowledge/skills/styles/vaporwave/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/xiaohongshu-white/SKILL.md`](../../src/core/knowledge/skills/styles/xiaohongshu-white/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/skills/styles/y2k-chrome/SKILL.md`](../../src/core/knowledge/skills/styles/y2k-chrome/SKILL.md) | 配色 | 文档标题/描述 |
| [`src/core/knowledge/storage.ts`](../../src/core/knowledge/storage.ts) | 笔记本式知识管理 — SQLite CRUD 存储层 | 文件头 · chunkMirrorLastSeenReadyForDiagnostics |
| [`src/core/knowledge/study-path.ts`](../../src/core/knowledge/study-path.ts) | 学习路径生成器 — 基于知识图谱的拓扑排序 | 文件头 · generateStudyPath |
| [`src/core/knowledge/types.ts`](../../src/core/knowledge/types.ts) | 笔记本式知识管理 — 类型定义 | 文件头 · DEFAULT_CONFIG |
| [`src/core/llm/agent-message-queue.ts`](../../src/core/llm/agent-message-queue.ts) | AgentMessageQueue — Async Agent→Agent message passing | 文件头 · onAgentMessage |
| [`src/core/llm/agentic-loop.ts`](../../src/core/llm/agentic-loop.ts) | 驱动模型迭代、工具执行、上下文压缩与收尾 | 入口：AgenticLoop |
| [`src/core/llm/aicodewith-prices.ts`](../../src/core/llm/aicodewith-prices.ts) | AI Code With 模型参考价（USD / 1M tokens）。 | 文件头 · AICODEWITH_MODEL_COSTS |
| [`src/core/llm/aicodewith-protocols.ts`](../../src/core/llm/aicodewith-protocols.ts) | AI Code With 的三套协议适配（只服务 AICodeWithProvider ）。 | 文件头 · classifyAICodeWithModel |
| [`src/core/llm/artifact-tracker.ts`](../../src/core/llm/artifact-tracker.ts) | 「这次调用算不算产出了交付物」的证据分级（第 83 波） | 文件头 · ArtifactTracker |
| [`src/core/llm/attachment-formatter.ts`](../../src/core/llm/attachment-formatter.ts) | Attachment Formatter — Wegent-style inline preview + on-demand tool. | 文件头 · formatAttachmentsInline |
| [`src/core/llm/attachment-sync.ts`](../../src/core/llm/attachment-sync.ts) | Attachment Sync Service — 上传附件时同步到项目工作目录的 .attachments/ 子目录。 | 文件头 · syncAttachmentToWorkspace |
| [`src/core/llm/background-job-notices.ts`](../../src/core/llm/background-job-notices.ts) | 后台任务 完成通知 （P1-3）—— 后台干完活要主动告诉模型，而不是等它轮询。 | 文件头 · PREVIEW_MAX_CHARS |
| [`src/core/llm/cache-percent.ts`](../../src/core/llm/cache-percent.ts) | 缓存命中率显示格式（对标 dsh token-meter/turn-usage token-format）。 | 文件头 · formatCacheHitPercent |
| [`src/core/llm/capability-detector.ts`](../../src/core/llm/capability-detector.ts) | 模型能力检测系统 | 文件头 · checkFeatureAvailability |
| [`src/core/llm/catalog-health.ts`](../../src/core/llm/catalog-health.ts) | 内置目录条目的 实证健康状态 （第 81 波） | 文件头 · getCatalogHealth |
| [`src/core/llm/change-scope.ts`](../../src/core/llm/change-scope.ts) | 改动范围 / 交付物分类（第 187 波；2026-12-11 WS1 重写）。 | 文件头 · classifyChangePath |
| [`src/core/llm/collaboration-routing.ts`](../../src/core/llm/collaboration-routing.ts) | 协作方式路由（场景 → 工具）—— 让「有这些工具」变成「该用的时候会用」。 | 文件头 · detectCollaborationRoutes |
| [`src/core/llm/compaction-budget.ts`](../../src/core/llm/compaction-budget.ts) | 压缩保留集的 预算规划 （第 83 波） | 文件头 · planCompactionKeep |
| [`src/core/llm/compaction-control.ts`](../../src/core/llm/compaction-control.ts) | Compaction Control — 压缩精度控制 + 崩溃修复 | 文件头 · acquireCompactionLock |
| [`src/core/llm/completion-guards.ts`](../../src/core/llm/completion-guards.ts) | 收尾守卫的 纯判定 （第 162 波 ✓）—— 与回路解耦，便于单测与变异 ✓。 | 文件头 · shouldNudgeRevertedWork |
| [`src/core/llm/concurrency-policy.ts`](../../src/core/llm/concurrency-policy.ts) | 工具并发安全名单 —— 唯一权威来源 。 | 文件头 · CONCURRENCY_SAFE_TOOL_IDS |
| [`src/core/llm/context-fold.ts`](../../src/core/llm/context-fold.ts) | 上下文折叠（无 LLM 的紧凑摘要）— 修复 token 浪费根因之一。 | 文件头 · FOLD_PREFIX |
| [`src/core/llm/context-visibility.ts`](../../src/core/llm/context-visibility.ts) | 「这一轮到底丢了什么上下文」的 可见通道 （第 122 轮 B 项）。 | 文件头 · recordContextDrop |
| [`src/core/llm/context-window.ts`](../../src/core/llm/context-window.ts) | 模型上下文的 有界窗口 ：从最新一条往回分页读，按字符预算停。 | 文件头 · CONTEXT_WINDOW_CHAR_BUDGET |
| [`src/core/llm/cookbook.ts`](../../src/core/llm/cookbook.ts) | Cookbook Extension Guide — 扩展指南 | 文件头 · NewToolGuide |
| [`src/core/llm/cost-tracker.ts`](../../src/core/llm/cost-tracker.ts) | 提供接口：pickCostRates、CostTracker、getCostTracker | 导出 |
| [`src/core/llm/custom-models.ts`](../../src/core/llm/custom-models.ts) | 自定义模型（手动添加）—— 服务器模型列表之外的内测/测试模型。 | 文件头 · getCustomModels |
| [`src/core/llm/deferred-activation.ts`](../../src/core/llm/deferred-activation.ts) | 延迟工具（deferred）的 运行期激活 —— Bug 1 的修复核心。 | 文件头 · DEFERRED_ACTIVATION_LIMIT |
| [`src/core/llm/document-sync-gate.ts`](../../src/core/llm/document-sync-gate.ts) | 文档同步硬闸的 纯判定 （C06 边界②；25 §P2 抽出来供回放/评测复用）。 | 文件头 · DEFAULT_DOCUMENT_SYNC_MAX_BLOCKS |
| [`src/core/llm/dynamic-plugin-tools.ts`](../../src/core/llm/dynamic-plugin-tools.ts) | D3: Dynamic Plugin Tools — cordis_define/inspect/run/stop/undefine | 文件头 · createCordisDefineTool |
| [`src/core/llm/edit-matchers.ts`](../../src/core/llm/edit-matchers.ts) | edit / multi_edit 的字符串匹配与替换工具函数。 | 文件头 · replaceLiteral |
| [`src/core/llm/engine-access.ts`](../../src/core/llm/engine-access.ts) | LLM 引擎的唯一"动态取用"入口（叶子门面）。 | 文件头 · getLLMEngine |
| [`src/core/llm/event-system-strict.ts`](../../src/core/llm/event-system-strict.ts) | Package Invariants + Event System Strictification | 文件头 · checkPackageInvariants |
| [`src/core/llm/feedback.ts`](../../src/core/llm/feedback.ts) | Feedback — 反馈机制 | 文件头 · recordSessionFeedback |
| [`src/core/llm/finish-reason.ts`](../../src/core/llm/finish-reason.ts) | ★ 第 184 波（审计修复）： 供应商的 finish_reason 必须原样传下去 （只做必要的归一）。 | 文件头 · mapFinishReason |
| [`src/core/llm/fs-observation.ts`](../../src/core/llm/fs-observation.ts) | fs-observation-policy ： 读后写 与 版本比对（CAS） （第 95 波）。 | 文件头 · decideWriteIntent |
| [`src/core/llm/guidance-display.ts`](../../src/core/llm/guidance-display.ts) | 「运行中追加」（mid-turn guidance）的 显示口径 的唯一实现。 | 文件头 · isMidTurnGuidance |
| [`src/core/llm/guidance-queue.ts`](../../src/core/llm/guidance-queue.ts) | In-memory FIFO guidance queue for mid-turn message injection. | 文件头 · GuidanceQueue |
| [`src/core/llm/idle-tracker.ts`](../../src/core/llm/idle-tracker.ts) | Adaptive Idle Tracker — 非硬超时的流式保活机制 | 文件头 · createIdleTracker |
| [`src/core/llm/index.ts`](../../src/core/llm/index.ts) | 组装模型、工具、提示与会话循环 | 入口：LLMEngine |
| [`src/core/llm/input-args.ts`](../../src/core/llm/input-args.ts) | 工具 入参 的校验与安全取值。 | 文件头 · validateToolArgs |
| [`src/core/llm/loop-guard.ts`](../../src/core/llm/loop-guard.ts) | 重复工具调用守卫（第 62 波）—— 「把十几分钟的原地打转，压缩成几次就喊停」。 | 文件头 · DEFAULT_GUARD_LIMITS |
| [`src/core/llm/loop-stop-log.ts`](../../src/core/llm/loop-stop-log.ts) | 循环停止原因的结构化记录（第 65 波，L4）。 | 文件头 · recordLoopStop |
| [`src/core/llm/micro-compact.ts`](../../src/core/llm/micro-compact.ts) | Micro-Compact — Selective tool result replacement | 文件头 · microCompact |
| [`src/core/llm/model-capabilities.ts`](../../src/core/llm/model-capabilities.ts) | 模型能力的 唯一真源 （视觉/工具/流式等）。 | 文件头 · lookupModelCapabilities |
| [`src/core/llm/model-catalog.ts`](../../src/core/llm/model-catalog.ts) | 内置模型目录 + 合并规则（第 74 波） | 文件头 · BUILTIN_MODEL_CATALOG |
| [`src/core/llm/model-modality.ts`](../../src/core/llm/model-modality.ts) | 模型选择器的 统一模态文案 （唯一口径）。 | 文件头 · modelModalityLabel |
| [`src/core/llm/model-output-limit.ts`](../../src/core/llm/model-output-limit.ts) | 输出上限的唯一口径。 | 文件头 · normalizeMaxOutputTokens |
| [`src/core/llm/model-profile.ts`](../../src/core/llm/model-profile.ts) | M1: Model Profile System | 文件头 · ModelProfileManager |
| [`src/core/llm/model-selection.ts`](../../src/core/llm/model-selection.ts) | 从「当前设置 + 已登记的供应商」算出这次该用哪个模型 / 哪个供应商（纯计算）。 | 文件头 · resolveModelSelection |
| [`src/core/llm/multimodal.ts`](../../src/core/llm/multimodal.ts) | 多模态扩展模块 (Phase 4) | 文件头 · getMultimodalSettings |
| [`src/core/llm/needs-you-queue.ts`](../../src/core/llm/needs-you-queue.ts) | NeedsYouQueue — Agent→Human direction queue (reverse GuidanceQueue) | 文件头 · onNeedsYou |
| [`src/core/llm/observation-cache.ts`](../../src/core/llm/observation-cache.ts) | 只读搜索观察缓存（第 186 波）。 | 文件头 · ObservationCache |
| [`src/core/llm/ollama-provider.ts`](../../src/core/llm/ollama-provider.ts) | P3-31: Ollama Provider — 离线本地 LLM | 文件头 · OllamaProvider |
| [`src/core/llm/output-parser.ts`](../../src/core/llm/output-parser.ts) | 健壮的 LLM 输出解析工具 | 文件头 · escapeRawControlCharsInStrings |
| [`src/core/llm/output-value.ts`](../../src/core/llm/output-value.ts) | 工具 结果值 的校验与渲染 —— 让 outputSchema 真正生效。 | 文件头 · checkSchema |
| [`src/core/llm/pending-persistence.ts`](../../src/core/llm/pending-persistence.ts) | 待处理队列的持久化底座（needs_you / agent_messages）。 | 文件头 · isPendingPersistenceAvailable |
| [`src/core/llm/plan-utils.ts`](../../src/core/llm/plan-utils.ts) | 计划步骤工具函数（对标 dsh-desktop 客户端 todo_write 的"语义步骤 + 动态插入"模式）。 | 文件头 · MAX_PLAN_STEPS |
| [`src/core/llm/postmortem.ts`](../../src/core/llm/postmortem.ts) | Postmortem Mechanism — 事后复盘机制 | 文件头 · generatePostmortem |
| [`src/core/llm/prefix-freeze.ts`](../../src/core/llm/prefix-freeze.ts) | 压缩窗口内的前缀目录冻结（Prefix Freeze 的 Codem 版本）。 | 文件头 · contextWindowKeyOf |
| [`src/core/llm/prompt-cache.ts`](../../src/core/llm/prompt-cache.ts) | Anthropic Messages 的 提示缓存断点 （ cache_control: { type: "ephemeral" } ）—— | 文件头 · DEFAULT_PROMPT_CACHE |
| [`src/core/llm/provider-errors.ts`](../../src/core/llm/provider-errors.ts) | Provider 错误的 语义识别 （第 69 波）。 | 文件头 · isContextOverflowError |
| [`src/core/llm/provider.ts`](../../src/core/llm/provider.ts) | 处理兼容模型请求、重试与流式响应 | 入口：OpenAICompatibleProvider |
| [`src/core/llm/reasoning-effort.ts`](../../src/core/llm/reasoning-effort.ts) | ★ 第 184 波（G10）： 按模型族钳制思考档位 （对标 Pi v1.1.0）。 | 文件头 · isGptOssFamily |
| [`src/core/llm/red-fingerprint.ts`](../../src/core/llm/red-fingerprint.ts) | 红判据指纹（第 186 波 · 长尾收敛）。 | 文件头 · DEFAULT_RED_FINGERPRINT_LIMITS |
| [`src/core/llm/repeat-tool-reminder.ts`](../../src/core/llm/repeat-tool-reminder.ts) | RepeatToolReminder — 循环防护中间件 | 文件头 · RepeatToolReminderMiddleware |
| [`src/core/llm/replay-adapter.ts`](../../src/core/llm/replay-adapter.ts) | LLM Replay Adapter | 文件头 · ReplayAdapter |
| [`src/core/llm/request-context.ts`](../../src/core/llm/request-context.ts) | 最近一次真实模型请求的上下文快照。 | 文件头 · messageSetFingerprint |
| [`src/core/llm/request-header.ts`](../../src/core/llm/request-header.ts) | Request Header Reconstruction — 请求头重建 | 文件头 · computeHeaderFingerprint |
| [`src/core/llm/request-image-budget.ts`](../../src/core/llm/request-image-budget.ts) | Request-time image payload budget. | 文件头 · applyRequestImageBudget |
| [`src/core/llm/run-status-tracker.ts`](../../src/core/llm/run-status-tracker.ts) | RunStatusTracker — 运行状态追踪器 | 文件头 · createRunStatus |
| [`src/core/llm/runtime-invariants.ts`](../../src/core/llm/runtime-invariants.ts) | Runtime Invariants — 运行时不变量 | 文件头 · checkVisibleRecordedInvariant |
| [`src/core/llm/session.ts`](../../src/core/llm/session.ts) | Message V2 / Session 的 类型定义 （唯一存活的部分）。 | 文件头 · MessageV2 |
| [`src/core/llm/spill-policy.ts`](../../src/core/llm/spill-policy.ts) | SpillPolicy — 工具输出溢出策略 | 文件头 · SpillPolicyMiddleware |
| [`src/core/llm/stall-guard.ts`](../../src/core/llm/stall-guard.ts) | 计划停滞检测（第 65 波；判据在第 93 波被 治本修正 ）。 | 文件头 · DEFAULT_STALL_LIMITS |
| [`src/core/llm/stream-reveal.ts`](../../src/core/llm/stream-reveal.ts) | StreamAnimator — 流式文本逐字素揭示动画 | 文件头 · splitGraphemes |
| [`src/core/llm/streaming-executor.ts`](../../src/core/llm/streaming-executor.ts) | 提供接口：TOOL_TIMEOUT、TOOL_ABORTED_BEFORE_DISPATCH、StreamingToolExecutorImpl | 导出 |
| [`src/core/llm/subagent-settlement-wait.ts`](../../src/core/llm/subagent-settlement-wait.ts) | Wait for one child settlement, unless the owning agent turn is aborted. | 文件头 · waitForSettlementOrAbort |
| [`src/core/llm/surface-manager.ts`](../../src/core/llm/surface-manager.ts) | SurfaceManager — Surface 层管理 | 文件头 · SurfaceManager |
| [`src/core/llm/task-keyword-search.ts`](../../src/core/llm/task-keyword-search.ts) | 拿任务里的词搜仓库 + 给出测试文件命名分族 （第 98–114 波）。 | 文件头 · extractSearchTerms |
| [`src/core/llm/test-layers.ts`](../../src/core/llm/test-layers.ts) | D4: Test Layers — 测试分层框架 | 文件头 · shouldRunLayer |
| [`src/core/llm/test-regression.ts`](../../src/core/llm/test-regression.ts) | 回归判定 （第 46 波 ✓，治本 ✓ 不靠提示词 ✗）。 | 文件头 · regressionRedFiles |
| [`src/core/llm/time-context.ts`](../../src/core/llm/time-context.ts) | TimeContext — 时间上下文注入 | 文件头 · buildTimeContext |
| [`src/core/llm/token-prices.ts`](../../src/core/llm/token-prices.ts) | 群聊成本估算： 用户可配置的 token 价格表 | 文件头 · DEFAULT_TOKEN_PRICE_CURRENCY |
| [`src/core/llm/token-tracker.ts`](../../src/core/llm/token-tracker.ts) | TokenTracker — 令牌计量精度提升 | 文件头 · estimateTokens |
| [`src/core/llm/tool-args-guard.ts`](../../src/core/llm/tool-args-guard.ts) | 工具参数守卫（第 66 波）—— 「参数解析不出来时 不要执行 」这件事的单一落点。 | 文件头 · CONTENT_BEARING_TOOLS |
| [`src/core/llm/tool-contract.ts`](../../src/core/llm/tool-contract.ts) | 工具契约 —— 把「这个工具是什么」从 七组硬编码名单 里搬回工具自己身上。 | 文件头 · NO_TIMEOUT |
| [`src/core/llm/tool-diagnostics.ts`](../../src/core/llm/tool-diagnostics.ts) | 工具结果的 结构化诊断 （第 183 波，对标 Pi 的 ToolDiagnostic + &lt;harness&gt; 渲染）。 | 文件头 · truncatedDiagnostic |
| [`src/core/llm/tool-gates.ts`](../../src/core/llm/tool-gates.ts) | tool-gates — 进程内 SDK（ run_code / workflow ） 共用的权限闸门 。 | 文件头 · OVERWRITE_SIMILARITY_THRESHOLD |
| [`src/core/llm/tool-output-fold.ts`](../../src/core/llm/tool-output-fold.ts) | ## 工具输出折叠阶梯（用户提的机制，本轮落地） | 文件头 · FOLD_TRIGGER_RATIO |
| [`src/core/llm/tool-output-shapes.ts`](../../src/core/llm/tool-output-shapes.ts) | read / bash 的 结果形状 （第 122 轮 D 项）—— 把两个最高频工具接进结果契约。 | 文件头 · renderReadOutput |
| [`src/core/llm/tool-pairing.ts`](../../src/core/llm/tool-pairing.ts) | 工具调用/结果配对 —— 请求侧最后一道结构保证 （P0：折叠是否保持成对）。 | 文件头 · enforceToolPairing |
| [`src/core/llm/tool-pipeline.ts`](../../src/core/llm/tool-pipeline.ts) | Tool Pipeline — 5-Layer Waterfall Execution | 文件头 · ToolPipeline |
| [`src/core/llm/tool-policy.ts`](../../src/core/llm/tool-policy.ts) | 会话级工具策略（进程内）。 | 文件头 · setSessionDisabledTools |
| [`src/core/llm/tool-renderer.ts`](../../src/core/llm/tool-renderer.ts) | 提供接口：DefaultToolRenderer、ToolRenderRegistry、getToolRenderRegistry | 导出 |
| [`src/core/llm/tool-result-status.ts`](../../src/core/llm/tool-result-status.ts) | 工具结果状态判定 —— 「把失败写在 output 里」不等于成功。 | 文件头 · classifyToolResult |
| [`src/core/llm/tool-result-storage.ts`](../../src/core/llm/tool-result-storage.ts) | Tool Result Disk Persistence | 文件头 · DEFAULT_MAX_RESULT_SIZE_CHARS |
| [`src/core/llm/tools.ts`](../../src/core/llm/tools.ts) | 定义工具接口、注册表和内置工具 | 入口：ToolRegistry |
| [`src/core/llm/tools/ask-clarification.ts`](../../src/core/llm/tools/ask-clarification.ts) | ask_clarification 工具 — AI 向用户提出结构化问题（单选/多选/文本）。 | 文件头 · createClarificationTool |
| [`src/core/llm/tools/browser-automate.ts`](../../src/core/llm/tools/browser-automate.ts) | browser_automate 工具 — 使用 Playwright 进行浏览器自动化。 | 文件头 · createBrowserAutomateTool |
| [`src/core/llm/tools/codegraph-tool.ts`](../../src/core/llm/tools/codegraph-tool.ts) | CodeGraph MCP 工具接入（defer 按需加载，对齐 lsp/defer 机制） | 文件头 · mcpResultToText |
| [`src/core/llm/tools/deepseek-web.ts`](../../src/core/llm/tools/deepseek-web.ts) | DeepSeek Search / Fetch —— 官方「联网工具」接口的接入层。 | 文件头 · DEEPSEEK_DEFAULT_SEARCH_COUNT |
| [`src/core/llm/tools/document-tools.ts`](../../src/core/llm/tools/document-tools.ts) | 文档索引工具（ADR-0008 §10）： doc_outline / doc_search / doc_read / doc_status / | 文件头 · withDocOutputValue |
| [`src/core/llm/tools/dsh-cua-tool.ts`](../../src/core/llm/tools/dsh-cua-tool.ts) | DSH Computer Use (Next) MCP 工具接入。 | 文件头 · createDshCuaTool |
| [`src/core/llm/tools/exit-plan-mode.ts`](../../src/core/llm/tools/exit-plan-mode.ts) | exit_plan_mode 工具 — Plan Mode 退出审批 | 文件头 · setPlanApprovalCallback |
| [`src/core/llm/tools/fact-check.ts`](../../src/core/llm/tools/fact-check.ts) | fact_check 工具 — 对 AI 回复进行事实核查，返回修正建议。 | 文件头 · CORRECTION_MODEL_SETTING_KEY |
| [`src/core/llm/tools/figma-fetch.ts`](../../src/core/llm/tools/figma-fetch.ts) | figma_fetch 工具 — 从 Figma 获取设计稿数据。 | 文件头 · createFigmaFetchTool |
| [`src/core/llm/tools/generate-ppt.ts`](../../src/core/llm/tools/generate-ppt.ts) | generate_ppt 工具 — LLM 在笔记本对话中调用 PPT 生成功能 | 文件头 · createGeneratePPTTool |
| [`src/core/llm/tools/github-tool.ts`](../../src/core/llm/tools/github-tool.ts) | github_tool 工具 — GitHub API 集成。 | 文件头 · createGitHubTool |
| [`src/core/llm/tools/goal-tools.ts`](../../src/core/llm/tools/goal-tools.ts) | P2-12: Goal Tools — create_goal / get_goal / update_goal | 文件头 · createGoalTools |
| [`src/core/llm/tools/job-tools.ts`](../../src/core/llm/tools/job-tools.ts) | P2-19/20: Job Tools — job_list / job_output / job_kill | 文件头 · createJobTools |
| [`src/core/llm/tools/load-skill.ts`](../../src/core/llm/tools/load-skill.ts) | load_skill 工具 — LLM 按需加载技能 prompt。 | 文件头 · consumePendingSkillPrompts |
| [`src/core/llm/tools/lsp-tool.ts`](../../src/core/llm/tools/lsp-tool.ts) | LSP Tool — Language Server Protocol 风格的代码导航工具 | 文件头 · createLSPTool |
| [`src/core/llm/tools/mcp-resources-sync.ts`](../../src/core/llm/tools/mcp-resources-sync.ts) | 第 183 波：把 MCP resources 三件套 按能力接进共享工具表。 | 文件头 · MCP_RESOURCE_TOOL_IDS |
| [`src/core/llm/tools/mcp-resources-tool.ts`](../../src/core/llm/tools/mcp-resources-tool.ts) | 第 183 波：MCP resources 三件套（对标 Pi 的同名工具，命名对齐 Codex / opencode）。 | 文件头 · createListMcpResourcesTool |
| [`src/core/llm/tools/memory-tools.ts`](../../src/core/llm/tools/memory-tools.ts) | 记忆检索工具（P0-1 / D4 / 24 §0.1–§0.4）： memory_search + memory_read 。 | 文件头 · createMemorySearchTool |
| [`src/core/llm/tools/note-operations.ts`](../../src/core/llm/tools/note-operations.ts) | 笔记操作工具 — AI 在笔记本模式下创建、编辑、链接、删除笔记 | 文件头 · createCreateNoteTool |
| [`src/core/llm/tools/notes-tools.ts`](../../src/core/llm/tools/notes-tools.ts) | Thread Notes 工具（24 号文 P1-1 / 25 号文 P0-3 / 24 §9.4）： | 文件头 · createNotesTools |
| [`src/core/llm/tools/present.ts`](../../src/core/llm/tools/present.ts) | present — 把本轮最终交付物显式交给用户（对标 DSH 的 present 工具）。 | 文件头 · MAX_PRESENT_FILES |
| [`src/core/llm/tools/project-report.ts`](../../src/core/llm/tools/project-report.ts) | project_report —— 让 thread 用 契约 JSON 向项目协调者汇报。 | 文件头 · createProjectReportTool |
| [`src/core/llm/tools/read-attachment.ts`](../../src/core/llm/tools/read-attachment.ts) | read_attachment 工具 — LLM 按需读取用户上传的附件内容。 | 文件头 · createReadAttachmentTool |
| [`src/core/llm/tools/run-code.ts`](../../src/core/llm/tools/run-code.ts) | run_code 工具 — 脚本执行（ QuickJS/WASM 沙箱 ，不经 eval） | 文件头 · __setScriptRunnerForTests |
| [`src/core/llm/tools/search-notebook.ts`](../../src/core/llm/tools/search-notebook.ts) | search_notebook 工具 — LLM 在笔记本模式下主动检索知识库内容。 | 文件头 · createSearchNotebookTool |
| [`src/core/llm/tools/session-search.ts`](../../src/core/llm/tools/session-search.ts) | session_search 工具 — 历史会话全文搜索 | 文件头 · createSessionSearchTool |
| [`src/core/llm/tools/show-todo.ts`](../../src/core/llm/tools/show-todo.ts) | show_todo 工具 — 展示 Todo 列表给用户，支持完成/进行中/待办状态。 | 文件头 · createShowTodoTool |
| [`src/core/llm/tools/subagent-tools.ts`](../../src/core/llm/tools/subagent-tools.ts) | 子智能体工具集 — 完全对标 DSH 的工具包结构： | 文件头 · setSubagentRuntime |
| [`src/core/llm/tools/terminal-key-handler.ts`](../../src/core/llm/tools/terminal-key-handler.ts) | 终端键位处理（纯函数，可测试） | 文件头 · handleTerminalKeyEvent |
| [`src/core/llm/tools/terminal-tools.ts`](../../src/core/llm/tools/terminal-tools.ts) | Terminal LLM 工具组 (对标 DeepSeek Harness dsh-tool-terminal) | 文件头 · createTerminalOpenTool |
| [`src/core/llm/tools/thread-history.ts`](../../src/core/llm/tools/thread-history.ts) | Thread History 工具（P0-2 / D1 / D11）： thread_history_search / thread_history_read / | 文件头 · createThreadHistorySearchTool |
| [`src/core/llm/tools/tool-search.ts`](../../src/core/llm/tools/tool-search.ts) | Tool Search — P0-2 延迟加载的配套工具 | 文件头 · createToolSearchTool |
| [`src/core/llm/tools/web-search.ts`](../../src/core/llm/tools/web-search.ts) | web_search 工具 — LLM 搜索网页获取信息。 | 文件头 · createWebSearchTool |
| [`src/core/llm/tools/zvec-tool.ts`](../../src/core/llm/tools/zvec-tool.ts) | zvec-grep（zg）MCP 工具同步 —— 仿 codegraph 模式，但直接可用（非 defer）。 | 文件头 · ZVEC_MCP_SERVER_NAME |
| [`src/core/llm/turn-outcome.ts`](../../src/core/llm/turn-outcome.ts) | 一轮（turn）结束后的 呈现决策 —— 从 App.tsx 的 case "end" 里抽出来的纯函数。 | 文件头 · describeTurnOutcome |
| [`src/core/llm/type-safety.ts`](../../src/core/llm/type-safety.ts) | Type Safety Enhancements — 类型安全增强 | 文件头 · assertNever |
| [`src/core/llm/types.ts`](../../src/core/llm/types.ts) | 提供接口：ProviderConfig、ApiProtocol、ServerModelInfo | 导出 |
| [`src/core/llm/usage-label.ts`](../../src/core/llm/usage-label.ts) | 成本历史里的「调用类型」标签（压缩调用必须能被人看出来）。 | 文件头 · usageKindLabel |
| [`src/core/llm/usage-normalize.ts`](../../src/core/llm/usage-normalize.ts) | LLM usage 归一化（缓存字段精确口径） | 文件头 · parseProviderUsage |
| [`src/core/llm/vision-proxy.ts`](../../src/core/llm/vision-proxy.ts) | Vision Proxy — 视觉代理模块 | 文件头 · VisionProxy |
| [`src/core/llm/weilai-transport.ts`](../../src/core/llm/weilai-transport.ts) | Weilai API fetch transport. | 文件头 · isWeilaiApiUrl |
| [`src/core/llm/weilaiapi-catalog.ts`](../../src/core/llm/weilaiapi-catalog.ts) | Weilai API (weilaiapi.xyz) model metadata. | 文件头 · WEILAIAPI_MODEL_METADATA |
| [`src/core/llm/workflow-engine.ts`](../../src/core/llm/workflow-engine.ts) | Workflow Engine — JavaScript 工作流编排 | 文件头 · createWorkflowTool |
| [`src/core/mcp/dsh-cua.ts`](../../src/core/mcp/dsh-cua.ts) | DSH Computer Use (Next) 的内置 MCP 接入（自包含，不依赖用户安装 DSH）。 | 文件头 · DSH_CUA_SERVER_NAME |
| [`src/core/mcp/index.ts`](../../src/core/mcp/index.ts) | 提供接口：MCPClient、MCPRegistry、getMCPRegistry | 导出 |
| [`src/core/mcp/mcp-registry-catalog.ts`](../../src/core/mcp/mcp-registry-catalog.ts) | MCP Server Registry Catalog — 预设 MCP 服务器目录。 | 文件头 · CATEGORY_LABELS |
| [`src/core/mcp/mcp.ts`](../../src/core/mcp/mcp.ts) | 提供接口：MCPClient、MCPRegistry、CODEGRAPH_SERVER_NAME | 导出 |
| [`src/core/memory/auto-consolidation.ts`](../../src/core/memory/auto-consolidation.ts) | 自动记忆整合（consolidation）的 空闲批次服务 （25 号文 P2；默认关）。 | 文件头 · scheduleAutoConsolidation |
| [`src/core/memory/candidate-merge.ts`](../../src/core/memory/candidate-merge.ts) | 自动提取候选的 入队前同主题合并 （第 229 波）。 | 文件头 · CANDIDATE_MERGE_MAX_CONTENT_CHARS |
| [`src/core/memory/checkup.ts`](../../src/core/memory/checkup.ts) | 记忆体检（Memory Checkup）—— 「设置 → 记忆体检」视图的 数据层 。 | 文件头 · buildOwnershipIndexFrom |
| [`src/core/memory/embedding.ts`](../../src/core/memory/embedding.ts) | 可选 embedding 的 重排支撑 （24 §P2「记忆摘要/索引缓存」之外的「可选向量/混合检索」）。 | 文件头 · setMemoryEmbedder |
| [`src/core/memory/extraction-batcher.ts`](../../src/core/memory/extraction-batcher.ts) | 记忆提取的 空闲批次调度器 （24 号文 §P0-3：不要每回合立即跑）。 | 文件头 · normalizeExtractionIdleDelay |
| [`src/core/memory/extraction-cursor.ts`](../../src/core/memory/extraction-cursor.ts) | 记忆提取的 水位游标 （24 号文 §P0-3：水位按事件 id / epoch 持久化，不再按可见消息长度）。 | 文件头 · memoryExtractionWatermarkKey |
| [`src/core/memory/extraction-delay.ts`](../../src/core/memory/extraction-delay.ts) | 空闲批次延迟的 档位常量 （24 号文 §P0-3：「空闲/延迟批次（例如 30–120 秒）」）。 | 文件头 · EXTRACTION_IDLE_DELAY_MIN_MS |
| [`src/core/memory/extraction-sampling.ts`](../../src/core/memory/extraction-sampling.ts) | 记忆提取的 取样与预算 （24 号文 §P0-3 的剩余细项）。 | 文件头 · EXTRACTION_MAX_INPUT_BYTES |
| [`src/core/memory/index.ts`](../../src/core/memory/index.ts) | 提供接口：MemoryService、getMemoryService、projectIdFromCwd | 导出 |
| [`src/core/memory/memory-changed.ts`](../../src/core/memory/memory-changed.ts) | 「记忆域变了」的 唯一 通知出口（S4 / O-45）。 | 文件头 · notifyMemoryChanged |
| [`src/core/memory/memory-index.ts`](../../src/core/memory/memory-index.ts) | 跨启动的记忆索引缓存 （24 号文 P2 · 跨启动索引缓存）。 | 文件头 · MEMORY_INDEX_CACHE_KEY |
| [`src/core/memory/memory.ts`](../../src/core/memory/memory.ts) | 提供接口：MEMORY_AUTHORITY_NOTE、MEMORY_UNVERIFIED_NOTE、MEMORY_STABLE_HEADER | 导出 |
| [`src/core/memory/merge.ts`](../../src/core/memory/merge.ts) | 记忆的 并发写合并 （24 号文 P2 · 多客户端写冲突）。 | 文件头 · MEMORY_TOMBSTONE_MAX |
| [`src/core/memory/panel-scope.ts`](../../src/core/memory/panel-scope.ts) | 记忆面板 / 外壳角标的 作用域 （S4 / O-45）—— 全仓唯一一处。 | 文件头 · memoryPanelScope |
| [`src/core/memory/pending-backlog.ts`](../../src/core/memory/pending-backlog.ts) | 「待批准积压」的 总量闸门与超限处置策略 （第 229 波）。 | 文件头 · MEMORY_PENDING_BACKLOG_LIMIT |
| [`src/core/memory/similarity.ts`](../../src/core/memory/similarity.ts) | 记忆「像不像同一条」的 唯一判定处 （第 197 波）。 | 文件头 · MEMORY_DUPLICATE_THRESHOLD |
| [`src/core/memory/sync-bridge.ts`](../../src/core/memory/sync-bridge.ts) | 记忆的 跨设备同步桥 （25 号文 P2 · 多设备 Host 同步）。 | 文件头 · readLocalMemoryPayload |
| [`src/core/memory/team-memory.ts`](../../src/core/memory/team-memory.ts) | 团队记忆（25:668）：B 收口后不再有独立 Bot 产品层，团队记忆直接长在 | 文件头 · resolveTeamIdForSession |
| [`src/core/model-config.ts`](../../src/core/model-config.ts) | 模型配置公共模块 | 文件头 · MIMO_MODELS |
| [`src/core/nav-pins.ts`](../../src/core/nav-pins.ts) | nav-pins — 消息精选 pin（对标 dsh-navbar 的 📌 精选功能） | 文件头 · listPinnedIds |
| [`src/core/permission/approval-broker.ts`](../../src/core/permission/approval-broker.ts) | 审批代理（approval broker）—— 让 远端 （手机 / 微信 / 以后的中继）能回答"要权限吗"。 | 文件头 · APPROVAL_PREVIEW_MAX_CHARS |
| [`src/core/permission/bash-analyzer.ts`](../../src/core/permission/bash-analyzer.ts) | Bash Command Deep Security Analyzer | 文件头 · analyzeBashCommand |
| [`src/core/permission/index.ts`](../../src/core/permission/index.ts) | 提供接口：PermissionManager、PermissionEvaluator、getPermissionManager | 导出 |
| [`src/core/permission/permission.ts`](../../src/core/permission/permission.ts) | 提供接口：describeUserDenial、PermissionEvaluator、PermissionManager | 导出 |
| [`src/core/permission/security-mode.ts`](../../src/core/permission/security-mode.ts) | Security Mode — three-tier approval policy. | 文件头 · SECURITY_MODES |
| [`src/core/persona/persona.ts`](../../src/core/persona/persona.ts) | persona — 人设卡管理（B2：对标 EAC dsh-soul-md 的人设卡注入 + 管理 UI） | 文件头 · listPersonaCards |
| [`src/core/pet/index.ts`](../../src/core/pet/index.ts) | Pet Module — 桌面宠物系统。 | 文件头 · ALL_PET_STATES |
| [`src/core/pet/pet-animation-utils.ts`](../../src/core/pet/pet-animation-utils.ts) | pet-animation-utils.ts — 宠物动画查找的纯函数。 | 文件头 · getAnimationForState |
| [`src/core/pet/pet-manager.ts`](../../src/core/pet/pet-manager.ts) | PetManager — 宠物包安装/卸载/列表管理。 | 文件头 · getPetSettings |
| [`src/core/pet/pet-market-client.ts`](../../src/core/pet/pet-market-client.ts) | PetMarketClient — 宠物市场客户端。 | 文件头 · listMarketPets |
| [`src/core/pet/pet-store.ts`](../../src/core/pet/pet-store.ts) | PetStore — 宠物运行时状态管理。 | 文件头 · usePetStore |
| [`src/core/pet/pet-types.ts`](../../src/core/pet/pet-types.ts) | PetTypes — 宠物系统的核心类型定义。 | 文件头 · ALL_PET_STATES |
| [`src/core/plugin-loader/builtin-registry.ts`](../../src/core/plugin-loader/builtin-registry.ts) | 内置插件注册 — 将所有 Codem 内置插件注册到 PluginLoader。 | 文件头 · registerBuiltinPlugins |
| [`src/core/plugin-loader/dependency-graph.ts`](../../src/core/plugin-loader/dependency-graph.ts) | PluginDependencyGraph — 插件依赖图引擎。 | 文件头 · RISK_LEVEL_CONFIG |
| [`src/core/plugin-loader/index.ts`](../../src/core/plugin-loader/index.ts) | Codem Plugin Loader — 插件加载器。 | 文件头 · builtinPlugins |
| [`src/core/plugin-loader/plugin-manager-service.ts`](../../src/core/plugin-loader/plugin-manager-service.ts) | PluginManagerService — 插件开关管理服务。 | 文件头 · PluginManagerService |
| [`src/core/plugin-loader/yaml-loader.ts`](../../src/core/plugin-loader/yaml-loader.ts) | YAML 配置加载器 — 对标 DSH cordis.patch.yml 的声明式插件配置。 | 文件头 · unregisterActiveFiber |
| [`src/core/plugin-market/dsh-market-catalog.ts`](../../src/core/plugin-market/dsh-market-catalog.ts) | dsh 插件市场目录（对标 dsh-desktop / deepseek-harness 插件生态）。 | 文件头 · DSH_MARKET_CATALOG |
| [`src/core/plugin-market/external-dsh-plugins.ts`](../../src/core/plugin-market/external-dsh-plugins.ts) | 外部 DSH 插件（当前以 dsh-ops 为真实用例）的「已安装 / 检查更新 / 升级」。 | 文件头 · homeFromAppData |
| [`src/core/portable-node/index.ts`](../../src/core/portable-node/index.ts) | 便携版 Node 的 唯一实现 （第 202 波）。 | 文件头 · findPortableNode |
| [`src/core/privacy/egress.ts`](../../src/core/privacy/egress.ts) | 敏感数据边界 （C11：「敏感数据边界可配置」）。 | 文件头 · MEMORY_EGRESS_REDACT_KEY |
| [`src/core/project/coordinator/context.ts`](../../src/core/project/coordinator/context.ts) | 提供接口：buildCoordinatorContext | 导出 |
| [`src/core/project/coordinator/index.ts`](../../src/core/project/coordinator/index.ts) | 转出模块：./types、./report-contract、./storage | 重导出 |
| [`src/core/project/coordinator/overview.ts`](../../src/core/project/coordinator/overview.ts) | 提供接口：bucketForThread、buildProjectOverview | 导出 |
| [`src/core/project/coordinator/project-root.ts`](../../src/core/project/coordinator/project-root.ts) | 提供接口：resolveMainProjectRoot | 导出 |
| [`src/core/project/coordinator/report-contract.ts`](../../src/core/project/coordinator/report-contract.ts) | 提供接口：ReportContractError、validateThreadReport | 导出 |
| [`src/core/project/coordinator/storage.ts`](../../src/core/project/coordinator/storage.ts) | 提供接口：projectStateDir、projectStatePath、readProjectState | 导出 |
| [`src/core/project/coordinator/types.ts`](../../src/core/project/coordinator/types.ts) | 项目协调者（P0）的公开类型。 | 文件头 · ProjectThreadStatus |
| [`src/core/project/files.ts`](../../src/core/project/files.ts) | 提供接口：createProjectFiles、loadProjectInstructions、loadHierarchicalProjectInstructio… | 导出 |
| [`src/core/prompt/i18n-templates.ts`](../../src/core/prompt/i18n-templates.ts) | i18n Prompt Templates — 多语言系统提示词模板。 | 文件头 · getPromptTemplates |
| [`src/core/prompt/index.ts`](../../src/core/prompt/index.ts) | 提供接口：buildSystemPrompt、type SystemPromptConfig | 导出 |
| [`src/core/prompt/instruction-layers.ts`](../../src/core/prompt/instruction-layers.ts) | Agent Instruction Layers — 代理指令分层加载 | 文件头 · loadLayeredInstructions |
| [`src/core/prompt/prompt.ts`](../../src/core/prompt/prompt.ts) | 提供接口：SYSTEM_PROMPT_CACHE_BOUNDARY、findCacheBoundary、splitSystemPromptCacheBoundary | 导出 |
| [`src/core/provider/acp-provider.ts`](../../src/core/provider/acp-provider.ts) | @codem/acp — ACP (Automation Control Protocol) 插件（从 hostClient 拆分） | 文件头 · acpProvider |
| [`src/core/provider/agent-default-model-provider.ts`](../../src/core/provider/agent-default-model-provider.ts) | @codem/agent-default-model — 默认模型选择策略，根据任务类型自动选择最佳模型 | 文件头 · agentDefaultModelProvider |
| [`src/core/provider/agent-engine-provider.ts`](../../src/core/provider/agent-engine-provider.ts) | Agent Engine Provider 插件 — 包装真实 LLMEngine 并接入 ctx。 | 文件头 · agentEngineProvider |
| [`src/core/provider/agent-instructions-provider.ts`](../../src/core/provider/agent-instructions-provider.ts) | @codem/agent-instructions — Agent 指令上下文，系统级指令注入和管理 | 文件头 · agentInstructionsProvider |
| [`src/core/provider/agent-loop-provider.ts`](../../src/core/provider/agent-loop-provider.ts) | @codem/agent-loop — AgenticLoop Cordis 插件，Agent 推理循环引擎入口。 | 文件头 · agentLoopProvider |
| [`src/core/provider/agent-provider.ts`](../../src/core/provider/agent-provider.ts) | @codem/agent — Agent 管理器，Agent 实例创建、注册和生命周期管理 | 文件头 · agentProvider |
| [`src/core/provider/agent-registry-provider.ts`](../../src/core/provider/agent-registry-provider.ts) | Agent Registry Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · agentRegistryProvider |
| [`src/core/provider/agent-teams-provider.ts`](../../src/core/provider/agent-teams-provider.ts) | @codem/agent-teams — Cordis provider | 文件头 · agentTeamsProvider |
| [`src/core/provider/agent-teams-service.ts`](../../src/core/provider/agent-teams-service.ts) | @codem/agent-teams — 服务层（单例） | 文件头 · AgentTeamsServiceClass |
| [`src/core/provider/agent-tool-presentation-provider.ts`](../../src/core/provider/agent-tool-presentation-provider.ts) | @codem/agent-tool-presentation — 工具结果展示策略，格式化工具调用输出 | 文件头 · agentToolPresentationProvider |
| [`src/core/provider/api-gateway-provider.ts`](../../src/core/provider/api-gateway-provider.ts) | @codem/api-gateway — API 网关，统一入口路由和认证 | 文件头 · apiGatewayProvider |
| [`src/core/provider/api-remotes-provider.ts`](../../src/core/provider/api-remotes-provider.ts) | @codem/api-remotes — 远程 API，远程服务调用和管理 | 文件头 · apiRemotesProvider |
| [`src/core/provider/approval-provider.ts`](../../src/core/provider/approval-provider.ts) | Approval Provider 插件 — 包装真实审批流程并接入 ctx。 | 文件头 · approvalProvider |
| [`src/core/provider/atomic-write-provider.ts`](../../src/core/provider/atomic-write-provider.ts) | @codem/atomic-write — 原子写入文件，写入失败时保持原文件不变 | 文件头 · atomicWriteProvider |
| [`src/core/provider/attachments-provider.ts`](../../src/core/provider/attachments-provider.ts) | Attachments Provider 插件 — 内容寻址附件存储。 | 文件头 · attachmentsProvider |
| [`src/core/provider/automation-provider.ts`](../../src/core/provider/automation-provider.ts) | Automation Provider 插件 — 包装 automation-manager 函数式 API 并接入 ctx。 | 文件头 · automationProvider |
| [`src/core/provider/bundle-provider.ts`](../../src/core/provider/bundle-provider.ts) | @codem/bundle — Bundle 管理插件（从 hostClient 拆分） | 文件头 · bundleProvider |
| [`src/core/provider/cli-provider.ts`](../../src/core/provider/cli-provider.ts) | @codem/cli — CLI 入口插件 | 文件头 · cliProvider |
| [`src/core/provider/code-runtime-provider.ts`](../../src/core/provider/code-runtime-provider.ts) | Code Runtime Provider 插件 — 包装真实代码执行实现并接入 ctx。 | 文件头 · codeRuntimeProvider |
| [`src/core/provider/code-runtime-worker-thread-provider.ts`](../../src/core/provider/code-runtime-worker-thread-provider.ts) | @codem/code-runtime-worker-thread — 受限代码运行时（ 第 103 波：改走 Rust 侧 JS 沙箱 ） | 文件头 · codeRuntimeWorkerThreadProvider |
| [`src/core/provider/command-compact-provider.ts`](../../src/core/provider/command-compact-provider.ts) | @codem/command-compact — 压缩命令插件 (P1-7.9) | 文件头 · commandCompactProvider |
| [`src/core/provider/command-feedback-provider.ts`](../../src/core/provider/command-feedback-provider.ts) | @codem/command-feedback — 命令反馈，用户对 Agent 回复的反馈收集 | 文件头 · commandFeedbackProvider |
| [`src/core/provider/command-goal-provider.ts`](../../src/core/provider/command-goal-provider.ts) | @codem/command-goal — 目标命令插件 (P1-7.10) | 文件头 · commandGoalProvider |
| [`src/core/provider/commands-provider.ts`](../../src/core/provider/commands-provider.ts) | Commands Provider 插件 — 命令注册/执行服务。 | 文件头 · commandsProvider |
| [`src/core/provider/compaction-basic-provider.ts`](../../src/core/provider/compaction-basic-provider.ts) | @codem/compaction-basic — 压缩策略 占位 插件 | 文件头 · compactionBasicProvider |
| [`src/core/provider/compaction-provider.ts`](../../src/core/provider/compaction-provider.ts) | Compaction Provider 插件 — 包装真实上下文压缩实现并接入 ctx。 | 文件头 · compactionProvider |
| [`src/core/provider/compaction-tool-result-pruner-provider.ts`](../../src/core/provider/compaction-tool-result-pruner-provider.ts) | @codem/compaction-tool-result-pruner — 工具结果裁剪插件 (P1-7.9) | 文件头 · compactionToolResultPrunerProvider |
| [`src/core/provider/computer-use-provider.ts`](../../src/core/provider/computer-use-provider.ts) | @codem/computer-use — Cordis provider | 文件头 · computerUseProvider |
| [`src/core/provider/context-info-provider.ts`](../../src/core/provider/context-info-provider.ts) | Context Info Provider 插件 — 上下文信息服务。 | 文件头 · contextInfoProvider |
| [`src/core/provider/cordis-client-runner-provider.ts`](../../src/core/provider/cordis-client-runner-provider.ts) | @codem/cordis-client-runner — Cordis 客户端运行器，客户端 Cordis 实例管理 | 文件头 · cordisClientRunnerProvider |
| [`src/core/provider/cordis-host-runner-provider.ts`](../../src/core/provider/cordis-host-runner-provider.ts) | @codem/cordis-host-runner — Cordis Host 运行器，服务端 Cordis 实例管理 | 文件头 · cordisHostRunnerProvider |
| [`src/core/provider/cost-tracker-provider.ts`](../../src/core/provider/cost-tracker-provider.ts) | Cost Tracker Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · costTrackerProvider |
| [`src/core/provider/credentials-provider.ts`](../../src/core/provider/credentials-provider.ts) | Credentials Provider 插件 — API key 和密钥管理。 | 文件头 · credentialsProvider |
| [`src/core/provider/dynamic-runner-provider.ts`](../../src/core/provider/dynamic-runner-provider.ts) | Dynamic Runner Provider — 自指运行时（动态插件） | 文件头 · dynamicRunnerProvider |
| [`src/core/provider/e2b-provider.ts`](../../src/core/provider/e2b-provider.ts) | @codem/e2b — E2B 云沙箱，远程隔离代码执行环境 | 文件头 · e2bProvider |
| [`src/core/provider/event-log-provider.ts`](../../src/core/provider/event-log-provider.ts) | Event Log Provider 插件 — 直接暴露 EventLog 实例到 ctx。 | 文件头 · eventLogProvider |
| [`src/core/provider/file-change-tracker-provider.ts`](../../src/core/provider/file-change-tracker-provider.ts) | File Change Tracker Provider 插件 — 直接暴露 FileChangeTracker 实例到 ctx。 | 文件头 · fileChangeTrackerProvider |
| [`src/core/provider/fs-e2b-provider.ts`](../../src/core/provider/fs-e2b-provider.ts) | @codem/fs-e2b — E2B 文件系统，远程沙箱文件操作 | 文件头 · fsE2bProvider |
| [`src/core/provider/fs-observation-policy-provider.ts`](../../src/core/provider/fs-observation-policy-provider.ts) | @codem/fs-observation-policy —— 文件观察策略 ：读后写 + 版本比对（第 95 波补齐）。 | 文件头 · fsObservationPolicyProvider |
| [`src/core/provider/fs-provider.ts`](../../src/core/provider/fs-provider.ts) | FS Provider 插件 — 文件系统服务，可独立加载/卸载/热替换。 | 文件头 · fsProvider |
| [`src/core/provider/goal-round-driver-provider.ts`](../../src/core/provider/goal-round-driver-provider.ts) | @codem/goal-round-driver — 目标轮次驱动插件 (P1-7.10) | 文件头 · goalRoundDriverProvider |
| [`src/core/provider/guard-provider.ts`](../../src/core/provider/guard-provider.ts) | Guard Provider 插件 — 工具调用去重和截止时间检查。 | 文件头 · guardProvider |
| [`src/core/provider/hooks-provider.ts`](../../src/core/provider/hooks-provider.ts) | Hooks Provider 插件 — 包装真实 Hook 管理器并接入 ctx。 | 文件头 · hooksProvider |
| [`src/core/provider/host-apiproxy-provider.ts`](../../src/core/provider/host-apiproxy-provider.ts) | @codem/host-apiproxy — API 代理，反向代理和请求转发 | 文件头 · hostApiproxyProvider |
| [`src/core/provider/host-client-provider.ts`](../../src/core/provider/host-client-provider.ts) | Host/Client Provider 插件 — 多端协同架构基础服务。 | 文件头 · hostClientProvider |
| [`src/core/provider/host-frontend-static-provider.ts`](../../src/core/provider/host-frontend-static-provider.ts) | @codem/host-frontend-static — 前端静态文件服务，HTTP 静态资源托管 | 文件头 · hostFrontendStaticProvider |
| [`src/core/provider/host-plugin-inventory-provider.ts`](../../src/core/provider/host-plugin-inventory-provider.ts) | @codem/host-plugin-inventory — 插件清单插件 (P2-7.13) | 文件头 · hostPluginInventoryProvider |
| [`src/core/provider/host-provider.ts`](../../src/core/provider/host-provider.ts) | @codem/host — Host 服务插件（从 hostClient 拆分） | 文件头 · hostProvider |
| [`src/core/provider/host-webserver-provider.ts`](../../src/core/provider/host-webserver-provider.ts) | @codem/host-webserver — Web 服务器插件 (P2-7.13) | 文件头 · hostWebserverProvider |
| [`src/core/provider/i18n-provider.ts`](../../src/core/provider/i18n-provider.ts) | i18n Provider 插件 — 包装真实国际化服务并接入 ctx。 | 文件头 · i18nProvider |
| [`src/core/provider/identity-provider.ts`](../../src/core/provider/identity-provider.ts) | Identity Provider 插件 — 身份服务。 | 文件头 · identityProvider |
| [`src/core/provider/inbox-provider.ts`](../../src/core/provider/inbox-provider.ts) | Inbox Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · inboxProvider |
| [`src/core/provider/invariants-guard-provider.ts`](../../src/core/provider/invariants-guard-provider.ts) | @codem/invariants — 运行时不变量插件 (P2-7.12) | 文件头 · invariantsGuardProvider |
| [`src/core/provider/issue-provider.ts`](../../src/core/provider/issue-provider.ts) | Issue Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · issueProvider |
| [`src/core/provider/llm-claude-provider.ts`](../../src/core/provider/llm-claude-provider.ts) | @codem/llm-claude — Claude LLM Provider 插件 | 文件头 · llmClaudeProvider |
| [`src/core/provider/llm-deepseek-provider.ts`](../../src/core/provider/llm-deepseek-provider.ts) | @codem/llm-deepseek — DeepSeek 原生 API Provider | 文件头 · llmDeepseekProvider |
| [`src/core/provider/llm-gemini-provider.ts`](../../src/core/provider/llm-gemini-provider.ts) | @codem/llm-gemini — Gemini LLM Provider 插件 | 文件头 · llmGeminiProvider |
| [`src/core/provider/llm-mimo-provider.ts`](../../src/core/provider/llm-mimo-provider.ts) | @codem/llm-mimo — MiMo LLM Provider 插件 | 文件头 · llmMimoProvider |
| [`src/core/provider/llm-ollama-provider.ts`](../../src/core/provider/llm-ollama-provider.ts) | @codem/llm-ollama — Ollama 本地 LLM Provider 插件 | 文件头 · llmOllamaProvider |
| [`src/core/provider/llm-openai-provider.ts`](../../src/core/provider/llm-openai-provider.ts) | @codem/llm-openai — OpenAI LLM Provider 插件 | 文件头 · llmOpenAIProvider |
| [`src/core/provider/llm-pi-ai-provider.ts`](../../src/core/provider/llm-pi-ai-provider.ts) | @codem/llm-pi-ai — Pi AI LLM Provider，Inflection Pi 模型适配器 | 文件头 · llmPiAiProvider |
| [`src/core/provider/llm-provider.ts`](../../src/core/provider/llm-provider.ts) | LLM Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · llmProvider |
| [`src/core/provider/llm-retry-provider.ts`](../../src/core/provider/llm-retry-provider.ts) | @codem/llm-retry — LLM 重试策略插件 | 文件头 · llmRetryProvider |
| [`src/core/provider/llm-weilaiapi-provider.ts`](../../src/core/provider/llm-weilaiapi-provider.ts) | @codem/llm-weilaiapi — Weilai API（weilaiapi.xyz）LLM Provider 插件。 | 文件头 · WeilaiApiProvider |
| [`src/core/provider/lsp-provider.ts`](../../src/core/provider/lsp-provider.ts) | LSP Provider 插件 — 把真实 LSP 实现接到 ctx.lsp 上。 | 文件头 · lspProvider |
| [`src/core/provider/lsp-stdio-provider.ts`](../../src/core/provider/lsp-stdio-provider.ts) | @codem/lsp-stdio — LSP stdio 传输，标准输入输出传输层适配 | 文件头 · lspStdioProvider |
| [`src/core/provider/mcp-provider.ts`](../../src/core/provider/mcp-provider.ts) | MCP Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · mcpProvider |
| [`src/core/provider/memory-provider.ts`](../../src/core/provider/memory-provider.ts) | Memory Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · memoryProvider |
| [`src/core/provider/message-storage-provider.ts`](../../src/core/provider/message-storage-provider.ts) | Message Storage Provider 插件 — 直接暴露 MessageStorage 模块到 ctx。 | 文件头 · messageStorageProvider |
| [`src/core/provider/mimo-auth-provider.ts`](../../src/core/provider/mimo-auth-provider.ts) | MiMo Auth Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · mimoAuthProvider |
| [`src/core/provider/model-profile-provider.ts`](../../src/core/provider/model-profile-provider.ts) | Model Profile Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · modelProfileProvider |
| [`src/core/provider/notebook-provider.ts`](../../src/core/provider/notebook-provider.ts) | Notebook Provider 插件 — 包装知识管理模块并接入 ctx。 | 文件头 · notebookProvider |
| [`src/core/provider/permission-provider.ts`](../../src/core/provider/permission-provider.ts) | Permission Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · permissionProvider |
| [`src/core/provider/permissions-provider.ts`](../../src/core/provider/permissions-provider.ts) | Permissions Provider 插件 — 把 真实 的安全策略系统接入 ctx.permissions 。 | 文件头 · permissionsProvider |
| [`src/core/provider/persona-provider.ts`](../../src/core/provider/persona-provider.ts) | @codem/persona — 人设卡插件（B2，对标 EAC dsh-soul-md） | 文件头 · personaProvider |
| [`src/core/provider/plan-mode-provider.ts`](../../src/core/provider/plan-mode-provider.ts) | @codem/plan-mode — 计划模式插件 (P1-7.10) | 文件头 · planModeProvider |
| [`src/core/provider/plans-provider.ts`](../../src/core/provider/plans-provider.ts) | Plans Provider 插件 — 结构化任务计划管理。 | 文件头 · plansProvider |
| [`src/core/provider/plugin-registry-provider.ts`](../../src/core/provider/plugin-registry-provider.ts) | Plugin Registry Provider 插件 — 插件注册表和搜索服务，可独立加载/卸载/热替换。 | 文件头 |
| [`src/core/provider/preset-provider.ts`](../../src/core/provider/preset-provider.ts) | Preset Provider 插件 — 配置预设管理。 | 文件头 · presetProvider |
| [`src/core/provider/provider-audit.json`](../../src/core/provider/provider-audit.json) | 配置或数据字段：_doc、version、entries | 字段名 |
| [`src/core/provider/pwsh-local-provider.ts`](../../src/core/provider/pwsh-local-provider.ts) | @codem/pwsh-local — PowerShell 本地执行插件 | 文件头 · pwshLocalProvider |
| [`src/core/provider/recovery-provider.ts`](../../src/core/provider/recovery-provider.ts) | Recovery Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · recoveryProvider |
| [`src/core/provider/remote-client-provider.ts`](../../src/core/provider/remote-client-provider.ts) | @codem/remote-client — 远端 Client 插件（从 hostClient 拆分） | 文件头 · remoteClientProvider |
| [`src/core/provider/repeat-tool-reminder-provider.ts`](../../src/core/provider/repeat-tool-reminder-provider.ts) | @codem/repeat-tool-reminder — 重复工具提醒插件 (P2-7.12) | 文件头 · repeatToolReminderProvider |
| [`src/core/provider/retry-provider.ts`](../../src/core/provider/retry-provider.ts) | Retry Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · retryProvider |
| [`src/core/provider/schedule-provider.ts`](../../src/core/provider/schedule-provider.ts) | Schedule Provider 插件 — 定时提醒和调度服务。 | 文件头 · scheduleProvider |
| [`src/core/provider/scope-provider.ts`](../../src/core/provider/scope-provider.ts) | @codem/scope — 多 Scope 上下文隔离，不同 Agent/会话的上下文隔离管理。 | 文件头 · scopeProvider |
| [`src/core/provider/sdk-client-provider.ts`](../../src/core/provider/sdk-client-provider.ts) | @codem/sdk-client — SDK 客户端，外部程序连接和调用接口 | 文件头 · sdkClientProvider |
| [`src/core/provider/sdk-protocol-provider.ts`](../../src/core/provider/sdk-protocol-provider.ts) | @codem/sdk-protocol — SDK 协议插件 (P2-7.13) | 文件头 · sdkProtocolProvider |
| [`src/core/provider/security-mode-provider.ts`](../../src/core/provider/security-mode-provider.ts) | Security Mode Provider 插件 — 包装真实安全模式系统并接入 ctx。 | 文件头 · securityModeProvider |
| [`src/core/provider/service-types.ts`](../../src/core/provider/service-types.ts) | 声明模块类型：../cordis/src/context | 类型声明 |
| [`src/core/provider/session-checkpoint-policy-provider.ts`](../../src/core/provider/session-checkpoint-policy-provider.ts) | @codem/session-checkpoint-policy — 检查点策略管理，频率触发条件保留策略 | 文件头 · sessionCheckpointPolicyProvider |
| [`src/core/provider/session-checkpoint-provider.ts`](../../src/core/provider/session-checkpoint-provider.ts) | @codem/session-checkpoint — 会话检查点策略插件 | 文件头 · sessionCheckpointProvider |
| [`src/core/provider/session-log-export-provider.ts`](../../src/core/provider/session-log-export-provider.ts) | @codem/session-log-export — 会话日志导出，支持 JSON/Markdown/HTML 格式 | 文件头 · sessionLogExportProvider |
| [`src/core/provider/session-persistence-jsonl-provider.ts`](../../src/core/provider/session-persistence-jsonl-provider.ts) | @codem/session-persistence-jsonl — JSONL 格式会话持久化，追加写入高性能 | 文件头 · sessionPersistenceJsonlProvider |
| [`src/core/provider/session-persistence-sqlite-provider.ts`](../../src/core/provider/session-persistence-sqlite-provider.ts) | @codem/session-persistence-sqlite — SQLite 会话持久化插件 | 文件头 · sessionPersistenceSqliteProvider |
| [`src/core/provider/session-projection-cache-provider.ts`](../../src/core/provider/session-projection-cache-provider.ts) | @codem/session-projection-cache — 会话投影缓存，热数据内存索引加速查询 | 文件头 · sessionProjectionCacheProvider |
| [`src/core/provider/session-projection-provider.ts`](../../src/core/provider/session-projection-provider.ts) | @codem/session-projection — 会话投影插件 (CQRS 读模型) | 文件头 · sessionProjectionProvider |
| [`src/core/provider/session-provider.ts`](../../src/core/provider/session-provider.ts) | Session Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · sessionProvider |
| [`src/core/provider/session-query-sqlite-provider.ts`](../../src/core/provider/session-query-sqlite-provider.ts) | @codem/session-query-sqlite — SQLite 会话查询引擎，复杂条件检索和分页 | 文件头 · sessionQuerySqliteProvider |
| [`src/core/provider/session-recovery-provider.ts`](../../src/core/provider/session-recovery-provider.ts) | @codem/session-recovery — 会话恢复插件 | 文件头 · sessionRecoveryProvider |
| [`src/core/provider/session-reference-provider.ts`](../../src/core/provider/session-reference-provider.ts) | @codem/session-reference — 会话交叉引用，消息间引用关系管理 | 文件头 · sessionReferenceProvider |
| [`src/core/provider/session-stats-provider.ts`](../../src/core/provider/session-stats-provider.ts) | @codem/session-stats — 会话统计插件 | 文件头 · sessionStatsProvider |
| [`src/core/provider/session-telemetry-otel-provider.ts`](../../src/core/provider/session-telemetry-otel-provider.ts) | @codem/session-telemetry-otel — OpenTelemetry 遥测，分布式追踪和指标收集 | 文件头 · sessionTelemetryOtelProvider |
| [`src/core/provider/session-title-all-prompts-llm-provider.ts`](../../src/core/provider/session-title-all-prompts-llm-provider.ts) | @codem/session-title-all-prompts-llm — 所有提示词综合生成会话标题，全局摘要 | 文件头 · sessionTitleAllPromptsLlmProvider |
| [`src/core/provider/session-title-first-prompt-llm-provider.ts`](../../src/core/provider/session-title-first-prompt-llm-provider.ts) | @codem/session-title-first-prompt-llm — 首条提示词生成会话标题，快速命名 | 文件头 · sessionTitleFirstPromptLlmProvider |
| [`src/core/provider/session-title-llm-provider.ts`](../../src/core/provider/session-title-llm-provider.ts) | @codem/session-title-llm — LLM 生成会话标题插件 | 文件头 · sessionTitleLLMProvider |
| [`src/core/provider/settings-provider.ts`](../../src/core/provider/settings-provider.ts) | Settings Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · settingsProvider |
| [`src/core/provider/shell-provider.ts`](../../src/core/provider/shell-provider.ts) | Shell Provider 插件 — 命令执行服务，可独立加载/卸载/热替换。 | 文件头 · shellProvider |
| [`src/core/provider/skill-badge-provider.ts`](../../src/core/provider/skill-badge-provider.ts) | @codem/skill-badge — 技能徽章，技能成就和展示系统 | 文件头 · skillBadgeProvider |
| [`src/core/provider/skill-filesystem-provider.ts`](../../src/core/provider/skill-filesystem-provider.ts) | @codem/skill-filesystem — 技能文件系统，从文件系统加载技能定义 | 文件头 · skillFilesystemProvider |
| [`src/core/provider/skill-provider.ts`](../../src/core/provider/skill-provider.ts) | Skill Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · skillProvider |
| [`src/core/provider/spill-local-provider.ts`](../../src/core/provider/spill-local-provider.ts) | @codem/spill-local — 本地溢出，溢出数据保存到本地存储 | 文件头 · spillLocalProvider |
| [`src/core/provider/spill-policy-provider.ts`](../../src/core/provider/spill-policy-provider.ts) | @codem/spill-policy — 溢出策略，溢出触发条件和保留策略管理 | 文件头 · spillPolicyProvider |
| [`src/core/provider/spill-provider.ts`](../../src/core/provider/spill-provider.ts) | @codem/spill — 溢出管理，上下文超限时的分片策略 | 文件头 · spillProvider |
| [`src/core/provider/squad-provider.ts`](../../src/core/provider/squad-provider.ts) | Squad Provider 插件 — 包装真实 Squad 管理器并接入 ctx。 | 文件头 · squadProvider |
| [`src/core/provider/storage-domain-provider.ts`](../../src/core/provider/storage-domain-provider.ts) | @codem/storage-domain — 存储域定义，分域存储命名空间管理 | 文件头 · storageDomainProvider |
| [`src/core/provider/storage-json-provider.ts`](../../src/core/provider/storage-json-provider.ts) | @codem/storage-json — JSON 存储后端，基于 JSON 文件的键值存储 | 文件头 · storageJsonProvider |
| [`src/core/provider/storage-provider.ts`](../../src/core/provider/storage-provider.ts) | Storage Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · storageProvider |
| [`src/core/provider/store-provider.ts`](../../src/core/provider/store-provider.ts) | Store Provider 插件 — 将 Zustand store 注册为 Cordis 服务。 | 文件头 · storeProvider |
| [`src/core/provider/streaming-executor-provider.ts`](../../src/core/provider/streaming-executor-provider.ts) | Streaming Executor Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · streamingExecutorProvider |
| [`src/core/provider/subagent-acp-provider.ts`](../../src/core/provider/subagent-acp-provider.ts) | @codem/subagent-acp — ACP 协议子 Agent，通过 ACP 协议编排子 Agent | 文件头 · subagentAcpProvider |
| [`src/core/provider/subagent-claude-code-provider.ts`](../../src/core/provider/subagent-claude-code-provider.ts) | @codem/subagent-claude-code — Claude Code 子 Agent，通过 Claude Code SDK 创建子 Agent | 文件头 · subagentClaudeCodeProvider |
| [`src/core/provider/subagent-codex-provider.ts`](../../src/core/provider/subagent-codex-provider.ts) | @codem/subagent-codex — Codex 子 Agent，通过 Codex 协议创建子 Agent | 文件头 · subagentCodexProvider |
| [`src/core/provider/subagent-dsh-sdk-provider.ts`](../../src/core/provider/subagent-dsh-sdk-provider.ts) | @codem/subagent-dsh-sdk — DSH SDK 子 Agent，通过 DSH SDK 创建子 Agent | 文件头 · subagentDshSdkProvider |
| [`src/core/provider/subagent-fork-in-process-provider.ts`](../../src/core/provider/subagent-fork-in-process-provider.ts) | @codem/subagent-fork-in-process — 进程内 Fork 子 Agent 插件 (P1-7.8) | 文件头 · subagentForkInProcessProvider |
| [`src/core/provider/subagent-in-process-driver-provider.ts`](../../src/core/provider/subagent-in-process-driver-provider.ts) | @codem/subagent-in-process-driver — 进程内子 Agent 驱动，管理子 Agent 生命周期和调度 | 文件头 · subagentInProcessDriverProvider |
| [`src/core/provider/subagent-provider.ts`](../../src/core/provider/subagent-provider.ts) | Subagent Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · subagentProvider |
| [`src/core/provider/subagent-spawn-in-process-provider.ts`](../../src/core/provider/subagent-spawn-in-process-provider.ts) | @codem/subagent-spawn-in-process — 进程内 Spawn 子 Agent 插件 (P1-7.8) | 文件头 · subagentSpawnInProcessProvider |
| [`src/core/provider/subprocess-e2b-provider.ts`](../../src/core/provider/subprocess-e2b-provider.ts) | @codem/subprocess-e2b — E2B 子进程，远程沙箱进程管理 | 文件头 · subprocessE2bProvider |
| [`src/core/provider/subprocess-local-provider.ts`](../../src/core/provider/subprocess-local-provider.ts) | @codem/subprocess-local — 本地子进程管理，进程创建和生命周期控制 | 文件头 · subprocessLocalProvider |
| [`src/core/provider/subprocess-provider.ts`](../../src/core/provider/subprocess-provider.ts) | @codem/subprocess — 子进程管理插件 (P1-7.7) | 文件头 · subprocessProvider |
| [`src/core/provider/system-prompt-provider.ts`](../../src/core/provider/system-prompt-provider.ts) | @codem/system-prompt — 系统提示词插件化组装，支持多段拼接、动态注入和变量插值。 | 文件头 · systemPromptProvider |
| [`src/core/provider/telemetry-provider.ts`](../../src/core/provider/telemetry-provider.ts) | Telemetry Provider 插件 — 直接暴露 TelemetryCollector 实例到 ctx。 | 文件头 · telemetryProvider |
| [`src/core/provider/theme-provider.ts`](../../src/core/provider/theme-provider.ts) | Theme Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · themeProvider |
| [`src/core/provider/time-context-provider.ts`](../../src/core/provider/time-context-provider.ts) | @codem/time-context — 时间上下文注入，给 Agent 感知当前时间和时区。 | 文件头 · timeContextProvider |
| [`src/core/provider/timeout-guard-provider.ts`](../../src/core/provider/timeout-guard-provider.ts) | @codem/timeout — 超时管理插件 (P2-7.12) | 文件头 · timeoutGuardProvider |
| [`src/core/provider/tmux-context-provider.ts`](../../src/core/provider/tmux-context-provider.ts) | @codem/tmux-context — Tmux 上下文管理，终端会话复用和窗口管理 | 文件头 · tmuxContextProvider |
| [`src/core/provider/token-meter-provider.ts`](../../src/core/provider/token-meter-provider.ts) | @codem/token-meter — Token 计量插件 | 文件头 · tokenMeterProvider |
| [`src/core/provider/tool-bash-persistent-provider.ts`](../../src/core/provider/tool-bash-persistent-provider.ts) | @codem/tool-bash-persistent — 持久化 Bash 会话，跨工具调用保持工作目录和环境 | 文件头 · toolBashPersistentProvider |
| [`src/core/provider/tool-call-timeout-policy-provider.ts`](../../src/core/provider/tool-call-timeout-policy-provider.ts) | @codem/tool-call-timeout-policy — 工具调用超时策略，不同工具的超时配置 | 文件头 · toolCallTimeoutPolicyProvider |
| [`src/core/provider/tool-fs-search-provider.ts`](../../src/core/provider/tool-fs-search-provider.ts) | @codem/tool-fs-search — 文件搜索工具，独立插件形式的文件内容名称搜索 | 文件头 · toolFsSearchProvider |
| [`src/core/provider/tool-jobs-provider.ts`](../../src/core/provider/tool-jobs-provider.ts) | @codem/tool-jobs — Jobs 工具，独立插件形式的后台任务管理工具 | 文件头 · toolJobsProvider |
| [`src/core/provider/tool-ralph-provider.ts`](../../src/core/provider/tool-ralph-provider.ts) | @codem/tool-ralph — Ralph 工作流工具，迭代式代码审查和重构工作流 | 文件头 · toolRalphProvider |
| [`src/core/provider/tool-render-provider.ts`](../../src/core/provider/tool-render-provider.ts) | Tool Render Provider 插件 — 可独立加载/卸载/热替换。 | 文件头 · toolRenderProvider |
| [`src/core/provider/tool-str-replace-editor-provider.ts`](../../src/core/provider/tool-str-replace-editor-provider.ts) | @codem/tool-str-replace-editor — 字符串替换编辑器工具，精确查找替换文件内容 | 文件头 · toolStrReplaceEditorProvider |
| [`src/core/provider/tool-subagent-control-provider.ts`](../../src/core/provider/tool-subagent-control-provider.ts) | @codem/tool-subagent-control — 子 Agent 控制工具插件 (P1-7.8) | 文件头 · toolSubagentControlProvider |
| [`src/core/provider/tool-subagent-report-provider.ts`](../../src/core/provider/tool-subagent-report-provider.ts) | @codem/tool-subagent-report — 子 Agent 报告工具，收集和汇总子 Agent 执行结果 | 文件头 · toolSubagentReportProvider |
| [`src/core/provider/tools-provider.ts`](../../src/core/provider/tools-provider.ts) | @codem/tools — Tool registry plugin with automatic prompt section registration. | 文件头 · toolsProvider |
| [`src/core/provider/transcript-cache-provider.ts`](../../src/core/provider/transcript-cache-provider.ts) | Transcript Cache Provider 插件 — 直接暴露 TranscriptCache 对象到 ctx。 | 文件头 · transcriptCacheProvider |
| [`src/core/provider/typert-generator-provider.ts`](../../src/core/provider/typert-generator-provider.ts) | @codem/typert-generator — 类型生成器插件 (P2-7.15) | 文件头 · typertGeneratorProvider |
| [`src/core/provider/typert-loader-provider.ts`](../../src/core/provider/typert-loader-provider.ts) | @codem/typert-loader — 类型加载器插件 (P2-7.15) | 文件头 · typertLoaderProvider |
| [`src/core/provider/typert-protocol-provider.ts`](../../src/core/provider/typert-protocol-provider.ts) | @codem/typert-protocol — 类型协议插件 (P2-7.15) | 文件头 · typertProtocolProvider |
| [`src/core/provider/typert-registry-provider.ts`](../../src/core/provider/typert-registry-provider.ts) | @codem/typert-registry — 类型注册表插件 (P2-7.15) | 文件头 · typertRegistryProvider |
| [`src/core/provider/ui-attachment-provider.ts`](../../src/core/provider/ui-attachment-provider.ts) | @codem/uiAttachment — UI Provider | 文件头 · uiAttachmentProvider |
| [`src/core/provider/ui-cordis-provider.ts`](../../src/core/provider/ui-cordis-provider.ts) | @codem/uiCordis — UI Provider | 文件头 · uiCordisProvider |
| [`src/core/provider/ui-deliverables-provider.ts`](../../src/core/provider/ui-deliverables-provider.ts) | @codem/ui-deliverables — 交付物管理 UI 插件 | 文件头 · uiDeliverablesProvider |
| [`src/core/provider/ui-directory-picker-provider.ts`](../../src/core/provider/ui-directory-picker-provider.ts) | @codem/ui-directory-picker — 目录选择器 UI 插件 | 文件头 · uiDirectoryPickerProvider |
| [`src/core/provider/ui-game-provider.ts`](../../src/core/provider/ui-game-provider.ts) | @codem/ui-game —— 「游戏 Tab」的 开关插件 （不是 UI 实现）。 | 文件头 · uiGameProvider |
| [`src/core/provider/ui-goal-provider.ts`](../../src/core/provider/ui-goal-provider.ts) | @codem/ui-goal — 目标指示条 UI 插件 | 文件头 · uiGoalProvider |
| [`src/core/provider/ui-jobs-provider.ts`](../../src/core/provider/ui-jobs-provider.ts) | @codem/ui-jobs — 会话头部后台任务 UI 插件 | 文件头 · uiJobsProvider |
| [`src/core/provider/ui-layout-provider.ts`](../../src/core/provider/ui-layout-provider.ts) | @codem/uiLayout — UI Provider | 文件头 · uiLayoutProvider |
| [`src/core/provider/ui-library-ops-provider.ts`](../../src/core/provider/ui-library-ops-provider.ts) | @codem/ui-library-ops — 图书馆运营监控 UI 插件（接管两个宿主页签） | 文件头 · LIBRARY_TASK_SLOT |
| [`src/core/provider/ui-message-feedback-provider.ts`](../../src/core/provider/ui-message-feedback-provider.ts) | @codem/ui-message-feedback — 消息反馈 UI 插件 | 文件头 · uiMessageFeedbackProvider |
| [`src/core/provider/ui-model-selection-provider.ts`](../../src/core/provider/ui-model-selection-provider.ts) | @codem/ui-model-selection — 模型选择 UI 插件 | 文件头 · collectModelsFromProfiles |
| [`src/core/provider/ui-permission-presets-provider.ts`](../../src/core/provider/ui-permission-presets-provider.ts) | @codem/ui-permission-presets — 权限预设 UI 插件 | 文件头 · uiPermissionPresetsProvider |
| [`src/core/provider/ui-pet-provider.ts`](../../src/core/provider/ui-pet-provider.ts) | @codem/ui-pet — 宠物服务 Provider | 文件头 · uiPetProvider |
| [`src/core/provider/ui-plan-provider.ts`](../../src/core/provider/ui-plan-provider.ts) | @codem/ui-plan — 计划模式 UI 插件 | 文件头 · uiPlanProvider |
| [`src/core/provider/ui-settings-general-provider.ts`](../../src/core/provider/ui-settings-general-provider.ts) | @codem/uiSettingsGeneral — UI Provider | 文件头 · uiSettingsGeneralProvider |
| [`src/core/provider/ui-settings-models-provider.ts`](../../src/core/provider/ui-settings-models-provider.ts) | @codem/uiSettingsModels — UI Provider | 文件头 · uiSettingsModelsProvider |
| [`src/core/provider/ui-settings-plugin-inventory-provider.ts`](../../src/core/provider/ui-settings-plugin-inventory-provider.ts) | @codem/uiSettingsPluginInventory — UI Provider | 文件头 · uiSettingsPluginInventoryProvider |
| [`src/core/provider/ui-settings-plugins-provider.ts`](../../src/core/provider/ui-settings-plugins-provider.ts) | @codem/uiSettingsPlugins — UI Provider | 文件头 · uiSettingsPluginsProvider |
| [`src/core/provider/ui-slots-provider.ts`](../../src/core/provider/ui-slots-provider.ts) | @codem/uiSlots — UI Provider with Slot registration | 文件头 · uiSlotsProvider |
| [`src/core/provider/ui-subagent-provider.ts`](../../src/core/provider/ui-subagent-provider.ts) | @codem/uiSubagent — UI Provider | 文件头 · uiSubagentProvider |
| [`src/core/provider/ui-trajectory-provider.ts`](../../src/core/provider/ui-trajectory-provider.ts) | @codem/ui-trajectory — 执行轨迹 UI 插件 | 文件头 · uiTrajectoryProvider |
| [`src/core/provider/ui-user-questions-provider.ts`](../../src/core/provider/ui-user-questions-provider.ts) | @codem/uiUserQuestions — UI Provider | 文件头 · uiUserQuestionsProvider |
| [`src/core/provider/ui-workflow-run-provider.ts`](../../src/core/provider/ui-workflow-run-provider.ts) | @codem/uiWorkflowRun — UI Provider | 文件头 · uiWorkflowRunProvider |
| [`src/core/provider/ui-workspace-provider.ts`](../../src/core/provider/ui-workspace-provider.ts) | @codem/uiWorkspace — UI Provider | 文件头 · uiWorkspaceProvider |
| [`src/core/provider/user-approval-provider.ts`](../../src/core/provider/user-approval-provider.ts) | @codem/user-approval — 用户审批流程，关键操作的完整审批工作流 | 文件头 · userApprovalProvider |
| [`src/core/provider/user-questions-provider.ts`](../../src/core/provider/user-questions-provider.ts) | User Questions Provider 插件 — 包装真实 Agent→Human 队列并接入 ctx。 | 文件头 · userQuestionsProvider |
| [`src/core/provider/validate-dynamic-code.ts`](../../src/core/provider/validate-dynamic-code.ts) | 动态代码的 正则预检 （从已删除的 code-runtime-worker-thread-provider.ts 抽出来）。 | 文件头 · validateCode |
| [`src/core/provider/vision-proxy-provider.ts`](../../src/core/provider/vision-proxy-provider.ts) | Vision Proxy Provider 插件 — 直接暴露 VisionProxy 实例到 ctx。 | 文件头 · visionProxyProvider |
| [`src/core/provider/web-fetch-http-provider.ts`](../../src/core/provider/web-fetch-http-provider.ts) | @codem/web-fetch-http — HTTP 网页抓取插件 (P2-7.11) | 文件头 · webFetchHttpProvider |
| [`src/core/provider/web-provider.ts`](../../src/core/provider/web-provider.ts) | Web Provider 插件 — Web 搜索/抓取服务，可独立加载/卸载/热替换。 | 文件头 · webProvider |
| [`src/core/provider/web-search-exa-provider.ts`](../../src/core/provider/web-search-exa-provider.ts) | @codem/web-search-exa — Exa 搜索引擎 Provider，AI 优化搜索结果 | 文件头 · webSearchExaProvider |
| [`src/core/provider/web-search-mimo-provider.ts`](../../src/core/provider/web-search-mimo-provider.ts) | @codem/web-search-mimo — MiMo 搜索插件 (P2-7.11) | 文件头 · webSearchMimoProvider |
| [`src/core/provider/web-search-perplexity-provider.ts`](../../src/core/provider/web-search-perplexity-provider.ts) | @codem/web-search-perplexity — Perplexity 搜索 Provider，对话式 AI 搜索 | 文件头 · webSearchPerplexityProvider |
| [`src/core/provider/wechat-bridge-provider.ts`](../../src/core/provider/wechat-bridge-provider.ts) | @codem/wechat-bridge — Cordis provider | 文件头 · wechatBridgeProvider |
| [`src/core/provider/workflow-provider.ts`](../../src/core/provider/workflow-provider.ts) | Workflow Provider 插件 — 包装真实 Workflow 引擎并接入 ctx。 | 文件头 · workflowProvider |
| [`src/core/provider/workflow-worker-thread-provider.ts`](../../src/core/provider/workflow-worker-thread-provider.ts) | @codem/workflow-worker-thread — Worker 线程工作流，多线程并行任务执行 | 文件头 · workflowWorkerThreadProvider |
| [`src/core/recovery/index.ts`](../../src/core/recovery/index.ts) | 提供接口：SessionRecoveryService、getSessionRecoveryService、type RecoveryConfig | 导出 |
| [`src/core/recovery/recovery.ts`](../../src/core/recovery/recovery.ts) | 提供接口：SessionRecoveryService、getSessionRecoveryService | 导出 |
| [`src/core/remote/aa-notice.ts`](../../src/core/remote/aa-notice.ts) | 通知 / 交互模型（阶段 R4）—— 完全按它 dsh 适配层的形状。 | 文件头 · NOTICE_STATUSES |
| [`src/core/remote/aa-protocol-ids.ts`](../../src/core/remote/aa-protocol-ids.ts) | 通用 protocol_selection_id 派生（阶段 R3）。 | 文件头 · canonicalJson |
| [`src/core/remote/desktop-engine.ts`](../../src/core/remote/desktop-engine.ts) | Desktop engine bridge — AA（Agents Anywhere）远程操作桌面会话的 WebView TS 半层。 | 文件头 · parseRemotePath |
| [`src/core/remote/dsh-selection-id.ts`](../../src/core/remote/dsh-selection-id.ts) | DSH 运行时的「选择标识」派生（阶段 R3）。 | 文件头 · base64url |
| [`src/core/remote/gateway-engine.ts`](../../src/core/remote/gateway-engine.ts) | PC 桌面远程网关（ADR-0005）的渲染层半层。 | 文件头 · GATEWAY_SERVICE_NAME |
| [`src/core/remote/gateway-events.ts`](../../src/core/remote/gateway-events.ts) | 网关 事件发布 （ADR-0005 M2）：把桌面循环事件按顺序交给 Rust 网关广播。 | 文件头 · TOOL_PREVIEW_MAX_CHARS |
| [`src/core/remote/gateway-runs.ts`](../../src/core/remote/gateway-runs.ts) | 网关 run 归属表（ADR-0005 M2 写路径第一批）。 | 文件头 · DEFAULT_GATEWAY_RUN_HISTORY |
| [`src/core/remote/gateway-sync-host.ts`](../../src/core/remote/gateway-sync-host.ts) | 多设备同步（25 号文 P2）的 宿主侧生产接线 ：把数据库/记忆接到 gateway-sync.ts | 文件头 · createHostSyncPorts |
| [`src/core/remote/gateway-sync.ts`](../../src/core/remote/gateway-sync.ts) | 多设备 Host 同步（25 号文 P2）的 宿主侧数据面 。 | 文件头 · SYNC_PLACEHOLDER_SEQ_FLOOR |
| [`src/core/remote/gateway-workspace.ts`](../../src/core/remote/gateway-workspace.ts) | 桌面远程网关的 文件面 （M3）： workspace.list / workspace.read / workspace.diff 。 | 文件头 · GATEWAY_DIFF_MAX_CHARS |
| [`src/core/remote/remote-selections.ts`](../../src/core/remote/remote-selections.ts) | 远端改「模型」与「权限档」（阶段 4 / 阶段 R5 修正）。 | 文件头 · SECURITY_ORDER |
| [`src/core/retry/index.ts`](../../src/core/retry/index.ts) | 提供接口：RetryExecutor、getRetryExecutor、classifyError | 导出 |
| [`src/core/retry/retry.ts`](../../src/core/retry/retry.ts) | 提供接口：classifyError、RetryExecutor、logRetry | 导出 |
| [`src/core/sandbox/sandbox-acl.ts`](../../src/core/sandbox/sandbox-acl.ts) | Process-Level Sandbox — 沙箱 开关 / 允许目录 判定（唯一实现）。 | 文件头 · SANDBOX_SETTING_KEY |
| [`src/core/seam/local-fs-provider.ts`](../../src/core/seam/local-fs-provider.ts) | @deprecated R3-Audit: This seam provider is deprecated. | 文件头 · LocalFileSystemProvider |
| [`src/core/seam/local-shell-provider.ts`](../../src/core/seam/local-shell-provider.ts) | @deprecated R3-Audit: This seam provider is deprecated and unreferenced. | 文件头 · LocalShellProvider |
| [`src/core/seam/types.ts`](../../src/core/seam/types.ts) | @deprecated SeamRegistry 已被 P5 能力族替代。 | 文件头 · getSeamRegistry |
| [`src/core/security/secret-env-patterns.json`](../../src/core/security/secret-env-patterns.json) | 配置或数据字段：version、description、notes | 字段名 |
| [`src/core/security/secret-env.ts`](../../src/core/security/secret-env.ts) | 子进程密钥环境剥离的 前端策略面 （第 17 轮）。 | 文件头 · INHERIT_SECRET_ENV_KEY |
| [`src/core/security/sensitive-read.ts`](../../src/core/security/sensitive-read.ts) | 工作区内敏感文件的 读侧 策略（第 17 轮）。 | 文件头 · normalizeSensitivePath |
| [`src/core/session-abort-registry.ts`](../../src/core/session-abort-registry.ts) | 运行中的 agent loop 的 abort 控制器登记表。 | 文件头 · registerSessionAbort |
| [`src/core/session/bus.ts`](../../src/core/session/bus.ts) | SessionMessageBus — 跨会话事件总线 | 文件头 · SessionMessageBus |
| [`src/core/session/delegation-storage.ts`](../../src/core/session/delegation-storage.ts) | DelegationStorage — 委派任务的 DB 持久化层 | 文件头 · createDelegationTask |
| [`src/core/session/executor.ts`](../../src/core/session/executor.ts) | SessionExecutor — 程序化触发会话执行 | 文件头 · getActiveExecutionCount |
| [`src/core/session/fork-index.ts`](../../src/core/session/fork-index.ts) | 提供接口：resolveForkIndexForSession、resolveSessionAbsoluteIndex | 导出 |
| [`src/core/session/handoff-sandbox.ts`](../../src/core/session/handoff-sandbox.ts) | 交接正文 → 「工作区外的绝对路径」→ 提示加入沙箱允许目录。 | 文件头 · extractAbsolutePaths |
| [`src/core/session/handoff-session.ts`](../../src/core/session/handoff-session.ts) | 「移交到新对话」的 会话创建 逻辑（标题唯一化 + 创建 + 委派）。 | 文件头 · HANDOVER_TITLE_ZH |
| [`src/core/session/handover.ts`](../../src/core/session/handover.ts) | 交接协议（第 63 波）—— 「把会话交给另一个会话」时到底该传什么。 | 文件头 · HANDOVER_SOFT_LIMIT |
| [`src/core/session/idle-watchdog.ts`](../../src/core/session/idle-watchdog.ts) | 空闲看门狗（第 64 波）—— 对齐 DSH 的 @deepseek-ai/dsh-timeout 的 idleWatchdog 。 | 文件头 · IdleTimeoutError |
| [`src/core/session/index.ts`](../../src/core/session/index.ts) | 跨会话 Agent 协作模块 — 统一导出 | 文件头 · type DelegationState |
| [`src/core/session/orchestrator.ts`](../../src/core/session/orchestrator.ts) | DelegationOrchestrator — 跨会话委派编排器 | 文件头 · DelegationOrchestrator |
| [`src/core/session/preferences.ts`](../../src/core/session/preferences.ts) | 会话级 UI 偏好 + 「上次打开」恢复（第 47 轮） | 文件头 · LAST_SESSION_KEY |
| [`src/core/session/session-read-state.ts`](../../src/core/session/session-read-state.ts) | 会话「已读水位」—— 侧栏未读徽标的 真实数据源 （第 72 轮审计新增） | 文件头 · getReadWatermarks |
| [`src/core/session/session-sort.ts`](../../src/core/session/session-sort.ts) | 侧栏会话的 显示排序 （GAP-LIST O-57 的第三件事）。 | 文件头 · SESSION_SORT_SETTING_KEY |
| [`src/core/session/tool-call-persistence.ts`](../../src/core/session/tool-call-persistence.ts) | 工具调用/结果落库的 唯一实现 —— UI 执行器（ executor.ts ）与 Bot/子智能体路径 | 文件头 · persistToolCallStart |
| [`src/core/session/tools.ts`](../../src/core/session/tools.ts) | 跨会话委派工具 — 5 个工具定义 | 文件头 · createDelegateToSessionTool |
| [`src/core/session/types.ts`](../../src/core/session/types.ts) | 跨会话 Agent 协作 — 类型定义 | 文件头 · DEFAULT_DELEGATION_CONFIG |
| [`src/core/session/ui-handoff.ts`](../../src/core/session/ui-handoff.ts) | UI 触发的 会话交接 （第 122 轮）—— 「开启新对话」不是"从零开始"，而是"把当前工作交出去"。 | 文件头 · buildHandover |
| [`src/core/settings/custom-provider.ts`](../../src/core/settings/custom-provider.ts) | 「添加自定义 OpenAI 兼容 Provider」的 纯逻辑 ：把表单输入变成新的 provider 列表。 | 文件头 · appendCustomProvider |
| [`src/core/settings/index.ts`](../../src/core/settings/index.ts) | 提供接口：SettingsManager、getSettingsManager、type SettingsSource | 导出 |
| [`src/core/settings/settings.ts`](../../src/core/settings/settings.ts) | 提供接口：POLICY_SETTING_KEY、CREDENTIAL_KEY_RE、CREDENTIAL_VALUE_RES | 导出 |
| [`src/core/settings/ui-preferences.ts`](../../src/core/settings/ui-preferences.ts) | 界面偏好的「恢复默认」——第 45 轮 D-11 的实现侧。 | 文件头 · UI_PREFERENCE_KEYS |
| [`src/core/shortcuts/app-shortcuts.ts`](../../src/core/shortcuts/app-shortcuts.ts) | 应用级快捷键的 单一真相源 （第 45 轮 D-14）。 | 文件头 · isMacPlatform |
| [`src/core/side-session/side-session.ts`](../../src/core/side-session/side-session.ts) | side-session — 临时会话（B1，对标 EAC dsh-side-session / Codex side session） | 文件头 · SIDE_CTX_MAX_MESSAGES |
| [`src/core/skill/index.ts`](../../src/core/skill/index.ts) | 提供接口：SkillRegistry、getSkillRegistry、parseSkillMarkdown | 导出 |
| [`src/core/skill/installer.ts`](../../src/core/skill/installer.ts) | SkillInstaller — 技能 ZIP 安装/卸载。 | 文件头 · installSkillFromZip |
| [`src/core/skill/market-signature.ts`](../../src/core/skill/market-signature.ts) | stack 市场索引验签（RSA-PSS / SHA-256 / saltLength 32）。 | 文件头 · verifyStackIndexSignature |
| [`src/core/skill/provider.ts`](../../src/core/skill/provider.ts) | SkillToolProvider — 抽象接口，让技能可以动态注册工具。 | 文件头 · registerBuiltinProvider |
| [`src/core/skill/providers/interactive-form-provider.ts`](../../src/core/skill/providers/interactive-form-provider.ts) | InteractiveFormProvider — D3: interactive 技能的 Provider。 | 文件头 · InteractiveFormProvider |
| [`src/core/skill/providers/prompt-optimization-provider.ts`](../../src/core/skill/providers/prompt-optimization-provider.ts) | PromptOptimizationProvider — D2: prompt-optimization 技能的 Provider。 | 文件头 · PromptOptimizationProvider |
| [`src/core/skill/registry.ts`](../../src/core/skill/registry.ts) | SkillToolRegistry — 管理技能 Provider 的注册/注销。 | 文件头 · SkillToolRegistry |
| [`src/core/skill/sandbox.ts`](../../src/core/skill/sandbox.ts) | P3-27: Skill Sandbox — 增强的技能安装安全沙箱 | 文件头 · auditSkillInstallation |
| [`src/core/skill/skill-delete-diag.ts`](../../src/core/skill/skill-delete-diag.ts) | 技能删除诊断轨迹（第 72 波） | 文件头 · diagTrail |
| [`src/core/skill/skill-market-client.ts`](../../src/core/skill/skill-market-client.ts) | SkillMarketClient — 技能市场客户端。 | 文件头 · DEFAULT_MARKET_SOURCES |
| [`src/core/skill/skill.ts`](../../src/core/skill/skill.ts) | 提供接口：isSafeSkillName、parseSkillMarkdown、SKILL_DESCRIPTION_PROMPT_LIMIT | 导出 |
| [`src/core/skill/stack-market.ts`](../../src/core/skill/stack-market.ts) | Stack 市场（2026-10-29）： 不造第二套市场 。 | 文件头 · STACK_INDEX_URL |
| [`src/core/skill/stack-tool.ts`](../../src/core/skill/stack-tool.ts) | stack_market —— 让用户/模型直接使用真实的 stack 市场（列包 / 装包）。 | 文件头 · createStackMarketTool |
| [`src/core/skills/archify/LICENSE`](../../src/core/skills/archify/LICENSE) | 许可条款 | 资源归类 |
| [`src/core/skills/archify/SKILL.md`](../../src/core/skills/archify/SKILL.md) | Archify | 文档标题/描述 |
| [`src/core/skills/archify/THIRD_PARTY_NOTICES.md`](../../src/core/skills/archify/THIRD_PARTY_NOTICES.md) | Third-party notices | 文档标题/描述 |
| [`src/core/skills/archify/assets/JetBrainsMono-OFL.txt`](../../src/core/skills/archify/assets/JetBrainsMono-OFL.txt) | 许可条款 | 资源归类 |
| [`src/core/skills/archify/assets/template.html`](../../src/core/skills/archify/assets/template.html) | \[PROJECT NAME] Architecture Diagram | 页面标题 |
| [`src/core/skills/archify/bin/archify.mjs`](../../src/core/skills/archify/bin/archify.mjs) | 定义：usage、fail、rejectCliArgument | 声明 |
| [`src/core/skills/archify/bin/open-artifact.mjs`](../../src/core/skills/archify/bin/open-artifact.mjs) | 提供接口：openArtifact、openLoopbackUrl | 导出 |
| [`src/core/skills/archify/bin/preview.mjs`](../../src/core/skills/archify/bin/preview.mjs) | 提供接口：startPreview、runPreview | 导出 |
| [`src/core/skills/archify/bin/visual-check.mjs`](../../src/core/skills/archify/bin/visual-check.mjs) | 提供接口：VISUAL_CHECK_VIEWPORTS、CHROME_NO_SANDBOX_ENV、sidecarPaths | 导出 |
| [`src/core/skills/archify/brand-marks/README.md`](../../src/core/skills/archify/brand-marks/README.md) | Built-in brand marks | 文档标题/描述 |
| [`src/core/skills/archify/brand-marks/catalog.json`](../../src/core/skills/archify/brand-marks/catalog.json) | 配置或数据字段：schemaVersion、marks、id | 字段名 |
| [`src/core/skills/archify/delta/architecture-delta.mjs`](../../src/core/skills/archify/delta/architecture-delta.mjs) | 提供接口：ArchitectureDeltaError、canonicalArchitecture、canonicalArchitectureJson | 导出 |
| [`src/core/skills/archify/examples/agent-run.lifecycle.json`](../../src/core/skills/archify/examples/agent-run.lifecycle.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/agent-tool-call.workflow.json`](../../src/core/skills/archify/examples/agent-tool-call.workflow.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/async-job-roundtrip.sequence.json`](../../src/core/skills/archify/examples/async-job-roundtrip.sequence.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/brand-aware-delivery.architecture.json`](../../src/core/skills/archify/examples/brand-aware-delivery.architecture.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/cache-miss-request.sequence.json`](../../src/core/skills/archify/examples/cache-miss-request.sequence.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/checkout-platform.base.architecture.json`](../../src/core/skills/archify/examples/checkout-platform.base.architecture.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/checkout-platform.head.architecture.json`](../../src/core/skills/archify/examples/checkout-platform.head.architecture.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/dataflow-product-analytics.html`](../../src/core/skills/archify/examples/dataflow-product-analytics.html) | Product Analytics Data Flow Diagram | 页面标题 |
| [`src/core/skills/archify/examples/deployment-release.lifecycle.json`](../../src/core/skills/archify/examples/deployment-release.lifecycle.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/event-stream.dataflow.json`](../../src/core/skills/archify/examples/event-stream.dataflow.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/incident-response.workflow.json`](../../src/core/skills/archify/examples/incident-response.workflow.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/lifecycle-agent-run.html`](../../src/core/skills/archify/examples/lifecycle-agent-run.html) | Agent Run Lifecycle Diagram | 页面标题 |
| [`src/core/skills/archify/examples/product-analytics.dataflow.json`](../../src/core/skills/archify/examples/product-analytics.dataflow.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/production-deployment.architecture.json`](../../src/core/skills/archify/examples/production-deployment.architecture.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/release-delivery.workflow.json`](../../src/core/skills/archify/examples/release-delivery.workflow.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/sequence-cache-miss-request.html`](../../src/core/skills/archify/examples/sequence-cache-miss-request.html) | Cache Miss Request Sequence Diagram | 页面标题 |
| [`src/core/skills/archify/examples/web-app-rendered.html`](../../src/core/skills/archify/examples/web-app-rendered.html) | Sample Web App Diagram | 页面标题 |
| [`src/core/skills/archify/examples/web-app.architecture.json`](../../src/core/skills/archify/examples/web-app.architecture.json) | 配置或数据字段：schema_version、diagram_type、meta | 字段名 |
| [`src/core/skills/archify/examples/workflow-agent-tool-call-rendered.html`](../../src/core/skills/archify/examples/workflow-agent-tool-call-rendered.html) | Agent Tool Call Workflow Diagram | 页面标题 |
| [`src/core/skills/archify/migrations/workflow-v2.mjs`](../../src/core/skills/archify/migrations/workflow-v2.mjs) | 提供接口：migrateWorkflowDocument、serializeMigratedWorkflow | 导出 |
| [`src/core/skills/archify/package.json`](../../src/core/skills/archify/package.json) | 配置或数据字段：name、version、private | 字段名 |
| [`src/core/skills/archify/recipes/scenarios.mjs`](../../src/core/skills/archify/recipes/scenarios.mjs) | 提供接口：SCENARIO_RECIPES、detectGuideLanguage、startPromptsFor | 导出 |
| [`src/core/skills/archify/references/authoring-contract.md`](../../src/core/skills/archify/references/authoring-contract.md) | Authoring contract | 文档标题/描述 |
| [`src/core/skills/archify/references/brand-marks.md`](../../src/core/skills/archify/references/brand-marks.md) | Brand marks | 文档标题/描述 |
| [`src/core/skills/archify/references/delivery-contract.md`](../../src/core/skills/archify/references/delivery-contract.md) | Delivery contract | 文档标题/描述 |
| [`src/core/skills/archify/references/viewer-runtime.md`](../../src/core/skills/archify/references/viewer-runtime.md) | Viewer Runtime reference | 文档标题/描述 |
| [`src/core/skills/archify/renderers/architecture/grid.mjs`](../../src/core/skills/archify/renderers/architecture/grid.mjs) | Grid placement for architecture IR (#8). Not auto-layout — fixed cell math only. | 文件头 · DEFAULT_GRID |
| [`src/core/skills/archify/renderers/architecture/render-architecture.mjs`](../../src/core/skills/archify/renderers/architecture/render-architecture.mjs) | 定义：measureComponent、boundaryRect、rectContains | 声明 |
| [`src/core/skills/archify/renderers/dataflow/README.md`](../../src/core/skills/archify/renderers/dataflow/README.md) | Data Flow Renderer | 文档标题/描述 |
| [`src/core/skills/archify/renderers/dataflow/render-dataflow.mjs`](../../src/core/skills/archify/renderers/dataflow/render-dataflow.mjs) | 定义：flowLabelSize、stageX、stageFrame | 声明 |
| [`src/core/skills/archify/renderers/lifecycle/README.md`](../../src/core/skills/archify/renderers/lifecycle/README.md) | Lifecycle Renderer | 文档标题/描述 |
| [`src/core/skills/archify/renderers/lifecycle/render-lifecycle.mjs`](../../src/core/skills/archify/renderers/lifecycle/render-lifecycle.mjs) | 定义：legendY、lifecycleAreaBottom、bandFor | 声明 |
| [`src/core/skills/archify/renderers/sequence/README.md`](../../src/core/skills/archify/renderers/sequence/README.md) | Sequence Renderer | 文档标题/描述 |
| [`src/core/skills/archify/renderers/sequence/render-sequence.mjs`](../../src/core/skills/archify/renderers/sequence/render-sequence.mjs) | 定义：participantX、messageGeometry、messageLabelBox | 声明 |
| [`src/core/skills/archify/renderers/shared/brand-marks.mjs`](../../src/core/skills/archify/renderers/shared/brand-marks.mjs) | 提供接口：findBrandMark、listBrandMarks、isPrivateBrandAddress | 导出 |
| [`src/core/skills/archify/renderers/shared/cli.mjs`](../../src/core/skills/archify/renderers/shared/cli.mjs) | 提供接口：loadDiagram、loadDiagramWithBrandMarks、writeDiagram | 导出 |
| [`src/core/skills/archify/renderers/shared/desktop-readability.mjs`](../../src/core/skills/archify/renderers/shared/desktop-readability.mjs) | 提供接口：DESKTOP_READABILITY_VIEWPORT、DESKTOP_READER_MIN_WIDTH、DESKTOP_READER_HORIZON… | 导出 |
| [`src/core/skills/archify/renderers/shared/diagnostics.mjs`](../../src/core/skills/archify/renderers/shared/diagnostics.mjs) | 提供接口：recordDiagnostic、withDiagnosticRecordingSuppressed、throwDiagnosticError | 导出 |
| [`src/core/skills/archify/renderers/shared/engineering-profiles.mjs`](../../src/core/skills/archify/renderers/shared/engineering-profiles.mjs) | 提供接口：deploymentOwnershipDiagnostics、validateEngineeringProfile | 导出 |
| [`src/core/skills/archify/renderers/shared/generated-brand-marks.mjs`](../../src/core/skills/archify/renderers/shared/generated-brand-marks.mjs) | Generated by scripts/generate-brand-marks.mjs from brand-marks/catalog.json. | 文件头 · BRAND_MARKS |
| [`src/core/skills/archify/renderers/shared/generated-validators.mjs`](../../src/core/skills/archify/renderers/shared/generated-validators.mjs) | Generated by scripts/generate-validators.mjs. Do not edit by hand. | 文件头 |
| [`src/core/skills/archify/renderers/shared/geometry.mjs`](../../src/core/skills/archify/renderers/shared/geometry.mjs) | Geometry helpers shared by all typed renderers. Every function here is | 文件头 · asArray |
| [`src/core/skills/archify/renderers/shared/i18n.mjs`](../../src/core/skills/archify/renderers/shared/i18n.mjs) | 提供接口：SUPPORTED_LOCALES、DEFAULT_LOCALE、escapeHtml | 导出 |
| [`src/core/skills/archify/renderers/shared/layout-report.mjs`](../../src/core/skills/archify/renderers/shared/layout-report.mjs) | Serialize computed layout for dry-run / inspect (#9). | 文件头 · componentBox |
| [`src/core/skills/archify/renderers/shared/legend.mjs`](../../src/core/skills/archify/renderers/shared/legend.mjs) | 提供接口：relationshipLegendObstacles、resolveLegend、legendFootprint | 导出 |
| [`src/core/skills/archify/renderers/shared/output-path.mjs`](../../src/core/skills/archify/renderers/shared/output-path.mjs) | 提供接口：canonicalFuturePath、pathsAlias、OutputPathError | 导出 |
| [`src/core/skills/archify/renderers/shared/repository-evidence.mjs`](../../src/core/skills/archify/renderers/shared/repository-evidence.mjs) | 提供接口：hasRepositoryEvidence、verifyRepositoryEvidence | 导出 |
| [`src/core/skills/archify/renderers/shared/repository-location.mjs`](../../src/core/skills/archify/renderers/shared/repository-location.mjs) | Repository identity and forge links are independent of local Git object checks. | 文件头 · parseRepositoryRemote |
| [`src/core/skills/archify/renderers/shared/text-fit.mjs`](../../src/core/skills/archify/renderers/shared/text-fit.mjs) | Single-line node text fitting, shared by every renderer. | 文件头 · nodeTextFit |
| [`src/core/skills/archify/renderers/shared/utils.mjs`](../../src/core/skills/archify/renderers/shared/utils.mjs) | 提供接口：renderDefinitions、renderSemanticSigil、renderCards | 导出 |
| [`src/core/skills/archify/renderers/shared/validator.mjs`](../../src/core/skills/archify/renderers/shared/validator.mjs) | 提供接口：validateSchema | 导出 |
| [`src/core/skills/archify/renderers/workflow/README.md`](../../src/core/skills/archify/renderers/workflow/README.md) | Workflow Renderer | 文档标题/描述 |
| [`src/core/skills/archify/renderers/workflow/render-workflow.mjs`](../../src/core/skills/archify/renderers/workflow/render-workflow.mjs) | 编译并输出工作流程图 | 入口：compileWorkflow |
| [`src/core/skills/archify/renderers/workflow/workflow-compiler.mjs`](../../src/core/skills/archify/renderers/workflow/workflow-compiler.mjs) | 定义：WorkflowLayoutFeedback、createLegacyLayout、authoredNodeWidth | 声明 |
| [`src/core/skills/archify/renderers/workflow/workflow-migration-geometry.mjs`](../../src/core/skills/archify/renderers/workflow/workflow-migration-geometry.mjs) | 提供接口：intrinsicWorkflow、planningWorkflow、createHorizontalRankMapper | 导出 |
| [`src/core/skills/archify/schemas/README.md`](../../src/core/skills/archify/schemas/README.md) | Archify JSON IR Schemas | 文档标题/描述 |
| [`src/core/skills/archify/schemas/architecture.schema.json`](../../src/core/skills/archify/schemas/architecture.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/schemas/common.schema.json`](../../src/core/skills/archify/schemas/common.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/schemas/dataflow.schema.json`](../../src/core/skills/archify/schemas/dataflow.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/schemas/lifecycle.schema.json`](../../src/core/skills/archify/schemas/lifecycle.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/schemas/sequence.schema.json`](../../src/core/skills/archify/schemas/sequence.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/schemas/workflow.schema.json`](../../src/core/skills/archify/schemas/workflow.schema.json) | 配置或数据字段：$schema、$id、title | 字段名 |
| [`src/core/skills/archify/scripts/check-render-output.mjs`](../../src/core/skills/archify/scripts/check-render-output.mjs) | 定义：addCheck、collectArrows、collectRelationshipLabelMasks | 声明 |
| [`src/core/skills/archify/scripts/check-update.mjs`](../../src/core/skills/archify/scripts/check-update.mjs) | 提供接口：checkForUpdate、acknowledgeUpdate | 导出 |
| [`src/core/skills/archify/scripts/render-examples.mjs`](../../src/core/skills/archify/scripts/render-examples.mjs) | Re-render every bundled example from its JSON IR. Installed skills keep HTML | 文件头 |
| [`src/core/skills/archify/scripts/update-contract.mjs`](../../src/core/skills/archify/scripts/update-contract.mjs) | 提供接口：SKILL_ID、EXPECTED_REPOSITORY、DEFAULT_MANIFEST_URL | 导出 |
| [`src/core/skills/archify/skill-release.json`](../../src/core/skills/archify/skill-release.json) | 配置或数据字段：schemaVersion、skillId、channel | 字段名 |
| [`src/core/skills/code-review/SKILL.md`](../../src/core/skills/code-review/SKILL.md) | Code Review | 文档标题/描述 |
| [`src/core/skills/conversation-to-prompt/SKILL.md`](../../src/core/skills/conversation-to-prompt/SKILL.md) | Conversation To Prompt | 文档标题/描述 |
| [`src/core/skills/find-simplifications/SKILL.md`](../../src/core/skills/find-simplifications/SKILL.md) | Find Simplifications | 文档标题/描述 |
| [`src/core/skills/interactive/SKILL.md`](../../src/core/skills/interactive/SKILL.md) | Interactive Form Question | 文档标题/描述 |
| [`src/core/skills/mermaid-diagram/SKILL.md`](../../src/core/skills/mermaid-diagram/SKILL.md) | Mermaid Diagram Generator | 文档标题/描述 |
| [`src/core/skills/pre-push-checks/SKILL.md`](../../src/core/skills/pre-push-checks/SKILL.md) | Pre-Push Checks | 文档标题/描述 |
| [`src/core/skills/prompt-optimization/SKILL.md`](../../src/core/skills/prompt-optimization/SKILL.md) | Prompt Optimization Skill | 文档标题/描述 |
| [`src/core/skills/prose-standard/SKILL.md`](../../src/core/skills/prose-standard/SKILL.md) | Prose Standard | 文档标题/描述 |
| [`src/core/skills/prose-standard/references/examples.md`](../../src/core/skills/prose-standard/references/examples.md) | Distilled prose examples | 文档标题/描述 |
| [`src/core/skills/skill-creator/SKILL.md`](../../src/core/skills/skill-creator/SKILL.md) | Skill Creator | 文档标题/描述 |
| [`src/core/skills/skill-creator/agents/analyzer.md`](../../src/core/skills/skill-creator/agents/analyzer.md) | Analyzer Agent | 文档标题/描述 |
| [`src/core/skills/skill-creator/agents/comparator.md`](../../src/core/skills/skill-creator/agents/comparator.md) | Comparator Agent | 文档标题/描述 |
| [`src/core/skills/skill-creator/agents/grader.md`](../../src/core/skills/skill-creator/agents/grader.md) | Grader Agent | 文档标题/描述 |
| [`src/core/skills/skill-creator/references/schemas.md`](../../src/core/skills/skill-creator/references/schemas.md) | JSON Schemas | 文档标题/描述 |
| [`src/core/skills/skill-creator/scripts/aggregate-benchmark.ts`](../../src/core/skills/skill-creator/scripts/aggregate-benchmark.ts) | aggregate-benchmark.ts — Aggregate eval results into a benchmark report. | 文件头 · aggregateBenchmark |
| [`src/core/skills/skill-creator/scripts/generate-review.ts`](../../src/core/skills/skill-creator/scripts/generate-review.ts) | generate-review.ts — Generate a standalone HTML review page for eval results. | 文件头 · generateReviewHtml |
| [`src/core/skills/skill-creator/scripts/is-main.ts`](../../src/core/skills/skill-creator/scripts/is-main.ts) | is-main.ts — ESM 下判断"本文件是不是被当作入口直接运行" 。 | 文件头 · isMainModule |
| [`src/core/skills/skill-creator/scripts/package-skill.ts`](../../src/core/skills/skill-creator/scripts/package-skill.ts) | package-skill.ts — Package a skill directory into a .zip file. | 文件头 |
| [`src/core/skills/skill-creator/scripts/quick-validate.ts`](../../src/core/skills/skill-creator/scripts/quick-validate.ts) | quick-validate.ts — Quick validation of a skill directory. | 文件头 · formatBytes |
| [`src/core/skills/skill-creator/scripts/run-eval.ts`](../../src/core/skills/skill-creator/scripts/run-eval.ts) | run-eval.ts — Skill eval runner. | 文件头 · loadEvals |
| [`src/core/skills/trim-cot-leakage/SKILL.md`](../../src/core/skills/trim-cot-leakage/SKILL.md) | Trimming Chain-of-Thought Leakage | 文档标题/描述 |
| [`src/core/skills/trim-cot-leakage/references/examples.md`](../../src/core/skills/trim-cot-leakage/references/examples.md) | Few-shot leakage examples | 文档标题/描述 |
| [`src/core/skills/trim-cot-leakage/references/recall-batteries.md`](../../src/core/skills/trim-cot-leakage/references/recall-batteries.md) | Recall batteries | 文档标题/描述 |
| [`src/core/slots/SlotBridge.tsx`](../../src/core/slots/SlotBridge.tsx) | SlotBridge — 连接 App.tsx 和 Cordis Slot Registry 的桥梁组件。 | 文件头 · SLOT_FALLBACK_MAX_RETRIES |
| [`src/core/slots/declarations.ts`](../../src/core/slots/declarations.ts) | 声明模块类型：./index.ts | 类型声明 |
| [`src/core/slots/declare-slots.ts`](../../src/core/slots/declare-slots.ts) | 框架级 Slot 声明 — 在 Cordis Context 初始化时声明所有 App 级别的 UI 槽位。 | 文件头 · declareAppSlots |
| [`src/core/slots/index.ts`](../../src/core/slots/index.ts) | 声明模块类型：../cordis/src/context.ts | 类型声明 |
| [`src/core/snapshot/index.ts`](../../src/core/snapshot/index.ts) | 提供接口：SnapshotService、getSnapshotService、type Snapshot | 导出 |
| [`src/core/snapshot/snapshot.ts`](../../src/core/snapshot/snapshot.ts) | 提供接口：SnapshotService、getSnapshotService | 导出 |
| [`src/core/squad/index.ts`](../../src/core/squad/index.ts) | 提供接口：getSquadManager、type Squad、type SquadWithMembers | 导出 |
| [`src/core/squad/squad-storage.ts`](../../src/core/squad/squad-storage.ts) | Squad Storage — DB CRUD for squads + squad_members tables | 文件头 · SquadStorage |
| [`src/core/squad/squad-tools.ts`](../../src/core/squad/squad-tools.ts) | Squad Tools — LLM 工具注册（团队模板入口） | 文件头 · createSquadListTool |
| [`src/core/squad/squad.ts`](../../src/core/squad/squad.ts) | Squad Manager — Leader-Member 多智能体协同编排 | 文件头 · getSquadManager |
| [`src/core/storage/account.ts`](../../src/core/storage/account.ts) | 提供接口：listAccounts、getAccount、getActiveAccount | 导出 |
| [`src/core/storage/agent-profile-storage.ts`](../../src/core/storage/agent-profile-storage.ts) | AgentProfileStorage — CRUD for agent_profiles table | 文件头 · AgentProfileStorage |
| [`src/core/storage/attachment-files.ts`](../../src/core/storage/attachment-files.ts) | 附件内容外置（第 80 波，路线收尾项之一） | 文件头 · DEFAULT_EXTERNALIZE_THRESHOLD |
| [`src/core/storage/bootstrap.ts`](../../src/core/storage/bootstrap.ts) | 存储迁移的启动引导（P3）：把 Rust 端口注册进端口注册表，并 如实上报 失败。 | 文件头 · ensureStoragePortRegistered |
| [`src/core/storage/compaction-state.ts`](../../src/core/storage/compaction-state.ts) | 压缩互斥标志（第 18 轮从 database.ts 搬出来）。 | 文件头 · isCompactionInProgress |
| [`src/core/storage/context-epochs.ts`](../../src/core/storage/context-epochs.ts) | 上下文检查点的运行时索引（ context_epochs 表）。 | 文件头 · epochRowsFromTimeline |
| [`src/core/storage/context-history.ts`](../../src/core/storage/context-history.ts) | 完整历史的数据层投影（UI 不再整会话读）。 | 文件头 · CONTEXT_HISTORY_PAGE_SIZE |
| [`src/core/storage/context-migration.ts`](../../src/core/storage/context-migration.ts) | 旧压缩历史的 best-effort 回填。 | 文件头 · migrateSessionLegacyHistory |
| [`src/core/storage/context-rollback.ts`](../../src/core/storage/context-rollback.ts) | 维护入口（完整历史面板「回滚到旧版」，二次确认）：一次性回滚迁移。 | 文件头 · rollbackSessionToClassicHidden |
| [`src/core/storage/context-switch.ts`](../../src/core/storage/context-switch.ts) | 段切换的 写入侧 （P0-3 / D1 / D3）—— 数据层实现。 | 文件头 · performSegmentSwitch |
| [`src/core/storage/credential-census.ts`](../../src/core/storage/credential-census.ts) | 凭据普查（第 62 轮；见 docs/CREDENTIALS-PLAN.md 阶段 0-c） | 文件头 · censusCredentialSettings |
| [`src/core/storage/credential-startup-report.ts`](../../src/core/storage/credential-startup-report.ts) | 启动期 凭据状态 的可见性（第 89 轮）。 | 文件头 · reportCredentialStartupIssues |
| [`src/core/storage/data-home-ledger.ts`](../../src/core/storage/data-home-ledger.ts) | 数据目录 台账 （第 62 轮；对标 dsh-desktop 的 desktop-data-directory.ts ）。 | 文件头 · LEDGER_VERSION |
| [`src/core/storage/data-root.ts`](../../src/core/storage/data-root.ts) | 应用数据根目录 —— 唯一来源是引擎解析出来的库路径 （第 62 轮）。 | 文件头 · rootFromDbPath |
| [`src/core/storage/display-state-backfill.ts`](../../src/core/storage/display-state-backfill.ts) | DisplayView 事实的 后台回填调度 （2026-12，审计点 6）。 | 文件头 · scheduleDisplayStateBackfill |
| [`src/core/storage/display-state.ts`](../../src/core/storage/display-state.ts) | 会话级 DisplayView 事实（2026-12）： session_display_fact / session_display_epoch | 文件头 · tokenCovers |
| [`src/core/storage/domain-store.ts`](../../src/core/storage/domain-store.ts) | 域存储的公共骨架（P3 第 12 段） | 文件头 · onceDomainReady |
| [`src/core/storage/domain-write-events.ts`](../../src/core/storage/domain-write-events.ts) | 域写订阅（第 6 轮）：让"数据变了"从 轮询 变成 通知 。 | 文件头 · subscribeDomainWrites |
| [`src/core/storage/event-archive.ts`](../../src/core/storage/event-archive.ts) | 事件保留：先无损预读，append_file sync 成功后按整行精确确认删除。 | 文件头 · DEFAULT_EVENT_KEEP_TYPES |
| [`src/core/storage/event-log.ts`](../../src/core/storage/event-log.ts) | Event Log — Append-only event storage | 文件头 · toSessionEvent |
| [`src/core/storage/event-page-reader.ts`](../../src/core/storage/event-page-reader.ts) | 事件分页读取的公共实现（2026-12 事件读收口）。 | 文件头 · EVENTS_PAGE_MAX_LIMIT |
| [`src/core/storage/event-projection.ts`](../../src/core/storage/event-projection.ts) | Event Projection — Derive LLM-facing messages from the event log | 文件头 · EventProjection |
| [`src/core/storage/event-types.ts`](../../src/core/storage/event-types.ts) | Event Sourcing — Session Event Types | 文件头 · registerCustomEventType |
| [`src/core/storage/file-change-storage.ts`](../../src/core/storage/file-change-storage.ts) | FileChangeStorage — Per-turn file change tracking persistence | 文件头 · TURN_FILE_CHANGE_WINDOW_ROWS |
| [`src/core/storage/goal-domain.ts`](../../src/core/storage/goal-domain.ts) | 长程目标模式的 数据层适配器 （ADR-0006 五张表）。 | 文件头 · readGoalRows |
| [`src/core/storage/health.ts`](../../src/core/storage/health.ts) | 存储健康态的 唯一判据 （第 18 轮新增）。 | 文件头 · storageUnavailable |
| [`src/core/storage/index.ts`](../../src/core/storage/index.ts) | 存储层的 对外门面 （第 18 轮：旧引擎的再导出已删除）。 | 文件头 · runDatabaseMaintenance |
| [`src/core/storage/legacy-free-model.ts`](../../src/core/storage/legacy-free-model.ts) | 一次性清理已移除的 Our Free Model（免费模型插件）。 | 文件头 · purgeRemovedFreeModelState |
| [`src/core/storage/maintenance-schedule.ts`](../../src/core/storage/maintenance-schedule.ts) | 维护任务的空闲闸 （第 46 波 ✓，治本 ✓ 不靠提示词 ✗）。 | 文件头 · waitForIdle |
| [`src/core/storage/maintenance.ts`](../../src/core/storage/maintenance.ts) | 启动维护（第 18 轮，从 database.ts 抽出来）。 | 文件头 · INDEX_REBUILD_MARKER |
| [`src/core/storage/memory-extraction-source.ts`](../../src/core/storage/memory-extraction-source.ts) | 记忆提取源（P0-1）： 数据层出口 。 | 文件头 · extractionMessages |
| [`src/core/storage/message-write-buffer.ts`](../../src/core/storage/message-write-buffer.ts) | 流式消息写入缓冲（P0 存储止血）。 | 文件头 · STREAMING_MESSAGE_FLUSH_MS |
| [`src/core/storage/message.ts`](../../src/core/storage/message.ts) | 处理会话消息写入、附件与历史分页 | 入口：MessageAttachment |
| [`src/core/storage/migration.ts`](../../src/core/storage/migration.ts) | 提供接口：migrateFromLocalStorage、clearLocalStorage | 导出 |
| [`src/core/storage/persist-alert-gate.ts`](../../src/core/storage/persist-alert-gate.ts) | 常驻失败提示的 呈现闸门 （P0-2：App 侧去重不能是终身的）。 | 文件头 · decidePersistAlertPresentation |
| [`src/core/storage/persist-failure.ts`](../../src/core/storage/persist-failure.ts) | 持久化失败上报（第 87 波审计）。 | 文件头 · setPersistFailureListener |
| [`src/core/storage/persist-stats.ts`](../../src/core/storage/persist-stats.ts) | saveMessages 的 成本账 ✓（第 45 波，目标② —— 先加留档、别先改逻辑 ✓，交接 §9 ✓）。 | 文件头 · noteSaveBatch |
| [`src/core/storage/port.ts`](../../src/core/storage/port.ts) | 存储端口（P0，第 92 波）—— SQLite 迁移到 Rust 的 唯一 调用面。 | 文件头 · StorageError |
| [`src/core/storage/project.ts`](../../src/core/storage/project.ts) | ProjectStorage —— projects 表的读写（P5 第 1 段：接入域端口） | 文件头 · listProjects |
| [`src/core/storage/prompt-draft.ts`](../../src/core/storage/prompt-draft.ts) | Prompt Draft Storage — Prompt 草稿版本管理 | 文件头 · savePromptDraft |
| [`src/core/storage/quiet-log.ts`](../../src/core/storage/quiet-log.ts) | 存储失败的 安静落盘通道 （存储错误 UX，第 2 版）。 | 文件头 · StorageError |
| [`src/core/storage/recovery-restore.ts`](../../src/core/storage/recovery-restore.ts) | 「损坏恢复」时把 从坏库里抢救出来的项目 / 会话归属 还原回索引。 | 文件头 · BLOCKED_RESTORE_KEYS |
| [`src/core/storage/rust-port.ts`](../../src/core/storage/rust-port.ts) | 连接前端存储与 Rust 命令端口 | 入口：storage_invoke |
| [`src/core/storage/secret-cache.ts`](../../src/core/storage/secret-cache.ts) | 解封后的密钥 内存缓存 （第 62 轮）。 | 文件头 · cacheSealedKey |
| [`src/core/storage/secret-store.ts`](../../src/core/storage/secret-store.ts) | 凭据封存的水合与迁移（第 62 轮；方案 docs/CREDENTIALS-PLAN.md 阶段 1 的 ②③）。 | 文件头 · PLAINTEXT_FALLBACK_KEY |
| [`src/core/storage/secret-write-guard.ts`](../../src/core/storage/secret-write-guard.ts) | 凭据的 写回闸门 （第 62 轮；真机复量抓出来的缺陷的修法）。 | 文件头 · SEALED_FIELD |
| [`src/core/storage/self-heal.ts`](../../src/core/storage/self-heal.ts) | 启动自检：用户内容"无故消失"时自动从旧库恢复（第 32 轮） | 文件头 · guardContentBeforeSessionOpen |
| [`src/core/storage/session-jsonl.ts`](../../src/core/storage/session-jsonl.ts) | 会话的持久追加日志（JSONL）—— 对齐 DSH 的 dsh-session-persistence-jsonl （第 78 波） | 文件头 · SESSION_LOG_VERSION_ERROR_CODE |
| [`src/core/storage/session-log-bridge.ts`](../../src/core/storage/session-log-bridge.ts) | 会话追加日志 ↔ SQLite 索引的桥接（第 78 波） | 文件头 · DEFAULT_BACKFILL_PAGE_LIMIT |
| [`src/core/storage/session-project.ts`](../../src/core/storage/session-project.ts) | 「会话 → 项目根路径」的 唯一实现 （第 191 波：全仓搜同类的收口）。 | 文件头 · sessionProjectPath |
| [`src/core/storage/session-tombstones.ts`](../../src/core/storage/session-tombstones.ts) | 本进程内的"会话已删除"墓碑。 | 文件头 · markSessionDeleted |
| [`src/core/storage/session.ts`](../../src/core/storage/session.ts) | 第 45 轮： getEventLog 的 import 已随"fork 不再复制事件日志"一起删除 | 文件头 · isChildSession |
| [`src/core/storage/settings.ts`](../../src/core/storage/settings.ts) | 提供接口：getSetting、setSetting、removeSetting | 导出 |
| [`src/core/storage/spill.ts`](../../src/core/storage/spill.ts) | 超大工具结果的溢出保存（spill）—— 对齐 DSH 的做法（第 76 波） | 文件头 · DEFAULT_MAX_INLINE_BYTES |
| [`src/core/storage/sync-engine.ts`](../../src/core/storage/sync-engine.ts) | 多设备同步引擎（25 号文 P2 · 多设备 Host 同步）。 | 文件头 · SYNC_CONFIG_CHANGED_EVENT |
| [`src/core/storage/sync-local-store.ts`](../../src/core/storage/sync-local-store.ts) | 多设备同步（25 号文 P2）的 本机端口实现 ：把会话事件、会话表、记忆接到 | 文件头 · LOCAL_SYNC_SESSION_LIST_MAX |
| [`src/core/storage/thread-history.ts`](../../src/core/storage/thread-history.ts) | Thread History 的 数据层实现 （P0-2）：检索 / 回读 / 分段 / 分隔锚点 / 诊断。 | 文件头 · searchHistoryFor |
| [`src/core/storage/transcript-cache.ts`](../../src/core/storage/transcript-cache.ts) | TranscriptCache — Cache LLM request/response pairs to reduce token waste | 文件头 · TranscriptCache |
| [`src/core/storage/turn-outline.ts`](../../src/core/storage/turn-outline.ts) | 完整会话轮次大纲 （ messages.turn_outline ）—— 右侧导航轨道的数据源。 | 文件头 · TURN_OUTLINE_PREVIEW_CHARS |
| [`src/core/storage/v2-session.ts`](../../src/core/storage/v2-session.ts) | 提供接口：loadV2Sessions、saveV2Session | 导出 |
| [`src/core/storage/write-audit.ts`](../../src/core/storage/write-audit.ts) | 存储写操作审计（第 31 轮事故的产物， 长期保留 ） | 文件头 · recordWrite |
| [`src/core/store.ts`](../../src/core/store.ts) | 提供接口：useProjectStore | 导出 |
| [`src/core/subagent/admission.ts`](../../src/core/subagent/admission.ts) | 子代理启动闸门（第 186 波，长尾效率）。 | 文件头 · DEFAULT_SUBAGENT_ADMISSION_LIMITS |
| [`src/core/subagent/index.ts`](../../src/core/subagent/index.ts) | 类型 + parseTaskResult 从 subagent.ts 导出 | 文件头 · setGlobalSubagentRuntime |
| [`src/core/subagent/runtime-types.ts`](../../src/core/subagent/runtime-types.ts) | Subagent Runtime Types — 对标 DSH @deepseek-ai/dsh-subagent/types.ts | 文件头 · SubagentStopReason |
| [`src/core/subagent/runtime.ts`](../../src/core/subagent/runtime.ts) | SubagentRuntime — 对标 DSH SubagentRuntime + SubagentContinuationManager | 文件头 · SubagentRuntime |
| [`src/core/subagent/spawn-in-process-provider.ts`](../../src/core/subagent/spawn-in-process-provider.ts) | InProcessSpawnProvider — 对标 DSH @deepseek-ai/dsh-subagent-spawn-in-process | 文件头 · InProcessSpawnProvider |
| [`src/core/subagent/subagent-session.ts`](../../src/core/subagent/subagent-session.ts) | 子智能体会话行补齐（任务 C-2 / 第 91 波） | 文件头 · ensureSubagentSession |
| [`src/core/subagent/subagent.ts`](../../src/core/subagent/subagent.ts) | 第 102 轮：这里原本有一句 import type { ProcessorEvent } from "../llm/processor"; | 文件头 · parseTaskResult |
| [`src/core/subagent/tool-call-recorder.ts`](../../src/core/subagent/tool-call-recorder.ts) | Bot/子智能体回合的 工具调用落库记录器 （ LLMEngine.processSubagent 专用）。 | 文件头 · createSubagentToolCallRecorder |
| [`src/core/telemetry/telemetry.ts`](../../src/core/telemetry/telemetry.ts) | Telemetry — 采集器和 OpenTelemetry 导出 | 文件头 · refreshTelemetryProjection |
| [`src/core/theme/appearance-modes.ts`](../../src/core/theme/appearance-modes.ts) | 外观档位的 唯一真相源 ：高对比 + 密度（第 159 轮 P2-1）。 | 文件头 · DEFAULT_CONTRAST |
| [`src/core/theme/contrast-checker.ts`](../../src/core/theme/contrast-checker.ts) | contrast-checker — WCAG 2.1 对比度计算工具 | 文件头 · channelLinear |
| [`src/core/theme/index.ts`](../../src/core/theme/index.ts) | 主题系统入口 | 文件头 · ThemeManager |
| [`src/core/theme/presets.ts`](../../src/core/theme/presets.ts) | 皮肤预设配置 | 文件头 · DEFAULT_DARK |
| [`src/core/theme/skin-tokens.ts`](../../src/core/theme/skin-tokens.ts) | 插件皮肤兼容契约（Skin Token Contract）——插件影响 UI/UX 时的皮肤兼容机制。 | 文件头 · CORE_SKIN_TOKENS |
| [`src/core/theme/theme-default.ts`](../../src/core/theme/theme-default.ts) | 主题档位的 唯一真相源 （第 36 波；第 60 波补「启动期有效值」）。 | 文件头 · DEFAULT_THEME |
| [`src/core/theme/theme-extractor.ts`](../../src/core/theme/theme-extractor.ts) | 主题色提取器 | 文件头 · ThemeExtractor |
| [`src/core/theme/theme-manager.ts`](../../src/core/theme/theme-manager.ts) | 主题管理器（重构版） | 文件头 · readCachedSkin |
| [`src/core/theme/theme-resync.ts`](../../src/core/theme/theme-resync.ts) | 皮肤/首屏镜像的 开始读取门 与 事后校正 （第 45 轮 D-17）。 | 文件头 · setupThemeSkinResync |
| [`src/core/theme/types.ts`](../../src/core/theme/types.ts) | 皮肤系统类型定义 | 文件头 · SkinId |
| [`src/core/theme/ui-layer.ts`](../../src/core/theme/ui-layer.ts) | unslop v2 覆盖层的启用档（ data-ui ）。 | 文件头 · UI_LAYER_STORAGE_KEY |
| [`src/core/theme/ui-scale.ts`](../../src/core/theme/ui-scale.ts) | 整页缩放的单一判据。 | 文件头 · getUiZoomScale |
| [`src/core/theme/unslop-tokens.css`](../../src/core/theme/unslop-tokens.css) | unslop v2 · 调色板（ 唯一真相源 ） | 文件头 |
| [`src/core/theme/use-skin.ts`](../../src/core/theme/use-skin.ts) | 皮肤系统 React Hook | 文件头 · useSkin |
| [`src/core/theme/wcag-luminance.json`](../../src/core/theme/wcag-luminance.json) | 配置或数据字段：_why、srgbLinearThreshold、note | 字段名 |
| [`src/core/time/local-time.ts`](../../src/core/time/local-time.ts) | 本地时间的唯一口径 （ TIME-SINGLE-SOURCE / TIME-WINDOW- / TIME-DST- ）。 | 文件头 · localTimePartsAt |
| [`src/core/types.ts`](../../src/core/types.ts) | 提供接口：Project、Session、Attachment | 导出 |
| [`src/core/ui-font.ts`](../../src/core/ui-font.ts) | ui-font — 全局字号缩放（D1：让设置页字号滑杆真正生效） | 文件头 · resolveUiFontPx |
| [`src/core/ui-plugins/gating.ts`](../../src/core/ui-plugins/gating.ts) | UI 插件禁用门控 —— 「插件管理器禁用 = 不装配 provider」的判定。 | 文件头 · GATED_PROVIDERS |
| [`src/core/ui-plugins/index.ts`](../../src/core/ui-plugins/index.ts) | UI 插件包入口 — 导出所有 UI 插件包。 | 文件头 · loadUIPlugins |
| [`src/core/ui-plugins/slots.ts`](../../src/core/ui-plugins/slots.ts) | 声明模块类型：../slots/index.ts | 类型声明 |
| [`src/core/ui-plugins/ui-conversation/index.ts`](../../src/core/ui-plugins/ui-conversation/index.ts) | @codem/ui-conversation — 会话 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-cordis/index.tsx`](../../src/core/ui-plugins/ui-cordis/index.tsx) | @codem/ui-cordis — Cordis 管理面板 UI 插件 | 文件头 · apply |
| [`src/core/ui-plugins/ui-market/index.ts`](../../src/core/ui-plugins/ui-market/index.ts) | @codem/ui-market — 插件市场 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-misc/index.ts`](../../src/core/ui-plugins/ui-misc/index.ts) | @codem/ui-misc — 杂项 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-panels/index.ts`](../../src/core/ui-plugins/ui-panels/index.ts) | @codem/ui-panels — 面板/对话框 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-settings/index.ts`](../../src/core/ui-plugins/ui-settings/index.ts) | @codem/ui-settings — 设置 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-sidebar/index.ts`](../../src/core/ui-plugins/ui-sidebar/index.ts) | @codem/ui-sidebar — 侧边栏 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-skin-default/index.ts`](../../src/core/ui-plugins/ui-skin-default/index.ts) | @codem/skin-default — 默认皮肤插件 | 文件头 · apply |
| [`src/core/ui-plugins/ui-skin-pet/index.ts`](../../src/core/ui-plugins/ui-skin-pet/index.ts) | @codem/skin-pet — 宠物皮肤插件 | 文件头 · apply |
| [`src/core/ui-plugins/ui-theme/index.ts`](../../src/core/ui-plugins/ui-theme/index.ts) | @codem/ui-theme — 主题 UI 插件包 | 文件头 · apply |
| [`src/core/ui-plugins/ui-tool/index.ts`](../../src/core/ui-plugins/ui-tool/index.ts) | @codem/ui-tool — 工具调用展示 UI 插件包 | 文件头 · apply |
| [`src/core/ui/aria-label-form.ts`](../../src/core/ui/aria-label-form.ts) | 给"只有视觉标签"的表单控件补可访问名（Batch 6C）。 | 文件头 · labelFormControls |
| [`src/core/ui/bottom-tab-entries.ts`](../../src/core/ui/bottom-tab-entries.ts) | 主对话区 顶部页签栏 的成员清单与「其它可达入口」登记（第 233 波改造）。 | 文件头 · BOTTOM_PANEL_GATE_FLAGS |
| [`src/core/ui/diff-view.ts`](../../src/core/ui/diff-view.ts) | 桌面 Diff 模型入口（ 适配器 ）。 | 文件头 |
| [`src/core/ui/edge-fade.ts`](../../src/core/ui/edge-fade.ts) | 滚动边缘渐隐（mask）—— 纯几何计算，便于判据直接测。 | 文件头 · EDGE_FADE_FEATHER_PX |
| [`src/core/ui/generated-files-cleanup.ts`](../../src/core/ui/generated-files-cleanup.ts) | 「清理过程文件」的物理删除 —— 从 ChatPanel.tsx / NbChatPanel.tsx 里抽出来的 唯一实现 。 | 文件头 · deleteGeneratedFiles |
| [`src/core/ui/loop-owned-message.ts`](../../src/core/ui/loop-owned-message.ts) | App 级消息的 归属投递 （"跨会话污染"与"不在屏就静默丢"两面一起修）—— 从 App.tsx 抽出来。 | 文件头 · deliverOwnedMessage |
| [`src/core/ui/loop-stream-state.ts`](../../src/core/ui/loop-stream-state.ts) | 回合（turn）流式文本的 归属路由 与 保尾 收尾 —— 从 App.tsx 里抽出来的纯逻辑。 | 文件头 · isSessionOnScreen |
| [`src/core/ui/message-suffix.ts`](../../src/core/ui/message-suffix.ts) | 「这条 assistant 之后还有没有 assistant」的 一次后缀扫描 （第 233 轮审计 · P1 流式卡顿）。 | 文件头 · computeHasAssistantAfter |
| [`src/core/ui/modal-close-target.ts`](../../src/core/ui/modal-close-target.ts) | 「关掉最上层弹窗」的目标查找（Batch 6C 无障碍）。 | 文件头 · findTopmostModalCloseButton |
| [`src/core/ui/native-dialog.ts`](../../src/core/ui/native-dialog.ts) | 原生确认框 / 提示框的 统一入口 （第 72 轮真机走查发现的缺陷） | 文件头 · confirmDialog |
| [`src/core/ui/roving-focus.ts`](../../src/core/ui/roving-focus.ts) | roving focus 的 纯逻辑 ：按键 → 下一个焦点下标。 | 文件头 · isRovingKey |
| [`src/core/ui/scroll-pinning.ts`](../../src/core/ui/scroll-pinning.ts) | 流式滚动的「图钉」判定 —— 纯函数，便于判据直接测（不依赖布局引擎）。 | 文件头 · SCROLL_PIN_TOLERANCE_PX |
| [`src/core/ui/sound-cues.ts`](../../src/core/ui/sound-cues.ts) | 合成提示音（WebAudio， 零素材 ）。 | 文件头 · SOUND_CUES_SETTING_KEY |
| [`src/core/ui/view-transition.ts`](../../src/core/ui/view-transition.ts) | 共享元素转场（View Transitions API）的 安全封装 。 | 文件头 · supportsViewTransitions |
| [`src/core/ui/virtual-window.ts`](../../src/core/ui/virtual-window.ts) | 可视区虚拟窗口计算（ 有界窗口内的消息块 ）。 | 文件头 · estimateMessageHeight |
| [`src/core/update/check-update.ts`](../../src/core/update/check-update.ts) | 「检查更新」的判定与措辞（第 62 轮；对标 dsh-desktop 的"清单回显校验"）。 | 文件头 · parseVersion |
| [`src/core/update/download-progress.ts`](../../src/core/update/download-progress.ts) | 「检查更新」下载进度的换算（第 204 波，用户实报）。 | 文件头 · emptyProgress |
| [`src/core/update/update-retry.ts`](../../src/core/update/update-retry.ts) | 更新包下载的 有界重试 与 可读错误 （第 82 轮；关闭 GAP-LIST.md 的 O-9） | 文件头 · MAX_DOWNLOAD_ATTEMPTS |
| [`src/core/utils/bytes.ts`](../../src/core/utils/bytes.ts) | 字节数的 唯一 人读形态（第 191 波：把「同一事实四份实现」收敛成一份）。 | 文件头 · formatBytes |
| [`src/core/utils/credential-shapes.ts`](../../src/core/utils/credential-shapes.ts) | 凭据「值形状」的唯一来源 （第 188 波 R5 收口）。 | 文件头 · CREDENTIAL_SHAPES |
| [`src/core/utils/fetch-with-timeout.ts`](../../src/core/utils/fetch-with-timeout.ts) | fetch with timeout — 统一网络请求超时封装。 | 文件头 · fetchWithTimeout |
| [`src/core/utils/ps-command.ts`](../../src/core/utils/ps-command.ts) | PowerShell command-line argument quoting utilities. | 文件头 · psQuote |
| [`src/core/utils/redact.ts`](../../src/core/utils/redact.ts) | Secret redaction — shared across memory, recovery, logs and diagnostics. | 文件头 · redactSecrets |
| [`src/core/utils/safe-json.ts`](../../src/core/utils/safe-json.ts) | D2-4: 公共安全 JSON 解析工具 — 防止数据库字段损坏导致崩溃 | 文件头 · safeJsonParse |
| [`src/core/wechat-bridge/wechat-bridge.ts`](../../src/core/wechat-bridge/wechat-bridge.ts) | WeChat Bridge — 微信 ClawBot（iLink 协议）Codem 引擎桥（实现线 A 的 TS 半层） | 文件头 · sanitizePeerId |
| [`src/core/zvec-grep/artifacts.ts`](../../src/core/zvec-grep/artifacts.ts) | zvec-grep 运行时安装的 Rust command 封装。 | 文件头 · downloadFileExt |
| [`src/core/zvec-grep/index.ts`](../../src/core/zvec-grep/index.ts) | zvec-grep（zg）语义检索运行时服务 —— 模块出口。 | 文件头 · getRuntimeStatus |
| [`src/core/zvec-grep/runtime.ts`](../../src/core/zvec-grep/runtime.ts) | 运行时目录规划 + node 检测/决策（纯函数，便于单测）。 | 文件头 · buildZvecPaths |
| [`src/core/zvec-grep/service.ts`](../../src/core/zvec-grep/service.ts) | zvec-grep 运行时编排服务。 | 文件头 · getRuntimeStatus |
| [`src/core/zvec-grep/types.ts`](../../src/core/zvec-grep/types.ts) | zvec-grep（zg）语义检索运行时常量、模型清单与状态类型。 | 文件头 · ZVEC_REL_DIR |

<a id="files-19"></a>

## src/plugins/ · 内置功能插件

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src/plugins/library-ops/README.md`](../../src/plugins/library-ops/README.md) | @codem/ui-library-ops — 图书馆运营监控（Library Ops Monitor） | 文档标题/描述 |
| [`src/plugins/library-ops/components/LibraryOpsBoardView.tsx`](../../src/plugins/library-ops/components/LibraryOpsBoardView.tsx) | LibraryOpsBoardView —— 「看板」页签的接管视图（渲染在 task-center.board slot 里）。 | 文件头 · LibraryOpsBoardView |
| [`src/plugins/library-ops/components/LibraryOpsSceneView.tsx`](../../src/plugins/library-ops/components/LibraryOpsSceneView.tsx) | LibraryOpsSceneView —— 「子智能体」页签的接管视图（渲染在 task-center.subagents slot 里）。 | 文件头 · LibraryOpsSceneView |
| [`src/plugins/library-ops/components/LibraryOpsUsageEmbed.tsx`](../../src/plugins/library-ops/components/LibraryOpsUsageEmbed.tsx) | LibraryOpsUsageEmbed —— 贡献给宿主「任务管理 → 概览」页签的「用量」区块。 | 文件头 · LibraryOpsUsageEmbed |
| [`src/plugins/library-ops/components/LibraryOpsViewShell.tsx`](../../src/plugins/library-ops/components/LibraryOpsViewShell.tsx) | LibraryOpsViewShell —— 两个宿主页签共用的外壳（状态条 + 左侧子导航 + 内容区 + 可选事件流）。 | 文件头 · useLibraryOpsSampling |
| [`src/plugins/library-ops/components/icons.tsx`](../../src/plugins/library-ops/components/icons.tsx) | 图书馆插件的图标映射 —— 全部来自项目统一图标库 lucide-react 。 | 文件头 · LO_ICONS |
| [`src/plugins/library-ops/components/library/CharacterActor.tsx`](../../src/plugins/library-ops/components/library/CharacterActor.tsx) | CharacterActor —— 图书馆内的一个动画角色（SVG + CSS 关键帧）。 | 文件头 · CharacterActor |
| [`src/plugins/library-ops/components/library/LibraryScene.tsx`](../../src/plugins/library-ops/components/library/LibraryScene.tsx) | LibraryScene —— 图书馆主场景（等距 2.5D）。 | 文件头 · LibraryScene |
| [`src/plugins/library-ops/components/library/PixelLibraryScene.tsx`](../../src/plugins/library-ops/components/library/PixelLibraryScene.tsx) | PixelLibraryScene —— 像素美术图书馆场景（默认场景）。 | 文件头 · PixelLibraryScene |
| [`src/plugins/library-ops/components/library/SceneFurniture.tsx`](../../src/plugins/library-ops/components/library/SceneFurniture.tsx) | SceneFurniture —— 图书馆家具（等距矢量绘制）。 | 文件头 · SceneFurniture |
| [`src/plugins/library-ops/components/library/iso.ts`](../../src/plugins/library-ops/components/library/iso.ts) | 等距几何工具 —— 场景渲染的唯一坐标来源。 | 文件头 · TILE_W |
| [`src/plugins/library-ops/components/monitor/CostPanel.tsx`](../../src/plugins/library-ops/components/monitor/CostPanel.tsx) | CostPanel —— 用量 / 成本页（对标 lobster-pet TokenBar + 累计消耗卡）。 | 文件头 · CostPanel |
| [`src/plugins/library-ops/components/monitor/ErrorsPanel.tsx`](../../src/plugins/library-ops/components/monitor/ErrorsPanel.tsx) | ErrorsPanel —— 异常 / 阻塞页。 | 文件头 · ErrorsPanel |
| [`src/plugins/library-ops/components/monitor/EventList.tsx`](../../src/plugins/library-ops/components/monitor/EventList.tsx) | EventList —— 实时事件流列表（总览卡与右侧事件流共用）。 | 文件头 · EventList |
| [`src/plugins/library-ops/components/monitor/LibraryPanel.tsx`](../../src/plugins/library-ops/components/monitor/LibraryPanel.tsx) | LibraryPanel —— 图书馆场景页（本插件的核心视图）。 | 文件头 · LibraryPanel |
| [`src/plugins/library-ops/components/monitor/OverviewPanel.tsx`](../../src/plugins/library-ops/components/monitor/OverviewPanel.tsx) | OverviewPanel —— 运营总览。 | 文件头 · OverviewPanel |
| [`src/plugins/library-ops/components/monitor/SceneImageCard.tsx`](../../src/plugins/library-ops/components/monitor/SceneImageCard.tsx) | SceneImageCard —— 设置页的「场景图片」卡片。 | 文件头 · SceneImageCard |
| [`src/plugins/library-ops/components/monitor/SettingsPanel.tsx`](../../src/plugins/library-ops/components/monitor/SettingsPanel.tsx) | SettingsPanel —— 插件设置（仅影响本插件，不写入宿主设置）。 | 文件头 · SettingsPanel |
| [`src/plugins/library-ops/components/monitor/TimelinePanel.tsx`](../../src/plugins/library-ops/components/monitor/TimelinePanel.tsx) | TimelinePanel —— 时间线页（对标 lobster-pet 的实时事件流 / CronList ）。 | 文件头 · TimelinePanel |
| [`src/plugins/library-ops/components/monitor/ToolsPanel.tsx`](../../src/plugins/library-ops/components/monitor/ToolsPanel.tsx) | ToolsPanel —— 工具活动页。 | 文件头 · ToolsPanel |
| [`src/plugins/library-ops/components/monitor/charts.tsx`](../../src/plugins/library-ops/components/monitor/charts.tsx) | 监控图表原语 —— 迷你折线 / 环形 / 热力图 / 条形 / 进度环。 | 文件头 · Sparkline |
| [`src/plugins/library-ops/components/monitor/common.tsx`](../../src/plugins/library-ops/components/monitor/common.tsx) | 监控面板公共组件 —— 卡片 / KPI 卡 / 空态 / 标签 / 段落标题。 | 文件头 · Card |
| [`src/plugins/library-ops/components/monitor/labels.ts`](../../src/plugins/library-ops/components/monitor/labels.ts) | 监控面板的展示文案与颜色映射（跨面板复用，避免同一语义在多处各写一遍）。 | 文件头 · eventKindLabel |
| [`src/plugins/library-ops/core/format.ts`](../../src/plugins/library-ops/core/format.ts) | 展示格式化工具 —— 全插件共用的数值/时间格式化（保证同一指标在各面板口径一致）。 | 文件头 · formatTokens |
| [`src/plugins/library-ops/core/pathfinder.ts`](../../src/plugins/library-ops/core/pathfinder.ts) | 图书馆寻路 —— 网格 BFS（对标 ClawLibrary core/pathfinder.ts 的 | 文件头 · isWalkable |
| [`src/plugins/library-ops/core/pixel-path.ts`](../../src/plugins/library-ops/core/pixel-path.ts) | 像素场景寻路 —— 基于 ClawLibrary 的 walkGraph（20 节点 / 19 边）做 BFS 路由。 | 文件头 · currentWalkNodes |
| [`src/plugins/library-ops/core/pixel-scene.ts`](../../src/plugins/library-ops/core/pixel-scene.ts) | 像素场景引擎 —— 把「快照」推进为「图书馆像素场景里的动画运行态」。 | 文件头 · PIXEL_WALK_SPEED |
| [`src/plugins/library-ops/core/room-hit-area.ts`](../../src/plugins/library-ops/core/room-hit-area.ts) | 同一块 bounds 上承载多个岗位时的 热区切分 —— 让两个岗位都能点到。 | 文件头 · MIN_BAND |
| [`src/plugins/library-ops/core/scene-align.ts`](../../src/plugins/library-ops/core/scene-align.ts) | 场景自动对位 —— 让「上传的场景图」自动对齐到内置布局，省掉手工拖拽。 | 文件头 · ALIGN_GRID_W |
| [`src/plugins/library-ops/core/scene-engine.ts`](../../src/plugins/library-ops/core/scene-engine.ts) | 场景引擎 —— 把「快照（角色 + 状态）」推进为「图书馆内的动画运行态」。 | 文件头 · WALK_TILES_PER_SEC |
| [`src/plugins/library-ops/core/scene-image-db.ts`](../../src/plugins/library-ops/core/scene-image-db.ts) | 场景图片持久化 —— IndexedDB（Blob 原样存，不转 base64）。 | 文件头 · SCENE_IMAGE_DB_NAME |
| [`src/plugins/library-ops/core/scene-image.ts`](../../src/plugins/library-ops/core/scene-image.ts) | 场景图片（自定义 / 内置预设）—— 纯逻辑层。 | 文件头 · SCENE_IMAGE_MAX_BYTES |
| [`src/plugins/library-ops/core/scene-view.ts`](../../src/plugins/library-ops/core/scene-view.ts) | 场景取景（view）的纯计算 —— 「适应窗口算出来的缩放」与「用户手动缩放的下限」是两个概念 。 | 文件头 · PIXEL_SCENE_SCALE |
| [`src/plugins/library-ops/core/telemetry-adapter.ts`](../../src/plugins/library-ops/core/telemetry-adapter.ts) | 遥测适配层 —— 把 Codem 的真实运行数据映射成图书馆快照。 | 文件头 · loadDefaultDeps |
| [`src/plugins/library-ops/data/characters.ts`](../../src/plugins/library-ops/data/characters.ts) | 角色外观生成器 —— 为每个团队角色 / 子智能体「生成」一个不同的动画角色。 | 文件头 · CHARACTER_PALETTES |
| [`src/plugins/library-ops/data/layout-override.ts`](../../src/plugins/library-ops/data/layout-override.ts) | 场景对位覆盖层（Layout Override）—— 让「内置布局」可以被用户拖动后覆盖。 | 文件头 · EMPTY_LAYOUT |
| [`src/plugins/library-ops/data/library-map.ts`](../../src/plugins/library-ops/data/library-map.ts) | 图书馆平面图 —— 等距（isometric）瓦片地图。 | 文件头 · TILE_WIDTH |
| [`src/plugins/library-ops/data/pixel-art.ts`](../../src/plugins/library-ops/data/pixel-art.ts) | 像素美术资源清单（数据层）—— 把 public/library-ops/ 里的第三方资源 | 文件头 · ASSET_BASE |
| [`src/plugins/library-ops/index.ts`](../../src/plugins/library-ops/index.ts) | @codem/ui-library-ops —— 图书馆运营监控（Library Ops Monitor） | 文件头 · LibraryOpsBoardView |
| [`src/plugins/library-ops/store.ts`](../../src/plugins/library-ops/store.ts) | Library Ops 插件状态 —— zustand store（插件私有，不进入宿主 store）。 | 文件头 · SERIES_CAP |
| [`src/plugins/library-ops/styles/library-ops.css`](../../src/plugins/library-ops/styles/library-ops.css) | @codem/ui-library-ops — 图书馆运营监控插件样式 | 文件头 |
| [`src/plugins/library-ops/types.ts`](../../src/plugins/library-ops/types.ts) | @codem/ui-library-ops — 图书馆运营监控（Library Ops） | 文件头 · MONITOR_TABS |
| [`src/plugins/monopoly-game/assets/sprites/audio/card_slide.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/card_slide.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/chips_collide.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/chips_collide.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/click.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/click.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/confirm.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/confirm.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/dice_throw.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/dice_throw.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/error.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/error.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/jingle_fail.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/jingle_fail.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/jingle_success.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/jingle_success.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/audio/switch.ogg`](../../src/plugins/monopoly-game/assets/sprites/audio/switch.ogg) | 音频素材（ogg） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_0.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_0.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_1.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_10.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_10.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_11.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_11.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_12.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_12.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_2.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_3.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_4.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_5.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_6.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_6.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_7.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_7.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_8.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_8.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/buildings/building_9.png`](../../src/plugins/monopoly-game/assets/sprites/buildings/building_9.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/card_ace_hearts.png`](../../src/plugins/monopoly-game/assets/sprites/cards/card_ace_hearts.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/card_joker.png`](../../src/plugins/monopoly-game/assets/sprites/cards/card_joker.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/cardback_blue_1.png`](../../src/plugins/monopoly-game/assets/sprites/cards/cardback_blue_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/cardback_green_1.png`](../../src/plugins/monopoly-game/assets/sprites/cards/cardback_green_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/cardback_red_1.png`](../../src/plugins/monopoly-game/assets/sprites/cards/cardback_red_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/cards/cardback_red_2.png`](../../src/plugins/monopoly-game/assets/sprites/cards/cardback_red_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_0.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_0.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_1.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_2.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_3.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_4.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/characters/char_5.png`](../../src/plugins/monopoly-game/assets/sprites/characters/char_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/chips/coin_black.png`](../../src/plugins/monopoly-game/assets/sprites/chips/coin_black.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/chips/coin_blue.png`](../../src/plugins/monopoly-game/assets/sprites/chips/coin_blue.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/chips/coin_green.png`](../../src/plugins/monopoly-game/assets/sprites/chips/coin_green.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/chips/coin_red.png`](../../src/plugins/monopoly-game/assets/sprites/chips/coin_red.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/chips/coin_white.png`](../../src/plugins/monopoly-game/assets/sprites/chips/coin_white.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_1.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_2.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_3.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_4.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_5.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/dice/dice_6.png`](../../src/plugins/monopoly-game/assets/sprites/dice/dice_6.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/basket.png`](../../src/plugins/monopoly-game/assets/sprites/icons/basket.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_0.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_0.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_1.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_10.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_10.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_11.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_11.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_12.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_12.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_13.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_13.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_14.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_14.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_15.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_15.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_16.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_16.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_17.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_17.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_18.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_18.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_19.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_19.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_2.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_20.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_20.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_21.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_21.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_22.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_22.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_23.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_23.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_24.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_24.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_25.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_25.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_26.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_26.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_27.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_27.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_28.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_28.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_29.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_29.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_3.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_4.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_5.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_6.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_6.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_7.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_7.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_8.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_8.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cards/card_9.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cards/card_9.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/cross.png`](../../src/plugins/monopoly-game/assets/sprites/icons/cross.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/door.png`](../../src/plugins/monopoly-game/assets/sprites/icons/door.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/auction_house.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/auction_house.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/bank.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/bank.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/fortune.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/fortune.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/gas_station.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/gas_station.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/hospital.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/hospital.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/hotel.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/hotel.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/landmark.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/landmark.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/magic_house.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/magic_house.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/news.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/news.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/park.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/park.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/prison.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/prison.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/facilities/shop.png`](../../src/plugins/monopoly-game/assets/sprites/icons/facilities/shop.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/gear.png`](../../src/plugins/monopoly-game/assets/sprites/icons/gear.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/home.png`](../../src/plugins/monopoly-game/assets/sprites/icons/home.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/locked.png`](../../src/plugins/monopoly-game/assets/sprites/icons/locked.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/power.png`](../../src/plugins/monopoly-game/assets/sprites/icons/power.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/question.png`](../../src/plugins/monopoly-game/assets/sprites/icons/question.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/star.png`](../../src/plugins/monopoly-game/assets/sprites/icons/star.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_0.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_0.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_1.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_10.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_10.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_11.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_11.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_12.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_12.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_13.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_13.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_14.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_14.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_15.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_15.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_16.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_16.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_17.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_17.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_18.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_18.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_19.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_19.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_2.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_20.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_20.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_21.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_21.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_22.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_22.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_3.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_4.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_5.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_6.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_6.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_7.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_7.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_8.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_8.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/tools/tool_9.png`](../../src/plugins/monopoly-game/assets/sprites/icons/tools/tool_9.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/trophy.png`](../../src/plugins/monopoly-game/assets/sprites/icons/trophy.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/alliance.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/alliance.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/auction.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/auction.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/bank.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/bank.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/cards.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/cards.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/cash.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/cash.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/shop.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/shop.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/stock.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/stock.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/ui/tools.png`](../../src/plugins/monopoly-game/assets/sprites/icons/ui/tools.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/warning.png`](../../src/plugins/monopoly-game/assets/sprites/icons/warning.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/icons/wrench.png`](../../src/plugins/monopoly-game/assets/sprites/icons/wrench.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_0.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_0.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_1.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_1.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_2.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_2.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_3.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_3.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_4.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_4.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/pawns/pawn_5.png`](../../src/plugins/monopoly-game/assets/sprites/pawns/pawn_5.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_blue.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_blue.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_blue_hover.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_blue_hover.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_green.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_green.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_green_hover.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_green_hover.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_grey.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_grey.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_grey_hover.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_grey_hover.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_red.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_red.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/btn_red_hover.png`](../../src/plugins/monopoly-game/assets/sprites/ui/btn_red_hover.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/panel_blue.png`](../../src/plugins/monopoly-game/assets/sprites/ui/panel_blue.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/panel_green.png`](../../src/plugins/monopoly-game/assets/sprites/ui/panel_green.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/panel_grey.png`](../../src/plugins/monopoly-game/assets/sprites/ui/panel_grey.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/assets/sprites/ui/panel_red.png`](../../src/plugins/monopoly-game/assets/sprites/ui/panel_red.png) | 图像素材（png） | 资源归类 |
| [`src/plugins/monopoly-game/components/ActionBar.tsx`](../../src/plugins/monopoly-game/components/ActionBar.tsx) | ActionBar — 操作栏 | 文件头 · ActionBar |
| [`src/plugins/monopoly-game/components/AssetsPanel.tsx`](../../src/plugins/monopoly-game/components/AssetsPanel.tsx) | AssetsPanel — 资产面板 (G31) | 文件头 · AssetsPanel |
| [`src/plugins/monopoly-game/components/AuctionPanel.tsx`](../../src/plugins/monopoly-game/components/AuctionPanel.tsx) | AuctionPanel — 拍卖竞价面板 | 文件头 · AuctionPanel |
| [`src/plugins/monopoly-game/components/BankPanel.tsx`](../../src/plugins/monopoly-game/components/BankPanel.tsx) | BankPanel — 银行操作面板 | 文件头 · BankPanel |
| [`src/plugins/monopoly-game/components/CardPanel.tsx`](../../src/plugins/monopoly-game/components/CardPanel.tsx) | CardPanel — 卡牌使用面板 | 文件头 · CardPanel |
| [`src/plugins/monopoly-game/components/CharacterAvatar.tsx`](../../src/plugins/monopoly-game/components/CharacterAvatar.tsx) | CharacterAvatar — 角色立绘 SVG 组件 (G14) | 文件头 · CharacterAvatar |
| [`src/plugins/monopoly-game/components/CharacterSelect.tsx`](../../src/plugins/monopoly-game/components/CharacterSelect.tsx) | CharacterSelect — 角色选择组件 (G3/G14) | 文件头 · CharacterSelect |
| [`src/plugins/monopoly-game/components/GameLog.tsx`](../../src/plugins/monopoly-game/components/GameLog.tsx) | GameLog — 游戏日志 | 文件头 · GameLog |
| [`src/plugins/monopoly-game/components/GameView.tsx`](../../src/plugins/monopoly-game/components/GameView.tsx) | GameView — 大富翁游戏主视图组件 | 文件头 · GameView |
| [`src/plugins/monopoly-game/components/HelpPanel.tsx`](../../src/plugins/monopoly-game/components/HelpPanel.tsx) | HelpPanel — 帮助/规则面板 (G30) | 文件头 · HelpPanel |
| [`src/plugins/monopoly-game/components/PlayerCards.tsx`](../../src/plugins/monopoly-game/components/PlayerCards.tsx) | PlayerCards — 玩家信息卡片 | 文件头 · PlayerCards |
| [`src/plugins/monopoly-game/components/SaveLoadPanel.tsx`](../../src/plugins/monopoly-game/components/SaveLoadPanel.tsx) | SaveLoadPanel — 存档/读档面板 | 文件头 · SaveLoadPanel |
| [`src/plugins/monopoly-game/components/ShopPanel.tsx`](../../src/plugins/monopoly-game/components/ShopPanel.tsx) | ShopPanel — 商店买卖面板 | 文件头 · ShopPanel |
| [`src/plugins/monopoly-game/components/ToolPanel.tsx`](../../src/plugins/monopoly-game/components/ToolPanel.tsx) | ToolPanel — 道具使用面板 | 文件头 · ToolPanel |
| [`src/plugins/monopoly-game/data/cards.json`](../../src/plugins/monopoly-game/data/cards.json) | 配置或数据字段：id、name、description | 字段名 |
| [`src/plugins/monopoly-game/data/characters.json`](../../src/plugins/monopoly-game/data/characters.json) | 配置或数据字段：id、name、color | 字段名 |
| [`src/plugins/monopoly-game/data/fortunes.json`](../../src/plugins/monopoly-game/data/fortunes.json) | 配置或数据字段：id、type、title | 字段名 |
| [`src/plugins/monopoly-game/data/game-config.json`](../../src/plugins/monopoly-game/data/game-config.json) | 配置或数据字段：initialFunds、gameDays、winningConditions | 字段名 |
| [`src/plugins/monopoly-game/data/stocks.json`](../../src/plugins/monopoly-game/data/stocks.json) | 配置或数据字段：id、name、code | 字段名 |
| [`src/plugins/monopoly-game/data/tools.json`](../../src/plugins/monopoly-game/data/tools.json) | 配置或数据字段：id、name、description | 字段名 |
| [`src/plugins/monopoly-game/engine/AIPlayer.ts`](../../src/plugins/monopoly-game/engine/AIPlayer.ts) | AIPlayer — AI 对手策略 | 文件头 · AIPlayer |
| [`src/plugins/monopoly-game/engine/AuctionSystem.ts`](../../src/plugins/monopoly-game/engine/AuctionSystem.ts) | AuctionSystem — 拍卖系统 | 文件头 · AuctionSystem |
| [`src/plugins/monopoly-game/engine/BankruptcySystem.ts`](../../src/plugins/monopoly-game/engine/BankruptcySystem.ts) | BankruptcySystem — 破产清算系统 | 文件头 · BankruptcySystem |
| [`src/plugins/monopoly-game/engine/CardSystem.ts`](../../src/plugins/monopoly-game/engine/CardSystem.ts) | CardSystem — 卡牌效果系统 | 文件头 · CardSystem |
| [`src/plugins/monopoly-game/engine/Dice.ts`](../../src/plugins/monopoly-game/engine/Dice.ts) | Dice — 骰子系统 | 文件头 · Dice |
| [`src/plugins/monopoly-game/engine/FacilitySystem.ts`](../../src/plugins/monopoly-game/engine/FacilitySystem.ts) | FacilitySystem — 设施逻辑系统 | 文件头 · FacilitySystem |
| [`src/plugins/monopoly-game/engine/FortuneSystem.ts`](../../src/plugins/monopoly-game/engine/FortuneSystem.ts) | FortuneSystem — 命运/新闻事件系统 | 文件头 · FORTUNE_DEFS |
| [`src/plugins/monopoly-game/engine/GameEngine.ts`](../../src/plugins/monopoly-game/engine/GameEngine.ts) | GameEngine — 大富翁游戏核心引擎 | 文件头 · GameEngine |
| [`src/plugins/monopoly-game/engine/Player.ts`](../../src/plugins/monopoly-game/engine/Player.ts) | Player — 玩家实体 | 文件头 · Player |
| [`src/plugins/monopoly-game/engine/Property.ts`](../../src/plugins/monopoly-game/engine/Property.ts) | Property — 地产/地块管理 | 文件头 · Property |
| [`src/plugins/monopoly-game/engine/SaveLoadSystem.ts`](../../src/plugins/monopoly-game/engine/SaveLoadSystem.ts) | SaveLoadSystem — 存档读档系统 | 文件头 · SaveLoadSystem |
| [`src/plugins/monopoly-game/engine/ShopSystem.ts`](../../src/plugins/monopoly-game/engine/ShopSystem.ts) | ShopSystem — 商店系统 | 文件头 · ShopSystem |
| [`src/plugins/monopoly-game/engine/StockSystem.ts`](../../src/plugins/monopoly-game/engine/StockSystem.ts) | StockSystem — 股票系统 | 文件头 · StockSystem |
| [`src/plugins/monopoly-game/engine/ToolSystem.ts`](../../src/plugins/monopoly-game/engine/ToolSystem.ts) | ToolSystem — 道具效果系统 | 文件头 · ToolSystem |
| [`src/plugins/monopoly-game/index.ts`](../../src/plugins/monopoly-game/index.ts) | Monopoly Game Plugin — 插件入口 | 文件头 · GameView |
| [`src/plugins/monopoly-game/maps/ancient.json`](../../src/plugins/monopoly-game/maps/ancient.json) | 配置或数据字段：meta、id、name | 字段名 |
| [`src/plugins/monopoly-game/maps/city.json`](../../src/plugins/monopoly-game/maps/city.json) | 配置或数据字段：meta、id、name | 字段名 |
| [`src/plugins/monopoly-game/maps/island.json`](../../src/plugins/monopoly-game/maps/island.json) | 配置或数据字段：meta、id、name | 字段名 |
| [`src/plugins/monopoly-game/maps/space.json`](../../src/plugins/monopoly-game/maps/space.json) | 配置或数据字段：meta、id、name | 字段名 |
| [`src/plugins/monopoly-game/maps/taiwan.json`](../../src/plugins/monopoly-game/maps/taiwan.json) | 配置或数据字段：meta、id、name | 字段名 |
| [`src/plugins/monopoly-game/scenes/BoardScene.ts`](../../src/plugins/monopoly-game/scenes/BoardScene.ts) | BoardScene — 棋盘场景 v3.0 | 文件头 · BoardScene |
| [`src/plugins/monopoly-game/scenes/BootScene.ts`](../../src/plugins/monopoly-game/scenes/BootScene.ts) | BootScene — 启动场景 | 文件头 · BootScene |
| [`src/plugins/monopoly-game/scenes/UIScene.ts`](../../src/plugins/monopoly-game/scenes/UIScene.ts) | UIScene — UI 覆盖层场景 | 文件头 · UIScene |
| [`src/plugins/monopoly-game/styles/game.css`](../../src/plugins/monopoly-game/styles/game.css) | Monopoly Game — 游戏样式（Kenney UI 风格整合） | 文件头 |
| [`src/plugins/monopoly-game/types.ts`](../../src/plugins/monopoly-game/types.ts) | Monopoly Game — Type Definitions | 文件头 · TrafficMethod |
| [`src/plugins/monopoly-game/utils/asset-maps.ts`](../../src/plugins/monopoly-game/utils/asset-maps.ts) | 卡牌和道具的图标映射 | 文件头 · CARD_ICONS |
| [`src/plugins/shell-ops/index.ts`](../../src/plugins/shell-ops/index.ts) | @codem/shell-ops —— 用 Codem 插件机制实现的 shell 路由插件（入口/元数据）。 | 文件头 · shellOpsProvider |
| [`src/plugins/shell-ops/policy.ts`](../../src/plugins/shell-ops/policy.ts) | @codem/shell-ops —— shell 路由策略（插件的 唯一判定源 ）。 | 文件头 · SHELL_OPS_ENABLED_KEY |
| [`src/plugins/shell-ops/provider.ts`](../../src/plugins/shell-ops/provider.ts) | @codem/shell-ops 的 Cordis 服务提供者（ 用 Codem 自己的插件机制 ）。 | 文件头 · shellOpsProvider |

<a id="files-20"></a>

## src/test/ · 测试判据与夹具

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`src/test/aa-dsh-selection-id.test.ts`](../../src/test/aa-dsh-selection-id.test.ts) | 验证：阶段 R3 · DSH 选择标识 | 测试组 |
| [`src/test/aa-login-wiring.test.ts`](../../src/test/aa-login-wiring.test.ts) | 验证：阶段 N1–N3 · 登录 → 注册本机 → 连上 | 测试组 |
| [`src/test/aa-notice.test.ts`](../../src/test/aa-notice.test.ts) | 验证：阶段 R4 · 通知/交互模型 | 测试组 |
| [`src/test/agent-message-queue-bounds.test.ts`](../../src/test/agent-message-queue-bounds.test.ts) | 验证：AMQ：agent 消息队列的内存上界 | 测试组 |
| [`src/test/agent-skills-compat.test.ts`](../../src/test/agent-skills-compat.test.ts) | 验证：Agent Skills frontmatter 兼容性 | 测试组 |
| [`src/test/agent-teams-c10.test.ts`](../../src/test/agent-teams-c10.test.ts) | 验证：C10-1 claim / attempt / rollback 状态机 | 测试组 |
| [`src/test/agent-teams-engine.test.ts`](../../src/test/agent-teams-engine.test.ts) | 验证：agent-teams 引擎 — 基础 | 测试组 |
| [`src/test/agent-teams-restart.test.ts`](../../src/test/agent-teams-restart.test.ts) | 验证：重启对账（localStorage 恢复） | 测试组 |
| [`src/test/agent-teams-service.test.ts`](../../src/test/agent-teams-service.test.ts) | 验证：agent-teams 服务层 | 测试组 |
| [`src/test/agent-teams-tools.test.ts`](../../src/test/agent-teams-tools.test.ts) | 验证：agent-teams 工具面（确定性覆盖） | 测试组 |
| [`src/test/agent-tool-name-integrity.test.ts`](../../src/test/agent-tool-name-integrity.test.ts) | 验证：agent 工具名必须是真实 id | 测试组 |
| [`src/test/agent-turn-writer.test.ts`](../../src/test/agent-turn-writer.test.ts) | 验证：TW-1 begin | 测试组 |
| [`src/test/agentic-loop-exit-reason.test.ts`](../../src/test/agentic-loop-exit-reason.test.ts) | 验证：EXIT：run() 的每个出口都必须留下结束原因 | 测试组 |
| [`src/test/agentic-loop-turn-cache-release.test.ts`](../../src/test/agentic-loop-turn-cache-release.test.ts) | 验证：回合结束释放整会话缓存（2026-12 剩余 P0） | 测试组 |
| [`src/test/agents-md-generation.test.ts`](../../src/test/agents-md-generation.test.ts) | 验证：F3.3 AGENTS.md 自动生成 | 测试组 |
| [`src/test/aicodewith-protocols.test.ts`](../../src/test/aicodewith-protocols.test.ts) | 验证：AICODEWITH-3 家族分类 | 测试组 |
| [`src/test/aicodewith-provider.test.ts`](../../src/test/aicodewith-provider.test.ts) | 验证：AICODEWITH-1 模型目录过滤 | 测试组 |
| [`src/test/android-llm-settings.test.ts`](../../src/test/android-llm-settings.test.ts) | 验证：ANDROID-LLM-1 Key 不许明文落盘 | 测试组 |
| [`src/test/android-local-auth.test.ts`](../../src/test/android-local-auth.test.ts) | 验证：ALA-1 随机端口 + 随机凭据（不再有固定 8787） | 测试组 |
| [`src/test/android-pairing-screen.test.ts`](../../src/test/android-pairing-screen.test.ts) | 验证：DPAIR-AND-1 连接页不再拼 token | 测试组 |
| [`src/test/android-spike-endpoint.test.ts`](../../src/test/android-spike-endpoint.test.ts) | 验证：SPIKE-EP-1 不再写死 8787 | 测试组 |
| [`src/test/app-error-boundary.test.tsx`](../../src/test/app-error-boundary.test.tsx) | 验证：AppErrorBoundary — 渲染崩溃恢复边界 | 测试组 |
| [`src/test/app-menu-bar.test.tsx`](../../src/test/app-menu-bar.test.tsx) | 验证：应用菜单栏 — AppMenuBar | 测试组 |
| [`src/test/app-turn-outcome-rendering.test.ts`](../../src/test/app-turn-outcome-rendering.test.ts) | 验证：TURN：end 事件的呈现决策（渲染层与后台路径共用的判据） | 测试组 |
| [`src/test/appearance-modes.test.ts`](../../src/test/appearance-modes.test.ts) | 验证：APPEARANCE 外观档位（第 159 轮 P2-1） | 测试组 |
| [`src/test/approval-broker.test.ts`](../../src/test/approval-broker.test.ts) | 验证：第 122 轮阶段 0.1 · 审批代理 | 测试组 |
| [`src/test/approval-unify.test.tsx`](../../src/test/approval-unify.test.tsx) | 验证：AU：审批只有一份实现 | 测试组 |
| [`src/test/architecture-changes.test.tsx`](../../src/test/architecture-changes.test.tsx) | 验证：架构变更: safeJsonParse | 测试组 |
| [`src/test/aria-label-form.test.ts`](../../src/test/aria-label-form.test.ts) | 验证：A11Y-1：表单控件的可访问名 | 测试组 |
| [`src/test/async-handler-failures.test.tsx`](../../src/test/async-handler-failures.test.tsx) | 验证：宠物市场对话框：异步失败必须复位 + 可见 | 测试组 |
| [`src/test/attachment-bulk-read.test.ts`](../../src/test/attachment-bulk-read.test.ts) | 验证：ATT-BULK：附件批量读 | 测试组 |
| [`src/test/attachment-cache-budget.test.ts`](../../src/test/attachment-cache-budget.test.ts) | 验证：外置附件缓存 —— 必须有界 | 测试组 |
| [`src/test/attachment-content-keep.test.ts`](../../src/test/attachment-content-keep.test.ts) | 验证：附件写入不许抹掉正文（第 92 轮） | 测试组 |
| [`src/test/attachment-content-read.test.ts`](../../src/test/attachment-content-read.test.ts) | 验证：附件正文的读取路径（第 92 轮） | 测试组 |
| [`src/test/attachment-externalization.test.ts`](../../src/test/attachment-externalization.test.ts) | 验证：附件外置 | 测试组 |
| [`src/test/attachment-log-recovery.test.ts`](../../src/test/attachment-log-recovery.test.ts) | 验证：附件正文：索引重建后仍可取回 | 测试组 |
| [`src/test/attachment-prune-safety.test.ts`](../../src/test/attachment-prune-safety.test.ts) | 验证：孤儿附件清理的安全闸门 | 测试组 |
| [`src/test/attachment-system.test.ts`](../../src/test/attachment-system.test.ts) | 验证：附件系统增强 | 测试组 |
| [`src/test/audit-228d.test.ts`](../../src/test/audit-228d.test.ts) | 验证：CA（第三批）：压缩侧 | 测试组 |
| [`src/test/audit-followups-todo-and-list.test.ts`](../../src/test/audit-followups-todo-and-list.test.ts) | 验证：聊天里的待办面板（真实数据源） | 测试组 |
| [`src/test/audit-gates.test.ts`](../../src/test/audit-gates.test.ts) | 验证：审计门禁 —— 仓库当前必须零未豁免命中 | 测试组 |
| [`src/test/audit184-render-layer-fixes.test.tsx`](../../src/test/audit184-render-layer-fixes.test.tsx) | 验证：F1：笔记本回合的流式正文 | 测试组 |
| [`src/test/audit47-regressions.test.ts`](../../src/test/audit47-regressions.test.ts) | 验证：AUD47-1：压缩的保留数下限（slice(-0) 陷阱） | 测试组 |
| [`src/test/authority-first-storage.test.ts`](../../src/test/authority-first-storage.test.ts) | 验证：权威日志优先（第 19 轮用新注入点补齐 AR-1/AR-2/AR-3） | 测试组 |
| [`src/test/auto-compaction-trigger.test.ts`](../../src/test/auto-compaction-trigger.test.ts) | 验证：AUTOCOMPACT：自动压缩的触发路径 | 测试组 |
| [`src/test/auto-consolidation.test.ts`](../../src/test/auto-consolidation.test.ts) | 验证：AC-1：默认关 ⇒ 不排期、不动条目 | 测试组 |
| [`src/test/auto-lint-fast-path.test.ts`](../../src/test/auto-lint-fast-path.test.ts) | 验证：第 42 波：autoLint 的快路径（目标② 的实测着力点） | 测试组 |
| [`src/test/backfill-paged-streaming.test.ts`](../../src/test/backfill-paged-streaming.test.ts) | 验证：PAGE：回填必须分页流式（20k 条也一样） | 测试组 |
| [`src/test/backfill-sweep-bounded.test.ts`](../../src/test/backfill-sweep-bounded.test.ts) | 验证：SWEEP：会话日志回填必须是有界的（不再是全量清扫） | 测试组 |
| [`src/test/background-compaction.test.ts`](../../src/test/background-compaction.test.ts) | 验证：后台软压缩水位门控 | 测试组 |
| [`src/test/background-job-notices.test.ts`](../../src/test/background-job-notices.test.ts) | 验证：P1-3 后台任务完成通知 | 测试组 |
| [`src/test/bash-analyzer.test.ts`](../../src/test/bash-analyzer.test.ts) | 验证：P1-7: Bash Command Deep Security Analyzer | 测试组 |
| [`src/test/boot-derived-writes-no-writelost.test.ts`](../../src/test/boot-derived-writes-no-writelost.test.ts) | 验证：启动期派生写入（端口未注册窗口） | 测试组 |
| [`src/test/boot-message-state.test.ts`](../../src/test/boot-message-state.test.ts) | 验证：BOOT：启动那一瞬间的三态（加载中 / 读不到 / 读到了） | 测试组 |
| [`src/test/boot-migrate-progress.test.tsx`](../../src/test/boot-migrate-progress.test.tsx) | 验证：BMP：一次性迁移的进度可见 | 测试组 |
| [`src/test/boot-splash-click-through.test.tsx`](../../src/test/boot-splash-click-through.test.tsx) | 验证：启动屏：就绪之后必须放行点击 | 测试组 |
| [`src/test/boot-storage-writes.test.ts`](../../src/test/boot-storage-writes.test.ts) | 验证：启动期不许写存储（加载窗口） | 测试组 |
| [`src/test/boot-timings.test.ts`](../../src/test/boot-timings.test.ts) | 验证：启动打点：可被真机读出 | 测试组 |
| [`src/test/bottom-tab-entry-ratchet.test.tsx`](../../src/test/bottom-tab-entry-ratchet.test.tsx) | 验证：底部面板成员入口棘轮（页签栏已隐藏） | 测试组 |
| [`src/test/bytes-single-source.test.ts`](../../src/test/bytes-single-source.test.ts) | 验证：BYTES-SINGLE-SOURCE：字节数的人读形态只许有一份实现 | 测试组 |
| [`src/test/cache-hit-observability.test.ts`](../../src/test/cache-hit-observability.test.ts) | 验证：CACHE-OBS：provider 缓存字段解析与累计 | 测试组 |
| [`src/test/cache-loop-accumulation.test.ts`](../../src/test/cache-loop-accumulation.test.ts) | 验证：AgenticLoop cache 累计（端到端） | 测试组 |
| [`src/test/cache-percent.test.ts`](../../src/test/cache-percent.test.ts) | 验证：formatCacheHitPercent（dsh 移植） | 测试组 |
| [`src/test/cache-prefix-stability.test.ts`](../../src/test/cache-prefix-stability.test.ts) | 验证：系统提示前缀稳定性 | 测试组 |
| [`src/test/cancel-resend-race.test.ts`](../../src/test/cancel-resend-race.test.ts) | 验证：CANCEL-15：取消后立刻重发不许被 guidance 吞掉 | 测试组 |
| [`src/test/catalog-health-wiring.test.ts`](../../src/test/catalog-health-wiring.test.ts) | 验证：provider ↔ 目录健康状态的接线 | 测试组 |
| [`src/test/catalog-health.test.ts`](../../src/test/catalog-health.test.ts) | 验证：未知模型名错误识别（不能冤枉能用的模型） | 测试组 |
| [`src/test/change-scope.test.ts`](../../src/test/change-scope.test.ts) | 验证：CHANGE-SCOPE：按改动对象决定是否要求代码验证 | 测试组 |
| [`src/test/chat-header-actions.test.tsx`](../../src/test/chat-header-actions.test.tsx) | 验证：HeaderViewActions（第 18 轮：视图开关常显） | 测试组 |
| [`src/test/chat-merge-cache.test.ts`](../../src/test/chat-merge-cache.test.ts) | 验证：CHAT-MERGE：合并气泡引用稳定 | 测试组 |
| [`src/test/chat-panel-bounded-window.test.tsx`](../../src/test/chat-panel-bounded-window.test.tsx) | 验证：CPW：ChatPanel 回合完成状态 | 测试组 |
| [`src/test/chat-streaming-suffix.test.tsx`](../../src/test/chat-streaming-suffix.test.tsx) | 验证：流式：后缀扫描 | 测试组 |
| [`src/test/chatpanel-overlay-close.test.ts`](../../src/test/chatpanel-overlay-close.test.ts) | 验证：CHAT-OVERLAY：切换会话要收起浮层（第 213 波） | 测试组 |
| [`src/test/check-update.test.ts`](../../src/test/check-update.test.ts) | 验证：UPD：检查更新的判定与措辞 | 测试组 |
| [`src/test/chunk-delete-vs-inflight-warm.test.ts`](../../src/test/chunk-delete-vs-inflight-warm.test.ts) | 验证：第 253 波：删除与在飞预热的次序（陈旧数据不许复活 ✗） | 测试组 |
| [`src/test/chunk-write-direct-to-engine.test.ts`](../../src/test/chunk-write-direct-to-engine.test.ts) | 验证：第 262 波：不镜像的表，写必须直达引擎（不能只排队等一个永远不会就绪的镜像 ✗） | 测试组 |
| [`src/test/cli-session.test.ts`](../../src/test/cli-session.test.ts) | 验证：CLI Session 映射 — codem-cli-session- | 测试组 |
| [`src/test/clipboard-copy.test.ts`](../../src/test/clipboard-copy.test.ts) | 验证：CLIP-1：复制不抛、失败可见 | 测试组 |
| [`src/test/code-block-bundle.test.tsx`](../../src/test/code-block-bundle.test.tsx) | 验证：冷启动：代码高亮不许带全语言包 | 测试组 |
| [`src/test/code-runtime-provider.test.ts`](../../src/test/code-runtime-provider.test.ts) | 验证：受限代码运行时（Rust 沙箱路径）的行为判据 | 测试组 |
| [`src/test/codegraph-integration.test.ts`](../../src/test/codegraph-integration.test.ts) | 验证：CodeGraph 集成 — MCP 层 | 测试组 |
| [`src/test/codem-naming.test.ts`](../../src/test/codem-naming.test.ts) | 验证：codem 命名清理 — 行为测试 | 测试组 |
| [`src/test/collaboration-routing.test.ts`](../../src/test/collaboration-routing.test.ts) | 验证：协作路由：意图识别 | 测试组 |
| [`src/test/color-roles.test.ts`](../../src/test/color-roles.test.ts) | 验证：COLOR-ROLES 颜色用量注册表（第 161 轮 P2-4） | 测试组 |
| [`src/test/compaction-audit-228.test.ts`](../../src/test/compaction-audit-228.test.ts) | 验证：CA：压缩审计修复（第 228 波） | 测试组 |
| [`src/test/compaction-breaker.test.ts`](../../src/test/compaction-breaker.test.ts) | 验证：BRK-1 有效压缩不熔断 | 测试组 |
| [`src/test/compaction-budget.test.ts`](../../src/test/compaction-budget.test.ts) | 验证：压缩保留集预算规划 | 测试组 |
| [`src/test/compaction-gradient.test.ts`](../../src/test/compaction-gradient.test.ts) | 验证：CG：按距离分档的压缩（第 228 波） | 测试组 |
| [`src/test/compaction-headroom.test.ts`](../../src/test/compaction-headroom.test.ts) | 验证：HEADROOM 压缩余量 | 测试组 |
| [`src/test/compaction-summary-contract.test.ts`](../../src/test/compaction-summary-contract.test.ts) | 验证：COMPACT-2：压缩 marker 不许宣称「已移除」旧消息 | 测试组 |
| [`src/test/compaction-summary-input.test.ts`](../../src/test/compaction-summary-input.test.ts) | 验证：压缩摘要输入必须忠实 | 测试组 |
| [`src/test/completion-gate-wiring.test.ts`](../../src/test/completion-gate-wiring.test.ts) | 验证：完成门链路完整性（逐出口核 ✓，与 tool-pipeline 七出口同一套路 ✓） | 测试组 |
| [`src/test/completion-guards-revert.test.ts`](../../src/test/completion-guards-revert.test.ts) | 验证：第 169 波：改完又还原守卫 | 测试组 |
| [`src/test/completion-guards-wiring.test.ts`](../../src/test/completion-guards-wiring.test.ts) | 验证：第 163 波：零产出收工守卫的 接线 （回路级 ✓） | 测试组 |
| [`src/test/completion-guards-zero-output.test.ts`](../../src/test/completion-guards-zero-output.test.ts) | 验证：第 162 波：零产出收工守卫 | 测试组 |
| [`src/test/completion-nudge-detail.test.ts`](../../src/test/completion-nudge-detail.test.ts) | 验证：nudge-1/2 收尾提醒的有与没有 | 测试组 |
| [`src/test/completion-nudge-roundtrip-budget.test.ts`](../../src/test/completion-nudge-roundtrip-budget.test.ts) | 验证：第 175 波：收尾提醒的往返预算（判据先行 ✓） | 测试组 |
| [`src/test/component-input-area.test.tsx`](../../src/test/component-input-area.test.tsx) | 验证：InputArea — 渲染测试 | 测试组 |
| [`src/test/component-message-bubble.test.tsx`](../../src/test/component-message-bubble.test.tsx) | 验证：MessageBubble — 渲染测试 | 测试组 |
| [`src/test/component-secret-storage.test.tsx`](../../src/test/component-secret-storage.test.tsx) | 验证：SecretStorageSetting — 明文回退开关（真渲染） | 测试组 |
| [`src/test/component-store.test.ts`](../../src/test/component-store.test.ts) | 验证：useAppStore — 状态管理行为测试 | 测试组 |
| [`src/test/composer-attachment-layout.test.tsx`](../../src/test/composer-attachment-layout.test.tsx) | 验证：COMPOSER-1 视觉提示按当前模型判定 | 测试组 |
| [`src/test/composer-draft-session-switch.test.tsx`](../../src/test/composer-draft-session-switch.test.tsx) | 验证：DRAFT-SWITCH：切会话草稿不丢 | 测试组 |
| [`src/test/computer-use-contract.test.ts`](../../src/test/computer-use-contract.test.ts) | 验证：computer-use 运行时契约（审计修复防回归） | 测试组 |
| [`src/test/computer-use-core.test.ts`](../../src/test/computer-use-core.test.ts) | 验证：computer-use 核心 — 安全门禁 | 测试组 |
| [`src/test/concurrency-governor.test.ts`](../../src/test/concurrency-governor.test.ts) | 验证：机器感知的并发上限 | 测试组 |
| [`src/test/concurrency-lost-update.test.ts`](../../src/test/concurrency-lost-update.test.ts) | 验证：CONC：读→await→写的交错 | 测试组 |
| [`src/test/concurrency-three-sessions.test.ts`](../../src/test/concurrency-three-sessions.test.ts) | 验证：3 并发会话：隔离与稳定性 | 测试组 |
| [`src/test/config-domain-cutover.test.ts`](../../src/test/config-domain-cutover.test.ts) | 验证：配置面扩展域 —— quick_phrases | 测试组 |
| [`src/test/console-noise.test.ts`](../../src/test/console-noise.test.ts) | 验证：控制台噪声契约（第 58 波） | 测试组 |
| [`src/test/content-state-components.test.tsx`](../../src/test/content-state-components.test.tsx) | 验证：内容态共享组件 | 测试组 |
| [`src/test/context-compact-feedback.test.tsx`](../../src/test/context-compact-feedback.test.tsx) | 验证：CB：手动压缩的 可见反馈 与防重复点（第 227 波） | 测试组 |
| [`src/test/context-consistency.test.ts`](../../src/test/context-consistency.test.ts) | 验证：P0-1: MemoryService 接入系统提示词 — 真实 MemoryService 验证 | 测试组 |
| [`src/test/context-drop-visibility.test.ts`](../../src/test/context-drop-visibility.test.ts) | 验证：第 122 轮 · 上下文丢弃的可见通道 | 测试组 |
| [`src/test/context-epoch-contract.test.ts`](../../src/test/context-epoch-contract.test.ts) | 验证：epoch 契约 — kind / segmentSeq | 测试组 |
| [`src/test/context-epochs-handoff.test.ts`](../../src/test/context-epochs-handoff.test.ts) | 验证：switch → context_epochs.handoff_json | 测试组 |
| [`src/test/context-epochs.test.ts`](../../src/test/context-epochs.test.ts) | 验证：context_epochs 投影 | 测试组 |
| [`src/test/context-event-count-excludes-diagnostics.test.ts`](../../src/test/context-event-count-excludes-diagnostics.test.ts) | 验证：CTX：上下文里的事件计数不许被诊断事件污染 | 测试组 |
| [`src/test/context-fold.test.ts`](../../src/test/context-fold.test.ts) | 验证：上下文折叠（token 效率） | 测试组 |
| [`src/test/context-history-index-gap.test.ts`](../../src/test/context-history-index-gap.test.ts) | 验证：readContextHistoryPage —— 索引空 + 日志尾部 | 测试组 |
| [`src/test/context-manifest.test.ts`](../../src/test/context-manifest.test.ts) | 验证：context manifest（C03/C04） | 测试组 |
| [`src/test/context-migration.test.ts`](../../src/test/context-migration.test.ts) | 验证：migrateSessionLegacyHistory | 测试组 |
| [`src/test/context-monitor-balance-finally.test.tsx`](../../src/test/context-monitor-balance-finally.test.tsx) | 验证：R1-6：余额刷新的 loading 必须在 finally 里复位 | 测试组 |
| [`src/test/context-monitor-cache.test.tsx`](../../src/test/context-monitor-cache.test.tsx) | 验证：C03：ContextMonitor 缓存用量两态 | 测试组 |
| [`src/test/context-monitor-collapse.test.tsx`](../../src/test/context-monitor-collapse.test.tsx) | 验证：上下文面板顶部收起按钮 | 测试组 |
| [`src/test/context-monitor-manifest.test.tsx`](../../src/test/context-monitor-manifest.test.tsx) | 验证：C04：ContextMonitor 请求清单（可查看 / 可对比） | 测试组 |
| [`src/test/context-monitor-manual-entry.test.tsx`](../../src/test/context-monitor-manual-entry.test.tsx) | 验证：C13：默认没有手动压缩入口（显式关闭才恢复） | 测试组 |
| [`src/test/context-monitor-notes.test.tsx`](../../src/test/context-monitor-notes.test.tsx) | 验证：P1-1：ContextMonitor 会话笔记（可见 / 可编辑 / 可删除） | 测试组 |
| [`src/test/context-monitor-pressure.test.ts`](../../src/test/context-monitor-pressure.test.ts) | 验证：上下文面板：占用率与压力等级必须自洽（第 72 轮） | 测试组 |
| [`src/test/context-monitor-water-consistency.test.tsx`](../../src/test/context-monitor-water-consistency.test.tsx) | 验证：CMP-P-3：面板与水位提示条同源 | 测试组 |
| [`src/test/context-monitor.test.ts`](../../src/test/context-monitor.test.ts) | 验证：ContextMonitor — getConfiguredProviders 从 codem-settings 读取 | 测试组 |
| [`src/test/context-os-replay.test.ts`](../../src/test/context-os-replay.test.ts) | 验证：REPLAY-1/2：场景文件存在且覆盖要求的事实 | 测试组 |
| [`src/test/context-os-scale-acceptance.test.ts`](../../src/test/context-os-scale-acceptance.test.ts) | 验证：ICM-1：真实 200 回合 / 3 段（真实 loop + 真实 thread history） | 测试组 |
| [`src/test/context-overflow-handling.test.ts`](../../src/test/context-overflow-handling.test.ts) | 验证：上下文超限识别（第 69 波） | 测试组 |
| [`src/test/context-raw-metric.test.ts`](../../src/test/context-raw-metric.test.ts) | 验证：RAWCTX 原始 token 口径 | 测试组 |
| [`src/test/context-rollback.test.ts`](../../src/test/context-rollback.test.ts) | 验证：rollbackSessionToClassicHidden | 测试组 |
| [`src/test/context-tax-budget.test.ts`](../../src/test/context-tax-budget.test.ts) | 验证：P0-2 上下文税账本 | 测试组 |
| [`src/test/context-timeline-read.test.ts`](../../src/test/context-timeline-read.test.ts) | 验证：listTimelineMessages — 完整历史不被 cutoff/hidden 抹掉 | 测试组 |
| [`src/test/context-view-cutoff.test.ts`](../../src/test/context-view-cutoff.test.ts) | 验证：applyContextCutoff — 读侧检查点契约 | 测试组 |
| [`src/test/context-water-level-banner.test.tsx`](../../src/test/context-water-level-banner.test.tsx) | 验证：第 122 轮 · 水位计算层 | 测试组 |
| [`src/test/context-window-budget.test.ts`](../../src/test/context-window-budget.test.ts) | 验证：context-window：从最新往回分页、按预算停 | 测试组 |
| [`src/test/context-window-regression.test.ts`](../../src/test/context-window-regression.test.ts) | 验证：CW-01: TokenTracker 窗口感知 — contextWindow 影响压力估算 | 测试组 |
| [`src/test/contrast-alpha.test.ts`](../../src/test/contrast-alpha.test.ts) | 验证：ALPHA 颜色解析与合成（第 165 轮） | 测试组 |
| [`src/test/contrast-luminance-single-source.test.ts`](../../src/test/contrast-luminance-single-source.test.ts) | 验证：CR-CONTRAST-1 亮度阈值单一来源（GAP-LIST O-39，第 191 波） | 测试组 |
| [`src/test/coordinator-project-state.test.ts`](../../src/test/coordinator-project-state.test.ts) | 验证：协调者报告契约 v3.1 | 测试组 |
| [`src/test/cordis-activation-truth.test.ts`](../../src/test/cordis-activation-truth.test.ts) | 验证：Cordis 装配的激活口径（第 184 波 F6） | 测试组 |
| [`src/test/cordis-architecture-guard.test.ts`](../../src/test/cordis-architecture-guard.test.ts) | 验证：架构守卫: Provider 共享 LLMEngine 实例 | 测试组 |
| [`src/test/cordis-extended-methods.test.ts`](../../src/test/cordis-extended-methods.test.ts) | 验证：契约测试: Provider 接口一致性 | 测试组 |
| [`src/test/cordis-functional-loop.test.ts`](../../src/test/cordis-functional-loop.test.ts) | 验证：功能闭环 A: LLM 对话闭环 | 测试组 |
| [`src/test/core-chat-message-storage.test.ts`](../../src/test/core-chat-message-storage.test.ts) | 验证：对话核心链路 — 消息存储与加载 | 测试组 |
| [`src/test/core-context-memory.test.ts`](../../src/test/core-context-memory.test.ts) | 验证：上下文压缩 — ContextManager 预算计算 | 测试组 |
| [`src/test/core-delegation-orchestration.test.ts`](../../src/test/core-delegation-orchestration.test.ts) | 验证：跨会话委派 — SessionMessageBus | 测试组 |
| [`src/test/core-guidance-pause-resume.test.ts`](../../src/test/core-guidance-pause-resume.test.ts) | 验证：引导对话 — GuidanceQueue 基础操作 | 测试组 |
| [`src/test/core-message-chain-storage.test.ts`](../../src/test/core-message-chain-storage.test.ts) | 验证：消息链路 — 消息 CRUD 与 DB 持久化 | 测试组 |
| [`src/test/core-p1-integration.test.ts`](../../src/test/core-p1-integration.test.ts) | 验证：P1 集成 — ClarificationFormData 类型与事件 | 测试组 |
| [`src/test/core-reasoning-feedback.test.ts`](../../src/test/core-reasoning-feedback.test.ts) | 验证：思考过程 — reasoning 存储与加载 | 测试组 |
| [`src/test/core-security-permission.test.ts`](../../src/test/core-security-permission.test.ts) | 验证：权限 — 三级安全策略 | 测试组 |
| [`src/test/core-skill-loading.test.ts`](../../src/test/core-skill-loading.test.ts) | 验证：技能调用 — SkillRegistry | 测试组 |
| [`src/test/core-storage-persistence.test.ts`](../../src/test/core-storage-persistence.test.ts) | 验证：存储 — 数据库初始化与 Schema | 测试组 |
| [`src/test/core-subagent-lifecycle.test.ts`](../../src/test/core-subagent-lifecycle.test.ts) | 验证：子智能体 — SubagentRuntime 基础类型 | 测试组 |
| [`src/test/core-tool-execution.test.ts`](../../src/test/core-tool-execution.test.ts) | 验证：工具调用 — ToolRegistry 注册与获取 | 测试组 |
| [`src/test/core-worktree-environment.test.ts`](../../src/test/core-worktree-environment.test.ts) | 验证：Git Worktree — 路径处理工具 | 测试组 |
| [`src/test/core-worktree-notebook-impact.test.ts`](../../src/test/core-worktree-notebook-impact.test.ts) | 验证：Git Worktree 影响 — 环境模式与消息链路 | 测试组 |
| [`src/test/correction-model-config.test.ts`](../../src/test/correction-model-config.test.ts) | 验证：纠偏模型配置 — codem-correction-model 设置读写 | 测试组 |
| [`src/test/corrupt-marks-rebuild.test.ts`](../../src/test/corrupt-marks-rebuild.test.ts) | 验证：CORRUPT：库损坏必须当场留下「索引需要重建」标记 | 测试组 |
| [`src/test/cost-limit-null.test.ts`](../../src/test/cost-limit-null.test.ts) | 验证：成本上限的 null 哨兵（清空 = 不限，且活过重启） | 测试组 |
| [`src/test/cost-limit-session-scope.test.ts`](../../src/test/cost-limit-session-scope.test.ts) | 验证：cost limit scope | 测试组 |
| [`src/test/cost-tracker-aicodewith.test.ts`](../../src/test/cost-tracker-aicodewith.test.ts) | 验证：AI Code With 价格表与缓存写计价 | 测试组 |
| [`src/test/cost-tracker-cache.test.ts`](../../src/test/cost-tracker-cache.test.ts) | 验证：CostTracker 缓存计价 | 测试组 |
| [`src/test/cost-uncosted-single-source.test.ts`](../../src/test/cost-uncosted-single-source.test.ts) | 验证：I-7：uncostedCalls 只有一个来源（累加值，不裁剪） | 测试组 |
| [`src/test/coverage-per-file.test.ts`](../../src/test/coverage-per-file.test.ts) | 验证：按文件覆盖率地板（第 96 轮） | 测试组 |
| [`src/test/crash-repair-no-orphan.test.ts`](../../src/test/crash-repair-no-orphan.test.ts) | 验证：第 164 波：崩溃修复不许产出孤儿 tool_result | 测试组 |
| [`src/test/create-session-sheet.test.tsx`](../../src/test/create-session-sheet.test.tsx) | 验证：B1-UI-1 项目选择与创建会话 | 测试组 |
| [`src/test/credential-census.test.ts`](../../src/test/credential-census.test.ts) | 验证：CENSUS：设置里的凭据普查 | 测试组 |
| [`src/test/credential-seal.test.ts`](../../src/test/credential-seal.test.ts) | 验证：SEAL：凭据水合 | 测试组 |
| [`src/test/credential-shape-false-positive.test.ts`](../../src/test/credential-shape-false-positive.test.ts) | 验证：凭据形状误报（第 49 波 ✓） | 测试组 |
| [`src/test/credential-shape-single-source.test.ts`](../../src/test/credential-shape-single-source.test.ts) | 验证：凭据形状：唯一来源（CS- ） | 测试组 |
| [`src/test/credential-write-guard.test.ts`](../../src/test/credential-write-guard.test.ts) | 验证：WGUARD：写回闸门 | 测试组 |
| [`src/test/criteria-target-reachability.test.ts`](../../src/test/criteria-target-reachability.test.ts) | 验证：判据不许钉在死代码上（不可达文件） | 测试组 |
| [`src/test/css-checkup-classes.test.ts`](../../src/test/css-checkup-classes.test.ts) | 验证：CSS-CHECKUP-1：组件用到的每个类名都必须在 CSS 里有定义 | 测试组 |
| [`src/test/css-integrity.test.ts`](../../src/test/css-integrity.test.ts) | 验证：CSS 结构完整性（第 52 波） | 测试组 |
| [`src/test/custom-models.test.ts`](../../src/test/custom-models.test.ts) | 验证：custom-models 存储 | 测试组 |
| [`src/test/custom-provider-config.test.ts`](../../src/test/custom-provider-config.test.ts) | 验证：custom-provider (通用协议配置) | 测试组 |
| [`src/test/custom-provider-save-flow.test.ts`](../../src/test/custom-provider-save-flow.test.ts) | 验证：CUSTPROV 自定义 Provider 保存 | 测试组 |
| [`src/test/d3-switch-no-handoff-tool.test.ts`](../../src/test/d3-switch-no-handoff-tool.test.ts) | 验证：D3 不变量：自动 switch 不调用 handoff_to_new_session | 测试组 |
| [`src/test/dark-default-restraint.test.ts`](../../src/test/dark-default-restraint.test.ts) | 验证：DARK-RESTRAINT：默认暗色皮肤的克制配色 | 测试组 |
| [`src/test/data-home-isolation-switch.test.ts`](../../src/test/data-home-isolation-switch.test.ts) | 验证：ISO-STATIC：隔离数据根的结构性不变量 | 测试组 |
| [`src/test/data-home-ledger.test.ts`](../../src/test/data-home-ledger.test.ts) | 验证：DHOME：数据目录台账 | 测试组 |
| [`src/test/data-root-single-source.test.ts`](../../src/test/data-root-single-source.test.ts) | 验证：DR：根目录解析本身 | 测试组 |
| [`src/test/database-maintenance-bounds.test.ts`](../../src/test/database-maintenance-bounds.test.ts) | 验证：数据库维护的边界（端口口径） | 测试组 |
| [`src/test/db-contract.test.ts`](../../src/test/db-contract.test.ts) | 验证：存储契约 —— 命令面与自省 | 测试组 |
| [`src/test/db-coverage.test.ts`](../../src/test/db-coverage.test.ts) | 验证：存储迁移门禁 —— 盘点与 Rust 实现必须对得上 | 测试组 |
| [`src/test/db-fatal-cascade.test.ts`](../../src/test/db-fatal-cascade.test.ts) | 验证：致命状态下的调用点行为（不刷屏、不重试、可上报） | 测试组 |
| [`src/test/dead-controls-round47.test.ts`](../../src/test/dead-controls-round47.test.ts) | 验证：DEAD：印出来的控件必须真的能用 | 测试组 |
| [`src/test/declare-slots.test.ts`](../../src/test/declare-slots.test.ts) | 验证：declare-slots: 框架槽位声明 | 测试组 |
| [`src/test/deep-closed-loop-audit.test.tsx`](../../src/test/deep-closed-loop-audit.test.tsx) | 验证：功能闭环: SlotBridge Hooks 顺序安全 | 测试组 |
| [`src/test/deepseek-web-tools.test.ts`](../../src/test/deepseek-web-tools.test.ts) | 验证：DSWEB-1 请求构造 | 测试组 |
| [`src/test/delegated-turn-persistence.test.ts`](../../src/test/delegated-turn-persistence.test.ts) | 验证：后台会话每轮消息的持久化 | 测试组 |
| [`src/test/delegation-injection-legibility.test.ts`](../../src/test/delegation-injection-legibility.test.ts) | 验证：第 194 波 · 委派注入的可辨认性（O-56） | 测试组 |
| [`src/test/delegation-session-not-conversation.test.ts`](../../src/test/delegation-session-not-conversation.test.ts) | 验证：DELEGATED-193 纯委派任务会话的判定 | 测试组 |
| [`src/test/desktop-continue-bar.test.tsx`](../../src/test/desktop-continue-bar.test.tsx) | 验证：CONT-D1 组件 | 测试组 |
| [`src/test/desktop-remote-session.test.ts`](../../src/test/desktop-remote-session.test.ts) | 验证：B1-DESKTOP-1 项目列表投影 | 测试组 |
| [`src/test/device-sync-acl.test.ts`](../../src/test/device-sync-acl.test.ts) | 验证：任务 B：宿主按项目 allowlist 过滤 | 测试组 |
| [`src/test/device-sync-gateway.test.ts`](../../src/test/device-sync-gateway.test.ts) | 验证：多设备同步：Host 账本与协议 | 测试组 |
| [`src/test/device-sync-ledger.test.ts`](../../src/test/device-sync-ledger.test.ts) | 验证：任务 A：账本只修剪「所有设备都拉过」的前缀 | 测试组 |
| [`src/test/device-sync-memory.test.ts`](../../src/test/device-sync-memory.test.ts) | 验证：多设备同步：记忆合并 | 测试组 |
| [`src/test/device-sync-snapshot.test.ts`](../../src/test/device-sync-snapshot.test.ts) | 验证：任务 C：宿主快照（完整 / 分页 / 工具结果） | 测试组 |
| [`src/test/device-sync-ui.test.tsx`](../../src/test/device-sync-ui.test.tsx) | 验证：设置 → 设备同步 | 测试组 |
| [`src/test/dialog-layer-contract.test.ts`](../../src/test/dialog-layer-contract.test.ts) | 验证：对话框层叠契约 — 对话框必须高于模态 | 测试组 |
| [`src/test/diff-view.test.tsx`](../../src/test/diff-view.test.tsx) | 验证：DIFFVIEW 行模型 | 测试组 |
| [`src/test/diff-viewer-large.test.tsx`](../../src/test/diff-viewer-large.test.tsx) | 验证：DiffViewer：大文件 diff | 测试组 |
| [`src/test/dismissable-layer.test.tsx`](../../src/test/dismissable-layer.test.tsx) | 验证：useDismissableLayer | 测试组 |
| [`src/test/display-state-fact.test.ts`](../../src/test/display-state-fact.test.ts) | 验证：DisplayView 会话事实（三态 + verified token） | 测试组 |
| [`src/test/display-state-hardening.test.ts`](../../src/test/display-state-hardening.test.ts) | 验证：DisplayView 事实加固 | 测试组 |
| [`src/test/display-view-paged.test.ts`](../../src/test/display-view-paged.test.ts) | 验证：DisplayView 分页读 —— 语义与 listDisplayMessages 逐条一致 | 测试组 |
| [`src/test/display-view-switch.test.ts`](../../src/test/display-view-switch.test.ts) | 验证：listDisplayMessages — switch epoch 的 DisplayView | 测试组 |
| [`src/test/doc-cross-search.test.ts`](../../src/test/doc-cross-search.test.ts) | 验证：CROSS-1 全文证据（无向量） | 测试组 |
| [`src/test/doc-entries.test.ts`](../../src/test/doc-entries.test.ts) | 验证：DOCI-4 消息里的路径解析（保守，宁漏不错） | 测试组 |
| [`src/test/doc-index-store.test.ts`](../../src/test/doc-index-store.test.ts) | 验证：DOCI-1 索引库落地（独立库，可重建） | 测试组 |
| [`src/test/doc-ledger-coverage.test.ts`](../../src/test/doc-ledger-coverage.test.ts) | 验证：C06-1 压缩/换段后覆盖保留 | 测试组 |
| [`src/test/doc-ledger.test.ts`](../../src/test/doc-ledger.test.ts) | 验证：DOCI-8 ledger | 测试组 |
| [`src/test/doc-ocr-race.test.ts`](../../src/test/doc-ocr-race.test.ts) | 验证：OCR-2 冷启动 provider key 竞态 | 测试组 |
| [`src/test/doc-ocr.test.ts`](../../src/test/doc-ocr.test.ts) | 验证：OCR-1 逐页转录 | 测试组 |
| [`src/test/doc-pipeline-panel.test.tsx`](../../src/test/doc-pipeline-panel.test.tsx) | 验证：C07-UI：ContextMonitor 的「文档编译」只读区 | 测试组 |
| [`src/test/doc-pipeline.test.ts`](../../src/test/doc-pipeline.test.ts) | 验证：C07-1 阶段顺序：禁止跳级 | 测试组 |
| [`src/test/doc-read-redirect.test.ts`](../../src/test/doc-read-redirect.test.ts) | 验证：DOCI-7 read 重定向 | 测试组 |
| [`src/test/doc-search-contract.test.ts`](../../src/test/doc-search-contract.test.ts) | 验证：DOCI-6 预算函数 | 测试组 |
| [`src/test/doc-status-labels.test.ts`](../../src/test/doc-status-labels.test.ts) | 验证：DOCI-9 附件徽标 | 测试组 |
| [`src/test/doc-structure-refs.test.ts`](../../src/test/doc-structure-refs.test.ts) | 验证：C05-1 doc_outline：层级 + 页码 + 结构状态 | 测试组 |
| [`src/test/doc-vector-index.test.ts`](../../src/test/doc-vector-index.test.ts) | 验证：VEC-1 向量补齐编排 | 测试组 |
| [`src/test/docs-bench-evidence.test.ts`](../../src/test/docs-bench-evidence.test.ts) | 验证：BENCH-EVIDENCE-1：对标取证的带出处摘要必须在仓库里（O-54） | 测试组 |
| [`src/test/docs-current-gap-list.test.ts`](../../src/test/docs-current-gap-list.test.ts) | 验证：历史缺口账本能导航到当前状态 | 测试组 |
| [`src/test/docs-evidence-budget.test.ts`](../../src/test/docs-evidence-budget.test.ts) | 验证：docs/evidence 体量棘轮 | 测试组 |
| [`src/test/docs-key-tracking.test.ts`](../../src/test/docs-key-tracking.test.ts) | 验证：DOCSKEY 关键文档强制入库 | 测试组 |
| [`src/test/docs-wave-freshness.test.ts`](../../src/test/docs-wave-freshness.test.ts) | 验证：设计体系文档的波次新鲜度（第 87 轮） | 测试组 |
| [`src/test/domain-mirror-cap.test.ts`](../../src/test/domain-mirror-cap.test.ts) | 验证：第 136 波：镜像上限可以为主线表调大（护栏仍在） | 测试组 |
| [`src/test/domain-mirror-per-table-limit.test.ts`](../../src/test/domain-mirror-per-table-limit.test.ts) | 验证：第 139 波：每表上限必须由端口自己兜住（与调用路径无关） | 测试组 |
| [`src/test/domain-mirror-window.test.ts`](../../src/test/domain-mirror-window.test.ts) | 验证：A-1 加载窗口里的写：必须入队 + 就绪后落库（而不是静默丢弃） | 测试组 |
| [`src/test/domain-mirror.test.ts`](../../src/test/domain-mirror.test.ts) | 验证：域镜像分流 —— 账号域 | 测试组 |
| [`src/test/domain-prefetch.test.ts`](../../src/test/domain-prefetch.test.ts) | 验证：域镜像预取 | 测试组 |
| [`src/test/domain-ready-reread.test.tsx`](../../src/test/domain-ready-reread.test.tsx) | 验证：读侧「就绪后重读」通道 | 测试组 |
| [`src/test/domain-store.test.ts`](../../src/test/domain-store.test.ts) | 验证：两态判据：端口未注册（A） vs 端口在但镜像未就绪（B） | 测试组 |
| [`src/test/domain-write-events.test.ts`](../../src/test/domain-write-events.test.ts) | 验证：DWE：域写通知 | 测试组 |
| [`src/test/domain-write-queue.test.ts`](../../src/test/domain-write-queue.test.ts) | 验证：X-1 加载窗口里的 | 测试组 |
| [`src/test/draft-persistence-ipc.test.ts`](../../src/test/draft-persistence-ipc.test.ts) | 验证：DRAFT-IPC：草稿防抖 | 测试组 |
| [`src/test/dream-skin-tokens-full.test.ts`](../../src/test/dream-skin-tokens-full.test.ts) | 验证：Dream 皮肤：写死缺口已清零 | 测试组 |
| [`src/test/dream-skin-tokens.test.ts`](../../src/test/dream-skin-tokens.test.ts) | 验证：Dream 皮肤语义令牌 | 测试组 |
| [`src/test/dream-v2-glass.test.ts`](../../src/test/dream-v2-glass.test.ts) | 验证：Dream × v2 玻璃 | 测试组 |
| [`src/test/dsh-compat-lazy.test.ts`](../../src/test/dsh-compat-lazy.test.ts) | 验证：dsh-compat 懒解析别名 | 测试组 |
| [`src/test/dsh-compat-live-cordis.test.ts`](../../src/test/dsh-compat-live-cordis.test.ts) | 验证：dsh-compat 真实 Cordis 装配 | 测试组 |
| [`src/test/dsh-cua-integration.test.ts`](../../src/test/dsh-cua-integration.test.ts) | 验证：随包 DSH CUA MCP 配置与自动连接 | 测试组 |
| [`src/test/dsh-d1-llm-failure-not-completed.test.ts`](../../src/test/dsh-d1-llm-failure-not-completed.test.ts) | 验证：D1：LLM 调用失败必须如实上报，不能报成 completed | 测试组 |
| [`src/test/dsh-d10-write-not-executed-is-error.test.ts`](../../src/test/dsh-d10-write-not-executed-is-error.test.ts) | 验证：D10: write 的 Write not executed 分支必须判为 error | 测试组 |
| [`src/test/dsh-d10b-tool-failure-class.test.ts`](../../src/test/dsh-d10b-tool-failure-class.test.ts) | 验证：D10b: cordis_ 动态插件工具 —— runner 报失败时必须判 error | 测试组 |
| [`src/test/dsh-d11-update-message-preserves-fields.test.ts`](../../src/test/dsh-d11-update-message-preserves-fields.test.ts) | 验证：updateMessage 的读-改-写不许丢字段（权威日志是追加日志，字段丢了就永久丢了） | 测试组 |
| [`src/test/dsh-d12-session-log-version.test.ts`](../../src/test/dsh-d12-session-log-version.test.ts) | 验证：会话日志的格式版本（写侧写了，读侧必须校验） | 测试组 |
| [`src/test/dsh-d2-abort-stops-dispatch.test.ts`](../../src/test/dsh-d2-abort-stops-dispatch.test.ts) | 验证：D2：abort() 之后不许再派发排队中的工具调用 | 测试组 |
| [`src/test/dsh-d3-abort-not-completed.test.ts`](../../src/test/dsh-d3-abort-not-completed.test.ts) | 验证：D3：流中途取消必须如实上报 aborted | 测试组 |
| [`src/test/dsh-d4-timeout-aborts.test.ts`](../../src/test/dsh-d4-timeout-aborts.test.ts) | 验证：D4：超时必须 abort 掉工具的 controller | 测试组 |
| [`src/test/dsh-d5-prefix-cache-stability.test.ts`](../../src/test/dsh-d5-prefix-cache-stability.test.ts) | 验证：D5：易变上下文不得进入 system 前缀 | 测试组 |
| [`src/test/dsh-d5b-plan-prefix-stability.test.ts`](../../src/test/dsh-d5b-plan-prefix-stability.test.ts) | 验证：D5b：计划上下文不得进入 system 前缀（同一轮跨迭代） | 测试组 |
| [`src/test/dsh-d6-usage-accounting.test.ts`](../../src/test/dsh-d6-usage-accounting.test.ts) | 验证：D6：一轮对话的 token 消耗必须整轮累计记账 | 测试组 |
| [`src/test/dsh-d7-usage-cache-buckets.test.ts`](../../src/test/dsh-d7-usage-cache-buckets.test.ts) | 验证：D7：缓存桶只信 provider 上报，绝不猜 | 测试组 |
| [`src/test/dsh-d8-edit-ambiguity.test.ts`](../../src/test/dsh-d8-edit-ambiguity.test.ts) | 验证：D8: edit 的 oldString 命中多处时必须拒写（歧义即拒） | 测试组 |
| [`src/test/dsh-d9-multi-edit-partial-failure.test.ts`](../../src/test/dsh-d9-multi-edit-partial-failure.test.ts) | 验证：D9: multi_edit 部分失败必须判为 error，且成功的那几条确实落盘 | 测试组 |
| [`src/test/dsh-integration-full.test.ts`](../../src/test/dsh-integration-full.test.ts) | 验证：A1: Compaction Control — 压缩锁 + 崩溃修复 | 测试组 |
| [`src/test/dsh-plugin-market-wiring.test.ts`](../../src/test/dsh-plugin-market-wiring.test.ts) | 验证：dsh 插件市场装配一致性 | 测试组 |
| [`src/test/dsh-plugin-market.test.ts`](../../src/test/dsh-plugin-market.test.ts) | 验证：dsh 插件市场目录 | 测试组 |
| [`src/test/edge-fade.test.ts`](../../src/test/edge-fade.test.ts) | 验证：EDGEFADE 边缘渐隐 | 测试组 |
| [`src/test/edit-dollar-token.test.ts`](../../src/test/edit-dollar-token.test.ts) | 验证：edit 替换：$ 记号不得被展开 | 测试组 |
| [`src/test/edit-tool-integration.test.ts`](../../src/test/edit-tool-integration.test.ts) | 验证：edit 工具（真实 execute 链路）：$ 记号不得损坏文件 | 测试组 |
| [`src/test/encoding-execution.test.ts`](../../src/test/encoding-execution.test.ts) | 验证：Windows 编码问题 — grepSearch 单引号转义 | 测试组 |
| [`src/test/encoding-project-session.test.ts`](../../src/test/encoding-project-session.test.ts) | 验证：编码测试 — 项目名/路径中的中文和 Emoji | 测试组 |
| [`src/test/encoding-settings.test.ts`](../../src/test/encoding-settings.test.ts) | 验证：编码测试 — 中文和 Emoji 在 Settings 值中 | 测试组 |
| [`src/test/encoding-toolcalls.test.ts`](../../src/test/encoding-toolcalls.test.ts) | 验证：编码测试 — Tool Calls 参数中的中文和 Emoji | 测试组 |
| [`src/test/encoding-tools.test.ts`](../../src/test/encoding-tools.test.ts) | 验证：工具链路编码 — grepSearch 正则模式 | 测试组 |
| [`src/test/engine-capability-guard.test.ts`](../../src/test/engine-capability-guard.test.ts) | 验证：存储引擎能力守卫（陈旧二进制的运行时信号） | 测试组 |
| [`src/test/engine-catalog-injection.test.ts`](../../src/test/engine-catalog-injection.test.ts) | 验证：引擎的模型注入范围（界面与引擎必须同源） | 测试组 |
| [`src/test/escape-to-close-modal.test.tsx`](../../src/test/escape-to-close-modal.test.tsx) | 验证：ESC-1：Esc 关闭最上层弹窗 | 测试组 |
| [`src/test/eval-batch-liveness-criterion.test.ts`](../../src/test/eval-batch-liveness-criterion.test.ts) | 验证：BATCH：判 | 测试组 |
| [`src/test/eval-busy-probe-wording.test.ts`](../../src/test/eval-busy-probe-wording.test.ts) | 验证：BUSY：界面 | 测试组 |
| [`src/test/eval-dedupe-runs.test.ts`](../../src/test/eval-dedupe-runs.test.ts) | 验证：第 122 波：收尾整理（按原始 run 号归一，组内保留最后一条） | 测试组 |
| [`src/test/eval-record-append.test.ts`](../../src/test/eval-record-append.test.ts) | 验证：第 117 波：重复运行号的处置 | 测试组 |
| [`src/test/eval-tar-portability.test.ts`](../../src/test/eval-tar-portability.test.ts) | 验证：评测脚手架的可移植性（tar） | 测试组 |
| [`src/test/eval-workspace-exclusions.test.ts`](../../src/test/eval-workspace-exclusions.test.ts) | 验证：第 116 波：评测工作区的排除清单 | 测试组 |
| [`src/test/event-archive.test.ts`](../../src/test/event-archive.test.ts) | 验证：EVENT-ARCHIVE：事件归档 | 测试组 |
| [`src/test/event-dedup.test.ts`](../../src/test/event-dedup.test.ts) | 验证：O-31 完全重复文本事件的收敛判据 | 测试组 |
| [`src/test/event-delete-gate.test.ts`](../../src/test/event-delete-gate.test.ts) | 验证：EVGATE： | 测试组 |
| [`src/test/event-log-paged.test.ts`](../../src/test/event-log-paged.test.ts) | 验证：ELP：事件读的有界形态（2 万条事件） | 测试组 |
| [`src/test/event-log-payload-completeness.test.ts`](../../src/test/event-log-payload-completeness.test.ts) | 验证：I-3：事件日志的 duration / diagnostics 必须两侧同形 | 测试组 |
| [`src/test/event-log-streaming-residual.test.ts`](../../src/test/event-log-streaming-residual.test.ts) | 验证：事件读收口：共享分页器 | 测试组 |
| [`src/test/event-mirror-budget.test.ts`](../../src/test/event-mirror-budget.test.ts) | 验证：事件镜像内存预算 —— 驻留有界 + 整会话 LRU 逐出（对齐消息镜像） | 测试组 |
| [`src/test/event-mirror.test.ts`](../../src/test/event-mirror.test.ts) | 验证：只追加面 —— 路由规则（读与写必须在同一处） | 测试组 |
| [`src/test/event-read-readiness.test.ts`](../../src/test/event-read-readiness.test.ts) | 验证：RR：两个共用判据本身 | 测试组 |
| [`src/test/event-retention-settings-ui.test.tsx`](../../src/test/event-retention-settings-ui.test.tsx) | 验证：event retention settings UI | 测试组 |
| [`src/test/event-sourcing.test.ts`](../../src/test/event-sourcing.test.ts) | 验证：P0-1: Event Sourcing | 测试组 |
| [`src/test/event-type-set-consistency.test.ts`](../../src/test/event-type-set-consistency.test.ts) | 验证：事件类型：联合类型 ↔ 内建集合（不许再漂） | 测试组 |
| [`src/test/event-type-write-sites.test.ts`](../../src/test/event-type-write-sites.test.ts) | 验证：EVENT-TYPE-WRITES 写事件时用的类型名必须在权威集合里 | 测试组 |
| [`src/test/event.test.ts`](../../src/test/event.test.ts) | 验证：codem-settings-changed 事件 | 测试组 |
| [`src/test/executor-empty-assistant-pin.test.ts`](../../src/test/executor-empty-assistant-pin.test.ts) | 验证：第 171 波：中途定稿也要钉住空助手行（两处同口径 ✓） | 测试组 |
| [`src/test/executor-stall-hands-over.test.ts`](../../src/test/executor-stall-hands-over.test.ts) | 验证：STALLW：停住时要交出控制权（让收尾段跑） | 测试组 |
| [`src/test/executor-turn-end-reason.test.ts`](../../src/test/executor-turn-end-reason.test.ts) | 验证：END：中止与收尾必须留下「为什么结束」 | 测试组 |
| [`src/test/exit-plan-mode-switch.test.ts`](../../src/test/exit-plan-mode-switch.test.ts) | 验证：exit_plan_mode 的诚实汇报 | 测试组 |
| [`src/test/export-credential-redaction.test.ts`](../../src/test/export-credential-redaction.test.ts) | 验证：CRED：导出设置的凭据脱敏 | 测试组 |
| [`src/test/export-redaction-shapes.test.ts`](../../src/test/export-redaction-shapes.test.ts) | 验证：导出脱敏：上下文形状 | 测试组 |
| [`src/test/extended-quality-suite.test.tsx`](../../src/test/extended-quality-suite.test.tsx) | 验证：扩充测试手段 — 综合质量保障 — EXT-001 ~ EXT-080 | 测试组 |
| [`src/test/extended-test-methods.test.ts`](../../src/test/extended-test-methods.test.ts) | 验证：模糊测试 (Fuzzing) — 随机输入不崩溃 | 测试组 |
| [`src/test/external-dsh-plugins.test.ts`](../../src/test/external-dsh-plugins.test.ts) | 验证：外部 DSH 插件更新 | 测试组 |
| [`src/test/fail-open-guard-gate.test.ts`](../../src/test/fail-open-guard-gate.test.ts) | 验证：fail-open 闸门（第 87 轮） | 测试组 |
| [`src/test/fake-port-fidelity.test.ts`](../../src/test/fake-port-fidelity.test.ts) | 验证：FID：假端口 = 引擎语义（双向都不许偏） | 测试组 |
| [`src/test/fake-port-isolation.test.ts`](../../src/test/fake-port-isolation.test.ts) | 验证：第 240 波：假端口实例之间不许共享状态（夹具不许比实现宽松 ✗） | 测试组 |
| [`src/test/fake-port-where-filter.test.ts`](../../src/test/fake-port-where-filter.test.ts) | 验证：第 236 波：假端口必须按 where 过滤（夹具不许比实现宽松 ✗） | 测试组 |
| [`src/test/fake-storage-port.ts`](../../src/test/fake-storage-port.ts) | 纯内存存储端口（测试基座，P5 第 10 段） | 文件头 · createFakeStoragePort |
| [`src/test/family-reminder-wiring.test.ts`](../../src/test/family-reminder-wiring.test.ts) | 验证：第 109 波：判据族提醒的接线 | 测试组 |
| [`src/test/family-reminder.test.ts`](../../src/test/family-reminder.test.ts) | 验证：第 109 波：判据族提醒（红了之后再放一次） | 测试组 |
| [`src/test/family-runnable-command.test.ts`](../../src/test/family-runnable-command.test.ts) | 验证：第 121 波：把「这一族可以一起跑」当事实给出 | 测试组 |
| [`src/test/feature-context-fixes.test.ts`](../../src/test/feature-context-fixes.test.ts) | 验证：FC-D0：主聊天事件双写（P0-D0） | 测试组 |
| [`src/test/feature-wire-tail-fixes.test.ts`](../../src/test/feature-wire-tail-fixes.test.ts) | 验证：FWT-4： | 测试组 |
| [`src/test/feedback-single-write-path.test.ts`](../../src/test/feedback-single-write-path.test.ts) | 验证：反馈的唯一写路径（第 72 轮审计） | 测试组 |
| [`src/test/feedback-toggle-state.test.tsx`](../../src/test/feedback-toggle-state.test.tsx) | 验证：FEEDBACK-A11Y：赞/踩的 aria-pressed | 测试组 |
| [`src/test/file-change-revert-residue.test.ts`](../../src/test/file-change-revert-residue.test.ts) | 验证：回滚残留必须可见 | 测试组 |
| [`src/test/file-change-snapshot-reuse.test.ts`](../../src/test/file-change-snapshot-reuse.test.ts) | 验证：第 188 波：改动前快照跨迭代复用（上一次的 after = 下一次的 before） | 测试组 |
| [`src/test/file-change-snapshot-session-isolation.test.ts`](../../src/test/file-change-snapshot-session-isolation.test.ts) | 验证：改动前快照：按会话隔离 | 测试组 |
| [`src/test/file-changes-list-diff.test.tsx`](../../src/test/file-changes-list-diff.test.tsx) | 验证：CHG-D1 桌面打开 diff：before/after 来自各自 tree | 测试组 |
| [`src/test/file-edit-capture.test.ts`](../../src/test/file-edit-capture.test.ts) | 验证：编辑前整文件捕获（B 项前置 ✓） | 测试组 |
| [`src/test/file-mentions.test.ts`](../../src/test/file-mentions.test.ts) | 验证：FILE-MENTIONS：Codem 参数名与 present 交付物 | 测试组 |
| [`src/test/file-tree-hidden.test.ts`](../../src/test/file-tree-hidden.test.ts) | 验证：文件树显示隐藏文件夹 (v1.9.1) | 测试组 |
| [`src/test/fixtures/chip-rows-probe.html`](../../src/test/fixtures/chip-rows-probe.html) | 标签墙/工具栏 挤压变形探针 | 页面标题 |
| [`src/test/fixtures/narrow-containers-probe.html`](../../src/test/fixtures/narrow-containers-probe.html) | narrow-containers-probe | 页面标题 |
| [`src/test/fixtures/pptx/third-party-deck.pptx`](../../src/test/fixtures/pptx/third-party-deck.pptx) | 测试样本：演示文稿（pptx） | 资源归类 |
| [`src/test/fixtures/settings-modal-probe.html`](../../src/test/fixtures/settings-modal-probe.html) | 弹窗外壳布局契约探针 | 页面标题 |
| [`src/test/fixtures/theme-firstpaint-probe.html`](../../src/test/fixtures/theme-firstpaint-probe.html) | 首屏主题探针 | 页面标题 |
| [`src/test/fixtures/toolbar-rows-probe.html`](../../src/test/fixtures/toolbar-rows-probe.html) | 工具行/搜索行的「靠右」探针 | 页面标题 |
| [`src/test/focus-ring-single.test.ts`](../../src/test/focus-ring-single.test.ts) | 验证：FOCUS-RING：一个焦点目标只许一个环 | 测试组 |
| [`src/test/fork-index-display.test.ts`](../../src/test/fork-index-display.test.ts) | 验证：fork 下标换算 × DisplayView | 测试组 |
| [`src/test/fork.test.ts`](../../src/test/fork.test.ts) | 验证：Fork 功能 — 从 SQLite 复制消息到新会话 | 测试组 |
| [`src/test/forked-agent.test.ts`](../../src/test/forked-agent.test.ts) | 验证：P1-9: Forked Agent — 行为验证 | 测试组 |
| [`src/test/fs-observation-policy.test.ts`](../../src/test/fs-observation-policy.test.ts) | 验证：fs-observation-policy：读后写（第 95 波） | 测试组 |
| [`src/test/fs-provider-invoke-surface.test.ts`](../../src/test/fs-provider-invoke-surface.test.ts) | 验证：FSW-1: fs-provider 的每个 invoke 命令都必须在 Rust 侧真实存在 | 测试组 |
| [`src/test/fs-provider-no-ipc-failure.test.ts`](../../src/test/fs-provider-no-ipc-failure.test.ts) | 验证：FSW-2-real: 真实 file-api 腿 —— 没有 IPC 通道就是抛错 | 测试组 |
| [`src/test/full-history-epochs.test.tsx`](../../src/test/full-history-epochs.test.tsx) | 验证：FH-6: 派生表有行时显示检查点索引 | 用例 |
| [`src/test/full-history-panel.test.tsx`](../../src/test/full-history-panel.test.tsx) | 验证：FullHistoryPanel | 测试组 |
| [`src/test/full-regression-smoke.test.ts`](../../src/test/full-regression-smoke.test.ts) | 验证：数据层 — DB Schema | 测试组 |
| [`src/test/functional-chain-closed-loop.test.ts`](../../src/test/functional-chain-closed-loop.test.ts) | 验证：功能触发→调用→执行闭环测试 | 测试组 |
| [`src/test/gateway-changes-integration.test.ts`](../../src/test/gateway-changes-integration.test.ts) | 验证：GWC-I1 桌面 turn_file_changes + 真实 git 对象 → 真实 patch | 测试组 |
| [`src/test/gateway-changes.test.ts`](../../src/test/gateway-changes.test.ts) | 验证：GWC-S1 按会话取工作区（不是桌面当前项目） | 测试组 |
| [`src/test/gateway-create.test.ts`](../../src/test/gateway-create.test.ts) | 验证：B1-GW-1 能力表：注入了才报支持 | 测试组 |
| [`src/test/gateway-event-publisher.test.ts`](../../src/test/gateway-event-publisher.test.ts) | 验证：GW-E1 循环事件映射 | 测试组 |
| [`src/test/gateway-run-registry.test.ts`](../../src/test/gateway-run-registry.test.ts) | 验证：网关 run 归属表 | 测试组 |
| [`src/test/gateway-snapshot-paged.test.ts`](../../src/test/gateway-snapshot-paged.test.ts) | 验证：GSP：网关快照按页传输（2 万条不物化） | 测试组 |
| [`src/test/gateway-workspace.test.ts`](../../src/test/gateway-workspace.test.ts) | 验证：GW-FS1 根解析：桌面当前项目 → 默认工作区 → NOT_FOUND | 测试组 |
| [`src/test/get-mode.test.ts`](../../src/test/get-mode.test.ts) | 验证：App.tsx getMode() — 从 codem-settings 读取 | 测试组 |
| [`src/test/git-batch-protocol.test.ts`](../../src/test/git-batch-protocol.test.ts) | 验证：第 46 波：git 批量化协议 | 测试组 |
| [`src/test/git-env-config.test.ts`](../../src/test/git-env-config.test.ts) | 验证：Git 配置 + 环境脚本 — 枚举测试 | 测试组 |
| [`src/test/gitinfopanel-worktree-merge.test.tsx`](../../src/test/gitinfopanel-worktree-merge.test.tsx) | 验证：GitInfoPanel worktree 合并按钮 | 测试组 |
| [`src/test/glob-truncation-contract.test.ts`](../../src/test/glob-truncation-contract.test.ts) | 验证：第 186 波 GLOB-LIMIT-5：glob 的截断是数据，而且模型看得见 | 测试组 |
| [`src/test/global-chat-persistence.test.ts`](../../src/test/global-chat-persistence.test.ts) | 验证：全局对话持久化修复 | 测试组 |
| [`src/test/goal-bar-connected.test.tsx`](../../src/test/goal-bar-connected.test.tsx) | 验证：GOAL-BAR：目标条渲染与操作 | 测试组 |
| [`src/test/goal-compaction-integration.test.ts`](../../src/test/goal-compaction-integration.test.ts) | 验证：A2：真实压缩路径写检查点，且压缩后目标仍注入 | 测试组 |
| [`src/test/goal-context.test.ts`](../../src/test/goal-context.test.ts) | 验证：GOAL-12 目标上下文不依赖对话历史（每轮从存储重算） | 测试组 |
| [`src/test/goal-injection.test.ts`](../../src/test/goal-injection.test.ts) | 验证：活跃目标注入：模型实际收到的请求里必须真的有目标 | 测试组 |
| [`src/test/goal-plan.test.ts`](../../src/test/goal-plan.test.ts) | 验证：GOAL-2 规划只读（结构性） | 测试组 |
| [`src/test/goal-runner.test.ts`](../../src/test/goal-runner.test.ts) | 验证：GOAL-4 阶段门禁以证据为准（模型自述不算） | 测试组 |
| [`src/test/goal-runtime.test.ts`](../../src/test/goal-runtime.test.ts) | 验证：目标深规划调用 | 测试组 |
| [`src/test/goal-ui.test.tsx`](../../src/test/goal-ui.test.tsx) | 验证：目标模式状态条（UI） | 测试组 |
| [`src/test/guidance-carryover-not-dropped.test.ts`](../../src/test/guidance-carryover-not-dropped.test.ts) | 验证：引导消息残留：不许静默丢弃 | 测试组 |
| [`src/test/guidance-visible-and-attachments.test.ts`](../../src/test/guidance-visible-and-attachments.test.ts) | 验证：运行中追加：可见性 + 附件 | 测试组 |
| [`src/test/handoff-new-session.test.ts`](../../src/test/handoff-new-session.test.ts) | 验证：HANDOFF-NEW 标题唯一化 | 测试组 |
| [`src/test/handoff-prompt-command.test.ts`](../../src/test/handoff-prompt-command.test.ts) | 验证：交接提示词命令 | 测试组 |
| [`src/test/handover-protocol.test.ts`](../../src/test/handover-protocol.test.ts) | 验证：会话交接协议（第 63 波） | 测试组 |
| [`src/test/helpers/browser-probe.ts`](../../src/test/helpers/browser-probe.ts) | 真实浏览器探针（BROWSER-PROBE）—— 用 CDP 取 fixture 算出来的 PROBE_JSON 。 | 文件头 · findChromiumBrowser |
| [`src/test/helpers/db-rust-cli.ts`](../../src/test/helpers/db-rust-cli.ts) | 契约测试驱动：通过 CLI 驱动 真实的 Rust 存储实现 。 | 文件头 · CLI_PATH |
| [`src/test/helpers/documents-fake.ts`](../../src/test/helpers/documents-fake.ts) | 文档索引的 内存假后端 （判据用）。 | 文件头 · createFakeDocumentBackend |
| [`src/test/helpers/mode-button.ts`](../../src/test/helpers/mode-button.ts) | 按「标题文案」找运行模式的按钮（第 186 轮）。 | 文件头 · findModeButton |
| [`src/test/helpers/node-fs-source.ts`](../../src/test/helpers/node-fs-source.ts) | 判据用的 {@link TestFileSource} 实现： 真实 Node fs （第 114 波）。 | 文件头 · nodeFsSource |
| [`src/test/helpers/node-grep-source.ts`](../../src/test/helpers/node-grep-source.ts) | 判据用的"内容搜索"实现：真实 Node fs 上做一个朴素的全仓库子串搜索（第 124 波）。 | 文件头 · nodeGrepSource |
| [`src/test/helpers/script-runner-double.ts`](../../src/test/helpers/script-runner-double.ts) | 测试替身：脚本执行前端 （第 103 波）。 | 文件头 · scriptRunnerDouble |
| [`src/test/helpers/scripted-provider.ts`](../../src/test/helpers/scripted-provider.ts) | 脚本化 provider（共享夹具 ✓，第 163 波从 red-test-at-completion.test.ts 抽出来 ✓）。 | 文件头 · ScriptedProvider |
| [`src/test/helpers/settings-key-scan.ts`](../../src/test/helpers/settings-key-scan.ts) | 设置键扫描器（第 61 波）—— 给 settings-keys-symmetry.test.ts 与 settings-effect.test.ts 共用。 | 文件头 · READ_FNS |
| [`src/test/helpers/tauri-fs-stub.ts`](../../src/test/helpers/tauri-fs-stub.ts) | 测试用：Tauri 文件命令的 内存桩 （第 68 轮抽出）。 | 文件头 · READ_FILE_FULL_MAX_BYTES |
| [`src/test/helpers/ui-text-scan.ts`](../../src/test/helpers/ui-text-scan.ts) | UI 文案/emoji 扫描器（Batch 0 的两条棘轮共用）。 | 文件头 · REPO_ROOT |
| [`src/test/honest-contracts-84.test.ts`](../../src/test/honest-contracts-84.test.ts) | 验证：idle-tracker 的 0 语义 | 测试组 |
| [`src/test/hook-fail-closed.test.ts`](../../src/test/hook-fail-closed.test.ts) | 验证：Hook PreToolUse fail-closed 门禁 | 测试组 |
| [`src/test/hook-function-vm.test.ts`](../../src/test/hook-function-vm.test.ts) | 验证：第 103 波：函数型钩子跑在 JS VM 里（不依赖 eval） | 测试组 |
| [`src/test/hooks-system.test.ts`](../../src/test/hooks-system.test.ts) | 验证：P0-4: Hooks System | 测试组 |
| [`src/test/host-aicodewith-provider.test.ts`](../../src/test/host-aicodewith-provider.test.ts) | 验证：HOST-AICW 手机本机 Host 三协议 | 测试组 |
| [`src/test/host-attachments-scratch.test.ts`](../../src/test/host-attachments-scratch.test.ts) | 验证：ATTS-1 只删过期的 App 附件副本 | 测试组 |
| [`src/test/host-authz.test.ts`](../../src/test/host-authz.test.ts) | 验证：AUTHZ-1 local 模式 | 测试组 |
| [`src/test/host-bash-run.test.ts`](../../src/test/host-bash-run.test.ts) | 验证：BASH-1 审批拒绝不执行 | 测试组 |
| [`src/test/host-capability-honesty.test.ts`](../../src/test/host-capability-honesty.test.ts) | 验证：CAP-H1 未实现的方法不能声称 supported | 测试组 |
| [`src/test/host-config-auth.test.ts`](../../src/test/host-config-auth.test.ts) | 验证：DPAIR-CFG-1 默认与推导 | 测试组 |
| [`src/test/host-device-cookie.test.ts`](../../src/test/host-device-cookie.test.ts) | 验证：DC-1 命名：稳定、唯一、字符集安全 | 测试组 |
| [`src/test/host-file-ops.test.ts`](../../src/test/host-file-ops.test.ts) | 验证：FOP-1 写文件审批 | 测试组 |
| [`src/test/host-file-transport.test.ts`](../../src/test/host-file-transport.test.ts) | 验证：FT-1 注册后走注入的传输 | 测试组 |
| [`src/test/host-git-exec.test.ts`](../../src/test/host-git-exec.test.ts) | 验证：GITP-1 只读白名单 | 测试组 |
| [`src/test/host-lease.test.ts`](../../src/test/host-lease.test.ts) | 验证：LEASE-1 首个客户端 | 测试组 |
| [`src/test/host-llm-config.test.ts`](../../src/test/host-llm-config.test.ts) | 验证：LLM-CFG-1 解析：去空格 / 空值 / 半套配置 | 测试组 |
| [`src/test/host-local-auth.test.ts`](../../src/test/host-local-auth.test.ts) | 验证：HLA-1 配置：形态与互斥 | 测试组 |
| [`src/test/host-node-transport.test.ts`](../../src/test/host-node-transport.test.ts) | 验证：NTRANS-1 透传信封 | 测试组 |
| [`src/test/host-pairing.test.ts`](../../src/test/host-pairing.test.ts) | 验证：DPAIR-1 配对码形状与生命周期 | 测试组 |
| [`src/test/host-protocol.test.ts`](../../src/test/host-protocol.test.ts) | 验证：PROTO-1 版本协商 | 测试组 |
| [`src/test/host-sensitive-loop.test.ts`](../../src/test/host-sensitive-loop.test.ts) | 验证：CACHE-H1 敏感路径不进 read 缓存 | 测试组 |
| [`src/test/host-sensitive-paths.test.ts`](../../src/test/host-sensitive-paths.test.ts) | 验证：SP-1 环境变量文件 | 测试组 |
| [`src/test/host-sensitive-read.test.ts`](../../src/test/host-sensitive-read.test.ts) | 验证：HSR-1 敏感 read：批准后返回内容，审批只调一次且带路径/规则 | 测试组 |
| [`src/test/host-sensitive-rpc.test.ts`](../../src/test/host-sensitive-rpc.test.ts) | 验证：SRPC-1/2 读取敏感文件：先审批，批准后一次性放行 | 测试组 |
| [`src/test/host-session-changes.test.ts`](../../src/test/host-session-changes.test.ts) | 验证：CHG-P1 列表不携带 PC 侧坐标与大字段 | 测试组 |
| [`src/test/host-shared-workspace.test.ts`](../../src/test/host-shared-workspace.test.ts) | 验证：HWS-1 Host 使用传入的工作区（不是默认空目录） | 测试组 |
| [`src/test/host-tool-parity.test.ts`](../../src/test/host-tool-parity.test.ts) | 验证：HTOOL-1 工具 id 与参数名对得上 | 测试组 |
| [`src/test/host-turn-file-changes.test.ts`](../../src/test/host-turn-file-changes.test.ts) | 验证：CHG-H1 有改动的迭代 ⇒ Host 表里多一行 | 测试组 |
| [`src/test/host-workspace-excludes.test.ts`](../../src/test/host-workspace-excludes.test.ts) | 验证：WEX-1 非 git 工作区：明确降级、不创建 .git | 测试组 |
| [`src/test/icon-button-a11y.test.ts`](../../src/test/icon-button-a11y.test.ts) | 验证：图标按钮的可访问名（第 84 轮） | 测试组 |
| [`src/test/icon-edge-halo.test.ts`](../../src/test/icon-edge-halo.test.ts) | 验证：ICONHALO-196 图标边缘不许带白边 | 测试组 |
| [`src/test/icon-standardization.test.ts`](../../src/test/icon-standardization.test.ts) | 验证：图标标准化测试 — ICON-001 ~ ICON-060 | 测试组 |
| [`src/test/idle-watchdog.test.ts`](../../src/test/idle-watchdog.test.ts) | 验证：空闲看门狗（第 64 波，对齐 DSH idleWatchdog） | 测试组 |
| [`src/test/inbox-visibility.test.tsx`](../../src/test/inbox-visibility.test.tsx) | 验证：收件箱可见性：无项目时全局通知必须看得见（用户报的 bug） | 测试组 |
| [`src/test/incremental-list.test.tsx`](../../src/test/incremental-list.test.tsx) | 验证：IncrementalList：长列表分片渲染 | 测试组 |
| [`src/test/index-behind-log.test.ts`](../../src/test/index-behind-log.test.ts) | 验证：BEHIND：索引落后于权威日志必须被发现并修回 | 测试组 |
| [`src/test/input-history-draft.test.tsx`](../../src/test/input-history-draft.test.tsx) | 验证：HIST-DRAFT：历史浏览不许吃掉草稿（第 184 轮） | 测试组 |
| [`src/test/input-models-memo.test.tsx`](../../src/test/input-models-memo.test.tsx) | 验证：INPUT-MODELS：模型列表缓存 | 测试组 |
| [`src/test/input-ring-trigger.test.tsx`](../../src/test/input-ring-trigger.test.tsx) | 验证：RING-1：输入框焦点环只在编辑时出现 | 测试组 |
| [`src/test/inspector-turn-summary.test.tsx`](../../src/test/inspector-turn-summary.test.tsx) | 验证：Inspector：最近一轮 + 历史轮次 | 测试组 |
| [`src/test/install-discipline.test.ts`](../../src/test/install-discipline.test.ts) | 验证：INST：安装纪律（提示只给指针，步骤在文档） | 测试组 |
| [`src/test/integrity-throttle-policy.test.ts`](../../src/test/integrity-throttle-policy.test.ts) | 验证：INTEG：完整性检查的节流窗口按库大小分档 | 测试组 |
| [`src/test/internal-readers-paged.test.ts`](../../src/test/internal-readers-paged.test.ts) | 验证：IR：内部读者在 2 万条会话上零整会话读 | 测试组 |
| [`src/test/interrupt-behavior-architecture.test.ts`](../../src/test/interrupt-behavior-architecture.test.ts) | 验证：P1-6: 工具中断行为 — 行为验证 | 测试组 |
| [`src/test/interrupt-behavior.test.ts`](../../src/test/interrupt-behavior.test.ts) | 验证：P1-6: 工具中断行为 | 测试组 |
| [`src/test/invariant-audit-eviction.test.ts`](../../src/test/invariant-audit-eviction.test.ts) | 验证：维护的不变量审计 —— 镜像被内存预算逐出之后不许报假缺口 | 测试组 |
| [`src/test/invariant-audit-load-window.test.ts`](../../src/test/invariant-audit-load-window.test.ts) | 验证：RVL-W：审计必须在读侧镜像就绪之后判定 | 测试组 |
| [`src/test/invariant-log-only-diagnostics.test.ts`](../../src/test/invariant-log-only-diagnostics.test.ts) | 验证：发现类自检只进日志（第 50 波 ✓） | 测试组 |
| [`src/test/invariant-streaming-not-gap.test.ts`](../../src/test/invariant-streaming-not-gap.test.ts) | 验证：第 159 波：被中断的回合（status=streaming）不算缺口 | 测试组 |
| [`src/test/invariant-watermark.test.ts`](../../src/test/invariant-watermark.test.ts) | 验证：不变量水位：并集口径（漂移不许产生假警报） | 测试组 |
| [`src/test/ipc-arg-casing.test.ts`](../../src/test/ipc-arg-casing.test.ts) | 验证：IPC-ARGS：invoke 参数键必须是 Rust 参数的 camelCase | 测试组 |
| [`src/test/ipc-timeout-during-migrate.test.ts`](../../src/test/ipc-timeout-during-migrate.test.ts) | 验证：ITM：content.migrate 在途时其它命令的 60 秒超时顺延 | 测试组 |
| [`src/test/ipc-timeout-hang.test.ts`](../../src/test/ipc-timeout-hang.test.ts) | 验证：IPCTIMEOUT：卡死的 IPC 必须变成可见的错误 | 测试组 |
| [`src/test/issue-integration.test.ts`](../../src/test/issue-integration.test.ts) | 验证：Issue 工具定义 | 测试组 |
| [`src/test/job-tools-background-truth.test.ts`](../../src/test/job-tools-background-truth.test.ts) | 验证：第 185 波 T3：后台任务工具不许指向死实现 | 测试组 |
| [`src/test/jobs-panel.test.tsx`](../../src/test/jobs-panel.test.tsx) | 验证：JobsPanel | 测试组 |
| [`src/test/js-vm-no-eval.test.ts`](../../src/test/js-vm-no-eval.test.ts) | 验证：第 103 波：同步 JS 运行时（hooks 用）不依赖 eval | 测试组 |
| [`src/test/jump-to-turn.test.ts`](../../src/test/jump-to-turn.test.ts) | 验证：JT：按 turn 跳转 + 完整大纲 | 测试组 |
| [`src/test/knowledge-export-import.test.ts`](../../src/test/knowledge-export-import.test.ts) | 验证：知识笔记本导出（EXP- ） | 测试组 |
| [`src/test/knowledge-graph-extractor.test.ts`](../../src/test/knowledge-graph-extractor.test.ts) | 验证：知识图谱抽取（第 103 轮） | 测试组 |
| [`src/test/knowledge-graph-no-wipe-on-failure.test.ts`](../../src/test/knowledge-graph-no-wipe-on-failure.test.ts) | 验证：图谱抽取：全批失败不许丢旧图谱 | 测试组 |
| [`src/test/knowledge-reindex-no-data-loss.test.ts`](../../src/test/knowledge-reindex-no-data-loss.test.ts) | 验证：重新索引：先算完再替换 | 测试组 |
| [`src/test/labeled-inputs.test.ts`](../../src/test/labeled-inputs.test.ts) | 验证：复选框可访问名 + 窄按钮命中区（第 95 轮） | 测试组 |
| [`src/test/layout-contract.test.ts`](../../src/test/layout-contract.test.ts) | 验证：弹窗外壳的静态契约（第 54 波，不依赖浏览器） | 测试组 |
| [`src/test/layout-regressions.test.ts`](../../src/test/layout-regressions.test.ts) | 验证：LAYOUT-REG：挤压/竖排/裁切的根因（第 8 轮） | 测试组 |
| [`src/test/library-ops-adapter.test.ts`](../../src/test/library-ops-adapter.test.ts) | 验证：LO-ADP 遥测适配层 | 测试组 |
| [`src/test/library-ops-align.test.ts`](../../src/test/library-ops-align.test.ts) | 验证：LO-ALIGN 场景自动对位 | 测试组 |
| [`src/test/library-ops-asset-tooling.test.ts`](../../src/test/library-ops-asset-tooling.test.ts) | 验证：LO-ASSET-TOOLING 颜色与色键 | 测试组 |
| [`src/test/library-ops-characters.test.ts`](../../src/test/library-ops-characters.test.ts) | 验证：LO-LOOK 角色外观 | 测试组 |
| [`src/test/library-ops-events.test.tsx`](../../src/test/library-ops-events.test.tsx) | 验证：LO-EVT 时间线事件来源 | 测试组 |
| [`src/test/library-ops-geometry.test.ts`](../../src/test/library-ops-geometry.test.ts) | 验证：LO-GEO 等距几何 | 测试组 |
| [`src/test/library-ops-icons.test.tsx`](../../src/test/library-ops-icons.test.tsx) | 验证：LO-ICON 图标体系与版面 | 测试组 |
| [`src/test/library-ops-integration.test.ts`](../../src/test/library-ops-integration.test.ts) | 验证：LO-INT 插件注册链路 | 测试组 |
| [`src/test/library-ops-layout-override.test.ts`](../../src/test/library-ops-layout-override.test.ts) | 验证：LO-LAYOUT 场景对位覆盖层 | 测试组 |
| [`src/test/library-ops-map.test.ts`](../../src/test/library-ops-map.test.ts) | 验证：LO-MAP 地图定义 | 测试组 |
| [`src/test/library-ops-overview-panel.test.tsx`](../../src/test/library-ops-overview-panel.test.tsx) | 验证：LO-OV 概览页去模板化 | 测试组 |
| [`src/test/library-ops-pixel-hit-area.test.tsx`](../../src/test/library-ops-pixel-hit-area.test.tsx) | 验证：LO-HITAREA 像素房间命中归属 | 测试组 |
| [`src/test/library-ops-pixel-render.test.tsx`](../../src/test/library-ops-pixel-render.test.tsx) | 验证：LO-PIXEL-RENDER 像素场景渲染 | 测试组 |
| [`src/test/library-ops-pixel.test.ts`](../../src/test/library-ops-pixel.test.ts) | 验证：LO-PIXEL 像素场景数据 | 测试组 |
| [`src/test/library-ops-real-integration.test.ts`](../../src/test/library-ops-real-integration.test.ts) | 验证：LO-REAL 与真实团队 / 子智能体联动 | 测试组 |
| [`src/test/library-ops-room-hit-split.test.ts`](../../src/test/library-ops-room-hit-split.test.ts) | 验证：LO-HITSPLIT 同 bounds 多岗位热区切分 | 测试组 |
| [`src/test/library-ops-scene-fit.test.ts`](../../src/test/library-ops-scene-fit.test.ts) | 验证：LO-FIT 取景缩放（fit 下限 ≠ 手动缩放下限） | 测试组 |
| [`src/test/library-ops-scene-image-db.test.ts`](../../src/test/library-ops-scene-image-db.test.ts) | 验证：LO-SCENE-DB 场景图片持久化 | 测试组 |
| [`src/test/library-ops-scene-image-ui.test.tsx`](../../src/test/library-ops-scene-image-ui.test.tsx) | 验证：LO-SCENE-UI 场景图片设置卡 | 测试组 |
| [`src/test/library-ops-scene-image.test.ts`](../../src/test/library-ops-scene-image.test.ts) | 验证：LO-SCENE-IMG 自定义场景图片（纯逻辑） | 测试组 |
| [`src/test/library-ops-scene-render.test.tsx`](../../src/test/library-ops-scene-render.test.tsx) | 验证：LO-RENDER 场景渲染几何 | 测试组 |
| [`src/test/library-ops-scene-wiring.test.ts`](../../src/test/library-ops-scene-wiring.test.ts) | 验证：LO-WIRING 场景组件的可选 prop 必须真的接上 | 测试组 |
| [`src/test/library-ops-scene.test.ts`](../../src/test/library-ops-scene.test.ts) | 验证：LO-SCENE 场景推进 | 测试组 |
| [`src/test/library-ops-style-entry.test.ts`](../../src/test/library-ops-style-entry.test.ts) | 验证：LO-SKIN 样式入口 | 测试组 |
| [`src/test/library-ops-task-center.test.tsx`](../../src/test/library-ops-task-center.test.tsx) | 验证：LO-TASK 图书馆并入看板 | 测试组 |
| [`src/test/library-ops-ui.test.tsx`](../../src/test/library-ops-ui.test.tsx) | 验证：LO-UI 角色组件 | 测试组 |
| [`src/test/light-theme-contrast.test.ts`](../../src/test/light-theme-contrast.test.ts) | 验证：LIGHT-UI 亮色模式观感不变式 | 测试组 |
| [`src/test/light-v2-visual-contract.test.ts`](../../src/test/light-v2-visual-contract.test.ts) | 验证：亮色 v5 · 调色板（墨白 + 古铜） | 测试组 |
| [`src/test/llm-barrel-tdz.test.ts`](../../src/test/llm-barrel-tdz.test.ts) | 验证：TDZ-1：core/llm barrel 不许被动态导入 | 测试组 |
| [`src/test/llm-timeout-hardening.test.ts`](../../src/test/llm-timeout-hardening.test.ts) | 验证：withRequestTimeout (对标 DSH request deadline) | 测试组 |
| [`src/test/llm-tools-ready.test.ts`](../../src/test/llm-tools-ready.test.ts) | 验证：LLMEngine — 延后注册工具的就绪屏障（O-25） | 测试组 |
| [`src/test/loader.test.ts`](../../src/test/loader.test.ts) | 验证：loader.ts — codem-app-identity / codem-user key | 测试组 |
| [`src/test/local-first-c11.test.ts`](../../src/test/local-first-c11.test.ts) | 验证：C11 本地优先、多模型 | 测试组 |
| [`src/test/log-backfill-readiness.test.ts`](../../src/test/log-backfill-readiness.test.ts) | 验证：BF：权威日志回填的读取契约（分页读不需要消息镜像） | 测试组 |
| [`src/test/log-hydration-vs-empty.test.ts`](../../src/test/log-hydration-vs-empty.test.ts) | 验证：LOGLAG：索引为空时，权威日志读没读决定了界面该说什么 | 测试组 |
| [`src/test/loop-guard.test.ts`](../../src/test/loop-guard.test.ts) | 验证：重复调用守卫（第 64 波：判据是信息增益，不是次数） | 测试组 |
| [`src/test/loop-message-read-dedupe.test.ts`](../../src/test/loop-message-read-dedupe.test.ts) | 验证：第 184 波 · 每轮消息读取去重（G7） | 测试组 |
| [`src/test/loop-owned-message.test.ts`](../../src/test/loop-owned-message.test.ts) | 验证：XSESS：归属投递（写进归属会话 + 不在屏标未读） | 测试组 |
| [`src/test/lsp-provider-contract.test.ts`](../../src/test/lsp-provider-contract.test.ts) | 验证：第 185 波 · ctx.lsp 的参数契约 | 测试组 |
| [`src/test/lsp-tool.test.ts`](../../src/test/lsp-tool.test.ts) | 验证：P0-1: LSP Tool | 测试组 |
| [`src/test/main-timeline-compaction.test.ts`](../../src/test/main-timeline-compaction.test.ts) | 验证：压缩后主聊天时间线 | 测试组 |
| [`src/test/maintenance-durable-bootstrap.test.ts`](../../src/test/maintenance-durable-bootstrap.test.ts) | 验证：耐久标记自举（外部日志 / 迁移库形态） | 测试组 |
| [`src/test/maintenance-idle-gate.test.ts`](../../src/test/maintenance-idle-gate.test.ts) | 验证：维护空闲闸：忙的时候绝不开跑 ✓ | 测试组 |
| [`src/test/maintenance-mirror-budget.test.ts`](../../src/test/maintenance-mirror-budget.test.ts) | 验证：第 142 波：维护自检等待预算随会话数伸缩 | 测试组 |
| [`src/test/maintenance-rust-mode.test.ts`](../../src/test/maintenance-rust-mode.test.ts) | 验证：启动维护 —— rust 模式（本进程唯一形态）下必须照常执行 | 测试组 |
| [`src/test/maintenance-session-caps.test.ts`](../../src/test/maintenance-session-caps.test.ts) | 验证：索引裁剪（2026-12 重写）：超大会话 不再跳过 ，也不整会话载入 | 测试组 |
| [`src/test/manual-compact-notes.test.ts`](../../src/test/manual-compact-notes.test.ts) | 验证：COMPACT-NOTES：手动压缩把会话笔记拼进 marker | 测试组 |
| [`src/test/market-signature.test.ts`](../../src/test/market-signature.test.ts) | 验证：MARKET-SIG | 测试组 |
| [`src/test/mcp-config-lazy-read.test.ts`](../../src/test/mcp-config-lazy-read.test.ts) | 验证：MCP 配置读取：空读不许被永久缓存（第 182 波） | 测试组 |
| [`src/test/mcp-config-write-merge.test.ts`](../../src/test/mcp-config-write-merge.test.ts) | 验证：MCP 配置写入：唯一写入方 + 写前重读（第 184 波 F1） | 测试组 |
| [`src/test/mcp-connect-all-progress.test.tsx`](../../src/test/mcp-connect-all-progress.test.tsx) | 验证：MCP 全部连接：并发 + 逐条（协议层，真 MCPRegistry/MCPClient） | 测试组 |
| [`src/test/mcp-connection-honesty.test.ts`](../../src/test/mcp-connection-honesty.test.ts) | 验证：MCP 连接诚实性 | 测试组 |
| [`src/test/mcp-cost.test.ts`](../../src/test/mcp-cost.test.ts) | 验证：MCP servers — codem-mcp-servers key | 测试组 |
| [`src/test/mcp-lifecycle-race.test.ts`](../../src/test/mcp-lifecycle-race.test.ts) | 验证：MCP 连接生命周期竞态（第 181 波） | 测试组 |
| [`src/test/mcp-marketplace-lock.test.tsx`](../../src/test/mcp-marketplace-lock.test.tsx) | 验证：MCP 服务器目录：连接口 1 —— 关闭按钮必须能按名字找到并点中 | 测试组 |
| [`src/test/mcp-marketplace.test.ts`](../../src/test/mcp-marketplace.test.ts) | 验证：P3-22: MCP Marketplace Catalog | 测试组 |
| [`src/test/mcp-resources.test.ts`](../../src/test/mcp-resources.test.ts) | 验证：第 183 波 · MCP resources（MCPR） | 测试组 |
| [`src/test/memory-approval-quick-toggle.test.ts`](../../src/test/memory-approval-quick-toggle.test.ts) | 验证：MEM-QUICK 一键关闭项目级审批 | 测试组 |
| [`src/test/memory-approve-scope-batch.test.ts`](../../src/test/memory-approve-scope-batch.test.ts) | 验证：MEM-APPROVE-SCOPE：自动提取按条目判作用域（对话级默认直接生效） | 测试组 |
| [`src/test/memory-audit-228.test.ts`](../../src/test/memory-audit-228.test.ts) | 验证：MA：记忆审计修复（第 228 波） | 测试组 |
| [`src/test/memory-audit-228b.test.ts`](../../src/test/memory-audit-228b.test.ts) | 验证：MA（第二批）：记忆的边界与诚实 | 测试组 |
| [`src/test/memory-boot-order.test.ts`](../../src/test/memory-boot-order.test.ts) | 验证：启动顺序：记忆读盘必须看得见存储端口 | 测试组 |
| [`src/test/memory-c08-panel.test.tsx`](../../src/test/memory-c08-panel.test.tsx) | 验证：C08-PANEL：记忆面板只读展示有效期 / 置信度 / 冲突 | 测试组 |
| [`src/test/memory-checkup-ctx-behavior.test.tsx`](../../src/test/memory-checkup-ctx-behavior.test.tsx) | 验证：MEM-CHECK-5a-行为：页签把「当前项目 + 当前对话」传进体检视图 | 测试组 |
| [`src/test/memory-checkup-ctx-props.test.tsx`](../../src/test/memory-checkup-ctx-props.test.tsx) | 验证：MEM-CHECK-5a-ctx-props：传给体检视图的 ctx 就是当前这一对 | 测试组 |
| [`src/test/memory-checkup.test.tsx`](../../src/test/memory-checkup.test.tsx) | 验证：MEM-CHECK-1：三级分组正确，且项目名/对话标题被解析出来 | 测试组 |
| [`src/test/memory-concurrent-merge.test.ts`](../../src/test/memory-concurrent-merge.test.ts) | 验证：MEM-SYNC：多客户端并发写（读-改-写 + 版本合并） | 测试组 |
| [`src/test/memory-consolidation-undo.test.ts`](../../src/test/memory-consolidation-undo.test.ts) | 验证：CONS-1：manual/pending 不动；auto 只归档；可逐条撤销 | 测试组 |
| [`src/test/memory-dedup.test.ts`](../../src/test/memory-dedup.test.ts) | 验证：MEM-DEDUP：写入前查重（换了个说法也必须挡住） | 测试组 |
| [`src/test/memory-demoted-signal.test.tsx`](../../src/test/memory-demoted-signal.test.tsx) | 验证：MEM-DEMOTE：本会话被自动降级的条目必须有可见信号 | 测试组 |
| [`src/test/memory-duplicate-scale.test.ts`](../../src/test/memory-duplicate-scale.test.ts) | 验证：相似重复分组：成本有界且结果不变 | 测试组 |
| [`src/test/memory-extract-cursor-batch.test.ts`](../../src/test/memory-extract-cursor-batch.test.ts) | 验证：MEM-EXTRACT-CURSOR：最后已提取的消息 id + epoch/segmentSeq（持久化，兼容旧数字） | 测试组 |
| [`src/test/memory-extract-e2e-recall.test.ts`](../../src/test/memory-extract-e2e-recall.test.ts) | 验证：MEM-EXTRACT-1（端到端）：3 次压缩后，第 2 轮的事实仍能写入并被 memory_search / memory_read 召回 | 测试组 |
| [`src/test/memory-extract-singleflight-reload.test.ts`](../../src/test/memory-extract-singleflight-reload.test.ts) | 验证：MEM-EXTRACT-2：同一会话的提取单飞（并发触发只跑一次） | 测试组 |
| [`src/test/memory-extract-tier-budget.test.ts`](../../src/test/memory-extract-tier-budget.test.ts) | 验证：MEM-EXTRACT-TIER：预算紧张时按 Human &gt; Final &gt; Agent &gt; Commentary &gt; Context &gt; Tool 取样 | 测试组 |
| [`src/test/memory-graph-c08.test.ts`](../../src/test/memory-graph-c08.test.ts) | 验证：C08 可验证 Memory Graph | 测试组 |
| [`src/test/memory-history-acceptance-gaps.test.ts`](../../src/test/memory-history-acceptance-gaps.test.ts) | 验证：MEM-IDX-1 / MEM-RANK-1：30 条时，旧的高 usage 条目仍进索引 | 测试组 |
| [`src/test/memory-index-cache.test.ts`](../../src/test/memory-index-cache.test.ts) | 验证：MEM-IDX：跨启动索引缓存 | 测试组 |
| [`src/test/memory-legacy-idmap-shape.test.ts`](../../src/test/memory-legacy-idmap-shape.test.ts) | 验证：LEGACY-SHAPE-1：id-keyed 裸映射是 合法容器 （修复前被拒） | 测试组 |
| [`src/test/memory-link-scope.test.ts`](../../src/test/memory-link-scope.test.ts) | 验证：记忆链接：作用域隔离 | 测试组 |
| [`src/test/memory-load-visibility.test.ts`](../../src/test/memory-load-visibility.test.ts) | 验证：MEM-LOAD-QUIET：启动期的暂时性失败不许弹用户可见错误 | 测试组 |
| [`src/test/memory-migration-guards.test.ts`](../../src/test/memory-migration-guards.test.ts) | 验证：MIG-GUARD：读失败/格式不认识 ⇒ 不迁移、不写标记、不覆盖 | 测试组 |
| [`src/test/memory-other-projects-pending.test.tsx`](../../src/test/memory-other-projects-pending.test.tsx) | 验证：MEM-OTHER-PENDING：本处 0 条、别处还有 —— 一行如实读数 | 测试组 |
| [`src/test/memory-p0-safety-gaps.test.ts`](../../src/test/memory-p0-safety-gaps.test.ts) | 验证：MEM-AUTH-1：manual 权威 / auto 未经确认（24 §P0-1 安全项） | 测试组 |
| [`src/test/memory-p2-cross-scope-panel.test.tsx`](../../src/test/memory-p2-cross-scope-panel.test.tsx) | 验证：任务 B：记忆面板的跨项目搜索入口（只读） | 测试组 |
| [`src/test/memory-p2-cross-scope.test.ts`](../../src/test/memory-p2-cross-scope.test.ts) | 验证：P2-A：跨会话 / 跨项目检索（显式 opt-in） | 测试组 |
| [`src/test/memory-p2-hybrid-search.test.ts`](../../src/test/memory-p2-hybrid-search.test.ts) | 验证：任务 A：混合检索（可选 embedding 重排，默认关闭） | 测试组 |
| [`src/test/memory-p2-observability.test.ts`](../../src/test/memory-p2-observability.test.ts) | 验证：P2-B：可观测指标（服务 API） | 测试组 |
| [`src/test/memory-panel-layout.test.tsx`](../../src/test/memory-panel-layout.test.tsx) | 验证：记忆面板布局回归：按钮组必须一行排开、落在标题栏里 | 测试组 |
| [`src/test/memory-payload-guards.test.ts`](../../src/test/memory-payload-guards.test.ts) | 验证：MEM-BYTES：记忆镜像必须有自己的字节预算（O-36） | 测试组 |
| [`src/test/memory-pending-backlog.test.ts`](../../src/test/memory-pending-backlog.test.ts) | 验证：MEMP：待批准积压上限（速率上限治不了存量） | 测试组 |
| [`src/test/memory-pending-badge.test.tsx`](../../src/test/memory-pending-badge.test.tsx) | 验证：MEM-BADGE：自动记忆的「待批准」必须在外壳上看得见（离开面板也看得见） | 测试组 |
| [`src/test/memory-pending-batch.test.tsx`](../../src/test/memory-pending-batch.test.tsx) | 验证：MEM-BATCH-UI：待批准区的勾选 + 批量同意/拒绝（含全选） | 测试组 |
| [`src/test/memory-pending-detail.test.tsx`](../../src/test/memory-pending-detail.test.tsx) | 验证：MEM-APPROVE-DETAIL：待批准区双击展开详细信息（第 226 波） | 测试组 |
| [`src/test/memory-pending-scroll.test.tsx`](../../src/test/memory-pending-scroll.test.tsx) | 验证：MPS-231 待批准列表必须能滚（用户实报：11 条只看得到 7 条） | 测试组 |
| [`src/test/memory-placement-boundary.test.ts`](../../src/test/memory-placement-boundary.test.ts) | 验证：MEM-PLACE：记忆留在系统提示，按易变性两分 + 显式缓存边界 | 测试组 |
| [`src/test/memory-placement-overhead.test.ts`](../../src/test/memory-placement-overhead.test.ts) | 验证：MEM-PLACE-25：技能 / MCP / deferred 提示不许顶掉稳定前缀（O-49） | 测试组 |
| [`src/test/memory-project-id-paths.test.ts`](../../src/test/memory-project-id-paths.test.ts) | 验证：O-46：项目身份在 executor / 后台路径上必须来自 session → project 登记表 | 测试组 |
| [`src/test/memory-redact-shape.test.ts`](../../src/test/memory-redact-shape.test.ts) | 验证：REDACT：脱敏不许改写路径/ID 片段（记忆写入口的反向判据） | 测试组 |
| [`src/test/memory-rejection.test.ts`](../../src/test/memory-rejection.test.ts) | 验证：MEM-REJECT：已拒绝记录 | 测试组 |
| [`src/test/memory-retrieval.test.ts`](../../src/test/memory-retrieval.test.ts) | 验证：memory_search / memory_read（P0-1） | 测试组 |
| [`src/test/memory-scope-trust.test.ts`](../../src/test/memory-scope-trust.test.ts) | 验证：MEM-SCOPE：三级作用域各自真的按维度过滤 | 测试组 |
| [`src/test/memory-ui1-truncation.test.tsx`](../../src/test/memory-ui1-truncation.test.tsx) | 验证：UI-1：长记忆条目的截断原因 + 查看全文 | 测试组 |
| [`src/test/memory-unslop-v2.test.tsx`](../../src/test/memory-unslop-v2.test.tsx) | 验证：MEMORY-UNSLOP：3 个主指标 + 详情 + 批次主文本 | 测试组 |
| [`src/test/memory-vector-persistence.test.ts`](../../src/test/memory-vector-persistence.test.ts) | 验证：MEM-VEC：向量持久化 / 检索（跨重启） | 测试组 |
| [`src/test/memory-window-architecture.test.ts`](../../src/test/memory-window-architecture.test.ts) | 验证：MEM-WIN：大会话内存窗口的静态闸门 | 测试组 |
| [`src/test/memory-write-amplification.test.ts`](../../src/test/memory-write-amplification.test.ts) | 验证：MEM-IPC：记忆整份写的放大倍数（O-52 的量化与决策） | 测试组 |
| [`src/test/mention-menu-portal.test.tsx`](../../src/test/mention-menu-portal.test.tsx) | 验证：@ 提及候选 Portal 化（第 232 波） | 测试组 |
| [`src/test/message-attachments-read.test.ts`](../../src/test/message-attachments-read.test.ts) | 验证：消息附件的读路径（与 message_feedback 同类） | 测试组 |
| [`src/test/message-durable-verified.test.ts`](../../src/test/message-durable-verified.test.ts) | 验证：耐久标记的摘要核验（整会话 · 一条 SQL） | 测试组 |
| [`src/test/message-empty-reasoning-pin.test.ts`](../../src/test/message-empty-reasoning-pin.test.ts) | 验证：GAP：空正文 + 有 reasoning 的助手行必须被钉住 | 测试组 |
| [`src/test/message-hidden-flag-consensus.test.ts`](../../src/test/message-hidden-flag-consensus.test.ts) | 验证：S2-A: 镜像未加载时，日志里 | 用例 |
| [`src/test/message-index-cutover.test.ts`](../../src/test/message-index-cutover.test.ts) | 验证：消息索引写分流 | 测试组 |
| [`src/test/message-index-port-binding.test.ts`](../../src/test/message-index-port-binding.test.ts) | 验证：INDEX-CALL-1：索引写穿必须带着端口对象调用 | 测试组 |
| [`src/test/message-link-open.test.ts`](../../src/test/message-link-open.test.ts) | 验证：消息链接 · 外部 URL 必须真的打开 | 测试组 |
| [`src/test/message-mirror-budget.test.ts`](../../src/test/message-mirror-budget.test.ts) | 验证：消息镜像内存预算 —— 驻留有界 + LRU 逐出 | 测试组 |
| [`src/test/message-mirror-session-cap.test.ts`](../../src/test/message-mirror-session-cap.test.ts) | 验证：RustMessageMirror 单会话硬上限（2026-12 剩余 P0） | 测试组 |
| [`src/test/message-mirror-truncation-scope.test.ts`](../../src/test/message-mirror-truncation-scope.test.ts) | 验证：消息镜像的截断 按会话 记录（第 184 波存储审计 S3） | 测试组 |
| [`src/test/message-mirror-warmup.test.ts`](../../src/test/message-mirror-warmup.test.ts) | 验证：WARM：会话隐藏状态由 O(1) 计数回答（不再预热整份镜像） | 测试组 |
| [`src/test/message-port-coverage.test.ts`](../../src/test/message-port-coverage.test.ts) | 验证：写路径覆盖（rust 模式） | 测试组 |
| [`src/test/message-rewind-fork.test.ts`](../../src/test/message-rewind-fork.test.ts) | 验证：MessageStorage — Edit &amp; Rewind fork 语义（数据层） | 测试组 |
| [`src/test/message-session-event-fix.test.ts`](../../src/test/message-session-event-fix.test.ts) | 验证：FIXB-1：会话墓碑（删掉的会话不许在索引重建后复活） | 测试组 |
| [`src/test/message-token-cache.test.ts`](../../src/test/message-token-cache.test.ts) | 验证：第 183 波：消息 token 估算的记忆化 | 测试组 |
| [`src/test/message-write-accounting.test.ts`](../../src/test/message-write-accounting.test.ts) | 验证：第 41 波：updateMessage 的成本账（只记不判，目标② 归因用） | 测试组 |
| [`src/test/micro-compact-pressure.test.ts`](../../src/test/micro-compact-pressure.test.ts) | 验证：MICRO-9 默认保留最近 10 条 | 测试组 |
| [`src/test/micro-compact.test.ts`](../../src/test/micro-compact.test.ts) | 验证：P0-3: Micro-compact | 测试组 |
| [`src/test/migrate-guard.test.ts`](../../src/test/migrate-guard.test.ts) | 验证：自动迁移的守卫 | 测试组 |
| [`src/test/migration-edge.test.ts`](../../src/test/migration-edge.test.ts) | 验证：迁移边界测试 — 幂等性和混合数据源 | 测试组 |
| [`src/test/migration.test.ts`](../../src/test/migration.test.ts) | 验证：Migration — 旧 mimo- key 自动迁移到 codem- key | 测试组 |
| [`src/test/mimo-auth-missing-file.test.ts`](../../src/test/mimo-auth-missing-file.test.ts) | 验证：MiMoAuth：auth.json 缺失是正常态（未登录 MiMo 账号） | 测试组 |
| [`src/test/min-hit-area.test.ts`](../../src/test/min-hit-area.test.ts) | 验证：命中区下限（第 94 轮） | 测试组 |
| [`src/test/mirror-byte-budget.test.ts`](../../src/test/mirror-byte-budget.test.ts) | 验证：第 137 波：镜像预算必须含字节口径（防渲染进程 OOM） | 测试组 |
| [`src/test/mirror-single-session.test.ts`](../../src/test/mirror-single-session.test.ts) | 验证：第 138 波（S2）：只驻留当前活跃会话 | 测试组 |
| [`src/test/model-catalog.test.ts`](../../src/test/model-catalog.test.ts) | 验证：内置模型目录 — 与服务器列表的并集 | 测试组 |
| [`src/test/model-menu-groups.test.ts`](../../src/test/model-menu-groups.test.ts) | 验证：P1-2 模型来源分组 | 测试组 |
| [`src/test/model-modality-label.test.ts`](../../src/test/model-modality-label.test.ts) | 验证：MODALITY-UNIFY 统一模态文案 | 测试组 |
| [`src/test/model-output-limit.test.ts`](../../src/test/model-output-limit.test.ts) | 验证：输出上限：默认不限制、显式才发送 | 测试组 |
| [`src/test/model-profile-providers.test.ts`](../../src/test/model-profile-providers.test.ts) | 验证：方案面板的 provider/模型列表 | 测试组 |
| [`src/test/model-profile-slot-target.test.ts`](../../src/test/model-profile-slot-target.test.ts) | 验证：模型档案：编辑槽位必须打到被编辑的那个档案 | 测试组 |
| [`src/test/model-selection-provider-precedence.test.ts`](../../src/test/model-selection-provider-precedence.test.ts) | 验证：PROVIDER-PRECEDENCE：显式 provider 优先（真机 CORS 缺陷的根因） | 测试组 |
| [`src/test/model-vision-capability.test.ts`](../../src/test/model-vision-capability.test.ts) | 验证：VISION-1 能力判定（唯一真源） | 测试组 |
| [`src/test/monopoly-start-chain.test.ts`](../../src/test/monopoly-start-chain.test.ts) | 验证：大富翁启动链（GameView：开始 → 选角色 → 确认） | 测试组 |
| [`src/test/motion-tokens.test.ts`](../../src/test/motion-tokens.test.ts) | 验证：MOTION 动效令牌 | 测试组 |
| [`src/test/multimodal-intent-detection.test.ts`](../../src/test/multimodal-intent-detection.test.ts) | 验证：多模态自然语言意图检测 | 测试组 |
| [`src/test/multimodal.test.ts`](../../src/test/multimodal.test.ts) | 验证：多模态模块 | 测试组 |
| [`src/test/mutation-artifacts.test.ts`](../../src/test/mutation-artifacts.test.ts) | 验证：MUTATE-ARTIFACT-1：变异脚本 + 结果必须落进仓库并可复核 | 测试组 |
| [`src/test/narrow-containers.test.ts`](../../src/test/narrow-containers.test.ts) | 验证：NARROW-1: 窄档 IN/OUT 段改成竖排（宽档仍是横排） | 用例 |
| [`src/test/native-confirm-dialog.test.ts`](../../src/test/native-confirm-dialog.test.ts) | 验证：原生确认框：必须真的问、答案必须真的等（第 72 轮） | 测试组 |
| [`src/test/nav-pins.test.ts`](../../src/test/nav-pins.test.ts) | 验证：nav-pins — 消息精选 pin | 测试组 |
| [`src/test/no-bom.test.ts`](../../src/test/no-bom.test.ts) | 验证：BOM-1 文本文件不许带 BOM | 测试组 |
| [`src/test/no-console-window.test.ts`](../../src/test/no-console-window.test.ts) | 验证：NO-CONSOLE：spawn 不许弹控制台窗口（第 214 波） | 测试组 |
| [`src/test/no-eval-gate-strictness.test.ts`](../../src/test/no-eval-gate-strictness.test.ts) | 验证：第 124 波：无 eval 门禁必须抓住全部等价物 | 测试组 |
| [`src/test/no-node-fs-in-llm.test.ts`](../../src/test/no-node-fs-in-llm.test.ts) | 验证：第 114 波：前端可达代码不许把 node:fs 当真（它是桩，真机静默失效） | 测试组 |
| [`src/test/no-sync-mirror-reads.test.ts`](../../src/test/no-sync-mirror-reads.test.ts) | 验证：第 144 波：数据层以外不许使用同步整表/整会话读（结构性边界） | 测试组 |
| [`src/test/note-links-order.test.ts`](../../src/test/note-links-order.test.ts) | 验证：笔记双向链接的写入顺序 | 测试组 |
| [`src/test/notebook-chunk-query.test.ts`](../../src/test/notebook-chunk-query.test.ts) | 验证：第 197 波：文本块的按需查询（有界投影，不含 embedding） | 测试组 |
| [`src/test/notebook-chunk-read-after-write.test.ts`](../../src/test/notebook-chunk-read-after-write.test.ts) | 验证：第 207 波：文本块迁移的读后写 | 测试组 |
| [`src/test/o28-assistant-event-wiring.test.ts`](../../src/test/o28-assistant-event-wiring.test.ts) | 验证：O-28：后台/微信回合的助手消息「看得见也有记录」 | 测试组 |
| [`src/test/observation-cache.test.ts`](../../src/test/observation-cache.test.ts) | 验证：OBS-CACHE：只读搜索结果缓存 | 测试组 |
| [`src/test/ollama-provider-stream-shape.test.ts`](../../src/test/ollama-provider-stream-shape.test.ts) | 验证：Ollama provider：工具调用必须落地 + finish_reason 走唯一映射（R1-3/I-6） | 测试组 |
| [`src/test/ollama-provider.test.ts`](../../src/test/ollama-provider.test.ts) | 验证：OllamaProvider | 测试组 |
| [`src/test/output-contract-real-loop.test.ts`](../../src/test/output-contract-real-loop.test.ts) | 验证：第 97 波：真实循环里 outputSchema 的校验不许把成功结果改写成错误 | 测试组 |
| [`src/test/output-parser-json-repair.test.ts`](../../src/test/output-parser-json-repair.test.ts) | 验证：JSON-REPAIR：字符串内部的裸控制字符必须被修好 | 测试组 |
| [`src/test/output-schema-ratchet.test.ts`](../../src/test/output-schema-ratchet.test.ts) | 验证：结果契约采纳率棘轮（只许增长） | 测试组 |
| [`src/test/output-truncation-behavior.test.ts`](../../src/test/output-truncation-behavior.test.ts) | 验证：输出被截断 ⇒ 自动续写（行为） | 测试组 |
| [`src/test/output-truncation-continue.test.ts`](../../src/test/output-truncation-continue.test.ts) | 验证：输出截断 ⇒ 自动续写（第 68 波） | 测试组 |
| [`src/test/overflow-text.test.tsx`](../../src/test/overflow-text.test.tsx) | 验证：OverflowText | 测试组 |
| [`src/test/packaging-bin-layout.test.ts`](../../src/test/packaging-bin-layout.test.ts) | 验证：第 187 波 · 打包布局不变量（探针不许成为 bin target） | 测试组 |
| [`src/test/paged-message-fixture.ts`](../../src/test/paged-message-fixture.ts) | 分页消息读取的 测试夹具 （2026-12 超大会话架构 P3）。 | 文件头 · pageOfFixture |
| [`src/test/pagination-read-state.test.ts`](../../src/test/pagination-read-state.test.ts) | 验证：LM：翻页的「读不到」与「没有更多」必须分开 | 测试组 |
| [`src/test/panel-sidebar-tabs.test.ts`](../../src/test/panel-sidebar-tabs.test.ts) | 验证：PanelSidebar — 标签行布局契约（第 50 波） | 测试组 |
| [`src/test/partial-config-defaults.test.ts`](../../src/test/partial-config-defaults.test.ts) | 验证：部分配置合并：显式 undefined 不许覆盖默认值（T-2） | 测试组 |
| [`src/test/pending-queue-persistence.test.ts`](../../src/test/pending-queue-persistence.test.ts) | 验证：PENDING-PERSIST：待处理队列落库 | 测试组 |
| [`src/test/pending-scope-badge.test.tsx`](../../src/test/pending-scope-badge.test.tsx) | 验证：PENDSCOPE：待批准条目的作用域徽标 | 测试组 |
| [`src/test/permission-custom-rules.test.ts`](../../src/test/permission-custom-rules.test.ts) | 验证：F3.5 自定义权限规则 | 测试组 |
| [`src/test/permission-danger-rules-live.test.ts`](../../src/test/permission-danger-rules-live.test.ts) | 验证：DANGER-15：破坏性命令必须被判 dangerous（ask 模式才会问） | 测试组 |
| [`src/test/permission-presets-view.test.ts`](../../src/test/permission-presets-view.test.ts) | 验证：uiPermissionPresets：从「平行不生效的预设」改成真实视图 | 测试组 |
| [`src/test/permission-semantics.test.tsx`](../../src/test/permission-semantics.test.tsx) | 验证：PRM：权限语义兑现 | 测试组 |
| [`src/test/permissions-service-contract.test.ts`](../../src/test/permissions-service-contract.test.ts) | 验证：ctx.permissions：从「说谎的 API」改成真实能力 | 测试组 |
| [`src/test/persist-advisory-channel.test.ts`](../../src/test/persist-advisory-channel.test.ts) | 验证：「发现 ≠ 失败」通道（第 88 轮） | 测试组 |
| [`src/test/persist-alert-channel.test.ts`](../../src/test/persist-alert-channel.test.ts) | 验证：ALERT：失败提示的常驻通道 | 测试组 |
| [`src/test/persist-alert-details.test.tsx`](../../src/test/persist-alert-details.test.tsx) | 验证：PersistFailureBanner 技术详情 | 测试组 |
| [`src/test/persist-domain-fixes.test.ts`](../../src/test/persist-domain-fixes.test.ts) | 验证：C-1 遥测 flush —— 一条坏行不能毒化整批 | 测试组 |
| [`src/test/persist-failure-mock-parity.test.ts`](../../src/test/persist-failure-mock-parity.test.ts) | 验证：上报通道 mock 三件套（第 90 轮） | 测试组 |
| [`src/test/persist-failure-reporting.test.ts`](../../src/test/persist-failure-reporting.test.ts) | 验证：统一失败上报通道 | 测试组 |
| [`src/test/persona-cards.test.ts`](../../src/test/persona-cards.test.ts) | 验证：persona — 人设卡（B2） | 测试组 |
| [`src/test/pet-error-boundary-wired.test.tsx`](../../src/test/pet-error-boundary-wired.test.tsx) | 验证：宠物窗错误边界（第 108 轮接线） | 测试组 |
| [`src/test/pet-system.test.ts`](../../src/test/pet-system.test.ts) | 验证：宠物系统 | 测试组 |
| [`src/test/phase-b-f-regression.test.ts`](../../src/test/phase-b-f-regression.test.ts) | 验证：Phase B: 工具/技能管理增强 | 测试组 |
| [`src/test/pi-p1-truncated-toolcall-not-executed.test.ts`](../../src/test/pi-p1-truncated-toolcall-not-executed.test.ts) | 验证：Pi P1：截断回复里的工具调用不许执行（fail closed） | 测试组 |
| [`src/test/pi-p2-run-code-permission-parity.test.ts`](../../src/test/pi-p2-run-code-permission-parity.test.ts) | 验证：P2-1: run_code 内的危险 bash 命令必须被拒绝执行 | 测试组 |
| [`src/test/pi-p2b-run-code-unreadable-confirm.test.ts`](../../src/test/pi-p2b-run-code-unreadable-confirm.test.ts) | 验证：run_code / sdk.write：读不到现有的内容 | 测试组 |
| [`src/test/plan-mode-readonly-gate.test.ts`](../../src/test/plan-mode-readonly-gate.test.ts) | 验证：计划模式只读契约（含 shell） | 测试组 |
| [`src/test/plugin-assembly-path.test.ts`](../../src/test/plugin-assembly-path.test.ts) | 验证：YAML 装配清单的平台条件（when） | 测试组 |
| [`src/test/plugin-dependency-graph.test.ts`](../../src/test/plugin-dependency-graph.test.ts) | 验证：插件依赖图与插件管理器 — PLUGIN-001 ~ PLUGIN-050 | 测试组 |
| [`src/test/plugin-disable-impact.test.ts`](../../src/test/plugin-disable-impact.test.ts) | 验证：插件禁用/关闭影响测试 | 测试组 |
| [`src/test/plugin-disable-outcome.test.ts`](../../src/test/plugin-disable-outcome.test.ts) | 验证：doDisable 三态（第 184 波 F5） | 测试组 |
| [`src/test/plugin-manager-list.test.tsx`](../../src/test/plugin-manager-list.test.tsx) | 验证：插件管理：已安装插件用密集列表行 | 测试组 |
| [`src/test/plugin-manager-robustness.test.ts`](../../src/test/plugin-manager-robustness.test.ts) | 验证：PluginManagerService 稳健性 | 测试组 |
| [`src/test/plugin-market-tab.test.tsx`](../../src/test/plugin-market-tab.test.tsx) | 验证：插件市场 Tab | 测试组 |
| [`src/test/plugin-sandbox-session.test.ts`](../../src/test/plugin-sandbox-session.test.ts) | 验证：第 104 波：动态插件走沙箱会话（不依赖 eval） | 测试组 |
| [`src/test/plugin-single-load.test.ts`](../../src/test/plugin-single-load.test.ts) | 验证：PLUGIN-17：单次装配 | 测试组 |
| [`src/test/plugin-toggle-medium.test.ts`](../../src/test/plugin-toggle-medium.test.ts) | 验证：PLUGIN-MEDIUM：插件开关的写入与对账 | 测试组 |
| [`src/test/plugin-tool-wiring.test.ts`](../../src/test/plugin-tool-wiring.test.ts) | 验证：第 104 波：动态插件工具的接线 | 测试组 |
| [`src/test/plugin-ui-state-refresh.test.tsx`](../../src/test/plugin-ui-state-refresh.test.tsx) | 验证：PLUGIN-UI：插件开关的界面状态必须跟得上真实状态 | 测试组 |
| [`src/test/port-retry-policy.test.ts`](../../src/test/port-retry-policy.test.ts) | 验证：错误重试策略：线协议的 retryable 优先 | 测试组 |
| [`src/test/portable-node.test.ts`](../../src/test/portable-node.test.ts) | 验证：PORTABLE-NODE：便携版 Node 的下载契约 | 测试组 |
| [`src/test/powershell-danger-gate.test.ts`](../../src/test/powershell-danger-gate.test.ts) | 验证：PowerShell 危险命令必须被识别 | 测试组 |
| [`src/test/ppt-export-pptx.test.ts`](../../src/test/ppt-export-pptx.test.ts) | 验证：buildPptxFromImages — 真实 PPTX (OOXML) 打包 | 测试组 |
| [`src/test/ppt-generator.test.ts`](../../src/test/ppt-generator.test.ts) | 验证：PPT 内容生成（第 103 轮） | 测试组 |
| [`src/test/ppt-skill-registry-glob.test.ts`](../../src/test/ppt-skill-registry-glob.test.ts) | 验证：PPT-GLOB-1 技能收集 | 测试组 |
| [`src/test/pptx-import-fixture.test.ts`](../../src/test/pptx-import-fixture.test.ts) | 验证：PPTX 导入：第三方 deck 夹具（第 99 轮） | 测试组 |
| [`src/test/pre-call-snapshot.test.ts`](../../src/test/pre-call-snapshot.test.ts) | 验证：PRECALL：快照前置判定 | 测试组 |
| [`src/test/prefix-freeze.test.ts`](../../src/test/prefix-freeze.test.ts) | 验证：prefix freeze：窗口标识 | 测试组 |
| [`src/test/present-tool.test.ts`](../../src/test/present-tool.test.ts) | 验证：PRESENT-1：输入归一与去重 | 测试组 |
| [`src/test/press-layer-host.test.ts`](../../src/test/press-layer-host.test.ts) | 验证：浮层宿主与按压反馈的契约 | 测试组 |
| [`src/test/preview-shot-syntax.test.ts`](../../src/test/preview-shot-syntax.test.ts) | 验证：探针脚本的语法门禁（第 83 轮） | 测试组 |
| [`src/test/project-deletion.test.ts`](../../src/test/project-deletion.test.ts) | 验证：项目删除不依赖 localStorage | 测试组 |
| [`src/test/project-guide-freshness.test.ts`](../../src/test/project-guide-freshness.test.ts) | 验证：当前接手文档的新鲜度门禁 | 测试组 |
| [`src/test/project-report-tool.test.ts`](../../src/test/project-report-tool.test.ts) | 验证：project_report 工具 | 测试组 |
| [`src/test/prompt-cache-breakpoints.test.ts`](../../src/test/prompt-cache-breakpoints.test.ts) | 验证：PC：Anthropic 提示缓存断点（cache_control） | 测试组 |
| [`src/test/prompt-cache-observability.test.ts`](../../src/test/prompt-cache-observability.test.ts) | 验证：PROMPT-CACHE-1：服务端前缀缓存读数必须可复核（O-48） | 测试组 |
| [`src/test/prompt-debugger-memory.test.tsx`](../../src/test/prompt-debugger-memory.test.tsx) | 验证：DBG-MEM-1：提示词调试器与真实发送同形（含记忆段与缓存边界） | 测试组 |
| [`src/test/prompt-root-cause-verification.test.ts`](../../src/test/prompt-root-cause-verification.test.ts) | 验证：第 107 波：根因修复与验证覆盖面的提示词要求 | 测试组 |
| [`src/test/prompt-section-survival.test.ts`](../../src/test/prompt-section-survival.test.ts) | 验证：PROMPT-SURVIVAL：系统提示段落每轮重建 | 测试组 |
| [`src/test/provider-audit.test.ts`](../../src/test/provider-audit.test.ts) | 验证：provider-audit：剥注释 / 字符串里的 provide 不算 | 测试组 |
| [`src/test/provider-honesty-86.test.ts`](../../src/test/provider-honesty-86.test.ts) | 验证：运行时钩子（插件注册）真的能用 | 测试组 |
| [`src/test/provider-stream-cleanup.test.ts`](../../src/test/provider-stream-cleanup.test.ts) | 验证：stream() 尾部清理（P2-1） | 测试组 |
| [`src/test/provider-stream-timing.test.ts`](../../src/test/provider-stream-timing.test.ts) | 验证：流式时间归属的格式化（第 48 波 ✓） | 测试组 |
| [`src/test/quit-finalize.test.ts`](../../src/test/quit-finalize.test.ts) | 验证：退出收尾必须真的执行（finalizeBeforeQuit） | 测试组 |
| [`src/test/r3-snapshot-tests.ts`](../../src/test/r3-snapshot-tests.ts) | R3-4.1: Snapshot Test Layer + Real-API E2E Test Layer | 文件头 · SnapshotTest |
| [`src/test/reachability-gate.test.ts`](../../src/test/reachability-gate.test.ts) | 验证：可达性门禁：写了但没接线的代码必须被拦住（第 109 轮） | 测试组 |
| [`src/test/read-failure-vs-empty.test.ts`](../../src/test/read-failure-vs-empty.test.ts) | 验证：READFAIL： | 测试组 |
| [`src/test/read-line-numbers.test.ts`](../../src/test/read-line-numbers.test.ts) | 验证：第 113 波：读取带行号 + 编辑容错 | 测试组 |
| [`src/test/read-only-db.test.ts`](../../src/test/read-only-db.test.ts) | 验证：RODB-231 只读钻取不许动真库（含 -shm 的 mtime） | 测试组 |
| [`src/test/read-side-sandbox-callsites.test.ts`](../../src/test/read-side-sandbox-callsites.test.ts) | 验证：R1-4：读侧沙箱（lsp / seam / canonicalize） | 测试组 |
| [`src/test/reasoning-effort.test.ts`](../../src/test/reasoning-effort.test.ts) | 验证：第 184 波 · 思考档位（G10） | 测试组 |
| [`src/test/reasoning-row-dsh.test.tsx`](../../src/test/reasoning-row-dsh.test.tsx) | 验证：ReasoningRow DSH 单行 | 测试组 |
| [`src/test/record-integrity-junction-leak.test.ts`](../../src/test/record-integrity-junction-leak.test.ts) | 验证：第 113 波：污染判定必须看得见 junction 逃逸 | 测试组 |
| [`src/test/recovery-keys.test.ts`](../../src/test/recovery-keys.test.ts) | 验证：Recovery 数据 — codem-recovery 前缀 | 测试组 |
| [`src/test/recovery-restore.test.ts`](../../src/test/recovery-restore.test.ts) | 验证：损坏恢复：抢救出来的项目归属必须还原（REC） | 测试组 |
| [`src/test/recovery-settings-restore.test.ts`](../../src/test/recovery-settings-restore.test.ts) | 验证：SET-RESTORE：损坏恢复后的设置写回策略 | 测试组 |
| [`src/test/red-fingerprint.test.ts`](../../src/test/red-fingerprint.test.ts) | 验证：RED-FINGERPRINT：同一组红 + 没有写文件 | 测试组 |
| [`src/test/red-test-at-completion.test.ts`](../../src/test/red-test-at-completion.test.ts) | 验证：第 108 波：红测试收尾守卫（真实循环行为） | 测试组 |
| [`src/test/red-test-nudge-text.test.ts`](../../src/test/red-test-nudge-text.test.ts) | 验证：收尾红测试提醒：只钉插值与结构（措辞类判据已按指令撤下 ✗） | 测试组 |
| [`src/test/refactor-prompt-to-data.test.ts`](../../src/test/refactor-prompt-to-data.test.ts) | 验证：A. 编码规则替代完整性（P0 / P0+） | 测试组 |
| [`src/test/regex-unicode-safety.test.ts`](../../src/test/regex-unicode-safety.test.ts) | 验证：正则 Unicode 安全（第 98 轮新增） | 测试组 |
| [`src/test/registry-execute-value-passthrough.test.ts`](../../src/test/registry-execute-value-passthrough.test.ts) | 验证：第 185 波 T5：registry 入口的结果形状与 agentic-loop 同形 | 测试组 |
| [`src/test/regression-agent-registry.test.ts`](../../src/test/regression-agent-registry.test.ts) | 验证：AgentRegistry 持久化回归 | 测试组 |
| [`src/test/regression-coding-cross-impact.test.ts`](../../src/test/regression-coding-cross-impact.test.ts) | 验证：交叉影响：LoopEvent 联合类型完整性 | 测试组 |
| [`src/test/regression-coding-p0.test.ts`](../../src/test/regression-coding-p0.test.ts) | 验证：P0-2: FileChangeTracker — 文件变更追踪 | 测试组 |
| [`src/test/regression-coding-p1.test.ts`](../../src/test/regression-coding-p1.test.ts) | 验证：P1-4: FileChangesList + DiffViewer 集成 | 测试组 |
| [`src/test/regression-coding-p2.test.ts`](../../src/test/regression-coding-p2.test.ts) | 验证：P2-9: Browser Panel — 浏览器面板 | 测试组 |
| [`src/test/regression-git-branch-merge.test.ts`](../../src/test/regression-git-branch-merge.test.ts) | 验证：Git 分支选择器合并：标题栏 → 右侧栏 Git 面板 | 测试组 |
| [`src/test/regression-git-worktree-env.test.ts`](../../src/test/regression-git-worktree-env.test.ts) | 验证：Git/Worktree/环境配置对核心链路影响 | 测试组 |
| [`src/test/regression-heartbeat.test.ts`](../../src/test/regression-heartbeat.test.ts) | 验证：HeartbeatManager 配置回归 | 测试组 |
| [`src/test/regression-knowledge-full.test.ts`](../../src/test/regression-knowledge-full.test.ts) | 验证：知识管理 — 笔记 CRUD 与版本历史 | 测试组 |
| [`src/test/regression-message-chain.test.ts`](../../src/test/regression-message-chain.test.ts) | 验证：消息链路与存储完整性 | 测试组 |
| [`src/test/regression-p0-p4-full.test.ts`](../../src/test/regression-p0-p4-full.test.ts) | 验证：P0 滚动/UX — 组件导入与 Store 状态 | 测试组 |
| [`src/test/regression-prompt-builder.test.ts`](../../src/test/regression-prompt-builder.test.ts) | 验证：系统提示词构建回归 | 测试组 |
| [`src/test/regression-retry.test.ts`](../../src/test/regression-retry.test.ts) | 验证：RetryExecutor 配置回归 | 测试组 |
| [`src/test/regression-session-recovery.test.ts`](../../src/test/regression-session-recovery.test.ts) | 验证：会话恢复与多层恢复回归 | 测试组 |
| [`src/test/regression-settings-keys.test.ts`](../../src/test/regression-settings-keys.test.ts) | 验证：新增设置键不冲突 | 测试组 |
| [`src/test/regression-tool-permission.test.ts`](../../src/test/regression-tool-permission.test.ts) | 验证：工具调用与权限回归 | 测试组 |
| [`src/test/remote-approval-wiring.test.ts`](../../src/test/remote-approval-wiring.test.ts) | 验证：远端审批接线 | 测试组 |
| [`src/test/remote-engine-core.test.ts`](../../src/test/remote-engine-core.test.ts) | 验证：桌面引擎桥 — 纯逻辑 | 测试组 |
| [`src/test/remote-gateway-approval.test.ts`](../../src/test/remote-gateway-approval.test.ts) | 验证：网关审批（M2） | 测试组 |
| [`src/test/remote-gateway-card.test.tsx`](../../src/test/remote-gateway-card.test.tsx) | 验证：GW-CARD-1 启停与配对码 | 测试组 |
| [`src/test/remote-gateway-changes.test.ts`](../../src/test/remote-gateway-changes.test.ts) | 验证：GWC-1 能力表与两条方法 | 测试组 |
| [`src/test/remote-gateway-events-wiring.test.ts`](../../src/test/remote-gateway-events-wiring.test.ts) | 验证：网关事件接线（M2） | 测试组 |
| [`src/test/remote-gateway-skeleton.test.ts`](../../src/test/remote-gateway-skeleton.test.ts) | 验证：PC 桌面远程网关 M1（ADR-0005） | 测试组 |
| [`src/test/remote-gateway-workspace.test.ts`](../../src/test/remote-gateway-workspace.test.ts) | 验证：GW-F1 能力表含只读文件面 + 变更面 | 测试组 |
| [`src/test/remote-gateway-write-wiring.test.ts`](../../src/test/remote-gateway-write-wiring.test.ts) | 验证：网关写路径接线 | 测试组 |
| [`src/test/remote-gateway-write.test.ts`](../../src/test/remote-gateway-write.test.ts) | 验证：网关写路径第一批（M2） | 测试组 |
| [`src/test/remote-pairing-single-source.test.ts`](../../src/test/remote-pairing-single-source.test.ts) | 验证：配对单一来源 | 测试组 |
| [`src/test/remote-selections.test.ts`](../../src/test/remote-selections.test.ts) | 验证：远端选择与权限档 | 测试组 |
| [`src/test/removed-free-model-plugin.test.ts`](../../src/test/removed-free-model-plugin.test.ts) | 验证：Our Free Model 移除后的升级清理 | 测试组 |
| [`src/test/renderer-evidence.test.ts`](../../src/test/renderer-evidence.test.ts) | 验证：渲染侧崩溃取证 | 测试组 |
| [`src/test/renderer-leaks-b.test.ts`](../../src/test/renderer-leaks-b.test.ts) | 验证：RL-1 CicdPanel 请求竞态与重复 POST（P2-8） | 测试组 |
| [`src/test/renderer-robustness-a.test.tsx`](../../src/test/renderer-robustness-a.test.tsx) | 验证：P0-3 FileEditor 切换文件不得把 A 的正文写进 B | 测试组 |
| [`src/test/renderer-robustness-b.test.ts`](../../src/test/renderer-robustness-b.test.ts) | 验证：RB-1 SlotBridge 槽位错误边界：可重试 / 可降级 / 如实上报（P1-2） | 测试组 |
| [`src/test/renderer-standin-guards.test.ts`](../../src/test/renderer-standin-guards.test.ts) | 验证：第 122 轮 · 浏览器桩陷阱 | 测试组 |
| [`src/test/replay-adapter.test.ts`](../../src/test/replay-adapter.test.ts) | 验证：S0-4: Replay Adapter | 测试组 |
| [`src/test/replay-validation.test.ts`](../../src/test/replay-validation.test.ts) | 验证：RV：事件回放结构自检（该报的报） | 测试组 |
| [`src/test/report-site-classification.test.ts`](../../src/test/report-site-classification.test.ts) | 验证：上报点分诊闸门（第 90 轮） | 测试组 |
| [`src/test/repro-bash-abort.test.ts`](../../src/test/repro-bash-abort.test.ts) | 验证：bash 工具外部取消（abort） | 测试组 |
| [`src/test/repro-exec-timeout.test.ts`](../../src/test/repro-exec-timeout.test.ts) | 验证：execute_command timeout 透传（防僵尸进程） | 测试组 |
| [`src/test/repro-input-history-wrap-guard.test.ts`](../../src/test/repro-input-history-wrap-guard.test.ts) | 验证：InputArea browseHistory multi-line guard | 测试组 |
| [`src/test/repro-jsx-classname.test.ts`](../../src/test/repro-jsx-classname.test.ts) | 验证：JSX className 运算符优先级（无裸拼接比较） | 测试组 |
| [`src/test/repro-large-session-db.test.ts`](../../src/test/repro-large-session-db.test.ts) | 验证：大数据量会话：大 payload 在渲染侧写入链上不崩、不截断 | 测试组 |
| [`src/test/repro-memory-regex.test.ts`](../../src/test/repro-memory-regex.test.ts) | 验证：memory.search: 查询含正则元字符不应抛错 | 测试组 |
| [`src/test/repro-ps-command.test.ts`](../../src/test/repro-ps-command.test.ts) | 验证：ps-command: PowerShell 安全转义 | 测试组 |
| [`src/test/repro-reasoning-roundtrip.test.ts`](../../src/test/repro-reasoning-roundtrip.test.ts) | 验证：DeepSeek thinking mode: reasoning_content 必须回传 API | 测试组 |
| [`src/test/repro-redact.test.ts`](../../src/test/repro-redact.test.ts) | 验证：provider API 错误脱敏 | 测试组 |
| [`src/test/repro-security-mode-ctx.test.ts`](../../src/test/repro-security-mode-ctx.test.ts) | 验证：复现：完整 Cordis ctx 委托路径 securityMode | 测试组 |
| [`src/test/repro-security-mode-db-reset.test.ts`](../../src/test/repro-security-mode-db-reset.test.ts) | 验证：复现：清理 DB 后安全策略读写 | 测试组 |
| [`src/test/repro-security-mode-engine-link.test.ts`](../../src/test/repro-security-mode-engine-link.test.ts) | 验证：复现：LLMEngine.process 完整链路 full 模式写操作被拦截 | 测试组 |
| [`src/test/repro-security-mode-full.test.ts`](../../src/test/repro-security-mode-full.test.ts) | 验证：复现：完全访问模式下写操作仍被审批层拦截 | 测试组 |
| [`src/test/repro-security-mode-project-link.test.ts`](../../src/test/repro-security-mode-project-link.test.ts) | 验证：复现：项目级 full 模式完整链路 | 测试组 |
| [`src/test/repro-security-mode-ui-sync.test.ts`](../../src/test/repro-security-mode-ui-sync.test.ts) | 验证：复现：清理 DB 后 UI 选择 full 未生效 | 测试组 |
| [`src/test/repro-stream-duplicate-first-word.test.ts`](../../src/test/repro-stream-duplicate-first-word.test.ts) | 验证：流式 text_delta 拼接不应重复首段 | 测试组 |
| [`src/test/repro-tool-pairing-400.test.ts`](../../src/test/repro-tool-pairing-400.test.ts) | 验证：buildMessages: tool_calls 与 tool 结果数量必须精确配对（防 API 400） | 测试组 |
| [`src/test/repro-ui-perf-streaming.test.tsx`](../../src/test/repro-ui-perf-streaming.test.tsx) | 验证：UI 卡死优化 P0: RichContent 流式降级 | 测试组 |
| [`src/test/repro-write-rejected-false-positive.test.ts`](../../src/test/repro-write-rejected-false-positive.test.ts) | 验证：回归：read 读取含 | 测试组 |
| [`src/test/request-context-water.test.ts`](../../src/test/request-context-water.test.ts) | 验证：水位真实请求快照 | 测试组 |
| [`src/test/request-context-window-20k.test.ts`](../../src/test/request-context-window-20k.test.ts) | 验证：水位快照：2 万条会话只记有界请求窗口 | 测试组 |
| [`src/test/request-image-budget.test.ts`](../../src/test/request-image-budget.test.ts) | 验证：request image budget | 测试组 |
| [`src/test/retired-sandbox-plugins.test.ts`](../../src/test/retired-sandbox-plugins.test.ts) | 验证：RSP-16：退役沙箱插件不许回潮 | 测试组 |
| [`src/test/retired-ui-plugins.test.ts`](../../src/test/retired-ui-plugins.test.ts) | 验证：下架的 4 个假 UI 插件：不许回潮，真实实现必须在位 | 测试组 |
| [`src/test/retro-interventions.test.ts`](../../src/test/retro-interventions.test.ts) | 验证：P2-8 复盘只读报告 | 测试组 |
| [`src/test/retry-budget.test.ts`](../../src/test/retry-budget.test.ts) | 验证：RETRY-BUDGET：最坏路径与预算一致性（O-41） | 测试组 |
| [`src/test/retry-classification-capacity.test.ts`](../../src/test/retry-classification-capacity.test.ts) | 验证：重试分诊（第 181 波） | 测试组 |
| [`src/test/retry-config-wiring.test.ts`](../../src/test/retry-config-wiring.test.ts) | 验证：I-4：面板的重试配置必须作用到 LLM 重试 | 测试组 |
| [`src/test/reverted-work-nudge.test.ts`](../../src/test/reverted-work-nudge.test.ts) | 验证：第 46 波：还原守卫的文案（按类型给救法） | 测试组 |
| [`src/test/rich-content-math-lazy.test.tsx`](../../src/test/rich-content-math-lazy.test.tsx) | 验证：KaTeX 按需加载 | 测试组 |
| [`src/test/right-sidebar-resize-keyboard.test.tsx`](../../src/test/right-sidebar-resize-keyboard.test.tsx) | 验证：右栏拖拽条 · 单一样式源 | 测试组 |
| [`src/test/roving-focus.test.tsx`](../../src/test/roving-focus.test.tsx) | 验证：ROVING 纯逻辑 | 测试组 |
| [`src/test/run-code-sdk-contract.test.ts`](../../src/test/run-code-sdk-contract.test.ts) | 验证：第 184 波 · run_code SDK 契约（G5） | 测试组 |
| [`src/test/run-code-sdk-sandbox-read.test.ts`](../../src/test/run-code-sdk-sandbox-read.test.ts) | 验证：第 185 波 T2：sdk 读侧的工作区沙箱 | 测试组 |
| [`src/test/run-status-tracker.test.ts`](../../src/test/run-status-tracker.test.ts) | 验证：运行状态追踪（第 97 轮首次覆盖） | 测试组 |
| [`src/test/rust-engine-semantics-port.ts`](../../src/test/rust-engine-semantics-port.ts) | 内存端口 + 真引擎的两条语义 （只为直接验证"引擎语义"的用例服务） | 文件头 · createRustEngineSemanticsPort |
| [`src/test/rust-port-wire.test.ts`](../../src/test/rust-port-wire.test.ts) | 验证：线协议 —— Rust 生成的金样本必须被 TS 端口正确解包 | 测试组 |
| [`src/test/rust-port.test.ts`](../../src/test/rust-port.test.ts) | 验证：RustStoragePort —— 镜像字段清单必须被 normalize 全部搬过来（编译期 + 行为） | 测试组 |
| [`src/test/s0-pipeline-integration.test.ts`](../../src/test/s0-pipeline-integration.test.ts) | 验证：S0-1/S0-2: Pipeline Integration &amp; Hook Middleware | 测试组 |
| [`src/test/s0-regression-full.test.ts`](../../src/test/s0-regression-full.test.ts) | 验证：S0 Full Regression Suite | 测试组 |
| [`src/test/s0-seam-integration.test.ts`](../../src/test/s0-seam-integration.test.ts) | 验证：S0-3: Capability Seam Integration | 测试组 |
| [`src/test/sandbox-allowlist-handoff.test.tsx`](../../src/test/sandbox-allowlist-handoff.test.tsx) | 验证：ALLOW 绝对路径抽取与判定 | 测试组 |
| [`src/test/sandbox-boundary.test.ts`](../../src/test/sandbox-boundary.test.ts) | 验证：沙箱边界：附件按设计不受沙箱约束 | 测试组 |
| [`src/test/sandbox-fail-open.test.ts`](../../src/test/sandbox-fail-open.test.ts) | 验证：沙箱开关读不到时不许静默失效（第 87 轮） | 测试组 |
| [`src/test/sandbox-mode-consistency.test.ts`](../../src/test/sandbox-mode-consistency.test.ts) | 验证：SB-OFF-1：沙箱 关 ⇒ sdk 的越界读写必须成功（这就是用户点名的误拒） | 测试组 |
| [`src/test/sandbox-path.test.ts`](../../src/test/sandbox-path.test.ts) | 验证：S5 沙箱路径白名单 — isPathWithinWorkspace | 测试组 |
| [`src/test/sandbox-shell-path-leak.test.ts`](../../src/test/sandbox-shell-path-leak.test.ts) | 验证：沙箱：shell 命令里的工作区外路径 | 测试组 |
| [`src/test/sandbox-wiring-87.test.ts`](../../src/test/sandbox-wiring-87.test.ts) | 验证：沙箱开关真的接线（第 87 波） | 测试组 |
| [`src/test/save-messages-accounting.test.ts`](../../src/test/save-messages-accounting.test.ts) | 验证：第 45 波：saveMessages 的成本账（只记不判，目标② 归因用） | 测试组 |
| [`src/test/scroll-indicator.test.tsx`](../../src/test/scroll-indicator.test.tsx) | 验证：SCROLL-1：回到底部按钮的显示条件 | 测试组 |
| [`src/test/scroll-pinning.test.ts`](../../src/test/scroll-pinning.test.ts) | 验证：SCROLLPIN 流式滚动图钉 | 测试组 |
| [`src/test/scroll-to-bottom-button.test.ts`](../../src/test/scroll-to-bottom-button.test.ts) | 验证：SCROLLBTN：返回最新聊天按钮的位置稳定性（第 191 轮） | 测试组 |
| [`src/test/scrollbar-markers-layout.test.tsx`](../../src/test/scrollbar-markers-layout.test.tsx) | 验证：ScrollbarMarkers：流式期间不许强制布局 | 测试组 |
| [`src/test/seam-local-fs-delete.test.ts`](../../src/test/seam-local-fs-delete.test.ts) | 验证：SEAM-DEL-1: 删不掉不许静默成功 | 测试组 |
| [`src/test/search-command-center.test.tsx`](../../src/test/search-command-center.test.tsx) | 验证：P1-1 命令中心 | 测试组 |
| [`src/test/search-store-backfill.test.ts`](../../src/test/search-store-backfill.test.ts) | 验证：搜索侧车回填 | 测试组 |
| [`src/test/second-upgrade-phases.test.ts`](../../src/test/second-upgrade-phases.test.ts) | 验证：二次升级 Phase A：滚动条占位 | 测试组 |
| [`src/test/secret-env-policy.test.ts`](../../src/test/secret-env-policy.test.ts) | 验证：ENV-17：密钥环境变量分类/默认值 | 测试组 |
| [`src/test/security-mode-chain.test.ts`](../../src/test/security-mode-chain.test.ts) | 验证：安全策略功能链条集成测试 | 测试组 |
| [`src/test/security-mode.test.ts`](../../src/test/security-mode.test.ts) | 验证：三级安全策略（SecurityMode） | 测试组 |
| [`src/test/segment-default-on-compat.test.ts`](../../src/test/segment-default-on-compat.test.ts) | 验证：D11 兼容矩阵：默认关闭，显式 true 才产生 switch（DEF- ） | 测试组 |
| [`src/test/segment-divider.test.tsx`](../../src/test/segment-divider.test.tsx) | 验证：SegmentDivider | 测试组 |
| [`src/test/segment-epochs-flag.test.ts`](../../src/test/segment-epochs-flag.test.ts) | 验证：segmentEpochs 灰度开关 | 测试组 |
| [`src/test/segment-switch-completion-wiring.test.ts`](../../src/test/segment-switch-completion-wiring.test.ts) | 验证：SEG-WIRE：完成出口 → trySwitchOnCompletion（App 同一入口） | 测试组 |
| [`src/test/segment-switch.test.ts`](../../src/test/segment-switch.test.ts) | 验证：decideEpochAction — 规则版决策 | 测试组 |
| [`src/test/selection-tool-result-priority.test.ts`](../../src/test/selection-tool-result-priority.test.ts) | 验证：SEL 工具结果在选择器里的优先级（真机缺陷） | 测试组 |
| [`src/test/self-heal-safety.test.ts`](../../src/test/self-heal-safety.test.ts) | 验证：自检判据的安全性 | 测试组 |
| [`src/test/sensitive-read-enforcement.test.ts`](../../src/test/sensitive-read-enforcement.test.ts) | 验证：SENS-17：grep/glob 过滤器 | 测试组 |
| [`src/test/sensitive-read-policy.test.ts`](../../src/test/sensitive-read-policy.test.ts) | 验证：SENS-17：路径归一化与模板放行 | 测试组 |
| [`src/test/session-activity-time.test.ts`](../../src/test/session-activity-time.test.ts) | 验证：LMA-ACT：会话活动时间由消息写入维护（O-57） | 测试组 |
| [`src/test/session-autosave-subscription.test.tsx`](../../src/test/session-autosave-subscription.test.tsx) | 验证：AUTOSAVE-SUB：订阅驱动的自动保存 | 测试组 |
| [`src/test/session-brief-injection.test.ts`](../../src/test/session-brief-injection.test.ts) | 验证：Session Brief 注入时机 | 测试组 |
| [`src/test/session-brief.test.ts`](../../src/test/session-brief.test.ts) | 验证：Session Brief：原话锚点 | 测试组 |
| [`src/test/session-count-authority.test.ts`](../../src/test/session-count-authority.test.ts) | 验证：会话更新的列归属（engine-owned message_count 不许被镜像覆盖） | 测试组 |
| [`src/test/session-count-single-writer.test.ts`](../../src/test/session-count-single-writer.test.ts) | 验证：SESSION-COUNT-SINGLE-WRITER：会话消息计数只许引擎写（第 191 波同簇收口） | 测试组 |
| [`src/test/session-delete-event-guard.test.ts`](../../src/test/session-delete-event-guard.test.ts) | 验证：DELETED-EVENT-GUARD | 测试组 |
| [`src/test/session-delete-index-residue.test.ts`](../../src/test/session-delete-index-residue.test.ts) | 验证：删会话：索引侧残留 | 测试组 |
| [`src/test/session-display-sort.test.ts`](../../src/test/session-display-sort.test.ts) | 验证：SORT：侧栏会话显示排序（O-57） | 测试组 |
| [`src/test/session-internal-flag.test.ts`](../../src/test/session-internal-flag.test.ts) | 验证：SESSINT：会话的内部标记（第 190 轮） | 测试组 |
| [`src/test/session-jsonl-index.test.ts`](../../src/test/session-jsonl-index.test.ts) | 验证：追加日志（JSONL） | 测试组 |
| [`src/test/session-lineage-preserved.test.ts`](../../src/test/session-lineage-preserved.test.ts) | 验证：LINEAGE：谱系的写侧与读侧 | 测试组 |
| [`src/test/session-log-cache-release.test.ts`](../../src/test/session-log-cache-release.test.ts) | 验证：会话日志镜像的生产清理时机 —— 只释放 | 测试组 |
| [`src/test/session-log-large-file.test.ts`](../../src/test/session-log-large-file.test.ts) | 验证：SLF —— 超大会话日志（&gt; 50 MB） | 测试组 |
| [`src/test/session-log-stream-rebuild.test.ts`](../../src/test/session-log-stream-rebuild.test.ts) | 验证：STR —— 流式读取 + 索引重建（20k 条 / 200 MB） | 测试组 |
| [`src/test/session-log-tail-eof.test.ts`](../../src/test/session-log-tail-eof.test.ts) | 验证：TAIL —— 只读尾部的会话日志读取 | 测试组 |
| [`src/test/session-log-tail-hydrate-count.test.ts`](../../src/test/session-log-tail-hydrate-count.test.ts) | 验证：TAIL-COUNT —— 日志总数未知时 hydrate 用索引计数回答 | 测试组 |
| [`src/test/session-log-torn-tail.test.ts`](../../src/test/session-log-torn-tail.test.ts) | 验证：会话日志的残尾与抢救（第 94 波） | 测试组 |
| [`src/test/session-log-v2.test.ts`](../../src/test/session-log-v2.test.ts) | 验证：session log v2 contract | 测试组 |
| [`src/test/session-ownership.test.ts`](../../src/test/session-ownership.test.ts) | 验证：P0-1 跨会话污染：saveMessages 必须按归属拒绝 | 测试组 |
| [`src/test/session-preferences.test.ts`](../../src/test/session-preferences.test.ts) | 验证：PREF-D22：插件禁用列表的介质（DB 权威，localStorage 只是镜像） | 测试组 |
| [`src/test/session-project-single-source.test.ts`](../../src/test/session-project-single-source.test.ts) | 验证：SESSION-PROJECT：会话 → 项目根路径只许一处实现（第 191 波同簇收口） | 测试组 |
| [`src/test/session-query-without-mirror.test.ts`](../../src/test/session-query-without-mirror.test.ts) | 验证：第 143 波（B1）：不碰镜像的按需查询 | 测试组 |
| [`src/test/session-search-cutover.test.ts`](../../src/test/session-search-cutover.test.ts) | 验证：会话搜索分流 | 测试组 |
| [`src/test/session-tombstone-revocable.test.ts`](../../src/test/session-tombstone-revocable.test.ts) | 验证：会话墓碑可作废（第 184 波存储审计 S1） | 测试组 |
| [`src/test/session-tombstones.test.ts`](../../src/test/session-tombstones.test.ts) | 验证：会话删除墓碑（进程内） | 测试组 |
| [`src/test/session-ui-handoff.test.ts`](../../src/test/session-ui-handoff.test.ts) | 验证：第 122 轮 · UI 会话交接正文 | 测试组 |
| [`src/test/session-unread-badge.test.ts`](../../src/test/session-unread-badge.test.ts) | 验证：会话未读（已读水位） | 测试组 |
| [`src/test/session-unread-count-visibility.test.ts`](../../src/test/session-unread-count-visibility.test.ts) | 验证：UNREAD-V：写消息 → 读计数同步可见（GAP-LIST O-42） | 测试组 |
| [`src/test/settings-cutover.test.ts`](../../src/test/settings-cutover.test.ts) | 验证：配置面切换 —— rust 引擎下 | 测试组 |
| [`src/test/settings-dead-keys.test.ts`](../../src/test/settings-dead-keys.test.ts) | 验证：D-2 codem-language 断链（首帧缓存默认值） | 测试组 |
| [`src/test/settings-effect.test.ts`](../../src/test/settings-effect.test.ts) | 验证：设置项落地契约（第 61 波） | 测试组 |
| [`src/test/settings-keys-symmetry.test.ts`](../../src/test/settings-keys-symmetry.test.ts) | 验证：设置键读写对称契约（第 61 波） | 测试组 |
| [`src/test/settings-legacy-import.test.ts`](../../src/test/settings-legacy-import.test.ts) | 验证：首次切换的配置导入 | 测试组 |
| [`src/test/settings-migration-durable.test.ts`](../../src/test/settings-migration-durable.test.ts) | 验证：设置键迁移必须「先确认落库、再删源」（第 184 波存储审计 S4） | 测试组 |
| [`src/test/settings-mock-parity.test.ts`](../../src/test/settings-mock-parity.test.ts) | 验证：settings 导出面 × mock 面 不许漂移（解析式对账） | 测试组 |
| [`src/test/settings-mock.ts`](../../src/test/settings-mock.ts) | core/storage/settings 的 共享 mock 基座 （本轮记忆系统重构后新增）。 | 文件头 · createSettingsMock |
| [`src/test/settings-panel-save-refresh.test.tsx`](../../src/test/settings-panel-save-refresh.test.tsx) | 验证：provider 卡片「保存并刷新模型」= 真保存 + 真刷新（用户实报修复） | 测试组 |
| [`src/test/settings-run-mode-more.test.ts`](../../src/test/settings-run-mode-more.test.ts) | 验证：RUNMODE-1：CLI 模式默认收进「更多」 | 测试组 |
| [`src/test/settings-search-in-header.test.ts`](../../src/test/settings-search-in-header.test.ts) | 验证：SEARCHMOVE-198 设置搜索框移到标题栏中间 | 测试组 |
| [`src/test/settings-storage.test.ts`](../../src/test/settings-storage.test.ts) | 验证：Settings 存储 — codem- key 读写 | 测试组 |
| [`src/test/settings-tail-fixes.test.ts`](../../src/test/settings-tail-fixes.test.ts) | 验证：D-7 分层设置：来源装载、导出、策略读值 | 测试组 |
| [`src/test/settings-unslop-v2.test.tsx`](../../src/test/settings-unslop-v2.test.tsx) | 验证：SETTINGS-UNSLOP：标题/按钮去 emoji，主操作唯一 | 测试组 |
| [`src/test/setup-dom.ts`](../../src/test/setup-dom.ts) | @testing-library/jest-dom 全局初始化 | 文件头 |
| [`src/test/setup.ts`](../../src/test/setup.ts) | 全局测试初始化：每个用例前注册一个干净的内存存储端口。 | 文件头 |
| [`src/test/shell-mutation-snapshot.test.ts`](../../src/test/shell-mutation-snapshot.test.ts) | 验证：shell 改工作区必须进快照/改动记录 | 测试组 |
| [`src/test/shell-ops-plugin.test.ts`](../../src/test/shell-ops-plugin.test.ts) | 验证：SHELL-OPS：默认开启 + 硬锁 PowerShell | 测试组 |
| [`src/test/shell-spawn-flags.test.ts`](../../src/test/shell-spawn-flags.test.ts) | 验证：第 46 波：工具命令的 PowerShell 启动参数 | 测试组 |
| [`src/test/sibling-search-scope.test.ts`](../../src/test/sibling-search-scope.test.ts) | 验证：第 43 波：判据搜索的范围（只扫 | 测试组 |
| [`src/test/side-session-logic.test.ts`](../../src/test/side-session-logic.test.ts) | 验证：side-session — 纯逻辑层 | 测试组 |
| [`src/test/sidebar-color-hierarchy.test.ts`](../../src/test/sidebar-color-hierarchy.test.ts) | 验证：第 185 波 · 侧栏颜色语义（默认灰 / 悬停紫 / 选中紫） | 测试组 |
| [`src/test/sidebar-session-polling.test.tsx`](../../src/test/sidebar-session-polling.test.tsx) | 验证：SIDEBAR-POLL：有写才读 | 测试组 |
| [`src/test/sidebar-session-sort.test.tsx`](../../src/test/sidebar-session-sort.test.tsx) | 验证：SORT-UI：侧栏排序入口（O-57） | 测试组 |
| [`src/test/sidebar-subagent-not-conversation.test.ts`](../../src/test/sidebar-subagent-not-conversation.test.ts) | 验证：SUBCONV：子智能体不作为单独的对话目录 | 测试组 |
| [`src/test/sidebar-user-settings-click.test.ts`](../../src/test/sidebar-user-settings-click.test.ts) | 验证：USERCLICK-197 侧栏底部用户区点击打开设置 | 测试组 |
| [`src/test/silent-write-guard.test.ts`](../../src/test/silent-write-guard.test.ts) | 验证：静默空写探测器 | 测试组 |
| [`src/test/skill-creator-scripts.test.ts`](../../src/test/skill-creator-scripts.test.ts) | 验证：skill-creator: is-main 入口判定（第 97 轮新增） | 测试组 |
| [`src/test/skill-delete-diag.test.ts`](../../src/test/skill-delete-diag.test.ts) | 验证：技能删除诊断轨迹 | 测试组 |
| [`src/test/skill-environment-facts.test.ts`](../../src/test/skill-environment-facts.test.ts) | 验证：技能环境事实（第 47 波 ✓） | 测试组 |
| [`src/test/skill-install-accounting.test.ts`](../../src/test/skill-install-accounting.test.ts) | 验证：ZIP 目录过滤安装（第 184 波 F3） | 测试组 |
| [`src/test/skill-install-binary.test.ts`](../../src/test/skill-install-binary.test.ts) | 验证：GitHub 目录安装：二进制不经 JS 字符串 | 测试组 |
| [`src/test/skill-market-console-budget.test.ts`](../../src/test/skill-market-console-budget.test.ts) | 验证：技能市场取数收口（改动后行为） | 测试组 |
| [`src/test/skill-market-new-sources.test.ts`](../../src/test/skill-market-new-sources.test.ts) | 验证：Skill Market New Sources — 行为验证 | 测试组 |
| [`src/test/skill-name-traversal.test.ts`](../../src/test/skill-name-traversal.test.ts) | 验证：技能名不得变成路径（安装侧） | 测试组 |
| [`src/test/skill-packs-validate.test.ts`](../../src/test/skill-packs-validate.test.ts) | 验证：P2-7 技能包校验器 | 测试组 |
| [`src/test/skill-publish.test.ts`](../../src/test/skill-publish.test.ts) | 验证：Skill Publishing — 行为验证 | 测试组 |
| [`src/test/skill-sandbox.test.ts`](../../src/test/skill-sandbox.test.ts) | 验证：Skill Sandbox — auditSkillInstallation | 测试组 |
| [`src/test/skill-tool-availability.test.ts`](../../src/test/skill-tool-availability.test.ts) | 验证：技能工具可用性声明（第 184 波 F4） | 测试组 |
| [`src/test/skill-trigger-mechanism.test.ts`](../../src/test/skill-trigger-mechanism.test.ts) | 验证：技能触发机制三层改造 | 测试组 |
| [`src/test/skill-uninstall-safety.test.ts`](../../src/test/skill-uninstall-safety.test.ts) | 验证：卸载技能 — 永久删除 + 失败不谎报 | 测试组 |
| [`src/test/skin-backdrop-vs-native-material.test.ts`](../../src/test/skin-backdrop-vs-native-material.test.ts) | 验证：第 185 波 · 皮肤毛玻璃 vs 原生材质档 | 测试组 |
| [`src/test/skin-compat-plugin.test.ts`](../../src/test/skin-compat-plugin.test.ts) | 验证：插件皮肤兼容契约 | 测试组 |
| [`src/test/skin-contrast.test.ts`](../../src/test/skin-contrast.test.ts) | 验证：三套皮肤的对比度门禁（第 96 轮） | 测试组 |
| [`src/test/skin-system.test.ts`](../../src/test/skin-system.test.ts) | 验证：皮肤系统 - 预设配置 | 测试组 |
| [`src/test/smoke-test.test.ts`](../../src/test/smoke-test.test.ts) | 验证：冒烟测试（Smoke Test）— SMOKE-001 ~ SMOKE-030 | 测试组 |
| [`src/test/snapshot-compaction.test.ts`](../../src/test/snapshot-compaction.test.ts) | 验证：事件日志快照式压缩 | 测试组 |
| [`src/test/snapshot-rollback-safety.test.ts`](../../src/test/snapshot-rollback-safety.test.ts) | 验证：SNAP47：回滚的可知情与可撤销 | 测试组 |
| [`src/test/sound-cues.test.ts`](../../src/test/sound-cues.test.ts) | 验证：SOUND 合成提示音 | 测试组 |
| [`src/test/source-hits.test.ts`](../../src/test/source-hits.test.ts) | 验证：第 124 波：源码命中（让清单覆盖对手真正用到的信息） | 测试组 |
| [`src/test/spill-policy-delegation.test.ts`](../../src/test/spill-policy-delegation.test.ts) | 验证：SpillPolicy 中间件：只做决策，机制委托 core/storage/spill.ts | 测试组 |
| [`src/test/spill-retention.test.ts`](../../src/test/spill-retention.test.ts) | 验证：超大工具结果溢出（DSH spill-policy 对齐） | 测试组 |
| [`src/test/spill-viewer.test.tsx`](../../src/test/spill-viewer.test.tsx) | 验证：SV-1: 溢出结果展开后可查看全文 | 用例 |
| [`src/test/sql-injection.test.ts`](../../src/test/sql-injection.test.ts) | 验证：SQL 注入和特殊字符测试 — Settings | 测试组 |
| [`src/test/squad-integration.test.ts`](../../src/test/squad-integration.test.ts) | 验证：Squad 工具定义 | 测试组 |
| [`src/test/sse-error-payload.test.ts`](../../src/test/sse-error-payload.test.ts) | 验证：第 184 波 · SSE error 载荷（G1） | 测试组 |
| [`src/test/stack-manifests-validate.test.ts`](../../src/test/stack-manifests-validate.test.ts) | 验证：STACK-1：清单元数据 | 测试组 |
| [`src/test/stack-market-section.test.tsx`](../../src/test/stack-market-section.test.tsx) | 验证：STACK-UI | 测试组 |
| [`src/test/stack-market.test.ts`](../../src/test/stack-market.test.ts) | 验证：STACK-MARKET | 测试组 |
| [`src/test/stack-tool.test.ts`](../../src/test/stack-tool.test.ts) | 验证：STACK-TOOL | 测试组 |
| [`src/test/stall-guard-loop-behavior.test.ts`](../../src/test/stall-guard-loop-behavior.test.ts) | 验证：停滞守卫在真实循环里的行为（第 93 波治本） | 测试组 |
| [`src/test/stall-guard.test.ts`](../../src/test/stall-guard.test.ts) | 验证：计划停滞检测（第 65 波） | 测试组 |
| [`src/test/startup-credential-visibility.test.ts`](../../src/test/startup-credential-visibility.test.ts) | 验证：启动期凭据状态的可见性（第 89 轮） | 测试组 |
| [`src/test/startup-material-hint.test.ts`](../../src/test/startup-material-hint.test.ts) | 验证：启动：首帧不被材质探测拖住 | 测试组 |
| [`src/test/stats-line-compact.test.tsx`](../../src/test/stats-line-compact.test.tsx) | 验证：StatsLine 紧凑运行详情 | 测试组 |
| [`src/test/step-plan-dynamic-insert-loop.test.ts`](../../src/test/step-plan-dynamic-insert-loop.test.ts) | 验证：语义计划 + update_plan 动态插入（loop 集成） | 测试组 |
| [`src/test/step-plan-semantic.test.ts`](../../src/test/step-plan-semantic.test.ts) | 验证：语义步骤计划 + 动态插入（对标 dsh todo 语义列表） | 测试组 |
| [`src/test/step-progress-macro.test.ts`](../../src/test/step-progress-macro.test.ts) | 验证：Codex 风格宏步骤推进 (v1.9.1) | 测试组 |
| [`src/test/steward-policy-wiring.test.ts`](../../src/test/steward-policy-wiring.test.ts) | 验证：SP-W1：24k 窗口 ⇒ consider 提前 + 审计一条 | 测试组 |
| [`src/test/steward-policy.test.ts`](../../src/test/steward-policy.test.ts) | 验证：SP-1：默认值就是旧值（0.7 / 0.9 / 20） | 测试组 |
| [`src/test/storage-audit184-minor-fixes.test.ts`](../../src/test/storage-audit184-minor-fixes.test.ts) | 验证：① 委派判据：读不到 ≠ 一条 user 消息都没有 | 测试组 |
| [`src/test/storage-bootstrap.test.ts`](../../src/test/storage-bootstrap.test.ts) | 验证：存储引导 —— 回滚开关（已彻底退役：连「选择引擎」这件事都不存在了） | 测试组 |
| [`src/test/storage-command-parity.test.ts`](../../src/test/storage-command-parity.test.ts) | 验证：存储命令部署面一致性 | 测试组 |
| [`src/test/storage-ipc-off-main-thread.test.ts`](../../src/test/storage-ipc-off-main-thread.test.ts) | 验证：IPCM：存储命令不许在 UI 线程执行 | 测试组 |
| [`src/test/storage-migrate-progress-wire.test.ts`](../../src/test/storage-migrate-progress-wire.test.ts) | 验证：MPW：迁移进度的宿主接线 | 测试组 |
| [`src/test/storage-quiet-log.test.ts`](../../src/test/storage-quiet-log.test.ts) | 验证：SQL：同一错误 100 次 ⇒ 1 条界面提示 + 1 行聚合日志 | 测试组 |
| [`src/test/storage-trace-quiet.test.ts`](../../src/test/storage-trace-quiet.test.ts) | 验证：TRACE-QUIET 破坏性命令留痕 | 测试组 |
| [`src/test/storage-write-lost-closure.test.ts`](../../src/test/storage-write-lost-closure.test.ts) | 验证：P2-1：抑制类写丢失改为结构化 WRITE_LOST | 测试组 |
| [`src/test/store-log-tail-partial.test.ts`](../../src/test/store-log-tail-partial.test.ts) | 验证：STORE-LOGTAIL：索引空 + 日志 partial 时的 50 条窗口 | 测试组 |
| [`src/test/store-session-end-cleanup.test.ts`](../../src/test/store-session-end-cleanup.test.ts) | 验证：会话结束时的脏 UI 状态（SSE） | 测试组 |
| [`src/test/store-subscription-baseline.test.tsx`](../../src/test/store-subscription-baseline.test.tsx) | 验证：STORE-SUB：无关字段不得触发外壳重渲染 | 测试组 |
| [`src/test/streaming-message-write-buffer.test.ts`](../../src/test/streaming-message-write-buffer.test.ts) | 验证：streaming message write buffer | 测试组 |
| [`src/test/streaming-write-hot-path.test.ts`](../../src/test/streaming-write-hot-path.test.ts) | 验证：streaming write hot path | 测试组 |
| [`src/test/style-token-gates.test.ts`](../../src/test/style-token-gates.test.ts) | 验证：TOK：设计令牌卫生门禁（P0-1） | 测试组 |
| [`src/test/subagent-admission.test.ts`](../../src/test/subagent-admission.test.ts) | 验证：SUBAGENT-ADMISSION：启动侧长尾闸门 | 测试组 |
| [`src/test/subagent-settlement-abort.test.ts`](../../src/test/subagent-settlement-abort.test.ts) | 验证：子代理 settlement 等待可取消 | 测试组 |
| [`src/test/subagent-tool-budget.test.ts`](../../src/test/subagent-tool-budget.test.ts) | 验证：SUBAGENT-TOOL-BUDGET：工具层真的会拦住第 9 次 | 测试组 |
| [`src/test/subagent-tool-persistence.test.ts`](../../src/test/subagent-tool-persistence.test.ts) | 验证：Bot 子智能体的工具调用落库（真循环 + 上下文驱动的假 provider） | 测试组 |
| [`src/test/subagent-tool-result-regression.test.ts`](../../src/test/subagent-tool-result-regression.test.ts) | 验证：subagent 工具错误标记 | 测试组 |
| [`src/test/subagent-turn-valves.test.ts`](../../src/test/subagent-turn-valves.test.ts) | 验证：可持续子智能体：值守与预算 | 测试组 |
| [`src/test/subphrase-terms.test.ts`](../../src/test/subphrase-terms.test.ts) | 验证：第 124 波：中文子短语（整句在仓库里零命中，子串才有） | 测试组 |
| [`src/test/symbol-siblings-abs-path.test.ts`](../../src/test/symbol-siblings-abs-path.test.ts) | 验证：第 133 波：同族判据必须扛得住 Windows 绝对路径（grepSearch 的真实格式） | 测试组 |
| [`src/test/symbol-siblings-more-symbols.test.ts`](../../src/test/symbol-siblings-more-symbols.test.ts) | 验证：第 133 波：同族判据要试足够多的符号（别只试最长的三个） | 测试组 |
| [`src/test/symbol-siblings-repeat.test.ts`](../../src/test/symbol-siblings-repeat.test.ts) | 验证：第 133 波：同族判据不该被第一次编辑一次性用掉 | 测试组 |
| [`src/test/symbol-siblings-scratch.test.ts`](../../src/test/symbol-siblings-scratch.test.ts) | 验证：第 134 波：临时脚本不该占用同族判据的额度 | 测试组 |
| [`src/test/symbol-siblings-wiring.test.ts`](../../src/test/symbol-siblings-wiring.test.ts) | 验证：第 125 波：同族判据的接线 | 测试组 |
| [`src/test/symbol-siblings.test.ts`](../../src/test/symbol-siblings.test.ts) | 验证：第 125 波：符号共享的同族判据（在它刚编辑之后给一条直接相关的事实） | 测试组 |
| [`src/test/sync-engine-settings-mock.ts`](../../src/test/sync-engine-settings-mock.ts) | sync-engine.test.ts 专用的 settings mock（把"库 + vi.mock 注册"放在 同一个模块 里）。 | 文件头 · mockStore |
| [`src/test/sync-engine.test.ts`](../../src/test/sync-engine.test.ts) | 验证：P3-23: Remote Persistence Sync | 测试组 |
| [`src/test/system-injected-message.test.ts`](../../src/test/system-injected-message.test.ts) | 验证：SYSINJ：系统提醒的辨认 | 测试组 |
| [`src/test/t1-pipeline-singleton-multiloop.test.ts`](../../src/test/t1-pipeline-singleton-multiloop.test.ts) | 验证：第 185 波 T1：单例管线的装配幂等 + 闸门来自当轮上下文 | 测试组 |
| [`src/test/task-center-audit-fixes-2.test.tsx`](../../src/test/task-center-audit-fixes-2.test.tsx) | 验证：TC-AUDIT2-P1-1 issue 工具的项目边界 | 测试组 |
| [`src/test/task-center-audit-fixes.test.tsx`](../../src/test/task-center-audit-fixes.test.tsx) | 验证：TC-AUDIT-P1-6 委派统计与列表同口径 | 测试组 |
| [`src/test/task-center-dedup.test.tsx`](../../src/test/task-center-dedup.test.tsx) | 验证：TC-DEDUP 面板里的角色跳转 | 测试组 |
| [`src/test/task-center-overview-metrics.test.tsx`](../../src/test/task-center-overview-metrics.test.tsx) | 验证：TC-OVERVIEW-METRICS 概览指标条 | 测试组 |
| [`src/test/task-keyword-search-wiring.test.ts`](../../src/test/task-keyword-search-wiring.test.ts) | 验证：第 98 波：任务关键词搜索的接线 | 测试组 |
| [`src/test/task-keyword-search-workspace.test.ts`](../../src/test/task-keyword-search-workspace.test.ts) | 验证：R1-4b：task-keyword-search 的 IPC 默认实现必须带 workspace | 测试组 |
| [`src/test/task-keyword-search.test.ts`](../../src/test/task-keyword-search.test.ts) | 验证：第 98 波：任务关键词 → 测试文件命中清单 | 测试组 |
| [`src/test/task-y-feedback-cache-telemetry.test.ts`](../../src/test/task-y-feedback-cache-telemetry.test.ts) | 验证：Y-1 反馈取消不得在「没确认过」的状态下报成功 | 测试组 |
| [`src/test/taskbar-icon-frames.test.ts`](../../src/test/taskbar-icon-frames.test.ts) | 验证：TASKBAR-195 应用图标帧顺序（决定任务栏/托盘清不清楚） | 测试组 |
| [`src/test/tauri-command-test-arity.test.ts`](../../src/test/tauri-command-test-arity.test.ts) | 验证：TAURI-ARITY：命令签名与 Rust 侧调用点必须同步 | 测试组 |
| [`src/test/team-consolidation.test.ts`](../../src/test/team-consolidation.test.ts) | 验证：团队深合并 Phase1 — Squad→模板 + dispatch 桥接 | 测试组 |
| [`src/test/team-memory-panel.test.tsx`](../../src/test/team-memory-panel.test.tsx) | 验证：TaskCenter 团队页 · 团队记忆入口 | 测试组 |
| [`src/test/team-memory.test.ts`](../../src/test/team-memory.test.ts) | 验证：团队记忆 · 接入现有 AgentTeam | 测试组 |
| [`src/test/telemetry-clear-contract.test.ts`](../../src/test/telemetry-clear-contract.test.ts) | 验证：telemetry.clearAll —— 未接手必须如实上报（不许说成 | 测试组 |
| [`src/test/telemetry-projection.test.ts`](../../src/test/telemetry-projection.test.ts) | 验证：第 151 波：遥测投影（同步读保留、作用域缩小） | 测试组 |
| [`src/test/telemetry-query-without-mirror.test.ts`](../../src/test/telemetry-query-without-mirror.test.ts) | 验证：第 149 波：遥测的按需查询（不碰镜像） | 测试组 |
| [`src/test/test-regression-detection.test.ts`](../../src/test/test-regression-detection.test.ts) | 验证：回归判定：只拦「基线绿 → 现在红」 | 测试组 |
| [`src/test/theme-boot.test.ts`](../../src/test/theme-boot.test.ts) | 验证：启动主题契约（第 60 波） | 测试组 |
| [`src/test/theme-storage.test.ts`](../../src/test/theme-storage.test.ts) | 验证：主题存储 — codem-theme 走配置面端口（第 30 轮改写） | 测试组 |
| [`src/test/theme-v2-modes.test.ts`](../../src/test/theme-v2-modes.test.ts) | 验证：v2 × 皮肤/模式矩阵 | 测试组 |
| [`src/test/thread-history-tool-results.test.ts`](../../src/test/thread-history-tool-results.test.ts) | 验证：HIST-1b：旧命令/错误只在 toolCalls\[].result 里 | 测试组 |
| [`src/test/thread-history.test.ts`](../../src/test/thread-history.test.ts) | 验证：thread history — 分段与检索（纯函数） | 测试组 |
| [`src/test/thread-notes.test.ts`](../../src/test/thread-notes.test.ts) | 验证：NOTE-1：80% 水位提醒只注入一次，且笔记进入压缩/换段标记 | 测试组 |
| [`src/test/thread-tool-policy.test.ts`](../../src/test/thread-tool-policy.test.ts) | 验证：项目 thread 工具策略 | 测试组 |
| [`src/test/time-context-fallback.test.ts`](../../src/test/time-context-fallback.test.ts) | 验证：TC：时间上下文的「上次活动时间」 | 测试组 |
| [`src/test/time-single-source.test.ts`](../../src/test/time-single-source.test.ts) | 验证：TIME-SINGLE-SOURCE①：自造时间格式只允许出现在唯一口径里（解析式对账） | 测试组 |
| [`src/test/time-window-dst.test.ts`](../../src/test/time-window-dst.test.ts) | 验证：TIME-WINDOW-1：窗口 = 本地日历日（格子数 = days、边界 = 本地 00:00） | 测试组 |
| [`src/test/titlebar-logo-srcset.test.ts`](../../src/test/titlebar-logo-srcset.test.ts) | 验证：LOGO-192 状态栏 logo 多档尺寸 | 测试组 |
| [`src/test/titlebar-worktree-session-sync.test.tsx`](../../src/test/titlebar-worktree-session-sync.test.tsx) | 验证：标题栏 worktree 切换同步当前会话 | 测试组 |
| [`src/test/todowrite-enhancement.test.ts`](../../src/test/todowrite-enhancement.test.ts) | 验证：P1-8: TodoWrite Enhancement | 测试组 |
| [`src/test/token-estimator-perf.test.ts`](../../src/test/token-estimator-perf.test.ts) | 验证：token 估算：大字符串快路径 | 测试组 |
| [`src/test/token-prices-panel.test.tsx`](../../src/test/token-prices-panel.test.tsx) | 验证：设置 · 群聊成本价格表 | 测试组 |
| [`src/test/token-prices.test.ts`](../../src/test/token-prices.test.ts) | 验证：PRICE-1：价格表解析（未知绝不按 0） | 测试组 |
| [`src/test/tool-args-fold.test.ts`](../../src/test/tool-args-fold.test.ts) | 验证：ARGSFOLD 旧工具参数折叠 | 测试组 |
| [`src/test/tool-args-truncation.test.ts`](../../src/test/tool-args-truncation.test.ts) | 验证：工具参数截断守卫（第 66 波） | 测试组 |
| [`src/test/tool-call-identity.test.ts`](../../src/test/tool-call-identity.test.ts) | 验证：工具调用身份：调用 id 必须一路传到 ctx 与事件日志 | 测试组 |
| [`src/test/tool-call-markup.test.tsx`](../../src/test/tool-call-markup.test.tsx) | 验证：TOOL-MARKUP 工具调用卡片的真实标记 | 测试组 |
| [`src/test/tool-concurrency-list.test.ts`](../../src/test/tool-concurrency-list.test.ts) | 验证：并发安全名单：每个名字都必须是真实工具 id | 测试组 |
| [`src/test/tool-contract-consumers.test.ts`](../../src/test/tool-contract-consumers.test.ts) | 验证：契约字段必须都有消费者（防造空壳） | 测试组 |
| [`src/test/tool-contract-invariants.test.ts`](../../src/test/tool-contract-invariants.test.ts) | 验证：契约不变量：声明之间不得自相矛盾 | 测试组 |
| [`src/test/tool-contract-migration.test.ts`](../../src/test/tool-contract-migration.test.ts) | 验证：过渡期对齐：旧超时豁免名单 → 声明 | 测试组 |
| [`src/test/tool-contract-pipeline-e2e.test.ts`](../../src/test/tool-contract-pipeline-e2e.test.ts) | 验证：端到端：结果契约在真实管线里生效 | 测试组 |
| [`src/test/tool-contract-predicates.test.ts`](../../src/test/tool-contract-predicates.test.ts) | 验证：requiresPathGuard：看「访问边界」而不是「副作用」 | 测试组 |
| [`src/test/tool-contract-structure.test.ts`](../../src/test/tool-contract-structure.test.ts) | 验证：契约插入的结构完整性 | 测试组 |
| [`src/test/tool-diagnostics.test.ts`](../../src/test/tool-diagnostics.test.ts) | 验证：第 183 波 · 结构化诊断（DIAG） | 测试组 |
| [`src/test/tool-disable-enforced.test.ts`](../../src/test/tool-disable-enforced.test.ts) | 验证：TOOLOFF：禁用开关真的生效（定义层 + 执行层） | 测试组 |
| [`src/test/tool-event-id-pairing.test.ts`](../../src/test/tool-event-id-pairing.test.ts) | 验证：第 165 波：tool_call / tool_result 必须同 id（钉住第 71 轮那次修复 ✓） | 测试组 |
| [`src/test/tool-output-fold-long-turn.test.ts`](../../src/test/tool-output-fold-long-turn.test.ts) | 验证：FOLD-LONGTURN 长回合折叠 | 测试组 |
| [`src/test/tool-output-fold-wiring.test.ts`](../../src/test/tool-output-fold-wiring.test.ts) | 验证：FD-7 折叠阶梯接线：三处同一把尺子 | 测试组 |
| [`src/test/tool-output-fold.test.ts`](../../src/test/tool-output-fold.test.ts) | 验证：FD 折叠阶梯：工具输出（用户提的机制） | 测试组 |
| [`src/test/tool-output-shapes.test.ts`](../../src/test/tool-output-shapes.test.ts) | 验证：第 122 轮 · read 的结果契约（渲染逐字复现） | 测试组 |
| [`src/test/tool-output-value.test.ts`](../../src/test/tool-output-value.test.ts) | 验证：output-value：校验通过的情形 | 测试组 |
| [`src/test/tool-pairing.test.ts`](../../src/test/tool-pairing.test.ts) | 验证：工具配对：请求侧清理（enforceToolPairing） | 测试组 |
| [`src/test/tool-pipeline-finalize-all-exits.test.ts`](../../src/test/tool-pipeline-finalize-all-exits.test.ts) | 验证：第 46 波：失败/被拒的调用也必须写工具事件（第五次报障的真因） | 测试组 |
| [`src/test/tool-pipeline.test.ts`](../../src/test/tool-pipeline.test.ts) | 验证：P0-2: Tool Pipeline | 测试组 |
| [`src/test/tool-result-status.test.ts`](../../src/test/tool-result-status.test.ts) | 验证：classifyToolResult 判定规则 | 测试组 |
| [`src/test/tool-result-storage.test.ts`](../../src/test/tool-result-storage.test.ts) | 验证：P1-5: Tool Result Disk Persistence | 测试组 |
| [`src/test/tool-result-type-shape.test.ts`](../../src/test/tool-result-type-shape.test.ts) | 验证：工具结果形状： | 测试组 |
| [`src/test/tool-rolling-pool.test.ts`](../../src/test/tool-rolling-pool.test.ts) | 验证：executeBatch 是有界 rolling pool | 测试组 |
| [`src/test/tool-scheduling-order.test.ts`](../../src/test/tool-scheduling-order.test.ts) | 验证：工具调度保序 | 测试组 |
| [`src/test/tool-search-activation.test.ts`](../../src/test/tool-search-activation.test.ts) | 验证：Bug 1：tool_search 动态激活延迟工具 | 测试组 |
| [`src/test/tool-search-recall.test.ts`](../../src/test/tool-search-recall.test.ts) | 验证：TOOLSEARCH-RECALL：同义说法能召回对应工具 | 测试组 |
| [`src/test/tool-search.test.ts`](../../src/test/tool-search.test.ts) | 验证：P0-2: ToolSearch — Deferred tool loading | 测试组 |
| [`src/test/tool-timeout-abort-failure-surfaced.test.ts`](../../src/test/tool-timeout-abort-failure-surfaced.test.ts) | 验证：超时中止失败：必须并进上抛的错误，而不是只打一行日志 | 测试组 |
| [`src/test/tool-timeout-no-completed-event.test.ts`](../../src/test/tool-timeout-no-completed-event.test.ts) | 验证：第 185 波 T4：被判失败的调用不许再落一条 completed 的事实 | 测试组 |
| [`src/test/tool-timeout-timer.test.ts`](../../src/test/tool-timeout-timer.test.ts) | 验证：工具超时定时器（P2-3）：用完必须取消 | 测试组 |
| [`src/test/trigger-call-execute-loop.test.ts`](../../src/test/trigger-call-execute-loop.test.ts) | 验证：功能触发-调用-执行闭环测试 — LOOP-001 ~ LOOP-050 | 测试组 |
| [`src/test/trim-async-readiness.test.ts`](../../src/test/trim-async-readiness.test.ts) | 验证：索引裁剪不再依赖消息镜像（引擎侧候选 + 批量标记） | 测试组 |
| [`src/test/trim-bounded-batches.test.ts`](../../src/test/trim-bounded-batches.test.ts) | 验证：索引裁剪的有界批处理（20k 行会话 + 轮转覆盖） | 测试组 |
| [`src/test/trim-durable-mark.test.ts`](../../src/test/trim-durable-mark.test.ts) | 验证：裁剪耐久事实（引擎侧标记，渲染侧不再建 id Set） | 测试组 |
| [`src/test/trim-hidden-marker.test.ts`](../../src/test/trim-hidden-marker.test.ts) | 验证：索引裁剪的持久标记（hidden vs trimmed） | 测试组 |
| [`src/test/trim-mirror-window.test.ts`](../../src/test/trim-mirror-window.test.ts) | 验证：批量裁剪后的镜像窗口同步 | 测试组 |
| [`src/test/trim-session-bulk.test.ts`](../../src/test/trim-session-bulk.test.ts) | 验证：单语句批量裁剪（messages.trim_session） | 测试组 |
| [`src/test/turn-deliverables.test.tsx`](../../src/test/turn-deliverables.test.tsx) | 验证：DELIVERABLE-DATA：只认成功的 present | 测试组 |
| [`src/test/turn-evidence-rail.test.tsx`](../../src/test/turn-evidence-rail.test.tsx) | 验证：工作证据 rail | 测试组 |
| [`src/test/turn-file-change-window.test.ts`](../../src/test/turn-file-change-window.test.ts) | 验证：TFC-1 真机形态：表 远超 镜像上限时，该域读 不得 给空结果 | 测试组 |
| [`src/test/turn-outcome-regression-gate.test.ts`](../../src/test/turn-outcome-regression-gate.test.ts) | 验证：确定性完成门：有回归 ⇒ 绝不显示完成 | 测试组 |
| [`src/test/turn-outline.test.ts`](../../src/test/turn-outline.test.ts) | 验证：TP：完整会话轮次大纲 | 测试组 |
| [`src/test/ui-a11y-skin-avatar.test.ts`](../../src/test/ui-a11y-skin-avatar.test.ts) | 验证：皮肤 / 头像选择的可访问性（第 83 轮走查） | 测试组 |
| [`src/test/ui-accent-budget.test.ts`](../../src/test/ui-accent-budget.test.ts) | 验证：v2 accent 预算 | 测试组 |
| [`src/test/ui-accessible-names.test.tsx`](../../src/test/ui-accessible-names.test.tsx) | 验证：走查缺陷：16 个无名控件里被点名的四类都必须补上可访问名 | 测试组 |
| [`src/test/ui-batch-a-d.test.ts`](../../src/test/ui-batch-a-d.test.ts) | 验证：批次 A: CSS 变量完整性 | 测试组 |
| [`src/test/ui-benchmark-construction.test.ts`](../../src/test/ui-benchmark-construction.test.ts) | 验证：UI 对标施工合同 | 测试组 |
| [`src/test/ui-border-density.test.ts`](../../src/test/ui-border-density.test.ts) | 验证：v2 边框/卡片密度 | 测试组 |
| [`src/test/ui-button-affordance.test.ts`](../../src/test/ui-button-affordance.test.ts) | 验证：按钮可识别性 | 测试组 |
| [`src/test/ui-changes-list.test.tsx`](../../src/test/ui-changes-list.test.tsx) | 验证：CHG-UI-1 四种空态互不冒充 | 测试组 |
| [`src/test/ui-client-id.test.ts`](../../src/test/ui-client-id.test.ts) | 验证：CID-1 稳定标识 | 测试组 |
| [`src/test/ui-consistency.test.ts`](../../src/test/ui-consistency.test.ts) | 验证：UI 一致性门禁 | 测试组 |
| [`src/test/ui-copy-guard.test.ts`](../../src/test/ui-copy-guard.test.ts) | 验证：UI 文案棘轮 | 测试组 |
| [`src/test/ui-copy-shape.test.ts`](../../src/test/ui-copy-shape.test.ts) | 验证：UI 文案形制：placeholder | 测试组 |
| [`src/test/ui-desktop-shared-path.test.tsx`](../../src/test/ui-desktop-shared-path.test.tsx) | 验证：DTR-1 真实桌面 ChatPanel 的消息行 = 共享气泡 | 测试组 |
| [`src/test/ui-detail-tabs.test.tsx`](../../src/test/ui-detail-tabs.test.tsx) | 验证：DT-1 默认页签 | 测试组 |
| [`src/test/ui-device-cookie-migration.test.tsx`](../../src/test/ui-device-cookie-migration.test.tsx) | 验证：MIG-1 旧 localStorage 设备 token 被清理 | 测试组 |
| [`src/test/ui-doc-tokens.test.ts`](../../src/test/ui-doc-tokens.test.ts) | 验证：UIDOC 文档 ↔ 实现 | 测试组 |
| [`src/test/ui-feedback-and-dead-keys.test.tsx`](../../src/test/ui-feedback-and-dead-keys.test.tsx) | 验证：A1 项目管理：失败不再静默、弹窗不再卡住 | 测试组 |
| [`src/test/ui-file-browser.test.tsx`](../../src/test/ui-file-browser.test.tsx) | 验证：FB-1 根目录 | 测试组 |
| [`src/test/ui-font-scale.test.ts`](../../src/test/ui-font-scale.test.ts) | 验证：全局字号缩放（第 56 波） | 测试组 |
| [`src/test/ui-game-switch.test.ts`](../../src/test/ui-game-switch.test.ts) | 验证：@codem/ui-game：开关插件（不是 UI 实现） | 测试组 |
| [`src/test/ui-host-client.test.ts`](../../src/test/ui-host-client.test.ts) | 验证：UIC-1 rpc | 测试组 |
| [`src/test/ui-host-token.test.ts`](../../src/test/ui-host-token.test.ts) | 验证：TOK-1 URL 里的旧 token 只删不读 | 测试组 |
| [`src/test/ui-icon-scale.test.ts`](../../src/test/ui-icon-scale.test.ts) | 验证：UI 图标尺寸刻度 | 测试组 |
| [`src/test/ui-info-panel.test.tsx`](../../src/test/ui-info-panel.test.tsx) | 验证：INFO-1 展示 | 测试组 |
| [`src/test/ui-layer.test.ts`](../../src/test/ui-layer.test.ts) | 验证：UI 覆盖层开关（data-ui） | 测试组 |
| [`src/test/ui-layout.test.tsx`](../../src/test/ui-layout.test.tsx) | 验证：LAYOUT-1 双列/单列 | 测试组 |
| [`src/test/ui-local-auth.test.ts`](../../src/test/ui-local-auth.test.ts) | 验证：UILA-1 fragment：读一次、立刻抹掉 | 测试组 |
| [`src/test/ui-markdown.test.tsx`](../../src/test/ui-markdown.test.tsx) | 验证：MD-1 GFM 渲染 | 测试组 |
| [`src/test/ui-message-markdown.test.tsx`](../../src/test/ui-message-markdown.test.tsx) | 验证：共享消息 Markdown — 边界 | 测试组 |
| [`src/test/ui-mobile-changes-entry.test.tsx`](../../src/test/ui-mobile-changes-entry.test.tsx) | 验证：MC-1 窄屏「变更」入口 | 测试组 |
| [`src/test/ui-native-settings.test.tsx`](../../src/test/ui-native-settings.test.tsx) | 验证：UI-NATIVE-1 没有桥 ⇒ 入口不出现（桌面/远程页面的行为） | 测试组 |
| [`src/test/ui-no-emoji.test.ts`](../../src/test/ui-no-emoji.test.ts) | 验证：UI emoji 棘轮 | 测试组 |
| [`src/test/ui-pairing-gate.test.tsx`](../../src/test/ui-pairing-gate.test.tsx) | 验证：DPAIR-UI-1 成功配对 | 测试组 |
| [`src/test/ui-scale.test.ts`](../../src/test/ui-scale.test.ts) | 验证：整页缩放 | 测试组 |
| [`src/test/ui-session-chat.test.tsx`](../../src/test/ui-session-chat.test.tsx) | 验证：URC-1 会话交互 | 测试组 |
| [`src/test/ui-session-search.test.tsx`](../../src/test/ui-session-search.test.tsx) | 验证：SEARCH-1 过滤 | 测试组 |
| [`src/test/ui-session-view.test.ts`](../../src/test/ui-session-view.test.ts) | 验证：SV-1 消息行 → 视图 | 测试组 |
| [`src/test/ui-shared-bubble-wiring.test.tsx`](../../src/test/ui-shared-bubble-wiring.test.tsx) | 验证：WIRE：桌面默认路径 = 共享实现（第 2 步） | 测试组 |
| [`src/test/ui-shared-file-diff-wiring.test.tsx`](../../src/test/ui-shared-file-diff-wiring.test.tsx) | 验证：FD-WIRE：差异视图只有一份实现 | 测试组 |
| [`src/test/ui-token-canonical.test.ts`](../../src/test/ui-token-canonical.test.ts) | 验证：v2 调色板：CSS 与 tokens.json 逐值一致 | 测试组 |
| [`src/test/ui-tool-card.test.tsx`](../../src/test/ui-tool-card.test.tsx) | 验证：TOOLCARD-1 长结果默认收起 | 测试组 |
| [`src/test/ui-transport.test.ts`](../../src/test/ui-transport.test.ts) | 验证：TR-1 remoteTransport 翻译 | 测试组 |
| [`src/test/ui-v2-surface.test.ts`](../../src/test/ui-v2-surface.test.ts) | 验证：v2 表面预算 | 测试组 |
| [`src/test/ui-visible-emoji.test.ts`](../../src/test/ui-visible-emoji.test.ts) | 验证：可见 UI emoji 清零 | 测试组 |
| [`src/test/ui47-save-target.test.tsx`](../../src/test/ui47-save-target.test.tsx) | 验证：UI47-1：分层配置的子目录解析（写错文件的那一类） | 测试组 |
| [`src/test/unbounded-session-pages.test.ts`](../../src/test/unbounded-session-pages.test.ts) | 验证：USP：2 万条会话的压缩 / 跨会话查询（有界分页） | 测试组 |
| [`src/test/unrun-family-criteria.test.ts`](../../src/test/unrun-family-criteria.test.ts) | 验证：第 156 波：族口径的收尾判定（失败轮的原始形状 ✓） | 测试组 |
| [`src/test/unrun-family-nudge-coverage.test.ts`](../../src/test/unrun-family-nudge-coverage.test.ts) | 验证：第 41 波：族口径收尾提醒的文案自洽（UNC-1..7） | 测试组 |
| [`src/test/unrun-sibling-criteria.test.ts`](../../src/test/unrun-sibling-criteria.test.ts) | 验证：第 154 波：收尾时点出 | 测试组 |
| [`src/test/unrun-siblings-premise.test.ts`](../../src/test/unrun-siblings-premise.test.ts) | 验证：第 155 波：收尾提醒的前提（真实仓库里能不能找到同族判据） | 测试组 |
| [`src/test/update-download-progress.test.ts`](../../src/test/update-download-progress.test.ts) | 验证：UPD-PROGRESS：更新下载进度 | 测试组 |
| [`src/test/update-download-retry.test.ts`](../../src/test/update-download-retry.test.ts) | 验证：更新包下载：有界重试 + 可读错误（第 82 轮） | 测试组 |
| [`src/test/update-manifest-generator.test.ts`](../../src/test/update-manifest-generator.test.ts) | 验证：UPD-MANIFEST latest.json 生成器 | 测试组 |
| [`src/test/usage-label.test.ts`](../../src/test/usage-label.test.ts) | 验证：USAGE-LABEL：成本历史标签 | 测试组 |
| [`src/test/usage-non-completion.test.ts`](../../src/test/usage-non-completion.test.ts) | 验证：非正常收场的回合不许被记成成功（第 93 波） | 测试组 |
| [`src/test/usage-normalize.test.ts`](../../src/test/usage-normalize.test.ts) | 验证：parseProviderUsage 缓存口径 | 测试组 |
| [`src/test/useSpeechRecognition.test.ts`](../../src/test/useSpeechRecognition.test.ts) | 验证：useSpeechRecognition | 测试组 |
| [`src/test/useSpeechSynthesis.test.ts`](../../src/test/useSpeechSynthesis.test.ts) | 验证：useSpeechSynthesis | 测试组 |
| [`src/test/v1.5.2-full-regression.test.ts`](../../src/test/v1.5.2-full-regression.test.ts) | 验证：A. LLM 对话链路 | 测试组 |
| [`src/test/verification-checks.test.ts`](../../src/test/verification-checks.test.ts) | 验证：最近检查的记录 | 测试组 |
| [`src/test/verification-guard-behavior.test.ts`](../../src/test/verification-guard-behavior.test.ts) | 验证：「改了但没验证」守卫的行为判据（第 93 波补 §3.2） | 测试组 |
| [`src/test/version-consistency.test.ts`](../../src/test/version-consistency.test.ts) | 验证：发布 — 版本号一致性 | 测试组 |
| [`src/test/view-transition.test.ts`](../../src/test/view-transition.test.ts) | 验证：VIEWTRANS 共享元素转场 | 测试组 |
| [`src/test/virtual-window.test.ts`](../../src/test/virtual-window.test.ts) | 验证：computeVirtualWindow | 测试组 |
| [`src/test/vision-proxy-media.test.ts`](../../src/test/vision-proxy-media.test.ts) | 验证：A. MultimodalSettings vision/stt 字段 | 测试组 |
| [`src/test/voice-input-engine.test.ts`](../../src/test/voice-input-engine.test.ts) | 验证：A. readVoiceEngine 纯函数 | 测试组 |
| [`src/test/water-banner-stability.test.ts`](../../src/test/water-banner-stability.test.ts) | 验证：STAB 提示条防抖 | 测试组 |
| [`src/test/water-poll-visibility.test.ts`](../../src/test/water-poll-visibility.test.ts) | 验证：WATER-POLL：事件驱动 + 30s 兜底 | 测试组 |
| [`src/test/web-search-card-not-grep.test.tsx`](../../src/test/web-search-card-not-grep.test.tsx) | 验证：WEBSEARCH-CARD web_search 报告不被当成 grep 结果 | 测试组 |
| [`src/test/wechat-bridge-core.test.ts`](../../src/test/wechat-bridge-core.test.ts) | 验证：wechat-bridge 核心 — 纯逻辑 | 测试组 |
| [`src/test/weilai-transport.test.ts`](../../src/test/weilai-transport.test.ts) | 验证：WEILAI-TRANSPORT | 测试组 |
| [`src/test/weilaiapi-catalog.test.ts`](../../src/test/weilaiapi-catalog.test.ts) | 验证：WEILAIAI 多分组目录合并 | 测试组 |
| [`src/test/weilaiapi-provider.test.ts`](../../src/test/weilaiapi-provider.test.ts) | 验证：WEILAIAI 模型目录与设置 | 测试组 |
| [`src/test/weilaiapi-settings-group.test.tsx`](../../src/test/weilaiapi-settings-group.test.tsx) | 验证：Weilai API 单窗格设置 | 测试组 |
| [`src/test/workflow-exec-real-ctx.test.ts`](../../src/test/workflow-exec-real-ctx.test.ts) | 验证：第 185 波 T6：provider 路径的 workflow 必须带真实 ctx | 测试组 |
| [`src/test/workflow-permission-parity.test.ts`](../../src/test/workflow-permission-parity.test.ts) | 验证：WF-1: workflow 内的危险 bash 命令必须被拒绝执行 | 测试组 |
| [`src/test/workflow-sandbox-wiring.test.ts`](../../src/test/workflow-sandbox-wiring.test.ts) | 验证：第 116 波：workflow 必须走沙箱 runner（无 eval 运行的接线判据） | 测试组 |
| [`src/test/workflow-sdk-glob-sandbox-mode.test.ts`](../../src/test/workflow-sdk-glob-sandbox-mode.test.ts) | 验证：WF-GLOB-5：sdk.glob 的越界判定跟着沙箱开关走 | 测试组 |
| [`src/test/workflow-sdk-glob.test.ts`](../../src/test/workflow-sdk-glob.test.ts) | 验证：WF-GLOB-1: 脚本里 sdk.glob 拿到的是结构化结果 | 测试组 |
| [`src/test/working-set-default-on.test.ts`](../../src/test/working-set-default-on.test.ts) | 验证：C03 工作集：默认配置下短历史零变化（WS-9） | 测试组 |
| [`src/test/working-set-prefix-ab.test.ts`](../../src/test/working-set-prefix-ab.test.ts) | 验证：C03 工作集：前缀缓存 A/B（WS-11） | 测试组 |
| [`src/test/working-set.test.ts`](../../src/test/working-set.test.ts) | 验证：C03 工作集：纯函数计划（WS-1 ~ WS-4） | 测试组 |
| [`src/test/workspace-frame.test.tsx`](../../src/test/workspace-frame.test.tsx) | 验证：WorkspaceFrame：三套皮肤的布局包裹 | 测试组 |
| [`src/test/worktree-conflict-open.test.ts`](../../src/test/worktree-conflict-open.test.ts) | 验证：D3-C：冲突文件路径与打开入口 | 测试组 |
| [`src/test/worktree-dirty-guard.test.ts`](../../src/test/worktree-dirty-guard.test.ts) | 验证：切换执行模式的防丢改动闸门（第 86 轮） | 测试组 |
| [`src/test/worktree-merge.test.ts`](../../src/test/worktree-merge.test.ts) | 验证：worktree 合并回主工作区 | 测试组 |
| [`src/test/write-order-race.test.ts`](../../src/test/write-order-race.test.ts) | 验证：WRITE-ORDER 同一行的两次写必须按调用顺序抵达引擎 | 测试组 |
| [`src/test/ws4-assistant-merge-cache-budget.test.ts`](../../src/test/ws4-assistant-merge-cache-budget.test.ts) | 验证：WS4-MERGE：合并缓存按字节预算 + LRU 逐出 | 测试组 |
| [`src/test/ws4-attachment-content-cache-budget.test.ts`](../../src/test/ws4-attachment-content-cache-budget.test.ts) | 验证：WS4-ATT-CACHE：附件正文同步缓存必须有界（32MB UTF-16 LRU） | 测试组 |
| [`src/test/ws4-backfill-no-hydrate.test.ts`](../../src/test/ws4-backfill-no-hydrate.test.ts) | 验证：WS4-BACKFILL：回填不 hydrate 从未打开过的会话 | 测试组 |
| [`src/test/ws4-behind-log-no-hydrate.test.ts`](../../src/test/ws4-behind-log-no-hydrate.test.ts) | 验证：WS4-NH：对账不 hydrate（正文不驻留） | 测试组 |
| [`src/test/ws4-compact-no-hydrate.test.ts`](../../src/test/ws4-compact-no-hydrate.test.ts) | 验证：WS4-COMPACT-NH：压缩不把从未打开过的会话正文读进内存 | 测试组 |
| [`src/test/ws4-hydrate-size-guard.test.ts`](../../src/test/ws4-hydrate-size-guard.test.ts) | 验证：超大日志 hydrate：无尺寸上限 + 尾部窗口 + 后台重建 | 测试组 |
| [`src/test/ws4-log-cache-budget.test.ts`](../../src/test/ws4-log-cache-budget.test.ts) | 验证：WS4-LC：日志镜像的条数/字节/全局 LRU 上界与 partial 元数据 | 测试组 |
| [`src/test/ws4-log-compact-budget.test.ts`](../../src/test/ws4-log-compact-budget.test.ts) | 验证：WS4-COMPACT：日志压缩的源文件大小闸门 | 测试组 |
| [`src/test/ws4-session-log-live-count.test.ts`](../../src/test/ws4-session-log-live-count.test.ts) | 验证：WS4-COUNT：流式活消息数（不 hydrate、不驻留正文） | 测试组 |
| [`src/test/zvec-runtime-service.test.ts`](../../src/test/zvec-runtime-service.test.ts) | 验证：zvec-grep runtime 路径规划 | 测试组 |
| [`src/test/zvec-tool-sync.test.ts`](../../src/test/zvec-tool-sync.test.ts) | 验证：zvec-grep 工具接入：双轨路由契约 | 测试组 |

<a id="files-21"></a>

## stacks/ · 工作流目录与清单

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`stacks/README.md`](../../stacks/README.md) | stacks/ —— 本地「技能包」描述（P2-7 的本地一半） | 文档标题/描述 |
| [`stacks/index.json`](../../stacks/index.json) | 配置或数据字段：schemaVersion、updatedAt、stacks | 字段名 |
| [`stacks/index.json.sig`](../../stacks/index.json.sig) | 签名文件（sig） | 资源归类 |
| [`stacks/review-pack/WORKFLOW.md`](../../stacks/review-pack/WORKFLOW.md) | review-pack · 工作流 | 文档标题/描述 |
| [`stacks/review-pack/codem-stack.json`](../../stacks/review-pack/codem-stack.json) | 配置或数据字段：name、version、description | 字段名 |

<a id="files-22"></a>

## tests/ · 项目级测试

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`tests/subagent.test.ts`](../../tests/subagent.test.ts) | 验证：SubagentManager | 测试组 |

<a id="files-23"></a>

## tools/ · 工程工具与验证规则

| 文件 | 作用或职责线索 | 证据 |
|---|---|---|
| [`tools/audit/allowlist.json`](../../tools/audit/allowlist.json) | 配置或数据字段：_comment、falseSuccess、file | 字段名 |
| [`tools/audit/check-command-parity.mjs`](../../tools/audit/check-command-parity.mjs) | 通信链路门禁：渲染侧协议命令 ↔ Rust COMMANDS 白名单 双向对齐 。 | 文件头 · analyzeCommandParity |
| [`tools/audit/check-doc-tokens.mjs`](../../tools/audit/check-doc-tokens.mjs) | 文档 ↔ 令牌对账： docs/ui-spec.md 里引用的每个 --token 必须在 CSS 里真的定义。 | 文件头 · definedTokens |
| [`tools/audit/check-gaplist.mjs`](../../tools/audit/check-gaplist.mjs) | 「唯一当前缺口清单」完整性门禁（第 127 轮，audit 第 17 道）。 | 文件头 |
| [`tools/audit/check-hot-tables.mjs`](../../tools/audit/check-hot-tables.mjs) | 校验 HOT_DOMAIN_TABLES 里的表名都真实存在（ tables.json 是 crud.list 的白名单来源）。 | 文件头 |
| [`tools/audit/check-node-syntax.mjs`](../../tools/audit/check-node-syntax.mjs) | 语法门禁（第 119 轮，audit 第 16 道）： 仓库里被跟踪的工具脚本必须语法正确 。 | 文件头 |
| [`tools/audit/check-row-builders.mjs`](../../tools/audit/check-row-builders.mjs) | 门禁： 行构造器必须覆盖它那张表的所有列 （第 54 轮立门） | 文件头 · schemaColumns |
| [`tools/audit/check-skill-packs.mjs`](../../tools/audit/check-skill-packs.mjs) | 技能包校验（P2-7）—— 仓库自带的 SKILL.md 也要过门禁。 | 文件头 · DESCRIPTION_LIMIT |
| [`tools/audit/check-stack-manifests.mjs`](../../tools/audit/check-stack-manifests.mjs) | Stack 清单校验（P2-7 的 本地包描述 ，不接市场）。 | 文件头 · validateStackManifest |
| [`tools/audit/check-write-return.mjs`](../../tools/audit/check-write-return.mjs) | ## 判据（第 55 轮实测后收紧：宁可少报，不许假阳） | 文件头 · scanWriteReturns |
| [`tools/audit/color-roles-threshold-drift.md`](../../tools/audit/color-roles-threshold-drift.md) | 颜色角色下限的阈值漂移评估（GAP-LIST O-39 第②步） | 文档标题/描述 |
| [`tools/audit/color-roles.json`](../../tools/audit/color-roles.json) | 配置或数据字段：_note、_measuredAt、unresolvedBudget | 字段名 |
| [`tools/audit/coverage-baseline.md`](../../tools/audit/coverage-baseline.md) | 覆盖率基线（棘轮的真源） | 文档标题/描述 |
| [`tools/audit/coverage-baseline.mjs`](../../tools/audit/coverage-baseline.mjs) | 覆盖率 棘轮 （ratchet）的度量工具（第 72 轮审计 A 项） | 文件头 · measure |
| [`tools/audit/coverage-per-file-baseline.json`](../../tools/audit/coverage-per-file-baseline.json) | 配置或数据字段：_note、_ratio、_minLines | 字段名 |
| [`tools/audit/coverage-per-file.mjs`](../../tools/audit/coverage-per-file.mjs) | 按文件的覆盖率地板 （第 96 轮，GAP-LIST 的 O-6）。 | 文件头 |
| [`tools/audit/diagnose-comment-strip.mjs`](../../tools/audit/diagnose-comment-strip.mjs) | 诊断：注释剥离是否会误吞真实代码 | 文件头 |
| [`tools/audit/fail-open-guard-allowlist.json`](../../tools/audit/fail-open-guard-allowlist.json) | 配置或数据字段：_note、_how_to_add、allowed | 字段名 |
| [`tools/audit/fingerprint-userdata.mjs`](../../tools/audit/fingerprint-userdata.mjs) | 用户数据指纹（第 121 轮）：让"走查/探针没有改用户数据"从 愿望 变成 可测量的判据 。 | 文件头 · fingerprint |
| [`tools/audit/gate-l3-fallbacks.mjs`](../../tools/audit/gate-l3-fallbacks.mjs) | L3 两态门控插入器（B0-2 批处理工具，长期保留） | 文件头 |
| [`tools/audit/gen-schema-sql.mjs`](../../tools/audit/gen-schema-sql.mjs) | Rust 侧 schema 资源的 自洽性门禁 （第 18 轮：真源已从 TS 切到 Rust 侧） | 文件头 |
| [`tools/audit/gen-storage-baseline.mjs`](../../tools/audit/gen-storage-baseline.mjs) | 生成 D 类（存储边界）迁移基线 allowlist（第 92 波） | 文件头 |
| [`tools/audit/knip-baseline.json`](../../tools/audit/knip-baseline.json) | 配置或数据字段：note、recordedAt、command | 字段名 |
| [`tools/audit/knip-gate.mjs`](../../tools/audit/knip-gate.mjs) | knip 的 棘轮闸门 （第 72 轮审计 A 项） | 文件头 |
| [`tools/audit/l1-legacy-engine-dependents.mjs`](../../tools/audit/l1-legacy-engine-dependents.mjs) | L1（删 sql.js）依赖面测量 （第 17 轮）。 | 文件头 · stripComments |
| [`tools/audit/motion-baseline.json`](../../tools/audit/motion-baseline.json) | 配置或数据字段：rawCubicBezier | 字段名 |
| [`tools/audit/no-eval.mjs`](../../tools/audit/no-eval.mjs) | 门禁： src/ 里 不许再出现 new Function / eval （第 103 波起逐步收口）。 | 文件头 · findEvalUses |
| [`tools/audit/output-schema-baseline.json`](../../tools/audit/output-schema-baseline.json) | 配置或数据字段：_note、covered、toolCountAtBaseline | 字段名 |
| [`tools/audit/output-schema-baseline.mjs`](../../tools/audit/output-schema-baseline.mjs) | 生成/更新结果契约采纳率基线（ output-schema-baseline.json ）。 | 文件头 |
| [`tools/audit/port-diff.mjs`](../../tools/audit/port-diff.mjs) | 端口模式失败清单对比（回归定位工具） | 文件头 |
| [`tools/audit/port-failure-clusters.mjs`](../../tools/audit/port-failure-clusters.mjs) | 把端口模式失败按 错误签名 聚类（第 13 轮：清零 74 个失败的第一步）。 | 文件头 |
| [`tools/audit/port-failure-table.mjs`](../../tools/audit/port-failure-table.mjs) | 把端口模式下的失败清单渲染成 Markdown 表格（P5 删除工作待办清单）。 | 文件头 |
| [`tools/audit/probe-guard.mjs`](../../tools/audit/probe-guard.mjs) | 走查/探针 安全护栏 （第 117 轮，O-10 的标准化落地）。 | 文件头 · DENY_RULES |
| [`tools/audit/probe-guard.selftest.mjs`](../../tools/audit/probe-guard.selftest.mjs) | probe-guard.mjs 的自证（第 117 轮，O-10）。进 npm run audit ，作为第 15 道门禁。 | 文件头 |
| [`tools/audit/provider-audit.mjs`](../../tools/audit/provider-audit.mjs) | Provider 分类审计：把「哪个插件、哪个文件、提供哪些服务、谁在消费、谁在 inject、 | 文件头 · PATHS |
| [`tools/audit/reachability-allowlist.json`](../../tools/audit/reachability-allowlist.json) | 配置或数据字段：_note、entries | 字段名 |
| [`tools/audit/reachability-scan.mjs`](../../tools/audit/reachability-scan.mjs) | 可达性审计（第 109 轮，从 .preview-shot/_reachability-scan.mjs 升级为 常驻门禁 ）。 | 文件头 · scanReachability |
| [`tools/audit/report-site-classification.json`](../../tools/audit/report-site-classification.json) | 配置或数据字段：_note、_how_to_triage、_counts | 字段名 |
| [`tools/audit/retro-interventions.mjs`](../../tools/audit/retro-interventions.mjs) | 复盘只读报告（P2-8）—— 从 本地会话史 里找出"用户一直在当人工环节"的地方。 | 文件头 · ROLES |
| [`tools/audit/scan-color-roles.mjs`](../../tools/audit/scan-color-roles.mjs) | 颜色用量注册表审计 （第 161 轮，对标 OpenBitFun 的 color-governance baseline；audit 第 20 道）。 | 文件头 · DEFAULT_FILES |
| [`tools/audit/scan-control-bytes.mjs`](../../tools/audit/scan-control-bytes.mjs) | scan-control-bytes.mjs ： 源码/文档里不许出现 ASCII 控制字节 ✓（第 46 波 ✓）。 | 文件头 |
| [`tools/audit/scan-fail-open-guards.mjs`](../../tools/audit/scan-fail-open-guards.mjs) | 「 问不到被当成否定 」扫描（第 87 轮，承接第 86 轮修的那个洞） | 文件头 |
| [`tools/audit/scan-false-success.mjs`](../../tools/audit/scan-false-success.mjs) | 审计门禁 #1 —— B 类「假成功」扫描器（第 88 波：从一次性脚本升级为门禁） | 文件头 · stripComments |
| [`tools/audit/scan-guard-bypass.mjs`](../../tools/audit/scan-guard-bypass.mjs) | 审计门禁 #3 —— C 类「守卫被绕过」扫描器（第 89 波） | 文件头 · scanGuardBypass |
| [`tools/audit/scan-motion-tokens.mjs`](../../tools/audit/scan-motion-tokens.mjs) | 动效棘轮： 除 --ease- 令牌定义处外，CSS 里不许出现裸 cubic-bezier(...) 。 | 文件头 · scanMotion |
| [`tools/audit/scan-regex-unicode.mjs`](../../tools/audit/scan-regex-unicode.mjs) | 正则 Unicode 安全扫描（第 98 轮新增）： 字符类里含非 BMP 字符却没有 u 标志 。 | 文件头 · walk |
| [`tools/audit/scan-report-sites.mjs`](../../tools/audit/scan-report-sites.mjs) | 全仓 上报点分诊 扫描（第 90 轮，承接第 88 轮的"发现 ≠ 失败"）。 | 文件头 |
| [`tools/audit/scan-silent-write.mjs`](../../tools/audit/scan-silent-write.mjs) | 审计门禁 #2 —— A 类「静默空写」扫描器（第 88 波：从一次性脚本升级为门禁） | 文件头 · scanSilentWrites |
| [`tools/audit/scan-storage-boundary.mjs`](../../tools/audit/scan-storage-boundary.mjs) | 审计门禁 #4 —— D 类「存储边界」（第 92 波） | 文件头 · scanStorageBoundary |
| [`tools/audit/scan-style-literals.mjs`](../../tools/audit/scan-style-literals.mjs) | 样式"写死值" 棘轮 门禁（第 155 轮 P0-4，audit 第 19 道）。 | 文件头 · DEFAULT_FILES |
| [`tools/audit/scan-token-hygiene.mjs`](../../tools/audit/scan-token-hygiene.mjs) | 设计令牌 卫生 门禁（第 155 轮 P0-1，audit 第 18 道）。 | 文件头 · DEFAULT_FILES |
| [`tools/audit/scan-unrouted-db.mjs`](../../tools/audit/scan-unrouted-db.mjs) | 全仓扫描： 生产模块 里"还在直接读旧库、且完全没有接端口"的文件。 | 文件头 · scan |
| [`tools/audit/show-failures.mjs`](../../tools/audit/show-failures.mjs) | 打印 vitest JSON 报告里的失败明细（文件 → 用例 → 首行断言信息）。 | 文件头 |
| [`tools/audit/storage-coverage.mjs`](../../tools/audit/storage-coverage.mjs) | 仓储覆盖率门禁（P2）：把"82 个仓储方法实现了多少"变成一个 可复跑、会自己变红 的数字。 | 文件头 · scanRequiredMethods |
| [`tools/audit/storage-inventory.mjs`](../../tools/audit/storage-inventory.mjs) | 存储调用面盘点（P0，第 92 波） | 文件头 |
| [`tools/audit/storage-quiet-log-allowlist.json`](../../tools/audit/storage-quiet-log-allowlist.json) | 配置或数据字段：$comment、entries、file | 字段名 |
| [`tools/audit/style-literals-baseline.json`](../../tools/audit/style-literals-baseline.json) | 配置或数据字段：_note、_measuredAt、raw | 字段名 |
| [`tools/audit/verify-gate-placement.mjs`](../../tools/audit/verify-gate-placement.mjs) | 门控落点结构校验（B6 批，长期保留） | 文件头 |
| [`tools/audit/wasm-removal-readiness.mjs`](../../tools/audit/wasm-removal-readiness.mjs) | "WASM 引擎可删除性"评估 （第 27 轮）。 | 文件头 · assess |
| [`tools/bench/coldstart-baseline.json`](../../tools/bench/coldstart-baseline.json) | 配置或数据字段：version、runs、settleSeconds | 字段名 |
| [`tools/bench/coldstart-median.mjs`](../../tools/bench/coldstart-median.mjs) | 冷启动 / 稳态基准（第 124 轮，O-7 口径补强）： N 次取中位数 ，绝不拿单次读数当基线。 | 文件头 |
| [`tools/bench/db-scale.mjs`](../../tools/bench/db-scale.mjs) | 规模基准：Rust 引擎（codem-db-cli） | 文件头 |
| [`tools/bench/memory-bound.mjs`](../../tools/bench/memory-bound.mjs) | 大文档批处理的 内存 基准（Rust CLI 子进程） | 文件头 · main |
| [`tools/bench/soak-maintenance-500k.mjs`](../../tools/bench/soak-maintenance-500k.mjs) | 500k / 201 MB 单会话 soak 的 物理下界 基准（不进应用、不经过 IPC）。 | 文件头 |
| [`tools/build/stage-host-sidecar.mjs`](../../tools/build/stage-host-sidecar.mjs) | 把 桌面网关共享 UI 放进安装包（ADR-0005 M4）。 | 文件头 |
| [`tools/docs/file-inventory.mjs`](../../tools/docs/file-inventory.mjs) | 从 Git 路径和工作树中的职责证据生成逐文件目录，或只读检查漂移。 | 文件头 · isEligible |
| [`tools/docs/file-inventory.test.mjs`](../../tools/docs/file-inventory.test.mjs) | 验证：从文件头、文档标题和测试组提取职责，排除运行材料 | 用例 |
| [`tools/docs/project-guide-lib.mjs`](../../tools/docs/project-guide-lib.mjs) | 项目文档集（docs/project-guide）的新鲜度检查与基线同步。 | 文件头 · ROOT |
| [`tools/docs/update-project-guide.mjs`](../../tools/docs/update-project-guide.mjs) | 项目文档集（docs/project-guide）基线的同步 / 检查。 | 文件头 |
| [`tools/dsh-completion-gate/README.md`](../../tools/dsh-completion-gate/README.md) | dsh-completion-gate | 文档标题/描述 |
| [`tools/dsh-completion-gate/index.js`](../../tools/dsh-completion-gate/index.js) | 提供接口：name、inject、apply | 导出 |
| [`tools/dsh-completion-gate/package.json`](../../tools/dsh-completion-gate/package.json) | 配置或数据字段：name、version、private | 字段名 |
| [`tools/eval/ab-report.mjs`](../../tools/eval/ab-report.mjs) | A/B 报告：同一个臂、同一批任务、两个构建 （第 109 波）。 | 文件头 · abCompare |
| [`tools/eval/ab-report.mutation.mjs`](../../tools/eval/ab-report.mutation.mjs) | ab-report.mjs 的 变异自证 （第 109 波）。 | 文件头 |
| [`tools/eval/ab-report.selftest.mjs`](../../tools/eval/ab-report.selftest.mjs) | ab-report.mjs 的 自测 （第 109 波）。 | 文件头 |
| [`tools/eval/audit-codem-record.mjs`](../../tools/eval/audit-codem-record.mjs) | 单条 Codem 记录的判定辅助 （第 106 波）：给一个 session id（或任务 id）， | 文件头 |
| [`tools/eval/codem-record-integrity.mjs`](../../tools/eval/codem-record-integrity.mjs) | 「这段会话有没有 访问到工作区之外的答案 」的唯一判据（第 101 波抽出）。 | 文件头 · SELF_RESTORE_RE |
| [`tools/eval/codem-records-report.mjs`](../../tools/eval/codem-records-report.mjs) | 出「真实仓库档（Codem 应用实测）」的汇总报告。 | 文件头 |
| [`tools/eval/context-os-replay.mjs`](../../tools/eval/context-os-replay.mjs) | 25 号文 P2：上下文 OS 的 纯函数回放 （ tools/eval/context-os-replay.mjs ）。 | 文件头 · loadProductCore |
| [`tools/eval/dedupe-runs.mjs`](../../tools/eval/dedupe-runs.mjs) | 收尾整理重复运行号（按 (caseId, 原始 run 号) 归一） —— 第 122 波，纯函数 + CLI。 | 文件头 · PARK_FROM |
| [`tools/eval/drivers/dsh-driver.mjs`](../../tools/eval/drivers/dsh-driver.mjs) | DSH 侧（control 臂）的 driver —— 调 dsh --profile headless --json 。 | 文件头 |
| [`tools/eval/normalize-codem-records.mjs`](../../tools/eval/normalize-codem-records.mjs) | Codem 臂记录 → 成对比较记录 的规范化（第 106 波）。 | 文件头 · normalizeCodemRecord |
| [`tools/eval/normalize-codem-records.mutation.mjs`](../../tools/eval/normalize-codem-records.mutation.mjs) | normalize-codem-records.mjs 的 变异自证 （第 106 波）。 | 文件头 |
| [`tools/eval/normalize-codem-records.selftest.mjs`](../../tools/eval/normalize-codem-records.selftest.mjs) | normalize-codem-records.mjs 的 自测 （第 106 波）。 | 文件头 |
| [`tools/eval/paired-report.mjs`](../../tools/eval/paired-report.mjs) | 成对评测（paired evaluation）的 方法学核心 —— 把 | 文件头 · ARMS |
| [`tools/eval/paired-report.mutation.mjs`](../../tools/eval/paired-report.mutation.mjs) | 变异自证：把 paired-report.mjs 的 关键那一行 逐条改坏， | 文件头 |
| [`tools/eval/paired-report.selftest.mjs`](../../tools/eval/paired-report.selftest.mjs) | paired-report.mjs 的自测 —— 每条断言都必须 能变红 。 | 文件头 |
| [`tools/eval/pipeline.mutation.mjs`](../../tools/eval/pipeline.mutation.mjs) | 评测链路的 变异自证 —— 证明 pipeline.selftest.mjs 真的会红。 | 文件头 |
| [`tools/eval/pipeline.selftest.mjs`](../../tools/eval/pipeline.selftest.mjs) | 评测链路自测 —— 证明这把尺子 真的会区分对错 ，而不是一个恒绿的装饰。 | 文件头 |
| [`tools/eval/real-machine/README.md`](../../tools/eval/real-machine/README.md) | 真机验证（打包 exe + 隔离副本） | 文档标题/描述 |
| [`tools/eval/real-machine/prepare-copy.mjs`](../../tools/eval/real-machine/prepare-copy.mjs) | 真机验证的 隔离副本 准备（只读真实数据根，所有写入都落在副本）。 | 文件头 |
| [`tools/eval/real-machine/verify.mjs`](../../tools/eval/real-machine/verify.mjs) | 真机验证驱动器（CDP，只连本机 9222；只对 副本数据根 操作）。 | 文件头 |
| [`tools/eval/record-append.mjs`](../../tools/eval/record-append.mjs) | 记录追加的"重复键"处置 （第 117 波）—— 纯函数，便于判据钉住。 | 文件头 · PARK_BASE |
| [`tools/eval/repo-paired-report.mjs`](../../tools/eval/repo-paired-report.mjs) | Codem vs DSH 成对报告 （第 106 波）：读两个臂的记录，出结论。 | 文件头 |
| [`tools/eval/repo-workspace.mjs`](../../tools/eval/repo-workspace.mjs) | 真实仓库档的 评测工作区 ：造出一份"只有 bug 状态这一个提交"的仓库。 | 文件头 · git |
| [`tools/eval/run-arm.mjs`](../../tools/eval/run-arm.mjs) | 跑一条臂（arm）在冻结任务集上的表现，产出 paired-report.mjs 能直接吃的记录。 | 文件头 · TASK_SETS |
| [`tools/eval/run-repo-arm.mjs`](../../tools/eval/run-repo-arm.mjs) | 真实仓库档的执行器。 | 文件头 |
| [`tools/eval/scenarios/context-epochs.jsonl`](../../tools/eval/scenarios/context-epochs.jsonl) | 场景记录：kind、id、description | 字段名 |
| [`tools/eval/scenarios/doc-sync-gate.jsonl`](../../tools/eval/scenarios/doc-sync-gate.jsonl) | 场景记录：kind、id、description | 字段名 |
| [`tools/eval/scenarios/working-set.jsonl`](../../tools/eval/scenarios/working-set.jsonl) | 场景记录：kind、id、description | 字段名 |
| [`tools/eval/stubs/noop-agent.mjs`](../../tools/eval/stubs/noop-agent.mjs) | 桩臂： 什么都不做 （不修任何东西），可选地交回一份用量。 | 文件头 |
| [`tools/eval/stubs/reference-solver.mjs`](../../tools/eval/stubs/reference-solver.mjs) | 桩臂：把 参考解 写进工作区，可选地交回一份用量。 | 文件头 |
| [`tools/eval/tasks-coding.mjs`](../../tools/eval/tasks-coding.mjs) | 第二档任务集 —— 专测「写代码 / 改 bug / 调试」 ，也就是用户真正关心的那件事。 | 文件头 · TASKS |
| [`tools/eval/tasks-coding.selftest.mjs`](../../tools/eval/tasks-coding.selftest.mjs) | 第二档（编码档）任务集的 自证 —— 与第一档同一套纪律： | 文件头 |
| [`tools/eval/tasks-repo.mjs`](../../tools/eval/tasks-repo.mjs) | 第三档任务集 —— 真实仓库档 ：在我们自己的代码库上做，测的是"能不能在大工程里找到并修对"。 | 文件头 · REPO_ROOT |
| [`tools/eval/tasks.mjs`](../../tools/eval/tasks.mjs) | 冻结的任务集 —— 「同模型、水平与 token 消耗不差于 DSH」这把尺子的 被测对象 。 | 文件头 · TASKS |
| [`tools/fixtures/make-pptx-fixture.py`](../../tools/fixtures/make-pptx-fixture.py) | 定义：tiny_png、main | 声明 |
| [`tools/handoff/handoff.mjs`](../../tools/handoff/handoff.mjs) | 交接脚本。status 使用当前源码与文档；check/retest 保留导航和冷库迁移专项复测。 | 文件头 |
| [`tools/handoff/prompt.mjs`](../../tools/handoff/prompt.mjs) | 从当前交接文档生成提示词，版本由 package.json 提供。只读运行。 | 文件头 |
| [`tools/library-ops/README.md`](../../tools/library-ops/README.md) | tools/library-ops —— 美术资源制作辅助 | 文档标题/描述 |
| [`tools/library-ops/layout-guide-solid.png`](../../tools/library-ops/layout-guide-solid.png) | 图像素材（png） | 资源归类 |
| [`tools/library-ops/layout-guide.png`](../../tools/library-ops/layout-guide.png) | 图像素材（png） | 资源归类 |
| [`tools/maintenance/clean-dev-artifacts.mjs`](../../tools/maintenance/clean-dev-artifacts.mjs) | 开发中间产物清理（ 先出计划，--apply 才真删 ） | 文件头 |
| [`tools/maintenance/clean-orphan-dev.mjs`](../../tools/maintenance/clean-orphan-dev.mjs) | 清理崩溃/强杀后残留的 Vite dev server（端口 1420）。 | 文件头 |
| [`tools/maintenance/clean-orphan-test-browsers.mjs`](../../tools/maintenance/clean-orphan-test-browsers.mjs) | 清理多轮测试遗留的无头 Edge。 | 文件头 |
| [`tools/maintenance/read-only-db.mjs`](../../tools/maintenance/read-only-db.mjs) | 只读钻取的唯一实现： 打开真库的副本，真库一个字节、一个 mtime 都不动 。 | 文件头 · DB_SIBLINGS |
| [`tools/market/gen-key.mjs`](../../tools/market/gen-key.mjs) | 生成 Codem stack 市场签名密钥对（RSA-PSS 3072 / SHA-256）。 | 文件头 |
| [`tools/market/market-public-key.pem`](../../tools/market/market-public-key.pem) | PEM 密钥材料（pem） | 资源归类 |
| [`tools/market/sign-index.mjs`](../../tools/market/sign-index.mjs) | 给 stacks/index.json 签名（RSA-PSS / SHA-256 / saltLength 32）。 | 文件头 |
| [`tools/marketing/verify-context-os-claims.mjs`](../../tools/marketing/verify-context-os-claims.mjs) | Context OS 宣传页 — 承诺追溯门禁。 | 文件头 |
| [`tools/migrate/bite-reconcile.mjs`](../../tools/migrate/bite-reconcile.mjs) | 对账工具的 咬合测试 （bite test）。 | 文件头 |
| [`tools/migrate/lib/digest.mjs`](../../tools/migrate/lib/digest.mjs) | 与 Rust 侧 codem-db/src/migrate.rs::value_bytes 逐字节一致 的摘要实现。 | 文件头 · digestRows |
| [`tools/migrate/storage-migrate.mjs`](../../tools/migrate/storage-migrate.mjs) | 存储迁移与对账工具（P4；L1 之后重写为 Rust CLI 的薄封装 ） | 文件头 |
| [`tools/mobile/build-db-arm64.mjs`](../../tools/mobile/build-db-arm64.mjs) | 构建 aarch64 Linux 的 codem-db-cli （移动端本机 Host 用）。 | 文件头 |
| [`tools/mutate/README.md`](../../tools/mutate/README.md) | 变异自证（ tools/mutate/ ） | 文档标题/描述 |
| [`tools/mutate/check-artifacts.mjs`](../../tools/mutate/check-artifacts.mjs) | 变异产物闸门（ MUTATE-ARTIFACT-1 ，第 191 波新增）。 | 文件头 · checkArtifacts |
| [`tools/mutate/registry.json`](../../tools/mutate/registry.json) | 配置或数据字段：_how_to_triage、_waves、provider-key-removal-256 | 字段名 |
| [`tools/mutate/run.mjs`](../../tools/mutate/run.mjs) | 变异自证运行器（第 191 波新增， 进 git —— 这是 O-53 的答案）。 | 文件头 · specFingerprint |
| [`tools/mutate/specs/audit-228.json`](../../tools/mutate/specs/audit-228.json) | 变异验证：第 228 波·审计轮：四个独立审计（压缩核心 / 压缩生命周期 / 记忆提取 / 记忆注入）挖出的真缺陷的修复自证。压缩侧：保留集预算必须看得见工具结… | description |
| [`tools/mutate/specs/audit-228b.json`](../../tools/mutate/specs/audit-228b.json) | 变异验证：第 228 波·审计轮第二批：把审计报告里「已定位待修」的五条 + 两处诚实性缺口修掉并自证 —— 跨所有桶的总量上限、payload 超预算拒绝自动写… | description |
| [`tools/mutate/specs/audit-228c.json`](../../tools/mutate/specs/audit-228c.json) | 变异验证：第 228 波·审计轮第三批（自查改动过的代码）：压缩侧的「最近 3 轮」保底又被标记顶替（任何压缩标记都不算一轮）、保留条数为 0 时的防御闸（sli… | description |
| [`tools/mutate/specs/audit-228d.json`](../../tools/mutate/specs/audit-228d.json) | 变异验证：第 228 波·审计轮第三批（对改动过的代码再审计一轮）：压缩侧 —— 手动压缩的级联摘要永不参与裁剪（唯一副本，原来会被裁到 0）、标记预算按在场段数… | description |
| [`tools/mutate/specs/audit-228e.json`](../../tools/mutate/specs/audit-228e.json) | 变异验证：第 228 波·审计轮第四批：导入越过闸门要如实告知（导入是用户动作 ⇒ 放行，但必须说清此后的自动写入会被拒）、批量更新逐条带回失败原因（单值 las… | description |
| [`tools/mutate/specs/audit-228f.json`](../../tools/mutate/specs/audit-228f.json) | 变异验证：第 228 波·审计轮第五批（第四轮审计抓到的高危形态）：手动压缩在「最后一条是压缩标记」时会把整段可见历史（含最近 3 轮）删光（折叠把保留集清空而手… | description |
| [`tools/mutate/specs/audit-228g.json`](../../tools/mutate/specs/audit-228g.json) | 变异验证：第 228 波·审计轮第六批（第五轮审计的 7 条里可复现的部分）：自动路径所有「没压成」的出口统一返回 -1（原来返回 0 被调用方当成一次成功压缩… | description |
| [`tools/mutate/specs/backend-host-lifecycle-audit.json`](../../tools/mutate/specs/backend-host-lifecycle-audit.json) | 变异验证：Host 取消/启动失败返回语义与共享工作区文本分页行为 | description |
| [`tools/mutate/specs/backend-rust-file-gateway.json`](../../tools/mutate/specs/backend-rust-file-gateway.json) | 变异验证：Rust 整文件 base64 字节上限与网关 UTF-8 EOF 边界 | description |
| [`tools/mutate/specs/background-compaction-242.json`](../../tools/mutate/specs/background-compaction-242.json) | 变异验证：用户无感的后台软压缩：软水位门控、后台摘要失败不写兜底、取消后绝不提交、run 入口取消上一回合后台任务、普通水位横幅保持静默。相应判据见 src/te… | description |
| [`tools/mutate/specs/batch-prune-log-only-232.json`](../../tools/mutate/specs/batch-prune-log-only-232.json) | 变异验证：批次修剪只进日志（用户 2026-10-17：「不再报了这个提示了」）：凭据已丢、无可介入动作 ⇒ 撤掉 advisory（AGENTS §4 口径），… | description |
| [`tools/mutate/specs/bench-evidence-191.json`](../../tools/mutate/specs/bench-evidence-191.json) | 变异验证：第 191 波（O-54）：对标取证落进仓库（docs/BENCH-EVIDENCE.md）+ 判据 BENCH-EVIDENCE-1（BE-1…BE-… | description |
| [`tools/mutate/specs/browser-probe-cdp.mjs`](../../tools/mutate/specs/browser-probe-cdp.mjs) | 变异波次：真实渲染探针 从 --dump-dom 换成 CDP 之后，判据还红得动吗？ | 文件头 |
| [`tools/mutate/specs/bytes-191.json`](../../tools/mutate/specs/bytes-191.json) | 变异验证：第 191 波：字节数人读形态收敛成单一来源（BYTES-SINGLE-SOURCE）的变异自证 | description |
| [`tools/mutate/specs/chatpanel-completion-outcome-254.json`](../../tools/mutate/specs/chatpanel-completion-outcome-254.json) | 变异验证：ChatPanel 完成态必须由 assistant metadata.turnOutcome 驱动；失败/中止/未验证/旧记录不报完成，隐藏 nudg… | description |
| [`tools/mutate/specs/cmd-arg-192.json`](../../tools/mutate/specs/cmd-arg-192.json) | 变异验证：O-43： .cmd/.bat 启动参数的放行面与拒绝面（CMD-ARG-1 / CMD-ARG-2，真 cmd.exe 端到端）。运行面是 cargo… | description |
| [`tools/mutate/specs/compaction-headroom.mjs`](../../tools/mutate/specs/compaction-headroom.mjs) | 变异波次：压缩后留余量（避免「压完下一轮又满」）。 | 文件头 |
| [`tools/mutate/specs/compaction-loop-237.json`](../../tools/mutate/specs/compaction-loop-237.json) | 变异验证：压缩死循环与误判回归（第 237 波）：模型窗口按供应商目录推断并升级旧缓存、单用户长 turn 的轮次保底不得突破 token 预算、marker 使… | description |
| [`tools/mutate/specs/context-continuity-243.json`](../../tools/mutate/specs/context-continuity-243.json) | 变异验证：上下文连续性：Session Brief 用户原话锚点、压缩后注入、FTS+子串混合检索、压缩窗口内 deferred 工具目录冻结与技能指令尾部化。判… | description |
| [`tools/mutate/specs/context-invariants-236.json`](../../tools/mutate/specs/context-invariants-236.json) | 变异验证：第 236 波·不变量与 notes/memory 回归（2026-11-07 独立复核）：D3 要求自动 switch 不调用 handoff_to_… | description |
| [`tools/mutate/specs/context-memory-228.json`](../../tools/mutate/specs/context-memory-228.json) | 变异验证：第 228 波（用户要求）：①压缩改成 按距离分档 —— 近端最近 3 轮绝不切断（token 收缩只许切更老的部分）、中间档走确定性结构化要点（不调… | description |
| [`tools/mutate/specs/context-p0-handoff-236.json`](../../tools/mutate/specs/context-p0-handoff-236.json) | 变异验证：第 236 波·上下文契约（2026-11-07 独立复核）：25 P0-0 要求 context_epochs.handoff_json 可空、swi… | description |
| [`tools/mutate/specs/contrast-191.mjs`](../../tools/mutate/specs/contrast-191.mjs) | 变异自证： CR-CONTRAST-1 （亮度阈值单一来源，GAP-LIST O-39，第 191 波）。 | 文件头 |
| [`tools/mutate/specs/custom-provider-unified-save.mjs`](../../tools/mutate/specs/custom-provider-unified-save.mjs) | 变异波次：自定义 Provider 的「添加」必须并入规范保存流程。 | 文件头 |
| [`tools/mutate/specs/dark-restraint-238.json`](../../tools/mutate/specs/dark-restraint-238.json) | 变异验证：默认暗色皮肤克制配色：停止键改中性深色面（悬停才露危险边界）、文档索引失败胶囊改中性胶囊 + 红点，不再用高饱和粉红整块/描边 —— 2 条变异 | description |
| [`tools/mutate/specs/data-home-230.mjs`](../../tools/mutate/specs/data-home-230.mjs) | 变异自证（第 230 波 · 判据 ISO-S1 … ISO-S6 ）：隔离数据根 CODEM_DATA_HOME 的 接线 。 | 文件头 |
| [`tools/mutate/specs/datahome-behavior-230.mjs`](../../tools/mutate/specs/datahome-behavior-230.mjs) | 变异自证（第 230 波 · Rust 侧行为判据）： CODEM_DATA_HOME 的 语义 | 文件头 |
| [`tools/mutate/specs/deepseek-web-tools-233.json`](../../tools/mutate/specs/deepseek-web-tools-233.json) | 变异验证：第 233 波：DeepSeek Search / Fetch 接入（web_search 优先后端 + 新 web_fetch 工具 + 设置开关）。… | description |
| [`tools/mutate/specs/delegation-legibility-194.json`](../../tools/mutate/specs/delegation-legibility-194.json) | 变异验证：第 194 波（GAP-LIST O-56）：委派注入的 可辨认性 （id 前缀 + 界面认它）与 同 id 覆盖 ，以及新会话 标题去重 。真机现场：… | description |
| [`tools/mutate/specs/deliverable-cards-239.json`](../../tools/mutate/specs/deliverable-cards-239.json) | 变异验证：DSH 风格逐轮交付卡片（第 239 波）：present 工具注册/文件校验、成功与非成功的过滤、逐轮合并缓存刷新、超过 4 个折叠、MessageB… | description |
| [`tools/mutate/specs/demoted-signal-merge-leak-231.mjs`](../../tools/mutate/specs/demoted-signal-merge-leak-231.mjs) | 变异自证（第 231 波 · 独立审计三条：A1 降级无信号 / A2 合并继承作用域 / A3 副本失败漏目录）。 | 文件头 |
| [`tools/mutate/specs/doc-blob-extension-241.json`](../../tools/mutate/specs/doc-blob-extension-241.json) | 变异验证：文档索引入口：blob 路径无扩展名时用原始文件名 / MIME 分派提取与渲染（修复粘贴/上传图片被误判为“不支持的文件类型 .”） | description |
| [`tools/mutate/specs/docs-key-tracking.mjs`](../../tools/mutate/specs/docs-key-tracking.mjs) | 变异波次：关键文档强制入库（.gitignore negation + 判据）。 | 文件头 |
| [`tools/mutate/specs/dsh-cua-mcp-252.json`](../../tools/mutate/specs/dsh-cua-mcp-252.json) | 变异验证：把 DSH Computer Use（Next）原样接入 Codem：复用随 Tauri resources 打包的 MIT DSH CUA 代码、Wi… | description |
| [`tools/mutate/specs/dsh-external-pnpm-248.json`](../../tools/mutate/specs/dsh-external-pnpm-248.json) | 变异验证：DSH 外部插件升级：DSH profile 由 pnpm 管理（含 link: 本地依赖），Codem 必须用 DSH 运行时的 pnpm 做 vie… | description |
| [`tools/mutate/specs/event-retention-settings-ui.json`](../../tools/mutate/specs/event-retention-settings-ui.json) | 变异验证：设置页展示真实项目路径并提供单一真源的事件归档配置入口与写后确认 | description |
| [`tools/mutate/specs/file-preview-chrome-245.json`](../../tools/mutate/specs/file-preview-chrome-245.json) | 变异验证：右栏文件预览栏：文件名单行截断、操作按钮固定可见；放大进入全屏并可用 Esc 退出；HTML 预览提供默认浏览器打开。判据见 renderer-robu… | description |
| [`tools/mutate/specs/fold-long-turn.mjs`](../../tools/mutate/specs/fold-long-turn.mjs) | 变异波次：长回合里折叠陈旧工具输出（2026-10-19 用户实报"3–5 个长对话就满"）。 | 文件头 |
| [`tools/mutate/specs/fold-tool-args.mjs`](../../tools/mutate/specs/fold-tool-args.mjs) | 变异波次：旧工具参数折叠（write/edit/multi_edit，最近 2 次不动）。 | 文件头 |
| [`tools/mutate/specs/guidance-persist-attachments.mjs`](../../tools/mutate/specs/guidance-persist-attachments.mjs) | 变异波次： 运行中追加的消息必须可见、附件必须到模型 。 | 文件头 |
| [`tools/mutate/specs/handoff-new-session.mjs`](../../tools/mutate/specs/handoff-new-session.mjs) | 变异波次：移交给新对话（标题唯一化 + 新建会话工具 + 路由规则）。 | 文件头 |
| [`tools/mutate/specs/index-call-192.json`](../../tools/mutate/specs/index-call-192.json) | 变异验证：第 192 波真机验证抓到的回归：消息查询索引的写穿丢了接收者（ this ）—— 真机 1.16.300 上每条消息的索引写入都抛，而全量单测全绿。判… | description |
| [`tools/mutate/specs/json-repair-192.json`](../../tools/mutate/specs/json-repair-192.json) | 变异验证：第 192 波真机实测的提取缺陷：模型 JSON 的字符串值里有 未转义的双引号 （ \ | description |
| [`tools/mutate/specs/light-ink-244.json`](../../tools/mutate/specs/light-ink-244.json) | 变异验证：亮色 v5 墨白画廊：中性灰白壳层、纯白工作区、近黑主操作、古铜小面积强调；选中态不再整行铺 accent；状态色按对比度校准；暗色档保持不变。判据见… | description |
| [`tools/mutate/specs/lma-engine-195.json`](../../tools/mutate/specs/lma-engine-195.json) | 变异验证：O-57：会话活动时间 sessions.last_message_at 由引擎维护（消息写入 / 日志回放 / 打开时回填三条路径），语义是 MAX(… | description |
| [`tools/mutate/specs/memory-approve-196.json`](../../tools/mutate/specs/memory-approve-196.json) | 变异验证：第 196 波：记忆写入审批的两项改动 —— ①自动提取按条目判作用域（对话级默认直接生效、项目级默认待批准、平台级只能手写、 拿不准归对话级 ）；②待… | description |
| [`tools/mutate/specs/memory-approve-detail-226.json`](../../tools/mutate/specs/memory-approve-detail-226.json) | 变异验证：第 226 波（用户直报「记忆系统里审批时看不到详细信息，没法判断该不该通过」）：待批准条目 双击展开 完整内容与判断依据（作用域/生效范围/归属/来源… | description |
| [`tools/mutate/specs/memory-badge-192.json`](../../tools/mutate/specs/memory-badge-192.json) | 变异验证：O-45 / S4：外壳级「待批准记忆」角标（MEM-BADGE-1/1b/2/3）。每条变异都把实现改坏，期望对应判据变红。 | description |
| [`tools/mutate/specs/memory-budget-191.json`](../../tools/mutate/specs/memory-budget-191.json) | 变异验证：第 191 波：记忆 payload 体积预算（O-36）、order 补齐落库（O-37）、迁移被拒后的内存回滚（O-47）的变异自证 | description |
| [`tools/mutate/specs/memory-checkup-191.mjs`](../../tools/mutate/specs/memory-checkup-191.mjs) | 第 191 波变异自证： 设置面板 → 记忆体检 的 ctx 接线（GAP-LIST O-44 / 判据 MEM-CHECK-5a-行为 、 MEM-CHECK-… | 文件头 |
| [`tools/mutate/specs/memory-dedup-197.json`](../../tools/mutate/specs/memory-dedup-197.json) | 变异验证：第 197 波（用户报的三件事）：①写入前查重必须挡住「换了个说法」的重复（旧口径只剩 key 逐字/前 50 字符逐字相等，真机 23 对近似重复一对… | description |
| [`tools/mutate/specs/memory-ipc-191.json`](../../tools/mutate/specs/memory-ipc-191.json) | 变异验证：第 191 波 O-52：记忆整份写的放大倍数必须被量化（无变化不写这条防线不许丢；落库字节必须是整份） | description |
| [`tools/mutate/specs/memory-pending-scroll-231.mjs`](../../tools/mutate/specs/memory-pending-scroll-231.mjs) | 变异自证（第 231 波 · 判据 MPS-231-1..4 ）： | 文件头 |
| [`tools/mutate/specs/memory-placement-191.json`](../../tools/mutate/specs/memory-placement-191.json) | 变异验证：第 191 波 O-49 / O-50：附录落点（不许顶掉稳定前缀）、每轮固定开销棘轮、空记忆只留哨兵 | description |
| [`tools/mutate/specs/memory-quick-toggle.mjs`](../../tools/mutate/specs/memory-quick-toggle.mjs) | 变异波次：待批准区「以后不再逐条批准」一键关掉项目级审批。 | 文件头 |
| [`tools/mutate/specs/memory-rejection-200.json`](../../tools/mutate/specs/memory-rejection-200.json) | 变异验证：第 200 波：用户拒绝过的同类记忆不再自动写入、也不再请求批准；用户主动要求记住的放行（且直接生效）。判据 REJ-1..8 + MEM-CHECK-… | description |
| [`tools/mutate/specs/narrow-containers.mjs`](../../tools/mutate/specs/narrow-containers.mjs) | 变异波次：窄容器自适应（ @container ）。 | 文件头 |
| [`tools/mutate/specs/panel-other-pending-230.mjs`](../../tools/mutate/specs/panel-other-pending-230.mjs) | 变异自证（第 230 波 · 判据 MOP-1 … MOP-5 ）：记忆面板「本处 0 条、别处还有」那一行。 | 文件头 |
| [`tools/mutate/specs/pending-scope-199.json`](../../tools/mutate/specs/pending-scope-199.json) | 变异验证：第 199 波：待批准条目必须显示作用域（用户真机直报「没显示类型是平台级、项目级还是对话级，我没法判断是否批准」）—— 面板补齐作用域徽标，文案收敛到… | description |
| [`tools/mutate/specs/pet-window-tokens-246.json`](../../tools/mutate/specs/pet-window-tokens-246.json) | 变异验证：宠物独立窗口的悬停气泡/状态卡：补全 pet-window.css 中缺失的圆角、字号、文字色与精灵层级令牌。判据见 pet-system 的「宠物窗口… | description |
| [`tools/mutate/specs/portable-node-find.json`](../../tools/mutate/specs/portable-node-find.json) | 变异验证：zvec 与 portable-node 复用唯一的深度受限 node.exe 查找实现 | description |
| [`tools/mutate/specs/project-guide-current-entry.json`](../../tools/mutate/specs/project-guide-current-entry.json) | 变异验证：当前接手入口头部基线与交接命令输出必须和源码版本一致 | description |
| [`tools/mutate/specs/project-id-191.mjs`](../../tools/mutate/specs/project-id-191.mjs) | O-46（ project-id-191 ）： 项目身份在 executor / 后台路径上的唯一来源 的变异自证。 | 文件头 |
| [`tools/mutate/specs/prompt-cache-191.json`](../../tools/mutate/specs/prompt-cache-191.json) | 变异验证：第 191 波 O-48：服务端前缀缓存读数必须可复核（缺报不许编成 0）且必须真的打出来 | description |
| [`tools/mutate/specs/provider-key-removal-256.json`](../../tools/mutate/specs/provider-key-removal-256.json) | 变异验证：Clearing a provider API key removes its sealed value and decrypted cache so… | description |
| [`tools/mutate/specs/raw-context-metric.mjs`](../../tools/mutate/specs/raw-context-metric.mjs) | 变异波次：水位/折叠读数改用原始 token（选择前）。 | 文件头 |
| [`tools/mutate/specs/remove-free-model-plugin-247.json`](../../tools/mutate/specs/remove-free-model-plugin-247.json) | 变异验证：移除 Our Free Model（免费模型插件）：安装包不再打包插件/内置 Node；升级启动时停旧进程、删旧目录，并清理设置中的供应商、模型选择、动… | description |
| [`tools/mutate/specs/sandbox-allowlist-and-retry.mjs`](../../tools/mutate/specs/sandbox-allowlist-and-retry.mjs) | 变异波次：建会话换名重试 + 交接正文的沙箱允许目录提示。 | 文件头 |
| [`tools/mutate/specs/save-refresh-panel.json`](../../tools/mutate/specs/save-refresh-panel.json) | 变异验证：provider 卡片「保存并刷新模型」误导（用户 2026-10-17 实报）：原来是一条裸写，宣称保存却不走规范保存流程、也不刷新模型。修法 = 先… | description |
| [`tools/mutate/specs/scroll-pinning.mjs`](../../tools/mutate/specs/scroll-pinning.mjs) | 变异波次：流式滚动的图钉判定（判据 SCROLLPIN-1..4）。 | 文件头 |
| [`tools/mutate/specs/session-count-191.json`](../../tools/mutate/specs/session-count-191.json) | 变异验证：第 191 波同簇收口：sessions.message_count 只许引擎写（渲染侧「读到的值 + 1」必须消失） | description |
| [`tools/mutate/specs/session-project-191.json`](../../tools/mutate/specs/session-project-191.json) | 变异验证：第 191 波同簇收口之五：「会话 → 项目根路径」只许一处实现，且安全模式必须按它解析（worktree cwd 不许把项目级覆盖弄丢） | description |
| [`tools/mutate/specs/session-sort-195.json`](../../tools/mutate/specs/session-sort-195.json) | 变异验证：O-57 的第三件事：侧栏会话的显示排序（两种键 × 两种方向 + 持久化 + 反向对照「不弄坏存储层的 sort_order」），以及它依赖的两条实现… | description |
| [`tools/mutate/specs/sidebar-props-readonly-db-231.mjs`](../../tools/mutate/specs/sidebar-props-readonly-db-231.mjs) | 变异自证（第 231 波 · 判据 PERFENTRY-231-1..4 / RODB-231-1..7 ）。 | 文件头 |
| [`tools/mutate/specs/skill-scripts-191.json`](../../tools/mutate/specs/skill-scripts-191.json) | 变异验证：第 191 波：技能脚本的退出必须走 fail()/exitAfterFlush()（硬 process.exit 在 Windows 上会偶发撞 li… | description |
| [`tools/mutate/specs/storage-authority-concurrency-255.json`](../../tools/mutate/specs/storage-authority-concurrency-255.json) | 变异验证：JSONL archive durability and session window ownership guards | description |
| [`tools/mutate/specs/subagent-settlement-abort.json`](../../tools/mutate/specs/subagent-settlement-abort.json) | 变异验证：父 AgenticLoop 等待后台子代理结算时，取消必须及时以 aborted 终态收尾且不伪造 child 已结算 | description |
| [`tools/mutate/specs/system-injected-198.json`](../../tools/mutate/specs/system-injected-198.json) | 变异验证：第 198 波：系统提醒（nudge / 压缩标记等机器注入的 user 消息）不许被当成用户自己说的话 —— 用户真机直报「重开对话，它们在我头像后面… | description |
| [`tools/mutate/specs/tauri-arity-230.mjs`](../../tools/mutate/specs/tauri-arity-230.mjs) | 变异自证（第 230 波 · 判据 TAURI-ARITY-1 / TAURI-ARITY-2 ）： | 文件头 |
| [`tools/mutate/specs/time-window-191.mjs`](../../tools/mutate/specs/time-window-191.mjs) | 变异自证： time-window-191 （第 191 波 O-40 + O-55 的窗口/时区判据） | 文件头 |
| [`tools/mutate/specs/ui-craft-p2.mjs`](../../tools/mutate/specs/ui-craft-p2.mjs) | 变异波次：UI 工艺 P2 七项（边缘渐隐 / Diff 双视图 / 共享元素转场 / 文档令牌 / | 文件头 |
| [`tools/mutate/specs/ui-session-upstream-253.json`](../../tools/mutate/specs/ui-session-upstream-253.json) | 变异验证：UI 会话上下游缺陷：完整历史异步切换隔离、Sidebar 会话导航竞态、SettingsPanel Provider 删除确认链。 | description |
| [`tools/mutate/specs/unread-191.mjs`](../../tools/mutate/specs/unread-191.mjs) | 变异自证（GAP-LIST O-42 / 判据 UNREAD-V1 / UNREAD-V2 / UNREAD-V3 / XSESS-3b ）。 | 文件头 |
| [`tools/mutate/specs/update-progress-204.json`](../../tools/mutate/specs/update-progress-204.json) | 变异验证：第 204 波：检查更新的下载进度（用户实报「正在下载，看不到进度条，进度条一直不动」）—— 事件回调必须接、进度条必须渲染、百分比口径（总量未知不编百… | description |
| [`tools/mutate/specs/water-banner-stability.mjs`](../../tools/mutate/specs/water-banner-stability.mjs) | 变异波次：水位提示条防抖（打开时闪烁）。 | 文件头 |
| [`tools/mutate/specs/water-level-banner-191.json`](../../tools/mutate/specs/water-level-banner-191.json) | 变异验证：第 191 波紧急修复：上下文水位提示条的「回执不许混进风险提示条」+「点按钮必须立刻收起」（真机报的『已用 1% 却报警』与『点了没反应』） | description |
| [`tools/mutate/specs/web-search-card-234.mjs`](../../tools/mutate/specs/web-search-card-234.mjs) | 第 234 波： web_search 的报告 不再被当成 grep 结果 渲染。 | 文件头 |
| [`tools/mutate/specs/weilai-settings-pane.json`](../../tools/mutate/specs/weilai-settings-pane.json) | 变异验证：Weilai API 在 Codem 设置页显示为一个配置窗格：六个服务商分组各有一行独立 Key 输入，但共用一份 Base URL、一个刷新模型列表… | description |
| [`tools/mutate/specs/weilaiapi-integration-249.json`](../../tools/mutate/specs/weilaiapi-integration-249.json) | 变异验证：Weilai API（weilaiapi.xyz）接入：官方 OpenAI 兼容协议、模型目录与归属、设置页供应商、store:false，以及没有 C… | description |
| [`tools/mutate/specs/weilaiapi-multi-provider-250.json`](../../tools/mutate/specs/weilaiapi-multi-provider-250.json) | 变异验证：Weilai API 多服务商 Key：国产（DeepSeek）key 返回 deepseek- ，Anthropic key 返回 claude- ；… | description |
| [`tools/mutate/specs/weilaiapi-multikey-251.json`](../../tools/mutate/specs/weilaiapi-multikey-251.json) | 变异验证：Weilai API 多把服务商专用 Key：不能用一个 Key 跨组调用。Codem 为 OpenAI / Anthropic / DeepSeek… | description |
| [`tools/preview/adapter-stub.ts`](../../tools/preview/adapter-stub.ts) | 预览用适配层桩 —— 只在视觉预览构建里替换真实的 telemetry-adapter， | 文件头 · toolToActivity |
| [`tools/preview/audit-dom.mjs`](../../tools/preview/audit-dom.mjs) | 预览 DOM 结构审计（开发工具）。 | 文件头 |
| [`tools/preview/audit-layout.mjs`](../../tools/preview/audit-layout.mjs) | 版面自检脚本（开发工具）。 | 文件头 |
| [`tools/preview/index.html`](../../tools/preview/index.html) | Library Ops 视觉预览 | 页面标题 |
| [`tools/preview/issue-stub.ts`](../../tools/preview/issue-stub.ts) | 预览构建用的 IssueManager 桩。 | 文件头 · getIssueManager |
| [`tools/preview/main.tsx`](../../tools/preview/main.tsx) | Library Ops 视觉预览入口（开发工具，不参与打包）。 | 文件头 |
| [`tools/preview/probe-layout.mjs`](../../tools/preview/probe-layout.mjs) | 版面探针（开发工具）：抓取 ?audit=1 页面写入的 #layout-audit，打印指定子视图的 | 文件头 |
| [`tools/preview/store-stub.ts`](../../tools/preview/store-stub.ts) | 预览构建用的项目 store 桩。 | 文件头 · useProjectStore |
| [`tools/preview/vite.config.ts`](../../tools/preview/vite.config.ts) | 视觉预览构建配置（开发工具，不参与正式打包）。 | 文件头 |
| [`tools/release/keep-releases.txt`](../../tools/release/keep-releases.txt) | 精简 GitHub Releases 时保留的版本（每行一个 tag， # 开头为注释） | 文件头 |
| [`tools/release/latest-json.mjs`](../../tools/release/latest-json.mjs) | latest.json （Tauri v2 更新器清单）的 唯一构造器 。 | 文件头 · REPO |
| [`tools/release/make-latest-json.mjs`](../../tools/release/make-latest-json.mjs) | 生成 updater 清单 latest.json —— 不带 BOM 、 键是 v2 写法 。 | 文件头 |
| [`tools/release/prune-releases.mjs`](../../tools/release/prune-releases.mjs) | 精简 GitHub Releases：只保留 keep-releases.txt 里列出的核心版本，其余 Release 页删除。 | 文件头 |
| [`tools/release/release-tag-exceptions.json`](../../tools/release/release-tag-exceptions.json) | 配置或数据字段：_note、exceptions、v1.16.153 | 字段名 |
| [`tools/release/verify-release-tags.mjs`](../../tools/release/verify-release-tags.mjs) | 发布台账核对： release 的 tag 必须指向"装了那一版代码"的提交 （第 155 轮踩了两次，于是做成工具）。 | 文件头 |
| [`tools/release/verify-update-manifest.mjs`](../../tools/release/verify-update-manifest.mjs) | 发布期校验： 更新清单 ↔ 产物 ↔ 公钥 三者必须对得上（第 54 轮新增）。 | 文件头 |
| [`tools/stress/_fixture-500k.mjs`](../../tools/stress/_fixture-500k.mjs) | 500k 单会话压测夹具（只写 .preview-shot，不碰产品源码，不碰用户真实库）。 | 文件头 · ROOT |
| [`tools/stress/_make-500k-jsonl.mjs`](../../tools/stress/_make-500k-jsonl.mjs) | 把 500k 会话的 权威 JSONL 从内容索引里生成出来（夹具补齐，不是绕过产品维护）。 | 文件头 |
| [`tools/stress/single-session-500k.mjs`](../../tools/stress/single-session-500k.mjs) | 单会话 500,000 条消息的 soaks 压测（可重复）。 | 文件头 |
| [`tools/ui-audit/baseline.json`](../../tools/ui-audit/baseline.json) | 配置或数据字段：at、errorCount、warnCount | 字段名 |
| [`tools/ui-audit/codemod-css-colors.mjs`](../../tools/ui-audit/codemod-css-colors.mjs) | CSS 色值 codemod：把样式表里写死的颜色换成语义令牌（第 13 波）。 | 文件头 |
| [`tools/ui-audit/codemod-css-fs.mjs`](../../tools/ui-audit/codemod-css-fs.mjs) | CSS 字号 codemod：把 CSS 里写死的字号换成 --fs- 令牌。 | 文件头 |
| [`tools/ui-audit/codemod-icon-scale.mjs`](../../tools/ui-audit/codemod-icon-scale.mjs) | 图标尺寸 codemod：把「无效的 Tailwind 风格工具类」改写成本项目的 --icon- 刻度。 | 文件头 |
| [`tools/ui-audit/codemod-inline-to-class.mjs`](../../tools/ui-audit/codemod-inline-to-class.mjs) | 内联样式 → 具名类 codemod（第 19 波起）。 | 文件头 |
| [`tools/ui-audit/codemod-tokens.mjs`](../../tools/ui-audit/codemod-tokens.mjs) | UI 令牌化 codemod（开发工具）。 | 文件头 |
| [`tools/ui-audit/copy-guard-baseline.json`](../../tools/ui-audit/copy-guard-baseline.json) | 配置或数据字段：at、$comment、scope | 字段名 |
| [`tools/ui-audit/css-contract.json`](../../tools/ui-audit/css-contract.json) | 配置或数据字段：activity-files、color、flex | 字段名 |
| [`tools/ui-audit/css-contract.mjs`](../../tools/ui-audit/css-contract.mjs) | CSS 有效声明快照（第 54 波新增）—— 拦住「类名没错、但取值被悄悄改掉」这一整类事故。 | 文件头 |
| [`tools/ui-audit/icon-button-scan.mjs`](../../tools/ui-audit/icon-button-scan.mjs) | 「图标按钮必须有可访问名」扫描器（ 唯一实现 ） | 文件头 · prodTsx |
| [`tools/ui-audit/jsx-scan.mjs`](../../tools/ui-audit/jsx-scan.mjs) | JSX 扫描的 共用底层 （第 95 轮抽出来；三个扫描器踩过同一个坑，不该再各写一份）。 | 文件头 · findTags |
| [`tools/ui-audit/labeled-inputs-baseline.json`](../../tools/ui-audit/labeled-inputs-baseline.json) | 配置或数据字段：count、_note、at | 字段名 |
| [`tools/ui-audit/layout-audit.mjs`](../../tools/ui-audit/layout-audit.mjs) | layout-audit —— 运行时布局审计 （第 8 轮新增，CDP 驱动、量真实排版）。 | 文件头 |
| [`tools/ui-audit/scan-labeled-inputs.mjs`](../../tools/ui-audit/scan-labeled-inputs.mjs) | 「复选框/单选框必须有可访问名」扫描器（第 95 轮）。 | 文件头 |
| [`tools/ui-audit/scan-ui.mjs`](../../tools/ui-audit/scan-ui.mjs) | UI 一致性审计（开发工具 + 可重复门禁）。 | 文件头 |
| [`tools/vendor/fetch-pdfium.mjs`](../../tools/vendor/fetch-pdfium.mjs) | 拉取 PDFium 动态库（Windows x64）到 src-tauri/resources/pdfium/win32-x64/ 。 | 文件头 |
| [`tools/vendor/pdfium/VENDOR.json`](../../tools/vendor/pdfium/VENDOR.json) | 配置或数据字段：purpose、tag、asset | 字段名 |
