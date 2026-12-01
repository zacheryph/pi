// @vitest-environment jsdom
import type { NewThreadComposerProps, NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STALE_LAUNCH_MS, type Idea, type ProjectChoice } from "../contract.ts";
import { CaptureForm, CaptureOverlay } from "../ui/capture.tsx";
import { captureCommands, captureState } from "../ui/capture-state.ts";
import {
  ArchivedList,
  IdeaList,
  parseSubPath,
  projectLabel,
  startPath,
} from "../ui/ideas-page.tsx";
import { draftKeyFor, StartIdea, type StartIdeaProps } from "../ui/start-idea.tsx";

// bb's composer keeps its draft when onSubmit rejects and clears it when it
// resolves. The test runtime's stand-in drops the promise, so wrap it to record
// which happened.
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  const { createElement, useState } = await import("react");
  const Composer = actual.experimental_NewThreadComposer;
  return {
    ...actual,
    experimental_NewThreadComposer: (props: NewThreadComposerProps) => {
      const [outcome, setOutcome] = useState("");
      return createElement(
        "div",
        { "data-testid": "submit-outcome", "data-outcome": outcome },
        createElement(Composer, {
          ...props,
          onSubmit: (request: NewThreadRequest) =>
            Promise.resolve()
              .then(() => props.onSubmit(request))
              .then(
                () => setOutcome("draft cleared"),
                () => setOutcome("draft kept"),
              ),
        }),
      );
    },
  };
});

afterEach(cleanup);

const PROJECTS: ProjectChoice[] = [
  { id: "proj_pi", name: "pi" },
  { id: "proj_homelab", name: "Homelab" },
];

const idea = (
  id: string,
  text: string,
  projectId: string | null,
  more: Partial<Idea> = {},
): Idea => ({
  id,
  text,
  projectId,
  createdAt: 1,
  threadId: null,
  startedAt: null,
  starting: false,
  claimedAt: null,
  archivedAt: null,
  ...more,
});

const commandContext = (projectId: string | null) =>
  ({ threadId: projectId ? "thr_1" : null, projectId, experimental_panel: {} }) as never;

describe("registration", () => {
  it("registers the Ideas page, the capture overlay and both capture commands", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    expect(app.navPanels.map(({ path, title }) => ({ path, title }))).toEqual([
      { path: "ideas", title: "Ideas" },
    ]);
    expect(app.appOverlays.map(({ id }) => id)).toEqual(["capture"]);
    const commands = (app as unknown as { commandPaletteActions: Array<{ id: string }> })
      .commandPaletteActions;
    expect(commands.map(({ id }) => id).sort()).toEqual(["new-idea", "new-idea-no-project"]);
  });
});

