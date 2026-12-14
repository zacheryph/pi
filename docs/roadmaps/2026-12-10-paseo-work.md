# Work for Paseo: what needs you, pull requests and Jira in one place

Status: all steps landed · Updated: 2026-12-14

## Goal brief

**Stated request:** Combine bb's Jira plugin
(<https://getbb.app/marketplace/jira>) with Paseo's Attention Span
(<https://paseo.sh/plugins/andrioid/attention-span>). Take the Attention page
out of the Personal Pi plugin (`paseo-pi/`) and keep what it handles now:
questions, pull requests and everything else. Then add:

- every workspace's pull request and its status, collected at the server;
- Jira tickets, with no API key;
- quick filters for the current sprint and the next one;
- starting an agent from a ticket;
- jumping from a ticket to the agent working on it;
- moving between a ticket, its agent and its pull requests in any direction.

**True goal:** One Paseo screen shows the work that needs you: an agent
waiting on an answer, a pull request that is failing or ready, or a ticket in
the sprint with no agent yet. From any of these you can reach the related
ticket, agent or pull request in one tap. You also stop needing bb for Jira.

**Consumers:** You, in Paseo's desktop, web and mobile clients, across every
workspace on the daemon. Personal Pi's composer pills, its notifications and
the Pi and Git panels must keep working.

**Success criteria:**

- An Attention plugin that does not live in `paseo-pi/` shows everything
  today's screen shows. That covers open questionnaires, a session waiting on
  a dialog, and owed items (PR review requests, tasks waiting on you, …) for
  agents that are running or stopped. You can reply to, dismiss and answer
  them as you can now.
- Questions from every provider's agents, Personal Pi included, are answered
  in Work, using Paseo's own signals for those agents.
- Every workspace with a pull request appears with its checks, review state,
  draft and merged state, and mergeability, with no polling per client.
- Jira tickets load with no API token in any settings file. Filters choose the
  current sprint or the next one.
- **Start agent** on a ticket opens a launch sheet with a default prompt (the
  ticket's details and basic instructions) that you can add to. It runs in
  the current workspace or a new worktree. A ticket can have several agents,
  and its row lists them so any one opens in a tap.
- A ticket, an agent and a pull request each link to the other two wherever
  the link exists.

**Non-goals (proposed):** Editing Jira (transitions, comments, sprint moves).
GitLab or Bitbucket. Changing bb or `bb-plugin/`. Changing Paseo itself.
Reproducing Attention Span's tabs.

**Constraints:** Paseo plugins are separate packages listed in
`scripts/host-plugins.mjs:17`. A plugin may reach only the packages listed
there. Paseo compiles plugin sources itself, with no build step
(`paseo-pi/README.md`). Never store secrets.

**Open to change:** `paseo-pi/` (the Attention screen, its RPC and its saved
files), a new plugin directory, `scripts/host-plugins.mjs`, and `pi-surface`
if a shared row shape is needed. **Off limits:** Paseo's daemon and SDK (we do
not own them); `bb-plugin/` and bb's Attention page.

**Appetite:** leave it better. Extract the page, and replace Personal Pi's private attention plumbing with Paseo's own channels where they fit (Decision).

**Facts established from the repo and SDK:**

- Today Attention is part of Personal Pi. The server side is
  `paseo-pi/server/attention.ts` (255 lines), `attention-files.ts` (saved per
  agent under `$PASEO_HOME/plugin-data/personal-pi/attention/`), `stop-gate.ts`,
  `push.ts` and `reopen.ts`. The client side is
  `paseo-pi/client/attention-screen.tsx` (738 lines), `attention-model.ts`
  (501) and `attention-store.ts`. All of it is wired in
  `paseo-pi/index.client.tsx:29-114`.
- What the screen shows is `ChannelView`s of kind `form`, `attention` and
  `session` (`paseo-pi/shared/attention.ts:26`). It turns them into rows by
  pi-surface's `attentionRows` rule (`packages/pi-surface/src/attention-rows.ts:84`).
  Replies, dismissals and answers go through Personal Pi's `actions.run` and
  `forms.answer` RPC (`paseo-pi/index.client.tsx:56-62`).
- **A plugin can call only its own RPC.** In the SDK, `client.rpc` and
  `client.subscribe` take no plugin id (`@getpaseo/plugin` 0.20.3
  `dist/client/contracts.d.ts:464`). The `PaseoApi` handed to a server has no
  `plugins` member (`@getpaseo/client` 0.20.3 `dist/index.d.ts:541`). The wire
  protocol does carry a `pluginId` (`plugin.rpc.invoke.request`,
  `@getpaseo/protocol` `messages.d.ts:2089`), and `DaemonClient` has
  `invokePluginRpc` (`daemon-client-core.d.ts:1666`), but no plugin receives a
  `DaemonClient`.
- Panels _can_ be opened across plugins: `<pluginId>/<panelId>`
  (`dist/client/workspace-layout.d.ts:98`).
- Paseo already tracks each workspace's pull request.
  `githubRuntime.pullRequest` holds `checksStatus`, `reviewDecision`,
  `isDraft`, `isMerged`, `mergeable` and per-check results
  (`@getpaseo/protocol` `messages.d.ts:11458-11504`). A server reads it with
  `paseo.workspaces.list({ subscribe: {} })`.
- Agents and workspaces carry plugin-owned metadata:
  `setMetadata(patch)`, and `metadata` on `agents.create`, "under keys such as
  `\"linear.issue\"`" (`@getpaseo/client` `index.d.ts:221, 417`).
- Server hooks `agent.create.after`, `agent.archive.after` and
  `workspace.archive.after` exist (`@getpaseo/plugin` 0.20.3
  `dist/server/lifecycle.d.ts:181-200`). The client has `addChatFooterItem`
  and `addWorkspaceRowBadgeItem`, among others.
- The SDK is pinned at 0.19.1 in `paseo-pi/package.json`. The local daemon runs
  0.20.3. Attention Span requires Paseo 0.20.0 or later.
- `paseo-ideas/` already starts agents from a saved draft. Its server
  (`server/launch.ts`) handles idempotency and recovery, and it links an idea
  to the agent it started.
- **bb's Jira plugin** (Willhong/bb-plugin-jira, MIT) uses Basic auth with an
  email and API token against `/rest/api/3` and `/rest/agile/1.0`. It links
  ticket to thread only, through a plugin store key `threads:<KEY>`, and has
  no PR link. Sprints are chosen by Jira sprint state (`active`, `future`).
- **Attention Span** (andrioid/paseo-attention-span, MIT) stores no token. It
  borrows CLI logins: `gh`, `glab`, `bkt`, and a Jira CLI the docs call `twg`
  (not verified). It matches Jira keys from branch names, then titles, then
  descriptions. It links agents to items by agent label, PR link, worktree or
  branch. When an item already has a session, its button opens that session.
- Not installed on this machine: `acli`, `jira` or `twg`. `gh` is installed.

## Answers

| #   | Question                                                                | Recommended                              | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                         | Status                            |
| --- | ----------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------- |
| 1   | Which sign-in should the server borrow for Jira, with no API key?       | Atlassian CLI `acli`                     | "oauth or tgw/twg cli. it must not have been the jira bb plugin, but one did support oauth"                                                                                                                                                                                                                                                                                                                                                       | user                                                           | resolved: twg (OAuth 2.1), see #5 |
| 2   | Which tickets do the current and next sprint filters show?              | Assigned to me                           | Assigned to me                                                                                                                                                                                                                                                                                                                                                                                                                                    | user                                                           | resolved                          |
| 3   | Where does an agent started from a ticket run?                          | New worktree, branch named after the key | "bit of both. multiple agents can be launched from a ticket. allow current vs creating a worktree. default prompt with ticket info and basic instructions, with ability to append to it"                                                                                                                                                                                                                                                          | user                                                           | resolved                          |
| 4   | Cover agents on other providers too?                                    | Yes, from Paseo's own signals            | Yes, using Paseo's own signals                                                                                                                                                                                                                                                                                                                                                                                                                    | user                                                           | resolved                          |
| 5   | What is `twg`?                                                          | —                                        | Atlassian's official Teamwork Graph CLI, Apache-2.0. `twg login` uses OAuth 2.1 in a browser and needs a terminal. Tokens live in `~/.config/twg/` (access tokens last 8 h; the refresh token expires after 30 days unused). `twg api` sends authenticated REST or GraphQL requests. It also has `twg jira workitem query/get` and `twg jira board sprints query`. Linux x64 is supported. Flags and JSON output were verified by step 2's spike. | developer.atlassian.com/platform/teamwork-graph/twg-cli        | resolved                          |
| 7   | Which approach to extraction (A baseline, B socket bridge, C metadata)? | B                                        | "how does \"built in\" stuff work like tasks/subagents. is there anyway to have custom event feeds or something to feed this stuff?" Answered under "Feeds Paseo offers"; Option C revised to C′ and asked again (see Decision)                                                                                                                                                                                                                   | user                                                           | resolved                          |
| 8   | What is the plugin called?                                              | Attention (`paseo-attention`)            | Work (`paseo-work`)                                                                                                                                                                                                                                                                                                                                                                                                                               | user                                                           | resolved                          |
| 6   | Which bb Jira plugin supported OAuth?                                   | —                                        | Not found. The marketplace's `bb-plugin-jira` uses an email and API token.                                                                                                                                                                                                                                                                                                                                                                        | getbb.app/marketplace/jira, github.com/Willhong/bb-plugin-jira | open                              |

## Inputs

| Input                                                                              | Consumer                      | Today's source                                                                 | Producer / owner                         | Problem                                                                          | Recommended supply                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What each Pi agent owes (form, attention and session views), live or saved         | Attention screen, pills, push | `paseo-pi` RPC `attention.watch` (`server/attention.ts:200`)                   | Personal Pi                              | Another plugin cannot call this RPC (see Facts)                                  | A **source bridge** (contract below). Personal Pi publishes its entries to it unchanged.                                                               |
| Actions on a Pi item (reply, dismiss, open, load detail) and questionnaire answers | Attention reading pane        | `actions.run`, `forms.answer` (`index.client.tsx:56-62`)                       | Personal Pi                              | Same: no cross-plugin RPC                                                        | The same bridge: the hub forwards a request to the source that owns the item and returns its result                                                    |
| What any agent is blocked on (pending permissions, needs-input status)             | Attention, for every provider | Discoverable: agent snapshot `pendingPermissions`, workspace `status`          | Paseo                                    | None                                                                             | The hub reads it directly with `paseo.agents.list({subscribe})` and `paseo.workspaces.list({subscribe})`                                               |
| Each workspace's pull request and its status                                       | PR rows, links                | Discoverable: workspace `githubRuntime.pullRequest` (`messages.d.ts:11458`)    | Paseo (it polls GitHub)                  | Only the PR for each workspace's current branch                                  | Read from the workspace list. PRs an agent opened elsewhere still come from Pi's `git.*` views through the bridge                                      |
| Jira tickets assigned to me, with sprint                                           | Tickets list, filters         | Missing                                                                        | Jira Cloud, through the user's twg login | No token may be stored. Login needs a terminal                                   | `twg api` against `/rest/api/3/search/jql` and `/rest/agile/1.0/…`, behind one `JiraClient` interface so another sign-in (direct OAuth) can replace it |
| Current and next sprint                                                            | Filters                       | Missing                                                                        | Jira boards                              | "Next" has no JQL function: `futureSprints()` covers every future sprint         | Current: `sprint in openSprints()`. Next: the earliest future sprint by `startDate` on the boards of my tickets' projects (agile API)                  |
| Jira site and projects                                                             | Jira client, ticket URLs      | Missing                                                                        | User                                     | —                                                                                | Plugin settings (`registerSettings`): site, optional project keys. No secrets                                                                          |
| Ticket ↔ agent link                                                                | Start/open agent, navigation  | Missing                                                                        | Work (hub)                               | Agents started outside the hub have no link                                      | Agent metadata `work.ticket = "<KEY>"`, written at create time. Fallback: a key found in the branch, then the title (Attention Span's rule)            |
| Agent ↔ PR link                                                                    | Navigation                    | Implicit: agent → `workspaceId` → that workspace's PR, plus Pi's `git.summary` | Paseo, Personal Pi                       | None                                                                             | Derive from the workspace, and from Pi's git views where present                                                                                       |
| Ticket ↔ PR link                                                                   | Navigation                    | Missing                                                                        | —                                        | —                                                                                | Through the agent, or the key in the PR's head branch or title                                                                                         |
| Launch settings (workspace or new worktree, provider, prompt)                      | Start agent                   | `paseo-ideas/server/launch.ts` does this for ideas                             | Ideas plugin                             | Server code cannot import a shared package (see Friction), so it can't be shared | Copy the launch call and its idempotency key into the hub. Prompt = a ticket template plus the user's appended text                                    |

**Source bridge contract (sketch).**

- **Name.** Attention sources. The hub (`paseo-work`) owns it. It listens
  on `$PASEO_HOME/plugin-data/work/sources.sock`, a Unix socket with mode
  0600 inside a 0700 directory.
- **Producer messages.** JSON lines: `hello {source, version}`, then
  `agent {AgentAttention}` and `removed {agentId}`, the shape
  `shared/attention-rpc.ts` already defines, with a `source` added.
- **Hub requests.** `run {id, agentId, action, args}` and
  `answer {id, …formsAnswer input}`. The producer replies with
  `result {id, ok, value | error}`.
- **Meaning.** A source promises that what it last sent is current until it
  sends again or disconnects. When a source disconnects, the hub drops its live
  entries and keeps showing nothing stale.
- **Absent.** No source connected means no Pi rows. Paseo-native rows still
  show, and the screen says that "Personal Pi is not connected".
- **Evolution.** `version` in `hello`. The hub ignores fields it does not know.
- **Retrofit.** Personal Pi is the only producer today. It connects from
  `index.server.ts` and serves `run` and `answer` with the code that serves
  `actions.run` and `forms.answer` now.
- **Why a contract and not a parameter.** Producer and consumer are different
  plugins in different processes, and they reload independently
  (`paseo-pi/README.md`: a plugin reload stops every session).

## What exists

**Prior art:**

- Today's Attention: server (`paseo-pi/server/attention.ts`,
  `attention-files.ts`), client screen, model and store, all tested
  (`attention*.test.ts`).
- Paseo's own PR state per workspace.
- Ideas' launch and recovery (`paseo-ideas/server/launch.ts`).
- Attention Span's matching rules: key in the branch, then the title, then the
  description; an item with a session opens that session.
- bb-plugin-jira's endpoint list, which shows that `/rest/agile/1.0/board/{id}/sprint?state=active,future`
  is enough for sprint filters.

**Feeds Paseo offers** (in answer to #7; checked in the 0.20.3 SDK and protocol):

- **Built-ins use a fixed provider vocabulary.** Tasks and subagents show in
  Paseo because Personal Pi translates pi-surface views into types Paseo
  already knows: the `todo` timeline item, `session.metrics` rows,
  `session.commands`, and subsessions (`paseo-pi/server/displays.ts:1-16`).
  Paseo stores these on the agent, and any client or plugin reads them from
  agent snapshots. The vocabulary is closed. Besides tasks and subagents, it
  covers permission requests (`session.permission`) and one open slot: a
  `plugin` timeline item `{pluginId, kind, version, data}`
  (`@getpaseo/plugin` `server/provider.d.ts:716`). That item is an
  append-only entry in the chat, not current state.
- **No custom events.** `observeEvents` accepts a fixed list of event names
  (`SessionEventSubscriptionSchema`, `@getpaseo/protocol` `messages.d.ts:6201`).
  The only one a plugin produces is `plugin.notification`, which is a push to
  you.
- **Plugin metadata on agents and workspaces is a custom state feed.**
  `setMetadata` stores JSON on an entity, and anyone subscribed to the
  agent or workspace list receives it with every snapshot. So any plugin can
  publish state that any other plugin reads. Size and write-rate limits are
  not documented.
- **Permission requests are a two-way channel any plugin can use.** An agent
  snapshot lists its `pendingPermissions`. Any plugin can answer one with
  `paseo.agents.ref(id).respondToPermission({ requestId, response })`, and the
  response can carry JSON (`updatedInput`)
  (`@getpaseo/protocol` `agent-types.d.ts:473-497`). A `question` request
  already carries Claude-style `input.questions[]` with options and
  `multiSelect`. Personal Pi uses this today for single pi-ask questions
  (`paseo-pi/server/agent.ts:1034`). Every agent also reports
  `requiresAttention` with `attentionReason` (`finished`, `error` or
  `permission`) (`messages.d.ts:805`). Those are the Paseo-native signals for
  every provider. _Corrected by step 1:_ a waiting permission request does
  **not** set `requiresAttention`. Paseo sends a single
  `agent_attention_required` event instead, so question rows come from
  `pendingPermissions`.

**Conventions to follow:**

- Each host plugin is its own package, registered in `scripts/host-plugins.mjs`.
- Shapes are duplicated under `shared/`, with a test that checks them against
  the source of truth (`paseo-pi/shared/attention.ts:1-12`).
- State lives in the plugin process's closure.
- Data lives under `$PASEO_HOME/plugin-data/<id>/`.
- Every slash command starts with the plugin's name.
- Screenshots come from the `paseo-screenshot` skill.
- READMEs follow the rules in AGENTS.md.

**Friction:**

| Friction                                                                                | Evidence                                                                                                                 | Blocks                                                                                 | Fix cost      | Verdict                                                                                                                                    |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| A plugin can call only its own RPC                                                      | `@getpaseo/plugin` 0.20.3 `client/contracts.d.ts:464`; `PaseoApi` has no `plugins` (`@getpaseo/client` `index.d.ts:541`) | Pi entries and actions reaching an extracted plugin                                    | M: the bridge | **Fix first** (the bridge), or work around it with Option C                                                                                |
| The Attention client reads one RPC directly                                             | `paseo-pi/index.client.tsx:31-33`, `client/attention-store.ts`                                                           | Moving the screen and feeding it several sources                                       | S             | **Fix first**: let the store take a subscribe function, then move it                                                                       |
| Push, pill and notification-open live with the screen                                   | `paseo-pi/index.client.tsx:74-82, 179-200`; `server/push.ts`                                                             | Opening the hub's screen from Personal Pi                                              | S             | **Fix first**: the hub adds its own "needs you" pill to every agent and owns pushes and their taps. Personal Pi keeps the Pi and Git pills |
| Server code cannot import repository packages, so the contract is copied in two plugins | `paseo-pi/shared/attention.ts:4-6`                                                                                       | The bridge protocol and launch code                                                    | S each        | **Work around**: copy `shared/attention-sources.ts` into both plugins, with a test that compares the two                                   |
| The SDK is pinned at 0.19.1 while the local daemon runs 0.20.3                          | `paseo-pi/package.json`; `paseo --version`                                                                               | `addChatFooterItem`, `addWorkspaceRowBadgeItem` and `agent.create.after` for the links | S             | **Fix first** in the new plugin only (pin 0.20.3). Leave `paseo-pi` alone                                                                  |
| `twg` login needs a terminal, and refresh fails inside agent sandboxes                  | twg auth docs                                                                                                            | Jira on a fresh machine or after 30 idle days                                          | S             | **Work around**: the hub shows "Sign in to Jira", which opens a Paseo terminal running `twg login`, and suggests `twg upkeep enable`       |
| twg's JSON output and its `twg api` syntax are unverified                               | twg docs did not show flags                                                                                              | The Jira client                                                                        | S: a spike    | **Fix first**: a spike step before the Jira client                                                                                         |

**Noticed, not doing:** A plugin provider must declare the `prompt.message`
capability, or every prompt fails (step 1); Personal Pi already declares it.
bb's Attention page and `bb-plugin` stay as they are.
GitLab and Bitbucket. Editing Jira. Attention Span's Waiting and History
tabs.

**Not examined:**

- Whether Paseo enforces per-plugin RPC scope at the daemon. It doesn't
  matter: we only use supported APIs.
- Whether agent metadata has a size or rate limit. Only Option C depends on it.
- Whether `openScreen` accepts another plugin's screen id. The plan avoids
  needing it.
- Whether Paseo exposes PRs other than the current branch's.

## Options

### Option A: Baseline, grow Attention where it is

**Idea:** Leave Attention in `paseo-pi/`. Add workspace PRs, Jira through
`twg`, sprint filters, launch and links to the existing screen.
**Steps:** 1. twg spike → 2. PR rows from workspaces → 3. Paseo-native rows → 4. Jira client and filters → 5. launch from a ticket → 6. links and navigation.
**What it makes easy:** Nothing to move, no new process, inline replies stay.
**What it leaves behind:** Jira, PRs and other providers' agents live inside a
plugin whose job is running Pi. The Attention screen disappears whenever
Personal Pi is disabled or reloading. It does not do the extraction you asked
for.
**Cost:** M. **Risk:** low. Every step can be reverted on its own.
**Value timing:** PR rows ship first.
**Choose it when:** the extraction itself does not matter to you.

### Option B: Bridge first, then a standalone Attention plugin (seam first + parallel and migrate)

**Idea:** Create `paseo-work/`, which owns the screen, sidebar, pushes,
PRs, Jira, launch and links. Personal Pi becomes an attention source over a
local socket contract, so replies and answers still work inline. The old
screen stays until the new one matches it, then goes.
**Steps:** 1. Let the attention store take a subscribe function → 2. scaffold
`paseo-work/` with the moved screen → 3. source bridge, with Personal Pi
as the first source → 4. hub owns pills and pushes; retire Personal Pi's
screen → 5. Paseo-native rows → 6. PR rows → 7. twg spike → 8. Jira tickets
and sprint filters → 9. start agents from a ticket → 10. links and navigation
→ 11. clean up and docs.
**What it makes easy:** Every later feature lands in one plugin that owns
attention. A future source (another provider, a scheduler) joins by
connecting. Jira and PRs work with Personal Pi disabled.
**What it leaves behind:** A socket protocol to maintain, copied in two places
under a conformance test.
**Cost:** L in total. M before the first new value: PR rows arrive at step 6.
Paseo-native rows arrive at step 5.
**Risk and reversibility:** The bridge is the risky part (reconnects,
reloads). Steps 2-3 run beside the old screen, so step 4 is the only cutover,
and it can be reverted.
**Value timing:** Steps 2-3 ship a second screen showing Pi items. Each later
step adds visible value.
**Choose it when:** you want Attention to outlive Personal Pi's process and to
keep inline answering. This is what you asked for.

### Option C′: Paseo-native channels (permission requests for blocking items, metadata for owed items)

**Idea:** Use Paseo's own supported channels instead of a private socket.
Personal Pi raises every blocking item as a Paseo `question` permission
request: questionnaires, multi-select questions and dialogs. Today it does
this only for single questions. Work answers them inline with
`respondToPermission`, and so does Paseo's own chat UI, for any provider.
Owed items (review requests, tasks waiting on you) are mirrored into agent
metadata (`pi.attention`), which Work reads from the agent list. Owed-item
actions (reply, dismiss) open Personal Pi's reading pane as an agent panel
(`personal-pi/attention`) in that agent's workspace.
**Steps:** 1. Spike: does Paseo render a multi-question `question` request,
how large can metadata get, and can Personal Pi's server write metadata
outside a handler → 2. Personal Pi raises questionnaires as permission
requests → 3. it mirrors owed items into metadata → 4. the reading pane
becomes an agent panel → 5. scaffold Work with native rows, inline answers
and deep links → 6-11. as Option B, steps 6-11 (PRs, twg, Jira, launch,
links, cleanup).
**What it makes easy:** A single path handles every provider's questions. No
IPC, no protocol to maintain. Stopped agents keep their rows because metadata
lives with the agent, so `attention-files.ts` and its pruner can go. Questions
also become answerable in the chat itself.
**What it leaves behind:** Replying to or dismissing an _owed_ item means a
jump to the agent's workspace. Questionnaire extras that `input.questions`
lacks (per-question notes, a global note) may be lost unless Paseo passes
them through. It depends on three unverified behaviours, hence the spike
first.
**Cost:** M. **Risk:** medium until the spike. If the spike fails, fall back
to Option B for whatever failed.
**Value timing:** like Option B. Questions in the chat improve at step 2.
**Choose it when:** you prefer supported Paseo channels and provider
neutrality over replying to owed items inside the inbox.

**Rejected:** The hub opening its own daemon connection to call
`invokePluginRpc("personal-pi", …)`. This would reuse today's RPC unchanged,
but it needs a `DaemonClient` that plugins are not given, plus daemon auth and
a runtime dependency Paseo may not supply. It is an unsupported path.

|                                    | A Baseline                  | B Bridge                             | C′ Paseo-native                                                              |
| ---------------------------------- | --------------------------- | ------------------------------------ | ---------------------------------------------------------------------------- |
| Total effort                       | M                           | L                                    | M                                                                            |
| Effort before first new value      | S                           | M                                    | M                                                                            |
| Meets "extract"                    | no                          | yes                                  | yes                                                                          |
| Inline answers to questions        | yes                         | yes                                  | yes, also in the chat                                                        |
| Inline reply/dismiss of owed items | yes                         | yes                                  | no: deep link                                                                |
| Uses only supported Paseo channels | yes                         | no: our own socket                   | yes                                                                          |
| Works with Personal Pi disabled    | no                          | yes (no Pi rows)                     | yes (no Pi rows)                                                             |
| Unverified dependencies            | twg flags                   | twg flags                            | twg flags, multi-question rendering, metadata limits                         |
| Lasting structure                  | a plugin that does two jobs | a hub plus a private socket contract | a hub on Paseo's own channels; Personal Pi drops its attention RPC and files |

**Recommendation: Option C′, spike first.** It answers "custom feeds" with
the channels Paseo already supports. Questions from every provider, Pi
included, are answered the same way, in Work and in the chat. It also deletes
code (`attention-files.ts`, the pruner, `attention.*` RPC) instead of adding a
socket protocol. The cost is that replying to or dismissing an owed item jumps
to the agent's workspace. If the spike shows Paseo cannot carry
questionnaires or metadata at that size, switch to Option B. Option B is the
better choice if replying to owed items inside the inbox matters more to you
than provider neutrality.

## Decision

**Option C′: Paseo-native channels, spike first.** Chosen by the user on
2026-12-10, after asking how built-in displays get their data and whether a
custom feed exists ("Feeds Paseo offers"). The plugin is **Work**
(`paseo-work/`, plugin id `work`). If the spike (step 1) shows Paseo cannot
carry questionnaires or the metadata, the part that failed falls back to
Option B's socket bridge, and the roadmap is updated before step 3.

**Transport seam (user, 2026-12-11):** "Lets do plan c with an understanding
to implement an interface to make it easy for migrating [some] functionality
to B if necessary in the future." So both ends of the Pi ↔ Work link sit
behind small interfaces whose C′ implementations use Paseo's channels. A
socket implementation (Option B) can replace one capability at a time,
without changing the screen, the rows or Personal Pi's view handling:

- **Personal Pi side:** `AttentionPublisher`
  (`paseo-pi/server/attention-publisher.ts`).
  - `publish(agentId, owed)` and `clear(agentId)` announce what an agent owes.
  - Questions are not part of it: they travel as permission requests.
  - C′ implementation: agent metadata `pi.attention`.
- **Work side:** `AttentionSource` (`paseo-work/server/sources/types.ts`).
  - `watch(listener)` delivers rows.
  - `capabilities` says what the source can do: `answer`, `reply`,
    `dismiss`, `loadDetail`, `open`.
  - `answer(row, response)` and `run(row, action, args)` act on a row, for
    the capabilities the source declares.
  - A row with a capability the source lacks falls back to
    `deepLink(row)`, a panel target such as `personal-pi/attention`.
  - Two C′ implementations: `paseoNativeSource` (pending permissions and
    `requiresAttention`, for every provider) and `piMetadataSource`
    (`pi.attention`, deep-linking owed items). Moving owed-item replies
    inline later means adding a `piSocketSource` that declares `reply` and
    `dismiss`. The client stays the same.
- The row shape (`WorkRow`) lives in `paseo-work/shared/`. Every source
  produces it; the screen reads nothing else.

## Run notes

These are how this roadmap is being carried out (`execute-roadmap`), for
anyone resuming the run:

- **Delivery:** local commits on `docs/paseo-attention-roadmap` (PR #323's
  branch), one PR at the end (user, 2026-12-11). The branch was pushed at
  22036a1 (step 9) on 2026-12-12, so PR #323's CI runs on it.
- **One step at a time,** even when two are ready (user, 2026-12-11).
- **Implementation workers run on Sonnet** from step 7 on. Reviewers keep the
  default model (user, 2026-12-11).
- **Every verification runs the full `npm run precommit`:** step 3's
  regression in `test/scenarios/paseo-actions.test.ts` slipped past
  workspace-only checks.
- **Also run `paseo-work`'s tests on Node 24** (`mise exec node@24 -- npx
  vitest run` in `paseo-work/`). The local Node is 26, but CI uses `.nvmrc`
  (24). A step 9 test passed locally and overflowed the stack in CI (fixed in
  820bc58).
- Steps 7 to 10 landed after the compaction that followed step 6.
  Step 12 landed (d153603). Step 13 was split: 13a (the hardening lists) and
  13b (dead code, docs, screenshots) landed. **All steps landed; next: push and
  update PR #323.**
- **GitHub:** for a harness daemon that needs PR status, set `GH_TOKEN` from
  `devbox-octo-sts token zacheryph/pi` in the daemon's own command. Never
  print the token or save it. See step 8's Landed note.
- **twg** is installed in `~/.local/bin` and signed in. Test data is in Jira
  project WRK (see Spike results, step 2).

## Roadmap

Steps 1 and 2 are spikes and can run in parallel. Each step names what it
makes easier.

### Make it easy

### 1. Prove the Paseo-native channels can carry Pi's attention

**Type:** spike (findings only, no product change)
**Eases:** steps 3, 4 and 6. These are the three unverified dependencies of
Option C′.
**Does:** With the `paseo-screenshot` harness (Paseo 0.20.3, scripted Pi),
check three things:
(a) Raise a `question` permission request carrying a pi-ask questionnaire:
several questions, multi-select, an answer typed in, and notes. Record how
Paseo's chat renders it, and what `updatedInput` comes back from Paseo's UI
and from another plugin's `respondToPermission`.
(b) Write agent metadata of 2, 16 and 64 KB, and a write every second for a
minute. Record failures, limits and what agent-list subscribers receive.
(c) Find the supported way for Personal Pi's _server_ to write an agent's
metadata outside an RPC handler: a hook's `paseo` (`lifecycle.d.ts:6`), or
metadata passed at agent creation. Record the answer in this document,
with evidence.
**Seam or contract:** none yet. The results decide the shape in steps 3-4.
**Done when:** each of (a), (b) and (c) has a verdict in "Spike results"
below: works as is, works with a stated limit, or fails (then that part
switches to Option B).
**Verification:** a reviewer reruns the harness script that the spike leaves
under `paseo-work/spikes/` or in the PR description.
**Ships alone:** yes (a docs change). **Rollback:** none needed.
**Depends on:** none · **Size:** S
**Landed:** b212526 · 2026-12-11

### 2. Pin down how twg reads tickets and sprints

**Type:** spike
**Eases:** step 9 (the Jira client)
**Does:** On a machine signed in with `twg login`, record the exact commands
and JSON for:

- the tickets assigned to me in the open sprint (`twg api` against
  `/rest/api/3/search/jql`, or `twg jira workitem query`);
- the same for future sprints;
- the sprint field on each issue (name, state, start date);
- a board's active and future sprints (`/rest/agile/1.0/board/{id}/sprint?state=active,future`,
  or `twg jira board sprints query`);
- one issue's description and comments.
  Also record the exit codes and errors when the session has expired and when
  twg is missing.
  **Done when:** a "twg commands" table in this document lists each call with
  a trimmed sample of its output, and the "next sprint" rule is confirmed
  against real data.
  **Verification:** the samples are saved as fixtures for step 9's tests, with
  personal data redacted.
  **Ships alone:** yes · **Rollback:** none
  **Depends on:** none · **Size:** S
  **Landed:** 5520c4c · 2026-12-11

### 3. Raise every Pi question as a Paseo question request

**Type:** the change, in Personal Pi (behaviour)
**Eases:** step 6. Work answers Pi questions the way it answers every
provider's questions, so it needs no Pi-specific RPC.
**Does:** In `paseo-pi/server/agent.ts`, extend
`buildExtensionUiQuestionPermission` (`:1034`) so it also covers pi-ask
questionnaires and multi-select questions: one `question` request with every
question in `input.questions`. Map the `updatedInput` answers back to pi-ask's
`FormAnswer`, keeping notes where step 1 shows they come through. Stop
routing questionnaires through `forms.watch`; it stays only until step 7
removes it.
**From the spike:**

- Paseo keys answers by each question's `header`, so Personal Pi must make
  headers unique within a request; for example, add the question number
  when two repeat.
- A multi-select answer comes back as one string joined with `", "`.
  Paseo splits it with its own `splitMultiSelectAnswer`; when an option label
  contains `", "`, match the string against the known labels instead.
- Typed text replaces a single-select choice, and is appended after the
  choices of a multi-select one.
- Paseo's chat cannot enter notes, but any extra fields a plugin sends in
  `updatedInput` (`notes`, `note`) arrive untouched, so Work can send them.

**Seam or contract:** Paseo's `AgentPermissionRequest` of kind `question`.
**Done when:** a questionnaire raised by Pi shows in Paseo's chat as a
question request, and answering it there resolves pi-ask with the same
answers the Attention screen produced.
**Verification:** `server/agent.test.ts` cases for a single question,
several questions, multi-select, a typed answer, notes and cancel. A
`paseo-screenshot` capture of the chat prompt.
**Ships alone:** yes. Questions also become answerable in the chat.
**Rollback:** revert. Routing through `forms.watch` still exists until step 7.
**Depends on:** 1 · **Size:** M
**Landed:** a721439 (after a089166, `build(paseo-pi): build on the paseo 0.20.3 sdk`) · 2026-12-11. Its review found that a question pushed twice while no client was open; fixed before landing, so Personal Pi now pushes only the questions after an agent's first, which Paseo alerts for.

### 4. Mirror each Pi agent's owed items into agent metadata

**Type:** contract
**Eases:** step 6 (Work reads owed items from the agent list) and step 13
(`attention-files.ts` and its pruner go away)
**Does:** Personal Pi writes `pi.attention` on each agent whenever what the
agent owes changes, with writes debounced. The value is
`{ version: 1, total, items: [{ id, category, title, reason?, state, since, link? }] }`,
kept to about 4 KB: every update to an agent re-sends all of its metadata.
Questions are not included: they are step 3's permission requests. The
writer follows step 1(c):

- **Agent id:** read from `config.env.PASEO_AGENT_ID`.
- **`paseo` handle:** captured from the `agent.open.before` hook's context,
  where Paseo hands over the same object on every call. That hook runs just
  before every session open, so after a plugin reload the handle is back
  before any session can publish.
- **The hook must never throw and must return nothing:** returning metadata
  from it fails the session open.
  **Seam or contract:** `AttentionPublisher` (see Decision), whose C′
  implementation writes the `pi.attention` metadata key. Personal Pi owns and
  writes it; Work reads it. A reader ignores a `version` it does not know.
  Personal Pi clears the key when nothing is owed.
  **Done when:** a running Pi agent with a PR review request carries
  `pi.attention` with that item, and the key is still there after the agent
  stops.
  **Verification:** unit tests for the mapping from views to metadata, the
  bounds and the debounce, plus a harness check of the agent list.
  **Ships alone:** yes (nothing visible yet) · **Rollback:** stop writing the
  key; it is ignored when unknown.
  **Depends on:** 1 · **Size:** S
  **Landed:** 3c1e716 · 2026-12-11

### 5. Open one agent's attention items as a Personal Pi panel

**Type:** the change, in Personal Pi (behaviour)
**Eases:** step 6. Work deep-links owed items to `personal-pi/attention`
for reply and dismiss.
**Does:** Register an agent panel `attention` that shows the reading pane
(`client/attention-screen.tsx`'s `AttentionPane`, `ReplyBox` and
`LoadedDetail`) for one agent's items, selected by the `item` parameter. It
reuses `actions.run`, which is Personal Pi's own RPC.
**Done when:** `workspaceLayout(ws).open({ panelId: "personal-pi/attention", params: { agentId, item } })`
opens the item, and reply and dismiss work there.
**Verification:** model tests, plus a `paseo-screenshot` capture opened
through a panel target from another plugin.
**Ships alone:** yes · **Rollback:** remove the panel.
**Depends on:** none (independent of 1) · **Size:** S
**Landed:** 8dcb446 · 2026-12-11. Panel targets need `{ agentId, item }`. The panel needs Paseo 0.20, so `paseo-pi` now builds on the 0.20.3 SDK and requires Paseo 0.20.0 or later (a089166).

### The change

### 6. Show what needs you in Work, beside the old screen

**Type:** the change (new plugin, running in parallel with the old screen)
**Eases:** —
**Does:** Scaffold `paseo-work/`:

- A package pinned to `@getpaseo/*` 0.20.3, `paseo-plugin.json` with id
  `work`, an entry in `scripts/host-plugins.mjs` that reaches no packages,
  tsconfig, vitest and a README.
- **Server:** subscribe to `paseo.agents.list` and `paseo.workspaces.list`,
  and serve `work.watch`. It sends rows for each agent's `pendingPermissions`
  (every provider; this is the only lasting signal of a waiting question),
  `requiresAttention` with `attentionReason: "error"`, and `pi.attention`
  items, plus RPC `work.answer` (calls `respondToPermission`, and may add
  `notes` to `updatedInput`). RPC names must be lowercase
  (`^[a-z][a-z0-9._-]*$`).
- **Client:** a **Work** screen and sidebar entry with a count that turns
  red while a question waits. A list beside a reading pane: questions are
  answered inline; an owed item opens `personal-pi/attention` in its
  workspace; every row can open its agent.
- **Reuse:** move the inbox list, row and question components from
  `paseo-pi/client/attention-screen.tsx`, and duplicate `attention-model.ts`'s
  row rules in `paseo-work/shared/`, with a test that compares them to
  pi-surface's `attentionRows`.
  **Seam or contract:** `AttentionSource` and `WorkRow` (see Decision), with
  `paseoNativeSource` and `piMetadataSource`. It relies on steps 3-5.
  **Done when:** with Claude Code and Personal Pi agents running, Work lists
  every question and every owed item that Personal Pi's Attention lists, and
  answering a question in Work resolves it in either agent.
  **Verification:** server tests against a fake `PaseoApi`, model tests, and
  `paseo-screenshot` captures beside the old Attention screen for the same
  scenario.
  **Ships alone:** yes: it runs alongside the old screen. **Rollback:**
  uninstall the plugin.
  **Depends on:** 3, 4, 5 · **Size:** L. It cannot shrink much: server feed,
  client screen and package wiring land together for the first usable version.
  To review it in smaller parts, land the server feed first (6a) and the
  screen second (6b).
  **Landed:** 7d3b798 (server feed) and 616677f (Work screen) · 2026-12-11.
  Before them, e93fc86 fixed a regression from step 3: Personal Pi re-asked a
  refused questionnaire with no limit, and `test/scenarios/paseo-actions.test.ts`
  still expected the old routing, so it ran out of memory. Now a questionnaire is
  cancelled after five refused answers in a row, and the scenario follows the
  new routing. The full `npm run precommit` passes.

### 7. Hand attention over from Personal Pi to Work

**Type:** migration (cutover)
**Eases:** step 13
**Does:**

- **Work adds:** a "needs you" composer pill on every agent, which opens the
  Work screen at the agent's first row, and pushes for new blocking rows (Personal Pi's `push.ts` already follows this rule since step 3, so step 7 moves it rather than inventing it). Step 1 found that Paseo notifies only once per
  agent: an `agent_attention_required` event, pushed to a phone only when no
  client is active. So Work pushes a question only when the agent already
  had one waiting, and Paseo's own push covers the first.
- **Work's client follows capabilities** (step 6 review): render reply,
  dismiss, open and load-detail controls from `row.capabilities`, and wire
  RPC `work.run`. Then a later socket source that declares `reply` and
  `dismiss` gets inline controls with no client change. Today the client
  reads only `answer` (`paseo-work/client/pane.tsx:173,264`,
  `index.client.tsx:20-31`).
- **Personal Pi removes:** its Attention screen, sidebar item, "Open
  Attention" command and composer pill, its `forms.watch` hold, `push.ts`,
  and the `attention.list` and `attention.watch` RPC.
- **Personal Pi keeps:** `stop-gate.ts` (an agent that owes you is not
  stopped), `reopen.ts`, the Pi and Git panels, and the `attention` panel
  from step 5.
  **Done when:** with Work installed, nothing that Attention showed is missing:
  the step 6 comparison passes, and a stopped agent's owed items still show.
  **Verification:** `paseo-pi` tests updated, the `npm run precommit` host
  plugin steps, and a harness pass through a question, a PR review request and
  a waiting task.
  **Ships alone:** yes · **Rollback:** revert. Step 4's metadata keeps working
  either way.
  **Depends on:** 6 · **Size:** M
  **Landed:** 2b0f284 (Work's pill, pushes and capability controls), 47ae3fe
  (Personal Pi hands over) and c0aabdd (pi-ask README) · 2026-12-11.
  - The panel now reads a per-agent subscription, `attention.agent`, which
    merges live views with saved files, so a stopped agent's owed items still
    show.
  - `forms.watch` is gone entirely; nothing read it any more.
  - Work's server borrows `paseo` from the non-blocking hooks
    `agent.create.after`, `agent.turn.before` and `agent.permission.before`,
    so it can push while no client is open.
  - Harness: a questionnaire and a waiting task, the "needs you" pill opening
    Work on the row, and a stopped agent's owed task opening the panel. The PR
    review request and a real push were not exercised.
  - The full `npm run precommit` passes.

### 8. List every workspace's pull request with its status

**Type:** the change
**Eases:** —
**Does:** Work's server reads `githubRuntime.pullRequest` from the workspace
list and sends a PR row per open PR, grouped as:

- failing checks;
- changes requested;
- conflicting;
- ready to merge (approved, green, not a draft);
- waiting on review;
- draft.
  A row opens the PR's URL, its workspace, and the agents in that workspace.
  A Pi review request (step 4) for the same PR URL folds into the PR row.
  **Done when:** every workspace on the daemon with an open PR shows once with
  the right group, and a merged PR leaves the list.
  **Verification:** grouping tests on `githubRuntime` fixtures, and a capture.
  **Ships alone:** yes · **Rollback:** hide the section.
  **Depends on:** 6 · **Size:** M
  **Landed:** ca72d59 (PR source and section), dae96dc and 6900e60 (review
  fixes) · 2026-12-11.
  - PR rows are a new source (`server/sources/workspace-prs.ts`) with
    `kind: "pr"`. A separate workspace feed (`server/workspaces.ts`) follows
    `workspaces.list`, and grouping lives in `shared/pull-requests.ts`.
  - PR rows never count, never push and never show on a pill.
  - A Pi review request for the same URL folds into the PR row, still counts
    in the sidebar, and opens Personal Pi's panel.
  - `reviewDecision: null` means the repository requires no review, so a
    green PR with no decision is ready.
  - Captured on a private Paseo 0.20.3 with a real PR (#323, under Failing
    checks). The capture predates 6900e60's label fix, so it is not in the
    README; step 13 takes the screenshot again.
  - **GitHub in this devbox:** Paseo reads PR status with `gh api graphql`.
    The devbox's `gh` wrapper adds the Octo STS app token only when the
    arguments name a repo, so those queries go out signed out and hit the
    shared rate limit. The capture's daemon got `GH_TOKEN` from
    `devbox-octo-sts token zacheryph/pi`. With that token, Paseo's `gh api
    user` probe did not get in the way.
  - The full `npm run precommit` passes.

### 9. Read my Jira tickets through twg

**Type:** the change (server only)
**Eases:** steps 10-12
**Does:** Add a `JiraClient` interface (`myTickets({ sprint: "current" | "next" | "any" })`,
`ticket(key)`) with a twg implementation:

- It runs `twg` with `execFile`, a timeout and a bound on output size, using
  the commands step 2 recorded.
- Settings (`registerSettings`): Jira site, optional project keys, refresh
  minutes, and a prompt template for step 11. Nothing secret.
- "Next sprint" is, per board, the future sprint with the earliest start
  date, read from each ticket's sprint field (step 2). It needs no board
  query.
- The sprint field's id is found by its shape, with an override in settings.
- Results are cached in the server process, refreshed on the interval and
  on demand, and served through `work.watch`.
- A missing `twg` or an expired login becomes a `jira.status` the client can
  show.
  **Seam or contract:** `JiraClient`. A direct-OAuth client could replace twg
  without touching the callers.
  **Done when:** with twg signed in, the server sends my current-sprint and
  next-sprint tickets with status, priority, sprint and URL. With twg missing
  or signed out, it sends a status and no error loop.
  **Verification:** tests against step 2's fixtures through a fake runner, and
  one manual run against the real site.
  **Ships alone:** yes (nothing shown yet) · **Rollback:** disable in settings.
  **Depends on:** 2, 6 · **Size:** M
  **Landed:** 00dc5bb (twg client, service, settings), 67c3a3f and the
  settings-draft fix after it (review fixes) · 2026-12-12.
  - Data reaches the client through a separate subscription, `work.tickets`,
    plus RPC `work.jira.refresh`. Each event carries the whole state, and
    each ticket lists its `scopes`.
  - twg runs only while `work.tickets` is watched, or on demand. There is no
    hold from the agent hooks.
  - Settings are registered with `registerSettings` (`jira`, host scope) and
    have a Work settings screen.
  - A signed-out status carries a `signIn` hint (`twg login`), so the client
    never names twg.
  - Descriptions and comments are bounded. A read is cancelled when settings
    change or the plugin closes.
  - Real site: current is WRK-2 to WRK-4, next is WRK-5 and WRK-6. A comment
    was added to WRK-3 for the `get --comments` fixture, which corrects the
    spike's table: comments come as a top-level array, and `get` sends no
    custom fields, so `ticket(key)` has no sprint.
  - The full `npm run precommit` passes.

### 10. Show tickets with current-sprint and next-sprint filters

**Type:** the change (client)
**Eases:** step 11
**Does:** A **Tickets** section on the Work screen with **Current sprint**,
**Next sprint** and **All mine** filters, kept on this client. Each row shows
the key, summary, status and priority, and opens in Jira. When Jira needs
signing in, **Sign in to Jira** opens a Paseo terminal running `twg login`
and suggests `twg upkeep enable`.
**Done when:** switching filters changes the list with no server round trip
beyond the watch, and the sign-in flow brings tickets in without a reload.
**Verification:** model tests and a capture.
**Ships alone:** yes · **Rollback:** hide the section.
**Depends on:** 9 · **Size:** S
**Landed:** 993e137, with the review fixes after it · 2026-12-12.

- The section (`client/tickets-section.tsx`) sits under the pull requests in
  the list. Logic is in `client/tickets-model.ts`: one pass over the single
  `work.tickets` state by each ticket's `scopes`, so a filter switch asks the
  server for nothing. Rows show key, status pill, summary and priority (plus
  the sprint under All mine) and open the ticket URL with `openExternalUrl`,
  like PR rows. Step 11's **Start agent** and step 12's links go in
  `TicketRow`, under its detail line.
- The filter is a **device-scope** setting (`shared/ticket-view.ts`), read and
  saved by the client with `useSettings`; it survives a reload. A plugin
  server cannot register a device setting (the daemon refuses with "Device
  settings belong to the client"), so the server does not.
- Watching: `createTicketSource` starts the `work.tickets` subscription when a
  Work screen mounts and drops it when the last one unmounts, so the server
  reads Jira for nobody while Work is closed.
- Statuses: loading (placeholder), disabled (section hidden: someone who
  switched Jira off does not want a section about it), missing (the server's
  message), signed-out (**Sign in to Jira** and the `twg upkeep enable`
  hint), error (message and **Retry**, which calls `work.jira.refresh`), ok
  with no tickets (a sentence per filter) and a connection-lost note. A
  **Refresh** control is in the header. The last tickets stay under a
  non-ok status, as step 9 sends them.
- Sign in (`client/sign-in.ts`, `client/terminal.ts`): the client runs the
  server's `signIn.command`. It creates a terminal with
  `client.paseo.terminals.create({ workspaceId, name, command, args })` in the
  workspace with the most recent activity (`workspaces.list` sorted by
  `activity_at`; a terminal needs a workspace and the screen has none), opens
  its tab with `client.workspaceLayout(workspaceId).open({ panelId: "paseo/terminal", params: { terminalId } })`
  (the id is in Paseo's web UI, not in the typings) and then
  `navigation.openWorkspace` from the screen's props. The SDK has no terminal navigation of its own and no exit event, so
  it asks `paseo.terminals.list({ workspaceId })` every 2 s whether that one
  terminal still exists, for at most 10 minutes. When it is gone it calls
  `work.jira.refresh` once, which every watcher hears; no Jira read happens
  while waiting. The wait survives the screen unmounting (the user is in the
  terminal's workspace). The terminal tab is named after its command
  (`twg login`), not the `name` option.
- Verified with model, sign-in and source tests (including signed out to ok
  through the store) and a capture on a private Paseo 0.20.3 against the
  WRK project: current sprint 3 tickets, next sprint 2, All mine 7. The
  sign-in flow was driven with a stand-in `twg` that fails with the signed-out
  error until its `login` has run (the real login is untouched): the button
  opened the terminal, the terminal ended, and the tickets came in with no
  reload. Captures are not in the README; step 13 takes them again.
- `npm run precommit` passes (it needs `npm run deps` first for the other
  host plugins' `node_modules`).
- Review fixes:
  - If the terminal's tab cannot be opened after the terminal is created,
    the login keeps running and the wait still starts. The screen says which
    workspace the terminal is in, and the workspace is shown anyway.
  - A failed refresh after the terminal ends now says so.
  - The sign-in terminal's workspace navigation is keyed on the screen's
    `navigation` prop. Closing an older Work screen no longer clears a
    newer one's.

### 11. Start agents from a ticket

**Type:** the change
**Eases:** step 12. Every agent started here carries its ticket.
**Does:** **Start agent** on a ticket opens a launch sheet with:

- a default prompt from the settings template: key, summary, description,
  URL, recent comments, and basic instructions (put the key in the branch
  name and the PR title, and say when you are blocked);
- a box for your own text, appended to the prompt;
- **Current workspace** or **New worktree** (branch `<KEY>-<slug>` in the
  chosen project);
- provider and model.
  The server creates the agent with metadata `work.ticket = "<KEY>"` and an
  idempotency key, following `paseo-ideas/server/launch.ts`. A ticket can start
  any number of agents.
  **Done when:** starting twice from one ticket creates two agents, both tagged,
  in the chosen places, and the prompt contains the ticket and the appended
  text.
  **Verification:** server tests for the prompt build and the create call (fake
  `PaseoApi`), and a harness run of both placements.
  **Ships alone:** yes · **Rollback:** hide the button.
  **Depends on:** 10 · **Size:** M
  **Landed:** 19b3639, with the review fixes after it · 2026-12-12.

- RPC `work.ticket.start` (`shared/start.ts`, `server/start.ts`): input is the
  key, extra text, a placement (`{kind:"current", workspaceId}` or
  `{kind:"worktree", projectId, branch?}`), provider, model and an idempotency
  key. The server reads `ticket(key)` fresh (settings are awaited first with
  the new `JiraService.ready()`), builds the prompt, makes the worktree with
  `paseo.workspaces.create({ source: { kind: "worktree", projectId, action:
  "branch-off", branchName } })`, then `workspace.agents.create` with
  metadata `{ "work.ticket": "<KEY>" }`, title `KEY: summary` and
  `provider/model`. It answers `{ok:true, agentId, workspaceId, branch?}` or
  `{ok:false, reason, message, workspaceId?}` (signed-out, missing, jira,
  workspace, worktree, agent): nothing is made before the ticket is read and
  the workspace checked; a worktree made before an agent failure is named.
- Idempotency: the workspace and agent calls use `<key>:workspace` and
  `<key>:agent`. The sheet makes a key per press, reuses it for a retry with
  the same choices (the daemon returns the worktree it made) and takes a new
  one after a success or any change. A press while starting joins the running
  one and the button is disabled.
- Prompt (`server/start-prompt.ts`): the settings template filled in one
  pass (ticket text is never re-expanded), description at most 6000
  characters, the last 5 comments at most 1000 each, placeholders for empty
  parts, your text after `---` and "Additional instructions from me:".
  Branch `<KEY>-<slug>` (`slugify`: ASCII, lowercase, at most 40
  characters; just the key with no summary).
- Client: `client/start.ts` (sheet controller), `start-paseo.ts` (workspaces
  by `activity_at`, ready providers and models for a workspace's directory,
  through `client.paseo`), `start-sheet.tsx` (a `Modal`), and a **Start
  agent** button in `TicketRow`. The workspace picker starts on the most
  recently active workspace; **New worktree** uses that workspace's project.
  Provider and model start on the first ready provider's default model. The
  agent opens with `navigation.openAgent` when it is made.
- Harness: a private daemon at **0.20.3**, installed with
  `paseo-harness.mjs up --paseo-version 0.20.3` (the script's pin, 0.19.1, is
  unchanged; this run's work directory was `/tmp/pw-step11`, not the default
  one). WRK-3: one agent in the current workspace and worktree agents, all
  tagged `{"work.ticket":"WRK-3"}` (read back with `@getpaseo/client`
  `agents.list`: the Paseo CLI does not show metadata). A plugin must be
  allowed once in each new browser profile (an "Allow plugin" dialog).
- **Branch collisions (review fix).** The daemon cuts a `branchName` that
  already exists from that branch's tip and names the new branch from a
  lowercased slug (`wrk-3-…`, `-1` on a third start), so a second worktree
  from one ticket would inherit the first agent's commits and be reported
  under the wrong name. Work now asks for a free branch: it lists the
  project's branches (`server/branches.ts`) and takes the wanted name, or
  `-2`, `-3`, … comparing case-insensitively (`freeBranchName`). The plugin
  `paseo` API has no branch list (the daemon's branch validation and
  suggestions are not exposed to plugins), so the source is the union of
  `git for-each-ref refs/heads refs/remotes` run on the daemon host in the
  project's root (the strongest one reachable) and the `branch` of every
  workspace of the project (the fallback when git cannot be read). The
  answer reports the branch from the created workspace's descriptor, and
  `requestedBranch` when it differs; the sheet then stays open and says
  which branch the agent got. Harness after the fix: a first worktree on
  `WRK-3-filter-tickets-by-current-sprint` with a commit of its own, then
  two more starts got `…-2` and `…-3`, both at the base commit (the first
  branch's extra commit was not inherited), all three agents tagged.
- Other review fixes: after a worktree was made and the agent failed the
  sheet selects that worktree as the current workspace, so a retry (even with
  another model) makes no second one; a start result that arrives after the
  sheet was closed or reopened never closes or navigates a newer sheet, and
  one that made something is logged (`console.warn`); the sheet's X is
  ignored while starting; Jira switched off or invalid settings give a clear
  `{ok:false}` (reasons `disabled` and `settings`) instead of defaults; **Show
  prompt** reads the default prompt through a new read-only RPC
  `work.ticket.prompt`, built by the same function; a failed provider read
  has **Retry**.
- From the re-review: the server remembers the branch it picked for each
  worktree request (by idempotency key, the last 100). A retry after a lost
  answer then asks for the same branch, which the daemon's request
  fingerprint needs. Picking again would ask for `-2` and fail with
  `workspace_request_key_conflict`.
- Left for later: provider modes and thinking options, and an editable branch
  name in the sheet (the RPC accepts `branch`, and makes it free too).
- The full `npm run precommit` passes (its `paseo-pi` and `pi-scripted-model`
  tests timed out once under load and passed alone and on the rerun);
  `paseo-work` has 232 tests on Node 26 and Node 24.

### 12. Move between a ticket, its agents and its pull requests

**Type:** the change
**Eases:** —
**Does:** Build a link index in Work's server:

- **ticket → agents:** `work.ticket` metadata, then a key found in the
  workspace branch, then in the agent title, the same rule Attention Span
  uses;
- **agent → PR:** the agent's workspace's pull request;
- **ticket → PR:** through its agents, or a key found in the PR's head
  branch or title.
  Where it shows:
- a ticket row lists its agents (with status; one tap opens each) and its PRs;
- a PR row shows its ticket and agents;
- each agent gets a composer pill with its key (`PROJ-123`) that opens Work
  at the ticket, or a chat footer item if the step 1 harness shows the pill
  is crowded;
- workspace rows get a badge with the key (`addWorkspaceRowBadgeItem`).
- Opening Work at a ticket needs a selected-ticket state on the Work screen.
  Step 10's ticket rows only open Jira (found in step 10's review).
- Match ticket keys in branch names and titles case-insensitively: the daemon
  can lowercase a worktree's branch (`wrk-3-…`), as step 11's review found.

**Done when:** from any one of a ticket, an agent or a PR that are linked,
the other two are one tap away. An agent started outside Work on a branch
named `PROJ-123-x` links to PROJ-123.
**Verification:** link-index tests (metadata, branch, title, no match,
several agents), and a harness walk through all six directions.
**Ships alone:** yes · **Rollback:** revert the step.
**Depends on:** 8, 11 · **Size:** M
**Landed:** d153603 · 2026-12-12.

- **Follow-up (user, 2026-12-12):** a ticket can have many pull requests, and
  Work must never limit it to one. Work now lists draft, open and merged pull
  requests (closed without merging stays hidden): merged ones are a **Merged**
  group shown last, never counted, pushed or pilled as needing you. The link
  index links merged ones too, and a ticket row lists every linked pull request,
  each marked draft, open or merged. One pull request seen from two workspaces
  on the same branch is one row and one link entry, deduped by URL, with the
  most recently active workspace as the one **Open workspace** opens and the
  other workspaces' ids and agents listed. The Pull requests section has
  Draft, Open and Merged toggles with counts (default Draft and Open, kept
  per device); the ticket row ignores them. The PR source stays the Paseo
  workspaces' pull requests (see Open questions for the two sources not added).

- **Where it runs:** on the server, as the roadmap says. `shared/links.ts` is the
  pure index (`buildLinks`, `keyIn`, `linkLookups`); `server/links.ts` runs it
  over the agent feed, the workspace feed and the Jira service, and
  `work.links` (a whole-state subscription of only what is linked) serves it.
  The client keeps it in `client/links.ts`, one subscription for as long as
  the plugin runs, because the pills and badges need it with no Work screen
  open. A subscriber to `work.links` holds the hub's feeds like a `work.watch`
  one. The server was chosen because it already holds the agents' metadata,
  titles and workspace branches, and the known Jira projects.
- **Rule** (documented in `shared/links.ts` and the README): an agent's ticket
  is `work.ticket` metadata, else a key in its workspace branch, else in its
  title, one per agent. A PR's tickets are its agents', then its head branch
  (`headRefName`, else the workspace's), then its title. Keys in text match
  case-insensitively (`wrk-3-fix`), are not glued to a letter or digit before
  them, and come out upper case. They only count when the project is known:
  `projectKeys`, the projects of tickets already read, and the projects of
  metadata keys. With none of those, branches and titles link nothing (set
  `projectKeys`). Jira switched off links nothing.
- **No Jira reads:** the link feed hears the Jira service through a new
  passive `JiraService.listen`, which is not a reason to read (it also hears
  settings changes). Settings are read once, on the first `work.links`
  subscriber. Tested: `watch` and `refresh` are never called.
- **Surfaces:** ticket rows list agents (status; tap opens the agent) and PRs
  (tap opens the URL); the PR pane has a **Ticket** button and its list row
  names the ticket; composer pills `ticket` (`WRK-3`, opens Work at the
  ticket) and `pull-request` (`PR #323`, opens Work on the PR row; shown for any
  agent whose workspace has an open PR, from the existing `work.watch` rows);
  `addWorkspaceRowBadgeItem` badge with the key. Pills, not a chat footer: the
  composer showed three pills without crowding. Work opens at a ticket with
  the screen param `ticket`: the section switches once to the narrowest filter
  that holds it, marks the row and scrolls to it. A key that is not one of my
  tickets shows a small row with its links. Tapping the PR pane's **Ticket**
  does the same in the open screen.
- **Harness** (private daemon 0.20.3, `/tmp/pw-step12`, `GH_TOKEN` from
  `devbox-octo-sts` in the daemon's command only): real PR #323 (open, no PR
  created) through a worktree on its head branch, an agent started from Work
  there on WRK-3 (metadata), a worktree agent on WRK-4 from Work, an agent on
  branch `WRK-5-outside-work` made outside Work, and an agent titled "Look at
  WRK-6 flaky test". All six directions were walked live: ticket to agent,
  ticket to PR (opened the PR's URL), PR to ticket, PR to agent, agent to
  ticket (pill, scrolled and marked) and agent to PR (pill). The sidebar badge
  shows WRK-3 to WRK-6. Captures: `/tmp/work-links-*.png`, not in the README
  (step 13 takes them again). Not seen: a PR linked only through its branch or
  title (tests only), and a phone layout.
- `paseo-work` has 273 tests on Node 26 and Node 24; the full `npm run
  precommit` passes.

### Clean up

### 13. Remove what Work replaced and document it

**Type:** cleanup
**Does:**

- **Left for 13b from the hardening** (screenshots, which 13b takes):
  - retake `docs/images/paseo/work-prs.png` and show it in Work's README
    (step 8);
  - retake the signed-out capture from an empty cache, so it proves tickets
    arrive after sign-in (step 10).
- **Delete from `paseo-pi/`** what the panel no longer needs. Step 7 removed
  the screen, `push.ts`, `attention.list`, `attention.watch` and
  `forms.watch`. The panel still reads `attention.agent`, which needs
  `server/attention.ts` and `server/attention-files.ts` for stopped agents.
  Keep those unless `pi.attention` metadata can replace the files.
- **Docs:** update `paseo-pi/README.md` (At a glance, What is owed, The
  Attention screen). Write `paseo-work/README.md` with screenshots from
  `paseo-screenshot`. Update the root README's table and its "Who imports
  what" section. List Work in `CONTRIBUTING.md` where host plugins are listed.
  **Done when:** no dead attention code is left, `npm run precommit` passes,
  and the READMEs describe Work.
  **Verification:** precommit and a final harness pass through step 7's
  scenario.
  **Ships alone:** yes · **Rollback:** revert.
  **Depends on:** 7, 12 · **Size:** S
  **Landed (13a), the hardening lists:** every item of steps 4, 6, 7, 8, 9, 10,
  11, 12 and the step 12 pull request follow-up was checked. Fixed:
  - step 4's publisher (1533cfb, corrected in 1613da9, `paseo-pi`): a failed
    `pi.attention` write is retried (4 times, 5 s doubling); the `written`
    entry goes on `agent.archive.after`; a failed write is never retried over
    a newer value or for a forgotten agent (a per-agent generation); `live`
    items are cleared when the plugin is disposed before its sessions close; `boundedValue` skips one
    oversized item and keeps the rest;
  - step 7's `attention.ts` pruning (documented: only while a panel is open)
    and `docs/paseo/verification.md` (marked historical), also 1533cfb;
  - step 6's paging and step 8's (af819cd): both feeds read every page, also
    after a reconnect snapshot; `includeBackground` stays off (helper
    workspaces carry no pull request anyone opened); a failed
    `workspaces.list` start is retried (30 s, doubling to 5 min);
  - step 6's **Open in agent** with no `workspaceId` was already hidden
    (`rowControls`), so no change;
  - step 7's push tie and `keepOpen` (4dcd4a5, corrected in 79a445b): Paseo
    alerts only for an agent's first request while none other is pending, yet
    `agent.permission.before` fires for every request. The push records the
    order the hook reported each agent's requests, breaks `since` ties by it
    and pushes the later one; a request never reported (Work started while it
    was pending) counts as the oldest. `keepOpen` is `server/keep-open.ts`
    with tests for hooks firing together, a failed start and a close during
    `ready`;
  - step 9 (a747d68): a template's line breaks show as `\n` in the one-line
    settings box (the SDK input has no multi-line mode) and come back on save;
    edits made while another client saved are marked, with **Replace what was
    saved** and **Discard my edits**; a twg that ignores SIGTERM is sent
    SIGKILL after 3 s; "At a glance" names Settings > Plugins > Work;
  - step 10 (a1a27ae): `refresh` skips the 3 s gap after a signed-out read;
    All mine marks a closed sprint "(closed)"; the signed-out message drops
    twg's `--new-profile` advice so it names the one command the button runs
    (`twg login --help` shows plain `twg login` is the default interactive
    login; the real login was not run);
  - step 11 (cfbeabc, corrected in 6f98ef0): the SDK throws
    `new Error(message)` only, so a start whose message holds
    `*_request_key_conflict` or `*_request_outcome_unknown` takes a new key
    (`freshKey`) and says an agent may already exist (a provider failure
    stored under the provider's own message cannot be detected and keeps its
    key); a start slower than 8 s lets the sheet be closed (its result is
    handled as a late one); a reload keeps the picked worktree; the
    server tests' fake daemon models the idempotency fingerprint;
    "Discard my edits" in settings remounts the inputs (a counter in their
    keys); the "Needs you" pill carries the press nonce too;
  - step 12 and its pull request follow-up (d7ea10b, corrected in 6f98ef0 and
    the next commit, and the README line in a747d68). After a filter switch
    the list follows a moved row once, for at most a second, so a later
    refresh or the user's own scrolling is left alone: each press of a ticket or PR link has its own id so re-opening
    refocuses; the scroll looks up the focused row by key and also runs on a
    focus change (`client/reveal.ts`); the filter switch and the widening
    wait for the saved choice; `feature_wrk-3` links (an underscore may join a
    prefix) and `WRK-03` deliberately does not; links wait for the settings;
    a PR on a ticket row now opens its row in Work, like the agent's PR pill
    (one place to read status, with **Open PR** for GitHub); fast filter
    toggles are saved in turn; a shared row's `since` is the oldest creation
    time of its workspaces and its facts come from the copy polled last
    (`refreshedAt`); a row kept by a review request says "Listed for its
    review request"; the long README line is wrapped.
    What was left is in **Follow-ups**.

  **Landed (13b), dead code, docs and screenshots:** a7bf5f4, b5bc9c0, d5e1d3e
  and 1339aed · 2026-12-13.
  - **Deleted:** only `owesAnything` (`paseo-pi/shared/attention.ts`) was left:
    no code outside its own test called it (`git grep`), and `owedIn`, which it
    wrapped, now has those cases in its test. Step 7 had already removed the
    rest; `tsc --noUnusedLocals` is clean in `paseo-pi` and `paseo-work`, and a
    script that lists every exported name with no importer outside its file
    found nothing else in the attention files, the panel, the store or the
    publisher (names only used in their own file are exported types and
    constants, not dead). `bb-personal-pi/`, `extensions/pi-attention`,
    `test/scenarios` and `scripts/` have no reference to a removed Paseo piece:
    `test/scenarios/paseo-attention.test.ts` still tests the live files and
    `owedIn`.
  - **Kept:** `server/attention.ts` and `server/attention-files.ts`.
    `pi.attention` cannot replace them for a stopped agent: it is bounded to
    4 KB, holds no item `detail` and no action arguments, and the panel's
    reply, dismiss and loaded details, and the stop gate's count between two
    connections of Pi, need the saved views. `paseo-pi/README.md` says so.
  - **Docs:** `paseo-work/README.md` reshaped (opening, screenshot, At a glance,
    one section per part, then the reference and a section on the seam for a
    socket transport); `paseo-pi/README.md` (At a glance, What is owed);
    root README (Work's row, "Who imports what" paragraph and diagram);
    `CONTRIBUTING.md` (it already listed Work in the tree, lint, install and
    test lines; it now says how to capture Work's images).
  - **Images** (private Paseo 0.20.3, `GH_TOKEN` in the daemon's command only,
    real pull requests #320 to #323 through worktrees on their branches, twg's
    real WRK tickets; agents started from Work): `work.png`,
    `work-open-in-agent.png` (retaken), and new `work-prs.png`,
    `work-tickets.png`, `work-start-agent.png`, `work-agent-pills.png`,
    `work-workspace-badges.png`, `work-sign-in.png`, `work-signed-in.png`. They cover step 8's
    `work-prs.png` and step 10's sign-in capture. The sign-in pair came from a
    second daemon whose `twg` was a shim: signed out (an empty `HOME`) until
    `twg login` ran, then the real twg; the real login was not run. Pressing
    **Sign in to Jira**, the terminal ending and the tickets appearing with no
    reload all happened. The start sheet's prompt preview stays closed in the
    capture (it holds a Jira comment author), and the agent captures are
    cropped to the composer pills and the sidebar rows, because the prompt
    bubble carries the Jira site's URL. No image shows a Jira hostname, a name
    or an email. The harness's scenario
    `work-ask.ts` is new.
  - **Step 7's scenario, run again at the end:** the "1 question" pill opened
    Work on the question's row; the questionnaire was answered in Work (an
    option and words) and the agent continued with "Using what you picked.";
    a waiting task showed as an owed row and **Open in agent** opened the
    Attention panel on it; after `paseo plugin reload personal-pi` (every agent
    closed) the owed row was still listed and the panel still showed the saved
    task. The PR review request was not exercised (it needs pi-git to hand a
    pull request off).
  - The agent captures were cropped to the composer pills, and the sidebar
    badges taken on their own (cd01637): the prompt bubble shows the Jira
    site's URL, and the repository is public.
  - The full `npm run precommit` passes, and so do `paseo-work`'s 336 and
    `paseo-pi`'s 552 tests on Node 24.

**Start with:** steps 1 and 2 (spikes, safe today and runnable in parallel),
and step 5, which needs neither. Step 6 is the first that shows Work.

## Spike results

### Step 1: Paseo-native channels (2026-12-11, Paseo 0.20.3)

The scripts are in `paseo-work/spikes/`, and its README says how to run
them. **Verdict: Option C′ holds, and nothing falls back to Option B.**

- **(a) Questionnaires: works, with limits.** One `question` request with
  three questions renders as one card with a tab per question, labelled by
  `header`. Single-select gets radios plus "Other…", multi-select gets
  checkboxes, and a question with no options gets a text box. Answered in
  Paseo's chat, the provider receives
  `{ ...input, answers: { [header]: string } }`, with multi-select answers
  joined by `", "`. Notes are never shown and cannot be entered. Answered
  through `respondToPermission` from a plugin or an SDK client, every extra
  field (`notes`, `note`, nested objects) arrives untouched. While a request
  waits, `requiresAttention` stays false. Paseo sends one
  `agent_attention_required` (`reason: "permission"`) per agent, pushed to a
  phone only when no client is active.
- **(b) Metadata: works; the limit is bandwidth.** Writes of 2 KB to 1 MB
  succeeded and read back identical. 60 writes at one a second all arrived
  at an `agents.list({subscribe})` subscriber, in order, within 3-10 ms.
  Every update carries all of the agent's metadata. Metadata survives a
  daemon restart. Paseo does not check which plugin writes which key.
- **(c) Server writes: works through a captured hook `paseo`.**
  `PluginHookContext.paseo` (`lifecycle.d.ts:5`, in 0.19.1 and 0.20.3) stays
  usable after the hook returns. The provider takes the agent id from
  `config.env.PASEO_AGENT_ID`. Writes worked at open, after a turn, and from
  a 60-second loop. `agent.create.before` may return `metadata`.
  `agent.open.before` may not: doing so fails the open. A hook that throws
  fails agent creation.

### Step 2: twg (2026-12-11, twg 1.5.0, Jira Cloud, signed in with OAuth)

**Install:** `~/.local/bin/twg`, installed with
`--skip-login --skip-skills` and `DO_NOT_TRACK=1`. Otherwise the installer
posts anonymous install analytics and offers to add skills to the agents it
detects.

**Commands.** Run each one with `-o json --output-summary none` and
**stdin closed** (`</dev/null`): twg reads stdin when stdin is a pipe. There
is no `twg api`, and no command lists fields. The fixtures are redacted, in
`paseo-work/spikes/twg/`.

| Need                              | Command                                                                                                                                                                                    | Result                                                                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mine in the current sprint        | `twg jira workitem query --jql "assignee = currentUser() AND sprint in openSprints() ORDER BY Rank" --fields summary,status,priority,issuetype,assignee,<sprint field>,updated --limit 50` | `data.issues[]`: `key`, `summary`, `url`, `status.name`, `status.statusCategory.key` (`new` / `indeterminate` / `done`), `priority.name`, `issuetype.name`, `updated`, and the sprint field (fixture `current.json`) |
| Mine in future sprints            | the same query with `sprint in futureSprints()`                                                                                                                                            | fixture `future.json`                                                                                                                                                                                                |
| All of mine that are not done     | `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`                                                                                                                | fixture `all-mine.json`                                                                                                                                                                                              |
| One ticket with its comments      | `twg jira workitem get <KEY> --comments`                                                                                                                                                   | `data[0]`: description (ADF, or null), `comments.comments[]`, `url`, …                                                                                                                                               |
| Signed out, or an unknown profile | any command                                                                                                                                                                                | exit code 1, with `error.code` such as `AUTH_PROFILE_MISSING` and a message that names `twg login` (fixture `signed-out.json`)                                                                                       |

**The sprint field.** Each ticket's sprint field holds
`[{ id, name, state: "active" | "future" | "closed", boardId, startDate, endDate }]`.

- **Field id:** `customfield_10020` on this site. Names are not accepted in
  `--fields`, so Work finds the id once by its shape: query one ticket with
  `--fields '*all'` and take the field whose value is an array of objects
  with `boardId` and `state`. A setting can override the result.
- **"Next sprint" without the agile API:** from the future-sprints query,
  take each board's future sprint with the earliest `startDate`. The tickets
  in those sprints are "next". This was checked on board 4: Sprint 2 (WRK-5,
  WRK-6) is next, and Sprint 3 (WRK-7) is not.
- **Board sprint queries are only a fallback:** `twg jira board sprints query --project <KEY>`
  fails on team-managed boards ("The board does not support sprints", or "No
  scrum Jira boards found"). The ticket-field rule above has no such problem.

**Test data on the site** (the user allowed creating tickets):

- Company-managed scrum project **WRK**, with board 4.
- Sprint 1 is active (id 5); Sprints 2 and 3 are in the future (ids 6 and 7).
- WRK-2 to WRK-4 are mine in Sprint 1, and WRK-2 is In Progress.
- WRK-1 is unassigned, in Sprint 1.
- WRK-5 and WRK-6 are in Sprint 2, WRK-7 is in Sprint 3, and WRK-8 is in the
  backlog.
- KAN could not be used: it is team-managed with sprints turned off, so the
  Sprint field is not editable there. The temporary KAN tickets, board,
  filter and sprints were deleted.

## Follow-ups

What steps 13a and 13b left, each with why:

- **Board-based next sprint** (step 9): with project keys set, read each
  board's real next sprint. Needs the boards' API through twg and a Jira
  with several boards to check against; "Next" still comes from the sprints
  that hold my tickets.
- **A real `twg login` with no default profile** (step 10): only `twg login
  --help` was read, because the real login must not be touched. The
  signed-out message now names plain `twg login`; check it on a machine with
  no profile.
- **A harness test of the daemon's idempotency and branch naming** (step 11):
  the server tests' fake models the fingerprint, and the branch name through
  `descriptorBranch`, but only a real daemon proves both. Needs a harness
  scenario with a real worktree start.
- **A pull request linked only by its branch or title, seen live** (step 12):
  needs a live daemon with such a workspace.
- **Component tests of the focus and reveal UI** (step 12): the logic is in
  tested plain functions (`reveal.ts`, `decideSwitch`, the save queue), but
  `paseo-work` has no React Native test renderer to mount the screen.
- **A push-order race** (step 13a): the daemon sends an agent's state
  change before the `agent.permission.before` hook. If one rows update
  shows A and B together while only A was reported, B counts as oldest and
  A is pushed. It needs the updates batched, so it is rare.
- **Unpruned per-agent maps** (step 13a): Work's report order is capped (50
  requests, 1000 agents), and Personal Pi's publisher keeps one generation
  per agent, like its `written` map. Both are small.
- **A review request in the harness** (step 7, again in 13b): no pass has
  handed a pull request off with `git_pr_request_review` and watched the
  folded **Review requested** row; only unit and scenario tests cover it.
- **Image names:** the images show the repository owner's GitHub login in
  the pull request rows (`owner/repo`), which real pull requests need; retake
  them against a fork under a neutral name if that matters.
- **Filter saves for Tickets** (step 12): the Tickets filter has the same
  one-save-at-a-time risk as the pull request chips had; it saves a single
  choice per tap, so it was not changed.

## Settled questions

- **Settled by step 1 (see Spike results), and built on in steps 3 and 4:** does Paseo render a multi-question
  `question` request, and does it return notes? What are metadata's limits?
  How does a plugin server write metadata outside a handler?
- **Settled by step 1 and step 7:** does Paseo already push a notification for every
  question request from any provider? It alerts once per agent, so Work pushes
  the rows after the first.

## Open questions

- **More pull request sources (deferred, user, 2026-12-12):** Work finds a
  ticket's pull requests only through the Paseo workspaces, one per workspace.
  Two ways to find more, not built: GitHub search by the ticket key in the
  branch or title across the projects' repositories, and Jira's development
  links through `twg` (only works with the GitHub for Jira integration).
- **#6:** which bb Jira plugin used OAuth? Not found on the marketplace page.
  It only matters if twg falls short and direct OAuth is needed: the
  `JiraClient` seam in step 9 allows it.
