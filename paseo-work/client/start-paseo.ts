/**
 * What the launch sheet reads from the daemon, through a narrow slice of the plugin's `paseo`
 * API so tests use a fake: the workspaces to run in (most recent activity first) and, for one
 * workspace's directory, the ready providers with their selectable models.
 */
import type { ModelOption, ProviderOption, WorkspaceOption } from "./start.ts";

/** The part of `PluginPaseoApi` this reads. */
export interface StartPaseo {
  workspaces: {
    list(options: {
      sort: { key: "activity_at"; direction: "desc" }[];
      page: { limit: number };
    }): Promise<{
      entries: readonly {
        id: string;
        name?: string | null;
        projectId: string;
        projectDisplayName?: string | null;
        workspaceDirectory?: string | null;
        projectRootPath?: string | null;
        archivingAt?: string | null;
      }[];
    }>;
  };
  providers: {
    waitForReady(options: { cwd: string; timeoutMs: number }): Promise<{
      entries: readonly {
        provider: string;
        label?: string | null;
        enabled?: boolean;
        status?: string;
      }[];
    }>;
    listModels(
      provider: string,
      options: { cwd: string },
    ): Promise<{
      error?: string | null;
      models?: readonly {
        id: string;
        label: string;
        isDefault?: boolean;
        isSelectable?: boolean;
      }[];
    }>;
  };
}

/** How many workspaces the picker offers. */
export const WORKSPACE_LIMIT = 30;

export async function listWorkspaceOptions(paseo: StartPaseo): Promise<WorkspaceOption[]> {
  const { entries } = await paseo.workspaces.list({
    sort: [{ key: "activity_at", direction: "desc" }],
    page: { limit: WORKSPACE_LIMIT },
  });
  const options: WorkspaceOption[] = [];
  for (const entry of entries) {
    const directory = entry.workspaceDirectory ?? entry.projectRootPath;
    if (entry.archivingAt || !directory) continue;
    options.push({
      id: entry.id,
      name: entry.name || entry.id,
      projectId: entry.projectId,
      projectName: entry.projectDisplayName || entry.name || entry.projectId,
      directory,
    });
  }
  return options;
}

export async function listProviderOptions(
  paseo: StartPaseo,
  directory: string,
): Promise<ProviderOption[]> {
  const snapshot = await paseo.providers.waitForReady({ cwd: directory, timeoutMs: 5_000 });
  const ready = snapshot.entries.filter(
    (entry) => entry.enabled !== false && entry.status === "ready",
  );
  const providers = await Promise.all(
    ready.map(async (entry): Promise<ProviderOption | null> => {
      try {
        const result = await paseo.providers.listModels(entry.provider, { cwd: directory });
        if (result.error) return null;
        const models: ModelOption[] = (result.models ?? [])
          .filter((model) => model.isSelectable !== false)
          .map((model) => ({
            id: model.id,
            label: model.label || model.id,
            isDefault: model.isDefault === true,
          }));
        return models.length
          ? { id: entry.provider, label: entry.label || entry.provider, models }
          : null;
      } catch {
        // One provider that cannot list models is left out; the others still work.
        return null;
      }
    }),
  );
  return providers.filter((provider): provider is ProviderOption => provider !== null);
}
