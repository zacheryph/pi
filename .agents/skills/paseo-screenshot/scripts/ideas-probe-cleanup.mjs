import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";

/** New data only; an optional inactive harness app install avoids repeating a large download. */
export async function prepareWork(work, install, version) {
  await mkdir(dirname(work), { recursive: true });
  await mkdir(work).catch((error) => {
    if (error.code === "EEXIST") throw Error(`Use a new --work directory; ${work} already exists.`);
    throw error;
  });
  if (install) {
    const app = resolve(install);
    const manifest = JSON.parse(
      await readFile(join(app, "node_modules/@getpaseo/cli/package.json"), "utf8"),
    );
    assert.equal(
      manifest.version,
      version,
      "the cached Paseo install must match the pinned version",
    );
    await symlink(app, join(work, "paseo"), "dir");
  }
  await mkdir(join(work, "paseo-home"));
  // Voice is outside these scenarios. Disable automatic multi-hundred-MB speech model downloads.
  await writeFile(
    join(work, "paseo-home/config.json"),
    JSON.stringify({
      version: 1,
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
    }),
  );
}

/** Refuse another harness's listener before starting a daemon under our own home. */
export async function assertPortFree(port) {
  assert.ok(Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) < 65536);
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(port), "127.0.0.1", resolve);
  });
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

async function listening(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: Number(port) });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED") resolve(false);
      else reject(error);
    });
    socket.setTimeout(1000, () => {
      socket.destroy();
      reject(new Error("Cleanup listener check timed out"));
    });
  });
}

async function processState(pid) {
  if (!pid) return "absent";
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return "absent";
    throw error;
  }
  // Linux containers can leave an exited supervisor unreaped by init. It cannot run or listen.
  if (process.platform === "linux") {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      if (stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z ")) return "zombie";
    } catch (error) {
      if (error.code === "ENOENT") return "absent";
      throw error;
    }
  }
  return "running";
}

/** Verify shutdown, including the CLI's known exited-supervisor timeout case. Never kill a PID. */
export async function stopHarness({ work, port, harness }) {
  let pid = null;
  try {
    pid = JSON.parse(await readFile(join(work, "paseo-home/paseo.pid"), "utf8")).pid;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let stopError;
  try {
    harness("down");
  } catch (error) {
    stopError = error;
  }
  const deadline = Date.now() + 10_000;
  let state, open;
  do {
    state = await processState(pid);
    open = await listening(port);
    if (state !== "running" && !open) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.equal(open, false, "the owned daemon listener must close");
  assert.notEqual(state, "running", "the owned daemon supervisor must exit");
  const stopMessage = stopError instanceof Error ? stopError.message : JSON.stringify(stopError);
  if (
    stopError &&
    !/supervisor.*timed out|timed out.*(?:stop|supervisor|daemon)/i.test(stopMessage)
  )
    throw stopError;
  return {
    pid,
    supervisor: state,
    listenerClosed: true,
    ...(stopError ? { warning: stopMessage } : {}),
  };
}
