import { describe, expect, it } from "vitest";

import type { JiraEntry, JiraState, JiraStatus, SprintScope } from "../shared/jira.ts";
import {
  asFilter,
  filterCounts,
  filterTickets,
  ticketDetail,
  ticketsView,
  TICKET_FILTERS,
} from "./tickets-model.ts";

const entry = (key: string, scopes: SprintScope[], extra: Partial<JiraEntry["ticket"]> = {}) =>
  ({
    ticket: {
      key,
      summary: `Summary of ${key}`,
      url: `https://example.atlassian.net/browse/${key}`,
      status: { name: "In Progress", category: "indeterminate" },
      priority: "High",
      ...extra,
    },
    scopes,
  }) satisfies JiraEntry;

const ENTRIES: JiraEntry[] = [
  entry("WRK-2", ["current", "any"]),
  entry("WRK-3", ["current", "any"]),
  entry("WRK-5", ["next", "any"]),
  entry("WRK-8", ["any"]),
];

const status = (state: JiraStatus["state"], extra: Partial<JiraStatus> = {}): JiraStatus => ({
  state,
  message: `message for ${state}`,
  checkedAt: 1,
  ...extra,
});
const stateOf = (jiraStatus: JiraStatus, tickets: JiraEntry[] = ENTRIES): JiraState => ({
  status: jiraStatus,
  tickets,
  refreshedAt: 1_000,
});

describe("the filters", () => {
  it("are Current sprint, Next sprint and All mine, in that order", () => {
    expect(TICKET_FILTERS.map((filter) => filter.label)).toEqual([
      "Current sprint",
      "Next sprint",
      "All mine",
    ]);
  });

  it("pick tickets by the lists the server named, in the order it sent them", () => {
    expect(filterTickets(ENTRIES, "current").map((ticket) => ticket.key)).toEqual([
      "WRK-2",
      "WRK-3",
    ]);
    expect(filterTickets(ENTRIES, "next").map((ticket) => ticket.key)).toEqual(["WRK-5"]);
    expect(filterTickets(ENTRIES, "any").map((ticket) => ticket.key)).toEqual([
      "WRK-2",
      "WRK-3",
      "WRK-5",
      "WRK-8",
    ]);
  });

  it("count what each would show", () => {
    expect(filterCounts(ENTRIES)).toEqual({ current: 2, next: 1, any: 4 });
    expect(filterCounts([])).toEqual({ current: 0, next: 0, any: 0 });
  });

  it("switch over one state: the same tickets, a different list, no new data", () => {
    const jira = stateOf(status("ok"));
    const keys = (filter: SprintScope) =>
      ticketsView(jira, "live", filter, 2_000).tickets.map((ticket) => ticket.key);
    expect(keys("current")).toEqual(["WRK-2", "WRK-3"]);
    expect(keys("next")).toEqual(["WRK-5"]);
    expect(keys("any")).toHaveLength(4);
  });

  it("read back from storage as a filter, or the default", () => {
    expect(asFilter("next")).toBe("next");
    expect(asFilter("nonsense")).toBe("current");
    expect(asFilter(undefined)).toBe("current");
  });
});

