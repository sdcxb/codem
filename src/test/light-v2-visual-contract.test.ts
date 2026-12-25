/**
 * LIGHT-V2 —— 亮色 v5「墨白画廊」视觉契约。
 *
 * ## 为什么要有这一组判据
 *
 * 这次改的是**观感**，靠截图只能证明"某一刻看起来还行"。用户报的原话是"默认亮色皮肤丑"，
 * 而"丑"落到工程上其实是四件可数的事：
 *   ① 整屏一张白纸，没有画布/内容面/卡片的层次；
 *   ② 正文 15px + 大段留白，密度像原型；
 *   ③ 右栏把每一段都通栏铺满，空态在 274px 宽的栏里居中撑出 24px 空白；
 *   ④ 侧栏/头部控件各用一套尺寸，读不出"一条一条"。
 *
 * 所以这里把上面四条固化成**选择器 + 取值**的契约：改坏哪一条，这里当场红。
 *
 * ## 三条结构性闸
 *
 * - **作用域闸**：`light-refresh.css` 每条选择器都必须以
 *   `:root[data-ui="v2"][data-theme="light"]` 开头 ⇒ 暗色档与 v1 回退档**零命中**；
 * - **颜色闸**：亮色覆盖层不许出现颜色字面量（颜色只来自 `unslop-tokens.css`）；
 * - **暗色未受影响**：暗色档令牌逐值钉死；亮色文件里出现 `[data-theme="dark"]` 即红。
 *
 * ## 与 `ui-layer.test.ts` 的关系
 *
 * 那个文件守的是 v2 覆盖层（暗色+亮色共用）；本文件守的是**只在亮色生效**的这一层。
 * 两者都用"作用域闸"的形式，但作用域不同，不能合并 —— 合并会放过其中一档的静默生效。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { channelLinear } from "../core/theme/contrast-checker";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const TOKENS = read("src/core/theme/unslop-tokens.css");
const LIGHT_CSS = read("src/styles/light-refresh.css");
const RIGHT_SIDEBAR = read("src/components/RightSidebar.tsx");
const MAIN_TSX = read("src/main.tsx");

const LIGHT_PREFIX = ':root[data-ui="v2"][data-theme="light"]';
const LIGHT_SELECTOR = ':root[data-ui="v2"][data-theme="light"]';
const DARK_SELECTOR = ':root[data-ui="v2"]';

interface Rule {
  selector: string;
  body: string;
}

/** 极简规则切分（本文件没有嵌套 @media，够用）；注释先剥掉，选择器里的逗号不进判断。 */
function rules(css: string): Rule[] {
  const src = stripComments(css);
  const out: Rule[] = [];
  for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] });
  }
  return out;
}

/** 顶层逗号切分（`:is(a, b)` 里的逗号不是分隔符） */
function splitSelectorList(prelude: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of prelude) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(Boolean);
}

/** 取某个选择器的合并声明（选择器列表按项匹配；同选择器多条规则时后写者胜） */
function declarationsOf(css: string, selector: string): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const rule of rules(css)) {
    if (!splitSelectorList(rule.selector).includes(selector)) continue;
    for (const line of rule.body.split(";")) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const prop = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim();
      if (prop) merged[prop] = value;
    }
  }
  return merged;
}

/** 取某个选择器块（返回原始 body 文本，便于做"包含"断言） */
function bodyOf(css: string, selector: string): string {
  const rule = [...rules(css)]
    .reverse()
    .find((r) => splitSelectorList(r.selector).includes(selector));
  return rule?.body ?? "";
}

