import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createArchiver, NOTICE_MS, questionOf, type ArchivePorts } from "./archiver.ts";
import { NO_COUNTS, rowOf, type Counts, type WorkspaceFacts } from "./model.ts";

const row = (over: Partial<WorkspaceFacts> = {}, counts: Partial<Counts> = {}) =>
  rowOf(
    {
      key: "here/w1",
      id: "w1",
      host: "here",
      title: "Tidy the install script",
      project: "Storefront",
      directory: "/x",
      indicator: "done",
      at: 1,
      ...over,
    },
    { ...NO_COUNTS, ...counts },
  );

const setup = (over: Partial<ArchivePorts> = {}) => {
  const ports = {
    archive: vi.fn(async () => undefined),
    undo: vi.fn(async () => undefined),
    restore: vi.fn(async () => undefined),
    ownHost: () => "here",
    ...over,
  };
  return { ports, archiver: createArchiver(ports) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("archiver", () => {
  it("archives a finished workspace at once and offers Undo for a while", async () => {
    const { ports, archiver } = setup();
    await archiver.press(row({}, { worktrees: 2 }));
    expect(ports.archive).toHaveBeenCalledOnce();
    expect(archiver.get().notice).toEqual({
      text: "Archived Tidy the install script",
      detail: "2 worktrees kept on disk",
      undo: { id: "w1", title: "Tidy the install script" },
    });
    vi.advanceTimersByTime(NOTICE_MS);
    expect(archiver.get().notice).toBeNull();
  });

  it("undoes once", async () => {
    const { ports, archiver } = setup();
    await archiver.press(row());
    await Promise.all([archiver.undo(), archiver.undo()]);
    expect(ports.undo).toHaveBeenCalledExactlyOnceWith("w1");
    expect(archiver.get().notice).toEqual({ text: "Restored Tidy the install script" });
  });

  it("asks before it stops work", async () => {
    const { ports, archiver } = setup();
    const working = row({ indicator: "running" }, { subagents: 1, worktrees: 1 });
    await archiver.press(working);
    expect(ports.archive).not.toHaveBeenCalled();
    expect(archiver.get().asking).toBe(working.key);
    expect(questionOf(working, "here")).toBe(
      "1 subagent is still running. Archiving stops it. Worktrees and pull requests stay.",
    );
    archiver.cancel();
    expect(archiver.get().asking).toBeNull();
    await archiver.confirm(working);
    expect(ports.archive).toHaveBeenCalledOnce();
  });

  it("asks when it could not be undone, and offers no Undo then", async () => {
    const { archiver } = setup();
    const away = row({ host: "there" });
    await archiver.press(away);
    expect(archiver.get().asking).toBe(away.key);
    expect(questionOf(away, "here")).toMatch(/another host/);
    await archiver.confirm(away);
    expect(archiver.get().notice?.undo).toBeUndefined();
  });

  it("says why archiving failed and frees the row", async () => {
    const { archiver } = setup({ archive: () => Promise.reject(new Error("offline")) });
    await archiver.press(row());
    expect(archiver.get()).toMatchObject({
      notice: { text: "Could not archive Tidy the install script", detail: "offline", error: true },
    });
    expect(archiver.get().busy.size).toBe(0);
  });

  it("archives a row once while it is busy", async () => {
    let finish = () => {};
    const archive = vi.fn(() => new Promise<void>((resolve) => void (finish = resolve)));
    const { archiver } = setup({ archive });
    const first = archiver.press(row());
    await archiver.press(row());
    finish();
    await first;
    expect(archive).toHaveBeenCalledOnce();
  });

  it("reports whether a restore worked", async () => {
    const { archiver } = setup({ restore: () => Promise.reject(new Error("gone")) });
    expect(await archiver.restore("w2", "Old")).toBe(false);
    expect(archiver.get().notice).toMatchObject({ error: true, detail: "gone" });
  });
});
