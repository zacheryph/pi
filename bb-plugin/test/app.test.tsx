// @vitest-environment jsdom
import {
  loadPluginApp,
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settleSnapshot } from "pi-surface/settle";
import type {
  AttentionResult,
  DeliverySnapshot,
  SessionSummary,
  SurfaceRequest,
  ViewEntry,
} from "../contract.ts";
import type { AttentionModel } from "pi-surface/attention";
import { threadAttention } from "../attention.ts";
import { fixtureResponder, fixtureSnapshot } from "../fixture.ts";
import { AttentionDetail, useDetailLoads } from "../ui/attention-detail.tsx";
import type { AttentionActions } from "../ui/attention-rules.ts";
import { duration } from "../ui/format.ts";
import { toAnswer } from "../ui/questionnaire.tsx";
import { RowBadge } from "../ui/row-badge.tsx";
import { HIDE_COLLAPSE_ROW_CLASS } from "../ui/stack-cards.tsx";
import {
  countText,
  openQuestionnaires,
  profileName,
  runningAgents,
  sessionModel,
  stashEntries,
  todoProgress,
} from "../views.ts";

afterEach(cleanup);

const THREAD = "thr_demo";
const NOW = Date.UTC(2026, 10, 13, 12);
const fixture = fixtureSnapshot(NOW);

type Source = "live" | "fixture" | "saved";

/** Test handlers take the wire input, as the host hands it over. */
function rpcFor(
  snapshot: DeliverySnapshot | null,
  source: Source = "fixture",
): PluginRpcTestHandlers<PluginRpcContract> {
  const respond = fixtureResponder(NOW);
  const row: SessionSummary = {
    threadId: THREAD,
    source,
    connected: source !== "saved",
    updatedAt: NOW,
    cwd: "/work/webhooks",
    name: "Webhook retry queue",
    profile: "orchestrate",
    status: "tool",
    todos: { done: 3, total: 7, active: "Move retries into the queue worker" },
    runningAgents: 2,
    questions: 1,
    attention: { blocking: 1, owed: 2 },
  };
  return {
    snapshot: (input: unknown) => {
      const { threadId } = input as { threadId: string };
      return {
        snapshot: threadId === THREAD ? snapshot : null,
        source: threadId === THREAD && snapshot ? source : null,
        connected: !!snapshot && source !== "saved",
      };
    },
    sessions: () => ({ sessions: snapshot ? [row] : [] }),
    attention: () =>
      snapshot
        ? threadAttention({ threadId: THREAD, snapshot, source, connected: source !== "saved" })
        : { rows: [], blocking: 0, owed: 0, more: 0 },
    dismiss: () => ({ queued: source === "saved" }),
    reply: (input: unknown) => {
      if ((input as { text: string }).text === "refuse")
        throw new Error("That item changed since it was shown; look at it again.");
      return {};
    },
    request: (input: unknown) => ({
      value: (respond((input as { request: SurfaceRequest }).request as never) ?? null) as never,
    }),
  };
}

/** The fixture without some views, or with others in their place. */
function withViews(drop: readonly string[], add: readonly ViewEntry[] = []): DeliverySnapshot {
  return {
    ...fixture,
    views: [...fixture.views.filter((view) => !drop.includes(view.id)), ...add],
  };
}

const app = await loadPluginApp(() => import("../app.tsx"));
const threadComposer = { scope: { kind: "thread" as const, threadId: THREAD } };
const contextProps = {
  threadId: THREAD,
  projectId: "proj",
  environment: null,
  segments: [],
  isExpanded: false,
  onToggle: () => {},
};
const cardProps = { threadId: THREAD, projectId: "proj", environment: null };
const panel = (path: string) => app.navPanels.find((candidate) => candidate.path === path)!;
const cardSection = (id: string) =>
  app.threadContextCardSections.find((candidate) => candidate.id === id)!;
const gitSection = cardSection("git");

function segment(snapshot: DeliverySnapshot) {
  return renderSlot({ component: app.threadContextSegments[0]!.summary }, contextProps, {
    rpc: rpcFor(snapshot),
  });
}

function tab(snapshot: DeliverySnapshot | null, source: Source = "fixture", index = 0) {
  return renderSlot(
    app.tabs[index]! as never,
    { threadId: THREAD, environment: null },
    { rpc: rpcFor(snapshot, source) },
  );
}

/** The Pi Git tab: pull requests, worktrees and stash. */
const gitTab = (snapshot: DeliverySnapshot | null, source: Source = "fixture") =>
  tab(snapshot, source, 1);

const PI_SECTIONS = ["Todos", "Subagents"];
const GIT_SECTIONS = ["Pull requests", "Git worktrees", "Stash"];

/** Section headings in the order the tab draws them. */
function headings(slot: { container: HTMLElement }, labels: readonly string[]): string[] {
  const text = slot.container.textContent ?? "";
  return labels
    .filter((label) => text.includes(label))
    .sort((a, b) => text.indexOf(a) - text.indexOf(b));
}

const requests = (slot: {
  inspection: { rpcCalls: readonly { method: string; input: unknown }[] };
}) =>
  slot.inspection.rpcCalls
    .filter((call) => call.method === "request")
    .map((call) => (call.input as { request: SurfaceRequest }).request);

