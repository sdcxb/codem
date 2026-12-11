/**
 * WS4：合并气泡缓存的上限改成**字节预算 + LRU**（原来只有 240 条计数上限）。
 *
 * ## 为什么条数上限不算“有界”
 *
 * 一条合并结果 = 组内全文拼接。长会话一组可以到几 MB，240 条就能驻留几百 MB；
 * 反过来短内容时 240 条又过于保守。真正需要约束的是**字节**。
 *
 * ## 本文件钉住四条
 *
 * 1. **预算 8 MB**：大量不同的组不会把缓存撑过预算（`assistantGroupCacheStats` 可证）；
 * 2. **LRU**：命中会把条目移到“最新使用”，逐出先走最久未用的那条；
 * 3. **memo 语义不变**：同一组仍返回同一对象引用（这是这个缓存存在的理由）；
 * 4. **单条超预算时至少留一条**：否则每次渲染都要把超大组重新拼接一遍
 *    （更慢、分配更多）；真实上界是 `max(预算, 最大一组)`，不随会话累积。
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  ASSISTANT_GROUP_CACHE_BUDGET_BYTES,
  assistantGroupCacheStats,
  mergeAssistantGroup,
  resetAssistantGroupCache,
} from "../components/assistant-group-merge";
import type { Message } from "../store";

/** 两段一组的 assistant 组（第二段带 `chars` 个字符，决定这条缓存的大小） */
function group(id: string, chars: number): Message[] {
  return [
    { id: `${id}-a`, role: "assistant", content: "开头", timestamp: 1 } as Message,
    {
      id: `${id}-b`,
      role: "assistant",
      content: "x".repeat(chars),
      timestamp: 2,
      status: "done",
    } as Message,
  ];
}

beforeEach(() => {
  resetAssistantGroupCache();
});

describe("WS4-MERGE：合并缓存按字节预算 + LRU 逐出", () => {
  it("MERGE-B1: 预算是 8 MB，且大量不同的组不会把缓存撑过预算", () => {
    expect(ASSISTANT_GROUP_CACHE_BUDGET_BYTES, "预算必须是 8 MB（不是条数）").toBe(8 * 1024 * 1024);
    expect(assistantGroupCacheStats().budgetBytes).toBe(ASSISTANT_GROUP_CACHE_BUDGET_BYTES);

    // 每条约占预算的 40%（`content.length * 2` 记账）→ 10 条必然触发逐出
    const chars = Math.floor(ASSISTANT_GROUP_CACHE_BUDGET_BYTES * 0.2);
    for (let i = 0; i < 10; i++) mergeAssistantGroup(group(`g${i}`, chars));

    const stats = assistantGroupCacheStats();
    expect(stats.bytes, "总字节不得超过预算").toBeLessThanOrEqual(ASSISTANT_GROUP_CACHE_BUDGET_BYTES);
    expect(stats.evictions, "超预算必须真的逐出（不是只把计数清零）").toBeGreaterThan(0);
    expect(stats.entries, "条目数也应落在预算允许的范围内").toBeLessThan(10);
    expect(stats.entries, "至少保留最新一条").toBeGreaterThanOrEqual(1);
  });

  it("MERGE-B2: 命中即最新使用；逐出先走最久未用的那条", () => {
    const chars = Math.floor(ASSISTANT_GROUP_CACHE_BUDGET_BYTES * 0.2); // 每条约 0.4 预算
    const ref0 = mergeAssistantGroup(group("a", chars));
    const ref1 = mergeAssistantGroup(group("b", chars));
    // 命中 a ⇒ a 变成“最新使用”，b 成为最久未用
    expect(mergeAssistantGroup(group("a", chars))).toBe(ref0);

    // 再塞一条 ⇒ 总占用超预算 ⇒ 逐出 b（而不是刚用过的 a）
    mergeAssistantGroup(group("c", chars));

    expect(mergeAssistantGroup(group("a", chars)), "刚命中的 a 必须还在缓存里").toBe(ref0);
    expect(
      mergeAssistantGroup(group("b", chars)),
      "最久未用的 b 应已被逐出（重新合并 ⇒ 新对象）",
    ).not.toBe(ref1);
  });

  it("MERGE-B3: 逐出只让合并重新发生一次，**不会读到旧内容**", () => {
    const chars = Math.floor(ASSISTANT_GROUP_CACHE_BUDGET_BYTES * 0.6); // 单条就超预算，只留一条
    const first = mergeAssistantGroup(group("x", chars));
    mergeAssistantGroup(group("y", chars)); // 逐出 x
    const rebuilt = mergeAssistantGroup(group("x", chars));
    expect(rebuilt).not.toBe(first);
    expect(rebuilt.content.startsWith("开头"), "重新合并的内容必须来自本组").toBe(true);
    expect(rebuilt.content.length, "正文长度必须与组内一致").toBe(
      "开头\n\n---\n\n".length + chars,
    );
    expect(rebuilt.id).toBe("x-a");
  });

  it("MERGE-B4: 单条超预算时保留恰好一份（上界 = max(预算, 最大一组)，不随会话累积）", () => {
    const chars = ASSISTANT_GROUP_CACHE_BUDGET_BYTES; // 记账后 ≈ 2× 预算
    const only = mergeAssistantGroup(group("huge", chars));
    expect(mergeAssistantGroup(group("huge", chars)), "memo 语义对超大组同样成立").toBe(only);

    const afterFirst = assistantGroupCacheStats();
    expect(afterFirst.entries).toBe(1);
    expect(afterFirst.bytes, "单条可以超预算（刻意的取舍，见文件头）").toBeGreaterThan(
      ASSISTANT_GROUP_CACHE_BUDGET_BYTES,
    );

    // 再来一个超大组：旧的被逐出，仍然只留一份 —— 不会累积
    const other = mergeAssistantGroup(group("huge2", chars));
    const afterSecond = assistantGroupCacheStats();
    expect(afterSecond.entries).toBe(1);
    expect(afterSecond.evictions).toBe(1);
    expect(mergeAssistantGroup(group("huge2", chars))).toBe(other);
    expect(
      mergeAssistantGroup(group("huge", chars)),
      "被逐出的超大组重新合并 ⇒ 新对象",
    ).not.toBe(only);
  });

  it("MERGE-B5: 内容/状态变化仍然换键（正确性优先于命中率）", () => {
    const ref = mergeAssistantGroup(group("s", 100));
    const changed = mergeAssistantGroup([
      group("s", 100)[0],
      { id: "s-b", role: "assistant", content: "x".repeat(100), timestamp: 2, status: "streaming" } as Message,
    ]);
    expect(changed).not.toBe(ref);
    expect(changed.status).toBe("streaming");
  });
});
