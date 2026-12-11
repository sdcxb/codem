/**
 * 会话「隐藏状态就绪」预热判据（1.18.4 起为 WARM；WS3/WS4 残余后改为**计数**版）。
 *
 * ## 历史（为什么这个文件还叫 mirror-warmup）
 *
 * 1.18.4 的用户现场：多轮对话期间水位提示条一直不出现，重启 Codem 后才突然提示 100%。
 * 根因是启动时只 warm 了当时的 active session，新建/切换的会话没有镜像 ⇒
 * `isHiddenStateAuthoritative` 持续 false ⇒ 水位与自动压缩在当前进程里"永远未知"。
 * 当时的修法是在 ChatPanel 里 `warmSessionMessageMirror(activeSessionId)`。
 *
 * ## 现在守的是另一件事（WS3/WS4 残余）
 *
 * 那个"预热"的代价是：**每切一个会话就把整份消息索引（所有正文）读进渲染进程**
 * （`rustMessageSource()` → `RustMessageMirror.ensureLoaded`）。大会话光切换就能 OOM。
 * 而它唯一的用途是让水位知道"隐藏状态"—— 引擎早就有 O(1) 的 `messages.count`
 * （`total` / `visible` / `hidden`），一次 IPC、常数内存。
 *
 * | # | 判据 |
 * | --- | --- |
 * | WARM-1 | `warmSessionMessageCounts` 只发一次计数：**不调用 `ensureLoaded`**；pending 时未知，成功后成权威 |
 * | WARM-2 | 计数读失败 ⇒ 未知（不是 0、不是权威），且**不退回**整会话加载 |
 * | WARM-3 | `getMessageCount` 用计数快照；没有快照且镜像没加载时返回 0，且**不触发加载** |
 * | WARM-4 | `ChatPanel` 在 active session 变化时预热**计数**（不是镜像） |
 * | WARM-5 | 水位读数不加载整会话镜像，并用计数当"集合是否完整"的校验和 |
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setStoragePort, getStoragePort } from "../core/storage/port";
import {
  __resetSessionMessageCountsForTests,
  getMessageCount,
  getSessionMessageCountFacts,
  getSessionMessageCountStatus,
  isHiddenStateAuthoritative,
  listMessages,
  readVisibleMessagesWithoutLoad,
  warmSessionMessageCounts,
} from "../core/storage/message";
import { __resetWaterLevelCache, readContextWaterLevel } from "../core/context/water-level";
import { createFakeStoragePort, type FakeStoragePort } from "./fake-storage-port";

const SESSION = "s1";

function seededPort(): FakeStoragePort {
  return createFakeStoragePort({
    seed: {
      messages: [
        { id: "m1", session_id: SESSION, role: "user", content: "写一份文档", timestamp: 1, hidden: 0 },
        { id: "m2", session_id: SESSION, role: "assistant", content: "好的", timestamp: 2, hidden: 0 },
        /* 被压缩隐藏的那条：计数里不算可见 */
        { id: "m3", session_id: SESSION, role: "user", content: "旧上下文", timestamp: 3, hidden: 1 },
      ],
    },
  });
}

beforeEach(() => {
  __resetSessionMessageCountsForTests();
  __resetWaterLevelCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  setStoragePort(null);
  __resetSessionMessageCountsForTests();
  vi.restoreAllMocks();
});

