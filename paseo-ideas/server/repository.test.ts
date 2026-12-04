import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ideasDirectory, replaceStateFile } from "./files.ts";
import {
  DraftConflictError,
  IdeasError,
  openIdeasRepository,
  type IdeasRepository,
  type RepositoryOptions,
} from "./repository.ts";
import type { LaunchIntentInput } from "../shared/models.ts";

const directories: string[] = [];
const repositories: IdeasRepository[] = [];
async function directory() {
  const value = await mkdtemp(join(tmpdir(), "paseo-ideas-store-"));
  directories.push(value);
  return value;
}
async function open(options: RepositoryOptions = {}) {
  const repo = await openIdeasRepository({ directory: await directory(), ...options });
  repositories.push(repo);
  return repo;
}
const placement = { workspaceId: "wks_example", projectId: "prj_example" };
function intent(prompt = "Edited prompt"): LaunchIntentInput {
  return {
    workspaceId: placement.workspaceId,
    request: {
      agentId: randomUUID(),
      idempotencyKey: randomUUID(),
      prompt,
      title: "Edited title",
      config: { provider: "pi/pi-scripted/scripted-model", options: { thinking: "off" } },
      metadata: { ideas: { ideaId: randomUUID() } },
    },
  };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(async () => {
  await Promise.all(repositories.splice(0).map((repo) => repo.close().catch(() => undefined)));
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("server-owned idea repository", () => {
  it("restores ideas, separate capture drafts, edited launch drafts and submitted requests after restart", async () => {
    const repo = await open();
    await repo.saveCaptureDraft("global", 0, {
      text: "Global unfinished",
      placement: { projectId: null, workspaceId: null },
    });
    await repo.saveCaptureDraft("workspace:wks_example", 0, {
      text: "Context unfinished",
      placement,
    });
    const idea = await repo.createIdea({ text: "  Original thought  ", placement });
    const draft = await repo.saveLaunchDraft(
      idea.id,
      0,
      draftInput(idea.draft, { prompt: "Edited prompt" }),
    );
    const submitted = intent();
    const claimed = await repo.claimLaunch(idea.id, draft.revision, submitted);
    await repo.settleLaunch(idea.id, claimed.request.agentId, "started");
    await repo.archiveIdea(idea.id);
    const before = repo.snapshot();
    await repo.close();
    const restored = await open({ directory: join(repo.file, "..") });
    expect(restored.snapshot()).toEqual(before);
    expect(restored.getCaptureDraft("global").text).toBe("Global unfinished");
    expect(restored.getCaptureDraft("workspace:wks_example").text).toBe("Context unfinished");
    expect(restored.getIdea(idea.id).launch?.request).toEqual(submitted.request);
    expect(restored.getIdea(idea.id).draft.prompt).toBe("Edited prompt");
  });

  it("serializes concurrent mutations without losing ideas", async () => {
    const repo = await open();
    const ideas = await Promise.all(
      Array.from({ length: 30 }, (_, index) => repo.createIdea({ text: `Idea ${index}` })),
    );
    expect(new Set(ideas.map(({ id }) => id)).size).toBe(30);
    expect(Object.keys(repo.snapshot().ideas)).toHaveLength(30);
    expect(repo.snapshot().revision).toBe(30);
    const restored = await open({ directory: join(repo.file, "..") });
    expect(restored.snapshot()).toEqual(repo.snapshot());
  });

  it("conflicts stale draft saves and atomically consumes only the expected capture revision", async () => {
    const repo = await open();
    const outcomes = await Promise.allSettled([
      repo.saveCaptureDraft("global", 0, { text: "First edit", placement }),
      repo.saveCaptureDraft("global", 0, { text: "Other device", placement }),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect((outcomes[1] as PromiseRejectedResult).reason).toBeInstanceOf(DraftConflictError);
    await expect(
      repo.createIdea({
        text: "Unsaved copy",
        placement,
        captureKey: "global",
        captureRevision: 0,
      }),
    ).rejects.toMatchObject({ code: "conflict", currentRevision: 1 });
    expect(Object.keys(repo.snapshot().ideas)).toHaveLength(0);
    expect(repo.getCaptureDraft("global").text).toBe("First edit");
    const idea = await repo.createIdea({
      text: "First edit",
      placement,
      captureKey: "global",
      captureRevision: 1,
    });
    expect(repo.getCaptureDraft("global")).toMatchObject({
      text: "",
      revision: 2,
      updatedAt: null,
    });
    const updated = await repo.saveLaunchDraft(
      idea.id,
      0,
      draftInput(idea.draft, { prompt: "Edited" }),
    );
    await expect(repo.saveLaunchDraft(idea.id, 0, draftInput(idea.draft))).rejects.toMatchObject({
      code: "conflict",
      currentRevision: updated.revision,
    });
    expect(repo.getIdea(idea.id).draft.prompt).toBe("Edited");
  });

  it("returns copies and publishes only after replacement succeeds", async () => {
    const entered = deferred();
    const release = deferred();
    const repo = await open({
      persist: async (file, contents) => {
        entered.resolve();
        await release.promise;
        await replaceStateFile(file, contents);
      },
    });
    const revisions: number[] = [];
    const stop = repo.watch((revision) => revisions.push(revision));
    repo.watch(() => {
      throw new Error("Broken subscriber");
    });
    const pending = repo.createIdea({ text: "Durable before visible" });
    await entered.promise;
    expect(repo.snapshot().revision).toBe(0);
    expect(revisions).toEqual([]);
    release.resolve();
    const result = await pending;
    expect(revisions).toEqual([1]);
    result.draft.prompt = "Mutated by caller";
    const copy = repo.snapshot();
    copy.ideas[result.id]!.text = "Also mutated";
    expect(repo.getIdea(result.id).draft.prompt).toBe("Durable before visible");
    expect(repo.getIdea(result.id).text).toBe("Durable before visible");
    stop();
    await repo.archiveIdea(result.id);
    expect(revisions).toEqual([1]);
  });

  it("preserves the canonical file after an interrupted staging write and fails closed until reopen", async () => {
    const dir = await directory();
    const good = await open({ directory: dir });
    const idea = await good.createIdea({ text: "Acknowledged" });
    const canonical = await readFile(good.file, "utf8");
    await good.close();
    const repo = await open({
      directory: dir,
      persist: async (file, contents) => {
        await writeFile(`${file}.interrupted.tmp`, contents);
        throw new Error("Writer stopped before rename");
      },
    });
    await expect(repo.archiveIdea(idea.id)).rejects.toMatchObject({ code: "storage" });
    expect(await readFile(repo.file, "utf8")).toBe(canonical);
    expect(repo.getIdea(idea.id).archivedAt).toBeNull();
    await expect(
      repo.createIdea({ text: "Cannot overwrite after uncertainty" }),
    ).rejects.toMatchObject({ code: "storage" });
    await expect(repo.flush()).rejects.toMatchObject({ code: "storage" });
    const restored = await open({ directory: dir });
    expect(restored.getIdea(idea.id).archivedAt).toBeNull();
    expect(await readdir(dir)).toContain("state.json.interrupted.tmp");
  });

  it("does not overwrite a replacement whose final directory flush failed", async () => {
    const dir = await directory();
    const repo = await open({
      directory: dir,
      persist: async (file, contents) => {
        await replaceStateFile(file, contents);
        throw new Error("Directory flush outcome unknown");
      },
    });
    await expect(repo.createIdea({ text: "Potentially committed" })).rejects.toMatchObject({
      code: "storage",
    });
    expect(Object.keys(repo.snapshot().ideas)).toHaveLength(0);
    await expect(
      repo.createIdea({ text: "Must not replace the disk with stale memory" }),
    ).rejects.toMatchObject({ code: "storage" });
    const restored = await open({ directory: dir });
    expect(restored.listIdeas({ state: "not-started" }).ideas.map(({ text }) => text)).toEqual([
      "Potentially committed",
    ]);
  });

  it.each([
    "not valid JSON",
    JSON.stringify({ version: 7, ideas: {} }),
    JSON.stringify({ version: 1, revision: 0, ideas: {}, captureDrafts: { global: { text: 4 } } }),
  ])("preserves corrupt or unknown-version data: %s", async (contents) => {
    const dir = await directory();
    const file = join(dir, "state.json");
    await writeFile(file, contents);
    await expect(openIdeasRepository({ directory: dir })).rejects.toMatchObject({
      code: "storage",
    });
    expect(await readFile(file, "utf8")).toBe(contents);
  });

  it("claims one immutable launch identity across simultaneous callers and restart", async () => {
    const repo = await open();
    const idea = await repo.createIdea({ text: "One launch" });
    const first = intent();
    const second = intent("Different request");
    const [one, two] = await Promise.all([
      repo.claimLaunch(idea.id, 0, first),
      repo.claimLaunch(idea.id, 0, second),
    ]);
    expect(two).toEqual(one);
    first.request.prompt = "Caller changed its object";
    one.request.config.provider = "Wrong provider";
    expect(repo.getIdea(idea.id).launch?.request.prompt).toBe("Edited prompt");
    expect(repo.getIdea(idea.id).launch?.request.config.provider).toBe(
      "pi/pi-scripted/scripted-model",
    );
    await expect(repo.saveLaunchDraft(idea.id, 0, draftInput(idea.draft))).rejects.toMatchObject({
      code: "invalid_transition",
    });
    await expect(repo.archiveIdea(idea.id)).rejects.toMatchObject({ code: "invalid_transition" });
    await repo.settleLaunch(idea.id, two.request.agentId, "uncertain", "Response lost");
    const restored = await open({ directory: join(repo.file, "..") });
    expect(restored.getIdea(idea.id).launch?.status).toBe("uncertain");
    expect((await restored.claimLaunch(idea.id, 0, second)).request.agentId).toBe(
      two.request.agentId,
    );
    await restored.settleLaunch(idea.id, two.request.agentId, "started");
    await expect(
      restored.settleLaunch(idea.id, two.request.agentId, "uncertain"),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    await expect(restored.settleLaunch(idea.id, randomUUID(), "started")).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("archives only matched host links during recovery; restore retains the same launch", async () => {
    const repo = await open();
    const idea = await repo.createIdea({ text: "Host archive" });
    const submitted = intent();
    await repo.claimLaunch(idea.id, 0, submitted);
    await expect(repo.archiveLinkedIdea(idea.id, randomUUID())).rejects.toMatchObject({
      code: "conflict",
    });
    await repo.archiveLinkedIdea(idea.id, submitted.request.agentId);
    await expect(repo.claimLaunch(idea.id, 0, intent())).rejects.toMatchObject({
      code: "invalid_transition",
    });
    await repo.restoreIdea(idea.id);
    expect((await repo.claimLaunch(idea.id, 0, intent())).request.agentId).toBe(
      submitted.request.agentId,
    );
    await repo.settleLaunch(idea.id, submitted.request.agentId, "missing");
    await expect(
      repo.settleLaunch(idea.id, submitted.request.agentId, "pending"),
    ).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it("bounds archived pages and refuses a cursor invalidated by a mutation", async () => {
    const repo = await open();
    const ideas = await Promise.all(
      Array.from({ length: 12 }, (_, index) => repo.createIdea({ text: `Archived ${index}` })),
    );
    await Promise.all(ideas.map(({ id }) => repo.archiveIdea(id)));
    const first = repo.listIdeas({ state: "archived", limit: 10 });
    const second = repo.listIdeas({ state: "archived", limit: 10, cursor: first.nextCursor });
    expect(first.ideas).toHaveLength(10);
    expect(second.ideas).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.ideas, ...second.ideas].map(({ id }) => id)).size).toBe(12);
    await repo.restoreIdea(first.nextCursor!);
    expect(() => repo.listIdeas({ state: "archived", cursor: first.nextCursor })).toThrow(
      IdeasError,
    );
    expect(() => repo.listIdeas({ state: "archived", limit: 101 })).toThrow();
  });

  it("rejects blank, oversized and inherited ids without poisoning the mutation queue", async () => {
    const repo = await open();
    expect(() => repo.createIdea({ text: "  " })).toThrow();
    expect(() => repo.createIdea({ text: "x".repeat(4_001) })).toThrow();
    expect(() => repo.getIdea("constructor")).toThrow(IdeasError);
    expect(() => repo.getIdea("__proto__")).toThrow(IdeasError);
    await expect(repo.archiveIdea(randomUUID())).rejects.toMatchObject({ code: "not_found" });
    const idea = await repo.createIdea({ text: "Still writable" });
    expect(repo.getIdea(idea.id).text).toBe("Still writable");
  });

  it("close drains already accepted writes and refuses new mutations and watchers", async () => {
    const entered = deferred();
    const release = deferred();
    const repo = await open({
      persist: async (file, contents) => {
        entered.resolve();
        await release.promise;
        await replaceStateFile(file, contents);
      },
    });
    const pending = repo.createIdea({ text: "Finish before close" });
    await entered.promise;
    const closed = repo.close();
    await expect(repo.createIdea({ text: "Too late" })).rejects.toMatchObject({ code: "closed" });
    expect(() => repo.watch(() => undefined)).toThrow(IdeasError);
    release.resolve();
    const saved = await pending;
    await closed;
    const restored = await open({ directory: join(repo.file, "..") });
    expect(restored.getIdea(saved.id).text).toBe("Finish before close");
  });

  it("resolves storage under Paseo home and leaves no temporary files after successful replacement", async () => {
    expect(ideasDirectory({ PASEO_HOME: "/server/paseo", HOME: "/client" })).toBe(
      "/server/paseo/plugin-data/ideas",
    );
    expect(ideasDirectory({ HOME: "/server/home" })).toBe("/server/home/.paseo/plugin-data/ideas");
    const repo = await open();
    await repo.createIdea({ text: "Only canonical file" });
    expect(await readdir(join(repo.file, ".."))).toEqual(["state.json"]);
  });
});

function draftInput(
  draft: import("../shared/models.ts").LaunchDraft,
  override: Partial<import("../shared/models.ts").LaunchDraftInput> = {},
) {
  const { revision: _revision, updatedAt: _updatedAt, ...input } = draft;
  return { ...input, ...override };
}
