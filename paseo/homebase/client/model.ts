/**
 * The rows of the sidebar, worked out from Paseo's workspaces and agents and from the counts and
 * requests Personal Pi keeps in each agent's metadata (`counts.<name>`, `attention.<name>`).
 * Plain functions with no React, so tests run them directly; `sidebar.tsx` draws the result.
 *
 * Metadata is untrusted JSON: a key this cannot read counts as nothing.
 */
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";

import type { Sort } from "../shared/settings.ts";

/** What a workspace is doing, from what needs the user most to what needs them least. */
export type State = "failed" | "needs-you" | "working" | "waiting" | "unread" | "idle";

export const STATE_TEXT: Record<State, string> = {
  failed: "Failed",
  "needs-you": "Needs you",
  working: "Working",
  waiting: "Waiting on background work",
  unread: "Finished, not read yet",
  idle: "Finished",
};

/** The parts of a workspace a row shows. */
export interface WorkspaceFacts {
  /** Unique across hosts. */
  key: string;
  id: string;
  host: string;
  title: string;
  project: string;
  directory: string;
  indicator: PluginWorkspaceSnapshot["indicator"];
  /** When it last started, stopped or was prompted, epoch milliseconds. */
  at: number;
}

type WorkspaceSource = Pick<
  PluginWorkspaceSnapshot,
  | "ref"
  | "id"
  | "hostId"
  | "title"
  | "name"
  | "projectDisplayName"
  | "directory"
  | "indicator"
  | "createdAt"
  | "lastPromptAt"
  | "statusEnteredAt"
  | "background"
  | "archivingAt"
>;

export const isListed = (workspace: Pick<WorkspaceSource, "background" | "archivingAt">) =>
  !workspace.background && !workspace.archivingAt;

const timeOf = (value: string | null) => (value && Date.parse(value)) || 0;

export const workspaceFacts = (workspace: WorkspaceSource): WorkspaceFacts => ({
  key: workspace.ref.key,
  id: workspace.id,
  host: workspace.hostId,
  title: workspace.title || workspace.name,
  project: workspace.projectDisplayName ?? "",
  directory: workspace.directory,
  indicator: workspace.indicator,
  at: Math.max(
    timeOf(workspace.createdAt),
    timeOf(workspace.lastPromptAt),
    timeOf(workspace.statusEnteredAt),
  ),
});

/** What the badges count. */
export interface Counts {
  /** Questions and tasks waiting for the user. */
  questions: number;
  openPrs: number;
  /** Pull requests that wait for the user. */
  owedPrs: number;
  subagents: number;
  jobs: number;
  worktrees: number;
  tasks: number;
  tasksDone: number;
}

export const NO_COUNTS: Counts = {
  questions: 0,
  openPrs: 0,
  owedPrs: 0,
  subagents: 0,
  jobs: 0,
  worktrees: 0,
  tasks: 0,
  tasksDone: 0,
};

const KEYS = Object.keys(NO_COUNTS) as (keyof Counts)[];

type AgentSource = Pick<PluginAgentSnapshot, "status" | "backgroundWork" | "metadata">;

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const numberOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** What one agent counts. */
export function agentCounts(agent: AgentSource): Counts {
  const metadata = recordOf(agent.metadata);
  const entry = (name: string) => {
    const value = recordOf(metadata[`counts.${name}`]);
    return value.version === 1 ? value : {};
  };
  // What only lasts as long as the agent's process is over once it stopped.
  const alive = agent.status !== "closed" && agent.status !== "error";
  const count = (name: string, key: string) => numberOf(recordOf(entry(name).counts)[key]);
  const live = (name: string, key: string) =>
    alive ? numberOf(recordOf(entry(name).live)[key]) : 0;

  let owedPrs = 0;
  let owed = 0;
  for (const [key, value] of Object.entries(metadata)) {
    if (!key.startsWith("attention.")) continue;
    const { version, items, total } = recordOf(value);
    if (version !== 1 || !Array.isArray(items)) continue;
    const asks = Math.max(items.length, numberOf(total));
    if (key === "attention.git") owedPrs += asks;
    else owed += asks;
  }
  return {
    questions: owed + live("ask", "questions"),
    openPrs: count("git", "prs-open"),
    owedPrs,
    subagents:
      live("subagent", "running") + live("subagent", "queued") + live("subagent", "waiting"),
    // Paseo's own number and pi-job's are of the same work.
    jobs: alive
      ? Math.max(
          numberOf(agent.backgroundWork.count),
          live("job", "running") + live("job", "watching"),
        )
      : 0,
    worktrees: Math.max(0, count("git", "worktrees") - count("git", "missing")),
    tasks: count("todo", "total"),
    tasksDone: count("todo", "completed"),
  };
}

export const addCounts = (a: Counts, b: Counts): Counts =>
  Object.fromEntries(KEYS.map((key) => [key, a[key] + b[key]])) as unknown as Counts;

