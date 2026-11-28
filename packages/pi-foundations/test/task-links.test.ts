import { describe, expect, it, vi } from "vitest";
import { fakeEventBus } from "#test-helpers";
import {
  announceLink,
  MAX_LINK_ID,
  MAX_LINK_LABEL,
  MAX_LINK_STATE,
  MAX_LINK_URL,
  onLink,
  readLink,
  TASK_LINK_CHANNEL,
  TASK_LINK_VERSION,
  type TaskLinkInput,
} from "#src/task-links";

const worktree: TaskLinkInput = {
  agent: "agent-1",
  kind: "worktree",
  id: "/root/worktrees/session/auth/api",
  label: "auth",
  state: "clean",
  at: 1_700_000_000_000,
};

const pr: TaskLinkInput = {
  agent: "agent-1",
  kind: "pr",
  id: "github.com/acme/api#42",
  label: "PR #42",
  url: "https://github.com/acme/api/pull/42",
  state: "checks failing",
  at: 1_700_000_000_000,
};

describe("announceLink", () => {
  it("emits the versioned link on the task-links channel", () => {
    const bus = fakeEventBus();
    announceLink(bus, pr);
    expect(bus.published(TASK_LINK_CHANNEL)).toEqual([{ version: TASK_LINK_VERSION, ...pr }]);
  });

  it("emits only the link's fields", () => {
    const bus = fakeEventBus();
    announceLink(bus, { ...worktree, extra: "dropped" } as TaskLinkInput);
    expect(bus.published(TASK_LINK_CHANNEL)).toEqual([{ version: TASK_LINK_VERSION, ...worktree }]);
  });

  it.each([
    ["an empty agent", { agent: "" }, /agent/],
    ["an uppercase kind", { kind: "Worktree" }, /kind/],
    ["a kind with spaces", { kind: "work tree" }, /kind/],
    ["an oversized id", { id: "x".repeat(MAX_LINK_ID + 1) }, /id/],
    ["an oversized label", { label: "x".repeat(MAX_LINK_LABEL + 1) }, /label/],
    ["a label over two lines", { label: "auth\nrework" }, /label/],
    ["a label with an escape sequence", { label: "\u001b[31mauth" }, /label/],
    ["an http: url", { url: "http://github.com/acme/api/pull/42" }, /url/],
    ["a javascript: url", { url: "javascript:alert(1)" }, /url/],
    ["an oversized url", { url: `https://example.com/${"x".repeat(MAX_LINK_URL)}` }, /url/],
    ["an unparseable url", { url: "https://" }, /url/],
    ["an oversized state", { state: "x".repeat(MAX_LINK_STATE + 1) }, /state/],
    ["a negative time", { at: -1 }, /at/],
    ["a time that is not a number", { at: Number.NaN }, /at/],
  ])("throws on %s and emits nothing", (_name, patch, message) => {
    const bus = fakeEventBus();
    expect(() => announceLink(bus, { ...pr, ...patch } as TaskLinkInput)).toThrow(message);
    expect(bus.emitted).toEqual([]);
  });
});

describe("readLink", () => {
  it("accepts a link without url or state", () => {
    const { url: _url, state: _state, ...bare } = pr;
    expect(readLink({ version: 1, ...bare })).toEqual({ version: 1, ...bare });
  });

  it("accepts a kind it has never heard of", () => {
    expect(readLink({ version: 1, ...pr, kind: "deploy-check" })?.kind).toBe("deploy-check");
  });

  it.each([
    ["no object", "pr"],
    ["an array", [pr]],
    ["no version", pr],
    ["another version", { ...pr, version: 2 }],
    ["a label that is not a string", { version: 1, ...pr, label: 42 }],
  ])("rejects %s", (_name, value) => {
    expect(readLink(value)).toBeUndefined();
  });
});

describe("onLink", () => {
  it("hands over valid links, ignores the rest and unsubscribes", () => {
    const bus = fakeEventBus();
    const handler = vi.fn();
    const stop = onLink(bus, handler);
    bus.emit(TASK_LINK_CHANNEL, { version: 1, ...worktree });
    bus.emit(TASK_LINK_CHANNEL, { version: 1, ...worktree, url: "http://insecure" });
    bus.emit(TASK_LINK_CHANNEL, "noise");
    stop();
    bus.emit(TASK_LINK_CHANNEL, { version: 1, ...pr });
    expect(handler.mock.calls).toEqual([[{ version: 1, ...worktree }]]);
  });

  it("round-trips what announceLink sends", () => {
    const bus = fakeEventBus();
    const handler = vi.fn();
    onLink(bus, handler);
    announceLink(bus, pr);
    expect(handler).toHaveBeenCalledWith({ version: 1, ...pr });
  });
});
