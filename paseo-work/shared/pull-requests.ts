/**
 * Which group a workspace's pull request belongs to, from the `githubRuntime.pullRequest` of
 * Paseo's workspace descriptor. Pure: the server's PR source and its tests use it, and the
 * screen reads the group off the row.
 *
 * **Precedence.** A pull request is in the first group that fits, in this order:
 *
 * 1. `failing`: its checks failed (`checksStatus: "failure"`);
 * 2. `changes`: a reviewer asked for changes (`reviewDecision: "changes_requested"`);
 * 3. `conflicting`: it cannot merge cleanly (`mergeable: "CONFLICTING"`);
 * 4. `ready`: approved, or in a repository that requires no review (`reviewDecision: null`),
 *    with checks green or none, not a draft;
 * 5. `waiting`: any other pull request that is not a draft (waiting on a review or on checks);
 * 6. `draft`: what is left, a draft.
 *
 * So a draft with failing checks is `failing`, and an approved pull request with a conflict is
 * `conflicting`. A merged or closed pull request has no group: it is not listed.
 */
import type { PrGroup, WorkPr } from "./rows.ts";

/** The part of a descriptor's `githubRuntime.pullRequest` this reads. */
export interface PullRequestFacts {
  url: string;
  title: string;
  state: string;
  isMerged: boolean;
  number?: number | undefined;
  isDraft?: boolean | undefined;
  mergeable?: "UNKNOWN" | "MERGEABLE" | "CONFLICTING" | undefined;
  checks?: ReadonlyArray<{ status: "success" | "pending" | "failure" | "skipped" | "cancelled" }>;
  checksStatus?: "success" | "pending" | "none" | "failure" | undefined;
  reviewDecision?: "pending" | "approved" | "changes_requested" | null | undefined;
  /** The pull request's head branch. */
  headRefName?: string | undefined;
  repoOwner?: string | undefined;
  repoName?: string | undefined;
}

/** The pull request is still open: not merged, and its state is not `closed` or `merged`. */
export const isOpen = (pr: PullRequestFacts): boolean =>
  !pr.isMerged && !["closed", "merged"].includes(pr.state.trim().toLowerCase());

/** The group of an open pull request; null for a merged or closed one. */
export function prGroup(pr: PullRequestFacts): PrGroup | null {
  if (!isOpen(pr)) return null;
  if (pr.checksStatus === "failure") return "failing";
  if (pr.reviewDecision === "changes_requested") return "changes";
  if (pr.mergeable === "CONFLICTING") return "conflicting";
  if (pr.isDraft) return "draft";
  // GitHub's null decision means no review is required; `pending` means one is.
  const reviewed = pr.reviewDecision === "approved" || pr.reviewDecision === null;
  if (reviewed && (pr.checksStatus === "success" || pr.checksStatus === "none")) return "ready";
  return "waiting";
}

/** The checks that ran, by outcome: skipped and cancelled ones are left out, as Paseo's own status leaves them. */
export function checkCounts(pr: PullRequestFacts): WorkPr["checks"] {
  if (!pr.checks?.length) return undefined;
  const counts = { passed: 0, failed: 0, pending: 0 };
  for (const { status } of pr.checks) {
    if (status === "success") counts.passed += 1;
    else if (status === "failure") counts.failed += 1;
    else if (status === "pending") counts.pending += 1;
  }
  return counts.passed + counts.failed + counts.pending ? counts : undefined;
}
