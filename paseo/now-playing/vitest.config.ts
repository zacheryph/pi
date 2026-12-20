import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    name: "paseo-plugin-now-playing",
    include: ["client/**/*.test.ts", "server/**/*.test.ts", "shared/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
