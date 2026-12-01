import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { Idea, ProjectChoice } from "../contract.ts";
import { createPlugin } from "../server.ts";

const PROJECTS = [
  { id: "proj_personal", name: "Personal", kind: "personal" },
  { id: "proj_pi", name: "pi", kind: "standard" },
  { id: "proj_homelab", name: "Homelab", kind: "standard" },
];

const hosts: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

async function setup() {
  let clock = 1_000;
  let ids = 0;
  const options = { now: () => ++clock, newId: () => `idea_${++ids}` };
  const { bb, harness } = createFakePluginHost({
    pluginId: "ideas",
    sdk: { projects: { list: async () => PROJECTS } },
  });
  await createPlugin(options)(bb);
  hosts.push({ dispose: () => harness.lifecycle.dispose() });
  const call = (behavior: typeof harness.behavior) => ({
    ideas: () => behavior.callRpc("ideas", null) as Promise<{ ideas: Idea[] }>,
    projects: () => behavior.callRpc("projects", null) as Promise<{ projects: ProjectChoice[] }>,
    create: (text: string, projectId: string | null = null) =>
      behavior.callRpc("create", { text, projectId }) as Promise<{ idea: Idea }>,
  });
  /** A bb restart or plugin reload: a new generation over the same storage. */
  const reload = async () => {
    const next = await harness.lifecycle.reload(createPlugin(options));
    hosts.push({ dispose: () => next.harness.lifecycle.dispose() });
    return call(next.harness.behavior);
  };
  return { ...call(harness.behavior), reload };
}

describe("ideas server", () => {
  it("saves trimmed ideas and lists them newest first", async () => {
    const rpc = await setup();
    await rpc.create("  Keep a searchable log of review decisions \n", "proj_pi");
    await rpc.create("Compare local backup options");
    const { ideas } = await rpc.ideas();
    expect(ideas.map(({ text, projectId }) => ({ text, projectId }))).toEqual([
      { text: "Compare local backup options", projectId: null },
      { text: "Keep a searchable log of review decisions", projectId: "proj_pi" },
    ]);
    expect(ideas[0]!.createdAt).toBeGreaterThan(ideas[1]!.createdAt);
  });

  it("refuses a blank idea and saves nothing", async () => {
    const rpc = await setup();
    await expect(rpc.create("   \n")).rejects.toThrow();
    expect((await rpc.ideas()).ideas).toEqual([]);
  });

  it("stores bb's personal project as no project", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Captured on a personal thread", "proj_personal");
    expect(idea.projectId).toBeNull();
  });

  it("keeps a project bb no longer lists, so the page can say so", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("For a removed project", "proj_gone");
    expect(idea.projectId).toBe("proj_gone");
  });

  it("lists bb's projects without the personal one", async () => {
    const rpc = await setup();
    expect((await rpc.projects()).projects).toEqual([
      { id: "proj_pi", name: "pi" },
      { id: "proj_homelab", name: "Homelab" },
    ]);
  });

  it("keeps ideas across a bb restart", async () => {
    const rpc = await setup();
    await rpc.create("Survives a restart", "proj_homelab");
    const after = await rpc.reload();
    expect((await after.ideas()).ideas).toMatchObject([
      { id: "idea_1", text: "Survives a restart", projectId: "proj_homelab" },
    ]);
  });
});
