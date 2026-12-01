// The capture form: an idea, an optional project, Save or Cancel. It opens over
// whatever is on screen and leaves it as it was, including an unfinished reply
// in the thread's composer.
import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { MAX_IDEA_TEXT, rpcContract, type ProjectChoice } from "../contract.ts";
import type { CaptureState } from "./capture-state.ts";

export interface CaptureFormProps {
  /** The project to prefill, or null for none. */
  initialProjectId: string | null;
  /** bb's projects, once loaded. */
  projects: readonly ProjectChoice[] | undefined;
  /** Rejects with the reason to show; the form keeps the text. */
  onSave: (text: string, projectId: string | null) => Promise<void>;
  onCancel: () => void;
}

const NO_PROJECT = "";

export function CaptureForm({ initialProjectId, projects, onSave, onCancel }: CaptureFormProps) {
  const [text, setText] = useState("");
  const [project, setProject] = useState(initialProjectId ?? NO_PROJECT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A project bb no longer lists (or its personal one) reads as no project.
  useEffect(() => {
    if (projects && project !== NO_PROJECT && !projects.some(({ id }) => id === project))
      setProject(NO_PROJECT);
  }, [projects, project]);

  const blank = !text.trim();
  const save = async () => {
    if (blank || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(text, project === NO_PROJECT ? null : project);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Idea
        <textarea
          aria-label="Idea"
          placeholder="What do you want to come back to?"
          rows={3}
          maxLength={MAX_IDEA_TEXT}
          autoFocus
          value={text}
          disabled={saving}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void save();
            }
          }}
          className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm font-normal placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
        />
      </label>
      <label className="flex items-center gap-3 text-sm font-medium">
        Project
        <select
          aria-label="Project"
          value={project}
          disabled={saving}
          onChange={(event) => setProject(event.target.value)}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm font-normal focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 sm:max-w-64"
        >
          <option value={NO_PROJECT}>No project</option>
          {projects?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
          {!projects && project !== NO_PROJECT ? (
            <option value={project}>This project</option>
          ) : null}
        </select>
      </label>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error ? (
          <span role="alert" className="mr-auto text-xs text-destructive">
            {error}
          </span>
        ) : (
          <span className="mr-auto text-xs text-muted-foreground">
            Enter saves · Shift+Enter adds a line
          </span>
        )}
        <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={blank || saving}>
          {saving ? "Saving…" : "Save idea"}
        </Button>
      </div>
    </form>
  );
}

/** The app overlay: the capture form in a dialog while the capture state is open. */
export function CaptureOverlay({ state }: { state: CaptureState }) {
  const request = useSyncExternalStore(state.subscribe, state.get, state.get);
  const rpc = useRpc<typeof rpcContract>();
  const projects = experimental_useRpcQuery({
    contract: rpcContract,
    method: "projects",
    input: null,
    enabled: request !== null,
  });
  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : state.close())}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle>New idea</DialogTitle>
        <DialogDescription className="sr-only">
          Save an idea to start a thread from later.
        </DialogDescription>
        {request ? (
          <CaptureForm
            key={request.seq}
            initialProjectId={request.projectId}
            projects={projects.data?.projects}
            onCancel={() => state.close()}
            onSave={async (text, projectId) => {
              await rpc.call("create", { text, projectId });
              state.close();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
