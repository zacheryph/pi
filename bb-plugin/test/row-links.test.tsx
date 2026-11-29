// @vitest-environment jsdom
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Span, WidgetModel, WidgetRow } from "../contract.ts";
import {
  httpsUrl,
  MAX_ROW_LINKS,
  readRowLinks,
  withoutLinkSegment,
  type RowAgent,
} from "../ui/row-links.tsx";
import { plainText, WidgetRows } from "../ui/surface.tsx";

afterEach(cleanup);

const AGENT: RowAgent = { label: "agent a3f2b1c4", state: "running" };
const PR_URL = "https://github.com/acme/web/pull/42";

/** A task row as pi-todo's `todo.widget` builds it: identity, link segment, message; then the fields. */
function linkedRow(fields: Record<string, unknown>, message?: string): WidgetRow {
  const left: Span[] = [
    { text: "auth", bold: true },
    { text: ": Fix the login" },
    { text: " · ", tone: "dim" },
    { text: "agent a3f2b1c4 (running)", tone: "accent" },
    { text: " · ", tone: "dim" },
    { text: "feat/auth (clean)", tone: "muted" },
    { text: " · ", tone: "dim" },
    { text: "PR #42 (checks failing)", tone: "muted" },
    ...(message === undefined ? [] : [{ text: ` — ${message}`, tone: "dim" as const }]),
  ];
  return {
    left,
    right: [[{ text: "▸", tone: "accent", icon: "active" }, " in_progress"]],
    keepRight: true,
    ...fields,
  } as WidgetRow;
}

const FIELDS = {
  agent: { id: "a3f2b1c4", label: "agent a3f2b1c4", state: "running" },
  links: [
    { kind: "worktree", label: "feat/auth", state: "clean" },
    { kind: "pr", label: "PR #42", state: "checks failing", url: PR_URL },
  ],
};

function draw(model: WidgetModel, openUrl?: (url: string) => void) {
  return renderSlot(
    { component: WidgetRows as never },
    { model, ...(openUrl ? { openUrl } : {}) } as never,
    {},
  );
}

describe("reading a row's links", () => {
  it("reads the agent and links, and drops the segment the terminal reads from the text", () => {
    const links = readRowLinks(linkedRow(FIELDS, "Opened the pull request"))!;
    expect(links.agent).toEqual(AGENT);
    expect(links.links).toEqual([
      { kind: "worktree", label: "feat/auth", state: "clean" },
      { kind: "pr", label: "PR #42", state: "checks failing", url: PR_URL },
    ]);
    expect(links.more).toBe(0);
    // The message after the segment stays.
    expect(plainText(links.left)).toBe("auth: Fix the login — Opened the pull request");
    expect(plainText(readRowLinks(linkedRow(FIELDS))!.left)).toBe("auth: Fix the login");
  });

  it("leaves a row without link fields alone", () => {
    expect(readRowLinks({ left: "docs: Write it up" })).toBeUndefined();
    expect(
      readRowLinks({ left: "x", agent: "nope", links: "nope" } as unknown as WidgetRow),
    ).toBeUndefined();
  });

  it("keeps the text when its segment is not the agent's", () => {
    const left: Span[] = [{ text: "auth: Fix" }, { text: " · " }, { text: "someone else (x)" }];
    expect(withoutLinkSegment(left, AGENT)).toBe(left);
    expect(withoutLinkSegment("auth · agent a3f2b1c4 (running)", AGENT)).toBe(
      "auth · agent a3f2b1c4 (running)",
    );
    expect(withoutLinkSegment(left, undefined)).toBe(left);
  });

  it("keeps only https URLs, skips malformed links and counts those left out", () => {
    expect(httpsUrl(PR_URL)).toBe(PR_URL);
    for (const url of ["http://example.com/pr/1", "javascript:alert(1)", "not a url", 42])
      expect(httpsUrl(url)).toBeUndefined();
    const many = Array.from({ length: MAX_ROW_LINKS + 2 }, (_, index) => ({
      kind: "pr",
      label: `PR #${index}`,
      url: index === 0 ? "http://example.com/pr/0" : `https://example.com/pr/${index}`,
    }));
    const links = readRowLinks(
      linkedRow({
        agent: FIELDS.agent,
        links: [{ kind: "pr" }, { label: "no kind" }, null, ...many],
        moreLinks: 3,
      }),
    )!;
    expect(links.links).toHaveLength(MAX_ROW_LINKS);
    expect(links.links[0]).toEqual({ kind: "pr", label: "PR #0" });
    expect(links.links[1]!.url).toBe("https://example.com/pr/1");
    // Three the producer left out, two beyond what a row's line names.
    expect(links.more).toBe(5);
    for (const moreLinks of [-1, 1.5, "2"])
      expect(readRowLinks(linkedRow({ ...FIELDS, moreLinks }))!.more).toBe(0);
  });
});

