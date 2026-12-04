# Ideas for Paseo

Status: in progress · Updated: 2026-12-04

## Goal brief

**Stated request:** Branch off `codex/paseo-pi-finish`, use `/make-it-easy`
for `paseo-ideas` similar to `bb-ideas`, and store state on the server.

**True goal:** Capture thoughts without losing ongoing work, find them later,
and turn each into a Paseo agent after editing its prompt, with durable state
available across clients and restarts.

**Consumers:** Paseo desktop, web and mobile clients.

**Proposed success criteria:** Capture with and without workspace context;
Not Started, Started and Archived lists; archive/restore; editable launch;
open the resulting agent; safe concurrent launch and restart recovery;
saved ideas and recoverable drafts persist on the server. Transient focus,
open overlays and rendered query data may remain in client memory.

**Non-goals proposed:** Retire bb, change Pi providers, import old bb data,
or modify Paseo itself.

**Constraints:** Implementation starts from `origin/main` at `d11ef28`, as
requested by the user after the Paseo foundation merged. The researched base was
`6a2ddce1f91dd3d37a38d25177e91c135de5f5a0` from `codex/paseo-pi-finish`.
Server-owned durable state; existing host-plugin boundaries and checks.

**Open to change:** New `paseo-ideas/`, plugin tooling and docs; keep bb-ideas unchanged under the selected standalone strategy.

**Appetite:** Focused server-first preparation; standalone Paseo plugin and native launch form, selected by the user.

**Facts:** `bb-ideas/README.md` describes server SQLite persistence, a launch
claim/recovery flow and browser-owned per-idea drafts. `scripts/host-plugins.mjs`
registers host plugins as separate packages. `paseo-pi/package.json` pins the
Paseo SDK at 0.18.2.

## Answers

| #   | Question                                | Recommended                           | Answer                        | Source                     | Status   |
| --- | --------------------------------------- | ------------------------------------- | ----------------------------- | -------------------------- | -------- |
| 1   | Base branch?                            | —                                     | main for implementation       | user follow-up, 2026-12-03 | resolved |
| 2   | Where should durable state live?        | —                                     | Server, not client            | user                       | resolved |
| 3   | Scope and permission to share bb logic? | Standalone workflow and server drafts | Standalone; keep bb unchanged | user strategy selection    | resolved |

## Inputs

| Input                         | Consumer                  | Source / owner                                | Recommended supply and tradeoff                                                                                                                                                              |
| ----------------------------- | ------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture placement             | Capture form              | Paseo current navigation / selected workspace | Pass explicit context from the host callback; global capture has none. Do not infer from a remembered agent.                                                                                 |
| Saved idea and archive state  | Lists, launch coordinator | Plugin server                                 | Versioned records under `$PASEO_HOME/plugin-data/ideas/` with serialized mutations and atomic replacement, following the existing server file convention. Keeps authority off devices.       |
| Edited launch draft           | Launch form               | User edits, plugin server                     | Per-idea server draft with revision-checked writes; client holds only current editing buffer. Conflicting saves must preserve edits and offer reload/reapply.                                |
| Workspace / working directory | Launch coordinator        | Paseo workspace API                           | Preserve project preference separately from workspace identity; resolve current host workspace at launch; missing workspace requires an explicit selection. bb project ids are not portable. |
| Provider, model and options   | Launch form / coordinator | Paseo provider capabilities                   | Use supported host APIs and validate selections server-side; do not hardcode Personal Pi.                                                                                                    |
| Launch identity and outcome   | Recovery                  | Plugin server and Paseo agents.create         | Persist a stable agent id, idempotency key and launch request before calling Paseo. Retry the same operation, never allocate another identity on an ambiguous failure.                       |
| Agent archive/delete state    | Idea lifecycle            | Paseo agent events and lookup                 | Reconcile events plus known linked ids on restart. Do not scan a bounded newest-agents window.                                                                                               |
| Live changes                  | Every client              | Server mutations                              | Validated RPC plus subscription snapshots/revisions; reconnect resynchronizes from server.                                                                                                   |
| Package discovery             | Install/check tooling     | scripts/host-plugins.mjs                      | Register a separate Paseo package, with no Pi dependency.                                                                                                                                    |

