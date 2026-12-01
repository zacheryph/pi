# One-call delegation with linked tasks

Status: done · Updated: 2026-12-01

All fourteen steps landed between 2026-11-28 and 2026-11-29 (#249–#262).

## Goal brief

**Stated request:** Give pi-todo tasks structured links (agent, worktree, pull
request) and let `subagent_start`'s handoff provision pi-git worktrees the way it
already hands over pi-todo tasks. Retire a clean worktree on its own once its
linked pull request merges.

**True goal:** Delegating one task end to end (isolate it, implement, review,
open a pull request, merge, clean up) is one spawn per worker, and the system,
not the model, keeps track of which agent, worktree and pull request belong to
which task. A task's history then holds only what a person wants to read:
findings, blockers and outcomes.

**Consumers:**

- The orchestrating model (the orchestrate profile, the execute-roadmap skill,
  ad-hoc parallel delegation): fewer calls per step, nothing to copy between
  calls, one place to recover state after compaction, reload or
  `/subagent:switch`.
- You, in `/todo`, the todo widget, the dashboard and bb: each task row shows its
  live agent, its worktree and its pull request, with a link.

**Success criteria:**

- One `subagent_start` call creates (or reuses) a task's worktree and runs the
  agent in it. No `git_worktree_create` call and no `cwd` copied from one call
  to the next.
- A review or repair agent for the same task lands in the same worktree by
  naming the same branch.
- The model never names a workspace. Each main session's worktrees live under
  one directory, grouped by branch: an agent working across several
  repositories on one branch gets a `cwd` that holds those repositories and
  nothing else.
- Every task row shows the task's agent, worktree and pull request with their
  current state, in the TUI and in every `pi-surface` renderer, and the hidden
  todo note after compaction carries the same links.
- The orchestrate profile and execute-roadmap tell the model to write no stage,
  agent ID, worktree path, branch or pull request URL into a task's `message`.
- A worktree whose linked pull requests have all settled, at least one merged,
  and that holds nothing at risk is removed without a model call; its branch is
  kept.
- Every pull request an agent opens shows on its task, including stacked or
  split pull requests from branches it created inside one worktree.
- `extensions/pi-subagent/agents/orchestrate.md` and
  `skills/execute-roadmap/SKILL.md` lose their worktree and stage bookkeeping
  rules (today about 25 of execute-roadmap's 316 lines).

**Non-goals:** Changing Pi core or bb core. Making pi-subagent's core read any
handoff key. Merging, approving or reverting pull requests (still the user's).
Removing `git_worktree_create`: it stays for worktrees made without a spawn.
Handing tasks on from a delegated orchestrator (`delegation.ts:370`).

**Constraints:** `AGENTS.md` runtime rules: closure state; persist with
`pi.appendEntry` and replay; no per-request `context` messages; `pi-surface` for
what other UIs show; packages never import extensions. Removing a worktree must
never lose uncommitted or unbranched work (`atRisk`, `worktrees.ts:189`).

**Open to change:** pi-git, pi-todo, pi-subagent's tool guidance, the
orchestrate profile, the execute-roadmap and babysit-pr skills, the bb plugin's
todo tables, a shared package for a new contract. / **Off limits:** Pi and bb
core (not ours); the shape of `handoff.todo` (other callers rely on it).

**Appetite:** leave it better (the request asks for lasting structure, not the
smallest change).

**Facts established from the repo:**

- The handoff is a generic, frozen JSON bag forwarded to `prepare` and
  `session-created`; the core never reads it
  (`extensions/pi-subagent/src/lifecycle/child-lifecycle.ts:58`).
- pi-todo validates `handoff.todo` in a `tool_call` handler and binds claims on
  `subagent:session:created` (`extensions/pi-todo/src/delegation.ts:363`, `:383`).
- Pi lets a `tool_call` handler change a call's arguments by mutating
  `event.input` in place, and awaits async handlers
  (`@earendil-works/pi-coding-agent` `core/extensions/types.d.ts:1110`).
- `subagent_start` resolves `cwd` inside `execute`, after every `tool_call`
  handler has run (`extensions/pi-subagent/src/tools/agent-tool.ts:83`).
- pi-git already records which agents ran in which worktree from
  `subagent:session:created`'s `cwd` (`extensions/pi-git/src/index.ts:549`).
- pi-git knows each pull request's head branch (`extensions/pi-git/src/prs.ts:43`)
  and each worktree's branch (`extensions/pi-git/src/ledger.ts:27`), but never
  joins them.
- A child's pi-git hands its records to the parent's through the session tree
  (`extensions/pi-git/src/index.ts:135`), so a pull request a worker opens
  reaches the parent's ledger.
- After a compaction pi-todo sends a hidden note with the whole list
  (`extensions/pi-todo/src/index.ts:884`).
- Worktrees live at `<worktreeRoot>/<repo>/<branch>`, or
  `<worktreeRoot>/<workspace>/<repo>` when the model names a workspace
  (`extensions/pi-git/src/worktrees.ts:61`).
- Each pull request record names the subagent whose session first recorded it,
  `createdBy`, and adopted records keep it
  (`extensions/pi-git/src/prs.ts:90`).
- The session tree knows every session's main (root) session
  (`packages/pi-session-tree/src/index.ts:208`).
- Pi loads `AGENTS.md`/`CLAUDE.md` from a session's `cwd` and its ancestors
  only, never from directories below it
  (`@earendil-works/pi-coding-agent` `core/resource-loader.js:184`).

## Answers

| #   | Question                                                                                                          | Recommended                                                                                                                                               | Answer                                          | Source                                            | Status   |
| --- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------- | -------- |
| 1   | Can an extension change a tool call's arguments before it runs?                                                   | —                                                                                                                                                         | Yes: mutate `event.input` in a `tool_call` hook | `pi-coding-agent` `extensions/types.d.ts:1110`    | resolved |
| 2   | Does anything join a pull request to the worktree it came from?                                                   | —                                                                                                                                                         | No; both sides hold the branch                  | `pi-git/src/prs.ts:43`, `pi-git/src/ledger.ts:27` | resolved |
| 3   | Is task → agent kept after the agent ends?                                                                        | —                                                                                                                                                         | Only in memory and in claim journal ops         | `pi-todo/src/delegation.ts:247`                   | resolved |
| 4   | Retire merged worktrees by default, or behind an opt-in setting?                                                  | Default on                                                                                                                                                | Default on                                      | user                                              | resolved |
| 5   | Retire a merged worktree while a kept (resumable) agent is in it?                                                 | Yes, if clean                                                                                                                                             | Wait for no running agent                       | user                                              | resolved |
| 6   | Replace `workspace` with one directory per main session, and give a multi-worktree agent that directory as `cwd`? | Per session, grouped by branch: `cwd` is the branch directory                                                                                             | Go with grouping by branch                      | user                                              | resolved |
| 7   | An agent with several branches or pull requests in one repository?                                                | Separate worktrees only when it needs them at once; link pull requests by the agent that opened them; retire a worktree once all its pull requests settle | Yes                                             | user                                              | resolved |
| 8   | Does `subagent:session:created` fire again when `subagent_send` resumes an idle agent?                            | —                                                                                                                                                         | Only after release; `subagent:resuming` always  | `pi-subagent/src/lifecycle/subagent.ts:658`       | resolved |

## Inputs

| Input                                     | Consumer                                   | Today's source                                                                                | Producer / owner    | Problem                                             | Recommended supply                                                                                    |
| ----------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Worktree spec (branch, repos, base)       | pi-git, at spawn                           | Caller passes it to `git_worktree_create` in a turn of its own                                | Orchestrating model | An extra round trip; the result is copied by hand   | Caller passes it as `handoff.worktree` on `subagent_start` (rung 2, on the existing handoff contract) |
| The child's `cwd`                         | pi-subagent                                | Copied from `git_worktree_create`'s result (`agent-tool.ts:83`)                               | pi-git              | Paths travel through prose                          | pi-git sets `event.input.cwd` in its `tool_call` hook                                                 |
| The worktree a branch already has         | pi-git, for review and repair agents       | The model passes the same `cwd` again                                                         | pi-git ledger       | The model must remember the path                    | pi-git reuses the worktree at the branch's fixed path                                                 |
| Where a session's worktrees live          | pi-git, the agent's `cwd`                  | A `workspace` name the model invents and repeats on each create (`worktrees.ts:61`)           | Orchestrating model | Naming chores; nothing groups a session's worktrees | Derived: `<worktreeRoot>/<main session>/<branch>/<repo>`                                              |
| Task → agent                              | pi-todo rows and links                     | Claims (`delegation.ts:396`), dropped on release; prose `implementing (agent <id>)`           | pi-todo             | Lost when the agent ends                            | pi-todo keeps every agent that held a task, rebuilt from its claim journal                            |
| Agent → worktree, worktree → pull request | pi-todo rows, the restore note, retirement | `record.agents` (`index.ts:549`); no join to pull requests                                    | pi-git              | Visible only in git views; URL copied into messages | pi-git advertises links keyed by agent ID (contract below)                                            |
| Live state of each link                   | Task rows in `/todo`, bb, dashboard        | Each extension's own view                                                                     | Each producer       | Four places to reconcile                            | Carried on the link, re-advertised when it changes                                                    |
| Merge signal                              | Worktree retirement                        | `git_pr_watch` reports `Merged.` (`watch.ts:211`); the model then calls `git_worktree_remove` | pi-git              | Forgotten at the end of long runs                   | pi-git acts on its own merged observation                                                             |

**Contract: `handoff.worktree`** (owner pi-git; read in pi-git's `tool_call` hook)

- Shape: `{ branch: string, repos?: string[], base?: string }` for one branch
  in one or more repositories (default: the repository you are in), or
  `{ worktrees: [{ branch, repo?, base? }, …] }` for the rare agent that works
  on several branches.
- Layout: every worktree is at `<worktreeRoot>/<main session>/<branch>/<repo>`,
  where the main session is the session tree's root, so a delegated
  orchestrator's worktrees sit beside its parent's.
- Meaning: run this agent in those worktrees; create each that does not exist,
  reuse each that does. The `cwd` is the worktree for one repository, the
  branch directory for several (it holds only that branch's repositories), and
  the main session's directory for several branches, with the worktrees named
  in the agent's prompt.
- Binding: pi-git binds the agent to exactly the worktrees the handoff named,
  not to whatever its `cwd` contains.
- Conflicts: a `cwd` that is not the provisioned path blocks the call with a
  reason naming both. A failed create blocks the call with the git error.
- A call blocked later by another extension leaves the worktree in place; the
  next spawn for the branch reuses it, so nothing is orphaned.

**Contract: task links** (owner: `packages/pi-foundations/src/task-links.ts`,
step 5; producers pi-git, later pi-job or others; consumer pi-todo)

- Channel on the session's event bus, versioned payload
  `{ version: 1, agent, kind, id, label, url?, state?, at }`. `agent` is the
  pi-subagent agent ID, the one identity every side already shares; `kind` is
  `worktree` or `pr` today, and unknown kinds render generically; `url` is
  `https:` only; `state` is one short line (`clean`, `2 unpushed`, `checks
  failing`, `merged`).
- Meaning: the producer promises this item is part of the work agent `agent`
  does. Neither side holds the other's identifiers: pi-git never learns task
  keys, pi-todo never learns git paths.
- Consumer: pi-todo attaches the link to every task that agent holds or held,
  journals it (`pi.appendEntry`) so it survives replay without the producer, and
  keeps the newest state per `(kind, id)`.
- Absent: no link shown; nothing falls back to prose.
- Retrofit: pi-git announces on worktree binding, pull request join and every
  state change it already records.

## What exists

**Prior art:**

- The handoff slot and its `tool_call` + `session:created` pattern, proven by
  pi-todo (`delegation.ts:352-410`).
- `createWorktree` is already a plain function the tool wraps
  (`pi-git/src/index.ts:878`); `atRisk` and `removeWorktree` exist
  (`worktrees.ts:189`, `:217`).
- pi-git's agent binding from `cwd` (`index.ts:549`) and child-to-parent record
  adoption (`index.ts:135`).
- pi-todo already shows a delegated task's holder (`surface.ts:11`) and sends a
  hidden whole-list note after compaction (`index.ts:884`).
- Scenario tests for both halves: `test/scenarios/git-worktree.test.ts`,
  `test/scenarios/todo-delegation.test.ts`.

**Conventions to follow:** Each handoff key is validated and documented by its
owner, in its own tool guidance. Settings through `defineSettings`. State
changes reach the model as one hidden `triggerTurn: false` note. New views and
actions through `pi-surface`; the bb plugin's per-view tables follow the
`surface-view` skill. Cross-extension behaviour gets a scenario in `test/`.

**Friction:**

| Friction                                                                                              | Evidence (`file:line`)                                                                 | Blocks                                        | Fix cost | Verdict                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Worktree creation and its ledger append live inside the tool's `execute`                              | `pi-git/src/index.ts:876-905`                                                          | Provisioning from a hook                      | S        | Fix first: extract one `provision` used by both                                                                                               |
| Creating a branch that already has a worktree fails instead of reusing it                             | `pi-git/src/worktrees.ts:79-94`                                                        | Review and repair agents in the same worktree | S        | Fix first: reuse the worktree at the branch's path                                                                                            |
| The model invents and repeats a `workspace` name to group repositories                                | `pi-git/src/worktrees.ts:61`, `pi-git/src/index.ts:869`                                | One-call multi-repository spawns              | S        | Fix first: derive the layout from main session and branch                                                                                     |
| pi-git binds agents by `cwd`, so a `cwd` above several worktrees binds none                           | `pi-git/src/index.ts:555-558`                                                          | Links for the several-branch case             | S        | Fix first: bind the worktrees the handoff names                                                                                               |
| A `cwd` above the repositories loads none of their `AGENTS.md`                                        | `pi-coding-agent` `core/resource-loader.js:184`                                        | Repository rules in multi-repository agents   | —        | Work around: one repository gets its worktree as `cwd`; the prompt points a multi-repository agent at each repository's `AGENTS.md`, as today |
| A pull request from a branch that is not a worktree's own (stacked or split work) matches no worktree | `pi-git/src/ledger.ts:27` holds one branch per worktree                                | PR links, safe retirement                     | S        | Fix first: also link by `createdBy` (`prs.ts:90`)                                                                                             |
| Pull requests and worktrees are never joined                                                          | `pi-git/src/prs.ts:43`, `pi-git/src/ledger.ts:27`                                      | PR links, retirement                          | S        | Fix first                                                                                                                                     |
| Task → agent is lost when a claim is released                                                         | `pi-todo/src/delegation.ts:247`, `:283`                                                | Links for tasks whose agent ended             | S–M      | Fix first: keep holders per task, replayed from claim ops                                                                                     |
| No contract for one extension to annotate another's records                                           | — (missing seam)                                                                       | Links on task rows                            | M        | Fix first (the contract above)                                                                                                                |
| The skills use task messages as a scratchpad for stage, agent ID, path, branch and URL                | `skills/execute-roadmap/SKILL.md` §1–2, §5; `orchestrate.md` "Delegate and coordinate" | The noise the change removes                  | M        | Fix as the change itself                                                                                                                      |
| Retirement relies on the model calling `git_worktree_remove`                                          | `skills/execute-roadmap/SKILL.md` "After the merge" 1                                  | Retirement                                    | S        | Fix first (pi-git acts on merged)                                                                                                             |
| pi-git does not know whether an agent bound to a worktree is still running                            | `pi-git/src/index.ts:549` records ids only                                             | Safe retirement                               | S        | Work around: retire only when `atRisk` is clear; see answer 5                                                                                 |
| If pi-todo blocks a spawn after pi-git created its worktree, the worktree stays                       | `tool_call` handler order is load order                                                | Clean failure                                 | —        | Work around: reuse by branch makes the next try pick it up                                                                                    |

**Noticed, not doing:** A delegated orchestrator cannot hand tasks on
(`pi-todo/src/delegation.ts:370`). `git_worktree_create` could accept a task
key as its branch by default.

**Not examined:** The bb plugin's todo stack card code, beyond knowing it
renders pi-todo's surface views (step detail will cover it). pi-job as a second
link producer. Worktrees made by earlier sessions under the old layout (they
stay readable and removable; nothing moves them).

## Options

### Option A: Baseline — worktrees at spawn, prose for the rest

**Idea:** Add `handoff.worktree` (create or reuse) and retirement on merge to
pi-git, and rewrite the skills around them. Tasks get no links: the PR URL and
any stage still go into `message`.
**Steps:** 1. extract `provision` → 2. reuse by branch → 3. `handoff.worktree`
→ 4. join PR to worktree, retire on merge → 5. rewrite the skills.
**What it makes easy:** The round trip and the copied `cwd` go away; nothing
forgets a worktree.
**What it leaves behind:** Messages still carry URLs and stage; after
compaction the model still reconciles the todo note, the subagent roster card
and the git card.
**Cost:** S–M, all in pi-git and the skills.
**Risk and reversibility:** Low; each step is one pi-git change and reverts alone.
**Value timing:** Step 3 ships the one-call spawn.
**Choose it when:** The round trip is the real pain and task rows are fine as they are.

### Option B: Seam first — advertised links, joined by agent (recommended)

**Idea:** Option A, plus the task-links contract: pi-git advertises what each
agent's work produced (its worktree, its pull request, their state), and
pi-todo attaches those links to the tasks the agent held, shows them on every
row and in its restore note. Nobody writes identifiers into messages.
**Steps:** 1. extract `provision` → 2. per-session, per-branch layout (added
after the decision, answer 6) → 3. reuse by branch → 4. `handoff.worktree` → 5.
links contract module → 6. pi-todo keeps task holders → 7. pi-todo stores and
shows links (TUI, surface views, restore note) → 8. pi-git advertises worktree
links → 9. join PR to worktree, advertise PR links → 10. bb plugin task rows → 11. track running agents → 12. retire merged worktrees → 13. rewrite
orchestrate and the skills → 14. READMEs.
**What it makes easy:** Every input above. A new producer (pi-job, a deploy
check) can add a link with no pi-todo change.
**What it leaves behind:** One small contract to own; links are as current as
their producer's last announcement.
**Cost:** M–L, concentrated in pi-todo (steps 6–7).
**Risk and reversibility:** Medium: a new journal entry type in pi-todo. Each
step reverts alone; links are additive and render nothing when absent.
**Value timing:** Step 4 ships the one-call spawn; step 9 puts PR links on rows;
step 13 removes the ceremony.
**Choose it when:** You want task rows and the restore note to be the single
place state lives, and expect more producers.

### Option C: Typed `refs` on tasks, written by the model and by pi-git

**Idea:** Option A, plus `refs?: { agentId?, worktree?, branch?, pr? }` on
`TodoTask`, settable through `todo_upsert` and by pi-git, which reads the task
keys from `handoff.todo` on the same spawn and writes through a pi-todo event.
**Steps:** 1–3 as A → 4. `refs` in pi-todo's schema, journal and views → 5.
pi-git reads `handoff.todo.keys` and writes `worktree`/`branch` → 6. pi-git
writes `pr` → 7. retire on merge → 8. rewrite the skills.
**What it makes easy:** A literal, fixed field set; the model can fix a ref by hand.
**What it leaves behind:** pi-todo's schema names git concepts; pi-git reads
pi-todo's handoff shape; refs drift unless pi-git also writes state, at which
point it is Option B with fixed keys. The model is invited to write refs, which
is the prose habit in a new field.
**Cost:** M.
**Risk and reversibility:** Medium; a schema change in pi-todo is harder to
take back than an additive link entry.
**Value timing:** Same as B.
**Choose it when:** pi-git will stay the only producer and model-written refs matter.

### Compare

|                                | A                 | B                | C                       |
| ------------------------------ | ----------------- | ---------------- | ----------------------- |
| Effort                         | S–M               | M–L              | M                       |
| Effort before first value      | Steps 1–3         | Steps 1–4        | Steps 1–3               |
| Removes prose bookkeeping      | Partly (no paths) | Fully            | Mostly                  |
| Restore after compaction       | Three cards still | One todo note    | One todo note           |
| Coupling                       | None new          | Agent ID only    | pi-git ↔ pi-todo shapes |
| Next producer (pi-job, deploy) | Prose             | Announces a link | Schema change           |

### Recommendation

**Option B.** The goal is that the system, not the model, holds the task →
agent → worktree → pull request mapping, and the appetite is to leave the area
better. B is the only option where that mapping lives in one place without
pi-todo or pi-git learning each other's identifiers, and its first steps
are Option A's, so the one-call spawn ships before any contract work.
Choose A instead if links on rows turn out not to matter once the round trip
is gone; choose C if model-written refs are a requirement.

## Decision

**Option B**, chosen by the user on 2026-11-28, as recommended. Retirement is
on by default behind a setting (answer 4) and waits until no agent bound to the
worktree is running (answer 5), which adds step 11. Later the same day the user
chose to replace `workspace` with a per-session, per-branch layout (answer 6),
which adds step 2 and reshapes `handoff.worktree` (step 4).

## Roadmap

Steps 1–4 ship the one-call spawn on their own, before any contract work.

### Make it easy

### 1. Extract worktree provisioning from `git_worktree_create`

**Type:** tidy (behavior-preserving)
**Eases:** steps 2, 3 and 4 (friction: creation and its ledger append live inside the tool)
**Does:** Move `createWorktree` + `append(record)` + the "from" text out of the
tool's `execute` (`extensions/pi-git/src/index.ts:876-905`) into one closure
function, `provision(request, ctx, signal)`, that returns the record. The tool
calls it.
**Done when:** `git_worktree_create` behaves exactly as before and the tool body
is a call to `provision` plus its result text.
**Verification:** `npm run test:workspace -- pi-git` unchanged and green;
`test/scenarios/git-worktree.test.ts` green.
**Ships alone:** yes · **Rollback:** revert the commit
**Depends on:** — · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/249 · a8d00d2 · 2026-11-28

### 2. Lay out worktrees per main session and branch, and drop `workspace`

**Type:** the change (pi-git behavior)
**Eases:** steps 3 and 4 (friction: the model invents and repeats a workspace
name; nothing groups a session's worktrees)
**Does:** `worktreePath` (`extensions/pi-git/src/worktrees.ts:61`) becomes
`<worktreeRoot>/<main session>/<branch slug>/<repo name>`, where the main
session is the session tree's root (`root()`,
`packages/pi-session-tree/src/index.ts:208`), so a delegated orchestrator's
worktrees land in its parent's directory. `git_worktree_create` loses its
`workspace` parameter; its result names the branch directory as the `cwd` once
a second repository joins the branch. Records keep `workspacePath`, now set to
the branch directory, so the existing binding of an agent whose `cwd` is that
directory (`index.ts:557`) still works. Ledger records written under the old
layout stay readable, listable and removable; nothing moves them.
`removeWorktree` prunes an emptied branch and session directory. Update the
`workspace` lines in `git_worktree_create`'s guidance, pi-git's README layout
diagram, `skills/execute-roadmap/SKILL.md` §2 and `orchestrate.md`, which name
the parameter.
**Done when:** Two repositories created on branch `auth` sit side by side in
`<root>/<main session>/auth/`; a delegated session's worktree lands under the
main session's directory; an old-layout record still lists and removes.
**Verification:** pi-git unit tests for the path, a child session's path, old
records and directory pruning; `test/scenarios/git-worktree.test.ts` updated;
`npm run verify:bundle`; `npm run check`.
**Ships alone:** yes · **Rollback:** revert; new worktrees use the old layout again
**Depends on:** 1 · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/251 · 26d4758 · 2026-11-28

**Found:** with one repository on a branch, `git_worktree_create` returns the
worktree itself as the `cwd`, so its `AGENTS.md` loads; only once a second
repository joins does it return the branch directory. Git names every linked
worktree's admin directory after the last path part, so several branches of
one repository get `api`, `api1` and so on; they were checked to work
independently.

### 3. Reuse a branch's worktree instead of failing

**Type:** the change (pi-git behavior)
**Eases:** step 4, and review or repair agents reaching the same worktree
**Does:** The path is now fixed by main session, branch and repository, so
before creating, `provision` checks for a ledger record at that path that is
not `removed` and whose directory still exists, and returns it marked
`reused`. A `base` that disagrees with the record's base is an error naming
both. `git_worktree_create` says "Reusing worktree …" for a reused one.
**Done when:** Creating the same branch twice returns the same path and writes
no second ledger record; a removed or deleted worktree is created afresh.
**Verification:** pi-git unit tests for reuse, removed and missing records, and
a disagreeing `base`; `npm run check`.
**Ships alone:** yes · **Rollback:** revert; the tool fails on a second create again
**Depends on:** 2 · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/253 · 84638ba · 2026-11-28

**Found:** a `base` agrees when it names the same ref (even if the ref has
moved since) or the same commit. A removed or deleted worktree whose branch
still exists comes back on that branch with its commits, not cut fresh from
`base`, after any stale git registration is pruned.

### 4. Provision a worktree from `subagent_start`'s `handoff.worktree`

**Type:** contract
**Eases:** step 13 (no `git_worktree_create` turn, no copied `cwd`)
**Does:** pi-git registers a `tool_call` hook for `subagent_start`. When
`input.handoff.worktree` is present it validates the shape in Inputs, calls
`provision` (step 3) once per repository, and sets `event.input.cwd`: the
worktree for one repository, the branch directory for several. For the
several-branch form (`worktrees: [...]`) the `cwd` is the main session's
directory and pi-git appends one line to `event.input.prompt` naming each
worktree's path and branch, and that each repository's own `AGENTS.md` applies
there. A `cwd` that is already set and differs blocks the call with both paths;
a failed provision blocks it with the git error, keeping any worktree it
already made for reuse. On `subagent:session:created` pi-git binds the agent to
exactly the worktrees the handoff named (the handoff rides on that event),
alongside the existing `cwd` binding (`index.ts:549`). pi-git's tool guidance
documents the key and that a later agent naming the same branch lands in the
same worktree. It says to give each branch its own agent by default, and to
hand one agent several worktrees (`worktrees: [...]`, also several branches of
one repository) only when it must have them checked out at once, such as
porting a change between branches; an agent that works on branches one after
another (stacked or split pull requests) needs one worktree and creates the
branches there.
**Seam or contract:** `handoff.worktree` (see Inputs); relies on Pi's
documented in-place `event.input` mutation and on `cwd` being resolved inside
`execute` (`agent-tool.ts:83`).
**Done when:** One `subagent_start` with `handoff: { todo: { keys: ["a"] },
worktree: { branch: "a" } }` runs the agent on branch `a` in a new worktree,
the todo claim binds as before, and a second spawn naming branch `a` runs in
the same path. With `repos: ["api", "web"]` the agent's `cwd` holds exactly
those two worktrees; with `worktrees: [...]` on two branches, of one repository or two, its prompt
names both and pi-git lists the agent on each.
**Verification:** pi-git unit tests for the hook (one repository, several,
several branches, invalid, `cwd` conflict, provision failure part way); a new
bundle scenario,
`test/scenarios/worktree-handoff.test.ts`, covering create, reuse and the
pi-todo claim together; `npm run verify:bundle`.
**Ships alone:** yes · **Rollback:** revert; callers fall back to `git_worktree_create` + `cwd`
**Depends on:** 3 · **Size:** M

**Landed:** https://github.com/zacheryph/pi/pull/255 · 0feb48c · 2026-11-29

**Found:** the hook resolves every target before creating anything, and
rejects unknown keys and more than 10 worktrees. The child is bound by the
call's `toolCallId`. When a handoff names one repository but the branch
directory already holds others, the `cwd` is that repository's worktree, where
`git_worktree_create` would return the branch directory.

### 5. Define the task-links contract in a shared package

**Type:** contract
**Eases:** steps 7, 8 and 9
**Does:** Add `packages/pi-foundations/src/task-links.ts`: the channel name,
the `TaskLink` type, `announceLink(events, link)` (throws on a link that breaks
the contract), `onLink(events, handler)` (drops invalid links) and
`readLink(value)`, with size caps and `https:`-only URLs. Home: `pi-foundations`,
because a link travels between extensions on one session's own bus, which
matches its plain-data primitives; `pi-session-tree` is for reaching services in
other sessions. Documented in its README with a code sample and diagram.
**Seam or contract:** task links (see Inputs).
**Done when:** The module and its validator exist with tests for valid, oversized,
non-`https:` and unknown-kind links; nothing produces or consumes yet.
**Verification:** that package's tests; `npm run check`; `npm run verify:bundle`
(package boundary).
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/250 · 79a78b4 · 2026-11-28

### 6. Keep every agent that held a task

**Type:** tidy (behavior-preserving)
**Eases:** step 7 (friction: task → agent is dropped on release)
**Does:** pi-todo derives `holders: Map<taskKey, agentId[]>` from its claim
journal ops during replay and as claims are made, instead of keeping only the
last ended claim in memory (`delegation.ts:247`). Nothing shown changes yet.
**Done when:** After an agent ends, and after a reload, the holders of its tasks
still list it.
**Verification:** pi-todo replay tests across claim, release, reload and `/tree`;
`npm run test:workspace -- pi-todo`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/252 · 885f32b · 2026-11-28

**Found:** holders are rebuilt from the claim entries pi-todo already
journals, so no new entry type was needed; each task keeps its newest 20.

### 7. Show links on pi-todo's tasks

**Type:** the change (pi-todo behavior)
**Eases:** steps 10 and 13; delivers the "rows show agent, worktree, PR" criterion
**Does:** pi-todo listens on the task-links channel and journals each link
keyed by agent (newest state per `kind` + `id`) with `pi.appendEntry`, so
announcement order against the claim does not matter. A task's links are the
links of its holders (step 6), joined at render. Show them: one compact line
per task in the widget and `/todo` list (agent state, worktree branch and
state, `PR #n` and state), full rows with URLs in the task detail
(`todoTaskDetail`), as structured fields on pi-todo's surface views, and in the
hidden note sent after a change or compaction (`index.ts:884`). Also show the
holder's live agent state, which pi-todo already hears
(`subagent:completed` / `subagent:failed`).
**Done when:** A link announced for an agent appears on every task it held, in
the TUI, the surface views and the compaction note, and survives a reload with
no producer running.
**Verification:** pi-todo unit and rendering tests (narrow widths, ANSI and wide
Unicode, per the TUI spacing rule); `npm run test:workspace -- pi-todo`;
regenerate pi-todo's README images with the `tui-screenshot` skill.
**Ships alone:** yes (renders nothing until a producer announces) · **Rollback:** revert; journaled link entries are ignored
**Depends on:** 5, 6 · **Size:** M

**Landed:** https://github.com/zacheryph/pi/pull/254 · 1b1cc37 · 2026-11-29

**Found:**

- Links are journaled as `todo:link` entries, bounded at 20 per agent and 500
  in all. The claim release entry gained an optional `outcome`, so the
  agent's state survives a replay.
- A link change alone writes no hidden note: counting links as a change would
  make every later todo result look changed. A pull request that merges while
  the list is unchanged reaches the model through `todo_list` or the next
  note.
- A delegated subagent sees no links: they live in the parent's journal.

### 8. Announce worktree links from pi-git

**Type:** contract (retrofit producer)
**Eases:** step 13
**Does:** When pi-git binds an agent to a worktree (`index.ts:549`) and whenever
it re-measures that worktree's status, it announces `{ kind: "worktree", id:
path, label: branch, state }` for each bound agent.
**Done when:** A task handed to an agent in a worktree shows that worktree and
its status on its row; the status updates after `/git:refresh`.
**Verification:** pi-git unit tests; extend `test/scenarios/worktree-handoff.test.ts`
to assert the link on the task.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 4, 7 · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/258 · 1e8ed7a · 2026-11-29

### 9. Join pull requests to worktrees and announce PR links

**Type:** the change (pi-git behavior)
**Eases:** steps 12 and 13 (friction: pull requests and worktrees are never
joined; a pull request from a branch that is not a worktree's own matches none)
**Does:** Each pull request record, own or adopted from a child
(`index.ts:135`), is joined to worktrees in its repository:

- the worktree whose branch is its `headRef`, when there is one;
- otherwise every worktree of that repository bound to its `createdBy` agent
  (`prs.ts:90`), which covers stacked or split pull requests an agent opens
  from branches it made inside its worktree.

**Found:** "in its repository" needs each worktree repository's GitHub
identity, which the ledger does not hold: it comes from the `origin` remote,
looked up once per repository path and kept in the closure, so the join itself
(`pi-git/src/join.ts`) stays pure; a worktree with no GitHub `origin` joins
nothing. The fallback applies only to a record whose `origin` is `created`: a
subagent that only looked at a pull request (a reviewer) does not join it to
its worktrees, though it still gets the link as its `createdBy`. The join is
derived, so it can narrow: a pull request joined by its author before its
`headRef` was read moves to the worktree on that branch once it is, and links
already announced to the other worktrees' agents stay (task links have no
retraction). The restore card uses the same join; before, a known `headRef`
that matched no worktree joined nothing.

pi-git announces `{ kind: "pr", id: key, label: "PR #n", url, state }` for its
`createdBy` agent and for each agent bound to a joined worktree, and again
whenever the record's state changes (checks, review requested, merged, closed).
`git_worktree_list` and the `/git:worktrees` view show each worktree's joined
pull requests.
**Done when:** A worker that opens a pull request from its worktree makes
`PR #n` appear on its task with the current check state, and `Merged` once
merged; a second pull request it opens from another branch in the same
worktree appears too and is joined to that worktree.
**Verification:** pi-git unit tests for the join (own and adopted records,
`headRef` match, `createdBy` fallback, an agent bound to two worktrees of one
repository, no match); extend `test/scenarios/pr-watch.test.ts` or the new
scenario with a faked `gh`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 8 · **Size:** M

**Landed:** https://github.com/zacheryph/pi/pull/259 · 93b3619 · 2026-11-29

### 10. Show task links in bb's Todos card

**Type:** the change (bb plugin)
**Eases:** the "every renderer" success criterion
**Does:** The bb plugin's todo rows render step 7's link fields: PR as a link,
worktree branch and state, agent state, inside bb's 12px inset. The dashboard
picks them up from the surface view with no change; check it does.
**Done when:** A task with links shows them in bb and the dashboard.
**Verification:** in `bb-plugin/`, `npm run typecheck` and `npm test`;
`bb-shot.mjs --expand --check` passes (`bb-screenshot` skill); a dashboard check
by eye.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 7 · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/257 · 80cd230 · 2026-11-29

**Found:** the dashboard needed no change, but it shows links only as the
row's plain text segment, with nothing clickable. bb shows at most five links
and `+N`, using a new `moreLinks` count from pi-todo. A saved session still
shows its agent as `running`, because the agent state is not marked `live`.

### 11. Track which agents are running in each worktree

**Type:** tidy (behavior-preserving)
**Eases:** step 12 (answer 5: retirement waits for no running agent)
**Does:** pi-git keeps, in its closure, the set of bound agents whose run has
started and not yet reported (answer 8). In: `subagent:created`,
`subagent:queued`, `subagent:started`, `subagent:resuming` and
`subagent:session:created`. Out: `subagent:completed`, `subagent:failed`,
`subagent:resumed`, and `subagent:session:disposed` for the session the
current run opened, or with `kept` (a parent shutdown, which tells no
listener). An agent idle on open work (`subagent:waiting`) has not reported,
so it stays running. The set is emptied at `session_shutdown`, not at
`session_start`: pi-subagent's `session_start` runs first in the bundle and
announces each agent it reopens with `subagent:session:created`. A worktree's
running agents are its `createdBy` and `agents` that are in the set
(`WorktreeRuns.runningIn`, with `onEnd` for each run that ends;
`pi-git/src/running.ts`). Nothing acts on it yet.
**Found (answer 8):** a `subagent_send` to an agent whose session is still
live runs in that session, and only `createSubagentSession` announces
`subagent:session:created` (`pi-subagent/src/lifecycle/subagent.ts:658-660`,
`create-subagent-session.ts:475`); a released agent's transcript is reopened
under the same session id (`subagent.ts:888-896`). Every later run begins with
`subagent:resuming` (`subagent.ts:698-699`,
`observation/subagent-events-observer.ts:111-120`) and reports on
`subagent:resumed`, never on `subagent:completed` / `subagent:failed`
(`subagent.ts:1045-1046`, `subagent-events-observer.ts:140-146`). A parent
shutdown reports no outcome and disposes each session with `kept`
(`subagent.ts:1250-1258`). Pinned by
`pi-subagent/test/characterization/resume.test.ts`.
**Done when:** Unit tests show a worktree's running set across start, finish,
failure, resume with `subagent_send`, and reload.
**Verification:** `npm run test:workspace -- pi-git`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/256 · 6cd5eb7 · 2026-11-29

### 12. Retire a worktree once its linked pull requests have merged

**Type:** the change (pi-git behavior)
**Eases:** step 13 (no `git_worktree_remove` rule in the skills)
**Does:** A new pi-git setting, `retireMergedWorktrees` (default `true`,
declared with `defineSettings`). Whenever pi-git records a change (a joined
pull request read merged or closed by a watch, `git_pr_status`,
`/git:refresh` or any tool, a record a subagent hands up), it checks each
worktree's joined pull requests (step 9): a worktree is due to retire once
every one is merged or closed and at least one merged pull request is on the
worktree's own branch (its `headRef` is the worktree's branch: a head-branch
join). A pull request joined only through its `createdBy` agent (step 9's
fallback, which can join one pull request to several worktrees of one agent)
still holds the worktree while open, but merging alone never makes it due; one
whose `headRef` is unknown is not a head-branch join. A worktree due to retire
is removed with `removeWorktree` (branch kept, never forced) as soon as no
agent bound to it is running (step 11) and `atRisk` is clear; it is re-checked
when an agent ends, after a refresh re-measures the worktrees, and on
`session_start`. Uncommitted or unbranched work keeps it and says why in the
worktree's state (`git_worktree_list`, `/git:worktrees`, and the worktree link:
`merged; kept: uncommitted changes`). Each removal writes one hidden
`triggerTurn: false` note (`git:retired`) and updates the worktree link to
`removed`.
**Found:** no `retire` mark is stored. Whether a worktree is due is derived
from the ledger's worktree and pull request records each time (`src/retire.ts`),
like the join itself: the join can narrow as head branches are read, a pull
request joined later holds the worktree again with nothing to clear, and after
a reload the same records give the same answer once the repositories' `origin`
identities are looked up again. Only the main session retires: every
descendant's records reach its ledger, and its bus reports the runs of the
agents it started (a subagent that started others stays running while they
do). Only worktrees in the ledger and under the worktree root are removed.
Retirement runs one pass at a time, and a removal whose session shut down
meanwhile writes nothing; the next session finds the directory gone. A removal
git refuses is not retried until the next refresh. A descendant that later
finds a retired worktree's directory gone no longer turns the parent's
`removed` record into `missing`.
**Done when:** A merged, clean worktree with no running agent is gone without a
model call; one with a running agent goes when that agent ends; one with a
second pull request still open stays until that one settles; a dirty one stays
with the reason shown; the setting turns it all off.
**Verification:** pi-git unit tests for each case (one pull request, a stack
of two merging in turn, one merged and one closed, all closed, a running agent,
a dirty worktree, a merged pull request joined only through its author, the
setting off) and for a reload between merge and removal and two racing
triggers (`pi-git/test/retire.test.ts`); a bundle scenario for merge → retire
with a faked `gh` (`test/scenarios/worktree-retire.test.ts`).
**Ships alone:** yes · **Rollback:** set `retireMergedWorktrees: false`, or revert
**Depends on:** 9, 11 · **Size:** M

**Landed:** https://github.com/zacheryph/pi/pull/260 · f2cbfac · 2026-11-29

### The change

### 13. Delegate in one call and keep coordination out of task messages

**Type:** the change (agent profiles and skills)
**Does:**

- `skills/execute-roadmap/SKILL.md`: §2 starts each worker with one
  `subagent_start` carrying `handoff: { todo: { keys: [key] }, worktree: {
  branch: key, base } }` (with `repos` for a step that spans repositories) and
  sends the reviewer and repair rounds to the same branch. Drop the stage-as-`message` rule and the "record the agent ID / path /
  branch / URL" lines: the task's links show them. §5 "After the merge" loses
  `git_worktree_remove`. §7 resume reads the todo note's links instead of
  joining `git_worktree_list`, `git_pr_list` and the roster.
- `extensions/pi-subagent/agents/orchestrate.md`: the worktree bullet becomes
  `handoff.worktree`, with `repos` for several repositories on one branch and
  `worktrees` only when one worker needs several branches; drop "record each returned agent ID on its todo", "record
  the worktree path and branch", "record its URL on the task"; recovery after
  compaction starts from the todo note.
- `skills/babysit-pr/SKILL.md` and pi-git's and pi-subagent's tool guidance:
  name `handoff.worktree` where they name `git_worktree_create` + `cwd`.
- Both say: one agent per branch by default; several worktrees for one agent
  only when it needs them checked out at once; stacked or split pull requests
  from one agent come from one worktree, and each still shows on the task.
- `message` stays for findings, blockers and outcomes, and says so.

**Done when:** Neither profile nor skill tells the model to write a stage,
agent ID, path, branch or pull request URL into a task message, or to remove a
merged worktree; the execute-roadmap worktree and stage rules are gone.
**Verification:** `npm run verify:bundle`; `npm run check`; a `tui-screenshot`
scenario that runs one roadmap step through implement → review → PR → merge on
the scripted model and shows the task row with its links and no stage messages.
**Ships alone:** yes · **Rollback:** revert the text
**Depends on:** 4, 9, 12 · **Size:** M

**Landed:** https://github.com/zacheryph/pi/pull/261 · 4f618c2 · 2026-11-29

**Found:** pi-todo no longer writes "agent … ended … with this task in
progress" into a task's history when a worker's run ends; the agent link
shows how it ended. Local delivery in execute-roadmap still removes its own
worktrees after cherry-picking, since no pull request retires them.

### Clean up

### 14. Update the READMEs and the bundle map

**Type:** cleanup
**Does:** pi-git's and pi-todo's READMEs show `handoff.worktree`, links on task
rows and retirement in their At a glance lists; the root README's "Who imports
what" table and diagrams add the task-links module; regenerate the images whose
content changed (`docs-images.mjs`).
**Done when:** No README describes `git_worktree_create` + `cwd` as the way to
delegate, names `workspace`, or omits the new links.
**Verification:** `npm run check`; images regenerated.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 13 · **Size:** S

**Landed:** https://github.com/zacheryph/pi/pull/262 · 6d7975b · 2026-11-29

## Open questions

None.