describe("capture commands", () => {
  it("Mod+I captures for the project in view and Mod+Shift+I without one", () => {
    const state = captureState();
    const [forProject, withoutProject] = captureCommands(state);
    expect(forProject!.defaultShortcut).toEqual({ key: "i", mod: true });
    expect(withoutProject!.defaultShortcut).toEqual({ key: "i", mod: true, shift: true });

    void forProject!.run(commandContext("proj_pi"));
    expect(state.get()).toMatchObject({ projectId: "proj_pi" });
    void withoutProject!.run(commandContext("proj_pi"));
    expect(state.get()).toMatchObject({ projectId: null });
  });

  it("Mod+I on a page without a project captures without one", () => {
    const state = captureState();
    void captureCommands(state)[0]!.run(commandContext(null));
    expect(state.get()).toMatchObject({ projectId: null });
  });

  it("each open is a new request, and close clears it", () => {
    const state = captureState();
    const listener = vi.fn();
    state.subscribe(listener);
    state.open(null);
    const first = state.get()!.seq;
    state.open(null);
    expect(state.get()!.seq).toBeGreaterThan(first);
    state.close();
    expect(state.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("capture form", () => {
  const form = (props: Partial<Parameters<typeof CaptureForm>[0]> = {}) => {
    const onSave = vi.fn(async () => {});
    const onCancel = vi.fn();
    render(
      <CaptureForm
        initialProjectId="proj_pi"
        projects={PROJECTS}
        onSave={onSave}
        onCancel={onCancel}
        {...props}
      />,
    );
    return {
      onSave: (props.onSave as typeof onSave | undefined) ?? onSave,
      onCancel,
      text: screen.getByRole("textbox", { name: "Idea" }) as HTMLTextAreaElement,
      project: screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement,
      save: screen.getByRole("button", { name: "Save Idea" }) as HTMLButtonElement,
    };
  };

  it("focuses the idea, prefills the project and keeps Save off while blank", () => {
    const { text, project, save } = form();
    expect(document.activeElement).toBe(text);
    expect(project.value).toBe("proj_pi");
    expect(save.disabled).toBe(true);
    fireEvent.change(text, { target: { value: "   " } });
    expect(save.disabled).toBe(true);
  });

  it("Enter saves with the chosen project; Shift+Enter does not", async () => {
    const { text, project, onSave } = form();
    fireEvent.change(text, { target: { value: "Compare local backup options" } });
    fireEvent.change(project, { target: { value: "proj_homelab" } });
    fireEvent.keyDown(text, { key: "Enter", shiftKey: true });
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(text, { key: "Enter" });
    });
    expect(onSave).toHaveBeenCalledWith("Compare local backup options", "proj_homelab", false);
  });

  it("Mod+Enter and Start Thread save and ask to start", async () => {
    const { text, onSave } = form();
    fireEvent.change(text, { target: { value: "Start me" } });
    await act(async () => {
      fireEvent.keyDown(text, { key: "Enter", metaKey: true });
    });
    expect(onSave).toHaveBeenLastCalledWith("Start me", "proj_pi", true);
    cleanup();
    const second = form();
    fireEvent.change(second.text, { target: { value: "Start me too" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start Thread" })));
    expect(second.onSave).toHaveBeenLastCalledWith("Start me too", "proj_pi", true);
  });

  it("No Project saves null", async () => {
    const { text, project, save, onSave } = form();
    fireEvent.change(text, { target: { value: "Untagged" } });
    fireEvent.change(project, { target: { value: "" } });
    await act(async () => fireEvent.click(save));
    expect(onSave).toHaveBeenCalledWith("Untagged", null, false);
  });

  it("a project bb does not list reads as no project", () => {
    const { project } = form({ initialProjectId: "proj_personal" });
    expect(project.value).toBe("");
  });

  it("a failed save shows why and keeps the text", async () => {
    const { text, save } = form({ onSave: async () => Promise.reject(new Error("Disk full")) });
    fireEvent.change(text, { target: { value: "Keep me" } });
    await act(async () => fireEvent.click(save));
    expect(screen.getByRole("alert").textContent).toBe("Disk full");
    expect(text.value).toBe("Keep me");
    expect(text.disabled).toBe(false);
  });

  it("Cancel closes without saving", () => {
    const { onCancel, onSave } = form();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("capture overlay", () => {
  it("opens on request, saves through the create RPC and closes", async () => {
    const state = captureState();
    const create = vi.fn(
      async ({ text, projectId }: { text: string; projectId: string | null }) => ({
        idea: idea("idea_1", text, projectId),
      }),
    );
    const slot = renderSlot(
      { component: () => <CaptureOverlay state={state} /> },
      {},
      {
        rpc: { projects: async () => ({ projects: PROJECTS }), create } as never,
      },
    );
    expect(slot.queryByRole("textbox", { name: "Idea" })).toBeNull();

    act(() => state.open("proj_homelab"));
    const text = await slot.findByRole("textbox", { name: "Idea" });
    expect((slot.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe(
      "proj_homelab",
    );
    fireEvent.change(text, { target: { value: "Retry budget per tenant" } });
    await act(async () => fireEvent.click(slot.getByRole("button", { name: "Save Idea" })));

    expect(create).toHaveBeenCalledWith({
      text: "Retry budget per tenant",
      projectId: "proj_homelab",
    });
    expect(state.get()).toBeNull();
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("Start Thread saves and opens the new idea's start view", async () => {
    const state = captureState();
    const slot = renderSlot(
      { component: () => <CaptureOverlay state={state} /> },
      {},
      {
        rpc: {
          projects: async () => ({ projects: PROJECTS, personalProjectId: "proj_personal" }),
          create: async ({ text }: { text: string }) => ({ idea: idea("idea_7", text, null) }),
        } as never,
      },
    );
    act(() => state.open(null));
    fireEvent.change(await slot.findByRole("textbox", { name: "Idea" }), {
      target: { value: "Start right away" },
    });
    await act(async () => fireEvent.click(slot.getByRole("button", { name: "Start Thread" })));
    expect(state.get()).toBeNull();
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toPluginPanel", path: "ideas", options: { subPath: "start/idea_7" } },
    ]);
  });
});

describe("ideas page", () => {
  it("labels each idea with its project's current name", () => {
    expect(projectLabel(null, PROJECTS)).toBe("No Project");
    expect(projectLabel("proj_pi", PROJECTS)).toBe("pi");
    expect(projectLabel("proj_gone", PROJECTS)).toBe("Project No Longer in bb");
    expect(projectLabel("proj_pi", undefined)).toBe("");
  });

  it("reads its view from the panel's subPath", () => {
    expect(parseSubPath("")).toEqual({ view: "not-started" });
    expect(parseSubPath("started")).toEqual({ view: "started" });
    expect(parseSubPath("archived")).toEqual({ view: "archived" });
    expect(parseSubPath(startPath("idea_1"))).toEqual({ view: "start", ideaId: "idea_1" });
    expect(parseSubPath("start/idea%201")).toEqual({ view: "start", ideaId: "idea 1" });
  });

  it("lists ideas in the order given, with their projects", () => {
    render(
      <IdeaList
        kind="not-started"
        ideas={[
          idea("idea_2", "Compare local backup options", null),
          idea("idea_1", "Log", "proj_pi"),
        ]}
        projects={PROJECTS}
      />,
    );
    const rows = screen.getByRole("list", { name: "Not Started" }).querySelectorAll("li");
    expect(Array.from(rows, (row) => row.textContent)).toEqual([
      "Compare local backup optionsNo ProjectArchiveChoose Project…",
      "LogpiArchiveStart Thread",
    ]);
  });

  it("offers Archive, and Start Thread for a live project or Choose Project… otherwise", () => {
    const onStart = vi.fn();
    const onArchive = vi.fn();
    const ideas = [
      idea("idea_1", "Tagged", "proj_pi"),
      idea("idea_2", "Untagged", null),
      idea("idea_3", "Vanished", "proj_gone"),
    ];
    render(
      <IdeaList
        kind="not-started"
        ideas={ideas}
        projects={PROJECTS}
        onStart={onStart}
        onArchive={onArchive}
      />,
    );
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons).toEqual([
      "Archive",
      "Start Thread",
      "Archive",
      "Choose Project…",
      "Archive",
      "Choose Project…",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Start Thread" }));
    expect(onStart).toHaveBeenCalledWith(ideas[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Archive" })[1]!);
    expect(onArchive).toHaveBeenCalledWith(ideas[1]);
  });

  it("a starting idea offers no launch, and Check Again once it ran long", () => {
    const onCheckAgain = vi.fn();
    const starting = idea("idea_1", "In flight", "proj_pi", { starting: true, claimedAt: 1_000 });
    const { rerender } = render(
      <IdeaList
        kind="not-started"
        ideas={[starting]}
        projects={PROJECTS}
        now={1_000 + STALE_LAUNCH_MS - 1}
        onCheckAgain={onCheckAgain}
      />,
    );
    expect(screen.getByText("Starting…")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    rerender(
      <IdeaList
        kind="not-started"
        ideas={[starting]}
        projects={PROJECTS}
        now={1_000 + STALE_LAUNCH_MS}
        onCheckAgain={onCheckAgain}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Check Again" }));
    expect(onCheckAgain).toHaveBeenCalledWith(starting);
  });

  it("Started lists ideas with Archive and Open Thread", () => {
    const onOpenThread = vi.fn();
    const onArchive = vi.fn();
    const started = idea("idea_1", "Done", "proj_pi", { threadId: "thr_1", startedAt: 2 });
    render(
      <IdeaList
        kind="started"
        ideas={[started]}
        projects={PROJECTS}
        onOpenThread={onOpenThread}
        onArchive={onArchive}
      />,
    );
    expect(screen.getByRole("list", { name: "Started" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Thread" }));
    expect(onOpenThread).toHaveBeenCalledWith(started);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(onArchive).toHaveBeenCalledWith(started);
  });

  it("Archived shows one line per idea, with Show More while there are more", () => {
    const onShowMore = vi.fn();
    const onRestore = vi.fn();
    const archivedAt = new Date(2026, 10, 30).getTime();
    const ideas = Array.from({ length: 10 }, (_, n) =>
      idea(`idea_${n}`, `Idea ${n}`, "proj_pi", { threadId: `thr_${n}`, archivedAt }),
    );
    const { rerender } = render(
      <ArchivedList
        ideas={ideas}
        total={12}
        projects={PROJECTS}
        onShowMore={onShowMore}
        onRestore={onRestore}
        now={archivedAt}
      />,
    );
    const rows = screen.getByRole("list", { name: "Archived" }).querySelectorAll("li");
    expect(rows).toHaveLength(10);
    expect(rows[0]!.textContent).toContain("Idea 0");
    expect(rows[0]!.textContent).toContain("Nov 30");
    expect(screen.getByText("10 of 12")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show More" }));
    expect(onShowMore).toHaveBeenCalled();
    fireEvent.click(within(rows[1]!).getByRole("button", { name: "Restore" }));
    expect(onRestore).toHaveBeenCalledWith(ideas[1]);

    rerender(<ArchivedList ideas={ideas} total={10} projects={PROJECTS} now={archivedAt} />);
    expect(screen.queryByRole("button", { name: "Show More" })).toBeNull();
    const neverStarted = idea("idea_x", "Never started", null, { archivedAt });
    rerender(
      <ArchivedList ideas={[neverStarted]} total={1} projects={PROJECTS} now={archivedAt} />,
    );
    const row = screen.getByRole("list", { name: "Archived" }).querySelector("li")!;
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.ariaLabel),
    ).toEqual(["Restore"]);
    rerender(<ArchivedList ideas={[]} total={0} projects={PROJECTS} />);
    expect(screen.getByText(/No archived ideas/)).toBeTruthy();
  });

  it("says how to capture when there are no ideas", () => {
    render(<IdeaList kind="not-started" ideas={[]} projects={PROJECTS} />);
    expect(screen.getByText(/to capture one/)).toBeTruthy();
  });
});

describe("start view", () => {
  const start = (
    props: Partial<StartIdeaProps> = {},
    rpc: Record<string, (input: never) => Promise<unknown>> = {},
  ) => {
    const onBack = vi.fn();
    const subject = props.idea ?? idea("idea_1", "Retry budget per tenant", "proj_pi");
    const all: StartIdeaProps = {
      ideaId: subject.id,
      idea: subject,
      loaded: true,
      projects: PROJECTS,
      personalProjectId: "proj_personal",
      onBack,
      ...props,
    };
    const slot = renderSlot({ component: (p: StartIdeaProps) => <StartIdea {...p} /> }, all, {
      rpc: rpc as never,
    });
    return { slot, onBack };
  };
  const composer = (slot: ReturnType<typeof renderSlot>) =>
    slot.getByTestId("bb-new-thread-composer");

  it("opens bb's composer on the idea's project, seeded with its text and its own draft", () => {
    const { slot } = start();
    const box = composer(slot);
    expect(box.dataset.defaultProjectId).toBe("proj_pi");
    expect(box.dataset.draftKey).toBe(draftKeyFor("idea_1"));
    expect(box.dataset.focusRequest).toBe("1");
    expect(box.dataset.layout).toBe("document");
    expect((slot.getByTestId("bb-new-thread-composer-input") as HTMLTextAreaElement).value).toBe(
      "Retry budget per tenant",
    );
  });

  it("two ideas never share a draft", () => {
    expect(draftKeyFor("idea_1")).not.toBe(draftKeyFor("idea_2"));
  });

  it("sends nothing until the composer submits, then starts and opens the thread", async () => {
    const startRpc = vi.fn(async () => ({ threadId: "thr_1" }));
    const { slot } = start({}, { start: startRpc });
    expect(startRpc).not.toHaveBeenCalled();
    fireEvent.change(slot.getByTestId("bb-new-thread-composer-input"), {
      target: { value: "Retry budget per tenant, edited" },
    });
    await act(async () => fireEvent.click(slot.getByTestId("bb-new-thread-composer-submit")));
    expect(startRpc).toHaveBeenCalledWith({
      ideaId: "idea_1",
      request: expect.objectContaining({
        projectId: "proj_pi",
        input: [{ type: "text", text: "Retry budget per tenant, edited", mentions: [] }],
      }),
    });
    expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_1" }]);
    expect(slot.getByTestId("submit-outcome").dataset.outcome).toBe("draft cleared");
  });

  it("a failed start says why, stays put and keeps the composer", async () => {
    const { slot } = start(
      {},
      {
        start: async () => {
          throw new Error("This idea is already being started.");
        },
      },
    );
    await act(async () => fireEvent.click(slot.getByTestId("bb-new-thread-composer-submit")));
    expect(slot.getByRole("alert").textContent).toBe("This idea is already being started.");
    expect(slot.inspection.navigateCalls).toEqual([]);
    expect(slot.getByTestId("submit-outcome").dataset.outcome).toBe("draft kept");
    expect(composer(slot)).toBeTruthy();
  });

  it("an idea without a project asks where to go first, including No Project", () => {
    const { slot } = start({ idea: idea("idea_2", "Untagged", null) });
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
    const choices = within(slot.getByRole("list", { name: "Projects" }))
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(choices).toEqual(["pi", "Homelab", "No Project"]);
    fireEvent.click(slot.getByRole("button", { name: "No Project" }));
    expect(composer(slot).dataset.defaultProjectId).toBe("proj_personal");
    fireEvent.click(slot.getByRole("button", { name: "Choose Another Project" }));
    fireEvent.click(slot.getByRole("button", { name: "Homelab" }));
    expect(composer(slot).dataset.defaultProjectId).toBe("proj_homelab");
  });

  it("an idea whose project left bb asks where to go", () => {
    const { slot } = start({ idea: idea("idea_3", "Vanished", "proj_gone") });
    expect(slot.getByText(/no longer in bb/)).toBeTruthy();
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
  });

  it("a started idea offers its thread instead of a second launch", () => {
    const { slot } = start({
      idea: idea("idea_1", "Done", "proj_pi", { threadId: "thr_4", startedAt: 2 }),
    });
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Open Thread" }));
    expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_4" }]);
  });

  it("an idea being started elsewhere offers no composer", () => {
    const { slot } = start({
      idea: idea("idea_1", "Busy", "proj_pi", { starting: true, claimedAt: 1 }),
    });
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
    expect(slot.getByText(/being started/)).toBeTruthy();
  });

  it("Cancel and the back button return to the list", () => {
    const { slot, onBack } = start();
    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    fireEvent.click(slot.getByRole("button", { name: "Ideas" }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("an unknown idea says so once the ideas loaded", () => {
    const { slot } = start({ ideaId: "idea_x", idea: undefined });
    expect(slot.getByText("This idea no longer exists.")).toBeTruthy();
  });
});
