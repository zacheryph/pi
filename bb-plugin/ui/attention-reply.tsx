// The reply box docked under the Attention reading pane: sends the user's answer to the
// row's `reply` action.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MAX_ATTENTION_REPLY } from "pi-surface/attention";
import type { ThreadAttentionRow } from "../contract.ts";
import type { AttentionActions } from "./attention-rules.ts";
import { plainText } from "./surface.tsx";

/**
 * The reply box for a row: the draft and any refusal stay until a send succeeds.
 * `onDone(false)` asks to drop the draft (Cancel, Escape).
 */
export function ReplyBox({
  row,
  actions,
  onDone,
}: {
  row: ThreadAttentionRow;
  actions: AttentionActions;
  onDone(sent: boolean): void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const reply = text.trim();
  const send = async () => {
    if (!reply) return;
    setSending(true);
    setError(undefined);
    try {
      await actions.onReply(row, reply);
      onDone(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSending(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-2"
      data-pi-surface="attention-reply"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        aria-label={`Reply to ${plainText(row.title)}`}
        placeholder="Your reply"
        rows={3}
        maxLength={MAX_ATTENTION_REPLY}
        value={text}
        disabled={sending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          } else if (event.key === "Escape") onDone(false);
        }}
        className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error ? (
          <span role="alert" className="mr-auto text-xs text-destructive">
            {error}
          </span>
        ) : null}
        <Button size="sm" variant="ghost" type="button" onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={sending || !reply}>
          Send reply
        </Button>
      </div>
    </form>
  );
}
