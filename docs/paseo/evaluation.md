# Paseo: evaluation and spike

Written 2026-12-02. Facts come from Paseo 0.18.2's README (GitHub) and the type declarations and daemon code of its npm packages: `@getpaseo/plugin`, `@getpaseo/server`, `@getpaseo/protocol` and `@getpaseo/client`. paseo.sh itself could not be reached from the environment these notes were written in. The bb side is described in [zacheryph/pi#298](https://github.com/zacheryph/pi/issues/298). The plan that came out of it is the [Personal Pi for Paseo roadmap](../roadmaps/2026-12-02-paseo-pi.md).

## Summary

- **The November attempt** (#163) isn't worth reviving as code. Its issue scopes (#156–#161) are a good checklist.
- **Forking Paseo's Pi provider** means about 4.2k lines of core, plus 1.7k lines of adapters we'd drop, plus about 2.3k lines of Paseo internals to replace. It is a port onto the plugin API, not a copy.
- **pi-surface** is over-engineered in its transport half (~1.1k lines) once we own the provider. Its contract half (~1.55k lines) is still right.
- **To migrate:** fork the provider, then send per-view events over one channel, then handle the session lifecycle, then use Paseo's own displays, then build the custom UI. Leave what Paseo already provides for later.
- **The spike (step 0) passed.** A 376-line plugin provider wrapping `pi --mode rpc` ran Pi with our bundle in Paseo 0.18.2. See [Spike results](#spike-results).
  - Opening a stopped agent wakes it without a turn.
  - The provider can keep a session alive while something is owed.
  - Subagents show as children of their parent.
  - Push needs no relay.
  - A composer item can be card-sized, but sits in the toolbar row.

## What Paseo is

- **How it runs:**
  - A local daemon runs the agents.
  - Desktop (Electron), web, CLI and native iOS/Android (Expo/React Native) apps connect to it, either through an optional end-to-end encrypted relay or directly over TCP or Tailscale.
- **Agents:** it supports Claude Code, Codex, Copilot, OpenCode, Pi and others.
- **Plugins:** they run on the daemon and show up in every client, phone included.
- **License and maturity:** the README says Apache-2.0; one third-party review says AGPL. It is at 0.x and has one maintainer.

## Compared with what we have in bb

### Better in Paseo

| Our problem in bb                                   | Paseo                                                                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bb releases an idle Pi and the reply box disappears | Idle cleanup asks the provider first, and `session.can_stop_runtime` lets the provider say no. It waits 60 minutes, keeps a parent and its children together, and can be turned off in the daemon config (`idleRuntimeCleanup`) |
| Actions from bb back to Pi need a side channel      | A plugin's provider (`registerProvider`), its RPC handlers and its live subscriptions all run in the same plugin server process                                                                                                 |
| A session starts only with a turn                   | `session.open` is separate from `session.prompt`. Opening a stopped agent in a client reopens it without a prompt (spike)                                                                                                       |
| Pi's subagents shown as cards                       | With `session.subsession`, a child session opens with its parent's id and the tool call that spawned it. Children become real agents you can open, including on the phone                                                       |
| Attention only inside bb                            | Plugins send push notifications (`notifications.send`) that open an agent, workspace or screen when tapped                                                                                                                      |
| Subagents that only run Pi                          | Agents can start other agents on any provider, through Paseo's MCP server                                                                                                                                                       |
| Removing bb's prompt additions after the fact       | The `agent.open.before` hook changes the system prompt, tools, env and MCP servers before a session opens. `agent.turn.after` reacts when a turn ends                                                                           |

### Works, but not the same

| Ours in bb                          | Paseo equivalent                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Context row counts                  | `session.metrics`: label/value rows with a tone, shown in the composer's context-window popover rather than always visible. Saved with the agent, so they show while it is stopped (spike) |
| Pi tab, Pi Git tab                  | `addAgentPanel` / `addWorkspacePanel`. Paseo already has worktrees, diffs, pull requests and terminals                                                                                     |
| Attention page                      | `addScreen` plus `addSidebarHeaderItem`, and push notifications on top                                                                                                                     |
| Thread row attention dot and badges | Paseo's own attention covers only `finished`, `error` and `permission`. Our reasons would become a workspace row badge, shown per workspace rather than per agent                          |
| pi-ask questionnaire as one form    | Paseo maps Pi's dialogs to permission requests. A multi-question form needs our own screen or panel                                                                                        |
| Profile switch popup                | A composer control from the provider (`ProviderOptionControl`)                                                                                                                             |
| Stash picker                        | An attachment source (`addAttachmentSource`), or a slash command with a popover                                                                                                            |
| Todos                               | A native `todo` timeline item, shown in the timeline rather than in a card above the composer                                                                                              |
| Timeline renderers                  | `addTimelineRenderer` (versioned, with a schema) and `addTimelineTransformer`. Plugin items fold into the collapsed "Used N other tools" group (spike)                                     |
| Snapshot persistence                | No equivalent of bb's extension state. The plugin keeps its own file on the daemon machine. Agents also carry plugin `metadata`                                                            |

### What we'd lose

- **The UI as written.** Paseo plugin UI is React Native, not DOM, Tailwind or shadcn, so every card, page and tab would be rewritten.
- **The card above the composer.** There is no banner slot. A composer item draws at any size, but inside the composer's bottom toolbar row, beside the model picker (spike).
- **Per-agent custom attention reasons.**
- **bb itself:** its environments and machines, sandboxes, the thread model, turn summaries, and bb's skill and plugin ecosystem.
- **Our tooling:** the bb-screenshot harness and the bb-specific tests. Paseo has a Docker web UI and a fake Pi to build replacements on.

## The November attempt

| Item                                                             | What it was                                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| #155 / [#162](https://github.com/zacheryph/pi/pull/162) (merged) | Pulled the dashboard's data out into a `pi-presentation` package, later replaced by pi-surface                                       |
| [#163](https://github.com/zacheryph/pi/pull/163) (closed)        | A Paseo 0.16.0-beta.2 plugin: read-only React Native Todos/Subagents panels and composer pills, about 770 lines without the lockfile |
| #156–#161 (closed, not planned, Nov 13)                          | Planned follow-ups: controls, artifacts and Git, questions and jobs, inspectors, real-device checks                                  |
| [#166](https://github.com/zacheryph/pi/pull/166) (merged Nov 13) | The switch to bb: RPC surfaces and bb's Pi provider. No reason for dropping Paseo was recorded                                       |

**How #163 worked.** It ran on Paseo's built-in Pi provider. A wrapper script started Pi with an extra extension (`integrations/paseo/pi-extension.ts`), which served full snapshots of the todos and subagents on a private socket. The plugin's server found that socket by Pi's session id. This is the same shape as pi-bb + bb-plugin, and it could only show data, not act on Pi.

The code is still available with `git fetch origin pull/163/head`.

## Size of Paseo's Pi provider (0.18.2)

Lines of the compiled JavaScript in `@getpaseo/server`. The TypeScript source will be somewhat longer, and no tests ship in the package.

| Part                                                                                                                     |     Lines |
| ------------------------------------------------------------------------------------------------------------------------ | --------: |
| **Core** (`providers/pi/`)                                                                                               | **4,202** |
| ↳ `agent.js`: session, turns, events, models, resume                                                                     |     2,522 |
| ↳ session descriptor and import, tool-call mapper, history mapper                                                        |       982 |
| ↳ CLI runtime, metrics, usage poller, transcript, launch                                                                 |       698 |
| **Extension adapters** (for third-party Pi extensions)                                                                   | **1,398** |
| ↳ four subagent extensions (pi-subagents, tintinweb, gotgenes, edxeth)                                                   |       886 |
| ↳ ask-user (pi-ask-user, rpiv)                                                                                           |       316 |
| ↳ todo (rpiv, example), pi-goal-x, pi-mcp-adapter                                                                        |       196 |
| **Adapter host** (host, registry, child sessions, contract)                                                              |       293 |
| **Paseo internals it imports** (launch config, diagnostics, JSONL RPC process, image output, turn metrics, attachments…) |    ~2,300 |

- **None of the adapters target our extensions,** so all of them, and the host, would be dropped.
- **The built-in provider uses daemon-internal interfaces.** A fork means rewriting `agent.js` against `registerProvider`'s connection, which sends and receives events.

For comparison, our bb side has:

- Personal Pi: 6.6k lines of source;
- bb-plugin: 8.0k;
- pi-bb: 0.6k;
- pi-surface: 2.7k.

## Is pi-surface over-engineering once we own the provider?

| Half                                                                                                                              | Files                                                                                                 |  Lines | Verdict                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contract**: typed views, named actions, attention items, forms, session view                                                    | `model`, `views`, `actions`, `attention*`, `session`, `form`                                          | ~1,550 | **Keep.** Nine extensions publish through it and at least two hosts read it                                                                                                                                                                                                                                                                    |
| **Delivery**: one snapshot per update, batching, byte budget, settling stopped sessions, envelope checks, form-consumer discovery | `collect`, `batch`, `bytes`, `delivery`, `settle`, `guards`, `consumers`, `summary`, `format`, `json` | ~1,100 | **Over-built for a provider we own,** which needs none of it: the provider reads views one at a time with `readView` and `onViewChanged`. **It stays anyway,** because the TUI dashboard (`batchViews`, `collectDelivery`, `DeliverySnapshot`, `settleSnapshot`) and `pi-job` (`settleSnapshot`) use it. Only `BB_MESSAGE_BYTES` is bb's alone |

- **Why a contract beats Paseo's approach:** Paseo's adapters reverse-engineer other people's tool results. We own our extensions, so publishing typed state is better.
- **So Paseo doesn't shrink pi-surface.** The Paseo provider skips the delivery half instead of removing it. Moving the dashboard to per-view events would be its own decision.
- **Over time, trim the generic view kinds** (widget, explorer, detail). Paseo's own displays want specific typed data.

## Migration order

The ordered steps are in the [roadmap](../roadmaps/2026-12-02-paseo-pi.md): tooling first (a plugin registry for both hosts, a Paseo mode for the import script, a Paseo test harness). Then fork the provider, add an internal Pi extension that takes over pi-bb's job, and send per-view events and actions over the provider's own channel. Then the lifecycle, Paseo's own displays, the Attention screen and the Pi panel. bb is retired last.

**Later, since Paseo already provides it:**

- the Pi Git tab (worktrees, diffs, PRs, terminals);
- finished/error/permission alerts;
- usage and turn metrics, rewind and session import, which are in the forked core and can be turned on as wanted;
- adapters for third-party Pi extensions;
- voice.

**Effect on bb work:** bb has gone away. bb-plugin, pi-bb, bb-ideas and bb-personal-pi were removed from this repository once the Paseo plugins reached parity. The host-neutral half of [#298](https://github.com/zacheryph/pi/issues/298) (per-view events over a channel the provider owns, and actions applied on open) happens in the Paseo provider's internal Pi extension instead of pi-bb.

## Spike results

Run on 2026-12-02 against Paseo 0.18.2 from npm (`@getpaseo/cli`), with its own daemon home and the web UI that ships inside `@getpaseo/server`. Docker wasn't available.

The plugin was 314 lines of server code and 62 of client code. It:

- ran `pi --mode rpc` on the bundle's scripted model, so there was no API key, with the bb-screenshot scenarios;
- logged every input from Paseo;
- mapped turns, assistant text, tool calls, persistence (Pi's session file) and a "Needs you" metric;
- refused idle stops while a `waiting` work item was open;
- sent a push for each one;
- opened a subsession for each `subagent_start` call.

One change to Paseo's own code: the idle period, hard-coded at 60 minutes (`IDLE_PERIOD_MS`), was cut to 90 seconds in that install.

| Question                                     | Result                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does `session.open` arrive without a prompt? | **Yes.** Opening a stopped agent in the web UI sent `session.open` with our saved persistence and `history: "replay"`, and no prompt. The daemon doesn't reopen agents by itself, after a restart or a plugin reload. Each open gets a new provider session id; the persistence data carries the identity across them                                                                                                        |
| Do `can_stop_runtime` vetoes keep a session? | **Yes.** The daemon asks every live session once a minute, before checking the idle period. An agent owing an item answered `false` for three sweeps and stayed up past the idle period. One owing nothing was closed (`session.close`) about 91 s after it went idle. A veto restarts the idle clock, and children close with their parent                                                                                  |
| How does a subsession appear?                | A `session.opened` with `parentSessionId` and `toolCallId` puts an "N subagents" chip above the composer. Its popover lists each child (prompt as title, description beneath) with "Archive finished subagents". Children are not agents: `paseo ls` doesn't list them, and they aren't saved as agent records                                                                                                               |
| Push notifications without the relay?        | **Yes.** `notifications.send` returned `sent` with the relay off. Every connected client gets the notification in-app. Phones get a push from the daemon through Expo's push service (`exp.host`), which needs the phone to have connected once, by relay or directly, to register its token. Limits: title 160 characters, body 500, the same `key` dropped within 60 s, bursts of 10 then one per 6 s. No phone was tested |
| How large can a composer item be?            | **Any size.** A 520×211 px card drew in full with no clipping. It sits inside the composer's bottom toolbar row, between the model picker and the mic, and the composer grows to fit. It is not a banner above the input                                                                                                                                                                                                     |

Also found:

- **Plugins are off by default.** They need `pluginsEnabled: true` in `config.json`. The web UI needs `features.webUi` pointed at the copy in `@getpaseo/server`.
- **No build step.** The daemon supplies `@getpaseo/plugin`, React and zod, so the plugin had no dependencies installed.
- **A plugin reload or update kills every session on its provider** (SIGTERM). The agents then show as closed until someone opens them.
- **Metrics live in the context-window popover**, behind the composer's small circle. They are saved on the agent record, so they still show after Pi stops.
- **Timeline renderers work,** but plugin items fold into the collapsed "Used N other tools" group. A renderer that throws shows "Plugin failed: …" in place, without breaking the page.
- **`agents.resumeOnStartup`** only resumes agents that were mid-turn when the daemon stopped, and does it by sending a prompt ("Resume working.", configurable). It is not an open without a turn.
- **Renaming an agent.** Plugins can set an agent's metadata (`setMetadata`), but the plugin API has no agent rename. Workspaces have `setTitle`. The daemon itself accepts a name in `update_agent_request`, and the provider protocol has no title event after `session.opened`. Following Pi's session name would need that daemon request. Still so in 0.21.5, where a throwaway plugin renamed its running agent by running `paseo agent update <id> --name <name>`, the CLI's form of that request (241 ms). `paseo/pi-provider` names the agent's workspace instead (`server/workspace-title.ts`).

The spike's code was throwaway and isn't kept; the roadmap's harness step rebuilds the setup. Screenshots from the web UI:

| Subagents as subsessions                                                               | Plugin timeline item and a tall composer item                                                                                                    | Metrics in the context popover                                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| ![The "2 subagents" chip opened, listing both children](../images/paseo/subagents.png) | ![A "Needs you" plugin item inside the expanded tool group, and a Todos card in the composer toolbar](../images/paseo/timeline-and-composer.png) | ![The context-window popover showing "Needs you 1"](../images/paseo/metrics.png) |

## Not verified

- Clicking a subsession in the popover to open its timeline.
- A real push on a phone.
- How the Attention page would collect items across several daemons.
- Line counts of the TypeScript source, as opposed to the compiled JavaScript.

## Sources

- [getpaseo/paseo README](https://github.com/getpaseo/paseo)
- [Supported providers – Paseo Docs](https://paseo.sh/docs/supported-providers)
- [Show HN: Paseo](https://news.ycombinator.com/item?id=47529963)
- [What Is Paseo? (codepick.dev)](https://codepick.dev/en/guides/paseo-remote-agent-orchestrator/)
- [Paseo review (hysenlabs)](https://hysenlabs.com/projects/getpaseo-paseo)
- [Paseo on OpenSourceAlternatives](https://www.opensourcealternatives.to/item/paseo)
- npm 0.18.2: [`@getpaseo/plugin`](https://www.npmjs.com/package/@getpaseo/plugin), [`@getpaseo/server`](https://www.npmjs.com/package/@getpaseo/server), [`@getpaseo/protocol`](https://www.npmjs.com/package/@getpaseo/protocol), [`@getpaseo/client`](https://www.npmjs.com/package/@getpaseo/client)
