/**
 * The link index as a live feed: `shared/links.ts` run over the agent feed, the workspace feed
 * and what Work knows of Jira, and told again whenever one of them changes. `work.links` serves
 * its state.
 *
 * It never makes Work read Jira: the tickets it uses are whatever the Jira service already
 * holds (read while a Work screen is open), and it hears the service through `listen`, which is
 * not a reason to read. The settings are read once, lazily, for `projectKeys` and `enabled`;
 * with Jira switched off nothing links, since there is no Tickets section to open.
 */
import type { JiraService } from "./jira/service.ts";
import {
  buildLinks,
  metadataProjects,
  NO_LINKS,
  projectOf,
  type LinkState,
} from "../shared/links.ts";
import type { AgentFeed } from "./agents.ts";
import { prState } from "../shared/pull-requests.ts";
import { activityOf, listedPullRequest } from "./sources/workspace-prs.ts";
import type { WorkspaceFeed } from "./workspaces.ts";

export interface LinkFeed {
  /** The state as it stands: the same object until something changes. */
  state(): LinkState;
  /**
   * Read the settings the index depends on (once); call it when the first client subscribes.
   * Nothing is linked before they are in.
   */
  start(): void;
  /** Hear each change. Returns the unsubscribe. */
  listen(listener: (state: LinkState) => void): () => void;
  /** Stop listening to the feeds. */
  close(): void;
}

export type LinkJira = Pick<JiraService, "state" | "settings" | "ready" | "listen">;

export function createLinkFeed(options: {
  feed: AgentFeed;
  workspaces: WorkspaceFeed;
  jira: LinkJira;
  onError?: (error: unknown) => void;
}): LinkFeed {
  const { feed, workspaces, jira } = options;
  let state: LinkState = NO_LINKS;
  let json = JSON.stringify(state);
  let closed = false;
  /** The settings are in: before that `jira.settings()` is the defaults, which say Jira is on. */
  let loaded = false;
  const listeners = new Set<(state: LinkState) => void>();

  const compute = (): LinkState => {
    // Until the real settings are read nothing links, so a user with Jira off sees no link at
    // startup that the defaults would have made.
    if (!loaded) return NO_LINKS;
    const settings = jira.settings();
    if (!settings.enabled) return NO_LINKS;
    const agents = [...feed.agents().values()];
    const known = new Set<string>(settings.projectKeys.map((key) => key.toUpperCase()));
    for (const entry of jira.state().tickets) known.add(projectOf(entry.ticket.key));
    for (const project of metadataProjects(agents)) known.add(project);
    return buildLinks({
      agents: agents.map((agent) => ({
        id: agent.id,
        title: agent.title ?? "",
        workspaceId: agent.workspaceId ?? "",
        status: agent.status,
        metadata: agent.metadata,
      })),
      workspaces: [...workspaces.workspaces().values()].map((workspace) => {
        const pr = listedPullRequest(workspace);
        const state = pr && prState(pr);
        return {
          id: workspace.id,
          branch: workspace.branch,
          activityAt: activityOf(workspace),
          pr:
            pr && state
              ? {
                  number: pr.number,
                  state,
                  url: pr.url,
                  title: pr.title,
                  headBranch: pr.headRefName,
                }
              : null,
        };
      }),
      known,
    });
  };
  const update = () => {
    if (closed) return;
    let next: LinkState;
    try {
      next = compute();
    } catch (error) {
      options.onError?.(error);
      return;
    }
    const nextJson = JSON.stringify(next);
    if (nextJson === json) return;
    state = next;
    json = nextJson;
    for (const listener of Array.from(listeners)) {
      try {
        listener(state);
      } catch (error) {
        options.onError?.(error);
      }
    }
  };

  const offs = [feed.listen(update), workspaces.listen(update), jira.listen(update)];
  let started = false;

  return {
    state: () => state,
    start() {
      // The settings (`projectKeys`, `enabled`) are read once, with the first subscriber and no
      // read of Jira.
      if (started) return;
      started = true;
      void jira.ready().then(
        () => {
          loaded = true;
          update();
        },
        (error: unknown) => options.onError?.(error),
      );
    },
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close() {
      closed = true;
      for (const off of offs) off();
      listeners.clear();
    },
  };
}
