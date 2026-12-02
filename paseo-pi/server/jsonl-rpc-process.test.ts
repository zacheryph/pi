import { describe, expect, onTestFinished, test } from "vitest";

import { JsonlRpcProcess } from "./jsonl-rpc-process.js";
import { silentLogger } from "./logger.js";

/**
 * A stand-in for Pi that starts a grandchild, prints its pid as a JSON frame and waits.
 * `ignoreTerm` makes both the process and its grandchild ignore SIGTERM, as a hung Pi and a
 * stuck tool would.
 */
function piWithChild(ignoreTerm: boolean): string {
  const trap = ignoreTerm ? `process.on("SIGTERM", () => {});` : "";
  const grandchild = `${trap} setInterval(() => {}, 1000);`;
  return `
    const { spawn } = require("node:child_process");
    ${trap}
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" });
    process.stdout.write(JSON.stringify({ type: "child", pid: child.pid }) + "\\n");
    setInterval(() => {}, 1000);
  `;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

async function startWithChild(ignoreTerm: boolean) {
  const rpc = new JsonlRpcProcess({
    launch: {
      command: process.execPath,
      args: ["-e", piWithChild(ignoreTerm)],
      cwd: process.cwd(),
    },
    logger: silentLogger,
  });
  const childPid = await new Promise<number>((resolve) => {
    rpc.onMessage((message) => {
      if (message.type === "child" && typeof message.pid === "number") resolve(message.pid);
    });
  });
  onTestFinished(() => {
    if (isAlive(childPid)) process.kill(childPid, "SIGKILL");
  });
  return { rpc, childPid };
}

describe.skipIf(process.platform === "win32")("stopping Pi", () => {
  test("SIGTERM reaches the processes Pi started", async () => {
    const { rpc, childPid } = await startWithChild(false);
    expect(isAlive(childPid)).toBe(true);
    await rpc.close();
    expect(await waitFor(() => !isAlive(childPid), 2_000)).toBe(true);
  });

  test("a Pi that ignores SIGTERM is killed with everything it started", async () => {
    const { rpc, childPid } = await startWithChild(true);
    await rpc.close();
    expect(await waitFor(() => !isAlive(childPid), 2_000)).toBe(true);
  }, 10_000);
});
