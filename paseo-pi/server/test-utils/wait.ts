import { vi } from "vitest";

/**
 * Wait for real work (sockets, files, a process) until `check` stops throwing, and return what it
 * returned. Never count event-loop turns instead: a busy machine goes through hundreds of them
 * before a file is written. It gives up before Vitest's 5 s, so the failure says what was missing.
 */
export function eventually<T>(check: () => T): Promise<T> {
  return vi.waitFor(check, { timeout: 4_000, interval: 5 });
}
