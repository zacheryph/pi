/**
 * The processes below a process on POSIX, for a stop that must reach all of them. Pi starts each
 * bash tool in a process group of its own, so signalling Pi's group misses them; their parent
 * links still lead back to Pi, as long as Pi is alive to be their parent. Read them before
 * killing Pi: its orphans move to init and the links are gone.
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

export interface ProcessEntry {
  pid: number;
  ppid: number;
  pgid: number;
}

/** Every process's parent and group: from /proc where there is one (Linux), else from `ps`. */
export async function listProcesses(): Promise<ProcessEntry[]> {
  const fromProc = await listFromProc();
  return fromProc ?? (await listFromPs());
}

/** The descendants of `root`, nearest first; empty when the table cannot be read. */
export async function descendantsOf(root: number): Promise<ProcessEntry[]> {
  return collectDescendants(root, await listProcesses().catch(() => []));
}

export function collectDescendants(root: number, table: readonly ProcessEntry[]): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of table) {
    const siblings = children.get(entry.ppid);
    if (siblings) siblings.push(entry);
    else children.set(entry.ppid, [entry]);
  }
  const found: ProcessEntry[] = [];
  const seen = new Set<number>([root]);
  const queue = [root];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

/** Parse `/proc/<pid>/stat`: `pid (comm) state ppid pgrp …`, where comm can hold spaces and `)`. */
export function parseProcStat(stat: string): ProcessEntry | null {
  const close = stat.lastIndexOf(")");
  if (close < 0) return null;
  const pid = Number.parseInt(stat, 10);
  const [, ppid, pgid] = stat
    .slice(close + 2)
    .split(" ")
    .map((field) => Number(field));
  if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid)) return null;
  return { pid, ppid: ppid!, pgid: pgid! };
}

async function listFromProc(): Promise<ProcessEntry[] | null> {
  let names: string[];
  try {
    names = await readdir("/proc");
  } catch {
    return null;
  }
  const entries = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map((name) => readFile(`/proc/${name}/stat`, "utf8").then(parseProcStat, () => null)),
  );
  return entries.filter((entry): entry is ProcessEntry => entry !== null);
}

function listFromPs(): Promise<ProcessEntry[]> {
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "pid=,ppid=,pgid="], { timeout: 5_000 }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      const entries: ProcessEntry[] = [];
      for (const line of stdout.split("\n")) {
        const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
        if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid)) {
          entries.push({ pid: pid!, ppid: ppid!, pgid: pgid! });
        }
      }
      resolve(entries);
    });
  });
}
