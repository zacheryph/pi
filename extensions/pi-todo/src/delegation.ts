import { errorText } from "#foundations/errors";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { treeService } from "#session-state";
import { children, node } from "#session-tree";
import { cloneTodoActivity, type TodoActivity, type TodoTaskActivity } from "#src/activity";
import type { TodoRequest, TodoTaskPatch } from "#src/actions";
import type { ArchivedTask, TodoArchive } from "#src/archive";
import {
  agentLabel,
  claimHolders,
  handoffConflict,
  MAX_OUTCOME,
  readTodoHandoff,
  type TodoClaim,
  type TodoClaims,
  type TodoClaimScope,
  type TodoClaimsEntry,
  type TodoHandoff,
} from "#src/claims";
import { cloneTodoState, type TodoDetails, type TodoState, TodoValidationError } from "#src/state";

/** Session-tree service name. */
export const BROKER_NAME = "todo:broker";
/** A reservation made in `tool_call` stops guarding its keys after this long without a child. */
const RESERVATION_MS = 15 * 60_000;

/** The tasks a subagent may see: its claim (`assigned`) or the whole plan (`ledger`). */
export interface DelegatedView {
  state: TodoState;
  activity: Map<string, TodoTaskActivity>;
  scope: TodoClaimScope;
  /** Keys this subagent holds. */
  keys: string[];
  /** Archived tasks the subagent could see, so its notes tell archiving from deletion. */
  archived?: ArchivedTask[];
}

/** What a parent's pi-todo offers its subagents' pi-todo (see pi-session-tree). */
export interface TodoBroker {
  version: 1;
  /** The live claim for `agent`, if it has one. */
  claim(agent: string): { keys: string[]; scope: TodoClaimScope } | undefined;
  view(agent: string): DelegatedView;
  /** Apply a child's write to the parent's plan; throws when it is not allowed. */
  mutate(agent: string, request: TodoRequest): DelegatedView;
}

export function delegatedView(
  state: TodoState,
  activity: TodoActivity,
  claim: TodoClaim,
  archive: TodoArchive = new Map(),
): DelegatedView {
  const present = new Set(state.tasks.map((task) => task.key));
  const keys = claim.keys.filter((key) => present.has(key));
  const visible = claim.scope === "ledger" ? undefined : new Set(keys);
  const scoped = cloneTodoState({
    ...state,
    tasks: visible ? state.tasks.filter((task) => visible.has(task.key)) : state.tasks,
  });
  return {
    state: scoped,
    activity: new Map(
      [...cloneTodoActivity(activity)].filter(([key]) => !visible || visible.has(key)),
    ),
    scope: claim.scope,
    keys,
    archived: [...archive.values()]
      .filter((task) => claim.scope === "ledger" || claim.keys.includes(task.key))
      .map((task) => ({ ...task })),
  };
}

export interface DelegatedWrite {
  /** The write to apply to the parent's plan; absent when nothing changes. */
  request?: TodoRequest;
  /** Keys the write creates; they join the claim. */
  newKeys: string[];
}

const PREREQUISITE_FIELDS = new Set(["key", "dependsOn"]);

/**
 * Check a subagent's write against its claim and turn it into a write on the
 * parent's plan. Only the parent completes tasks; children report outcomes while
 * their tasks stay unfinished. New keys join the claim; with a
 * `ledger` claim (and `childPrerequisites`), an unclaimed task may gain
 * prerequisites, each recorded as a flagged message. `baseRevision` is checked
 * per touched key against `lastChange`, so siblings' writes do not make it stale.
 */
/** Only the main session sets a task waiting on the user; a subagent asks its parent. */
export const waitingInSubagent = (key: string) =>
  new TodoValidationError(
    `task ${key}: only the main session may set a task waiting on the user. Ask your parent instead: report what you need from the user in your result or a message on the task.`,
  );

