// Ideas in the plugin's SQLite database. An idea belongs to the user's bb, not
// to the thread that was open when it was captured. Starting one claims it
// first (`claimed_at`), so a second submit or a second client cannot start it
// again, then records the thread bb returned (`thread_id`). Step 6 of
// docs/roadmaps/2026-11-29-bb-ideas.md adds the archive time.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Idea } from "./contract.ts";

/** Append-only: the host records each statement by its index. */
const MIGRATIONS = [
  `CREATE TABLE ideas (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    project_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  "ALTER TABLE ideas ADD COLUMN claimed_at INTEGER",
  "ALTER TABLE ideas ADD COLUMN thread_id TEXT",
  "ALTER TABLE ideas ADD COLUMN started_at INTEGER",
];

interface Row {
  id: string;
  text: string;
  project_id: string | null;
  created_at: number;
  claimed_at: number | null;
  thread_id: string | null;
  started_at: number | null;
}

const COLUMNS = "id, text, project_id, created_at, claimed_at, thread_id, started_at";

const toIdea = (row: Row): Idea => ({
  id: row.id,
  text: row.text,
  projectId: row.project_id,
  createdAt: row.created_at,
  threadId: row.thread_id,
  startedAt: row.started_at,
  starting: row.thread_id === null && row.claimed_at !== null,
  claimedAt: row.thread_id === null ? row.claimed_at : null,
});

export interface IdeaStore {
  /** Ideas without a thread (starting ones included), newest first. */
  notStarted(): Idea[];
  /** Ideas with a thread, last started first. */
  started(): Idea[];
  get(id: string): Idea | undefined;
  /** Saves an idea; `text` is already trimmed and checked by the contract. */
  create(input: { text: string; projectId: string | null }): Idea;
  /** Marks the idea as being started; false when it is already claimed or started. */
  claim(id: string): boolean;
  /** Drops a claim that produced no thread. */
  release(id: string): void;
  /** Records the idea's thread; false when it already has one. */
  recordThread(id: string, threadId: string): boolean;
  /** Ideas claimed without a thread: launches a reload or crash interrupted. */
  claimedWithoutThread(): Idea[];
}

export function ideaStore(
  storage: BbPluginApi["storage"],
  options: { now?: () => number; newId?: () => string } = {},
): IdeaStore {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => `idea_${crypto.randomUUID()}`);
  // The host hands out one handle per plugin load; migrate it once.
  let migrated: ReturnType<typeof storage.database> | undefined;
  const db = () => {
    const handle = storage.database();
    if (handle !== migrated) {
      storage.migrate(handle, MIGRATIONS);
      migrated = handle;
    }
    return handle;
  };
  const select = (where: string, order: string, ...params: unknown[]) =>
    (
      db()
        .prepare(`SELECT ${COLUMNS} FROM ideas ${where} ${order}`)
        .all(...params) as Row[]
    ).map(toIdea);
  const changed = (sql: string, ...params: unknown[]) =>
    db()
      .prepare(sql)
      .run(...params).changes > 0;

  return {
    notStarted: () => select("WHERE thread_id IS NULL", "ORDER BY created_at DESC, rowid DESC"),
    started: () => select("WHERE thread_id IS NOT NULL", "ORDER BY started_at DESC, rowid DESC"),
    get: (id) => select("WHERE id = ?", "", id)[0],
    create: ({ text, projectId }) => {
      const idea: Idea = {
        id: newId(),
        text,
        projectId,
        createdAt: now(),
        threadId: null,
        startedAt: null,
        starting: false,
        claimedAt: null,
      };
      db()
        .prepare("INSERT INTO ideas (id, text, project_id, created_at) VALUES (?, ?, ?, ?)")
        .run(idea.id, idea.text, idea.projectId, idea.createdAt);
      return idea;
    },
    claim: (id) =>
      changed(
        "UPDATE ideas SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL AND thread_id IS NULL",
        now(),
        id,
      ),
    release: (id) => {
      changed("UPDATE ideas SET claimed_at = NULL WHERE id = ? AND thread_id IS NULL", id);
    },
    recordThread: (id, threadId) => {
      const at = now();
      return changed(
        `UPDATE ideas SET thread_id = ?, started_at = ?, claimed_at = COALESCE(claimed_at, ?)
         WHERE id = ? AND thread_id IS NULL`,
        threadId,
        at,
        at,
        id,
      );
    },
    claimedWithoutThread: () =>
      select("WHERE thread_id IS NULL AND claimed_at IS NOT NULL", "ORDER BY claimed_at"),
  };
}
