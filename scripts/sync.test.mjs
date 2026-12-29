import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { sync } from "./sync.mjs";

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const git = (cwd, ...args) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );

/** A checkout behind its origin, with fake `npm` and `paseo` that log their calls. */
function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-sync-")));
  const origin = join(base, "origin");
  const root = join(base, "checkout");
  const log = join(base, "calls.jsonl");
  const plugins = join(base, "plugins.json");

  mkdirSync(origin);
  git(origin, "init", "--initial-branch=main");
  write(join(origin, ".gitignore"), "node_modules\n");
  write(join(origin, "README.md"), "one\n");
  git(origin, "add", "-A");
  git(origin, "commit", "-m", "one");
  git(base, "clone", origin, root);
  mkdirSync(join(root, "node_modules"));

  const fake = `#!${process.execPath}
const {appendFileSync, readFileSync} = require("node:fs");
const tool = require("node:path").basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify([tool, ...args].join(" ")) + "\\n");
if (args[1] === "ls") process.stdout.write(readFileSync(${JSON.stringify(plugins)}, "utf8"));
`;
  for (const tool of ["npm", "paseo"]) {
    write(join(base, "bin", tool), fake);
    chmodSync(join(base, "bin", tool), 0o755);
  }
  const path = process.env.PATH;
  process.env.PATH = `${join(base, "bin")}${delimiter}${path}`;
  t.after(() => {
    process.env.PATH = path;
    rmSync(base, { recursive: true, force: true });
  });

  const installed = (status = {}) =>
    write(
      plugins,
      JSON.stringify(
        [
          ["attention", "paseo/attention"],
          ["homebase", "paseo/homebase"],
          ["personal-pi", "paseo/pi-provider"],
        ]
          .map(([id, dir]) => ({ id, path: join(root, dir), enabled: true, status: "running" }))
          .map((plugin) => ({ ...plugin, ...status[plugin.id] })),
      ),
    );
  installed();

  return {
    root,
    installed,
    push(file) {
      write(join(origin, file), `${Math.random()}\n`);
      git(origin, "add", "-A");
      git(origin, "commit", "-m", file);
    },
    calls() {
      const calls = existsSync(log)
        ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
        : [];
      rmSync(log, { force: true });
      return calls;
    },
  };
}

const reloads = (calls) => calls.filter((call) => call.startsWith("paseo plugin reload"));

void test("sync pulls, sets up and reloads what changed, but never personal-pi", async (t) => {
  const { root, push, calls } = fixture(t);
  await sync(root);
  const first = calls();
  assert.equal(first[0], "npm run setup");
  assert.ok(first.includes("npm run verify:bundle"));
  assert.deepEqual(reloads(first), [
    "paseo plugin reload attention",
    "paseo plugin reload homebase",
  ]);

  await sync(root);
  assert.deepEqual(reloads(calls()), []);

  push("paseo/attention/client/a.ts");
  push("paseo/pi-provider/server/b.ts");
  push("paseo/homebase/README.md");
  await sync(root);
  assert.deepEqual(reloads(calls()), ["paseo plugin reload attention"]);
  assert.ok(existsSync(join(root, "paseo/attention/client/a.ts")));

  push("packages/pi-worktrees/src/c.ts");
  await sync(root);
  assert.deepEqual(reloads(calls()), ["paseo plugin reload homebase"]);
});

void test("sync does nothing off main or with uncommitted changes", async (t) => {
  const { root, push, calls } = fixture(t);
  push("new.txt");
  write(join(root, "README.md"), "mine\n");
  await assert.rejects(sync(root), /uncommitted changes/);
  git(root, "checkout", "--", "README.md");
  git(root, "checkout", "-b", "topic");
  await assert.rejects(sync(root), /on topic, not main/);
  assert.deepEqual(calls(), []);
  assert.ok(!existsSync(join(root, "new.txt")));
});

void test("sync fails when a plugin is not running", async (t) => {
  const { root, installed } = fixture(t);
  installed({ homebase: { status: "failed", error: "boom" } });
  await assert.rejects(sync(root), /homebase is failed: boom/);
});
