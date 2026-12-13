/**
 * My tickets, cached in the server process and served to every client that watches.
 *
 * Reading Jira costs a few `twg` runs, so it happens only while something has a reason to
 * want the tickets: a client watching `work.tickets`, or a call for them (`refresh`). With no
 * watcher, no timer runs and nothing is read. Each read runs the three lists one after the
 * other and stops at the first failure.
 *
 * A failure becomes a status (`missing`, `signed-out`, `error`) and leaves the last tickets in
 * place. It never loops: the next automatic read waits the refresh interval, and after
 * repeated `error`s it waits twice as long each time, up to eight times the interval. A read
 * on demand (`refresh`) is always allowed, but joins one that is running and is answered from
 * the cache when the last one ended moments ago, unless that one found twg signed out.
 */
import {
  DEFAULT_JIRA_SETTINGS,
  SPRINT_SCOPES,
  type JiraEntry,
  type JiraSettings,
  type JiraState,
  type JiraStatus,
  type JiraTicket,
  type SprintScope,
} from "../../shared/jira.ts";
import { JiraError, type JiraClient } from "./types.ts";

/** The part of the plugin's settings handle the service reads. */
export interface SettingsSource {
  read(): Promise<{ status: "ready"; values: JiraSettings } | { status: "invalid"; error: string }>;
  subscribe(listener: () => void | Promise<void>): () => void;
}