export const isEmpty = (counts: Counts) => KEYS.every((key) => counts[key] === 0);

export interface Row extends WorkspaceFacts {
  state: State;
  counts: Counts;
}

function stateOf({ indicator }: WorkspaceFacts, counts: Counts): State {
  if (indicator === "failed") return "failed";
  if (indicator === "needs_input" || counts.questions || counts.owedPrs) return "needs-you";
  if (indicator === "running") return "working";
  if (indicator === "waiting") return "waiting";
  return indicator === "attention" ? "unread" : "idle";
}

export function rowOf(workspace: WorkspaceFacts, counted: Counts = NO_COUNTS): Row {
  const state = stateOf(workspace, counted);
  // Paseo knows an agent waits for an answer before its metadata says how many.
  const asks = workspace.indicator === "needs_input" && !counted.questions;
  return { ...workspace, state, counts: asks ? { ...counted, questions: 1 } : counted };
}

const RANK: Record<State, number> = {
  failed: 0,
  "needs-you": 0,
  working: 1,
  waiting: 1,
  unread: 2,
  idle: 2,
};

/** By attention: what needs the user, what is working, what finished; the newest first in each. */
export function sortRows<T extends Row>(rows: readonly T[], sort: Sort): T[] {
  return [...rows].sort(
    (a, b) =>
      (sort === "attention" ? RANK[a.state] - RANK[b.state] : 0) ||
      b.at - a.at ||
      a.title.localeCompare(b.title) ||
      a.key.localeCompare(b.key),
  );
}

export type Tone = "muted" | "need" | "run";

export interface Badge {
  id: string;
  /** A Lucide icon. */
  icon: string;
  text: string;
  /** What it says, for a screen reader. */
  label: string;
  tone: Tone;
}

export const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The badges line; empty when there is nothing to count. */
export function badgesOf(counts: Counts): Badge[] {
  const { questions, openPrs, owedPrs, subagents, jobs, worktrees, tasks, tasksDone } = counts;
  const prs = Math.max(openPrs, owedPrs);
  const badges: [count: number, badge: Badge][] = [
    [
      questions,
      {
        id: "questions",
        icon: "MessageCircleQuestion",
        text: `${questions}`,
        label: `${plural(questions, "question")} for you`,
        tone: "need",
      },
    ],
    [
      prs,
      {
        id: "prs",
        icon: "GitPullRequest",
        text: `${prs}`,
        label: `${plural(prs, "open pull request")}${owedPrs ? `, ${owedPrs} waiting for you` : ""}`,
        tone: owedPrs ? "need" : "muted",
      },
    ],
    [
      subagents,
      {
        id: "subagents",
        icon: "Bot",
        text: `${subagents}`,
        label: `${plural(subagents, "subagent")} working`,
        tone: "run",
      },
    ],
    [
      jobs,
      {
        id: "jobs",
        icon: "SquareTerminal",
        text: `${jobs}`,
        label: `${plural(jobs, "background job")} running`,
        tone: "run",
      },
    ],
    [
      worktrees,
      {
        id: "worktrees",
        icon: "FolderGit2",
        text: `${worktrees}`,
        label: plural(worktrees, "worktree"),
        tone: "muted",
      },
    ],
    [
      tasks,
      {
        id: "tasks",
        icon: "SquareCheck",
        text: `${tasksDone}/${tasks}`,
        label: `${tasksDone} of ${plural(tasks, "task")} done`,
        tone: "muted",
      },
    ],
  ];
  return badges.filter(([count]) => count > 0).map(([, badge]) => badge);
}

/** What archiving the workspace would stop, as a sentence; undefined when nothing is running. */
export function stopsText({ indicator, counts }: Row): string | undefined {
  const running = [
    ...(counts.subagents ? [plural(counts.subagents, "subagent")] : []),
    ...(counts.jobs ? [plural(counts.jobs, "background job")] : []),
  ];
  if (running.length) {
    const several = counts.subagents + counts.jobs > 1;
    return `${running.join(" and ")} ${several ? "are" : "is"} still running. Archiving stops ${several ? "them" : "it"}.`;
  }
  if (indicator === "running" || indicator === "waiting")
    return "The agent is still working. Archiving stops it.";
  if (indicator === "needs_input") return "The agent waits for your answer. Archiving stops it.";
  return undefined;
}

const MINUTE = 60_000;

/** `now`, `12m`, `3h`, `2d`, `5w` */
export function ageText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / MINUTE);
  if (!at) return "";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  const days = Math.floor(minutes / (60 * 24));
  return days < 14 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

/** The rows whose directory is this one or inside it, on one host. */
export const rowsIn = <T extends Row>(rows: readonly T[], host: string, directory: string) =>
  rows.filter(
    (row) =>
      row.host === host &&
      (row.directory === directory || row.directory.startsWith(`${directory}/`)),
  );
