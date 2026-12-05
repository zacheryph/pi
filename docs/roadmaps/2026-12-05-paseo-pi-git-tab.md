# A Git tab for Personal Pi in Paseo

Status: chosen · Updated: 2026-12-05

Supersedes the draft `2026-12-05-paseo-pi-explorer-navigation.md`, planned
before the decisions in the Answers table were taken.

## Goal brief

**Stated request:** Expand the Pi panel (the "Pi explorer" in Paseo's Explorer
sidebar): split pull requests and worktrees out into their own Git tab, have
"Overview" and "Git" appear in the menu, and make links (a pull request's URL)
clickable. Also say how much this overlaps with Paseo's built-in git tools.

**True goal:** From Paseo, see at a glance what the Personal Pi agents of a
workspace have open across the repository (their worktrees and pull requests,
in every state), and reach a pull request in one click, without scrolling past
todos, subagents and stash.

**Consumers:** You, in Paseo's web, desktop and phone clients. Producers:
`extensions/pi-git` (views `git.prs`, `git.worktrees`, `git.summary`,
`git.attention`). Renderer: `paseo-pi/client/panel.tsx`.

**Success criteria:**

- Two composer pills on every Personal Pi agent: **Pi** (the overview: todos,
  subagents, stash and any other view) and **Git** (pull requests and
  worktrees). Each opens its own Explorer tab; neither lists the other's views.
- The Git panel shows the pull requests and worktrees of **every Personal Pi
  agent in the workspace**, grouped by session, kept live as agents come and go.
- A pull request's https URL is a link: in the Git panel, and in every other
  renderer of an explorer item (dashboard, bb, the TUI) through one field.
- The Pi panel's remaining first page is unchanged in behaviour.

**Non-goals:** Replacing Paseo's own Changes, Diff or Pull request panels;
committing, merging or creating pull requests from the Git panel; retiring
`pi-git`; a Paseo menu entry for agent panels, which Paseo 0.19.1 does not
offer; changes to the TUI's explorer beyond what a shared link field requires.

**Constraints:** Paseo 0.19.1's plugin API (`paseo-pi/paseo-plugin.json`). The
TUI and dashboard keep working with every pi-surface change.

**Open to change:** `paseo-pi/client/*`, `paseo-pi/index.client.tsx`,
`packages/pi-surface/src/model.ts` (a link field), `extensions/pi-git/src/view.ts`,
`bb-plugin/ui/surface.tsx`, `extensions/pi-dashboard/src/hub/page.ts`, their
tests and READMEs. **Off limits:** Paseo itself (installed from npm, not ours);
`bb-plugin/`'s layout conventions beyond reading a link.

**Appetite:** Leave it better: take the contract and the preparatory steps
so later Git actions stay small.

**Facts established from the repo:**

- The Pi panel is `paseo-pi/client/panel.tsx`: a first page listing the
  session's views in `PANEL_ORDER` (`paseo-pi/client/model.ts:75-81`: todos,
  subagents, stash, `git.prs`, `git.worktrees`), then one view opened in
  place. `panel.tsx:173-234` (first page), `:292-374` (explorer with tabs).
- `pi-git` already publishes pull requests and worktrees as **two separate
  explorer views**, each with its own tabs (`extensions/pi-git/src/index.ts:430-456`;
  `src/view.ts:211-228` worktrees: This session / Removed / Other;
  `src/view.ts:318-389` pull requests: All / Draft / Open / Approved / Closed /
  Other). Every item carries its full `detail` inline; there is no `loadDetail`,
  no `onOpen` and no action that opens a browser (`src/index.ts:457-480`
  registers only `git.attention.dismiss`).
- A pull request's URL is **text only** in the explorer model: the detail
  field `["URL", pr.url]` (`extensions/pi-git/src/view.ts:278-289`) and the
  item's `search` string. `ExplorerItem` has no link field
  (`packages/pi-surface/src/model.ts:162-173`); only `AttentionItem.link`
  does (`{ url, label }`, https only; `extensions/pi-git/src/attention.ts:303-315`).
