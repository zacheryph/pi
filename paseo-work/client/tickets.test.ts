import { describe, expect, it } from "vitest";

import type { JiraState } from "../shared/jira.ts";
import type { LiveSubscription } from "./live.ts";
import { createTicketStore } from "./tickets.ts";

const state = (message: string): JiraState => ({
  status: { state: "signed-out", message, checkedAt: 1 },
  tickets: [],
});

describe("the ticket store", () => {
  it("carries the latest state the server sent and tells its listeners", async () => {
    let send: ((event: JiraState) => void) | undefined;
    const store = createTicketStore((onEvent) => {
      send = onEvent;
      const handle = (() => undefined) as LiveSubscription;
      Object.defineProperty(handle, "ready", { value: Promise.resolve() });
      return handle;
    });
    expect(store.get().jira).toBeUndefined();
    let heard = 0;
    store.listen(() => (heard += 1));
    send!(state("one"));
    send!(state("two"));
    expect(store.get().jira?.status.message).toBe("two");
    expect(heard).toBe(2);
    await Promise.resolve();
    expect(store.get().status).toBe("live");
    store.stop();
  });
});