These are proposed contracts, not implemented APIs. A repository and launch adapter
are warranted because storage/host behavior must be tested independently of the
React Native client. No generic cross-host framework is required.

## What exists

**Prior art:** bb-ideas supplies the behavior, SQL state machine and useful race/restart
cases. Its DOM/Radix components and bb composer cannot be used as Paseo UI.
Paseo-pi demonstrates a sidebar screen, Command Center entries, validated RPC,
subscriptions and cleanup (`paseo-pi/index.client.tsx:59`, `:212`,
`shared/attention-rpc.ts:55`). Host plugin checks come from
`scripts/precommit.mjs:91` and the registry.

| Friction                              | Evidence                                        | Blocks                                     | Cost | Verdict                                                                                                      |
| ------------------------------------- | ----------------------------------------------- | ------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------ |
| bb's storage API is a host type       | bb-ideas/store.ts:78                            | Sharing SQL directly                       | S–M  | Work around: reproduce semantics behind a Paseo repository; extract only if it shrinks both implementations. |
| Browser-owned launch drafts           | bb-ideas/ui/start-idea.tsx:17,107; README.md:52 | Server state requirement                   | M    | Fix first: draft persistence/revisions before launch UI.                                                     |
| bb recovery scans only recent threads | bb-ideas/server.ts:32,54,140                    | Reliable recovery after uncertain creation | M    | Fix first: durable identity and idempotency in launch coordinator.                                           |
| bb-only embedded composer             | bb-ideas/ui/start-idea.tsx:107                  | Native editable launch                     | M    | Work around: use a Paseo-native form if the public SDK cannot embed its new-agent composer.                  |
| Paseo package not registered          | scripts/host-plugins.mjs:20                     | Dependency/test discovery                  | S    | Fix first when adding package.                                                                               |

**Safety net:** Carry over restart persistence, simultaneous launch, lost response,
uncertain launch, archive/delete and separate-draft cases from
`bb-ideas/test/server.test.ts:189,221,245,254,340,422,433` and
`test/app.test.tsx:450,462,485`. Add draft revision conflicts, two clients,
server restart and mobile form checks.

**SDK findings (read from published 0.18.2 packages, not runtime-tested):**

- The server context has no storage/database API
  (`@getpaseo/plugin/dist/server/contracts.d.ts:38`). Use the repository's server
  data convention (`paseo-pi/server/attention-files.ts:18,50`), with explicit
  schema versioning, serialized read/modify/write and atomic replacement.
- `@getpaseo/client/dist/index.d.ts:192` exposes `agentId`, `idempotencyKey`
  and metadata on creation. `dist/creation/index.js:45` can strip the key for
  older hosts. Verify the actual supported daemon path; declarations alone
  cannot establish restart-safe duplicate suppression.
- Projects and workspaces are distinct (`dist/index.d.ts:107–165`). Capture
  may hold a project preference; launch needs a concrete workspace or explicit
  creation source. This choice needs UI agreement before implementation.
- Screens, Command Center items and native modals/inputs are exported
  (`@getpaseo/plugin/dist/client/contracts.d.ts:198`, `ui.d.ts:5,42,51`). No
  shortcut-registration API or embeddable new-agent composer appears in these
  exports. Existing-agent composer handles are not a new-agent composer
  (`dist/client/composer.d.ts:23,79`). Exact shortcut/composer parity is unverified.
- Server hooks cover agent creation/archive and workspace archive
  (`dist/server/lifecycle.d.ts:177–191`), but no agent-delete hook. Reconcile
  linked agent disappearance by explicit lookup; do not rely solely on events.

