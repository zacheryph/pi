---
name: execute-roadmap
description: Carry out a chosen make-it-easy roadmap. Turns each step of docs/roadmaps/<yyyy-mm-dd>-<slug>.md into a todo with its dependencies, delegates ready steps to subagents, verifies every step against its "Done when" and "Verification" lines with a reviewer that did not do the work, and lands it either as local commits or as pull requests. With pull requests it gets each one green, hands it to the user for review when it is ready, waits for the merge, verifies the deploy where the repository has a way to, and only then starts the steps that depend on it. Keeps the roadmap document and the todo ledger in sync until the easy change lands or a step is blocked. Use when asked to execute, run, implement, deliver, ship, or continue a roadmap, or right after make-it-easy hands off.
---

# Execute a roadmap

make-it-easy plans; this skill carries the plan out. The roadmap document is the
plan of record, the `todo` ledger tracks progress, and subagents do the work. You
coordinate: you do not write the code yourself unless a step is trivial.

## Input

A roadmap written by make-it-easy, usually `docs/roadmaps/<yyyy-mm-dd>-<slug>.md`,
dated the day it was created. A roadmap named by its slug is the file named
`<yyyy-mm-dd>-<slug>.md`. Where this skill says slug, it means the name without
the date. If the user names none, list `docs/roadmaps/` and pick the one whose
`Status:` is `chosen` or `in progress`; ask only if more than one qualifies.

Optional limits from the user: "through step N", "only the Make it easy steps",
or "stop before the change". Without one, run until the last step lands or you
are blocked.

## Delivery

How a step lands, and so when it is done, is one choice for the whole run:

| Delivery          | A step lands as                                           | A step is done when                                                    |
| ----------------- | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Local**         | one commit on the roadmap branch (section 4)              | its verification passed and the commit exists                          |
| **Pull requests** | one or more pull requests someone else merges (section 5) | every one is merged and its deploy is verified, where that is possible |

Use pull requests when the user says to deliver, ship, push or open pull
requests, or when the ledger of a resumed run says so. If the user said
neither, ask once with `ask` (Local first). Record the choice in the
description of `<prefix>-done`, so a resumed run does not ask again.

Under either delivery the steps that depend on a step start only once it is
done. With pull requests that means after the merge and the deploy check, not
after the commit.

## Preconditions

Stop and say why, without creating todos, when:

- `Status:` is `draft`, or the document has no `## Decision`. The user has not
  chosen an option yet; offer to finish make-it-easy phase 4.
- An entry under `## Open questions` blocks the first step you would run. Ask it.
- The working tree has uncommitted changes you did not make. Ask whether to
  commit, stash, or stop.

## 1. Build the ledger

Call `todo_list` first. If tasks for this roadmap already exist
(same key prefix), this is a resume: reconcile instead of re-creating.

One todo per roadmap step, created with a single sparse `todo_upsert`, never `todo_replace`:

