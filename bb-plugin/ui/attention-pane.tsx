// The Attention page's reading pane: the selected row in full, its actions, and
// the reply box docked at the bottom so the ask stays in view while you answer.
// The row's detail, inline and loaded, is drawn by attention-detail.tsx.
// A blocking row's questionnaire is answered in the pane (attention-questions.tsx).
import { useCallback, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { ThreadAttentionRow } from "../contract.ts";
import { AttentionDetail, type DetailLoads } from "./attention-detail.tsx";
import { AttentionQuestions } from "./attention-questions.tsx";
import { ReplyBox } from "./attention-reply.tsx";
import {
  canDismiss,
  canReply,
  categoryIcon,
  categoryLabel,
  meta,
  type AttentionActions,
} from "./attention-rules.ts";
import { LineText } from "./surface.tsx";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The row's state as a pill: blocking, ready or stale, and `last known` once Pi stopped. */
function StatePills({ row }: { row: ThreadAttentionRow }) {
  const [label, tone] =
    row.kind === "blocking"
      ? ["Blocking", "text-destructive"]
      : row.state === "stale"
        ? ["Stale", "text-muted-foreground"]
        : ["Ready", "text-warning"];
  return (
    <>
      <span
        className={`shrink-0 rounded bg-muted px-1.5 font-medium ${tone}`}
        data-pi-surface="attention-state"
      >
        {label}
      </span>
      {row.source === "saved" ? (
        <span className="shrink-0 rounded bg-muted px-1.5 text-warning">last known</span>
      ) : null}
    </>
  );
}

/**
 * One row in full: category, session and state; the title; its detail (or the
 * whole reason with its line breaks) and what it loads; a blocking row's questions; then what the row offers. Keyed
 * by the row, so a note, a draft or an answer never carries over to the next one.
 */
export function AttentionPane({
  row,
  now,
  actions,
  details,
  onBack,
}: {
  row: ThreadAttentionRow;
  now: number;
  actions: AttentionActions;
  /** The page's loaded details, kept across selections. */
  details: DetailLoads;
  /** At narrow widths the pane stands in for the list; Back returns to it. */
  onBack?: () => void;
}) {
  const titleId = useId();
  const [note, setNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  // Bumped to drop the draft: a new box after Cancel, Escape or a sent reply.
  const [draft, setDraft] = useState(0);
  const blocking = row.kind === "blocking";
  const replyable = canReply(row);
  const dismiss = useCallback(async () => {
    setBusy(true);
    setNote(undefined);
    try {
      if (await actions.onDismiss(row)) setNote("Dismissed; Pi records it when it runs again.");
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [actions, row]);
  const when = meta(row, now);
  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-labelledby={titleId}
      data-pi-surface="attention-pane"
      data-kind={row.kind}
      data-state={row.state}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 md:p-5">
        {onBack ? (
          <Button size="sm" variant="ghost" className="-ml-2" onClick={onBack}>
            <Icon name="ChevronLeft" aria-hidden />
            Back
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <Icon name={categoryIcon(row.category)} className="size-3.5 shrink-0" aria-hidden />
          <span className="shrink-0">{capital(categoryLabel(row.category, 1))}</span>
          {row.session ? (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate">{row.session}</span>
            </>
          ) : null}
          <StatePills row={row} />
        </div>
        <h2 id={titleId} className="break-words text-base font-semibold text-foreground">
          <LineText line={row.title} />
        </h2>
        {when ? <p className="text-xs text-muted-foreground">{when}</p> : null}
        <AttentionDetail row={row} details={details} openUrl={actions.onOpenUrl} />
        {blocking ? <AttentionQuestions row={row} actions={actions} /> : null}
        <div className="flex flex-wrap items-center gap-2">
          {row.link ? (
            <Button size="sm" onClick={() => actions.onOpenUrl(row.link!.url)}>
              Open {row.link.label}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => actions.onThread(row)}>
            Open thread
          </Button>
          {canDismiss(row) ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void dismiss()}>
              Dismiss
            </Button>
          ) : null}
        </div>
        {note ? (
          <p role="status" className="text-xs text-muted-foreground">
            {note}
          </p>
        ) : null}
      </div>
      {replyable ? (
        <div className="shrink-0 border-t border-border p-4 md:px-5">
          <ReplyBox
            key={draft}
            row={row}
            actions={actions}
            onDone={(sent) => {
              setDraft((count) => count + 1);
              setNote(sent ? "Reply sent." : undefined);
            }}
          />
        </div>
      ) : null}
    </section>
  );
}
