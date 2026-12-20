// Copied from getpaseo/paseo v0.18.2 (Apache-2.0),
// packages/server/src/server/agent/providers/jsonl-rpc-process.ts. Changed: it starts and
// stops Pi with the plugin SDK's spawnProcess and terminateProcess, in place of the daemon's
// spawn and tree-kill utilities. On POSIX Pi starts in its own process group and a stop
// signals the group, so Pi's children (and a launch wrap's) stop with it, as tree-kill did;
// the SIGKILL also reaches the descendants in groups of their own, such as Pi's bash tools.
import { type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";

import { JsonlFrameDecoder, ProviderStreamLimitError } from "./jsonl-frame-decoder.js";
import type { Logger } from "./logger.js";
import { descendantsOf } from "./process-tree.js";
export { supportsJsonlRpcProtocolV2 } from "./jsonl-frame-decoder.js";

/** Default wall-clock timeout for control-plane / short RPC calls. */
export const JSONL_RPC_DEFAULT_TIMEOUT_MS = 30_000;
/**
 * Pass as `timeoutMs` to wait only for a response, process death, or `close()`.
 * Use for long-running blocking RPCs (e.g. LLM-backed compact).
 */
export const JSONL_RPC_NO_TIMEOUT = null;

const STDERR_BUFFER_LIMIT = 8192;
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 2_000;
const FORCE_SHUTDOWN_TIMEOUT_MS = 1_000;

export interface JsonlRpcLaunch {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Start the process as `[...wrap, command, ...args]`. */
  wrap?: readonly [string, ...string[]];
}

interface JsonlRpcResponse {
  type: "response";
  id?: string;
  command?: string;
  success?: boolean;
  data?: unknown;
  error?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
}

export interface JsonlRpcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error: Error;
}

export interface JsonlRpcProcessOptions {
  launch: JsonlRpcLaunch;
  logger: Logger;
  diagnosticName?: string;
  defaultRequestTimeoutMs?: number;
  spawn?: (launch: JsonlRpcLaunch) => ChildProcessWithoutNullStreams;
}

function assertChildWithPipes(
  child: ChildProcess,
): asserts child is ChildProcessWithoutNullStreams {
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error("JSONL RPC process was spawned without stdio streams");
  }
}

function spawnJsonlRpcProcess(launch: JsonlRpcLaunch): ChildProcessWithoutNullStreams {
  const child = spawnProcess(launch.command, launch.args, {
    wrap: launch.wrap,
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "pipe"],
    // Its own process group, so a stop can signal Pi and everything it started.
    detached: process.platform !== "win32",
  });
  assertChildWithPipes(child);
  return child;
}

