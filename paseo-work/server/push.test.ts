import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type {
  PluginNotificationSendInput,
  PluginNotificationSendResult,
} from "@getpaseo/plugin/server";

import type { WorkRow } from "../shared/rows.ts";
import {
  createBlockingPush,
  isBlocking,
  KEEP_MS,
  notifiedFile,
  pushFor,
  RETRY_MS,
} from "./push.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function file() {
  const made = await mkdtemp(path.join(tmpdir(), "work-push-"));
  directories.push(made);
  return path.join(made, "data", "notified.json");
}

let clock = 0;
const row = (agentId: string, id: string, extra: Partial<WorkRow> = {}): WorkRow => ({
  key: `${agentId}/permission/${id}`,
  agentId,
  workspaceId: "ws",
  source: "paseo",
  kind: "question",
  title: `Which ${id}?`,
  since: (clock += 1),
  blocking: true,
  capabilities: ["answer"],
  ...extra,
});
const owed = (agentId: string) =>
  row(agentId, "owed", { source: "pi", kind: "owed", blocking: false, capabilities: [] });

/** The hub's rows, as a test drives them. */
function fakeRows() {
  let rows: WorkRow[] = [];
  const listeners = new Set<() => void>();
  return {
    rows: () => rows,
    onRows(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: WorkRow[]) {
      rows = next;
      for (const listener of listeners) listener();
    },
  };
}

function sender(results: PluginNotificationSendResult["status"][] = []) {
  const sent: PluginNotificationSendInput[] = [];
  return {
    sent,
    send: async (input: PluginNotificationSendInput): Promise<PluginNotificationSendResult> => {
      sent.push(input);
      const status = results.shift() ?? "sent";
      return status === "sent" ? { status, notificationId: `n${sent.length}` } : { status };
    },
  };
}

