#!/usr/bin/env node
// Checks that commit subjects follow `type(scope): description`.
//
//   node scripts/commit-subject.mjs <message-file>   # Git commit-msg hook (.githooks/commit-msg)
//   node scripts/commit-subject.mjs --base <ref>      # every commit on this branch since <ref>
//   node scripts/commit-subject.mjs --range <a>..<b>  # every commit in a range (CI)
//
// Shared by `npm run precommit`, CI, the commit-msg hook and the tool guard
// (scripts/tool-guard.mjs), so all four agree on what a subject may be.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The types a subject may start with, and what each is for. */
export const COMMIT_TYPES = {
  feat: "a new feature or behaviour users see",
  fix: "a bug fix",
  docs: "documentation, READMEs, roadmaps and skills' prose",
  refactor: "a code change that neither fixes a bug nor adds a feature",
  perf: "a performance improvement",
  test: "adding or correcting tests",
  build: "dependencies, package manifests and the bundle",
  ci: "GitHub Actions workflows",
  chore: "anything else that does not change behaviour",
  style: "formatting only",
  revert: "reverting an earlier commit",
};

const SCOPE = String.raw`[a-z0-9][a-z0-9._/-]*`;
const SUBJECT = new RegExp(
  String.raw`^(?<type>[a-z]+)(?:\((?<scope>${SCOPE}(?:, ?${SCOPE})*)\))?(?<breaking>!)?: (?<description>\S.*)$`,
);

/** Subjects Git writes itself, which pass as they are. */
const GIT_GENERATED = [/^Merge /, /^Revert ".*"$/];
/** Prefixes `git commit --fixup/--squash` add in front of a subject that must still pass. */
const AUTOSQUASH = /^(?:fixup|squash|amend)! /;

/**
 * Why a commit subject does not follow `type(scope): description`, or
 * undefined when it does.
 * @param {string} subject the first line of the commit message
 * @returns {string | undefined}
 */
export function subjectProblem(subject) {
  let rest = subject.trimEnd();
  while (AUTOSQUASH.test(rest)) rest = rest.replace(AUTOSQUASH, "");
  if (GIT_GENERATED.some((pattern) => pattern.test(rest))) return undefined;
  if (!rest) return "The commit subject is empty.";
  const match = SUBJECT.exec(rest);
  if (!match?.groups) {
    // Close to the form: name the part that is off.
    const loose = /^(?<type>[A-Za-z]+)(?:\([^)]*\))?!?:(?<space>\s*)/.exec(rest);
    if (!loose?.groups)
      return `Start the subject with a type and an optional scope, as in "feat(pi-git): add …": "${rest}".`;
    if (/[A-Z]/.test(loose.groups.type)) return `Write the type in lowercase: "${rest}".`;
    if (loose.groups.space !== " ") return `Put one space after the colon: "${rest}".`;
    return `Write the scope in lowercase with no spaces inside it, as in "feat(pi-git): …": "${rest}".`;
  }
  const { type } = match.groups;
  if (!Object.hasOwn(COMMIT_TYPES, type))
    return `"${type}" is not a commit type; use one of ${Object.keys(COMMIT_TYPES).join(", ")}.`;
  return undefined;
}

/** The message's subject: its first line that is not blank or a Git comment. */
export function messageSubject(message) {
  for (const line of message.split("\n")) {
    if (line.startsWith("#")) continue;
    if (line.trim()) return line;
  }
  return "";
}

/** The rules, for error output. */
export function subjectHelp() {
  const width = Math.max(...Object.keys(COMMIT_TYPES).map((type) => type.length));
  return [
    "Commit subjects take the form `type(scope): description`, for example",
    "  feat(pi-git): retire worktrees once their pull requests have merged",
    "  docs: explain the commit subject check in CONTRIBUTING.md",
    "The scope is optional: the workspace you changed (pi-git, pi-surface, paseo/pi-provider),",
    "or several separated by commas. Add ! before the colon for a breaking change. Types:",
    ...Object.entries(COMMIT_TYPES).map(([type, what]) => `  ${type.padEnd(width)}  ${what}`),
  ].join("\n");
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Non-merge commits in a revision range, oldest first.
 * @returns {Array<{ sha: string, subject: string }>}
 */
export function commitsIn(range) {
  return git(["log", "--no-merges", "--reverse", "--format=%h%x00%s", range])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, subject] = line.split("\0");
      return { sha, subject };
    });
}

const usage = [
  "Usage: node scripts/commit-subject.mjs <message-file>",
  "       node scripts/commit-subject.mjs --base <ref>",
  "       node scripts/commit-subject.mjs --range <from>..<to>",
].join("\n");

function main(argv) {
  const [flag, value] = argv;
  if (!flag || ((flag === "--base" || flag === "--range") && !value)) {
    console.error(usage);
    return 1;
  }

  if (flag !== "--base" && flag !== "--range") {
    const problem = subjectProblem(messageSubject(readFileSync(flag, "utf8")));
    if (!problem) return 0;
    console.error(`${problem}\n\n${subjectHelp()}`);
    return 1;
  }

  let commits;
  try {
    const range = flag === "--base" ? `${git(["merge-base", value, "HEAD"]).trim()}..HEAD` : value;
    commits = commitsIn(range);
  } catch (error) {
    console.error(error.stderr?.toString().trim() || error.message);
    return 1;
  }
  const failures = commits
    .map((commit) => ({ ...commit, problem: subjectProblem(commit.subject) }))
    .filter((commit) => commit.problem);
  if (!failures.length) {
    console.log(
      `${commits.length} commit subject${commits.length === 1 ? " follows" : "s follow"} type(scope): description.`,
    );
    return 0;
  }
  for (const { sha, subject, problem } of failures)
    console.error(`✘ ${sha} ${subject}\n    ${problem}`);
  console.error(
    `\n${subjectHelp()}\n\nReword them with \`git rebase -i\` (reword) before pushing, or \`git commit --amend\` for the last one.`,
  );
  return 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  process.exitCode = main(process.argv.slice(2));
