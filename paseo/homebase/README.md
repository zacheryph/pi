# Homebase for Paseo

A Paseo sidebar that lists only what is open, sorted by what needs you. Your projects
live in one directory, your homebase, and take no room until you open something in them.

![The Homebase sidebar beside the Homebase screen: four workspaces, two waiting for an answer and two working, each with its project, host and badges; on the right the three projects with their repositories and open workspaces](../../docs/images/paseo/homebase.png)

## At a glance

- **Each workspace** shows its title and age, its project and host, and a line of
  badges: questions, open pull requests, subagents, background jobs, worktrees and
  tasks done. A badge with nothing to count is not shown.
- **The dot** is amber when it needs you, red when it failed, a blue ring while it works,
  green when it finished and you have not looked, and small and grey after that.
- **Sort** by Attention (needs you, then working, then finished, the newest first in each)
  or by Age. The same menu has **Archived**.
- **Rename workspace** and **Archive** are in the menu when you right-click a row or hold it
  on a phone.
- **Archive** also has a button that replaces the workspace's age when you point at it.
  It asks first only when that would stop work or could not be undone.
  **Undo** shows for ten seconds, and **Archived** restores any of them later.
- **Merged worktrees** go with the workspace you archive, by pi-git's own rule. The notice says how many go and stay.
- **`+`** opens a new workspace in one of your projects.
- **The Homebase screen** lists every project with its repositories and open workspaces, creates new
  ones, and **Ask Homebase** opens a session that manages them.
- **The Command Center** has **Open Homebase** and a command that switches between this
  sidebar and Paseo's.
- **Install** it with plugins on in Paseo (0.21 or later):
  `paseo plugin install <checkout>/paseo/homebase`. Then pick **Homebase** under
  Settings > Sidebar > View.

## Your homebase

One directory, `~/homebase` unless you choose another under Settings > Plugins >
Homebase. **Set up Homebase** creates it, keeps whatever is already there, and makes it a
Git repository when it is not one:

```text
homebase/
├── AGENTS.md                    how agents create, park and manage projects
└── projects/
    └── storefront/
        ├── AGENTS.md            what the project is for, and its repositories
        └── .agents/skills/      skills only this project needs
```

A project is a goal, not a repository: its sessions start in its directory, so they read
its `AGENTS.md` and skills, and work in worktrees of the repositories it lists. The
files are all there is. Edit them, or have an agent do it, and the screen follows:

| In the project's `AGENTS.md`        | Shows as                                         |
| ----------------------------------- | ------------------------------------------------ |
| The `#` heading                     | Its name                                         |
| The first line of text              | What it is for                                   |
| `Status: parked`                    | Under **Parked**, and not in the `+` menu        |
| The list under a `## Repos` heading | Its repositories: the path that starts each line |

Opening a workspace registers the project's directory as a Paseo project under that name,
unless you named it in Paseo yourself.

## What archiving does

Paseo archives the workspace with its agents and terminals, and stops what they run. The
project's directory and pull requests stay. A worktree Paseo made itself is removed, unless
it has uncommitted changes, and is made again on restore. Undo and Restore bring the
conversation back, not work that was stopped.

The worktrees [pi-git](../../extensions/pi-git/README.md) made for the workspace's agents are
removed 15 seconds later, when Undo has passed, if pi-git would remove them itself. The
[rule](../../extensions/pi-git/README.md#retiring-merged-worktrees) is pi-git's own code: every
pull request joined to the worktree has merged or closed, one of them merged from its branch,
and nothing in it is uncommitted. The branch always stays, and removal is never forced.

pi-git applies the rule only while a session runs. Homebase asks GitHub through `gh` what
became of the pull requests since, so it also works for an agent that stopped before its
pull request merged. It follows the worktree root and `retireMergedWorktrees` that pi-git
recorded in the session. A session that last ran before pi-git recorded them keeps its
worktrees until it has run once more.

The notice says what will happen, and why a worktree stays:
`1 merged worktree will be removed, 1 stays: uncommitted changes`. Each is checked again right
before it goes, and what cannot be checked stays. A workspace you restore later does not get
a removed worktree back, and its badge no longer counts it; the branch is still there.

This happens however the workspace is archived, from Paseo's own menus too, on every host
that has this plugin.

Undo, Restore and **Archived** reach only the host this plugin runs on. A workspace on
another host can be archived, after a question.

## Where the badges come from

```mermaid
flowchart LR
  bundle["pi-todo, pi-git, pi-subagent,<br/>pi-job, pi-ask"] -- "summary views" --> pi["paseo/pi-provider<br/>Personal Pi"]
  pi -- "counts.* and attention.*<br/>in agent metadata" --> paseo[("Paseo's agents")]
  paseo --> sidebar["paseo/homebase<br/>sidebar"]
  ledger[("Pi session files")] -- "pi-git's worktrees" --> server
  files[("Homebase files")] --> server["paseo/homebase<br/>server"] --> sidebar
```

| Badge         | Counts                                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| Question      | Open questions, and everything an [`attention.<name>`](../attention/README.md) list asks of you except pull requests |
| Pull requests | Open ones; amber when `attention.git` says one waits for you                                                         |
| Subagents     | Running, queued or waiting                                                                                           |
| Jobs          | Running commands and watches, or the background work Paseo itself counts if that is more                             |
| Worktrees     | Those the session holds that are still on disk                                                                       |
| Tasks         | Done and total                                                                                                       |

[Personal Pi](../pi-provider/README.md#what-is-owed) writes these to each agent's metadata.
Agents on other providers are listed with their state, and without the badges nobody counts.
An agent that stopped before Personal Pi wrote counts has none until it is opened again.

The plugin SDK has no calls to add a project, to list, undo and restore archived
workspaces, or to find an agent's session file. The server part makes those with Paseo's own client, loaded from the running
installation, on a connection to the daemon's local owner socket that lasts one call, so a daemon
password is not needed (`server/daemon.ts`).
