/**
 * Personal Pi's own Pi extension. The provider starts Pi with it
 * (`--extension <plugin>/pi/index.ts`), so it loads only in sessions Personal
 * Pi runs: the terminal and other hosts never see it. It connects to the
 * provider's private channel (`shared/channel-protocol.ts`) for as long as the
 * session lasts: `hello` on `session_start`, `close` on `session_shutdown`.
 * Once the provider has answered, it sends the session's pi-surface views over
 * it, every view at once and then each changed view on its own (`views.ts`),
 * sends the subagents it started, for Paseo's subsessions (`subagents.ts`),
 * runs the actions and form answers the provider sends (`actions.ts`), and
 * advertises itself as the session's form consumer `paseo`, so pi-ask hands
 * its questionnaires to Paseo, each as one question request (`questions.ts`),
 * rather than asking question by question through Pi's dialogs.
 *
 * Only the session Paseo started connects. Subagent children run in the same
 * process and may load this extension too: they run in print mode, not RPC,
 * and by the time one starts, the session Paseo started has already taken the
 * channel's address and token out of the environment. Everything else is in
 * this factory's closure, one copy per session.
 */
import { connect, type Socket } from "node:net";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { ActionBus } from "pi-surface/actions";
import { advertiseFormConsumer } from "pi-surface/consumers";

import {
  CHANNEL_ENV,
  CHANNEL_PROTOCOL_VERSION,
  CHANNEL_TOKEN_ENV,
  encodeMessage,
  lineReader,
  parseProviderMessage,
  type ActionMessage,
  type ExtensionHello,
  type ExtensionMessage,
  type FormAnswerMessage,
  type FormsMessage,
  type SessionEndReason,
} from "../shared/channel-protocol.js";
import { FORM_CONSUMER, serveRequests, type RequestServer } from "./actions.js";
import { handoffAgentModel } from "./model-handoff.js";
import { askQuestionnaires, type QuestionAsker, type QuestionDialogs } from "./questions.js";
import { sendSubagents, type SubagentSender } from "./subagents.js";
import { sendViews, type ViewSender, type ViewTimers } from "./views.js";

/** What this extension needs of a session's context: the part of Pi's `ExtensionContext` it reads. */
export interface ChannelSessionContext {
  mode: string;
  /** Pi's dialogs, where questionnaires are asked (`questions.ts`); without them pi-ask asks. */
  ui?: QuestionDialogs;
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
    getCwd(): string;
    /** The session's branch, where pi-subagent records its agents (`subagents.ts`). */
    getBranch?(): readonly unknown[];
  };
}

/** What this extension needs of Pi's `ExtensionAPI`. */
export interface ChannelPiApi extends Pick<
  ExtensionAPI,
  "on" | "setModel" | "getThinkingLevel" | "setThinkingLevel"
> {
  /** The session's bus, where pi-surface views live. */
  events: ActionBus;
}

export interface ChannelDependencies {
  /** Where the channel's address and token come from, and are taken from. Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** Opens the socket. Default `node:net`'s `connect`. */
  connect?: (address: string) => Socket;
  pid?: number;
  /**
   * Where a warning goes. Default: Pi's stderr, which the provider keeps for its diagnostics;
   * never stdout, which is Pi's RPC output.
   */
  warn?: (message: string) => void;
  /** How long a view's announcements are coalesced. Default `VIEW_DELAY_MS` (250 ms). */
  viewDelayMs?: number;
  viewTimers?: ViewTimers;
}

interface Link {
  readonly address: string;
  /** The token the provider handed this connection for its successor, once it answered. */
  next(): string | undefined;
  close(reason: SessionEndReason, handover?: boolean): void;
}

function openLink(input: {
  address: string;
  hello: ExtensionHello;
  connect: (address: string) => Socket;
  /** The provider accepted the connection: `send` writes to it until it ends. */
  onAccepted(send: (message: ExtensionMessage) => void): void;
  /** A request the provider sent once it accepted the connection. */
  onRequest(message: ActionMessage | FormAnswerMessage | FormsMessage): void;
  /** The connection ended, from either side. */
  onEnded(): void;
}): Link {
  const socket = input.connect(input.address);
  let next: string | undefined;
  // Pi's RPC output is stdout, so nothing here may print; a lost channel only loses the extras.
  socket.on("error", () => undefined);
  socket.once("close", () => input.onEnded());
  const send = (message: ExtensionMessage) => {
    if (!socket.destroyed && socket.writable) socket.write(encodeMessage(message));
  };
  // The channel never keeps Pi running on its own.
  socket.unref();
  const reader = lineReader({
    onOverflow: () => undefined,
    onLine: (line) => {
      const message = parseProviderMessage(line);
      if (!message) return;
      if (message.type !== "hello") {
        // The provider asks only once it has answered.
        if (next !== undefined) input.onRequest(message);
        return;
      }
      if (message.version !== CHANNEL_PROTOCOL_VERSION) {
        socket.destroy();
        return;
      }
      const first = next === undefined;
      next = message.next;
      if (first) input.onAccepted(send);
    },
  });
  socket.on("data", (chunk: Buffer) => reader.push(chunk));
  socket.write(encodeMessage(input.hello));
  return {
    address: input.address,
    next: () => next,
    close(reason, handover) {
      input.onEnded();
      if (socket.destroyed) return;
      socket.end(
        encodeMessage({ type: "close", reason, ...(handover === undefined ? {} : { handover }) }),
      );
    },
  };
}

