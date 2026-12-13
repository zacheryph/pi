import { describe, expect, it } from "vitest";

import type { JiraEntry } from "../shared/jira.ts";
import type { WorkRow } from "../shared/rows.ts";
import {
  agentStatusLabel,
  entryFor,
  decideSwitch,
  filterForTicket,
  prLabel,
  prPill,
  prStateLabel,
  requestedPress,
  requestedTicket,
  ticketParams,
} from "./links-model.ts";

const entry = (key: string, scopes: JiraEntry["scopes"]): JiraEntry => ({
  ticket: {
    key,
    summary: key,
    url: `https://j/${key}`,
    status: { name: "To Do", category: "new" },
  },
  scopes,
});

const prRow = (workspaceId: string, number?: number): WorkRow => ({
  key: `${workspaceId}/pr`,
  agentId: "",
  workspaceId,
  source: "pr",
  kind: "pr",
  title: "Change",
  since: 1,
  blocking: false,
  capabilities: [],
  pr: {
    group: "waiting",
    state: "open",
    workspaceIds: [workspaceId],
    ...(number === undefined ? {} : { number }),
    workspaceName: "w",
    draft: false,
    conflicting: false,
    agentIds: [],
    reviews: [],
  },
});

describe("opening Work at a ticket", () => {
  it("passes the key as the screen's ticket param", () => {
    expect(ticketParams("WRK-3", "p1")).toEqual({ ticket: "WRK-3", press: "p1" });
    expect(requestedTicket({ ticket: "WRK-3" })).toBe("WRK-3");
    expect(requestedTicket({ ticket: " wrk-3 " })).toBe("WRK-3");
    expect(requestedTicket({ ticket: "" })).toBeNull();
    expect(requestedTicket({})).toBeNull();
  });

  it("gives every press its own id, so the same ticket opened again is a new request", () => {
    const first = ticketParams("WRK-3");
    const second = ticketParams("WRK-3");
    expect(first.ticket).toBe(second.ticket);
    expect(first.press).not.toBe(second.press);
    expect(requestedPress(first)).toBe(first.press);
    expect(requestedPress({ ticket: "WRK-3" })).toBe("");
    const rows = [prRow("w1", 7)];
    expect(prPill(rows, "w1")?.params.press).not.toBe(prPill(rows, "w1")?.params.press);
  });

  it("switches to the narrowest filter that holds the ticket", () => {
    const entries = [
      entry("WRK-1", ["current", "any"]),
      entry("WRK-2", ["next", "any"]),
      entry("WRK-3", ["any"]),
    ];
    expect(filterForTicket(entries, "WRK-1", "current")).toBeNull();
    expect(filterForTicket(entries, "WRK-2", "current")).toBe("next");
    expect(filterForTicket(entries, "wrk-3", "current")).toBe("any");
    expect(filterForTicket(entries, "WRK-1", "next")).toBe("current");
    // Not one of my tickets: leave the filter alone.
    expect(filterForTicket(entries, "WRK-9", "current")).toBeNull();
    expect(entryFor(entries, "wrk-2")?.ticket.key).toBe("WRK-2");
  });
});

describe("agent and pull request wording", () => {
  it("names the daemon's statuses", () => {
    expect(agentStatusLabel("running")).toBe("Running");
    expect(agentStatusLabel("idle")).toBe("Idle");
    expect(agentStatusLabel("error")).toBe("Error");
    expect(agentStatusLabel("initializing")).toBe("Starting");
    expect(agentStatusLabel("closed")).toBe("Closed");
    expect(agentStatusLabel("odd")).toBe("odd");
  });

  it("labels a pull request with its number when it has one", () => {
    expect(prLabel(7)).toBe("PR #7");
    expect(prLabel(undefined)).toBe("PR");
  });
});

describe("an agent's pull request pill", () => {
  it("opens Work at the pull request row of the agent's workspace", () => {
    const rows = [prRow("w1", 7), prRow("w2", 8)];
    expect(prPill(rows, "w2", "p1")).toEqual({
      label: "PR #8",
      params: { item: "w2/pr", press: "p1" },
    });
  });

  it("finds the shared row from any workspace on the pull request, and a merged one too", () => {
    const shared = prRow("w1", 7);
    shared.pr!.workspaceIds = ["w1", "w2"];
    shared.pr!.state = "merged";
    shared.pr!.group = "merged";
    expect(prPill([shared], "w2", "p1")).toEqual({
      label: "PR #7",
      params: { item: "w1/pr", press: "p1" },
    });
    expect(prPill([shared], "w1")?.label).toBe("PR #7");
    expect(prPill([shared], "w3")).toBeNull();
  });

  it("shows nothing without one", () => {
    expect(prPill([prRow("w1", 7)], "w9")).toBeNull();
    expect(prPill([prRow("w1", 7)], undefined)).toBeNull();
    expect(prPill([], "w1")).toBeNull();
  });
});

describe("a linked pull request's state", () => {
  it("reads as Draft, Open or Merged", () => {
    expect(["draft", "open", "merged"].map((state) => prStateLabel(state as never))).toEqual([
      "Draft",
      "Open",
      "Merged",
    ]);
  });
});

describe("when to switch the filter for a ticket", () => {
  const entries = [entry("WRK-1", ["any"]), entry("WRK-2", ["current", "any"])];
  it("waits for the tickets and for the saved filter", () => {
    expect(decideSwitch(undefined, "WRK-1", "current", true)).toBe("wait");
    // Judged against the default, WRK-1 would switch; the saved filter may already hold it.
    expect(decideSwitch(entries, "WRK-1", "current", false)).toBe("wait");
  });

  it("does nothing for a ticket that is not mine, and switches only when the filter lacks it", () => {
    expect(decideSwitch(entries, "WRK-9", "current", true)).toBe("none");
    expect(decideSwitch(entries, "wrk-1", "current", true)).toEqual({ to: "any" });
    expect(decideSwitch(entries, "WRK-1", "any", true)).toEqual({ to: null });
    expect(decideSwitch(entries, "WRK-2", "current", true)).toEqual({ to: null });
  });
});
