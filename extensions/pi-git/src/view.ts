/**
 * view.ts — plain-text listings for tools and non-interactive modes, and the
 * `/git:worktrees` and `/git:prs` explorers, which are also the `git.worktrees`
 * and `git.prs` views. Paths, branch names and errors are untrusted text;
 * pi-ui sanitizes them in the explorer, and tool output is plain text.
 */

import { basename } from "node:path";
import type { Block, ExplorerItem, ExplorerModel, ExplorerTab, Tone } from "#surface";
import type { GitSnapshot, GitSnapshotPr, GitSnapshotWorktree } from "#src/snapshot";
import { describePr, prLabel, type PrReview, type PrState } from "#worktrees/prs";
import { describeWatch } from "#src/watch";
import type { FoundWorktree } from "#src/worktrees";
import { agentCwd, describeStatus } from "#src/worktrees";
import { atRisk } from "#worktrees/remove";

/** Cap on worktrees listed in tool output and notifications. */
export const LIST_LIMIT = 50;
/** Cap on the pull requests listed under one worktree in tool output. */
export const JOINED_PR_LIMIT = 5;

function shortId(id: string): string {
  return id.slice(0, 8);
}

/** The state, or for an active worktree its git status: "uncommitted changes; merged into main". */
export function statusText(worktree: GitSnapshotWorktree): string {
  if (worktree.state === "removed") return "removed";
  if (worktree.state === "missing") return "missing: deleted outside Pi";
  if (worktree.error) return `status unknown: ${worktree.error}`;
  if (!worktree.status) return "active";
  return describeStatus(worktree.status, worktree.base.ref);
}

/**
 * Why a worktree due to retire is still here: `PR #12 merged; kept: uncommitted changes`, or
 * `PR #12 merged; removed once no agent bound to it is running`. Undefined when not due.
 */
export function retireText(worktree: GitSnapshotWorktree): string | undefined {
  const retire = worktree.retire;
  if (!retire || worktree.state !== "active") return undefined;
  return `PR #${retire.pr} merged; ${retire.kept ? `kept: ${retire.kept}` : "removed once no agent bound to it is running"}`;
}

function headline(worktree: GitSnapshotWorktree): string {
  const workspace = worktree.workspace ? ` [workspace ${worktree.workspace}]` : "";
  return `${basename(worktree.repo)} @ ${worktree.branch}${workspace}`;
}

/** The pull requests joined to a worktree (join.ts), as the snapshot holds them. */
function joinedPrs(worktree: GitSnapshotWorktree, prs: readonly GitSnapshotPr[]): GitSnapshotPr[] {
  if (!worktree.prs?.length) return [];
  const byKey = new Map(prs.map((pr) => [pr.key, pr]));
  return worktree.prs.flatMap((key) => byKey.get(key) ?? []);
}

/** `acme/api#12 — open · checks 1 failed`. */
const joinedPrText = (pr: GitSnapshotPr) => `${prLabel(pr)} — ${describePr(pr.status)}`;

/** The text `git_worktree_list` returns and non-interactive `/git:worktrees` shows. */
export function listText(snapshot: GitSnapshot, includeRemoved: boolean): string {
  const shown = snapshot.worktrees.filter((w) => includeRemoved || w.state !== "removed");
  const lines: string[] = [];
  if (shown.length === 0) lines.push("No worktrees in this session's ledger.");
  for (const worktree of shown.slice(0, LIST_LIMIT)) {
    lines.push(`- ${worktree.path}`);
    lines.push(`  ${headline(worktree)} — ${statusText(worktree)}`);
    if (worktree.agents.length) lines.push(`  agents: ${worktree.agents.map(shortId).join(", ")}`);
    const retiring = retireText(worktree);
    if (retiring) lines.push(`  retire: ${retiring}`);
    const own = joinedPrs(worktree, snapshot.prs);
    for (const pr of own.slice(0, JOINED_PR_LIMIT)) lines.push(`  pr ${joinedPrText(pr)}`);
    if (own.length > JOINED_PR_LIMIT)
      lines.push(`  …and ${own.length - JOINED_PR_LIMIT} more pull requests`);
  }
  if (shown.length > LIST_LIMIT) lines.push(`…and ${shown.length - LIST_LIMIT} more`);
  const hidden = snapshot.worktrees.length - shown.length;
  if (hidden > 0) lines.push(`(${hidden} removed worktree${hidden === 1 ? "" : "s"} not shown)`);
  if (snapshot.found.length) {
    lines.push("", "Under the worktree root but not in this session's ledger:");
    for (const found of snapshot.found.slice(0, LIST_LIMIT)) lines.push(`- ${foundText(found)}`);
  }
  return lines.join("\n");
}

