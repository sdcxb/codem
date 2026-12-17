import { describe, expect, it } from "vitest";
import { applyRequestImageBudget } from "../core/llm/request-image-budget";
import type { LLMMessage } from "../core/llm/types";

function userMessage(id: string, content: LLMMessage["content"]): LLMMessage {
  return { id, role: "user", content };
}

const image = (data: string): { type: "image"; mediaType: string; data: string } => ({
  type: "image",
  mediaType: "image/png",
  data,
});

describe("request image budget", () => {
  it("leaves a request without images untouched", () => {
    const messages = [userMessage("u1", "hello")];
    const result = applyRequestImageBudget(messages);
    expect(result.omittedImages).toBe(0);
    expect(result.messages).toEqual(messages);
  });

  it("replaces the oldest images once the image-count budget is exceeded", () => {
    const messages = [
      userMessage("u1", [{ type: "text", text: "first" }, image("a")]),
      userMessage("u2", [image("b"), image("c")]),
    ];
    const result = applyRequestImageBudget(messages, { maxImages: 1, maxBase64Bytes: 100 });
    expect(result.omittedImages).toBe(2);
    expect(result.messages[0].content).toEqual([
      { type: "text", text: "first" },
      { type: "text", text: expect.any(String) },
    ]);
    expect(result.messages[1].content).toEqual([
      { type: "text", text: expect.any(String) },
      image("c"),
    ]);
    // Request shaping never mutates stored history.
    expect(messages[0].content).toEqual([{ type: "text", text: "first" }, image("a")]);
    expect(messages[1].content).toEqual([image("b"), image("c")]);
  });

  it("drops oldest images until the aggregate base64 budget fits", () => {
    const messages = [
      userMessage("u1", [image("1234"), image("5678"), image("9012")]),
    ];
    const result = applyRequestImageBudget(messages, { maxImages: 50, maxBase64Bytes: 4 });
    expect(result.omittedImages).toBe(2);
    expect(result.messages[0].content?.[2]).toEqual(image("9012"));
    expect((result.messages[0].content?.[0] as { type: string }).type).toBe("text");
    expect((result.messages[0].content?.[1] as { type: string }).type).toBe("text");
  });

  it("applies the default count budget and keeps the newest image", () => {
    const images = Array.from({ length: 51 }, (_, index) => image(`img-${index}`));
    const result = applyRequestImageBudget([userMessage("u1", images)]);
    expect(result.omittedImages).toBe(1);
    expect(result.messages[0].content?.[50]).toEqual(image("img-50"));
    expect((result.messages[0].content?.[0] as { type: string }).type).toBe("text");
  });

  it("preserves message metadata when replacing blocks", () => {
    const message: LLMMessage = {
      id: "u1",
      role: "user",
      content: [image("a"), image("b")],
      metadata: { source: "test" },
    };
    const result = applyRequestImageBudget([message], { maxImages: 1, maxBase64Bytes: 100 });
    expect(result.messages[0]).toMatchObject({
      id: "u1",
      role: "user",
      metadata: { source: "test" },
    });
  });
});
