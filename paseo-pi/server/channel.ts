/**
 * The provider's end of the private channel to the Pi extension it starts Pi
 * with (`pi/index.ts`; protocol in `shared/channel-protocol.ts`). One channel
 * per session: a local socket only this session's Pi is told about, and a
 * token in Pi's environment. bb-personal-pi's bridge channel is the model;
 * this one keeps listening after the first connection, because a reload or a
 * session switch inside Pi starts a new copy of the extension in the same
 * process, which connects again with the token the provider's `hello` handed
 * its predecessor, and the daemon may start a successor Pi process whose
 * environment still holds a token an earlier connection already presented.
 *
 * Every connection answers its `hello` with the next token for its successor,
 * and the channel accepts any token it has issued, except a replay of the
 * token the connection now attached presented: the tokens only ever exist in
 * this session's Pi environments and this channel's memory, so a token the
 * channel once issued still says "this is one of this session's Pi processes",
 * whether it comes from the handover or from a stale process environment.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import os from "node:os";
import path from "node:path";

import {
  CHANNEL_ENV,
  CHANNEL_PROTOCOL_VERSION,
  CHANNEL_TOKEN_ENV,
  encodeMessage,
  lineReader,
  parseExtensionMessage,
  type CloseMessage,
  type ExtensionHello,
  type ExtensionMessage,
  type ProviderMessage,
  type SessionEndReason,
} from "../shared/channel-protocol.js";
import type { Logger } from "./logger.js";

/** How long a connection may take to send its `hello`. */
const HELLO_TIMEOUT_MS = 10_000;
/** Unix socket paths longer than this fail to bind on macOS (104) and Linux (108). */
const MAX_SOCKET_PATH = 100;

export interface PiChannelHandlers {
  /** An extension presented a token the channel issued: it is now the connection. */
  onHello(hello: ExtensionHello): void;
  /** Any later message on the current connection but `close`. */
  onMessage?(message: ExtensionMessage): void;
  /**
   * The current connection ended: with the extension's `close`, or `lost` without one. A
   * connection a successor replaced before it ended is not the current one, so its end is not
   * reported: the successor's `onHello` came first and the channel is live again.
   */
  onClose?(reason: SessionEndReason | "lost", close?: CloseMessage): void;
  /** A connection was turned away before or at its `hello`. */
  onRefused?(why: string): void;
}

export interface PiChannelOptions {
  /** Directory for the socket. Default: the OS temp directory, or `/tmp` when its path is too long. */
  directory?: string;
  helloTimeoutMs?: number;
  maxLineBytes?: number;
}

function listenAddress(base: string): { address: string; directory: string | null } {
  if (process.platform === "win32") {
    return { address: `\\\\.\\pipe\\personal-pi-${randomUUID()}`, directory: null };
  }
  const make = (root: string) => {
    const directory = mkdtempSync(path.join(root, "ppi-"));
    return { address: path.join(directory, "c.sock"), directory };
  };
  const first = make(base);
  if (Buffer.byteLength(first.address) <= MAX_SOCKET_PATH || base === "/tmp") return first;
  rmSync(first.directory, { recursive: true, force: true });
  return make("/tmp");
}

const newToken = () => randomBytes(32).toString("hex");

/** How many issued tokens the channel remembers; a token this old is long gone. */
const MAX_ISSUED_TOKENS = 64;

export class PiChannel {
  /** What Pi starts with: the socket's address and the first token. */
  readonly env: Record<string, string>;
  /** Every token this channel has issued, oldest first. */
  private readonly issued = new Set<string>();
  /** The token the connection now attached presented; a replay of it is refused. */
  private currentToken: string | null = null;
  private readonly server: Server;
  private readonly directory: string | null;
  private readonly pending = new Set<Socket>();
  private current: Socket | null = null;
  private closed = false;

  constructor(
    private readonly handlers: PiChannelHandlers,
    private readonly options: PiChannelOptions = {},
  ) {
    const { address, directory } = listenAddress(options.directory ?? os.tmpdir());
    this.directory = directory;
    const token = newToken();
    this.issued.add(token);
    this.env = { [CHANNEL_ENV]: address, [CHANNEL_TOKEN_ENV]: token };
    this.server = createServer((socket) => this.accept(socket));
    // A failed listen leaves Pi without a channel; the session itself still runs.
    this.server.on("error", (error) => {
      if (!this.closed) handlers.onRefused?.(`the channel stopped listening: ${error.message}`);
    });
    this.server.listen(address);
  }

  /** Whether an extension is connected now. */
  get connected(): boolean {
    return this.current !== null;
  }

  /** Send to the connected extension; false when none is connected. */
  send(message: ProviderMessage): boolean {
    if (this.closed || !this.current) return false;
    this.current.write(encodeMessage(message));
    return true;
  }

