import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelView } from "../shared/channel-protocol.js";
import {
  attentionDirectory,
  bounded,
  createAttentionFiles,
  MAX_ATTENTION_FILE_BYTES,
  type SavedAttention,
} from "./attention-files.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function directory() {
  const made = await mkdtemp(path.join(tmpdir(), "personal-pi-attention-"));
  directories.push(made);
  return path.join(made, "attention");
}

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: "waiting",
  title: `Task ${id}`,
  state: "ready",
  since: 1,
  reply: { action: "todo.unblock", args: { key: id } },
  ...extra,
});
const attention = (id: string, items: unknown[], total = items.length): ChannelView => ({
  id,
  kind: "attention",
  title: id,
  model: { items, total } as never,
});
const widget: ChannelView = { id: "todo.widget", kind: "widget", title: "T", model: { rows: [] } };
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as SavedAttention;

describe("the attention files", () => {
  it("live under $PASEO_HOME, in the plugin's own directory", () => {
    expect(attentionDirectory({ PASEO_HOME: "/srv/paseo" })).toBe(
      "/srv/paseo/plugin-data/personal-pi/attention",
    );
  });

  it("save an agent's attention views as they change, and remove the file when it owes nothing", async () => {
    const dir = await directory();
    let now = 100;
    const files = createAttentionFiles({ directory: dir, now: () => now });
    const changed: string[] = [];
    files.watch((agentId) => changed.push(agentId));
    const file = path.join(dir, "agent-1.json");

    files.save("agent-1", "s1", [widget, attention("todo.attention", [item("limit")])]);
    await files.flush("agent-1");
    expect(read(file)).toEqual({
      version: 1,
      agentId: "agent-1",
      sessionId: "s1",
      savedAt: 100,
      views: [attention("todo.attention", [item("limit")])],
    });

    // The same items again, even from a later session, write nothing.
    now = 200;
    files.save("agent-1", "s2", [attention("todo.attention", [item("limit")]), widget]);
    await files.flush();
    expect(read(file).savedAt).toBe(100);
    expect(changed).toEqual(["agent-1"]);

    // A second producer's item is a change.
    files.save("agent-1", "s2", [
      attention("todo.attention", [item("limit")]),
      attention("git.attention", [item("pr:1", { category: "review" })]),
    ]);
    await files.flush("agent-1");
    expect(read(file).views.map((view) => view.id)).toEqual(["git.attention", "todo.attention"]);
    expect(read(file)).toMatchObject({ sessionId: "s2", savedAt: 200 });

    // Owing nothing removes the file.
    files.save("agent-1", "s2", [attention("todo.attention", []), widget]);
    await files.flush("agent-1");
    expect(existsSync(file)).toBe(false);
    expect(files.get("agent-1")).toBeUndefined();
    expect(changed).toEqual(["agent-1", "agent-1", "agent-1"]);
    // Nothing owed, nothing saved: no file, no change.
    files.save("agent-2", "s3", [widget]);
    await files.flush();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("drop process-bound items, and keep a view that failed as it was saved", async () => {
    const dir = await directory();
    const files = createAttentionFiles({ directory: dir });
    files.save("agent-1", "s1", [
      attention("todo.attention", [item("a"), item("b", { live: true })], 5),
      attention("job.attention", [item("j", { live: true })]),
    ]);
    // Only live items: the view owes nothing once the process is gone.
    expect(files.get("agent-1")?.views).toEqual([attention("todo.attention", [item("a")], 4)]);
    files.save("agent-1", "s1", [
      { ...attention("todo.attention", []), model: null, error: "Model threw" },
      attention("git.attention", [item("pr:1")]),
    ]);
    expect(files.get("agent-1")?.views).toEqual([
      attention("git.attention", [item("pr:1")]),
      attention("todo.attention", [item("a")], 4),
    ]);
  });

  it("are read back by a later plugin process, and ignore what they cannot read", async () => {
    const dir = await directory();
    const first = createAttentionFiles({ directory: dir });
    first.save("agent-1", "s1", [attention("todo.attention", [item("limit")])]);
    await first.flush();
    writeFileSync(path.join(dir, "agent-2.json"), "{ not json");
    writeFileSync(path.join(dir, "agent-3.json"), JSON.stringify({ version: 9 }));
    writeFileSync(path.join(dir, "notes.txt"), "hello");
    const warnings: unknown[] = [];
    const logger = {
      debug: () => undefined,
      info: () => undefined,
      error: () => undefined,
      warn: (context: object, message?: string) => void warnings.push([message, context]),
    };
    const second = createAttentionFiles({ directory: dir, logger });
    expect(second.list().map(({ agentId, views }) => [agentId, views.length])).toEqual([
      ["agent-1", 1],
    ]);
    expect(warnings).toHaveLength(2);
    // A missing directory is an empty one.
    expect(createAttentionFiles({ directory: path.join(dir, "none") }).list()).toEqual([]);
  });

  it("go when the agent is removed, and say so", async () => {
    const dir = await directory();
    const files = createAttentionFiles({ directory: dir });
    const changed: string[] = [];
    files.watch((agentId) => changed.push(agentId));
    files.save("agent-1", "s1", [attention("todo.attention", [item("limit")])]);
    await files.flush();
    files.remove("agent-1");
    files.remove("agent-2");
    await files.flush();
    expect(files.get("agent-1")).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
    expect(changed).toEqual(["agent-1", "agent-1"]);
  });

  it("write whole files only, and never for an id that is not a file name", async () => {
    const dir = await directory();
    const files = createAttentionFiles({ directory: dir });
    for (let i = 0; i < 20; i += 1)
      files.save("agent-1", "s1", [attention("todo.attention", [item(`t${i}`)])]);
    files.save("../escape", "s1", [attention("todo.attention", [item("x")])]);
    await files.flush();
    expect(readdirSync(dir)).toEqual(["agent-1.json"]);
    expect(read(path.join(dir, "agent-1.json")).views[0]?.model).toMatchObject({
      items: [{ id: "t19" }],
    });
  });

  it("are held to their size: details go first, then the longest view's last items", () => {
    const detail = "d".repeat(3_000);
    const many = Array.from({ length: 50 }, (_, i) => item(`t${i}`, { detail, reason: "r" }));
    const record: SavedAttention = {
      version: 1,
      agentId: "a",
      sessionId: "s",
      savedAt: 1,
      views: [attention("todo.attention", many, 60), attention("git.attention", [item("pr")])],
    };
    expect(bounded(record)).toBe(record);
    const small = bounded(record, 6_000);
    expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThanOrEqual(6_000);
    const [todo, git] = small.views.map(
      (view) => view.model as { items: unknown[]; total: number },
    );
    expect(todo?.items.length).toBeGreaterThan(10);
    expect(todo?.items.length).toBeLessThan(50);
    expect(todo?.total).toBe(60);
    expect(todo?.items[0]).not.toHaveProperty("detail");
    expect(git?.items).toHaveLength(1);
    // The record it came from is untouched.
    expect((record.views[0]?.model as { items: unknown[] }).items).toHaveLength(50);
    expect(MAX_ATTENTION_FILE_BYTES).toBe(512 * 1024);
  });

  it("trim in linear time, keeping exactly as many items as fit", () => {
    // The old trim re-measured every list per dropped item: 890 KB took seconds.
    const reason = "r".repeat(3_000);
    const make = (lists: number, length: number, base: number) =>
      Array.from({ length: lists }, (_, v) =>
        attention(
          `v${v}.attention`,
          Array.from({ length }, (_, i) =>
            item(`t${i}`, { reason: reason.slice(0, base + v * 37 + ((i * 7) % 50)) }),
          ),
        ),
      );
    const record = (views: ChannelView[]): SavedAttention => ({
      version: 1,
      agentId: "a",
      sessionId: "s",
      savedAt: 1,
      views,
    });
    const large = record(make(4, 150, 1_400));
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(880_000);
    // Counted in serializations, not time: each item once, plus the record twice. The old trim
    // serialized every list again for each item it dropped.
    const stringify = vi.spyOn(JSON, "stringify");
    const trimmed = bounded(large);
    const calls = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(calls).toBeLessThanOrEqual(4 * 150 + 2);
    expect(Buffer.byteLength(JSON.stringify(trimmed))).toBeLessThanOrEqual(
      MAX_ATTENTION_FILE_BYTES,
    );

    // The same items as measuring the whole record after every drop, as the old trim did.
    const naive = (from: SavedAttention, limit: number) => {
      const copy = structuredClone(from);
      const lists = copy.views.map((view) => (view.model as { items: unknown[] }).items);
      const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
      while (size(copy) > limit) {
        let longest: unknown[] | undefined;
        for (const list of lists)
          if (list.length && (!longest || size(list) > size(longest))) longest = list;
        if (!longest) break;
        longest.pop();
      }
      return copy;
    };
    const small = record(make(3, 40, 200));
    for (const limit of [4_000, 9_999, 20_000, 30_000])
      expect(bounded(small, limit)).toEqual(naive(small, limit));
  });
});