export class JsonlRpcProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly diagnosticName: string;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly messageSubscribers = new Set<(message: Record<string, unknown>) => void>();
  private readonly exitSubscribers = new Set<(exit: JsonlRpcExit) => void>();
  private stderrBuffer = "";
  private nextRequestId = 1;
  private disposed = false;
  private streamFailure: ProviderStreamLimitError | null = null;
  private exited = false;
  private closing: Promise<void> | null = null;
  private readonly frameDecoder: JsonlFrameDecoder;

  constructor(private readonly options: JsonlRpcProcessOptions) {
    this.diagnosticName = options.diagnosticName ?? "JSONL RPC";
    this.frameDecoder = new JsonlFrameDecoder({
      frame: (message) => this.dispatchFrame(message),
      problem: (problem, detail) => {
        if (problem === "line-too-large" && detail instanceof ProviderStreamLimitError) {
          // Stop the producer: silently skipping a response or turn event loses state.
          this.streamFailure = detail;
          void this.close(detail).catch((err) => {
            this.options.logger.warn({ err }, `Failed to close ${this.diagnosticName}`);
          });
          return;
        }
        this.options.logger.warn(
          { problem, detail },
          `Ignoring invalid ${this.diagnosticName} frame`,
        );
      },
    });
    this.child = (options.spawn ?? spawnJsonlRpcProcess)(options.launch);
    this.child.stdout.on("data", (chunk) => {
      this.handleStdoutChunk(chunk);
    });
    this.child.stderr.on("data", (chunk) => {
      this.stderrBuffer += chunk.toString();
      if (this.stderrBuffer.length > STDERR_BUFFER_LIMIT) {
        this.stderrBuffer = this.stderrBuffer.slice(-STDERR_BUFFER_LIMIT);
      }
    });
    this.child.stdin.on("error", (error) => {
      this.handleStdinError(error);
    });
    this.child.on("error", (error) => {
      this.failAll(error instanceof Error ? error : new Error(String(error)));
    });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      const error =
        this.streamFailure ??
        new Error(
          `${this.diagnosticName} process exited with code ${code ?? "null"} and signal ${signal ?? "null"}\n${this.stderrBuffer}`.trim(),
        );
      const exit = { code, signal, error };
      for (const subscriber of this.exitSubscribers) {
        subscriber(exit);
      }
      this.failAll(error);
    });
  }

  onMessage(callback: (message: Record<string, unknown>) => void): () => void {
    this.messageSubscribers.add(callback);
    return () => {
      this.messageSubscribers.delete(callback);
    };
  }

  onExit(callback: (exit: JsonlRpcExit) => void): () => void {
    this.exitSubscribers.add(callback);
    return () => {
      this.exitSubscribers.delete(callback);
    };
  }

  startRequest(
    command: { type: string; [key: string]: unknown },
    timeoutMs?: number | null,
  ): { id: string; promise: Promise<unknown> } {
    if (this.disposed) {
      return {
        id: "",
        promise: Promise.reject(new Error(`${this.diagnosticName} process is closed`)),
      };
    }
    const id = `req_${this.nextRequestId}`;
    this.nextRequestId += 1;
    const requestTimeoutMs =
      timeoutMs === undefined
        ? (this.options.defaultRequestTimeoutMs ?? JSONL_RPC_DEFAULT_TIMEOUT_MS)
        : timeoutMs;
    const startedAt = Date.now();
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = createRequestTimeout(requestTimeoutMs, () => {
        this.pending.delete(id);
        reject(
          new Error(
            `${this.diagnosticName} request timed out phase=${command.type} elapsedMs=${Date.now() - startedAt} timeoutMs=${requestTimeoutMs}\n${this.stderrBuffer}`.trim(),
          ),
        );
      });
      this.pending.set(id, { resolve, reject, timer });
      this.send({ ...command, id });
    });
    return { id, promise };
  }

  request(
    command: { type: string; [key: string]: unknown },
    timeoutMs?: number | null,
  ): Promise<unknown> {
    return this.startRequest(command, timeoutMs).promise;
  }

  /**
   * Send a command whose goal an exited process has already met — stopping a turn,
   * clearing a queue. Resolves once the child has exited instead of rejecting,
   * because nothing is queued and nothing is running, which is what the caller
   * asked for. Use `request` when the caller needs an answer from a live process.
   *
   * Keyed on an observed exit rather than on `disposed`: `close()` disposes the
   * transport before termination completes, and a child that outlives SIGKILL can
   * still be working, so a disposed transport is not proof the work stopped.
   */
  async requestStopWork(
    command: { type: string; [key: string]: unknown },
    timeoutMs?: number | null,
  ): Promise<void> {
    if (this.exited) {
      return;
    }
    try {
      await this.request(command, timeoutMs);
    } catch (error) {
      // A dying child breaks its stdin pipe a fraction before it emits `exit`, which
      // fails this request and starts a termination. Wait for that termination to reach
      // an answer rather than refusing a stop the runtime went on to honor.
      await this.closing?.catch(() => undefined);
      if (!this.exited) {
        throw error;
      }
    }
  }

  send(message: Record<string, unknown>): void {
    if (this.disposed) {
      return;
    }
    if (this.child.stdin.destroyed || !this.child.stdin.writable) {
      this.handleStdinError(new Error(`${this.diagnosticName} stdin is not writable`));
      return;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.handleStdinError(error);
    }
  }

  async close(error = new Error(`${this.diagnosticName} process is closed`)): Promise<void> {
    if (this.disposed) return;
    this.failAll(error);
    this.closing = this.terminate();
    await this.closing;
  }

  private async terminate(): Promise<void> {
    try {
      this.child.stdin.end();
    } catch {
      // Ignore cleanup races.
    }
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    const exitWithin = (ms: number) =>
      Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(resolve, ms, false).unref()),
      ]);
    this.signalTree("SIGTERM");
    if (await exitWithin(GRACEFUL_SHUTDOWN_TIMEOUT_MS)) return;
    this.options.logger.warn(
      { timeoutMs: GRACEFUL_SHUTDOWN_TIMEOUT_MS },
      `${this.diagnosticName} process did not exit after SIGTERM; sending SIGKILL`,
    );
    if (process.platform === "win32") await terminateProcess(this.child, "SIGKILL");
    else await this.killTree();
    if (!(await exitWithin(FORCE_SHUTDOWN_TIMEOUT_MS))) {
      this.options.logger.warn(
        { timeoutMs: FORCE_SHUTDOWN_TIMEOUT_MS },
        `${this.diagnosticName} process did not report exit after SIGKILL`,
      );
    }
  }

  /**
   * Signal the process and what it started. On POSIX that is its process group, which it leads
   * when it was spawned detached; otherwise, and on Windows, the process alone (Windows' SIGKILL
   * goes through `terminateProcess`, which ends the tree).
   */
  private signalTree(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (process.platform !== "win32" && pid !== undefined) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        // No such group: a custom spawn that did not detach. Signal the process itself.
      }
    }
    this.child.kill(signal);
  }

  /**
   * SIGKILL the process, its group and every descendant. Pi runs each bash tool in a process
   * group of its own and kills those itself on SIGTERM, which a hung Pi never handles; the group
   * signal misses them. The descendants are read while Pi is still their parent, and a
   * descendant that leads its own group takes that group with it (a tool's pipeline).
   */
  private async killTree(): Promise<void> {
    const pid = this.child.pid;
    const descendants = pid === undefined ? [] : await descendantsOf(pid);
    this.signalTree("SIGKILL");
    for (const descendant of descendants) {
      for (const target of descendant.pgid === descendant.pid
        ? [-descendant.pid, descendant.pid]
        : [descendant.pid]) {
        try {
          process.kill(target, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  }

  private handleStdoutChunk(chunk: Buffer | string): void {
    this.frameDecoder.write(chunk);
  }

  /** Route a complete logical frame to its consumer (pending request or subscriber). */
  private dispatchFrame(message: Record<string, unknown>): void {
    const pending =
      message.type === "response" && typeof message.id === "string"
        ? this.pending.get(message.id)
        : undefined;
    if (pending) {
      this.settleRequest(pending, message as unknown as JsonlRpcResponse & { id: string });
      return;
    }
    // A response nothing is waiting for is published like any other frame, so a provider
    // can read it as an event, such as OMP 18.3 rejecting a prompt after acknowledging it.
    for (const subscriber of this.messageSubscribers) {
      subscriber(message);
    }
  }

  private settleRequest(
    pending: PendingRequest,
    response: JsonlRpcResponse & { id: string },
  ): void {
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    this.pending.delete(response.id);
    if (!response.success) {
      pending.reject(
        new Error(
          response.error ?? `${this.diagnosticName} ${response.command ?? "request"} failed`,
        ),
      );
      return;
    }
    pending.resolve(response.data);
  }

  private handleStdinError(error: unknown): void {
    if (this.disposed) {
      return;
    }
    const err = error instanceof Error ? error : new Error(String(error));
    this.options.logger.warn({ err }, `${this.diagnosticName} stdin write failed`);
    void this.close(err);
  }

  private failAll(error: Error): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const pending of this.pending.values()) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(error);
    }
    this.pending.clear();
  }
}

/**
 * Schedule a request timeout, or return null when the call should wait
 * indefinitely for a response, process exit, or close().
 */
function createRequestTimeout(
  timeoutMs: number | null,
  onTimeout: () => void,
): NodeJS.Timeout | null {
  if (timeoutMs == null || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return null;
  }
  return setTimeout(onTimeout, timeoutMs);
}
