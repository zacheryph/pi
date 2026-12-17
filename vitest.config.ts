import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { readWorkspaces, repositoryRoot } from "./scripts/workspaces.mjs";

/**
 * Workspaces whose tests open real Pi sessions. The bundle they load is copied and compiled once,
 * before the tests, by `scripts/test-bundle.mjs`. Sessions run real tools and subagents, so their
 * tests also get longer than Vitest's 5 s: a busy machine is not a failure.
 */
const SESSION_WORKSPACES = new Set([
  "test",
  "packages/pi-scripted-model",
  "extensions/pi-subagent",
]);

export default defineConfig({
  test: {
    pool: "forks",
    isolate: true,
    projects: readWorkspaces()
      .filter((workspace) => workspace.runner === "vitest")
      .map((workspace) => ({
        root: join(repositoryRoot, workspace.path),
        test: {
          name: workspace.name,
          environment: "node",
          provide: { workspaceRoot: join(repositoryRoot, workspace.path) },
          setupFiles: [join(repositoryRoot, "scripts/test-workspace-setup.mjs")],
          include: [workspace.path === "test" ? "scenarios/**/*.test.ts" : "test/**/*.test.ts"],
          ...(SESSION_WORKSPACES.has(workspace.path)
            ? {
                globalSetup: [join(repositoryRoot, "scripts/test-bundle.mjs")],
                testTimeout: 30_000,
              }
            : {}),
        },
      })),
  },
});
