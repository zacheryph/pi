# Cost and time per task

Status: draft · Updated: 2026-11-30

Wireframes of every screen this changes, on one worked example, are in the
concept page [`2026-11-30-task-cost-and-time.html`](2026-11-30-task-cost-and-time.html);
open it in a browser. It is also a private artifact owned by the repository
owner: <https://claude.ai/artifact/4P2jm9KDVj9DVBDFzKjySo>.

## Goal brief

**Stated request:** Show tokens, cost and elapsed time on each pi-todo task, a
total across a session and all its subagents in the todo widget and the
dashboard, and an optional `budget` on `subagent_start` that moves an agent's
task to `waiting` instead of letting it go on spending.

**True goal:** You can answer "what did this piece of work cost, and how long
did it take?" from the task list, without opening transcripts, and a delegated
agent can never spend much more than you allowed without stopping to ask.
Everything needed already exists in pieces: session usage, per-agent token
counts, task holders and task history. What is missing is joining them, and
keeping them across a reload.

**Consumers:**

- You, in `/todo`, the todo widget, the dashboard and bb: each task's cost,
  tokens and time; one total for the whole session tree.
- The orchestrating model (the orchestrate profile, execute-roadmap): a budget
  per spawn, and a task that waits when it is spent, as other blocked tasks do.

**Success criteria:**

- A task delegated to one or more subagents shows their combined tokens and
  cost, and how long it was `in_progress`, in the TUI and in every `pi-surface`
  renderer.
- Those numbers survive `/reload`, a restart and compaction.
- The todo widget and the dashboard show one total for the main session plus
  every descendant subagent, nested ones included.
- `subagent_start({ budget })` warns the agent before the limit and stops it at
  the limit. Its task becomes `waiting`, and you can raise the budget or stop
  from the attention queue.
- With no budget given, nothing changes: no new limit, no new prompt text.

**Non-goals:** Changing Pi or bb core. Pricing models Pi has no price for.
Billing or invoicing. Charts. A whole-session spending cap (see open questions).

**Constraints:** `AGENTS.md` runtime rules: state in closures; persist with
`pi.appendEntry` and replay on `session_start`/`session_tree`; no per-request
`context` messages; `pi-surface` for what other UIs show; packages never import
extensions. Tool output stays bounded.

**Open to change:** pi-subagent's usage accounting, its persisted record and
lifecycle event payloads; pi-todo's journal, rows and surface view; the bb
plugin's todo tables; the dashboard; the orchestrate profile and the
execute-roadmap skill. / **Off limits:** Pi and bb core; the shape of
`handoff.todo`; the meaning of the existing `tokens` figure (see friction).

**Appetite:** leave it better: the numbers should be right after a restart, not
just in the happy path.

**Facts established from the repo:**

- A session's billed totals, cost included, are already computed from its whole
  session file (`extensions/pi-system-insights/src/session/usage.ts:20`) and
  published on the core session view as `usage`
  (`packages/pi-surface/src/session.ts:73`, `:102`). The dashboard
  (`extensions/pi-dashboard/src/hub/page.ts:1231`) and bb
  (`bb-plugin/ui/session-tab.tsx:159`) show it. It covers one session file
  only: a subagent's usage is in the subagent's own file.
- pi-subagent keeps per-agent `input`, `output` and `cacheWrite` from each
  assistant `message_end` (`extensions/pi-subagent/src/observation/record-observer.ts:69`).
  It drops the message's `cost` and `cacheRead`. Leaving out `cacheRead` is
  deliberate for the token figure, because each turn re-reads the cached prefix
  (`extensions/pi-subagent/src/lifecycle/usage.ts:3`).
- Per-agent usage is in memory only. The persisted record has no usage field
  (`extensions/pi-subagent/src/persisted-record.ts:36`). An agent rebuilt from
  its saved record starts again at zero (`extensions/pi-subagent/src/lifecycle/subagent-manager.ts:598`).
  The displays show tokens only while the agent is live
  (`extensions/pi-subagent/src/observation/snapshot.ts:42`).
