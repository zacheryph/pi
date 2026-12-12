/**
 * A fake `twg` for tests: answers each command from step 2's fixtures (`spikes/twg/`) and
 * records every call, so no process runs and no Jira is read.
 */
import { readFileSync } from "node:fs";

import type { TwgResult, TwgRunner } from "./twg.ts";

const fixture = (name: string): string =>
  readFileSync(new URL(`../../spikes/twg/${name}.json`, import.meta.url), "utf8");

export const FIXTURES = {
  current: fixture("current"),
  future: fixture("future"),
  allMine: fixture("all-mine"),
  signedOut: fixture("signed-out"),
  getComments: fixture("get-comments"),
};

export interface FakeTwg {
  run: TwgRunner;
  /** Every call's arguments, in order. */
  calls: string[][];
  /** The JQL of each call that had one. */
  jql(): string[];
  /** Answer the next calls with this instead of the fixtures (until it is set to null). */
  override: TwgResult | null;
  /** The sprint-field lookup finds no ticket in a sprint. */
  noSprintTickets: boolean;
  /** Calls wait until their signal aborts, as a twg that never answers does. */
  hang: boolean;
  /** How many calls are running now, and the most that ever were. */
  running: number;
  peak: number;
}

export const ok = (stdout: string): TwgResult => ({ kind: "exit", code: 0, stdout, stderr: "" });

export function fakeTwg(): FakeTwg {
  const fake: FakeTwg = {
    calls: [],
    override: null,
    noSprintTickets: false,
    hang: false,
    running: 0,
    peak: 0,
    jql: () =>
      fake.calls.flatMap((args) => {
        const at = args.indexOf("--jql");
        return at < 0 ? [] : [args[at + 1]!];
      }),
    async run(args, options) {
      fake.calls.push([...args]);
      if (fake.hang) {
        fake.running += 1;
        fake.peak = Math.max(fake.peak, fake.running);
        return new Promise<TwgResult>((resolve) => {
          options.signal?.addEventListener("abort", () => {
            fake.running -= 1;
            resolve({ kind: "aborted" });
          });
        });
      }
      if (fake.override) return fake.override;
      const at = args.indexOf("--jql");
      const jql = at < 0 ? "" : args[at + 1]!;
      if (jql.includes("sprint is not EMPTY"))
        return fake.noSprintTickets
          ? ok(JSON.stringify({ data: { issues: [] } }))
          : ok(FIXTURES.current);
      if (jql.includes("openSprints()")) return ok(FIXTURES.current);
      if (jql.includes("futureSprints()")) return ok(FIXTURES.future);
      if (jql.includes("statusCategory != Done")) return ok(FIXTURES.allMine);
      return { kind: "exit", code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
    },
  };
  return fake;
}