export function checkDelegatedRequest(
  state: TodoState,
  claim: TodoClaim,
  request: TodoRequest,
  options: { childPrerequisites: boolean; lastChange: ReadonlyMap<string, number> },
): DelegatedWrite {
  const held = new Set(claim.keys);
  const byKey = new Map(state.tasks.map((task) => [task.key, task]));
  const notYours = (key: string) =>
    new TodoValidationError(
      `task ${key} is not assigned to you` +
        (claim.scope === "ledger" && options.childPrerequisites
          ? "; you may only add prerequisites to it (dependsOn, keeping the existing ones)"
          : ""),
    );
  const checkStale = (keys: readonly string[]) => {
    if (request.baseRevision === undefined) return;
    for (const key of keys) {
      const changed = options.lastChange.get(key) ?? 0;
      if (changed > request.baseRevision) {
        throw new TodoValidationError(
          `stale todo revision: task ${key} changed at revision ${changed}, after ${request.baseRevision}`,
        );
      }
    }
  };
  const { baseRevision: _baseRevision, ...forwarded } = request;
  switch (request.action) {
    case "replace":
      throw new TodoValidationError(
        "replace is not available for delegated tasks; use upsert or remove",
      );
    case "clear": {
      if (request.scope !== "completed")
        throw new TodoValidationError(
          "delegated tasks can only clear completed tasks (scope: completed)",
        );
      // Same rule as a whole-plan completed clear: keep prerequisites of unfinished tasks.
      const needed = new Set(
        state.tasks
          .filter((task) => task.status !== "completed")
          .flatMap((task) => task.dependsOn ?? []),
      );
      const keys = claim.keys.filter(
        (key) => byKey.get(key)?.status === "completed" && !needed.has(key),
      );
      checkStale(keys);
      return keys.length ? { request: { action: "remove", keys }, newKeys: [] } : { newKeys: [] };
    }
    case "remove": {
      const keys = (request.keys ?? []).map((key) => key.trim());
      for (const key of keys) {
        const task = byKey.get(key);
        if (!task) continue;
        if (!held.has(key)) throw notYours(key);
        if (task.status !== "completed")
          throw new TodoValidationError(
            `task ${key} is unfinished; only the parent may remove it before acceptance`,
          );
      }
      checkStale(keys);
      return { request: forwarded, newKeys: [] };
    }
    case "upsert": {
      const newKeys: string[] = [];
      const tasks: TodoTaskPatch[] = [];
      for (const patch of request.tasks ?? []) {
        const key = patch.key.trim();
        const existing = byKey.get(key);
        if (patch.status === "waiting") throw waitingInSubagent(key);
        if (!existing || held.has(key)) {
          if (patch.status === "completed")
            throw new TodoValidationError(
              `task ${key} can only be completed by the parent; leave it in_progress and report the outcome in message`,
            );
        }
        if (!existing) {
          newKeys.push(key);
          tasks.push(patch);
          continue;
        }
        if (held.has(key)) {
          tasks.push(patch);
          continue;
        }
        const fields = Object.keys(patch).filter(
          (field) => patch[field as keyof TodoTaskPatch] !== undefined,
        );
        const before = existing.dependsOn ?? [];
        const after = patch.dependsOn ?? [];
        const keepsEdges = before.every((dependency) => after.includes(dependency));
        if (
          claim.scope !== "ledger" ||
          !options.childPrerequisites ||
          !fields.every((field) => PREREQUISITE_FIELDS.has(field)) ||
          patch.dependsOn === undefined ||
          !keepsEdges
        ) {
          throw notYours(key);
        }
        const added = after.filter((dependency) => !before.includes(dependency));
        if (!added.length) continue;
        tasks.push({
          key,
          dependsOn: after,
          message: `Prerequisite${added.length === 1 ? "" : "s"} added by a subagent: ${added.join(", ")}`,
        });
      }
      checkStale(tasks.map((patch) => patch.key.trim()).filter((key) => byKey.has(key)));
      return tasks.length ? { request: { ...forwarded, tasks }, newKeys } : { newKeys: [] };
    }
    default:
      throw new TodoValidationError(`unknown action: ${String(request.action)}`);
  }
}

