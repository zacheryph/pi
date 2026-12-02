/**
 * The extension's half of step 9: the provider's requests, run on the session's bus.
 *
 * - `action` runs a pi-surface action with `dispatchAction`, as pi-bb does for bb.
 * - `form.answer` answers one open questionnaire. The session's questionnaires reach the
 *   provider as views of kind `form` (pi-ask's `ask.questions`); the extension finds the
 *   questionnaire by id in the form views it reads now and runs its `submit` with the answer,
 *   or its `cancel` for `answer: null`, so a client never handles the action references.
 *
 * Each request is answered once with `action.result`: the action's JSON result, up to
 * `MAX_ACTION_RESULT_BYTES`, or its error, cut to `MAX_ACTION_ERROR_LENGTH`. Nothing is answered after `dispose`: the connection that
 * asked has ended, and the provider fails what it still waits on by itself.
 */
import { dispatchAction, type ActionBus } from "pi-surface/actions";
import { isFormAnswer, isFormModel, type FormQuestionnaire } from "pi-surface/form";
import { utf8Bytes } from "pi-surface/bytes";
import type { JsonObject, JsonValue as SurfaceJson } from "pi-surface/json";
import { listViews, readView } from "pi-surface/views";

import {
  MAX_CHANNEL_VIEW_BYTES,
  type ActionResultMessage,
  type JsonValue,
  type ProviderMessage,
} from "../shared/channel-protocol.js";

/** The longest error an `action.result` carries, in UTF-16 units. */
export const MAX_ACTION_ERROR_LENGTH = 500;

/**
 * The largest action result an `action.result` carries, as UTF-8 JSON: a view's limit, well
 * under the channel's line limit. A larger result is answered as an error.
 */
export const MAX_ACTION_RESULT_BYTES = MAX_CHANNEL_VIEW_BYTES;

/** The name this extension advertises as the session's form consumer. */
export const FORM_CONSUMER = "paseo";

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

export interface RequestServer {
  /** A message the provider sent after its `hello`; anything but a request is ignored. */
  handle(message: ProviderMessage): void;
  /** Answer nothing more. Idempotent. */
  dispose(): void;
}

/** An error as one non-blank line of text of at most `MAX_ACTION_ERROR_LENGTH` units. */
export function errorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  if (!text) return "The action failed.";
  if (text.length <= MAX_ACTION_ERROR_LENGTH) return text;
  const cut = text.slice(0, MAX_ACTION_ERROR_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  // Never end in half a surrogate pair.
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The open questionnaire with this id, in any form view the session defines now. */
export function findQuestionnaire(bus: ActionBus, id: string): FormQuestionnaire | undefined {
  for (const info of listViews(bus)) {
    if (info.kind !== "form") continue;
    let model: unknown;
    try {
      model = readView(bus, info.id);
    } catch {
      continue;
    }
    if (!isFormModel(model)) continue;
    const found = model.questionnaires.find((questionnaire) => questionnaire.id === id);
    if (found) return found;
  }
  return undefined;
}

/** Run a `form.answer`: the questionnaire's `submit` with the answer, or its `cancel` for `null`. */
export function answerQuestionnaire(
  bus: ActionBus,
  questionnaireId: string,
  answer: JsonValue,
): Promise<SurfaceJson | undefined> {
  const questionnaire = findQuestionnaire(bus, questionnaireId);
  if (!questionnaire)
    return Promise.reject(new Error(`Questionnaire "${questionnaireId}" is no longer open.`));
  if (answer === null) {
    const { action, args } = questionnaire.cancel;
    return dispatchAction(bus, action, args);
  }
  const value: unknown = answer;
  if (!isFormAnswer(value))
    return Promise.reject(new Error("The answer is not a well-formed form answer."));
  const { action, args } = questionnaire.submit;
  // The questionnaire's own arguments, then the answer's fields, as bb's forms send them.
  return dispatchAction(bus, action, { ...args, ...value } as JsonObject);
}

/** Answer the provider's requests on `bus` through `send`, until disposed. */
export function serveRequests(input: {
  bus: ActionBus;
  send(message: ActionResultMessage): void;
  /** Largest result, as UTF-8 JSON, sent as is. Default `MAX_ACTION_RESULT_BYTES`. */
  maxResultBytes?: number;
}): RequestServer {
  const { bus, send } = input;
  const maxResultBytes = input.maxResultBytes ?? MAX_ACTION_RESULT_BYTES;
  let disposed = false;
  const reply = (requestId: string, run: () => Promise<SurfaceJson | undefined>) => {
    let pending: Promise<SurfaceJson | undefined>;
    try {
      pending = run();
    } catch (error) {
      // A bus Pi has retired throws as it is asked.
      pending = Promise.reject(error);
    }
    pending.then(
      (result) => {
        if (disposed) return;
        const bytes = result === undefined ? 0 : utf8Bytes(JSON.stringify(result));
        // A line the provider cannot read would leave it waiting until its timeout.
        if (bytes > maxResultBytes) {
          send({
            type: "action.result",
            requestId,
            ok: false,
            error: `The action ran, but its result is too large to send: ${kb(bytes)}, over ${kb(maxResultBytes)}.`,
          });
          return;
        }
        send({
          type: "action.result",
          requestId,
          ok: true,
          ...(result === undefined ? {} : { result: result as JsonValue }),
        });
      },
      (error: unknown) => {
        if (disposed) return;
        send({ type: "action.result", requestId, ok: false, error: errorText(error) });
      },
    );
  };
  return {
    handle(message) {
      if (disposed) return;
      if (message.type === "action")
        reply(message.requestId, () =>
          dispatchAction(bus, message.action, message.args as SurfaceJson | undefined),
        );
      else if (message.type === "form.answer")
        reply(message.requestId, () =>
          answerQuestionnaire(bus, message.questionnaireId, message.answer),
        );
    },
    dispose() {
      disposed = true;
    },
  };
}
