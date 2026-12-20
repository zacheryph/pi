import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CHANNEL_ENV,
  CHANNEL_TOKEN_ENV,
  parseProviderMessage,
  type CloseMessage,
  type ExtensionHello,
  type ExtensionMessage,
  type SessionEndReason,
} from "../shared/channel-protocol.js";
import { PiChannel, type PiChannelOptions } from "./channel.js";
import { dial, helloWith } from "./test-utils/channel-client.js";

const channels: PiChannel[] = [];
afterEach(() => {
  for (const channel of channels.splice(0)) channel.close();
});

function open(options?: PiChannelOptions) {
  const hellos: ExtensionHello[] = [];
  const messages: ExtensionMessage[] = [];
  const closes: Array<SessionEndReason | "lost"> = [];
  const closeMessages: Array<CloseMessage | undefined> = [];
  const refusals: string[] = [];
  /** Hellos and closes in the order the channel reported them. */
  const timeline: string[] = [];
  const channel = new PiChannel(
    {
      onHello: (hello) => {
        hellos.push(hello);
        timeline.push(`hello:${hello.reason}`);
      },
      onMessage: (message) => messages.push(message),
      onClose: (reason, close) => {
        closes.push(reason);
        closeMessages.push(close);
        timeline.push(`close:${reason}`);
      },
      onRefused: (why) => refusals.push(why),
    },
    options,
  );
  channels.push(channel);
  const address = channel.env[CHANNEL_ENV]!;
  const token = channel.env[CHANNEL_TOKEN_ENV]!;
  return { channel, address, token, hellos, messages, closes, closeMessages, refusals, timeline };
}

/** The provider's hello in what a connection received. */
function welcome(received: string) {
  const message = parseProviderMessage(received.split("\n")[0]!);
  if (message?.type !== "hello") throw new Error(`no hello in ${JSON.stringify(received)}`);
  return message;
}

