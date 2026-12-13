/**
 * What the link surfaces say and where a tap on them goes, as plain functions with no React:
 * the composer pills (ticket key, pull request), how Work opens at a ticket or a pull request,
 * and which Tickets filter shows a ticket that was asked for.
 */
import type { JiraEntry, SprintScope } from "../shared/jira.ts";
import { SPRINT_SCOPES } from "../shared/jira.ts";
import type { PrState, WorkRow } from "../shared/rows.ts";

/** The Work screen's param that selects a ticket: `openScreen({ screenId, params: { ticket } })`. */
export const TICKET_PARAM = "ticket";

/** A param that differs with every press, so opening the same thing again is a new request. */
export const PRESS_PARAM = "press";

let presses = 0;
/** A fresh press id: unique across reloads of the plugin as well as within one. */
export const newPress = (): string => `${Date.now().toString(36)}-${(presses += 1)}`;

/** The params that open Work at a ticket; each press carries its own `press`. */
export const ticketParams = (
  key: string,
  press: string = newPress(),
): { ticket: string; press: string } => ({ ticket: key, press });

/** The press a screen was opened with; the empty string for params that carry none. */
export const requestedPress = (params: Record<string, string>): string =>
  params[PRESS_PARAM]?.trim() ?? "";

/** The ticket a screen was opened at, or null; a blank or missing param is none. */
export function requestedTicket(params: Record<string, string>): string | null {
  const value = params[TICKET_PARAM]?.trim().toUpperCase();
  return value ? value : null;
}

/** An agent's status in words, as the ticket row shows it. */
export function agentStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "Running";
    case "idle":
      return "Idle";
    case "error":
      return "Error";
    case "initializing":
      return "Starting";
    case "closed":
      return "Closed";
    default:
      return status || "Unknown";
  }
}

/** A pull request as a link reads: `PR #7`, or `PR` when its number is unknown. */
export const prLabel = (number: number | undefined): string =>
  number === undefined ? "PR" : `PR #${number}`;

/**
 * The pull request row of a workspace (any state), if there is one. Two workspaces on the same
 * pull request share one row, so either finds it.
 */
export function prRowIn(rows: Iterable<WorkRow>, workspaceId: string): WorkRow | undefined {
  for (const row of rows)
    if (row.pr && (row.workspaceId === workspaceId || row.pr.workspaceIds.includes(workspaceId)))
      return row;
  return undefined;
}

/** A linked pull request's state as the ticket row marks it: `Draft`, `Open` or `Merged`. */
export const prStateLabel = (state: PrState): string =>
  state === "merged" ? "Merged" : state === "draft" ? "Draft" : "Open";

/** The composer pill for an agent's pull request: its label and the params that open its row. */
export function prPill(
  rows: Iterable<WorkRow>,
  workspaceId: string | undefined,
  press: string = newPress(),
): { label: string; params: { item: string; press: string } } | null {
  if (!workspaceId) return null;
  const row = prRowIn(rows, workspaceId);
  return row?.pr ? { label: prLabel(row.pr.number), params: { item: row.key, press } } : null;
}

/** The ticket entry with this key (any case), or undefined. */
export const entryFor = (entries: readonly JiraEntry[], key: string): JiraEntry | undefined =>
  entries.find((entry) => entry.ticket.key.toUpperCase() === key.toUpperCase());

/**
 * The filter to switch to so the ticket asked for is on the list: null when it is already in
 * the current filter or in none (not one of my tickets). Prefers the narrowest list it is in.
 */
export function filterForTicket(
  entries: readonly JiraEntry[],
  key: string,
  current: SprintScope,
): SprintScope | null {
  const entry = entryFor(entries, key);
  if (!entry || entry.scopes.includes(current)) return null;
  return SPRINT_SCOPES.find((scope) => entry.scopes.includes(scope)) ?? null;
}

/**
 * What to do about the filter when Work is opened at a ticket: `wait` until the tickets are in
 * and the saved filter is known (the default would be judged in its place), `none` when it is not
 * one of my tickets, else the filter to switch to (null when the current one holds it).
 */
export function decideSwitch(
  entries: readonly JiraEntry[] | undefined,
  key: string,
  current: SprintScope,
  filterKnown: boolean,
): "wait" | "none" | { to: SprintScope | null } {
  if (!entries || !filterKnown) return "wait";
  if (!entryFor(entries, key)) return "none";
  return { to: filterForTicket(entries, key, current) };
}