- `subagent:completed` and `subagent:failed` already carry `tokens`
  (`input`, `output`, `total`) and `durationMs` for the run
  (`extensions/pi-subagent/src/observation/notification.ts:172`,
  `extensions/pi-subagent/src/observation/subagent-events-observer.ts:78`).
  pi-todo already listens to both to release claims
  (`extensions/pi-todo/src/delegation.ts:410`).
- pi-todo keeps every agent that held a task, up to 20
  (`extensions/pi-todo/src/claims.ts:108`). It joins task links to tasks
  through those holders only when it shows them, so a link that arrives before
  its claim still shows (`extensions/pi-todo/src/links.ts:1`). This is the same
  join that per-agent usage needs.
- Each task records its status changes with timestamps
  (`extensions/pi-todo/src/activity.ts:17`), but only the last 10
  (`extensions/pi-todo/src/activity.ts:14`). A task that changes status often
  loses its first `in_progress`.
- Turn limits already have the warn-then-stop shape a budget needs: a recorded
  phase, a wrap-up warning before the ceiling, then a stop
  (`extensions/pi-subagent/src/lifecycle/turn-limits.ts:21`, `:44`). `max_turns`
  is set in an agent's frontmatter (`extensions/pi-subagent/src/config/custom-agents.ts:97`)
  and can be locked per invocation (`extensions/pi-subagent/src/config/invocation-config.ts:7`).
- A task can already be `waiting` with what it needs from you, and you can
  answer it from the attention queue
  (`docs/roadmaps/2026-11-27-waiting-tasks.md`, steps 4–5).

## Answers

| #   | Question                                                            | Recommended                                           | Answer                                                | Source                                              | Status   |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- | -------- |
| 1   | Does Pi already compute cost for a session?                         | —                                                     | Yes, from `usage.cost.total` on each message          | `pi-system-insights/src/session/usage.ts:20`        | resolved |
| 2   | Do a subagent's tokens survive a reload?                            | —                                                     | No: in memory only; rebuilt agents start at zero      | `pi-subagent/src/lifecycle/subagent-manager.ts:598` | resolved |
| 3   | Does pi-todo already see per-run usage?                             | —                                                     | It receives it on `subagent:completed` and ignores it | `pi-todo/src/delegation.ts:410`                     | resolved |
| 4   | Is there a limit mechanism to copy for budgets?                     | —                                                     | Turn limits: warn, then stop                          | `pi-subagent/src/lifecycle/turn-limits.ts:44`       | resolved |
| 5   | Budget unit: USD, tokens, or both?                                  | Both, USD first                                       | —                                                     | —                                                   | open     |
| 6   | One agent holding several tasks: how is its spend attributed?       | Show it on each, never sum tasks into a total         | —                                                     | —                                                   | open     |
| 7   | Count the main session's own work on a task (no subagent)?          | Time yes, cost no (v1)                                | —                                                     | —                                                   | open     |
| 8   | At the limit: stop, or pause and ask?                               | Warn at 80%, stop at 100%, task `waiting`             | —                                                     | —                                                   | open     |
| 9   | Default budget when the spawn gives none?                           | None; opt-in setting                                  | —                                                     | —                                                   | open     |
| 10  | Does the model see cost (tool results, `todo_list`)?                | Yes in results and `todo_list`; never in hidden notes | —                                                     | —                                                   | open     |
| 11  | Elapsed time: time spent `in_progress`, or the agents' active time? | Time `in_progress`                                    | —                                                     | —                                                   | open     |
| 12  | Should execute-roadmap set a budget per step, and from where?       | Optional `Budget:` line per step                      | —                                                     | —                                                   | open     |

## Inputs

