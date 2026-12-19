/** Every open workspace on every host as a row, drawn again only when something it shows changes. */
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgents,
  useWorkspaces,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { useEffect, useMemo, useState } from "react";

import {
  addCounts,
  agentCounts,
  isEmpty,
  isListed,
  rowOf,
  workspaceFacts,
  type Counts,
  type Row,
  type WorkspaceFacts,
} from "./model.ts";

/** A row, and what opens, archives and draws it. */
export interface OpenRow extends Row {
  ref: WorkspaceRef;
  projectRef: ProjectRef;
}

// The hooks give refs and group keys, not snapshots. The facts travel in the key, so a change in
// anything else about a workspace or an agent draws nothing.
const workspaceKey = (workspace: PluginWorkspaceSnapshot) =>
  JSON.stringify([workspaceFacts(workspace), workspace.project]);
const agentKey = (agent: PluginAgentSnapshot) => {
  const counts = agentCounts(agent);
  return isEmpty(counts) ? "" : JSON.stringify([agent.workspace.key, agent.id, counts]);
};

const WORKSPACES = { where: isListed, groupBy: workspaceKey };
const AGENTS = { where: (agent: PluginAgentSnapshot) => agentKey(agent) !== "", groupBy: agentKey };

export function useRows(): readonly OpenRow[] {
  const workspaces = useWorkspaces(WORKSPACES);
  const agents = useAgents(AGENTS);
  return useMemo(() => {
    const counts = new Map<string, Counts>();
    for (const { key } of agents) {
      const [workspace, , counted] = JSON.parse(key) as [string, string, Counts];
      const before = counts.get(workspace);
      counts.set(workspace, before ? addCounts(before, counted) : counted);
    }
    return workspaces.map(({ key, items }) => {
      const [facts, projectRef] = JSON.parse(key) as [WorkspaceFacts, ProjectRef];
      return { ...rowOf(facts, counts.get(facts.key)), ref: items[0]!, projectRef };
    });
  }, [workspaces, agents]);
}

/** The time, often enough for ages in minutes. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
