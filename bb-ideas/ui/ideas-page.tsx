// The Ideas page: ideas not yet started, newest first, each with its project as
// bb names it now. Starting a thread from one is steps 4 and 5 of
// docs/roadmaps/2026-11-29-bb-ideas.md.
import { experimental_useRpcQuery, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { rpcContract, type Idea, type ProjectChoice } from "../contract.ts";

/** The Ideas page's path under the plugin's navigation. */
export const IDEAS_PATH = "ideas";

/** An idea's project label: its current name, or why there is none. */
export function projectLabel(
  projectId: string | null,
  projects: readonly ProjectChoice[] | undefined,
): string {
  if (!projectId) return "No project";
  if (!projects) return "";
  return projects.find(({ id }) => id === projectId)?.name ?? "Project no longer in bb";
}

export interface IdeaListProps {
  ideas: readonly Idea[] | undefined;
  projects: readonly ProjectChoice[] | undefined;
  failed?: boolean;
}

export function IdeaList({ ideas, projects, failed }: IdeaListProps) {
  if (!ideas)
    return (
      <p className="text-sm text-muted-foreground">
        {failed ? "Could not load your ideas." : "Loading…"}
      </p>
    );
  if (!ideas.length)
    return (
      <p className="text-sm text-muted-foreground">
        No ideas yet. Press Mod+I anywhere in bb to capture one.
      </p>
    );
  return (
    <ul className="flex flex-col gap-2" aria-label="Not started">
      {ideas.map((idea) => (
        <li
          key={idea.id}
          className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2.5"
          data-idea={idea.id}
        >
          <span className="whitespace-pre-wrap break-words text-sm font-medium">{idea.text}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="Folder" className="size-3" aria-hidden />
            {projectLabel(idea.projectId, projects)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function IdeasPage({ onNewIdea }: PluginNavPanelProps & { onNewIdea: () => void }) {
  const ideas = experimental_useRpcQuery({ contract: rpcContract, method: "ideas", input: null });
  const projects = experimental_useRpcQuery({
    contract: rpcContract,
    method: "projects",
    input: null,
  });
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl space-y-4 p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Ideas you saved to start a thread from later.
          </p>
          <Button size="sm" onClick={onNewIdea}>
            <Icon name="Plus" aria-hidden />
            New idea
          </Button>
        </div>
        <h2 className="text-sm font-medium">
          Not started
          {ideas.data ? (
            <span className="ml-1.5 text-muted-foreground">{ideas.data.ideas.length}</span>
          ) : null}
        </h2>
        <IdeaList
          ideas={ideas.data?.ideas}
          projects={projects.data?.projects}
          failed={Boolean(ideas.error)}
        />
      </div>
    </div>
  );
}