**History:** The base roadmap explicitly deferred Ideas
(`docs/roadmaps/2026-12-02-paseo-pi.md`, Answers row 3); this is new work on
a separate branch, keeping the existing integrations.

**Noticed, not doing:** bb's bounded recovery and browser drafts remain existing
behavior unless a selected shared-core strategy explicitly changes them.

**Not examined:** A running Ideas UI (not implemented) and third-party provider
execution. Step 1 now runtime-checks daemon idempotency and workspace placement;
see its evidence below.

## Options

### A. Direct Paseo plugin (least-preparation baseline)

Port the behavior into an independent `paseo-ideas/`, adding storage, launch and
UI together. bb stays unchanged. Smallest initial preparation, but launch
recovery and server drafts are easy to bury in screen handlers. Medium total
cost; first value arrives with the complete feature. Revert the new plugin to
back out. Choose when a one-off port matters more than independent verification.

### B. Prove server persistence and launch first (recommended)

1. Verify Paseo creation, workspace placement and server file persistence in an isolated
   spike using a stable agent id/idempotency key, including lost responses and
   restart. Confirm the supported launch form controls.
2. Add the separate plugin package and a small server repository for ideas,
   revisioned drafts and durable launch attempts, with restart/race tests.
3. Add a launch coordinator and validated RPC/subscriptions; prove exactly one
   linked agent after concurrent submissions and uncertain outcomes.
4. Add native capture, lists, archive/restore and an editable launch form using
   those APIs; verify desktop, phone, reconnect and two-client behavior.

This makes the UI consume already-tested operations. bb stays unchanged.
Medium total cost and slightly later first user-visible value; intermediate
steps remove risk but do not deliver the complete workflow. Revert new plugin
registration/code to back out; retain data for retries. Choose when server
state and reliable launch are the primary constraints, as requested here.

### C. Extract a shared ideas core, then adapt both hosts

Characterize bb behavior, extract host-free records/repository and launch
lifecycle interfaces into a shared package, retrofit bb, then add Paseo
adapters and native UI with server drafts. High preparation and broader
regression surface; useful if both hosts will evolve together. Each extraction
must preserve bb behavior and be independently revertible. First value arrives
last. This removes duplicated domain logic but does not remove the need for two
UIs, storage adapters and host-specific creation/recovery semantics.

| Dimension         | A                                  | B                                  | C                                     |
| ----------------- | ---------------------------------- | ---------------------------------- | ------------------------------------- |
| Preparation       | Lowest                             | Focused persistence/launch proof   | Highest; includes bb retrofit         |
| Main risk         | Persistence/recovery coupled to UI | SDK limitations discovered early   | bb regression and over-generalization |
| bb changes        | None                               | None                               | Required                              |
| Lasting structure | Independent port                   | Small tested server modules        | Shared package plus host adapters     |
| Follow-up cost    | Two implementations to maintain    | Two implementations, clearer seams | Shared lifecycle, coordinated changes |

**Recommendation:** B. The user's server-state requirement makes draft and launch
ownership the preparation that pays for itself. A shared core is not needed to
make the Paseo change small. Choose C only if maintaining both hosts together is
an explicit priority. The user selected B on 2026-12-03.

## Decision

**Chosen:** B, by the user on 2026-12-03: “Server-first standalone Paseo
plugin; native launch form (Recommended)”. Keep bb-ideas unchanged. The native
form is an accepted substitute for bb's embedded composer. Command Center and
on-screen capture are the supported baseline; shortcut parity remains a future
capability check, not a reason to patch Paseo.

## Roadmap

### Make it easy

### 1. Prove the host launch and persistence contract

