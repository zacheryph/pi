/**
 * A fake daemon for server tests: an agent list that a test drives (snapshot, upsert, remove)
 * and records of every list call, release and permission response. No Paseo runs.
 */
import type { PaseoAgentPermissionResponse } from "@getpaseo/client";

import type { AgentListObserver, WorkAgent, WorkPaseo, WorkPermissionRequest } from "./agents.ts";
import type { WorkspaceListObserver, WorkWorkspace } from "./workspaces.ts";

/** A workspace; `pullRequest` sets its `githubRuntime.pullRequest`. */
export function workspace(
  id: string,
  pullRequest?: Record<string, unknown> | null,
  extra: Partial<WorkWorkspace> = {},
): WorkWorkspace {
  return {
    id,
    name: `Workspace ${id}`,
    projectDisplayName: "repo",
    branch: `branch-${id}`,
    createdAt: "2026-12-10T10:00:00.000Z",
    archivingAt: null,
    ...(pullRequest === undefined ? {} : { githubRuntime: { pullRequest } }),
    ...extra,
  } as WorkWorkspace;
}

/** A pull request as a descriptor carries it: open, not a draft, nothing yet reviewed or run. */
export function pullRequest(number: number, extra: Record<string, unknown> = {}) {
  return {
    number,
    url: `https://github.com/acme/repo/pull/${number}`,
    title: `Change ${number}`,
    state: "open",
    baseRefName: "main",
    headRefName: `branch-${number}`,
    isMerged: false,
    repoOwner: "acme",
    repoName: "repo",
    ...extra,
  };
}

export function agent(id: string, extra: Partial<WorkAgent> = {}): WorkAgent {
  return {
    id,
    workspaceId: `ws-${id}`,
    title: `Agent ${id}`,
    provider: "claude",
    status: "running",
    updatedAt: "2026-12-11T10:00:00.000Z",
    pendingPermissions: [],
    ...extra,
  } as WorkAgent;
}

export function question(id: string, extra: Partial<WorkPermissionRequest> = {}) {
  return {
    id,
    provider: "spike-asker",
    name: "ask",
    kind: "question",
    title: "Two questions",
    input: {
      questions: [
        {
          question: "Which queue?",
          header: "Queue",
          options: [{ label: "worker", description: "The worker" }, { label: "dead-letter" }],
          multiSelect: false,
        },
        {
          question: "Which environments?",
          header: "Envs",
          options: [{ label: "dev" }, { label: "prod" }],
          multiSelect: true,
        },
      ],
    },
    ...extra,
  } as WorkPermissionRequest;
}

/** One page of `all`: `cursor` is the index to start at, and `pageSize` unset means everything. */
function pageOf<T>(
  all: readonly T[],
  page: { limit?: number; cursor?: string } | undefined,
  pageSize?: number,
) {
  const start = page?.cursor ? Number(page.cursor) : 0;
  const size = pageSize ?? all.length;
  const entries = all.slice(start, start + size);
  const end = start + entries.length;
  return {
    entries,
    pageInfo: { hasMore: end < all.length, nextCursor: end < all.length ? String(end) : null },
  };
}

export function fakePaseo(
  initial: WorkAgent[] = [],
  initialWorkspaces: WorkWorkspace[] = [],
  options: { pageSize?: number } = {},
) {
  let observer: AgentListObserver | null = null;
  let workspaceObserver: WorkspaceListObserver | null = null;
  let workspaces = initialWorkspaces;
  let failWorkspaces: Error | null = null;
  let failWorkspacesTimes: number | null = null;
  const calls = {
    list: 0,
    release: 0,
    subscribe: 0,
    workspaceList: 0,
    workspaceRelease: 0,
    agentPages: 0,
    workspacePages: 0,
  };
  const responses: Array<{
    agentId: string;
    requestId: string;
    response: PaseoAgentPermissionResponse;
  }> = [];
  let failList: Error | null = null;
  let failRespond: Error | null = null;
  let agents = initial;
  const api: WorkPaseo = {
    workspaces: {
      async list(request: {
        subscribe?: {};
        page?: { limit?: number; cursor?: string };
      }): Promise<any> {
        if (!request.subscribe) {
          calls.workspacePages += 1;
          return pageOf(workspaces, request.page, options.pageSize);
        }
        calls.workspaceList += 1;
        if (failWorkspaces) {
          const error = failWorkspaces;
          if (failWorkspacesTimes !== null && (failWorkspacesTimes -= 1) <= 0)
            failWorkspaces = null;
          throw error;
        }
        return {
          ...pageOf(workspaces, undefined, options.pageSize),
          subscription: {
            subscribe(next: WorkspaceListObserver) {
              workspaceObserver = next;
              return () => {
                if (workspaceObserver === next) workspaceObserver = null;
              };
            },
            async release() {
              calls.workspaceRelease += 1;
              workspaceObserver = null;
            },
          },
        };
      },
    },
    agents: {
      async list(request: {
        subscribe?: {};
        page?: { limit?: number; cursor?: string };
      }): Promise<any> {
        if (!request.subscribe) {
          calls.agentPages += 1;
          const page = pageOf(agents, request.page, options.pageSize);
          return { ...page, entries: page.entries.map((each) => ({ agent: each })) };
        }
        calls.list += 1;
        if (failList) throw failList;
        const first = pageOf(agents, undefined, options.pageSize);
        return {
          ...first,
          entries: first.entries.map((each) => ({ agent: each })),
          subscription: {
            subscribe(next: AgentListObserver) {
              calls.subscribe += 1;
              observer = next;
              return () => {
                if (observer === next) observer = null;
              };
            },
            async release() {
              calls.release += 1;
              observer = null;
            },
          },
        };
      },
      ref: (agentId) => ({
        async respondToPermission({ requestId, response }) {
          if (failRespond) throw failRespond;
          responses.push({ agentId, requestId, response });
        },
      }),
    },
  };
  return {
    api,
    calls,
    responses,
    subscribed: () => observer !== null,
    failList(error: Error | null) {
      failList = error;
    },
    /** Fail the workspace list's start, `times` times (always when not given). */
    failWorkspaces(error: Error | null, times?: number) {
      failWorkspaces = error;
      failWorkspacesTimes = times ?? null;
    },
    snapshotWorkspaces(next: WorkWorkspace[]) {
      workspaces = next;
      workspaceObserver?.snapshot(pageOf(next, undefined, options.pageSize));
    },
    upsertWorkspace(next: WorkWorkspace) {
      workspaces = [...workspaces.filter((each) => each.id !== next.id), next];
      workspaceObserver?.update({
        type: "workspace_update",
        payload: { kind: "upsert", workspace: next },
      });
    },
    removeWorkspace(id: string) {
      workspaces = workspaces.filter((each) => each.id !== id);
      workspaceObserver?.update({ type: "workspace_update", payload: { kind: "remove", id } });
    },
    failRespond(error: Error | null) {
      failRespond = error;
    },
    snapshot(next: WorkAgent[]) {
      agents = next;
      const first = pageOf(next, undefined, options.pageSize);
      observer?.snapshot({ ...first, entries: first.entries.map((each) => ({ agent: each })) });
    },
    upsert(next: WorkAgent) {
      agents = [...agents.filter((each) => each.id !== next.id), next];
      observer?.update({ type: "agent_update", payload: { kind: "upsert", agent: next } });
    },
    remove(agentId: string) {
      agents = agents.filter((each) => each.id !== agentId);
      observer?.update({ type: "agent_update", payload: { kind: "remove", agentId } });
    },
  };
}
