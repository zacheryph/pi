/**
 * What the Tickets section shows, as plain functions with no React: `work.tickets` sends every
 * ticket of mine with the lists it belongs to (`scopes`), so the three filters are one pass over
 * what the client already has. Switching a filter never asks the server for anything.
 */
import {
  SPRINT_SCOPES,
  type JiraEntry,
  type JiraSignIn,
  type JiraState,
  type JiraTicket,
  type SprintScope,
} from "../shared/jira.ts";
import { DEFAULT_FILTER } from "../shared/ticket-view.ts";
import type { LiveStatus } from "./live.ts";
import { ago } from "./model.ts";

export interface TicketFilter {
  id: SprintScope;
  label: string;
}

/** The filters, in the order they are shown. */
export const TICKET_FILTERS: readonly TicketFilter[] = [
  { id: "current", label: "Current sprint" },
  { id: "next", label: "Next sprint" },
  { id: "any", label: "All mine" },
];

/** A value read from storage, or the default for anything that is not one of the filters. */
export const asFilter = (value: unknown): SprintScope =>
  (SPRINT_SCOPES as readonly unknown[]).includes(value) ? (value as SprintScope) : DEFAULT_FILTER;

/** The tickets of one filter, in the order the server sent them. */
export function filterTickets(entries: readonly JiraEntry[], filter: SprintScope): JiraTicket[] {
  return entries.filter((entry) => entry.scopes.includes(filter)).map((entry) => entry.ticket);
}

/** How many tickets each filter would show. */
export function filterCounts(entries: readonly JiraEntry[]): Record<SprintScope, number> {
  const counts: Record<SprintScope, number> = { current: 0, next: 0, any: 0 };
  for (const entry of entries) for (const scope of entry.scopes) counts[scope] += 1;
  return counts;
}

const EMPTY_TEXT: Record<SprintScope, string> = {
  current: "Nothing of yours is in the current sprint.",
  next: "Nothing of yours is in the next sprint.",
  any: "No open tickets are assigned to you.",
};

/** Why the section cannot show the tickets, and what can be done about it. */
export type TicketsProblem =
  | { kind: "missing"; text: string }
  | { kind: "signed-out"; text: string; signIn: JiraSignIn | undefined }
  | { kind: "error"; text: string }
  | { kind: "offline"; text: string };

export interface TicketsView {
  /** False when Jira is switched off in the settings: the section is not drawn at all. */
  visible: boolean;
  /** Nothing has been read yet. */
  loading: boolean;
  problem: TicketsProblem | null;
  /** The tickets of the chosen filter: the last read ones while there is a problem. */
  tickets: readonly JiraTicket[];
  counts: Record<SprintScope, number>;
  /** Whether the counts mean something: tickets were read, so a filter with none is really empty. */
  counted: boolean;
  /** Shown instead of the list when the filter has no tickets and there is no problem. */
  empty: string | null;
  /** `Updated 3m ago`, or a warning that a list was cut short. */
  note: string | null;
}

export const NO_COUNTS: Record<SprintScope, number> = { current: 0, next: 0, any: 0 };

/** The suggestion under **Sign in to Jira**: keeps the login fresh so this rarely comes back. */
export const UPKEEP_HINT =
  "Afterwards, run `twg upkeep enable` so twg renews the login in the background.";

export function ticketsView(
  jira: JiraState | undefined,
  connection: LiveStatus,
  filter: SprintScope,
  now: number,
): TicketsView {
  const base: TicketsView = {
    visible: true,
    loading: false,
    problem: null,
    tickets: [],
    counts: NO_COUNTS,
    counted: false,
    empty: null,
    note: null,
  };
  if (!jira) {
    if (connection === "stale")
      return {
        ...base,
        problem: { kind: "offline", text: "Can't reach Work's server right now." },
      };
    return { ...base, loading: true };
  }
  const { status } = jira;
  if (status.state === "disabled") return { ...base, visible: false };
  const tickets = filterTickets(jira.tickets, filter);
  const counts = filterCounts(jira.tickets);
  let problem: TicketsProblem | null = null;
  if (status.state === "missing") problem = { kind: "missing", text: status.message };
  else if (status.state === "signed-out")
    problem = { kind: "signed-out", text: status.message, signIn: status.signIn };
  else if (status.state === "error") problem = { kind: "error", text: status.message };
  else if (connection === "stale")
    problem = { kind: "offline", text: "Lost the connection to Work's server; reconnecting…" };
  const loading = status.state === "loading" && !jira.tickets.length;
  const notes: string[] = [];
  if (jira.refreshedAt !== undefined && status.state === "ok")
    notes.push(`Updated ${ago(jira.refreshedAt, now)}`);
  if (jira.truncated) notes.push("A list was cut short: some of your tickets may be missing");
  return {
    visible: true,
    loading,
    problem,
    tickets,
    counts,
    counted: status.state === "ok" || jira.tickets.length > 0,
    empty: !loading && !problem && !tickets.length ? EMPTY_TEXT[filter] : null,
    note: notes.length ? notes.join(" · ") : null,
  };
}

/**
 * The line under a ticket's summary: its priority and, under All mine, its sprint, marked
 * "(closed)" when that sprint is over (a ticket in no open sprint takes the last closed one).
 * Empty when Jira sent neither.
 */
export function ticketDetail(ticket: JiraTicket, filter: SprintScope): string {
  const parts: string[] = [];
  if (ticket.priority) parts.push(`${ticket.priority} priority`);
  if (filter === "any" && ticket.sprint)
    parts.push(
      ticket.sprint.state === "closed" ? `${ticket.sprint.name} (closed)` : ticket.sprint.name,
    );
  return parts.join(" · ");
}
