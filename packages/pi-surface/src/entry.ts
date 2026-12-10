import type { ViewKind, ViewModelOf } from "#src/views";

// The shape of one collected view. Nothing here knows a transport, an adapter or
// an extension.

/** Longest error an entry carries, in UTF-16 units. */
export const MAX_VIEW_ERROR = 500;

/**
 * One collected view: its id, kind and title, and either its current model or
 * why the model is missing (its provider failed, or it was too large to send).
 * A view with nothing to show is left out of the collection, not sent empty.
 */
export type ViewEntry<Kind extends ViewKind = ViewKind> = {
  [K in Kind]: { id: string; kind: K; title: string } & (
    | { model: ViewModelOf<K>; error?: undefined }
    | { error: string; model?: undefined }
  );
}[Kind];
