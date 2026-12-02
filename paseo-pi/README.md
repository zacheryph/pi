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

## At a glance

- **What you see:** a Personal Pi provider with an outlined Pi icon in Paseo's
  provider list and agent tabs. An agent on it shows Pi's turns as Paseo's
  own timeline: your messages, assistant text, reasoning, tool calls and
  errors, compactions, each turn's stats and the context meter. Its model and
  thinking pickers list Pi's models and switch the running session. Close
  it, or let Paseo stop it when idle, and opening it again resumes the same
  Pi session and replays its history, turn stats included.
- **What you type:** messages with images (sent to Pi as images when the
  model takes them, as file paths when it does not), a message while a turn
  runs (Pi takes it into the turn), Stop, and `/compact [instructions]` and
  `/autocompact [on|off|toggle]`. Any other `/command` goes to Pi as you
  typed it.
- **What you do:** turn plugins on in Paseo (`pluginsEnabled: true` in its
  `config.json`), then `paseo plugin install <checkout>/paseo-pi`. Pick
  Personal Pi when you start an agent (`paseo run --provider personal-pi …`).
- **What runs:** `pi --mode rpc` on the daemon's host, from `PATH`, or the
  command in `agents.providers.personal-pi.command` of Paseo's `config.json`.
  Paseo compiles the plugin itself: it has no build step and no runtime
  dependencies beyond what Paseo supplies (`@getpaseo/plugin`, zod).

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

Not there yet (the next steps of the
[roadmap](../docs/roadmaps/2026-12-02-paseo-pi.md)): Pi's own commands in the
slash menu, rewinding and importing Pi sessions, and the bundle's todos,
subagents and attention in Paseo's own displays.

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
- `server/agent.ts` and the files beside it: the forked core. `agent.ts`
  speaks Pi's RPC protocol (`cli-runtime.ts`, `jsonl-rpc-process.ts`), maps
  Pi's events and history (`tool-call-mapper.ts`, `history-mapper.ts`) and
  writes the small Pi extension it starts Pi with (system prompt, MCP servers,
  tree capture for history and rewind).
- `server/agent-types.ts`: the types the core speaks, the part of Paseo's
  daemon-internal `agent-sdk-types.ts` it still uses.

The upstream provider imported about 2,300 lines of Paseo's daemon. What it
still needs is copied in, each file naming where it came from
(`message-content-stream.ts`, `jsonl-frame-decoder.ts`, `turn-metrics.ts`, …);
the process launch goes through the plugin SDK's `spawnProcess`. Its
installation, update and diagnostics code is gone: the daemon and the plugin
API do those. Listing and importing Pi sessions wait in `session-descriptor.ts`
for a later step.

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
`session.configure`, `session.metrics` and `session.persistence`.

- `session.configure` switches Pi's model or thinking level, then sends
  `session.config` and, when what reopens the session changed,
  `session.persistence`. Pi has no modes or provider options.
- `session.commands` lists `/compact` and `/autocompact`, the commands the
  provider runs itself outside Pi's prompt; a `prompt.command` for them
  completes without a turn and reports into the timeline.
- A `steer` prompt joins the running turn through Pi's `steer`; when Pi cannot
  take it the prompt fails and Paseo interrupts and sends it anew.
- Usage follows each turn (`session.usage`), turn stats ride on the completed
  turn, and `session.metrics` carries the session's totals, live and on
  replay.

Pi's dialogs (confirm, select, input) become Paseo permission requests.
`session.can_stop_runtime` answers no while a turn, a dialog or queued work is
in flight.

## Tests

```bash
npm ci --include=dev
npm run typecheck
npm test
```

`server/provider.test.ts` runs the provider against a fake Pi
(`server/test-utils/fake-pi.ts`): open, a scripted turn and the events it
becomes, each input Paseo sends (catalog, configure, images, steer,
interrupt, commands), usage and metrics, failures, persistence and replay. The other tests are Paseo's own
tests of the core, kept with it. To see it in a real Paseo, use the
`paseo-screenshot` skill:

```bash
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs up --plugin paseo-pi
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent \
  --provider personal-pi --prompt "Move retries into the queue worker"
```

## License

Apache-2.0, as Paseo's server package it comes from: see [LICENSE](LICENSE).
