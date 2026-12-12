import { describe, expect, it } from "vitest";

import { DEFAULT_JIRA_SETTINGS } from "../shared/jira.ts";
import { draftOf, settingsOf } from "./settings-model.ts";

describe("the settings draft", () => {
  it("round-trips the defaults", () => {
    expect(settingsOf(draftOf(DEFAULT_JIRA_SETTINGS), true)).toEqual({
      ok: true,
      values: DEFAULT_JIRA_SETTINGS,
    });
  });

  it("reads keys separated by commas or spaces, and the minutes", () => {
    const draft = {
      ...draftOf(DEFAULT_JIRA_SETTINGS),
      projectKeys: "WRK, abc  D_1",
      refreshMinutes: " 15 ",
    };
    expect(settingsOf(draft, false)).toMatchObject({
      ok: true,
      values: { enabled: false, projectKeys: ["WRK", "abc", "D_1"], refreshMinutes: 15 },
    });
  });

  it("says what is wrong", () => {
    const base = draftOf(DEFAULT_JIRA_SETTINGS);
    expect(settingsOf({ ...base, refreshMinutes: "soon" }, true)).toEqual({
      ok: false,
      error: "Refresh minutes is a whole number from 1 to 120.",
    });
    expect(settingsOf({ ...base, projectKeys: "WRK;DROP" }, true)).toMatchObject({ ok: false });
    expect(settingsOf({ ...base, promptTemplate: "{{nope}}" }, true)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Unknown placeholders"),
    });
  });
});