describe("WARM：会话隐藏状态由 O(1) 计数回答（不再预热整份镜像）", () => {
  it("WARM-1: warm 计数只发 messages.count —— 不调用 ensureLoaded；pending 未知、成功后成权威", async () => {
    const port = seededPort();
    setStoragePort(port);
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");

    const pending = warmSessionMessageCounts(SESSION);
    expect(getSessionMessageCountStatus(SESSION), "命令在途 ⇒ pending").toBe("pending");
    expect(
      isHiddenStateAuthoritative(SESSION),
      "计数还没回来时不许冒充权威（否则水位可能把隐藏历史算成可见）",
    ).toBe(false);

    const facts = await pending;
    expect(facts).toEqual({ total: 3, visible: 2, hidden: 1, at: expect.any(Number) });

    expect(getSessionMessageCountStatus(SESSION)).toBe("known");
    expect(isHiddenStateAuthoritative(SESSION), "计数成功 ⇒ 隐藏状态权威").toBe(true);
    expect(
      ensureLoaded,
      "预热计数**不得**触发整会话镜像加载（那正是 WS3/WS4 的 OOM 根因）",
    ).not.toHaveBeenCalled();
  });

  it("WARM-1b: 计数可重复 warm（新写入后能刷新），且并发调用合并成一次", async () => {
    const port = seededPort();
    setStoragePort(port);
    await Promise.all([warmSessionMessageCounts(SESSION), warmSessionMessageCounts(SESSION)]);
    expect(getSessionMessageCountFacts(SESSION)?.total).toBe(3);

    /* 追加一条可见消息（走产品的索引写入口，与流式落库同一条路） */
    await port.data.command("messages.upsert_index", {
      id: "m4",
      session_id: SESSION,
      role: "user",
      content: "新的一条",
      timestamp: 4,
      status: "done",
    });
    const refreshed = await warmSessionMessageCounts(SESSION);
    expect(refreshed, "再次 warm 必须读到新真值，而不是把旧快照钉住").toMatchObject({
      total: 4,
      visible: 3,
      hidden: 1,
    });
  });

  it("WARM-2: 计数读失败 ⇒ 未知（不是 0、不是权威），且不退回整会话加载", async () => {
    const port = seededPort();
    setStoragePort(port);
    const original = port.data.command.bind(port.data);
    port.data.command = (async (command: string, params?: Record<string, unknown>) => {
      if (command === "messages.count") throw new Error("引擎读失败（测试注入）");
      return original(command, params);
    }) as typeof port.data.command;
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");

    await expect(warmSessionMessageCounts(SESSION)).resolves.toBeNull();
    expect(getSessionMessageCountStatus(SESSION)).toBe("failed");
    expect(getSessionMessageCountFacts(SESSION)).toBeNull();
    expect(isHiddenStateAuthoritative(SESSION), "读失败 = 未知，不许当成「没有隐藏」").toBe(false);
    expect(
      ensureLoaded,
      "失败也不能退回整会话加载（否则 OOM 又回来了）",
    ).not.toHaveBeenCalled();
  });

  it("WARM-3: getMessageCount 用计数快照；无快照且镜像没加载 ⇒ 0，且不触发加载", async () => {
    const port = seededPort();
    setStoragePort(port);
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");

    expect(getMessageCount(SESSION), "没有任何计数事实时不许为一个数字加载整份正文").toBe(0);
    expect(ensureLoaded).not.toHaveBeenCalled();

    await warmSessionMessageCounts(SESSION);
    expect(getMessageCount(SESSION), "计数快照与镜像计数同口径（含 hidden）").toBe(3);
    expect(ensureLoaded).not.toHaveBeenCalled();
  });

  it("WARM-3b: 镜像已加载时 getMessageCount 才读镜像计数（仍然不触发加载）", async () => {
    const port = seededPort();
    setStoragePort(port);
    /* 显式全量读者（fork/导出/模型建上下文那条路）先加载镜像 */
    listMessages(SESSION);
    expect(port.messages.isLoaded(SESSION), "前提：显式全量读者把镜像读进来了").toBe(true);
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");

    expect(getMessageCount(SESSION)).toBe(3);
    expect(ensureLoaded, "已加载后读计数不该再触发加载").not.toHaveBeenCalled();
  });

  it("WARM-4: ChatPanel 在 active session 变化时预热**计数**（不是镜像）", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/ChatPanel.tsx"), "utf8");
    const messageImports = src
      .split("\n")
      .filter((line) => line.includes('from "../core/storage/message"'))
      .join("\n");
    expect(messageImports).toContain("warmSessionMessageCounts");
    expect(
      messageImports,
      "旧的全量预热必须从导入里删除（它是每切会话就读整份正文的入口）",
    ).not.toContain("warmSessionMessageMirror");
    expect(src).toMatch(
      /useEffect\(\(\) => \{\s*void warmSessionMessageCounts\(activeSessionId\);\s*\}, \[activeSessionId\]\)/,
    );
  });

  it("WARM-5: 水位读数不加载镜像，并用计数当「集合是否完整」的校验和", async () => {
    const port = seededPort();
    setStoragePort(port);
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");
    await warmSessionMessageCounts(SESSION);

    /* 镜像没加载、日志没 hydrate ⇒ 读到的可见集是空的（不是"确实没有消息"） */
    const partial = readVisibleMessagesWithoutLoad(SESSION);
    expect(partial.messages).toHaveLength(0);
    expect(partial.countsConsistent, "0 条 vs 权威可见 2 条 ⇒ 不一致").toBe(false);
    expect(ensureLoaded, "水位读数不许触发整会话加载").not.toHaveBeenCalled();
    expect(
      readContextWaterLevel(SESSION),
      "集合不完整 ⇒ 未知水位（不许报一个基于残缺集合的假百分比）",
    ).toMatchObject({ authoritative: false, used: 0, source: "unknown" });

    /* 显式全量读者把镜像加载之后，同一份读数变成完整的 */
    listMessages(SESSION);
    const full = readVisibleMessagesWithoutLoad(SESSION);
    expect(full.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(full.countsConsistent, "2 条 vs 权威可见 2 条 ⇒ 一致").toBe(true);
    const level = readContextWaterLevel(SESSION);
    expect(level.authoritative).toBe(true);
    expect(level.messageCount).toBe(2);
  });

  it("WARM-5b: 计数未知时水位是未知（且不会因此去加载镜像）", () => {
    const port = seededPort();
    setStoragePort(port);
    const ensureLoaded = vi.spyOn(port.messages, "ensureLoaded");

    expect(readContextWaterLevel(SESSION).authoritative, "没有计数、镜像也没加载 ⇒ 未知").toBe(false);
    expect(ensureLoaded, "未知水位也不许用整会话加载来「补齐」").not.toHaveBeenCalled();
  });

  it("WARM-6: 端口换过（重新注册）后旧计数作废，不许冒充新数据源的权威", async () => {
    const first = seededPort();
    setStoragePort(first);
    await warmSessionMessageCounts(SESSION);
    expect(getSessionMessageCountFacts(SESSION)?.total).toBe(3);

    /* 新端口（例如重连/测试换基座）里只有 1 条：旧快照属于另一份数据 */
    const second = createFakeStoragePort({
      seed: {
        messages: [
          { id: "x1", session_id: SESSION, role: "user", content: "只有一条", timestamp: 1, hidden: 0 },
        ],
      },
    });
    setStoragePort(second);
    expect(getSessionMessageCountFacts(SESSION), "端口换了 ⇒ 旧计数作废").toBeNull();
    expect(isHiddenStateAuthoritative(SESSION)).toBe(false);

    const fresh = await warmSessionMessageCounts(SESSION);
    expect(fresh).toMatchObject({ total: 1, visible: 1, hidden: 0 });
    expect(getStoragePort()).toBe(second);
  });
});
