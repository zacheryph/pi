/**
 * The launch sheet behind **Start agent**: which ticket, where the agent runs (a workspace you
 * have, or a new worktree of its project), which provider and model, and your own text. Plain
 * functions with no React, so tests drive them with fakes.
 *
 * - The Work screen belongs to no workspace, so the sheet offers a picker that starts on the one
 *   with the most recent activity (as **Sign in to Jira** does); a new worktree is cut from the
 *   picked workspace's project.
 * - Providers and models are those the daemon offers for the picked workspace's directory. The
 *   first ready provider and its default model are chosen until you choose. A failed read can be
 *   retried.
 * - The press holds one idempotency key. Pressing again while a start is running joins it, and
 *   after a failure pressing with the same choices reuses the key. Any change, or a success,
 *   takes a new key.
 * - When a worktree was made and the agent could not be, the sheet points at that worktree (it
 *   becomes the current workspace), so the retry puts the agent there and makes no second one.
 * - A start that takes longer than `slowMs` (a hung call can hold for a minute) marks the sheet
 *   `slow`: it can then be closed, and the start's result is handled as one that arrived late.
 * - A result that arrives after the sheet was closed or opened again never acts on the new
 *   sheet: no closing, no navigation. A worktree or agent it made is reported to `onOrphan`.
 */
import type { JiraTicket } from "../shared/jira.ts";
import { branchName, type PromptResult, type StartResult } from "../shared/start.ts";
import type { LiveTimers } from "./live.ts";

export interface WorkspaceOption {
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  /** Where the daemon reads provider settings for it. */
  directory: string;
}
export interface ModelOption {
  id: string;
  label: string;
  isDefault: boolean;
}
export interface ProviderOption {
  id: string;
  label: string;
  models: ModelOption[];
}

export type StartRequest = {
  key: string;
  extra: string;
  placement:
    | { kind: "current"; workspaceId: string }
    | { kind: "worktree"; projectId: string; branch?: string };
  provider: string;
  model: string;
  idempotencyKey: string;
};

export interface StartDeps {
  /** Workspaces that can be used, the most recently active first. */
  workspaces(): Promise<WorkspaceOption[]>;
  /** The ready providers for a workspace directory, each with its selectable models. */
  providers(directory: string): Promise<ProviderOption[]>;
  /** `work.ticket.start`. */
  start(request: StartRequest): Promise<StartResult>;
  /** `work.ticket.prompt`: the default prompt for a ticket, as the server builds it. */
  prompt(key: string): Promise<PromptResult>;
  /** A fresh idempotency key. */
  newKey(): string;
  /** An agent was started and the sheet is done with it: show it. */
  onStarted(agent: { agentId: string; workspaceId: string }): void;
  /** A start that ended after its sheet was closed or reopened, and made something. */
  onOrphan?(result: StartResult): void;
  timers?: LiveTimers;
  /** How long a start runs before the sheet may be closed over it (default 8 s). */
  slowMs?: number;
}

/** How long a start runs before the sheet can be closed. */
export const SLOW_START_MS = 8_000;

const globalTimers: LiveTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type Placement = "current" | "worktree";

/** An agent that started on another branch than the one asked for: the sheet says so. */
export interface StartedNote {
  agentId: string;
  workspaceId: string;
  branch: string;
  requestedBranch: string;
}

export interface StartSheetState {
  /** The ticket the sheet is open for; null while closed. */
  ticket: JiraTicket | null;
  /** Reading workspaces and providers. */
  loading: boolean;
  /** Why workspaces or providers could not be read, or none can be used. */
  loadError: string | null;
  workspaces: WorkspaceOption[];
  workspaceId: string | null;
  placement: Placement;
  providers: ProviderOption[];
  providerId: string | null;
  modelId: string | null;
  extra: string;
  starting: boolean;
  /** The start has run longer than `slowMs`: the sheet can be closed, and the result comes later. */
  slow: boolean;
  /** The last start's failure: its message, and a worktree it made before failing. */
  error: { message: string; workspaceId?: string } | null;
  /** The default prompt preview: shown or not, and read, reading or failed. */
  promptOpen: boolean;
  promptPhase: "idle" | "loading" | "ready" | "error";
  promptText: string;
  promptError: string | null;
  /** Set when the agent started on another branch than asked: the sheet stays to say so. */
  started: StartedNote | null;
}

export const NO_WORKSPACES = "Open a workspace first: an agent needs one to run in.";
export const NO_PROVIDERS = "No provider is ready for this workspace.";

