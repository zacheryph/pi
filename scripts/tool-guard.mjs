#!/usr/bin/env node
// Stops coding agents from running formatters and linters this repository does
// not use. Oxfmt formats and Oxlint lints; Prettier, ESLint, Biome or dprint
// rewrite files to a different style and leave unrelated diffs behind.
//
// Also stops `git commit -m` with a subject that is not `type(scope): description`
// (scripts/commit-subject.mjs), so the agent rewords it before the commit exists.
//
// Shared by the Claude Code PreToolUse hook (.claude/settings.json runs this
// file) and the project-local Pi extension (.pi/extensions/tool-guard.ts).

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { messageSubject, subjectHelp, subjectProblem } from "./commit-subject.mjs";

/** Tools this repository does not use, and what to run instead. */
const FOREIGN_TOOLS = {
  prettier: "oxfmt",
  eslint: "oxlint",
  biome: "oxfmt and oxlint",
  dprint: "oxfmt",
};

/** Words that run the command after them: `npx prettier`, `env X=1 eslint`. */
const RUNNERS = new Set([
  "npx",
  "bunx",
  "pnpx",
  "xargs",
  "exec",
  "time",
  "sudo",
  "env",
  "command",
  "nice",
]);
/** Package managers whose subcommands run or install a package. */
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUN_SUBCOMMANDS = new Set(["exec", "x", "dlx"]);
const INSTALL_SUBCOMMANDS = new Set(["i", "install", "add"]);

/** Drops heredoc bodies and quoted strings so prose inside them never matches. */
function stripLiterals(command) {
  return command
    .replace(/<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, " ")
    .replace(/'[^']*'/g, " ")
    .replace(/"(?:\\.|[^"\\])*"/g, " ");
}

/** The foreign tool a word names: `./node_modules/.bin/eslint`, `prettier@3`. */
function foreignTool(word) {
  // basename also drops a scope: @biomejs/biome, @fsouza/prettierd.
  const name = basename(word).replace(/@.*$/, "").toLowerCase();
  if (name === "prettierd") return "prettier";
  return Object.hasOwn(FOREIGN_TOOLS, name) ? name : undefined;
}

/** The foreign tool one simple command runs or installs, if any. */
function segmentTool(words) {
  let index = 0;
  const skipFlags = () => {
    while (index < words.length && words[index].startsWith("-")) index += 1;
  };
  while (index < words.length) {
    const word = words[index];
    if (/^\w+=/.test(word) || word === "!" || word === "{") {
      index += 1;
    } else if (RUNNERS.has(word)) {
      index += 1;
      skipFlags();
    } else if (MANAGERS.has(word)) {
      index += 1;
      skipFlags();
      const subcommand = words[index];
      if (subcommand === undefined) return undefined;
      if (INSTALL_SUBCOMMANDS.has(subcommand)) {
        return words
          .slice(index + 1)
          .map(foreignTool)
          .find(Boolean);
      }
      if (RUN_SUBCOMMANDS.has(subcommand)) {
        index += 1;
        skipFlags();
      } else if (word !== "yarn") {
        // Only yarn runs a binary named straight after it: `yarn prettier`.
        return undefined;
      }
    } else {
      return foreignTool(word);
    }
  }
  return undefined;
}

/**
 * Why a shell command must not run here, or undefined when it may.
 * @param {string} command
 * @returns {string | undefined}
 */
export function foreignToolProblem(command) {
  const segments = stripLiterals(command).split(/&&|\|\||[;|&\n()`]|\$\(/);
  for (const segment of segments) {
    const tool = segmentTool(segment.trim().split(/\s+/).filter(Boolean));
    if (tool) return problemMessage(tool);
  }
  return undefined;
}

function problemMessage(tool) {
  return [
    `Blocked: this repository does not use ${tool}; it uses ${FOREIGN_TOOLS[tool]}.`,
    "Format and lint with the root scripts, which use the repository's pinned versions and config:",
    "  npm run fix            # oxfmt, safe oxlint fixes, oxfmt again",
    "  npm run check          # oxfmt --check, oxlint, tsc",
    "  npx oxfmt --write <paths>   # format only these files",
    "If node_modules is missing, run `npm install --ignore-scripts` first.",
    `If ${tool} already rewrote files, restore the ones you did not mean to change with`,
    "`git checkout -- <paths>`, then format your own changes with oxfmt.",
  ].join("\n");
}

/** `git [-c key=value | --flag]… commit`, with `commit` as the subcommand rather than a config key. */
const GIT_COMMIT = /\bgit(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+commit(?=\s|$)/;
/** Where a message value starts: `-m`, `-am`, `-m"…"`, `--message …`, `--message=…`. */
const MESSAGE_FLAG = /(?:^|\s)(?:-[a-zA-Z]*m|--message(?==|\s))[=\s]*/;
/** `"$(cat <<'EOF' … EOF )"`, the usual way to pass a multi-line message. */
const HEREDOC_VALUE = /^"\$\(\s*cat\s+<<-?\s*(["']?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*\)"/;

/**
 * The literal value of the shell word at the start of `text`, or undefined when
 * it is built from variables or command substitution and so is not known here.
 */
function shellWord(text) {
  const heredoc = HEREDOC_VALUE.exec(text);
  if (heredoc) return heredoc[3];
  if (text.startsWith("'")) {
    const end = text.indexOf("'", 1);
    return end === -1 ? undefined : text.slice(1, end);
  }
  if (text.startsWith('"')) {
    const match = /^"((?:\\.|[^"\\])*)"/.exec(text);
    if (!match || /(?<!\\)[$`]/.test(match[1])) return undefined;
    return match[1].replace(/\\([\\"$`])/g, "$1");
  }
  const bare = /^[^\s;&|()<>'"$`]+/.exec(text);
  return bare?.[0];
}

/**
 * Why a `git commit -m` command's subject does not follow `type(scope):
 * description`, or undefined when it does, the command is not a commit, or its
 * message is not written out literally (the commit-msg hook and CI catch those).
 * @param {string} command
 * @returns {string | undefined}
 */
export function commitSubjectProblem(command) {
  if (!GIT_COMMIT.test(stripLiterals(command))) return undefined;
  const commit = GIT_COMMIT.exec(command);
  if (!commit) return undefined;
  const rest = command.slice(commit.index + commit[0].length);
  if (/(?:^|\s)--(?:fixup|squash)\b/.test(rest)) return undefined;
  const flag = MESSAGE_FLAG.exec(rest);
  if (!flag) return undefined;
  const message = shellWord(rest.slice(flag.index + flag[0].length));
  if (message === undefined) return undefined;
  const problem = subjectProblem(messageSubject(message));
  if (!problem) return undefined;
  return `Blocked: ${problem}\n\n${subjectHelp()}`;
}

/**
 * Why a shell command must not run here, or undefined when it may: a foreign
 * formatter or linter, or a commit whose subject has no type.
 * @param {string} command
 * @returns {string | undefined}
 */
export function commandProblem(command) {
  return foreignToolProblem(command) ?? commitSubjectProblem(command);
}

/** Claude Code PreToolUse hook: exit 2 blocks the call and shows stderr to the model. */
function runHook() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  const command = input?.tool_input?.command;
  if (typeof command !== "string") return 0;
  const problem = commandProblem(command);
  if (!problem) return 0;
  process.stderr.write(`${problem}\n`);
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = runHook();
}