**Type:** contract
**Eases:** Steps 2–4: prevents building durable state on unverified host guarantees.
**Does:** Add an isolated Paseo 0.18.2 probe using the existing screenshot harness,
with no API keys, for workspace-scoped agent creation, caller-selected id,
idempotency key, metadata lookup, archive/disappearance and daemon restart.
Exercise create-success/response-loss and retry, concurrent identical requests,
and retry after restart. Inspect native provider/model controls for the launch form.
Record exact host behavior and the minimum compatible creation capability here.
**Seam or contract:** Given one persisted launch intent, the adapter returns its
known agent, retries with the same identity, or reports uncertainty without
creating another agent. A host lacking this behavior is refused explicitly.
**Done when:** The supported daemon behavior is evidenced, storage location and
atomic replacement are demonstrated, and the launch form's required host inputs
are enumerated. If these fail, revise this roadmap before step 2.
**Verification:** Scripted no-key daemon probe; record actual agent counts before
and after lost-response/restart cases, not only mocked request shapes.
**Ships alone:** Yes, as a test/probe and evidence, without enabling Ideas.
**Rollback:** Remove probe; no user data affected.
**Depends on:** None · **Size:** S

**Host evidence (2026-12-03, Paseo 0.18.2; independently verified):** The repeatable no-key probe is
`.agents/skills/paseo-screenshot/scripts/ideas-contract.mjs`. The initial real
daemon run observed these counts, restricted to that run's metadata and counted
across every result page:

| Case                                                       | Before | After | Observation                                |
| ---------------------------------------------------------- | ------ | ----- | ------------------------------------------ |
| Two concurrent clients, identical request                  | 0      | 1     | Both received the caller-selected agent id |
| Changed prompt with the same key                           | 1      | 1     | Rejected with `agent_request_key_conflict` |
| Create with replies discarded, then retry                  | 1      | 2     | One new agent; retry returned that id      |
| Graceful restart after completion, reload intent and retry | 2      | 2     | Existing id recovered; no new agent        |

Explicit lookup confirmed the exact workspace id, cwd and plugin metadata.
Archive retained the known agent with `archivedAt`; deletion made lookup return
null and retry with the old identity was refused. The persisted intent under
`$PASEO_HOME/plugin-data/ideas/contract-probe/` survived daemon restart. A staged
writer exiting before rename left the canonical acknowledged file intact;
step 2 still owns repository concurrency, corruption and interrupted-write tests.

The restart case follows completed creation; it does not inject a crash during
creation or a power failure. In-flight/ambiguous outcomes must remain uncertain
and reconciled by known identity, never reset by a timer.

**Supported adapter contract:** Target Paseo 0.18.2 or later and require the daemon's `creationLifecycle` and
`entityMetadata` capabilities (verified on 0.18.2); persist both the selected
agent id and idempotency key with the immutable workspace-scoped request before
creation. Retry exactly that request. Changed requests conflict, and deleted
known agents must not be recreated using a fresh identity. Do not infer absence
from a bounded list. Older hosts without these capabilities must refuse launches.

**Launch form inputs:** Resolve a concrete workspace and its directory; keep its
project id as preference/context. Query enabled provider status for that cwd,
then provider models, modes and provider/model controls/options through Paseo.
The probe used built-in Pi with `pi-scripted/scripted-model`; its modes and
controls were empty and options `{}`. Other provider option values remain
host-supplied and require validation in step 4. The native form also owns the
editable prompt/title; no embeddable new-agent composer is assumed.

**Landed:** https://github.com/zacheryph/pi/pull/306 · f164245 · 2026-12-03

### 2. Add the server-owned idea, draft and launch repository