- bb makes the URL clickable **by convention**: any detail field whose whole
  value matches `^https?:\/\/\S+$$` becomes a button (`bb-plugin/ui/surface.tsx:129-146`).
  The dashboard linkifies only attention rows (`extensions/pi-dashboard/src/hub/page.ts:835-841, 884`);
  its explorer details render field values as plain text (`:353-379`). The Pi
  panel renders no link at all (`paseo-pi/client/panel.tsx:8-11, 600-605`),
  though `openExternalUrl` from `@getpaseo/plugin/client` is already wired for
  the Attention screen (`paseo-pi/index.client.tsx:47-48, 56`).
- Paseo 0.19.1 lists agent panels in **no menu**: the panel opens only through
  the composer's Pi pill or `openPanel` (`paseo-pi/index.client.tsx:73-92`;
  Paseo's new-tab launcher skips every panel whose context is not
  `"workspace"`, verified in its web bundle `useWorkspaceTabLaunchCatalog`).
  A plugin **workspace** panel (`addWorkspacePanel`, `locations` including
  `"explorer"`) _is_ listed there, under `plugin-panels`, after Paseo's own
  Changes, Files and Pull request; but it gets `workspaceId` and no `agentId`
  (`@getpaseo/plugin/dist/client/contracts.d.ts:151-176`). Not chosen (Answers 4).
- A plugin may register several panels; a contribution has `id`, `title`,
  `icon` and `locations`, and no `order`, `group` or visibility predicate
  (`contracts.d.ts:136-146`).
- **Overlap with Paseo's built-in git tools is near-total on the per-checkout
  axis, and the two do not meet.** Paseo's workspace _is_ a worktree (create
  with slug and base branch, archive, auto-archive after the PR merges), and it
  has Changes, Diff and Pull request panels plus a workspace-actions menu
  (commit, pull, push, create PR, view PR, merge PR, auto-merge, update from
  base) for GitHub, GitLab and Gitea (`@getpaseo/protocol/dist/messages.d.ts:23656-23690,
  23982-24005`; Paseo's panel registry in its web bundle: `changes_tree`,
  `working_diff`, `commit_diff`, `files`, `pull_request`). None of that reaches
  a plugin: `PaseoApi` exposes workspaces, agents and terminals, and no PR
  status, diff or worktree listing (`@getpaseo/client/dist/index.d.ts:538-548`).
  What Paseo lacks, and `pi-git` has: the list of _every_ worktree the session
  knows (with its agents and PRs, removed and foreign ones too) and the list of
  _every_ PR the session recorded across repos, with its state tabs, who
  recorded it, failing checks and the review hand-off. Paseo's Pull request
  panel shows only the current checkout's PR ("No pull request yet").
  Evidence: `stash:paseo-git-recon@f8a18d4fe383`, `stash:pi-git-views-recon@bfa4608bca2f`,
  `stash:paseo-pi-panel-recon@527d9001fa40`.
- `paseo-pi/client/agents.ts` already keeps the list of Personal Pi agents per
  workspace live (`PersonalPiAgent { id, workspaceId }`, fed by
  `paseo.agents.list` and `subscribe`), for the pills (`index.client.tsx:94-114`).
- The TUI renders every explorer through one component,
  `packages/pi-ui/src/explorer.ts`.

## Inputs

