/**
 * Request-time image payload budget.
 *
 * AI Code With (and several other compatible gateways) reject an oversized
 * request body with HTTP 413.  Codem stores user image attachments in message
 * history and now sends them natively to vision-capable models; without a
 * request-level budget a long conversation can replay many base64 images and
 * hit that limit.
 *
 * This module only shapes one outgoing request.  Stored history and the UI
 * remain untouched: the oldest images over budget are replaced by a text
 * placeholder, deterministic for the current request, while the newest images
 * stay intact.  The operation is intentionally pure so it can be tested and
 * shared by all providers.
 */

import type { ContentBlock, LLMMessage } from "./types";

export const REQUEST_IMAGE_BUDGET = Object.freeze({
  maxImages: 50,
  /** Aggregate base64 payload, matching the safe order of the observed 413 limit. */
  maxBase64Bytes: 20 * 1024 * 1024,
});

export interface RequestImageBudgetOptions {
  maxImages?: number;
  maxBase64Bytes?: number;
}

export interface RequestImageBudgetResult {
  messages: LLMMessage[];
  omittedImages: number;
}

const OMITTED_IMAGE_PLACEHOLDER =
  "[Image omitted from this request to stay within the provider's image payload limit.]";

interface ImageOccurrence {
  messageIndex: number;
  blockIndex: number;
  base64Length: number;
}

/**
 * Replace the oldest image blocks in one request once its image count or
 * aggregate base64 size exceeds the budget.
 */
export function applyRequestImageBudget(
  messages: readonly LLMMessage[],
  options: RequestImageBudgetOptions = {},
): RequestImageBudgetResult {
  const maxImages = options.maxImages ?? REQUEST_IMAGE_BUDGET.maxImages;
  const maxBase64Bytes = options.maxBase64Bytes ?? REQUEST_IMAGE_BUDGET.maxBase64Bytes;
  const images: ImageOccurrence[] = [];

  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!Array.isArray(message.content)) continue;
    for (let blockIndex = 0; blockIndex < message.content.length; blockIndex += 1) {
      const block = message.content[blockIndex];
      if (block.type !== "image") continue;
      images.push({
        messageIndex,
        blockIndex,
        base64Length: typeof block.data === "string" ? block.data.length : 0,
      });
    }
  }

  if (images.length === 0) return { messages: [...messages], omittedImages: 0 };

  let remainingCount = images.length;
  let remainingBytes = images.reduce((sum, image) => sum + image.base64Length, 0);
  let dropCount = 0;
  while (
    dropCount < images.length
    && (remainingCount > maxImages || remainingBytes > maxBase64Bytes)
  ) {
    remainingCount -= 1;
    remainingBytes -= images[dropCount].base64Length;
    dropCount += 1;
  }
  if (dropCount === 0) return { messages: [...messages], omittedImages: 0 };

  const dropped = new Set(
    images.slice(0, dropCount).map(image => `${image.messageIndex}:${image.blockIndex}`),
  );
  const nextMessages = messages.map((message, messageIndex) => {
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((block, blockIndex) => {
      if (block.type !== "image" || !dropped.has(`${messageIndex}:${blockIndex}`)) return block;
      changed = true;
      return { type: "text", text: OMITTED_IMAGE_PLACEHOLDER } satisfies ContentBlock;
    });
    return changed ? { ...message, content } : message;
  });

  return { messages: nextMessages, omittedImages: dropCount };
}
