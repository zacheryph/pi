import { afterEach, describe, it, expect, vi } from "vitest";
import { createList, type LiveHandle } from "./list.ts";
import type { ListValue, ListInput } from "../shared/rpc.ts";
const page = (revision: number, ids: string[], nextCursor: string | null = null): ListValue => ({
  revision,
  ideas: ids.map((id) => ({
    id,
    text: id,
    placement: { projectId: null, workspaceId: null },
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
    draftRevision: 0,
    launch: null,
  })),
  counts: { notStarted: 12, started: 0, archived: 0 },
  nextCursor,
});
afterEach(() => vi.useRealTimers());
describe("live bounded Ideas pages", () => {
  it("shows ten first then reloads visible tail after mutation and ignores old tab events", async () => {
    const watchers: {
      input: ListInput;
      event: (value: ListValue) => void;
      stop: ReturnType<typeof vi.fn>;
    }[] = [];
    const load = vi.fn(async () => page(1, ["tail"]));
    const store = createList({
      load,
      watch(input, event) {
        const stop = Object.assign(vi.fn(), { ready: Promise.resolve() });
        watchers.push({ input, event, stop });
        return stop;
      },
    });
    watchers[0].event(
      page(
        1,
        Array.from({ length: 10 }, (_, i) => String(i)),
        "9",
      ),
    );
    expect(store.get().value?.ideas).toHaveLength(10);
    store.more();
    await vi.waitFor(() => expect(store.get().value?.ideas).toHaveLength(11));
    expect(load).toHaveBeenCalledWith({ state: "not-started", cursor: "9", limit: 10 });
    load.mockResolvedValue(page(2, ["updated-tail"]));
    watchers[0].event(page(2, ["new-first"], "new-first"));
    await vi.waitFor(() =>
      expect(store.get().value?.ideas.map((x) => x.id)).toEqual(["new-first", "updated-tail"]),
    );
    store.select("archived");
    watchers[0].event(page(3, ["stale"]));
    expect(store.get().value).toBeNull();
    watchers[1].event(page(4, ["archived"]));
    expect(store.get().value?.ideas[0].id).toBe("archived");
    expect(watchers[0].stop).toHaveBeenCalled();
    store.stop();
  });
  it("reconnects after closed subscription and disposes retry timers", async () => {
    vi.useFakeTimers();
    const closeCallbacks: ((error?: Error) => void)[] = [];
    const stops: LiveHandle[] = [];
    const store = createList({
      load: async () => page(1, []),
      watch(_input, _event, closed) {
        closeCallbacks.push(closed);
        const stop = Object.assign(vi.fn(), { ready: Promise.resolve() });
        stops.push(stop);
        return stop;
      },
    });
    closeCallbacks[0](new Error("offline"));
    expect(store.get().status).toBe("stale");
    await vi.advanceTimersByTimeAsync(1000);
    expect(stops).toHaveLength(2);
    store.stop();
    closeCallbacks[1](Error("late"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(stops).toHaveLength(2);
  });
  it("resubscribes on mixed-revision pagination instead of leaving loading stuck", async () => {
    const events: ((value: ListValue) => void)[] = [];
    const store = createList({
      load: async () => page(2, ["new tail"]),
      watch(_input, event) {
        events.push(event);
        return Object.assign(() => undefined, { ready: Promise.resolve() });
      },
    });
    events[0](page(1, ["first"], "first"));
    store.more();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(store.get().loadingMore).toBe(false);
    events[1](page(2, ["current"]));
    await vi.waitFor(() => expect(store.get().value?.ideas[0].id).toBe("current"));
    store.stop();
  });
});
