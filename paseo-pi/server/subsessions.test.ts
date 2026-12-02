import { mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderEvent } from "@getpaseo/plugin/server/provider";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelSubagent } from "../shared/channel-protocol.js";
import { createSubsessions, nodeTranscriptFiles, type TranscriptFiles } from "./subsessions.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} } as never;

/** A subagent's session file, line by line, as Pi appends it. */
const header = { type: "session", version: 3, id: "child", timestamp: "t", cwd: "/repo" };
let entryId = 0;
const entry = (message: unknown) => ({
  type: "message",
  id: `e${++entryId}`,
  parentId: entryId > 1 ? `e${entryId - 1}` : null,
  timestamp: "t",
  message,
});
const task = entry({ role: "user", content: [{ type: "text", text: "Find every retry" }] });
const call = entry({
  role: "assistant",
  content: [
    { type: "text", text: "Listing the files." },
    { type: "toolCall", id: "call-ls", name: "bash", arguments: { command: "ls" } },
  ],
});
const result = entry({
  role: "toolResult",
  toolCallId: "call-ls",
  toolName: "bash",
  content: [{ type: "text", text: "README.md" }],
  isError: false,
});
const reply = entry({ role: "assistant", content: [{ type: "text", text: "Two call sites." }] });
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

/** Files in memory: the test appends, and fires the watch itself. */
function memoryFiles() {
  const contents = new Map<string, string>();
  const watchers = new Map<string, () => void>();
  const files: TranscriptFiles = {
    async read(path, offset) {
      const text = contents.get(path);
      return text === undefined ? null : Buffer.from(text).subarray(offset);
    },
    watch(path, changed) {
      watchers.set(path, changed);
      changed();
      return () => watchers.delete(path);
    },
  };
  return {
    files,
    watching: (path: string) => watchers.has(path),
    append(path: string, text: string) {
      contents.set(path, (contents.get(path) ?? "") + text);
      watchers.get(path)?.();
    },
  };
}

const agent = (state: ChannelSubagent["state"], fields: Partial<ChannelSubagent> = {}) => ({
  id: "a1",
  agentType: "Explore",
  title: "Find every retry call site",
  state,
  toolCallId: "spawn-1",
  file: "/s/a1.jsonl",
  ...fields,
});

