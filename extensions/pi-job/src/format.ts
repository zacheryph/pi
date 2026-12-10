/** Model- and user-facing text (pure). */
import { formatDuration, markdownFence, markdownText, oneLine, plural } from "#foundations/format";
export { formatDuration } from "#foundations/format";
import { constants } from "node:os";
import type { JobSnapshot } from "#src/jobs";
import type { Tail } from "#src/tail";

export function jobTitle(job: JobSnapshot): string {
  return job.label ? job.label : oneLine(job.command, 80);
}

const SIGNAL_NAMES = new Map<number, string>(
  Object.entries(constants.signals).map(([name, n]) => [n as number, name]),
);

/**
 * "exit 0", "exit 143 (likely SIGTERM)", "signal SIGKILL", or "" when unknown. A status above
 * 128 is how bash reports death by signal (128+n), but a command can also exit with it, so the
 * signal is only named as likely. `signal` is set only when it was observed directly.
 */
export function exitText(
  exitCode: number | null | undefined,
  signal: string | null | undefined,
): string {
  if (typeof exitCode === "number") {
    const likely = exitCode > 128 ? SIGNAL_NAMES.get(exitCode - 128) : undefined;
    return likely ? `exit ${exitCode} (likely ${likely})` : `exit ${exitCode}`;
  }
  return signal ? `signal ${signal}` : "";
}

function durationOf(job: JobSnapshot, now: number): number {
  return (job.endedAt ?? now) - job.startedAt;
}

/** The facts after a job's headline: exit or checks, duration, the timeout that ended it. */
export function formatFacts(job: JobSnapshot, now = Date.now()): string[] {
  const facts: string[] = [];
  if (job.kind === "watch") {
    facts.push(`until ${job.until}`, `${job.checks ?? 0} ${plural(job.checks ?? 0, "check")}`);
    const last = job.lastCheck;
    if (last) {
      const status = last.timedOut
        ? "last check timed out"
        : last.inconclusive
          ? "last check inconclusive"
          : `last check ${exitText(last.exitCode, last.signal)}`;
      facts.push(status);
    }
  } else {
    const exit = exitText(job.exitCode, job.signal);
    if (exit) facts.push(exit);
  }
  facts.push(`after ${formatDuration(durationOf(job, now))}`);
  if (job.status === "timed_out") facts.push(`timeout ${job.timeoutSeconds}s`);
  return facts;
}

/** The single completion notification that wakes the agent. */
export function formatNotification(job: JobSnapshot, tail: Tail, now = Date.now()): string {
  const kind = job.kind === "watch" ? "Watch" : "Job";
  const head = [`${kind} ${job.id} ${job.status.replace("_", " ")}: ${jobTitle(job)}`];
  head.push(formatFacts(job, now).join(" · "));
  if (job.label)
    head.push(`${job.kind === "watch" ? "check" : "command"}: ${oneLine(job.command, 200)}`);
  head.push(`log: ${job.logPath}${job.logTruncated ? " (truncated at the size cap)" : ""}`);
  if (job.logError) head.push(`log write error: ${job.logError} (later output was not logged)`);
  if (job.error) head.push(`error: ${job.error}`);
  const which = job.kind === "watch" ? "last check output" : "output";
  if (tail.text === "") head.push(`(no ${which})`);
  else head.push(`${tail.truncated ? `${which} (tail)` : which}:`, tail.text);
  return head.join("\n");
}

/** The most output lines the summary shows: the model's notification carries the full tail. */
export const SUMMARY_TAIL_LINES = 12;

/**
 * The completion as a person reads it where the transcript is shown as text (an RPC host): a headline with
 * the outcome, exit and duration, then the end of the output in a code block.
 */
export function formatSummary(job: JobSnapshot, tail: Tail, now = Date.now()): string {
  const good = job.status === "succeeded" || job.status === "matched";
  const kind = job.kind === "watch" ? "Watch" : "Job";
  const facts = [
    `${good ? "✓" : "✗"} ${kind} **${markdownText(jobTitle(job))}** ${job.status.replace("_", " ")}`,
  ];
  const exit = job.kind === "watch" ? "" : exitText(job.exitCode, job.signal);
  if (exit) facts.push(exit);
  facts.push(formatDuration(durationOf(job, now)));
  const parts = [facts.join(" · ")];
  if (job.error) parts.push(`Error: ${job.error}`);
  const lines = tail.text.replace(/\n$/, "").split("\n");
  if (tail.text !== "") parts.push(markdownFence(lines.slice(-SUMMARY_TAIL_LINES).join("\n")));
  return parts.join("\n\n");
}

export function formatJobLine(job: JobSnapshot, now = Date.now()): string {
  const kind = job.kind === "watch" ? "watch" : "job";
  const parts = [`${job.id}`, kind, job.status];
  if (job.status !== "running") {
    const exit = job.kind === "watch" ? "" : exitText(job.exitCode, job.signal);
    if (exit) parts.push(exit);
  } else if (job.kind === "watch") {
    parts.push(`${job.checks ?? 0} checks`);
  }
  parts.push(formatDuration(durationOf(job, now)));
  return `${parts.join(" · ")} — ${jobTitle(job)}`;
}

export function formatJobList(jobs: JobSnapshot[], now = Date.now()): string {
  if (jobs.length === 0) return "No background jobs in this session.";
  const running = jobs.filter((j) => j.status === "running");
  const done = jobs.filter((j) => j.status !== "running");
  const out: string[] = [];
  if (running.length)
    out.push(`Running (${running.length}):`, ...running.map((j) => `  ${formatJobLine(j, now)}`));
  if (done.length)
    out.push(`Recent (${done.length}):`, ...done.map((j) => `  ${formatJobLine(j, now)}`));
  return out.join("\n");
}
