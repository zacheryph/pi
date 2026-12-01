# An Attention page you can read

Status: done · Updated: 2026-12-01

Option B of the Attention page concepts: an inbox list beside a reading pane.
The concept page with all four mockups is a private artifact owned by the
repository owner: <https://claude.ai/artifact/1Vr79LXYVkDbBWy5yvnSJa>.

## Goal brief

**Stated request:** Build option B for bb's Attention page: a list of every
item with a two-line preview, and a reading pane that shows the selected item
in full (the agent's whole ask, its context and history) with the reply box
docked under it. It must cover PR review requests and tasks waiting on you.

**True goal:** When an agent needs you, you can read exactly what it asked and
answer it from the Attention page, without opening the thread to find out what
the one-line row meant.

**Consumers:** A person in bb's Attention page. The thread context card, the
navigation badge, the dashboard and the terminal overlay (`pi-attention`) read
the same rows and must keep working unchanged.

**Success criteria:**

- A task waiting on you shows its whole waiting message with its line breaks,
  its description, and its recent activity, and stays fully visible while you
  type the reply.
- A PR review request shows the PR's title, branch, head, status as last
  observed, and the agent's whole note on what to look at.
- A blocking questionnaire shows every question and its options.
- At bb's narrow panel width the page still works: the list, then the pane in
  its place with a way back.
- The context card, badge, dashboard and terminal overlay render as before.

**Non-goals:** New producers or categories. Changing the dashboard or terminal
overlay to show the new detail. Fetching anything from GitHub in bb. Concepts
C and D.

**Constraints:** `AGENTS.md` runtime rules (views and actions through
pi-surface, packages never import extensions, bb-plugin reaches only
`pi-surface`). A view stays under `MAX_VIEW_BYTES` (256 KiB,
`packages/pi-surface/src/bytes.ts:7`). New fields on the attention contract are
optional so older producers and consumers keep working.

**Open to change:** `bb-plugin/` (Attention UI, contract, server),
`packages/pi-surface` attention types and rows, the `pi-todo` and `pi-git`
attention producers, the `git_pr_request_review` reason limit. / **Off limits:**
bb core and the plugin SDK (not in this repository); Pi core.

**Appetite:** set by the option chosen in phase 4 (see Decision).

**Facts established from the repo:**

- The page clips title and reason to one line with `truncate`, and the action
  buttons sit beside the text (`bb-plugin/ui/attention.tsx:252-330`).
- pi-todo collapses the waiting message's whitespace and clips it at 500
  characters (`extensions/pi-todo/src/attention.ts:77-81`); the message itself
  may be 2,000 (`extensions/pi-todo/src/activity.ts:15`). The task description
  is never sent.
- pi-git's review title is `Review owner/repo#n`; the PR title appears only
  when the agent gave no reason, and the reason is capped at 200
  (`extensions/pi-git/src/attention.ts:83,226-245`).
- A blocking row carries only the questionnaire title and a count
  (`packages/pi-surface/src/attention-rows.ts:99-115`); the questions are in
  the same snapshot's `ask.questions` form view.

## Answers

| #   | Question                                                          | Recommended                                                | Answer                                                                                                    | Source                                                                                   | Status   |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------- |
| 1   | Answer blocking questionnaires in the pane?                       | Yes: reuse bb-plugin's questionnaire form                  | Answer in the pane                                                                                        | user                                                                                     | resolved |
| 2   | What does the pane show once a thread's Pi stopped?               | The full ask, kept in the item; history only while Pi runs | The full ask, no history                                                                                  | user                                                                                     | resolved |
| 3   | Narrow widths?                                                    | List, then the pane in its place with Back                 | List, then pane with Back                                                                                 | user                                                                                     | resolved |
| 4   | Keyboard shortcuts?                                               | Yes, as a separate last step                               | No shortcuts                                                                                              | user                                                                                     | resolved |
| 5   | Do the questions reach bb with their options and a submit action? | —                                                          | Yes: the `ask.questions` form view has every question, option, `submit` and `cancel`                      | `packages/pi-surface/src/form.ts:38-68`                                                  | resolved |
| 6   | Is there a way to load an item's detail only when it opens?       | —                                                          | Yes: explorer views' `loadDetail`, resolved through the session's actions; bb already runs it             | `packages/pi-surface/src/model.ts:210-214`, `bb-plugin/ui/surface.tsx:495-510`           | resolved |
| 7   | Does pi-todo already build a task's full detail?                  | —                                                          | Yes: `todo.inspect` returns description, dependencies, links and activity with each message's line breaks | `extensions/pi-todo/src/surface.ts:35-48`, `extensions/pi-todo/src/ui/render.ts:174-215` | resolved |

## Inputs

Two contracts already exist that fit: `DetailContent` (headings, fields, text
with line breaks kept, bullets, preformatted lines; `model.ts:86-101`), which
bb draws with `DetailView` (`bb-plugin/ui/surface.tsx:198`), and explorer's
`loadDetail` action reference. Option B reuses both on attention items instead
of inventing a shape.

| Input                                                     | Consumer                  | Today's source                                                                                      | Producer / owner                        | Problem                          | Recommended supply                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The agent's whole ask (waiting message, review note)      | Pane, also after Pi stops | `reason`, one line, clipped (todo 500, git 200)                                                     | pi-todo, pi-git                         | Line breaks removed, text cut    | New optional inline `detail: DetailContent` on `AttentionItem`, bounded by a new `MAX_ATTENTION_DETAIL` (4,000 characters across blocks). Kept when settled. `reason` stays the one-line summary the card, dashboard and terminal read.                                         |
| A task's context: description, dependencies, activity     | Pane, while Pi runs       | Missing on the item; `todo.inspect` builds it                                                       | pi-todo                                 | Not linked from the item         | New optional `loadDetail: ActionRef` on `AttentionItem`, same meaning as explorer's: bb dispatches it on open and draws the blocks. pi-todo points it at `todo.inspect { id: key }`. Settling drops it.                                                                         |
| PR facts: title, branch, head, status, when observed      | Pane                      | `git.prs` explorer detail (`extensions/pi-git/src/view.ts:273`); only the title leaks into `reason` | pi-git                                  | Not on the attention item        | pi-git puts them in the item's inline `detail` as a `fields` block, with the agent's note as a text block. Small, so inline; works after Pi stops.                                                                                                                              |
| The agent's note on a review, in full                     | Pane                      | `git_pr_request_review` `reason`, at most 200                                                       | pi-git (tool contract)                  | Too short to say what to look at | Raise `MAX_REQUEST_REASON` (`extensions/pi-git/src/attention.ts:83`) to 2,000 and say in the tool description that it is shown to the reviewer. Old entries stay valid.                                                                                                         |
| A questionnaire's questions, options, `submit`, `cancel`  | Pane, blocking rows       | `ask.questions` form view in the same snapshot                                                      | pi-ask (producer), bb-plugin (consumer) | Row carries only title and count | Join inside bb-plugin: the pane reads the thread's snapshot and finds the questionnaire whose `id` is the row's `itemId` (`openQuestionnaires`, `bb-plugin/views.ts:88`). One consumer, one owner: no contract change. Submit and cancel go through the existing `request` RPC. |
| Which row is selected                                     | List and pane             | —                                                                                                   | bb-plugin                               | —                                | Component state keyed by `threadId/key` (already the row key, `attention.tsx:364`). When the selected row goes away, select the next one.                                                                                                                                       |
| Panel width                                               | Layout                    | —                                                                                                   | bb (host)                               | No width signal in the plugin    | Measure the page's own container with a `ResizeObserver` hook in bb-plugin; under the threshold, show list or pane.                                                                                                                                                             |
| Whether a row can take a reply, dismissal, or load detail | List and pane             | `canReply`, `dismissible` inline in `AttentionItem` (`attention.tsx:142-143,236-239`)               | bb-plugin                               | Logic tied to one component      | Pure functions over `ThreadAttentionRow`, shared by list and pane.                                                                                                                                                                                                              |

**Contract sketch: attention item detail** (`packages/pi-surface/src/attention.ts`)

- `detail?: DetailContent`: what the item asks of the user, in full. Plain
  untrusted text; the renderer owns styling. At most `MAX_ATTENTION_DETAIL`
  characters across all blocks. Survives settling.
- `loadDetail?: ActionRef`: dispatched with its arguments as given when the item
  opens; resolves to `DetailContent` shown after the inline `detail`. Dropped
  by settling, like `open`, `dismiss` and `reply`.
- Absent: consumers show `reason`, as today. Malformed: the item fails
  `isAttentionItem` and the view's model is rejected, as for any bad field.
- `attentionRows` copies both onto `AttentionRow` and stays self-contained
  (`attention-rows.ts:7-10`).
- Retrofit: pi-todo (step 7), pi-git (step 8). Other consumers ignore the
  fields.

## What exists

**Prior art:**

- `DetailContent` and `DetailView`: the block format and bb's renderer for it,
  with loading and error states for `loadDetail` (`bb-plugin/ui/surface.tsx:336-345,495-510`).
- `QuestionnaireForm` (`bb-plugin/ui/questionnaire.tsx:31`): every question,
  options and free text, already used for bb's composer form.
- `todo.inspect` and `todoTaskDetail`: a task's full detail as blocks.
- `prDetail` (`extensions/pi-git/src/view.ts:273`): a PR's facts as blocks.
- RPCs `reply`, `dismiss`, `request`, `snapshot` (`bb-plugin/contract.ts:120-170`);
  nothing new is needed on the server.
- Tests: `bb-plugin/test/app.test.tsx:888-1100` covers the page (grouping,
  saved rows, reply, refusal, badge); scenarios `test/scenarios/todo-reply.test.ts`
  and `review-request.test.ts` cover the producers end to end.

**Conventions to follow:** optional fields with `is*` guards and `MAX_*` bounds
in pi-surface; settling strips action references by name; `attentionRows` has
no run-time imports; bb card content uses bb's 12px inset and is checked with
`bb-shot.mjs --expand --check`; README images come from the screenshot skills.

**Friction:**

| Friction                                                                                                                                              | Evidence                                     | Blocks                                                                                                   | Fix cost | Verdict                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------ |
| One 529-line module holds the badge, the context card section, the list, the row, the reply box and the page                                          | `bb-plugin/ui/attention.tsx`                 | The pane reuses the reply box, row rules and meta line; the list and pane are new components beside them | S        | Fix first (step 1)                               |
| Reply and dismiss rules live inside the row component                                                                                                 | `attention.tsx:142-143,236-239`              | List and pane both need them                                                                             | S        | Fix first (step 1)                               |
| Attention items have no detail field                                                                                                                  | `packages/pi-surface/src/attention.ts:45-80` | The whole ask, task context, PR facts                                                                    | S        | Fix first (step 5)                               |
| Settling strips attention actions by name                                                                                                             | `packages/pi-surface/src/settle.ts:126-127`  | A new `loadDetail` would survive into saved rows and be offered with no Pi                               | S        | Fix with step 5                                  |
| `DetailContent` has no size bound of its own                                                                                                          | `packages/pi-surface/src/model.ts:322-324`   | A view stays under 256 KiB                                                                               | S        | Fix with step 5 (count characters for attention) |
| Review note capped at 200                                                                                                                             | `extensions/pi-git/src/attention.ts:83`      | The agent's note in full                                                                                 | S        | Fix in step 8                                    |
| The page is centred at `max-w-3xl`                                                                                                                    | `attention.tsx:520`                          | Two columns need the panel's width                                                                       | S        | Change in step 3                                 |
| No width signal; whether bb's Tailwind build supports container queries is unknown                                                                    | —                                            | Narrow layout                                                                                            | —        | Work around: `ResizeObserver` hook               |
| Turning a form answer into its `submit` or `cancel` request is private to the server-side question bridge, in a module that imports the session layer | `bb-plugin/questions.ts:128-142`             | Answering in the pane would copy it                                                                      | S        | Fix first (step 3)                               |

**Noticed, not doing:**

- The context card, dashboard and terminal overlay still show the one-line
  `reason`; they could show `detail` later.
- A review's title stays `Review owner/repo#n` everywhere; the pane shows the
  PR title from `detail`.
- A stopped Pi's saved snapshot drops form views when it settles, so a blocking
  questionnaire row from a stopped Pi never reaches the page. The read-only
  "stopped" questionnaire state exists only in tests; the reconnecting case is
  real.
- The pane's cache of loaded details is not evicted while the page stays open.
  The entries are small, so eviction was judged not worth it.
- A pi-subagent test (`extensions/pi-subagent/test/restore-sdk.test.ts`, "does
  not hold the parent's startup past the bound") timed out once in CI at its
  15 s wait on an unrelated PR and passed on re-run.

**Not examined:**

- bb's real panel widths and how the Attention page sits in them: checked with
  `bb-screenshot` during step 3, not now.
- Whether answering in the pane leaves bb's composer form open for a moment:
  `QuestionBridge.sync` aborts a raised form when its questionnaire goes
  (`bb-plugin/questions.ts:60-75`), but not run end to end; step 4 verifies it.

## Options

### Option 1: Baseline, bb-plugin only

**Idea:** Build the list and pane over the rows as they are. The pane shows the
unclipped `reason`; for todo rows bb calls `todo.inspect` itself by recognising
`todo.attention`; questionnaires come from the snapshot.
**Steps:** 1. split `attention.tsx` → 2. list and pane → 3. questions in the
pane → 4. bb calls `todo.inspect` for `todo.attention` rows.
**What it makes easy:** Nothing beyond this page.
**What it leaves behind:** bb-plugin knows pi-todo's view and action ids.
Waiting messages still lose their line breaks and stop at 500; PR facts and
the full review note never reach bb; a stopped session shows the clipped line.
Fails three success criteria.
**Cost:** S. **Risk:** low, one workspace. **Value timing:** at step 2.
**Choose it when:** the pane matters more than what it shows.

### Option 2: Seam first

**Idea:** Add `detail` and `loadDetail` to attention items, retrofit pi-todo and
pi-git, then build the page against the contract.
**Steps:** 1. split `attention.tsx` → 2. contract → 3. pi-todo → 4. pi-git → 5. list and pane rendering detail → 6. questions in the pane → 7. docs.
**What it makes easy:** Any producer can say more without a bb change; the
dashboard and terminal can adopt `detail` later.
**What it leaves behind:** The contract fields, used by two producers.
**Cost:** M, spread over pi-surface, two extensions and bb-plugin.
**Risk:** low; every field is optional and each step reverts alone.
**Value timing:** nothing visible until step 5.
**Choose it when:** you want the data right before anyone looks at a new page.

### Option 3: Thin slice, then the seam

**Idea:** Ship the list and pane on today's data first, with questions answered
in place, so the layout gets used and checked in real bb early. Then add the
contract fields, and each producer lights up the pane as it lands.
**Steps:** 1. split `attention.tsx` → 2. pure row rules and width hook → 3. list and pane → 4. questions in the pane → 5. contract → 6. pane draws
detail → 7. pi-todo → 8. pi-git → 9. docs, screenshots, remove the old list.
**What it makes easy:** Same end state as option 2.
**What it leaves behind:** Same as option 2.
**Cost:** M, the same work as option 2 in a different order.
**Risk:** low. Step 3 briefly shows the one-line `reason` in a large pane
(unclipped, so already better than today) until steps 6–8.
**Value timing:** at step 3, then again at steps 4, 7 and 8.

### Comparison

|                           | 1. Baseline          | 2. Seam first                          | 3. Thin slice, then seam |
| ------------------------- | -------------------- | -------------------------------------- | ------------------------ |
| Meets success criteria    | No (3 of 5 missed)   | Yes                                    | Yes                      |
| Total effort              | S                    | M                                      | M                        |
| Effort before first value | S                    | M                                      | S                        |
| Coupling left behind      | bb knows pi-todo ids | None                                   | None                     |
| Workspaces touched        | bb-plugin            | pi-surface, pi-todo, pi-git, bb-plugin | same as 2                |
| Layout checked in real bb | Early                | Late                                   | Early                    |

**Recommendation: option 3.** The goal is reading the whole ask, which needs
the data changes, so the baseline is not enough. Between 2 and 3 the work is
the same; 3 puts a usable page in front of you after three small steps and
lets you correct the layout before the data work builds on it. I would switch
to option 2 if you would rather not see the pane until the full text is in it.

## Decision

Option 3, thin slice then the seam. Chosen by the user on 2026-12-01, with
answers 1–4: answer questionnaires in the pane, keep the full ask for a stopped
Pi, list then pane at narrow widths, no keyboard shortcuts (⌘↵ in the reply box
stays as it is).

## Roadmap

Start with step 1; it is safe to start today and ships alone. Steps 1–4 touch
only `bb-plugin/`; steps 5–8 touch pi-surface and the two producers.

### Make it easy

### 1. Split the Attention UI into modules with shared row rules

**Type:** tidy (behavior-preserving)
**Eases:** steps 2 and 4, which add a list and a pane beside the existing parts
**Does:** Splits `bb-plugin/ui/attention.tsx` into: `attention.tsx` (the
`useAttention` hooks, badge, context card section, `AttentionPage`),
`attention-rules.ts` (pure `canReply`, `canDismiss`, category icon, name and
label, `meta`), `attention-reply.tsx` (`ReplyBox`) and `attention-list.tsx`
(today's list, group and row). Exports used by `app.tsx` and `ui/gallery.tsx`
keep their names.
**Done when:** The page, card and badge render exactly as before; no test
changes except imports.
**Verification:** `npm run precommit` (bb-plugin typecheck and tests,
`app.test.tsx:888-1100` unchanged); unit tests for the rules in
`attention-rules.ts`.
**Ships alone:** yes · **Rollback:** revert the commit
**Depends on:** — · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/289 · 659eb99 · 2026-12-01

### The change, first slice

### 2. Show the Attention page as a list beside a reading pane

**Type:** the change
**Does:** New `attention-inbox.tsx` (filter chips, then rows with a state dot,
title, two-line preview of `reason`, session and age; stale rows under a folded
"Stale" divider) and `attention-pane.tsx` (category, session, age and state;
the title; the `reason` wrapped in full; actions: open link, open thread,
dismiss; `ReplyBox` docked at the bottom when the row takes a reply; blocking
rows offer "Answer in thread" until step 4). A `usePanelWidth` hook measures the
page with `ResizeObserver`: at 720px and wider list and pane sit side by side
with the first row selected; narrower, the list shows and a row opens the pane
in its place with Back. Selection is keyed by `threadId/key`; when the selected
row goes (a reply sent, a dismissal), the next row in order is selected. The
page drops `max-w-3xl`. The old list from step 1 is deleted once nothing uses
it.
**Done when:** A long reason reads in full in the pane while the reply box is
open; at narrow width, list → pane → Back works; the selection moves on after a
reply.
**Verification:** Rewrite the Attention tests in `bb-plugin/test/app.test.tsx`
for the new structure (grouping, saved rows offer no reply, refusal keeps the
draft, selection moves on, narrow mode with a stubbed `ResizeObserver`).
`bb-screenshot` of the page at a wide and a narrow viewport; check the 720px
threshold against bb's real panel.
**Ships alone:** yes · **Rollback:** revert; step 1's list comes back
**Depends on:** 1 · **Size:** M
**Landed:** https://github.com/zacheryph/pi/pull/292 · d77273d · 2026-12-01

### 3. Share the form answer request between server and page

**Type:** tidy (behavior-preserving)
**Eases:** step 4, which submits a questionnaire from the pane
**Does:** Moves `requestFor` and `readAnswer` from `bb-plugin/questions.ts`
into a module with no session imports (next to `openQuestionnaires` in
`bb-plugin/views.ts`, or a new `form-request.ts`); `questions.ts` imports them.
**Done when:** The question bridge behaves as before.
**Verification:** `bb-plugin/test/server.test.ts` passes unchanged; move the
helpers' tests if any.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** — · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/288 · cb36b70 · 2026-12-01

### 4. Answer questionnaires in the reading pane

**Type:** the change
**Does:** For a blocking row, the pane reads the thread's snapshot (the
`snapshot` RPC query), finds the questionnaire whose `id` is the row's
`itemId`, and renders `QuestionnaireForm` from `ui/questionnaire.tsx`. Submit
and Decline build the request with step 3's helper and send it through the
`request` RPC. A row from a stopped or reconnecting Pi shows the questions
read-only. A `waiting` row with no questionnaire keeps "Open thread".
**Done when:** Answering in the pane resumes the agent, and the form bb raised
in the thread's composer closes on its own.
**Verification:** App test with the fixture questionnaire: submit sends the
questionnaire's `submit` action with the answer. End to end with
`bb-screenshot` and a fake model that asks: answer on the Attention page, then
open the thread and see no form left (`QuestionBridge.sync` aborts it,
`bb-plugin/questions.ts:60-75`).
**Ships alone:** yes · **Rollback:** revert; blocking rows go back to "Answer in thread"
**Depends on:** 2, 3 · **Size:** M
**Landed:** https://github.com/zacheryph/pi/pull/294 · f272699 · 2026-12-01

### Make it easy, the seam

### 5. Let attention items carry their full detail

**Type:** contract
**Eases:** steps 6, 7 and 8, which draw and produce the detail
**Does:** In `packages/pi-surface/src/attention.ts` adds optional `detail:
DetailContent` and `loadDetail: ActionRef` to `AttentionItem`, a
`MAX_ATTENTION_DETAIL` of 4,000 characters counted across blocks, and their
checks in `isAttentionItem`. `attention-rows.ts` copies both onto `AttentionRow`
without run-time imports. `settle.ts` drops `loadDetail` with the other action
references. The pi-surface README documents the fields.
**Seam or contract:** the contract sketch under Inputs. Retrofit: pi-todo
(step 7), pi-git (step 8).
**Done when:** A valid item with either field passes; an oversized or malformed
one fails; settling keeps `detail` and drops `loadDetail`; the dashboard and
terminal overlay render as before.
**Verification:** `packages/pi-surface/test/attention.test.ts`,
`attention-rows.test.ts`, settle tests; `npm run precommit` runs every
workspace's tests after a `packages/` change, including the dashboard's
embedded `attentionRows`.
**Ships alone:** yes (no producer sets the fields yet)
**Rollback:** revert; no producer depends on it until step 7
**Depends on:** — · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/290 · 61a686f · 2026-12-01

### The change, widened

### 6. Draw an item's detail in the reading pane

**Type:** the change
**Does:** The pane shows the inline `detail` with `DetailView`
(`bb-plugin/ui/surface.tsx:198`) in place of the `reason` paragraph. When the
row has `loadDetail` and its Pi is live, the pane sends it through the
`request` RPC on selection and shows the blocks below, with loading and error
states, cached by row key and revision. The fixture (`bb-plugin/fixture.ts`)
gains a task with a multi-line `detail` and `loadDetail`, and a review with
`fields`.
**Done when:** The fixture's items show their detail; a saved row shows inline
detail and no loading.
**Verification:** App tests for inline, loaded, failed and saved; a
`bb-screenshot` of the fixture.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 2, 5 · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/295 · bca6b9b · 2026-12-01

### 7. Send a waiting task's whole message and its history

**Type:** the change
**Does:** `todoAttentionModel` (`extensions/pi-todo/src/attention.ts:73`) sets
`detail` to the waiting message as one text block with its line breaks
(sanitised, at most `MAX_TASK_MESSAGE_LENGTH` = 2,000) and `loadDetail` to
`todo.inspect { id: <key> }`, which already returns the description,
dependencies, links and activity. `reason` stays the one-line summary.
**Done when:** A waiting task in bb shows its message with line breaks; with Pi
running, its description and activity load below; after Pi stops, the message
still shows.
**Verification:** `extensions/pi-todo/test/waiting.test.ts`; extend
`test/scenarios/todo-reply.test.ts` to check the item's `detail` keeps line
breaks and its `loadDetail` resolves to blocks.
**Ships alone:** yes · **Rollback:** revert; the pane falls back to `reason`
**Depends on:** 5 (6 to see it in bb) · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/291 · 74c7c6d · 2026-12-01

### 8. Describe a review request's pull request in full

**Type:** the change
**Does:** In `extensions/pi-git/src/attention.ts`, raises `MAX_REQUEST_REASON`
from 200 to 2,000 and says in `git_pr_request_review`'s `reason` description
that the reviewer reads it. `reviewItem` sets `detail` to a `fields` block
(Title, Branch, Head, Status from `describePr` in `prs.ts:261`, Observed) and,
when the agent gave one, a "What to look at" heading with the note as text.
Title and `reason` stay as they are.
**Done when:** A review in bb shows the PR title, branch, head and status, and
the agent's whole note; entries written with the old limit still load.
**Verification:** `extensions/pi-git/test/attention.test.ts` (detail, the new
limit, an old entry); extend `test/scenarios/review-request.test.ts`.
**Ships alone:** yes · **Rollback:** revert; entries with long reasons fail the
old check and are skipped, so revert only before agents write them
**Depends on:** 5 (6 to see it in bb) · **Size:** S
**Landed:** https://github.com/zacheryph/pi/pull/293 · 7b5756c · 2026-12-01

### Clean up

### 9. Update the docs and images for the new page

**Type:** cleanup
**Does:** Rewrites the Attention page section of `bb-plugin/README.md` and any
root `README.md` row that describes it; adds the new components to the gallery
(`bb-plugin/ui/gallery.tsx`) if they have states the page cannot show;
regenerates `docs/images/bb/attention-page.png` with `bb-screenshot`.
Changelogs are left to the weekly workflow.
**Done when:** The README and image show the list and pane.
**Verification:** Look at the image; `npm run precommit`.
**Ships alone:** yes · **Rollback:** revert
**Depends on:** 2–8 · **Size:** S
**Landed:** this pull request · 2026-12-01

## Open questions

None remain. What was found while working:

- The 720px threshold was checked in real bb: a 1024px window gives a 704px
  page (narrow, list then pane), a 1280px window a 960px page (side by side).
  The user confirmed 720px.
- Answering in the pane closed the composer's form 437 ms after Send in an end
  to end run, and no form was left after a reload.
- Step 8 landed, so the 2,000-character review note limit is live; reverting
  it now would drop review requests with longer notes.