export interface JiraTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const globalTimers: JiraTimers = {
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A refresh on demand shortly after another read is answered from the cache. */
export const MIN_GAP_MS = 3_000;
/** After repeated errors the wait grows to at most this many intervals. */
export const MAX_BACKOFF_INTERVALS = 8;

export interface JiraService {
  /** The state as it stands. */
  state(): JiraState;
  /** The settings in force: what the client reads on each call. */
  settings(): JiraSettings;
  /** The settings once read (lazily, with the first reason to read), and why they are invalid, if so. */
  ready(): Promise<{ settings: JiraSettings; error: string | null }>;
  /** Hear the state now and after each change. Counts as a reason to read. Returns the release. */
  watch(listener: (state: JiraState) => void): () => void;
  /**
   * Hear the state after each change, and when the settings change, WITHOUT being a reason to
   * read: a listener never makes Work read Jira (the link index uses it). Returns the release.
   */
  listen(listener: (state: JiraState) => void): () => void;
  /** Read now (when enabled), unless a read is running (joined) or one ended moments ago. */
  refresh(): Promise<JiraState>;
  /** The client, for what is read on demand rather than cached (one ticket's detail). */
  readonly client: JiraClient;
  /** How many watchers are open. */
  holders(): number;
  /** Stop everything, cancelling a read that is running. */
  close(): void;
}

export function createJiraService(options: {
  client: JiraClient;
  settings: SettingsSource;
  now?: () => number;
  timers?: JiraTimers;
  onError?: (error: unknown) => void;
}): JiraService {
  const { client } = options;
  const now = options.now ?? Date.now;
  const timers = options.timers ?? globalTimers;
  const report = (error: unknown) => options.onError?.(error);

  let settings: JiraSettings = DEFAULT_JIRA_SETTINGS;
  let settingsError: string | null = null;
  let settingsLoaded: Promise<void> | null = null;
  let entries: JiraEntry[] = [];
  let truncated = false;
  let refreshedAt: number | undefined;
  let status: JiraStatus = { state: "loading", message: "Reading your tickets.", checkedAt: now() };
  const listeners = new Set<(state: JiraState) => void>();
  /** Listeners that are not reasons to read. */
  const passive = new Set<(state: JiraState) => void>();
  let reasons = 0;
  let timer: unknown = null;
  let running: Promise<JiraState> | null = null;
  /** The read last started, running or ended: a new one waits for it, so no two twg processes overlap. */
  let previous: Promise<unknown> = Promise.resolve();
  let abort = new AbortController();
  let lastEndedAt = Number.NEGATIVE_INFINITY;
  let failures = 0;
  let closed = false;
  /** Bumped when the settings change, so a read that started under the old ones is dropped. */
  let epoch = 0;

  const state = (): JiraState => ({
    status,
    tickets: entries,
    ...(refreshedAt === undefined ? {} : { refreshedAt }),
    ...(truncated ? { truncated } : {}),
  });
  const emit = () => {
    const current = state();
    for (const listener of [...listeners, ...passive]) {
      try {
        listener(current);
      } catch (error) {
        report(error);
      }
    }
  };
  const setStatus = (next: Omit<JiraStatus, "checkedAt">) => {
    status = {
      ...next,
      ...(next.state === "signed-out" && client.signIn ? { signIn: client.signIn } : {}),
      checkedAt: now(),
    };
  };
  /** Cancel the read that is running, if any: its twg process is killed. */
  const cancelRead = () => {
    abort.abort();
    abort = new AbortController();
  };

  const intervalMs = () => settings.refreshMinutes * 60_000;
  const clearTimer = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  /** The wait after the read that just ended: the interval, longer after repeated errors. */
  const delay = () => {
    // Only `error` backs off: a missing or signed-out twg is not hurt by an interval's retry.
    const steps =
      status.state === "error" && failures > 0
        ? Math.min(2 ** (failures - 1), MAX_BACKOFF_INTERVALS)
        : 1;
    return intervalMs() * steps;
  };
  const schedule = (ms: number) => {
    clearTimer();
    if (closed || reasons === 0 || !settings.enabled || settingsError) return;
    timer = timers.setTimeout(() => {
      timer = null;
      void read();
    }, ms);
  };

  const loadSettings = async () => {
    try {
      const result = await options.settings.read();
      if (result.status === "ready") {
        settings = result.values;
        settingsError = null;
      } else settingsError = result.error;
    } catch (error) {
      report(error);
      settingsError = error instanceof Error ? error.message : String(error);
    }
  };

  /** Read the three lists and merge them: every ticket once, with the lists it is in. */
  async function readAll(signal: AbortSignal) {
    const byKey = new Map<string, { ticket: JiraTicket; scopes: SprintScope[] }>();
    let cut = false;
    for (const scope of SPRINT_SCOPES) {
      const list = await client.myTickets({ sprint: scope, signal });
      cut ||= list.truncated;
      for (const ticket of list.tickets) {
        const known = byKey.get(ticket.key);
        // The first list a ticket is in (current, then next) decides the sprint it shows.
        if (known) known.scopes.push(scope);
        else byKey.set(ticket.key, { ticket, scopes: [scope] });
      }
    }
    return { entries: [...byKey.values()], truncated: cut };
  }

  async function read(): Promise<JiraState> {
    if (running) return running;
    const mine = epoch;
    const { signal } = abort;
    const before = previous;
    const attempt = (async () => {
      await before;
      await (settingsLoaded ??= loadSettings());
      if (closed || mine !== epoch) return state();
      if (settingsError) {
        setStatus({ state: "error", message: `Jira settings are invalid: ${settingsError}` });
        return state();
      }
      if (!settings.enabled) {
        setStatus({ state: "disabled", message: "Jira is switched off in Work's settings." });
        return state();
      }
      try {
        const found = await readAll(signal);
        if (mine !== epoch) return state();
        entries = found.entries;
        truncated = found.truncated;
        refreshedAt = now();
        failures = 0;
        setStatus({
          state: "ok",
          message: found.truncated
            ? "A list was cut short: Work reads at most 100 tickets per list."
            : "",
        });
      } catch (error) {
        if (mine !== epoch) return state();
        const kind = error instanceof JiraError ? error.kind : "error";
        failures = kind === "error" ? failures + 1 : 0;
        if (!(error instanceof JiraError)) report(error);
        setStatus({
          state: kind,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return state();
    })();
    running = attempt;
    previous = attempt.catch(() => undefined);
    try {
      return await attempt;
    } finally {
      if (running === attempt) running = null;
      lastEndedAt = now();
      if (mine === epoch && !closed) {
        emit();
        schedule(delay());
      }
    }
  }

  /** A reason to read opened: read now when there is nothing fresh, else wait out the interval. */
  const begin = async () => {
    await (settingsLoaded ??= loadSettings());
    if (closed || reasons === 0) return;
    if (running) return;
    if (!settings.enabled || settingsError) {
      void read();
      return;
    }
    const wait = delay() - (now() - lastEndedAt);
    if (wait <= 0) void read();
    else schedule(wait);
  };
  const open = () => {
    reasons += 1;
    if (reasons === 1) void begin();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      reasons -= 1;
      if (reasons === 0) clearTimer();
    };
  };

  const offSettings = options.settings.subscribe(async () => {
    epoch += 1;
    // The read under the old settings is cancelled; the next one waits until it has exited.
    cancelRead();
    running = null;
    settingsLoaded = null;
    failures = 0;
    clearTimer();
    await loadSettings();
    settingsLoaded = Promise.resolve();
    if (closed) return;
    // The link index reads the project keys: tell it, whether or not anything reads Jira.
    if (settings.enabled && !settingsError && !reasons) emit();
    if (!settings.enabled || settingsError) {
      entries = [];
      truncated = false;
      refreshedAt = undefined;
      setStatus(
        settingsError
          ? { state: "error", message: `Jira settings are invalid: ${settingsError}` }
          : { state: "disabled", message: "Jira is switched off in Work's settings." },
      );
      emit();
    } else if (reasons > 0) void read();
  });

  return {
    client,
    state,
    settings: () => settings,
    async ready() {
      await (settingsLoaded ??= loadSettings());
      return { settings, error: settingsError };
    },
    watch(listener) {
      listeners.add(listener);
      const release = open();
      listener(state());
      return () => {
        listeners.delete(listener);
        release();
      };
    },
    listen(listener) {
      passive.add(listener);
      return () => void passive.delete(listener);
    },
    async refresh() {
      if (running) return running;
      await (settingsLoaded ??= loadSettings());
      // A read that found twg signed out is not worth protecting: the user may have signed in
      // since, and the cached "signed out" would be wrong.
      if (status.state !== "signed-out" && now() - lastEndedAt < MIN_GAP_MS) return state();
      return read();
    },
    holders: () => reasons,
    close() {
      closed = true;
      cancelRead();
      reasons = 0;
      clearTimer();
      listeners.clear();
      passive.clear();
      offSettings();
    },
  };
}
