/**
 * 改动范围 / 交付物分类（第 187 波；2026-12-11 WS1 重写）。
 *
 * ## 要修的误报
 *
 * 用户做的是「写 .docx / .md 文档」的任务，循环却按「改了文件但没跑测试/构建」催
 * 「这一轮没有跑过任何验证 / 未经证实」——文档任务本来就不该用测试/构建来验证。
 *
 * 第 187 波只修了最表层；真机上还剩下四种形态（本文件 2026-12-11 WS1 逐条修掉）：
 *
 *   1. `looksLikeDocumentTask` = 文档词 && !代码词 —— 文档里只要出现
 *      「接口 / API / 代码 / 测试」就被一票否决；
 *   2. 文档任务常先写一个 `build_doc.py` 生成软件（helper），旧逻辑先看 touchedCode
 *      ⇒ 整轮被判成代码任务；
 *   3. `looksLikeVerificationCommand` 把 `npm run build:doc` 当成代码验证
 *      （`\bbuild\b` 在 `build:doc` 的 `:` 前也成立）；
 *   4. `verificationNudgeIssued` 每轮重置 ⇒ 文档轮（尤其「继续第 4 章」这种续写轮）
 *      反复收到同一句错误提示。
 *
 * ## 设计（纯函数，循环只负责累积事实）
 *
 * 把「这一轮改了什么」收成一个 `TurnScope`，再据此回答两个**不同**的问题：
 *
 *   · `deliverable`：用户要的最终交付物是代码 / 文档 / 两者 / 不知道；
 *   · `VerificationKind`：收尾时该用哪种验证口径（代码验证 / 文档检查 / 两者 / 无）。
 *
 * 关键规则：
 *
 *   · 明确路径优先；`.docx/.md/.pdf/.xlsx/.pptx` = document；
 *   · `.py/.ts/...` 只在 `.codem-cache/`、临时目录、**文档生成脚本**（`build_doc.py`）
 *     且最终交付物是文档时算 helperCode —— 它不是产品代码，不该逼着跑测试；
 *   · 用户任务 + 工具轨迹 + 最终文本共同判 deliverable；
 *     「接口/API/代码/测试」只是**弱**代码信号，不再一票否决文档意图；
 *   ·「继续第 4 章」「改一下这段」在会话已有文档交付物时继承文档意图；
 *   · mixed（文档 + 产品代码）**仍然要求代码验证** —— 不能拿文档当挡箭牌。
 *
 * 验证命令也分 scope（`classifyVerificationCommand`）：
 * `build:doc` / `pandoc` / `python build_doc.py` / `soffice` = 文档检查；
 * `npm test` / `vitest` / `tsc` / `cargo test` = 代码验证。
 *
 * 注意：`requiresCodeVerification() === false` 不等于「任务已完成」；它只表示
 * **不该用测试/构建来催**。完成门、回归门、红判据门仍独立生效。
 */

export type ChangeScope = "code" | "document" | "unknown";

/** 最终交付物类型（WS1） */
export type DeliverableKind = "code" | "document" | "mixed" | "unknown";

/** 收尾时应采用的验证口径（WS1） */
export type VerificationKind = "code" | "document" | "mixed" | "none";

const DOCUMENT_EXT_RE =
  /\.(?:md|markdown|mdx|txt|text|doc|docx|pdf|ppt|pptx|xls|xlsx|csv|tsv|rtf|odt|ods|odp|epub|html?|png|jpe?g|gif|webp|svg|bmp|tiff?|mp4|mov|avi|mkv|mp3|wav|flac|zip|7z|rar)$/i;

const CODE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|pyi|go|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|cs|rb|php|scala|sh|bash|zsh|ps1|bat|cmd|sql|css|scss|sass|less|vue|svelte|astro|json|jsonc|ya?ml|toml|ini|cfg|conf|env|lock|gradle|cmake|dockerfile|makefile)$/i;

