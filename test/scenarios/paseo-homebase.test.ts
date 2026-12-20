/**
 * What the Homebase sidebar counts comes from the bundle's own views: pi-todo's `todo.summary`
 * and pi-job's `job.summary` reach the provider through paseo/pi-provider's internal extension, are saved
 * in the agent's Paseo metadata (`paseo/pi-provider/server/counts.ts`), and are read back by the sidebar
 * (`paseo/homebase/client/model.ts`). Once Pi is gone, its tasks stay and its jobs do not. What it
 * cleans up after archiving comes from pi-git's ledger in the session file.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAttentionPublisher } from "../../paseo/pi-provider/server/attention.ts";
import { PiChannel } from "../../paseo/pi-provider/server/channel.ts";
import { silentLogger } from "../../paseo/pi-provider/server/logger.ts";
import { channelViews, createViewStore } from "../../paseo/pi-provider/server/views.ts";
import { agentCounts } from "../../paseo/homebase/client/model.ts";
import { judgeSession } from "../../paseo/homebase/server/worktrees.ts";
import { repository } from "#test/support/repo";
import {
  bundlePath,
  capture,
  defineScenario,
  lastResult,
  onlyRun,
  session,
  tool,
} from "#test/support/session";

const AGENT = "agent-1";
const SESSION = "session-1";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

it("counts tasks and a running job, and only the tasks once Pi is gone", async () => {
  const metadata: Record<string, unknown> = {};
  const attention = createAttentionPublisher();
  attention.connect({
    read: async () => metadata,
    async write(_agentId, patch) {
      for (const [key, value] of Object.entries(patch))
        if (value === null) delete metadata[key];
        else metadata[key] = value;
    },
  });
  const store = createViewStore();
  const views = channelViews({ store, sessionId: SESSION, logger: silentLogger });
  // As `paseo/pi-provider/server/provider.ts` wires one session.
  const channel = new PiChannel({
    onHello: () => undefined,
    onMessage: (message) => {
      views.message(message);
      if (message.type === "views" || message.type === "view")
        attention.report(AGENT, store.list({ sessionId: SESSION })[0]?.views ?? []);
    },
    onClose: () => {
      views.ended();
      attention.ended(AGENT);
    },
  });
  store.open(SESSION, AGENT);
  cleanups.push(() => {
    channel.close();
    attention.close();
  });
  const counts = (status: "idle" | "closed") =>
    agentCounts({ status, backgroundWork: { count: 0 }, metadata: metadata as never });

  const scenario = defineScenario({
    replies: [
      [
        [
          tool("todo_upsert", {
            tasks: [
              { key: "table", subject: "Add the table", status: "completed" },
              { key: "worker", subject: "Move the retries" },
            ],
          }),
          tool("job_start", { command: "sleep 60", timeoutSeconds: 60 }),
        ],
        "The replay is running.",
      ],
    ],
  });
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [bundlePath("paseo/pi-provider/pi/index.ts")] },
    scenario: (api) => {
      for (const [name, value] of Object.entries(channel.env)) {
        cleanups.push(() => delete process.env[name]);
        process.env[name] = value;
      }
      return scenario(api);
    },
  });
  await pi.prompt("Retry webhooks from the queue");
  await vi.waitFor(() =>
    expect(counts("idle")).toMatchObject({ tasks: 2, tasksDone: 1, jobs: 1, questions: 0 }),
  );

  await pi.dispose();
  await vi.waitFor(() => expect(metadata).not.toHaveProperty(["counts.job"]));
  expect(counts("closed")).toMatchObject({ tasks: 2, tasksDone: 1, jobs: 0 });
  expect(pi.extensionErrors).toEqual([]);
});

it("judges the worktrees of a saved session by what pi-git recorded in it", async () => {
  const pi = await session({
    cwd: repository(),
    scenario: defineScenario({
      replies: [
        [
          [
            tool("git_worktree_create", { branch: "feat/login" }),
            tool("git_worktree_create", { branch: "feat/logout" }),
          ],
          (messages) => [
            tool("git_worktree_remove", {
              path: capture(lastResult(messages, "git_worktree_create"), /^Created worktree (\S+)/),
            }),
          ],
          "One is left.",
        ],
      ],
    }),
  });
  await pi.prompt("Start on both");
  onlyRun(pi, "git_worktree_remove");
  // The session is kept in memory here; on disk it is the same entries, one a line.
  const directory = mkdtempSync(join(tmpdir(), "homebase-session-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(
    file,
    pi
      .entries()
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join(""),
  );

  const judged = await judgeSession(file, () => Promise.reject(new Error("nothing to ask")));
  // Its settings are there too: without them it would be kept for that reason.
  expect(judged).toEqual([expect.objectContaining({ kept: "not merged" })]);
  expect(judged[0]!.path).toContain("feat-login");
});
