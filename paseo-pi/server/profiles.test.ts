import { describe, expect, test, vi } from "vitest";
import { createActionRouter } from "./actions.js";
import { readProfileOptions, watchProfiles } from "./profiles.js";
import { createViewStore } from "./views.js";
import type { ProviderMessage } from "../shared/channel-protocol.js";
import { SessionEventMapper } from "./events.js";

const summary = (name?: string) => ({
  id: "subagent.summary",
  kind: "summary" as const,
  title: "Subagents",
  model: { counts: [], ...(name ? { profile: { name } } : {}) },
});

describe("the native profile control", () => {
  test("does not reset a requested startup profile before Pi reports its applied profile", () => {
    const mapper = new SessionEventMapper("s");
    const views = createViewStore();
    const actions = createActionRouter();
    const reports: Array<Record<string, unknown>> = [];
    const options = (event: ReturnType<typeof mapper.configEvent>) => {
      if (event.type !== "session.config") throw new Error("Expected session.config");
      return event.config.providerOptions ?? {};
    };
    // Paseo applies null as a reset to the options given at create time.
    expect(options(mapper.configEvent())).toEqual({});
    views.open("s", "a");
    const stop = watchProfiles({
      sessionId: "s",
      views,
      actions,
      changed: (controls, profile) => reports.push(options(mapper.setProfiles(controls, profile))),
    });
    expect(reports).toEqual([{}]);
    views.replace("s", []);
    expect(reports.at(-1)).toEqual({});
    views.set("s", "subagent.summary", summary("assist"));
    expect(reports.at(-1)).toEqual({ profile: "assist" });
    views.ended("s");
    expect(reports.at(-1)).toEqual({ profile: "assist" });
    // A real summary with no selected profile is an explicit reset, not unknown state.
    views.set("s", "subagent.summary", summary());
    expect(reports.at(-1)).toEqual({ profile: null });
    stop();
  });

  test("lists profiles on connect, follows the applied profile and ignores an old connection's reply", async () => {
    const views = createViewStore();
    const actions = createActionRouter();
    const sent: ProviderMessage[] = [];
    const changed = vi.fn();
    views.open("s", "a");
    actions.open("s", "a", (message) => {
      sent.push(message);
      return true;
    });
    const stop = watchProfiles({ sessionId: "s", views, actions, changed });
    expect(sent).toEqual([]);
    views.replace("s", [summary("assist")]);
    const first = sent.at(-1)!;
    expect(first).toMatchObject({ type: "action", action: "subagent.profiles" });
    actions.message("s", {
      type: "action.result",
      requestId: (first as { requestId: string }).requestId,
      ok: true,
      result: {
        profiles: [
          { name: "assist", label: "Assist" },
          { name: "dig", description: "Investigate" },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(changed).toHaveBeenLastCalledWith(
        [
          {
            type: "select",
            key: "profile",
            label: "Profile",
            icon: "user-round",
            choices: [
              { value: "assist", label: "Assist" },
              { value: "dig", label: "dig", description: "Investigate" },
            ],
          },
        ],
        "assist",
      ),
    );
    views.set("s", "subagent.summary", summary("dig"));
    expect(changed.mock.calls.at(-1)?.[1]).toBe("dig");
    expect(sent).toHaveLength(1);
    views.replace("s", [summary("assist")]);
    const obsolete = sent.at(-1)! as { requestId: string };
    views.ended("s");
    actions.message("s", {
      type: "action.result",
      requestId: obsolete.requestId,
      ok: true,
      result: { profiles: [{ name: "obsolete" }] },
    });
    await Promise.resolve();
    expect(changed).toHaveBeenLastCalledWith([], undefined);
    stop();
    actions.close("s");
  });

  test("refuses unknown options and unsupported resets before changing Pi", () => {
    expect(readProfileOptions({})).toBeUndefined();
    expect(readProfileOptions({ profile: " dig " })).toBe("dig");
    expect(() => readProfileOptions({ profile: null })).toThrow("named agent profile");
    expect(() => readProfileOptions({ profile: "dig", invented: true })).toThrow(
      "Unknown Personal Pi option",
    );
  });
});