export default function personalPiChannel(
  pi: ChannelPiApi,
  dependencies: ChannelDependencies = {},
): void {
  const env = dependencies.env ?? process.env;
  const dial = dependencies.connect ?? ((address: string) => connect(address));
  const warn =
    dependencies.warn ?? ((message: string) => void process.stderr.write(`${message}\n`));
  let link: Link | undefined;

  handoffAgentModel(pi, () => link !== undefined, warn);

  pi.on("session_start", (event, ctx) => {
    // Paseo runs Pi in RPC mode; subagent children in this process run in print mode.
    if (ctx.mode !== "rpc") return;
    const address = env[CHANNEL_ENV];
    const token = env[CHANNEL_TOKEN_ENV];
    // Taken, not read: subagent children, the processes tools start and any later
    // session in this process never see the token this session spends.
    delete env[CHANNEL_ENV];
    delete env[CHANNEL_TOKEN_ENV];
    if (!address || !token) return;
    link?.close("reload");
    const file = ctx.sessionManager.getSessionFile();
    const bus = pi.events;
    // This connection's own: a later connection's views never stop with this one.
    let ended = false;
    let views: ViewSender | undefined;
    let subagents: SubagentSender | undefined;
    let requests: RequestServer | undefined;
    let revokeForms: (() => void) | undefined;
    let questions: QuestionAsker | undefined;
    const ui = ctx.ui;
    link = openLink({
      address,
      connect: dial,
      onAccepted: (send) => {
        if (ended) return;
        try {
          views = sendViews({
            bus,
            send,
            ...(dependencies.viewDelayMs === undefined
              ? {}
              : { delayMs: dependencies.viewDelayMs }),
            ...(dependencies.viewTimers ? { timers: dependencies.viewTimers } : {}),
          });
        } catch (error) {
          warn(`Personal Pi: could not read the session's views: ${String(error)}`);
        }
        requests = serveRequests({ bus, send });
        const sessionManager = ctx.sessionManager;
        try {
          subagents = sendSubagents({
            bus,
            send,
            sessionId: sessionManager.getSessionId(),
            branch: () => sessionManager.getBranch?.() ?? [],
            ...(dependencies.viewDelayMs === undefined
              ? {}
              : { delayMs: dependencies.viewDelayMs }),
            ...(dependencies.viewTimers ? { timers: dependencies.viewTimers } : {}),
          });
        } catch (error) {
          warn(`Personal Pi: could not read the session's subagents: ${String(error)}`);
        }
        // Every questionnaire goes to Paseo as one question request, whoever watches.
        if (ui) {
          try {
            questions = askQuestionnaires({ bus, ui, warn });
            revokeForms = advertiseFormConsumer(bus, { name: FORM_CONSUMER });
          } catch (error) {
            questions?.dispose();
            questions = undefined;
            warn(`Personal Pi: could not offer to answer the session's forms: ${String(error)}`);
          }
        }
      },
      onRequest: (message) => {
        if (ended) return;
        // `forms` (whether an Attention client watches) changes nothing now: questionnaires
        // go to Paseo as question requests either way. The provider stops sending it in step 7.
        if (message.type !== "forms") requests?.handle(message);
      },
      onEnded: () => {
        if (ended) return;
        ended = true;
        views?.dispose();
        subagents?.dispose();
        requests?.dispose();
        // Its dialogs close first, so pi-ask's own dialogs take over what is still open.
        questions?.dispose();
        questions = undefined;
        revokeForms?.();
        revokeForms = undefined;
      },
      hello: {
        type: "hello",
        version: CHANNEL_PROTOCOL_VERSION,
        token,
        pid: dependencies.pid ?? process.pid,
        reason: event.reason,
        session: {
          id: ctx.sessionManager.getSessionId(),
          ...(file ? { file } : {}),
          cwd: ctx.sessionManager.getCwd(),
        },
      },
    });
  });

  pi.on("session_shutdown", (event) => {
    const ending = link;
    link = undefined;
    if (!ending) return;
    if (event.reason === "quit") {
      ending.close(event.reason);
      return;
    }
    // A reload, `/new`, `/resume` or a fork starts a new copy of this extension in this
    // process at once: leave it the provider's next token, which it takes on its start.
    const next = ending.next();
    ending.close(event.reason, Boolean(next));
    if (next) {
      env[CHANNEL_ENV] = ending.address;
      env[CHANNEL_TOKEN_ENV] = next;
    } else {
      warn(
        `Personal Pi: the session ended (${event.reason}) before the provider's hello arrived; the session that follows has no channel.`,
      );
    }
  });
}
