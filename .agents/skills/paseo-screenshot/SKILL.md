---
name: paseo-screenshot
description: Run a private Paseo daemon (a pinned @getpaseo/cli from npm) whose Pi plays a scripted fake model with this repository's bundle, install a plugin directory such as paseo/pi-provider/, create agents from scenarios and screenshot or measure Paseo's web UI in headless Chromium. Plugins and the web UI are switched on, and Paseo's hard-coded 60-minute idle period is patched in the installed copy (`--idle-seconds 90` to test idle stops and vetoes quickly). One command (`paseo-harness.mjs run`) starts the daemon, runs a scenario on Paseo's built-in Pi and writes a PNG of the agent. Use when asked for a screenshot of Paseo with Pi, to check a Paseo plugin or provider change end to end, to verify a step of the Personal Pi for Paseo roadmap, or to try the bundle in Paseo with no API key.
---

# Screenshot and check Pi in Paseo

The screenshots are of real Paseo (`@getpaseo/cli` from npm, pinned to 0.23.0,
the version this repository's Paseo work targets; `docs/paseo/evaluation.md`
was checked against 0.18.2), using the web UI
that ships inside `@getpaseo/server`, and of real Pi sessions running this
bundle. Only the model is fake: Paseo starts Pi through a wrapper that adds a
scenario from `packages/pi-scripted-model` (see the tui-screenshot skill for
writing one).

Nothing touches your own setup:

- One work directory holds the Paseo install, the daemon's home
  (`PASEO_HOME`), a throwaway Pi agent directory and a demo Git repository:
  `$TMPDIR/pi-paseo-harness`, or `--work <dir>` / `PI_PASEO_HARNESS`. `~/.paseo`,
  `~/.pi` and their sessions are never read. The daemon listens on loopback,
  port 38770 by default (`--port`), so it can run beside a Paseo on 6767.
- The harness also runs from inside a Paseo agent: it strips the caller's
  `PASEO_AGENT_ID`, `PASEO_AGENT_CWD` and `PASEO_WORKSPACE_ID` from the CLI
  and daemon environment, since `paseo run` without `--workspace` would
  otherwise default to the caller's workspace, which the harness daemon does
  not know (`WORKSPACE_NOT_FOUND`).
- The daemon gets an empty `HOME` (`<work>/home`) and none of your API keys or
  tokens: Paseo's built-in usage sources cannot be switched off and would
  otherwise read your Claude, Codex and other CLI logins.
- The relay is off, and Paseo's other default providers (Claude, Codex,
  Copilot, OpenCode, Oh My Pi, Antigravity, Muse Code) are disabled, so the daemon never probes your
  own CLIs or accounts.
- Pi runs under `env -i` with only `PATH`, `HOME`, locale and Paseo's own
  variables (`PASEO_*`, `PI_PASEO_*`): no API key reaches it, and the scenario
  registers its model only because the wrapper sets `PI_SCRIPTED_MODEL=1`.
- Paseo's own code is patched only in the work directory's install, and only
  its idle period.

Requirements: `npm install` at the root (Pi), Node 22 or later, and Playwright
with Chromium (`require("playwright")` must
resolve from the repository, the skill or the global npm root; Claude Code
cloud containers have it). `up` installs Paseo into the work directory on
first use.

## One command

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs run \
  --prompt "Move retries into the queue worker" --title "Retry queue worker" \
  --out /path/to/agent.png
```

Starts the daemon if it is not running (as `up` below), creates an agent on
Paseo's built-in Pi from the scenario (default `scenarios/session.ts`: seven
tasks, two running subagents, a stash entry), waits for its turn to end and
screenshots its page. Options after `--` go to `paseo-shot.mjs`
(`-- --expand --target chat`). Open the PNG with Read before handing it over.

## 1. Start Paseo

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs up \
  [--plugin paseo/pi-provider] [--idle-seconds 90]
```

Installs `@getpaseo/cli` into `<work>/paseo` (once), patches the idle period,
writes the Pi wrapper and `<work>/paseo-home/config.json` (`pluginsEnabled`,
`features.webUi`, `agents.providers.pi.command`), starts the daemon detached
and waits for the scripted model in `paseo provider models pi`. Running `up`
again on a live harness does nothing, unless the idle period or the config
changed: then it restarts the daemon.

- `--plugin <dir>` (repeatable) installs a plugin directory with
  `paseo plugin install`. Installed plugins stay in the config; `up` with the
  same directory reloads it instead. The daemon compiles the plugin itself, so
  a plugin needs no build step.