describe("PiChannel", () => {
  it("accepts the connection that presents the token and answers with the next one", async () => {
    const { channel, address, token, hellos } = open();
    expect(channel.connected).toBe(false);
    const extension = dial(address, helloWith(token));
    await vi.waitFor(() => expect(extension.received()).not.toBe(""));
    const { next } = welcome(extension.received());
    expect(next).toMatch(/^[0-9a-f]{64}$/);
    expect(next).not.toBe(token);
    expect(hellos).toEqual([helloWith(token)]);
    expect(channel.connected).toBe(true);
  });

  it("refuses a wrong token", async () => {
    const { address, hellos, refusals } = open();
    const stranger = dial(address, helloWith("not-the-token"));
    await stranger.closed;
    expect(stranger.received()).toBe("");
    expect(hellos).toEqual([]);
    expect(refusals).toEqual(["its token is wrong or already used"]);
  });

  it("refuses a token that was already used, and keeps the connection that used it", async () => {
    const { channel, address, token, hellos, refusals } = open();
    const extension = dial(address, helloWith(token));
    await vi.waitFor(() => expect(hellos).toHaveLength(1));
    const replay = dial(address, helloWith(token, { pid: 666 }));
    await replay.closed;
    expect(replay.received()).toBe("");
    expect(hellos).toHaveLength(1);
    expect(refusals).toEqual(["its token is wrong or already used"]);
    expect(channel.connected).toBe(true);
    expect(extension.socket.destroyed).toBe(false);
  });

  it("takes over a successor that presents a token an earlier connection already used", async () => {
    const { channel, address, token, hellos, closes, refusals } = open();
    const first = dial(address, helloWith(token, { pid: 1 }));
    await vi.waitFor(() => expect(first.received()).not.toBe(""));
    first.send({ type: "close", reason: "quit" });
    await first.closed;
    await vi.waitFor(() => expect(closes).toEqual(["quit"]));
    expect(channel.connected).toBe(false);

    // A successor Pi process the daemon started with the same environment presents the token
    // again; the channel accepts it, because it is a token this channel issued for this session.
    const second = dial(address, helloWith(token, { pid: 2 }));
    await vi.waitFor(() => expect(second.received()).not.toBe(""));
    expect(hellos.map((hello) => hello.pid)).toEqual([1, 2]);
    expect(welcome(second.received()).next).not.toBe(token);
    expect(channel.connected).toBe(true);
    expect(refusals).toEqual([]);
  });

  it("lets the next copy of the extension take over with the next token, once", async () => {
    const { channel, address, token, hellos, closes, refusals } = open();
    const first = dial(address, helloWith(token));
    await vi.waitFor(() => expect(first.received()).not.toBe(""));
    const { next } = welcome(first.received());
    first.send({ type: "close", reason: "reload" });
    await first.closed;
    await vi.waitFor(() => expect(closes).toEqual(["reload"]));
    expect(channel.connected).toBe(false);

    const second = dial(address, helloWith(next, { reason: "reload" }));
    await vi.waitFor(() => expect(second.received()).not.toBe(""));
    expect(hellos.map((hello) => hello.reason)).toEqual(["startup", "reload"]);
    expect(welcome(second.received()).next).not.toBe(next);
    expect(channel.connected).toBe(true);

    const replay = dial(address, helloWith(next));
    await replay.closed;
    expect(refusals).toEqual(["its token is wrong or already used"]);
  });

  it("reports a close at once, before the socket ends, with what the extension said", async () => {
    const { channel, address, token, closes, closeMessages } = open();
    const first = dial(address, helloWith(token));
    await vi.waitFor(() => expect(channel.connected).toBe(true));
    first.send({ type: "close", reason: "reload", handover: false });
    await vi.waitFor(() => expect(closes).toEqual(["reload"]));
    expect(closeMessages).toEqual([{ type: "close", reason: "reload", handover: false }]);
    expect(channel.connected).toBe(false);
    await first.closed;
    expect(closes).toEqual(["reload"]);
  });

  it("never reports a close after the hello of the successor that replaced it", async () => {
    const { channel, address, token, hellos, timeline } = open();
    const first = dial(address, helloWith(token));
    await vi.waitFor(() => expect(first.received()).not.toBe(""));
    // Pi ends one copy and starts the next at once: which line the provider reads first varies.
    first.send({ type: "close", reason: "new" });
    const second = dial(address, helloWith(welcome(first.received()).next, { reason: "new" }));
    await first.closed;
    await vi.waitFor(() => expect(second.received()).not.toBe(""));
    expect(hellos.map((hello) => hello.reason)).toEqual(["startup", "new"]);
    // Either the close came first, or the successor replaced the first copy and its end goes unreported.
    expect([
      ["hello:startup", "close:new", "hello:new"],
      ["hello:startup", "hello:new"],
    ]).toContainEqual(timeline);
    expect(channel.connected).toBe(true);
  });

  it("ends a replaced connection without reporting it, and ignores what it sends", async () => {
    const { channel, address, token, messages, closes } = open();
    const first = dial(address, helloWith(token));
    await vi.waitFor(() => expect(first.received()).not.toBe(""));
    const second = dial(address, helloWith(welcome(first.received()).next));
    await vi.waitFor(() => expect(second.received()).not.toBe(""));
    first.send({ type: "views", views: [] });
    first.send({ type: "close", reason: "new" });
    await first.closed;
    expect(messages).toEqual([]);
    expect(closes).toEqual([]);
    expect(channel.connected).toBe(true);
    // The successor's own end is reported.
    second.socket.destroy();
    await vi.waitFor(() => expect(closes).toEqual(["lost"]));
  });

  it("refuses a first line that is not a hello, or another protocol version", async () => {
    const { address, token, refusals } = open();
    await dial(address, token).closed;
    await dial(address, { type: "close", reason: "quit" }).closed;
    await dial(address, helloWith(token, { version: 2 })).closed;
    expect(refusals).toEqual([
      "its first line was not a hello",
      "its first line was not a hello",
      "it speaks protocol 2, not 1",
    ]);
  });

  it("drops a connection that says nothing", async () => {
    const { address, refusals } = open({ helloTimeoutMs: 20 });
    const silent = dial(address);
    silent.socket.write("{");
    await silent.closed;
    expect(refusals).toEqual(["no hello in time"]);
  });

  it("passes later messages on and reports a lost connection", async () => {
    const { address, token, messages, closes } = open();
    const extension = dial(address, helloWith(token));
    const view = { type: "view", id: "todo.widget", view: null } as const;
    extension.send(view);
    extension.send("garbage");
    await vi.waitFor(() => expect(messages).toEqual([view]));
    extension.socket.destroy();
    await vi.waitFor(() => expect(closes).toEqual(["lost"]));
  });

  it("sends to the connected extension only", async () => {
    const { channel, address, token } = open();
    const action = { type: "action", requestId: "r1", action: "todo.unblock" } as const;
    expect(channel.send(action)).toBe(false);
    const extension = dial(address, helloWith(token));
    await vi.waitFor(() => expect(channel.connected).toBe(true));
    expect(channel.send(action)).toBe(true);
    await vi.waitFor(() =>
      expect(extension.received().split("\n")[1]).toBe(JSON.stringify(action)),
    );
  });

  it("removes its socket on close and refuses everyone after", async () => {
    const { channel, address, token, closes } = open();
    const extension = dial(address, helloWith(token));
    await vi.waitFor(() => expect(channel.connected).toBe(true));
    channel.close();
    await extension.closed;
    expect(existsSync(address)).toBe(false);
    expect(existsSync(path.dirname(address))).toBe(false);
    expect(closes).toEqual([]);
    channel.close();
  });

  it("listens in /tmp when the temp directory's path is too long for a socket", async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "ppi-long-"));
    const deep = path.join(base, "x".repeat(60), "y".repeat(60));
    mkdirSync(deep, { recursive: true });
    try {
      const { address } = open({ directory: deep });
      expect(address.startsWith("/tmp/ppi-")).toBe(true);
      await vi.waitFor(() => expect(existsSync(address)).toBe(true));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
