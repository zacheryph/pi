# pi-subagent

Background agents for Pi. The main agent hands work to specialists, keeps
talking to you while they run, and is woken by each one's result.

![Three background agents in the Subagents widget, and the watch overlay tailing their work](../../docs/images/subagent-watch.png)

## At a glance

- **You see** the Subagents widget above the editor: one row per agent with its
  clock, type, task and live activity (`thinking…`, `reading…`, `waiting: CI`).
  The footer counts running and waiting agents.
- **You press** `Ctrl+Alt+S` (or `/subagent:watch`) in fullscreen mode to open
  the watch overlay on the right, which tails each agent's text and tool calls.
- **You type** `/subagent:sessions` to read any agent's transcript,
  `/subagent:agents` to browse agent types, and `/subagent:settings` for the
  concurrency limit and overlay width.
- **The agent calls** `subagent_start` to start one (always in the background),
  `subagent_send` to steer a running agent or give a finished one more work, and
  `subagent_get` for status and results.
- **An agent** can ask its parent a question with `ask` (it waits until
  answered) or report something material mid-run with `parent_notify`.

Built-in agent types:

| Type              | Role                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `explore`         | Fast, read-only codebase search; can return large findings as a stash handle.                          |
| `plan`            | Read-only software architect.                                                                          |
| `general-purpose` | A copy of the parent: its instructions and every tool, with no role of its own.                        |
| `implement`       | One bounded change and its verification, without delegating further.                                   |
| `review`          | Runs the checks and reports `Verdict: PASS`, `FAIL` or `BLOCKED` with evidence; never fixes anything.  |
| `orchestrate`     | Project manager: categorized todos, one pi-git worktree per task, workers, and reviews before done.    |
| `assist`          | Long-running assistant for pages, alerts and questions: answer, confidence, evidence; looks up itself. |
| `dig`             | Step-by-step investigator: digs itself and ends each answer with a branch point for `/tree`.           |

