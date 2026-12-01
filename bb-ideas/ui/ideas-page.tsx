// The Ideas page: **Not started** (newest first) and **Started** (last started
// first) as two tabs, each idea with its project as bb names it now, and the
// start view that opens bb's composer for one idea. The panel's subPath picks
// the view, so browser back walks between them.
import {
  experimental_useRpcQuery,
  useBbNavigate,
  useRpc,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { rpcContract, STALE_LAUNCH_MS, type Idea, type ProjectChoice } from "../contract.ts";
import { modKey } from "./keys.ts";
import { StartIdea } from "./start-idea.tsx";

/** The Ideas page's path under the plugin's navigation. */
export const IDEAS_PATH = "ideas";
const STARTED = "started";

/** The subPath of the start view for one idea. */
export const startPath = (ideaId: string) => `start/${ideaId}`;

export type IdeasView =
  | { view: "not-started" }
  | { view: "started" }
  | { view: "start"; ideaId: string };

/** Reads the panel's subPath, whose segments arrive percent-encoded. */
export function parseSubPath(subPath: string): IdeasView {
  const [first, second] = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  if (first === STARTED) return { view: "started" };
  if (first === "start" && second) return { view: "start", ideaId: second };
  return { view: "not-started" };
}

/** An idea's project label: its current name, or why there is none. */
export function projectLabel(
  projectId: string | null,
  projects: readonly ProjectChoice[] | undefined,
): string {
  if (!projectId) return "No project";
  if (!projects) return "";
  return projects.find(({ id }) => id === projectId)?.name ?? "Project no longer in bb";
}

/** Whether the idea's project is one bb lists, so the composer can open on it. */
export const hasLiveProject = (idea: Idea, projects: readonly ProjectChoice[] | undefined) =>
  Boolean(idea.projectId && projects?.some(({ id }) => id === idea.projectId));

export interface IdeaListProps {
  ideas: readonly Idea[] | undefined;
  projects: readonly ProjectChoice[] | undefined;
  failed?: boolean;
  /** Which list this is; it names the list and picks each row's actions. */
  kind: "not-started" | "started";
  onStart?: (idea: Idea) => void;
  onOpenThread?: (idea: Idea) => void;
  onCheckAgain?: (idea: Idea) => void;
  /** The current time, for offering Check again on a launch that ran long. */
  now?: number;
}

export function IdeaList({
  ideas,
  projects,
  failed,
  kind,
  onStart,
  onOpenThread,
  onCheckAgain,
  now = Date.now(),
}: IdeaListProps) {
  if (!ideas)
    return (
      <p className="text-sm text-muted-foreground">
        {failed ? "Could not load your ideas." : "Loading…"}
      </p>
    );
  if (!ideas.length)
    return (
      <p className="text-sm text-muted-foreground">
        {kind === "started"
          ? "No started ideas. Start a thread from one under Not started."
          : `No ideas yet. Press ${modKey()}I anywhere in bb to capture one.`}
      </p>
    );
  return (
    <ul className="flex flex-col gap-2" aria-label={kind === "started" ? "Started" : "Not started"}>
      {ideas.map((idea) => (
        <li
          key={idea.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2.5"
          data-idea={idea.id}
        >
          <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
            <span className="whitespace-pre-wrap break-words text-sm font-medium">{idea.text}</span>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Icon name="Folder" className="size-3" aria-hidden />
              {projectLabel(idea.projectId, projects)}
            </span>
          </div>
          <IdeaActions
            idea={idea}
            projects={projects}
            kind={kind}
            onStart={onStart}
            onOpenThread={onOpenThread}
            onCheckAgain={onCheckAgain}
            now={now}
          />
        </li>
      ))}
    </ul>
  );
}

function IdeaActions({
  idea,
  projects,
  kind,
  onStart,
  onOpenThread,
  onCheckAgain,
  now,
}: Omit<IdeaListProps, "ideas" | "failed"> & { idea: Idea; now: number }) {
  if (kind === "started")
    return (
      <Button size="sm" variant="outline" onClick={() => onOpenThread?.(idea)}>
        <Icon name="ArrowUpRight" aria-hidden />
        Open thread
      </Button>
    );
  if (idea.starting)
    return (
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        Starting…
        {now - (idea.claimedAt ?? now) >= STALE_LAUNCH_MS ? (
          <Button size="sm" variant="outline" onClick={() => onCheckAgain?.(idea)}>
            Check again
          </Button>
        ) : null}
      </span>
    );
  if (!projects) return null;
  return (
    <Button size="sm" variant="outline" onClick={() => onStart?.(idea)}>
      {hasLiveProject(idea, projects) ? "Start thread" : "Choose project…"}
    </Button>
  );
}

function Tabs({
  current,
  counts,
  onSelect,
}: {
  current: "not-started" | "started";
  counts: { notStarted?: number; started?: number };
  onSelect: (tab: "not-started" | "started") => void;
}) {
  const tab = (id: "not-started" | "started", label: string, count: number | undefined) => (
    <button
      type="button"
      role="tab"
      aria-selected={current === id}
      onClick={() => onSelect(id)}
      className="-mb-px border-b-2 border-transparent px-1 pb-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-selected:border-foreground aria-selected:text-foreground"
    >
      {label}
      {count === undefined ? null : <span className="ml-1.5 text-muted-foreground">{count}</span>}
    </button>
  );
  return (
    <div role="tablist" aria-label="Ideas" className="flex gap-4 border-b border-border">
      {tab("not-started", "Not started", counts.notStarted)}
      {tab("started", "Started", counts.started)}
    </div>
  );
}

export function IdeasPage({ subPath, onNewIdea }: PluginNavPanelProps & { onNewIdea: () => void }) {
  const ideas = experimental_useRpcQuery({ contract: rpcContract, method: "ideas", input: null });
  const projects = experimental_useRpcQuery({
    contract: rpcContract,
    method: "projects",
    input: null,
  });
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const [notice, setNotice] = useState<string | null>(null);
  const route = parseSubPath(subPath);
  // Re-render while a launch is in progress, so Check again appears on time.
  const [now, setNow] = useState(Date.now);
  const anyStarting = Boolean(ideas.data?.notStarted.some(({ starting }) => starting));
  useEffect(() => {
    if (!anyStarting) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [anyStarting]);
  const toList = (tab: "not-started" | "started") =>
    navigate.toPluginPanel(IDEAS_PATH, { subPath: tab === "started" ? STARTED : "" });

  if (route.view === "start") {
    const all = ideas.data && [...ideas.data.notStarted, ...ideas.data.started];
    return (
      <StartIdea
        ideaId={route.ideaId}
        idea={all?.find(({ id }) => id === route.ideaId)}
        loaded={Boolean(all)}
        projects={projects.data?.projects}
        personalProjectId={projects.data?.personalProjectId ?? null}
        onBack={() => toList("not-started")}
      />
    );
  }

  /** Settles a launch that ran long: bb made the thread, or the idea is free again. */
  const checkAgain = async (idea: Idea) => {
    setNotice(null);
    try {
      const { threadId } = await rpc.call("recover", { ideaId: idea.id });
      setNotice(
        threadId
          ? "bb had made the thread; the idea is under Started."
          : "bb made no thread for it; you can start it again.",
      );
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const tab = route.view;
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
        <Tabs
          current={tab}
          counts={{
            notStarted: ideas.data?.notStarted.length,
            started: ideas.data?.started.length,
          }}
          onSelect={toList}
        />
        {notice ? (
          <p role="status" className="text-xs text-muted-foreground">
            {notice}
          </p>
        ) : null}
        <div role="tabpanel">
          <IdeaList
            kind={tab}
            ideas={tab === "started" ? ideas.data?.started : ideas.data?.notStarted}
            projects={projects.data?.projects}
            failed={Boolean(ideas.error)}
            now={now}
            onStart={(idea) => navigate.toPluginPanel(IDEAS_PATH, { subPath: startPath(idea.id) })}
            onOpenThread={(idea) => idea.threadId && navigate.toThread(idea.threadId)}
            onCheckAgain={(idea) => void checkAgain(idea)}
          />
        </div>
      </div>
    </div>
  );
}