- `--idle-seconds <n>` sets the idle period (Paseo's default is 3600; it is
  remembered for later `up`s). The daemon sweeps once a minute, so a runtime
  idle for `n` seconds closes on the next sweep, about `n + 60` s at most. A
  provider's `session.can_stop_runtime` veto restarts the idle clock.

The daemon's log is `<work>/paseo-home/daemon.log`; a plugin's own output is
`paseo-harness.mjs paseo plugin logs <id>`.

## 2. Make an agent

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent \
  --prompt "Plan the dead-letter queue" --scenario .agents/skills/paseo-screenshot/scenarios/waiting.ts
```

Runs `paseo run --provider pi --model pi-scripted/scripted-model` in the demo
repository, waits for the turn to end and prints the agent id. `--scenario`
stays selected for later agents; `--title` names the agent. Later agents join
the first agent's workspace. `--provider personal-pi` (also on `run`) creates the
agent on this repository's Personal Pi plugin instead; install it first with
`up --plugin paseo/pi-provider`. `scenarios/waiting.ts` leaves a task waiting on
you, for idle-veto work. `scenarios/attention.ts` stops on a question with three
tasks waiting beside it, for the Attention screen (`plugin paseo/attention`).
`scenarios/working.ts` leaves a subagent, a background job and a worktree behind, for
the Homebase sidebar (`plugin paseo/homebase`).

The harness's Pi wrapper is `<work>/pi-scripted` (also `piWrapper` in
`<work>/state.json`). Paseo's built-in Pi runs it through
`agents.providers.pi.command`; a provider plugin under test can run the same
file to get the bundle on the scripted model: the harness sets the same
command for `personal-pi` (`agents.providers.personal-pi.command`).

## 3. Screenshot or measure

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-shot.mjs --agent <id> \
  --expand --target chat --target composer --out /path/to/chat.png
```

| Option                | Default  | Effect                                                                           |
| --------------------- | -------- | -------------------------------------------------------------------------------- |
| `--agent <id>`        |          | Open the agent (`/h/<server>/agent/<id>`) and wait for its tab and composer      |
| `--path <path>`       |          | Open another page, e.g. a plugin page, `/h/<server>/plugin/<plugin>/<kind>/<id>` |
| `--target <name>`     | page     | Crop to `pane`, `chat`, `composer`, `toolbar` or `sidebar`                       |
| `--selector <css>`    |          | Crop to these elements too; the crop is the union of every match                 |
| `--expand`            |          | Open each collapsed "Used N other tools" group                                   |
| `--click <css>`       |          | Click, in order, after expanding (the context meter, the subagents chip)         |
| `--wait-for <css>`    |          | Wait for an element before expanding and clicking                                |
| `--measure`           |          | Print the URL and the CSS-pixel box of every matched target and selector         |
| `--theme`             | dark     | `dark` or `light`                                                                |
| `--width`, `--height` | 1280×900 | Viewport. Try 390 wide for the phone layout                                      |
| `--scale`             | 2        | Device pixels per CSS pixel                                                      |
| `--pad`               | 8        | CSS pixels around the crop                                                       |
| `--server <url>`      | harness  | Use another daemon's web UI (with `--server-id` for `--agent`)                   |

The web UI registers the daemon that served it on its first load; a deep link
opened before that lands on "Open a project", so the script loads `/` first,
waits for the daemon in the page's registry and then opens the page. React
Native web renders `testID` as `data-testid`, which is what the targets use:
`agent-chat-scroll`, `message-input-root`, `agent-controls-toolbar`,
`context-window-meter`, `turn-summary`, `plugin-toolbar-items`,
`plugin-sidebar-<plugin>-<item>`. The pointer is parked and focus cleared
before the capture.

Paseo asks every new browser before it runs a plugin's app code, so the script
allows each enabled plugin of the harness first. With `--server` there is no
harness config, and an unanswered prompt covers the page.

## The Paseo CLI and cleanup

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs paseo ls
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs plugin <dir>   # install or reload
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs reload <id>    # reload by id
eval "$(node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs env)"  # then plain `paseo …`
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs down           # stop the daemon
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs down --clean   # and delete the work directory
```

A plugin reload kills every session on the plugin's providers; their agents
show as closed until someone opens them. `paseo logs <id>` shows what an agent
did, and `paseo inspect <id>` its state.

## Prove the Ideas launch contract

```bash
node .agents/skills/paseo-screenshot/scripts/ideas-contract.mjs \
  --work /tmp/pi-paseo-ideas-contract --port 38771 \
  --out /tmp/ideas-contract.json
