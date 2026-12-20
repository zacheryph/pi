import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    name: "paseo-plugin-attention",
    include: ["client/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
