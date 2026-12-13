import { describe, expect, it } from "vitest";

import { DEFAULT_PR_STATES } from "../shared/pr-view.ts";
import { sortRows, type PrState, type WorkRow } from "../shared/rows.ts";
import { foldedKeys, prSections, workList } from "./model.ts";
import {
  asPrStates,
  createSaveQueue,
  filterPrRows,
  hiddenByFilter,
  keptByReview,
  prFilterEmpty,
  prStateCounts,
  statesForRow,
  togglePrState,
  withPrState,
} from "./prs-model.ts";

const pr = (
  key: string,
  state: PrState,
  group: NonNullable<WorkRow["pr"]>["group"] = state === "merged" ? "merged" : "waiting",
): WorkRow => ({
  key,
  agentId: "",
  workspaceId: key,
  source: "pr",
  kind: "pr",
  title: key,
  since: 1,
  blocking: false,
  capabilities: [],
  pr: {
    group,
    state,
    workspaceName: key,
    workspaceIds: [key],
    draft: state === "draft",
    conflicting: false,
    agentIds: [],
    reviews: [],
  },
});

const owed = (key: string): WorkRow => ({
  key,
  agentId: "a",
  workspaceId: "w",
  source: "pi",
  kind: "owed",
  title: key,
  since: 1,
  blocking: false,
  capabilities: [],
});

describe("the pull request state filter", () => {
  const rows = [
    pr("open1", "open"),
    pr("draft1", "draft", "failing"),
    pr("merged1", "merged"),
    owed("owed1"),
  ];

  it("lists draft and open by default, so merged ones do not push open work down", () => {
    expect(DEFAULT_PR_STATES).toEqual(["draft", "open"]);
    expect(filterPrRows(rows, DEFAULT_PR_STATES).map((row) => row.key)).toEqual([
      "open1",
      "draft1",
      "owed1",
    ]);
  });

  it("keeps a draft that is failing as a draft, and never filters what is not a pull request", () => {
    expect(filterPrRows(rows, ["draft"]).map((row) => row.key)).toEqual(["draft1", "owed1"]);
    expect(filterPrRows(rows, []).map((row) => row.key)).toEqual(["owed1"]);
    expect(filterPrRows(rows, ["merged"]).map((row) => row.key)).toEqual(["merged1", "owed1"]);
  });

  it("counts every state, whatever is switched on", () => {
    expect(prStateCounts(rows)).toEqual({ draft: 1, open: 1, merged: 1 });
    expect(prStateCounts([])).toEqual({ draft: 0, open: 0, merged: 0 });
  });

  it("toggles one state at a time, in chip order", () => {
    expect(togglePrState(["draft", "open"], "merged")).toEqual(["draft", "open", "merged"]);
    expect(togglePrState(["draft", "open", "merged"], "draft")).toEqual(["open", "merged"]);
    expect(togglePrState(["open"], "open")).toEqual([]);
    expect(withPrState(["draft", "open"], "merged")).toEqual(["draft", "open", "merged"]);
    expect(withPrState(["draft", "open"], "open")).toEqual(["draft", "open"]);
  });

  it("reads a saved value, and falls back to the default for anything else", () => {
    expect(asPrStates(["merged", "open", "bogus"])).toEqual(["open", "merged"]);
    expect(asPrStates([])).toEqual([]);
    expect(asPrStates(undefined)).toBe(DEFAULT_PR_STATES);
    expect(asPrStates("open")).toBe(DEFAULT_PR_STATES);
  });

  it("says why the list is empty", () => {
    expect(prFilterEmpty(["merged"])).toBe("No pull requests in the chosen states.");
    expect(prFilterEmpty([])).toBe("Choose a state to list pull requests.");
  });

  it("keeps a pull request that carries a review request, so the count has something to open", () => {
    const review = { key: "pi/a/review/1", agentId: "a", workspaceId: "w", title: "Review" };
    const merged = pr("merged2", "merged");
    merged.pr!.reviews = [review];
    const request = { ...owed(review.key), category: "review" };
    const map = new Map([merged, request, pr("open2", "open")].map((row) => [row.key, row]));
    const list = workList(map);
    // Merged is off, yet the merged row stays: the folded request still counts in the sidebar.
    const shown = filterPrRows(list.prs, ["open"]);
    expect(shown.map((row) => row.key).sort()).toEqual(["merged2", "open2"]);
    expect(list.other).toBe(1);
    expect(list.needs).toEqual([]);
    const folded = foldedKeys(map.values());
    expect(shown.some((row) => row.key === folded.get(review.key))).toBe(true);
    expect(hiddenByFilter(merged, [])).toBe(false);
    expect(hiddenByFilter(pr("plain", "merged"), [])).toBe(true);
  });

  it("widens the states for a hidden pull request asked for, and for nothing else", () => {
    const map = new Map([pr("m", "merged"), pr("o", "open"), owed("x")].map((r) => [r.key, r]));
    expect(statesForRow(map, "m", DEFAULT_PR_STATES)).toEqual(["draft", "open", "merged"]);
    expect(statesForRow(map, "o", DEFAULT_PR_STATES)).toBeNull();
    expect(statesForRow(map, "x", DEFAULT_PR_STATES)).toBeNull();
    expect(statesForRow(map, "missing", DEFAULT_PR_STATES)).toBeNull();
    expect(statesForRow(map, null, DEFAULT_PR_STATES)).toBeNull();
  });

  it("keeps the status groups inside the states, with Merged last", () => {
    const all = sortRows([
      pr("m", "merged"),
      pr("d", "draft", "draft"),
      pr("f", "draft", "failing"),
      pr("o", "open", "ready"),
    ]);
    expect(
      prSections(filterPrRows(all, ["draft", "open", "merged"])).map((s) => s.heading),
    ).toEqual(["Failing checks", "Ready to merge", "Draft", "Merged"]);
    expect(prSections(filterPrRows(all, DEFAULT_PR_STATES)).map((s) => s.heading)).toEqual([
      "Failing checks",
      "Ready to merge",
      "Draft",
    ]);
    expect(prSections(filterPrRows(all, ["open"])).map((s) => s.group)).toEqual(["ready"]);
  });
});

