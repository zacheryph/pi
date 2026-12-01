# Ideas (bb plugin)

Capture a thought in [bb](https://getbb.app) without leaving what you are
working on, and find it later on an **Ideas** page. It needs no Pi and works on
any bb project and provider.

![The capture form over a thread, with the thread's unfinished reply still in its composer](../docs/images/bb/ideas-capture.png)

![The Ideas page listing three ideas not yet started, each with its project](../docs/images/bb/ideas-page.png)

Plugin id `ideas`, package `bb-plugin-ideas`. It is its own package with its own
toolchain, not one of the bundle's npm workspaces, and it imports nothing from
the rest of the repository.

## At a glance

| You                   | What happens                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Press **Mod+I** (⌘I)  | The capture form opens over the current page with the project in view selected. Pages without a project (the New thread screen) select none.   |
| Press **Mod+Shift+I** | The same form with no project selected.                                                                                                        |
| Type and press Enter  | The idea is saved; Shift+Enter adds a line. Cancel or Escape closes the form. Either way, an unfinished reply in the composer stays as it was. |
| Open **Ideas**        | The sidebar page lists ideas not yet started, newest first, each with its project's current name, and has its own **New idea** button.         |
| Open the palette      | Both commands are listed as "Ideas: new idea for this project" and "Ideas: new idea without a project". Rebind them in Settings → Keyboard.    |

On Windows and Linux, a browser may open its developer tools on Ctrl+Shift+I
before bb sees it; rebind that command there.

Starting a thread from an idea, and the **Started** list, are the next steps of
[the roadmap](../docs/roadmaps/2026-11-29-bb-ideas.md).

## Reference

- **Storage.** One SQLite table in the plugin's database (`store.ts`): id, text,
  optional project id and creation time. Ideas outlive the thread that was open
  when they were captured, and survive bb restarts and plugin reloads.
- **Projects.** An idea keeps bb's project id; the page shows the project's
  current name. An idea captured on a thread in bb's personal project is saved
  with no project. A project bb no longer lists shows as "Project no longer in
  bb".
- **RPC** (`contract.ts`): `ideas` (tag `ideas`), `projects` (bb's projects
  without the personal one) and `create` (refuses blank text; text is trimmed and
  at most 4,000 characters). Saving invalidates `ideas`, so every open client
  updates.
- **Frontend** (`app.tsx`): two app commands, one app overlay holding the
  capture form, and the `ideas` navigation panel. The commands and the page's
  button share one capture state created in the app factory.
