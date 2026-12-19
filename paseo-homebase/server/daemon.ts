/**
 * The daemon this plugin runs in, for what the plugin SDK does not offer: listing, restoring and
 * undoing archived workspaces, finding their agents' sessions, and registering a project. It is Paseo's own client, loaded from
 * the host's installation so it always matches the daemon, on a connection that lasts one call.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

interface Page {
  limit: number;
  cursor?: string;
}
interface Paged<Entry> {
  entries: Entry[];
  pageInfo: { nextCursor: string | null };
}

/** The part of Paseo's `DaemonClient` used here. */
export interface Daemon {
  getLastServerInfoMessage(): { serverId?: string } | null;
  listArchivedWorkspaces(options: { limit: number }): Promise<{
    workspaces: { workspaceId: string; name: string; projectName: string; archivedAt: string }[];
    hasMore: boolean;
  }>;
  undoWorkspaceArchive(workspaceId: string): Promise<void>;
  restoreWorkspace(workspaceId: string): Promise<void>;
  /** Open agents, or with a filter those of one workspace, archived ones too. */
  fetchAgents(options: {
    filter?: { workspaceId: string; includeArchived: boolean };
    page: Page;
  }): Promise<Paged<{ agent: { cwd: string; persistence: unknown } }>>;
  fetchWorkspaces(options: { page: Page }): Promise<Paged<{ workspaceDirectory: string }>>;
  /** Null unless the workspace is open. */
  fetchWorkspace(workspaceId: string): Promise<unknown>;
  addProject(cwd: string): Promise<{
    project: { projectId: string; projectCustomName?: string | null } | null;
    error: string | null;
  }>;
  renameProject(projectId: string, name: string | null): Promise<unknown>;
}

/** Runs one piece of work on a connection of its own. */
export type WithDaemon = <T>(work: (daemon: Daemon) => Promise<T>) => Promise<T>;

const CONNECT_TIMEOUT_MS = 10_000;

export const withDaemon: WithDaemon = async (work) => {
  const entry = process.argv[1];
  if (!entry) throw new Error("Paseo's own modules are not available to this plugin");
  const require = createRequire(entry);
  // Not literal imports: these come from the host, never from the plugin.
  const load = (name: string) => import(pathToFileURL(require.resolve(name)).href);
  const [client, control, ws] = await Promise.all([
    load("@getpaseo/client/internal/daemon-client"),
    load("@getpaseo/server/daemon-control"),
    load("ws"),
  ]);
  const home: string = process.env.PASEO_HOME || control.resolvePaseoHome(process.env);
  const listen: string | undefined = (await control.readDaemonInstance(home))?.listen?.trim();
  if (!listen) throw new Error("Paseo's daemon address is not available");
  const socketPath = /^(unix:\/\/|\/)/.test(listen) ? listen.replace(/^unix:\/\//, "") : undefined;
  const WebSocket = ws.default ?? ws.WebSocket;
  const daemon: Daemon & { connect(): Promise<void>; close(): Promise<void> } =
    new client.DaemonClient({
      url: socketPath ? `ws+unix://${socketPath}:/ws` : `ws://${listen}/ws`,
      clientId: "cid_homebase",
      clientType: "cli",
      localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: false },
      webSocketFactory: (
        url: string,
        config?: { headers?: Record<string, string>; protocols?: string[] },
      ) =>
        new WebSocket(url, config?.protocols, {
          headers: config?.headers,
          ...(socketPath ? { socketPath } : {}),
        }),
    });
  try {
    await daemon.connect();
    return await work(daemon);
  } finally {
    await daemon.close().catch(() => undefined);
  }
};