**Type:** contract
**Eases:** Steps 3–6: durable mutations are independent of screens and RPC sessions.
**Does:** Create standalone `paseo-ideas/` package, manifest, server/client entry
points and dual type checks; register it in `scripts/host-plugins.mjs` with no
Pi dependencies. Add versioned records under `$PASEO_HOME/plugin-data/ideas/`,
serialized mutations and atomic writes. Records include ideas, project/workspace
preference, archived time, a per-idea launch draft, draft revision and a launch
intent with stable agent id/key, immutable submitted request and status. Persist
capture drafts too when they are meant to survive closing/reconnecting; no browser
storage is authoritative. Keep focus, open modals and unsent keystrokes transient.
**Seam or contract:** Repository accepts validated plain data; revisions prevent
silent overwrites; all files are owned by this plugin's server. A write is
acknowledged only after durable replacement. Corrupt or unknown versions fail
visibly and are preserved, rather than overwritten with empty state.
**Done when:** Restart restores every record; simultaneous writes do not lose
ideas; stale draft saves conflict; claims and submitted requests survive reload.
**Verification:** Temporary-directory restart, interleaved mutation, revision
conflict and interrupted-write tests; registry/package-boundary checks.
**Ships alone:** Yes, inert entry points and tested storage; no capture UI yet.
**Rollback:** Unregister plugin; retain its versioned data for recovery.
**Depends on:** 1 · **Size:** M

**Prepared:** `868f7e7` · independent review PASS · 15 repository tests, dual
type checks, root checks and registry/boundary verification passed.

### 3. Add live validated server operations

**Type:** contract
**Eases:** Steps 5–6: every client consumes the same authoritative operations.
**Does:** Define zod RPC/subscription contracts for list, archived pagination,
create, capture/launch draft get/save, archive/restore and workspace/provider
choices. Push revisioned server updates only after persistence; subscriptions
begin with a snapshot and resynchronize after reconnect. Reject blank or over
4,000-character ideas, unknown ids and illegal lifecycle transitions.
**Seam or contract:** Explicit ids and revisions at the network boundary; clients
cannot supply filesystem paths for persistence. Selection data comes from Paseo.
**Done when:** Two clients observe create/archive/restore and conflicting draft
saves consistently, with bounded results and no leaked subscriptions.
**Verification:** Handler tests plus real-daemon two-subscriber/reconnect check.
**Ships alone:** Yes, as the plugin's tested server surface.
**Rollback:** Unregister handlers and preserve data.
**Depends on:** 2 · **Size:** S

**Verification:** Independent review PASS; real Paseo 0.18.2 two-client run
`306871cb-b90c-4ee7-bb3f-2d3a735683cd` verified create/archive/restore snapshots,
stale capture/launch draft conflicts, archived pages 10+2, ready host choices,
registration cleanup 0→1→0 and reconnect revision 31 with acknowledged drafts.
All 29 plugin tests, dual type checks, root checks and scoped precommit passed.

### 4. Add idempotent launch and lifecycle reconciliation

**Type:** the change
**Eases:** Step 6: launching is one server operation, never client orchestration.
**Does:** Validate the selected workspace and provider configuration, commit a
launch intent before creation, then use step 1's proven host adapter. Freeze the
submitted request during the attempt; use the same agent identity for retries.
Record the agent before acknowledging success. Reconcile intents and linked
agents at startup and after host events; explicitly look up known ids where no
delete event exists. Archive the idea when its agent/workspace is archived;
manual archive leaves its agent alone. Restore never creates a second agent.
**Seam or contract:** One idea has at most one launch intent/linked agent;
uncertain failures remain recoverable and cannot be cleared by a timeout alone.
**Done when:** Concurrent clients and lost responses produce one agent; restart
recovers it; definite pre-creation failure retains the edited draft; ambiguous
failure offers recovery without another identity. Archived ideas cannot launch.
**Verification:** Races, response loss, archive/restore and restart tests against
fake adapter and the daemon probe; no newest-N lookup used for absence proof.
**Ships alone:** Yes, a tested server launch endpoint, with no new user flow yet.
**Rollback:** Disable new launches; retain intents and recover existing agents.
**Depends on:** 1–3 · **Size:** M

**Checkpoint:** Server launch/recovery and lifecycle reconciliation implemented.
The actual product probe verified pre-claim validation, concurrent launch 0→1,
lost replies 1→2 and restart 2→2, plus host archive, stable restore and known-id
deletion without a replacement. Scoped precommit passes all 63 current plugin
tests, dual type checks, root checks and all 118 script tests. Final independent
checkpoint review passed; this step is not yet landed.