/** 令牌块：按 selector 精确匹配，取第一次出现 */
function tokenBlock(css: string, selector: string): Record<string, string> {
  const found = rules(css).find((r) => r.selector === selector);
  const map: Record<string, string> = {};
  if (!found) return map;
  for (const line of found.body.split(";")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return map;
}

const LIGHT_DECLS = tokenBlock(TOKENS, LIGHT_SELECTOR);
const DARK_DECLS = tokenBlock(TOKENS, DARK_SELECTOR);

/** 按 WCAG 相对亮度算色阶（只用于"面阶梯单调"这一条，不复制阈值表） */
function rgb(value: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!hex) return null;
  const n = parseInt(hex[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const luminance = (value: string): number => {
  const c = rgb(value);
  expect(c, `${value} 不是可解析的 6 位 hex`).toBeTruthy();
  return 0.2126 * channelLinear(c![0]) + 0.7152 * channelLinear(c![1]) + 0.0722 * channelLinear(c![2]);
};

describe("亮色 v5 · 调色板（墨白 + 古铜）", () => {
  it("亮色块存在且关键令牌齐全（防止下面的断言空转）", () => {
    for (const key of ["--ui-bg", "--ui-sidebar", "--ui-surface", "--ui-surface-raised", "--ui-surface-active", "--ui-accent", "--ui-accent-text"]) {
      expect(LIGHT_DECLS[key], `亮色块缺 ${key}`).toBeTruthy();
    }
  });

  it("画布是中性灰，内容面纯白，选中面回到中性：不是暖纸，也不是淡紫", () => {
    const bg = rgb(LIGHT_DECLS["--ui-bg"]!)!;
    expect(Math.max(...bg) - Math.min(...bg), "画布应回到中性灰（不再往米色偏）").toBeLessThanOrEqual(3);
    expect(LIGHT_DECLS["--ui-bg"]).toBe("#f4f4f2");
    expect(LIGHT_DECLS["--ui-sidebar"]).toBe("#f6f6f4");
    expect(LIGHT_DECLS["--ui-surface"]).toBe("#ffffff");
    expect(LIGHT_DECLS["--ui-surface-raised"]).toBe("#ffffff");
    expect(luminance(LIGHT_DECLS["--ui-surface"]!)).toBeGreaterThan(luminance(LIGHT_DECLS["--ui-bg"]!));
    expect(luminance(LIGHT_DECLS["--ui-sidebar"]!)).toBeGreaterThan(luminance(LIGHT_DECLS["--ui-bg"]!));
    const active = rgb(LIGHT_DECLS["--ui-surface-active"]!)!;
    expect(LIGHT_DECLS["--ui-surface-active"]).toBe("#ecece9");
    expect(active[2], "选中面不再带冷紫偏移").toBeLessThanOrEqual(active[0]);
  });

  it("accent 是古铜（r > g > b），主操作改为近黑，不是紫罗兰/冷蓝", () => {
    const accent = rgb(LIGHT_DECLS["--ui-accent"]!)!;
    expect(accent[0], "古铜红通道应最高").toBeGreaterThan(accent[1]);
    expect(accent[1]).toBeGreaterThan(accent[2]);
    expect(LIGHT_DECLS["--ui-accent"]).toBe("#9a6a2d");
    expect(LIGHT_DECLS["--ui-accent-text"]).toBe("#7d4e1a");
    expect(LIGHT_DECLS["--ui-primary"]).toBe("#1b1d20");
    expect(LIGHT_DECLS["--ui-primary-ink"]).toBe("#ffffff");
  });

  it("选中态由中性底 + accent 指示承担，不再用 accent 铺整块背景", () => {
    const active = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .sidebar-session.active`);
    expect(active["background"]).toBe("var(--ui-surface-active)");
  });

  it("暗色档逐值未动（这次只改亮色）", () => {
    expect(DARK_DECLS["--ui-bg"]).toBe("#0e1012");
    expect(DARK_DECLS["--ui-sidebar"]).toBe("#111316");
    expect(DARK_DECLS["--ui-surface"]).toBe("#15181c");
    expect(DARK_DECLS["--ui-surface-raised"]).toBe("#1a1e22");
    expect(DARK_DECLS["--ui-surface-active"]).toBe("#20252a");
    expect(DARK_DECLS["--ui-text"]).toBe("#e9e6df");
    expect(DARK_DECLS["--ui-accent"]).toBe("#c6a15b");
    expect(DARK_DECLS["--ui-accent-text"]).toBe("#d2ad66");
  });
});

describe("亮色 v5 · 覆盖层的作用域闸", () => {
  it("覆盖层不是空文件，且规则数足够（否则下面的闸是空转）", () => {
    const list = rules(LIGHT_CSS);
    expect(list.length, "light-refresh.css 规则太少，可能文件被截断").toBeGreaterThan(30);
  });

  it("每一条选择器都以 :root[data-ui=\"v2\"][data-theme=\"light\"] 开头", () => {
    const offenders = rules(LIGHT_CSS)
      .flatMap((rule) => splitSelectorList(rule.selector))
      .filter((selector) => selector.length > 0 && !selector.startsWith(LIGHT_PREFIX));
    expect(
      offenders,
      `这些选择器没带亮色作用域前缀，会在暗色档静默生效：\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("不许出现颜色字面量（颜色只来自令牌）", () => {
    const body = stripComments(LIGHT_CSS);
    const literals = body.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g) ?? [];
    expect(literals, `亮色覆盖层写了颜色字面量：${literals.join(", ")}`).toEqual([]);
  });

  it("不许滥用 !important（唯一的例外是发送键：v2 收口把 36px 锁成了 !important）", () => {
    const lines = stripComments(LIGHT_CSS)
      .split("\n")
      .filter((line) => line.includes("!important"))
      .map((line) => line.trim());
    expect(lines.length, `亮色覆盖层出现了新的 !important：\n  ${lines.join("\n  ")}`).toBeLessThanOrEqual(2);
    for (const line of lines) {
      expect(line, "只有发送键的高度/圆角需要与 v2 的 !important 锁对抗").toMatch(/^(height|border-radius):/);
    }
  });

  it("亮色覆盖层里不出现暗色选择器（暗色档必须零命中）", () => {
    /* 注释里可以**解释**暗色档，所以判定前先剥注释：文档不是取值。 */
    const code = stripComments(LIGHT_CSS);
    expect(code).not.toContain('[data-theme="dark"]');
    expect(code).not.toContain("prefers-color-scheme");
  });

  it("main.tsx 里 light-refresh.css 排在 unslop-v2.css 之后（层叠顺序是契约）", () => {
    const v2 = MAIN_TSX.indexOf('import "./styles/unslop-v2.css"');
    const light = MAIN_TSX.indexOf('import "./styles/light-refresh.css"');
    expect(v2, "main.tsx 缺 unslop-v2.css 的 import").toBeGreaterThanOrEqual(0);
    expect(light, "main.tsx 缺 light-refresh.css 的 import").toBeGreaterThan(v2);
  });
});

describe("亮色 v5 · 壳层与排版契约", () => {
  it("画布：app-content 有 8px 外留白与 8px 纸间距，底色走 --ui-bg", () => {
    const decl = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .app-content`);
    expect(decl["padding"]).toBe("var(--space-4)");
    expect(decl["gap"]).toBe("var(--space-4)");
    expect(decl["background"]).toBe("var(--ui-bg)");
  });

  it("内容大纸：20–24px 圆角 + 发丝线 + 白面（22px 由令牌算出来）", () => {
    const decl = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .main-area`);
    expect(decl["border"]).toBe("1px solid var(--ui-line)");
    expect(decl["border-radius"]).toBe("var(--light-sheet-radius)");
    expect(decl["background"]).toBe("var(--ui-surface)");
    expect(decl["overflow"]).toBe("hidden");
    const token = tokenBlock(LIGHT_CSS, LIGHT_SELECTOR)["--light-sheet-radius"];
    expect(token).toBe("calc(var(--radius-xl) + 2px)");
  });

  it("左右栏是两张 16px 圆角的纸（不是贴边通栏）", () => {
    for (const sel of [".sidebar", ".right-sidebar"]) {
      const decl = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} ${sel}`);
      expect(decl["border"], `${sel} 缺发丝线`).toBe("1px solid var(--ui-line)");
      expect(decl["border-radius"], `${sel} 缺壳层圆角`).toBe("var(--light-shell-radius)");
    }
  });

  it("聊天头 52px / 标题 15px 半粗 / pill 24px", () => {
    expect(declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .chat-header`)["height"]).toBe("52px");
    const title = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .chat-title`);
    expect(title["font-size"]).toBe("var(--fs-md)");
    expect(title["font-weight"]).toBe("600");
    expect(declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .model-badge`)["height"]).toBe("24px");
  });

  it("正文：828 阅读列 + 14px / 1.7 + 标题收紧", () => {
    const column = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .messages-container`);
    expect(column["max-width"]).toBe("var(--light-reading-max)");
    const content = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .message-content`);
    expect(content["font-size"]).toBe("var(--fs-base)");
    expect(content["line-height"]).toBe("var(--lh-reading)");
    const heading = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .message-content :is(h1, h2, h3)`);
    expect(heading["letter-spacing"]).toBe("-0.015em");
  });

  it("亮色 meta 收到 11px（仍乘 --ui-font-scale），且大写标签可追溯", () => {
    const scale = tokenBlock(LIGHT_CSS, LIGHT_SELECTOR)["--fs-2xs"];
    expect(scale).toBe("calc(11px * var(--ui-font-scale))");
    const kicker = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .rail-overview-kicker`);
    expect(kicker["text-transform"]).toBe("uppercase");
    expect(kicker["font-size"]).toBe("var(--fs-2xs)");
    const section = bodyOf(LIGHT_CSS, `${LIGHT_PREFIX} .sidebar-section-header span`);
    expect(section).toContain("text-transform: uppercase");
  });

  it("Composer：16px 圆角 + 白面 + 底部留白 + 32px 主控件", () => {
    const card = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .input-area.input-card-container`);
    expect(card["border-radius"]).toBe("calc(var(--radius-lg) + 2px)");
    expect(card["background"]).toBe("var(--ui-surface-raised)");
    expect(card["border"]).toBe("1px solid var(--ui-line)");
    expect(card["margin"]).toBe("0 auto var(--space-6)");
      const send = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .send-btn`);
      expect(send["width"]).toBe("32px");
      expect(send["height"]).toBe("32px !important");
      expect(send["background"], "亮色发送键使用近黑 primary").toBe("var(--ui-primary)");
  });
});

