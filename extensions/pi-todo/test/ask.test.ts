// A waiting task as a question: its choices, and answers read from the user's message.
import { describe, expect, it } from "vitest";
import { isViewModel, readView, type AttentionModel } from "#surface";
import { askRef, readAnswers } from "#src/ask";
import { started } from "#test/harness";

const OPTIONS = [
  { label: "8 (Recommended)", description: "What payments uses. Slower to give up on a job." },
  { label: "5" },
];
const limit = {
  key: "limit",
  subject: "Pick the limit",
  status: "waiting" as const,
  message: "How many attempts?",
  options: OPTIONS,
};
type Env = Awaited<ReturnType<typeof started>>;
const item = (env: Env, id = "task:limit") =>
  (readView(env.pi.events, "todo.attention") as AttentionModel).items.find(
    (each) => each.id === id,
  );
const say = (env: Env, text: string, source = "rpc") => env.emit("input", { text, source });

describe("readAnswers", () => {
  it("reads one answer per list item, with its indented lines, and nothing else", () => {
    const message = [
      "- Pick: the limit [todo:limit@12]: 8 (Recommended)",
      "- Keep failed jobs [todo:retention@13]: 30 days",
      "  ",
      "  but payments for good",
      "",
      "Merge #412 [todo:limit@12]: no",
      "- a plain list item",
    ].join("\n");
    expect(readAnswers(message)).toEqual([
      { key: "limit", rev: 12, text: "8 (Recommended)" },
      { key: "retention", rev: 13, text: "30 days\n\nbut payments for good" },
    ]);
  });

  it("takes the last answer to a task, and none without text", () => {
    expect(readAnswers("- a [todo:a@1]: x\n- a [todo:a@1]: y\n- b [todo:b@1]: ")).toEqual([
      { key: "a", rev: 1, text: "y" },
    ]);
  });
});

describe("choices", () => {
  it("go out with the question, change with it, and stay in the history", async () => {
    const env = await started();
    await env.execute({ action: "upsert", tasks: [{ ...limit, multiSelect: true }] });
    expect(isViewModel("attention", readView(env.pi.events, "todo.attention"))).toBe(true);
    const asked = item(env)!.ask!;
    expect(asked).toEqual({ ref: askRef("limit", 1), options: OPTIONS, multiSelect: true });
    expect(await env.text({ action: "list", key: "limit" })).toContain("What payments uses.");

    // A resume keeps them.
    await env.emit("session_start");
    expect(item(env)!.ask).toEqual(asked);

    // A new message is a new question: the old choices do not carry over to it.
    await env.execute({ action: "upsert", tasks: [{ key: "limit", message: "Which host?" }] });
    expect(item(env)!.ask).toEqual({ ref: askRef("limit", 2) });
  });

  it("are refused without a question, off a waiting task, or when they cannot be told apart", async () => {
    const env = await started();
    const write = (extra: object) =>
      env.execute({ action: "upsert", tasks: [{ ...limit, ...extra }] });
    await expect(write({ message: " " })).rejects.toThrow("options need a message");
    await expect(write({ status: "pending" })).rejects.toThrow("only a waiting task takes them");
    await expect(write({ options: [{ label: "5" }, { label: " 5 " }] })).rejects.toThrow(
      "distinct labels",
    );
    await expect(write({ options: Array(5).fill({ label: "x" }) })).rejects.toThrow("at most 4");
    expect((await env.state()).tasks).toEqual([]);
  });
});

describe("answers in the user's message", () => {
  const ask = async () => {
    const env = await started();
    const asked = await env.execute({
      action: "upsert",
      tasks: [
        limit,
        { key: "days", subject: "Retention", status: "waiting", message: "How long?" },
      ],
    });
    env.see(asked);
    return env;
  };
  const statuses = async (env: Env) =>
    Object.fromEntries((await env.state()).tasks.map(({ key, status }) => [key, status]));

  it("move every answered task on as the user, without a second message to the agent", async () => {
    const env = await ask();
    await say(env, "- Limit [todo:limit@1]: 8\n- Days [todo:days@1]: 30 days\n\nThen merge it.");
    expect(await statuses(env)).toEqual({ limit: "pending", days: "pending" });
    const listed = JSON.parse(await env.text({ action: "list", key: "days" }));
    expect(listed.tasks[0].updates.at(-1)).toMatchObject({ message: "30 days", by: "user" });
    expect(item(env)).toBeUndefined();
    // The user's own message is what the agent reads: no `todo:reply` beside it.
    expect(env.pi.sendMessage.mock.calls).toEqual([]);
    // The note tells the agent the list moved.
    expect(await env.sync()).toContain("limit: waiting → pending, by the user");
  });

  it("leave a question that has changed since, or is not asked any more, as it is", async () => {
    const env = await ask();
    await env.execute({ action: "upsert", tasks: [{ key: "limit", message: "Now: 3 or 4?" }] });
    await env.execute({ action: "upsert", tasks: [{ key: "days", status: "in_progress" }] });
    await say(env, "- Limit [todo:limit@1]: 8\n- Days [todo:days@1]: 30 days");
    expect(await statuses(env)).toEqual({ limit: "waiting", days: "in_progress" });
  });

  it("count only from the user", async () => {
    const env = await ask();
    await say(env, "- Limit [todo:limit@1]: 8", "extension");
    expect((await statuses(env)).limit).toBe("waiting");
  });

  it("keep the start of an answer longer than a task message holds", async () => {
    const env = await ask();
    await say(env, `- Limit [todo:limit@1]: ${"x".repeat(5_000)}`);
    expect((await statuses(env)).limit).toBe("pending");
  });
});