function foundText(found: FoundWorktree): string {
  return `${found.path} — ${basename(found.repo)}${found.branch ? ` @ ${found.branch}` : ""}`;
}

function stateTone(worktree: GitSnapshotWorktree): Tone {
  if (worktree.state === "missing") return "warning";
  if (worktree.state === "removed") return "dim";
  if (worktree.error) return "warning";
  if (worktree.status && atRisk(worktree.status)) return "warning";
  if (worktree.retire?.kept) return "warning";
  return "success";
}

function detail(worktree: GitSnapshotWorktree, snapshot: GitSnapshot): Block[] {
  const all = snapshot.worktrees;
  const own = joinedPrs(worktree, snapshot.prs);
  const retiring = retireText(worktree);
  return [
    {
      fields: [
        ["Path", worktree.path],
        ["Repository", worktree.repo],
        ["Branch", worktree.branch],
        [
          "Base",
          worktree.base.ref
            ? `${worktree.base.ref} (${worktree.base.sha.slice(0, 12)})`
            : worktree.base.sha.slice(0, 12),
        ],
        ...(worktree.workspace && worktree.workspacePath
          ? ([["Workspace", worktree.workspacePath]] as const)
          : []),
        ["State", { text: statusText(worktree), tone: stateTone(worktree) }],
        ...(retiring
          ? ([
              ["Retire", { text: retiring, tone: worktree.retire?.kept ? "warning" : "muted" }],
            ] as const)
          : []),
        ["Created", new Date(worktree.createdAt).toISOString()],
        ...(worktree.createdBy
          ? ([["Created by", `subagent ${worktree.createdBy}`]] as const)
          : []),
      ],
    },
    { heading: "Agents" },
    worktree.agents.length
      ? { bullets: worktree.agents }
      : { text: "No subagent has run here yet.", tone: "muted" },
    ...(own.length
      ? ([
          { heading: "Pull requests" },
          { bullets: own.map((pr) => `${joinedPrText(pr)} · ${pr.url}`) },
        ] as const)
      : []),
    { heading: "Use" },
    { text: useText(worktree, all), tone: "muted" },
  ];
}

/**
 * How to send a subagent to a worktree: by its branch, which reuses it, or by
 * `cwd` for an old-layout worktree in a named workspace or a detached one.
 */
function useText(worktree: GitSnapshotWorktree, all: readonly GitSnapshotWorktree[]): string {
  const send =
    worktree.branch && !worktree.workspace
      ? `Send a subagent here with subagent_start { handoff: { worktree: { branch: ${JSON.stringify(worktree.branch)} } } }, naming its repository in repos when it is not yours.`
      : `Send a subagent here with subagent_start { cwd: ${JSON.stringify(agentCwd(worktree, all))} }.`;
  return `${send} It is removed once its pull requests merge (retireMergedWorktrees), or sooner with /git:worktrees remove; its branch is kept.`;
}

export function explorerView(snapshot: GitSnapshot): ExplorerModel {
  const items: ExplorerItem[] = snapshot.worktrees.map((worktree) => ({
    id: worktree.path,
    label: [
      { text: headline(worktree), tone: "accent" },
      { text: ` — ${worktree.path}`, tone: "muted" },
    ],
    search: [
      `${worktree.path} ${worktree.agents.join(" ")}`,
      ...joinedPrs(worktree, snapshot.prs).map((pr) => prLabel(pr)),
    ].join(" "),
    badge: { text: statusText(worktree), tone: stateTone(worktree) },
    detail: detail(worktree, snapshot),
  }));
  for (const found of snapshot.found) {
    items.push({
      id: `found:${found.path}`,
      label: [
        {
          text: `${basename(found.repo)}${found.branch ? ` @ ${found.branch}` : ""}`,
          tone: "accent",
        },
        { text: ` — ${found.path}`, tone: "muted" },
      ],
      search: found.path,
      badge: { text: "not in this session" },
      detail: [
        {
          fields: [
            ["Path", found.path],
            ["Repository", found.repo],
            ["Branch", found.branch ?? "(detached)"],
          ],
        },
        {
          text: "Another session created this worktree, or it was added by hand. pi-git can still remove it.",
          tone: "muted",
        },
      ],
    });
  }
  const current = snapshot.worktrees.filter((w) => w.state !== "removed").map((w) => w.path);
  const removed = snapshot.worktrees.filter((w) => w.state === "removed").map((w) => w.path);
  const found = snapshot.found.map((f) => `found:${f.path}`);
  return {
    title: "Git worktrees",
    noun: ["worktree", "worktrees"],
    items,
    tabs: [
      { label: "This session", ids: current, emptyText: "No worktrees in this session." },
      { label: "Removed", ids: removed, emptyText: "Nothing removed in this session." },
      {
        label: "Other",
        ids: found,
        emptyText: "No other worktrees under the worktree root.",
      },
    ],
    hints: [{ keys: "/git:worktrees remove", action: "remove one" }],
  };
}