| Todo field    | From the step                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`         | `<prefix>-<n>`, where `<prefix>` is a short form of the slug (`lb-xrd-3`). Must match `^[a-z0-9][a-z0-9._-]{0,39}$`.                                                                                  |
| `subject`     | The step heading (verb phrase), up to 160 characters.                                                                                                                                                 |
| `description` | `Type`, `Does`, `Done when`, `Verification`, `Rollback`, and `Roadmap: docs/roadmaps/<yyyy-mm-dd>-<slug>.md step <n>`. Up to 2,000 characters; cut `Does` first, never `Done when` or `Verification`. |
| `dependsOn`   | The step's `Depends on`, mapped to keys. Steps without one depend on nothing.                                                                                                                         |

Also add one task, `<prefix>-done`, that depends on every step: "Roadmap
complete: update document status". The ledger holds at most 50 unfinished tasks; a
roadmap longer than that is not one roadmap, so stop and say so.

A step's task shows where the step is by itself: the workers it is handed to,
its worktree and its pull requests are links on the task, each with its current
state (`running`, `clean`, `checks failing`, `review requested`, `merged`), in
`todo_list` and in the note after a compaction. Write no stage, agent ID,
worktree path, branch or pull request URL into a task's `message`: a message is
for findings, blockers and outcomes. A step that waits on a pull request stays
`in_progress`, also while the user reviews it: its
`git_pr_request_review` item already puts it in front of the user, so it is not
listed twice. A step that cannot continue without the user (a decision, a
closed pull request, a failed deploy check) is set `waiting` instead, with a
`message` saying what the user must do and where; its dependents stay held
back. When the user answers, move it back to `pending` or `in_progress`
yourself. Only the main session sets `waiting`: run as a subagent, ask your
parent instead.

Set the document's `Status:` to `in progress` and update its `Updated:` date.

## 2. Run ready steps

A step is ready when it is `pending` and every `dependsOn` is `completed`. For
each ready step:

1. Mark it `in_progress`.
2. Spawn a worker with one `subagent_start` call that hands it the step's
   task, `handoff: { todo: { keys: [<key>] } }`, and, when the step gets a
   worktree, names its branch in the same handoff (below). Use
   `general-purpose` for implementation, `explore` for a step that only
   investigates, `plan` for a step that only designs. The brief is the step
   itself, plus:
   - the task key and the roadmap path, so the worker can read context;
   - the step's file scope, and the files other running workers own;
   - "Do not edit the roadmap document; leave the task `in_progress` and
     report back instead";
   - the report shape: outcome, changed files, verification run and its result,
     anything the step did not anticipate. Large output as a `stash_put` handle.

Subagents always run in the background: after starting the ready steps' workers,
end your turn, and each completion message wakes you to verify that step. A
completion message carries only the first 500 characters of a result, so the
report's large output arrives as a `stash_put` handle that you read with
`stash_get`.

Run every ready step, in parallel when there are several. With pull-request
delivery a step always gets a worktree (section 5 says from where). With local
delivery a single ready step runs in the main checkout, and several ready at
once each get their own worktree:

- Add `worktree: { branch: "<key>", base }` (the task key as the branch) to
  the worker's handoff, next to `todo`, and leave `cwd` out. `base` is the
  roadmap branch's current `HEAD` (with pull requests, the remote default
  branch: section 5). The call creates the worktree, or reuses the one this
  session has for the branch, and starts the worker in it.
- A step that spans repositories adds `repos: [...]`: the worker runs in one
  directory that holds each repository's worktree on that branch.
- One worker per step's branch. Name several branches with
  `worktree: { worktrees: [...] }` only when one worker must have them checked
  out at once. A step that opens stacked or split pull requests from one worker
  does that in one worktree, where the worker creates the branches; each pull
  request still shows on the task.

With local delivery, worktrees let parallel steps touch the same files; they
may then conflict when they land (section 4). With pull requests, steps whose
files overlap do not run in parallel at all (section 5). Either way, never run
a tidy step and a behavior step on the same files at once.

## 3. Verify each step

A worker finishing is not proof. For every implementation step:

1. Read the worker's report. If it changed files outside its scope, treat the
   step as failed.
2. Spawn a `review` (never the worker that implemented the step). Give it the
   task key, the step's `Done when` lines as its acceptance criteria, the
   `Verification` lines as the checks to run, and the diff range (the step's
   starting commit to the working tree). A step that ran in a worktree is
   reviewed there: name the same branch in `handoff: { worktree: { branch } }`.
3. On `Verdict: PASS`: commit (section 4). With local delivery, mark the task
   `completed` with a `message` that names the commit and the reviewer's
   evidence. With pull requests, record the same and go on to section 5; the
   task stays `in_progress`.
4. On `Verdict: FAIL`: send the original worker the reviewer's findings with
   `subagent_send` (its agent ID, from the task's links, and the findings as
   the message), then review again. Allow two
   repair rounds. On `Verdict: BLOCKED`, fix what kept the reviewer from checking
   (a missing service, a check that cannot run) or ask the user. After that,
   the step cannot continue without the user: set it `waiting`, with a
   `message` that records the failure and what you need from the user, and
   stop dispatching anything that depends on it.

The repository's own fast checks (`npm run check`, the touched workspaces'
tests) run in every verification, whether or not the step lists them.

## 4. Commit and record

- One commit per step, in roadmap order. Its subject is the step heading; its
  body names the roadmap and step number. Follow the repository's commit rules
  (for this repository: `git -c commit.gpgsign=false commit`).
- Never combine a tidy step and a behavior step in one commit.
- With local delivery, a step that ran in a worktree is committed there, on its
  branch, then landed on the roadmap branch in roadmap order with
  `git cherry-pick`. Hold a later step's commit in its worktree until every
  earlier step has landed. If the pick conflicts, rebase the step's branch onto
  the roadmap branch, send its worker the conflict with `subagent_send` (it
  keeps its `cwd`) to resolve, and verify again before landing. Once it has
  landed, remove the worktree with `git_worktree_remove` (its branch is kept;
  delete it with `git branch -d`). Do not push.
- In the roadmap document, add a line under the step when it lands:
  `**Landed:** <short sha> · <date>`, and with pull requests
  `**Landed:** <PR URL> · <merge sha> · <date>` once it is merged.

## 5. Deliver as pull requests

Skip this section with local delivery.

### What goes in a pull request

- A step that `Ships alone: yes` is one pull request.
- A step that says it opens several (one per package, per repository, per
  file) is that many, each on its own branch and worktree. The step is done
  when all of them are.
- A step that `Ships alone: no` shares the pull request of the step it cannot
  ship without: the one its reason names, otherwise the next step. One commit
  per step, in roadmap order. Their tasks move together.

### Branches and parallel work

Every pull request branches from the default branch as it is on the remote when
its work starts: name `base: "origin/<default>"` in the worker's
`handoff.worktree`, and have the worker run `git fetch origin` and `git rebase origin/<default>` before its
first edit. Never stack one pull request on another's branch.

Two pull requests can be open at once when neither's step depends on the
other's and their file scopes do not overlap. Open all of those together: a
step that opens twenty one-file pull requests opens twenty. Steps that touch
the same files without a `Depends on` between them go one at a time, in roadmap
order. A dependent step waits for the merge, so it starts from a default branch
that already holds what it builds on.

One session watches at most `maxWatches` pull requests (pi-git's setting,
default 10). When a step has more, open them in waves of that size and tell the
user the setting exists.

### From commit to merge

For each pull request, after its steps pass section 3:

1. **Open it.** The step's worker pushes the branch and opens the pull request:
   the title is the step heading, the body names the roadmap and step and
   follows the repository's template. The pull request then shows on the
   task with its state; nothing needs recording.
2. **Watch it.** Call `git_pr_watch { pr, until: "merged", timeoutSeconds: 86400 }`
   and end your turn. You hold every watch of the run: a watch in the main
   session survives a reload, and one owner hears everything. Do not let a
   worker start its own.
3. **Get it green.** When a report names failed checks, new reviews or
   comments, or a conflict with the base, send the worker that wrote the change
   the report with `subagent_send` and tell it to handle that with the
   babysit-pr skill while you keep the watch. It reports the new head SHA. The
   report that follows (`Head moved`) is that push. A changed head voids the
   earlier review for what changed: review that again before you treat the
   pull request as ready. A worker may rebase and force-push with lease the
   branch it created.
4. **Hand it to the user.** When checks are green on the head and no review
   thread waits on the worker, call
   `git_pr_request_review { pr, head, reason }` with the full head SHA the
   green checks ran on and the step as `reason`. If it refuses because the
   head moved, go back to step 3. The task's pull request link then reads
   `review requested`; keep the task `in_progress` and end your turn.
   For a step with many pull requests, request each as it goes green. A push after the handoff
   makes the request stale; once that head is green and reviewed again, hand
   it off again at the new head. When the result says no `git_pr_watch` keeps
   the request current, start the watch from step 2 again.
5. **Wait for the merge.** You never approve, merge, or turn on auto-merge on
   your own. The user merges, or their auto-merge does; the watch reports
   `Merged.` either way. When the user tells you reviewed pull requests can go,
   mark them all in one `git_pr_ready { prs, autoMerge }` call: it takes each
   head from its review request and refuses one that moved. Review comments
   that arrive meanwhile go back to step 3.
6. **Keep the watch alive.** A review can take days. When a watch reports that
   it timed out, was lost, or can no longer read the pull request, and the
   step is still open, read it with `git_pr_status` and watch again. Do the
   same for every open pull request after a restart: one `git_pr_status` and
   one `git_pr_watch` call can each name all of them.

A pull request closed without merging is the user's decision, and you do not
know why: set the step `waiting`, with a `message` that names the closed pull
request and asks whether to reopen it, rework the step, or drop it. Start
nothing that depends on it.

### After the merge

1. Add the `Landed:` line. pi-git removes the step's worktree on its own once
   every pull request on it has settled, at least one merged, and nothing in
   it is at risk; the branch is kept. A worktree link that reads
   `merged; kept: <reason>` names what holds it: hand that to the step's
   worker, or to the user when it is theirs.
2. **Verify the deploy, when the repository has a way to.** Look for it in this
   order: a skill whose description covers verifying a deploy or release of
   this repository; deploy instructions in the repository's agent instructions
   (`AGENTS.md`, `CLAUDE.md`); a post-merge check the step's `Verification`
   lines name. Give the first one found to a worker with the merge SHA. The
   worker turns it into a `job_watch` check that passes only when that
   revision is live and healthy, ends its turn, and reports the result with
   its evidence. A check still pending at `job_watch`'s four-hour limit is
   started again, not counted as a failure.
3. If there is no such way, do not invent one. Record
   `deploy not verified: no method for this repository` on the task and treat
   the step as done at the merge. List these in the final report.
4. When several pull requests of one step merge close together, one check
   against the newest merge covers them if the method checks the deployed
   revision.
5. **Passed:** mark the task `completed` with the merge SHA and the evidence.
   Its dependents are now ready (section 2).
6. **Failed: hold the line.** Start no new step and open no new pull request,
   anywhere in the roadmap. Work already running finishes its current run and
   pull requests already open stay open. Set the step `waiting`, with a
   `message` that names the failed check and the step's `Rollback` line, then
   stop and report what failed and the evidence. Never
   revert, and never open a revert pull request: that is the user's call.

## 6. When the plan is wrong

Workers will find things the roadmap did not. Classify each finding:

- **Inside the step** (a missed call site, a test to update): the worker handles
  it within the step.
- **New friction or a wrong assumption**: do not improvise a new plan. Add the
  finding to `## Open questions` with evidence, set the step `waiting` with a
  `message` that names the question and offers to return to make-it-easy
  phase 3 for the affected steps only, and stop.
