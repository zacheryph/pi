// Step 4 of docs/roadmaps/2026-11-26-attention.md: what needs the user, from the `attention`
// RPC. The Attention page lists every session's rows; the thread context card
// lists the thread's owed rows; the navigation badge counts them all. The page is
// a list (attention-inbox.tsx) beside a reading pane (attention-pane.tsx); the
// rules every row follows are in attention-rules.ts.
import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useRpcQuery,
  useBbNavigate,
  useRpc,
  type ExperimentalBadge,
  type ExperimentalThreadContextCardProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { rpcContract, type AttentionResult, type ThreadAttentionRow } from "../contract.ts";
import {
  AttentionInbox,
  inboxGroups,
  inboxOrder,
  rowKey,
  type Filter,
  type InboxGroups,
} from "./attention-inbox.tsx";
import { useDetailLoads } from "./attention-detail.tsx";
import { AttentionPane } from "./attention-pane.tsx";
import { categoryIcon, type AttentionActions } from "./attention-rules.ts";
import { LineText, plainText } from "./surface.tsx";
import { usePanelWidth } from "./use-panel-width.ts";

export { owedText } from "./attention-rules.ts";

/** The Attention page's path under the plugin's navigation. */
export const ATTENTION_PATH = "attention";

const EMPTY: AttentionResult = { rows: [], blocking: 0, owed: 0, more: 0 };

/** Every session's rows: one live query shared by every slot. */
export function useAttention(): AttentionResult {
  const query = experimental_useRpcQuery({
    contract: rpcContract,
    method: "attention",
    input: null,
  });
  return query.data ?? EMPTY;
}

/** Navigation badge: everything that needs the user; critical while anything blocks. */
export function useAttentionBadge(): ExperimentalBadge | null {
  const { blocking, owed } = useAttention();
  const total = blocking + owed;
  if (!total) return null;
  const parts = [
    ...(blocking ? [`${blocking} blocking`] : []),
    ...(owed ? [`${owed} waiting on you`] : []),
  ];
  return {
    count: total,
    tone: blocking ? "critical" : "warning",
    label: `Pi: ${parts.join(", ")}`,
  };
}

/** The thread's rows, as the card and the segment read them. */
export function useThreadAttention(threadId: string): ThreadAttentionRow[] {
  const { rows } = useAttention();
  return useMemo(() => rows.filter((row) => row.threadId === threadId), [rows, threadId]);
}

/** Thread context card section: the thread's owed rows, each opening its link. */
export function AttentionCardSection({ threadId }: ExperimentalThreadContextCardProps) {
  const rows = useThreadAttention(threadId).filter((row) => row.kind === "owed");
  const navigate = useBbNavigate();
  if (!rows.length) return null;
  return (
    <>
      {rows.map((row) => {
        const stale = row.state === "stale";
        const tooltip = [plainText(row.title), row.reason].filter(Boolean).join(" · ");
        const link = row.link;
        return (
          <ThreadContextCardRow
            key={row.key}
            icon={categoryIcon(row.category)}
            label={
              <span className={stale ? "text-muted-foreground" : undefined}>
                <LineText line={row.title} />
              </span>
            }
            title={tooltip}
            trailing={
              <span
                className={stale ? "text-muted-foreground" : "text-warning"}
                data-pi-surface="attention-state"
              >
                {stale ? "stale" : "ready"}
              </span>
            }
            onClick={() =>
              link ? void navigate.openUrl(link.url) : navigate.toPluginPanel(ATTENTION_PATH)
            }
          />
        );
      })}
    </>
  );
}

/** From this page width on, the list and the reading pane sit side by side. */
export const SIDE_BY_SIDE = 720;

/**
 * The row to select: the current one while it is listed; once it goes (a reply
 * sent, a dismissal, a filter), the next row after it in the order shown before,
 * else the one before it, else the first.
 */
export function nextSelection(
  selected: string | undefined,
  before: readonly string[],
  keys: readonly string[],
): string | undefined {
  if (selected !== undefined && keys.includes(selected)) return selected;
  const at = selected === undefined ? -1 : before.indexOf(selected);
  if (at >= 0) {
    const after = before.slice(at + 1).find((key) => keys.includes(key));
    if (after !== undefined) return after;
    const earlier = before
      .slice(0, at)
      .reverse()
      .find((key) => keys.includes(key));
    if (earlier !== undefined) return earlier;
  }
  return keys[0];
}