| Input                           | Consumer                   | Today's source                                         | Producer / owner | Problem                                           | Recommended supply                                                                                           |
| ------------------------------- | -------------------------- | ------------------------------------------------------ | ---------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Per-agent cost                  | pi-todo, displays, budget  | Not kept: dropped at `record-observer.ts:69`           | pi-subagent      | Only tokens are kept                              | Keep `cost` (and `cacheRead`) beside the existing figures                                                    |
| Per-agent usage after a reload  | pi-todo, displays          | Nowhere                                                | pi-subagent      | Lost on reload; rebuilt agents start at zero      | Optional `usage` on the persisted record, seeded back on rebuild                                             |
| Usage of an agent's descendants | Session-tree total         | Each child's own pi-subagent, in that child's session  | pi-subagent      | A parent sees only its direct children            | Each agent's record carries a `tree` total its own pi-subagent keeps; the parent adds direct children's      |
| Usage reaching pi-todo          | Task rows                  | `subagent:completed` payload (tokens only, at run end) | pi-subagent      | No cost; nothing while the agent is still running | Same events, payload gains `usage`; one throttled `subagent:usage` while running                             |
| Which agents worked on a task   | Per-task totals            | pi-todo's holders (`claims.ts:108`)                    | pi-todo          | None                                              | Join at display time, as links do                                                                            |
| Time a task was in progress     | Task rows                  | Status history, last 10 only (`activity.ts:14`)        | pi-todo          | Truncated history loses the first `in_progress`   | Keep `activeMs` and `activeSince` on each task, outside the bounded history                                  |
| Main session's usage            | Session-tree total         | Core session view `usage` (`session.ts:102`)           | system-insights  | None                                              | Read as is; the total adds the subagent tree to it                                                           |
| Budget                          | pi-subagent's run loop     | Nothing                                                | spawn / profile  | No such parameter                                 | `subagent_start({ budget })`, `max_cost` frontmatter, an optional default setting; lockable like `max_turns` |
| "Stopped on budget" signal      | pi-todo (to set `waiting`) | Nothing                                                | pi-subagent      | Run outcomes have no budget case                  | A `budget` run outcome on the existing completion event                                                      |

No new shared contract. pi-subagent is the only producer and pi-todo the only
consumer, and both have the same owner, so the existing `subagent:*` events
carry the data (the skill's rule: one producer, one consumer, one owner, pass a
parameter). If a second producer of agent usage ever appears, that is when to
move it into `pi-foundations` beside task links.

## What exists

**Prior art:** `sessionUsage` and `UsageCache` (system-insights) for whole-file
totals. Per-agent token accounting and its display (`formatLifetimeTokens`,
`tools/helpers.ts:24`). Turn limits for warn-then-stop. pi-todo's join of links
through holders. `waiting` tasks answerable from the attention queue.

**Conventions to follow:** Persist with `appendEntry`, replay on start. A reader
treats a missing new field as unknown, as the persisted record already does for
fields added later (`persisted-record.ts:33`). Process-bound values get live
marks in surface views (the `surface-view` skill). Bound everything shown.

**Friction:**

| Friction                                                   | Evidence                                            | Blocks                    | Verdict                                                          |
| ---------------------------------------------------------- | --------------------------------------------------- | ------------------------- | ---------------------------------------------------------------- |
| Cost and cacheRead dropped per message                     | `record-observer.ts:69`                             | Per-task cost             | Fix first (step 1)                                               |
| Usage not persisted; rebuilt agents start at zero          | `persisted-record.ts:36`, `subagent-manager.ts:598` | "Survives reload"         | Fix first (step 2)                                               |
| Displays read usage from live agents only                  | `snapshot.ts:42`                                    | Totals after reload       | Fix first (step 2)                                               |
| `tokens` means input + output + cacheWrite, not Pi's total | `usage.ts:13`                                       | Comparing with `/session` | Leave; label it. Changing it would change every existing display |
| Task history keeps 10 updates                              | `activity.ts:14`                                    | Elapsed time              | Work around: separate `activeMs`, don't raise the bound          |
| A parent sees only direct children's usage                 | each child has its own pi-subagent                  | Tree total                | Fix first (step 3)                                               |

**Noticed, not doing:** `usage.ts`'s token rule and system-insights' rule count
different things; a shared helper would remove the difference, but nothing here
needs it.

**Not examined:** whether every provider Pi supports fills `usage.cost`
(subscription and local models may report 0); whether the dashboard lists
subagent sessions as their own rows (which would double count with a tree
total); bb's thread-level display of usage beyond the session tab.

## Options

### Option A: Baseline — tokens and time from what pi-todo already receives

pi-todo adds up `tokens` and `durationMs` from the `subagent:completed` events
it already handles, per holder, and shows them on task rows. No change to
pi-subagent.

- **Gets:** a number on each task in two or three small steps.
- **Misses:** no cost; nothing until a run ends; numbers vanish on reload unless
  pi-todo journals them; nested agents not counted; no budget.