`orchestrate`, `implement` and `review` can also run as the main agent:
`pi --agent orchestrate` (see [Main-session profile](#main-session-profile---agent)).
`assist` and `dig` are meant for the main agent only: `pi --agent assist`, or
`/subagent:switch dig` to switch an open session ([which profile when](docs/configuration.md#assist-and-dig)).
Define your own types in `.pi/agents/<name>.md` or `~/.pi/agent/agents/<name>.md`,
or ask for the `creating-agents` skill. The orchestrator completes an
implementation task only after a reviewer that did not do the work passes it.

Agents run in-process: each is a full Pi session with its own tools, system
prompt, model and thinking level, inside the same Pi runtime. This extension
started from [`gotgenes/pi-packages`](CHANGELOG.md#initial-import)'
pi-subagent.

## Quick Start

The parent agent spawns sub-agents using the `subagent_start` tool:

```text
subagent_start({
  subagent_type: "explore",
  prompt: "Find all files that handle authentication",
  description: "Find auth files",
})
```

Agents always run in the background: the call returns an ID immediately and the completion message wakes the parent when the agent finishes, so the parent can end its turn and stay available while the agent works.
There is no foreground mode and no call that waits for an agent.
Each run is an item in the parent's work host ([`packages/pi-work`](../../packages/pi-work/README.md)); the host writes the completion message into the transcript, wakes an idle parent, and answers it in the same run when the parent is running. A reload or restart keeps the agents: see [Reload, restart and lost work](#reload-restart-and-lost-work).

The completion message is the only thing that delivers an outcome: it carries the result up to 500 characters, so ask agents to store a large result with `stash_put` and name the handle in their final answer.
In print and json mode (`pi -p`, `--mode json`) nothing can wake the parent once its turn ends, so the process can return before background agents finish.

## Features

- **In-process & native** — agents run inside the same pi runtime (no spawned subprocesses), sharing tool names, calling conventions, and UI patterns (`subagent_start`, `subagent_get`, `subagent_send`) — feels native
- **Parallel background agents** — spawn multiple agents that run concurrently with automatic queuing (configurable concurrency limit, default 4) and individual completion notifications
- **Live widget UI** — compact above-editor widget with a static Subagents header rule and one line per agent: elapsed time, task, and live activity or outcome
- **Session transcripts** — open any subagent's full session transcript (running or with its session released) in pi's native read-only viewer via `/subagent:sessions`
- **Custom agent types** — define agents in `.pi/agents/<name>.md` with YAML frontmatter: custom system prompts, model selection, thinking levels, tool restrictions
- **implement profile** — one bounded implementation and its verification, without delegation; available as a worker or with `pi --agent implement`
- **orchestrate profile** — coordinate long-running projects with categorized todos, delegated work, and follow-ups in prior workers' sessions; available as a subagent or with `pi --agent orchestrate` ([usage and continuity](docs/configuration.md#orchestrate))
- **assist and dig profiles** — main-agent profiles for the work that is not a project: `assist` for a long-running on-call and question session that answers with its confidence and evidence, `dig` for an investigation you branch and backtrack through with `/tree` ([which profile when](docs/configuration.md#assist-and-dig))
- **One input tool** — `subagent_send` reaches an agent in any state, like typing into a main session: it steers a running agent mid-run, and gives an idle one (finished, failed or stopped) a new run that picks up where the agent left off, preserving full conversation context, even after a reload or once its session was released: the saved transcript is reopened.
- **Ask-back** — an agent that needs information only you have calls `ask` (from the bundled pi-ask). Its turn ends and it waits (`waiting: answer`); you hear the question once, in its own message with the exact `subagent_send` call that answers it, and your answer wakes the agent with your message as its prompt
- **Mid-run updates** — an agent that finds something material calls `parent_notify` and keeps working; the message arrives on its own while you are idle and that agent is still running, and otherwise rides that agent's own result, so you hear it exactly once and never as a stale prompt to message an agent that has finished
- **Turn budgets** — `max_turns` is a hard ceiling, and an agent is told how many turns it has left while it still has room to wrap up, so it answers instead of being cut off
- **Case-insensitive agent types** — `"explore"`, `"explore"`, `"EXPLORE"` all work.
  Unknown types fall back to general-purpose with a note
- **Fuzzy model selection** — specify models by name (`"haiku"`, `"sonnet"`) instead of full IDs, with automatic filtering to only available/configured models
- **Context inheritance** — optionally fork the parent conversation into a sub-agent so it knows what's been discussed
- **Styled completion notifications** — background agent results render as themed, compact notification boxes (icon, stats, result preview) instead of raw XML.
  Expandable to show full output
- **Event bus** — lifecycle events (`subagent:created`, `started`, `completed`, `failed`, `queued`, `resuming`, `resumed`, `steered`, `compacted`) emitted via `pi.events`, enabling other extensions to react to sub-agent activity

## UI

![The Subagents widget with three running agents](../../docs/images/subagent-widget.png)

The extension renders a persistent widget above the editor showing active agents:

```text
──   Subagents ──────────────────── 2 active / 1 pending ──
00:12  agent: Refactor auth module                ⠹ editing…
00:04  explore: Find auth files                ⠹ searching…
```

This personal fork uses only a top rule, without side walls or a bottom border.
Pi's own Working border, editor, and footer below it are unchanged.
The header uses the static Nerd Font robot icon (`nf-fa-robot`, U+EE0D);
use a patched Nerd Font, preferably its Mono variant. Each running agent's
activity indicator animates.
Agent rows reserve one leading space before elapsed time and one trailing space
after the activity/outcome indicator. The header rule remains full-width.
The title bar counts active and pending agents, right-aligned, as the todo widget counts tasks: running and waiting agents are active, queued agents are pending and take no rows, finished agents are not counted, and a zero count is left out. The agent's name is bold while it runs. Finished agents show their outcome briefly,
with a fixed elapsed duration and the original linger policy.

An idle agent with open work (a job it started, an agent of its own) is **waiting**, not done: its row reads
`waiting: CI`, shows no clock (`--:--`), sits between the running and the finished agents, and stays until the work
is done. The status bar counts it (`1 running, 2 waiting agents`), and the watch overlay, `subagent_get`, the roster
and the dashboard show it the same way. Waiting is derived from the agent's open work, never stored. See
[Waiting for work](#waiting-for-work).

Task and status columns are truncated by terminal-cell width, including ANSI and
wide Unicode text. Narrow terminals omit elapsed time and the prompt-mode tag.
A height cap prioritizes running, then finished agents; overflow is
reported as a `+N more` footer line. Model, token, context, and turn statistics remain available
in tool results instead of occupying widget space.

Individual agent results render inline in the conversation:

| State          | Example                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------- |
| **Running**    | `⠹ ↻3≤30 · 3 tool uses · 12.4k token (8%)` / `⎿ searching, reading 3 files…`                 |
| **Completed**  | `✓ ↻8 · 5 tool uses · 33.8k token (62%) · 12.3s` / `⎿ Done`                                  |
| **Wrapped up** | `✓ ↻49≤50 · 49 tool uses · 89.1k token (84% · ⇊2) · 45.2s` / `⎿ Wrapped up (budget warning)` |
| **Stopped**    | `■ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Stopped`                                        |
| **Error**      | `✗ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Error: timeout`                                 |
| **Aborted**    | `✗ ↻50≤50 · 50 tool uses · 102.3k token (95% · ⇊3)` / `⎿ Aborted (turn limit reached)`       |

Completed results can be expanded (ctrl+o in pi) to show the full agent output inline.

Background agent completion notifications render as styled boxes:

```text
✓ Find auth files completed
  ↻3 · 3 tool uses · 12.4k token · 4.1s
  ⎿  Found 5 files related to authentication...
  transcript: .pi/output/agent-abc123.jsonl
```

The LLM receives structured `<task-notification>` XML for parsing, while the user sees the themed visual.

## Main-session profile: `--agent`

```bash
pi --agent explore
pi --agent orchestrate "Coordinate the authentication migration"
pi --agent my-profile "Review the authentication flow"
pi --agent my-profile --agent-model anthropic/claude-opus-4-6
```

The local fork can run Pi's **main session** as an agent profile. Profile
frontmatter supplies **startup defaults** for model, thinking, and active tools;
manual changes remain allowed. The Markdown body becomes a named **system-prompt
section**, not text prepended to the initial user task. Normal Pi/project/skill
instructions remain intact. `prompt_mode: append` wraps the body in
`<agent_instructions>`; `replace` omits that wrapper, matching existing child
semantics rather than erasing Pi's prompt.

Use `--agent-model <provider/id>` to override the profile's model startup default
(fuzzy model names also use the existing resolver). Profile thinking and tools
stay unchanged; thinking must be supported by the chosen model. The effective
snapshot records this override without changing the agent definition. An empty
or unavailable override blocks model dispatch, but an unavailable profile model
does not block a valid override.

Core `--model` is not exposed through Pi's extension `getFlag` API. With
`--agent`, core `--model` alone can therefore be replaced by the profile default.
Launchers preserve their explicit model precedence by passing the same model to
both `--model` and `--agent-model`; direct native CLI use needs `--agent-model`
as shown above. This flag has no effect without explicit initial `--agent`, is
never reapplied on `/new`, resume, reload, or tree navigation, and is not passed
to children. Normal child inheritance of the current parent model is unchanged.

Defaults apply only to an explicit `--agent` at CLI startup, including CLI resume.
Omitted values use Pi's current choices; selecting a different model may adjust
thinking to that model's supported level. Ordinary resume/reload preserves manual
settings and restores the saved profile body;
`/new` starts ordinary Pi, even if this process originally used `--agent`.
A branch-relative snapshot preserves exact profile instructions across source
file edits. An explicit `--agent` on a new invocation selects a new snapshot.
The running profile's name, display name and description are published as the
`profile` of the `subagent.summary` view (see [Views](#views)), for remote
surfaces and other extensions, which never read the saved snapshot themselves.

Unknown/disabled profiles, unavailable required settings, and untrusted project
profiles produce a diagnostic rather than silently selecting another profile.
Incompatible opaque system-prompt overrides are rejected rather than dropping
the saved profile instructions.
Construction-time tool exclusions cannot be undone; avoid conflicting `--tools`,
`--exclude-tools`, or `--no-tools` flags. Startup errors prevent ordinary model
runs, but Pi's public extension API cannot guarantee a nonzero print/JSON exit
status for a handled startup failure; automation must check diagnostics too.

`subagent_start`, `subagent_get`, and `subagent_send` remain active alongside the
main profile's initial tool list. Children keep existing profile settings and
prompt construction; the main profile body is not inherited. Normal child
defaults that inherit the current parent model or thinking still work as before.
`max_turns` and `inherit_context` are child-only and reported
as skipped for the main session. `locked` controls child caller overrides, not
manual main-session changes.

These are defaults, **not permission enforcement or an OS sandbox**. Active tools
control model declarations; registered codemode/deferred tools may still be
callable indirectly. No main-profile tool deny gate constrains later changes,
child agents, trusted extensions, or nested/virtual model routing.

### `PI_MAIN_AGENT`: choosing the agent from the environment

A host that starts Pi for you and cannot pass `--agent`, such as bb, can set
`PI_MAIN_AGENT=<profile>` instead. The profile's instructions and tool defaults
apply as with `--agent`, with these differences:

- `--agent` wins when both are given. An empty or whitespace-only value is
  ignored, and surrounding whitespace is trimmed.
- It selects only at process startup and only for a session with no saved
  profile. A restart of the same session, which hosts do on every resume,
  restores the saved profile exactly as an ordinary restart does and leaves the
  tools the user has since changed alone. `/new` starts ordinary Pi.
- The profile's `model` and `thinking` are **not** applied: the host passes its
  own `--model` and `--thinking`, and they win. (`--agent-model` does not apply
  either; use `--agent` for those.)
- Subagent sessions ignore it, so workers keep their own profiles.
- A profile that cannot load (unknown, disabled, untrusted project profile,
  missing tools) blocks input as `--agent` does. Outside the terminal UI the
  reason, and the "Agent X · defaults applied" line for a successful first
  start, are also written to the transcript as a displayed message, because such
  hosts drop notifications and status. The model never sees that message.

With bb, set it for every project, or for one:

```bash
printf orchestrate | bb machine env set PI_MAIN_AGENT
printf orchestrate | bb machine env set PI_MAIN_AGENT --project <project-id>
```

New Pi processes pick it up; a thread that already has a profile keeps it.

### Agents as models: `agent/<name>`

Every profile that can run as the main agent is also offered as a virtual model
under the provider `agent`: `agent/orchestrate`, `agent/implement`, and so on,
shown as `Agent · <name>`. A host that lists Pi's models gets a way to pick an
agent without `--agent` or an environment variable. In bb the agents appear in
the model picker as `agent/<name>`; the thread's reasoning picker offers the
usual levels.

```bash
pi --provider agent --model orchestrate      # at startup
/model agent/review                          # or later, in a session
```

- **Which profiles.** The ones `--agent` would accept: they parse, are not
  `disabled`, have valid thinking and fragments, and project profiles pass Pi
  project trust. `visibility: hidden` profiles run by name but are not offered.
- **Selecting one applies the profile like `--agent`**: its instructions and
  tool defaults, saved in the session so a restart restores them. The model is
  not taken from the profile's `model` or `thinking` as a startup default;
  routing (below) supplies the model instead. Picking a different agent model
  switches profile; picking a physical model afterwards keeps the applied
  profile for the rest of the session, as `/model` after `--agent` does.
- **Routing.** A new turn runs on the profile's own `model` when it resolves and
  has credentials, else on the model the session last answered with, else on
  Pi's configured default. Tool follow-ups stay on the model that handled the
  turn and retries on the model that failed, so prompt caches stay valid. The
  thinking level you pick passes through and Pi clamps it to that model.
- **Precedence.** `--agent` beats an agent model, which beats `PI_MAIN_AGENT`.
  A restart of a session whose saved profile is the same agent restores it
  without resetting tools. Subagent sessions do not take the profile of an
  agent model they inherit; they inherit the physical model behind it.
- **A profile that cannot load** (for example an untrusted project profile)
  blocks input with the reason, as `--agent` does. When it was picked in a
  running session, picking any other model lifts the block and the agent that
  was running stays.
- **Turning it off.** Set `"agentModels": false` in `~/.pi/agent/subagent.json`
  or `.pi/subagent.json` (default `true`; read at startup and on `/reload`).
  `--agent` and `PI_MAIN_AGENT` keep working.

Pi chooses its startup model from physical models first, so the agent models
never become the default while any provider has credentials. With none
configured, the first agent model is the only model Pi can select, and a prompt
fails with "no model to run on" until a provider is logged in.

## Prompt fragments

Profiles can share unconditional system instructions by name:

```yaml
---
fragments: [aws, git]
---
```

Put those files in `agents/fragments/aws.md` and `agents/fragments/git.md`,
beside the winning profile's agents directory (project `.pi/agents` or global
`~/.pi/agent/agents`). Fragments compose in declaration order, then the profile
body, for both `pi --agent <name>` and child agents. No paths or `.md` suffix
in declarations; no cross-scope fallback. Invalid/missing fragments block the
selected profile rather than silently dropping instructions.

`/subagent:agents` previews source paths and composed instructions.
Execution snapshots keep existing content across queueing and resume; new
selection/spawn reads current fragments. See [configuration](./docs/configuration.md#prompt-fragments)
for naming, trust and snapshot rules. Fragments grant no tools or permissions.

## Tools

### `subagent_start`

Launch a sub-agent.

| Parameter         | Type    | Required | Description                                                                                                            |
| ----------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `prompt`          | string  | yes      | The task for the agent                                                                                                 |
| `description`     | string  | yes      | Short 3-5 word summary (shown in UI)                                                                                   |
| `subagent_type`   | string  | yes      | Agent type: one from the tool's list, or a hidden type named elsewhere                                                 |
| `model`           | string  | no       | Model — `provider/modelId`, fuzzy name (`"haiku"`, `"sonnet"`), or `[provider/]family@latest` (newest available match) |
| `thinking`        | string  | no       | Thinking level: off, minimal, low, medium, high, xhigh, max                                                            |
| `max_turns`       | number  | no       | Turn ceiling (minimum 2). Omit for the agent's own limit                                                               |
| `inherit_context` | boolean | no       | Fork parent conversation into agent                                                                                    |
| `cwd`             | string  | no       | Existing directory the agent runs in. Leave it out with pi-git's `handoff.worktree` (see below)                        |
| `handoff`         | object  | no       | Data for extensions in the agent's session (see below)                                                                 |

`handoff` is a JSON object (at most 16 KB) whose top-level keys belong to other extensions, each documenting its key's shape in its own tool guidance. For example, pi-todo reads `todo`. This package does not interpret it: it copies and freezes the object and forwards it on `subagent:session:prepare` and `subagent:session:created`, so an extension can add handoff data without changing pi-subagent.

Before SDK creation, the parent's extensions can synchronously call `requireTools(["exact_tool_name"])` on the `subagent:session:prepare` event. These requirements supplement the profile's allowlist, including `tools: none`; explicit exclusions and the delegation guard still win. Required tools must be active after child extensions bind, or initialization fails and disposes the child. For example, pi-todo requests `todo_list` and `todo_upsert` for `handoff.todo`, so restricted workers can update their assigned tasks without gaining file-editing tools.

`cwd` runs the agent in an existing directory, absolute or relative to the parent's working directory; a missing one is refused before anything is spawned. The caller owns that directory: nothing is removed when the agent finishes, so the agent can keep working there when you send it more. A later `subagent_send` keeps the directory the agent started in. `subagent:session:created` carries the child's `cwd`, chosen or inherited.

These five parameters win over the agent file's own values, which fill whichever the call leaves unset.
An agent file can withhold one with [`locked`](./docs/configuration.md#locking-fields-against-callers); the result then names the agent and the parameters it ignored.

`subagent_start` has no `resume` parameter any more: a call that still sends one starts nothing and says to use `subagent_send`. Starting a second agent would repeat the first one's work.

### `subagent_send`

Send a message to an agent, whatever state it is in, like typing into a main session. The call returns at once; a run it starts reports through another completion message.

| Parameter  | Type   | Required | Description                                                           |
| ---------- | ------ | -------- | --------------------------------------------------------------------- |
| `agent_id` | string | yes      | Agent ID to message; the agent can be in any state                    |
| `message`  | string | yes      | The message; it appears as a user message in the agent's conversation |

What happens depends on the agent's state:

| State                                                                             | What the message does                                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Running                                                                           | Steers it: the message interrupts the agent after its current tool execution. Before its session exists, the message is held and delivered when the session initializes. Emits `subagent:steered`.          |
| Queued (waiting for a concurrency slot)                                           | Joins the run that is waiting: the message is added to the prompt the run starts with, so the agent sees it when it starts. Emits `subagent:steered`. A run stopped before its slot opens takes it with it. |
| Idle (finished, failed, hit its turn limit, stopped or interrupted)               | Starts a new run with the message as its prompt, continuing the agent's conversation. The run goes through the concurrency limiter, so it can wait for a slot (`subagent:queued`) before it starts.         |
| Idle and never had a session (stopped while queued, or its session never started) | Starts the agent's first run, from its original task followed by the message, with its original model, tools, directory and context. Announced as a resume, not a second start.                             |
| Unknown ID, or an idle agent whose transcript, directory or agent type is gone    | Refused, saying why; the refusal names the transcript when there is one.                                                                                                                                    |

An idle agent's run continues its live session while it has one.
Once that is gone — the retention window released it, or a `/reload`, `/resume` or session switch dropped it, and the agent held nothing open — the agent's saved transcript is reopened instead, with the type, model, thinking level, turn ceiling and directory on its last saved record.
It continues under the same ID and appends to the same transcript file, so results, messages and notifications work as usual, and a record still reading queued or running (a run a reload interrupted) takes a message the same way.
This rebuilds a full session, so the first turn starts more slowly than with a live session.
The agent's current profile for its type applies, and what the spawn passed in `handoff` is not saved, so after a reload a worker does not regain the todo tasks it was handed.
An idle agent that never had a session can be started only while this runtime still holds its spawn configuration: after a reload only the saved record remains, which has no task to start from, so the message is refused and the parent spawns a new agent.
A message is refused when the transcript is gone, when the directory no longer exists (such as a worktree removed with `git_worktree_remove` or retired once its pull requests merged), or when the agent type is no longer available.

### `subagent_get`

Check the status of an agent and read its full result without waiting for it, or list the agents this branch started.
A running agent is reported as running; its completion message arrives when it finishes.
Reading a finished result does not deliver it again and does not suppress its completion message; it only starts the shorter session-retention window (`consumedSessionRetentionMinutes`). An agent that still waits on work has no finished result, so reading it starts nothing.

| Parameter  | Type    | Required | Description                                          |
| ---------- | ------- | -------- | ---------------------------------------------------- |
| `agent_id` | string  | no       | Agent ID to check; omit to list this branch's agents |
| `verbose`  | boolean | no       | Include full conversation log                        |

Without `agent_id`, the result lists every agent started on the current branch — ID, type, description, status, and what it waits on or why it failed — waiting first (a question it asked shows as `waiting: answer`), then running, then idle agents whose last run failed or stopped, then completed ones, newest first.

An agent's ID keeps working after `/reload`, `/resume` or a session switch: when no live agent has it, `subagent_get` answers from the agent's last saved record — status, result, error and its transcript path — and says whether `subagent_send` can reach it, using the same check `subagent_send` makes.
An agent still running when that runtime went away is reported as interrupted.
`Agent not found` means the current branch never started that ID, including an agent started on a branch `/tree` has since left.

The result renders as a compact three-line summary — status, stats, description, and a one-line preview.
Press `Ctrl+O` to expand it to the full report, bounded so a long result cannot fill the terminal; the expanded view names the transcript path when it withholds anything.
The complete report, including the conversation `verbose` requests, always reaches the model regardless of what the terminal shows.

## Commands

| Command              | Description                                                                         |
| -------------------- | ----------------------------------------------------------------------------------- |
| `/subagent:settings` | Configure subagent settings (concurrency, turn limits, retention, interrupt policy) |
| `/subagent:sessions` | View a subagent's session transcript (read-only)                                    |
| `/subagent:agents`   | Browse agent profiles and inspect effective settings and instructions (read-only)   |
| `/subagent:watch`    | Toggle the passive, tailing watch overlay (Pi fullscreen mode only)                 |
| `/subagent:switch`   | Compact the conversation for another main-agent profile, then run it                |

### `/subagent:settings`

Interactive list to tune runtime settings — max concurrency, default max turns, wrap-up turns, the two session-retention windows, and whether ESC aborts every subagent.
The numeric settings open an input prompt; the abort-on-ESC entry is a direct flip.
Watch-overlay width uses a preset selector (quarter, third, half, two-thirds, four-fifths);
default visibility and thinking visibility are toggles. The overlay starts closed
at third width, with thinking enabled.
Changes persist across pi restarts (see [Persistent Settings](./docs/configuration.md#persistent-settings)).
The menu uses Pi's dialogs, so an app that runs Pi over RPC shows it too; each result is a notification in the terminal and a displayed message elsewhere.

### `/subagent:agents`

Search agent names, status, and descriptions; Enter opens details. All effective
profiles are listed, including disabled profiles, with project overrides taking
precedence over global and built-in definitions. Details show the name with its
`[visible]`/`[hidden]`/`[disabled]` badge, effective fields and source, then **Description**,
**Guidance** and **Body** sections with the full multiline text. Browsing
never launches an agent or changes settings.

The viewer is the bundle's shared `packages/pi-ui` explorer: centered rounded
frame with padding, prioritized footer hints and an 80% overlay in Pi's
fullscreen TUI (the regular renderer is not supported). Arrow keys navigate;
PgUp/PgDn and Home/End page or jump; the mouse wheel scrolls. Esc returns from
details, clears an active filter, or closes; Ctrl+C closes from either view.
Outside the terminal UI (an app that runs Pi over RPC, say) the command lists the profiles as a
displayed message instead. Reopen to refresh the snapshot.

### `/subagent:watch`

Outside the terminal UI the command says it needs the terminal and points at `/subagent:sessions` and `subagent_get`.

`Ctrl+Alt+S` or `/subagent:watch` toggles a read-only overlay anchored at the right
of Pi's **fullscreen** display. It leaves keyboard focus with the editor and
covers content underneath rather than reflowing Pi into a sidebar. Six bottom
rows are left for Pi's dock; tiny terminals suppress the overlay.

Each background agent has a header and an always-tailing output section.
Assistant text and provider-emitted thinking stream live. Compact **Think**,
**Tool**, and **Skill** labels use distinct semantic theme colors; failures use
the error color. Tool calls show one concise argument and a short result/update
summary. Skill reads distinguish loading, successful loading, partial reads, and errors.
Labels describe observed reads, not proof instructions were forwarded or retained;
invocations without an observable read produce no loading evidence.
Inherited conversation, images, and full tool payloads are omitted.
Use `/subagent:settings` to hide thinking; the setting defaults to visible and
updates an open overlay immediately. It cannot reveal reasoning a provider does
not emit. Sections share the height; queued agents get no section and are
counted as `N queued`, right-aligned on the top border (`┌──  Subagents · Ctrl+Alt+S ─── 4 queued ──┐`). Short terminals show an
exact `+N more agents` count, prioritizing running agents, then finished. Finished sections linger for eight seconds. No scrolling or agent
control is provided.

The default is **closed**, with **third** width. Use `/subagent:settings` to
change width or default visibility. The last explicit show/hide choice wins
within the current session: hiding while agents run keeps later runs hidden,
even when the default is open. Automatic hiding after completion does not change
that preference. Session replacement/reload resets it. Hiding never stops agents.

Regular mode retains the existing widget and transcript viewer. The watch command
warns there instead of mounting an overlay: Pi 1.1.0 can bake overlay pixels into
scrollback when parent output grows. A one- or two-row top margin does not prevent
this during output bursts. See [watch-overlay decision](./docs/decisions/0013-passive-watch-overlay.md).

### `/subagent:switch`

```text
/subagent:switch dig
/subagent:switch orchestrate the rollout plan and the three hosts already drained
```

Hands the main session to another profile. It compacts the conversation first,
with summary instructions written for the profile taking over, then runs that
profile as picking its agent model would. With no name it offers a picker.

Switching profiles replaces the profile's system prompt section and its active
tools, so the prompt cache starts over whether or not you compact. Compacting
first means the new profile starts from a summary written for it rather than a
transcript of the old profile at work, which it would otherwise imitate, and
every later turn carries a summary instead of the full history. `/tree` back to
before the compaction still shows everything.

The summary instructions have three parts:

1. Always: the conversation now belongs to `<profile>`, so record what was asked,
   decided and found, not how the previous profile worked. Stash handles, the IDs
   of running or waiting subagents, worktree paths, pull request URLs and
   questions waiting on you are copied exactly.
2. The target profile's `handoff` frontmatter: what it needs. `orchestrate` asks
   for the goal, criteria and decisions as items ready to become todos; `assist`
   for open incidents with their note handles; `dig` for the question and its
   Known, Ruled out and Open evidence, copied exactly.
3. Anything you type after the profile name.

Pi keeps the most recent turns (`keepRecentTokens`, 20k tokens by default)
verbatim after any compaction, this one included. A session too small to compact
switches without a summary. If compaction fails, the current profile keeps
running and nothing switches.

Hosts that do not list Pi's commands run the same switch through two
[pi-surface](../../packages/pi-surface/README.md) actions: `subagent.profiles`
lists `{ profiles: [{ name, label?, description?, running }] }`, and
`subagent.switch` takes `{ profile, keep? }`, refuses an unknown or running
profile or a session mid-turn, and answers `{ switching }` as soon as the
compaction starts, since that takes a model call. bb's composer offers them as a
popup ([bb plugin](../../bb-plugin/README.md)).

### `/subagent:sessions`

Pick any subagent — running, or completed with its live session already released — and read its full session transcript in pi's native per-entry viewer.
Read-only: no messaging, no session takeover (messages go through the `subagent_send` tool).
Runs that finished earlier in the session stay listed after a `/reload`, and a resumed session lists the runs it recorded; both open from their saved transcript.
Outside the terminal UI the host's own picker chooses the agent and the transcript's last 80 lines arrive as a displayed message.

The viewer is framed by two rules in the style of pi's editor border, coloured for the agent's thinking level:

```text
── agent  Refactor auth module · anthropic/claude-sonnet-5 • high ───────
… transcript …
── 142 lines · 87% ──────── ↑↓ scroll · PageUp/PageDown · Home/End · Esc close ──
```

The top rule names the agent, its task, model, and thinking level; the bottom carries the scroll position and key hints.
Paging and jumping to the top or bottom follow Pi's viewport keybindings (`tui.altScreen.pageUp`, `pageDown`, `top`, `bottom`), so a remap applies here too, and the footer names the keys you bound; the mouse wheel scrolls the transcript as well.
In fullscreen mode the viewer floats over the bottom of the screen, above Pi's footer, so those keys reach it instead of scrolling the conversation behind it.
On a narrow terminal the footer drops the key hints, and the header drops the task and then the model before it shortens the agent's name.

Creating and editing agent definitions is not a command — write an agent `.md` file in your editor, or ask a pi session to generate one (see [Custom Agents](./docs/configuration.md#custom-agents)).

## Turn Budget

`max_turns` is the ceiling on a run: no turn after turn `max_turns` runs.
An agent is told its remaining budget while it still has room to finish:

1. Once `wrapUpTurns` turns remain (a `/subagent:settings` value, default 2), the agent gets a context message stating how many turns it has left and that the harness stops it after that.
   It reads that message on its next turn, and the message never forces an extra turn.
   When every turn is a wrap-up turn, the budget is stated before the first one.
2. If the agent is still calling tools on turn `max_turns`, the harness stops it and the run ends `aborted`.
   An agent that gives its final answer on that turn finishes normally.

Only successful turns count: a response that errored and was retried does not spend budget.
The minimum `max_turns` is 2, one turn to work and one to answer; a smaller value runs with 2, and the spawn result says so.
A resumed agent gets a fresh budget with its original ceiling.

| Status      | Meaning                                | Icon       |
| ----------- | -------------------------------------- | ---------- |
| `completed` | Finished naturally                     | `✓` green  |
| `completed` | Finished after the turn-budget warning | `✓` yellow |
| `aborted`   | Still working at the ceiling; stopped  | `✗` red    |
| `stopped`   | User-initiated abort                   | `■` dim    |

The budget itself is the `turnBudget` field (`{ used, maxTurns, phase }`) on the subagent record, tool-result details, notifications, and the terminal events.
It is live while the agent runs: `used` counts the run's successful turns, `maxTurns` is absent for an unlimited run, and `phase` is `within`, then `warned` once the warning was sent, then `exhausted` when the harness stopped the run (always paired with `aborted`).
The widget shows a warned agent's turn count in the warning color.

## Concurrency

Every agent is subject to a configurable concurrency limit (default: 4).
Excess agents are automatically queued and start as running agents complete.
The widget counts queued agents as pending on its title bar.
It also bounds its own height to the terminal's, collapsing the agents that do not fit into a `+N more` summary, so a short pane keeps its conversation visible.

Stopping a still-queued agent produces the same completion notification a running agent's stop does.
Because that agent never started, the notification says so and offers no result to collect.

A run that `subagent_send` starts for an idle agent goes through the same limit as a first run. With a slot free it starts at once; with every slot taken, the call returns "Agent resume queued in background", `subagent:queued` is emitted, the widget and the dashboard show the agent as queued again, and the run starts when a slot opens. A message sent to an agent that is still queued joins its waiting run. Stopping a queued run leaves the agent as it was after a stop: idle, and open to another message.

## Waiting for work

Every child session has its own work host (`work:v1`, [pi-work](../../packages/pi-work/README.md)), offered under the child's session id before its extensions bind.
A job the child starts (`job_start`, `job_watch`), an agent it starts itself (a child orchestrator's workers) and a question to its parent (`ask`) are items in that host.
The host writes what they report into the child's transcript; it never starts a run by itself.

When a run **completes** with items still open, the agent is idle and **waiting** instead of done:

- Nothing is reported to its spawner yet: the completion message comes once the agent is idle with no open work. The widget shows `waiting: <labels>`, `subagent:waiting` is emitted (`id`, `type`, `description`, `reason`: the labels), and the agent stays visible with no clock until the work is done.
- When an item completes, its message is written into the child's transcript and the agent is asked for a run. The run goes through the concurrency limit like every other (`subagent:queued` while it waits, then `subagent:resuming`), with a fixed short prompt after the messages, so the transcript stays the inbox and a message that arrives while the run waits for a slot keeps its place. A message from the parent (`subagent_send`) joins that run's prompt.
- If the run ends with the work still open (another job is running) the agent waits again; when nothing is left, it is done and its completion message is the last run's answer.
- A message that reaches a running child is appended at the end of its turn and answered in the same run: the host asks Pi for one more model request before the run settles, so the child neither goes idle nor needs a wake run (no `subagent:waiting`, no `subagent:resuming`). Two completions in one run are answered together; one that arrives while the model answers the first is answered by another request of that run. One that reaches the transcript after the run's last chance to continue (the job ended while the session was settling) is answered by a run of its own, so an agent never reports done with a work message unanswered. After a stop the message stays in the transcript for the next run.
- An item closes only once its result is in the child's transcript. A result Pi still holds mid-run is not there yet: if the process dies before the turn ends, the item is still open on disk and the next start reports it lost, with the result absent.
- No message starts a run in a child by itself. Every run of a child begins through the manager (`Subagent.startRun`): the first, one a wake asks for, one a `subagent_send` starts. A wake that finds the child compacting (a child extension called `ctx.compact()`) waits for the compaction to end before it prompts, since Pi refuses a prompt meanwhile.
- A waiting agent takes `subagent_send` like any idle agent. Stopping it (or ESC at the parent) stops it, reports `stopped`, and releases its session, which stops the work inside it.
- A run that ends in an error, at the turn limit or by a stop does not wait: the assignment is over, its open work is called off (the items close as cancelled), the agent is told so with one `work:called-off` message in its own transcript (no run starts, and a reopened agent does not wait for work that was killed), and the session is released, which stops the jobs and agents inside it. An agent that held no work gets no message.
- A session is released only for an agent that is done (idle, nothing open). The retention sweep never releases an agent with open work, a question included, however long it waits; its window starts when the last item closes.

### Asking the parent

A child's `ask` (pi-ask) does not complete the child. It opens a **question item** in the child's own host (`kind: "question"`, `label: "answer"`, `data: { toolCallId, questions, text }`), tells the parent through the child's item in the parent's host, and returns `terminate: true`, which makes Pi end the child's turn after the tool batch. The child is then idle and waiting (`waiting: answer`), keeps its session, and has not completed, so nothing is reported as done.

- The parent hears the question **once**, as a `subagent:question` message (`<subagent-question>`, with the question text and the exact `subagent_send` call). It is delivered through the agent's item like a `parent_notify` update, and never repeated: the roster, `subagent_get` and the eventual completion do not quote it.
- The parent answers with `subagent_send`. The message closes the agent's question items (and only those: a job it still watches stays open) and is the prompt of the run the agent gets through the concurrency limit, so the child sees the answer as its next user message, after its own `ask` call and its result. There is no `subagent_wait`.
- With a job also open, the job's completion wakes the child (it sees the completion and the wake prompt) while the question stays open; its run ends, and it waits again until every item is closed. The answer closes the question item only.
- The question survives a restart of the process: pi-ask adopts its open question items at `session_start` (`adopt` on the child's host), so reopening the child's transcript neither closes nor reports it lost, and the parent is not told again. A `subagent_send` to an agent whose transcript is reopened with a question still open answers it, and the reopened child is not left waiting. A parent `/reload` or restart keeps a waiting child and its question (see [Reload, restart and lost work](#reload-restart-and-lost-work)).
- `terminate` ends the turn only when every tool call in the batch terminates, so the `ask` tool tells the model to call it on its own; a batch that mixes `ask` with other tools continues, and the tool result says the question was sent.
- The root session's `ask` is unchanged: it asks the user in a dialog.

Nested delegation needs nothing more: the agents a child starts are items in the child's host, so a child orchestrator that ends its turn with a worker running waits, and the worker's completion wakes it.

## Startup and responsiveness

A streaming launch card, a ready child session and the child's first model response
are different milestones. BB and the dashboard receive live activity changes in
250 ms batches; the TUI polls them directly. See [startup measurements and tuning](docs/performance.md)
for the measured breakdown and ways to make quick lookup agents respond sooner.

## Child session lifecycle

A child session runs in the parent's process but is a full Pi session with its own extension set.
It receives the standard pair of session lifecycle events:

| Event              | When                                                | Reason                                                      |
| ------------------ | --------------------------------------------------- | ----------------------------------------------------------- |
| `session_start`    | Extensions are bound, before the child's first turn | `"startup"`, or `"resume"` when its transcript was reopened |
| `session_shutdown` | The child session is disposed                       | `"quit"`                                                    |

Disposal happens when the retention window for a done agent (idle, no open work) expires, when the in-memory records of done agents are cleared at session start or switch, when a stop, a failure or the turn limit ends an agent that held work (its work is called off first), when the parent session shuts down, or when child extension binding fails partway.
An agent that is running, queued or waiting on open work is never disposed by retention or clearing.
Clearing them loses no history: the session keeps every agent's saved record (see [Saved records and the roster card](#saved-records-and-the-roster-card)).
It does **not** happen the moment an agent finishes: the session is retained so a resume is cheap, per the `consumedSessionRetentionMinutes` and `unconsumedSessionRetentionMinutes` settings above. A released agent still takes `subagent_send`, which reopens its transcript, at the cost of rebuilding the session.

The shutdown event is dispatched and awaited **before** the child's `AgentSession` is disposed, so a handler still has a live context and can close what it opened — stdio subprocesses, sockets, timers, file handles.
Each child's shutdown is bounded: a handler that never resolves is abandoned after a few seconds and disposal proceeds, so one misbehaving extension cannot stall the parent's teardown or Pi's exit.

If you author an extension that runs in children, note that its `session_shutdown` handler now fires **once per child session** in addition to once for the parent.
A handler that flushes a log, writes a summary, or closes a shared resource should be safe to run repeatedly within one process.
Before this behavior existed, children fired `session_start` with no matching shutdown, so extension-owned resources accumulated for the life of the parent process.

## Reload, restart and lost work

A parent `/reload` or restart does not stop its agents or cancel what they wait on. Every agent keeps its saved record, and an agent that was **waiting** (idle with open work: a job, a watch, a question, an agent of its own) or whose **run was in progress** is brought back when the parent starts, so its work can be taken over. Nothing restarts on its own: no model run happens at startup, and reopening an agent takes no concurrency slot.

| What the agent held                                   | After `/reload`                                                                                                              | After a restart (new process)                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| A job or watch (pi-job)                               | Kept: pi-job's reload handoff hands it to the reopened child. The agent is still `waiting: CI`, and its completion wakes it. | Lost: the process that ran it is gone.                                             |
| A question to the parent (pi-ask)                     | Kept, still open; `subagent_send` answers it.                                                                                | Kept, still open; `subagent_send` answers it.                                      |
| An agent of its own (nested delegation)               | Lost: a child's own subagents end with the reload.                                                                           | Lost.                                                                              |
| A run in progress (running or queued)                 | Ends as `interrupted`, and the agent is idle. Any job it had started is kept as above.                                       | Ends as `interrupted`, and the agent is idle.                                      |
| A message that arrived while the parent was reloading | The agent is queued for a run through the limiter (a job that ended in the gap wakes it).                                    | Already in its transcript; it sees it on its next run, and none starts at startup. |

Which session starts decides what is restored: `reload`, `startup` and `resume` restore; `new` has no agents; `fork` copies a branch whose agents belong to the session it was forked from, so it reopens nothing. A session that is itself a child restores nothing, whatever the reason: its own subagents end with the reload that ended it. What a session shutdown does to the agents depends on why it ends: a run in progress is cut short as `interrupted`, a waiting agent keeps its work open in its own transcript, and nothing is cancelled or reported. A `reload` is told to the children that hold open work (pi-job keeps their jobs for the sessions it reopens); `quit`, `/new`, `/resume` and fork end their extensions for good, so their jobs die and the next start reports them lost.

**What lost work looks like.** Work that nobody could take over is closed as lost and reported two ways, once per startup:

- **The agent** is told in its own transcript (the `work:lost` message of pi-work's host, written without a run, or, when its transcript cannot be reopened in a session, straight into the file), so it sees what it lost on its next run.
- **The parent** gets ONE message, `subagent:lost`, listing every agent that lost something and what: `- <id> <type> "<description>": its run was interrupted and did not finish; lost watch "CI"; still waiting on "answer"`. It starts no turn. The parent's own item for such an agent is closed without a completion message, so the report is the only message about it.

An agent that lost everything it waited on is idle and takes `subagent_send`; one that still waits (on a question, or a job a reload kept) is still waiting. A saved record whose transcript, directory or agent type is gone cannot be reopened: its work is reported lost, and `subagent_send` says why it cannot take a message.

The record of an agent that was waiting carries what it waited on (`waitingOn`), which is how the next start knows to reopen it; a corrected record is saved for an agent that was interrupted or lost its work, so a second reload does not report it again. Reopening is concurrent (at most four sessions at a time) and the parent's startup waits for it: a parent with many waiting agents starts a little slower.

**A child that hangs is given up on after 20 seconds.** Reopening one agent is bounded (`RESTORE_TIMEOUT_MS`, 20 s, not a setting), because a child whose extension never finishes its `session_start` would otherwise hold the parent's startup for good, before the UI exists to interrupt it; a hung agent holds one of the four lanes for the bound at most, so the others are not delayed beyond it. On timeout the agent is treated as not reopened: its saved record is left as it was (so `subagent_send` can still reopen it, and the next start tries again), nothing is claimed lost (its work was not checked, and may still be open in its own transcript), and the parent's item for it is cancelled. It is named in the one `subagent:lost` message as "could not be reopened at startup". If its session does arrive later it is disposed, never attached, and nothing runs in it; it also writes nothing to the agent's transcript (no lost report, no new entries), so a `subagent_send` that reopened the transcript meanwhile is unaffected. A restore that completes after the parent shut down does the same: the session is disposed and nothing is registered or saved. A session that never arrives cannot be reclaimed.

The report's text and its `details` are bounded: at most 30 agents and 8 items of each list are spelled out, every text is clipped to one line with control characters stripped, and quotes and backslashes inside quoted texts are escaped (`\"`). `details` carries `totalAgents`, and per agent `lostCount` and `waitingOnCount`, so nothing is dropped silently.

## Saved records and the roster card

The parent session appends a `subagent:record` custom entry for every lifecycle step of each agent it starts: when the agent is queued or starts running, when a resume starts, and when a run settles.
Each entry carries the agent's ID, type, description, status, result, error, turn budget, timings, tool count and transcript path, plus its model and thinking level, the turn ceiling the spawn asked for, and the directory it runs in.
The last entry for an ID wins.
An entry records the agent's `status` (`queued`, `running` or `idle`) and, once idle, the `outcome` of its last run (`completed`, `turn-limit`, `error`, `stopped` or `interrupted`). Entries written before this shape, with a `status` of `completed`, `aborted`, `error`, `stopped`, `queued` or `running`, are still read: the first four become idle with that outcome, and a queued or running one becomes idle and interrupted.
The entries sit on the branch that started the agent, so they follow it through `/tree` and forks, and entries written by older versions without the newer fields still load.
Once the child session is ready, another running entry saves its resolved model, directory and transcript path so an interrupted run can be inspected.
Lifecycle updates from an agent hidden by `/tree` do not add it to the new branch; the latest update is held in memory and written when `/tree` returns to a branch containing that agent.

A compaction summarizes away the results that named the agents the model started.
Once after it, a roster card built from the branch's records and any still-live agents is written into the transcript:

```text
Subagents started by this session (restored after compaction; their status may have changed since: subagent_get for the current list, subagent_get <id> for details, subagent_send <id> to give an idle one more work):
- 9a8b7c implementer "Migrate session store": waiting: answer
- 5e6f7a reviewer "Review CI": waiting: CI checks
- d4e5f6 review "Review roadmap step 3": running
- a1b2c3 implementer "Add token refresh": idle, last run completed 14:10
- 77e0aa explorer "Map auth call sites": idle, last run failed: turn budget exhausted
- 2 older completed agents not shown
```

The card is a hidden message: the model reads it, the terminal does not show it. It stays where it was written, so later requests do not repeat it and the prompt cache keeps working.
A `/reload`, `/resume` or `/tree` keeps the results in context and writes no card, unless the branch's latest compaction has none yet.
It holds at most 20 agent lines, dropping the oldest failed and completed agents first and counting them on the last line; waiting and running agents are never dropped.
An idle agent shows how its last run ended, and `(cannot take a message)` when `subagent_send` would refuse it (its transcript or directory is gone). Descriptions are cut to 80 characters and what an agent waits on or why it failed to 160, without splitting a wide character or emoji.
A branch that started no agents gets no card.

## Views

From session start to shutdown pi-subagent defines three views on the session's bus (see
[`pi-surface`](../../packages/pi-surface/README.md)), so pi-dashboard and bb draw the widget,
the roster and their counts. The explorer and the summary are built from one complete roster
of the current branch, an empty one included: the same agents, states and ordering as
`subagent_get`, from saved branch records with live records overriding their state, plus
tool uses, live tokens and a note for waiting, progress or failure. No view carries result
text or transcript contents.

| Id                  | Kind     | What it shows                                                                                                                                                                             |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subagent.widget`   | widget   | The above-editor widget's agents as a JSON `WidgetModel`, with whole rows and a still glyph for the spinner; the clock is the row's `lead`, and a running one carries its start (`since`) |
| `subagent.explorer` | explorer | Every agent on the branch, with its state as a badge and its facts and note inline; an `Active` tab                                                                                       |
| `subagent.summary`  | summary  | The branch's agents counted by state, and the main agent's `profile`, even with no subagents                                                                                              |

All three announce a change after startup restoration, `/tree`, and lifecycle and progress
changes, the widget again at each turn,
when finished agents age out of it, and the summary whenever the main-agent profile is
selected, switched, restored by a start or `/tree`, blocked or cleared.

`subagent.summary` counts the whole branch, never the widget's rows. Every count is present,
zero included, so a session with no subagents reads zeros where one without pi-subagent has
no view:

| Key         | Counts                                                     | `live` |
| ----------- | ---------------------------------------------------------- | ------ |
| `running`   | Agents running a turn                                      | yes    |
| `queued`    | Agents waiting for a concurrency slot                      | yes    |
| `waiting`   | Idle agents waiting on open work (a job, an agent, answer) | yes    |
| `completed` | Agents whose last run completed                            |        |
| `failed`    | Agents whose last run ended in an error                    |        |
| `stopped`   | Agents stopped, aborted at their turn limit or interrupted |        |
| `total`     | Every agent on the branch, whatever its state              |        |

`total − running − queued − waiting` is the finished agents, live and saved alike. `active` is
the newest running agent, `{ id, label: "<agent>: <description>" }`.

`profile` is the main agent's profile while it runs one (`--agent`, `PI_MAIN_AGENT`, an
agent model, or restored from the branch): `{ name, label?, description? }`, where `label`
is its display name. It is absent while the session runs no profile or a failed selection
blocks it; after a failed switch to an agent model it is still the profile that runs.
Consumers read it here, never from the `agent:profile` entry.

Running, queued and waiting agents exist only while this Pi process runs, so they are
process-bound (pi-surface's `live`) and a saved snapshot settles them: their counts read 0;
`active` is removed; the widget's heading goes idle with no counts, a running or waiting row
reads `■ stopped` in the `stopped` group and its clock stops at its text; the explorer's badge
reads `stopped`. Finished agents are the branch's history and are never `live`; `total` and
the profile survive settling, so the agents that stopped with the process count as finished,
as their settled rows read.

Agent lifecycle events are emitted via `pi.events.emit()` so other extensions can react:

| Event                       | When                                                                             | Key fields                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `subagent:created`          | Agent registered                                                                 | `id`, `type`, `description`                                                                                              |
| `subagent:started`          | Agent transitions to running (including queued→running)                          | `id`, `type`, `description`                                                                                              |
| `subagent:completed`        | Agent finished successfully                                                      | `id`, `type`, `status`, `turnBudget`, `durationMs`, `tokens` (lifetime `{ input, output, total }`), `toolUses`, `result` |
| `subagent:failed`           | Agent errored, stopped, or aborted                                               | same as completed + `error`, `status`                                                                                    |
| `subagent:queued`           | A message gave an idle agent a run that waits for a slot                         | `id`, `type`, `description`                                                                                              |
| `subagent:waiting`          | A run ended with open work: the agent is idle and waiting, not done              | `id`, `type`, `description`, `reason` (the labels of what it waits on); again when that changes                          |
| `subagent:resuming`         | An idle agent's new run started (also an agent's first run started by a message) | `id`, `type`, `description`                                                                                              |
| `subagent:resumed`          | That run reached a terminal state (completed/error)                              | same as completed + `error`, `status` (`buildEventData` shape) — `status`/`error` discriminate                           |
| `subagent:steered`          | Message delivered to a running agent, or added to a queued agent's waiting run   | `id`, `message`                                                                                                          |
| `subagent:compacted`        | Agent's session successfully compacted                                           | `id`, `type`, `description`, `reason` (`"manual"` / `"threshold"` / `"overflow"`), `tokensBefore`, `compactionCount`     |
| `subagent:settings:loaded`  | Persisted settings applied at extension init                                     | `settings` (merged global + project, defaults filled in)                                                                 |
| `subagent:settings:changed` | `/subagent:settings` mutation was applied                                        | `settings`, `persisted` (`boolean` — `false` on write failure)                                                           |

`tokens.total` = `input + output + cacheWrite`.
`cacheRead` is excluded — each turn's `cacheRead` is the cumulative cached prefix re-read on that one API call, so summing per-message would over-count it.
Use `contextUsage.percent` (surfaced as `(NN%)` in the widget) for current context size.

## Worktree Isolation

Worktree isolation is not part of this core.
pi-git provides it: `handoff: { worktree: { branch } }` on `subagent_start` creates or reuses that branch's worktree and sets the call's `cwd` before it runs ([Starting a subagent in a worktree](../pi-git/README.md#starting-a-subagent-in-a-worktree)).
Any other caller that prepared a directory passes it as `cwd`; the child runs there and keeps taking messages there, and the core never removes the directory for it.
The earlier `isolation: "worktree"` spawn flag and `isolation:` frontmatter key were removed from the core.

## Removed: agent memory and skill preloading

Persistent agent memory (the `memory:` frontmatter key) and skill preloading (the `skills:` frontmatter key) were removed when the core was slimmed down.
Children inherit the parent's skills and extensions by default, so the `isolated`, `extensions`, and `skills` frontmatter keys no longer exist.
Package-level extension opt-outs live in the [`excludedExtensionPackages`](./docs/configuration.md#excluding-package-extensions-from-children) setting rather than agent frontmatter.

## Migrating from `disallowed_tools`

The `disallowed_tools` frontmatter field has been removed.
Use [`@gotgenes/pi-permission-system`](https://github.com/gotgenes/pi-permission-system)'s `permission:` frontmatter instead — it provides richer semantics (allow/ask/deny vs. binary hide):

```yaml
# Before (no longer supported)
disallowed_tools: bash

# After
permission:
  bash: deny
```

## Permission System Integration

When [`@gotgenes/pi-permission-system`](https://github.com/gotgenes/pi-permission-system) is installed, this extension integrates automatically:

- **Per-agent permission policies** — define `permission:` in agent YAML frontmatter to set allow/ask/deny rules per agent type.
  The permission system resolves the agent name from the `<active_agent>` tag in the child system prompt.
- **Tool filtering** — the permission system's `before_agent_start` handler removes denied tools from the child session before the agent starts.
- **`ask`-state forwarding** — when a child session triggers an `ask` permission, the prompt forwards to the parent session's UI.
  The parent approves or denies, and the child resumes.
- **Deterministic child detection** — this extension publishes `subagent:session:created` before `bindExtensions()` fires; the permission system subscribes and registers the child session synchronously, so detection does not rely on env vars or filesystem heuristics.
- **Unguarded children are announced** — this extension also publishes `subagent:session:bound` once a child's extensions have bound; the permission system uses it to notice a child that loaded no permission node of its own — the case [`excludedExtensionPackages`](docs/configuration.md#excluding-package-extensions-from-children) can create — and warns rather than letting it run ungated in silence.

No configuration is required.
When `@gotgenes/pi-permission-system` is not installed, the lifecycle events have no subscriber — a harmless no-op.

## For Extension Authors

### Extensions that append to the system prompt

If your extension appends to the system prompt from a `before_agent_start` handler, your parent-session block does **not** ride into child sessions.
A child inherits only the stable part of the parent's prompt — everything Pi assembled ahead of the skills catalogue, and ahead of `<project_context>` too for a child running in another directory — so anything appended after that is dropped.
See [What a child inherits from the parent's prompt](./docs/configuration.md#what-a-child-inherits-from-the-parents-prompt) for the full layer breakdown.

This is usually invisible to you, because your handler runs in the child too: a child binds the parent's extension set, and its turn loop fires `before_agent_start` the same way the parent's does.
An unconditional appender therefore writes a fresh block built for the child's own session — which is what you want, since the parent's copy named the parent's directory, model, and session.

Two cases need care:

- A handler gated on something a child lacks — an interactive UI, a terminal, or state your extension cached at `session_start` — appends nothing in the child.
  That child now carries no block at all, where previously it inherited one built for the parent.
  If your guidance applies to children, make the handler unconditional or derive its inputs from the event context rather than from cached session state.
- An extension excluded from children through [`excludedExtensionPackages`](./docs/configuration.md#excluding-package-extensions-from-children) contributes nothing to a child by design, and no longer leaks its parent-session block in either.

Extensions that _shape_ the prompt at the provider boundary rather than appending to it are unaffected — the region they rewrite is the identity a child inherits verbatim.

An extension that states something **per session** — which tools this session may call, which skills it loaded — should append it rather than edit the inherited identity, even when Pi wrote its own copy up there.
Editing that region rewrites bytes the child inherited from its parent, which ends the prefix the two share ([#890](https://github.com/gotgenes/pi-packages/issues/890)).
Pi's own `<tools>` and `<rules>` sections are the exception: they describe one session's tools, so a child drops its parent's copies, and a per-session tool statement belongs after `<cwd>` ([ADR 0011](./docs/decisions/0011-tool-surface-sections-are-session-resolved.md)).

## Scope and non-goals

**Purpose.**
A minimal, in-process sub-agent core.
It spawns a child session derived from the parent, runs the turn loop, streams and collects the result, gates concurrency, supports resume, and publishes its lifecycle.
Everything else is a consumer.

**In scope.**
Defects in the surfaces the core already owns, completeness of the public lifecycle-event contract, and internal work toward the minimal-core target.
Anything attaching to the core subscribes to a lifecycle event — see [ADR-0002](./docs/decisions/0002-extensions-on-a-minimal-core.md).

**Non-goals.**

- _Capability the fork deliberately left behind._
  Scheduling, cross-extension RPC, model-scope enforcement, and a built-in tool denylist are out of scope; [`tintinweb/pi-subagent`](https://github.com/tintinweb/pi-subagent) keeps them in one package.
- _Policy about what a child may do._
  Tool restriction is allow/ask/deny in a permission layer, not a binary hide in a spawner — see [Migrating from `disallowed_tools`](#migrating-from-disallowed_tools).
- _Settings-level overrides of an agent's tool selection._
  An agent's `tools:` frontmatter chooses its capabilities: omitted or `all` includes currently registered built-in and extension tools; explicit names restrict them; `-name` excludes. A global setting that widens a read-only `explore` agent's declared tools would violate its contract.
  The core does install its own protocol in every child — the `<active_agent>` tag, the parent-context prefix, the `work:parent` link that points pi-ask's `ask` at the parent, and the `parent_notify` tool — none of which reaches the filesystem, the shell, or the network.
- _A global run-mode default._
  Agents always run in the background; there is no run mode to set.
- _Provider seams with no consumer._
  A seam nobody supplies is a speculative abstraction that taxes every reader; the architecture may admit one without shipping it until a real consumer exists.

The [architecture doc](./docs/architecture/architecture.md#scope-and-non-goals) carries the full inventory, including the removed UI surfaces and the reasoning behind each.

**Where adjacent requests belong.**
Tool restriction and per-agent permission policy → [@gotgenes/pi-permission-system](https://www.npmjs.com/package/@gotgenes/pi-permission-system).
Worktree isolation → pi-git's `handoff: { worktree: { branch } }` on `subagent_start`.
Timed dispatch, telemetry, and alternate UIs → a consumer over the lifecycle events.
A batteries-included alternative → upstream [`tintinweb/pi-subagent`](https://github.com/tintinweb/pi-subagent).

## Documentation

| Document                                            | Contents                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Configuration](./docs/configuration.md)            | Default agent types, custom agent files and their frontmatter fields, and the `subagent.json` settings file    |
| [Architecture](./docs/architecture/architecture.md) | Design principles, domain decomposition, module dependency flow, Mermaid diagrams, and the improvement roadmap |

## License

MIT — [tintinweb](https://github.com/tintinweb) (upstream) and [Chris Lasher](https://github.com/gotgenes) (fork)
