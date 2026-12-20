/**
 * The extension's half of step 11b: the subagents the session started, as the provider needs
 * them to open each one as a Paseo subsession (`server/subsessions.ts`).
 *
 * Everything comes from the session's own branch, which is what pi-subagent rebuilds its roster
 * from too, so a reload, a resume or a reopened agent lists the same subagents:
 *
 * - pi-subagent's `subagent:record` entries (version 2): each agent's id, profile, description,
 *   status, how its last run ended and its own session file (`outputFile`);
 * - the `subagent_start` tool results, whose `details.agentId` names the call that spawned each
 *   agent. While the session runs, `subagent:session:created` on the bus names it first.
 *
 * pi-subagent announces its views (`subagent.*`) after each record it appends, and its lifecycle
 * on the bus; any of them makes the list be read again after `delayMs`, and sent only when it
 * changed.
 */
import type { ActionBus } from "pi-surface/actions";
import { onViewChanged } from "pi-surface/views";

import {
  MAX_CHANNEL_SUBAGENTS,
  MAX_SUBAGENT_TEXT_LENGTH,
  type ChannelSubagent,
  type SubagentState,
  type SubagentsMessage,
} from "../shared/channel-protocol.js";
import { VIEW_DELAY_MS, type ViewTimers } from "./views.js";

/** pi-subagent's record entry and the one version of it this reads. */
export const SUBAGENT_RECORD_ENTRY = "subagent:record";
const SUBAGENT_RECORD_VERSION = 2;
/** pi-subagent's spawn tool, whose result details carry the new agent's id. */
const START_TOOL = "subagent_start";
/** Fires on the parent's bus as a child session opens, with the spawning tool call. */
const CHILD_SESSION_CREATED = "subagent:session:created";
/** pi-subagent's lifecycle channels: any of them can mean an agent's record changed. */
const LIFECYCLE = [
  CHILD_SESSION_CREATED,
  "subagent:session:disposed",
  "subagent:created",
  "subagent:started",
  "subagent:completed",
  "subagent:failed",
  "subagent:queued",
  "subagent:resuming",
  "subagent:resumed",
  "subagent:waiting",
];

export interface SubagentSenderOptions {
  bus: ActionBus;
  /** This session's id: only its own children's spawns are read off the bus. */
  sessionId: string;
  /** The session's branch, as Pi's `sessionManager.getBranch()` returns it. */
  branch(): readonly unknown[];
  send(message: SubagentsMessage): void;
  delayMs?: number;
  timers?: ViewTimers;
}

export interface SubagentSender {
  /** Stop listening and drop a pending send. Idempotent. */
  dispose(): void;
}

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function bounded(value: string): string {
  if (value.length <= MAX_SUBAGENT_TEXT_LENGTH) return value;
  let cut = value.slice(0, MAX_SUBAGENT_TEXT_LENGTH - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** An agent's state from its record: queued, running, or how its last run left it. */
function stateOf(record: Fields): SubagentState {
  if (record.status === "queued") return "queued";
  if (record.status === "running") return "running";
  if (Array.isArray(record.waitingOn) && record.waitingOn.length > 0) return "waiting";
  switch (record.outcome) {
    case "error":
      return "failed";
    case "stopped":
      return "stopped";
    case "interrupted":
      return "interrupted";
    default:
      // `completed`, and `turn-limit`: the run ended with what it had.
      return "completed";
  }
}

/**
 * The subagents a branch started, oldest first, the newest `MAX_CHANNEL_SUBAGENTS` of them;
 * `spawns` adds tool call ids the branch does not hold yet.
 */
export function subagentsOf(
  branch: readonly unknown[],
  spawns: ReadonlyMap<string, string> = new Map(),
): ChannelSubagent[] {
  const records = new Map<string, Fields>();
  const calls = new Map<string, string>(spawns);
  for (const entry of branch) {
    if (!isRecord(entry)) continue;
    if (entry.type === "custom" && entry.customType === SUBAGENT_RECORD_ENTRY) {
      const data = entry.data;
      if (isRecord(data) && data.version === SUBAGENT_RECORD_VERSION && text(data.id)) {
        // The latest record of an agent wins; it keeps its place from its first.
        records.set(data.id as string, data);
      }
      continue;
    }
    const message = entry.type === "message" && isRecord(entry.message) ? entry.message : null;
    if (message?.role !== "toolResult" || message.toolName !== START_TOOL) continue;
    const agentId = isRecord(message.details) ? text(message.details.agentId) : undefined;
    const callId = text(message.toolCallId);
    if (agentId && callId) calls.set(agentId, callId);
  }
  return [...records.values()].slice(-MAX_CHANNEL_SUBAGENTS).map((record) => {
    const id = record.id as string;
    const state = stateOf(record);
    const toolCallId = calls.get(id);
    const file = text(record.outputFile);
    const cwd = text(record.cwd);
    const error = state === "failed" ? text(record.error) : undefined;
    return {
      id,
      agentType: text(record.type) ?? "subagent",
      title: bounded(text(record.description) ?? id),
      state,
      ...(toolCallId ? { toolCallId } : {}),
      ...(file ? { file } : {}),
      ...(cwd ? { cwd } : {}),
      ...(error ? { error: bounded(error) } : {}),
    };
  });
}

const globalTimers: ViewTimers = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms);
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Send the session's subagents now, then again whenever they change, until
 * disposed. Call it once the provider has accepted the connection.
 */
export function sendSubagents(options: SubagentSenderOptions): SubagentSender {
  const { bus, send, sessionId } = options;
  const delayMs = options.delayMs ?? VIEW_DELAY_MS;
  const timers = options.timers ?? globalTimers;
  // Spawning calls heard on the bus before their results reach the branch.
  const spawns = new Map<string, string>();
  let sent: string | undefined;
  let pending: unknown;
  let disposed = false;

  const sendNow = () => {
    if (disposed) return;
    const agents = subagentsOf(options.branch(), spawns);
    const key = JSON.stringify(agents);
    if (key === sent) return;
    sent = key;
    send({ type: "subagents", agents });
  };
  const changed = () => {
    if (disposed || pending !== undefined) return;
    pending = timers.setTimeout(() => {
      pending = undefined;
      try {
        sendNow();
      } catch {
        // A session Pi has retired throws; nobody is left to tell.
      }
    }, delayMs);
  };

  const offs = [
    onViewChanged(bus, (id) => {
      if (id.startsWith("subagent.")) changed();
    }),
    ...LIFECYCLE.map((channel) =>
      bus.on(channel, (data) => {
        if (channel === CHILD_SESSION_CREATED && isRecord(data)) {
          const agentId = text(data.agentId);
          const callId = text(data.toolCallId);
          if (data.parentSessionId === sessionId && agentId && callId) spawns.set(agentId, callId);
        }
        changed();
      }),
    ),
  ];
  sendNow();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pending !== undefined) timers.clearTimeout(pending);
      for (const off of offs) {
        try {
          off();
        } catch {
          // Unsubscribing from a bus Pi has retired has nothing left to remove.
        }
      }
    },
  };
}