// ── Pull requests ──────────────────────────────────────────────────────────

function prTone(pr: GitSnapshotPr): Tone {
  const status = pr.status;
  if (!status) return "dim";
  if (status.state === "merged") return "success";
  if (status.state === "closed") return "dim";
  if ((status.checks?.failed ?? 0) > 0 || status.mergeable === false) return "error";
  if (status.review === "changes_requested") return "warning";
  if (status.review === "approved" && !status.checks?.pending) return "success";
  return "default";
}

function observed(pr: GitSnapshotPr, now: number): string {
  return pr.status ? `seen ${age(pr.status.observedAt, now)} ago via ${pr.status.source}` : "";
}

function age(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86_400)}d`;
}

/** The text `git_pr_list` returns and non-interactive `/git:prs` shows. */
export function prListText(
  prs: readonly GitSnapshotPr[],
  includeReferenced: boolean,
  now = Date.now(),
): string {
  const groups: Array<[string, GitSnapshotPr[]]> = [
    ["Opened here", prs.filter((pr) => pr.origin === "created")],
    ...(includeReferenced
      ? ([["Referenced", prs.filter((pr) => pr.origin === "referenced")]] as Array<
          [string, GitSnapshotPr[]]
        >)
      : []),
  ];
  const lines: string[] = [];
  for (const [heading, group] of groups) {
    if (lines.length) lines.push("");
    lines.push(`${heading}:`);
    if (group.length === 0) lines.push("  (none)");
    for (const pr of group.slice(0, LIST_LIMIT)) {
      lines.push(`- ${prLabel(pr)}${pr.title ? ` — ${pr.title}` : ""}`);
      const seen = observed(pr, now);
      lines.push(`  ${describePr(pr.status)}${seen ? ` (${seen})` : ""}`);
      if (pr.watch) lines.push(`  ${describeWatch(pr.watch, now)}`);
      lines.push(`  ${pr.url}`);
    }
    if (group.length > LIST_LIMIT) lines.push(`…and ${group.length - LIST_LIMIT} more`);
  }
  return lines.join("\n");
}

function prDetail(pr: GitSnapshotPr, now: number): Block[] {
  const status = pr.status;
  return [
    {
      fields: [
        ["URL", pr.url],
        ...(pr.title ? ([["Title", pr.title]] as const) : []),
        ["Status", { text: describePr(status), tone: prTone(pr) }],
        ...(status?.headRef ? ([["Branch", status.headRef]] as const) : []),
        ...(status?.headSha ? ([["Head", status.headSha.slice(0, 12)]] as const) : []),
        ...(status ? ([["Observed", observed(pr, now)]] as const) : []),
        ...(pr.watch ? ([["Watch", describeWatch(pr.watch, now)]] as const) : []),
        ["Origin", pr.origin === "created" ? "opened in this session" : "referenced"],
        ...(pr.createdBy ? ([["Recorded by", `subagent ${pr.createdBy}`]] as const) : []),
      ],
    },
    { heading: "Tool calls" },
    {
      bullets: pr.calls
        .slice()
        .reverse()
        .map(
          (call) =>
            `${call.tool} · ${age(call.at, now)} ago${call.agentId ? ` · subagent ${call.agentId}` : ""}`,
        ),
    },
    {
      text: "Status is what the session's tools last showed. git_pr_status or /git:refresh reads it fresh from GitHub.",
      tone: "muted",
    },
  ];
}

const finished = (pr: GitSnapshotPr) =>
  pr.status?.state === "merged" || pr.status?.state === "closed";

/**
 * The PR explorer's filters. The first four hold the pull requests opened here
 * that are still in play (no status seen yet counts as in play): all of them,
 * drafts, open ones ready for review, and approved ones. Finished and merely
 * referenced pull requests matter less, so their tabs are secondary.
 */
export function prTabs(prs: readonly GitSnapshotPr[]): ExplorerTab[] {
  const ids = (list: readonly GitSnapshotPr[]) => list.map((pr) => pr.key);
  const created = prs.filter((pr) => pr.origin === "created");
  const active = created.filter((pr) => !finished(pr));
  return [
    {
      label: "All",
      ids: ids(active),
      emptyText: "No pull requests opened in this session are still open.",
    },
    {
      label: "Draft",
      ids: ids(active.filter((pr) => pr.status?.draft === true)),
      emptyText: "No draft pull requests.",
    },
    {
      label: "Open",
      ids: ids(active.filter((pr) => pr.status?.state === "open" && pr.status.draft !== true)),
      emptyText: "No pull requests open for review.",
    },
    {
      label: "Approved",
      ids: ids(active.filter((pr) => pr.status?.review === "approved")),
      emptyText: "No approved pull requests.",
    },
    {
      label: "Closed",
      ids: ids(created.filter(finished)),
      emptyText: "No pull requests opened here are merged or closed.",
      secondary: true,
    },
    {
      label: "Other",
      ids: ids(prs.filter((pr) => pr.origin === "referenced")),
      emptyText: "No other pull requests looked at in this session.",
      secondary: true,
    },
  ];
}

export function prExplorerView(prs: readonly GitSnapshotPr[], now = Date.now()): ExplorerModel {
  const items: ExplorerItem[] = prs.map((pr) => ({
    id: pr.key,
    label: [
      { text: prLabel(pr), tone: "accent" },
      ...(pr.title ? [{ text: ` — ${pr.title}`, tone: "muted" as const }] : []),
    ],
    search: `${pr.url} ${pr.status?.headRef ?? ""}`,
    badge: { text: describePr(pr.status), tone: prTone(pr) },
    detail: prDetail(pr, now),
  }));
  return {
    title: "Pull requests",
    noun: ["pull request", "pull requests"],
    items,
    tabs: prTabs(prs),
  };
}

/** The text `git_pr_status` returns: one block per pull request read. */
export function prStatusText(
  entries: ReadonlyArray<{
    label: string;
    url: string;
    title?: string;
    state?: string;
    draft?: boolean;
    review?: string;
    checks?: { passed: number; failed: number; pending: number };
    mergeable?: boolean;
    headSha?: string;
    source?: string;
    error?: string;
  }>,
): string {
  const blocks = entries.map((entry) => {
    if (entry.error)
      return `- ${entry.label}: could not read status: ${entry.error}\n  ${entry.url}`;
    const facts = {
      ...(entry.state ? { state: entry.state as PrState } : {}),
      ...(entry.draft !== undefined ? { draft: entry.draft } : {}),
      ...(entry.review ? { review: entry.review as PrReview } : {}),
      ...(entry.checks ? { checks: entry.checks } : {}),
      ...(entry.mergeable !== undefined ? { mergeable: entry.mergeable } : {}),
    };
    const summary = describePr({ ...facts, observedAt: 0, source: entry.source ?? "" });
    const head = entry.headSha ? ` · head ${entry.headSha.slice(0, 12)}` : "";
    return [
      `- ${entry.label}${entry.title ? ` — ${entry.title}` : ""}`,
      `  ${summary}${head} (via ${entry.source ?? "unknown"})`,
      `  ${entry.url}`,
    ].join("\n");
  });
  return blocks.join("\n");
}

/** git_pr_ready's result: one block per pull request, after a count of the ones marked. */
export function prReadyText(
  entries: ReadonlyArray<{
    label: string;
    url: string;
    head?: string;
    ready?: "marked" | "already";
    autoMerge?: "enabled" | "already" | "merged";
    method?: string;
    dismissed?: boolean;
    note?: string;
    error?: string;
  }>,
): string {
  const marked = entries.filter((entry) => !entry.error).length;
  const header = `Marked ${marked} of ${entries.length} pull request${entries.length === 1 ? "" : "s"}.`;
  const blocks = entries.map((entry) => {
    const done = [
      entry.ready === "marked" ? "marked ready for review" : undefined,
      entry.ready === "already" ? "already ready for review" : undefined,
      entry.autoMerge === "enabled"
        ? `auto-merge on (${entry.method ?? "repository default"})`
        : undefined,
      entry.autoMerge === "already" ? "auto-merge was already on" : undefined,
      entry.autoMerge === "merged"
        ? `merged${entry.method ? ` (${entry.method})` : ""}`
        : undefined,
      entry.dismissed ? "review request resolved" : undefined,
    ].filter((part): part is string => part !== undefined);
    const at = entry.head ? ` at ${entry.head.slice(0, 12)}` : "";
    const outcome = entry.error
      ? done.length
        ? `${done.join("; ")}; then failed: ${entry.error}`
        : `not marked: ${entry.error}`
      : done.join("; ");
    return [
      `- ${entry.label}${at}: ${outcome}`,
      ...(entry.note ? [`  ${entry.note}`] : []),
      ...(entry.url ? [`  ${entry.url}`] : []),
    ].join("\n");
  });
  return [header, ...blocks].join("\n");
}
