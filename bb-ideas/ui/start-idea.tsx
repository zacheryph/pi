// The start view: bb's own new-thread composer, seeded with the idea's text
// under a draft key of its own, so edits survive leaving and coming back and
// two ideas never share a draft. The composer opens on the idea's project when
// bb still lists it; its own picker chooses or changes where the thread goes.
// Nothing is sent until the composer's own submit.
import {
  experimental_NewThreadComposer as NewThreadComposer,
  useBbNavigate,
  useRpc,
  type NewThreadRequest,
} from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { rpcContract, type Idea, type ProjectChoice } from "../contract.ts";

/** Where an idea's composer keeps its draft. */
export const draftKeyFor = (ideaId: string) => `ideas:idea:${ideaId}`;

export interface StartIdeaProps {
  ideaId: string;
  idea: Idea | undefined;
  /** False until the ideas query answered, so a missing idea is not reported early. */
  loaded: boolean;
  projects: readonly ProjectChoice[] | undefined;
  onBack: () => void;
}

export function StartIdea({ ideaId, idea, loaded, projects, onBack }: StartIdeaProps) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto box-border flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-5">
        <div>
          <Button size="sm" variant="ghost" onClick={onBack} className="-ml-2">
            <Icon name="ArrowLeft" aria-hidden />
            Ideas
          </Button>
        </div>
        <StartBody key={ideaId} idea={idea} loaded={loaded} projects={projects} onBack={onBack} />
      </div>
    </div>
  );
}

function StartBody({ idea, loaded, projects, onBack }: Omit<StartIdeaProps, "ideaId">) {
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const [error, setError] = useState<string | null>(null);
  // While this composer submits, the claim shows the idea as starting; keep the
  // composer mounted so it can keep or clear its draft when the call settles.
  const [submitting, setSubmitting] = useState(false);

  if (!loaded || !projects) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!idea) return <p className="text-sm text-muted-foreground">This idea no longer exists.</p>;
  if (idea.threadId && !submitting)
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">This idea already has a thread.</p>
        <Button size="sm" onClick={() => navigate.toThread(idea.threadId!)}>
          <Icon name="ArrowUpRight" aria-hidden />
          Open Thread
        </Button>
      </div>
    );
  if (idea.starting && !submitting)
    return (
      <p className="text-sm text-muted-foreground">
        A thread is being started for this idea. It moves to Started when bb confirms it.
      </p>
    );

  // A project bb no longer lists is left out: the composer picks its default.
  const project = projects.find(({ id }) => id === idea.projectId)?.id;

  const submit = async (request: NewThreadRequest) => {
    setError(null);
    setSubmitting(true);
    try {
      const { threadId } = await rpc.call("start", { ideaId: idea.id, request });
      navigate.toThread(threadId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      // Rethrown so the composer keeps the draft.
      throw failure;
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Start a thread from this idea</h2>
        <Button size="sm" variant="outline" onClick={onBack}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Edit the prompt, project and model below; nothing is sent until you submit. Your edits are
        kept if you leave.
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <NewThreadComposer
        draftKey={draftKeyFor(idea.id)}
        initialPrompt={idea.text}
        defaultProjectId={project}
        layout="document"
        focusRequest={1}
        onSubmit={submit}
      />
    </div>
  );
}