describe("pi-surface app", () => {
  it("registers one example per slot", () => {
    const [customization] = app.composerCustomizations;
    expect(customization?.banners?.map((banner) => [banner.id, banner.chrome])).toEqual([
      ["todos", "bare"],
      ["subagents", "bare"],
    ]);
    expect(customization?.actions?.map((action) => action.id)).toEqual(["open-session"]);
    expect(customization?.experimental_popups?.map((popup) => popup.id)).toEqual([
      "stash",
      "profile",
    ]);
    expect(customization?.plusMenu?.map((item) => item.id)).toEqual([
      "insert-stash",
      "switch-profile",
    ]);
    expect(app.threadContextSegments.map((slot) => slot.id)).toEqual(["pi"]);
    expect(app.threadContextCardRows.map((slot) => slot.id)).toEqual(["stash"]);
    expect(app.threadContextCardSections.map((slot) => [slot.id, slot.order])).toEqual([
      ["attention", 40],
      ["git", 50],
    ]);
    expect(app.tabs.map((tab) => [tab.id, tab.title, tab.availability, tab.context.kind])).toEqual([
      ["session", "Pi", "fixed", "thread"],
      ["git", "Pi Git", "fixed", "thread"],
    ]);
    expect(app.threadRowMetadata.map((slot) => slot.id)).toEqual(["pi"]);
    expect(app.navPanels.map((panel) => panel.path)).toEqual(["attention"]);
    expect(app.pendingInteractions.map((slot) => slot.id)).toEqual(["questionnaire"]);
  });

  it("draws the todo.widget view as the Todos stack card", async () => {
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const slot = renderSlot(banner, {}, { rpc: rpcFor(fixture), composer: threadComposer });
    // The test host draws bb's card as a section with its title; bb collapses it.
    const card = await slot.findByTestId("bb-collapsible-stack-card");
    expect(card.dataset.active).toBe("true");
    expect(card.querySelector("h3")?.textContent).toBe("Todos · 1 active / 3 pending");
    const list = await slot.findByRole("list", { name: "Todos" });
    const rows = Array.from(list.querySelectorAll(":scope > li"));
    expect(rows).toHaveLength(7);
    // Each task's state is bb's icon in the leading column.
    expect(rows.map((row) => row.firstElementChild?.getAttribute("aria-label"))).toEqual([
      "done",
      "done",
      "done",
      "active",
      "blocked",
      "pending",
      "pending",
    ]);
    expect(list.textContent).toContain("tests: Retry and dead-letter tests ← worker");
    // The key is bold; a task held by a subagent names it at the right, before its status.
    expect(rows[3]!.querySelector(".font-semibold")?.textContent).toBe("worker");
    expect(rows[3]!.children[2]?.textContent).toBe("→ agent a3f2b1c4 · in_progress");
    expect(rows[5]!.lastElementChild?.textContent).toBe("pending");
  });

  it("draws a task's links under its row in the Todos stack card, a pull request opening in bb", async () => {
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const slot = renderSlot(banner, {}, { rpc: rpcFor(fixture), composer: threadComposer });
    const list = await slot.findByRole("list", { name: "Todos" });
    const rows = Array.from(list.querySelectorAll(":scope > li"));
    const worker = rows[3]!;
    // The row's text no longer carries the segment the terminal reads; the line under it does.
    expect(worker.children[1]!.textContent).toBe("worker: Move retries into the queue worker");
    const line = worker.querySelector('[aria-label="Links"]')!;
    expect(line.textContent).toBe(
      "agent a3f2b1c4·runningfeat/retry-worker·uncommitted changesPR #212·checks failing",
    );
    expect(
      Array.from(line.querySelectorAll("[data-link-kind]")).map((item) =>
        item.getAttribute("data-link-kind"),
      ),
    ).toEqual(["agent", "worktree", "pr"]);
    fireEvent.click(await slot.findByRole("button", { name: "PR #212" }));
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "openUrl",
      url: "https://github.com/acme/webhooks/pull/212",
    });
    // A finished agent's task keeps its links; tasks without links have no line.
    expect(rows[1]!.querySelector('[aria-label="Links"]')?.textContent).toBe(
      "agent a1·completedPR #214·approved",
    );
    expect(rows.filter((row) => row.querySelector('[aria-label="Links"]'))).toHaveLength(2);
  });

  it("draws the subagent.widget view as the Subagents stack card", async () => {
    const banner = app.composerCustomizations[0]!.banners![1]!;
    const slot = renderSlot(banner, {}, { rpc: rpcFor(fixture), composer: threadComposer });
    const card = await slot.findByTestId("bb-collapsible-stack-card");
    expect(card.querySelector("h3")?.textContent).toBe("Subagents · 2 active");
    const list = await slot.findByRole("list", { name: "Subagents" });
    expect(list.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(list.textContent).toContain("Map every webhook delivery path");
    expect(list.textContent).toContain("Reading src/admin/replay.ts");
    // The state icon, the clock, the agent type bold with its separator, the activity at the right.
    expect((await slot.findByText("explore")).className).toContain("font-semibold");
    const rows = Array.from(list.querySelectorAll(":scope > li"));
    expect(rows[0]!.children[0]!.getAttribute("aria-label")).toBe("active");
    expect(rows[0]!.children[1]!.textContent).toMatch(/^\d+:\d\d$/);
    expect(rows[0]!.children[2]!.textContent).toBe("explore: Map every webhook delivery path");
    expect(rows[0]!.lastElementChild?.textContent).toBe("Reading src/admin/replay.ts");
  });

  it("draws a saved Subagents card settled: inactive, stopped, no running clock", async () => {
    const saved = settleSnapshot(fixture, NOW);
    const banner = app.composerCustomizations[0]!.banners![1]!;
    const slot = renderSlot(
      banner,
      {},
      {
        rpc: rpcFor(saved, "saved"),
        composer: threadComposer,
      },
    );
    const card = await slot.findByTestId("bb-collapsible-stack-card");
    expect(card.dataset.active).toBe("false");
    expect(card.querySelector("h3")?.textContent).toBe("Subagents");
    const list = await slot.findByRole("list", { name: "Subagents" });
    const rows = Array.from(list.querySelectorAll(":scope > li"));
    expect(rows.map((row) => row.firstElementChild?.getAttribute("aria-label"))).toEqual([
      "stopped",
      "stopped",
    ]);
    expect(rows.map((row) => row.lastElementChild?.textContent)).toEqual(["stopped", "stopped"]);
  });

  it("draws no card for a widget view with nothing to show", async () => {
    const banner = app.composerCustomizations[0]!.banners![1]!;
    const slot = renderSlot(
      banner,
      {},
      {
        rpc: rpcFor(withViews(["subagent.widget"])),
        composer: threadComposer,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slot.container.textContent).toBe("");
  });

  it("draws a stack card only from a widget view, whatever other kinds share its id", async () => {
    // A newer session might offer the card's id as another kind; it is skipped, not drawn as a widget.
    const other = withViews(
      ["todo.widget"],
      [
        {
          id: "todo.widget",
          kind: "summary",
          title: "Tasks",
          model: { counts: [] },
        },
      ],
    );
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const slot = renderSlot(banner, {}, { rpc: rpcFor(other), composer: threadComposer });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slot.container.textContent).toBe("");
  });

  it("insets card bodies and the context segment like bb's card header (12px)", async () => {
    // jsdom has no layout; the bb-screenshot skill's `bb-shot.mjs --check`
    // measures the real pixels in bb.
    const classes = (el: Element | null | undefined) => el?.className.split(/\s+/) ?? [];
    for (const [index, name] of [
      [0, "Todos"],
      [1, "Subagents"],
    ] as const) {
      const banner = app.composerCustomizations[0]!.banners![index]!;
      const slot = renderSlot(banner, {}, { rpc: rpcFor(fixture), composer: threadComposer });
      const list = await slot.findByRole("list", { name });
      // The 12px inset on every side, and bb's collapse row (a second toggle) hidden.
      expect(classes(list)).toEqual(expect.arrayContaining(["p-3", HIDE_COLLAPSE_ROW_CLASS]));
      for (const row of Array.from(list.querySelectorAll(":scope > li"))) {
        expect(classes(row).filter((c) => /^-?(p|px|pl|pr|m|mx|ml|mr)-/.test(c))).toEqual([]);
        // A header-icon-wide leading column, so text starts under the card's title.
        expect(classes(row.firstElementChild)).toEqual(expect.arrayContaining(["size-3.5"]));
      }
      cleanup();
    }
    const button = await segment(fixture).findByRole("button", {
      name: /3\/7 tasks/,
    });
    // bb's CONTEXT_CARD_SEGMENT_CLASS, inside the row's p-1.
    expect(classes(button)).toEqual(expect.arrayContaining(["px-2", "py-1", "min-h-6"]));
  });

  it("reads the context segment from summaries and attention: profile, tasks, agents, a question, reviews", async () => {
    const button = await segment(fixture).findByRole("button", {
      name: /orchestrate/,
    });
    // The handed-off reviews arrive with the attention list, a query of their own.
    await vi.waitFor(() =>
      expect(button.textContent).toBe("orchestrate · 3/7 tasks · 2 agents · question · 3 need you"),
    );
  });

  it("keeps the context segment's counts when the session hides its widgets", async () => {
    const hidden = withViews([
      "todo.widget",
      "subagent.widget",
      "todo.explorer",
      "subagent.explorer",
    ]);
    const button = await segment(hidden).findByRole("button", {
      name: /orchestrate/,
    });
    // The handed-off reviews arrive with the attention list, a query of their own.
    await vi.waitFor(() =>
      expect(button.textContent).toBe("orchestrate · 3/7 tasks · 2 agents · question · 3 need you"),
    );
  });

  it("names the main agent's profile when it has no subagents", async () => {
    const quiet = withViews(
      [
        "subagent.summary",
        "subagent.widget",
        "subagent.explorer",
        "todo.summary",
        "ask.questions",
        "git.attention",
        "todo.attention",
      ],
      [
        {
          id: "subagent.summary",
          kind: "summary",
          title: "Subagents",
          model: {
            counts: [
              { key: "running", label: "running", value: 0, live: true },
              { key: "total", label: "subagents", value: 0 },
            ],
            profile: { name: "review", label: "Reviewer" },
          },
        },
      ],
    );
    const button = await segment(quiet).findByRole("button", {
      name: /Reviewer/,
    });
    expect(button.textContent).toBe("Reviewer");
    const header = (await tab(quiet).findByRole("heading", { level: 2 })).parentElement!;
    expect(header.textContent).toContain("Reviewer · Claude Opus");
  });

  it("renders nothing without a session, in every thread slot", async () => {
    const empty = rpcFor(null);
    const banner = renderSlot(
      app.composerCustomizations[0]!.banners![0]!,
      {},
      { rpc: empty, composer: threadComposer },
    );
    const row = renderSlot(app.threadContextCardRows[0]!, cardProps, {
      rpc: empty,
    });
    const section = renderSlot(gitSection, cardProps, {
      rpc: empty,
    });
    const seg = renderSlot({ component: app.threadContextSegments[0]!.summary }, contextProps, {
      rpc: empty,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const slot of [banner, row, section, seg]) expect(slot.container.textContent).toBe("");
  });

  it("shows the stash count from stash.summary and the Git explorers' items in the context card", async () => {
    const row = renderSlot(app.threadContextCardRows[0]!, cardProps, {
      rpc: rpcFor(fixture),
    });
    const stash = (await row.findByText("Stash")).closest("button");
    expect(stash?.textContent).toContain("4");
    // The tooltip is the summary's own count text, the size formatted as one.
    expect(stash?.getAttribute("title")).toBe("4 entries · 25.3 KiB on this branch");
    const section = renderSlot(gitSection, cardProps, {
      rpc: rpcFor(fixture),
    });
    expect(await section.findByText("webhooks @ feat/retry-worker")).toBeTruthy();
    expect(section.container.textContent).toContain("uncommitted changes; 3 unpushed commits");
    // The pull requests opened here and still in play, with their status as the badge; a row
    // opens its URL. Merged and referenced ones are left to the Pi Git tab.
    for (const label of ["acme/webhooks#212", "acme/webhooks#214"])
      expect(await section.findByText(label)).toBeTruthy();
    for (const label of ["acme/webhooks#209", "acme/platform#88"])
      expect(section.queryByText(label)).toBeNull();
    expect(section.container.textContent).toContain("draft · checks 1 failed, 2 pending, 9 passed");
    fireEvent.click(await section.findByText("acme/webhooks#212"));
    expect(section.inspection.navigateCalls).toContainEqual({
      method: "openUrl",
      url: "https://github.com/acme/webhooks/pull/212",
    });
  });

  it("hides the stash row and Git section when their views are empty or missing", async () => {
    const bare = withViews(["stash.summary", "git.worktrees", "git.prs"]);
    const row = renderSlot(app.threadContextCardRows[0]!, cardProps, {
      rpc: rpcFor(bare),
    });
    const section = renderSlot(gitSection, cardProps, {
      rpc: rpcFor(bare),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(row.container.textContent).toBe("");
    expect(section.container.textContent).toBe("");
  });

  it("inserts the picked stash handle into the draft from the popup", async () => {
    const popup = app.composerCustomizations[0]!.experimental_popups![0]!;
    const slot = renderSlot(popup, {}, { rpc: rpcFor(fixture), composer: threadComposer });
    const filter = await slot.findByRole("combobox", {
      name: "Filter stash entries",
    });
    expect(slot.getAllByRole("option")).toHaveLength(4);
    fireEvent.change(filter, { target: { value: "review" } });
    expect(slot.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(slot.inspection.composer.text).toBe("stash:review-notes@3f9c2a81d0e4 ");
  });

  it("says a thread without stash views has no stash", async () => {
    const popup = app.composerCustomizations[0]!.experimental_popups![0]!;
    const slot = renderSlot(
      popup,
      {},
      {
        rpc: rpcFor(withViews(["stash.explorer", "stash.summary"])),
        composer: threadComposer,
      },
    );
    expect(await slot.findByText("This thread has no Pi stash.")).toBeTruthy();
  });

  const profilePopup = () => app.composerCustomizations[0]!.experimental_popups![1]!;

  it("lists the agent profiles to switch to, without the one running", async () => {
    const slot = renderSlot(profilePopup(), {}, { rpc: rpcFor(fixture), composer: threadComposer });
    const keep = await slot.findByRole("combobox", { name: "What the summary must keep" });
    expect(slot.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "assistLong-running assistant for on-call and everyday questions",
      "digInvestigator for open-ended questions",
    ]);
    expect(slot.container.textContent).toContain("(running orchestrate)");
    expect(requests(slot)).toEqual([{ action: "subagent.profiles", args: null }]);
    // A fixture has no conversation: its refusal shows under the list.
    fireEvent.keyDown(keep, { key: "Enter" });
    expect((await slot.findByRole("alert")).textContent).toBe(
      "This is a fixture session; it has no conversation to compact.",
    );
  });

  it("asks a live session to switch, with what the summary must keep", async () => {
    const live = rpcFor(fixture, "live");
    const rpc = {
      ...live,
      request: (input: unknown) =>
        (input as { request: SurfaceRequest }).request.action === "subagent.switch"
          ? { value: { switching: "dig" } }
          : live.request(input as never),
    };
    const slot = renderSlot(profilePopup(), {}, { rpc, composer: threadComposer });
    const keep = await slot.findByRole("combobox", { name: "What the summary must keep" });
    await slot.findAllByRole("option");
    fireEvent.change(keep, { target: { value: " the rack 12 traceroutes " } });
    fireEvent.keyDown(keep, { key: "ArrowDown" });
    fireEvent.keyDown(keep, { key: "Enter" });
    await vi.waitFor(() =>
      expect(requests(slot).at(-1)).toEqual({
        action: "subagent.switch",
        args: { profile: "dig", keep: "the rack 12 traceroutes" },
      }),
    );
    expect(slot.queryByRole("alert")).toBeNull();
  });

  it("says Pi is not running for a saved session", async () => {
    const slot = renderSlot(
      profilePopup(),
      {},
      { rpc: rpcFor(fixture, "saved"), composer: threadComposer },
    );
    expect(await slot.findByText(/Pi is not running for this thread/)).toBeTruthy();
    expect(requests(slot)).toEqual([]);
  });

  it("opens the Pi tab from the composer action", async () => {
    const action = app.composerCustomizations[0]!.actions![0]!;
    const openTab = vi.fn(() => true);
    const slot = renderSlot(
      action,
      {},
      {
        rpc: rpcFor(fixture),
        composer: threadComposer,
        experimental_panel: { openTab },
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open the Pi session tab" }));
    expect(openTab).toHaveBeenCalledWith({
      tab: {
        id: "session",
        context: { kind: "thread" },
        availability: "fixed",
      },
    });
  });

  it("opens the Pi Git tab from the context card's stash row", async () => {
    const openTab = vi.fn(() => true);
    const row = renderSlot(app.threadContextCardRows[0]!, cardProps, {
      rpc: rpcFor(fixture),
      experimental_panel: { openTab },
    });
    fireEvent.click(await row.findByText("Stash"));
    expect(openTab).toHaveBeenCalledWith({
      tab: { id: "git", context: { kind: "thread" }, availability: "fixed" },
    });
  });

  it("draws the Pi tab's header, activity and usage from the system.session view", async () => {
    const slot = tab(fixture);
    const heading = await slot.findByRole("heading", {
      level: 2,
      name: "Webhook retry queue",
    });
    expect(heading.parentElement!.textContent).toContain(
      "Running bash · orchestrate · Claude Opus · thinking high · context 42%",
    );
    expect(await slot.findByText("Recent activity")).toBeTruthy();
    expect(slot.container.textContent).toContain("npm test -- test/deliver.test.ts");
    expect(slot.container.textContent).toContain("running");
    expect(await slot.findByText("Usage")).toBeTruthy();
    expect(slot.container.textContent).toContain("$4.87");
    expect(await slot.findByText("Open questions")).toBeTruthy();
    expect(slot.container.textContent).toContain("Which failures should be retried?");
  });

  it("draws the Pi tab without a system view: the other views and a plain header", async () => {
    const slot = tab(withViews(["system.session"]));
    expect(await slot.findByRole("heading", { level: 2, name: "Pi session" })).toBeTruthy();
    expect(slot.container.textContent).toContain("Connected · orchestrate");
    for (const section of PI_SECTIONS) expect(await slot.findByText(section)).toBeTruthy();
    expect(slot.queryByText("Usage")).toBeNull();
    expect(slot.queryByText("Recent activity")).toBeNull();
  });

  it("draws every explorer but Git's and the stash's in the Pi tab, loading details through actions", async () => {
    const slot = tab(fixture);
    for (const section of PI_SECTIONS) expect(await slot.findByText(section)).toBeTruthy();
    for (const section of GIT_SECTIONS) expect(slot.queryByText(section)).toBeNull();
    fireEvent.click(await slot.findByText("worker: Move retries into the queue worker"));
    expect(
      await slot.findByText(/Worker picks up due attempts; wiring the ack path now\./, {
        selector: "li",
      }),
    ).toBeTruthy();
    // Opening a task only loads its detail: nothing in the list is written.
    fireEvent.click(await slot.findByText("schema: Add the delivery_attempts table"));
    expect(requests(slot)).toEqual(
      expect.arrayContaining([
        { action: "todo.inspect", args: { id: "worker" } },
        { action: "todo.inspect", args: { id: "schema" } },
      ]),
    );
    expect(requests(slot).every(({ action }) => action === "todo.inspect")).toBe(true);
  });

  it("draws pull requests, worktrees and stash in the Pi Git tab, in that order", async () => {
    const slot = gitTab(fixture);
    for (const section of GIT_SECTIONS) expect(await slot.findByText(section)).toBeTruthy();
    expect(headings(slot, GIT_SECTIONS)).toEqual(GIT_SECTIONS);
    for (const section of PI_SECTIONS) expect(slot.queryByText(section)).toBeNull();
    expect(slot.queryByRole("heading", { level: 2 })).toBeNull();
    fireEvent.click(await slot.findByText("stash:review-notes@3f9c2a81d0e4"));
    expect(await slot.findByText(/delivery_attempts needs an index/)).toBeTruthy();
    expect(requests(slot)).toEqual([
      {
        action: "stash.inspect",
        args: { id: "stash:review-notes@3f9c2a81d0e4" },
      },
    ]);
  });

  it("says when the session has nothing for the Pi Git tab", async () => {
    const slot = gitTab(withViews(["git.prs", "git.worktrees", "stash.explorer"]));
    expect(
      await slot.findByText("This session has no pull requests, worktrees or stash entries yet."),
    ).toBeTruthy();
  });

  it("filters pull requests by All, Draft, Open and Approved, the rest under More", async () => {
    const slot = gitTab(fixture);
    const shown = () =>
      ["#212", "#214", "#209", "#88"].filter((pr) => slot.container.textContent?.includes(pr));
    expect(await slot.findByText("acme/webhooks#212")).toBeTruthy();
    expect(slot.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(
      expect.arrayContaining(["All", "Draft", "Open", "Approved"]),
    );
    expect(shown()).toEqual(["#212", "#214"]);
    fireEvent.click(slot.getByRole("tab", { name: "Draft" }));
    expect(shown()).toEqual(["#212"]);
    fireEvent.click(slot.getByRole("tab", { name: "Open" }));
    expect(shown()).toEqual(["#214"]);
    fireEvent.click(slot.getByRole("tab", { name: "Approved" }));
    expect(shown()).toEqual(["#214"]);
    const more = slot.getByRole("combobox", { name: "More Pull requests filters" });
    expect(
      Array.from(more.querySelectorAll("option:not([disabled])")).map((o) => o.textContent),
    ).toEqual(["Closed", "Other"]);
    fireEvent.change(more, { target: { value: "4" } });
    expect(shown()).toEqual(["#209"]);
    for (const name of ["All", "Draft", "Open", "Approved"])
      expect(slot.getByRole("tab", { name }).getAttribute("aria-selected")).toBe("false");
    fireEvent.change(more, { target: { value: "5" } });
    expect(shown()).toEqual(["#88"]);
  });

  it("expands and collapses every pull request in view from the section heading", async () => {
    const slot = gitTab(fixture);
    fireEvent.click(await slot.findByRole("button", { name: "Expand all Pull requests" }));
    for (const pr of ["212", "214"])
      expect(
        await slot.findByRole("button", { name: `https://github.com/acme/webhooks/pull/${pr}` }),
      ).toBeTruthy();
    // Only the filter in view opens: merged and referenced pull requests stay closed.
    for (const url of [
      "https://github.com/acme/webhooks/pull/209",
      "https://github.com/acme/platform/pull/88",
    ])
      expect(slot.queryByRole("button", { name: url })).toBeNull();
    fireEvent.change(slot.getByRole("combobox", { name: "More Pull requests filters" }), {
      target: { value: "5" },
    });
    expect(slot.getByRole("button", { name: "Expand all Pull requests" })).toBeTruthy();
    fireEvent.click(slot.getByRole("tab", { name: "All" }));
    fireEvent.click(slot.getByRole("button", { name: "Collapse all Pull requests" }));
    expect(slot.queryByRole("button", { name: /^https:\/\/github\.com/ })).toBeNull();
    // Other sections stay as they were.
    expect(slot.getByRole("button", { name: "Expand all Git worktrees" })).toBeTruthy();
  });

  it("shows an action's failure where its detail would be", async () => {
    const failing = withViews(
      ["todo.explorer"],
      [
        {
          id: "todo.explorer",
          kind: "explorer",
          title: "Todos",
          model: {
            title: "Todos",
            items: [{ id: "ghost", label: "ghost: A task that is gone" }],
            loadDetail: { action: "todo.inspect" },
          },
        },
      ],
    );
    const slot = tab(failing);
    fireEvent.click(await slot.findByText("ghost: A task that is gone"));
    expect((await slot.findByRole("alert")).textContent).toContain('No task "ghost"');
  });

  it("opens only included details of a saved session, asking nothing of Pi", async () => {
    const slot = tab(settleSnapshot(fixture, NOW), "saved");
    const heading = await slot.findByRole("heading", { level: 2 });
    expect(heading.parentElement!.textContent).toContain("Not running");
    // Live state settled: running agents read stopped, and no question is listed.
    expect(slot.getAllByText("stopped")).toHaveLength(2);
    expect(slot.queryByText("Open questions")).toBeNull();
    fireEvent.click(await slot.findByText("worker: Move retries into the queue worker"));
    fireEvent.click(await slot.findByText(/Review the attempts schema/));
    expect(await slot.findByText("Two findings, stashed as review-notes.")).toBeTruthy();
    expect(requests(slot)).toEqual([]);
  });

  it("skips views of kinds it does not draw in the Pi tab", async () => {
    const newer = withViews([], [
      {
        id: "future.timeline",
        kind: "timeline",
        title: "Timeline",
        model: { lanes: [] },
      },
      {
        id: "future.broken",
        kind: "hologram",
        title: "Hologram",
        error: "Not drawn",
      },
    ] as unknown as ViewEntry[]);
    const slot = tab(newer);
    for (const section of PI_SECTIONS) expect(await slot.findByText(section)).toBeTruthy();
    for (const title of ["Timeline", "Hologram", "Not drawn"])
      expect(slot.queryByText(title)).toBeNull();
  });

  it("opens inline details, and a pull request's URL in bb", async () => {
    const slot = gitTab(fixture);
    fireEvent.click(await slot.findByText("acme/webhooks#212"));
    fireEvent.click(
      await slot.findByRole("button", {
        name: "https://github.com/acme/webhooks/pull/212",
      }),
    );
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "openUrl",
      url: "https://github.com/acme/webhooks/pull/212",
    });
  });

  it("shows why a view is missing", async () => {
    const broken: DeliverySnapshot = {
      id: "fixture",
      views: [
        {
          id: "git.prs",
          kind: "explorer",
          title: "Pull requests",
          error: "Too large",
        },
      ],
    };
    expect((await gitTab(broken).findByRole("alert")).textContent).toBe("Too large");
  });

  it("titles the stash row with the producer's singular label and a formatted size", async () => {
    const one = withViews(
      ["stash.summary"],
      [
        {
          id: "stash.summary",
          kind: "summary",
          title: "Stash",
          model: {
            counts: [
              { key: "entries", label: "entry", value: 1 },
              { key: "versions", label: "version", value: 1, tone: "muted" },
              { key: "bytes", label: "on this branch", value: 887, unit: "bytes", tone: "muted" },
            ],
          },
        },
      ],
    );
    const row = renderSlot(app.threadContextCardRows[0]!, cardProps, { rpc: rpcFor(one) });
    const stash = (await row.findByText("Stash")).closest("button");
    expect(stash?.textContent).toContain("1");
    expect(stash?.getAttribute("title")).toBe("1 entry · 887 B on this branch");
  });

  it("reads count text as the producer labels it, sizes formatted as sizes", () => {
    const git = {
      counts: [
        { key: "worktrees", label: "worktree", value: 1 },
        { key: "prs", label: "pull requests", value: 2 },
      ],
    };
    expect(countText(git, "worktrees")).toBe("1 worktree");
    expect(countText(git, "prs")).toBe("2 pull requests");
    expect(countText(git, "missing")).toBeUndefined();
    expect(countText(undefined, "worktrees")).toBeUndefined();
    const stash = fixture.views.find((view) => view.id === "stash.summary")!.model as never;
    expect(countText(stash, "entries")).toBe("4 entries");
    expect(countText(stash, "bytes")).toBe("25.3 KiB on this branch");
    expect(countText(stash, "store-bytes")).toBe("25.3 KiB in the store");
    expect(countText(stash, "store-max-bytes")).toBe("50.0 MiB store cap");
  });

  it("sends every question's answer as one submission from the questionnaire form", async () => {
    const submit = vi.fn(async () => {});
    const [{ questionnaire }] = openQuestionnaires(fixture) as [
      ReturnType<typeof openQuestionnaires>[number],
    ];
    const slot = renderSlot(
      app.pendingInteractions[0]!,
      {
        interaction: {
          id: "int_1",
          threadId: THREAD,
          title: "Retry policy",
          payload: questionnaire as never,
          createdAt: NOW,
          expiresAt: null,
        },
        submit,
        cancel: vi.fn(async () => {}),
      },
      {},
    );
    fireEvent.click(await slot.findByRole("button", { name: /^8/ }));
    const send = slot.getByRole("button", {
      name: "Send answers",
    }) as HTMLButtonElement;
    // pi-ask takes an answer to every question or none.
    expect(send.disabled).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: /^Timeouts/ }));
    fireEvent.click(slot.getByRole("button", { name: /^429/ }));
    fireEvent.change(slot.getByRole("textbox", { name: /Which failures/ }), {
      target: { value: "also 408" },
    });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await vi.waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit).toHaveBeenCalledWith({
      answers: [
        { questionIndex: 0, optionIndexes: [1] },
        { questionIndex: 1, optionIndexes: [1, 2], text: "also 408" },
      ],
    });
  });

  it("draws no form for a payload that is not a form questionnaire", async () => {
    const slot = renderSlot(
      app.pendingInteractions[0]!,
      {
        interaction: {
          id: "int_2",
          threadId: THREAD,
          title: "Old",
          payload: {
            id: "q",
            questions: [{ header: "x", question: "y", options: [] }],
          } as never,
          createdAt: NOW,
          expiresAt: null,
        },
        submit: vi.fn(async () => {}),
        cancel: vi.fn(async () => {}),
      },
      {},
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slot.container.textContent).toBe("");
  });
});