- **Unrelated** (noticed, not needed): add it to `Noticed, not doing` and carry on.

## 7. Finish or stop

When `<prefix>-done` is ready, set the document's `Status:` to `done`, complete
the task, check `git_worktree_list` for worktrees this run left behind, and
report: steps landed with their commits or pull requests, verification evidence,
merges whose deploy was not verified and why, anything noted for later.

When you stop early (blocked, limit reached, a question), leave the ledger and
the document consistent and report:

- which steps landed, which wait on the user and for what, which are ready next;
- the agents worth resuming and the worktree each step's work is in, from the
  tasks' links;
- the pull requests still open, and which of them wait on the user;
- the exact question or decision you need from the user.

Resuming later is the same skill: step 1 reconciles the existing tasks with the
document's `Landed:` lines and continues from the first unfinished step. Each
step's links say where it is: its agents and whether they still run, its
worktree and its pull requests with their state. With pull requests, read the
ones the links name with one `git_pr_status` call: one that merged while
nothing was watching goes to "After the merge", and an open one is watched
again.

## The single roadmap view (Paseo with graph-tables installed)

Skip this section unless the host has the paseo-graph-tables plugin (see
`references/graph-tables.md`, _Is it present?_). When it is present, the run
gets **one** view in the explorer's Live Views — a source-backed table
titled `Roadmap / <slug>` — and that one view is updated in place for the
whole run. `show_view` creates a new entry on every call and has no update
or delete, so calling it again as steps move would pile stale copies into
Live Views; never do that.