```

Uses the same isolated no-key daemon and a short scripted Pi reply. It verifies
caller-selected agent identity, exact workspace placement, metadata, two-client
concurrent creation, a changed-request rejection, a lost-response retry, and a
retry after a graceful daemon restart. The lost-response client discards actual
daemon messages while a second client confirms completion. The JSON evidence
includes agent counts before and after each case and the host's provider/model
controls. Known-id lookup verifies archive and deletion; the probe never uses a
bounded recent list as proof of absence.

It also stages and atomically replaces a versioned launch request under the
throwaway `$PASEO_HOME/plugin-data/ideas/contract-probe/`, demonstrates that a
writer exiting before rename leaves the canonical record intact, and reloads
the request after restart. This demonstrates the storage convention; it is
not the product repository or a power-loss durability test. The probe requires
the host's `creationLifecycle` and `entityMetadata` capabilities and stops its
daemon on exit. It uses a fresh private work directory by default and refuses
an existing `--work` directory. Keep it separate from any interactive harness.

## Regress the Ideas server

```bash
node .agents/skills/paseo-screenshot/scripts/ideas-server.mjs \
  --port 38774 --out /tmp/ideas-server.json
node .agents/skills/paseo-screenshot/scripts/ideas-launch.mjs \
  --port 38775 --out /tmp/ideas-launch.json
```

These run the actual `paseo/ideas` plugin on the pinned no-key daemon. Each
creates a unique private work directory by default; `--work <new-directory>`
selects one explicitly. An existing directory is refused so a probe cannot
reload, modify or stop an interactive harness. The SDK loads from that work
directory's cached Paseo installation. Both close clients and stop their own
daemon in `finally`, retaining state and JSON evidence for inspection.

`ideas-server.mjs` asserts two-client live updates, acknowledgement after disk
save, capture and launch draft revision conflicts, bounded list projections,
validation, archived pagination, host choices, observation release/abort and
reconnect. `ideas-launch.mjs` asserts pre-claim validation, one agent under a
two-client race, discarded responses, recovery across a graceful daemon restart,
manual and host archive behavior, stable restore and known-agent deletion. It
counts exact identities claimed by this run, including archived agents, rather
than treating a recent list as evidence of absence. Graceful restart does not
prove behavior under sudden power loss; repository unit tests inject storage
failures separately.

## Regress and screenshot the Ideas native UI

```bash
node .agents/skills/paseo-screenshot/scripts/ideas-ui.mjs \
  --port 38774 --out /tmp/ideas-ui.json
```

This owns a fresh private daemon and scripted Pi session. It asserts desktop
and phone capture with the active composer preserved, live second-client
updates, capture-to-review, acknowledged launch draft restoration across ideas,
reloads, clients and a graceful daemon restart, explicit conflict reload/reapply,
offline save failure and retry, missing workspace selection, phone overflow,
duplicate submission, confirmed host navigation, second-client read-only state
and archive/restore/Open agent with the same identity. It captures readable
example screens beside the JSON report. Use `--theme light` for light mode,
`--browser <chromium-path>` to select Chromium, or `--work <new-directory>` to
choose the private home. Playwright resolves locally or from the global npm
installation, as in `paseo-shot.mjs`. Without `--browser`, the probe uses
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, system Chromium when available, or
Playwright's bundled browser. npm's cache defaults inside the private work
directory; `npm_config_cache` can select an existing dependency cache.

The product probes and baseline contract probe accept `--paseo-install <inactive-harness>/paseo`
to reuse a pinned CLI/SDK installation without another large package download.
The version is checked and the install is linked into the new work directory;
the daemon home, plugin data, repository and agent sessions remain new. Use an
inactive test installation, since the harness patches its idle timeout. The
private probe config disables dictation and voice to avoid unrelated speech
model downloads.

The probe closes actual test-instrumented WebSockets while the browser is
offline: Playwright offline mode alone leaves existing sockets connected. It
filters host-retained hidden screen instances and asserts the unique submitted
prompt in the opened host agent rather than assuming its canonical URL. Server
launch recovery after a lost response is covered by `ideas-launch.mjs`; the UI
probe exercises a confirmed launch and the resulting cross-client lock.

All product probes bind-check their port before starting. Cleanup checks that
the owned daemon listener closes and its recorded supervisor exits. An exited
Linux supervisor can remain an unreaped zombie; that state is reported and
accepted only with the listener closed. Other cleanup failures fail the probe.