function fakeTimers() {
  const pending: Array<() => void> = [];
  return {
    pending,
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        expect(ms).toBe(RETRY_MS);
        pending.push(callback);
        return pending.length;
      },
      clearTimeout: () => undefined,
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const keys = (sent: PluginNotificationSendInput[]) => sent.map(({ data }) => data?.key);

describe("what pushes", () => {
  it("is a question or permission row an agent waits on, never an error or an owed item", () => {
    expect(isBlocking(row("a1", "q"))).toBe(true);
    expect(isBlocking(row("a1", "p", { kind: "permission" }))).toBe(true);
    expect(isBlocking(row("a1", "e", { kind: "error", blocking: false }))).toBe(false);
    expect(isBlocking(owed("a1"))).toBe(false);
    expect(pushFor(row("a1", "q", { title: "Ship it?" }))).toEqual({
      title: "Asks: Ship it?",
      body: "An agent is waiting for your answer.",
    });
    expect(
      pushFor(row("a1", "p", { kind: "permission", title: "Bash", reason: "rm -rf x" })),
    ).toEqual({ title: "Needs approval: Bash", body: "rm -rf x" });
    expect(notifiedFile({ PASEO_HOME: "/srv/paseo" })).toBe(
      "/srv/paseo/plugin-data/work/notified.json",
    );
  });
});

describe("the push for blocking rows", () => {
  it("breaks a tie on since by the order the hook reported, pushing the later request", async () => {
    const source = fakeRows();
    const { sent, send } = sender();
    const push = createBlockingPush({ send, rows: source, file: null });
    // A was pending, B arrived: the hook reported both in that order, and the rows tie.
    push.alerted("a1", "z-a");
    push.alerted("a1", "a-b");
    source.set([row("a1", "a-b", { since: 100 }), row("a1", "z-a", { since: 100 })]);
    await flush();
    // Paseo alerted for A, so B is the one to push, though its key sorts first.
    expect(keys(sent)).toEqual(["a1/permission/a-b"]);
    push.stop();
  });

  it("counts a request the hook never reported as the oldest (Work started with A pending)", async () => {
    const source = fakeRows();
    const { sent, send } = sender();
    const push = createBlockingPush({ send, rows: source, file: null });
    // Only B was reported after Work started; A, pending before, is the first.
    push.alerted("a1", "a-b");
    source.set([row("a1", "a-b", { since: 100 }), row("a1", "z-a", { since: 100 })]);
    await flush();
    expect(keys(sent)).toEqual(["a1/permission/a-b"]);
    // With no reports the key decides, as before.
    const second = fakeRows();
    const other = sender();
    const quiet = createBlockingPush({ send: other.send, rows: second, file: null });
    second.set([row("a2", "b", { since: 5 }), row("a2", "a", { since: 5 })]);
    await flush();
    expect(keys(other.sent)).toEqual(["a2/permission/b"]);
    quiet.stop();
    push.stop();
    push.alerted("a1", "x");
  });

  it("leaves an agent's first row to Paseo's alert and pushes the ones beside it", async () => {
    const source = fakeRows();
    const { sent, send } = sender();
    const push = createBlockingPush({ send, rows: source, file: null });
    const q1 = row("a1", "q1");
    source.set([owed("a1"), q1]);
    await flush();
    expect(sent).toEqual([]);
    // Another row changes, the first is heard again: nothing new.
    source.set([owed("a1"), { ...owed("a1"), title: "Changed" }, q1]);
    await flush();
    expect(sent).toEqual([]);
    // A second opens while the first waits: Paseo says nothing more, so this pushes.
    const q2 = row("a1", "q2", { kind: "permission", title: "Bash" });
    source.set([q1, q2]);
    await flush();
    expect(sent).toEqual([
      {
        title: "Needs approval: Bash",
        body: "An agent needs approval.",
        key: expect.stringMatching(/^w-[0-9a-f]{40}$/),
        open: { type: "agent", agentId: "a1" },
        data: { kind: "work", agentId: "a1", key: "a1/permission/q2" },
      },
    ]);
    // The first is answered while the second waits: a third still has company.
    const q3 = row("a1", "q3");
    source.set([q2, q3]);
    await flush();
    expect(keys(sent)).toEqual(["a1/permission/q2", "a1/permission/q3"]);
    // All answered: the next one is a first again, and the one beside it pushes.
    source.set([]);
    const q4 = row("a1", "q4");
    source.set([q4]);
    await flush();
    expect(sent).toHaveLength(2);
    source.set([q4, row("a1", "q5")]);
    await flush();
    expect(keys(sent)).toEqual(["a1/permission/q2", "a1/permission/q3", "a1/permission/q5"]);
    // Another agent's first is its own, whatever its provider.
    source.set([q4, row("a2", "q1")]);
    await flush();
    expect(sent).toHaveLength(3);
    push.stop();
  });

  it.each(["rate_limited", "throw"] as const)(
    "does not persist an in-flight or %s send, and retries it after a restart",
    async (failure) => {
      const remembered = await file();
      const source = fakeRows();
      const timer = fakeTimers();
      let resolve!: (result: PluginNotificationSendResult) => void;
      let reject!: (error: Error) => void;
      let calls = 0;
      const push = createBlockingPush({
        rows: source,
        file: remembered,
        timers: timer.timers,
        send: () => {
          calls += 1;
          return new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          });
        },
      });
      const rows = [row("a1", "q0"), row("a1", "q1")];
      source.set(rows);
      // A repeated update while sending cannot send twice or persist an unconfirmed key.
      source.set([...rows]);
      expect(calls).toBe(1);
      await push.flush();
      expect(await readFile(remembered, "utf8").catch(() => null)).toBeNull();
      if (failure === "throw") reject(new Error("daemon disconnected"));
      else resolve({ status: "rate_limited" });
      await flush();
      expect(timer.pending).toHaveLength(1);
      await push.flush();
      expect(await readFile(remembered, "utf8").catch(() => null)).toBeNull();
      push.stop();

      const after = sender();
      const other = fakeRows();
      const restarted = createBlockingPush({ send: after.send, rows: other, file: remembered });
      other.set(rows);
      await flush();
      expect(keys(after.sent)).toEqual(["a1/permission/q1"]);
      await restarted.flush();
      expect(JSON.parse(await readFile(remembered, "utf8")).pushed).toHaveLength(1);
      restarted.stop();
    },
  );

  it("retries while the row waits, and not once it is answered", async () => {
    const source = fakeRows();
    const { sent, send } = sender(["rate_limited", "rate_limited"]);
    const timer = fakeTimers();
    const push = createBlockingPush({ send, rows: source, file: null, timers: timer.timers });
    const [q0, q1, q2] = [row("a1", "q0"), row("a1", "q1"), row("a1", "q2")];
    source.set([q0, q1, q2]);
    await flush();
    expect(sent).toHaveLength(2);
    // While a retry waits, the same rows heard again send nothing.
    source.set([q0, q1, q2]);
    await flush();
    expect(sent).toHaveLength(2);
    // q2 was answered meanwhile: only q1 is tried again.
    source.set([q0, q1]);
    for (const retry of timer.pending.splice(0)) retry();
    await flush();
    expect(keys(sent)).toEqual(["a1/permission/q1", "a1/permission/q2", "a1/permission/q1"]);
    push.stop();
  });

  it("pushes once across restarts, and again after the memory runs out", async () => {
    const remembered = await file();
    let now = 1_000;
    const rows = [row("a1", "q0"), row("a1", "q1")];
    const first = sender();
    const source = fakeRows();
    const push = createBlockingPush({
      send: first.send,
      rows: source,
      file: remembered,
      now: () => now,
    });
    source.set(rows);
    // The feed restarts and lists the same rows again.
    source.set([]);
    source.set(rows);
    await flush();
    expect(first.sent).toHaveLength(1);
    await push.flush();
    push.stop();

    // A new plugin process remembers it, and still pushes what is new.
    const later = fakeRows();
    const second = sender();
    const again = createBlockingPush({
      send: second.send,
      rows: later,
      file: remembered,
      now: () => now,
    });
    later.set([...rows, row("a1", "q2")]);
    await flush();
    expect(keys(second.sent)).toEqual(["a1/permission/q2"]);
    await again.flush();
    again.stop();

    // Long after, what was pushed is forgotten: a later process pushes it once more.
    now += KEEP_MS + 1;
    const third = sender();
    const last = createBlockingPush({
      send: third.send,
      rows: later,
      file: remembered,
      now: () => now,
    });
    later.set([...rows, row("a1", "q2")]);
    await flush();
    expect(keys(third.sent)).toEqual(["a1/permission/q1", "a1/permission/q2"]);
    await last.flush();
    last.stop();
  });
});
