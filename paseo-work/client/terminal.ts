/**
 * Opening a Paseo terminal that runs a command, for **Sign in to Jira**. A terminal belongs to a
 * workspace and Work's screen belongs to none, so it opens in the workspace with the most recent
 * activity (the one the user was last in); the terminal's working directory is that workspace's.
 * Then the terminal's tab is opened in the workspace (`paseo/terminal`) and the workspace is
 * shown; if the tab cannot be opened, the login still runs and the screen says where. Plain functions over a narrow slice of the plugin's `paseo` API, so tests use a fake.
 */
import type { SignInTerminal } from "./sign-in.ts";

/** The part of `PluginPaseoApi` this reads and writes. */
export interface TerminalPaseo {
  workspaces: {
    list(options: {
      sort: { key: "activity_at"; direction: "desc" }[];
      page: { limit: number };
    }): Promise<{
      entries: readonly { id: string; name?: string | null; archivingAt?: string | null }[];
    }>;
  };
  terminals: {
    create(options: {
      workspaceId: string;
      name: string;
      command: string;
      args: string[];
    }): Promise<{ id: string }>;
    list(options: { workspaceId: string }): Promise<{ entries: readonly { id: string }[] }>;
  };
}

/** How the terminal's tab is brought in front of the user. */
export interface TerminalSurface {
  openTerminal(workspaceId: string, terminalId: string): void;
}

/** The name the terminal's tab carries. */
export const SIGN_IN_TERMINAL_NAME = "Sign in to Jira";

export const NO_WORKSPACE = "Open a workspace first: a terminal needs one to run in.";

/**
 * A launcher for `SignInDeps.launch`: it opens the terminal, shows it and reports whether it is
 * still there. Throws with a message the screen can show.
 */
export function createTerminalLauncher(paseo: TerminalPaseo, surface: TerminalSurface) {
  return async function launch(command: readonly string[]): Promise<SignInTerminal> {
    const [program, ...args] = command;
    if (!program) throw new Error("The server named no command to sign in with.");
    const { entries } = await paseo.workspaces.list({
      sort: [{ key: "activity_at", direction: "desc" }],
      page: { limit: 10 },
    });
    const workspace = entries.find((entry) => !entry.archivingAt);
    if (!workspace) throw new Error(NO_WORKSPACE);
    const terminal = await paseo.terminals.create({
      workspaceId: workspace.id,
      name: SIGN_IN_TERMINAL_NAME,
      command: program,
      args,
    });
    // The login already runs, so a tab that cannot be shown must not fail the sign-in: the wait
    // still starts, and the screen says where the terminal is.
    let hiddenIn: string | undefined;
    try {
      surface.openTerminal(workspace.id, terminal.id);
    } catch {
      hiddenIn = workspace.name || "the workspace you used last";
    }
    return {
      ...(hiddenIn ? { hiddenIn } : {}),
      async isOpen() {
        const { entries: open } = await paseo.terminals.list({ workspaceId: workspace.id });
        return open.some((entry) => entry.id === terminal.id);
      },
    };
  };
}
