import type { SummaryModel } from "#surface";
import type { JobSnapshot } from "#src/jobs";

/** The `job.summary` view: what runs in the background of this session. */
export const JOB_SUMMARY_VIEW = "job.summary";

/**
 * The running jobs and watches, counted apart. Both are present at zero, so zero means "none"
 * and an absent view means pi-job is not loaded. Jobs end with this process, so both are `live`.
 */
export function jobSummaryModel(jobs: readonly JobSnapshot[]): SummaryModel {
  const running = jobs.filter((job) => job.status === "running");
  const watches = running.filter((job) => job.kind === "watch").length;
  return {
    counts: [
      {
        key: "running",
        label: "running",
        value: running.length - watches,
        tone: "accent",
        live: true,
      },
      { key: "watching", label: "watching", value: watches, tone: "accent", live: true },
    ],
  };
}