/** What the delegation wiring needs from the extension. */
export interface DelegationHost {
  now(): number;
  state(): TodoState;
  activity(): TodoActivity;
  /** Completed tasks moved off the list. */
  archive(): TodoArchive;
  claims(): TodoClaims;
  config(): { childPrerequisites: boolean };
  /** Journal and apply a claims entry. */
  journalClaims(entry: TodoClaimsEntry): void;
  /** The extension's own write path, attributed to `agent` when set. */
  mutate(request: TodoRequest, agent?: string): TodoDetails;
}

/** A child session's link to the parent plan it works in. */
export interface Delegated {
  agent: string;
  scope: TodoClaimScope;
}

/**
 * Parent side: veto bad `handoff.todo` before a spawn, bind claims as children
 * are created, release them as agents end, and offer the broker. Child side:
 * find this session's claim and route the todo tool to the parent's broker.
 *
 * A claim belongs to an agent, not to the session it runs in. pi-subagent keeps
 * agents across a reload or restart of the parent and reopens those that still
 * wait on work, so a start of the parent keeps the claims it replays and, once
 * every extension has started, releases only those whose agent did not come
 * back (`reconcile`).
 */
export function createTodoDelegation(pi: ExtensionAPI, host: DelegationHost) {
  const pending = new Map<string, { handoff: TodoHandoff; at: number }>();
  /** Last claim of each ended agent, for a resume. */
  const ended = new Map<string, TodoClaim>();
  /** Plan revision at which each key last changed, for per-key stale checks. */
  const lastChange = new Map<string, number>();
  let delegated: Delegated | undefined;
  /** Claims replayed at a start are kept until `reconcile` has seen which agents came back. */
  let unreconciled = false;

  /**
   * This session's link to its parent's plan. Looked up again while there is none: a parent that
   * restarts reopens its waiting subagents before its own pi-todo offers the broker, so the first
   * look at the child's `session_start` can find nothing.
   */
  const resolveDelegated = (): Delegated | undefined => {
    if (delegated) return delegated;
    const agent = tree.node()?.agentId;
    if (!agent) return undefined;
    const claim = tree.parent((parentBroker) => parentBroker.claim(agent));
    if (claim.ok && claim.value) delegated = { agent, scope: claim.value.scope };
    return delegated;
  };

  const held = (exceptCall?: string): Map<string, string> => {
    const holders = new Map(
      [...claimHolders(host.claims(), host.state())].map(([key, agent]) => [
        key,
        agentLabel(agent),
      ]),
    );
    for (const [id, reservation] of pending) {
      if (id === exceptCall || host.now() - reservation.at > RESERVATION_MS) continue;
      for (const key of reservation.handoff.keys)
        if (!holders.has(key)) holders.set(key, "a subagent being started");
    }
    return holders;
  };

  const release = (agent: string, outcome: string) => {
    const claim = host.claims().get(agent);
    if (!claim) return;
    const inProgress = new Set(
      host
        .state()
        .tasks.filter((task) => task.status === "in_progress")
        .map((task) => task.key),
    );
    const open = claim.keys.filter((key) => inProgress.has(key));
    if (open.length) {
      try {
        host.mutate(
          {
            action: "upsert",
            tasks: open.map((key) => ({
              key,
              message: `${agentLabel(agent)} ended (${outcome}) with this task in progress`,
            })),
          },
          agent,
        );
      } catch {
        /* the release below still happens */
      }
    }
    ended.set(agent, claim);
    // The outcome rides on the release, so a task's links show how its agent ended after a replay.
    const said = outcome.trim().slice(0, MAX_OUTCOME);
    host.journalClaims({
      op: "release",
      agent,
      at: host.now(),
      ...(said ? { outcome: said } : {}),
    });
  };

  const broker: TodoBroker = {
    version: 1,
    claim(agent) {
      const claim = host.claims().get(agent);
      return claim ? { keys: [...claim.keys], scope: claim.scope } : undefined;
    },
    view(agent) {
      const claim = host.claims().get(agent);
      if (!claim) throw new TodoValidationError("no tasks are assigned to you any more");
      return delegatedView(host.state(), host.activity(), claim, host.archive());
    },
    mutate(agent, request) {
      const claim = host.claims().get(agent);
      if (!claim) throw new TodoValidationError("no tasks are assigned to you any more");
      if (request.action !== "list") {
        const write = checkDelegatedRequest(host.state(), claim, request, {
          childPrerequisites: host.config().childPrerequisites,
          lastChange,
        });
        if (write.request) host.mutate(write.request, agent);
        const present = new Set(host.state().tasks.map((task) => task.key));
        const created = write.newKeys.filter((key) => present.has(key));
        if (created.length) {
          host.journalClaims({
            op: "claim",
            agent,
            session: claim.session,
            scope: claim.scope,
            keys: created,
            at: host.now(),
          });
        }
      }
      return broker.view(agent);
    },
  };
  // Offered on session_start, withdrawn on session_shutdown; links this session's subagents.
  const tree = treeService<TodoBroker>(pi, BROKER_NAME, broker);

  pi.events.on("subagent:session:prepare", (data) => {
    const event = (data ?? {}) as {
      handoff?: unknown;
      requireTools?: (names: readonly string[]) => void;
    };
    const handoff = readTodoHandoff(event.handoff);
    if (!resolveDelegated() && handoff && typeof handoff !== "string")
      event.requireTools?.(["todo_list", "todo_upsert"]);
  });

  pi.on("tool_call", (event) => {
    if (event.toolName !== "subagent_start") return undefined;
    const handoff = readTodoHandoff((event.input as Record<string, unknown> | undefined)?.handoff);
    if (handoff === undefined) return undefined;
    if (typeof handoff === "string") return { block: true, reason: handoff };
    if (resolveDelegated()) {
      return {
        block: true,
        reason:
          "These tasks belong to your parent session; handing them on to another subagent is not supported yet.",
      };
    }
    const conflict = handoffConflict(handoff, host.state(), held(event.toolCallId));
    if (conflict) return { block: true, reason: `Cannot hand off todo tasks: ${conflict}` };
    pending.set(event.toolCallId, { handoff, at: host.now() });
    return undefined;
  });
  pi.on("tool_result", (event) => {
    if (event.isError) pending.delete(event.toolCallId);
  });

  pi.events.on("subagent:session:created", (data) => {
    const raw = (data ?? {}) as Record<string, unknown>;
    const agent = typeof raw.agentId === "string" ? raw.agentId : undefined;
    const session = typeof raw.sessionId === "string" ? raw.sessionId : undefined;
    const toolCallId = typeof raw.toolCallId === "string" ? raw.toolCallId : undefined;
    const handoff = readTodoHandoff(raw.handoff);
    if (!(toolCallId && pending.delete(toolCallId)) && handoff && typeof handoff !== "string") {
      // No reservation under this call id: free the one made for the same keys.
      const same = [...pending].find(
        ([, reservation]) => reservation.handoff.keys.join("\n") === handoff.keys.join("\n"),
      );
      if (same) pending.delete(same[0]);
    }
    if (resolveDelegated() || !agent || !session || !handoff || typeof handoff === "string") return;
    // Re-check now: the plan or other claims may have changed since tool_call.
    const holders = held();
    const byKey = new Map(host.state().tasks.map((task) => [task.key, task]));
    const keys = handoff.keys.filter(
      (key) => byKey.has(key) && byKey.get(key)!.status !== "completed" && !holders.has(key),
    );
    if (keys.length)
      host.journalClaims({
        op: "claim",
        agent,
        session,
        scope: handoff.scope,
        keys,
        at: host.now(),
      });
  });
  const agentOf = (data: unknown) => {
    const raw = (data ?? {}) as Record<string, unknown>;
    return typeof raw.id === "string"
      ? raw.id
      : typeof raw.agentId === "string"
        ? raw.agentId
        : undefined;
  };
  const statusOf = (data: unknown) => {
    const status = (data as { status?: unknown } | undefined)?.status;
    return typeof status === "string" ? status : "completed";
  };
  pi.events.on("subagent:completed", (data) => {
    const agent = agentOf(data);
    if (agent) release(agent, statusOf(data));
  });
  pi.events.on("subagent:failed", (data) => {
    const agent = agentOf(data);
    if (agent) release(agent, "failed");
  });
  pi.events.on("subagent:resumed", (data) => {
    const agent = agentOf(data);
    if (agent) release(agent, statusOf(data));
  });
  pi.events.on("subagent:session:disposed", (data) => {
    // `kept`: the session went with this one's shutdown, and the agent may be reopened.
    if ((data as { kept?: unknown } | undefined)?.kept === true) return;
    const agent = agentOf(data);
    if (agent) release(agent, "ended");
  });
  pi.events.on("subagent:resuming", (data) => {
    const agent = agentOf(data);
    const last = agent ? ended.get(agent) : undefined;
    if (!agent || !last || host.claims().has(agent)) return;
    const holders = held();
    const present = new Set(host.state().tasks.map((task) => task.key));
    const keys = last.keys.filter((key) => present.has(key) && !holders.has(key));
    if (keys.length)
      host.journalClaims({
        op: "claim",
        agent,
        session: last.session,
        scope: last.scope,
        keys,
        at: host.now(),
      });
  });

  /** Call the parent's broker; its refusals and absence become tool errors here. */
  const remote = <R>(fn: (broker: TodoBroker) => R): R => {
    const result = tree.parent(fn);
    if (result.ok) return result.value;
    if (result.reason === "missing")
      throw new TodoValidationError("the parent session's task list is not available");
    throw new TodoValidationError(errorText(result.error));
  };

  return {
    /** Whether this session is a subagent: it has a parent session. */
    hasParent(): boolean {
      return tree.node()?.parent !== undefined;
    },
    /**
     * Look for this session's own claim in its parent (start, resume, reload, /tree).
     *
     * `keep`: this is a start of the same session (startup, resume or reload), whose agents
     * pi-subagent may bring back, so the replayed claims stay until `reconcile`. Otherwise the
     * branch changed under them (`/tree`) or they belong to another session (a fork), and a
     * claim cannot safely carry over even if the child session still exists.
     */
    start(replayedClaims: TodoClaims, keep = false) {
      pending.clear();
      lastChange.clear();
      unreconciled = keep;
      if (!keep) {
        // Snapshot the keys before release publishes journal changes to listeners.
        const previousAgents = [...replayedClaims.keys()];
        for (const agent of previousAgents) release(agent, "session ended");
      }
      // An agent from another branch must not reclaim keys on a later resume.
      ended.clear();
      delegated = undefined;
      resolveDelegated();
    },
    /**
     * Every extension has started, so pi-subagent has reopened the agents that go on. Release the
     * claims of the others: an agent whose run the restart cut short, or whose work was lost with
     * it, holds no session now. It is remembered, so `subagent_send` gives it its tasks back.
     */
    reconcile() {
      if (!unreconciled) return;
      unreconciled = false;
      const self = tree.sessionId();
      const live = new Set(
        (self === undefined ? [] : children(self)).map((child) => node(child)?.agentId),
      );
      // Copied: a release replaces the claims.
      for (const agent of Array.from(host.claims().keys()))
        if (!live.has(agent)) release(agent, "interrupted by a restart");
    },
    stop() {
      delegated = undefined;
      unreconciled = false;
      pending.clear();
    },
    /** Record which keys a change touched, for per-key stale checks. */
    changed(details: TodoDetails) {
      for (const key of [
        ...details.change.added,
        ...details.change.updated,
        ...details.change.removed,
        ...(details.change.archived ?? []),
      ])
        lastChange.set(key, details.revision);
    },
    delegated: resolveDelegated,
    view: () => remote((parentBroker) => parentBroker.view(delegated!.agent)),
    mutate: (request: TodoRequest) =>
      remote((parentBroker) => parentBroker.mutate(delegated!.agent, request)),
  };
}

export type TodoDelegation = ReturnType<typeof createTodoDelegation>;
