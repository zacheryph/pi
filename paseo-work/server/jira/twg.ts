/**
 * `JiraClient` over Atlassian's `twg` command line (step 2's spike has the commands, the JSON
 * and the fixtures). Every call runs `twg ... -o json --output-summary none` with `execFile`
 * (never a shell), stdin closed (twg reads a piped stdin), a timeout and a bound on the output.
 * The login belongs to twg: Work never sees a token.
 */
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import {
  STATUS_CATEGORIES,
  type JiraComment,
  type JiraSprint,
  type JiraTicket,
  type JiraTicketDetail,
} from "../../shared/jira.ts";
import { adfToText } from "./adf.ts";
import { JiraError, type JiraClient } from "./types.ts";

/** How a `twg` run ended, as far as the client cares. */
export type TwgResult =
  | { kind: "exit"; code: number; stdout: string; stderr: string }
  | { kind: "missing" }
  | { kind: "timeout" }
  | { kind: "overflow" }
  | { kind: "aborted" };

/** Run `twg` with these arguments. Tests pass a fake; `createTwgRunner` is the real one. */
export type TwgRunner = (
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal },
) => Promise<TwgResult>;

/** What the client reads from the settings, on every call. */
export interface TwgConfig {
  site: string;
  projectKeys: readonly string[];
  /** The sprint field's id, or empty to find it by its shape. */
  sprintField: string;
}

const OUTPUT_FLAGS = ["-o", "json", "--output-summary", "none"] as const;
const DEFAULT_TIMEOUT_MS = 30_000;
/** Enough for a hundred tickets with `*all` fields many times over. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** The most tickets one list reads; a list that reaches it is flagged `truncated`. */
export const TICKET_LIMIT = 100;
/** How long a sprint-field lookup that found nothing is trusted. */
const MISS_MS = 60_000;
/** What a prompt can take from Jira's text. */
export const MAX_DESCRIPTION = 20_000;
export const MAX_COMMENTS = 20;
export const MAX_COMMENT = 4_000;
const TICKET_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** Where `twg` is: the first directory on PATH that has it, else the installer's `~/.local/bin`. */
export function findTwg(
  options: {
    path?: string;
    home?: string;
    isExecutable?: (file: string) => boolean;
  } = {},
): string | null {
  const isExecutable =
    options.isExecutable ??
    ((file: string) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  const dirs = (options.path ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const file = join(dir, "twg");
    if (isExecutable(file)) return file;
  }
  const fallback = join(options.home ?? homedir(), ".local", "bin", "twg");
  return isExecutable(fallback) ? fallback : null;
}

/** How long a twg that ignores SIGTERM (a timeout or an abort) has before it is killed for good. */
export const KILL_GRACE_MS = 3_000;

/**
 * The real runner: finds `twg` on each call, so installing it takes effect with no restart. A
 * run that outlives its timeout or an abort by `killGraceMs` is sent SIGKILL and ended there, so
 * a twg that ignores SIGTERM cannot hold every later read.
 */
export function createTwgRunner(
  options: { find?: () => string | null; killGraceMs?: number } = {},
): TwgRunner {
  const find = options.find ?? findTwg;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  return (args, { timeoutMs, signal }) =>
    new Promise<TwgResult>((rawResolve) => {
      let finished = false;
      const timers: Array<ReturnType<typeof setTimeout>> = [];
      const resolve = (result: TwgResult) => {
        if (finished) return;
        finished = true;
        for (const timer of timers) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        rawResolve(result);
      };
      /** SIGTERM was sent (execFile does it); if the process is still there later, kill it. */
      const killLater = (after: number, result: TwgResult) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve(result);
        }, after);
        timer.unref?.();
        timers.push(timer);
      };
      const onAbort = () => killLater(killGraceMs, { kind: "aborted" });
      if (signal?.aborted) return resolve({ kind: "aborted" });
      const file = find();
      if (!file) return resolve({ kind: "missing" });
      const child = execFile(
        file,
        [...args],
        {
          timeout: timeoutMs,
          ...(signal ? { signal } : {}),
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, DO_NOT_TRACK: "1", NO_COLOR: "1" },
        },
        (error, stdout, stderr) => {
          if (!error) return resolve({ kind: "exit", code: 0, stdout, stderr });
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          if (signal?.aborted || failure.code === "ABORT_ERR") return resolve({ kind: "aborted" });
          if (failure.code === "ENOENT" || failure.code === "EACCES")
            return resolve({ kind: "missing" });
          if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            return resolve({ kind: "overflow" });
          if (failure.killed) return resolve({ kind: "timeout" });
          resolve({
            kind: "exit",
            code: typeof failure.code === "number" ? failure.code : 1,
            stdout,
            stderr,
          });
        },
      );
      killLater(timeoutMs + killGraceMs, { kind: "timeout" });
      signal?.addEventListener("abort", onAbort, { once: true });
      // twg reads stdin when it is a pipe: close ours at once.
      child.stdin?.end();
    });
}

