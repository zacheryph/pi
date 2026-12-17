/**
 * The private channel between Personal Pi's provider and the Pi extension it
 * starts Pi with (`pi/index.ts`): line-delimited JSON over a local socket, one
 * message per line. Both sides import this module, so it stays free of Node
 * and of any package: the provider's copy is compiled by Paseo, the
 * extension's is loaded by Pi.
 *
 * The provider listens on a socket of its own for each session and starts Pi
 * with the socket's address and a single-use token in its environment
 * (`CHANNEL_ENV`, `CHANNEL_TOKEN_ENV`). The extension's first line is `hello`
 * with that token; the provider answers with its own `hello`, which carries
 * the next single-use token, for the extension that follows in the same Pi
 * process after a reload or a session switch. Everything after is the
 * messages below.
 */

/** Bumped on any incompatible change; each side refuses a version it does not speak. */
export const CHANNEL_PROTOCOL_VERSION = 1;

/** The socket's address: a Unix socket path, or a named pipe on Windows. */
export const CHANNEL_ENV = "PI_PASEO_CHANNEL";
/** The single-use token the extension presents in its `hello`. */
export const CHANNEL_TOKEN_ENV = "PI_PASEO_CHANNEL_TOKEN";

/**
 * The longest line either side accepts, in UTF-8 bytes. A `views` message
 * carries every view at once, each up to pi-surface's 256 KiB `MAX_VIEW_BYTES`.
 */
export const MAX_CHANNEL_LINE_BYTES = 8 * 1024 * 1024;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Why Pi started this session, as its `session_start` event says. */
export type SessionStartReason = "startup" | "reload" | "new" | "resume" | "fork";
/** Why Pi ended it, as its `session_shutdown` event says. */
export type SessionEndReason = "quit" | "reload" | "new" | "resume" | "fork";

/** Extension → provider, the first line of every connection. */
export interface ExtensionHello {
  type: "hello";
  version: number;
  token: string;
  /** The Pi process. */
  pid: number;
  reason: SessionStartReason;
  session: { id: string; file?: string; cwd: string };
}

/** Provider → extension, the answer to an accepted `hello`. */
export interface ProviderHello {
  type: "hello";
  version: number;
  /** The single-use token the extension that follows this one in the same Pi process presents. */
  next: string;
}

/**
 * The largest view model, as UTF-8 JSON, either side passes on: pi-surface's `MAX_VIEW_BYTES`
 * (`pi/index.test.ts` keeps the two equal). A larger model travels as an `error` entry.
 */
export const MAX_CHANNEL_VIEW_BYTES = 256 * 1024;
/** The longest `error` a view entry carries, in UTF-16 units. */
export const MAX_VIEW_ERROR_LENGTH = 500;

/**
 * One pi-surface view: its definition and current model (`null` while it shows nothing). A view
 * whose model could not be read or sent carries `error` instead, with `model: null`.
 */
export interface ChannelView {
  id: string;
  kind: string;
  title: string;
  model: JsonValue;
  error?: string;
}

/**
 * Extension → provider: one view changed (`view: null` when it was removed). Sent once per view
 * for each burst of announcements, and only when the view's entry changed.
 */
export interface ViewMessage {
  type: "view";
  id: string;
  view: ChannelView | null;
}

/**
 * Extension → provider: every view the session defines, once the provider has accepted the
 * connection. It replaces whatever the provider held for the session; views that did not fit
 * one line follow at once as `view` messages.
 */
export interface ViewsMessage {
  type: "views";
  views: ChannelView[];
}

/** Provider → extension: run a pi-surface action. Answered by `action.result`. */
export interface ActionMessage {
  type: "action";
  requestId: string;
  action: string;
  args?: JsonValue;
}

/** Extension → provider: how an `action` or a `form.answer` ended. */
export type ActionResultMessage =
  | { type: "action.result"; requestId: string; ok: true; result?: JsonValue }
  | { type: "action.result"; requestId: string; ok: false; error: string };

