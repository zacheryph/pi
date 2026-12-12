/**
 * **Sign in to Jira**: a Paseo terminal runs the command the server named (`twg login`; the
 * client never spells twg), the user finishes the login in their browser, and when the terminal
 * has gone this asks the server to read Jira again, so the tickets arrive with no reload. The
 * login is the one step that needs a terminal, which is why Work opens one.
 *
 * The only thing polled is whether that one terminal is still open, on the daemon the client is
 * already talking to, for a bounded time. Jira is read once, when the terminal ends. Plain
 * functions with no React, so tests run them with fake timers.
 */
import type { JiraState } from "../shared/jira.ts";
import type { LiveTimers } from "./live.ts";

/** A terminal that was opened for the login. */
export interface SignInTerminal {
  /** Whether the terminal still exists: false once the command has ended and Paseo closed it. */
  isOpen(): Promise<boolean>;
  /** Where the terminal runs when its tab could not be shown: the user has to find it. */
  hiddenIn?: string;
}

export type SignInPhase =
  /** Nothing in progress. */
  | { phase: "idle" }
  /** Opening the terminal. */
  | { phase: "opening" }
  /** The terminal is open: the user is signing in. */
  | { phase: "waiting"; hiddenIn?: string }
  /** The terminal ended and Jira still wants a login. */
  | { phase: "unfinished" }
  /** The terminal could not be opened, or Jira could not be read after it ended. */
  | { phase: "failed"; message: string };

export interface SignInDeps {
  /** Open a terminal that runs `command` and show it to the user. */
  launch(command: readonly string[]): Promise<SignInTerminal>;
  /** `work.jira.refresh`: read Jira now; every watching client hears the result. */
  refresh(): Promise<JiraState>;
  timers?: LiveTimers;
  /** How often to look for the terminal (default 2 s). */
  pollMs?: number;
  /** How long to wait for the terminal before reading Jira once and giving up (default 10 min). */
  maxMs?: number;
  now?: () => number;
}

export interface SignIn {
  get: () => SignInPhase;
  listen: (listener: () => void) => () => void;
  start(command: readonly string[]): Promise<void>;
  /** Stop waiting (the screen closed). The terminal stays: it is the user's. */
  stop(): void;
}

const globalTimers: LiveTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createSignIn(deps: SignInDeps): SignIn {
  const timers = deps.timers ?? globalTimers;
  const pollMs = deps.pollMs ?? 2_000;
  const maxMs = deps.maxMs ?? 600_000;
  const now = deps.now ?? Date.now;
  const listeners = new Set<() => void>();
  let state: SignInPhase = { phase: "idle" };
  /** Bumped by every start and stop, so an old wait never touches a newer one. */
  let generation = 0;
  let timer: unknown;
  const set = (next: SignInPhase) => {
    state = next;
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const cancel = () => {
    generation += 1;
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };

  /** The terminal is gone (or the wait ran out): read Jira once and say how it went. */
  const finish = async (mine: number) => {
    let next: SignInPhase = { phase: "idle" };
    try {
      const jira = await deps.refresh();
      if (jira.status.state === "signed-out") next = { phase: "unfinished" };
    } catch (error) {
      next = { phase: "failed", message: `Could not read Jira: ${errorText(error)}` };
    }
    if (mine === generation) set(next);
  };

  return {
    get: () => state,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start(command) {
      if (state.phase === "opening") return;
      cancel();
      const mine = generation;
      set({ phase: "opening" });
      let terminal: SignInTerminal;
      try {
        terminal = await deps.launch(command);
      } catch (error) {
        if (mine === generation)
          set({ phase: "failed", message: `Could not open a terminal: ${errorText(error)}` });
        return;
      }
      if (mine !== generation) return;
      set(
        terminal.hiddenIn
          ? { phase: "waiting", hiddenIn: terminal.hiddenIn }
          : { phase: "waiting" },
      );
      const startedAt = now();
      const look = async () => {
        timer = undefined;
        if (mine !== generation) return;
        let open = true;
        try {
          open = await terminal.isOpen();
        } catch {
          // A failed look is not an ended terminal: look again, until the time is up.
        }
        if (mine !== generation) return;
        if (open && now() - startedAt < maxMs) {
          timer = timers.setTimeout(() => void look(), pollMs);
          return;
        }
        await finish(mine);
      };
      timer = timers.setTimeout(() => void look(), pollMs);
    },
    stop() {
      cancel();
      if (state.phase !== "idle") set({ phase: "idle" });
    },
  };
}
