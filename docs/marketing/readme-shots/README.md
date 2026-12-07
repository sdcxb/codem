# README 演示图

这组图是 README 首屏和功能区的演示截图，使用与当前 Codem UI 一致的色板、布局和交互语言生成，截图中的项目、会话、diff、子智能体和宠物均为演示数据。

- `workbench.html` → `screenshots/readme-workbench.png`
- `diff.html` → `screenshots/readme-diff.png`
- `agents.html` → `screenshots/readme-agents.png`
- `pets.html` → `screenshots/readme-pets.png`（Petdex 市场真实预览素材）
- `capabilities.html` → `screenshots/readme-capabilities.png`（16 域能力全景）
- `social.html` → `screenshots/readme-social.png`（1280×640，GitHub social preview）

重新生成（Windows + Edge）：

```powershell
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
foreach ($n in @("workbench","diff","agents","pets","capabilities")) {
  & $edge --headless=new --disable-gpu --hide-scrollbars `
    --screenshot="..\..\..\screenshots\readme-$n.png" `
    --window-size=1600,1000 `
    "file:///C:/mimo-gui/docs/marketing/readme-shots/$n.html"
}
& $edge --headless=new --disable-gpu --hide-scrollbars `
  --screenshot="..\..\..\screenshots\readme-social.png" `
  --window-size=1280,640 `
  "file:///C:/mimo-gui/docs/marketing/readme-shots/social.html"
```

说明：

- 宠物卡使用 Petdex 市场公开 API 的真实 `preview.webp` 素材（`pets/*.png` 为从官方预览条裁出的首帧）；角色版权归原作者，市场能力通过 Petdex 包格式、安装/切换、事件驱动动画来表达。
- 截图是产品能力示意，不代替真实运行截图；真实会话与数据以应用内为准。宠物素材来自 Petdex 公开市场，未自行绘制替代。
