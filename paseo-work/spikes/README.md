# Work step 1 spike: can Paseo's own channels carry Pi's attention?

Throwaway probes for step 1 of `docs/roadmaps/2026-12-10-paseo-work.md`. Not product
code: nothing here is installed by the bundle or listed in `scripts/host-plugins.mjs`.

Each script starts (or reuses) a private `paseo-screenshot` harness on Paseo 0.20.3 in
`$TMPDIR/pi-paseo-work-spike` on port 38792, installs `plugin/` (id `work-spike`) and talks
to the daemon with the SDK from the harness's own Paseo install. No API key is needed:
the plugin registers a fake provider, `spike-asker`.

```bash
npm install --ignore-scripts                       # once, so the harness finds Pi
node paseo-work/spikes/question.mjs                # (a) all three answer paths, ~1 min
node paseo-work/spikes/metadata.mjs                # (b) sizes and 60 writes at 1/s, ~1.5 min
node paseo-work/spikes/server-metadata.mjs --restart   # (c) plugin-server routes, ~1 min
node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs down --clean  # with PI_PASEO_HARNESS set
```

Each script prints its findings and writes JSON (and, for `question.mjs`, screenshots of
the question card) to `$TMPDIR/pi-paseo-work-spike/spike-out/`. Override with
`PI_PASEO_HARNESS`, `SPIKE_PORT`, `SPIKE_PASEO_VERSION` or `--out`.

| File                  | Checks                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `plugin/`             | Fake provider raising one multi-question `question` request; hooks and RPC that write metadata |
| `question.mjs`        | (a) answer from a plugin server, another SDK client and Paseo's web UI; attention events       |
| `metadata.mjs`        | (b) 2 KB to 1 MB values, one write a second, what an `agents.list` subscriber receives         |
| `server-metadata.mjs` | (c) create hook, hook `paseo` reused later, provider writes, plugin reload, daemon restart     |
| `lib.mjs`             | Harness start, SDK connection, spike agent creation                                            |

## Step 9 (twg)

`twg/` holds redacted twg output used as test fixtures (`current.json`, `future.json`,
`all-mine.json`, `signed-out.json`, `get-comments.json`). `twg/real-run.ts` runs the real
twg client against the signed-in site and prints each list, read-only (nothing is
installed or written):

```bash
node paseo-work/spikes/twg/real-run.ts WRK     # project keys optional
```
