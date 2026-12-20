import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    name: "paseo-plugin-personal-pi",
    include: [
      "client/**/*.test.ts",
      "server/**/*.test.ts",
      "shared/**/*.test.ts",
      "pi/**/*.test.ts",
    ],
    exclude: ["node_modules/**"],
  },
});
