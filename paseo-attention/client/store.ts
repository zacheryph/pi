/**
 * What every agent on the host needs, kept current for as long as the plugin runs in this client:
 * the sidebar's count, the screen and the composer pills all read it. It observes Paseo's agent
 * list; Paseo sends the first page again after a reconnect, so what changed while a phone slept
 * is picked up. Plain code with no React; components read it through `useSyncExternalStore`.
 */
import {
  attentionList,
  entryOf,
  NO_ENTRIES,
  type AgentFacts,
  type AttentionList,
  type Entries,
} from "./model.ts";

/** One page of the host's agents. */
export interface AgentPage {
  entries: readonly { agent: AgentFacts }[];
  pageInfo: { nextCursor: string | null; hasMore: boolean };
}

/** An update of the agent list; other messages are ignored. */
export interface AgentMessage {
  type: string;
  payload?: unknown;
}

export interface AgentObservation {
  subscribe(observer: {
    snapshot(page: AgentPage): void;
    update(message: AgentMessage): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

/** How the store reads agents; `index.client.tsx` gives it Paseo's. */
export interface AgentSource {
  /** Observe the list: its first page, then every change. */
  observe(limit: number): Promise<AgentObservation>;
  /** A later page. */
  page(limit: number, cursor: string): Promise<AgentPage>;
}

export interface AttentionSnapshot {
  entries: Entries;
  list: AttentionList;
  /** `loading` until every agent was read once. */
  status: "loading" | "ready" | "error";
  error: string | undefined;
}

export interface AttentionStore {
  /** The latest snapshot; the same object until something changes. */
  get: () => AttentionSnapshot;
  /** Hear each change. Returns the unsubscribe. */
  listen: (listener: () => void) => () => void;
  stop: () => void;
}

/** Agents per page: the most Paseo gives. */
export const AGENT_PAGE = 200;
/** How long to wait before observing again, by how many tries in a row have failed. */
export const RETRY_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

type AgentUpdate = { kind: "upsert"; agent: AgentFacts } | { kind: "remove"; agentId: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createAttentionStore(source: AgentSource): AttentionStore {
  const listeners = new Set<() => void>();
  let snapshot: AttentionSnapshot = {
    entries: NO_ENTRIES,
    list: attentionList([]),
    status: "loading",
    error: undefined,
  };
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observation: AgentObservation | undefined;
  /** Counts the snapshots: the pages of an older one are dropped. */
  let generation = 0;
  /** Agents heard of since the last snapshot: a page read after an update is older than it. */
  let updated = new Set<string>();

  const set = (next: Partial<AttentionSnapshot>) => {
    if (stopped) return;
    snapshot = { ...snapshot, ...next };
    if (next.entries) snapshot.list = attentionList(next.entries.values());
    for (const listener of listeners) listener();
  };
  /** Apply agents as they are now and forget `gone`, telling listeners only of a real change. */
  const apply = (agents: readonly AgentFacts[], gone: readonly string[] = []) => {
    const entries = new Map(snapshot.entries);
    let changed = false;
    for (const id of gone) changed = entries.delete(id) || changed;
    for (const agent of agents) {
      const entry = entryOf(agent);
      const before = entries.get(agent.id);
      // Most updates are a running turn's, and change nothing here.
      if (JSON.stringify(entry) === JSON.stringify(before)) continue;
      if (entry) entries.set(agent.id, entry);
      else entries.delete(agent.id);
      changed = true;
    }
    if (changed) set({ entries });
  };

  const readPages = async (first: AgentPage) => {
    const mine = ++generation;
    updated = new Set();
    const listed = new Set<string>();
    let page = first;
    for (;;) {
      for (const { agent } of page.entries) listed.add(agent.id);
      apply(page.entries.map(({ agent }) => agent).filter(({ id }) => !updated.has(id)));
      const cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
      if (!cursor) break;
      page = await source.page(AGENT_PAGE, cursor);
      if (stopped || mine !== generation) return;
    }
    // What an earlier snapshot had and this one does not was deleted or archived meanwhile.
    apply(
      [],
      [...snapshot.entries.keys()].filter((id) => !listed.has(id) && !updated.has(id)),
    );
    failures = 0;
    set({ status: "ready", error: undefined });
  };

  const fail = (error: unknown) => {
    if (stopped || timer !== undefined) return;
    generation += 1;
    const old = observation;
    observation = undefined;
    void old?.release().catch(() => undefined);
    set({ status: "error", error: errorText(error) });
    const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
    failures += 1;
    timer = setTimeout(() => {
      timer = undefined;
      void start();
    }, wait);
  };

  const start = async () => {
    try {
      const opened = await source.observe(AGENT_PAGE);
      if (stopped) {
        await opened.release();
        return;
      }
      observation = opened;
      opened.subscribe({
        snapshot: (page) => void readPages(page).catch(fail),
        update: ({ type, payload }) => {
          if (stopped || observation !== opened || type !== "agent_update") return;
          const update = payload as AgentUpdate;
          if (update.kind === "upsert") {
            updated.add(update.agent.id);
            apply([update.agent]);
          } else {
            updated.add(update.agentId);
            apply([], [update.agentId]);
          }
        },
        error: fail,
      });
    } catch (error) {
      fail(error);
    }
  };

  void start();
  return {
    get: () => snapshot,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stopped = true;
      listeners.clear();
      if (timer !== undefined) clearTimeout(timer);
      void observation?.release().catch(() => undefined);
    },
  };
}
