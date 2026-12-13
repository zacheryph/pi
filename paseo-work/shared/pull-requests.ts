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
 * `conflicting`. A merged pull request is `merged` whatever its checks said, and is listed
 * last. A closed one that was not merged has no group: it is not listed.
 *
 * **State** (`prState`) is separate from the group: `draft`, `open` or `merged`. The Pull
 * requests filter chooses by state, so a draft with failing checks is in the `failing` group
 * and still a draft for the filter.
 */
import type { PrGroup, PrState, WorkPr } from "./rows.ts";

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

const stateWord = (pr: PullRequestFacts): string => pr.state.trim().toLowerCase();

/** The pull request was merged. */
export const isMerged = (pr: PullRequestFacts): boolean =>
  pr.isMerged || stateWord(pr) === "merged";

/** The pull request is still open: not merged, and not closed. */
export const isOpen = (pr: PullRequestFacts): boolean =>
  !isMerged(pr) && stateWord(pr) !== "closed";

/** `merged`, `draft` or `open`; null for a pull request closed without merging. */
export function prState(pr: PullRequestFacts): PrState | null {
  if (isMerged(pr)) return "merged";
  if (!isOpen(pr)) return null;
  return pr.isDraft ? "draft" : "open";
}

/** A pull request's URL as two workspaces' copies of it compare: no trailing slash, no case. */
export const sameUrl = (url: string): string => url.trim().replace(/\/+$/, "").toLowerCase();

/** The group of a listed pull request; null for one closed without merging. */
export function prGroup(pr: PullRequestFacts): PrGroup | null {
  if (isMerged(pr)) return "merged";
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