| Input                         | Consumer                   | Today's source                                                                                                                                                                                           | Producer / owner                       | Problem                                                                     | Recommended supply                                                                                                                                                                                                                                             |
| ----------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which view ids are Git's      | The Git panel's first page | Hardcoded: `PANEL_ORDER` ranks `git.prs`, `git.worktrees` among the others (`paseo-pi/client/model.ts:75-81`)                                                                                            | paseo-pi (one owner, one consumer)     | The Git ids are mixed into the overview's order                             | **Pass a parameter** (rung 2): a panel profile `{ views: "overview" \| "git", title }` given to `createPiPanel`; `viewRows` takes the profile's include list. No contract: one producer, one consumer.                                                         |
| Which agents to follow        | Git panel's live views     | Implicit: `props.params.agentId`, one `views.watch` (`panel.tsx:127-131`)                                                                                                                                | paseo-pi                               | One agent only                                                              | **Caller passes** the set: `createPiPanel` takes `agents(props) => PersonalPiAgent[]`, built from `client/agents.ts` filtered by `props.workspaceId`; `useLive` holds one `views.watch` per agent.                                                             |
| Each agent's views            | Git panel                  | Discoverable: `views.watch { agentId }` (`paseo-pi/shared/views-rpc.ts`)                                                                                                                                 | paseo-pi server (`server/views.ts`)    | N agents, N subscriptions; an agent that stops still owes views             | Keep the contract; subscribe per agent, merge by session, keep a stopped agent's last views.                                                                                                                                                                   |
| An item's link                | Every explorer renderer    | Missing in `ExplorerItem`; pi-git writes the URL as a detail field (`view.ts:278-289`)                                                                                                                   | pi-surface (schema), pi-git (producer) | Renderers parse text or show none                                           | **Contract** (rung 3): `ExplorerItem.link?: { url, label }`, https only, same shape as `AttentionItem.link`; pi-git fills it for pull requests. One producer today, four renderers and more producers expected (todo's consumer links, `pi-git/src/links.ts`). |
| Opening a link                | Paseo panel                | `openExternalUrl` and the `ExternalLink` component exist in `@getpaseo/plugin/client` and `.../ui` (`dist/client/ui.d.ts:122-130`); the Attention screen injects an `openUrl` (`index.client.tsx:47-48`) | Paseo (not ours)                       | The panel has no opener                                                     | **Reuse the host's**: `ExternalLink` calls `openExternalUrl` itself, so no parameter is needed.                                                                                                                                                                |
| The panel's titles and icons  | Paseo's tab chrome         | Hardcoded "Pi" (`index.client.tsx:78-80`)                                                                                                                                                                | paseo-pi                               | —                                                                           | Hardcode "Pi" and "Git" at registration.                                                                                                                                                                                                                       |
| Which view is open            | The panel                  | Tab state `{ view }` (`panel.tsx:66, 122`)                                                                                                                                                               | paseo-pi                               | Git has more than one agent's view with the same id (`git.prs` per session) | Tab state becomes `{ session?, view }`; the session is null for one agent.                                                                                                                                                                                     |
| Explorer tab (All / Open / …) | Explorer                   | Component-local `useState` (`panel.tsx:300`)                                                                                                                                                             | paseo-pi                               | Lost on remount                                                             | Leave (workaround); note under Noticed.                                                                                                                                                                                                                        |
| Docs image                    | README                     | `docs/images/paseo/pi-panel.png` exists and is referenced by nothing                                                                                                                                     | this repo                              | Stale, unreferenced                                                         | Regenerate and reference it from the Pi panel section.                                                                                                                                                                                                         |

Contract sketch, `ExplorerItem.link`:

- **Shape:** `link?: { url: string; label: string }`; `isExplorerItem`
  (`packages/pi-surface/src/model.ts:390`) accepts it only with an https
  `url` and a non-empty `label`, and drops the field otherwise, as
  `attentionRows` drops a non-https link (`packages/pi-surface/src/attention-rows.ts:69-76`).
- **Meaning:** the renderer shows `label` as the item's link and opens `url`
  in the platform's browser. An item has at most one; a detail may hold more
  as text.
- **Ownership:** pi-surface owns the type; any extension may set it.
- **Evolution:** optional field; older renderers ignore it.
- **Retrofit:** `pi-git` pull requests (`view.ts:381-388`); the type copy in
  `paseo-pi/client/model.ts:50-55` with its parity test (`model.test.ts:288-311`).

## What exists

**Prior art:**

- `paseo-pi/client/panel.tsx`: `LivePanel`, `ViewList`, `ViewPage`,
  `Explorer`, `ItemRow`, `Blocks` render any explorer; the Git panel reuses
  all of it with another profile.
- `paseo-pi/client/agents.ts`: the per-workspace agent list the Git panel
  needs.
- `openExternalUrl` (`@getpaseo/plugin/client`) and the Attention screen's
  `openUrl` injection (`index.client.tsx:47-48, 56`; `attention-screen.tsx:421-430`).
