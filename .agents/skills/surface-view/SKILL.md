---
name: surface-view
description: Publish an extension's state as a pi-surface view (widget, explorer, detail, summary, form or attention) and its behaviour as named actions, so the dashboard, Paseo and any other renderer show it with no change of their own. Covers choosing the kind, ids, live marks for process-bound state, wiring on session_start/session_shutdown, announcing changes, size limits, the places Paseo's plugin names views, tests and checking the result in the dashboard and Paseo. Use when an extension's state should appear outside the terminal, when adding counts to a dashboard card or Paseo's Pi panel, when a view is missing or stale in the dashboard or Paseo, or when adding an action a remote UI should be able to run.
---

# Publish a view

The terminal draws what an extension hands pi-ui directly. Everything else (the
dashboard, Paseo) draws only what the extension publishes on its
session's bus with [pi-surface](../../../packages/pi-surface/README.md): JSON
views, and actions referenced by id. The dashboard and the Paseo plugin know no
extension, so a well-formed view shows up there by itself.

```mermaid
flowchart LR
  state["Extension state"] --> model["model(): JSON"]
  model --> view["views.define({ id, kind, model })"]
  view --> bus(("pi.events"))
  bus --> dash["Dashboard: widgets left,<br/>explorers and details right,<br/>summary counts on the card"]
  bus --> paseo["Paseo: Pi panel,<br/>Git panel, pills"]
  dash & paseo -- "dispatchAction(ref.action, args)" --> bus
```

## 1. Pick the kind and ids

