/**
 * session-file.ts — what a saved session holds, for a process that is not running it.
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { foldRecords, type Ledger } from "#src/fold";
import { LEDGER_TYPE } from "#src/ledger";
import { isRetirementPolicy, POLICY_TYPE, type RetirementPolicy } from "#src/policy";

export interface SavedSession extends Ledger {
  /** The last one recorded; undefined when the session never recorded any. */
  policy?: RetirementPolicy;
}

/** Read a session file line by line; one that is not there holds nothing. */
export async function readSessionFile(file: string): Promise<SavedSession> {
  const records: unknown[] = [];
  let policy: RetirementPolicy | undefined;
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      // Most of a session is messages: only lines that can be ours are parsed.
      if (!line.includes(LEDGER_TYPE) && !line.includes(POLICY_TYPE)) continue;
      let entry: { type?: unknown; customType?: unknown; data?: unknown } | null;
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      if (entry?.type !== "custom") continue;
      if (entry.customType === LEDGER_TYPE) records.push(entry.data);
      else if (entry.customType === POLICY_TYPE && isRetirementPolicy(entry.data))
        policy = entry.data;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { ...foldRecords(records), ...(policy ? { policy } : {}) };
}