- `AttentionItem.link` and its https guard: the shape and the rule to copy.
- bb's URL-only convention (`bb-plugin/ui/surface.tsx:129-146`), which stays
  for other extensions' items and gains `item.link` first.

**Conventions to follow:**

- pi-surface changes carry a type copy and a `Same<>` parity test in
  paseo-pi (`client/model.test.ts:288-311`).
- `Pressable` with `accessibilityRole="link"` and a `testID` for links; the
  panel's `look` (`theme.colors`, inset 16/24) for layout.
- Extensions publish state as views and announce with `views.changed`; the
  panel never asks pi-git directly.
- A view change is one PR per workspace with `npm run precommit`, and a
  `paseo-pi` change gets a new README image from the `paseo-screenshot` skill.

**Friction:**

| Friction                                                                                                              | Evidence                                                                                            | Blocks                     | Fix cost | Verdict                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| The panel knows one agent and one flat list: `PANEL_ORDER` mixes Git with the overview, `useLive` takes one `agentId` | `paseo-pi/client/model.ts:75-81`, `panel.tsx:55, 127-131`                                           | The Git panel (the change) | S        | **Fix first**: a profile parameter and a set of agents.                                          |
| `ExplorerItem` carries no link; the URL is a detail field                                                             | `packages/pi-surface/src/model.ts:162-173`, `extensions/pi-git/src/view.ts:286`                     | Clickable links            | M        | **Fix first**: the `link` contract.                                                              |
| The dashboard writes detail field values as plain text                                                                | `extensions/pi-dashboard/src/hub/page.ts:353-379`                                                   | Links in the dashboard     | S        | **Fix first** (part of the contract's retrofit).                                                 |
| bb finds a link by scanning detail fields for a URL-only value                                                        | `bb-plugin/ui/thread-context.tsx:116-127`, `surface.tsx:129-146`                                    | —                          | S        | **Work around**: read `item.link` first, keep the convention as fallback.                        |
| The Explorer's tab is component state, lost on remount                                                                | `paseo-pi/client/panel.tsx:300`                                                                     | Nothing in the goal        | S        | **Work around**: leave; lifting it into tab state is a later step if it annoys.                  |
| `git.prs` tabs name PRs by id and `git.worktrees` tabs name paths; two sessions in one panel would collide on ids     | `extensions/pi-git/src/view.ts:211-228, 318-371`; `tabItems` by id (`paseo-pi/client/model.ts:270`) | Grouping by session        | S        | **Work around**: the panel renders one explorer per session, never merges items across sessions. |
| `docs/images/paseo/pi-panel.png` is unreferenced                                                                      | grep of `paseo-pi/README.md`, `docs/`                                                               | Docs                       | S        | **Fix first** for the Git panel's image: reference both from the README.                         |

**Noticed, not doing:**

- pi-git retires a worktree once its PR merges (`extensions/pi-git/src/worktrees.ts`,
  "Retire") and Paseo auto-archives its own worktrees after a merge
  (`autoArchiveAfterMerge`): two owners for one directory. Not touched here; see
  Open questions.
- Paseo's summary counts of Git ("2 pull requests") in the context meter
  stay as they are.
- `client.openPanel` is deprecated in favour of
  `workspaceLayout(workspaceId).open(...)` (`contracts.d.ts:233-237`).

**Not examined:**

- Whether the TUI's `pi-ui` explorer can open a link at all (OSC 8 or the
  terminal's URL detection): `packages/pi-ui/src/explorer.ts` was located, not
  read.
- Whether a Personal Pi agent stopped and reopened keeps its `views.watch`
  subscription alive from the plugin's side (`server/views.ts` on reconnect).
- Paseo's own Pull request panel for a worktree's checkout: the plugin API has
  no forge RPC, so the Git panel cannot show Paseo's PR data beside pi-git's.

## Options

### Option A: Baseline, two pills

**Idea:** Register a second agent panel `pi-git` next to `pi`, with a Git pill,
reusing `Explorer` as it is. Make `ExplorerItem.link` and render it in the
Git panel only.
**Steps:** 1. `link` in pi-surface + pi-git → 2. `pi-git` panel with a Git pill
and the two git views of the opened agent → 3. remove Git from `PANEL_ORDER`.
**What it makes easy:** nothing later; Git stays one agent's.
**What it leaves behind:** Git shows one agent, not the workspace; the
dashboard, bb and TUI do not show the link.
**Cost:** S, all in `paseo-pi`.
**Risk and reversibility:** one registration to remove.
**Value timing:** the split in step 2.
**Choose it when:** the workspace-wide view is not wanted after all.

### Option B: Seam first, then the Git panel

**Idea:** Give the panel a profile and a set of agents, land the `link`
contract with every renderer, then register Git as a second use of the same
panel component.
**Steps:** 1. `ExplorerItem.link` in pi-surface, pi-git fills it → 2. render `link` in the dashboard, bb and the TUI → 3. `createPiPanel` takes a
profile and the agents to follow → 4. the change: register `pi-git`, Git pill,
Command Center item, README → 5. drop Git from the overview and clean up.
**What it makes easy:** every later Git action (open a worktree as a Paseo
workspace, act on a PR) lands in a panel that already follows a workspace.
**What it leaves behind:** lasting structure (a profile, a set of agents) that
only Git uses today.
**Cost:** M; concentrated in steps 2 and 3.
**Risk and reversibility:** each step is a separate PR that reverts alone;
the contract is optional, so older renderers ignore it.
**Value timing:** links in every renderer after step 2, before Git exists.
**Choose it when:** the appetite is to leave the area better (Answers 7).

### Option C: Thin slice, then widen

**Idea:** Ship the Git pill on the opened agent's views first with the
URL-only convention, then widen it to the workspace and move to the `link`
contract once the panel proves useful.
**Steps:** 1. `pi-git` panel + pill, URL-only fields in the panel → 2. profile
and agents → 3. the `link` contract and its renderers.
**What it makes easy:** feedback on the Git panel before the contract.
**What it leaves behind:** a throwaway link parser in the panel, replaced in
step 3.
**Cost:** M, with rework in step 3.
**Risk and reversibility:** low; each step reverts alone.
**Value timing:** earliest: the Git pill in step 1.
**Choose it when:** the workspace-wide grouping is uncertain and should be
tried on one agent first.

### Compare

|                             | A Baseline | B Seam first     | C Thin slice     |
| --------------------------- | ---------- | ---------------- | ---------------- |
| Total effort                | S          | M                | M (with rework)  |
| Effort before the Git pill  | S          | M                | S                |
| Links in dashboard, bb, TUI | no         | yes              | in step 3        |
| Workspace-wide Git          | no         | yes              | in step 2        |
| Reversibility               | one PR     | per step         | per step         |
| Lasting structure           | none       | profile + agents | profile + agents |

### Recommendation

**Option B.** It matches the goal brief as answered: Git across the
workspace's agents (Answer 5), one link field for every renderer (Answer 6),
and the appetite to leave the area better (Answer 7). It ships value before
the Git panel exists (links everywhere after step 2), and each step reverts on
its own. Option A would be right if Git were wanted for one agent only;
Option C if the grouping should be tried on one agent first.

## Answers

| #   | Question                                           | Recommended                                    | Answer                                                                                                       | Source                                                                          | Status   |
| --- | -------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------- |
| 1   | Which views make up the Git tab?                   | —                                              | `git.prs` and `git.worktrees`, already two explorer views                                                    | `extensions/pi-git/src/index.ts:430-456`                                        | resolved |
| 2   | Can a Paseo menu list an agent panel?              | —                                              | No. Only workspace-context panels are listed (new-tab launcher); agent panels open via a pill or `openPanel` | Paseo web bundle `useWorkspaceTabLaunchCatalog`; `paseo-pi/index.client.tsx:73` | resolved |
| 3   | Does Paseo expose PR or worktree data to a plugin? | —                                              | No forge or diff RPC in `PaseoApi`; `pi-git`'s views stay the source                                         | `@getpaseo/client/dist/index.d.ts:538-548`                                      | resolved |
| 4   | Which menu lists Overview and Git?                 | Paseo's new-tab launcher, via workspace panels | "Two composer pills"                                                                                         | user                                                                            | resolved |
| 5   | Whose pull requests and worktrees does Git show?   | All agents in the workspace                    | "All agents in the workspace"                                                                                | user                                                                            | resolved |
| 6   | How does a renderer learn an item's link?          | A `link` field on `ExplorerItem`               | "A link field on items"                                                                                      | user                                                                            | resolved |
| 7   | Appetite?                                          | Leave it better                                | "Leave it better"                                                                                            | user                                                                            | resolved |

Reconciling 4 and 5: a pill is per agent and the view is per workspace. The Git
panel is an agent panel (it opens from a pill, with that agent's `agentId` and
`workspaceId`), and it follows every Personal Pi agent of that `workspaceId`.
Paseo keys the tab by panel and agent, so the Git tab opened from two agents of
one workspace shows the same content in two tabs; accepted as the price of
getting a pill at all.

## Decision

**Option B: seam first, then the Git panel.** Chosen by the user on 2026-12-05
with the goal brief as answered in rows 4–7 of the Answers table.

## Roadmap

Branching: each step is one PR on a branch off `origin/main` (the checkout
this plan was written on, `dummy/test-pr`, carries an unrelated marker commit).
The first three steps touch `packages/pi-surface`, which runs every workspace's
tests in `npm run precommit`; budget for that.

### Make it easy

### 1. Give an explorer item a link

**Type:** contract
**Eases:** clickable links in every renderer (steps 2 and 3) and the Git
panel (step 5) _(the link input of the goal)_
**Does:** Adds `ExplorerItem.link?: { url: string; label: string }` to
`packages/pi-surface/src/model.ts:162-173`. `isExplorerItem` (`model.ts:390`)
accepts it only when `url` parses as `https:` and `label` is a non-empty
string, reusing the rule of `attentionRows` (`src/attention-rows.ts:69-76`,
lifted into one `isHttpsLink` helper both use); a bad link is dropped from the
item, not the item from the view. pi-git sets
`link: { url: pr.url, label: \`Open on ${host}\` }` on every pull request item
(`extensions/pi-git/src/view.ts:381-388`) and keeps the `URL`detail field.`paseo-pi/client/model.ts:50-55` copies the field and its parity test
(`client/model.test.ts:288-311`) stays green. pi-surface's README table row
(`README.md:71`) names the field and its https rule.
**Seam or contract:** `ExplorerItem.link`, as sketched under Inputs.
**Done when:** `pi-git`'s `/git:prs`items carry a link; a model test in
pi-surface accepts an https link and drops an`http:`one; the paseo-pi type
parity test passes unchanged in shape.
**Verification:**`npm run test:workspace -- pi-surface`, `-- pi-git`,
`-- paseo-pi`(host plugin: its own`npm test`), `npm run precommit`.
**Ships alone:** yes; every renderer ignores the field until step 2.
**Rollback:** revert the PR; no reader depends on the field yet.
**Depends on:** none · **Size:** S

### 2. Show an item's link in the dashboard and the TUI

**Type:** the change (for links)
**Eases:** the link contract of step 1 in the repository's own renderers
**Does:** `extensions/pi-dashboard/src/hub/page.ts`: `explorerItem`
(`:700-738`) adds an `Open <label>` anchor (`target="_blank"`,
`rel="noopener noreferrer"`, as `openLink` at `:835-841` does for attention
rows) to an item with a `link`. `packages/pi-ui/src/explorer.ts`: `ExplorerView`
copies `item.link` (`:87-88`); the detail header (`renderDetail`, `:285`)
shows `label — url` as text, so a terminal's URL detection makes it openable;
the row itself is unchanged.
**Seam or contract:** reads `ExplorerItem.link`.
**Done when:** the dashboard's pull request rows have an Open link that a
`page.test.ts` case finds; the TUI detail of a pull request shows its URL
under its title; every other item renders as before.
**Verification:** `npm run test:workspace -- pi-dashboard`, `-- pi-ui`,
`-- pi-git` (its view tests render through pi-ui); `npm run precommit`.
**Ships alone:** yes.
**Rollback:** revert.
**Depends on:** 1 · **Size:** S

### 3. Show an item's link in bb and the Paseo panel

**Type:** the change (for links)
**Eases:** the link contract in the host plugins; the Git panel's rows (step 5)
**Does:** `bb-plugin/ui/surface.tsx` and `ui/thread-context.tsx` read
`item.link` first and fall back to the URL-only field convention
(`thread-context.tsx:116-127`); `bb-plugin/test/app.test.tsx:748` still
expects `openUrl`. `paseo-pi/client/panel.tsx`: `ItemRow` (`:376-470`) shows
an `ExternalLink` (`@getpaseo/plugin/client/ui`, `href` and `accessibilityLabel`
from `item.link`, testID `personal-pi-link-<item id>`) beside the badge, kept
outside the row's `Pressable`; `ExplorerItem` in `paseo-pi/client/model.ts`
gains a `link` helper guard. No opener is injected: `ExternalLink` calls
`openExternalUrl` itself.
**Seam or contract:** reads `ExplorerItem.link`.
**Done when:** bb's Pi Git tab and context row open a PR from its link; the
Paseo panel's pull request rows show a link; the `paseo-screenshot` scenario
shows it.
**Verification:** bb-plugin `npm test` and its `typecheck`; paseo-pi
`npm run typecheck && npm test`; `.agents/skills/paseo-screenshot` run of
`scenarios/session.ts` extended with a pull request; `bb-shot.mjs --check`.
**Ships alone:** yes.
**Rollback:** revert.
**Depends on:** 1 · **Size:** S

### 4. Give the Pi panel a profile and a set of agents

**Type:** tidy (behaviour-preserving for the Pi panel)
**Eases:** the Git panel registration (step 5): it becomes a second call with
another profile and the workspace's agents
**Does:** In `paseo-pi/client/`: `createPiPanel` takes
`profile: { title: string; views: { include: readonly string[]; rank: readonly string[] } }`
and `agents: (props: PluginAgentPanelProps) => readonly PersonalPiAgent[]`.
`viewRows` (`model.ts:225`) filters and ranks by the profile instead of
`PANEL_ORDER`. `useLive` (`panel.tsx:127-131`) holds one `views.watch` per
agent of the set and keeps each session's last views (`AgentViews[]`, keyed
by session); the first page groups rows by session when more than one has
views. The tab state becomes `{ session: string | null, view: string | null }`
(`panel.tsx:66, 122`). `index.client.tsx:77-92` passes the overview profile
(every view, today's `PANEL_ORDER` order) and the one agent it opens from.
**Seam or contract:** two parameters; no new contract (one producer, one
consumer, one owner).
**Done when:** with one agent the Pi panel shows exactly what it shows today,
with the same order; `model.test.ts` covers a profile that includes only some
ids and a rank, and `applyViewsEvent` applied per session; a second agent's
views appear as their own group.
**Verification:** paseo-pi `npm run typecheck && npm test`; the Pi panel
scenario screenshot unchanged apart from the link of step 3.
**Ships alone:** yes.
**Rollback:** revert.
**Depends on:** 3 (its `ItemRow` change lands first, so this step moves no
link code) · **Size:** M

### The change

### 5. Register the Git panel

**Type:** the change
**Eases:** the split of the stated request
**Does:** `paseo-pi/index.client.tsx`: a second `addAgentPanel` with id
`pi-git`, title **Git**, icon `GitBranch`, `locations: ["explorer"]`, built
from `createPiPanel` with the profile
`{ include: ["git.prs", "git.worktrees"], rank: ["git.prs", "git.worktrees"] }`
and `agents` = every Personal Pi agent of `props.workspaceId` (from
`client/agents.ts`). A **Git** composer pill beside the Pi pill opens it with
`workspaceLayout(workspaceId).open({ panelId: "pi-git" }, { params: { agentId },
placement: { type: "explorer" } })`; a Command Center item **Open the Git
panel** joins **Open the Pi panel**. The Pi panel's title becomes **Pi
overview**; its pill keeps the label **Pi**. `paseo-pi/README.md`: "At a
glance" and "The Pi panel" describe both pills; a new image
`docs/images/paseo/git-panel.png` is generated with the `paseo-screenshot`
skill from a scenario with two Personal Pi agents and pull requests, and the
unreferenced `docs/images/paseo/pi-panel.png` is referenced from the Pi
panel section.
**Seam or contract:** the profile and agents of step 4; `ExplorerItem.link`.
**Done when:** two agents on Personal Pi in one workspace each show a **Pi**
and a **Git** pill; Git lists both sessions' pull requests and worktrees,
live; a pull request's link opens; the Pi panel still lists Git views until
step 6.
**Verification:** paseo-pi `npm run typecheck && npm test`; the skill's run
(`paseo-harness.mjs up --plugin paseo-pi`, agent on `personal-pi`,
`paseo-shot.mjs --expand --target pane`); `npm run precommit`.
**Ships alone:** yes, after 4.
**Rollback:** remove the registration, pill and Command Center item.
**Depends on:** 4 · **Size:** S

### 6. Take Git out of the overview

**Type:** the change
**Eases:** the overview's first page stays what its name says
**Does:** The Pi panel's profile in `index.client.tsx` excludes `git.prs` and
`git.worktrees`; `PANEL_ORDER` in `paseo-pi/client/model.ts:75-81` is deleted
(now two profiles spell their order). `paseo-pi/README.md`: the Pi panel's
first page no longer says "pull requests and worktrees".
**Done when:** the Pi panel lists todos, subagents, stash and other views,
never Git; Git lists only the two Git views; the counts in Paseo's context
meter still include Git.
**Verification:** paseo-pi `npm run typecheck && npm test` (a `model.test.ts`
case pins that the overview profile drops a `git.*` view); the Pi panel
screenshot regenerated.
**Ships alone:** yes.
**Rollback:** add the two ids back to the profile.
**Depends on:** 5 · **Size:** S

### Clean up

### 7. Record the Git panel

**Type:** cleanup
**Eases:** readers of the READMEs and this roadmap
**Does:** This roadmap's status becomes done; `paseo-pi/README.md` "What a
client calls" and the root README's "Who imports what" stay as they are (no
import changed). The `docs/images/paseo/pi-panel.png` reference added in
step 5 is checked to render.
**Done when:** no stale mention of "pull requests and worktrees" in the Pi
panel's description; the weekly changelog workflow picks up the commits.
**Verification:** `rg -n "pull requests and worktrees" paseo-pi/README.md`
returns only the Git panel's lines.
**Ships alone:** yes.
**Rollback:** none needed.
**Depends on:** 6 · **Size:** S