/** The Attention entry's badge, as bb reads it, for a session showing `snapshot`. */
function badgeOf(snapshot: DeliverySnapshot) {
  const useBadge = panel("attention").experimental_useBadge!;
  function Probe() {
    return <output data-testid="badge">{JSON.stringify(useBadge())}</output>;
  }
  const slot = renderSlot({ component: Probe }, {}, { rpc: rpcFor(snapshot, "live") });
  return async () => JSON.parse((await slot.findByTestId("badge")).textContent!) as unknown;
}

describe("attention", () => {
  const dismissCalls = (slot: {
    inspection: { rpcCalls: readonly { method: string; input: unknown }[] };
  }) => slot.inspection.rpcCalls.filter((call) => call.method === "dismiss").map((c) => c.input);

  const replyCalls = (slot: {
    inspection: { rpcCalls: readonly { method: string; input: unknown }[] };
  }) => slot.inspection.rpcCalls.filter((call) => call.method === "reply").map((c) => c.input);
  const attentionPage = (rpc: PluginRpcTestHandlers<PluginRpcContract>) =>
    renderSlot(panel("attention"), { subPath: "" }, { rpc });
  /** The reading pane, once it shows a row. */
  const paneOf = async (page: ReturnType<typeof renderSlot>) => {
    await vi.waitFor(() =>
      expect(page.container.querySelector('[data-pi-surface="attention-pane"]')).toBeTruthy(),
    );
    return page.container.querySelector<HTMLElement>('[data-pi-surface="attention-pane"]')!;
  };
  const paneTitle = async (page: ReturnType<typeof renderSlot>) =>
    (await paneOf(page)).querySelector("h2")!.textContent;
  /** The list's row for a title: a button that selects it. */
  const rowFor = async (page: ReturnType<typeof renderSlot>, title: string) =>
    (await page.findByText(title, { selector: '[data-pi-surface="attention-row"] *' })).closest(
      "button",
    )!;
  const buttons = (node: HTMLElement) =>
    Array.from(node.querySelectorAll("button"), (button) => button.textContent);
  /** `ResizeObserver` reporting every observed element `width` CSS pixels wide. */
  const observeWidth = (width: number) =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          this.callback(
            [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
  /** The fixture's live handlers, where a reply or dismissal settles the item when `settles` says so. */
  function settling(snapshot: DeliverySnapshot, settles: (itemId: string) => boolean) {
    const handlers = rpcFor(snapshot, "live");
    const gone = new Set<string>();
    const settle = (input: unknown) => {
      const { itemId } = input as { itemId: string };
      if (settles(itemId)) gone.add(itemId);
    };
    const rpc: PluginRpcTestHandlers<PluginRpcContract> = {
      ...handlers,
      attention: (input: unknown) => {
        const result = handlers.attention!(input as never) as AttentionResult;
        return { ...result, rows: result.rows.filter((row) => !gone.has(row.itemId)) };
      },
      reply: (input: unknown) => {
        const answer = handlers.reply!(input as never);
        settle(input);
        return answer;
      },
      dismiss: (input: unknown) => {
        const answer = handlers.dismiss!(input as never);
        settle(input);
        return answer;
      },
    };
    return rpc;
  }

  afterEach(() => vi.unstubAllGlobals());

  it("lists every row beside a reading pane: blocking, then waiting on you, stale folded", async () => {
    const page = attentionPage(rpcFor(fixture, "live"));
    const blocking = await page.findByRole("region", { name: "Blocking" });
    expect(blocking.textContent).toContain("Retry policy");
    expect(blocking.textContent).toContain("Webhook retry queue");
    expect(blocking.textContent).toContain("2 questions");
    const waiting = page.getByRole("region", { name: "Waiting on you" });
    const titles = waiting.querySelectorAll('[data-pi-surface="attention-row"] .font-medium');
    expect(Array.from(titles, (title) => title.textContent)).toEqual([
      "Review acme/webhooks#212",
      "Pick the staging webhook host",
    ]);
    // Two lines of the reason as a preview, and the age.
    const preview = waiting.querySelector('[data-pi-surface="attention-preview"]')!;
    expect(preview.className).toContain("line-clamp-2");
    expect(waiting.querySelector(".tabular-nums")?.textContent).toMatch(/^\d+[hm]/);
    // The stale row waits behind its heading.
    const stale = page.getByRole("region", { name: "Stale" });
    expect(stale.querySelector("li")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: /Stale · 1/ }));
    expect(stale.textContent).toContain("Review acme/webhooks#214");
    expect(stale.querySelector<HTMLElement>("li button")?.dataset.state).toBe("stale");

    // The first row is selected and read in the pane; a blocking row's questions are in it.
    const first = await rowFor(page, "Retry policy");
    expect(first.getAttribute("aria-current")).toBe("true");
    let pane = await paneOf(page);
    expect(pane.dataset.kind).toBe("blocking");
    expect(pane.textContent).toContain("Blocking");
    expect(pane.querySelector("textarea")).toBeNull();
    expect(await within(pane).findByRole("form", { name: "Pi's questions" })).toBeTruthy();
    fireEvent.click(within(pane).getByRole("button", { name: "Open thread" }));

    // Another row: its link, its thread and its dismissal.
    fireEvent.click(await rowFor(page, "Review acme/webhooks#212"));
    expect(first.getAttribute("aria-current")).toBeNull();
    expect(await paneTitle(page)).toBe("Review acme/webhooks#212");
    pane = await paneOf(page);
    expect(pane.textContent).toContain("Webhook retry queue");
    expect(pane.textContent).toMatch(/Raised .+ ago/);
    expect(buttons(pane)).toEqual(["Open acme/webhooks#212", "Open thread", "Dismiss"]);
    fireEvent.click(within(pane).getByRole("button", { name: "Open acme/webhooks#212" }));
    fireEvent.click(within(pane).getByRole("button", { name: "Open thread" }));
    expect(page.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: THREAD },
      { method: "openUrl", url: "https://github.com/acme/webhooks/pull/212" },
      { method: "toThread", threadId: THREAD },
    ]);
    fireEvent.click(within(pane).getByRole("button", { name: "Dismiss" }));
    await vi.waitFor(() =>
      expect(dismissCalls(page)).toEqual([
        {
          threadId: THREAD,
          viewId: "git.attention",
          itemId: "pr:github.com/acme/webhooks#212",
          rev: "4be19a2",
        },
      ]),
    );
  });

  it("filters the list by blocking rows or a category, and selects what is left", async () => {
    const page = attentionPage(rpcFor(fixture, "live"));
    const filters = await page.findByRole("group", { name: "Filter" });
    expect(buttons(filters)).toEqual(["All 4", "Blocking 1", "Reviews 2", "Task 1"]);
    expect(await paneTitle(page)).toBe("Retry policy");
    fireEvent.click(within(filters).getByRole("button", { name: /Reviews/ }));
    expect(page.queryByRole("region", { name: "Blocking" })).toBeNull();
    const waiting = page.getByRole("region", { name: "Waiting on you" });
    expect(waiting.querySelectorAll("li")).toHaveLength(1);
    expect(await paneTitle(page)).toBe("Review acme/webhooks#212");
    fireEvent.click(within(filters).getByRole("button", { name: /Blocking/ }));
    expect(page.queryByRole("region", { name: "Waiting on you" })).toBeNull();
    expect(page.getByRole("region", { name: "Blocking" })).toBeTruthy();
    expect(await paneTitle(page)).toBe("Retry policy");
  });

  it("shows a saved session's rows as last known, with links, no reply, queueing a dismissal", async () => {
    const page = attentionPage(rpcFor(settleSnapshot(fixture, NOW), "saved"));
    const waiting = await page.findByRole("region", { name: "Waiting on you" });
    expect(page.queryByRole("region", { name: "Blocking" })).toBeNull();
    expect(waiting.textContent).toContain("last known");
    // Pi stopped: the task's text and its thread, but no reply.
    fireEvent.click(await rowFor(page, "Pick the staging webhook host"));
    let pane = await paneOf(page);
    expect(pane.textContent).toContain("Tell me which host staging webhooks should post to");
    expect(pane.textContent).toContain("Pi stopped, no updates since");
    expect(pane.textContent).toContain("last known");
    expect(within(pane).queryByRole("textbox")).toBeNull();
    expect(buttons(pane)).toEqual(["Open thread", "Dismiss"]);
    fireEvent.click(within(pane).getByRole("button", { name: "Open thread" }));
    expect(page.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: THREAD }]);
    // A link opens without asking the session anything; a dismissal waits for Pi.
    fireEvent.click(await rowFor(page, "Review acme/webhooks#212"));
    pane = await paneOf(page);
    fireEvent.click(within(pane).getByRole("button", { name: "Open acme/webhooks#212" }));
    expect(page.inspection.rpcCalls.filter((call) => call.method === "request")).toEqual([]);
    fireEvent.click(within(pane).getByRole("button", { name: "Dismiss" }));
    expect((await within(pane).findByRole("status")).textContent).toContain(
      "Pi records it when it runs again",
    );
  });

  it("moves the selection to the next row when the selected one is dismissed", async () => {
    const page = attentionPage(settling(fixture, () => true));
    fireEvent.click(await rowFor(page, "Review acme/webhooks#212"));
    fireEvent.click(within(await paneOf(page)).getByRole("button", { name: "Dismiss" }));
    await vi.waitFor(() => expect(dismissCalls(page)).toHaveLength(1));
    await page.experimental_invalidateRpc(["attention"]);
    await vi.waitFor(async () =>
      expect(await paneTitle(page)).toBe("Pick the staging webhook host"),
    );
    const next = await rowFor(page, "Pick the staging webhook host");
    expect(next.getAttribute("aria-current")).toBe("true");
  });

  describe("a row that takes a reply", () => {
    const taskPane = async (page: ReturnType<typeof renderSlot>) => {
      fireEvent.click(await rowFor(page, "Pick the staging webhook host"));
      return paneOf(page);
    };

    it("sends the reply from the box docked under the pane, then moves on", async () => {
      const page = attentionPage(settling(fixture, (itemId) => itemId === "task:staging-host"));
      const pane = await taskPane(page);
      // Waiting on you with no link and no dismiss: the thread, and the reply box.
      expect(buttons(pane)).toEqual(["Open thread", "Cancel", "Send reply"]);
      const box = within(pane).getByRole("textbox", { name: /Reply to Pick the staging/ });
      const send = within(pane).getByRole("button", { name: "Send reply" });
      expect((send as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(box, { target: { value: "  Use hooks.staging.  " } });
      fireEvent.click(send);
      await vi.waitFor(() =>
        expect(replyCalls(page)).toEqual([
          {
            threadId: THREAD,
            viewId: "todo.attention",
            itemId: "task:staging-host",
            rev: "3",
            text: "Use hooks.staging.",
          },
        ]),
      );
      expect((await within(pane).findByRole("status")).textContent).toBe("Reply sent.");
      expect((within(pane).getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
      // The producer settles the item: the row goes and the pane moves on.
      await page.experimental_invalidateRpc(["attention"]);
      await vi.waitFor(async () => expect(await paneTitle(page)).toBe("Review acme/webhooks#212"));
      expect(page.queryByText("Pick the staging webhook host")).toBeNull();
    });

    it("goes back to All once the filtered category's last row is answered", async () => {
      const page = attentionPage(settling(fixture, (itemId) => itemId === "task:staging-host"));
      const filters = await page.findByRole("group", { name: "Filter" });
      fireEvent.click(within(filters).getByRole("button", { name: /Task/ }));
      expect(await paneTitle(page)).toBe("Pick the staging webhook host");
      const pane = await paneOf(page);
      fireEvent.change(within(pane).getByRole("textbox"), { target: { value: "hooks.staging" } });
      fireEvent.click(within(pane).getByRole("button", { name: "Send reply" }));
      await vi.waitFor(() => expect(replyCalls(page)).toHaveLength(1));
      await page.experimental_invalidateRpc(["attention"]);
      await vi.waitFor(() =>
        expect(buttons(page.getByRole("group", { name: "Filter" }))).toEqual([
          "All 3",
          "Blocking 1",
          "Reviews 2",
        ]),
      );
      const all = page.getByRole("button", { name: /All/ });
      expect(all.getAttribute("aria-pressed")).toBe("true");
      expect(page.getByRole("region", { name: "Blocking" })).toBeTruthy();
      expect(await paneTitle(page)).toBe("Retry policy");
      expect((await rowFor(page, "Retry policy")).getAttribute("aria-current")).toBe("true");
    });

    it("keeps the draft and says why when the reply is refused", async () => {
      const page = attentionPage(rpcFor(fixture, "live"));
      const pane = await taskPane(page);
      const box = within(pane).getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "refuse" } });
      fireEvent.click(within(pane).getByRole("button", { name: "Send reply" }));
      expect((await within(pane).findByRole("alert")).textContent).toContain("changed since");
      expect(box.value).toBe("refuse");
      expect(await paneTitle(page)).toBe("Pick the staging webhook host");
    });

    it("reads a long reason in full, line breaks kept, while the reply box is open", async () => {
      // An item with no detail: the pane reads its reason.
      const reason = [
        "Tell me which host staging webhooks should post to.",
        "",
        ...Array.from({ length: 30 }, (_, n) => `Option ${n + 1}: hooks-${n + 1}.staging.example`),
        "The last line must still be here.",
      ].join("\n");
      const todo = fixture.views.find((view) => view.id === "todo.attention")!;
      const model = todo.model as AttentionModel;
      const long = withViews(
        ["todo.attention"],
        [
          {
            ...todo,
            model: {
              ...model,
              items: [{ ...model.items[0]!, reason, detail: undefined, loadDetail: undefined }],
            },
          } as ViewEntry,
        ],
      );
      const page = attentionPage(rpcFor(long, "live"));
      const pane = await taskPane(page);
      const shown = pane.querySelector<HTMLElement>('[data-pi-surface="attention-reason"]')!;
      expect(shown.textContent).toBe(reason);
      expect(shown.className).toContain("whitespace-pre-wrap");
      expect(shown.className).not.toMatch(/truncate|line-clamp/);
      expect(within(pane).getByRole("textbox")).toBeTruthy();
    });
  });

  describe("an item's detail", () => {
    const TASK = "Pick the staging webhook host";
    const inspect = { action: "todo.inspect", args: { id: "staging-host" } };
    const requestCalls = (slot: {
      inspection: { rpcCalls: readonly { method: string; input: unknown }[] };
    }) => slot.inspection.rpcCalls.filter((call) => call.method === "request").map((c) => c.input);
    const select = async (page: ReturnType<typeof renderSlot>, title: string) => {
      fireEvent.click(await rowFor(page, title));
      await vi.waitFor(async () => expect(await paneTitle(page)).toBe(title));
      return paneOf(page);
    };
    const inline = (pane: HTMLElement) =>
      pane.querySelector<HTMLElement>('[data-pi-surface="attention-detail"]');
    const loadedOf = async (pane: HTMLElement) => {
      await vi.waitFor(() =>
        expect(pane.querySelector('[data-pi-surface="attention-loaded-detail"]')).toBeTruthy(),
      );
      return pane.querySelector<HTMLElement>('[data-pi-surface="attention-loaded-detail"]')!;
    };
    const loading = (pane: HTMLElement) =>
      pane.querySelector('[data-pi-surface="attention-detail-loading"]');

    it("shows a task's whole message in place of its reason, line breaks kept", async () => {
      const page = attentionPage(rpcFor(fixture, "live"));
      const pane = await select(page, TASK);
      const detail = inline(pane)!;
      expect(detail.textContent).toContain("Tell me which host staging webhooks should post to");
      expect(detail.querySelector("p")!.textContent).toContain(
        "or a new one.\n\nhooks.staging shares its queue",
      );
      expect(detail.querySelector("p")!.className).toContain("whitespace-pre-wrap");
      expect(pane.querySelector('[data-pi-surface="attention-reason"]')).toBeNull();
      expect(within(pane).getByRole("textbox")).toBeTruthy();
    });

    it("shows a review's pull request as fields and the agent's note", async () => {
      const page = attentionPage(rpcFor(fixture, "live"));
      const pane = await select(page, "Review acme/webhooks#212");
      const detail = inline(pane)!;
      const terms = Array.from(detail.querySelectorAll("dt"), (term) => term.textContent);
      expect(terms).toEqual(["Title", "Branch", "Head", "Status", "Observed"]);
      const values = Array.from(detail.querySelectorAll("dd"), (value) => value.textContent);
      expect(values.slice(0, 3)).toEqual([
        "Retry webhooks from the queue worker",
        "feat/retry-worker",
        "4be19a2",
      ]);
      expect(values[4]).toBe("2026-11-13 11:59 UTC via gh");
      expect(detail.textContent).toContain("What to look at");
      expect(detail.textContent).toContain("The ack path in worker.ts");
      // No loadDetail: nothing to ask the session.
      expect(loading(pane)).toBeNull();
      expect(requestCalls(page)).toEqual([]);
    });

    it("loads the rest through the row's loadDetail while Pi runs, below the inline detail", async () => {
      let answer: ((value: unknown) => void) | undefined;
      const respond = fixtureResponder(NOW);
      const page = attentionPage({
        ...rpcFor(fixture, "live"),
        request: (input: unknown) =>
          new Promise((resolve) => {
            answer = () =>
              resolve({
                value: respond((input as { request: SurfaceRequest }).request as never) as never,
              });
          }),
      });
      const pane = await select(page, TASK);
      await vi.waitFor(() =>
        expect(requestCalls(page)).toEqual([{ threadId: THREAD, request: inspect }]),
      );
      expect(loading(pane)?.textContent).toBe("Loading…");
      expect(inline(pane)).toBeTruthy();
      answer!(undefined);
      const loaded = await loadedOf(pane);
      expect(loading(pane)).toBeNull();
      expect(loaded.textContent).toContain("shares its queue with the demo tenant");
      expect(loaded.textContent).toContain("History");
      expect(loaded.textContent).toContain("Waiting on the user");
      expect(loaded.textContent).toMatch(/6m ago \(\d\d:\d\d:\d\d\) · in_progress/);
      // Inline detail first, then what loaded.
      expect(
        inline(pane)!.compareDocumentPosition(loaded) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("says why a load failed, keeping the inline detail, and tries again on the next selection", async () => {
      let refuse = true;
      const handlers = rpcFor(fixture, "live");
      const page = attentionPage({
        ...handlers,
        request: (input: unknown) => {
          if (refuse) throw new Error('No task "staging-host" on this branch.');
          return handlers.request!(input as never);
        },
      });
      let pane = await select(page, TASK);
      expect((await within(pane).findByRole("alert")).textContent).toBe(
        'No task "staging-host" on this branch.',
      );
      expect(inline(pane)!.textContent).toContain("Tell me which host");
      expect(loading(pane)).toBeNull();
      refuse = false;
      await select(page, "Review acme/webhooks#212");
      pane = await select(page, TASK);
      expect((await loadedOf(pane)).textContent).toContain("History");
      expect(requestCalls(page)).toHaveLength(2);
    });

    it("refuses a loaded value that is not detail content", async () => {
      const page = attentionPage({
        ...rpcFor(fixture, "live"),
        request: () => ({ value: { not: "detail" } }),
      });
      const pane = await select(page, TASK);
      expect((await within(pane).findByRole("alert")).textContent).toBe(
        'Action "todo.inspect" returned no detail.',
      );
      expect(pane.querySelector('[data-pi-surface="attention-loaded-detail"]')).toBeNull();
    });

    it("shows a saved row's inline detail without asking Pi or loading", async () => {
      const page = attentionPage(rpcFor(settleSnapshot(fixture, NOW), "saved"));
      const pane = await select(page, TASK);
      expect(inline(pane)!.textContent).toContain("hooks.staging shares its queue");
      expect(loading(pane)).toBeNull();
      expect(within(pane).queryByRole("alert")).toBeNull();
      const review = await select(page, "Review acme/webhooks#212");
      expect(inline(review)!.textContent).toContain("feat/retry-worker");
      expect(requestCalls(page)).toEqual([]);
    });

    it("loads nothing while the row's Pi reconnects", async () => {
      const page = attentionPage({
        ...rpcFor(fixture, "live"),
        attention: () =>
          threadAttention({
            threadId: THREAD,
            snapshot: fixture,
            source: "live",
            connected: false,
          }),
      });
      const pane = await select(page, TASK);
      expect(inline(pane)).toBeTruthy();
      expect(loading(pane)).toBeNull();
      expect(requestCalls(page)).toEqual([]);
    });

    it("sends a failed load once while the host hands over new actions on every render", async () => {
      const row = threadAttention({
        threadId: THREAD,
        snapshot: fixture,
        source: "live",
        connected: true,
      }).rows.find((candidate) => candidate.itemId === "task:staging-host")!;
      const onRequest = vi.fn(() => Promise.reject(new Error("Pi refused.")));
      // Fresh functions each time, as a host whose rpc or navigate change identity would give.
      const fresh = (): AttentionActions => ({
        onThread: () => {},
        onOpenUrl: () => {},
        onDismiss: () => Promise.resolve(false),
        onReply: () => Promise.resolve(),
        onRequest,
      });
      function Pane({ actions }: { actions: AttentionActions }) {
        const details = useDetailLoads(actions);
        return <AttentionDetail row={row} details={details} openUrl={actions.onOpenUrl} />;
      }
      const view = render(<Pane actions={fresh()} />);
      expect((await view.findByRole("alert")).textContent).toBe("Pi refused.");
      for (let n = 0; n < 3; n++) view.rerender(<Pane actions={fresh()} />);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(view.getByRole("alert").textContent).toBe("Pi refused.");
      expect(onRequest).toHaveBeenCalledTimes(1);
    });

    it("keeps a loaded detail by row and revision: selecting it again asks nothing, a new revision asks again", async () => {
      let rev = "3";
      const handlers = rpcFor(fixture, "live");
      const page = attentionPage({
        ...handlers,
        attention: (input: unknown) => {
          const result = handlers.attention!(input as never) as AttentionResult;
          return {
            ...result,
            rows: result.rows.map((row) =>
              row.itemId === "task:staging-host" ? { ...row, rev } : row,
            ),
          };
        },
      });
      let pane = await select(page, TASK);
      await loadedOf(pane);
      expect(requestCalls(page)).toHaveLength(1);
      await select(page, "Review acme/webhooks#212");
      pane = await select(page, TASK);
      // Drawn from what loaded, with no loading in between.
      expect(loading(pane)).toBeNull();
      await loadedOf(pane);
      expect(requestCalls(page)).toHaveLength(1);
      // The task moved on: its new revision loads again, in the same pane.
      rev = "4";
      await page.experimental_invalidateRpc(["attention"]);
      await vi.waitFor(() => expect(requestCalls(page)).toHaveLength(2));
      await loadedOf(pane);
    });
  });

  describe("a blocking questionnaire", () => {
    const requestCalls = (slot: {
      inspection: { rpcCalls: readonly { method: string; input: unknown }[] };
    }) => slot.inspection.rpcCalls.filter((call) => call.method === "request").map((c) => c.input);
    /** The live fixture, where Pi takes the questionnaire's answer. */
    const answering = (): PluginRpcTestHandlers<PluginRpcContract> => ({
      ...rpcFor(fixture, "live"),
      request: () => ({ value: null }),
    });
    /** The fixture's rows and snapshot as a Pi in `source` and `connected` hands them over. */
    const offline = (source: Source, connected: boolean) => ({
      ...rpcFor(fixture, source),
      snapshot: () => ({ snapshot: fixture, source, connected }),
      attention: () => threadAttention({ threadId: THREAD, snapshot: fixture, source, connected }),
    });
    const formOf = async (page: ReturnType<typeof renderSlot>) =>
      within(await paneOf(page)).findByRole("form", { name: "Pi's questions" });
    /** Answers both of the fixture's questions: 8 attempts; timeouts and 429s, also 408. */
    const answer = (form: HTMLElement) => {
      fireEvent.click(within(form).getByRole("button", { name: /^8/ }));
      fireEvent.click(within(form).getByRole("button", { name: /^Timeouts/ }));
      fireEvent.click(within(form).getByRole("button", { name: /^429/ }));
      fireEvent.change(within(form).getByRole("textbox", { name: /Which failures/ }), {
        target: { value: "also 408" },
      });
    };

    it("sends every answer through the questionnaire's submit action", async () => {
      const page = attentionPage(answering());
      const form = await formOf(page);
      // Every question with its options and a free-text answer.
      expect(form.textContent).toContain("How many delivery attempts");
      expect(form.textContent).toContain("Which failures should be retried?");
      expect(form.textContent).toContain("Honor Retry-After when present");
      const send = within(form).getByRole("button", { name: "Send answers" }) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      answer(form);
      fireEvent.click(send);
      await vi.waitFor(() =>
        expect(requestCalls(page)).toEqual([
          {
            threadId: THREAD,
            request: {
              action: "ask.submit",
              args: {
                id: "fixture-ask-1",
                answers: [
                  { questionIndex: 0, optionIndexes: [1] },
                  { questionIndex: 1, optionIndexes: [1, 2], text: "also 408" },
                ],
              },
            },
          },
        ]),
      );
      const pane = await paneOf(page);
      expect((await within(pane).findByRole("status")).textContent).toBe(
        "Answers sent; Pi carries on.",
      );
      expect(within(pane).queryByRole("form")).toBeNull();
    });

    it("declines through the questionnaire's cancel action", async () => {
      const page = attentionPage(answering());
      fireEvent.click(within(await formOf(page)).getByRole("button", { name: "Decline" }));
      await vi.waitFor(() =>
        expect(requestCalls(page)).toEqual([
          { threadId: THREAD, request: { action: "ask.cancel", args: { id: "fixture-ask-1" } } },
        ]),
      );
      expect((await within(await paneOf(page)).findByRole("status")).textContent).toContain(
        "Declined",
      );
    });

    it("keeps the answers and says why when Pi refuses them", async () => {
      // The fixture session refuses every answer.
      const page = attentionPage(rpcFor(fixture, "fixture"));
      const form = await formOf(page);
      answer(form);
      fireEvent.click(within(form).getByRole("button", { name: "Send answers" }));
      const pane = await paneOf(page);
      expect((await within(pane).findByRole("alert")).textContent).toBe(
        "This is a fixture session; answers go nowhere.",
      );
      expect(within(form).getByRole("button", { name: /^8/ }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      const text = within(form).getByRole("textbox", { name: /Which failures/ });
      expect((text as HTMLInputElement).value).toBe("also 408");
      await vi.waitFor(() =>
        expect(
          (within(form).getByRole("button", { name: "Send answers" }) as HTMLButtonElement)
            .disabled,
        ).toBe(false),
      );
    });

    it("sends nothing more while a Decline waits for Pi", async () => {
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => (release = resolve));
      const page = attentionPage({
        ...answering(),
        request: async () => {
          await waiting;
          return { value: null };
        },
      });
      const form = await formOf(page);
      answer(form);
      const decline = within(form).getByRole("button", { name: "Decline" }) as HTMLButtonElement;
      const send = within(form).getByRole("button", { name: "Send answers" }) as HTMLButtonElement;
      fireEvent.click(decline);
      await vi.waitFor(() => expect(requestCalls(page)).toHaveLength(1));
      expect(decline.disabled).toBe(true);
      expect(send.disabled).toBe(true);
      // A second Decline, and Send, even past the disabled buttons.
      fireEvent.click(decline);
      fireEvent.submit(form);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(requestCalls(page)).toEqual([
        { threadId: THREAD, request: { action: "ask.cancel", args: { id: "fixture-ask-1" } } },
      ]);
      release();
      expect((await within(await paneOf(page)).findByRole("status")).textContent).toContain(
        "Declined",
      );
      expect(requestCalls(page)).toHaveLength(1);
    });

    it("lets the user try again after Pi refuses a Decline", async () => {
      let refuse = true;
      const page = attentionPage({
        ...answering(),
        request: () => {
          if (refuse) throw new Error("Pi is busy; try again.");
          return { value: null };
        },
      });
      const form = await formOf(page);
      fireEvent.click(within(form).getByRole("button", { name: "Decline" }));
      const pane = await paneOf(page);
      expect((await within(pane).findByRole("alert")).textContent).toBe("Pi is busy; try again.");
      const decline = within(form).getByRole("button", { name: "Decline" }) as HTMLButtonElement;
      await vi.waitFor(() => expect(decline.disabled).toBe(false));
      refuse = false;
      fireEvent.click(decline);
      expect((await within(pane).findByRole("status")).textContent).toContain("Declined");
      expect(requestCalls(page)).toHaveLength(2);
    });

    it("starts every row's answers afresh", async () => {
      const page = attentionPage(answering());
      fireEvent.click(within(await formOf(page)).getByRole("button", { name: /^8/ }));
      fireEvent.click(await rowFor(page, "Review acme/webhooks#212"));
      fireEvent.click(await rowFor(page, "Retry policy"));
      const form = await formOf(page);
      expect(within(form).getByRole("button", { name: /^8/ }).getAttribute("aria-pressed")).toBe(
        "false",
      );
    });

    it("shows the questions read-only while Pi reconnects or once it stopped", async () => {
      for (const [source, connected, says] of [
        ["live", false, "reconnecting"],
        ["saved", false, "Pi stopped"],
      ] as const) {
        const page = attentionPage(offline(source, connected));
        const form = await formOf(page);
        const pane = await paneOf(page);
        expect(pane.textContent).toContain(says);
        expect(form.textContent).toContain("How many delivery attempts");
        expect(within(form).queryByRole("button", { name: "Send answers" })).toBeNull();
        expect(within(form).queryByRole("button", { name: "Decline" })).toBeNull();
        expect(within(form).queryByRole("textbox")).toBeNull();
        const option = within(form).getByRole("button", { name: /^8/ }) as HTMLButtonElement;
        expect(option.disabled).toBe(true);
        expect(buttons(pane)).toContain("Open thread");
        expect(requestCalls(page)).toEqual([]);
        cleanup();
      }
    });

    it("keeps Open thread for a session waiting on a dialog with no questionnaire", async () => {
      const session = fixture.views.find((view) => view.id === "system.session")!;
      const waiting = withViews(
        ["ask.questions", "system.session"],
        [
          {
            ...session,
            model: {
              ...(session.model as object),
              status: { kind: "waiting", title: "Approve the deploy", since: NOW - 60_000 },
            },
          } as ViewEntry,
        ],
      );
      const page = attentionPage(rpcFor(waiting, "live"));
      expect(await paneTitle(page)).toBe("Approve the deploy");
      const pane = await paneOf(page);
      await vi.waitFor(() => expect(pane.textContent).not.toContain("Loading the questions"));
      expect(within(pane).queryByRole("form")).toBeNull();
      fireEvent.click(within(pane).getByRole("button", { name: "Open thread" }));
      expect(page.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: THREAD }]);
    });

    it("says why the questions could not be read", async () => {
      const page = attentionPage({
        ...rpcFor(fixture, "live"),
        snapshot: () => {
          throw new Error("The session went away.");
        },
      });
      const pane = await paneOf(page);
      expect((await within(pane).findByRole("alert")).textContent).toContain(
        "The session went away.",
      );
      expect(buttons(pane)).toContain("Open thread");
    });
  });

  it("shows the list, then the pane in its place with Back, at a narrow width", async () => {
    observeWidth(480);
    const page = attentionPage(rpcFor(fixture, "live"));
    const task = await rowFor(page, "Pick the staging webhook host");
    // Only the list: no pane, nothing highlighted.
    expect(page.container.querySelector('[data-pi-surface="attention-pane"]')).toBeNull();
    expect(page.container.querySelector("[aria-current]")).toBeNull();
    fireEvent.click(task);
    const pane = await paneOf(page);
    expect(await paneTitle(page)).toBe("Pick the staging webhook host");
    expect(page.queryByRole("group", { name: "Filter" })).toBeNull();
    expect(within(pane).getByRole("textbox")).toBeTruthy();
    fireEvent.click(within(pane).getByRole("button", { name: "Back" }));
    expect(await page.findByRole("group", { name: "Filter" })).toBeTruthy();
    expect(page.container.querySelector('[data-pi-surface="attention-pane"]')).toBeNull();
  });

  it("puts the list and the pane side by side from 720px", async () => {
    observeWidth(720);
    const page = attentionPage(rpcFor(fixture, "live"));
    expect(await page.findByRole("group", { name: "Filter" })).toBeTruthy();
    expect(await paneTitle(page)).toBe("Retry policy");
  });

  it("says so when nothing needs the user, and badges nothing", async () => {
    const quiet = withViews(["git.attention", "todo.attention", "ask.questions"]);
    const page = renderSlot(panel("attention"), { subPath: "" }, { rpc: rpcFor(quiet, "live") });
    expect((await page.findByRole("status")).textContent).toContain("Nothing needs you");
    const badge = badgeOf(quiet);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await badge()).toBeNull();
  });

  it("badges the Attention entry with every row, critical while one blocks", async () => {
    const live = badgeOf(fixture);
    await vi.waitFor(async () =>
      expect(await live()).toEqual({
        count: 4,
        tone: "critical",
        label: "Pi: 1 blocking, 3 waiting on you",
      }),
    );
    cleanup();
    // Without the question, the fixture's session is still running a tool: only owed rows.
    const owed = badgeOf(withViews(["ask.questions"]));
    await vi.waitFor(async () => expect(await owed()).toMatchObject({ count: 3, tone: "warning" }));
  });

  it("lists the thread's owed rows in the context card, stale dimmed, each opening its link", async () => {
    const section = renderSlot(cardSection("attention"), cardProps, { rpc: rpcFor(fixture) });
    const ready = (await section.findByText("Review acme/webhooks#212")).closest("button")!;
    expect(section.container.textContent).not.toContain("Retry policy");
    const states = Array.from(
      section.container.querySelectorAll('[data-pi-surface="attention-state"]'),
      (node) => node.textContent,
    );
    expect(states).toEqual(["ready", "ready", "stale"]);
    fireEvent.click(ready);
    // A row with no link opens the Attention page, where it can be answered.
    fireEvent.click(section.getByText("Pick the staging webhook host").closest("button")!);
    expect(section.inspection.navigateCalls).toEqual([
      { method: "openUrl", url: "https://github.com/acme/webhooks/pull/212" },
      { method: "toPluginPanel", path: "attention" },
    ]);
    // No rows, no section.
    const none = renderSlot(cardSection("attention"), cardProps, {
      rpc: rpcFor(withViews(["git.attention", "todo.attention"])),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(none.container.textContent).toBe("");
  });

  it("puts an attention dot on a thread row: red while it blocks, amber while it owes", async () => {
    const row = (attention: SessionSummary["attention"]) =>
      render(
        <RowBadge
          thread={{ id: THREAD } as never}
          data={
            new Map([
              [
                THREAD,
                {
                  threadId: THREAD,
                  source: "live",
                  connected: true,
                  updatedAt: NOW,
                  runningAgents: 0,
                  questions: 0,
                  attention,
                } satisfies SessionSummary,
              ],
            ])
          }
        />,
      ).container.querySelector('[data-pi-surface="attention-dot"]');
    expect(row({ blocking: 1, owed: 2 })?.className).toContain("bg-destructive");
    expect(row({ blocking: 0, owed: 2 })?.getAttribute("aria-label")).toBe("2 items need you");
    expect(row({ blocking: 0, owed: 2 })?.className).toContain("bg-warning");
    expect(row({ blocking: 0, owed: 0 })).toBeNull();
  });
});

describe("helpers", () => {
  it("reads counts, profile and questions from views, and formats durations", () => {
    expect(todoProgress(fixture)).toEqual({
      done: 3,
      total: 7,
      active: "Move retries into the queue worker",
    });
    expect(runningAgents(fixture)).toBe(2);
    expect(runningAgents(settleSnapshot(fixture, NOW))).toBe(0);
    expect(profileName(fixture)).toBe("orchestrate");
    expect(stashEntries(fixture)).toBe(4);
    expect(sessionModel(fixture)?.name).toBe("Webhook retry queue");
    expect(
      openQuestionnaires(fixture).map(({ view, questionnaire }) => [view, questionnaire.id]),
    ).toEqual([["ask.questions", "fixture-ask-1"]]);
    const empty: DeliverySnapshot = { id: "x", views: [] };
    expect([
      todoProgress(empty),
      runningAgents(empty),
      profileName(empty),
      stashEntries(empty),
    ]).toEqual([undefined, 0, undefined, 0]);
    expect([duration(42_000), duration(6 * 60_000), duration(125 * 60_000)]).toEqual([
      "42s",
      "6m",
      "2h 5m",
    ]);
    expect(toAnswer([{ options: [], text: " " }], "")).toEqual({ answers: [] });
  });
});

describe("gallery", () => {
  it("draws the experiment-only slots from a fixture session on the plugin's page", async () => {
    const slot = renderSlot(panel("attention"), { subPath: "gallery" }, { rpc: rpcFor(fixture) });
    expect(await slot.findByText("Thread context card: row and section")).toBeTruthy();
    expect(await slot.findByText("webhooks @ feat/retry-worker")).toBeTruthy();
    expect(await slot.findByRole("form", { name: "Pi's questions" })).toBeTruthy();
  });
});
