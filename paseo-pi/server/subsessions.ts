/**
 * The bundle's subagents as Paseo subsessions (step 11b). Paseo shows a child session, opened
 * with its parent's id and the tool call that spawned it, in the "N subagents" chip above the
 * parent's composer, and opens its timeline from there.
 *
 * The extension lists the session's subagents (`subagents` on the channel, `pi/subagents.ts`).
 * For each one this opens a child session, follows the subagent's own Pi session file as Pi
 * appends to it and sends what it holds as the child's timeline, mapped as Pi's history is
 * (`history-mapper.ts`): the task it was given, its assistant text, reasoning and tool calls.
 * Pi writes a message once it is complete, so text arrives a message at a time, not as it
 * streams. A run is the child's turn: running while the subagent runs, then completed, failed or
 * canceled as its run ended. A subagent that is done closes its child; one waiting on open work
 * stays open. When it runs again (a message to it), its child opens again under the same id and
 * its timeline carries on where it stopped.
 *
 * A child's id is the subagent's own (`subagent:<agent>:<id>`), so reopening the parent lists
 * the same subagents again rather than new ones. A reopened parent replays its subagents before
 * it is announced (`provider.ts`), so Paseo files them with the parent's history and takes them
 * only when it rebuilds the parent's timeline, not on top of the copy it still holds.
 */
import { open as openFile, type FileHandle } from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

import type { ProviderEvent } from "@getpaseo/plugin/server/provider";

import type { ChannelSubagent } from "../shared/channel-protocol.js";
import type { AgentStreamEvent } from "./agent-types.js";
import { SessionEventMapper } from "./events.js";
import { piMessageMapper } from "./history-mapper.js";
import type { Logger } from "./logger.js";
import { entryMessage } from "./transcript.js";

/** How a subsession reads and follows a subagent's session file; tests pass their own. */
export interface TranscriptFiles {
  /** The file's bytes from `offset` to its end, or null while it does not exist. */
  read(path: string, offset: number): Promise<Uint8Array | null>;
  /** Call `changed` when the file may have grown or appeared. Returns the stop. */
  watch(path: string, changed: () => void): () => void;
}

export interface SubsessionsOptions {
  /** The parent's provider session id. */
  parentSessionId: string;
  /** What makes child ids unique and stable: Paseo's agent id, else the parent's session id. */
  scope: string;
  /** Where a subagent with no directory of its own runs: the parent's. */
  cwd: string;
  provider: string;
  emit(event: ProviderEvent): void;
  logger: Logger;
  files?: TranscriptFiles;
}

export interface Subsessions {
  /** Take the session's subagents as the extension listed them last. */
  update(agents: readonly ChannelSubagent[]): void;
  /** Resolves once what the lists so far had to read is sent. */
  settled(): Promise<void>;
  /** Stop following every subagent. Paseo closes the children with their parent. */
  close(): void;
}

/** What a child's open turn ends as, for each state that is not a run in progress. */
const ENDINGS: Record<
  Exclude<ChannelSubagent["state"], "queued" | "running">,
  { state: "completed" | "failed" | "canceled"; message?: string }
> = {
  completed: { state: "completed" },
  waiting: { state: "completed" },
  failed: { state: "failed", message: "The subagent failed" },
  stopped: { state: "canceled", message: "The subagent was stopped" },
  interrupted: { state: "canceled", message: "The subagent was interrupted" },
};

const isLive = (state: ChannelSubagent["state"]) => state === "queued" || state === "running";

interface Child {
  readonly sessionId: string;
  agent: ChannelSubagent;
  /** Paseo holds the child open: `session.opened` went, `session.closed` has not. */
  open: boolean;
  /** The child's turn while the subagent runs. */
  turn: string | null;
  runs: number;
  /** How far the file has been read, in bytes. */
  offset: number;
  /** The file it follows. */
  file?: string;
  stopWatching: (() => void) | null;
  /** Reads run one at a time; a change during one reads again after it. */
  reading: Promise<void> | null;
  again: boolean;
  readonly events: SessionEventMapper;
  readonly mapMessage: ReturnType<typeof piMessageMapper>;
}

