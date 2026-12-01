// An attention row's detail in the reading pane: the item's inline `detail`
// (kept once Pi stops), then what its `loadDetail` action returns while its Pi
// runs. Loads are kept by row and revision for as long as the page is open, so
// selecting a row again shows what it loaded, and a new revision loads afresh.
import { isDetailContent } from "pi-surface/model";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { DetailContent, SurfaceRequest, ThreadAttentionRow } from "../contract.ts";
import { canLoadDetail, detailKey, type AttentionActions } from "./attention-rules.ts";
import { DetailView } from "./surface.tsx";

/** A row's loaded detail: on its way, arrived, or refused with why. */
export type LoadedDetail =
  | { state: "loading" }
  | { state: "done"; content: DetailContent }
  | { state: "error"; message: string };

/** The page's loaded details, by `detailKey`. */
export interface DetailLoads {
  get(row: ThreadAttentionRow): LoadedDetail | undefined;
  /** Sends the row's `loadDetail` unless it is loading or loaded; a failed load is tried again. */
  load(row: ThreadAttentionRow): void;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The Attention page's cache of loaded details, sent through the `request` RPC. */
export function useDetailLoads(actions: AttentionActions): DetailLoads {
  const cache = useRef(new Map<string, LoadedDetail>());
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  // The latest actions, so `load` keeps one identity: a host that hands the page
  // new functions on every render must not send a load again (a failed one in a loop).
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const load = useCallback((row: ThreadAttentionRow) => {
    const ref = row.loadDetail;
    if (!ref || !canLoadDetail(row)) return;
    const key = detailKey(row);
    const known = cache.current.get(key);
    if (known && known.state !== "error") return;
    const settle = (value: LoadedDetail) => {
      cache.current.set(key, value);
      redraw();
    };
    settle({ state: "loading" });
    // zod's JSON type is mutable; the arguments are JSON either way.
    const request = (
      ref.args === undefined ? { action: ref.action } : { action: ref.action, args: ref.args }
    ) as SurfaceRequest;
    void latest.current.onRequest(row, request).then(
      (content) =>
        settle(
          isDetailContent(content)
            ? { state: "done", content }
            : { state: "error", message: `Action "${ref.action}" returned no detail.` },
        ),
      (error: unknown) => settle({ state: "error", message: errorMessage(error) }),
    );
  }, []);
  const get = useCallback((row: ThreadAttentionRow) => cache.current.get(detailKey(row)), []);
  return { get, load };
}

/** Detail blocks at the pane's reading size, flush with its title. */
const PANE_DETAIL = "text-sm";

/**
 * The row's whole ask: its inline `detail`, else its `reason`; then, while its
 * Pi runs, the blocks its `loadDetail` returns, with loading and error states.
 * A saved row shows only what it carries.
 */
export function AttentionDetail({
  row,
  details,
  openUrl,
}: {
  row: ThreadAttentionRow;
  details: DetailLoads;
  openUrl: (url: string) => void;
}) {
  const live = canLoadDetail(row);
  const key = detailKey(row);
  const { load } = details;
  // On selection, and again when the row's revision changes under the pane.
  useEffect(() => {
    if (live) load(row);
    // `key` names the row and its revision: the row object is new on every refresh.
  }, [key, live, load]);
  const loaded = live ? details.get(row) : undefined;
  // What loads sits under a rule when the item's own words are above it.
  const below = row.detail !== undefined || row.reason ? "border-t border-border pt-3" : "";
  return (
    <>
      {row.detail !== undefined ? (
        <div data-pi-surface="attention-detail">
          <DetailView content={row.detail} openUrl={openUrl} className={PANE_DETAIL} />
        </div>
      ) : row.reason ? (
        <p
          className="whitespace-pre-wrap break-words text-sm text-foreground"
          data-pi-surface="attention-reason"
        >
          {row.reason}
        </p>
      ) : null}
      {!live ? null : !loaded || loaded.state === "loading" ? (
        <p
          className={`text-xs text-muted-foreground ${below}`}
          data-pi-surface="attention-detail-loading"
        >
          Loading…
        </p>
      ) : loaded.state === "error" ? (
        <p role="alert" className={`text-xs text-destructive ${below}`}>
          {loaded.message}
        </p>
      ) : (
        <div className={below} data-pi-surface="attention-loaded-detail">
          <DetailView content={loaded.content} openUrl={openUrl} className={PANE_DETAIL} />
        </div>
      )}
    </>
  );
}