1. **Register once, at the start of the run.** Run the generator into a
   stable directory, then pass `live-view.json` to `show_view` exactly
   once:

   ```bash
   node skills/execute-roadmap/references/roadmap-graph.mjs \
     --roadmap docs/roadmaps/<yyyy-mm-dd>-<slug>.md \
     --status ./status.json --out ./roadmap-graph/<slug>
   ```

   `live-view.json` is a table whose rows come from a `file` source on
   `table.json` with `refresh: 30`. Keep the returned `<<paseo-view:…>>`
   token and re-emit that same token in later replies.

2. **Update by regenerating the file, never by calling `show_view` again.**
   After a step lands, is prepared, or waits on the user, update the
   `--status` file and re-run the generator into the same `--out`. The
   source re-executes on refresh and the same view id shows the new state;
   the user sees one roadmap move, not a stack of snapshots. Mention the
   new counts in prose — the stored spec's summary carries none, because
   only rows refresh.
3. **Only one view per run.** No graph, stats or chart `show_view` calls for
   the same roadmap, and no `paseo-view` fences: an inline graph is for an
   explicit shape question in that reply, never a second explorer entry.
   If the daemon store was cleared (restart, plugin reload) the token is
   dead; register the same `live-view.json` once more and say so.

If file sources are disabled in the host's Graph & Tables settings, the
view cannot refresh: tell the user to enable them (Settings → Graph &
Tables) rather than registering static copies. The roadmap document and
todos stay the ledger either way. The reference carries the templates, the
status mapping (the plugin has no `waiting` or `ready`), and worked
examples from this repository's roadmaps.

## Rules

- The roadmap document wins. If the ledger and the document disagree, fix the
  ledger to match the document, unless a `Landed:` line or a commit proves
  otherwise.
- Never mark a step `completed` without a passing verification and a commit;
  with pull requests, not before the merge and the deploy check.
- Never approve or merge a pull request on your own, and never revert a merged
  one. `git_pr_ready` runs only when the user says reviewed ones can go.
- Never skip, disable, or weaken a test to make a step pass.
- Ask the user only for decisions the roadmap and the code cannot answer.
