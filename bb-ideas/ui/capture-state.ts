// Whether the capture form is open, and for which project. The two capture
// commands and the page's button open it; the app overlay renders it. One
// instance lives in the app factory's closure, never in module scope.
import type { PluginCommandRegistration } from "@get-bb/plugin-sdk/app";

export interface CaptureRequest {
  /** The project to prefill, or null for none. */
  projectId: string | null;
  /** Bumped on every open, so reopening remounts a fresh form. */
  seq: number;
}

export interface CaptureState {
  get: () => CaptureRequest | null;
  open: (projectId: string | null) => void;
  close: () => void;
  subscribe: (listener: () => void) => () => void;
}

export function captureState(): CaptureState {
  let current: CaptureRequest | null = null;
  let seq = 0;
  const listeners = new Set<() => void>();
  const set = (next: CaptureRequest | null) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    open: (projectId) => set({ projectId, seq: ++seq }),
    close: () => set(null),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The palette commands: Mod+I captures for the project in view (none on pages
 * without one, such as the New thread screen), Mod+Shift+I always without one.
 */
export function captureCommands(state: CaptureState): PluginCommandRegistration[] {
  return [
    {
      id: "new-idea",
      title: "Ideas: New Idea for This Project",
      defaultShortcut: { key: "i", mod: true },
      run: ({ projectId }) => state.open(projectId),
    },
    {
      id: "new-idea-no-project",
      title: "Ideas: New Idea Without a Project",
      defaultShortcut: { key: "i", mod: true, shift: true },
      run: () => state.open(null),
    },
  ];
}
