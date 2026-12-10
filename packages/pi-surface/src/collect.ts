import type { ActionBus } from "#src/actions";
import { MAX_VIEW_BYTES, utf8Bytes } from "#src/bytes";
import { MAX_VIEW_ERROR, type ViewEntry } from "#src/entry";
import { isText } from "#src/guards";
import { isViewKind, isViewModel, listViews, readView, VIEW_ID } from "#src/views";

// Collection reads every view registered on a session's bus, at the moment of
// the read, into entries. It keeps no copy of any
// extension's state and announces nothing: reading is pure.

export interface CollectOptions {
  /** Largest model, as UTF-8 JSON, an entry may carry. Default `MAX_VIEW_BYTES` (256 KiB). */
  maxViewBytes?: number;
}

/** A collected entry with its JSON, measured once. */
type Collected = { entry: ViewEntry; json: string; bytes: number };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** At most `MAX_VIEW_ERROR` units, never ending in half a surrogate pair, never blank. */
function boundedError(text: string, fallback: string): string {
  let bounded = text.length > MAX_VIEW_ERROR ? text.slice(0, MAX_VIEW_ERROR) : text;
  const last = bounded.charCodeAt(bounded.length - 1);
  if (text.length > MAX_VIEW_ERROR && last >= 0xd800 && last <= 0xdbff)
    bounded = bounded.slice(0, -1);
  return bounded.trim() ? bounded : fallback;
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

function measured(entry: ViewEntry): Collected {
  const json = JSON.stringify(entry);
  return { entry, json, bytes: utf8Bytes(json) };
}

function collect(bus: ActionBus, options: CollectOptions): Collected[] {
  const maxViewBytes = options.maxViewBytes ?? MAX_VIEW_BYTES;
  const seen = new Set<string>();
  const collected: Collected[] = [];
  for (const { id, kind, title } of listViews(bus)) {
    // Another copy of this library answers the same list; skip what this copy cannot vouch for.
    if (typeof id !== "string" || !VIEW_ID.test(id) || seen.has(id)) continue;
    if (!isViewKind(kind) || !isText()(title)) continue;
    seen.add(id);
    const head = { id, kind, title };
    const failed = (error: string) =>
      measured({ ...head, error: boundedError(error, `View "${id}" failed.`) } as ViewEntry);
    let model: unknown;
    try {
      model = readView(bus, id);
    } catch (error) {
      collected.push(failed(message(error)));
      continue;
    }
    if (model === undefined) continue;
    if (!isViewModel(kind, model)) {
      collected.push(failed(`View "${id}" returned a malformed ${kind} model.`));
      continue;
    }
    const bytes = utf8Bytes(JSON.stringify(model));
    if (bytes > maxViewBytes) {
      collected.push(failed(`Too large to send: ${kb(bytes)}, over ${kb(maxViewBytes)}.`));
      continue;
    }
    collected.push(measured({ ...head, model } as ViewEntry));
  }
  // In `listViews`' order: sorted by id.
  return collected;
}

/**
 * Every view registered on the bus now, sorted by id. A view with nothing to
 * show (`undefined`) is left out. A provider that throws, returns something
 * that is not JSON or not a valid model of its kind, or a model over
 * `maxViewBytes` of UTF-8 JSON becomes an error entry; the others are
 * unaffected. A view of a kind this copy does not know is left out, since its
 * model cannot be checked. Throws only when the bus itself does, as a bus Pi
 * has retired does.
 */
export function collectViews(bus: ActionBus, options: CollectOptions = {}): ViewEntry[] {
  return collect(bus, options).map(({ entry }) => entry);
}
