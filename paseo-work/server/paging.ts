/**
 * The pages after a list's first: the feeds subscribe to a list and its first page arrives with
 * the subscription; the rest is read with plain page requests, so a daemon with more than one
 * page of agents or workspaces shows all of them, not only the most recently active.
 */

/** What a page says about the next one. */
export interface PageInfo {
  hasMore?: boolean;
  nextCursor?: string | null;
}

/** The most pages read after the first: a daemon past this is not read to its end. */
export const MAX_EXTRA_PAGES = 50;

/**
 * Reads each page after the first, handing its entries to `onPage`, until the daemon says no more
 * pages, `alive()` turns false, a cursor repeats or `MAX_EXTRA_PAGES` pass. A failed page ends
 * the reading: what was read stays and the error is reported once.
 */
export async function readRemainingPages<T>(options: {
  first: PageInfo | undefined;
  fetch: (cursor: string) => Promise<{ entries: T[]; pageInfo?: PageInfo }>;
  onPage: (entries: T[]) => void;
  alive: () => boolean;
  onError?: (error: unknown) => void;
}): Promise<void> {
  const seen = new Set<string>();
  let info = options.first;
  for (let page = 0; page < MAX_EXTRA_PAGES; page += 1) {
    const cursor = info?.hasMore ? info.nextCursor : null;
    if (!cursor || seen.has(cursor) || !options.alive()) return;
    seen.add(cursor);
    try {
      const next = await options.fetch(cursor);
      if (!options.alive()) return;
      options.onPage(next.entries);
      info = next.pageInfo;
    } catch (error) {
      options.onError?.(error);
      return;
    }
  }
}