/** A fresh idempotency key for one press of Start. */
export function newIdempotencyKey(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const id =
    crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `work-${id}`;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const CLOSED: StartSheetState = {
  ticket: null,
  loading: false,
  loadError: null,
  workspaces: [],
  workspaceId: null,
  placement: "current",
  providers: [],
  providerId: null,
  modelId: null,
  extra: "",
  starting: false,
  slow: false,
  error: null,
  promptOpen: false,
  promptPhase: "idle",
  promptText: "",
  promptError: null,
  started: null,
};

/** The model a provider starts on: its default, else its first. */
export function defaultModel(provider: ProviderOption | undefined): string | null {
  return (provider?.models.find((model) => model.isDefault) ?? provider?.models[0])?.id ?? null;
}

/** The branch a new worktree for this ticket would get, before the server makes it unique. */
export function branchPreview(ticket: JiraTicket): string {
  return branchName(ticket.key, ticket.summary);
}

/** Whether the sheet may be closed now: not while a start is young, nor once it has started. */
export const canClose = (state: StartSheetState): boolean =>
  state.started === null && (!state.starting || state.slow);

export function selectedWorkspace(state: StartSheetState): WorkspaceOption | undefined {
  return state.workspaces.find((workspace) => workspace.id === state.workspaceId);
}

/** Whether Start can be pressed, and why not. */
export function startBlocker(state: StartSheetState): string | null {
  if (state.started) return "Started";
  if (state.starting) return "Starting…";
  if (state.loading) return "Loading…";
  if (state.loadError) return state.loadError;
  if (!selectedWorkspace(state)) return NO_WORKSPACES;
  if (!state.providerId || !state.modelId) return NO_PROVIDERS;
  return null;
}

export interface StartSheet {
  get: () => StartSheetState;
  listen: (listener: () => void) => () => void;
  /** Open the sheet for a ticket and read what it offers. */
  open(ticket: JiraTicket): void;
  /** Read workspaces and providers again after a failure, keeping what you typed. */
  reload(): void;
  close(): void;
  setExtra(text: string): void;
  setPlacement(placement: Placement): void;
  setWorkspace(workspaceId: string): void;
  setProvider(providerId: string): void;
  setModel(modelId: string): void;
  /** Show or hide the default prompt; the first time reads it from the server. */
  togglePrompt(): void;
  /** Start the agent. Resolves with the outcome; a press while one is running joins it. */
  submit(): Promise<StartResult | null>;
  /** After a start that took another branch than asked: open the agent and close the sheet. */
  openStarted(): void;
}

export function createStartSheet(deps: StartDeps): StartSheet {
  let state = CLOSED;
  const listeners = new Set<() => void>();
  /** Bumped by open and close, so an old read or start never touches a newer sheet. */
  let generation = 0;
  /** Bumped by every load, so an old read never overwrites a newer one. */
  let loads = 0;
  let running: Promise<StartResult | null> | null = null;
  let lastRequest: { signature: string; key: string } | null = null;
  const timers = deps.timers ?? globalTimers;
  let slowTimer: unknown = null;
  const clearSlow = () => {
    if (slowTimer !== null) timers.clearTimeout(slowTimer);
    slowTimer = null;
  };

  const set = (patch: Partial<StartSheetState>) => {
    state = { ...state, ...patch };
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  /** A change to what would be sent: the last failure no longer applies. */
  const edit = (patch: Partial<StartSheetState>) => set({ ...patch, error: null });

  const loadProviders = async (workspace: WorkspaceOption, mine: number, load: number) => {
    set({ loading: true, loadError: null, providers: [], providerId: null, modelId: null });
    try {
      const providers = await deps.providers(workspace.directory);
      if (mine !== generation || load !== loads) return;
      const provider = providers[0];
      set({
        loading: false,
        providers,
        providerId: provider?.id ?? null,
        modelId: defaultModel(provider),
        loadError: provider ? null : NO_PROVIDERS,
      });
    } catch (error) {
      if (mine === generation && load === loads)
        set({ loading: false, loadError: errorText(error) });
    }
  };

  /** Read the workspaces, keep the picked one if it is still there, then its providers. */
  const loadAll = async (mine: number) => {
    loads += 1;
    const load = loads;
    set({ loading: true, loadError: null });
    try {
      const read = await deps.workspaces();
      if (mine !== generation || load !== loads) return;
      // The workspace picked stays picked, even when it is not among those just read (a worktree
      // made by a start that failed is new and may not be among the most recently active yet).
      const previous = state.workspaces.find((each) => each.id === state.workspaceId);
      const kept = read.find((each) => each.id === state.workspaceId) ?? previous;
      // A copy: the array the dependency returned is not ours to change.
      const workspaces = kept && !read.includes(kept) ? [kept, ...read] : read;
      const workspace = kept ?? workspaces[0];
      if (!workspace) {
        set({ loading: false, workspaces, workspaceId: null, loadError: NO_WORKSPACES });
        return;
      }
      set({ workspaces, workspaceId: workspace.id });
      await loadProviders(workspace, mine, load);
    } catch (error) {
      if (mine === generation && load === loads)
        set({ loading: false, loadError: errorText(error) });
    }
  };

  const signature = (request: Omit<StartRequest, "idempotencyKey">) => JSON.stringify(request);

  const finishStale = (result: StartResult) => {
    if (result.ok || result.workspaceId) deps.onOrphan?.(result);
  };

  return {
    get: () => state,
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(ticket) {
      generation += 1;
      running = null;
      clearSlow();
      lastRequest = null;
      state = { ...CLOSED, ticket, loading: true };
      set({});
      void loadAll(generation);
    },
    reload() {
      if (!state.ticket || state.starting) return;
      void loadAll(generation);
    },
    close() {
      generation += 1;
      running = null;
      clearSlow();
      lastRequest = null;
      state = CLOSED;
      set({});
    },
    setExtra: (text) => edit({ extra: text }),
    setPlacement: (placement) => edit({ placement }),
    setWorkspace(workspaceId) {
      const workspace = state.workspaces.find((each) => each.id === workspaceId);
      if (!workspace || workspaceId === state.workspaceId) return;
      edit({ workspaceId });
      loads += 1;
      void loadProviders(workspace, generation, loads);
    },
    setProvider(providerId) {
      const provider = state.providers.find((each) => each.id === providerId);
      if (provider) edit({ providerId, modelId: defaultModel(provider) });
    },
    setModel: (modelId) => edit({ modelId }),
    togglePrompt() {
      const { ticket } = state;
      if (!ticket) return;
      if (state.promptOpen) {
        set({ promptOpen: false });
        return;
      }
      set({ promptOpen: true });
      if (state.promptPhase === "ready" || state.promptPhase === "loading") return;
      const mine = generation;
      set({ promptPhase: "loading", promptError: null });
      void (async () => {
        let result: PromptResult;
        try {
          result = await deps.prompt(ticket.key);
        } catch (error) {
          result = { ok: false, reason: "jira", message: errorText(error) };
        }
        if (mine !== generation) return;
        if (result.ok) set({ promptPhase: "ready", promptText: result.prompt });
        else set({ promptPhase: "error", promptError: result.message });
      })();
    },
    openStarted() {
      const { started } = state;
      if (!started) return;
      generation += 1;
      state = CLOSED;
      set({});
      deps.onStarted({ agentId: started.agentId, workspaceId: started.workspaceId });
    },
    submit() {
      if (running) return running;
      const { ticket } = state;
      const workspace = selectedWorkspace(state);
      if (!ticket || startBlocker(state) !== null || !workspace) return Promise.resolve(null);
      const mine = generation;
      const request: Omit<StartRequest, "idempotencyKey"> = {
        key: ticket.key,
        extra: state.extra,
        placement:
          state.placement === "current"
            ? { kind: "current", workspaceId: workspace.id }
            : { kind: "worktree", projectId: workspace.projectId },
        provider: state.providerId as string,
        model: state.modelId as string,
      };
      // The same choices after a failure keep the key; any change takes a new one.
      const sig = signature(request);
      const idempotencyKey = lastRequest?.signature === sig ? lastRequest.key : deps.newKey();
      lastRequest = { signature: sig, key: idempotencyKey };
      set({ starting: true, slow: false, error: null });
      clearSlow();
      slowTimer = timers.setTimeout(() => {
        slowTimer = null;
        if (mine === generation && running) set({ slow: true });
      }, deps.slowMs ?? SLOW_START_MS);
      const attempt = (async (): Promise<StartResult | null> => {
        let result: StartResult;
        try {
          result = await deps.start({ ...request, idempotencyKey });
        } catch (error) {
          result = {
            ok: false,
            reason: "agent",
            message: `Could not reach Work's server: ${errorText(error)}`,
          };
        }
        if (mine !== generation) {
          finishStale(result);
          return result;
        }
        running = null;
        clearSlow();
        // The daemon refused the key or lost track of it: the next press takes a new one.
        if (!result.ok && result.freshKey) lastRequest = null;
        if (result.ok) {
          // Done: the next press, from this or another sheet, is a new agent with a new key.
          lastRequest = null;
          if (result.branch && result.requestedBranch) {
            set({
              starting: false,
              slow: false,
              started: {
                agentId: result.agentId,
                workspaceId: result.workspaceId,
                branch: result.branch,
                requestedBranch: result.requestedBranch,
              },
            });
          } else {
            generation += 1;
            state = CLOSED;
            set({});
            deps.onStarted({ agentId: result.agentId, workspaceId: result.workspaceId });
          }
        } else if (result.workspaceId) {
          // A worktree was made: point at it, so a retry starts the agent there and makes no
          // second worktree (with a new model, if you like).
          const from = selectedWorkspace(state);
          const worktree: WorkspaceOption = {
            id: result.workspaceId,
            name: result.branch ?? "New worktree",
            projectId: from?.projectId ?? "",
            projectName: from?.projectName ?? "",
            directory: from?.directory ?? "",
          };
          set({
            starting: false,
            slow: false,
            workspaces: [worktree, ...state.workspaces.filter((each) => each.id !== worktree.id)],
            workspaceId: worktree.id,
            placement: "current",
            error: { message: result.message, workspaceId: result.workspaceId },
          });
        } else {
          set({ starting: false, slow: false, error: { message: result.message } });
        }
        return result;
      })();
      running = attempt;
      return attempt;
    },
  };
}
