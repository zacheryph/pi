# Ideas for Paseo

Status: draft · Updated: 2026-12-03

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

**Constraints:** Base `6a2ddce1f91dd3d37a38d25177e91c135de5f5a0` from
`origin/codex/paseo-pi-finish`; server-owned durable state; existing host-plugin
boundaries and checks.

**Open to change:** New `paseo-ideas/`, plugin tooling and docs; whether to
extract logic from bb-ideas is awaiting the user's answer.

**Appetite:** Awaiting confirmation and strategy selection.

**Facts:** `bb-ideas/README.md` describes server SQLite persistence, a launch
claim/recovery flow and browser-owned per-idea drafts. `scripts/host-plugins.mjs`
registers host plugins as separate packages. `paseo-pi/package.json` pins the
Paseo SDK at 0.18.2.

## Answers

| #   | Question                                | Recommended                                                 | Answer                | Source                    | Status   |
| --- | --------------------------------------- | ----------------------------------------------------------- | --------------------- | ------------------------- | -------- |
| 1   | Base branch?                            | —                                                           | codex/paseo-pi-finish | user; resolved to 6a2ddce | resolved |
| 2   | Where should durable state live?        | —                                                           | Server, not client    | user                      | resolved |
| 3   | Scope and permission to share bb logic? | Full workflow and server drafts; allow sharing where useful | Awaiting answer       | user question pending     | open     |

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

**Not examined:** A running Paseo UI, installed daemon idempotency behavior,
and third-party providers. SDK declaration support alone does not prove
restart-safe create or exact workspace placement.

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
an explicit priority. No option has been selected by the user.

## Decision

No strategy selected yet. The user has been offered A/B/C with B recommended;
confirmation of the goal and strategy remains pending.

## Roadmap

Pending strategy selection. Implementation has not started.

## Open questions

- Confirm the proposed scope and whether bb-ideas may change to share logic.
- Select an implementation strategy: server-first standalone plugin (recommended), direct port, or shared core.
- Verify Paseo's editable launch and recovery capabilities before promising parity.
- Confirm a native launch form and Command Center capture are acceptable where
  the public SDK cannot match bb's embedded composer and keyboard shortcuts.
- Confirm whether server state includes unsaved capture text as well as
  per-idea launch drafts. Until answered, only transient UI state is assumed local.
