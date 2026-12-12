import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPT_TEMPLATE, type JiraTicketDetail } from "../shared/jira.ts";
import {
  buildPrompt,
  EXTRA_HEADER,
  NO_COMMENTS,
  NO_DESCRIPTION,
  PROMPT_COMMENT_CHARS,
  PROMPT_COMMENTS,
  PROMPT_DESCRIPTION_CHARS,
} from "./start-prompt.ts";

const ticket = (extra: Partial<JiraTicketDetail> = {}): JiraTicketDetail => ({
  key: "WRK-3",
  summary: "Fix login redirect",
  url: "https://example.atlassian.net/browse/WRK-3",
  status: { name: "To Do", category: "new" },
  description: "Users land on a blank page.",
  comments: [{ author: "Ada", created: "2026-12-01T10:00:00.000Z", body: "Seen on Safari." }],
  ...extra,
});

describe("buildPrompt", () => {
  it("fills every placeholder of the default template", () => {
    const prompt = buildPrompt(DEFAULT_PROMPT_TEMPLATE, ticket(), "");
    expect(prompt).toContain("Work on Jira ticket WRK-3: Fix login redirect");
    expect(prompt).toContain("https://example.atlassian.net/browse/WRK-3");
    expect(prompt).toContain("Users land on a blank page.");
    expect(prompt).toContain("- Ada (2026-12-01): Seen on Safari.");
    expect(prompt).toContain("Put WRK-3 in the branch name and in the pull request title.");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain(EXTRA_HEADER);
  });

  it("handles an empty description and no comments", () => {
    const prompt = buildPrompt(
      DEFAULT_PROMPT_TEMPLATE,
      ticket({ description: "  \n", comments: [{ body: " " }] }),
      "",
    );
    expect(prompt).toContain(NO_DESCRIPTION);
    expect(prompt).toContain(NO_COMMENTS);
  });

  it("bounds the description, and keeps the latest comments, each bounded", () => {
    const comments = Array.from({ length: 9 }, (_, index) => ({
      author: `A${index}`,
      body: index === 8 ? "x".repeat(PROMPT_COMMENT_CHARS * 3) : `c${index}`,
    }));
    const prompt = buildPrompt(
      "{{description}}\n{{comments}}",
      ticket({ description: "d".repeat(PROMPT_DESCRIPTION_CHARS * 2), comments }),
      "",
    );
    expect(prompt.match(/d/g)?.length).toBe(PROMPT_DESCRIPTION_CHARS);
    expect(prompt).toContain("[cut: too long]");
    expect(prompt).not.toContain("c3");
    expect(prompt).toContain("c4");
    expect(prompt.match(/^- A/gm)?.length).toBe(PROMPT_COMMENTS);
    expect(prompt.match(/x/g)?.length).toBe(PROMPT_COMMENT_CHARS);
  });

  it("appends your text after a separator", () => {
    const prompt = buildPrompt(DEFAULT_PROMPT_TEMPLATE, ticket(), "  Use the v2 API.\n");
    const [head, tail] = prompt.split("\n\n---\n\n");
    expect(head).toContain("WRK-3");
    expect(tail).toBe(`${EXTRA_HEADER}\nUse the v2 API.`);
  });

  it("does not expand placeholders written in the ticket, and leaves unknown ones", () => {
    const prompt = buildPrompt(
      "{{summary}} | {{ key }} | {{nope}}",
      ticket({ summary: "uses {{key}} and {{url}}" }),
      "",
    );
    expect(prompt).toBe("uses {{key}} and {{url}} | WRK-3 | {{nope}}");
  });
});