describe("a row kept by a review request", () => {
  it("is marked only when its own chip is off", () => {
    const review = {
      key: "pi/pi/git.attention/1",
      agentId: "pi",
      workspaceId: "pi-ws",
      title: "Review",
    };
    const kept = pr("m", "merged");
    kept.pr!.reviews = [review];
    expect(keptByReview(kept, ["draft", "open"])).toBe(true);
    expect(keptByReview(kept, ["merged"])).toBe(false);
    expect(keptByReview(pr("plain", "merged"), ["open"])).toBe(false);
    expect(keptByReview(owed("o"), ["open"])).toBe(false);
  });
});

describe("saving the chosen states", () => {
  /** A settings store that refuses a save made against any revision but the newest. */
  function store() {
    let revision = 1;
    let shown = 1;
    const saved: string[] = [];
    return {
      saved,
      queue: createSaveQueue<string>({
        // The revision the screen shows moves on only once a turn has passed.
        save: async (value) => {
          const accepted = shown === revision;
          if (accepted) {
            revision += 1;
            saved.push(value);
          }
          return accepted;
        },
        turn: async () => {
          shown = revision;
        },
      }),
    };
  }

  it("saves two quick choices one after the other, so the second is not lost", async () => {
    const { queue, saved } = store();
    await Promise.all([queue.request("open"), queue.request("open+merged")]);
    expect(saved).toEqual(["open", "open+merged"]);
    const again = store();
    const first = again.queue.request("a");
    await Promise.resolve();
    const second = again.queue.request("b");
    await Promise.all([first, second]);
    expect(again.saved.at(-1)).toBe("b");
  });

  it("tries a refused save once more against the newest revision", async () => {
    let calls = 0;
    const saved: string[] = [];
    const queue = createSaveQueue<string>({
      save: async (value) => {
        calls += 1;
        if (calls === 1) return false;
        saved.push(value);
        return true;
      },
      turn: async () => undefined,
    });
    await queue.request("x");
    expect(saved).toEqual(["x"]);
    expect(calls).toBe(2);
  });
});
