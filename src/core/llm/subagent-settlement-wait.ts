/** Wait for one child settlement, unless the owning agent turn is aborted. */
export async function waitForSettlementOrAbort(
  settlements: readonly Promise<unknown>[],
  signal: AbortSignal,
): Promise<"settled" | "aborted"> {
  if (settlements.length === 0) return "settled";
  if (signal.aborted) return "aborted";

  let onAbort!: () => void;
  const aborted = new Promise<"aborted">((resolve) => {
    onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    await Promise.race([Promise.race(settlements).catch(() => undefined), aborted]);
    return signal.aborted ? "aborted" : "settled";
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
