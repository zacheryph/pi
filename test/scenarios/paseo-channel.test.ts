/**
 * Personal Pi for Paseo's internal extension (`paseo/pi-provider/pi/index.ts`) connects
 * the session Paseo started, once: a subagent child in the same process loads
 * the same extension and never connects (paseo/pi-provider's channel across
 * pi-subagent). Paseo itself passes the extension with `--extension`, which
 * children never load; this loads it from the settings, as children do, so a
 * child has it too.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PiChannel } from "../../paseo/pi-provider/server/channel.ts";
import {
  CHANNEL_TOKEN_ENV,
  type ExtensionHello,
  type SessionEndReason,
} from "../../paseo/pi-provider/shared/channel-protocol.ts";
import {
  bundlePath,
  customMessages,
  defineScenario,
  session,
  startAgent,
  untilMessages,
} from "#test/support/session";

const EXTENSION = bundlePath("paseo/pi-provider/pi/index.ts");
/** Where the probe extension records each session start it sees. */
const SEEN = Symbol.for("paseo-channel-scenario:starts");
type Start = { mode: string; sessionId: string; token: boolean };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An extension that records each session's start: its mode, and whether it can see a token. */
function probe(): string {
  const dir = mkdtempSync(join(tmpdir(), "paseo-channel-probe-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "probe.mjs");
  writeFileSync(
    file,
    `export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    (globalThis[Symbol.for("paseo-channel-scenario:starts")] ??= []).push({
      mode: ctx.mode,
      sessionId: ctx.sessionManager.getSessionId(),
      token: Boolean(process.env[${JSON.stringify(CHANNEL_TOKEN_ENV)}]),
    });
  });
}
`,
  );
  return file;
}

it("connects the session Paseo started once, and no subagent child", async () => {
  const hellos: ExtensionHello[] = [];
  const closes: Array<SessionEndReason | "lost"> = [];
  const refusals: string[] = [];
  const channel = new PiChannel({
    onHello: (hello) => hellos.push(hello),
    onClose: (reason) => closes.push(reason),
    onRefused: (why) => refusals.push(why),
  });
  cleanups.push(() => channel.close());
  const slots = globalThis as Record<symbol, unknown>;
  cleanups.push(() => delete slots[SEEN]);
  const scenario = defineScenario({
    replies: [
      [
        [
          startAgent({
            type: "general-purpose",
            description: "Check the queue",
            prompt: "Check the queue and report.",
            steps: ["The queue is empty."],
          }),
        ],
        "Started.",
      ],
      // The completion message starts the next turn.
      ["Noted."],
    ],
  });

  const pi = await session({
    mode: "rpc",
    // The probe loads first, so it sees what the extension sees before taking it.
    settings: { extensions: [probe(), EXTENSION] },
    // The provider starts Pi with the channel in its environment. The harness clears
    // token-like variables when it opens the session, so set them as extensions load.
    scenario: (api) => {
      for (const [name, value] of Object.entries(channel.env)) {
        cleanups.push(() => delete process.env[name]);
        process.env[name] = value;
      }
      return scenario(api);
    },
  });

  await pi.prompt("Check the queue with a subagent");
  await untilMessages(pi, "subagent:completion");
  expect(customMessages(pi, "subagent:completion")[0]).toContain("The queue is empty.");

  const root = pi.session.sessionId;
  const starts = slots[SEEN] as Start[];
  expect(starts[0]).toEqual({ mode: "rpc", sessionId: root, token: true });
  // The child loaded the extension too: it started after the root had taken the token.
  expect(starts.slice(1)).toEqual([
    { mode: "print", sessionId: expect.not.stringMatching(root), token: false },
  ]);

  await vi.waitFor(() => expect(hellos).toHaveLength(1));
  expect(hellos[0]).toMatchObject({ reason: "startup", pid: process.pid, session: { id: root } });
  expect(refusals).toEqual([]);
  expect(channel.connected).toBe(true);
  expect(process.env[CHANNEL_TOKEN_ENV]).toBeUndefined();

  await pi.dispose();
  await vi.waitFor(() => expect(closes).toEqual(["quit"]));
  expect(hellos).toHaveLength(1);
});