  /** Stop listening, drop every connection and remove the socket. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.server.close();
    for (const socket of this.pending) socket.destroy();
    this.pending.clear();
    this.current?.destroy();
    this.current = null;
    this.currentToken = null;
    if (this.directory !== null) rmSync(this.directory, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    socket.on("error", () => undefined);
    if (this.closed) {
      socket.destroy();
      return;
    }
    this.pending.add(socket);
    let state: "hello" | "live" | "closing" | "done" = "hello";
    const refuse = (why: string) => {
      state = "done";
      socket.destroy();
      this.handlers.onRefused?.(why);
    };
    const timer = setTimeout(
      () => refuse("no hello in time"),
      this.options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
    );
    timer.unref();
    socket.once("close", () => {
      clearTimeout(timer);
      this.pending.delete(socket);
      state = "done";
      // Still current: it ended without a `close` and no successor has taken over.
      if (this.current !== socket) return;
      this.detach(socket);
      if (!this.closed) this.handlers.onClose?.("lost");
    });
    const reader = lineReader({
      maxBytes: this.options.maxLineBytes,
      onOverflow: () => {
        if (state === "hello") refuse("its hello was too long");
      },
      onLine: (line) => {
        if (state === "hello") {
          clearTimeout(timer);
          const hello = parseExtensionMessage(line);
          if (hello?.type !== "hello") return refuse("its first line was not a hello");
          if (hello.version !== CHANNEL_PROTOCOL_VERSION)
            return refuse(`it speaks protocol ${hello.version}, not ${CHANNEL_PROTOCOL_VERSION}`);
          if (!this.isToken(hello.token)) return refuse("its token is wrong or already used");
          state = "live";
          this.attach(socket, hello.token);
          this.handlers.onHello(hello);
          return;
        }
        if (state !== "live") return;
        const message = parseExtensionMessage(line);
        if (!message || message.type === "hello") return;
        if (message.type === "close") {
          state = "closing";
          socket.end();
          // The extension has ended: the channel is free for its successor from this line on.
          if (this.current !== socket) return;
          this.detach(socket);
          this.handlers.onClose?.(message.reason, message);
          return;
        }
        // A replaced connection is a copy of the extension Pi has already ended.
        if (this.current === socket) this.handlers.onMessage?.(message);
      },
    });
    socket.on("data", (chunk: Buffer) => {
      if (state !== "done") reader.push(chunk);
    });
  }

  /**
   * Whether `candidate` is a token this channel issued, and not a replay of the one the
   * connection now attached presented (that would let a stranger watching the socket take
   * over a live connection with the token it already used).
   */
  private isToken(candidate: string): boolean {
    const bytes = Buffer.from(candidate);
    if (this.current !== null && this.currentToken !== null) {
      const live = Buffer.from(this.currentToken);
      if (bytes.length === live.length && timingSafeEqual(bytes, live)) return false;
    }
    for (const issued of this.issued) {
      const known = Buffer.from(issued);
      if (bytes.length === known.length && timingSafeEqual(bytes, known)) return true;
    }
    return false;
  }

  /** Make `socket` the connection, remember the token it presented and hand it a fresh one. */
  private attach(socket: Socket, presented: string): void {
    const next = newToken();
    this.issued.add(next);
    while (this.issued.size > MAX_ISSUED_TOKENS) {
      const oldest = this.issued.values().next().value;
      if (oldest === undefined) break;
      this.issued.delete(oldest);
    }
    this.currentToken = presented;
    this.pending.delete(socket);
    // A successor that arrives before its predecessor's close replaces it, and the
    // predecessor's end goes unreported: the channel is live again with the successor.
    const previous = this.current;
    this.current = socket;
    previous?.end();
    socket.write(encodeMessage({ type: "hello", version: CHANNEL_PROTOCOL_VERSION, next }));
  }

  /** Forget the connection now attached, so its token can be presented again later. */
  private detach(socket: Socket): void {
    if (this.current !== socket) return;
    this.current = null;
    this.currentToken = null;
  }
}

/** A session's channel, logging what happens on it, then passing messages and its end on. */
export function openSessionChannel(
  sessionId: string,
  logger: Logger,
  handlers: Partial<Pick<PiChannelHandlers, "onHello" | "onMessage" | "onClose">> = {},
  options?: PiChannelOptions,
): PiChannel {
  return new PiChannel(
    {
      onMessage: (message) => handlers.onMessage?.(message),
      onHello: (hello) => {
        logger.info(
          {
            sessionId,
            piSessionId: hello.session.id,
            reason: hello.reason,
            pid: hello.pid,
          },
          "Pi channel: hello",
        );
        handlers.onHello?.(hello);
      },
      onClose: (reason, close) => {
        logger.info({ sessionId, reason }, "Pi channel: closed");
        if (close?.handover === false)
          logger.warn(
            { sessionId, reason },
            "Pi channel: Pi switched sessions before the provider's hello arrived; the session that follows has no channel",
          );
        handlers.onClose?.(reason, close);
      },
      onRefused: (why) => logger.warn({ sessionId, why }, "Pi channel: refused a connection"),
    },
    options,
  );
}
