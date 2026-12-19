/**
 * pi-job — background shell jobs and watches that wake the agent when they finish.
 *
 * Thin pi adapter over JobManager and the session's work host: tool schemas, one work item per
 * job (see items.ts; the host delivers the completion messages, see packages/pi-work), the /job
 * command, the completion message's renderer (renderer.ts) and lifecycle cleanup. Only type
 * imports from pi itself, so tests can load it under plain `node` with a fake ExtensionAPI.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { userOutput } from "#foundations/user-output";
import { isAbsolute, resolve } from "node:path";
import { parentOf } from "#session-tree";
import { viewRegistry } from "#surface";
import { ensureWorkHost, type Json, type WorkMessage } from "#work";
import {
  formatJobList,
  formatJobLine,
  formatNotification,
  formatSummary,
  jobTitle,
} from "#src/format";
import { CUSTOM_TYPE, JobItems, WORK_OWNER } from "#src/items";
import { createCompletionRenderer } from "#src/renderer";
import { envLimit, JobManager, type JobSnapshot } from "#src/jobs";
import { defaultLogRoot, pruneLogs } from "#src/logs";
import {
  expireReloadOwner,
  highestJobId,
  sessionOwners,
  stopOrphans,
  takeReloadOwner,
  type Owner,
} from "#src/ownership";
import type { WatchProbe } from "#src/probe";
import {
  assertWatchable,
  createToolProbe,
  DEFAULT_MAX_CHECK_ERRORS,
  parseAllowList,
  parseToolCheck,
  toolCheckTitle,
  type ExecuteTool,
} from "#src/toolcheck";
import { JOB_SUMMARY_VIEW, jobSummaryModel } from "#src/summary";
import type { WatchUntil } from "#src/watch";

export { CUSTOM_TYPE };
export const MAX_TIMEOUT_SECONDS = 4 * 3600;
export const MIN_INTERVAL_SECONDS = 10;
export const MAX_INTERVAL_SECONDS = 3600;
export const DEFAULT_CHECK_TIMEOUT_SECONDS = 120;
export const NOTIFY_LINES = 40;
export const NOTIFY_BYTES = 4096;
export const OUTPUT_DEFAULT_LINES = 40;
export const OUTPUT_MAX_LINES = 200;
export const OUTPUT_BYTES = 16 * 1024;

export interface JobsExtensionOptions {
  logRoot?: string;
  maxRunning?: number;
  maxRunningWatches?: number;
  killGraceMs?: number;
  drainMs?: number;
  logCapBytes?: number;
  /** Test seam: receives the session's JobManager. */
  onManager?: (manager: JobManager) => void;
  /** Lower bound for job_watch intervalSeconds (tests use a smaller one). */
  minIntervalSeconds?: number;
}

const WAKE_NOTE =
  "Returns immediately. End your turn after starting: you are woken automatically when it finishes. Do not poll with job_list/job_read, sleep or bash loops.";
const CI_NOTE =
  "For CI, watch an immutable target: `gh run watch <run-id> --exit-status`, or the checks of a specific commit SHA — not a PR number, which can move to a newer commit while you wait. To wait on a pull request itself (its checks, reviews or merge), use git_pr_watch.";

const timeoutSchema = (description: string) => ({
  type: "number",
  minimum: 1,
  maximum: MAX_TIMEOUT_SECONDS,
  description,
});

export const startParams = {
  type: "object",
  properties: {
    command: {
      type: "string",
      minLength: 1,
      description:
        "Shell command, run with `bash -c` in its own process group; stdout+stderr go to a log file. stdin is closed.",
    },
    timeoutSeconds: timeoutSchema(
      `Hard limit in seconds (1–${MAX_TIMEOUT_SECONDS}); the whole process group is killed after it.`,
    ),
    cwd: { type: "string", description: "Working directory (default: session cwd)." },
    label: { type: "string", description: "Short name shown in the notification." },
  },
  required: ["command", "timeoutSeconds"],
  additionalProperties: false,
};