/**
 * Provider → extension: an answer to one open questionnaire. A session's questionnaires reach
 * the provider as a view of kind `form` (pi-ask's `ask.questions`), so they need no message of
 * their own. `answer` is a pi-surface `FormAnswer` (`{ answers, globalNote? }`), which the
 * extension runs as the questionnaire's `submit`, or `null`, which declines it through its
 * `cancel`. Answered by `action.result`.
 */
export interface FormAnswerMessage {
  type: "form.answer";
  requestId: string;
  questionnaireId: string;
  answer: JsonValue;
}

/**
 * Provider → extension: whether the session's forms are answered in Paseo: always, once the
 * provider follows the session's questionnaires (`server/questionnaires.ts`). Sent after the provider's `hello` and on every change. While `answer` is
 * true the extension advertises the session's form consumer `paseo`, so pi-ask hands its
 * questionnaires to Paseo; while false, or before the first one, it advertises nothing, and
 * pi-ask asks through Pi's dialogs, which Paseo shows as permission requests.
 */
export interface FormsMessage {
  type: "forms";
  answer: boolean;
}

/**
 * How a subagent stands, from pi-subagent's records: queued or running, waiting on open work,
 * or idle after a run that ended this way.
 */
export type SubagentState =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped"
  | "interrupted";

export const SUBAGENT_STATES: readonly SubagentState[] = [
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "stopped",
  "interrupted",
];

/** The most subagents one `subagents` message lists: the newest ones. */
export const MAX_CHANNEL_SUBAGENTS = 100;
/** The longest title or error a subagent entry carries, in UTF-16 units. */
export const MAX_SUBAGENT_TEXT_LENGTH = 500;

/** One subagent the session started, as `subagents` lists it. */
export interface ChannelSubagent {
  /** pi-subagent's record id: the same across the agent's runs and the session's restarts. */
  id: string;
  /** Its profile (`Explore`, `general-purpose`). */
  agentType: string;
  /** What it was asked to do, in the spawn's words (its `description`). */
  title: string;
  state: SubagentState;
  /** The parent's `subagent_start` call that spawned it, once known. */
  toolCallId?: string;
  /** Its own Pi session file (JSONL), once its session exists. */
  file?: string;
  cwd?: string;
  /** Why its last run failed. */
  error?: string;
}

/**
 * Extension → provider: every subagent the session's branch started, oldest first, whenever any
 * of them changed, and once on connect. It replaces the provider's list. Added
 * after version 1: a provider that does not know it ignores it, as it ignores any unknown line.
 */
export interface SubagentsMessage {
  type: "subagents";
  agents: ChannelSubagent[];
}

/** Extension → provider, the last line: Pi is ending this session. */
export interface CloseMessage {
  type: "close";
  reason: SessionEndReason;
  /**
   * For any reason but `quit`: whether this copy left the provider's next token for the copy
   * that follows it in the same Pi process. False when Pi ended the session before the
   * provider's `hello` arrived, so the session that follows has no channel.
   */
  handover?: boolean;
}

/** What the extension sends. */
export type ExtensionMessage =
  | ExtensionHello
  | ViewMessage
  | ViewsMessage
  | ActionResultMessage
  | SubagentsMessage
  | CloseMessage;

/** What the provider sends. */
export type ProviderMessage = ProviderHello | ActionMessage | FormAnswerMessage | FormsMessage;

const START_REASONS: readonly string[] = ["startup", "reload", "new", "resume", "fork"];
const END_REASONS: readonly string[] = ["quit", "reload", "new", "resume", "fork"];

/** One message as a line, newline included. */
export function encodeMessage(message: ExtensionMessage | ProviderMessage): string {
  return `${JSON.stringify(message)}\n`;
}

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isOptionalText = (value: unknown) => value === undefined || typeof value === "string";
const isSubagent = (value: unknown): value is ChannelSubagent =>
  isRecord(value) &&
  isText(value.id) &&
  typeof value.agentType === "string" &&
  typeof value.title === "string" &&
  SUBAGENT_STATES.includes(value.state as SubagentState) &&
  isOptionalText(value.toolCallId) &&
  isOptionalText(value.file) &&
  isOptionalText(value.cwd) &&
  isOptionalText(value.error);