function start(files: TranscriptFiles) {
  const events: ProviderEvent[] = [];
  const subsessions = createSubsessions({
    parentSessionId: "parent",
    scope: "agent-7",
    cwd: "/repo",
    provider: "personal-pi",
    emit: (event) => events.push(event),
    logger: silent,
    files,
  });
  /** What happened, one short line per event. */
  const summary = () =>
    events.map((event) => {
      switch (event.type) {
        case "session.opened":
          return `opened ${event.sessionId} < ${event.parentSessionId} @${event.toolCallId}`;
        case "session.turn":
          return `turn ${event.state}${event.error ? ` (${event.error.message})` : ""}`;
        case "timeline.item": {
          const { item } = event;
          if (item.type === "tool_call") return `tool ${item.name} ${item.status}`;
          return `${item.type} ${"text" in item ? item.text : ""}`.trim();
        }
        default:
          return event.type;
      }
    });
  return { events, subsessions, summary };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("subsessions", () => {
  it("opens a child for a running subagent and streams its file as it grows", async () => {
    const memory = memoryFiles();
    const { subsessions, summary, events } = start(memory.files);
    subsessions.update([agent("running")]);
    await settled();
    expect(summary()).toEqual(["opened subagent:agent-7:a1 < parent @spawn-1", "turn started"]);
    expect(events[0]).toMatchObject({
      restoration: "parent",
      title: "Find every retry call site",
      description: "Explore",
      cwd: "/repo",
    });

    memory.append("/s/a1.jsonl", line(header) + line(task));
    await settled();
    // Half a line waits for the rest.
    const text = line(call);
    memory.append("/s/a1.jsonl", text.slice(0, 20));
    await settled();
    memory.append("/s/a1.jsonl", text.slice(20) + line(result));
    await vi.waitFor(() => expect(summary()).toHaveLength(6));
    expect(summary().slice(2)).toEqual([
      "user_message Find every retry",
      "assistant_message Listing the files.",
      "tool bash running",
      "tool bash completed",
    ]);
    // Every child event is the child's.
    expect(events.every((event) => !("sessionId" in event) || event.sessionId !== "parent")).toBe(
      true,
    );
  });

  it("ends the run and closes the child when the subagent is done, after its last lines", async () => {
    const memory = memoryFiles();
    const { subsessions, summary } = start(memory.files);
    memory.append("/s/a1.jsonl", line(header) + line(task));
    subsessions.update([agent("running")]);
    await settled();
    memory.append("/s/a1.jsonl", line(reply));
    // The record says done before the watch has fired for the last line.
    subsessions.update([agent("completed")]);
    await vi.waitFor(() => expect(summary().at(-1)).toBe("session.closed"));
    expect(summary()).toEqual([
      "opened subagent:agent-7:a1 < parent @spawn-1",
      "turn started",
      "user_message Find every retry",
      "assistant_message Two call sites.",
      "turn completed",
      "session.closed",
    ]);
    expect(memory.watching("/s/a1.jsonl")).toBe(false);
    // The same list again changes nothing.
    subsessions.update([agent("completed")]);
    await settled();
    expect(summary()).toHaveLength(6);
  });

  it("reports a failed or stopped run as Paseo's failed or canceled turn", async () => {
    for (const [state, expected] of [
      ["failed", "turn failed (model refused)"],
      ["stopped", "turn canceled (The subagent was stopped)"],
      ["interrupted", "turn canceled (The subagent was interrupted)"],
    ] as const) {
      const { subsessions, summary } = start(memoryFiles().files);
      subsessions.update([agent("running")]);
      subsessions.update([
        agent(state, state === "failed" ? { error: "model refused" } : { error: undefined }),
      ]);
      await vi.waitFor(() => expect(summary().at(-1)).toBe("session.closed"));
      expect(summary().at(-2)).toBe(expected);
    }
  });

  it("keeps a waiting subagent open, and runs it again under the same child", async () => {
    const memory = memoryFiles();
    const { subsessions, summary } = start(memory.files);
    memory.append("/s/a1.jsonl", line(header) + line(task));
    subsessions.update([agent("running")]);
    subsessions.update([agent("waiting")]);
    await settled();
    expect(summary().at(-1)).toBe("turn completed");
    expect(memory.watching("/s/a1.jsonl")).toBe(true);
    subsessions.update([agent("running")]);
    memory.append("/s/a1.jsonl", line(reply));
    subsessions.update([agent("completed")]);
    await vi.waitFor(() => expect(summary().at(-1)).toBe("session.closed"));
    expect(summary().slice(3)).toEqual([
      "turn completed",
      "turn started",
      "assistant_message Two call sites.",
      "turn completed",
      "session.closed",
    ]);

    // A message to the finished agent runs it again: the same child opens, and its timeline goes
    // on from where it stopped.
    subsessions.update([agent("running")]);
    memory.append(
      "/s/a1.jsonl",
      line(entry({ role: "assistant", content: [{ type: "text", text: "Again." }] })),
    );
    subsessions.update([agent("completed")]);
    await vi.waitFor(() => expect(summary().at(-1)).toBe("session.closed"));
    expect(summary().slice(8)).toEqual([
      "opened subagent:agent-7:a1 < parent @spawn-1",
      "turn started",
      "assistant_message Again.",
      "turn completed",
      "session.closed",
    ]);
  });

  it.each(["stopped", "interrupted"] as const)(
    "records cancellation when a waiting assignment is %s without rewriting its completed work",
    async (state) => {
      const { subsessions, summary, events } = start(memoryFiles().files);
      subsessions.update([agent("running")]);
      subsessions.update([agent("waiting")]);
      await subsessions.settled();
      const completed = events.find(
        (event) => event.type === "session.turn" && event.state === "completed",
      );
      expect(completed).toBeDefined();
      subsessions.update([agent(state)]);
      await subsessions.settled();
      expect(summary().slice(2)).toEqual([
        "turn completed",
        "turn started",
        `turn canceled (The subagent was ${state})`,
        "session.closed",
      ]);
      const canceled = events.find(
        (event) => event.type === "session.turn" && event.state === "canceled",
      );
      expect(canceled).toBeDefined();
      if (completed?.type === "session.turn" && canceled?.type === "session.turn")
        expect(canceled.turnId).not.toBe(completed.turnId);
      const before = events.length;
      subsessions.update([agent(state)]);
      await subsessions.settled();
      expect(events).toHaveLength(before);
    },
  );

  it("replays a subagent that was done before the parent opened, once", async () => {
    const memory = memoryFiles();
    memory.append("/s/a1.jsonl", line(header) + line(task) + line(reply));
    const { subsessions, summary } = start(memory.files);
    subsessions.update([agent("completed")]);
    // The extension sends the list again after a reload: nothing is opened twice.
    subsessions.update([agent("completed")]);
    // The provider waits for the replay before it announces the parent.
    await subsessions.settled();
    expect(summary()).toEqual([
      "opened subagent:agent-7:a1 < parent @spawn-1",
      "turn started",
      "user_message Find every retry",
      "assistant_message Two call sites.",
      "turn completed",
      "session.closed",
    ]);
  });

  it("opens a new subagent once its spawning call is known, and follows its file once it has one", async () => {
    const memory = memoryFiles();
    const { subsessions, summary } = start(memory.files);
    // Paseo takes the call only as the child opens: wait for it.
    subsessions.update([agent("queued", { file: undefined, toolCallId: undefined })]);
    await settled();
    expect(summary()).toEqual([]);
    subsessions.update([agent("queued", { file: undefined })]);
    await settled();
    expect(summary()).toEqual(["opened subagent:agent-7:a1 < parent @spawn-1", "turn started"]);
    memory.append("/s/a1.jsonl", line(header) + line(task));
    subsessions.update([agent("running")]);
    await vi.waitFor(() => expect(summary().at(-1)).toBe("user_message Find every retry"));
    // One run, not two.
    expect(summary().filter((row) => row === "turn started")).toHaveLength(1);
  });

  it("closes a child whose subagent is no longer listed, and stops on close", async () => {
    const memory = memoryFiles();
    const { subsessions, summary } = start(memory.files);
    subsessions.update([agent("running"), agent("running", { id: "a2", file: "/s/a2.jsonl" })]);
    subsessions.update([agent("running", { id: "a2", file: "/s/a2.jsonl" })]);
    await settled();
    expect(summary().slice(4)).toEqual([
      "turn canceled (The subagent is not on this session's branch)",
      "session.closed",
    ]);
    expect(memory.watching("/s/a1.jsonl")).toBe(false);
    subsessions.close();
    expect(memory.watching("/s/a2.jsonl")).toBe(false);
    memory.append("/s/a2.jsonl", line(header) + line(task));
    subsessions.update([agent("completed", { id: "a2", file: "/s/a2.jsonl" })]);
    await settled();
    expect(summary()).toHaveLength(6);
  });

  it("skips a line it cannot read and goes on", async () => {
    const memory = memoryFiles();
    const { subsessions, summary } = start(memory.files);
    memory.append(
      "/s/a1.jsonl",
      `${line(header)}{not json\n${line(entry({ role: "user" }))}${line(reply)}`,
    );
    subsessions.update([agent("completed")]);
    await vi.waitFor(() => expect(summary().at(-1)).toBe("session.closed"));
    expect(summary()).toContain("assistant_message Two call sites.");
  });
});

describe("nodeTranscriptFiles", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("reads from an offset, and hears a file appear and grow", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-subsessions-"));
    dirs.push(dir);
    const files = nodeTranscriptFiles(silent);
    const path = join(dir, "child.jsonl");
    expect(await files.read(path, 0)).toBeNull();
    let changes = 0;
    const stop = files.watch(path, () => (changes += 1));
    expect(changes).toBe(1);
    await writeFile(path, "one\n");
    await vi.waitFor(() => expect(changes).toBeGreaterThan(1));
    const seen = changes;
    await appendFile(path, "two\n");
    await vi.waitFor(() => expect(changes).toBeGreaterThan(seen));
    expect(Buffer.from((await files.read(path, 4)) ?? []).toString()).toBe("two\n");
    expect(await files.read(path, 8)).toEqual(new Uint8Array());
    stop();
  });
});