describe("亮色 v5 · 右栏卡片与左栏行", () => {
  it("右栏页签是 4 等分的分段控件（grid，不是下划线 tab）", () => {
    const tabs = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .right-sidebar-tabs`);
    expect(tabs["display"]).toBe("grid");
    expect(tabs["grid-template-columns"]).toBe("repeat(4, minmax(0, 1fr))");
    expect(tabs["height"]).toBe("52px");
    const active = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .right-sidebar-tab.active`);
    expect(active["background"]).toBe("var(--ui-surface-active)");
    expect(active["border-bottom"], "选中药丸不该再带下划线").toBe("0");
  });

  it("「当前会话」是卡不是通栏空带：12px 圆角 + 发丝线 + 白面", () => {
    const overview = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .right-sidebar .rail-overview`);
    expect(overview["border"]).toBe("1px solid var(--ui-line)");
    expect(overview["border-radius"]).toBe("var(--light-card-radius)");
    expect(overview["background"]).toBe("var(--ui-surface-raised)");
    expect(overview["padding"]).toBe("var(--space-7)");
  });

  it("兼容安装版结构：没有 .rail-changes 包裹时，content 自己给 12px 内边距与 10px 间距", () => {
    const container = declarationsOf(
      LIGHT_CSS,
      `${LIGHT_PREFIX} :is(.rail-changes, .right-sidebar-content:has(> .rail-overview))`,
    );
    expect(container["padding"]).toBe("var(--space-6)");
    expect(container["gap"]).toBe("var(--space-5)");
  });

  it("变更列表的每个直接子节点各自成卡（最新一轮 / 最近检查 / 空态）", () => {
    for (const child of [".inspector-latest", ".inspector-checks"]) {
      const decl = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .right-sidebar .file-changes-list > ${child}`);
      expect(decl["border"], `${child} 没成卡`).toBe("1px solid var(--ui-line)");
      expect(decl["border-radius"], `${child} 圆角不是 12px 档`).toBe("var(--light-card-radius)");
    }
    const empty = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .right-sidebar .file-changes-list > .file-changes-empty`);
    expect(empty["border"]).toBe("1px dashed var(--ui-line-strong)");
    expect(empty["text-align"], "空态必须左对齐").toBe("left");
  });

  it("「最近检查」的空提示左对齐、不撑 24px 空白", () => {
    const decl = declarationsOf(
      LIGHT_CSS,
      `${LIGHT_PREFIX} .right-sidebar .inspector-checks .inspector-checks-empty`,
    );
    expect(decl["text-align"]).toBe("left");
    expect(decl["padding"]).toBe("0");
  });

  it("组件结构：RightSidebar 用 .rail-changes 包住卡片列，空态带图标", () => {
    expect(RIGHT_SIDEBAR).toContain('className="rail-changes"');
    expect(RIGHT_SIDEBAR).toContain("rail-fallback-icon");
    /* 空态文案与图标在同一个卡片里（图标是内容的一部分，不是装饰图） */
    expect(RIGHT_SIDEBAR).toMatch(/rail-empty-summary[\s\S]{0,400}rail-fallback-icon/);
  });

  it("左栏：32px 行 / 中性选中 / 工具行是卡片", () => {
    for (const sel of [".sidebar-nav-item", ".sidebar-session"]) {
      const decl = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} ${sel}`);
      expect(decl["height"], `${sel} 行高不是 32`).toBe("32px");
    }
    const active = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .sidebar-session.active`);
    expect(active["background"]).toBe("var(--ui-surface-active)");
    const toolRow = declarationsOf(LIGHT_CSS, `${LIGHT_PREFIX} .sidebar-tool-row`);
    expect(toolRow["border"]).toBe("1px solid var(--ui-line-weak)");
    expect(toolRow["border-radius"]).toBe("var(--light-card-radius)");
  });
});