**Start with step 1**: it is safe to start today, ships alone, and nothing in
it depends on the Paseo plugin API.

## Open questions

- **Two owners for a merged worktree.** pi-git retires a worktree once its
  pull request merges (`extensions/pi-git/src/worktrees.ts`) and Paseo
  auto-archives a workspace it created after the merge
  (`autoArchiveAfterMerge`, Paseo config). Whether pi-git's retire ever
  removes a Paseo-owned worktree, or Paseo's archive leaves pi-git's state
  stale, was not examined. Not in this roadmap; a follow-up on its own.
- **The TUI's link.** Step 2 shows the URL as text in the detail; whether a
  terminal opens it is the terminal's doing. If a real hyperlink (OSC 8) is
  wanted in `pi-ui`, that is a second contract (a theme option) and not
  planned here.
- **A stopped agent's views.** Step 4 keeps the last views of an agent whose
  `views.watch` ended. Whether Paseo's provider re-sends them on its own when
  the agent is reopened (`paseo-pi/server/views.ts`) was not read.
- **One Git tab per agent opened from.** Paseo keys the tab by panel and
  agent, so Git opened from two agents of a workspace is two tabs with the
  same content. Accepted in the goal brief; a Paseo-side change would be
  needed to share it.
- **Paseo's own git data beside pi-git's.** The plugin API has no forge or
  diff RPC, so the Git panel cannot show Paseo's Pull request panel's data
  for a worktree's checkout. If a later Paseo exposes it, the profile could
  include a Paseo section; nothing here blocks that.
