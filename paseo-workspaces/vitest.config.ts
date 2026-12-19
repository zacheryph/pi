import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    name: "paseo-plugin-workspaces",
    include: ["client/**/*.test.ts", "server/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
