import { describe, expect, it } from "vitest";

import type { Homebase } from "../shared/rpc.ts";
import { createHomebase } from "./homebase.ts";

const homebase = (...slugs: string[]): Homebase => ({
  directory: "/base",
  ready: true,
  projects: slugs.map((slug) => ({
    slug,
    directory: `/base/projects/${slug}`,
    name: slug,
    purpose: "",
    repos: [],
    parked: false,
  })),
});

describe("createHomebase", () => {
  it("keeps the newest read when an older one ends later", async () => {
    const replies: ((value: Homebase) => void)[] = [];
    const store = createHomebase({
      get: () => new Promise((resolve) => void replies.push(resolve)),
      setUp: async () => homebase(),
      createProject: async () => homebase("a").projects[0]!,
    });
    const reads = [store.refresh(), store.refresh()];
    replies[1]!(homebase("new"));
    replies[0]!(homebase("old"));
    await Promise.all(reads);
    expect(store.get().homebase?.projects[0]?.slug).toBe("new");
  });

  it("shows what it last read beside the error of a failed read", async () => {
    let fail = false;
    const store = createHomebase({
      get: async () => {
        if (fail) throw new Error("offline");
        return homebase("a");
      },
      setUp: () => Promise.reject(new Error("read-only")),
      createProject: async () => homebase("a").projects[0]!,
    });
    await store.refresh();
    fail = true;
    await store.refresh();
    expect(store.get()).toMatchObject({ error: "offline", homebase: { projects: [{}] } });
    await expect(store.setUp()).rejects.toThrow("read-only");
    fail = false;
    await store.refresh();
    expect(store.get().error).toBeUndefined();
  });
});
