/**
 * My tickets, cached in the server process and served to every client that watches.
 *
 * Reading Jira costs a few `twg` runs, so it happens only while something has a reason to
 * want the tickets: a client watching `work.tickets`, or a `hold` (the plugin's `keepOpen`).
 * With none, no timer runs and nothing is read. Each read runs the three lists one after the
 * other and stops at the first failure.
 *
 * A failure becomes a status (`missing`, `signed-out`, `error`) and leaves the last tickets in
 * place. It never loops: the next automatic read waits the refresh interval, and after
 * repeated `error`s it waits twice as long each time, up to eight times the interval. A read
 * on demand (`refresh`) is always allowed, but joins one that is running and is answered from
 * the cache when the last one ended moments ago.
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
  /** Hear the state now and after each change. Counts as a reason to read. Returns the release. */
  watch(listener: (state: JiraState) => void): () => void;
  /** Keep the tickets fresh with no listener. Returns the release. */
  hold(): () => void;
  /** Read now (when enabled), unless a read is running (joined) or one ended moments ago. */
  refresh(): Promise<JiraState>;
  /** The client, for what is read on demand rather than cached (one ticket's detail). */
  readonly client: JiraClient;
  /** How many reasons to read are open. */
  holders(): number;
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
  let refreshedAt: number | undefined;
  let status: JiraStatus = { state: "loading", message: "Reading your tickets.", checkedAt: now() };
  const listeners = new Set<(state: JiraState) => void>();
  let reasons = 0;
  let timer: unknown = null;
  let running: Promise<JiraState> | null = null;
  let lastEndedAt = Number.NEGATIVE_INFINITY;
  let failures = 0;
  let closed = false;
  /** Bumped when the settings change, so a read that started under the old ones is dropped. */
  let epoch = 0;

  const state = (): JiraState => ({
    status,
    tickets: entries,
    ...(refreshedAt === undefined ? {} : { refreshedAt }),
  });
  const emit = () => {
    const current = state();
    for (const listener of Array.from(listeners)) {
      try {
        listener(current);
      } catch (error) {
        report(error);
      }
    }
  };
  const setStatus = (next: Omit<JiraStatus, "checkedAt">) => {
    status = { ...next, checkedAt: now() };
  };

  const intervalMs = () => settings.refreshMinutes * 60_000;
  const clearTimer = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  /** The wait after the read that just ended: the interval, longer after repeated errors. */
  const delay = () => {
    const steps =
      status.state === "error" ? Math.min(2 ** (failures - 1), MAX_BACKOFF_INTERVALS) : 1;
    return intervalMs() * Math.max(steps, 1);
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
  async function readAll(): Promise<JiraEntry[]> {
    const byKey = new Map<string, { ticket: JiraTicket; scopes: SprintScope[] }>();
    for (const scope of SPRINT_SCOPES) {
      for (const ticket of await client.myTickets({ sprint: scope })) {
        const known = byKey.get(ticket.key);
        // The first list a ticket is in (current, then next) decides the sprint it shows.
        if (known) known.scopes.push(scope);
        else byKey.set(ticket.key, { ticket, scopes: [scope] });
      }
    }
    return [...byKey.values()];
  }

  async function read(): Promise<JiraState> {
    if (running) return running;
    const mine = epoch;
    const attempt = (async () => {
      await (settingsLoaded ??= loadSettings());
      if (closed || mine !== epoch) return state();
      if (settingsError) {
        setStatus({ state: "error", message: `Jira settings are invalid: ${settingsError}` });
        emit();
        return state();
      }
      if (!settings.enabled) {
        setStatus({ state: "disabled", message: "Jira is switched off in Work's settings." });
        emit();
        return state();
      }
      try {
        const found = await readAll();
        if (mine !== epoch) return state();
        entries = found;
        refreshedAt = now();
        failures = 0;
        setStatus({ state: "ok", message: "" });
      } catch (error) {
        if (mine !== epoch) return state();
        failures += 1;
        if (error instanceof JiraError) setStatus({ state: error.kind, message: error.message });
        else {
          report(error);
          setStatus({
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return state();
    })();
    running = attempt;
    try {
      const result = await attempt;
      return result;
    } finally {
      if (running === attempt) running = null;
      lastEndedAt = now();
      if (mine === epoch) {
        emit();
        schedule(delay());
      }
    }
  }

  /** A reason to read opened: read now when there is nothing fresh, else wait out the interval. */
  const begin = async () => {
    await (settingsLoaded ??= loadSettings());
    if (closed || reasons === 0) return;
    if (!settings.enabled || settingsError) {
      void read();
      return;
    }
    if (running) return;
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
    running = null;
    settingsLoaded = null;
    failures = 0;
    clearTimer();
    await loadSettings();
    settingsLoaded = Promise.resolve();
    if (closed) return;
    if (!settings.enabled || settingsError) {
      entries = [];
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
    watch(listener) {
      listeners.add(listener);
      const release = open();
      listener(state());
      return () => {
        listeners.delete(listener);
        release();
      };
    },
    hold: open,
    async refresh() {
      if (running) return running;
      await (settingsLoaded ??= loadSettings());
      if (now() - lastEndedAt < MIN_GAP_MS) return state();
      return read();
    },
    holders: () => reasons,
    close() {
      closed = true;
      reasons = 0;
      clearTimer();
      listeners.clear();
      offSettings();
    },
  };
}
