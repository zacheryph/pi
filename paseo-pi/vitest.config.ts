import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    name: "paseo-plugin-personal-pi",
    include: ["server/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
