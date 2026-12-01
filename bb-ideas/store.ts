// Ideas in the plugin's SQLite database. An idea belongs to the user's bb, not
// to the thread that was open when it was captured, so nothing here refers to
// threads yet: steps 5 and 6 of docs/roadmaps/2026-11-29-bb-ideas.md add the
// started thread and the archive time.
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
];

interface Row {
  id: string;
  text: string;
  project_id: string | null;
  created_at: number;
}

const toIdea = (row: Row): Idea => ({
  id: row.id,
  text: row.text,
  projectId: row.project_id,
  createdAt: row.created_at,
});

export interface IdeaStore {
  /** Every saved idea, newest first. */
  list(): Idea[];
  /** Saves an idea; `text` is already trimmed and checked by the contract. */
  create(input: { text: string; projectId: string | null }): Idea;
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
  return {
    list() {
      const rows = db()
        .prepare(
          "SELECT id, text, project_id, created_at FROM ideas ORDER BY created_at DESC, rowid DESC",
        )
        .all() as Row[];
      return rows.map(toIdea);
    },
    create({ text, projectId }) {
      const idea: Idea = { id: newId(), text, projectId, createdAt: now() };
      db()
        .prepare("INSERT INTO ideas (id, text, project_id, created_at) VALUES (?, ?, ?, ?)")
        .run(idea.id, idea.text, idea.projectId, idea.createdAt);
      return idea;
    },
  };
}
