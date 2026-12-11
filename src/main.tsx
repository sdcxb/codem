// process shim — 必须最先导入：dev server 不像生产构建那样替换 process.*，
// 未保护的模块（如 core/zvec-grep/types.ts）会在浏览器里 ReferenceError 白屏
import "./stubs/process-polyfill";
// Buffer polyfill — must be first import so globalThis.Buffer is set before any code uses it
import { Buffer } from "./stubs/buffer-polyfill";
(globalThis as any).Buffer = Buffer;

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import AppErrorBoundary from "./components/AppErrorBoundary";
import { applyAppearanceAttributes } from "./core/theme/appearance-modes";
import { startWithMaterialHint } from "./core/boot/material-hint";
import { applyUiLayer } from "./core/theme/ui-layer";
import "./styles.css";
/* unslop v2 调色板（DEFAULT-OFF）：只有 <html data-ui="v2"> 时才命中，默认档下零声明生效。
   放在 styles.css 之后：它重新指向的是同一批语义令牌，靠特异度(0,2,0)压过两档主题。 */
import "./core/theme/unslop-tokens.css";
// 共享组件样式（桌面与手机同一份）。顺序是硬的：必须排在皮肤之前 ——
// 皮肤用 `.message-content` / `.user .message-content` 覆盖基础层，放到后面会把两套皮肤的覆盖压掉。
import "../packages/ui/src/ui.css";
import "./styles/skin-hub.css";
import "./styles/skin-dream.css";
import "./styles/codem-ui.css";
/* unslop v2 覆盖层：最后加载，且每条规则都带 [data-ui="v2"] 前缀（判据 ui-layer.test.ts）。 */
import "./styles/unslop-v2.css";
/* 亮色 v4 暖纸工作台：必须在 unslop-v2 之后（它覆盖 v2 的几何/面/排版）。
   每条选择器都带 `:root[data-ui="v2"][data-theme="light"]` 前缀 ⇒ 暗色档零命中
   （判据 light-v2-visual-contract.test.ts 的「作用域闸」与「暗色未受影响」）。 */
import "./styles/light-refresh.css";

// 全局错误捕获 — 静默记录到 console（App.tsx 另有 console 级监听）。
// 之前用 alert() 弹原生对话框：任何未捕获错误都会阻塞打断用户操作，
// 且 Tauri 窗口内多次弹窗体验极差。对标 dsh-desktop 的 crash-evidence /
// renderer-health：错误应被记录并可通过诊断导出，而不是弹出打断。
// 过滤掉已知的浏览器良性警告（ResizeObserver loop 等）。
const IGNORED_ERRORS = [
  'ResizeObserver loop completed with undelivered notifications',
  'ResizeObserver loop limit exceeded',
];
window.addEventListener('error', (e) => {
  const msg = e.message || '';
  if (IGNORED_ERRORS.some(p => msg.includes(p))) return;
  console.error('[Global Error]', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason?.message || String(e.reason) || '';
  if (IGNORED_ERRORS.some(p => msg.includes(p))) return;
  console.error('[Global Rejection]', e.reason);
});

// Main window: render the full application
// Pet window now uses a separate entry point (pet.html → pet-main.tsx)
// for a lightweight bundle that doesn't load the full app.
// AppErrorBoundary：顶层渲染崩溃恢复边界（对标 dsh renderer-health 恢复理念）。
// 渲染阶段崩溃不再白屏 —— 展示恢复卡片（重试/重载/重置界面设置），
// 崩溃证据写入 localStorage 供下次启动提示。
/**
 * 第 158 轮：把「系统窗口材质可用吗」问清楚，并在**首次渲染前**打上 `data-native-material`。
 *
 * 为什么要在这里做（对标 OpenBitFun 的启动注入脚本）：系统材质（Windows Mica/Acrylic、macOS vibrancy）
 * 早就 apply 了，但网页在它上面画了不透明底色 ⇒ 材质一直看不见。CSS 只有知道「材质真的生效了」
 * 才敢把外壳底色让出来；而在**首帧之前**打属性，才不会出现「先画一帧实色、再变成玻璃」的闪动。
 * 失败 / 非 Tauri 环境（浏览器调试）一律不打属性 ⇒ 保持不透明底 + 我们自己的场景层（1.16.157 那套）。
 */
async function applyNativeMaterialHint(): Promise<void> {
  try {
    const { invoke, isTauri } = await import("@tauri-apps/api/core");
    if (!isTauri()) return;
    const material = await invoke<string>("native_material");
    if (material) {
      document.documentElement.setAttribute("data-native-material", "sidebar");
      document.documentElement.setAttribute("data-native-material-kind", material);
    }
  } catch (e) {
    // 拿不到就当作「没有材质」：宁可保持不透明，也不要得到一块没有材质的透明窗口
    console.warn("[native-material] 探测失败，保持不透明底", e);
  }
}

/** 渲染入口（单独抽出来，好让 bootstrap 在探测之后再调它） */
function renderApp(): void {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </React.StrictMode>
  );
}

/**
 * 启动顺序：**先探测材质、再渲染** —— 但只等很短一段时间（第 233 轮审计收紧）。
 *
 * 旧写法 `await Promise.race([探测, sleep(400)])` 之后才渲染 ⇒ IPC 慢的时候是
 * **最长 400ms 的白屏**，而探测只是给 `<html>` 打一个属性。现在交给
 * `startWithMaterialHint`：`limitMs`（60ms）内回来就"属性先落地、再渲染"（不闪一帧实色），
 * 超时就**先渲染**，探测在后台继续（晚到也能生效）。
 *
 * ⚠️ 不能用顶层 `await` —— 构建目标（esbuild 的 safari 档）不支持。
 */
async function bootstrap(): Promise<void> {
  /* 外观档位（高对比/密度）先按**镜像**应用一次：用户上次选的档要立刻生效，
     不然会先按默认档渲染一帧再跳（DB 的真值由 TitleBar 在 dbReady 后再校正一次）。 */
  applyAppearanceAttributes();
  /* unslop v2 覆盖层的档位（`data-ui`）：默认档**不写属性**，因此与未引入覆盖层时逐像素一致。
     在 render 之前应用，避免"先按 v1 画一帧再切"。 */
  applyUiLayer();
  await startWithMaterialHint({ probe: applyNativeMaterialHint, render: renderApp });
  // PC 远程只有桌面网关（ADR-0005 M4）：它由用户在设置里手动启动，桌面不再拉起 Host sidecar。
}

void bootstrap();
