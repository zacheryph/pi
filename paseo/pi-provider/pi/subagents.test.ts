import { announceView } from "pi-surface/views";
import { describe, expect, it } from "vitest";

import {
  MAX_CHANNEL_SUBAGENTS,
  parseExtensionMessage,
  type SubagentsMessage,
} from "../shared/channel-protocol.js";
import { sendSubagents, SUBAGENT_RECORD_ENTRY, subagentsOf } from "./subagents.js";
import { manualTimers, testBus } from "./test-utils/bus.js";
import { VIEW_DELAY_MS } from "./views.js";

/** pi-subagent's record entry, as `pi.appendEntry` writes it. */
const record = (id: string, fields: Record<string, unknown> = {}) => ({
  type: "custom",
  customType: SUBAGENT_RECORD_ENTRY,
  data: {
    version: 2,
    id,
    type: "Explore",
    description: `Agent ${id}`,
    status: "running",
    outcome: undefined,
    startedAt: 1,
    toolUses: 0,
    ...fields,
  },
});

/** The parent's `subagent_start` tool result for an agent. */
const started = (agentId: string, toolCallId: string) => ({
  type: "message",
  message: {
    role: "toolResult",
    toolName: "subagent_start",
    toolCallId,
    content: [{ type: "text", text: `Started ${agentId}` }],
    details: { agentId },
  },
});

describe("subagentsOf", () => {
  it("lists each agent once, in spawn order, with its latest record", () => {
    const branch = [
      record("a"),
      started("a", "call-a"),
      record("b", { type: "Plan", description: "Plan tests" }),
      record("a", {
        status: "idle",
        outcome: "completed",
        outputFile: "/s/a.jsonl",
        cwd: "/repo",
      }),
    ];
    expect(subagentsOf(branch)).toEqual([
      {
        id: "a",
        agentType: "Explore",
        title: "Agent a",
        state: "completed",
        toolCallId: "call-a",
        file: "/s/a.jsonl",
        cwd: "/repo",
      },
      { id: "b", agentType: "Plan", title: "Plan tests", state: "running" },
    ]);
  });

  it("reads each way a run ends, and a waiting agent", () => {
    const states = (fields: Record<string, unknown>) =>
      subagentsOf([record("a", { status: "idle", ...fields })])[0]?.state;
    expect(states({ outcome: "completed" })).toBe("completed");
    expect(states({ outcome: "turn-limit" })).toBe("completed");
    expect(states({ outcome: "error" })).toBe("failed");
    expect(states({ outcome: "stopped" })).toBe("stopped");
    expect(states({ outcome: "interrupted" })).toBe("interrupted");
    expect(states({ outcome: "completed", waitingOn: ["CI"] })).toBe("waiting");
    expect(subagentsOf([record("a", { status: "queued" })])[0]?.state).toBe("queued");
  });

  it("carries a failed run's error, bounded, and skips what it cannot read", () => {
    const [agent] = subagentsOf([
      record("a", { status: "idle", outcome: "error", error: "x".repeat(2000) }),
      { type: "custom", customType: SUBAGENT_RECORD_ENTRY, data: { version: 1, id: "old" } },
      { type: "custom", customType: "other", data: { version: 2, id: "other" } },
      null,
      "noise",
    ]);
    expect(agent?.error?.length).toBe(500);
    expect(subagentsOf([record("a", { status: "idle", outcome: "error", error: "x" })])).toEqual([
      expect.objectContaining({ id: "a", state: "failed", error: "x" }),
    ]);
  });

  it("keeps the newest agents when there are too many for one message", () => {
    const branch = Array.from({ length: MAX_CHANNEL_SUBAGENTS + 5 }, (_, i) => record(`a${i}`));
    const agents = subagentsOf(branch);
    expect(agents).toHaveLength(MAX_CHANNEL_SUBAGENTS);
    expect(agents[0]?.id).toBe("a5");
    // What it sends, the provider reads.
    const line = JSON.stringify({ type: "subagents", agents });
    expect(parseExtensionMessage(line)).toEqual({ type: "subagents", agents });
  });
});

describe("sendSubagents", () => {
  function session() {
    const bus = testBus();
    const timers = manualTimers();
    const branch: unknown[] = [];
    const sent: SubagentsMessage[] = [];
    const start = () =>
      sendSubagents({
        bus,
        sessionId: "parent",
        branch: () => branch,
        send: (message) => sent.push(message),
        timers,
      });
    return { bus, timers, branch, sent, start };
  }

  it("sends the list on connect, even an empty one", () => {
    const { sent, start } = session();
    start();
    expect(sent).toEqual([{ type: "subagents", agents: [] }]);
  });

  it("sends again after pi-subagent announces a change, once per burst, only when it changed", () => {
    const { bus, timers, branch, sent, start } = session();
    start();
    branch.push(record("a"));
    announceView(bus, "subagent.explorer");
    announceView(bus, "subagent.widget");
    announceView(bus, "todo.widget");
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.agents.map((agent) => agent.state)).toEqual(["running"]);
    // Announced again with nothing new: nothing sent.
    announceView(bus, "subagent.summary");
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(2);
    // Another view's announcement does not read the branch.
    branch.push(record("a", { status: "idle", outcome: "completed" }));
    announceView(bus, "todo.widget");
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(2);
    bus.emit("subagent:completed", { id: "a" });
    timers.advance(VIEW_DELAY_MS);
    expect(sent[2]?.agents.map((agent) => agent.state)).toEqual(["completed"]);
  });

  it("takes the spawning call from the bus before its result reaches the branch", () => {
    const { bus, timers, branch, sent, start } = session();
    start();
    branch.push(record("a"), record("b"));
    bus.emit("subagent:session:created", {
      sessionId: "child-a",
      parentSessionId: "parent",
      agentId: "a",
      toolCallId: "call-a",
    });
    // A grandchild's spawn, heard on some other bus, never names this session.
    bus.emit("subagent:session:created", {
      sessionId: "child-b",
      parentSessionId: "child-a",
      agentId: "b",
      toolCallId: "call-b",
    });
    timers.advance(VIEW_DELAY_MS);
    expect(sent[1]?.agents.map((agent) => agent.toolCallId)).toEqual(["call-a", undefined]);
  });

  it("stops when disposed", () => {
    const { bus, timers, branch, sent, start } = session();
    const sender = start();
    branch.push(record("a"));
    announceView(bus, "subagent.explorer");
    sender.dispose();
    sender.dispose();
    timers.advance(VIEW_DELAY_MS);
    bus.emit("subagent:started", { id: "a" });
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(1);
    expect(timers.pending()).toBe(0);
  });
});
