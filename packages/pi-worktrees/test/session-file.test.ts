import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { LEDGER_TYPE, type WorktreeRecord } from "#src/ledger";
import { POLICY_TYPE } from "#src/policy";
import { readSessionFile } from "#src/session-file";

const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-worktrees-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const worktree = (path: string, state: WorktreeRecord["state"]): WorktreeRecord => ({
  v: 1,
  kind: "worktree",
  path,
  repo: "/src/api",
  branch: "feat/a",
  base: { sha: "abc" },
  agents: [],
  state,
  createdAt: 1,
  updatedAt: 1,
});
const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });

it("holds the latest record of each worktree and the latest retirement settings", async () => {
  const file = join(directory(), "session.jsonl");
  const lines = [
    { type: "session", id: "s1" },
    custom(LEDGER_TYPE, worktree("/w/a", "active")),
    custom(LEDGER_TYPE, worktree("/w/b", "active")),
    custom(POLICY_TYPE, { v: 1, root: "/w", retire: true }),
    custom(LEDGER_TYPE, worktree("/w/a", "removed")),
    custom(LEDGER_TYPE, { kind: "worktree", path: "/w/c" }),
    custom(POLICY_TYPE, { v: 1, root: "/w", retire: false }),
    custom(POLICY_TYPE, { root: "" }),
    { type: "message", message: { role: "user", content: "what is git:ledger?" } },
  ];
  // The last line was cut short as Pi died.
  writeFileSync(
    file,
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n{"customType":"git:ledger`,
  );
  const { worktrees, prs, policy } = await readSessionFile(file);
  expect([...worktrees.values()].map(({ path, state }) => [path, state])).toEqual([
    ["/w/a", "removed"],
    ["/w/b", "active"],
  ]);
  expect(prs.size).toBe(0);
  expect(policy).toEqual({ v: 1, root: "/w", retire: false });
});

it("holds nothing when the session was never saved", async () => {
  const saved = await readSessionFile(join(directory(), "none.jsonl"));
  expect(saved.worktrees.size).toBe(0);
  expect(saved.policy).toBeUndefined();
});