/**
 * What to tell a user twg will not serve. Sign-in runs plain `twg login` (the interactive login,
 * which makes the profile), so twg's own advice to run `twg login --new-profile <name>` is left
 * out: two different commands would be one too many.
 */
export function signedOutMessage(message: string): string {
  const cleaned = message
    .replace(
      /[;,.]?\s*(?:create it with|run)\s+`?twg login --new-profile[^\s`]*(?:\s+[^\s`.]+)?`?\.?/i,
      "",
    )
    .trim()
    .replace(/[;,]$/, "");
  if (/twg login/.test(cleaned)) return cleaned;
  return `${cleaned.replace(/\.$/, "")}. Run \`twg login\`.`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;
const NAMED = (value: unknown): string | undefined =>
  isRecord(value) ? text(value.name) : undefined;

/** Sprints in a sprint field's value: an array of objects with `boardId` and `state`. */
function sprintsOf(value: unknown): JiraSprint[] {
  if (!Array.isArray(value)) return [];
  const sprints: JiraSprint[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { id, name, state, boardId } = item;
    if (typeof id !== "number" || typeof boardId !== "number") continue;
    if (state !== "active" && state !== "future" && state !== "closed") continue;
    sprints.push({
      id,
      name: typeof name === "string" ? name : `Sprint ${id}`,
      state,
      boardId,
      ...(text(item.startDate) ? { startDate: text(item.startDate)! } : {}),
      ...(text(item.endDate) ? { endDate: text(item.endDate)! } : {}),
    });
  }
  return sprints;
}

const isSprintValue = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => isRecord(item) && "boardId" in item && "state" in item);

const time = (value: string | undefined): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
};
const byStart = (a: JiraSprint, b: JiraSprint) =>
  time(a.startDate) - time(b.startDate) || a.id - b.id;

/** The sprint that matters for a ticket: active, else the earliest future, else the last closed. */
function mainSprint(sprints: readonly JiraSprint[]): JiraSprint | undefined {
  return (
    sprints.find((sprint) => sprint.state === "active") ??
    sprints.filter((sprint) => sprint.state === "future").sort(byStart)[0] ??
    sprints
      .filter((sprint) => sprint.state === "closed")
      .sort(byStart)
      .at(-1)
  );
}

function statusCategory(issue: Record<string, unknown>) {
  const status = isRecord(issue.status) ? issue.status : {};
  const category = isRecord(status.statusCategory) ? status.statusCategory.key : undefined;
  return (STATUS_CATEGORIES as readonly unknown[]).includes(category)
    ? (category as JiraTicket["status"]["category"])
    : "new";
}

function ticketOf(
  issue: Record<string, unknown>,
  sprint: JiraSprint | undefined,
): JiraTicket | null {
  const key = text(issue.key);
  if (!key) return null;
  const status = isRecord(issue.status) ? issue.status : {};
  return {
    key,
    summary: text(issue.summary) ?? "",
    url: text(issue.url) ?? "",
    status: { name: text(status.name) ?? "Unknown", category: statusCategory(issue) },
    ...(NAMED(issue.priority) ? { priority: NAMED(issue.priority)! } : {}),
    ...(NAMED(issue.issuetype) ? { issueType: NAMED(issue.issuetype)! } : {}),
    ...(text(issue.updated) ? { updated: text(issue.updated)! } : {}),
    ...(sprint ? { sprint } : {}),
  };
}

