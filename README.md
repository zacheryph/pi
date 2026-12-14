# Personal Pi Extensions

![Pi's todo and subagent widgets tracking a rendering audit](docs/images/banner.png)

A bundle of extensions for [Pi](https://pi.dev), the coding agent. One install
gives your agent a task list you can watch, background subagents, background
jobs that wake it when they finish, a place to park large output, Git worktrees
and pull request tracking, questions it can ask you, and a dashboard of every
running session. You can see all of it in your terminal, a browser or
[bb](https://getbb.app).

![A session with tasks, three background agents and the watch overlay](docs/images/subagent-watch.png)

## Install

```bash
pi install git:github.com/zacheryph/pi
```

Then start Pi as usual. To try it without installing, run `pi -e .` from a
checkout. Requires Pi 1.4.0+ and Node.js 24+.

<details>
<summary>Install from a local checkout, update, or switch</summary>

From a checkout you want to edit, with bb installed and running:

```bash
npm run setup
```

Run it again after pulling or editing. It installs dependencies, registers the
checkout with Pi, and builds and installs the bb plugins,
[Pi surface](bb-plugin/README.md), [Ideas](bb-ideas/README.md) and
[Personal Pi](bb-personal-pi/README.md). It prints what changed and whether to
run `/reload` in open Pi sessions. Pi loads files directly from the checkout. bb
uses built copies of its plugins.

Use `npm run setup:pi` to register the checkout without bb, `npm run setup:bb`
to reinstall the bb plugins, or `npm run deps` to install dependencies alone.
The setup commands use the Pi installed in this checkout. You can also register
an already prepared checkout with `pi install /absolute/path/to/checkout`.

A Git install loads its own managed checkout. Push your changes, then
`pi update git:github.com/zacheryph/pi`. To switch from Git to local, first run
`pi remove git:github.com/zacheryph/pi`; `pi list` shows what is installed.

Load only one copy of the bundle, and no other subagents, `todo` or
background-jobs extension beside it: their tools and commands would conflict.
Coming from `@juicesharp/rpiv-todo`, run `pi remove npm:@juicesharp/rpiv-todo`
first (its plans are not imported).

The commands above install for your user. Add `--local` to install for one
project; project resources load once you trust the project. `pi config` turns
individual extensions in the bundle on or off.

</details>

## What's inside

### Extensions

Each one is independent, and they get better together: subagents take tasks,
work in worktrees, hand back stash handles and ask questions, all tracked in one
place.

|                                                                   | What you get                                                                                                                                                                                                                                                                                                     | You use it through                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [**pi-todo**](extensions/pi-todo/README.md)                       | A dependency-aware task list above the editor that the agent keeps: findings on each task, and the agent, worktree and PRs working on it.                                                                                                                                                                        | `/todo`, `/todo:add`; tools `todo_*`                       |
| [**pi-subagent**](extensions/pi-subagent/README.md)               | Background agents (explore, plan, implement, review, orchestrate, assist, dig) in a live widget, with a watch overlay that tails their work.                                                                                                                                                                     | `Ctrl+Alt+S`, `/subagent:*`; tools `subagent_*`            |
| [**pi-ask**](extensions/pi-ask/README.md)                         | The agent asks you up to four multiple-choice questions in an inline window; a subagent asks its parent instead.                                                                                                                                                                                                 | Arrow keys and Enter; tool `ask`                           |
| [**pi-job**](extensions/pi-job/README.md)                         | Long commands and "wait until…" checks run in the background and wake the agent once when done. No polling, no tokens spent.                                                                                                                                                                                     | `/job`; tools `job_*`                                      |
| [**pi-stash**](extensions/pi-stash/README.md)                     | Large output parked outside the context behind a short handle such as `stash:auth-findings@3f9a1c2b7d01`, read back in slices.                                                                                                                                                                                   | `/stash`; tools `stash_*`                                  |
| [**pi-git**](extensions/pi-git/README.md)                         | Git worktrees for workers that retire once their PRs merge, a ledger of every PR the session touched, PR watches, and one call to ship them.                                                                                                                                                                     | `/git:worktrees`, `/git:prs`; tools `git_*`                |
| [**pi-attention**](extensions/pi-attention/README.md)             | A footer hint while the session owes you something (a PR to review, findings to read), and a list to open or dismiss it.                                                                                                                                                                                         | `/attention`                                               |
| [**pi-tldr**](extensions/pi-tldr/README.md)                       | A one-screen recap of the session, and short automatic session names.                                                                                                                                                                                                                                            | `/tldr`                                                    |
| [**pi-system-insights**](extensions/pi-system-insights/README.md) | Read-only views of the system prompt, tools and skills the model actually has, and the core session view every UI reads.                                                                                                                                                                                         | `/system:prompt`, `/system:tools`, `/system:skills`        |
| [**pi-dashboard**](extensions/pi-dashboard/README.md)             | A local web page of every running session: status, tasks, agents, stash, Git. Answer questions from the browser.                                                                                                                                                                                                 | `/dashboard`, `http://127.0.0.1:7317/`                     |
| [**pi-bb**](extensions/pi-bb/README.md)                           | Everything above inside [bb](https://getbb.app): cards above the composer, a Pi tab, an Attention inbox. Pairs with the bb plugin.                                                                                                                                                                               | [`bb-plugin/`](bb-plugin/README.md), `/bb`                 |
| [**bb Ideas**](bb-ideas/README.md)                                | Capture an idea anywhere in bb with ⌘I, keep it on an Ideas page, and start a thread from it in bb's composer, edited first. Needs no Pi.                                                                                                                                                                        | [`bb-ideas/`](bb-ideas/README.md)                          |
| [**Personal Pi**](bb-personal-pi/README.md)                       | bb's Pi provider as our own, beside bb's built-in Pi in the model picker, so how bb runs Pi can change here.                                                                                                                                                                                                     | [`bb-personal-pi/`](bb-personal-pi/README.md)              |
| [**Personal Pi for Paseo**](paseo-pi/README.md)                   | Paseo's Pi provider as our own, beside Paseo's built-in Pi: agents keep their Pi session when they stop and reopen.                                                                                                                                                                                              | [`paseo-pi/`](paseo-pi/README.md)                          |
| [**Paseo Ideas**](paseo-ideas/README.md)                          | Capture ideas, keep drafts across devices and launch an agent after editing its prompt and settings. A standalone Paseo app; needs no Pi.                                                                                                                                                                        | Ideas sidebar, Command Center, New idea                    |
| [**Now Playing for Paseo**](paseo-now-playing/README.md)          | A small music player in Paseo's sidebar for Spotify, Apple Music or any MPRIS/Windows media player on the Paseo server. Needs no Pi.                                                                                                                                                                             | Sidebar footer **Now Playing**                             |
| [**Work for Paseo**](paseo-work/README.md)                        | What needs you across every agent and provider: answer questions and permission requests in place, open what Personal Pi agents owe you; every workspace's pull request by status; your Jira tickets with sprint filters, and agents started from them. Pills and badges link tickets, agents and pull requests. | Work sidebar, Command Center **Open Work**, composer pills |

### Skills

Skills ship with the bundle; force one with `/skill:<name>`. See the
[skills overview](skills/README.md).

|                                                                           | What it does                                                                                    |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [make-it-easy](skills/make-it-easy/SKILL.md)                              | Turns a goal into roadmap options: make the change easy, then make the easy change.             |
| [execute-roadmap](skills/execute-roadmap/SKILL.md)                        | Carries out a chosen roadmap step by step with subagents, reviews and, if asked, pull requests. |
| [babysit-pr](skills/babysit-pr/SKILL.md)                                  | Drives one pull request to green CI with every review comment handled, without polling.         |
| [creating-agents](extensions/pi-subagent/skills/creating-agents/SKILL.md) | Creates, overrides or hides a subagent type.                                                    |

### Libraries

Shared code the extensions are built on. Nothing here is loaded by Pi on its
own.

|                                                           | What it is for                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [pi-surface](packages/pi-surface/README.md)               | Views as plain JSON plus actions by name, so the terminal, the dashboard and bb draw the same data.         |
| [pi-ui](packages/pi-ui/README.md)                         | The terminal side: widgets, explorers, detail views and inline windows with one look.                       |
| [pi-work](packages/pi-work/README.md)                     | One contract for everything a session waits on; delivers results and wakes the session.                     |
| [pi-session-tree](packages/pi-session-tree/README.md)     | Lets a subagent's extensions find their parent's, and the reverse, inside one Pi process.                   |
| [pi-session-state](packages/pi-session-state/README.md)   | Restore cards after compaction, services along the session tree, replay of saved entries.                   |
| [pi-foundations](packages/pi-foundations/README.md)       | Settings files declared once, model lookup, task links, cmux notifications, command output outside the TUI. |
| [pi-scripted-model](packages/pi-scripted-model/README.md) | A fake model that plays a script, for tests and screenshots with no API key. Development only.              |
| [pi-test-helpers](packages/pi-test-helpers/README.md)     | Shared test fixtures: temp dirs, themes, a fake `ExtensionAPI`, offline SDK sessions. Development only.     |

## How it fits together

Extensions describe what they show as plain JSON **views**
([pi-surface](packages/pi-surface/README.md)). In the terminal
[pi-ui](packages/pi-ui/README.md) draws them; the same views are published on
the session's event bus, where the dashboard and the bb plugin collect and draw
them, and [Personal Pi for Paseo](paseo-pi/README.md) sends them to Paseo's
clients one view at a time; each calls actions by name. Anything a session
waits on (a job, a subagent, a question for the parent, a watched pull request)
is an item in its **work host** ([pi-work](packages/pi-work/README.md)), which
wakes the session when the result arrives.

```mermaid
flowchart LR
  subgraph producers["Extensions"]
    todo[pi-todo]
    subagent[pi-subagent]
    stash[pi-stash]
    git[pi-git]
    ask[pi-ask]
    job[pi-job]
    insights[pi-system-insights]
  end

  work[["pi-work<br/>work host"]]
  surface[["pi-surface<br/>views + actions"]]

  job -- "jobs, watches" --> work
  subagent -- "agent runs" --> work
  ask -- "questions to the parent" --> work
  git -- "watched PRs" --> work
  work -- "wakes the session" --> session((Pi session))

  todo & subagent & stash & git & ask & insights -- views --> surface

  surface -. "the same models" .-> tui["pi-ui<br/>terminal"]
  surface --> attention["pi-attention<br/>status hint, /attention"]
  surface --> dashboard["pi-dashboard<br/>browser"]
  surface --> bb["pi-bb → bb-plugin<br/>bb"]
  surface --> paseo["paseo-pi<br/>Paseo (Personal Pi)"]
```

Subagents are full Pi sessions in the same process, so the extensions also
cooperate across the parent–child line through
[pi-session-tree](packages/pi-session-tree/README.md):

```mermaid
flowchart TB
  parent["Parent session"]
  child["Subagent session"]
  parent -- "subagent_start<br/>(handoff: todo keys, worktree branch)" --> child
  child -- "todo updates on handed-off tasks (pi-todo)" --> parent
  child -- "stash entries adopted upward (pi-stash)" --> parent
  child -- "ask → question for the parent (pi-ask)" --> parent
  child -- "worktrees and PRs handed up (pi-git)" --> parent
  child -- "completion message (pi-subagent + pi-work)" --> parent
```

Inside a session, an extension tells pi-todo what belongs to an agent's work
through the task-links module in
[pi-foundations](packages/pi-foundations/README.md). pi-git announces each
worker's worktree and pull requests with their state; pi-todo shows them on
every task that agent held, in the widget, `/todo`, the model's notes and bb's
Todos card. pi-git also retires a worktree once its pull requests
merge, and the link then reads `removed`.

```mermaid
flowchart LR
  start["subagent_start<br/>handoff: { todo, worktree }"] --> git[pi-git]
  start --> todo[pi-todo]
  git -- "task-links:announce<br/>worktree feat/login (1 unpushed)<br/>PR #42 (checks running)" --> todo
  todo -- "links on the agent's tasks" --> shown["Todos widget, /todo,<br/>todo_list, bb"]
```

### Who imports what

[Paseo Ideas](paseo-ideas/README.md) is a standalone Paseo app alongside the
Personal Pi provider. Its native screens use its own server operations and
server file; it imports no bundle libraries and works with Paseo's enabled
providers independently of Pi or Personal Pi.

```mermaid
flowchart LR
  clients["Paseo clients<br/>Ideas screens"] <-->|"live lists + draft operations"| ideas["paseo-ideas<br/>server"]
  ideas <-->|"durable state"| file["PASEO_HOME<br/>plugin-data/ideas/state.json"]
  ideas -->|"create + known-agent lookup"| host["Paseo<br/>workspace agents"]
```

[Work for Paseo](paseo-work/README.md) is another standalone app. It imports no
bundle libraries either: it reads Paseo's own agent and workspace lists
(pending questions, errors, pull requests, the `pi.attention` metadata that
Personal Pi writes, kept as a byte-identical copy of its contract) and Jira
through `twg`.

```mermaid
flowchart LR
  paseo["Paseo daemon<br/>agent and workspace lists"] -->|"permission requests, errors,<br/>pull requests, metadata"| work["paseo-work<br/>server"]
  pi["paseo-pi<br/>pi.attention metadata"] -->|"written on each agent"| paseo
  twg["twg<br/>Jira"] -->|"my tickets"| work
  work <-->|"rows, tickets, links"| screens["Paseo clients<br/>Work screen, pills, badges"]
  work -->|"answers, agents, worktrees"| paseo
```

Every extension in the bundle imports
[pi-foundations](packages/pi-foundations/README.md); pi-git and pi-todo also
share its task-links module (`#foundations/task-links`), one to announce links
and the other to show them. Beyond that, each imports these packages. The last
row is not a bundle extension: it is the Pi extension Personal Pi for Paseo
starts Pi with (`paseo-pi/pi/`), which imports pi-surface and nothing else, not
even pi-foundations.

| Extension          | pi-surface | pi-ui | pi-work | pi-session-state | pi-session-tree |
| ------------------ | :--------: | :---: | :-----: | :--------------: | :-------------: |
| pi-ask             |     ●      |   ●   |    ●    |                  |        ●        |
| pi-attention       |     ●      |   ●   |         |                  |                 |
| pi-bb              |     ●      |       |         |                  |                 |
| pi-dashboard       |     ●      |       |         |                  |                 |
| pi-git             |     ●      |   ●   |    ●    |        ●         |                 |
| pi-job             |            |   ●   |    ●    |                  |        ●        |
| pi-stash           |     ●      |   ●   |         |        ●         |        ●        |
| pi-subagent        |     ●      |   ●   |    ●    |        ●         |        ●        |
| pi-system-insights |     ●      |   ●   |         |                  |                 |
| pi-tldr            |            |   ●   |         |                  |                 |
| pi-todo            |     ●      |   ●   |    ●    |        ●         |        ●        |
| paseo-pi (`pi/`)   |     ●      |       |         |                  |                 |

```mermaid
flowchart BT
  surface[pi-surface]
  tree[pi-session-tree]
  foundations[pi-foundations]
  ui[pi-ui]
  state[pi-session-state]
  work[pi-work]
  ui --> surface
  ui --> foundations
  foundations -. "text helpers" .-> ui
  foundations -. "formatBytes" .-> surface
  state --> tree
  work --> state
  work --> tree
  work --> foundations
```

pi-surface and pi-session-tree depend on nothing; pi-surface does not even
import Pi, so the dashboard's hub and the bb plugin can use it outside Pi.
pi-foundations takes its display size (`formatBytes`) from pi-surface, so a
size reads the same in the terminal, the dashboard and bb. The
arrows only point this way: a package never imports an extension, and the
dashboard hub, the bb plugin and Personal Pi for Paseo (whose own Pi extension
reads the session's views) reach the repository only through pi-surface.
`npm run verify:bundle` checks both.

## Working on this repository

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, checks, tests,
screenshots and how to add an extension.

## License

The vendored subagents code, todo engine and jobs code keep their upstream MIT
licenses: [pi-subagent](extensions/pi-subagent/LICENSE),
[pi-todo](extensions/pi-todo/LICENSE), [pi-job](extensions/pi-job/LICENSE).
pi-git's GitHub retry classifier (`extensions/pi-git/src/retry.ts`) is copied
from `@gotgenes/pi-github-tools` and keeps its MIT notice in the file.
The Personal Pi bb provider is bb's Pi provider and keeps bb's MIT license:
[bb-personal-pi](bb-personal-pi/LICENSE). The Personal Pi Paseo provider is
Paseo's Pi provider and keeps its Apache-2.0 license: [paseo-pi](paseo-pi/LICENSE).
Now Playing for Paseo is ported from `bb-plugin-now-playing` and keeps its MIT
license: [paseo-now-playing](paseo-now-playing/LICENSE).
