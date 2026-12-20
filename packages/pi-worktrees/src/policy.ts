/**
 * policy.ts — the settings retirement follows, as the main session records them.
 *
 * They come from pi-git's settings, which depend on the session's directory and environment. A
 * process that only has the session file reads them here instead, and without them it retires
 * nothing.
 */

export const POLICY_TYPE = "git:retirement";
export const POLICY_VERSION = 1;

export interface RetirementPolicy {
  v: typeof POLICY_VERSION;
  /** Resolved worktree root: only what is under it may retire. */
  root: string;
  /** `retireMergedWorktrees`. */
  retire: boolean;
}

export function isRetirementPolicy(value: unknown): value is RetirementPolicy {
  if (!value || typeof value !== "object") return false;
  const policy = value as Record<string, unknown>;
  return (
    policy.v === POLICY_VERSION &&
    typeof policy.root === "string" &&
    policy.root.length > 0 &&
    typeof policy.retire === "boolean"
  );
}
