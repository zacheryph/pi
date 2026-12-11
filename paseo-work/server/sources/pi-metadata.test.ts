import { describe, expect, it } from "vitest";

import type { WorkRow } from "../../shared/rows.ts";
import { createAgentFeed, type WorkAgent } from "../agents.ts";
import { agent, fakePaseo } from "../test-paseo.ts";
import { piMetadataSource, piRows } from "./pi-metadata.ts";

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  viewId: "git.attention",
  category: "review",
  title: `Review ${id}`,
  state: "ready",
  since: 100,
  actions: ["reply", "dismiss"],
  ...extra,
});
const owes = (items: unknown[]): Partial<WorkAgent> => ({
  metadata: { "pi.attention": { version: 1, total: items.length, items } } as WorkAgent["metadata"],
});

describe("rows from Personal Pi's pi.attention metadata", () => {
  it("makes an owed row per item, deep-linked to Personal Pi's attention panel", () => {
    const rows = piRows(
      agent("a", {
        ...owes([
          item("42", {
            reason: "Requested by Ann",
            link: { url: "https://github.com/acme/web/pull/42", label: "PR #42" },
          }),
          item("t1", { viewId: "todo.attention", category: "task", state: "stale" }),
        ]),
      }),
    );
    expect(rows).toEqual([
      {
        key: "a/pi/git.attention/42",
        agentId: "a",
        workspaceId: "ws-a",
        source: "pi",
        kind: "owed",
        title: "Review 42",
        reason: "Requested by Ann",
        since: 100,
        blocking: false,
        link: { url: "https://github.com/acme/web/pull/42", label: "PR #42" },
        category: "review",
        capabilities: [],
        deepLink: {
          panelId: "personal-pi/attention",
          params: { agentId: "a", item: "git.attention/42" },
        },
      },
      {
        key: "a/pi/todo.attention/t1",
        agentId: "a",
        workspaceId: "ws-a",
        source: "pi",
        kind: "owed",
        title: "Review t1",
        since: 100,
        blocking: false,
        category: "task",
        stale: true,
        capabilities: [],
        deepLink: {
          panelId: "personal-pi/attention",
          params: { agentId: "a", item: "todo.attention/t1" },
        },
      },
    ]);
  });

  it("drops a link that is not https", () => {
    const [row] = piRows(
      agent("a", owes([item("1", { link: { url: "javascript:alert(1)", label: "x" } })])),
    );
    expect(row?.link).toBeUndefined();
  });

  it("reads nothing from an agent without the key or with another version", () => {
    expect(piRows(agent("a"))).toEqual([]);
    expect(
      piRows(agent("a", { metadata: { "pi.attention": { version: 2, total: 0, items: [] } } })),
    ).toEqual([]);
  });

  it("follows the agent list, stopped agents included", async () => {
    const paseo = fakePaseo([agent("a", { status: "closed", ...owes([item("1")]) })]);
    const feed = createAgentFeed();
    const source = piMetadataSource(feed);
    expect(source.capabilities).toEqual([]);
    expect(source.answer).toBeUndefined();
    let rows: readonly WorkRow[] = [];
    source.watch((next) => (rows = next));
    await feed.start(paseo.api);
    expect(rows.map((row) => row.key)).toEqual(["a/pi/git.attention/1"]);
    paseo.upsert(agent("a", { metadata: { "pi.attention": null } }));
    expect(rows).toEqual([]);
  });
});
