# Bundle scenario tests

Tests for behaviour that exists only when the bundle's extensions run together.
Each scenario loads the whole bundle in-process on
[pi-scripted-model](../packages/pi-scripted-model/README.md): real tools, real
extensions and real subagents, no API key or network.

| Scenario                                  | What crosses extensions                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `scenarios/todo-delegation.test.ts`       | pi-todo's broker and claims: a task handed to a subagent, updated there, accepted here.                                         |
| `scenarios/stash-adoption.test.ts`        | pi-stash `adopt`/`passUp`: a subagent's entry listed and read in the parent.                                                    |
| `scenarios/git-worktree.test.ts`          | pi-git's ledger names the subagent that ran in a worktree.                                                                      |
| `scenarios/worktree-retire.test.ts`       | pi-git retires a worker's worktree once its PR merges and the worker ended: one hidden note.                                    |
| `scenarios/job-wake.test.ts`              | pi-job through pi-work's root host: a finished job starts the next turn, once.                                                  |
| `scenarios/child-question.test.ts`        | pi-ask through pi-work's parent link: one question, answered with `subagent_send`.                                              |
| `scenarios/pr-watch.test.ts`              | pi-git through pi-work: a watched PR's report starts the next turn, here and in a child.                                        |
| `scenarios/review-request.test.ts`        | pi-git's `git.attention` through pi-surface to `/attention`: request, push, resume.                                             |
| `scenarios/todo-reply.test.ts`            | pi-todo's `todo.attention` and `todo.unblock` through pi-work: a reply wakes the agent once.                                    |
| `scenarios/context-cards.test.ts`         | One `todo`, `stash`, `git` and `subagent` card each, written once after compaction.                                             |
| `scenarios/paseo-profile-handoff.test.ts` | paseo/pi-provider's startup agent model hands off at final idle without resetting pi-subagent's applied profile.                |
| `scenarios/paseo-channel.test.ts`         | paseo/pi-provider's internal extension across pi-subagent: the root session connects once, no child.                            |
| `scenarios/paseo-views.test.ts`           | paseo/pi-provider's views across pi-todo and pi-stash: one message per changed view, none unchanged.                            |
| `scenarios/paseo-actions.test.ts`         | paseo/pi-provider's actions and forms: a dismissal, a reply, pi-ask in Paseo only while answered.                               |
| `scenarios/paseo-attention.test.ts`       | paseo/pi-provider's owed count and saved attention across pi-todo: a waiting task, kept, answered; answers sent as one message. |
| `scenarios/paseo-homebase.test.ts`        | paseo/pi-provider's saved counts across pi-todo and pi-job, and pi-git's saved worktrees, as the Homebase plugin reads them.    |

Assert on what the model was sent (`requests()`) and on tool runs
(`toolRuns()`, or `childRuns` for a subagent's transcript), not on extension
internals, so the scenarios survive refactors. `support/session.ts` opens one
session per test and disposes it when the test ends. The harness allows one open
session per process, so tests in a file run one after another; vitest runs
the files in parallel workers. They all load one copy of the bundle, compiled
before the first test ([how](../CONTRIBUTING.md#tests)); name an extension file a
scenario adds with `bundlePath`.

```bash
npm run test:workspace -- test
```

CI runs this workspace whenever any extension or package changes. Nothing here
is in the bundle manifest, and `verify:bundle` fails if it ever is.