| Kind        | Model            | Shows up as                                                                             |
| ----------- | ---------------- | --------------------------------------------------------------------------------------- |
| `widget`    | `WidgetModel`    | Dashboard left column                                                                   |
| `explorer`  | `ExplorerModel`  | Dashboard right column and Paseo's Pi panel; details load through `loadDetail`          |
| `detail`    | `DetailModel`    | Dashboard right column, one standalone detail                                           |
| `summary`   | `SummaryModel`   | Counts on the dashboard card and header; Paseo's count rows read specific keys (step 5) |
| `form`      | `FormModel`      | Open questionnaires a consumer can answer (pi-ask's `ask.questions` is the example)     |
| `attention` | `AttentionModel` | What the session owes the user (`<extension>.attention`), on Paseo's Attention screen   |
| `session`   | `SessionModel`   | Owned by pi-system-insights (`system.session`); do not publish another                  |

- View ids are `<extension>.<view>` (`stash.explorer`, `todo.summary`), action ids
  `<extension>.<verb>` (`stash.inspect`, `git.worktree.remove`): lowercase, the
  extension name without `pi-`. Both throw on any other shape.
- If the terminal already draws a widget or explorer from a model, publish that
  same model function. Do not build a second one for remote renderers.
- A summary's count `key`s are an interface: consumers select by key, so never
  rename one without updating its readers (step 5). Present every count even
  at zero, so zero means "none" and an absent view means "not loaded".

## 2. Keep models small and plain

- A model must survive `JSON.parse(JSON.stringify(model))` unchanged: no
  functions, class instances, `undefined` in arrays, `NaN` or `Infinity`.
  Behaviour is an `ActionRef` (`{ action, args? }`): an explorer's `loadDetail`,
  `onOpen`, `marker.onClear`, a form's `submit` and `cancel`.
- Text is untrusted plain text with a semantic `tone`; renderers pick colours.
- Put heavy content (history, file contents) behind `loadDetail`, never in the
  list. A view over `MAX_VIEW_BYTES` (256 KiB) becomes an error entry, and the
  dashboard delivery drops the largest views first when a snapshot is
  over its limit.
- Mark state that exists only while this Pi process runs with `live` (a
  running agent, a ticking clock via `since`, a count of running things), so a
  saved session settles it to stopped. State kept in the session file (a
  task's status, review marks, records) is never `live`. The table under
  "Process-bound state" in the pi-surface README lists what each mark does.

## 3. Wire it to the session

```ts
const views = viewRegistry(pi.events);
const actions = actionRegistry(pi.events);

const defineSurface = () => {
  views.dispose();
  actions.dispose(); // session_start can run again on the same factory
  actions.define({
    id: "example.inspect",
    title: "Show an item's details",
    parse: (args) => {
      if (!isJsonObject(args) || typeof args.id !== "string") throw new Error("expected { id }");
      return { id: args.id };
    },
    handler: ({ id }) => detailBlocks(id), // JSON (DetailContent for loadDetail), or nothing
  });
  views.define({
    id: "example.explorer",
    kind: "explorer",
    title: "Example",
    model: explorerModel,
  });
  views.define({ id: "example.summary", kind: "summary", title: "Example", model: summaryModel });
};

pi.on("session_start", (_event, ctx) => {
  defineSurface();
  restore(ctx);
});
pi.on("session_shutdown", () => {
  views.dispose();
  actions.dispose();
});

// After every change any model would show, from tools, commands and restores alike:
views.changed("example.explorer");
views.changed("example.summary");
```

- `model()` runs on every read: build from current state, return `undefined`
  when there is nothing to show. It must not announce or change anything.
- Announce after each change, including `restore` on `session_tree`. Consumers
  batch announcements (250 ms), so announcing often is fine. Missing one leaves
  the dashboard and Paseo stale until something else changes.
- An action's `parse` must reject bad input with a clear error; the dashboard
  and Paseo send whatever the view referenced, plus `{ id }` or `{ ids }`.
- `stash` (`extensions/pi-stash/src/index.ts`, `summary.ts`) and `git`
  (`extensions/pi-git/src/view.ts`, `summary.ts`) are compact examples.

## 4. Test it

In the extension's SDK test (a real session on the faux model, see
`extensions/pi-stash/test/sdk.test.ts`), with the session's bus:

```ts
const announced: string[] = [];
onViewChanged(bus, (id) => announced.push(id));
await h.session.prompt("Work");
expect(announced).toContain("example.summary");
expect(listViews(bus)).toEqual([
  { id: "example.explorer", kind: "explorer", title: "Example" },
  { id: "example.summary", kind: "summary", title: "Example" },
]);
const model = readView(bus, "example.explorer");
expect(JSON.parse(JSON.stringify(model))).toEqual(model);
expect(isViewModel("explorer", model)).toBe(true);
await expect(dispatchAction(bus, "example.inspect", { id: "a" })).resolves.toEqual(/* … */);
h.session.dispose(); // shutdown removes them
expect(listViews(bus)).toEqual([]);
```

Unit-test model builders directly with plain data, including the empty case
and every `live` mark. If Paseo reads the counts (step 5), cover the reader in
`paseo-pi/`.

## 5. The places that name views

The dashboard names none. Personal Pi for Paseo names a few, on purpose:

| File                          | What it names                                                   | Change it when…                                        |
| ----------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| `paseo-pi/client/model.ts`    | `PANEL_ORDER`: Pi panel order; `GIT_PANEL_VIEWS`: the Git panel | a new explorer should not sort last, or belongs in Git |
| `paseo-pi/server/displays.ts` | `COUNT_ORDER` and the count keys its rows quote or leave out    | a summary's counts should show in the agent's header   |

Changing `paseo-pi/` means running its own `npm run typecheck` and `npm test`.

## 6. Look at it

- **Dashboard:** add the state to `.agents/skills/tui-screenshot/scenarios/docs/dashboard.ts`
  if it belongs in the README images, then
  `node .agents/skills/tui-screenshot/scripts/docs-images.mjs dashboard dashboard-detail`
  and open both PNGs. A view whose provider failed shows its error in place.
- **Paseo:** the `paseo-screenshot` skill runs a live session with the plugin;
  check the Pi panel section or count row it should appear in.
- **Docs:** list the views and actions in the extension README's reference
  section, and the summary's count keys in a table (see pi-stash's README).
