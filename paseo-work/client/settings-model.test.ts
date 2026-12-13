import { describe, expect, it } from "vitest";

import { DEFAULT_JIRA_SETTINGS } from "../shared/jira.ts";
import {
  changedElsewhere,
  draftOf,
  escapeBreaks,
  settingsOf,
  unescapeBreaks,
} from "./settings-model.ts";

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

describe("a template in a one-line box", () => {
  it("keeps its line breaks and backslashes through editing", () => {
    const template = "Work on {{key}}\n\nUse C:\\temp and a literal \\n\r\nDone";
    const shown = escapeBreaks(template);
    expect(shown).not.toContain("\n");
    expect(shown).toBe("Work on {{key}}\\n\\nUse C:\\\\temp and a literal \\\\n\\nDone");
    expect(unescapeBreaks(shown)).toBe(template.replace("\r\n", "\n"));
  });

  it("saves the default template with its breaks, and a typed \\n as a break", () => {
    const base = draftOf(DEFAULT_JIRA_SETTINGS);
    expect(base.promptTemplate).not.toContain("\n");
    expect(settingsOf({ ...base, promptTemplate: "Fix {{key}}\\nThen stop" }, true)).toMatchObject({
      ok: true,
      values: { promptTemplate: "Fix {{key}}\nThen stop" },
    });
  });
});

describe("a draft whose settings changed elsewhere", () => {
  it("is stale only when something was typed and the revision moved on", () => {
    expect(changedElsewhere("r1", "r2", true)).toBe(true);
    expect(changedElsewhere("r1", "r2", false)).toBe(false);
    expect(changedElsewhere("r1", "r1", true)).toBe(false);
    expect(changedElsewhere(null, "r1", true)).toBe(false);
  });
});
