// Step 4 of docs/roadmaps/2026-11-26-attention.md: what needs the user, from the `attention`
// RPC. The Attention page lists every session's rows; the thread context card
// lists the thread's owed rows; the navigation badge counts them all. The page's
// list is in attention-list.tsx, the rules every row follows in attention-rules.ts.
import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useRpcQuery,
  useBbNavigate,
  useRpc,
  type ExperimentalBadge,
  type ExperimentalThreadContextCardProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { rpcContract, type AttentionResult, type ThreadAttentionRow } from "../contract.ts";
import { AttentionList } from "./attention-list.tsx";
import { categoryIcon, type AttentionActions } from "./attention-rules.ts";
import { LineText, plainText } from "./surface.tsx";

export { owedText } from "./attention-rules.ts";

/** The Attention page's path under the plugin's navigation. */
export const ATTENTION_PATH = "attention";

const EMPTY: AttentionResult = { rows: [], blocking: 0, owed: 0, more: 0 };

/** Every session's rows: one live query shared by every slot. */
export function useAttention(): AttentionResult {
  const query = experimental_useRpcQuery({
    contract: rpcContract,
    method: "attention",
    input: null,
  });
  return query.data ?? EMPTY;
}

/** Navigation badge: everything that needs the user; critical while anything blocks. */
export function useAttentionBadge(): ExperimentalBadge | null {
  const { blocking, owed } = useAttention();
  const total = blocking + owed;
  if (!total) return null;
  const parts = [
    ...(blocking ? [`${blocking} blocking`] : []),
    ...(owed ? [`${owed} waiting on you`] : []),
  ];
  return {
    count: total,
    tone: blocking ? "critical" : "warning",
    label: `Pi: ${parts.join(", ")}`,
  };
}

/** The thread's rows, as the card and the segment read them. */
export function useThreadAttention(threadId: string): ThreadAttentionRow[] {
  const { rows } = useAttention();
  return useMemo(() => rows.filter((row) => row.threadId === threadId), [rows, threadId]);
}

/** Thread context card section: the thread's owed rows, each opening its link. */
export function AttentionCardSection({ threadId }: ExperimentalThreadContextCardProps) {
  const rows = useThreadAttention(threadId).filter((row) => row.kind === "owed");
  const navigate = useBbNavigate();
  if (!rows.length) return null;
  return (
    <>
      {rows.map((row) => {
        const stale = row.state === "stale";
        const tooltip = [plainText(row.title), row.reason].filter(Boolean).join(" · ");
        const link = row.link;
        return (
          <ThreadContextCardRow
            key={row.key}
            icon={categoryIcon(row.category)}
            label={
              <span className={stale ? "text-muted-foreground" : undefined}>
                <LineText line={row.title} />
              </span>
            }
            title={tooltip}
            trailing={
              <span
                className={stale ? "text-muted-foreground" : "text-warning"}
                data-pi-surface="attention-state"
              >
                {stale ? "stale" : "ready"}
              </span>
            }
            onClick={() =>
              link ? void navigate.openUrl(link.url) : navigate.toPluginPanel(ATTENTION_PATH)
            }
          />
        );
      })}
    </>
  );
}

export function AttentionPage(_props: PluginNavPanelProps) {
  const result = useAttention();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const actions = useMemo<AttentionActions>(
    () => ({
      onThread: (row) => navigate.toThread(row.threadId),
      onOpenUrl: (url) => void navigate.openUrl(url),
      onDismiss: async (row) => {
        const { queued } = await rpc.call("dismiss", {
          threadId: row.threadId,
          viewId: row.viewId,
          itemId: row.itemId,
          ...(row.rev ? { rev: row.rev } : {}),
        });
        return queued;
      },
      onReply: async (row, text) => {
        await rpc.call("reply", {
          threadId: row.threadId,
          viewId: row.viewId,
          itemId: row.itemId,
          ...(row.rev ? { rev: row.rev } : {}),
          text,
        });
      },
    }),
    [navigate, rpc],
  );
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl space-y-4 p-4 md:p-5">
        <p className="text-sm text-muted-foreground">
          What your Pi sessions are waiting on you for: questions that stop the agent, and work it
          handed you.
        </p>
        <AttentionList result={result} actions={actions} />
      </div>
    </div>
  );
}