### Option B: Make usage durable in pi-subagent, then join it in pi-todo (recommended)

pi-subagent keeps full usage (cost included), persists it, and rolls up its own
descendants. It reports usage on the events pi-todo already reads. pi-todo joins
it to tasks through holders, as it does links, and keeps elapsed time outside
the bounded history. Budgets copy turn limits and end in a `waiting` task.

- **Gets:** every success criterion; one owner for usage facts; no new contract.
- **Costs:** a persisted-record field, a rollup through the session tree, and
  care with live versus saved values in the surface views.

### Option C: Read transcripts

Move `sessionUsage` into a shared package. pi-todo and the dashboard compute
each agent's usage from its saved session file (`outputFile`), and add up the
files for a total.

- **Gets:** correct after any restart, with no new persisted fields.
- **Misses:** re-reads files on every change, needs file-reading in display
  code, and still needs B's live path to enforce a budget. Two sources of truth.

### Compare

|                 | A            | B   | C                     |
| --------------- | ------------ | --- | --------------------- |
| Cost per task   | no           | yes | yes                   |
| Survives reload | if journaled | yes | yes                   |
| Nested agents   | no           | yes | yes, by walking files |
| Budget          | no           | yes | needs B's path        |
| Steps           | 2–3          | 10  | 6 + budget            |

### Recommendation

B. A is a good first slice, but it would be thrown away: every number it shows
would be replaced once cost and persistence arrive. C pays a file scan for what
pi-subagent already sees live.

## Decision

Not made. The steps below detail option B so it can be reviewed. Set `Status:`
to `chosen` once a direction and the open questions marked blocking are settled.

## Roadmap

Start with step 1: it is safe today, ships alone and changes no display.

### Make it easy

### 1. Keep cost and cache reads in each agent's usage

**Type:** tidy (behavior-preserving)
**Eases:** steps 2, 5, 8 (cost needs to exist before it can be stored or shown)
**Does:** `LifetimeUsage` gains `cacheRead` and `cost`; `record-observer.ts`
adds them from `message.usage`. `getLifetimeTotal` keeps today's formula, so
every displayed token count stays the same.
**Done when:** a scripted run's agent reports the same `cost` as Pi's
`getSessionStats()` for its session; widget and notification output unchanged.
**Verification:** `npm run test:workspace -- pi-subagent`; a `pi-scripted-model`
test that sets usage with cost on each message.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S

### 2. Persist each agent's usage and read it back

**Type:** migration (optional field; old entries read as unknown)
**Eases:** steps 5 and 6 ("survives reload")
**Does:** `PersistedSubagentRecord` gains optional `usage`, written with every
record. `buildFromSaved` seeds it. `buildSubagentSnapshot` falls back to the
saved value when the agent is not live.
**Done when:** after `/reload`, the widget and `subagent_get` show the same
tokens as before it; an entry without `usage` still loads.
**Verification:** replay test with old and new entries; reload scenario test.
**Ships alone:** yes (visible as tokens that no longer vanish)
**Rollback:** revert; old readers ignore the field
**Depends on:** 1 · **Size:** S

### 3. Roll up each agent's descendants

**Type:** contract (internal to pi-subagent)
**Eases:** steps 6 and 8 (tree totals, nested orchestrators)
**Does:** each agent's record carries `own` and `tree` usage. A child's
pi-subagent hands its children's totals to the parent's pi-subagent through the
session tree, the way pi-git hands records up (`extensions/pi-git/src/index.ts:135`).
`tree` is persisted with `own`.
**Done when:** an orchestrator with two children reports a tree total equal to
the sum of all three sessions' costs.
**Verification:** a `test/` scenario with nested subagents on a scripted model.
**Ships alone:** yes (exposed in `subagent_get`)
**Rollback:** revert; `tree` absent means `own`
**Depends on:** 2 · **Size:** M

### 4. Report usage on the lifecycle events

**Type:** contract
**Eases:** step 5 (pi-todo needs usage while a run is going, not only at its end)
**Does:** `subagent:completed`/`failed`/`resumed` payloads gain `usage`
(`own` and `tree`); a new `subagent:usage` fires at most every few seconds while
an agent runs. Existing `tokens` stays.
**Done when:** a listener sees usage grow during a run and a final value equal
to the persisted one.
**Verification:** pi-subagent unit tests on the observer.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 3 · **Size:** S

