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
  type SprintScope,
} from "../../shared/jira.ts";
import { adfToText } from "./adf.ts";
import { JiraError, type JiraClient } from "./types.ts";

/** How a `twg` run ended, as far as the client cares. */
export type TwgResult =
  | { kind: "exit"; code: number; stdout: string; stderr: string }
  | { kind: "missing" }
  | { kind: "timeout" }
  | { kind: "overflow" };

/** Run `twg` with these arguments. Tests pass a fake; `createTwgRunner` is the real one. */
export type TwgRunner = (
  args: readonly string[],
  options: { timeoutMs: number },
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
const LIMIT = "100";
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

/** The real runner: finds `twg` on each call, so installing it takes effect with no restart. */
export function createTwgRunner(options: { find?: () => string | null } = {}): TwgRunner {
  const find = options.find ?? findTwg;
  return (args, { timeoutMs }) =>
    new Promise<TwgResult>((resolve) => {
      const file = find();
      if (!file) return resolve({ kind: "missing" });
      const child = execFile(
        file,
        [...args],
        {
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, DO_NOT_TRACK: "1", NO_COLOR: "1" },
        },
        (error, stdout, stderr) => {
          if (!error) return resolve({ kind: "exit", code: 0, stdout, stderr });
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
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
      // twg reads stdin when it is a pipe: close ours at once.
      child.stdin?.end();
    });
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
}): JiraClient {
  const { run } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  /** The sprint field found by its shape, for the site it was found on. */
  let discovered: { site: string; id: string } | null = null;

  /** Run one command and return its parsed JSON `data`. */
  async function call(args: readonly string[]): Promise<unknown> {
    const { site } = options.config();
    const result = await run([...(site ? ["--site", site] : []), ...args, ...OUTPUT_FLAGS], {
      timeoutMs,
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
        throw new JiraError(
          "signed-out",
          /twg login/.test(message) ? message : `${message} Run \`twg login\`.`,
        );
      throw new JiraError("error", message);
    }
    return isRecord(body) ? body.data : undefined;
  }

  const projectClause = () => {
    const keys = options.config().projectKeys;
    return keys.length ? ` AND project in (${keys.join(", ")})` : "";
  };

  async function query(jql: string, fields: readonly string[]): Promise<Record<string, unknown>[]> {
    const data = await call([
      "jira",
      "workitem",
      "query",
      "--jql",
      jql,
      "--fields",
      fields.join(","),
      "--limit",
      LIMIT,
    ]);
    const issues = isRecord(data) ? data.issues : undefined;
    if (!Array.isArray(issues)) throw new JiraError("error", "twg's answer has no issues list.");
    return issues.filter(isRecord);
  }

  /** The sprint field: the setting, else found once by its shape on one of my tickets in a sprint. */
  async function sprintField(): Promise<string | null> {
    const configured = options.config().sprintField;
    if (configured) return configured;
    if (discovered?.site === options.config().site) return discovered.id;
    const data = await call([
      "jira",
      "workitem",
      "query",
      "--jql",
      `assignee = currentUser() AND sprint is not EMPTY${projectClause()}`,
      "--fields",
      "*all",
      "--limit",
      "1",
    ]);
    const issue = isRecord(data) && Array.isArray(data.issues) ? data.issues[0] : undefined;
    if (!isRecord(issue)) return null;
    for (const [id, value] of Object.entries(issue))
      if (/^customfield_\d+$/.test(id) && isSprintValue(value)) {
        discovered = { site: options.config().site, id };
        return id;
      }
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

  async function tickets(
    jql: string,
  ): Promise<{ issue: Record<string, unknown>; sprints: JiraSprint[] }[]> {
    const field = await sprintField();
    const issues = await query(jql, fieldsFor(field));
    return issues.map((issue) => ({ issue, sprints: field ? sprintsOf(issue[field]) : [] }));
  }

  return {
    async myTickets({ sprint }: { sprint: SprintScope }) {
      const mine = "assignee = currentUser()";
      if (sprint === "any") {
        const found = await tickets(
          `${mine} AND statusCategory != Done${projectClause()} ORDER BY updated DESC`,
        );
        return found.flatMap(({ issue, sprints }) => ticketOf(issue, mainSprint(sprints)) ?? []);
      }
      if (sprint === "current") {
        const found = await tickets(
          `${mine} AND sprint in openSprints()${projectClause()} ORDER BY Rank`,
        );
        return found.flatMap(({ issue, sprints }) => {
          const active = sprints.find((each) => each.state === "active") ?? mainSprint(sprints);
          return ticketOf(issue, active) ?? [];
        });
      }
      const found = await tickets(
        `${mine} AND sprint in futureSprints()${projectClause()} ORDER BY Rank`,
      );
      // Each board's next sprint is the future one that starts first, among the ones my tickets are in.
      const next = new Map<number, JiraSprint>();
      for (const { sprints } of found)
        for (const each of sprints) {
          if (each.state !== "future") continue;
          const best = next.get(each.boardId);
          if (!best || byStart(each, best) < 0) next.set(each.boardId, each);
        }
      return found.flatMap(({ issue, sprints }) => {
        const chosen = sprints.find((each) => next.get(each.boardId)?.id === each.id);
        return chosen ? (ticketOf(issue, chosen) ?? []) : [];
      });
    },

    async ticket(key: string): Promise<JiraTicketDetail> {
      if (!TICKET_KEY.test(key)) throw new JiraError("error", `${key} is not a Jira ticket key.`);
      const data = await call(["jira", "workitem", "get", key, "--comments"]);
      const issue = Array.isArray(data) ? data[0] : data;
      if (!isRecord(issue)) throw new JiraError("error", `twg found no ticket ${key}.`);
      // `get` brings every field: the setting, or the one that has a sprint's shape.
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
      const comments: JiraComment[] = raw.filter(isRecord).flatMap((comment) => {
        const body = adfToText(comment.body);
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
      return { ...ticket, description: adfToText(issue.description), comments };
    },
  };
}
