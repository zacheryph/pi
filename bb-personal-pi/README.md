# Personal Pi (bb provider)

Run bb threads on Pi with a provider this repository owns. It is bb's own Pi
provider, imported at bb 0.50.1, so we can change how bb runs Pi without waiting
on bb: it shows up in bb's model picker as **Personal Pi**, beside bb's
built-in Pi.

![bb's model picker on the Personal Pi tab](../docs/images/bb/personal-pi-picker.png)

Provider id `personal-pi`, plugin id `personal-pi`, package
`bb-plugin-personal-pi`. It is its own package with its own toolchain, not one
of the bundle's npm workspaces. Provenance and the exact upstream commit are in
[CHANGELOG.md](CHANGELOG.md#initial-import).

## At a glance

- **What you see:** a fifth tab in bb's model picker with an outlined Pi icon,
  and threads on it marked with that icon in teal. Inside a thread it behaves
  like bb's Pi: the timeline, forks, compaction and extension dialogs, and the
  [pi-bb](../extensions/pi-bb/README.md) cards above the composer.
- **What you do:** `npm run setup` (or `npm run setup:bb`) installs it with the
  other bb plugins; start a thread and pick Personal Pi in the model picker.
  A thread keeps the provider it started on: threads on bb's built-in Pi stay
  there.
- **What runs:** `pi --mode rpc` on the host, from `PATH` or
  `BB_PI_BRIDGE_COMMAND`, with the bb extension the bridge injects.

## How it works

- `server.ts` — the plugin's runtime: one `bb.providers.register` for
  `personal-pi` (`src/declaration.ts`).
- `src/host.ts` — the `bb.host` artifact, two surfaces in one file: the
  provider bridge (`src/bridge/`, a thin bridge over `pi --mode rpc` plus the
  bb extension pi loads) and the host entry that answers `resolveNativeRoots`
  (`src/native-roots.ts`).
- `src/delta-translation.ts` — pi's session events become bb's thread deltas.
- `src/bridge/provider-maintenance.ts` — the install gate (`pi --version`
  ≥ 0.84.0) and the install/update actions: install through npm; update a
  pi.dev managed install (`src/bridge/pi-managed-install.ts`) with
  `pi update --self`, a Bun or npm global install through that package
  manager, and any other install with `pi update --self`.
- `src/bridge/extension-ui.ts` — pi extension dialogs reach the user:
  `ctx.ui.select/confirm/input/editor` inside a pi extension arrive as pi RPC
  `extension_ui_request` lines, the bridge forwards each dialog as a
  `personal-pi/extension-ui` interaction request, and the plugin's pending
  interaction renderer (`app.tsx`) shows it and returns the answer to pi.
  Fire-and-forget requests (`notify`, `setStatus`, `setWidget`, `setTitle`,
  `set_editor_text`) are accepted and dropped. A dialog left pending when the
  session closes is answered cancelled. Requests that fail validation are
  answered cancelled, never forwarded. Select answers must match an offered
  option. Helper sessions without a dialog handler automatically cancel dialogs
  so extensions cannot block helper startup waiting for user input.
- `components/` and `lib/` — the bb UI components `app.tsx` uses, copied from
  bb's component registry at the same release (`components.json`).

## Skills

Pi's skill layout is the plugin's fact, so bb lists pi's skills beside its
own and core holds no pi policy. The registration declares the documented
directories (`experimental_nativeSkillRoots`):

- `user`: `.pi/agent/skills` and `.agents/skills` under the host's home.
- `project`: `.pi/skills` and `.agents/skills` under the workspace.

The directories only a host knows are the host entry's answer
(`experimental_resolvesNativeRoots`): when bb lists skills on a host it asks
the plugin's host entry there, which reads `<agentDir>/settings.json`'s
`skills` entries (absolute, `~`-relative, or relative to the agent dir) and
adds `<agentDir>/skills` when `PI_CODING_AGENT_DIR` moves the agent dir. Each
host answers for itself, from its own files, at listing time (bb caches the
answer briefly). A settings entry that names a declared directory is listed
once: bb scans each directory once, and the declared root wins.

Not listed, by design:

- Skills pi loads through `packages` (npm/git installs pi manages itself) and
  `!pattern` disable entries: pi still applies them, bb does not show them.
- A settings entry naming a single `.md` file (`SKILL.md` or any other
  markdown file pi loads as one skill): it has no directory root to scan.
- The trusted project's `.pi/settings.json` `skills` entries: the host entry
  reads the user settings only.
- `.agents/skills` in ancestor directories of the workspace (pi walks up to
  the git root): the declared `project` roots resolve against the workspace
  only.

## Environment

`BB_PI_BRIDGE_COMMAND` and `BB_PI_BRIDGE_ARGS` point the bridge (and its
version probe) at a pi executable other than the `pi` on `PATH` — a pinned
install in a temporary prefix, say. The plugin declares them as environment
passthrough, so a value set on the host daemon's environment reaches the
bridge process; bb strips every other inherited `BB_*` variable.

## Bridge channel

Besides pi's RPC stdin and stdout, the injected extension talks to the bridge
over its own channel: tool calls and results, fork and leaf requests, and
settlement reports. The bridge listens on a Unix socket in a private temporary
directory (a named pipe on Windows) and passes its address and a one-time token
to pi in `BB_PI_BRIDGE_CHANNEL` and `BB_PI_BRIDGE_CHANNEL_TOKEN`. The extension
removes both from its environment, connects once per pi process, and sends the
token first; the bridge drops any connection that does not. Environment
variables survive launchers, so pi works behind `cmd.exe` shims (npm, pnpm,
the Pi installer), Bun's `pi.exe`, and wrappers that start pi as a child
process, none of which forward extra stdio descriptors.

## Tests

The bridge tests drive `src/bridge/fake-pi-rpc.mjs`, a scripted
`pi --mode rpc` that loads the real bb extension the way pi does and speaks
pi's framing (LF-delimited JSON, raw U+2028 and U+2029). Its prompts script a
turn: `/tool <name> <json>` runs an extension tool, `/hold` keeps the run open
until `abort` or a steer, `/fail-run` ends it with an assistant error, `/ui
<json>` opens an extension dialog, `/reload` reloads the extension the way
pi's `ctx.reload()` does before answering, and `/die` exits mid-run. `FAKE_PI_*`
environment variables select the rest: the reported version (`crash` for a
broken install), logs of spawns, commands, prompts, and tools, and the faults
the lifecycle and steering tests inject.

`bridge.bun-runtime.test.ts` runs the same fake under Bun when it is
installed: pi ships as a Bun standalone binary, so the extension's channel
socket has to work under Bun's `node:net` as well as Node's.

bb also replays recorded Pi sessions against its own provider
(`packages/provider-bridge-protocol/recordings/pi` and `@bb/provider-parity` in
bb's repository). Those recordings stay in bb and do not run here.
