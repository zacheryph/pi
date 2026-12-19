# Homebase for Paseo

A Paseo sidebar that lists only what is open, sorted by what needs you. Your projects
live in one directory, your homebase, and take no room until you open something in them.

![The Homebase sidebar beside the Homebase screen: four workspaces, two waiting for an answer and two working, each with its project, host and badges; on the right the three projects with their repositories and open workspaces](../docs/images/paseo/homebase.png)

## At a glance

- **Each workspace** shows its title and age, its project and host, and a line of
  badges: questions, open pull requests, subagents, background jobs, worktrees and
  tasks done. A badge with nothing to count is not shown.
- **The dot** is amber when it needs you, red when it failed, a blue ring while it works,
  green when it finished and you have not looked, and small and grey after that.
- **Sort** by Attention (needs you, then working, then finished, the newest first in each)
  or by Age. The same menu has **Archived**.
- **Archive** a workspace with the button that replaces its age when you point at it; hold
  the row on a phone. It asks first only when that would stop work or could not be undone.
  **Undo** shows for ten seconds, and **Archived** restores any of them later.
- **Merged worktrees** go with the workspace you archive, when nothing in them is
  uncommitted. The notice says how many go and stay.
- **`+`** opens a new workspace in one of your projects.
- **The Homebase screen** lists every project with its repositories and open workspaces, creates new
  ones, and **Ask Homebase** opens a session that manages them.
- **The Command Center** has **Open Homebase** and a command that switches between this
  sidebar and Paseo's.
- **Install** it with plugins on in Paseo (0.21 or later):
  `paseo plugin install <checkout>/paseo-homebase`. Then pick **Homebase** under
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

The worktrees [pi-git](../extensions/pi-git/README.md) made for the workspace's agents are
removed 15 seconds later, when Undo has passed, but only those that are merged and clean:

1. nothing is uncommitted, untracked files included, and the worktree is on its own branch;
2. GitHub, asked through `gh`, says a pull request of that branch merged and none is open;
3. the merge has every commit in the worktree, so work added after it keeps it;
4. no other open workspace or agent is in it.

Ignored files such as `node_modules` go with the worktree. The branch always stays, and
removal is never forced. Anything that cannot be checked is kept, and each worktree is
checked again right before it goes. The notice says what will happen:
`1 merged worktree will be removed, 1 stays: uncommitted changes`. A workspace you restore
later does not get a removed worktree back; its branch is still there.

This happens however the workspace is archived, from Paseo's own menus too, on every host
that has this plugin. It also works for agents that stopped before their pull request
merged, which pi-git's own [retirement](../extensions/pi-git/README.md#retiring-merged-worktrees)
cannot reach. Turn it off with **Remove merged worktrees** under Settings > Plugins >
Homebase.

Undo, Restore and **Archived** reach only the host this plugin runs on. A workspace on
another host can be archived, after a question.

## Where the badges come from

```mermaid
flowchart LR
  bundle["pi-todo, pi-git, pi-subagent,<br/>pi-job, pi-ask"] -- "summary views" --> pi["paseo-pi<br/>Personal Pi"]
  pi -- "counts.* and attention.*<br/>in agent metadata" --> paseo[("Paseo's agents")]
  paseo --> sidebar["paseo-homebase<br/>sidebar"]
  ledger[("Pi session files")] -- "pi-git's worktrees" --> server
  files[("Homebase files")] --> server["paseo-homebase<br/>server"] --> sidebar
```

| Badge         | Counts                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Question      | Open questions, and everything an [`attention.<name>`](../paseo-attention/README.md) list asks of you except pull requests |
| Pull requests | Open ones; amber when `attention.git` says one waits for you                                                               |
| Subagents     | Running, queued or waiting                                                                                                 |
| Jobs          | Running commands and watches, or the background work Paseo itself counts if that is more                                   |
| Worktrees     | Those the session holds that are still on disk                                                                             |
| Tasks         | Done and total                                                                                                             |

[Personal Pi](../paseo-pi/README.md#what-is-owed) writes these to each agent's metadata.
Agents on other providers are listed with their state, and without the badges nobody counts.
An agent that stopped before Personal Pi wrote counts has none until it is opened again.

The plugin SDK has no calls to add a project, to list, undo and restore archived
workspaces, or to find an agent's session file. The server part makes those with Paseo's own client, loaded from the running
installation, on a local connection that lasts one call (`server/daemon.ts`).
