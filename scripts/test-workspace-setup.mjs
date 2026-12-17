import { inject } from "vitest";

// Match npm's former per-workspace cwd before test modules and SDKs initialize.
process.chdir(inject("workspaceRoot"));

// Workspaces that open Pi sessions: load the copy of the bundle `test-bundle.mjs` made and
// compiled for this run. Pi keeps compiled files under the temp directory.
const bundle = inject("bundle");
if (bundle) {
  process.env.PI_TEST_BUNDLE = bundle.root;
  process.env.TMPDIR = bundle.tmp;
}