/** 命令/输出里的扩展名不要求在字符串末尾（`python x.py --out y.docx`） */
const DOCUMENT_TEXT_RE =
  /\.(?:md|markdown|mdx|txt|text|doc|docx|pdf|ppt|pptx|xls|xlsx|csv|tsv|rtf|odt|ods|odp|epub|html?|png|jpe?g|gif|webp|svg|bmp|tiff?|mp4|mov|avi|mkv|mp3|wav|flac|zip|7z|rar)(?=$|[\s"'`),;:])/i;

const CODE_TEXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|pyi|go|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|cs|rb|php|scala|sh|bash|zsh|ps1|bat|cmd|sql|css|scss|sass|less|vue|svelte|astro|json|jsonc|ya?ml|toml|ini|cfg|conf|env|lock|gradle|cmake|dockerfile|makefile)(?=$|[\s"'`),;:])/i;

/**
 * 用户消息里「明确的文档交付物」扩展名。
 *
 * 刻意**不含**图片/压缩包：`修复截图.png 的显示问题`是代码任务，不能因为扩展名在
 * `DOCUMENT_EXT_RE` 里就被判成文档交付。
 */
const DOCUMENT_INTENT_EXT_RE =
  /\.(?:md|markdown|mdx|docx?|pdf|pptx?|xlsx?|rtf|odt|ods|odp|epub)\b/i;

/** 命令里出现这些工具/库，说明它在产出文档，而不是在改产品代码。 */
const DOCUMENT_COMMAND_RE =
  /(?:python-docx|docx|openpyxl|xlsxwriter|python-pptx|pptx|pandoc|soffice|libreoffice|winword|word[.\s]?application|wps|reportlab|markdown)/i;

/** 无扩展名但明确是代码/配置的 basename（小写） */
const CODE_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "cmakelists.txt",
  "jenkinsfile",
  "procfile",
  "gemfile",
  "rakefile",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
]);

/**
 * 用户消息里的文档任务信号（**不**包含代码词否决）。
 *
 * 与旧版的三点区别：
 *  · 动词表补了 修改/完善/产出/输出/制作，覆盖「修改一下第 4 章」；
 *  · 第二条覆盖「写/做/生成 … docx」这种不带「文档」二字的说法；
 *  · 「按…体例」「第 X 章」等文档工作特征仍由 `looksLikeDocumentContinuation` 兜。
 */
const DOCUMENT_TASK_RE =
  /(?:写|编写|撰写|编辑|生成|整理|重写|改写|润色|排版|校对|核对|合并|拆分|提取|更新|续写|补充|修改|完善|产出|输出|制作)[^。\n]{0,40}(?:文档|文稿|报告|方案|申报书|标书|论文|手册|说明书|合同|术语表|章节|目录|分册|材料|表格|PPT|幻灯片|Word|word)|(?:文档|文稿|报告|方案|申报书|标书|论文|手册|说明书|合同|术语表|章节|目录|分册|材料|表格|PPT|幻灯片|Word|word)[^。\n]{0,30}(?:改一下|改下|修改|调整|润色|重写|完善|更新|续写|补充|排版|校对|整理|合并|拆分|提取)|(?:写|做一个|做个|做|出|生成|输出|产出|制作)[^。\n]{0,20}(?:docx?|pptx?|xlsx?|pdf|markdown)\b|\.(?:docx?|md|markdown|mdx|pptx?|xlsx?|pdf)\b|文档任务|写文档|写材料|文字工作|按[^。\n]{0,12}体例/i;

/**
 * **强**代码任务信号（用于给文档意图打分，不再一票否决）。
 *
 * 刻意**不含**「接口 / API / 代码 / 测试」这些词：文档里出现它们是正常的
 * （接口文档、代码示例、测试说明），不能据此判成代码任务。
 */
const CODE_TASK_VETO_RE =
  /(?:修复|修掉|修正|重构|调试|排查|编译|部署|提交|安装依赖|跑测试|运行测试|单测|单元测试|集成测试|回归测试|typecheck|tsc|vitest|jest|pytest|cargo\s+(?:test|check|build)|npm\s+(?:test|install|run\s+build)|pnpm\s+(?:test|install|run\s+build)|yarn\s+(?:test|install|build)|go\s+test|dotnet\s+(?:test|build)|rustc|eslint|ruff|mypy|biome|git\s+(?:commit|push|merge|rebase)|bug|Bug|BUG)/i;

/** 「继续第 4 章」「改一下这段」「把这段改一下」——**具体**的文档续写指代 */
const SPECIFIC_DOCUMENT_CONTINUATION_RE =
  /(?:继续|接着|再继续|续写|继续写|接着写|往下写)[^。\n]{0,16}(?:第[一二三四五六七八九十百0-9（）()]+[章节篇部分]|上一?[章节篇]|这段|这部分|这一?段|前面的?(?:内容|文档|章节)|以上)|(?:把|将)?(?:这|那|上面|前面)(?:一?段|部分|章节?|篇)(?:内容|文字)?(?:改|修改|调整|润色|重写|完善|扩写|补全)(?:一下|下)?|(?:改|修改|调整|润色|重写|完善|扩写|补全)(?:一下|下)?(?:这|那|上面|前面)(?:一?段|部分|章节?|篇|内容|文字)/i;

/**
 * 裸「继续」——**只在**会话已有文档交付物时继承文档意图。
 *
 * 不能单独算文档信号：否则任何一句「继续」都会把代码任务洗成文档任务。
 */
const GENERIC_CONTINUE_RE =
  /^(?:继续|接着|继续吧|继续做|继续处理|接着做|接着来|继续下去|go\s+on|continue)[。.!！?？\s]*$/i;

/**
 * 「这段代码 / 这个函数 / 这个脚本」是**代码指代**，不是文档续写。
 *
 * 否则「改一下这段代码」会被 `SPECIFIC_DOCUMENT_CONTINUATION_RE` 里的「这段」
 * 命中，再借着会话里的文档粘性把代码任务洗成文档任务。文档语境（出现「文档」等
 * 文档任务信号）优先，所以这里只在**没有**文档任务信号时否决。
 */
const CODE_REFERENT_RE = /(?:这段|这行|这个|该|当前)(?:代码|函数|方法|脚本|模块|组件|接口实现)/;

/** `.codem-cache/`、`tmp/`、`temp/`、系统 Temp 目录 —— 这些路径下的代码是脚手架，不是产品 */
const SCRATCH_DIR_RE =
  /(?:^|\/)(?:\.codem-cache|\.codem\/cache|\.cache|\.tmp|\.temp|tmp|temp|node_modules\/\.cache)(?:\/|$)/i;

/** 文档生成脚本的 basename（小写）：`build_doc.py` / `make_report.py` /
 * `docgen.py` / `report_builder.py` / `gen_pptx.py` …
 */
const DOC_BUILD_SCRIPT_RE =
  /^(?:(?:build|make|gen|generate|create|render|export|write)[_-]?(?:docx?|docs?|md|markdown|pdf|pptx?|xlsx?|word|report|deck)|(?:docx?|docs?|md|markdown|pdf|pptx?|xlsx?|word|report|deck)[_-]?(?:build|builder|gen|generator|make|maker))\b[^/]*\.(?:py|pyi|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd)$/i;

/** 可执行脚本扩展名（用于识别「这一轮被执行的生成脚本」） */
const SCRIPT_EXT_RE = /\.(?:py|pyi|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd)$/i;

/** 产品源码树：这些目录下的代码即使被执行过也算产品代码，不因“跑过”降级成 helper */
const SOURCE_TREE_RE = /(?:^|\/)(?:src|lib|app|apps|packages|src-tauri)(?:\/|$)/i;

function normalizePath(path: string): string {
  return String(path ?? "").trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/");
}

/** 单个显式路径的分类。未知扩展名按 unknown，不猜。 */
export function classifyChangePath(path: string): ChangeScope {
  const p = normalizePath(path);
  if (!p) return "unknown";
  const base = p.split("/").pop()?.toLowerCase() ?? "";
  if (CODE_BASENAMES.has(base)) return "code";
  if (CODE_EXT_RE.test(base)) return "code";
  if (DOCUMENT_EXT_RE.test(base)) return "document";
  return "unknown";
}

export interface ChangeTextScope {
  code: boolean;
  document: boolean;
}

/**
 * 从一段命令/输出里提取路径扩展名。没有路径上下文时只回答「看见了什么」，
 * 不直接决定是否验证（调用方还要结合任务描述）。
 */
export function classifyChangeText(text: string): ChangeTextScope {
  const value = String(text ?? "");
  const code = CODE_TEXT_RE.test(value) || [...CODE_BASENAMES].some((name) => value.toLowerCase().includes(name));
  const document = DOCUMENT_TEXT_RE.test(value) || DOCUMENT_COMMAND_RE.test(value);
  return { code, document };
}

/** 是否临时/缓存目录（这些路径下的代码是脚手架） */
export function isScratchPath(path: string): boolean {
  const p = normalizePath(path);
  if (!p) return false;
  return SCRATCH_DIR_RE.test(p);
}

/** 是不是「用来生成文档的脚本」（只看 basename，与目录无关） */
export function looksLikeDocumentBuildScript(path: string): boolean {
  const p = normalizePath(path);
  if (!p) return false;
  const base = p.split("/").pop() ?? "";
  return DOC_BUILD_SCRIPT_RE.test(base);
}

/** 一段命令文本里是否出现了文档生成脚本（用于不透明 bash 命令的兜底） */
export function looksLikeDocumentBuildScriptText(text: string): boolean {
  const value = String(text ?? "");
  if (!value) return false;
  const tokens = value.match(/[^\s"'`),;|&]+\.(?:py|pyi|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd)\b/gi) ?? [];
  return tokens.some((token) => looksLikeDocumentBuildScript(token));
}

function basenameOf(path: string): string {
  return normalizePath(path).split("/").pop() ?? "";
}

/**
 * 这一轮**实际执行过**的脚本 basename（小写）。
 *
 * 为什么需要它：文档生成脚本不一定叫 `build_doc.py`（也可能是 `gen.py` /
 * `make_assets.py`）。用户明明要的是文档时，一个被 `python gen.py` 真正跑过、
 * 且不在产品源码树下的脚本，是**生成工具**而不是要交付的产品代码。
 */
function executedScriptBasenames(text: string): Set<string> {
  const out = new Set<string>();
  const value = String(text ?? "");
  if (!value) return out;
  const tokens = value.match(/[^\s"'`),;|&]+\.(?:py|pyi|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd)\b/gi) ?? [];
  for (const token of tokens) {
    const base = basenameOf(token).toLowerCase();
    if (base && SCRIPT_EXT_RE.test(base)) out.add(base);
  }
  return out;
}

/**
 * helper code 判定。
 *
 * - 临时/缓存目录：无条件 helper（不是可交付的产品代码）；
 * - 文档生成脚本：**仅当**最终交付物是文档时才算 helper；纯代码任务里
 *   `修复 build_doc.py 的 bug` 仍然按产品代码处理（不能拿名字当免检牌）。
 */
export function isHelperCodePath(path: string, context: { docDeliverable?: boolean } = {}): boolean {
  const p = normalizePath(path);
  if (!p) return false;
  if (isScratchPath(p)) return true;
  return context.docDeliverable === true && looksLikeDocumentBuildScript(p);
}

/** 文档任务判定（第 3 条验收：不被 接口/API/代码/测试 一票否决） */
export function looksLikeDocumentTask(
  userMessage: string,
  priorDeliverable: DeliverableKind = "unknown",
): boolean {
  const text = String(userMessage ?? "").trim();
  if (!text) return false;

  /**
   * 代码指代（「改一下这段代码」）优先于「这段」这种续写指代 ——
   * 除非同一句话里还有明确的文档任务信号（「修改文档里的这段代码示例」）。
   */
  if (CODE_REFERENT_RE.test(text) && !DOCUMENT_TASK_RE.test(text)) return false;

  const specific = SPECIFIC_DOCUMENT_CONTINUATION_RE.test(text);
  const generic = GENERIC_CONTINUE_RE.test(text);

  /**
   * 续写/改写指代：**会话已有文档交付物**时直接继承（这就是「继续第 4 章」的修法）。
   * 裸「继续」没有这个粘性就什么都不算 —— 否则任何「继续」都会被当成文档任务。
   */
  if (specific || generic) {
    if (priorDeliverable === "document" || priorDeliverable === "mixed") return true;
    /**
     * 上一轮是明确的代码交付物：不能让一句「继续第 4 章」把会话粘性洗成文档 ——
     * 文档意图只从文档/混合交付物继承。
     */
    if (priorDeliverable === "code") return false;
    if (generic && !specific) return false;
  }

  /**
   * 打分而不是布尔否决：文档信号 >= 代码信号 就按文档处理。
   * 「写一份接口文档，包含代码示例和测试说明」⇒ 文档 2 分、代码 0 分 ⇒ 文档；
   * 「修复文档生成脚本的 bug」⇒ 文档 0 分 ⇒ 代码。
   */
  const docScore =
    (DOCUMENT_TASK_RE.test(text) ? 2 : 0) +
    (DOCUMENT_INTENT_EXT_RE.test(text) ? 2 : 0) +
    (specific ? 1 : 0);
  if (docScore === 0) return false;

  const codeScore =
    (CODE_TASK_VETO_RE.test(text) ? 2 : 0) +
    (CODE_TEXT_RE.test(text) ? 1 : 0);
  return docScore >= codeScore;
}

/** 明确是代码任务（用于会话粘性；文档/混合优先算文档） */
export function looksLikeCodeTask(userMessage: string): boolean {
  const text = String(userMessage ?? "").trim();
  if (!text) return false;
  if (looksLikeDocumentTask(text)) return false;
  return CODE_TASK_VETO_RE.test(text) || CODE_TEXT_RE.test(text);
}

/** 「继续第 4 章」「改一下这段」这类续写/改写指代（不判断会话粘性） */
export function looksLikeDocumentContinuation(text: string): boolean {
  const value = String(text ?? "").trim();
  if (!value) return false;
  return SPECIFIC_DOCUMENT_CONTINUATION_RE.test(value) || GENERIC_CONTINUE_RE.test(value);
}

// ────────────────────────────────────────────────────────────────────────────
// 交付物模型（WS1）
// ────────────────────────────────────────────────────────────────────────────

/** 一轮改动的结构化范围。`deliverable` 是最终判据，四个数组只记原始事实。 */
export interface TurnScope {
  /** 产品代码 / 配置（会要求代码验证） */
  productCode: string[];
  /** 文档生成脚本 / 缓存与临时目录里的代码（不要求代码验证） */
  helperCode: string[];
  /** 文档 / 内容类交付物 */
  documents: string[];
  /** 拿不到具体对象的改动（保守处理） */
  unknown: string[];
  /** 最终交付物类型 */
  deliverable: DeliverableKind;
}

export interface TurnScopeInput {
  /** 本轮明确写/改过的路径（write/edit 参数；bash 能提取到的路径也可以放进来） */
  writtenPaths?: readonly string[];
  /** 用户本轮原始任务描述 */
  userMessage?: string;
  /** 本轮最终可见文本（只在没有明确路径时作为兜底证据） */
  assistantText?: string;
  /** 会话上一轮可判定的交付物（文档意图粘性） */
  priorDeliverable?: DeliverableKind;
  /** 是否有「改了但拿不到路径」的改动（bash 脚本等） */
  opaqueWrite?: boolean;
  /** 不透明改动的命令 + 输出（用于识别 .docx/.py 等扩展名） */
  opaqueText?: string;
}

export function emptyTurnScope(): TurnScope {
  return { productCode: [], helperCode: [], documents: [], unknown: [], deliverable: "unknown" };
}

/**
 * 把「这一轮发生了什么」归纳成 `TurnScope`。
 *
 * 顺序很重要：
 *   1. 明确路径先分桶（document / code / unknown）；
 *   2. 有文档交付信号时，把 `build_doc.py` 这类生成脚本从产品代码挪到 helper；
 *   3. 不透明改动结合任务描述与命令文本判；
 *   4. 最后算 deliverable（mixed 必须是「产品代码 + 文档」）。
 */
export function classifyTurnScope(input: TurnScopeInput = {}): TurnScope {
  const writtenPaths = Array.from(
    new Set((input.writtenPaths ?? []).map(normalizePath).filter(Boolean)),
  );
  const userMessage = String(input.userMessage ?? "");
  const assistantText = String(input.assistantText ?? "");
  const priorDeliverable = input.priorDeliverable ?? "unknown";

  const documentIntent = looksLikeDocumentTask(userMessage, priorDeliverable);
  /**
   * 最终文本点明文档交付物：只在**没有明确代码任务**、也没有产品代码路径时作为兜底证据。
   *
   * 反例（必须防住）：「修复 build_doc.py 的 bug」只改了脚本，回执顺手说
   * 「README.md 也更新了」—— 不能因为这句话就把整轮判成文档交付、免掉代码验证。
   */
  const codeTaskIntent = looksLikeCodeTask(userMessage);
  const assistantDocumentSignal = !codeTaskIntent && DOCUMENT_INTENT_EXT_RE.test(assistantText);

  let productCode: string[] = [];
  const helperCode: string[] = [];
  const documents: string[] = [];
  const unknown: string[] = [];

  for (const path of writtenPaths) {
    const kind = classifyChangePath(path);
    if (kind === "document") {
      documents.push(path);
    } else if (kind === "code") {
      if (isHelperCodePath(path)) helperCode.push(path);
      else productCode.push(path);
    } else {
      unknown.push(path);
    }
  }

  /**
   * 有文档意图 / 已产出文档 / 最终文本点明文档时：
   *   · `build_doc.py` 这类**文档生成脚本**是 helper 不是产品代码；
   *   · 本轮**实际执行过**、且不在产品源码树下的脚本（如 `gen.py`）也是 helper
   *     —— 用户要的是文档，生成工具不该逼着跑测试。
   *
   * 注意顺序：先按路径分桶，再迁移 —— 否则「先写脚本、后写 docx」的轮次会被脚本带偏。
   */
  const opaqueText = String(input.opaqueText ?? "");
  const executedScripts = executedScriptBasenames(opaqueText);
  if (documents.length > 0 || documentIntent || assistantDocumentSignal) {
    const stillProduct: string[] = [];
    for (const path of productCode) {
      const executedGenerator =
        !SOURCE_TREE_RE.test(path) && executedScripts.has(basenameOf(path).toLowerCase());
      if (isHelperCodePath(path, { docDeliverable: true }) || executedGenerator) helperCode.push(path);
      else stillProduct.push(path);
    }
    productCode = stillProduct;
  }

  /** 不透明改动：命令/输出里能看见文档生成脚本或文档输出 ⇒ 文档工作，不逼代码验证 */
  let opaqueDocumentOnly = false;
  if (input.opaqueWrite) {
    const textScope = classifyChangeText(opaqueText);
    const buildScript = looksLikeDocumentBuildScriptText(opaqueText);
    opaqueDocumentOnly = textScope.document || buildScript;
    /**
     * 用户任务明显是文档任务时不追加产品代码标记（`python generate.py` 也可能是
     * 自定义生成脚本）；否则保守地记为 unknown —— 与旧行为一致。
     */
    if (!documentIntent && !opaqueDocumentOnly) {
      unknown.push("<opaque-write>");
    }
  }

  /**
   * 最终文本里的 `.docx/.md` 只有在「没有产品代码路径 + 不透明改动也像文档」时才算交付物：
   * 代码任务修完脚本后顺手说一句「README.md 也更新了」不该把代码验证吞掉。
   */
  const claimedDocument =
    assistantDocumentSignal && productCode.length === 0 && (!input.opaqueWrite || opaqueDocumentOnly);
  const documentDeliverable = documents.length > 0 || documentIntent || claimedDocument;

  let deliverable: DeliverableKind;
  if (productCode.length > 0) {
    deliverable = documentDeliverable ? "mixed" : "code";
  } else if (documentDeliverable) {
    deliverable = "document";
  } else {
    /**
     * helper-only / unknown-only 都还没有明确的最终交付物。收尾时按保守方向处理
     * （见 `verificationKindForScope`：unknown 且确实有改动 ⇒ code）。
     */
    deliverable = "unknown";
  }

  return { productCode, helperCode, documents, unknown, deliverable };
}

/** 收尾验证口径：mixed 同时要求代码验证与文档检查 */
export function verificationKindForScope(scope: TurnScope): VerificationKind {
  switch (scope.deliverable) {
    case "code":
      return "code";
    case "document":
      return "document";
    case "mixed":
      return "mixed";
    default: {
      const changed =
        scope.productCode.length + scope.helperCode.length + scope.documents.length + scope.unknown.length > 0;
      /** 交付物不明但有改动 ⇒ 保守地按代码验证（旧行为） */
      return changed ? "code" : "none";
    }
  }
}

/** 文档交付物也要做「文档检查」（存在/非空/可打开/标题结构/无占位符） */
export function requiresDocumentCheck(scope: TurnScope): boolean {
  const kind = verificationKindForScope(scope);
  return kind === "document" || kind === "mixed";
}

// ────────────────────────────────────────────────────────────────────────────
// 向后兼容入口（第 187 波的字段；新调用方优先用 classifyTurnScope）
// ────────────────────────────────────────────────────────────────────────────

export interface VerificationScopeInput {
  /** 是否明确改过代码/配置（旧字段；视为产品代码） */
  touchedCode?: boolean;
  /** 是否明确只改过文档/内容（旧字段） */
  touchedDocument?: boolean;
  /** 有没有「改了但拿不到具体对象」的改动（旧字段） */
  touchedUnknown?: boolean;
  /** 用户原始任务描述，只用于 unknown 兜底 */
  userMessage?: string;
  /** 新字段：显式产品代码路径 */
  productCode?: readonly string[];
  /** 新字段：显式 helper 代码路径 */
  helperCode?: readonly string[];
  /** 新字段：显式文档路径 */
  documents?: readonly string[];
  /** 新字段：会话上一轮交付物（文档意图粘性） */
  priorDeliverable?: DeliverableKind;
  /** 新字段：本轮最终可见文本 */
  assistantText?: string;
  /** 新字段：不透明改动的命令/输出 */
  opaqueText?: string;
}

function turnScopeFromVerificationInput(input: VerificationScopeInput): TurnScope {
  const hasExplicit = input.productCode !== undefined || input.helperCode !== undefined || input.documents !== undefined;
  if (hasExplicit) {
    const scope = classifyTurnScope({
      writtenPaths: [...(input.productCode ?? []), ...(input.helperCode ?? []), ...(input.documents ?? [])],
      userMessage: input.userMessage,
      assistantText: input.assistantText,
      priorDeliverable: input.priorDeliverable,
      opaqueWrite: input.touchedUnknown === true,
      opaqueText: input.opaqueText,
    });
    return scope;
  }

  const writtenPaths: string[] = [];
  /** 合成路径只用于走同一套分类；不是真实文件 */
  if (input.touchedCode) writtenPaths.push("<legacy-product>.ts");
  if (input.touchedDocument) writtenPaths.push("<legacy-document>.md");
  return classifyTurnScope({
    writtenPaths,
    userMessage: input.userMessage,
    assistantText: input.assistantText,
    priorDeliverable: input.priorDeliverable,
    opaqueWrite: input.touchedUnknown === true,
    opaqueText: input.opaqueText,
  });
}

/**
 * 收尾时是否应该要求「代码验证」（测试/构建/类型检查）。
 *
 * 兼容旧调用：只传 `touched*` 布尔仍然可用；新调用方应优先用 `classifyTurnScope`
 * 再配合 `verificationKindForScope`。
 */
export function requiresCodeVerification(input: VerificationScopeInput): boolean {
  const kind = verificationKindForScope(turnScopeFromVerificationInput(input));
  return kind === "code" || kind === "mixed";
}

// ────────────────────────────────────────────────────────────────────────────
// 验证命令 scope（WS1 第 4 条）
// ────────────────────────────────────────────────────────────────────────────

/** `npm run build:doc` / `npm run docs` / pandoc / soffice / python build_doc.py */
const DOCUMENT_CHECK_COMMAND_RE = new RegExp(
  [
    /** 包管理器里的文档任务（build:doc / docs:build / build-docs / make:pdf …） */
    "(?:^|[\\s&|;(])(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:build|docs?|doc|generate|make)[-:]?(?:docs?|docx?|pdf|pptx?|xlsx?|word|markdown)\\b",
    "(?:^|[\\s&|;(])(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:docs?|doc)\\b",
    /** 文档转换/排版工具 */
    "\\b(?:pandoc|soffice|libreoffice)\\b",
    /** python 文档生成脚本：build_doc.py / make_report.py / docgen.py … */
    "\\bpython[0-9.]*\\b[^\\n]*?\\b(?:build|make|gen|generate|create|render|export|write)[_-]?(?:docx?|docs?|md|markdown|pdf|pptx?|xlsx?|word|report|deck)[^\\s]*\\.py\\b",
    "\\bpython[0-9.]*\\b[^\\n]*?[\\\\/][^\\s\\\\/]*\\.py\\b[^\\n]*?\\.(?:docx?|pdf|pptx?|xlsx?|md)\\b",
    /** 显式的文档输出参数 */
    "--(?:out|output)[=\\s]+[^\\s]*\\.(?:docx?|pdf|pptx?|xlsx?|md)\\b",
  ].join("|"),
  "i",
);

/** 代码验证命令（测试 / 类型检查 / 构建 / lint） */
const CODE_VERIFICATION_COMMAND_RES: RegExp[] = [
  /(^|[\s&|;(])(npm|pnpm|yarn|bun)\s+(run\s+)?(test|vitest|jest|lint|typecheck|check|tsc)\b/i,
  /** `npm run build` 是代码构建；`build:doc` / `build:docs` 是文档检查（见 DOCUMENT_CHECK_COMMAND_RE） */
  /(^|[\s&|;(])(npm|pnpm|yarn|bun)\s+(run\s+)?build\b(?![-:]?(?:docs?|docx?|pdf|pptx?|xlsx?|word|report|md|markdown))/i,
  /(^|[\s&|;(])(npx\s+)?(vitest|jest|mocha|pytest|tsc|eslint|biome|ruff|mypy)\b/i,
  /(^|[\s&|;(])(go\s+test|cargo\s+(test|check|build)|dotnet\s+(test|build))\b/i,
  /\bnode\s+--test\b/i,
  /\bpython\s+-m\s+(pytest|unittest)\b/i,
];

/**
 * 把一条命令分成「代码验证 / 文档检查 / 两者 / 无」。
 *
 * 为什么必须分开：`npm run build:doc` 在旧正则里也会命中 `\bbuild\b`，于是文档轮
 * 被记成「跑过代码验证」——既救不了文档缺失，也让 `build:doc` 冒充测试。
 */
export function classifyVerificationCommand(command: string): VerificationKind {
  const c = String(command ?? "");
  if (!c.trim()) return "none";
  const document = DOCUMENT_CHECK_COMMAND_RE.test(c);
  const code = CODE_VERIFICATION_COMMAND_RES.some((re) => re.test(c));
  if (document && code) return "mixed";
  if (document) return "document";
  if (code) return "code";
  return "none";
}

/** 旧名字保持原语义：**代码**验证命令才返回 true（`build:doc` 不再冒充） */
export function looksLikeVerificationCommand(command: string): boolean {
  const kind = classifyVerificationCommand(command);
  return kind === "code" || kind === "mixed";
}

/** 文档检查命令（存在/可打开/结构） */
export function looksLikeDocumentCheckCommand(command: string): boolean {
  const kind = classifyVerificationCommand(command);
  return kind === "document" || kind === "mixed";
}

// ────────────────────────────────────────────────────────────────────────────
// 文案（纯函数，便于判据直接钉；文档轮绝不出现 测试/构建/未经证实）
// ────────────────────────────────────────────────────────────────────────────

/**
 * 文档任务「没有产出文档」的提醒正文。
 *
 * 要求（WS1 第 5 条）：**不许**出现 测试 / 构建 / 未经证实；
 * 只讲文档自己的验收：存在、非空、能打开、标题/章节结构、无占位符。
 */
export function buildDocumentCheckNudge(): string {
  return (
    "[SYSTEM] 你在这一轮里**没有产出任何可交付的文档**（用户要的是文档交付物）。\n" +
    "文档任务的验收标准是**文件本身**：路径正确、文件真实存在、非空、能打开，" +
    "标题/章节结构完整，正文里没有 TODO / 待补充 / xxx 之类的占位符。\n" +
    "在宣布完成之前请**实际确认**这些点；如果还没写，请先把文档写出来。"
  );
}

/** 文档任务提醒后给用户看的进度提示（text_delta） */
export function buildDocumentCheckNotice(): string {
  return "\n\n🔎 这一轮声称完成，但没有看到文档产出，已要求它先确认文档真的存在、能打开、结构完整…\n\n";
}

/** 文档任务第二次仍然没有产出时的兜底说明（text_delta） */
export function buildDocumentCheckGiveUp(): string {
  return (
    "\n\n⚠️ 这一轮**没有产出可交付的文档**就结束了 —— 请自行核对（文件是否存在、是否非空、" +
    "能否打开、标题/章节是否完整、有没有 TODO/占位符）。\n\n"
  );
}
