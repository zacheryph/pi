// The Attention page's list: filter chips, then one row per item under the
// Blocking, Waiting on you and folded Stale headings. A row only selects; the
// reading pane (attention-pane.tsx) shows it in full and offers its actions.
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { ThreadAttentionRow } from "../contract.ts";
import { categoryLabel } from "./attention-rules.ts";
import { duration } from "./format.ts";
import { LineText } from "./surface.tsx";

/** Which rows a filter keeps: all, the blocking ones, or one owed category. */
export type Filter = "all" | "blocking" | `category:${string}`;

/** A row's identity across sessions: the key `AttentionPage` selects by. */
export const rowKey = (row: ThreadAttentionRow) => `${row.threadId}/${row.key}`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export interface InboxGroups {
  blocking: ThreadAttentionRow[];
  ready: ThreadAttentionRow[];
  stale: ThreadAttentionRow[];
}

/** The rows a filter keeps, split into the list's three groups. */
export function inboxGroups(rows: readonly ThreadAttentionRow[], filter: Filter): InboxGroups {
  const shown = rows.filter((row) =>
    filter === "all"
      ? true
      : filter === "blocking"
        ? row.kind === "blocking"
        : row.kind === "owed" && `category:${row.category}` === filter,
  );
  return {
    blocking: shown.filter((row) => row.kind === "blocking"),
    ready: shown.filter((row) => row.kind === "owed" && row.state === "ready"),
    stale: shown.filter((row) => row.kind === "owed" && row.state === "stale"),
  };
}

/**
 * The rows in the order the list shows them, which is the order selection moves
 * in. Folded stale rows count only when nothing else is left to select.
 */
export function inboxOrder(groups: InboxGroups, showStale: boolean): ThreadAttentionRow[] {
  const open = [...groups.blocking, ...groups.ready];
  return showStale || !open.length ? [...open, ...groups.stale] : open;
}

/** The chips: All, Blocking when anything blocks, then each owed category with its count. */
function chips(rows: readonly ThreadAttentionRow[]): Array<[Filter, string, number]> {
  const counts = new Map<string, number>();
  for (const row of rows)
    if (row.kind === "owed") counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  const blocking = rows.filter((row) => row.kind === "blocking").length;
  return [
    ["all", "All", rows.length],
    ...(blocking ? [["blocking", "Blocking", blocking] as [Filter, string, number]] : []),
    ...[...counts].map(([category, count]): [Filter, string, number] => [
      `category:${category}`,
      capital(categoryLabel(category, count)),
      count,
    ]),
  ];
}

const DOT: Record<string, string> = {
  blocking: "bg-destructive",
  ready: "bg-warning",
  stale: "bg-muted-foreground/50",
};

/** One row: a state dot, the title and age, two lines of the reason, the session. */
function InboxRow({
  row,
  now,
  selected,
  onSelect,
}: {
  row: ThreadAttentionRow;
  now: number;
  selected: boolean;
  onSelect(row: ThreadAttentionRow): void;
}) {
  const state = row.kind === "blocking" ? "blocking" : row.state;
  const stale = state === "stale";
  const source = [row.session, row.source === "saved" ? "last known" : undefined]
    .filter(Boolean)
    .join(" · ");
  return (
    <li>
      <button
        type="button"
        className={`flex w-full min-w-0 items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring ${selected ? "bg-state-active" : ""}`}
        aria-current={selected ? "true" : undefined}
        data-pi-surface="attention-row"
        data-kind={row.kind}
        data-state={row.state}
        onClick={() => onSelect(row)}
      >
        <span
          className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[state] ?? DOT.ready}`}
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              className={`min-w-0 flex-1 truncate text-sm font-medium ${stale ? "text-muted-foreground" : "text-foreground"}`}
            >
              <LineText line={row.title} />
            </span>
            {row.since !== undefined ? (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {duration(now - row.since)}
              </span>
            ) : null}
          </span>
          {row.reason ? (
            <span
              className="line-clamp-2 break-words text-xs text-muted-foreground"
              data-pi-surface="attention-preview"
            >
              {row.reason}
            </span>
          ) : null}
          {source ? <span className="truncate text-xs text-muted-foreground">{source}</span> : null}
        </span>
      </button>
    </li>
  );
}

function Rows({
  rows,
  now,
  selected,
  onSelect,
}: {
  rows: readonly ThreadAttentionRow[];
  now: number;
  selected: string | undefined;
  onSelect(row: ThreadAttentionRow): void;
}) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {rows.map((row) => (
        <InboxRow
          key={rowKey(row)}
          row={row}
          now={now}
          selected={rowKey(row) === selected}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}

function Group({
  title,
  note,
  tone,
  children,
}: {
  title: string;
  note: string;
  tone: "critical" | "warning";
  children: ReactNode;
}) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h2 className="flex min-w-0 items-baseline gap-2 text-sm">
        <span
          className={`inline-block size-2 shrink-0 rounded-full ${tone === "critical" ? "bg-destructive" : "bg-warning"}`}
          aria-hidden
        />
        <span className="shrink-0 font-semibold text-foreground">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{note}</span>
      </h2>
      {children}
    </section>
  );
}

/** The list beside (or, at narrow widths, before) the reading pane. */
export function AttentionInbox({
  rows,
  groups,
  more,
  filter,
  onFilter,
  showStale,
  onShowStale,
  selected,
  onSelect,
  now,
}: {
  rows: readonly ThreadAttentionRow[];
  groups: InboxGroups;
  more: number;
  filter: Filter;
  onFilter(filter: Filter): void;
  showStale: boolean;
  onShowStale(show: boolean): void;
  /** The selected row's `rowKey`, highlighted; none at narrow widths. */
  selected: string | undefined;
  onSelect(row: ThreadAttentionRow): void;
  now: number;
}) {
  const { blocking, ready, stale } = groups;
  const rowProps = { now, selected, onSelect };
  return (
    <div className="space-y-4" data-pi-surface="attention">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter">
        {chips(rows).map(([value, label, count]) => (
          <Button
            key={value}
            size="sm"
            variant="outline"
            aria-pressed={filter === value}
            className="rounded-full"
            onClick={() => onFilter(value)}
          >
            {label} <span className="tabular-nums">{count}</span>
          </Button>
        ))}
      </div>
      {blocking.length ? (
        <Group title="Blocking" note="The agent stopped until you answer" tone="critical">
          <Rows rows={blocking} {...rowProps} />
        </Group>
      ) : null}
      {ready.length ? (
        <Group title="Waiting on you" note="The agent moved on; this is yours" tone="warning">
          <Rows rows={ready} {...rowProps} />
        </Group>
      ) : null}
      {stale.length ? (
        <section className="space-y-2" aria-label="Stale">
          <button
            type="button"
            className="flex min-w-0 items-baseline gap-2 text-sm"
            aria-expanded={showStale}
            onClick={() => onShowStale(!showStale)}
          >
            <Icon
              name={showStale ? "ChevronDown" : "ChevronRight"}
              className="size-3.5 shrink-0 self-center text-muted-foreground"
              aria-hidden
            />
            <span className="shrink-0 font-semibold text-foreground">Stale · {stale.length}</span>
            <span className="truncate text-xs text-muted-foreground">
              Changed since it was handed to you
            </span>
          </button>
          {showStale ? <Rows rows={stale} {...rowProps} /> : null}
        </section>
      ) : null}
      {more ? <p className="text-xs text-muted-foreground">{more} more not listed here.</p> : null}
    </div>
  );
}
