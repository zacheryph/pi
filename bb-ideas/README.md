# Ideas (bb plugin)

Capture a thought in [bb](https://getbb.app) without leaving what you are
working on, find it later on an **Ideas** page, and start a thread from it in
bb's own composer, edited first. It needs no Pi and works on any bb project and
provider.

![The capture form over a thread, with the thread's unfinished reply still in its composer](../docs/images/bb/ideas-capture.png)

![The Ideas page: three ideas not yet started, each with its project and a Start Thread or Choose Project… button](../docs/images/bb/ideas-page.png)

![Starting a thread from an idea: bb's composer seeded with the idea, edited, on the idea's project](../docs/images/bb/ideas-start.png)

![The Archived tab: one line per archived idea with its project, the day it was archived, Restore, and Open Thread for ideas that had one, ten at a time with Show More](../docs/images/bb/ideas-archived.png)

Plugin id `ideas`, package `bb-plugin-ideas`. It is its own package with its own
toolchain, not one of the bundle's npm workspaces, and it imports nothing from
the rest of the repository.

## At a glance

| You                   | What happens                                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Press **Mod+I** (⌘I)  | The capture form opens over the current page with the project in view selected. Pages without a project (the New thread screen) select none.                                                                           |
| Press **Mod+Shift+I** | The same form with no project selected.                                                                                                                                                                                |
| Type and press Enter  | The idea is saved; Shift+Enter adds a line. Cancel or Escape closes the form. Either way, an unfinished reply in the composer stays as it was.                                                                         |
| Press **Mod+Enter**   | **Start Thread** in the form: the idea is saved and its start view opens, as below.                                                                                                                                    |
| Open **Ideas**        | **Not Started** lists ideas newest first, each with its project's current name; **Started** lists ideas with a thread; **Archived**, at the right, lists ideas you put away. The page has its own **New Idea** button. |
| **Start Thread**      | bb's composer opens on the idea's project with the idea as its prompt. Edit the prompt, project, model or environment; nothing is sent until you submit.                                                               |
| **Choose Project…**   | For an idea with no project, or one bb no longer lists: pick a project (or **No Project**) first, then the composer opens.                                                                                             |
| Submit                | The thread starts, bb opens it, and the idea moves to **Started** in every open client. A failed start keeps the idea and your edited prompt.                                                                          |
| **Open Thread**       | On a started idea: opens its thread. A started idea cannot start a second thread.                                                                                                                                      |
| **Archive**           | On any idea, started or not: moves it to **Archived** in every open client. A started idea's thread is left alone; archiving or deleting that thread in bb archives the idea too.                                      |
| Open **Archived**     | One line per idea, last archived first, ten at a time; **Show More** adds ten. **Restore** moves an idea back to **Not Started** or **Started**; **Open Thread** opens the thread of an idea that had one.             |
| Open the palette      | Both commands are listed as "Ideas: New Idea for This Project" and "Ideas: New Idea Without a Project". Rebind them in Settings → Keyboard.                                                                            |

On Windows and Linux, a browser may open its developer tools on Ctrl+Shift+I
before bb sees it; rebind that command there.

Each idea keeps its own composer draft, so leaving the start view, cancelling or
switching between ideas keeps every edit. Drafts live in the browser, like
bb's own. [The roadmap](../docs/roadmaps/2026-11-29-bb-ideas.md) has the plan
the plugin was built from.

## Reference

- **Storage.** One SQLite table in the plugin's database (`store.ts`): id, text,
  optional project id, creation time, and for a started idea the claim time,
  thread id, start time and archive time. Archived ideas are kept. Ideas outlive the thread that was open when they
  were captured, and survive bb restarts and plugin reloads.
- **Starting once.** bb's `threads.spawn` has no idempotency key, so `start`
  claims the idea before it spawns and records the thread id before it
  answers; a second submit or a second client is refused while the claim holds.
  Each thread carries `{ ideaId }` as this plugin's metadata. A launch cut short
  after bb made the thread is recovered from it: by a lookup of this plugin's
  newest threads when spawn fails, by the `thread.created` event, and at load.
  When bb cannot say whether the thread exists, the idea stays **Starting…**;
  after two minutes the page offers **Check Again**, which records the thread
  or frees the idea.
- **Projects.** An idea keeps bb's project id; the page shows the project's
  current name. An idea captured on a thread in bb's personal project is saved
  with no project. A project bb no longer lists shows as "Project No Longer in
  bb".
- **Archiving.** `archive` and `restore` set and clear the archive time.
  `archive` is refused while an idea is being started, and `start` refuses an
  archived idea. The
  `thread.archived` and `thread.deleted` events archive the idea whose thread it
  is, and at load the plugin archives ideas whose threads bb archived while it
  was not running (from this plugin's 100 newest archived threads).
- **RPC** (`contract.ts`): `ideas` (tag `ideas`: not started, started, and the
  archived count), `archived` (tag `ideas`: the newest `limit` archived ideas),
  `projects` (bb's projects without the personal one, plus the personal
  project's id for No Project), `create` (refuses blank text; text is trimmed
  and at most 4,000 characters), `start` (the composer's request, forwarded to
  `threads.spawn`), `recover` (Check Again), `archive` and `restore`. Every change invalidates
  `ideas`, so every open client updates.
- **Frontend** (`app.tsx`): two app commands, one app overlay holding the
  capture form, and the `ideas` navigation panel. The commands and the page's
  button share one capture state created in the app factory. The panel's
  subPath picks the view (`""`, `started`, `archived`, `start/<idea id>`), so browser back
  walks between them. The start view renders bb's
  `experimental_NewThreadComposer` with the draft key `ideas:idea:<idea id>`.