const isView = (value: unknown): value is ChannelView =>
  isRecord(value) &&
  isText(value.id) &&
  isText(value.kind) &&
  typeof value.title === "string" &&
  "model" in value &&
  (value.error === undefined || isText(value.error));

function parse(line: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) && typeof value.type === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A line the extension sent, or `undefined` when it is not one of its messages. */
export function parseExtensionMessage(line: string): ExtensionMessage | undefined {
  const m = parse(line);
  if (!m) return undefined;
  switch (m.type) {
    case "hello":
      return typeof m.version === "number" &&
        isText(m.token) &&
        Number.isInteger(m.pid) &&
        START_REASONS.includes(m.reason as string) &&
        isRecord(m.session) &&
        isText(m.session.id) &&
        typeof m.session.cwd === "string" &&
        (m.session.file === undefined || typeof m.session.file === "string")
        ? (m as unknown as ExtensionHello)
        : undefined;
    case "view":
      return isText(m.id) && (m.view === null || (isView(m.view) && m.view.id === m.id))
        ? (m as unknown as ViewMessage)
        : undefined;
    case "views":
      return Array.isArray(m.views) && m.views.every(isView)
        ? (m as unknown as ViewsMessage)
        : undefined;
    case "action.result":
      return isText(m.requestId) && (m.ok === true || (m.ok === false && isText(m.error)))
        ? (m as unknown as ActionResultMessage)
        : undefined;
    case "subagents":
      return Array.isArray(m.agents) &&
        m.agents.length <= MAX_CHANNEL_SUBAGENTS &&
        m.agents.every(isSubagent)
        ? (m as unknown as SubagentsMessage)
        : undefined;
    case "close":
      return END_REASONS.includes(m.reason as string) &&
        (m.handover === undefined || typeof m.handover === "boolean")
        ? (m as unknown as CloseMessage)
        : undefined;
    default:
      return undefined;
  }
}

/** A line the provider sent, or `undefined` when it is not one of its messages. */
export function parseProviderMessage(line: string): ProviderMessage | undefined {
  const m = parse(line);
  if (!m) return undefined;
  switch (m.type) {
    case "hello":
      return typeof m.version === "number" && isText(m.next)
        ? (m as unknown as ProviderHello)
        : undefined;
    case "action":
      return isText(m.requestId) && isText(m.action) ? (m as unknown as ActionMessage) : undefined;
    case "form.answer":
      return isText(m.requestId) && isText(m.questionnaireId) && "answer" in m
        ? (m as unknown as FormAnswerMessage)
        : undefined;
    case "forms":
      return typeof m.answer === "boolean" ? (m as unknown as FormsMessage) : undefined;
    default:
      return undefined;
  }
}

export interface LineReader {
  /** Feed bytes as they arrive. */
  push(chunk: Uint8Array): void;
}

/**
 * Splits a byte stream into lines on `\n` only (never on U+2028 or U+2029, as
 * readline would), each at most `maxBytes` long. A longer line is dropped
 * whole: `onOverflow` hears of it once, and reading resumes after its newline.
 */
export function lineReader(input: {
  onLine: (line: string) => void;
  onOverflow: () => void;
  maxBytes?: number;
}): LineReader {
  const maxBytes = input.maxBytes ?? MAX_CHANNEL_LINE_BYTES;
  const decoder = new TextDecoder();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let skipping = false;
  const take = (part: Uint8Array) => {
    if (skipping) return;
    if (pendingBytes + part.length > maxBytes) {
      pending = [];
      pendingBytes = 0;
      skipping = true;
      input.onOverflow();
      return;
    }
    pending.push(part);
    pendingBytes += part.length;
  };
  return {
    push(chunk) {
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(0x0a, start);
        if (end === -1) {
          if (start < chunk.length) take(chunk.subarray(start));
          return;
        }
        take(chunk.subarray(start, end));
        start = end + 1;
        if (skipping) {
          skipping = false;
          continue;
        }
        const bytes = new Uint8Array(pendingBytes);
        let offset = 0;
        for (const part of pending) {
          bytes.set(part, offset);
          offset += part.length;
        }
        pending = [];
        pendingBytes = 0;
        const line = decoder.decode(bytes);
        input.onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      }
    },
  };
}
