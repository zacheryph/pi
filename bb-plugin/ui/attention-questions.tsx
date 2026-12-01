// A blocking row's questionnaire in the Attention reading pane: read from the
// thread's snapshot and answered through the questionnaire's own `submit` and
// `cancel` actions, as bb's composer form answers it. Once Pi drops the
// questionnaire, the server's question bridge withdraws that composer form.
import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useRef, useState } from "react";
import { rpcContract, type SurfaceRequest, type ThreadAttentionRow } from "../contract.ts";
import { requestFor, type FormOutcome } from "../form-request.ts";
import { openQuestionnaires } from "../views.ts";
import { canAnswer, type AttentionActions } from "./attention-rules.ts";
import { QuestionnaireForm } from "./questionnaire.tsx";

type Sent = "submitted" | "declined";

const SENT: Record<Sent, string> = {
  submitted: "Answers sent; Pi carries on.",
  declined: "Declined; Pi carries on without answers.",
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The questionnaire a blocking row stands for: every question, its options and
 * a free-text answer. Answered while the row's Pi runs; read-only while it
 * reconnects or once it stopped. Draws nothing for a blocking row with no
 * questionnaire (Pi waiting on a dialog), which the pane sends to its thread.
 * A refused answer keeps what the user chose and says why.
 */
export function AttentionQuestions({
  row,
  actions,
}: {
  row: ThreadAttentionRow;
  actions: AttentionActions;
}) {
  const query = experimental_useRpcQuery({
    contract: rpcContract,
    method: "snapshot",
    input: { threadId: row.threadId },
  });
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState<Sent | undefined>();
  // One request at a time: a second Decline, or Send after Decline, waits for the first.
  const inFlight = useRef(false);
  if (sent)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {SENT[sent]}
      </p>
    );
  const result = query.data;
  if (!result) {
    if (query.error)
      return (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(query.error)}
        </p>
      );
    return <p className="text-xs text-muted-foreground">Loading the questions…</p>;
  }
  const found = openQuestionnaires(result.snapshot).find(
    ({ view, questionnaire }) => view === row.viewId && questionnaire.id === row.itemId,
  );
  if (!found) return null;
  const { questionnaire } = found;
  const live =
    canAnswer(row) && result.connected && (result.source === "live" || result.source === "fixture");
  const send = async (outcome: FormOutcome, done: Sent) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    try {
      const request = requestFor(questionnaire, outcome);
      if (!request) return;
      // zod's JSON type is mutable; the arguments are JSON either way.
      await actions.onRequest(row, request as SurfaceRequest);
      setSent(done);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      inFlight.current = false;
    }
  };
  return (
    <div className="space-y-2" data-pi-surface="attention-questions">
      {live ? null : (
        <p className="text-xs text-muted-foreground">
          {row.source === "saved"
            ? "Pi stopped, so these questions cannot be answered here."
            : "Pi is reconnecting; answer once it is back."}
        </p>
      )}
      <QuestionnaireForm
        key={`${row.threadId}/${row.key}`}
        questionnaire={questionnaire}
        readOnly={!live}
        onSubmit={(answer) => send({ outcome: "submitted", value: answer }, "submitted")}
        onCancel={() => send({ outcome: "cancelled", reason: "user" }, "declined")}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
