import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fakeTwg, FIXTURES, ok } from "./fake-twg.ts";
import {
  createTwgClient,
  createTwgRunner,
  findTwg,
  signedOutMessage,
  type TwgConfig,
} from "./twg.ts";
import { JiraError } from "./types.ts";

const config = (extra: Partial<TwgConfig> = {}): TwgConfig => ({
  site: "",
  projectKeys: [],
  sprintField: "",
  ...extra,
});

function setup(extra: Partial<TwgConfig> = {}) {
  const twg = fakeTwg();
  let current = config(extra);
  const client = createTwgClient({ run: twg.run, config: () => current, timeoutMs: 1000 });
  return {
    twg,
    client,
    set: (next: Partial<TwgConfig>) => void (current = config(next)),
  };
}

const keys = (tickets: { key: string }[]) => tickets.map((ticket) => ticket.key);
const fieldsOf = (args: string[]) => args[args.indexOf("--fields") + 1]?.split(",") ?? [];

describe("the twg client", () => {
  it("reads my current-sprint tickets with status, priority, sprint and url", async () => {
    const { client, twg } = setup();
    const tickets = (await client.myTickets({ sprint: "current" })).tickets;
    expect(keys(tickets)).toEqual(["WRK-2", "WRK-3", "WRK-4"]);
    expect(tickets[0]).toMatchObject({
      key: "WRK-2",
      status: { name: "In Progress", category: "indeterminate" },
      priority: expect.any(String),
      issueType: expect.any(String),
      url: expect.stringContaining("/browse/WRK-2"),
      sprint: { name: "WRK Sprint 1", state: "active", boardId: 4 },
    });
    expect(tickets[0]!.sprint?.startDate).toBeTruthy();
    expect(twg.jql().at(-1)).toBe(
      "assignee = currentUser() AND sprint in openSprints() ORDER BY Rank",
    );
  });

  it("runs twg with json output and no summary", async () => {
    const { client, twg } = setup();
    await client.myTickets({ sprint: "current" });
    for (const args of twg.calls) {
      expect(args.slice(-4)).toEqual(["-o", "json", "--output-summary", "none"]);
    }
  });

  it("next is the earliest future sprint per board: Sprint 2 over Sprint 3", async () => {
    const { client } = setup();
    const tickets = (await client.myTickets({ sprint: "next" })).tickets;
    expect(keys(tickets)).toEqual(["WRK-5", "WRK-6"]);
    expect(tickets[0]!.sprint?.name).toBe("WRK Sprint 2");
  });

  it("any is everything of mine that is not done", async () => {
    const { client, twg } = setup();
    const tickets = (await client.myTickets({ sprint: "any" })).tickets;
    expect(keys(tickets)).toContain("WRK-8");
    expect(keys(tickets)).toHaveLength(7);
    expect(tickets.find((ticket) => ticket.key === "WRK-8")?.sprint).toBeUndefined();
    expect(twg.jql().at(-1)).toBe(
      "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
    );
  });

  it("adds the project keys and the site to the query", async () => {
    const { client, twg } = setup({ projectKeys: ["WRK", "ABC"], site: "team.atlassian.net" });
    await client.myTickets({ sprint: "current" });
    expect(twg.jql().at(-1)).toBe(
      'assignee = currentUser() AND sprint in openSprints() AND project in ("WRK", "ABC") ORDER BY Rank',
    );
    expect(twg.calls.at(-1)!.slice(0, 2)).toEqual(["--site", "team.atlassian.net"]);
  });

  it("finds the sprint field by its shape once, and asks for it by id", async () => {
    const { client, twg } = setup();
    await client.myTickets({ sprint: "current" });
    await client.myTickets({ sprint: "next" });
    expect(twg.calls.filter((args) => args.includes("*all"))).toHaveLength(1);
    const reads = twg.calls.filter((args) => !args.includes("*all"));
    expect(reads.every((args) => fieldsOf(args).includes("customfield_10020"))).toBe(true);
  });

  it("discovers again for another site", async () => {
    const { client, twg, set } = setup();
    await client.myTickets({ sprint: "current" });
    set({ site: "other" });
    await client.myTickets({ sprint: "current" });
    expect(twg.calls.filter((args) => args.includes("*all"))).toHaveLength(2);
  });

  it("uses the sprint field the settings name, with no discovery", async () => {
    const { client, twg } = setup({ sprintField: "customfield_10020" });
    expect(keys((await client.myTickets({ sprint: "next" })).tickets)).toEqual(["WRK-5", "WRK-6"]);
    expect(twg.calls.some((args) => args.includes("*all"))).toBe(false);

    const other = setup({ sprintField: "customfield_99999" });
    expect(keys((await other.client.myTickets({ sprint: "next" })).tickets)).toEqual([]);
    expect(fieldsOf(other.twg.calls.at(-1)!)).toContain("customfield_99999");
  });

  it("lists tickets even when none of mine is in a sprint to learn the field from", async () => {
    const { client, twg } = setup();
    twg.override = ok(JSON.stringify({ data: { issues: [] } }));
    expect((await client.myTickets({ sprint: "any" })).tickets).toEqual([]);
  });

  it("maps a signed-out profile to signed-out", async () => {
    const { client, twg } = setup();
    twg.override = { kind: "exit", code: 1, stdout: FIXTURES.signedOut, stderr: "" };
    const error = await client.myTickets({ sprint: "current" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JiraError);
    expect(error).toMatchObject({
      kind: "signed-out",
      message: expect.stringContaining("twg login"),
    });
  });

  it("maps a missing binary, a timeout and too much output", async () => {
    const { client, twg } = setup();
    twg.override = { kind: "missing" };
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({ kind: "missing" });
    twg.override = { kind: "timeout" };
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({
      kind: "error",
      message: expect.stringContaining("did not answer"),
    });
    twg.override = { kind: "overflow" };
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({ kind: "error" });
  });

  it("maps bad JSON and an answer without issues to an error", async () => {
    const { client, twg } = setup();
    twg.override = ok("<html>");
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({
      kind: "error",
      message: expect.stringContaining("not JSON"),
    });
    twg.override = ok(JSON.stringify({ data: {} }));
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({ kind: "error" });
    twg.override = { kind: "exit", code: 2, stdout: "", stderr: "boom\nmore" };
    await expect(client.myTickets({ sprint: "any" })).rejects.toMatchObject({
      message: "twg failed (exit 2): boom",
    });
  });

  it("reads one ticket with its description and comments as plain text", async () => {
    const { client, twg } = setup();
    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    twg.override = ok(
      JSON.stringify({
        data: [
          {
            key: "WRK-2",
            summary: "Show PR status",
            url: "https://x.atlassian.net/browse/WRK-2",
            status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
            customfield_10020: [{ id: 5, name: "S1", state: "active", boardId: 4 }],
            description: {
              type: "doc",
              content: [
                paragraph("Do it."),
                {
                  type: "bulletList",
                  content: [{ type: "listItem", content: [paragraph("one")] }],
                },
              ],
            },
            comments: [
              {
                author: { displayName: "Ada" },
                created: "2026-12-11T10:00:00.000-0600",
                body: { type: "doc", content: [paragraph("Looks good")] },
              },
            ],
          },
        ],
      }),
    );
    const detail = await client.ticket("WRK-2");
    expect(detail).toMatchObject({
      key: "WRK-2",
      description: "Do it.\n- one",
      sprint: { name: "S1" },
      comments: [{ author: "Ada", body: "Looks good" }],
    });
    expect(twg.calls.at(-1)!.slice(0, 5)).toEqual([
      "jira",
      "workitem",
      "get",
      "WRK-2",
      "--comments",
    ]);
  });

  it("refuses something that is not a ticket key before running twg", async () => {
    const { client, twg } = setup();
    await expect(client.ticket("--help")).rejects.toBeInstanceOf(JiraError);
    expect(twg.calls).toEqual([]);
  });
});

describe("findTwg", () => {
  it("takes the first directory on PATH that has it, else ~/.local/bin", () => {
    const has =
      (...files: string[]) =>
      (file: string) =>
        files.includes(file);
    expect(findTwg({ path: "/a:/b", home: "/h", isExecutable: has("/b/twg") })).toBe("/b/twg");
    expect(findTwg({ path: "/a", home: "/h", isExecutable: has("/h/.local/bin/twg") })).toBe(
      "/h/.local/bin/twg",
    );
    expect(findTwg({ path: "/a", home: "/h", isExecutable: has() })).toBeNull();
  });
});

describe("the real runner", () => {
  const script = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), "twg-"));
    const file = join(dir, "twg");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  it("runs the file with the arguments, stdin closed, and reports a failing exit", async () => {
    const file = script('cat >/dev/null; echo "args: $*"; echo oops >&2; exit 3');
    const result = await createTwgRunner({ find: () => file })(["a", "b"], { timeoutMs: 5000 });
    expect(result).toEqual({ kind: "exit", code: 3, stdout: "args: a b\n", stderr: "oops\n" });
  });

  it("kills the process when the signal aborts, and does not start after it", async () => {
    const slow = script("exec sleep 5");
    const controller = new AbortController();
    const running = createTwgRunner({ find: () => slow })([], {
      timeoutMs: 10_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    expect(await running).toEqual({ kind: "aborted" });
    expect(
      await createTwgRunner({ find: () => slow })([], {
        timeoutMs: 10_000,
        signal: controller.signal,
      }),
    ).toEqual({ kind: "aborted" });
  });

  it("kills a twg that ignores SIGTERM once the grace has passed", async () => {
    const stubborn = script("trap '' TERM; while :; do sleep 0.1; done");
    const started = Date.now();
    expect(
      await createTwgRunner({ find: () => stubborn, killGraceMs: 200 })([], { timeoutMs: 100 }),
    ).toEqual({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(3000);
    const controller = new AbortController();
    const running = createTwgRunner({ find: () => stubborn, killGraceMs: 200 })([], {
      timeoutMs: 10_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    expect(await running).toEqual({ kind: "aborted" });
  });

  it("reports a missing binary, a timeout and too much output", async () => {
    expect(await createTwgRunner({ find: () => null })([], { timeoutMs: 100 })).toEqual({
      kind: "missing",
    });
    expect(
      await createTwgRunner({ find: () => "/nonexistent/twg" })([], { timeoutMs: 100 }),
    ).toEqual({ kind: "missing" });
    const slow = script("exec sleep 5");
    expect(await createTwgRunner({ find: () => slow })([], { timeoutMs: 100 })).toEqual({
      kind: "timeout",
    });
    const loud = script("head -c 9000000 /dev/zero | tr '\\0' x");
    expect(await createTwgRunner({ find: () => loud })([], { timeoutMs: 5000 })).toEqual({
      kind: "overflow",
    });
  });
});

describe("the signed-out message", () => {
  it("names the plain `twg login` the button runs, not twg's --new-profile advice", () => {
    expect(
      signedOutMessage("No profile named nobody; create it with twg login --new-profile nobody"),
    ).toBe("No profile named nobody. Run `twg login`.");
    expect(signedOutMessage("Token expired.")).toBe("Token expired. Run `twg login`.");
    expect(signedOutMessage("Session ended. Run twg login to continue.")).toBe(
      "Session ended. Run twg login to continue.",
    );
  });
});
