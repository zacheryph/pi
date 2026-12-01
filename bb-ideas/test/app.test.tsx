// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Idea, ProjectChoice } from "../contract.ts";
import { CaptureForm, CaptureOverlay } from "../ui/capture.tsx";
import { captureCommands, captureState } from "../ui/capture-state.ts";
import { IdeaList, projectLabel } from "../ui/ideas-page.tsx";

afterEach(cleanup);

const PROJECTS: ProjectChoice[] = [
  { id: "proj_pi", name: "pi" },
  { id: "proj_homelab", name: "Homelab" },
];

const idea = (id: string, text: string, projectId: string | null): Idea => ({
  id,
  text,
  projectId,
  createdAt: 1,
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
      save: screen.getByRole("button", { name: "Save idea" }) as HTMLButtonElement,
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
    expect(onSave).toHaveBeenCalledWith("Compare local backup options", "proj_homelab");
  });

  it("No project saves null", async () => {
    const { text, project, save, onSave } = form();
    fireEvent.change(text, { target: { value: "Untagged" } });
    fireEvent.change(project, { target: { value: "" } });
    await act(async () => fireEvent.click(save));
    expect(onSave).toHaveBeenCalledWith("Untagged", null);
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
    await act(async () => fireEvent.click(slot.getByRole("button", { name: "Save idea" })));

    expect(create).toHaveBeenCalledWith({
      text: "Retry budget per tenant",
      projectId: "proj_homelab",
    });
    expect(state.get()).toBeNull();
  });
});

describe("ideas page", () => {
  it("labels each idea with its project's current name", () => {
    expect(projectLabel(null, PROJECTS)).toBe("No project");
    expect(projectLabel("proj_pi", PROJECTS)).toBe("pi");
    expect(projectLabel("proj_gone", PROJECTS)).toBe("Project no longer in bb");
    expect(projectLabel("proj_pi", undefined)).toBe("");
  });

  it("lists ideas in the order given, with their projects", () => {
    render(
      <IdeaList
        ideas={[
          idea("idea_2", "Compare local backup options", null),
          idea("idea_1", "Log", "proj_pi"),
        ]}
        projects={PROJECTS}
      />,
    );
    const rows = screen.getByRole("list", { name: "Not started" }).querySelectorAll("li");
    expect(Array.from(rows, (row) => row.textContent)).toEqual([
      "Compare local backup optionsNo project",
      "Logpi",
    ]);
  });

  it("says how to capture when there are no ideas", () => {
    render(<IdeaList ideas={[]} projects={PROJECTS} />);
    expect(screen.getByText(/Press Mod\+I/)).toBeTruthy();
  });
});