const INTRO =
  "What your Pi sessions are waiting on you for: questions that stop the agent, and work it handed you.";

export function AttentionPage(_props: PluginNavPanelProps) {
  const result = useAttention();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const actions = useMemo<AttentionActions>(
    () => ({
      onThread: (row) => navigate.toThread(row.threadId),
      onOpenUrl: (url) => void navigate.openUrl(url),
      onDismiss: async (row) => {
        const { queued } = await rpc.call("dismiss", {
          threadId: row.threadId,
          viewId: row.viewId,
          itemId: row.itemId,
          ...(row.rev ? { rev: row.rev } : {}),
        });
        return queued;
      },
      onReply: async (row, text) => {
        await rpc.call("reply", {
          threadId: row.threadId,
          viewId: row.viewId,
          itemId: row.itemId,
          ...(row.rev ? { rev: row.rev } : {}),
          text,
        });
      },
      onRequest: async (row, request) =>
        (await rpc.call("request", { threadId: row.threadId, request })).value,
    }),
    [navigate, rpc],
  );
  const details = useDetailLoads(actions);
  const [pageRef, width] = usePanelWidth<HTMLDivElement>();
  // Unmeasured (no ResizeObserver) counts as wide.
  const wide = width === undefined || width >= SIDE_BY_SIDE;
  const [chosen, setFilter] = useState<Filter>("all");
  const [showStale, setShowStale] = useState(false);
  const [selected, setSelected] = useState<string | undefined>();
  // Narrow only: whether the pane stands in for the list.
  const [open, setOpen] = useState(false);
  const { rows, more } = result;
  // A chip whose last row went (a reply, a dismissal) is gone too: back to All.
  const [filter, groups] = useMemo((): [Filter, InboxGroups] => {
    const kept = inboxGroups(rows, chosen);
    const empty = !kept.blocking.length && !kept.ready.length && !kept.stale.length;
    return empty && chosen !== "all" ? ["all", inboxGroups(rows, "all")] : [chosen, kept];
  }, [rows, chosen]);
  const order = useMemo(() => inboxOrder(groups, showStale), [groups, showStale]);
  const keys = order.map(rowKey);
  // The order as last drawn, to find the row after one that went.
  const shown = useRef<string[]>([]);
  const current = nextSelection(selected, shown.current, keys);
  useLayoutEffect(() => {
    shown.current = keys;
    if (filter !== chosen) setFilter(filter);
    if (current !== selected) setSelected(current);
    if (current === undefined && open) setOpen(false);
  });
  const row = order.find((candidate) => rowKey(candidate) === current);
  const now = Date.now();
  const select = (next: ThreadAttentionRow) => {
    setSelected(rowKey(next));
    setOpen(true);
  };
  const intro = <p className="text-sm text-muted-foreground">{INTRO}</p>;
  const inbox = (
    <AttentionInbox
      rows={rows}
      groups={groups}
      more={more}
      filter={filter}
      onFilter={setFilter}
      showStale={showStale}
      onShowStale={setShowStale}
      selected={wide ? current : undefined}
      onSelect={select}
      now={now}
    />
  );
  const pane = (onBack?: () => void) =>
    row ? (
      <AttentionPane
        key={rowKey(row)}
        row={row}
        now={now}
        actions={actions}
        details={details}
        onBack={onBack}
      />
    ) : null;
  return (
    <div ref={pageRef} className="flex h-full min-h-0 w-full flex-1" data-wide={wide}>
      {!rows.length ? (
        <div className="box-border w-full space-y-4 overflow-y-auto p-4 md:p-5">
          {intro}
          <div
            role="status"
            className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
          >
            Nothing needs you. Questions Pi asks and work it hands you show here.
          </div>
        </div>
      ) : wide ? (
        <>
          <div className="box-border w-2/5 max-w-sm shrink-0 space-y-4 overflow-y-auto border-r border-border p-4 md:p-5">
            {intro}
            {inbox}
          </div>
          <div className="min-w-0 flex-1">{pane()}</div>
        </>
      ) : open && row ? (
        <div className="min-w-0 flex-1">{pane(() => setOpen(false))}</div>
      ) : (
        <div className="box-border w-full space-y-4 overflow-y-auto p-4">
          {intro}
          {inbox}
        </div>
      )}
    </div>
  );
}
