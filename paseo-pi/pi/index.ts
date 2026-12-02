/**
 * Personal Pi's own Pi extension. The provider starts Pi with it
 * (`--extension <plugin>/pi/index.ts`), so it loads only in sessions Personal
 * Pi runs: the terminal and other hosts never see it. It connects to the
 * provider's private channel (`shared/channel-protocol.ts`) for as long as the
 * session lasts: `hello` on `session_start`, `close` on `session_shutdown`.
 *
 * Only the session Paseo started connects. Subagent children run in the same
 * process and may load this extension too: they run in print mode, not RPC,
 * and by the time one starts, the session Paseo started has already taken the
 * channel's address and token out of the environment. Everything else is in
 * this factory's closure, one copy per session.
 */
import { connect, type Socket } from "node:net";

import {
  CHANNEL_ENV,
  CHANNEL_PROTOCOL_VERSION,
  CHANNEL_TOKEN_ENV,
  encodeMessage,
  lineReader,
  parseProviderMessage,
  type ExtensionHello,
  type SessionEndReason,
  type SessionStartReason,
} from "../shared/channel-protocol.js";

/** What this extension needs of a session's context: the part of Pi's `ExtensionContext` it reads. */
export interface ChannelSessionContext {
  mode: string;
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
    getCwd(): string;
  };
}

/** What this extension needs of Pi's `ExtensionAPI`. */
export interface ChannelPiApi {
  on(
    event: "session_start",
    handler: (event: { reason: SessionStartReason }, ctx: ChannelSessionContext) => void,
  ): void;
  on(event: "session_shutdown", handler: (event: { reason: SessionEndReason }) => void): void;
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
}): Link {
  const socket = input.connect(input.address);
  let next: string | undefined;
  // Pi's RPC output is stdout, so nothing here may print; a lost channel only loses the extras.
  socket.on("error", () => undefined);
  // The channel never keeps Pi running on its own.
  socket.unref();
  const reader = lineReader({
    onOverflow: () => undefined,
    onLine: (line) => {
      const message = parseProviderMessage(line);
      if (message?.type !== "hello") return;
      if (message.version !== CHANNEL_PROTOCOL_VERSION) {
        socket.destroy();
        return;
      }
      next = message.next;
    },
  });
  socket.on("data", (chunk: Buffer) => reader.push(chunk));
  socket.write(encodeMessage(input.hello));
  return {
    address: input.address,
    next: () => next,
    close(reason, handover) {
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
    link = openLink({
      address,
      connect: dial,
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
