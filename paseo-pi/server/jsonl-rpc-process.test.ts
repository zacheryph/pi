import { describe, expect, onTestFinished, test } from "vitest";

import { JsonlRpcProcess } from "./jsonl-rpc-process.js";
import { silentLogger } from "./logger.js";
import { collectDescendants, descendantsOf, parseProcStat } from "./process-tree.js";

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

/**
 * A hung Pi (it ignores SIGTERM) running a bash tool the way Pi does: detached, in a process
 * group of its own, with a command of its own under it. Both ignore SIGTERM too.
 */
const PI_WITH_DETACHED_TOOL = `
  const { spawn } = require("node:child_process");
  process.on("SIGTERM", () => {});
  const command = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
  const tool = \`
    const { spawn } = require("node:child_process");
    process.on("SIGTERM", () => {});
    const command = spawn(process.execPath, ["-e", \${JSON.stringify(command)}], { stdio: "ignore" });
    process.stdout.write(String(command.pid) + "\\\\n");
    setInterval(() => {}, 1000);
  \`;
  const child = spawn(process.execPath, ["-e", tool], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.once("data", (data) => {
    const frame = { type: "tool", tool: child.pid, command: Number(String(data).trim()) };
    process.stdout.write(JSON.stringify(frame) + "\\n");
  });
  setInterval(() => {}, 1000);
`;

describe.skipIf(process.platform === "win32")("stopping a hung Pi", () => {
  test("the SIGKILL reaches a bash tool in its own process group, and what it runs", async () => {
    const rpc = new JsonlRpcProcess({
      launch: {
        command: process.execPath,
        args: ["-e", PI_WITH_DETACHED_TOOL],
        cwd: process.cwd(),
      },
      logger: silentLogger,
    });
    const { tool, command } = await new Promise<{ tool: number; command: number }>((resolve) => {
      rpc.onMessage((message) => {
        if (message.type === "tool")
          resolve(message as unknown as { tool: number; command: number });
      });
    });
    onTestFinished(() => {
      for (const pid of [tool, command]) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    });
    expect(isAlive(tool) && isAlive(command)).toBe(true);
    await rpc.close();
    expect(await waitFor(() => !isAlive(tool) && !isAlive(command), 2_000)).toBe(true);
  }, 10_000);
});

describe("the process tree", () => {
  test("reads a /proc stat line whose command name holds spaces and parentheses", () => {
    expect(parseProcStat("4242 (node (worker) x) S 4100 4242 4100 0 -1 4194560")).toEqual({
      pid: 4242,
      ppid: 4100,
      pgid: 4242,
    });
    expect(parseProcStat("garbage")).toBeNull();
  });

  test("collects every descendant, across process groups, and nothing else", () => {
    const table = [
      { pid: 10, ppid: 1, pgid: 10 },
      { pid: 11, ppid: 10, pgid: 10 },
      { pid: 20, ppid: 10, pgid: 20 },
      { pid: 21, ppid: 20, pgid: 20 },
      { pid: 30, ppid: 1, pgid: 30 },
    ];
    expect(collectDescendants(10, table).map((entry) => entry.pid)).toEqual([11, 20, 21]);
  });

  test("finds a real child of this process", async () => {
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    const descendants = await descendantsOf(process.pid);
    expect(descendants.map((entry) => entry.pid)).toContain(child.pid);
  });
});
