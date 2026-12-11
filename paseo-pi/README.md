# Personal Pi (Paseo provider)

Run [Paseo](https://github.com/getpaseo/paseo) agents on Pi with a provider this
repository owns. It is Paseo's own Pi provider, forked at Paseo 0.18.2 and
ported onto the plugin API, so how Paseo runs Pi can change here: it shows up in
Paseo as **Personal Pi**, beside Paseo's built-in Pi.

![A Personal Pi agent in Paseo's web UI: the prompt, its tool calls and the reply](../docs/images/paseo/personal-pi.png)

Provider id `personal-pi`, plugin id `personal-pi`, package
`paseo-plugin-personal-pi`. It is its own package with its own toolchain, not
one of the bundle's npm workspaces. Provenance and the exact upstream commit are
in [CHANGELOG.md](CHANGELOG.md#initial-import).

The composer's **Profile** selector lists the profiles this Pi session can run.
Selecting one compacts and switches through Pi's `subagent.switch` action; the
selected value changes when Pi reports that profile applied. A profile can also
be supplied as the provider's `profile` option for a new agent. Existing sessions
restore their saved profile. A switch during a turn is refused.

Before the first message, you can also choose **Agent · dig** (or another
profile) in **Model**. Its instructions and tool defaults apply to the first
response; **Profile** reflects the profile Pi actually applied. Once that run
fully settles, including tools, retries and queued messages, **Model** changes
to the physical model that answered. **Profile** keeps owning the instructions,
so changing it later does not leave an old agent-model choice to reapply the
previous profile. The handoff changes no tools or instructions and keeps your
current thinking choice (Pi clamps unsupported levels).
It does not change your defaults for new sessions or affect Pi in other hosts.

The bridge learns the physical route from the response, so the model label
can remain **Agent · dig** throughout the first run; it never switches mid-run.
An aborted or failed run, a missing physical model, or a refused model switch
leaves the selection alone. Choose an available physical model manually if
needed. This requires Pi's `agent_settled` event; older Pi versions without it
do not automatically hand off.

Every pi-ask questionnaire, from a single question to several with
multi-select ones among them, is one Paseo question request: it shows in the
agent's chat with a tab per question and is answered there, whether or not
an Attention client is connected. Headers are made unique within the request
(`Q2`, `Scope (2)`), multi-select answers are matched against the option
labels, typed text becomes pi-ask's own-words answer, and `notes` and `note`
in the answer come through when a client sends them. Denying or dismissing it
cancels the questionnaire. The Attention screen still lists open
questionnaires and can answer them too: whichever answers first counts, and
the other one closes. Pi session names currently remain separate from
Paseo agent names: Paseo does not expose rename to plugins.

## At a glance

- **What you see:** a Personal Pi provider with an orbit Pi icon in Paseo's
  provider list and agent tabs. An agent on it shows Pi's turns as Paseo's
  own timeline: your messages, assistant text, reasoning, tool calls and
  errors, compactions, each turn's stats and the context meter. Its model and
  thinking pickers list Pi's models and switch the running session. Close
  it, or let Paseo stop it when idle, and opening it again resumes the same
  Pi session and replays its history, turn stats included. The bundle's
  state shows in Paseo's own displays (see
  [Paseo's own displays](#paseos-own-displays)): pi-todo's tasks as Paseo's
  task list (the "3/7 tasks" pill above the composer and a row per change in
  the timeline), and the bundle's counts (tasks, subagents, stash, Git) in
  the context meter's popover, under Pi's usage. Its subagents are Paseo
  subsessions: the "N subagents" chip above the composer lists them, working
  or done, and opens each one's own timeline (see [Subagents](#subagents)).
  A **Pi** pill above its
  composer opens the [Pi panel](#the-pi-panel): the session's todos,
  subagents, stash, and any other explorer or detail view the bundle
  publishes, live while it is open. While the agent has pull requests still
  in play, a pill with their count ("2 PRs · 1 failing") opens the
  [Git panel](#the-git-panel): its pull requests with their statuses, and its
  worktrees, as bb's Pi Git tab has them. **Attention**, marked
  by an inbox in Paseo's sidebar, with a count (red while a question waits), opens the
  [Attention screen](#the-attention-screen): what every Personal Pi agent
  needs from you, running or stopped, beside a reading pane where you reply,
  dismiss or answer Pi's questions. An agent that owes you something has a
  pill above its composer ("1 question", "2 need you") that opens it there.
  A question also notifies your phone while no Paseo client is open: Paseo
  alerts for an agent's first waiting question, and Personal Pi pushes each
  further one that opens while another still waits. The
  [Attention panel](#the-attention-panel) shows one agent's items beside its
  chat, in the same reading pane; another plugin opens it on an item.
- **What you type:** messages with images (sent to Pi as images when the
  model takes them, as file paths when it does not), a message while a turn
  runs (Pi takes it into the turn), Stop, and slash commands: the `/` menu
  lists `/compact [instructions]` and `/autocompact [on|off|toggle]`, which
  the provider runs itself, then every command Pi lists: the bundle's
  extension commands (`/todo`, `/todo:add`, `/stash`, `/subagent:agents`, …),
  prompt templates and skills (`/skill:<name>`). Pi runs those as you typed
  them; a `/command` the menu does not list goes to Pi as a message.
- **What you do:** turn plugins on in Paseo (`pluginsEnabled: true` in its
  `config.json`), then `paseo plugin install <checkout>/paseo-pi`. Pick
  Personal Pi when you start an agent (`paseo run --provider personal-pi …`).
- **What runs:** `pi --mode rpc --extension <plugin>/pi/index.ts` on the
  daemon's host, from `PATH`, or the command in
  `agents.providers.personal-pi.command` of Paseo's `config.json`. Paseo
  compiles the plugin's server and client bundles (`index.server.ts`,
  `server/`, `index.client.tsx`, `client/`, `shared/`) itself: it has no build
  step and no runtime dependencies beyond what Paseo supplies
  (`@getpaseo/plugin`, zod, and React and React Native for the client). The Pi extension is another
  matter: Pi loads `pi/index.ts` from this checkout, so install the plugin from
  its directory. The extension imports
  [pi-surface](../packages/pi-surface/README.md), the one repository package
  the plugin reaches, from the checkout's `node_modules`.
- **What a client calls:** plugin RPC `views.list` and the subscription
  `views.watch` give every Personal Pi session's pi-surface views (todos,
  subagents, stash, Git, attention, open questions, counts), live;
  `actions.run` runs an action in a session's Pi, such as dismissing or
  replying to an attention item; a client that subscribes to `forms.watch`
  hears pi-ask's open questionnaires and can answer them with
  `forms.answer`; `attention.list` and `attention.watch` give
  what every agent owes you, live while it runs and saved once it stopped. See
  [Views](#views), [Actions and forms](#actions-and-forms) and
  [What is owed](#what-is-owed) below. The views live in the plugin's
  process, so a plugin reload ends every `views.watch` subscription with it:
  a client subscribes again once the plugin is back. The
  [Pi panel](#the-pi-panel) and the
  [Attention screen](#the-attention-screen) are such clients. pi-ask's
  questions come to Paseo as question requests whether or not one runs.
- **What stays running:** an agent that owes you something (a task waiting
  on you, a review request, an open question) is not stopped when idle. Once
  it has stopped for another reason, what it owed still shows, and acting on
  an item reopens the agent first.

**A plugin reload stops every Personal Pi session.** Reinstalling, updating or
reloading the plugin (`paseo plugin reload personal-pi`) ends its process, and
every agent on it shows as closed until someone opens it. Opening one resumes
its Pi session from its saved session file, so nothing is lost but the running
turn.

All of that behaves as on Paseo's built-in Pi, with these differences the
plugin API leaves:

- `/compact` and `/autocompact` run as a command turn of their own rather than
  beside the running one: Paseo interrupts a running turn first. That turn's
  footer has a turn-stats icon the built-in Pi's does not.
- After a message an extension shows outside a turn (a profile's notice when
  you switch model, say), the footer shows the time, not "Worked for …".
- Paseo reports MCP support for every plugin session.
- The task list follows pi-todo, not the third-party todo extensions the
  built-in Pi adapts, and the slash menu leaves out the provider's own bridge
  commands (`/paseo_tree`, `/paseo_capture_entries`), which the built-in Pi
  lists.

Paseo lists Pi's saved sessions (`~/.pi/agent/sessions`) under Personal Pi for
import, and reopens one with the same persistence a Personal Pi agent saves.

Not there yet (the next step of the
[roadmap](../docs/roadmaps/2026-12-02-paseo-pi.md)): rewinding Pi sessions.

## How it works

- `paseo-plugin.json` and `index.server.ts`: the plugin. Its server
  contribution registers one provider.
- `server/provider.ts`: the `ProviderRegistration` and its connection. A
  connection drives one `PiRpcAgentClient`; `session.open` starts Pi, or
  resumes it from the session's persistence, and `session.prompt`,
  `session.interrupt`, `session.configure`, `session.permission`,
  `session.can_stop_runtime` and `session.close` go to that Pi session.
- `server/events.ts`: `SessionEventMapper` turns the core's stream events into
  provider events. Paseo reads an assistant message or reasoning block as a
  growing snapshot under one timeline id, so it sends the whole text so far;
  a tool call keeps one id from running to completed.
- `server/displays.ts`: the session's pi-surface views as Paseo's own todo
  item and metrics, and Pi's commands as Paseo's slash commands; see
  [Paseo's own displays](#paseos-own-displays).
- `server/subsessions.ts`: the session's subagents as Paseo child sessions,
  each following its subagent's session file; see [Subagents](#subagents).
- `server/agent.ts` and the files beside it: the forked core. `agent.ts`
  speaks Pi's RPC protocol (`cli-runtime.ts`, `jsonl-rpc-process.ts`), maps
  Pi's events and history (`tool-call-mapper.ts`, `history-mapper.ts`) and
  writes the small Pi extension it starts Pi with (system prompt, MCP servers,
  tree capture for history and rewind).
- `server/agent-types.ts`: the types the core speaks, the part of Paseo's
  daemon-internal `agent-sdk-types.ts` it still uses.
- `index.client.tsx` and `client/`: the plugin's client, the
  [Pi panel](#the-pi-panel).
- `pi/index.ts`: Personal Pi's own Pi extension, which Pi starts with, and
  `server/channel.ts`: the provider's end of the private channel to it.
  `shared/channel-protocol.ts` is their protocol; see
  [The internal extension](#the-internal-extension) below.

The upstream provider imported about 2,300 lines of Paseo's daemon. What it
still needs is copied in, each file naming where it came from
(`message-content-stream.ts`, `jsonl-frame-decoder.ts`, `turn-metrics.ts`, …);
the process launch goes through the plugin SDK's `spawnProcess`. Its
installation, update and diagnostics code is gone: the daemon and the plugin
API do those. `session-descriptor.ts` lists Pi's saved sessions for Paseo's
import.

### Persistence

`session.opened` carries the Pi session in its `persistence`:

```json
{
  "version": 1,
  "data": {
    "sessionId": "01a235a2-…",
    "sessionFile": "~/.pi/agent/sessions/…/2026-12-02T07-22-23-466Z_01a235a2-….jsonl",
    "cwd": "/path/to/project",
    "model": "provider/model",
    "thinkingOptionId": "medium"
  }
}
```

Paseo saves it on the agent and sends it back with `session.open` when the
agent is opened again, with `history: "replay"`: the provider then starts Pi
with `--session <sessionFile>` and sends the session's history as timeline
items before `session.ready`. It sends `session.persistence` again after a turn
if Pi moved to another session file.

### Capabilities

The connection offers `prompt.message`, `prompt.image`, `prompt.command`,
`prompt.steer`, `permission`, `session.can_stop_runtime`,
`session.configure`, `session.metrics`, `session.persistence` and
`session.subsession` (a session's subagents open as its children: see
[Subagents](#subagents)).

- `session.configure` switches Pi's model or thinking level, then sends
  `session.config` and, when what reopens the session changed,
  `session.persistence`. Pi has no modes or provider options.
- `session.commands` lists `/compact` and `/autocompact`, the commands the
  provider runs itself outside Pi's prompt, as the session opens; once Pi
  has answered `get_commands`, it lists them again with Pi's commands after
  them (see [Paseo's own displays](#paseos-own-displays)). A
  `prompt.command` for `/compact` or `/autocompact` completes without a turn
  and reports into the timeline; any other goes to Pi's prompt as
  `/<name> <arguments>`, as Pi's own commands expect.
- A `steer` prompt joins the running turn through Pi's `steer`; when Pi cannot
  take it the prompt fails and Paseo interrupts and sends it anew.
- Usage follows each turn (`session.usage`), turn stats ride on the completed
  turn, and `session.metrics` carries the session's totals, live and on
  replay.

Pi's dialogs (confirm, select, input) become Paseo permission requests.
`session.can_stop_runtime` answers no while a turn, a dialog or queued work is
in flight, and also until the session's Pi has sent its views and while it owes
anything: see [What is owed](#what-is-owed).

### The internal extension

The provider starts every Pi with `--extension <plugin>/pi/index.ts`, so the
extension loads only in sessions Personal Pi runs: the terminal and other hosts
never see it. It talks to the provider over a private channel, one per session:

```mermaid
sequenceDiagram
  participant P as Provider (session.open)
  participant X as pi/index.ts (in Pi)
  P->>P: listen on a local socket, mint a single-use token
  P->>X: start Pi with PI_PASEO_CHANNEL and PI_PASEO_CHANNEL_TOKEN
  Note over X: session_start, RPC mode: take both out of the environment
  X->>P: hello {version, token, pid, reason, session}
  P->>X: hello {version, next}
  Note over X: session_shutdown
  X->>P: close {reason}
```

- **The socket** is a Unix socket in a private temporary directory (`/tmp` when
  the temporary directory's path is too long for one), or a named pipe on
  Windows. It is removed when the session closes.
- **The token** is good for one connection. A wrong or spent token is refused
  and logged. The provider's `hello` carries the next one: a reload, `/new`,
  `/resume` or a fork ends the extension and starts a new copy of it in the
  same Pi process, and the old copy leaves that token in the environment for
  the new one, which connects with it and takes it out again. Should Pi switch
  before the provider's `hello` arrives, the old copy has no token to leave:
  its `close` says so (`handover: false`), and both sides warn, the provider
  in the plugin's log and the extension on Pi's stderr.
- **A connection ends** when the extension's `close` arrives, or when its
  socket closes without one (`lost`). A copy that a successor replaced before
  its `close` was read ends unreported: the successor's `hello` came first.
- **Only the session Paseo started connects.** Subagent children run in the
  same process and don't load `--extension` paths at all. Even when one loads
  the extension (from settings), it runs in print mode, not RPC, and the token
  is already gone from the environment. State lives in the extension's
  closure; nothing goes on `globalThis`.
- **The protocol** is line-delimited JSON, versioned
  (`CHANNEL_PROTOCOL_VERSION`), one message per line of at most 8 MiB. Beside
  `hello` and `close`, it carries `view` and `views` (pi-surface views,
  extension → provider; see [Views](#views)), `action` and `form.answer`
  (provider → extension), each answered by `action.result`, and `forms`
  (provider → extension: whether a client answers the session's forms); see
  [Actions and forms](#actions-and-forms). `subagents` (extension → provider)
  lists the session's subagents; see [Subagents](#subagents).
- **Logs:** `paseo plugin logs personal-pi` shows `Pi channel: hello` and
  `Pi channel: closed` for each session, `refused a connection` for a bad
  token, `a view has no model` for a view that failed or was too large, and
  `a request timed out` for an action Pi did not answer in time.
  With `PERSONAL_PI_DEBUG=1` in the daemon's environment it also shows each
  `Pi channel: views` and `Pi channel: view` message, with its view id and
  size.

**How the provider finds `pi/index.ts`.** Paseo evaluates the compiled server
bundle from a string, so it has no `__dirname` or `import.meta.url`, and the
plugin API names no plugin directory. The provider reads it where the daemon
records it: `plugins["personal-pi"].path` in `$PASEO_HOME/config.json`
(`~/.paseo` by default). Paseo installs plugins only from directories,
and the plugin process inherits the daemon's environment and working
directory, so this is the directory Paseo runs the plugin from
(`server/extension-path.ts`). When it cannot be found, the provider warns in
the plugin's log and starts Pi without the extension. Loading the extension
from the bundle's `pi.extensions` instead would put a Paseo-only file in every
Pi; a setting or launch variable would have to be kept in step by hand.

### Views

The extension sends the session's [pi-surface](../packages/pi-surface/README.md)
views to the provider one view at a time (`pi/views.ts`), reading them with
`listViews`, `readView` and `onViewChanged` on Pi's bus, the same bus the
bundle's extensions publish on:

```mermaid
sequenceDiagram
  participant B as Bundle extensions (pi.events)
  participant X as pi/index.ts
  participant P as Provider (server/views.ts)
  participant C as A Paseo client
  P->>X: hello {next}
  X->>P: views [every view]
  C->>P: views.watch {agentId}
  P->>C: views (what the session holds now)
  B-->>X: view changed: todo.widget (×4 in one burst)
  Note over X: 250 ms after the first: read once, send if it differs
  X->>P: view todo.widget
  P->>C: view todo.widget
```

- **On connect**, once the provider's `hello` arrived, every view goes in one
  `views` message (as many as fit a line; any others follow as `view`
  messages). It replaces whatever the provider held for the session.
- **On change**, each view is coalesced on its own: the announcements it
  makes within 250 ms of its first become one read, and a `view` message only
  when what it shows differs from what was sent last (the extension keeps a
  digest per view). A view that announces without changing costs one read and
  no message; a removed view is sent as `view: null`.
- **Entries** are `{ id, kind, title, model }`, with `model: null` while a
  view shows nothing. A view whose model throws, is malformed or is over
  pi-surface's `MAX_VIEW_BYTES` (256 KiB) of JSON travels as
  `{ …, model: null, error }`, and the plugin logs it. A view of a kind this
  copy of pi-surface does not know is left out.
- **The provider** keeps the latest entry of every view per session, in
  memory, with Paseo's agent id (`PASEO_AGENT_ID`): `views` replaces a
  session's views, `view` one of them, the end of the session's current
  connection empties them until its successor sends `views`, and the session's
  close forgets them. One store serves every connection and the RPC.

The plugin RPC (contracts in `shared/views-rpc.ts`), both taking an optional
`{ agentId?, sessionId?, ids? }` filter; `ids` narrows each session to those
views, in its lists, snapshots and changes, so the Git pills watch every
agent's `git.summary` and hear nothing else:

| Name          | Kind         | Answers                                                                                                                                                                                   |
| ------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views.list`  | RPC          | `{ sessions: [{ sessionId, agentId, views }] }`, views by id                                                                                                                              |
| `views.watch` | subscription | first `{ type: "views", sessionId, agentId, views }` per session, then `views` (replaced), `{ type: "view", sessionId, agentId, id, view }` (`null`: removed) and `{ type: "closed", … }` |

### Paseo's own displays

`server/displays.ts` follows each open session's views in the view store and
turns them into what Paseo's built-in agents send:

![The metrics popover of a Personal Pi agent: Pi's usage, then the bundle's counts for tasks, subagents and stash; the "3/7 tasks" pill above the composer](../docs/images/paseo/personal-pi-displays.png)

| From                           | To                        | How                                                                                                                                                                                                                                                                                                             |
| ------------------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pi-todo's `todo.explorer` view | a `todo` timeline item    | Each task by its key: the label after `<key>: ` is its text, the badge's status its state (`waiting` and `blocked` read as pending, with "(waiting on you)" or "(blocked)" after the text). Sent again, under one id, whenever the tasks change.                                                                |
| every `summary` view           | rows of `session.metrics` | One row per summary, titled with the view's title: its counts above zero, `3/7 completed` first for tasks, less a few reference counts (pending and archived tasks, stash versions and store sizes, Git's removed and other worktrees, PRs opened here and watched). A row with an error count reads as danger. |
| Pi's `get_commands`            | `session.commands`        | Extension commands, prompt templates and skills, with their descriptions, after `/compact` and `/autocompact`; listed again whenever the extension (re)connects (a reload, `/new`, `/resume`), and sent only when the list changed.                                                                             |

- **Tasks.** Paseo compares each todo item with the last one and writes a row
  per change ("Created 7 tasks", "Added …", "Started …", "Completed …"); the
  same tasks again only refresh the last row, so a reconnect that sends them
  again adds nothing. Its composer pill ("3/7 tasks") opens the whole list. A
  row Paseo writes inside a turn that also used tools sits in the turn's
  collapsed "Used N other tools" group, as the built-in agents' do; the pill
  is always there. The tasks stay as last sent while Pi is not connected; an
  emptied list (`/todo:clear`) is sent as one.
- **Counts.** `session.metrics` replaces the whole list, so the provider keeps
  Pi's usage metrics (tokens, cache, tool calls, cost) and the count rows
  apart and sends both, usage first, whenever either changes. Paseo shows a
  value on one line and cuts what does not fit. The counts go when the
  extension disconnects and come back with its views.

### Subagents

pi-subagent's subagents open as Paseo child sessions of the agent that started
them, so Paseo's "N subagents" chip lists them and opens each one's own
timeline, with an "Open parent" bar back:

![The subagents chip opened above the composer, listing the working explore and plan agents; each opens its own timeline](../docs/images/paseo/personal-pi-subagents.png)

```mermaid
sequenceDiagram
  participant X as pi/subagents.ts (in Pi)
  participant P as Provider (server/subsessions.ts)
  participant F as The subagent's session file
  participant D as Paseo
  X->>P: subagents [{id, agentType, title, state, toolCallId, file}]
  P->>D: session.opened {parentSessionId, toolCallId, restoration: parent}
  P->>D: session.turn started
  F-->>P: each line Pi appends
  P->>D: timeline.item (task, text, reasoning, tool calls)
  X->>P: subagents [… state: completed]
  P->>D: session.turn completed, session.closed
```

- **The list.** The extension (`pi/subagents.ts`) folds pi-subagent's
  `subagent:record` entries on the session's branch into `subagents` (id,
  type, description, state, the `subagent_start` call that spawned it, its
  session file), at most 100 of the newest. It sends the list when it connects
  and again, 250 ms after a subagent view or lifecycle event, when it
  changed.
- **A child per subagent**, with id `subagent:<agent>:<subagent>`, opens once
  its spawning call is known (Paseo takes the call only as the child opens)
  or once it has a session file. It follows that file as Pi appends to it and
  maps each message as Pi's history is mapped, so text arrives a message at a
  time, not as it streams. A run is the child's turn: completed, failed, or
  canceled for a stopped or interrupted subagent. A subagent that is done
  closes its child; one waiting on open work stays open; one that runs again
  (a message to it) opens the same child again and carries on its timeline.
- **Reopening the agent** replays its subagents with its history: the
  provider waits up to 3 s for the extension's list, opens the children and
  reads their files before `session.ready`. Paseo keeps what comes before
  ready with the session's history and applies it only when it rebuilds the
  timeline from it, so a daemon that still holds the children does not show
  them twice. Paseo closes the children with their parent and marks a
  running one canceled.
- **Stopping one** goes through the [Pi panel](#the-pi-panel): Paseo's
  protocol has no stop for a provider's subsessions, so the chip and the
  child's tab offer none. The panel's Stop runs pi-subagent's `subagent.stop`;
  the subagent's run then ends, and its child closes, as canceled.

### Actions and forms

A client acts on a session through the provider and the same channel: the
provider sends `action` or `form.answer`, the extension runs it on Pi's bus
(`pi/actions.ts`) and answers with `action.result`, and the provider hands the
result back (`server/actions.ts`):

```mermaid
sequenceDiagram
  participant C as A Paseo client
  participant P as Provider (server/actions.ts)
  participant X as pi/index.ts
  participant B as Bundle extensions (pi.events)
  C->>P: actions.run {agentId, action: "todo.unblock", args: {key, rev, text}}
  P->>X: action {requestId, action, args}
  X->>B: dispatchAction
  B-->>X: {unblocked: "limit"}
  X->>P: action.result {requestId, ok, result}
  P->>C: {ok: true, result: {unblocked: "limit"}}
```

- **Actions** are the ones the session's views name: an attention item's
  `dismiss` (`git.attention.dismiss`) and `reply` (`todo.unblock`, with
  `{ text }` added to its arguments), `loadDetail`, and any other pi-surface
  action. The extension runs them with `dispatchAction`, as pi-bb does for bb.
- **Every questionnaire is one question request.** While its channel is
  up, the extension advertises the session's form consumer `paseo`, so pi-ask
  hands each questionnaire to Paseo. For each one that opens, the extension
  opens one Pi `input` dialog carrying the whole questionnaire
  (`shared/questionnaire.ts`), and the provider raises it as one `question`
  permission request; its answer goes back as a `FormAnswer` and runs the
  questionnaire's `submit`, and a deny runs its `cancel`. A questionnaire
  that closes another way (answered through `forms.answer`, aborted, the
  session ended) withdraws its request. When the channel ends, the extension
  withdraws the consumer and pi-ask asks what is still open through Pi's
  dialogs, one question at a time. `forms.watch` subscribers still hear the
  open questionnaires; the provider still sends `forms { answer }`, which
  changes nothing now.
- **Questionnaires** reach the provider as a view, pi-ask's `ask.questions`
  of kind `form`. `forms.watch` sends each watched session's open
  questionnaires, and the same view is in `views.list` and `views.watch`, so a
  client that watches attention views sees open questions in the same stream
  (pi-surface's `attentionRows` makes one list of both). `forms.answer` names
  a questionnaire by id; the extension finds it in the session's form views
  and runs its `submit` with the answer, or its `cancel`. A form view that
  could not be sent (over 256 KiB) arrives in `forms.watch` under `errors`,
  and the plugin logs `a form cannot be shown`; pi-ask itself refuses a
  questionnaire that would not fit.
- **Each request** gets an id of its own and waits for the result with that
  id, at most 30 s. It is never sent twice, and one that went to a connection
  that ended before answering (Pi stopped, reloaded or closed the session)
  fails as `lost`: the action may have run. A result over 256 KiB of JSON
  comes back as `failed`, not as a line too long to read.

The plugin RPC (contracts in `shared/actions-rpc.ts`). `actions.run` and
`forms.answer` name their session by `agentId`, `sessionId` or both;
`forms.watch` takes an optional `{ agentId?, sessionId? }` filter:

| Name           | Kind         | Input                                                                        | Answers                                                                                                                          |
| -------------- | ------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `actions.run`  | RPC          | `{ agentId?, sessionId?, action, args? }`                                    | `{ ok: true, result? }` or `{ ok: false, code, error }`                                                                          |
| `forms.answer` | RPC          | `{ agentId?, sessionId?, questionnaireId, answer }` or `{ …, cancel: true }` | the same                                                                                                                         |
| `forms.watch`  | subscription | `{ agentId?, sessionId? }`                                                   | `{ type: "forms", sessionId, agentId, questionnaires, errors? }` per session, again on each change, then `{ type: "closed", … }` |

`answer` is pi-surface's `FormAnswer`: `{ answers: [{ questionIndex,
optionIndexes?, text?, notes? }], globalNote? }`. Neither call throws for what
can happen to a session; `code` says what went wrong:

| `code`        | When                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `not-running` | no Personal Pi session runs for that agent or session now, or the two names disagree                 |
| `unavailable` | the session runs, but its Pi is not connected now: starting, reloading, or without the extension     |
| `failed`      | Pi refused or the action failed: an unknown action, bad arguments, a questionnaire no longer open, … |
| `timeout`     | Pi did not answer within 30 s; the action may still have run                                         |
| `lost`        | the connection to Pi ended before it answered; the action may have run                               |

### The Pi panel

An agent panel in Paseo's Explorer sidebar (`addAgentPanel`, id `pi`) that
shows one agent's explorer and detail views on one page:

![The Pi panel in Paseo's Explorer sidebar beside a Personal Pi agent: Todos and Subagents open on one page, each with its tabs, count and items, and Stash folded to its header with "1 entry"; the Pi pill above the composer](../docs/images/paseo/pi-panel.png)

- **One page:** every view the session publishes, one under the other with no
  pages to step through: the explorers (todos, subagents and stash first, any
  other by title), then the detail views. pi-git's pull requests and
  worktrees are the [Git panel](#the-git-panel)'s.
- **Folding:** each view sits under a header with its title. A tap on the
  header folds the view away, leaving its count ("7 tasks", "No entries") or
  why it cannot be shown; a second tap opens it again. Every view is open
  until folded, and which are folded is kept with the tab.
- **An explorer** shows its tabs, notices, a count and its items, each with
  its label, then its badge and buttons on the line beneath, in Paseo's
  colors. An item opens in place into its detail: fields, text, bullets and
  preformatted lines. **A detail view** shows its content.
- **Live:** while open, the panel holds a `views.watch` subscription for its
  agent (`{ agentId }`), which sends the views the session has now, then each
  change, so a todo that moves shows at once. No `views.list` call and no
  channel round trip is needed: pi-surface's `readView` takes no parameters,
  so the provider's stored model is what a read would return.
- **Details on request:** a view that loads its items' details through an
  action (`loadDetail`: `todo.inspect`, `stash.inspect`) has them loaded when
  an item opens, with `actions.run` (the action's own arguments plus the
  item's `{ id }`), and again only when the request changes. A failure shows
  in place of the details, as what to do about it: Pi not running, not
  connected yet, too slow, gone before it answered, or the action's own error,
  with **Retry** where one may help. Questions are not the panel's: the
  [Attention screen](#the-attention-screen) answers them.
- **Stop:** in the Subagents explorer, a subagent that is running, queued or
  waiting on work in this Pi (its badge is process-bound, pi-surface's
  `live`) has a **Stop** pill beside its badge. It runs `subagent.stop` with
  the item's `{ id }` through `actions.run` and reads "Stopping…" until the
  explorer shows the subagent stopped. A failure shows under the row, worded
  as for details on request; a subagent that had already finished says so.
- **Where it opens:** In the Explorer sidebar, from the **Pi** pill above the
  composer of every Personal Pi agent (it follows the
  host's agents with `paseo.agents.list` and `subscribe`, `client/agents.ts`),
  and the Command Center has **Open the Pi panel** for the focused agent. On
  another provider's agent neither opens it, and the panel itself says it
  shows only Personal Pi agents.
  The Pi pill comes first among the plugin's pills, but Paseo draws its own
  ("3/7 tasks", "2 working") ahead of every plugin's: a plugin pill takes no
  position.
- **Layout:** React Native with the theme's colors, inset 16 on phones and 24
  on desktop, and no wider than Paseo's chat column (820). On a phone the
  panel takes the screen like any tab.

### The Git panel

![A Personal Pi agent's "1 PR" pill above its composer, and the Git panel it opened in the Explorer sidebar: the pull request with its status and Open, then the session's two worktrees with their states](../docs/images/paseo/git-panel.png)

An agent panel in the Explorer sidebar (`addAgentPanel`, id `git`, its tab
titled **Git**) with the agent's pull requests and worktrees, the explorers
bb's Pi Git tab shows (`client/git-panel.tsx`):

- **Pull requests** first: pi-git's `git.prs` explorer with its tabs (All,
  Draft, Open, Approved, then Closed and Other), each pull request's state,
  review and checks as its badge, and **Open** for its URL. An item opens in
  place into its details: branch, head, when its status was seen, its watch
  and the tool calls that touched it.
- **Worktrees** next: `git.worktrees` with its tabs (This session, Removed,
  Other), each worktree as its repository and branch with its state (clean,
  uncommitted changes, commits not pushed) beneath. The panel leaves paths out
  of the labels; an item's details keep its whole path.
- **Open** shows on an item whose own details have a bare `https:` URL field,
  and opens it in the browser.
- **Live** as the Pi panel is: one `views.watch` subscription for the agent,
  narrowed with `ids` to those two explorers. Without pi-git, or while Pi is
  not running, the panel says so.
- **Where it opens:** the Git pill above the composer, shown while the agent
  has pull requests still in play: opened in this session, and neither
  merged nor closed (the pull request explorer's first tab, `git.summary`'s
  `prs-open`). It reads "1 PR", "3 PRs", or "3 PRs · 1 failing" while any
  fail their checks. One `views.watch` subscription with `ids:
  ["git.summary"]` keeps every agent's count for as long as the plugin runs
  in the client (`client/git.ts`). The Command Center's **Open the Git
  panel** opens it on any Personal Pi agent, pull requests or not.

### The Attention screen

![The Attention screen: the sidebar's inbox icon and count, with a waiting task's detail and reply box beside the list](../docs/images/paseo/attention.png)

A plugin screen (`addScreen`, id `attention`) with every Personal Pi agent's
items, the way pi-surface's `attentionRows` makes them, from one
`attention.watch` subscription the client holds while it runs
(`client/attention-store.ts`):

- **Where it opens:** the **Attention** row at the top of Paseo's sidebar
  (`addSidebarHeaderItem`), whose badge counts what is owed (99+ past 99) and
  turns red while anything blocks; an agent's composer pill, which opens its
  first item; **Open Attention** in the Command Center; and a question's
  notification, which opens that question.
- **The list:** blocking items first (pi-ask's open questions), then the
  owed ones (tasks waiting on you, review requests), newest last within each,
  as one list across agents. A row has the item's icon, title and state, and
  its agent's title with the reason; a stopped agent's items say **Pi
  stopped**. On a phone the list takes the screen and an item opens in its
  place, with a way back.
- **The pane:** the item's agent, state and when it was raised; its detail,
  and the details its view loads (`todo.inspect`) while the agent runs; a button
  for its link (**Open acme/api#12**), **Open agent**, **Dismiss** where the
  view has one, and a reply box where it takes replies. A saved item is marked "last
  known".
- **Answers:** a reply or a dismissal goes through `actions.run`, and a
  question's form (options as chips, words in a text field, **Send answers**
  or **Decline**) through `forms.answer`. Acting on a stopped agent's item
  reopens the agent first ([below](#what-is-owed)): the item clears once its
  Pi has the reply. A failure shows under the buttons as what to do about it.
- **Live:** a plugin reload ends the subscription; the screen says it lost the
  connection, keeps what it had and subscribes again (1, 2, 5, then every 10
  s), starting over from what the plugin sends (`client/live.ts`). The Pi
  panel does the same.

**Who answers pi-ask's questions.** Every questionnaire is a question
request in the agent's chat, whether or not a client runs, and the same
questionnaire shows in the sidebar's count, the agent's pill and this screen.
Whichever answers first counts. The client still holds `forms.watch` for
every agent for as long as it runs, so the screen can answer too. A question
is never left where nobody sees it.

**Notifications** (`server/push.ts`): every questionnaire is also a Paseo
question request, and Paseo alerts once per agent, when its first request
appears (pushed to a phone while no client is active). So an agent's first
waiting question sends nothing from here. Each one that opens while another
of the same agent still waits sends one notification (`notifications.send`):
"Pi asks: …", the question, and an `open` target for its agent, which a tap
opens on the screen. Once all of an agent's questions have closed, the next
one is a first again. Tasks and reviews are owed, not blocking, and send none;
another Pi dialog shows in Paseo as a permission request, which alerts on its
own. The plugin keeps the questions it
pushed, by agent, view and questionnaire id, in
`$PASEO_HOME/plugin-data/personal-pi/notified.json` for seven days (at most
1000), so a reconnect, a reopen or a plugin restart that sends the same open
question again does not push it twice. A push Paseo rate-limits is tried again
7 s later while the question is still open.

### The Attention panel

An agent panel (`addAgentPanel`, id `attention`, in the Explorer) with what
one Personal Pi agent needs from you, one item at a time in the Attention
screen's reading pane (`client/attention-pane.tsx`, which both use), read from
the same store:

- **Where it opens:** **Open the Attention panel** in the Command
  Center, on the agent's first item, and from another plugin through a panel
  target, for an item that plugin cannot reply to or dismiss itself. A target
  takes `{ agentId, item }`: `agentId` is required, as for every agent panel,
  and `item` is checked by the panel's `params` schema
  (`attentionPanelParams`):

  ```ts
  client.workspaceLayout(workspaceId).open({
    panelId: "personal-pi/attention",
    params: { agentId, item },
  });
  ```

- **`item`:** the row key a push names (`<agentId>/<viewId>/<itemId>`),
  `<viewId>/<itemId>`, or the item id alone. The panel opens on that item once
  the store has it; an item that is gone (answered, dismissed) opens the
  agent's first, and an agent with none says "Nothing from this agent needs
  you." An agent has one Attention tab: opening it again with another `item`
  moves that tab to it.
- **Moving:** "2 of 3" with Previous and Next above the pane; when an item
  clears, the next takes its place.
- **Acting:** reply, dismiss, answers, loaded details and links work as on the
  screen, through `actions.run` and `forms.answer` by agent id.

### What is owed

Paseo stops an agent's runtime once it has been idle for its idle period (60
minutes), unless the provider answers `session.can_stop_runtime` with no; it
asks about once a minute, and each no starts the idle clock again. Personal
Pi answers no:

- **until the session's Pi has sent its views.** Opening an agent (a reopen
  included) starts Pi, which rebuilds what the session owes from its session
  file on `session_start`; the extension sends every view once it connects.
  Until that first `views` message, nothing is known, so nothing stops. A Pi
  that never connects (the extension cannot be found or does not load) is let
  go 60 s after the open (`FIRST_VIEWS_TIMEOUT_MS`), and the plugin logs
  `heard no views from the session's Pi in time`;
- **while the session owes anything:** a blocking row (an open
  questionnaire, or a dialog) or an owed item in any attention view, counted
  as pi-surface's `attentionRows` counts them (`shared/attention.ts`): an
  attention view's `max(total, items.length)`, each questionnaire in a form
  view, and a session view waiting on a dialog. While the session's Pi is
  connected the count comes from its views; between two connections (a reload
  in Pi) from what was saved for its agent;
- and, as before, while Pi has a turn, a dialog or queued work.

The plugin's log says each change once: `keeps the session until its Pi sends
its views`, `keeps the session: something is owed` and `lets the session stop:
nothing is owed` (`server/stop-gate.ts`).

**What each agent owes is saved** (`server/attention-files.ts`), one file per
agent, written each time its session's attention views change and flushed
before the session's close is reported:

```text
$PASEO_HOME/plugin-data/personal-pi/attention/<agentId>.json
{ "version": 1, "agentId": "…", "sessionId": "…", "savedAt": 1764660000000,
  "views": [{ "id": "todo.attention", "kind": "attention", "title": "…",
              "model": { "items": [ … ], "total": 1 } }] }
```

The plugin API names no data directory, so the plugin keeps its own under
Paseo's home, where `extension-path.ts` already reads Paseo's config. Only
`attention` views are saved, without the items marked `live` (they end with
the process) and without views left owing nothing; questionnaires and dialogs
end with the process too. A view that arrives with an error keeps the copy
saved before it. Each write replaces the file whole (a temporary file, then a
rename), held to 512 KiB: past it, items lose their `detail`, then the longest
view loses items from its end, its `total` still counting them. The file is
removed when the agent owes nothing, and when its agent is deleted or
archived: before answering `attention.list` or starting `attention.watch`, and
once a minute while a watch lasts, the plugin asks the daemon about each agent
that has a file and no session. A later plugin process reads every file back on
first use. What was saved holds a session between two connections of its Pi,
but only for 60 s after the last one ended (or after the open), so a Pi that
never connects again can't keep a reopened runtime forever.

**What each agent owes is also agent metadata**, under `pi.attention`, so
any reader of Paseo's agent list (Work) sees it, for a stopped agent too:

```json
{
  "version": 1,
  "total": 3,
  "items": [
    {
      "id": "pr:github.com/acme/web#42",
      "viewId": "git.attention",
      "category": "review",
      "title": "Review acme/web#42",
      "reason": "Draft at a13c90e",
      "state": "ready",
      "since": 1764660000000,
      "link": { "url": "https://github.com/acme/web/pull/42", "label": "acme/web#42" },
      "actions": ["dismiss", "open"]
    }
  ]
}
```

Personal Pi owns the key; `shared/pi-attention-metadata.ts` holds its schema
and contract. It lists the items of the agent's `attention` views (never
questions or dialogs: those are Paseo permission requests), with each title as
plain text and `actions` naming what the item offers in Personal Pi. `total`
counts as `owedIn` does. The value stays under 4 KB: items beyond it are left
out, ready before stale and oldest first, and `total` still counts them. The
key is cleared when nothing is owed, and kept when the session's Pi reloads;
once the session closes, items marked `live` leave it. Writes go through
`AttentionPublisher` (`server/attention-publisher.ts`), debounced per agent
(500 ms) and skipped when the value has not changed, through the Paseo API the
`agent.open.before` hook hands over (the provider has none of its own). A
failed write is logged, never thrown, and a value that comes before any hook
has run waits for it. A reader ignores a `version` it does not know.

**Clients read every agent's attention** through `attention.list` and
`attention.watch` (contracts in `shared/attention-rpc.ts`), both taking an
optional `{ agentId? }`. An agent is listed while a Personal Pi session runs
for it or it has a saved file:

```json
{ "agentId": "…", "state": "live", "running": true, "sessionId": "…",
  "views": [ { "id": "todo.attention", "kind": "attention", … },
             { "id": "system.session", "kind": "session", … } ] }
```

- `state: "live"`: its running session's `attention`, `form` and `session`
  views, as its Pi sends them;
- `state: "saved"`: the saved `attention` views and `savedAt`, while the agent
  is stopped (`running: false`) or its session has not connected yet
  (`running: true`, starting or reloading).

`attention.watch` sends an `{ type: "agent", … }` event for each agent first,
another each time what an agent shows changes (other views' changes are not
sent), and `{ type: "removed", agentId }` once an agent neither runs nor owes
anything. pi-surface's `attentionRows({ views })` makes the rows. A client
that only wants the counts can use `owedIn(views)` from `shared/attention.ts`.

**Acting on a stopped agent reopens it.** `actions.run` and `forms.answer` that
name an agent with no running session (by `agentId` alone) ask the daemon to
load it, through the RPC handler's `paseo` API: the agent must exist, run on
Personal Pi and not be archived (`agents.ref(id).refresh()`), and reading one
page of its timeline (`timeline.refetch({ limit: 1 })`) makes the daemon open
it as a client opening it would, with `session.open`, its persistence and no
prompt (`server/reopen.ts`). The request then waits for the reopened Pi's
views, at most 60 s, and is sent once more. It answers `not-running` with the
reason when the agent cannot be reopened, and `unavailable` when its Pi did
not connect in time. A questionnaire does not survive the process, so a form
answer for a stopped agent finds it no longer open.

## Tests

```bash
npm ci --include=dev
npm run typecheck
npm test
```

`server/provider.test.ts` runs the provider against a fake Pi
(`server/test-utils/fake-pi.ts`): open, a scripted turn and the events it
becomes, each input Paseo sends (catalog, configure, images, steer,
interrupt, commands), usage and metrics, failures, persistence and replay, and Pi's own commands in the slash menu and
a bundle command reaching Pi's prompt. `server/displays.test.ts` maps todo
explorers to tasks, summaries to metric rows and Pi's commands to Paseo's, and
follows a session's views into those displays. The
channel has its own tests: `shared/channel-protocol.test.ts` (messages and line
framing), `server/channel.test.ts` (tokens, refusals, successors, close),
`pi/index.test.ts` (the extension: one connection, no child, hand-over on
reload, views once answered, the form consumer only while the provider says a
client answers forms) and
`server/provider-channel.test.ts` (a session's launch carries its channel,
which closes with the session or a failed open, its views reach the store,
actions and form answers reach its Pi only while it is connected, forms
go to Paseo only while a client answers them, its tasks, counts and
commands reach Paseo's displays, and its subagents open as children, before
`session.ready` on a reopen). Subagents also have `pi/subagents.test.ts` (the
list from the branch's records, sent on connect and on change) and
`server/subsessions.test.ts` (open with parent and call, follow a growing
file, each ending, a waiting subagent, a replay sent once). Views
have `pi/views.test.ts` (every view on connect, coalescing per view, unchanged
and removed views, errors and limits) and `server/views.test.ts` (the store,
the channel's views and the RPC). Actions have `pi/actions.test.ts` (running
actions, answering and declining questionnaires, refusals, oversized results)
and
`server/actions.test.ts` (correlation, each failure code, timeouts, who
answers forms, `forms.watch`, the RPC, and a stopped agent reopened before a
request runs). What is owed has `shared/attention.test.ts` (the count, checked
against pi-surface's `attentionRows`), `server/stop-gate.test.ts` (the wait
for views and its bound, holding while owed, and the bound on holding from a
saved file), `server/attention-files.test.ts` (saving, removing, `live` items,
failed views, reading back, the size bound and its linear trim),
`server/attention.test.ts` (live and saved entries, `attention.watch`, and
forgetting deleted and archived agents) and
`server/provider-channel.test.ts` (stop probes before and after views, while a
task waits and once answered, and from the saved file after a close and a
reopen). The bundle scenarios `test/scenarios/paseo-channel.test.ts`,
`paseo-views.test.ts`, `paseo-actions.test.ts` and `paseo-attention.test.ts`
run the extension with the real bundle: only the root session connects; changing one todo, then one
stash entry, sends one message per view that changed and none for the other
producer's; a dismissal and a reply to a waiting task sent through the
channel change the session; and a pi-ask questionnaire goes to Pi's dialogs
with no client answering forms, to Paseo with one, and back to the dialogs
when that client leaves; and a waiting task is owed and saved, kept past the
session's end, and removed once a reply answers it. The client has
`client/model.test.ts` (which views the panel lists and how, tabs, counts,
details, loaded details and their failures, live events, and which subagents
offer Stop and how a stop's answer reads, which items have a link),
`client/git.test.ts` (the Git panel's sections, worktree labels without
their paths, the Git pill's text, each
agent's pill from its newest session, and the store's restart) and
`client/agents.test.ts` (which agents get the pills, removals before the
list arrives, every page of it), `client/live.test.ts` (resubscribing after a
close, starting over for another key), `client/attention-model.test.ts` (the
screen's rows, checked against pi-surface's `attentionRows`, counts,
selection, the Attention panel's items and the item it opens on, what a row
offers and answers) and `client/attention-store.test.ts`;
`client/model.test.ts` and `client/attention-model.test.ts` also check at
compile time that the client's copies of pi-surface's types still match
them. `server/push.test.ts` covers which items push, an agent's first question
left to Paseo's alert, one push per later question, and no second push across a reconnect, a reopen or a restart. `npm run typecheck`
checks the client with its own `tsconfig.client.json`, against React Native's
types. The other tests are Paseo's own
tests of the core, kept with it. To see it in a real Paseo, use the
`paseo-screenshot` skill:

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs up --plugin paseo-pi
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent \
  --provider personal-pi --prompt "Move retries into the queue worker"
```

## License

Apache-2.0, as Paseo's server package it comes from: see [LICENSE](LICENSE).
