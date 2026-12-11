import type { LhMessage } from "./native-messages.ts";

/** Position of the FIRST assistant message of each id, built once per scan.
 * Mirrors `find`/`findIndex` over the history, so duplicate ids resolve the same way. */
export function assistantIndexById(messages: readonly LhMessage[]): ReadonlyMap<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "assistant" && !index.has(message.id)) index.set(message.id, i);
  }
  return index;
}
