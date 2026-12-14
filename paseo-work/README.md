# Work for Paseo

One screen for what needs you across every agent on the daemon and every
provider: questions and permission requests you answer in place, what Personal Pi
agents owe you, every workspace's pull request with its status, and your Jira
tickets, with a way to start an agent on a ticket and to move between a ticket,
its agents and its pull requests. It needs no Pi.

![The Work screen: a question from a Personal Pi agent with its form open, a task an agent owes, the pull requests grouped by state, and the first Jira tickets with the agents and pull requests linked to them; the sidebar shows each workspace with its pull request and ticket](../docs/images/paseo/work.png)

## At a glance

- **What you see:** **Work** in the sidebar with a count of what needs you (it
  turns red while an agent waits on you); Command Center's **Open Work** opens
  it too. A list beside a reading pane (on a phone the pane replaces the list,
  with Back). The list holds, top to bottom, what needs you, **Pull requests**
  and **Tickets**. Every agent's composer gets a **Needs you** pill while it has
  rows, a **ticket pill** (`WRK-3`) and a **PR pill** (`PR #7`); a workspace row
  in the sidebar gets a ticket badge. Details:
  [What needs you](#what-needs-you), [Pull requests](#pull-requests),
  [Tickets](#tickets), [Start agent](#start-agent) and [Links](#links).
- **What needs you:** questions from any provider's agent, answered inline
  (options, your own words, a note per answer or one for the whole); permission
  requests with their own buttons; agents stopped on an error; and what Personal
  Pi agents owe you, running or stopped, which open in Personal Pi's Attention
  panel. A push covers a blocking row when its agent already had one waiting.
- **Pull requests:** the pull request of every workspace, once, grouped by how it
  stands (failing checks, changes requested, conflicting, ready to merge,
  waiting, draft, merged). **Draft**, **Open** and **Merged** chips filter by
  state. A ticket can have many.
- **Tickets:** your Jira tickets through `twg`, with **Current sprint**,
  **Next sprint** and **All mine** filters. **Sign in to Jira** runs `twg login`
  in a Paseo terminal when twg is signed out.
- **Start agent:** on a ticket, a sheet for your own text, the workspace (or a
  new worktree), provider and model. The agent is tagged with the ticket.
- **Links:** a ticket row lists its agents and pull requests; a pull request
  names its ticket; the pills and the badge open Work at the ticket or the pull
  request.
- **Settings:** Settings > Plugins > Work switches Jira on or off and sets its
  site, project keys, refresh time, sprint field and the prompt for starting an
  agent. See [Settings](#settings).
- **What the agent calls:** nothing. Work is a screen, not a tool. It reads
  Paseo's own channels ([below](#where-the-rows-come-from)); the one thing it
  asks of Personal Pi is the `pi.attention` agent metadata.

## What needs you

- **Questions** from any provider's agent are answered inline: pick one option
  or several for a multi-select question, type your own words, and add a note
  to each answer or one for the whole. **Send answers** or **Decline**.
- **Permission requests** get their own buttons (Allow once, Deny, …), or Allow
  and Deny.
- **Errors**: an agent that stopped on an error, with the error.
- **Owed items** (a pull request to review, a task waiting on you) come from
  Personal Pi agents, running or stopped. **Open in agent** opens Personal Pi's
  Attention panel on the item in its workspace, where you reply or dismiss.
- Every row has **Open agent**.
- A Personal Pi review request for a pull request listed there is folded into
  its row (one row, not two) as **Review requested**, which opens Personal Pi's
  Attention panel on the item.
- A **Needs you** pill in every agent's composer, whatever its provider, shown
  only while the agent has rows ("1 question", "3 need you"). It opens Work on
  the agent's first row.
- A **push** for a blocking row when its agent already had another one waiting.
  Paseo alerts once per agent, for its first request and only while no client is
  active, so Work covers the rest. Tapping it opens the row; without Work, it
  opens the agent. Rows are pushed once, and a push Paseo rate-limits is tried
  again while the row waits.
- The controls follow each row's `capabilities`: a reply box, **Dismiss**,
  **Open** and **Load details** appear for a row whose source declares them, with
  no change to the screen. Today's sources declare `answer` only, so an owed
  item falls back to **Open in agent**.

![After Open in agent: the owed task in Personal Pi's Attention panel beside its agent, with its detail, an Open agent button and the reply box; the agent's composer shows the Needs you pill](../docs/images/paseo/work-open-in-agent.png)

## Pull requests

The pull request of every workspace on the daemon shows once, under the rows
that need you, grouped by how it stands: failing checks, changes requested,
conflicting, ready to merge, waiting on review or checks, draft, and **Merged**
last. A row shows the title, number, repository and workspace, its ticket, its
state and a checks summary. Its pane has **Open PR**, **Open workspace**, a
**Ticket** button and the agents, each opening its agent. Two workspaces on the
same branch share one pull request: it is one row, **Open workspace** opens the
more recently active one, and the pane lists the agents of both. One closed
without merging leaves the list as soon as Paseo says so. Pull requests never
count in the sidebar, never show in an agent's Needs you pill and never push:
nothing waits on them, merged ones included.

**The filter:** **Draft**, **Open** and **Merged** chips, each with its count,
switch on and off one at a time (more than one can be on). Draft and Open are on
at first, so merged pull requests do not push open work down; one tap on
**Merged** lists them. The groups are made from the states that are on: a draft
with failing checks is a draft for the filter and sits under Failing checks. The
choice is kept on this client; switching it only filters what the screen already
has. Work opened at a merged pull request (from an agent's PR pill) turns Merged
on for that view only. It is saved only if you then toggle a chip, which saves
the chips as shown. A pull request with a review request folded into it stays
listed whatever the filter says, so the sidebar count always has a row to open.

**Many per ticket:** a ticket is never limited to one pull request. Draft, open
and merged pull requests all link to it, each marked with its state.

![The Pull requests section with the Draft, Open and Merged chips all on: three open pull requests under Ready to merge, each with its ticket and checks, and the merged one under Merged](../docs/images/paseo/work-prs.png)

## Tickets

Your Jira tickets under the pull requests, with **Current sprint**, **Next
sprint** and **All mine** filters (each with its count). A row shows the key,
summary, status and priority, its agents and pull requests, and **Start agent**;
a tap opens the ticket in Jira. The filter is kept on this client; switching it
only filters what the screen already has. **Refresh** reads Jira now. The
section is hidden when Jira is switched off in Settings > Plugins > Work. With
no `twg` it says so; on an error it shows the message with **Retry**. The server
reads Jira only while a Work screen is open. How it reads them is
[below](#my-jira-tickets).

![The Tickets section on the Current sprint filter: three tickets, each with its status, its agent and its pull request, and a Start agent button](../docs/images/paseo/work-tickets.png)

**Signing in:** when twg is signed out, the section says so and offers **Sign in
to Jira**. It opens a Paseo terminal running `twg login` in the workspace you
used last and suggests `twg upkeep enable` to keep the login fresh.

![Tickets while twg is signed out: twg's message, the Sign in to Jira button and the twg upkeep enable hint](../docs/images/paseo/work-sign-in.png)

When that terminal ends, Work reads Jira once and the tickets appear: no reload.

![The same section after the login ended: the tickets are listed with their counts](../docs/images/paseo/work-signed-in.png)

## Start agent

**Start agent** on a ticket opens a launch sheet: your own text (added after
the default prompt), **Current workspace** or **New worktree**, a workspace
to take the project from (the most recently active is chosen), and provider
and model. The prompt comes from the Jira prompt in Settings > Plugins >
Work, filled in by the server from the ticket as it is now: key, summary,
link, description and latest comments; **Show prompt** previews it. A new
worktree branches off as `<KEY>-<summary words>` (just the key with no
summary), with `-2`, `-3`, … when a branch of that name already exists, so
a second agent never starts from the first one's commits. If the daemon
names the branch otherwise, the sheet says which branch the agent got. The
agent is tagged `work.ticket` with the key and opens when it is made. Start
as many agents as you like from one ticket; pressing twice quickly makes
one. A failure (Jira switched off or signed out, no `twg`, workspace gone,
worktree not made) is shown in the sheet; if the worktree was made and the
agent was not, the sheet selects that worktree, so **Try again** (even with
another model) starts the agent there.

![The Start agent sheet for a ticket: the ticket's summary, Show prompt, a box for your own text, Current workspace or New worktree, the workspace, provider and model, and Cancel and Start agent](../docs/images/paseo/work-start-agent.png)

## Links

Between a ticket, its agents and its pull requests, in every direction:

- A ticket row lists its agents (with their status; a tap opens one) and
  all its pull requests, as many as it has: draft, open and merged, each
  marked with its state and merged ones last (a tap shows it in Work, as an
  agent's PR pill does; **Open PR** there opens it on GitHub). The
  filter above does not apply there: the ticket row is the whole picture.
  Pull requests come from the daemon's workspaces, one per workspace. A pull
  request's pane has a **Ticket** button that opens Work at the ticket,
  beside its agents; its row also names the ticket.
- Each agent with a ticket gets a **ticket pill** (`PROJ-123`) in its
  composer, which opens Work at the ticket: the Tickets section switches to a
  filter that holds it, marks it and scrolls to it. An agent whose workspace
  has a pull request, in any state, gets a **PR pill** (`PR #7`) that opens Work
  on that pull request.
- A workspace row in the sidebar gets a badge with its ticket key.

![An agent started from a ticket: the WRK-4 and PR #322 pills above its composer, beside its tasks, subagents and Pi pills](../docs/images/paseo/work-agent-pills.png)

![The sidebar's workspace rows: each shows its pull request, its checks and, in blue, its ticket key](../docs/images/paseo/work-workspace-badges.png)

An agent belongs to a ticket by its `work.ticket` metadata (set by **Start
agent**), else a key in its workspace's branch, else a key in its title;
a pull request by its agents' tickets, else a key in its head branch or
title. Keys are matched in any case (`wrk-3-fix` is `WRK-3`). Branches and
titles only link a key whose project Work knows: those in Settings >
Plugins > Work > project keys, those of the tickets it has read (while a
Work screen is open) and those of tagged agents, so `utf-8` and `sha-256`
never link. Set the project keys to link branch-named agents before Jira
has been read. The links, pills and badges never make Work read Jira.

## Settings

On Settings > Plugins > Work (host scope, nothing secret): `enabled` (on), `site`
(empty: twg's profile decides), `projectKeys` (empty: every project),
`refreshMinutes` (5), `sprintField` (empty: found once by its shape,
`customfield_10020` on most sites) and `promptTemplate` for starting agents from
a ticket, with `{{key}}`, `{{summary}}`, `{{url}}`, `{{description}}` and
`{{comments}}`. A template's line breaks show as `\n` in the one-line box and
come back on save; edits made while another client saved are marked, with
**Replace what was saved** and **Discard my edits**.

## Where the rows come from

Work reads only Paseo's own channels, through one agent-list and one
workspace-list subscription its server holds while any client watches:

| Row          | Source                                                                          | Acted on                                       |
| ------------ | ------------------------------------------------------------------------------- | ---------------------------------------------- |
| `question`   | an agent's pending permission request of kind `question`                        | `respondToPermission` from Work's server       |
| `permission` | any other pending permission request                                            | `respondToPermission`                          |
| `error`      | `requiresAttention` with `attentionReason: "error"`                             | open the agent                                 |
| `owed`       | Personal Pi's `pi.attention` agent metadata (`shared/pi-attention-metadata.ts`) | Personal Pi's `personal-pi/attention` panel    |
| `pr`         | a workspace's `githubRuntime.pullRequest`, from one workspace-list subscription | open the PR, workspace or agent, in the client |

A waiting permission request does not set `requiresAttention`, so questions
come from `pendingPermissions` only. Answers go back as Paseo's chat sends
them, `updatedInput.answers` keyed by each question's `header` (a multi-select
answer is the chosen labels and then your words, joined with `", "`), plus
`notes` per header and one `note`, which Paseo passes to the provider
untouched. Personal Pi turns them back into pi-ask's answers, notes included.

A pull request is in the first group that fits: merged, else failing
(`checksStatus: "failure"`), changes requested, conflicting (`mergeable:
"CONFLICTING"`), then ready (approved, or no review required, with checks green
or none, not a draft), waiting on review or checks, or draft. Its state, which
the filter uses, is separate: draft, open or merged (one closed without merging
has none and is not listed). `shared/pull-requests.ts` holds the rule.

```mermaid
flowchart LR
  paseo["Paseo daemon<br/>agent and workspace lists"] -->|"pendingPermissions,<br/>requiresAttention, metadata"| feed["Work server<br/>one subscription per list"]
  paseo -->|"githubRuntime.pullRequest"| feed
  feed --> prs["workspacePrSource"]
  prs --> hub
  feed --> native["paseoNativeSource"]
  feed --> pi["piMetadataSource"]
  native --> hub["hub: merged rows"]
  pi --> hub
  hub -->|"work.watch"| clients["Work screens"]
  clients -->|"work.answer"| hub
  hub -->|"respondToPermission"| paseo
```

## Plugin RPC

| Name                 | Kind         | Does                                                                                |
| -------------------- | ------------ | ----------------------------------------------------------------------------------- |
| `work.watch`         | subscription | a `snapshot` of every row, then `changed` events (`upsert`, `remove`)               |
| `work.answer`        | RPC          | `{ key, response }`: answers or a decision, sent to the row's source                |
| `work.run`           | RPC          | `{ key, action, args }`: an action a source declares (none do yet)                  |
| `work.tickets`       | subscription | my Jira tickets and the Jira status, the whole state on each change                 |
| `work.jira.refresh`  | RPC          | read the tickets now; answers with the state                                        |
| `work.ticket.start`  | RPC          | `{ key, extra, placement, provider, model, idempotencyKey }`: starts a tagged agent |
| `work.ticket.prompt` | RPC          | `{ key }`: the prompt a start would send, for the sheet's preview                   |
| `work.links`         | subscription | ticket, agent, pull request and workspace links, the whole state on each change     |

Work's server holds the agent list open from the first agent hook it hears
(`agent.create.after`, `agent.turn.before`, `agent.permission.before`), so pushes
reach a phone with no client open.

`shared/rows.ts` holds the row shape (`WorkRow`) and these contracts; the screen
reads nothing else. Each source (`server/sources/`) implements `AttentionSource`:
it produces rows, declares what it can do (`answer`, `reply`, `dismiss`, `open`,
`loadDetail`) and implements only that. A row its source cannot act on carries
a `deepLink` to the panel that can. A source that replies to owed items inline
over another transport can join without changing the screen.

`shared/pi-attention-metadata.ts` is a byte-identical copy of Personal Pi's
contract; a test fails when the two differ.

## The seam for moving to a socket

Work was built on Paseo's own channels (agent metadata and permission requests),
with both ends of the Pi to Work link behind small interfaces, so a socket
transport (the roadmap's option B) can take over one capability at a time with no
change to the screen, the rows or Personal Pi's view handling:

- **Personal Pi's side:** `AttentionPublisher` (`paseo-pi/server/attention-publisher.ts`)
  announces what an agent owes (`publish`, `clear`). Its implementation writes
  the `pi.attention` metadata. Questions are not part of it: they travel as
  permission requests.
- **Work's side:** `AttentionSource` (`server/sources/types.ts`) delivers rows
  (`watch`), declares what it can do (`capabilities`) and implements only that
  (`answer`, `run`). A row whose source lacks a capability falls back to
  `deepLink`, a panel target such as `personal-pi/attention`. Today's sources are
  `paseoNativeSource` (pending permissions and errors, every provider),
  `piMetadataSource` (`pi.attention`, deep-linking owed items) and
  `workspacePrSource`. Replying to owed items inline later means adding a source
  that declares `reply` and `dismiss`; the client already draws controls from a
  row's `capabilities`.
- **The row shape** (`WorkRow`, `shared/rows.ts`) is all the screen reads.

## My Jira tickets

The server reads the tickets assigned to you through `twg` (Atlassian's
command line), so Work holds no API key: **install `twg` and sign in with
`twg login`**. It is found on `PATH`, else in `~/.local/bin`. The Work
screen's **Tickets** section shows them.

`work.tickets` sends the whole state (the tickets and a status) when a client
subscribes and after each change. Each ticket has its key, summary, URL, status
(and its category), priority, type, last update and sprint, and says which lists
it is in: `current` (an open sprint), `next` (per board, the future sprint that
starts first) and `any` (everything not done). The server reads only while a
client watches `work.tickets` (then every refresh interval) or something calls
`work.jira.refresh`. With nobody watching, nothing runs: the agent hooks that keep
the pushes going do not hold Jira open.

The status is one of `loading`, `ok`, `missing` (no `twg`), `signed-out` (run
`twg login`), `error` (a timeout, output that is not JSON, a failure twg
reported) or `disabled`, with a message. `signed-out` carries `signIn` (a command
and a button label, `twg login` today) so a screen never names the tool. A failure keeps the last tickets and
never loops: the next read waits the refresh interval, and only repeated `error`s
wait twice as long each time, up to eight intervals (`missing` and `signed-out`
keep the plain interval). A settings change cancels a read that is running, and
no two twg processes run at once. A list stops at 100 tickets; the state then has
`truncated`.

The [settings](#settings) are described above.

"Next" is chosen from the sprints my own tickets are in: per board, the future
one with the earliest `startDate`. A future sprint with no `startDate` comes after
those that have one, in sprint-id order. A future sprint that holds none of my
tickets cannot be "next". Jira text for a prompt is bounded: a description of
20,000 characters, the last 20 comments of 4,000 each, and nesting 32 deep.

`server/jira/types.ts` is the `JiraClient` contract (`myTickets`, `ticket`);
`twg.ts` implements it, and a direct-OAuth client could replace it without
touching the service or the RPC.
