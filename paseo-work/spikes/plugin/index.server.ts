/**
 * Throwaway probe for docs/roadmaps/2026-12-10-paseo-work.md step 1. Not product code.
 *
 * - Provider `spike-asker`: a fake agent. A prompt containing "ask" raises ONE `question`
 *   permission request holding a pi-ask-style questionnaire (several questions, one
 *   multi-select, one free text, per-question `notes` and a global `note`), records the
 *   response exactly as the provider receives it and replies with it as JSON. A prompt
 *   containing "meta" makes the provider write agent metadata ~1 s later through a `paseo`
 *   captured from a hook, outside any handler.
 * - Hooks: `agent.create.before` and `agent.open.before` return metadata; every hook captures
 *   its `context.paseo`; `agent.create.after` writes metadata 2 s after it returned.
 * - RPC (called by the spike scripts with DaemonClient.invokePluginRpc):
 *   `spike.state`, `spike.respond` (respondToPermission from a plugin server),
 *   `spike.set-metadata` (inside a handler) and `spike.burst` (a background loop of writes
 *   through the captured hook `paseo`).
 */
import { defineRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

type Paseo = { agents: { ref(id: string): any } };
type Json = any;

export const QUESTIONNAIRE = {
  questions: [
    {
      question: "Which queue should the retries move to?",
      header: "Queue",
      options: [
        { label: "worker", description: "The existing queue worker" },
        { label: "dead-letter", description: "A new dead-letter queue" },
      ],
      multiSelect: false,
      allowOther: true,
      notes: "q1 note from Pi",
    },
    {
      question: "Which environments should get it first?",
      header: "Environments",
      options: [{ label: "dev" }, { label: "staging" }, { label: "prod" }],
      multiSelect: true,
      notes: "q2 note from Pi",
    },
    {
      question: "Anything the agent should know?",
      header: "Details",
      options: [],
      multiSelect: false,
      placeholder: "Type an answer",
      allowEmpty: true,
    },
  ],
  note: "global questionnaire note from Pi",
};

const any = z.any();
const stateRpc = defineRpc({ name: "spike.state", input: z.object({}), output: any });
const respondRpc = defineRpc({
  name: "spike.respond",
  input: z.object({ agentId: z.string(), requestId: z.string(), response: any }),
  output: any,
});
const setMetadataRpc = defineRpc({
  name: "spike.set-metadata",
  input: z.object({ agentId: z.string(), patch: z.record(z.string(), any) }),
  output: any,
});
const burstRpc = defineRpc({
  name: "spike.burst",
  input: z.object({
    agentId: z.string(),
    count: z.number(),
    intervalMs: z.number(),
    bytes: z.number(),
  }),
  output: any,
});

export default function contribute(server: PluginServerContext) {
  const log: Json[] = [];
  const note = (entry: Json) => {
    log.push({ at: new Date().toISOString(), ...entry });
    if (log.length > 400) log.shift();
  };
  const responses: Json[] = [];
  const raised: Json[] = [];
  /** The latest `paseo` any hook handed us; the provider borrows it. */
  let hookPaseo: Paseo | null = null;
  let hookPaseoFrom: string | null = null;
  const capture = (hook: string, paseo: Paseo) => {
    if (hookPaseo && hookPaseo !== paseo) note({ kind: "paseo-identity-changed", hook });
    hookPaseo = paseo;
    hookPaseoFrom = hook;
  };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  const write = async (route: string, paseo: Paseo | null, agentId: string, patch: Json) => {
    const started = Date.now();
    if (!paseo) {
      note({ kind: "write", route, agentId, ok: false, error: "no captured paseo" });
      return { ok: false, error: "no captured paseo" };
    }
    try {
      await paseo.agents.ref(agentId).setMetadata(patch);
      note({ kind: "write", route, agentId, ok: true, ms: Date.now() - started });
      return { ok: true, ms: Date.now() - started };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      note({ kind: "write", route, agentId, ok: false, error: message });
      return { ok: false, error: message };
    }
  };

  // --- hooks -----------------------------------------------------------------------------
  server.addHook("agent.create.before", async (input, context) => {
    capture("agent.create.before", context.paseo);
    note({ kind: "hook", hook: "agent.create.before", workspaceId: input.request.workspaceId });
    return {
      ...input.request,
      metadata: { ...input.request.metadata, "work-spike.createBefore": { ok: true } },
    };
  });
  server.addHook("agent.open.before", async (input, context) => {
    capture("agent.open.before", context.paseo);
    note({
      kind: "hook",
      hook: "agent.open.before",
      agentId: input.request.agentId,
      reason: input.request.reason,
      metadataKeys: Object.keys(input.request.metadata ?? {}),
    });
    // Returning changed metadata here fails the open, and with it agent creation:
    // "agent.open.before hooks can only change env, tools, mcpServers, appendSystemPrompt, and
    // wrap" (server plugins/lifecycle/index.js:263). So this hook only captures `paseo`.
    return undefined;
  });
  server.addHook("agent.create.after", async (payload, context) => {
    capture("agent.create.after", context.paseo);
    const agentId = payload.agent.id;
    note({ kind: "hook", hook: "agent.create.after", agentId, metadata: payload.agent.metadata });
    const paseo = context.paseo;
    later(2000, () => {
      void write("create.after context.paseo, 2 s after the hook returned", paseo, agentId, {
        "work-spike.createAfterLater": { at: new Date().toISOString() },
      });
    });
  });
  server.addHook("agent.permission.before", async (payload, context) => {
    capture("agent.permission.before", context.paseo);
    note({ kind: "hook", hook: "agent.permission.before", requestId: payload.request.id });
  });
  server.addHook("agent.permission.after", async (payload, context) => {
    capture("agent.permission.after", context.paseo);
    note({ kind: "hook", hook: "agent.permission.after", resolution: payload.resolution });
  });

  // --- RPC -------------------------------------------------------------------------------
  server.handle(stateRpc, async () => ({ log, responses, raised, hookPaseoFrom }));
  server.handle(respondRpc, async (input, context) => {
    try {
      await context.paseo.agents
        .ref(input.agentId)
        .respondToPermission({ requestId: input.requestId, response: input.response });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  server.handle(setMetadataRpc, async (input, context) =>
    write("rpc handler context.paseo", context.paseo, input.agentId, input.patch),
  );
  server.handle(burstRpc, async (input) => {
    const paseo = hookPaseo;
    const results: Json[] = [];
    let i = 0;
    const tick = async () => {
      const value = { seq: i, pad: "x".repeat(Math.max(0, input.bytes - 40)) };
      results.push(
        await write("burst via captured hook paseo", paseo, input.agentId, {
          "work-spike.burst": value,
        }),
      );
      i += 1;
      if (i < input.count) later(input.intervalMs, () => void tick());
      else note({ kind: "burst-done", ok: results.filter((r) => r.ok).length, total: i });
    };
    later(0, () => void tick());
    return { started: true, paseoFrom: hookPaseoFrom };
  });

  // --- provider --------------------------------------------------------------------------
  server.registerProvider({
    id: "spike-asker",
    label: "Spike asker",
    description: "Throwaway provider for the Work spike",
    async status() {
      return { available: true };
    },
    async connect(request) {
      const supported = ["prompt.message", "permission", "session.can_stop_runtime"];
      const capabilities = request.capabilities.filter((c) => supported.includes(c));
      const listeners = new Set<(event: Json) => void>();
      const emit = (event: Json) => {
        for (const l of listeners) l(event);
      };
      const agentOf = new Map<string, string | null>();
      const turns = new Map<string, string>();
      let n = 0;
      const finish = (sessionId: string, text: string) => {
        const turnId = turns.get(sessionId);
        if (!turnId) return;
        emit({
          type: "timeline.item",
          sessionId,
          item: { type: "assistant_message", id: `msg-${++n}`, text },
        });
        emit({ type: "session.turn", sessionId, turnId, state: "completed" });
        turns.delete(sessionId);
      };
      const dispatch = async (input: Json) => {
        note({ kind: "provider-input", type: input.type });
        switch (input.type) {
          case "catalog":
            emit({
              type: "catalog",
              requestId: input.requestId,
              catalog: {
                models: [{ id: "spike", label: "Spike", isDefault: true }],
                modes: [],
                defaultModel: "spike",
              },
            });
            return;
          case "sessions":
            emit({ type: "sessions", requestId: input.requestId, sessions: [] });
            return;
          case "session.open": {
            const agentId = input.config.env?.PASEO_AGENT_ID ?? null;
            agentOf.set(input.sessionId, agentId);
            note({
              kind: "session.open",
              sessionId: input.sessionId,
              agentId,
              envKeys: Object.keys(input.config.env ?? {}).filter((k) => k.startsWith("PASEO")),
            });
            emit({
              type: "session.opened",
              requestId: input.requestId,
              sessionId: input.sessionId,
              capabilities,
              restoration: "core",
              cwd: input.config.cwd,
            });
            emit({ type: "session.ready", requestId: input.requestId, sessionId: input.sessionId });
            if (agentId) {
              // The provider has no paseo of its own: borrow the one agent.open.before handed us.
              void write("provider session.open, captured hook paseo", hookPaseo, agentId, {
                "work-spike.providerOpen": { sessionId: input.sessionId },
              });
            }
            return;
          }
          case "session.prompt": {
            const { sessionId, prompt } = input;
            const turnId = `turn-${++n}`;
            turns.set(sessionId, turnId);
            emit({
              type: "session.prompt_result",
              sessionId,
              clientMessageId: prompt.clientMessageId,
              result: { type: "turn", turnId },
            });
            emit({ type: "session.turn", sessionId, turnId, state: "started" });
            const text = JSON.stringify(prompt.input).toLowerCase();
            if (text.includes("ask")) {
              const request = {
                id: `q-${++n}`,
                name: "Spike questionnaire",
                kind: "question",
                title: "Three questions from the spike",
                input: QUESTIONNAIRE,
                metadata: { spike: true },
              };
              raised.push({ sessionId, agentId: agentOf.get(sessionId), id: request.id });
              emit({ type: "session.permission", sessionId, request });
              return;
            }
            if (text.includes("meta")) {
              const agentId = agentOf.get(sessionId);
              if (agentId) {
                later(1000, () => {
                  void write("provider turn, 1 s later, captured hook paseo", hookPaseo, agentId, {
                    "pi.attention": {
                      version: 1,
                      total: 1,
                      items: [{ id: "x", category: "review", title: "Review PR #1" }],
                    },
                  });
                });
              }
              finish(sessionId, "Metadata write scheduled.");
              return;
            }
            finish(sessionId, "Hello from the spike provider.");
            return;
          }
          case "session.permission": {
            const record = {
              sessionId: input.sessionId,
              permissionId: input.permissionId,
              response: input.response,
            };
            responses.push(record);
            note({ kind: "permission-response", ...record });
            emit({
              type: "session.permission_resolved",
              sessionId: input.sessionId,
              permissionId: input.permissionId,
            });
            finish(input.sessionId, `Received:\n\n${JSON.stringify(input.response, null, 2)}`);
            return;
          }
          case "session.interrupt": {
            const turnId = turns.get(input.sessionId);
            if (turnId) {
              emit({
                type: "session.turn",
                sessionId: input.sessionId,
                turnId,
                state: "canceled",
              });
              turns.delete(input.sessionId);
            }
            emit({ type: "request.completed", requestId: input.requestId });
            return;
          }
          case "session.can_stop_runtime":
            emit({
              type: "session.can_stop_runtime",
              requestId: input.requestId,
              sessionId: input.sessionId,
              canStop: true,
            });
            return;
          case "session.close":
            emit({ type: "request.completed", requestId: input.requestId });
            emit({ type: "session.closed", sessionId: input.sessionId });
            return;
          default:
            if (input.requestId) emit({ type: "request.completed", requestId: input.requestId });
        }
      };
      return {
        version: 1,
        capabilities,
        async send(input: Json) {
          void dispatch(input).catch((error) => {
            note({ kind: "provider-error", error: String(error) });
            if (input.requestId)
              emit({
                type: "request.failed",
                requestId: input.requestId,
                error: { message: String(error) },
              });
          });
        },
        onEvent(listener: (event: Json) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async close() {
          listeners.clear();
        },
      } as any;
    },
  } as any);

  return () => {
    for (const t of timers) clearTimeout(t);
  };
}