export function createTwgClient(options: {
  run: TwgRunner;
  config: () => TwgConfig;
  timeoutMs?: number;
  now?: () => number;
}): JiraClient {
  const { run } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  /** The sprint field found by its shape, for the site it was found on. */
  let discovered: { site: string; id: string } | null = null;
  /** A lookup that found nothing, for the site and projects it asked about, until it is stale. */
  let missed: { scope: string; until: number } | null = null;

  /** Run one command and return its parsed JSON `data`. */
  async function call(args: readonly string[], signal?: AbortSignal): Promise<unknown> {
    const { site } = options.config();
    const result = await run([...(site ? ["--site", site] : []), ...args, ...OUTPUT_FLAGS], {
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    switch (result.kind) {
      case "missing":
        throw new JiraError("missing", "twg is not installed. Install it, then run `twg login`.");
      case "timeout":
        throw new JiraError(
          "error",
          `twg did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
        );
      case "overflow":
        throw new JiraError("error", "twg printed more output than Work reads.");
      case "aborted":
        throw new JiraError("error", "The read was cancelled.");
    }
    let body: unknown;
    try {
      body = JSON.parse(result.stdout);
    } catch {
      const detail = result.stderr.trim().split("\n")[0]?.slice(0, 200);
      throw new JiraError(
        "error",
        result.code === 0
          ? "twg printed output that is not JSON."
          : `twg failed (exit ${result.code})${detail ? `: ${detail}` : "."}`,
      );
    }
    const failure = isRecord(body) && isRecord(body.error) ? body.error : undefined;
    if (failure || result.code !== 0 || (isRecord(body) && body.ok === false)) {
      const code = text(failure?.code) ?? "";
      const kind = text(failure?.kind) ?? "";
      const message = text(failure?.message) ?? `twg failed (exit ${result.code}).`;
      if (/^AUTH/i.test(code) || /^auth/i.test(kind))
        throw new JiraError("signed-out", signedOutMessage(message));
      throw new JiraError("error", message);
    }
    return isRecord(body) ? body.data : undefined;
  }

  /** Project keys are checked by the settings; quoting keeps one that is a JQL word harmless. */
  const projectClause = () => {
    const keys = options.config().projectKeys;
    return keys.length ? ` AND project in (${keys.map((key) => `"${key}"`).join(", ")})` : "";
  };

  async function query(
    jql: string,
    fields: readonly string[],
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>[]> {
    const data = await call(
      [
        "jira",
        "workitem",
        "query",
        "--jql",
        jql,
        "--fields",
        fields.join(","),
        "--limit",
        String(TICKET_LIMIT),
      ],
      signal,
    );
    const issues = isRecord(data) ? data.issues : undefined;
    if (!Array.isArray(issues)) throw new JiraError("error", "twg's answer has no issues list.");
    return issues.filter(isRecord);
  }

  /**
   * The sprint field: the setting, else found by its shape on one of my tickets in a sprint. A
   * lookup that finds nothing is not repeated for a minute, so one read asks once, not per list.
   */
  async function sprintField(signal?: AbortSignal): Promise<string | null> {
    const { sprintField: configured, site, projectKeys } = options.config();
    if (configured) return configured;
    if (discovered?.site === site) return discovered.id;
    const scope = `${site}|${projectKeys.join(",")}`;
    if (missed?.scope === scope && now() < missed.until) return null;
    const data = await call(
      [
        "jira",
        "workitem",
        "query",
        "--jql",
        `assignee = currentUser() AND sprint is not EMPTY${projectClause()}`,
        "--fields",
        "*all",
        "--limit",
        "1",
      ],
      signal,
    );
    const issue = isRecord(data) && Array.isArray(data.issues) ? data.issues[0] : undefined;
    const id = isRecord(issue)
      ? Object.keys(issue).find(
          (each) => /^customfield_\d+$/.test(each) && isSprintValue(issue[each]),
        )
      : undefined;
    if (id) {
      discovered = { site, id };
      missed = null;
      return id;
    }
    missed = { scope, until: now() + MISS_MS };
    return null;
  }

  const fieldsFor = (sprint: string | null) => [
    "summary",
    "status",
    "priority",
    "issuetype",
    "updated",
    ...(sprint ? [sprint] : []),
  ];

  async function tickets(jql: string, signal?: AbortSignal) {
    const field = await sprintField(signal);
    const issues = await query(jql, fieldsFor(field), signal);
    return {
      truncated: issues.length >= TICKET_LIMIT,
      found: issues.map((issue) => ({
        issue,
        sprints: field ? sprintsOf(issue[field]) : [],
      })),
    };
  }

  /** Jira's text for a prompt, bounded; a document that cannot be read becomes a failure. */
  function plain(value: unknown, max: number): string {
    try {
      const text = adfToText(value);
      return text.length > max ? `${text.slice(0, max)}\n[cut: too long]` : text;
    } catch (error) {
      throw new JiraError(
        "error",
        `Jira's text could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    signIn: { command: ["twg", "login"], label: "Sign in to Jira" },

    async myTickets({ sprint, signal }) {
      const mine = "assignee = currentUser()";
      if (sprint === "any") {
        const { found, truncated } = await tickets(
          `${mine} AND statusCategory != Done${projectClause()} ORDER BY updated DESC`,
          signal,
        );
        return {
          truncated,
          tickets: found.flatMap(
            ({ issue, sprints }) => ticketOf(issue, mainSprint(sprints)) ?? [],
          ),
        };
      }
      if (sprint === "current") {
        const { found, truncated } = await tickets(
          `${mine} AND sprint in openSprints()${projectClause()} ORDER BY Rank`,
          signal,
        );
        return {
          truncated,
          tickets: found.flatMap(({ issue, sprints }) => {
            const active = sprints.find((each) => each.state === "active") ?? mainSprint(sprints);
            return ticketOf(issue, active) ?? [];
          }),
        };
      }
      const { found, truncated } = await tickets(
        `${mine} AND sprint in futureSprints()${projectClause()} ORDER BY Rank`,
        signal,
      );
      // Each board's next sprint is the future one that starts first, among the sprints my own
      // tickets are in; one with no start date comes after those that have one, by id.
      const next = new Map<number, JiraSprint>();
      for (const { sprints } of found)
        for (const each of sprints) {
          if (each.state !== "future") continue;
          const best = next.get(each.boardId);
          if (!best || byStart(each, best) < 0) next.set(each.boardId, each);
        }
      return {
        truncated,
        tickets: found.flatMap(({ issue, sprints }) => {
          const chosen = sprints.find((each) => next.get(each.boardId)?.id === each.id);
          return chosen ? (ticketOf(issue, chosen) ?? []) : [];
        }),
      };
    },

    async ticket(key, { signal } = {}): Promise<JiraTicketDetail> {
      if (!TICKET_KEY.test(key)) throw new JiraError("error", `${key} is not a Jira ticket key.`);
      const data = await call(["jira", "workitem", "get", key, "--comments"], signal);
      const issue = Array.isArray(data) ? data[0] : data;
      if (!isRecord(issue)) throw new JiraError("error", `twg found no ticket ${key}.`);
      // twg's `get` sends no custom fields today, so this usually finds no sprint; kept for the
      // setting, or a field with a sprint's shape, should a client send them.
      const field =
        options.config().sprintField ||
        Object.keys(issue).find((id) => /^customfield_\d+$/.test(id) && isSprintValue(issue[id]));
      const ticket = ticketOf(issue, mainSprint(field ? sprintsOf(issue[field]) : []));
      if (!ticket) throw new JiraError("error", `twg's answer for ${key} has no key.`);
      const raw = Array.isArray(issue.comments)
        ? issue.comments
        : isRecord(issue.comment) && Array.isArray(issue.comment.comments)
          ? issue.comment.comments
          : [];
      // The latest comments are the useful ones; each is cut to a size a prompt can hold.
      const comments: JiraComment[] = raw
        .filter(isRecord)
        .slice(-MAX_COMMENTS)
        .flatMap((comment) => {
          const body = plain(comment.body, MAX_COMMENT);
          if (!body) return [];
          const author = isRecord(comment.author) ? text(comment.author.displayName) : undefined;
          return [
            {
              ...(author ? { author } : {}),
              ...(text(comment.created) ? { created: text(comment.created)! } : {}),
              body,
            },
          ];
        });
      return { ...ticket, description: plain(issue.description, MAX_DESCRIPTION), comments };
    },
  };
}
