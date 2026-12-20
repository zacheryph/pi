import { connect, type Socket } from "node:net";

import {
  CHANNEL_PROTOCOL_VERSION,
  encodeMessage,
  type ExtensionHello,
  type ExtensionMessage,
} from "../../shared/channel-protocol.js";

/** A hello as the extension sends it, with `token`. */
export function helloWith(token: string, overrides: Partial<ExtensionHello> = {}): ExtensionHello {
  return {
    type: "hello",
    version: CHANNEL_PROTOCOL_VERSION,
    token,
    pid: 4242,
    reason: "startup",
    session: { id: "pi-session-1", cwd: "/work" },
    ...overrides,
  };
}

export interface Dialed {
  socket: Socket;
  /** Everything received so far. */
  received(): string;
  /** Resolves when the socket closed, from either side. */
  closed: Promise<void>;
  send(message: ExtensionMessage | string): void;
}

/** Connect to a channel at `address` and send `first`, if given, as the first line. */
export function dial(address: string, first?: ExtensionMessage | string): Dialed {
  const socket = connect(address);
  let received = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    received += chunk;
  });
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  const send = (message: ExtensionMessage | string) =>
    socket.write(typeof message === "string" ? `${message}\n` : encodeMessage(message));
  if (first !== undefined) send(first);
  return { socket, received: () => received, closed, send };
}