### The change

### 5. Add native capture and Ideas lists

**Type:** the change
**Eases:** Step 6: ideas exist and can be selected before launch UI is added.
**Does:** Add sidebar Ideas screen, Command Center capture actions and a New Idea
button. Native modal capture preserves the current agent composer. Contextual
capture records current project/workspace preference; global capture starts
unassigned. Render Not Started, Started and Archived with archive/restore,
Open Agent and archived pagination (10 at a time). Use current host labels;
missing placement shows a clear selection requirement.
**Seam or contract:** Screens read subscriptions and call server operations;
no localStorage, AsyncStorage or browser-owned persisted draft path.
**Done when:** Desktop and phone can capture, browse and archive/restore without
losing ongoing composer work; a second client updates after each mutation.
**Verification:** Component tests for error/loading/conflict states; real Paseo
screenshots and two-client/reconnect check with a preserved active composer.
**Ships alone:** Yes, capture/list value before launch controls.
**Rollback:** Remove UI registrations; all ideas remain on server.
**Depends on:** 3 · **Size:** M

**Checkpoint:** Native capture, live lists and archived pagination implemented.
Worker browser verification passed desktop/phone composer preservation, two-client
updates, conflict reload/reapply, reconnect and ten-item pagination. Fourteen
client model tests and the combined 63-test plugin/scoped precommit run pass.
Final independent desktop/phone review passed; the launch form is next.

### 6. Add the native editable launch form

**Type:** the change
**Does:** Add a form seeded once from the idea, with server-owned draft prompt
and host-supported workspace/provider/model/options. Nothing launches before
submit. Save drafts with revision checks, preserve local text on conflict or
network failure, show save errors and require the current server revision at
submit. Missing/deleted placement requires explicit selection. Call the launch
endpoint; show Starting/recovery until settled, then open the agent and move the
idea to Started. Disable second launch for already-started/claimed ideas.
**Seam or contract:** UI consumes repository/RPC/launch operations from steps
2–4; it does not create agents itself or infer success from navigation.
**Done when:** Switching ideas, closing/reopening, another device and daemon
restart restore acknowledged draft edits; conflicts never silently overwrite;
failed start retains edits; repeat submit creates one agent.
**Verification:** Desktop/phone launch form screenshots, two-client draft
conflicts, offline/reconnect save failures and full capture→edit→launch→archive
scenario on scripted Pi, plus other-provider request validation tests.
**Ships alone:** Yes, completes the workflow using the already-tested server API.
**Rollback:** Hide launch UI and refuse new launches; keep capture/list and data.
**Depends on:** 4–5 · **Size:** M

### Clean up

**Verification:** Independent review PASS: the native edit/launch flow, cross-client
conflicts, offline retry, acknowledged draft restart, explicit placement,
concurrent desktop/phone submission, recovery of a reserved identity and
archive/restore all passed real Paseo 0.18.2 checks. A focused follow-up verified
Started/Archived labels use the chosen launch workspace rather than the original
capture preference. All 73 plugin tests and dual type checks pass.

### 7. Document and verify the completed plugin

**Type:** cleanup
**Does:** Add README screenshots, root plugin table/diagram entries and actual
storage/recovery behavior. Document keyboard/composer differences honestly.
Remove any probe-only setup from normal install paths; retain repeatable host
regression scenarios. Do not edit generated changelogs.
**Done when:** Plugin install/check tooling discovers the new package; docs
match desktop and mobile behavior and durable state never relies on client storage.
**Verification:** `npm run precommit` against the appropriate branch base,
new plugin type checks/tests, bundle verification and isolated Paseo harness.
**Ships alone:** Yes.
**Rollback:** Revert docs/cleanup without deleting server data.
**Depends on:** 6 · **Size:** S