export function createSubsessions(options: SubsessionsOptions): Subsessions {
  const { parentSessionId, scope, emit, logger } = options;
  const files = options.files ?? nodeTranscriptFiles(logger);
  const children = new Map<string, Child>();
  let closed = false;

  const childFor = (agent: ChannelSubagent): Child => {
    let child = children.get(agent.id);
    if (!child) {
      const sessionId = `subagent:${scope}:${agent.id}`;
      child = {
        sessionId,
        agent,
        open: false,
        turn: null,
        runs: 0,
        offset: 0,
        stopWatching: null,
        reading: null,
        again: false,
        events: new SessionEventMapper(sessionId),
        mapMessage: piMessageMapper(options.provider),
      };
      children.set(agent.id, child);
    }
    return child;
  };

  const openChild = (child: Child) => {
    if (child.open) return;
    child.open = true;
    const { agent } = child;
    emit({
      type: "session.opened",
      sessionId: child.sessionId,
      parentSessionId,
      ...(agent.toolCallId ? { toolCallId: agent.toolCallId } : {}),
      capabilities: [],
      restoration: "parent",
      title: agent.title,
      description: agent.agentType,
      cwd: agent.cwd ?? options.cwd,
    });
  };

  const startTurn = (child: Child) => {
    if (child.turn) return;
    child.runs += 1;
    child.turn = `${child.sessionId}:run:${child.runs}`;
    emit({
      type: "session.turn",
      sessionId: child.sessionId,
      turnId: child.turn,
      state: "started",
    });
  };

  /** End the child's turn as the subagent's run ended, and close it unless it waits on work. */
  const settle = (child: Child) => {
    const { state, error } = child.agent;
    if (isLive(state) || !child.open) return;
    // A waiting run already completed its work, but stopping it cancels the assignment it
    // kept open. Record that separately so Paseo keeps cancellation without rewriting work.
    if (!child.turn && (state === "stopped" || state === "interrupted")) startTurn(child);
    if (child.turn) {
      const ending = ENDINGS[state];
      const turnId = child.turn;
      child.turn = null;
      emit({
        type: "session.turn",
        sessionId: child.sessionId,
        turnId,
        state: ending.state,
        ...(ending.message ? { error: { message: error ?? ending.message } } : {}),
      });
    }
    if (state === "waiting") return;
    child.stopWatching?.();
    child.stopWatching = null;
    child.open = false;
    emit({ type: "session.closed", sessionId: child.sessionId });
  };

  /** Send what the file gained since the last read as the child's timeline. */
  const readFile = async (child: Child) => {
    const file = child.file;
    if (!file) return;
    const bytes = await files.read(file, child.offset);
    if (!bytes || closed || child.file !== file) return;
    // Only whole lines: Pi may be writing the last one.
    const end = bytes.lastIndexOf(0x0a);
    if (end < 0) return;
    child.offset += end + 1;
    const lines = Buffer.from(bytes.buffer, bytes.byteOffset, end).toString("utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      let events: AgentStreamEvent[];
      try {
        const message = entryMessage(JSON.parse(line));
        if (!message) continue;
        events = await child.mapMessage(message);
      } catch (error) {
        logger.warn({ err: error, file }, "Personal Pi skipped a subagent transcript line");
        continue;
      }
      if (closed || !child.open) return;
      for (const event of events) for (const mapped of child.events.map(event)) emit(mapped);
    }
  };

  /** Read the file now, or again once the read in progress ends; then settle the child. */
  const refresh = (child: Child): Promise<void> => {
    if (child.reading) {
      child.again = true;
      return child.reading;
    }
    child.reading = (async () => {
      do {
        child.again = false;
        try {
          await readFile(child);
        } catch (error) {
          logger.warn({ err: error, file: child.file }, "Personal Pi could not read a subagent");
        }
      } while (child.again && !closed);
      child.reading = null;
      if (!closed) settle(child);
    })();
    return child.reading;
  };

  const follow = (child: Child) => {
    const file = child.agent.file;
    if (file && file !== child.file) {
      // A new file (never expected, but a resume could move it): start it from the top.
      child.stopWatching?.();
      child.stopWatching = null;
      child.file = file;
      child.offset = 0;
    }
    if (!child.file) return;
    const watching = child.open && (isLive(child.agent.state) || child.agent.state === "waiting");
    if (watching && !child.stopWatching) {
      child.stopWatching = files.watch(child.file, () => {
        if (!closed) void refresh(child);
      });
    }
  };

  return {
    update(agents) {
      if (closed) return;
      const listed = new Set<string>();
      for (const agent of agents) {
        listed.add(agent.id);
        const child = childFor(agent);
        child.agent = agent;
        // Paseo takes the spawning call only as the child opens: a new subagent that has neither
        // it nor a session yet waits for the next list. Its session starts after its call is
        // known, and a service's spawn, which has no call, opens with its session.
        const unplaced = !agent.toolCallId && !agent.file;
        if (child.runs === 0 && !child.open && isLive(agent.state) && unplaced) continue;
        // A known child that is done stays closed until its subagent runs again.
        if (child.runs === 0 || isLive(agent.state)) openChild(child);
        if (!child.open) continue;
        // A subagent first seen done (a reopened parent) still gets a run, around its replay.
        if (isLive(agent.state) || child.runs === 0) startTurn(child);
        follow(child);
        // Catch up with the file, then end the run as the subagent's ended.
        void refresh(child);
      }
      // A subagent no longer listed (another branch, another session) is closed as it stands.
      for (const [id, child] of children) {
        if (listed.has(id)) continue;
        children.delete(id);
        child.stopWatching?.();
        child.stopWatching = null;
        if (!child.open) continue;
        child.open = false;
        if (child.turn) {
          emit({
            type: "session.turn",
            sessionId: child.sessionId,
            turnId: child.turn,
            state: "canceled",
            error: { message: "The subagent is not on this session's branch" },
          });
        }
        emit({ type: "session.closed", sessionId: child.sessionId });
      }
    },
    async settled() {
      for (;;) {
        const reads = [...children.values()].flatMap((child) => child.reading ?? []);
        if (reads.length === 0) return;
        await Promise.all(reads);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      for (const child of children.values()) child.stopWatching?.();
      children.clear();
    },
  };
}

/**
 * Files on this machine: the provider runs beside Pi, as it does for Pi's own session file. A
 * file is watched where it is, or in its directory until it appears.
 */
export function nodeTranscriptFiles(logger: Logger): TranscriptFiles {
  return {
    async read(path, offset) {
      let handle: FileHandle;
      try {
        handle = await openFile(path, "r");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      try {
        const { size } = await handle.stat();
        if (size <= offset) return new Uint8Array();
        const buffer = Buffer.alloc(size - offset);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    watch(path, changed) {
      let watcher: FSWatcher | null = null;
      let stopped = false;
      const name = basename(path);
      const watchFile = () => {
        try {
          watcher = watch(path, { persistent: false }, () => changed());
          watcher.on("error", () => undefined);
          return true;
        } catch {
          return false;
        }
      };
      if (!watchFile()) {
        try {
          // Pi writes a session file once it holds a message: wait for it in its directory.
          watcher = watch(dirname(path), { persistent: false }, (_event, file) => {
            if (stopped || (file !== null && file !== name)) return;
            const directory = watcher;
            if (watchFile()) directory?.close();
            changed();
          });
          watcher.on("error", () => undefined);
        } catch (error) {
          logger.warn({ err: error, path }, "Personal Pi cannot follow a subagent's session file");
        }
      }
      // It may have appeared, or grown, before the watch began.
      changed();
      return () => {
        stopped = true;
        watcher?.close();
        watcher = null;
      };
    },
  };
}
