/** Main-agent profiles in Paseo's native composer control, through Pi's own actions and views. */
import type { ProviderOptionControl } from "@getpaseo/plugin/server/provider";
import type { ActionRouter } from "./actions.js";
import type { ViewStore } from "./views.js";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A profile option is always a named profile. Clearing one is not a switch to another profile. */
export function readProfileOptions(options: Readonly<Record<string, unknown>>): string | undefined {
  for (const key of Object.keys(options))
    if (key !== "profile") throw new Error(`Unknown Personal Pi option: ${key}`);
  if (!("profile" in options)) return undefined;
  if (typeof options.profile !== "string" || !options.profile.trim())
    throw new Error("Choose a named agent profile.");
  return options.profile.trim();
}

/**
 * List profiles after each connection, and follow the summary for what actually runs. A switch
 * action only starts compaction: the requested profile is never reported before Pi applies it.
 */
export function watchProfiles(input: {
  sessionId: string;
  views: ViewStore;
  actions: ActionRouter;
  changed(controls: readonly ProviderOptionControl[], profile: string | null | undefined): void;
}): () => void {
  const { sessionId, views, actions, changed } = input;
  let disposed = false;
  let generation = 0;
  let choices: Extract<ProviderOptionControl, { type: "select" }>["choices"] = [];
  let profile: string | null | undefined;
  let previous = "";
  const publish = () => {
    const controls: ProviderOptionControl[] = choices.length
      ? [{ type: "select", key: "profile", label: "Profile", icon: "user-round", choices }]
      : [];
    const next = JSON.stringify({ controls, profile });
    if (next === previous || disposed) return;
    previous = next;
    changed(controls, profile);
  };
  const readCurrent = () => {
    const model = views.get(sessionId, "subagent.summary")?.model;
    if (!record(model)) {
      profile = undefined;
      return;
    }
    const current = record(model) && record(model.profile) ? model.profile.name : undefined;
    profile = typeof current === "string" && current.trim() ? current : null;
  };
  const refresh = () => {
    const version = ++generation;
    void actions.run({ sessionId }, "subagent.profiles").then((outcome) => {
      if (disposed || generation !== version) return;
      const result = outcome.ok ? outcome.result : undefined;
      choices =
        record(result) && Array.isArray(result.profiles)
          ? result.profiles.flatMap((item) =>
              record(item) && typeof item.name === "string" && item.name.trim()
                ? [
                    {
                      value: item.name,
                      label: typeof item.label === "string" ? item.label : item.name,
                      ...(typeof item.description === "string"
                        ? { description: item.description }
                        : {}),
                    },
                  ]
                : [],
            )
          : [];
      publish();
    });
  };
  const stop = views.watch({ sessionId }, (event) => {
    if (event.type === "views") {
      generation += 1;
      choices = [];
      readCurrent();
      publish();
      if (views.isConnected(sessionId)) refresh();
    } else if (event.type === "view" && event.id === "subagent.summary") {
      readCurrent();
      publish();
    }
  });
  return () => {
    disposed = true;
    generation += 1;
    stop();
  };
}
