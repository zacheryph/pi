import { describe, expect, it } from "vitest";

import {
  checkCounts,
  isOpen,
  prGroup,
  prState,
  sameUrl,
  type PullRequestFacts,
} from "./pull-requests.ts";

const pr = (extra: Partial<PullRequestFacts> = {}): PullRequestFacts => ({
  url: "https://github.com/acme/repo/pull/1",
  title: "Change",
  state: "open",
  isMerged: false,
  ...extra,
});

describe("a pull request's group", () => {
  it("puts each pull request in the group its status names", () => {
    expect(prGroup(pr({ checksStatus: "failure" }))).toBe("failing");
    expect(prGroup(pr({ reviewDecision: "changes_requested" }))).toBe("changes");
    expect(prGroup(pr({ mergeable: "CONFLICTING" }))).toBe("conflicting");
    expect(prGroup(pr({ reviewDecision: "approved", checksStatus: "success" }))).toBe("ready");
    expect(prGroup(pr({ reviewDecision: "approved", checksStatus: "none" }))).toBe("ready");
    expect(prGroup(pr({ reviewDecision: "pending", checksStatus: "success" }))).toBe("waiting");
    expect(prGroup(pr())).toBe("waiting");
    expect(prGroup(pr({ isDraft: true }))).toBe("draft");
  });

  it("takes the first group that fits: failing, changes, conflicting, ready, waiting, draft", () => {
    const everything = pr({
      checksStatus: "failure",
      reviewDecision: "changes_requested",
      mergeable: "CONFLICTING",
      isDraft: true,
    });
    expect(prGroup(everything)).toBe("failing");
    expect(prGroup({ ...everything, checksStatus: "success" })).toBe("changes");
    expect(prGroup({ ...everything, checksStatus: "success", reviewDecision: "pending" })).toBe(
      "conflicting",
    );
    expect(
      prGroup({
        ...everything,
        checksStatus: "success",
        reviewDecision: null,
        mergeable: "UNKNOWN",
      }),
    ).toBe("draft");
    // An approved, green pull request that conflicts is not ready to merge.
    expect(
      prGroup(
        pr({ reviewDecision: "approved", checksStatus: "success", mergeable: "CONFLICTING" }),
      ),
    ).toBe("conflicting");
    // A draft is never ready, even approved and green.
    expect(
      prGroup(pr({ reviewDecision: "approved", checksStatus: "success", isDraft: true })),
    ).toBe("draft");
    // Approved but still running checks is not ready yet.
    expect(prGroup(pr({ reviewDecision: "approved", checksStatus: "pending" }))).toBe("waiting");
    // No review required (a null decision): green or no checks is ready; pending review is not.
    expect(prGroup(pr({ reviewDecision: null, checksStatus: "success" }))).toBe("ready");
    expect(prGroup(pr({ reviewDecision: null, checksStatus: "none" }))).toBe("ready");
    expect(prGroup(pr({ reviewDecision: null, checksStatus: "pending" }))).toBe("waiting");
    expect(prGroup(pr({ reviewDecision: "pending", checksStatus: "success" }))).toBe("waiting");
    expect(prGroup(pr({ reviewDecision: null, checksStatus: "success", isDraft: true }))).toBe(
      "draft",
    );
  });

  it("puts a merged pull request in the merged group, whatever its checks said", () => {
    expect(prGroup(pr({ isMerged: true, state: "merged" }))).toBe("merged");
    expect(prGroup(pr({ isMerged: true }))).toBe("merged");
    expect(prGroup(pr({ state: "MERGED", checksStatus: "failure" }))).toBe("merged");
  });

  it("gives a pull request closed without merging no group and no state", () => {
    expect(prGroup(pr({ state: "CLOSED" }))).toBeNull();
    expect(prState(pr({ state: "CLOSED" }))).toBeNull();
    expect(isOpen(pr({ state: "OPEN" }))).toBe(true);
    expect(isOpen(pr({ isMerged: true, state: "merged" }))).toBe(false);
  });

  it("names the state: draft, open or merged", () => {
    expect(prState(pr())).toBe("open");
    expect(prState(pr({ isDraft: true }))).toBe("draft");
    expect(prState(pr({ isDraft: true, checksStatus: "failure" }))).toBe("draft");
    expect(prState(pr({ isMerged: true, state: "merged", isDraft: true }))).toBe("merged");
  });

  it("compares URLs without case or a trailing slash", () => {
    expect(sameUrl(" https://GitHub.com/a/b/pull/1/ ")).toBe("https://github.com/a/b/pull/1");
  });

  it("counts the checks that ran, leaving out skipped and cancelled ones", () => {
    expect(checkCounts(pr())).toBeUndefined();
    expect(checkCounts(pr({ checks: [{ status: "skipped" }] }))).toBeUndefined();
    expect(
      checkCounts(
        pr({
          checks: [
            { status: "success" },
            { status: "success" },
            { status: "failure" },
            { status: "cancelled" },
            { status: "pending" },
            { status: "skipped" },
          ],
        }),
      ),
    ).toEqual({ passed: 2, failed: 1, pending: 1 });
  });
});
