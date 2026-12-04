import { afterEach, describe, it, expect, vi } from "vitest";
import { ClientOperationError, createDraft } from "./draft.ts";
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
};
afterEach(() => vi.useRealTimers());
describe("server owned draft edits", () => {
  it("acknowledges only server saves and preserves typing during save", async () => {
    const pending = deferred<{ value: string; revision: number }>();
    let calls = 0;
    const draft = createDraft(
      {
        get: async () => ({ value: "initial", revision: 1 }),
        save: async (value) => (++calls === 1 ? pending.promise : { value, revision: 3 }),
      },
      10000,
    );
    await draft.load();
    draft.change("first");
    const flush = draft.flush();
    expect(draft.get().status).toBe("saving");
    draft.change("second");
    pending.resolve({ value: "first", revision: 2 });
    expect(await flush).toBe(true);
    expect(draft.get()).toMatchObject({
      value: "second",
      revision: 3,
      dirty: false,
      status: "saved",
    });
    expect(calls).toBe(2);
    draft.dispose();
  });
  it("converges to a newer remote update received before own save acknowledgement", async () => {
    const pending = deferred<{ value: string; revision: number }>();
    const draft = createDraft({
      get: async () => ({ value: "initial", revision: 1 }),
      save: () => pending.promise,
    });
    await draft.load();
    draft.change("mine");
    const flush = draft.flush();
    draft.receive({ value: "remote latest", revision: 3 });
    pending.resolve({ value: "mine", revision: 2 });
    await flush;
    expect(draft.get()).toMatchObject({
      value: "remote latest",
      revision: 3,
      status: "saved",
      dirty: false,
    });
    draft.dispose();
  });
  it("retains newer local typing as conflict if another client overtakes an in-flight save", async () => {
    const pending = deferred<{ value: string; revision: number }>();
    const draft = createDraft({
      get: async () => ({ value: "initial", revision: 1 }),
      save: () => pending.promise,
    });
    await draft.load();
    draft.change("mine");
    const flush = draft.flush();
    draft.change("my newer typing");
    draft.receive({ value: "other", revision: 3 });
    pending.resolve({ value: "mine", revision: 2 });
    expect(await flush).toBe(false);
    expect(draft.get()).toMatchObject({
      value: "my newer typing",
      revision: 2,
      dirty: true,
      status: "conflict",
    });
    draft.dispose();
  });
  it("keeps conflicting local text, reapply explicitly obtains latest revision, reload explicitly replaces it", async () => {
    let server = { value: "initial", revision: 1 };
    let fail = true;
    const save = vi.fn(async (value: string, revision: number) => {
      if (fail) throw new ClientOperationError("conflict", "Changed elsewhere");
      expect(revision).toBe(4);
      return (server = { value, revision: 5 });
    });
    const draft = createDraft({ get: async () => server, save });
    await draft.load();
    draft.change("mine");
    expect(await draft.flush()).toBe(false);
    expect(draft.get()).toMatchObject({ value: "mine", status: "conflict" });
    draft.change("retained");
    server = { value: "other", revision: 4 };
    fail = false;
    expect(await draft.reapply()).toBe(true);
    expect(draft.get()).toMatchObject({ value: "retained", revision: 5, status: "saved" });
    draft.change("discard explicitly");
    await draft.reload();
    expect(draft.get()).toMatchObject({ value: "retained", dirty: false, status: "saved" });
    draft.dispose();
  });
  it("does not discard failed saves or retry them invisibly, and autosave runs once after pause", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => {
      throw Error("offline");
    });
    const draft = createDraft({ get: async () => ({ value: "saved", revision: 1 }), save });
    await draft.load();
    draft.change("a");
    draft.change("b");
    await vi.advanceTimersByTimeAsync(599);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(draft.get()).toMatchObject({ value: "b", dirty: true, status: "error" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    draft.dispose();
  });
  it("does not replace edits when reload fetch returns late, and dispose stops autosave", async () => {
    vi.useFakeTimers();
    const later = deferred<{ value: string; revision: number }>();
    const save = vi.fn();
    const draft = createDraft({ get: () => later.promise, save });
    const load = draft.load();
    draft.change("typed while loading");
    later.resolve({ value: "remote", revision: 1 });
    await load;
    expect(draft.get()).toMatchObject({
      value: "typed while loading",
      dirty: true,
      status: "conflict",
    });
    draft.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
  });
  it("reports failed initial load without manufacturing a saved draft", async () => {
    const draft = createDraft({
      get: async () => {
        throw Error("unavailable");
      },
      save: async () => ({ value: "", revision: 1 }),
    });
    expect(await draft.load()).toBe(false);
    expect(draft.get()).toMatchObject({
      value: null,
      dirty: false,
      status: "error",
      error: "unavailable",
    });
    draft.dispose();
  });
});

it("never replaces a newer subscription snapshot with an older in-flight GET", async () => {
  const pending = deferred<{ value: string; revision: number }>();
  const draft = createDraft({
    get: () => pending.promise,
    save: async (value: string) => ({ value, revision: 4 }),
  });
  const load = draft.load();
  draft.receive({ value: "newer subscription", revision: 3 });
  pending.resolve({ value: "older GET", revision: 2 });
  await load;
  expect(draft.get()).toMatchObject({ value: "newer subscription", revision: 3, status: "saved" });
  draft.dispose();
});

it("retains acknowledged text after a create revision conflict until explicit reload/reapply", async () => {
  const draft = createDraft({
    get: async () => ({ value: "kept thought", revision: 2 }),
    save: async (value: string) => ({ value, revision: 3 }),
  });
  await draft.load();
  draft.reject(new ClientOperationError("conflict", "Another client used this capture draft"));
  expect(draft.get()).toMatchObject({ value: "kept thought", dirty: true, status: "conflict" });
  expect(await draft.flush()).toBe(false);
  draft.dispose();
});

it("a failed explicit reload still retains unsaved text and its dirty state", async () => {
  let offline = false;
  const draft = createDraft({
    get: async () => {
      if (offline) throw Error("offline");
      return { value: "server", revision: 1 };
    },
    save: async (value: string) => ({ value, revision: 2 }),
  });
  await draft.load();
  draft.change("my unsaved edits");
  offline = true;
  expect(await draft.reload()).toBe(false);
  expect(draft.get()).toMatchObject({ value: "my unsaved edits", dirty: true, status: "error" });
  draft.dispose();
});
