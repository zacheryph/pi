/** The private Paseo bridge hands an agent model to its physical model without clearing pi-subagent's profile. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { PiChannel } from "../../paseo-pi/server/channel.ts";
import { defineScenario, session } from "#test/support/session";

const EXTENSION = resolve(import.meta.dirname, "../../paseo-pi/pi/index.ts");
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

it("answers first as dig, hands off once, and never reapplies dig after a native profile switch or resume", async () => {
  const channel = new PiChannel({ onHello: () => {} });
  cleanups.push(() => channel.close());
  let checkedFirstResponse = false;
  const assistResponse = (messages: readonly { role: string; content: unknown }[]) => {
    const prompt = getCurrentSystemPrompt(messages as Parameters<typeof getCurrentSystemPrompt>[0]);
    expect(prompt).toContain("ASSIST_RESPONSE_MARKER");
    expect(prompt).not.toContain("DIG_FIRST_RESPONSE_MARKER");
    return "Assist.";
  };
  const scenario = defineScenario({
    replies: [
      [
        (messages) => {
          expect(JSON.stringify(messages.filter((m) => m.role === "system"))).toContain(
            "DIG_FIRST_RESPONSE_MARKER",
          );
          checkedFirstResponse = true;
          return "First.";
        },
      ],
      ["Second."],
    ],
    prompts: { "Assist now": [assistResponse], "Still assist": [assistResponse] },
  });
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: (api) => {
      const agents = join(process.env.PI_CODING_AGENT_DIR!, "agents");
      mkdirSync(agents, { recursive: true });
      for (const [name, marker] of [
        ["dig", "DIG_FIRST_RESPONSE_MARKER"],
        ["assist", "ASSIST_RESPONSE_MARKER"],
      ]) {
        writeFileSync(
          join(agents, `${name}.md`),
          `---\nname: ${name}\ndescription: test profile\ntools: read\n---\n${marker}`,
        );
      }
      for (const [name, value] of Object.entries(channel.env)) {
        cleanups.push(() => delete process.env[name]);
        process.env[name] = value;
      }
      return scenario(api);
    },
  });
  const model = pi.session.modelRuntime.getModel("agent", "dig");
  expect(model).toBeDefined();
  await pi.session.setModel(model!);
  pi.session.setThinkingLevel("high");
  const initialTools = pi.session.getActiveToolNames();
  await pi.prompt("Investigate first");
  expect(checkedFirstResponse).toBe(true);
  expect(pi.session.model).toMatchObject({ provider: "pi-scripted", id: "scripted-model" });
  // The scripted physical model is non-reasoning: preserve its effective clamped level.
  expect(pi.session.thinkingLevel).toBe("off");
  expect(pi.session.getActiveToolNames()).toEqual(initialTools);
  const profileEntries = () => pi.entries("agent:profile");
  expect(profileEntries()).toHaveLength(1);

  await pi.prompt("Investigate again");
  expect(profileEntries()).toHaveLength(1);
  // The native Profile control runs this exact switch path, including compaction.
  await pi.prompt("/subagent:switch assist");
  expect(profileEntries().at(-1)).toMatchObject({ data: { profile: { name: "assist" } } });
  pi.session.setActiveToolsByName(["read", "grep"]);
  await pi.prompt("Assist now");
  expect(pi.session.model).toMatchObject({ provider: "pi-scripted", id: "scripted-model" });
  await pi.resume();
  await pi.prompt("Still assist");
  // Reloaded extensions can activate their own tools; profile defaults must not replace
  // the user's grep with dig/assist's read + mandatory subagent tools.
  expect(pi.session.getActiveToolNames()).toContain("grep");
  expect(pi.session.getActiveToolNames()).not.toContain("subagent_start");
  expect(profileEntries()).toHaveLength(2);
  expect(pi.extensionErrors).toEqual([]);
});