describe("drawing a row's links", () => {
  it("draws the agent, the worktree and the pull request on a line under the row's text", async () => {
    const openUrl = vi.fn();
    const slot = draw(
      { title: "Todos", rows: [linkedRow(FIELDS, "Opened it"), { left: "docs: Write it up" }] },
      openUrl,
    );
    const [linked, plain] = Array.from(
      (await slot.findByRole("list", { name: "Todos" })).querySelectorAll(":scope > li"),
    );
    // The text column holds the task and its message, with the segment gone.
    expect(linked!.children[1]!.textContent).toBe("auth: Fix the login — Opened it");
    expect(linked!.children[1]!.getAttribute("title")).toBe("auth: Fix the login — Opened it");
    const line = linked!.querySelector('[aria-label="Links"]')!;
    // Under the row's text: the line is its own flex line, inset by the state icon's column.
    expect(line.className).toContain("basis-full");
    expect(line.className).toContain("pl-5");
    expect(linked!.className).toContain("flex-wrap");
    // Too narrow for one line, its items wrap rather than truncate to nothing.
    expect(line.className).toContain("flex-wrap");
    expect(line.textContent).toBe("agent a3f2b1c4·runningfeat/auth·cleanPR #42·checks failing");
    const items = Array.from(line.querySelectorAll("[data-link-kind]"));
    expect(
      items.map((item) => item.querySelector("[data-icon]")?.getAttribute("data-icon")),
    ).toEqual(["Bot", "FolderGit", "GitPullRequest"]);
    expect(items[0]!.getAttribute("title")).toBe("agent a3f2b1c4 · running");
    expect(slot.getByText("running").className).toContain("text-primary");
    expect(slot.getByText("checks failing").className).toContain("text-destructive");
    expect(slot.getByText("clean").className).toContain("text-muted-foreground");
    // Only the pull request, which has a URL, is a link.
    expect(slot.getAllByRole("button").map((button) => button.textContent)).toEqual(["PR #42"]);
    fireEvent.click(slot.getByRole("button", { name: "PR #42" }));
    expect(openUrl).toHaveBeenCalledWith(PR_URL);
    // Every text truncates within the line.
    for (const text of ["agent a3f2b1c4", "feat/auth", "clean", "PR #42"])
      expect(slot.getByText(text).className).toContain("truncate");
    expect(plain!.querySelector('[aria-label="Links"]')).toBeNull();
    expect(plain!.className).not.toContain("flex-wrap");
  });

  it("draws a kind it does not know as a plain label or link, and counts the rest", async () => {
    const openUrl = vi.fn();
    const slot = draw(
      {
        title: "Todos",
        rows: [
          linkedRow({
            agent: { id: "a1", label: "agent a3f2b1c4", state: "failed: tests" },
            links: [
              {
                kind: "ci-run",
                label: "build 981",
                state: "passed",
                url: "https://ci.example/981",
              },
              { kind: "ticket", label: "WEB-12" },
              { kind: "pr", label: "PR #7", url: "http://example.com/7" },
            ],
            moreLinks: 2,
          }),
        ],
      },
      openUrl,
    );
    const line = await slot.findByLabelText("Links");
    const icons = Array.from(line.querySelectorAll("[data-icon]")).map((icon) =>
      icon.getAttribute("data-icon"),
    );
    // Only bb's icons for kinds it knows: the agent and the pull request.
    expect(icons).toEqual(["Bot", "GitPullRequest"]);
    expect(slot.getByText("failed: tests").className).toContain("text-destructive");
    expect(slot.getByText("WEB-12").tagName).toBe("SPAN");
    // An http URL is not opened: the label stays plain.
    expect(slot.getByText("PR #7").tagName).toBe("SPAN");
    fireEvent.click(slot.getByRole("button", { name: "build 981" }));
    expect(openUrl).toHaveBeenCalledWith("https://ci.example/981");
    expect(line.lastElementChild?.textContent).toBe("+2");
  });

  it("draws links as plain labels where bb cannot open them", async () => {
    const slot = draw({ title: "Todos", rows: [linkedRow(FIELDS)] });
    expect((await slot.findByLabelText("Links")).textContent).toContain("PR #42");
    expect(slot.queryByRole("button")).toBeNull();
  });
});
