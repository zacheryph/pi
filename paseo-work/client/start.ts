/**
 * The launch sheet behind **Start agent**: which ticket, where the agent runs (a workspace you
 * have, or a new worktree of its project), which provider and model, and your own text. Plain
 * functions with no React, so tests drive them with fakes.
 *
 * - The Work screen belongs to no workspace, so the sheet offers a picker that starts on the one
 *   with the most recent activity (as **Sign in to Jira** does); a new worktree is cut from the
 *   picked workspace's project.
 * - Providers and models are those the daemon offers for the picked workspace's directory. The
 *   first ready provider and its default model are chosen until you choose.
 * - The press holds one idempotency key. Pressing again while a start is running joins it, and
 *   after a failure pressing with the same choices reuses the key, so a worktree that was made
 *   is reused instead of made twice. Any change, or a success, takes a new key.
 */
import type { JiraTicket } from "../shared/jira.ts";
import { branchName, type StartResult } from "../shared/start.ts";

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
  /** A fresh idempotency key. */
  newKey(): string;
}

export type Placement = "current" | "worktree";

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
  /** The last start's failure: its message, and a worktree it made before failing. */
  error: { message: string; workspaceId?: string } | null;
}

/** A fresh idempotency key for one press of Start. */
export function newIdempotencyKey(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const id =
    crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `work-${id}`;
}

export const NO_WORKSPACES = "Open a workspace first: an agent needs one to run in.";
export const NO_PROVIDERS = "No provider is ready for this workspace.";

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
  error: null,
};

/** The model a provider starts on: its default, else its first. */
export function defaultModel(provider: ProviderOption | undefined): string | null {
  return (provider?.models.find((model) => model.isDefault) ?? provider?.models[0])?.id ?? null;
}

/** The branch a new worktree for this ticket gets, for the sheet to show. */
export function branchPreview(ticket: JiraTicket): string {
  return branchName(ticket.key, ticket.summary);
}

export function selectedWorkspace(state: StartSheetState): WorkspaceOption | undefined {
  return state.workspaces.find((workspace) => workspace.id === state.workspaceId);
}

/** Whether Start can be pressed, and why not. */
export function startBlocker(state: StartSheetState): string | null {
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
  close(): void;
  setExtra(text: string): void;
  setPlacement(placement: Placement): void;
  setWorkspace(workspaceId: string): void;
  setProvider(providerId: string): void;
  setModel(modelId: string): void;
  /** Start the agent. Resolves with the outcome; a press while one is running joins it. */
  submit(): Promise<StartResult | null>;
}

export function createStartSheet(deps: StartDeps): StartSheet {
  let state = CLOSED;
  const listeners = new Set<() => void>();
  /** Bumped by open and close, so an old read or start never touches a newer sheet. */
  let generation = 0;
  let running: Promise<StartResult | null> | null = null;
  let lastRequest: { signature: string; key: string } | null = null;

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

  const loadProviders = async (workspace: WorkspaceOption, mine: number) => {
    set({ loading: true, loadError: null, providers: [], providerId: null, modelId: null });
    try {
      const providers = await deps.providers(workspace.directory);
      if (mine !== generation) return;
      const provider = providers[0];
      set({
        loading: false,
        providers,
        providerId: provider?.id ?? null,
        modelId: defaultModel(provider),
        loadError: provider ? null : NO_PROVIDERS,
      });
    } catch (error) {
      if (mine === generation) set({ loading: false, loadError: errorText(error) });
    }
  };

  const signature = (request: Omit<StartRequest, "idempotencyKey">) => JSON.stringify(request);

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
      const mine = generation;
      running = null;
      lastRequest = null;
      state = { ...CLOSED, ticket, loading: true };
      set({});
      void (async () => {
        try {
          const workspaces = await deps.workspaces();
          if (mine !== generation) return;
          const workspace = workspaces[0];
          if (!workspace) {
            set({ loading: false, workspaces, loadError: NO_WORKSPACES });
            return;
          }
          set({ workspaces, workspaceId: workspace.id });
          await loadProviders(workspace, mine);
        } catch (error) {
          if (mine === generation) set({ loading: false, loadError: errorText(error) });
        }
      })();
    },
    close() {
      generation += 1;
      running = null;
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
      void loadProviders(workspace, generation);
    },
    setProvider(providerId) {
      const provider = state.providers.find((each) => each.id === providerId);
      if (provider) edit({ providerId, modelId: defaultModel(provider) });
    },
    setModel: (modelId) => edit({ modelId }),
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
      // The same choices after a failure keep the key: the worktree it made is reused.
      const sig = signature(request);
      const idempotencyKey = lastRequest?.signature === sig ? lastRequest.key : deps.newKey();
      lastRequest = { signature: sig, key: idempotencyKey };
      set({ starting: true, error: null });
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
        if (mine !== generation) return result;
        if (result.ok) {
          // Done: the next press, from this or another sheet, is a new agent with a new key.
          lastRequest = null;
          running = null;
          set({ starting: false });
        } else {
          running = null;
          set({
            starting: false,
            error: {
              message: result.message,
              ...(result.workspaceId ? { workspaceId: result.workspaceId } : {}),
            },
          });
        }
        return result;
      })();
      running = attempt;
      return attempt;
    },
  };
}
