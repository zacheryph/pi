# Personal Pi for Paseo: recovery verification

Checked with the private Paseo 0.18.2 harness, real Pi and the bundle's scripted
model. The model uses no API key. These checks concern the implementation
recovered from `claude/friendly-franklin-iio32g` and its step 11b/12 branches.

## Stop is cancellation

Paseo's presentation does not establish how a child ended. The check clicked
**Stop this subagent** in the Pi panel, then queried the daemon's
`listProviderSubagents(parentAgentId)` API and opened the child's timeline.

| Case                              | Before Stop                             | After Stop | After reopening/replay           |
| --------------------------------- | --------------------------------------- | ---------- | -------------------------------- |
| Running child                     | `running`                               | `canceled` | `canceled`, after daemon restart |
| Child waiting for a parent answer | Waiting in Pi; last work turn completed | `canceled` | `canceled`, after plugin reload  |

The running case used parent `5274179c-0392-4c44-8c89-214d8ad54a57`, child
`14bd7d4a-0d64-411`. The waiting case used parent
`97579247-e530-4584-8e7c-6f9f66ffb885`, child `7651e117-0e6a-4a5`.
Both returned a child timeline and `status: "canceled"`, including after replay.

Review found and repaired two additional cases:

- A successful Stop used to leave the button disabled when the same child ran
  again. The control now resets between runs and ignores stale action replies.
- A waiting child's completed work turn used to be the last reported outcome
  even after Stop. Stopping that assignment now emits a separate canceled turn,
  preserving the completed work in its history.

The fixes have regression coverage in `paseo-pi/client/stop.test.ts` and
`paseo-pi/server/subsessions.test.ts`.

## Attention and questions

> **Historical.** This was checked before Work (`paseo-work/`) took over: the
> Attention screen, `attention.list`, `forms.watch` and `server/push.test.ts`
> no longer exist. Work's push and rows are tested in `paseo-work/`, and the
> panel still reads `attention.agent`.

- A saved waiting task appeared with **Pi stopped** at 1280px and 390px widths.
  Sending its reply reopened the agent; `attention.list` then reported a live
  agent and an empty `todo.attention` model.
- A new two-question questionnaire appeared on Attention, accepted its answers
  from the phone layout, and returned the answers to Pi. Selected answers
  survived changing from desktop to phone width.
- The captured WebSocket stream contained exactly one `plugin.notification`
  for that questionnaire. Catalog data and Paseo's separate agent-finished
  notification were excluded from the count.
- A single-choice question appeared as a native Paseo question permission while
  the client held its global `forms.watch` subscription. Choosing its answer
  completed the turn; no questionnaire was left on the form path.
- Creating an agent with profile `assist` reported `assist` in both Pi's summary
  and Paseo's native options. Switching to `dig` updated both; after plugin reload
  and reopening, both still reported `dig`. Unknown startup state no longer
  resets the requested profile.

Independent review also repaired stale subscription failures, notification
deduplication before a successful send, and cold notification-target selection.
These have regression tests in `client/live.test.ts`, `server/push.test.ts`
and `client/attention-model.test.ts`.

This verifies notification delivery to a connected web client and the phone-width
layout. It does not claim delivery through a real phone's push service.

## Remaining SDK limit

Paseo 0.18.2 gives plugins no supported API for renaming an existing agent.
Pi's session name is available, but the plugin's `PaseoApi` exposes neither
rename nor a raw daemon request, and another `session.opened` cannot update the
name. Automatic name synchronization remains an explicit roadmap open question;
the implementation does not add another daemon connection to work around it.

## Checks

Each source branch and its repairs received independent review. The combined
11b/12 implementation passed 485 plugin tests; adding the supported 11c controls
passed 489 plugin tests, root checks, plugin type checks, 100 pi-ask tests,
151 pi-surface tests and the harness smoke tests.

The Cloud computer's PID 1 does not reap orphaned test children. Process-tree
tests run under a temporary Linux child-subreaper wrapper so their original
assertions can distinguish successful termination from unreaped zombies. No
production shutdown behavior or process-test assertion was changed for this.

The final restoration regression file passes all 20 cases. Its shortened watchdog
now leaves time for healthy children to load, still enforces the original 10 s
startup assertion, and verifies that the hanging fixture was reached before
testing a replacement run. Production's 20 s watchdog is unchanged.

CI installs Paseo's own dependencies before root type checks and bundle scenarios,
and checks the plugin's types and tests in a dedicated job.

The roadmap records the integration commits and SDK limit. All bb integrations
remain in place: the user canceled the retirement step.
