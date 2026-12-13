import { describe, expect, it } from "vitest";

import { DEFAULT_PR_STATES } from "../shared/pr-view.ts";
import { sortRows, type PrState, type WorkRow } from "../shared/rows.ts";
import { prSections } from "./model.ts";
import {
  asPrStates,
  filterPrRows,
  prFilterEmpty,
  prStateCounts,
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