describe("what the section shows", () => {
  it("waits for the first state", () => {
    expect(ticketsView(undefined, "connecting", "current", 0)).toMatchObject({
      visible: true,
      loading: true,
      problem: null,
    });
    expect(ticketsView(stateOf(status("loading"), []), "live", "current", 0).loading).toBe(true);
  });

  it("says when Work's server cannot be reached before anything arrived", () => {
    const view = ticketsView(undefined, "stale", "current", 0);
    expect(view.loading).toBe(false);
    expect(view.problem?.kind).toBe("offline");
  });

  it("is hidden when Jira is switched off", () => {
    expect(ticketsView(stateOf(status("disabled"), []), "live", "current", 0).visible).toBe(false);
  });

  it("lists the tickets with a note on how fresh they are", () => {
    const view = ticketsView(stateOf(status("ok")), "live", "next", 1_000 + 5 * 60_000);
    expect(view.problem).toBeNull();
    expect(view.empty).toBeNull();
    expect(view.counts).toEqual({ current: 2, next: 1, any: 4 });
    expect(view.counted).toBe(true);
    expect(view.note).toBe("Updated 5m ago");
  });

  it("warns that a cut-short list may be missing tickets", () => {
    const jira = { ...stateOf(status("ok")), truncated: true };
    expect(ticketsView(jira, "live", "any", 1_000).note).toContain("cut short");
  });

  it("gives each empty filter its own words", () => {
    const jira = stateOf(status("ok"), [entry("WRK-8", ["any"])]);
    expect(ticketsView(jira, "live", "current", 0).empty).toMatch(/current sprint/);
    expect(ticketsView(jira, "live", "next", 0).empty).toMatch(/next sprint/);
    expect(ticketsView(jira, "live", "any", 0).empty).toBeNull();
    expect(ticketsView(stateOf(status("ok"), []), "live", "any", 0).empty).toMatch(/assigned/);
  });

  it("explains a missing twg", () => {
    const view = ticketsView(stateOf(status("missing"), []), "live", "current", 0);
    expect(view.problem).toEqual({ kind: "missing", text: "message for missing" });
    expect(view.empty).toBeNull();
  });

  it("offers to sign in with the command the server named", () => {
    const signIn = { command: ["twg", "login"], label: "Sign in to Jira" };
    const view = ticketsView(stateOf(status("signed-out", { signIn }), []), "live", "any", 0);
    expect(view.problem).toMatchObject({ kind: "signed-out", signIn });
    expect(view.counted).toBe(false);
    expect(view.empty).toBeNull();
  });

  it("shows an error with its message, keeping the tickets it last read", () => {
    const view = ticketsView(stateOf(status("error")), "live", "current", 0);
    expect(view.problem).toEqual({ kind: "error", text: "message for error" });
    expect(view.tickets).toHaveLength(2);
    expect(view.note).toBeNull();
  });

  it("keeps the tickets while the connection is down", () => {
    const view = ticketsView(stateOf(status("ok")), "stale", "current", 1_000);
    expect(view.problem?.kind).toBe("offline");
    expect(view.tickets).toHaveLength(2);
  });

  it("goes from signed out to the tickets when the server's state changes", () => {
    const signIn = { command: ["twg", "login"], label: "Sign in to Jira" };
    const before = ticketsView(stateOf(status("signed-out", { signIn }), []), "live", "current", 0);
    const after = ticketsView(stateOf(status("ok")), "live", "current", 0);
    expect(before.problem?.kind).toBe("signed-out");
    expect(after.problem).toBeNull();
    expect(after.tickets.map((ticket) => ticket.key)).toEqual(["WRK-2", "WRK-3"]);
  });
});

describe("a ticket's detail line", () => {
  it("names the priority, and the sprint only under All mine", () => {
    const sprint = {
      id: 1,
      name: "Sprint 2",
      state: "future" as const,
      boardId: 1,
    };
    const { ticket } = entry("WRK-5", ["next", "any"], { sprint });
    expect(ticketDetail(ticket, "next")).toBe("High priority");
    expect(ticketDetail(ticket, "any")).toBe("High priority · Sprint 2");
  });

  it("marks a closed sprint under All mine, and only there", () => {
    const sprint = { id: 4, name: "Sprint 4", state: "closed" as const, boardId: 1 };
    const { ticket } = entry("WRK-6", ["any"], { sprint });
    expect(ticketDetail(ticket, "any")).toBe("High priority · Sprint 4 (closed)");
    expect(ticketDetail(ticket, "current")).toBe("High priority");
  });

  it("is empty when Jira sent neither", () => {
    const { ticket } = entry("WRK-8", ["any"], { priority: undefined });
    expect(ticketDetail(ticket, "any")).toBe("");
  });
});
