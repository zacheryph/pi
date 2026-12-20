# pi-worktrees

What [pi-git](../../extensions/pi-git/README.md) records of a session's worktrees and
pull requests, and the one rule for when a worktree may be removed. Anything that removes a
worktree nobody asked to remove uses it, so a worktree one part keeps is never removed by
another. It imports neither Pi nor another package.

```ts
import { atRisk, inspect, removeWorktree } from "pi-worktrees/remove";
import { dueToRetire } from "pi-worktrees/retire";
import { readSessionFile } from "pi-worktrees/session-file";

// A saved session: its worktrees, its pull requests and the settings pi-git recorded.
const { worktrees, prs, policy } = await readSessionFile(file);
// Those whose pull requests all settled, one of them merged from the worktree's own branch.
const due = dueToRetire([...worktrees.values()], [...prs.values()], repositories, policy.root);
// What removing one would lose; removeWorktree refuses then, and always keeps the branch.
const found = await inspect(path, base);
```

```mermaid
flowchart LR
  git["pi-git<br/>while a session runs"] -- "git:ledger, git:retirement" --> file[("Pi session file")]
  file --> home["paseo-homebase<br/>after its workspace is archived"]
  git --> rule["dueToRetire, atRisk,<br/>removeWorktree"]
  home --> rule
```

| Module         | What it holds                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `ledger`       | The worktree record, and its shape check                                                                   |
| `prs`          | The pull request record, and how two readings of one merge                                                 |
| `fold`         | The latest record of each, from a session's entries                                                        |
| `join`         | Which pull requests belong to which worktrees                                                              |
| `retire`       | `dueToRetire`: the rule, in [pi-git's README](../../extensions/pi-git/README.md#retiring-merged-worktrees) |
| `policy`       | The settings the rule follows: the worktree root, and whether merged worktrees retire at all               |
| `remove`       | What removal would lose, and removal                                                                       |
| `session-file` | All of it from a session file, for a process that is not running the session                               |
| `git`          | The Git commands behind these, and a repository's GitHub identity                                          |

The rule does not know whether an agent is at work in a worktree. The caller does: pi-git
waits for the agents bound to it, and Homebase runs once Paseo has stopped the session.
