// Slot 7: thread row badges.
import type { ExperimentalThreadRowMetadataProps } from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { Icon } from "@/components/ui/icon";
import type { SessionSummary } from "../contract.ts";
import { useSessions } from "./session.ts";

export type SessionsByThread = ReadonlyMap<string, SessionSummary>;

/** Row metadata `useData`: one read for every row. */
export function useSessionsByThread(): SessionsByThread {
  const sessions = useSessions();
  return useMemo(() => new Map(sessions.map((session) => [session.threadId, session])), [sessions]);
}

export function RowBadge({ thread, data }: ExperimentalThreadRowMetadataProps<SessionsByThread>) {
  const session = data.get(thread.id);
  if (!session) return null;
  const { blocking, owed } = session.attention;
  if (!session.questions && !session.runningAgents && !blocking && !owed) return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      data-pi-surface="row-badge"
    >
      {blocking || owed ? (
        // The Attention page's dot: red while the session is blocked on the user, amber while
        // it only owes them something.
        <span
          className={`inline-block size-1.5 rounded-full ${blocking ? "bg-destructive" : "bg-warning"}`}
          role="img"
          aria-label={
            blocking ? "Waiting for you" : `${owed} ${owed === 1 ? "item needs" : "items need"} you`
          }
          title={
            blocking
              ? "Pi is waiting for you"
              : `${owed} ${owed === 1 ? "item needs" : "items need"} you`
          }
          data-pi-surface="attention-dot"
        />
      ) : null}
      {session.questions ? (
        <span
          className="inline-flex items-center gap-0.5 text-foreground"
          title={`Pi asked ${session.questions === 1 ? "a question" : `${session.questions} questions`}`}
        >
          <Icon name="MessageQuestion" className="size-3" aria-label="Open question" />
        </span>
      ) : null}
      {session.runningAgents ? (
        <span
          className="inline-flex items-center gap-0.5"
          title={`${session.runningAgents} Pi ${session.runningAgents === 1 ? "subagent" : "subagents"} running`}
        >
          <Icon name="Bot" className="size-3" aria-hidden />
          <span className="tabular-nums">{session.runningAgents}</span>
        </span>
      ) : null}
    </span>
  );
}