**Start with step 1.** It can ship alone and is safe in the isolated harness.
Step 1 is a blocking evidence gate: it must settle host compatibility and form
inputs before the later implementation contracts are treated as final.

## Open questions

- Step 1 runtime evidence verifies restart-safe creation and exact workspace
  placement on Paseo 0.18.2. Later implementation must enforce the proven
  capabilities and immutable-request contract; other host versions remain unverified.
- The user has accepted the native launch form. Global keyboard shortcut parity
  is unverified and not a requirement for the supported baseline.
- Project preference versus concrete workspace selection must be made visible in
  the form; do not silently move an idea into an unrelated workspace.

## Planning verification

During planning on the prior checkout, precommit reported missing Paseo
SDK/zod installations, sandbox subprocess `EPERM`, and stale unregistered
directories. Those were checkout/setup issues. On the clean step 1 worktree
from current main, installing root and `paseo-pi` dependencies allows
`npm run precommit` to pass: format, lint, type checking and all 118 script tests.
The real-daemon host probe also passes. No Ideas product UI or repository is
implemented by step 1.

## Execution ledger

Delivery: one pull request for steps 2–7, explicitly requested by the user
after PR #306 merged, with at least one commit per step. This overrides the
skill's per-step PR/merge gates. Independent CI/documentation preparation ran
alongside form verification; final commits remain in roadmap order. Prepared
steps stay in progress until the combined PR merges.

Draft implementation PR: https://github.com/zacheryph/pi/pull/310. Branch
`codex/paseo-ideas-implementation` in `/workspace/paseo-ideas-host`, rebased onto
current main `b38cc19`. Range-diff confirmed unchanged checkpoint behavior.
The earlier planning PR #304 is superseded by the plan carried here.

| Key              | Step                      | Depends on | State / evidence                                        |
| ---------------- | ------------------------- | ---------- | ------------------------------------------------------- |
| paseo-ideas-1    | Host contract             | —          | completed; PR #306, f164245                             |
| paseo-ideas-2    | Server repository         | 1          | prepared; 868f7e7 + 9115b34; independent PASS           |
| paseo-ideas-3    | Live operations           | 2          | prepared; cfb0ff3; independent two-client PASS          |
| paseo-ideas-4    | Launch/reconciliation     | 1–3        | prepared; fc14be5 + formatter 33ef09d; independent PASS |
| paseo-ideas-5    | Capture/lists             | 3          | prepared; 75de3d0; independent desktop/phone PASS       |
| paseo-ideas-6    | Editable launch form      | 4, 5       | prepared; 301ade1; independent PASS                     |
| paseo-ideas-7    | Docs/check integration    | 6          | independently verified; committed with this update      |
| paseo-ideas-done | Record completed delivery | 1–7        | pending combined PR merge                               |

The numbered steps hold the complete Does/Done when/Verification/Rollback
contracts. The Pi todo/watch tools are not callable in this environment; this
ledger and direct GitHub status checks track the run.

Current verification: 73 plugin tests, both plugin TypeScript projects, scoped
format/lint and independent real-daemon desktop/phone scenarios pass. The
earlier broad run passed all 4,665 workspace tests, 170 job tests (2 skipped)
and bundle verification; all 118 script tests passed after the setup fixture
was updated. Final current-main precommit and GitHub CI results are recorded on PR #310.

Step 1 deploy not verified: this source-loaded repository has no deployment
verification method. No Ideas data depends on browser storage; unacknowledged
keystrokes remain transient. Graceful restart is tested; power-loss filesystem
durability is not claimed.

Step 7 independent review PASS: all four retained real-daemon probes passed
with verified owned shutdown, including the corrected one-agent SDK pagination.
Five inspected native desktop/phone images and portable commands document the
completed plugin. Registry-driven CI checks both Paseo packages and installs
their SDK dependencies for repository lint/type checking. All implementation
steps are prepared in separate commits; the combined PR is the delivery gate.