export function watchParams(minInterval = MIN_INTERVAL_SECONDS) {
  return {
    type: "object",
    properties: {
      check: {
        type: "string",
        minLength: 1,
        description:
          "Check command (bash -c), run repeatedly. Give exactly one of check or toolCheck.",
      },
      toolCheck: {
        type: "object",
        description:
          "Instead of check: call one Pi tool (e.g. an MCP tool) each interval, with no model involved. Only tools marked read-only, or allowed by PI_JOBS_WATCH_TOOLS, qualify. " +
          "Succeeds when the call succeeds and match (if given) holds. A failed call is inconclusive; 3 in a row end the watch. until: success or change only.",
        properties: {
          tool: { type: "string", minLength: 1, description: "Exact tool name." },
          args: {
            type: "object",
            description: "Arguments for the tool.",
            additionalProperties: true,
          },
          match: {
            type: "object",
            description:
              "Condition on the result (structured content, or the text parsed as JSON). The check's output becomes the selected value, so until:change compares only that value.",
            properties: {
              path: {
                type: "string",
                description:
                  "Dot path, e.g. `check_runs.0.status`; empty string for the whole result.",
              },
              equals: {
                description: "Holds when the value equals this (deep, key order ignored).",
              },
              in: { type: "array", description: "Holds when the value equals one of these." },
              contains: {
                type: "string",
                description: "Holds when the value (as text) contains this.",
              },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      intervalSeconds: {
        type: "number",
        minimum: minInterval,
        maximum: MAX_INTERVAL_SECONDS,
        description: `Delay between checks in seconds (${minInterval}–${MAX_INTERVAL_SECONDS}).`,
      },
      timeoutSeconds: timeoutSchema(`Give up after this many seconds (1–${MAX_TIMEOUT_SECONDS}).`),
      until: {
        type: "string",
        enum: ["success", "failure", "change"],
        description:
          "success (default): check exits 0. failure: check exits non-zero. change: exit code or output differs from the first check.",
      },
      checkTimeoutSeconds: timeoutSchema(
        `Per-check limit in seconds; a check that exceeds it is killed and counts as inconclusive. Default: min(${DEFAULT_CHECK_TIMEOUT_SECONDS}, timeoutSeconds).`,
      ),
      cwd: { type: "string", description: "Working directory (default: session cwd)." },
      label: { type: "string", description: "Short name shown in the notification." },
    },
    required: ["intervalSeconds", "timeoutSeconds"],
    additionalProperties: false,
  };
}

const idParams = {
  type: "object",
  properties: { id: { type: "string", minLength: 1, description: "Job id, e.g. j3." } },
  required: ["id"],
  additionalProperties: false,
};

export const outputParams = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, description: "Job id, e.g. j3." },
    tailLines: {
      type: "integer",
      minimum: 1,
      maximum: OUTPUT_MAX_LINES,
      description: `Lines from the end (default ${OUTPUT_DEFAULT_LINES}; at most ${OUTPUT_BYTES / 1024} KB).`,
    },
  },
  required: ["id"],
  additionalProperties: false,
};

function seconds(value: unknown, name: string, min: number, max: number, unit = "seconds"): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new Error(`${name} must be a number (${unit}).`);
  if (n < min || n > max)
    throw new Error(`${name} must be between ${min} and ${max} ${unit} (got ${n}).`);
  return n;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${name} must be a non-empty string.`);
  return value;
}

function resolveCwd(value: unknown, base: string): string {
  if (value === undefined || value === null || value === "") return base;
  const cwd = text(value, "cwd");
  return isAbsolute(cwd) ? cwd : resolve(base, cwd);
}

function result(textOut: string, details: unknown) {
  return { content: [{ type: "text" as const, text: textOut }], details };
}

interface SessionContext {
  sessionManager?: { getSessionId(): string; getEntries(): readonly any[] };
  isIdle?: () => boolean;
  signal?: AbortSignal;
  ui?: { notify?: (message: string, level: string) => void };
}

/** Snapshot for message/tool details, without bulky check output. */
function brief(job: JobSnapshot): JobSnapshot {
  const { lastCheck, ...rest } = job;
  return lastCheck ? { ...rest, lastCheck: { ...lastCheck, output: "" } } : rest;
}

export const LIVE_MANAGERS_KEY = Symbol.for("job:managers");

/**
 * One process-wide 'exit' hook for all extension instances (main session and subagents), so
 * many sessions do not pile up listeners. Keyed on a global symbol because each instance may
 * load its own copy of this module. A manager is in the set only while it owns processes, so
 * sessions disposed without session_shutdown do not leak.
 */
export function liveManagers(): Set<JobManager> {
  const key = LIVE_MANAGERS_KEY;
  const g = globalThis as unknown as Record<symbol, Set<JobManager> | undefined>;
  let set = g[key];
  if (!set) {
    const managers = new Set<JobManager>();
    set = g[key] = managers;
    process.on("exit", () => {
      for (const m of managers) m.killAllSync();
    });
  }
  return set;
}

export function createJobsExtension(options: JobsExtensionOptions = {}) {
  return function jobsExtension(pi: ExtensionAPI): void {
    const logRoot = options.logRoot ?? defaultLogRoot();
    const minInterval = options.minIntervalSeconds ?? MIN_INTERVAL_SECONDS;

    // The session's work host delivers what jobs finish with. Called first, so the host is
    // provided (and the session's run boundaries are wired) before our own session_start runs.
    const work = ensureWorkHost(pi);
    const output = userOutput(pi, "job:output");
    const views = viewRegistry(pi.events);
    pi.registerMessageRenderer(CUSTOM_TYPE, createCompletionRenderer());

    const live = liveManagers();
    // Latest context seen (pi's contexts read live state; a stale one throws).
    let ctxRef: SessionContext | undefined;
    const remember = (ctx: unknown) => {
      if (ctx && typeof ctx === "object") ctxRef = ctx as SessionContext;
    };

    /** The completion of a job as a work message: one block, with the bounded tail of its output. */
    const completion = (job: JobSnapshot): WorkMessage => {
      let tail = { text: "", truncated: false };
      try {
        tail = manager.notificationTail(job, NOTIFY_LINES, NOTIFY_BYTES);
      } catch {
        // An unreadable log must not keep the completion from arriving.
      }
      return {
        customType: CUSTOM_TYPE,
        content: [{ type: "text", text: formatNotification(job, tail) }],
        details: {
          completions: [
            {
              completionId: randomUUID(),
              job: brief(job) as unknown as Json,
              // The terminal's renderer shows it; the model reads it in `content`.
              output: tail,
            },
          ],
        },
        summary: formatSummary(job, tail),
      };
    };

    let manager: JobManager = new JobManager({
      logRoot,
      maxRunning: options.maxRunning,
      maxRunningWatches: options.maxRunningWatches,
      killGraceMs: options.killGraceMs,
      drainMs: options.drainMs,
      logCapBytes: options.logCapBytes,
      // Last line of defence against orphans if pi exits without session_shutdown.
      onActiveChange: (active) => {
        if (active) live.add(manager);
        else live.delete(manager);
      },
      onTerminal: (job) => items.finished(job),
    });
    let items: JobItems = new JobItems(manager, completion);
    options.onManager?.(manager);
    const token = {};
    let owner: Owner | undefined;
    let sessionId: string | undefined;
    let retired = false;

    /** Start a job's item. A job nobody can be woken for is stopped again. */
    const track = async (job: JobSnapshot): Promise<void> => {
      try {
        items.open(job);
      } catch (error) {
        await manager.kill(job.id).catch(() => {});
        throw error;
      }
    };

    // Every extension has started: the jobs that ended in a reload gap are completed now, so
    // nothing wakes the session while later extensions are still initializing. The first agent
    // start is the fallback for a mode that never emits resources_discover.
    pi.on("resources_discover", async (_e: unknown, ctx: unknown) => {
      remember(ctx);
      items.release();
      return undefined;
    });
    pi.on("before_agent_start", async (_e: unknown, ctx: unknown) => {
      remember(ctx);
      items.release();
      return undefined;
    });

    pi.on("session_start", async (event, ctx) => {
      remember(ctx);
      sessionId = ctx.sessionManager?.getSessionId();
      const owners = sessionOwners();
      if (sessionId) {
        const handoff = event.reason === "reload" ? await takeReloadOwner(sessionId) : {};
        const previous = handoff.owner;
        if (previous) {
          manager = previous.manager;
          items = previous.items;
          options.onManager?.(manager);
          ctxRef?.ui?.notify?.(
            `pi-job: re-adopted session ${sessionId}; job ids, watch loops and deadlines preserved (${
              manager
                .list()
                .filter((j) => j.status === "running")
                .map((j) => j.id)
                .join(", ") || "no running jobs"
            }).`,
            "info",
          );
        } else if (handoff.incompatible) {
          // Their items, if any, come back as lost from the host.
          ctxRef?.ui?.notify?.(
            `pi-job: incompatible reload handoff; stopped the old jobs/watches instead of adopting them. Inspect their recorded log paths${
              handoff.dropped?.length
                ? `: ${handoff.dropped.map((job) => `${job.kind} ${job.id} (log: ${job.logPath})`).join(", ")}`
                : ""
            }.`,
            "warning",
          );
        }
        owner = {
          version: 4,
          manager,
          items,
          token,
          alive: () => {
            try {
              return typeof ctx.isIdle === "function" ? (ctx.isIdle(), true) : undefined;
            } catch (error) {
              return /stale.*(?:session|runtime)/i.test(String(error)) ? false : undefined;
            }
          },
        };
        owners.set(sessionId, owner);
        manager.advanceSequence(highestJobId(ctx.sessionManager.getEntries()));
      }
      for (const notice of await stopOrphans(owners)) ctxRef?.ui?.notify?.(notice, "warning");
      for (const [id, pending] of owners) {
        // A session this one delegated to is reopened by this one (its agents are restored at
        // `session_start`), which takes its owner then: its handoff is not a mystery.
        if (!pending.token && pending.parent !== sessionId)
          ctxRef?.ui?.notify?.(
            `pi-job: session ${id} is awaiting reload handoff; ownership is unknown, so its jobs/watches were not stopped.`,
            "warning",
          );
      }
      try {
        pruneLogs(logRoot);
      } catch {}
      if (sessionId) {
        // Take back the items an earlier instance left open: this session's live jobs. The host
        // closes the rest as lost once startup is over, with a message the model sees.
        items.bind(
          () => work.host(),
          sessionId,
          () => views.changed(JOB_SUMMARY_VIEW),
        );
        work.host()?.adopt(WORK_OWNER, (item) => items.adopt(item));
      }
      // After a reload's handoff, so the view counts the jobs this instance took over.
      views.dispose();
      views.define({
        id: JOB_SUMMARY_VIEW,
        kind: "summary",
        title: "Jobs",
        model: () => jobSummaryModel(manager.list()),
      });
    });

    pi.on("session_shutdown", async (event) => {
      views.dispose();
      if (retired) return;
      if (event.reason === "reload" && owner && sessionId) {
        // Timers belong to Node, not the extension runtime. Keep their one manager
        // (including watch options/baseline/deadline), pipes and supervisors alive. The host
        // goes with this instance: what ends meanwhile waits for the replacement's host.
        items.suspend();
        owner.token = undefined;
        owner.parent = parentOf(sessionId);
        expireReloadOwner(sessionId, owner);
        retired = true;
        return;
      }
      if (sessionId && sessionOwners().get(sessionId)?.token === token)
        sessionOwners().delete(sessionId);
      // The items stay open in the transcript: the next start of this session reports them lost.
      items.dispose();
      try {
        await manager.shutdown();
      } finally {
        // Only now leave the exit-hook set; SIGKILL anything still alive first.
        manager.killAllSync();
        live.delete(manager);
      }
    });

    pi.registerTool({
      name: "job_start",
      label: "Start background job",
      description: `Run a long shell command in the background (builds, test suites, CI watches). ${WAKE_NOTE} ${CI_NOTE}`,
      promptSnippet: "Run long commands in the background; you are woken when they finish",
      promptGuidelines: [
        "For waits longer than a minute (CI, long builds, polling a condition) use job_start or job_watch, then end your turn; the completion notification wakes you. Never poll them.",
        "For CI, watch an immutable target (`gh run watch <run-id> --exit-status`, or checks for a specific commit SHA), not a PR number. To wait on a pull request itself, use git_pr_watch.",
      ],
      parameters: startParams as any,
      async execute(
        _id: string,
        params: any,
        _signal: unknown,
        _onUpdate: unknown,
        ctx: { cwd: string },
      ) {
        remember(ctx);
        const job = manager.start({
          command: text(params.command, "command"),
          timeoutSeconds: seconds(params.timeoutSeconds, "timeoutSeconds", 1, MAX_TIMEOUT_SECONDS),
          cwd: resolveCwd(params.cwd, ctx.cwd),
          label: typeof params.label === "string" ? params.label : undefined,
        });
        await track(job);
        return result(
          `Started job ${job.id} (${jobTitle(job)}), timeout ${job.timeoutSeconds}s.\nlog: ${job.logPath}\n` +
            "End your turn now; you will be woken when it finishes.",
          brief(job),
        );
      },
    } as any);

    pi.registerTool({
      name: "job_watch",
      label: "Watch condition in background",
      description:
        "Re-run a check command in the background every intervalSeconds until a condition holds or timeoutSeconds passes, with no model involvement. " +
        "Use when no blocking watcher exists (prefer job_start with e.g. `gh run watch <run-id> --exit-status` when one does). " +
        "With toolCheck it polls a read-only tool instead of a command, e.g. an MCP tool that reports CI status. " +
        `You are woken with the result and the last check's output. ${WAKE_NOTE}`,
      parameters: watchParams(minInterval) as any,
      async execute(
        _id: string,
        params: any,
        _signal: unknown,
        _onUpdate: unknown,
        ctx: { cwd: string; executeTool?: ExecuteTool },
      ) {
        remember(ctx);
        const timeoutSeconds = seconds(
          params.timeoutSeconds,
          "timeoutSeconds",
          1,
          MAX_TIMEOUT_SECONDS,
        );
        const until: WatchUntil = params.until ?? "success";
        if (!["success", "failure", "change"].includes(until))
          throw new Error("until must be success, failure or change.");
        if ((params.check == null) === (params.toolCheck == null))
          throw new Error("Give exactly one of check or toolCheck.");
        let check: string;
        let probe: WatchProbe | undefined;
        if (params.toolCheck != null) {
          if (until === "failure")
            throw new Error(
              "toolCheck supports until success or change; invert match instead of until failure.",
            );
          const spec = parseToolCheck(params.toolCheck);
          if (typeof ctx.executeTool !== "function")
            throw new Error(
              "toolCheck needs a Pi version whose tool context provides executeTool.",
            );
          assertWatchable(
            spec.tool,
            typeof pi.getAllTools === "function" ? pi.getAllTools() : [],
            parseAllowList(process.env.PI_JOBS_WATCH_TOOLS),
          );
          probe = createToolProbe(
            spec,
            ctx.executeTool.bind(ctx),
            envLimit(process.env, "PI_JOBS_MAX_CHECK_ERRORS") ?? DEFAULT_MAX_CHECK_ERRORS,
          );
          check = toolCheckTitle(spec);
        } else {
          check = text(params.check, "check");
        }
        const job = manager.watch({
          check,
          probe,
          intervalSeconds: seconds(
            params.intervalSeconds,
            "intervalSeconds",
            minInterval,
            MAX_INTERVAL_SECONDS,
          ),
          timeoutSeconds,
          checkTimeoutSeconds:
            params.checkTimeoutSeconds == null
              ? Math.min(DEFAULT_CHECK_TIMEOUT_SECONDS, timeoutSeconds)
              : seconds(params.checkTimeoutSeconds, "checkTimeoutSeconds", 1, MAX_TIMEOUT_SECONDS),
          until,
          cwd: resolveCwd(params.cwd, ctx.cwd),
          label: typeof params.label === "string" ? params.label : undefined,
        });
        await track(job);
        return result(
          `Started watch ${job.id} (${jobTitle(job)}) until ${until}, every ${params.intervalSeconds}s, timeout ${timeoutSeconds}s.\n` +
            `log: ${job.logPath}\nEnd your turn now; you will be woken when it finishes.`,
          brief(job),
        );
      },
    } as any);

    pi.registerTool({
      name: "job_list",
      label: "List background jobs",
      description:
        "List this session's background jobs and watches, running and recent. Not for waiting: completion wakes you automatically.",
      parameters: { type: "object", properties: {}, additionalProperties: false } as any,
      async execute() {
        const jobs = manager.list();
        return result(formatJobList(jobs), { jobs: jobs.map(brief) });
      },
    } as any);

    pi.registerTool({
      name: "job_read",
      label: "Background job output",
      description: `Bounded tail of a background job's log (at most ${OUTPUT_MAX_LINES} lines / ${OUTPUT_BYTES / 1024} KB). Use after a completion notification when you need more output; do not use it to poll a running job.`,
      parameters: outputParams as any,
      async execute(_id: string, params: any) {
        const id = text(params.id, "id");
        const lines =
          params.tailLines == null
            ? OUTPUT_DEFAULT_LINES
            : Math.floor(seconds(params.tailLines, "tailLines", 1, OUTPUT_MAX_LINES, "lines"));
        const job = manager.get(id);
        const tail = manager.output(id, lines, OUTPUT_BYTES);
        const head = `${formatJobLine(job!)}\nlog: ${job!.logPath}`;
        const body =
          tail.text === ""
            ? "(no output yet)"
            : `${tail.truncated ? "output (tail):" : "output:"}\n${tail.text}`;
        return result(`${head}\n${body}`, brief(job!));
      },
    } as any);

    pi.registerTool({
      name: "job_kill",
      label: "Stop background job",
      description:
        "Stop a running background job or watch: SIGTERM to its whole process group, SIGKILL after a grace period. Returns the final state; no completion notification follows.",
      parameters: idParams as any,
      async execute(_id: string, params: any) {
        const before = manager.get(text(params.id, "id"));
        const job = await manager.kill(params.id);
        items.cancel(job.id);
        const prefix = before && before.status !== "running" ? "Already finished: " : "Stopped: ";
        return result(`${prefix}${formatJobLine(job)}\nlog: ${job.logPath}`, brief(job));
      },
    } as any);

    pi.registerCommand("job", {
      description: "List background jobs; `/job kill <id>` stops one",
      handler: async (args: string, ctx: any) => {
        const [sub, id] = args.trim().split(/\s+/);
        if (sub === "kill") {
          if (!id) return output.show(ctx, "Usage: /job kill <id>", "warning");
          try {
            const job = await manager.kill(id);
            items.cancel(job.id);
            output.show(ctx, `Stopped: ${formatJobLine(job)}`, "info");
          } catch (err) {
            output.show(ctx, (err as Error).message, "error");
          }
          return;
        }
        if (sub) return output.show(ctx, "Usage: /job [kill <id>]", "warning");
        output.show(ctx, `${formatJobList(manager.list())}\nlogs: ${logRoot}`, "info");
      },
    });
  };
}

export default createJobsExtension();