### The change

### 5. Join agent usage to tasks in pi-todo

**Type:** the change
**Does:** pi-todo journals the latest usage per agent (as it does links,
`todo:usage`), replays it on start, and joins it to tasks through holders when
it shows them. `todo_list` and the hidden compaction note are unchanged until
question 10 is answered.
**Done when:** a delegated task's detail in `/todo` shows its agents' combined
cost and tokens, during the run and after a reload.
**Verification:** pi-todo replay and join tests; a `test/` scenario across
pi-subagent and pi-todo.
**Ships alone:** yes · **Rollback:** revert; entries are ignored by old readers
**Depends on:** 4 · **Size:** M

### 6. Keep time in progress per task

**Type:** the change
**Does:** pi-todo keeps `activeMs` and `activeSince` per task, updated on every
status change, outside the bounded history.
**Done when:** a task that went `in_progress` → `waiting` → `in_progress` →
`completed` shows only the time it was in progress, even after 10 more updates.
**Verification:** activity unit tests.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S

### 7. Show cost and time on task rows everywhere

**Type:** the change
**Does:** the todo widget row, `/todo` detail, pi-todo's surface view (with live
marks for running agents), the bb plugin's todo tables and the dashboard's task
list show `$0.42 · 18k tok · 6m` when known. Respect the TUI spacing rules.
**Done when:** the same task shows the same numbers in TUI, dashboard and bb;
README images regenerated.
**Verification:** rendering tests at narrow widths; `bb-shot.mjs --expand --check`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 5, 6 · **Size:** M

### 8. Show one total for the session tree

**Type:** the change
**Does:** pi-subagent's summary view (`subagent.summary`) gains the tree total of
the session's direct children. The todo widget header and the dashboard session
card add it to the core session view's own usage.
**Done when:** the total equals the main session's `/session` cost plus every
descendant's, nested included.
**Verification:** the step 3 scenario, extended to read the views.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 3 · **Size:** S

### 9. Enforce a budget on `subagent_start`

**Type:** the change
**Does:** `budget: { usd?, tokens? }` on `subagent_start`, `max_cost` in agent
frontmatter, an optional default setting, lockable like `max_turns`. A
`BudgetLimits` beside `TurnLimits` warns with a wrap-up message at the warn
point and stops at the limit, recording a `budget` outcome.
**Done when:** a scripted agent with `budget.usd` stops within one turn of the
limit, after one warning; no budget means no change in prompts or behaviour.
**Verification:** pi-subagent unit tests mirroring `turn-limits.test.ts`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 1 · **Size:** M

### 10. Move a task that ran out of budget to `waiting`

**Type:** the change
**Does:** on a `budget` outcome, pi-todo sets each task the agent held to
`waiting` with "Spent $X of $Y" in its message. Answering it from the attention
queue either raises the budget and resumes the agent with `subagent_send`, or
leaves it stopped. The orchestrate profile and execute-roadmap learn the
parameter.
**Done when:** the full loop works in a scenario: budget hit, attention item,
answer, agent resumes.
**Verification:** `test/` scenario; `npm run verify:bundle` (skill text changes).
**Ships alone:** no, because it needs step 9
**Rollback:** revert
**Depends on:** 5, 9 · **Size:** M

## Open questions

Questions 5–12 in the Answers table are open. These block steps:

- **5 (unit)** and **8 (stop or pause)** block step 9.
- **6 (attribution)** blocks step 5's join rule.
- **10 (does the model see cost)** decides whether step 5 changes `todo_list`.
- **12 (budgets in execute-roadmap)** is part of step 10.

Unverified claims:

- Providers that report no price (subscriptions, local models) give
  `usage.cost.total` of 0. Tokens must still show, and a USD budget must say it
  cannot be enforced rather than never firing.
- If the dashboard lists subagent sessions as their own rows, a tree total there
  double counts; check before step 8.
- Whether a released and reopened agent (as opposed to one rebuilt after a
  reload) keeps its in-memory usage was not traced.
