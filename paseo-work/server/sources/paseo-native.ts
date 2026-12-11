/**
 * Rows from Paseo's own signals, for every provider's agents:
 *
 * - each pending permission request of an agent: a `question` request becomes a question row
 *   with its `input.questions`; any other kind becomes a permission row with its actions. A
 *   waiting request does not set the agent's `requiresAttention` (the step 1 spike found
 *   that), so `pendingPermissions` is the only lasting signal of a question;
 * - an agent with `requiresAttention` and `attentionReason: "error"`: an error row.
 *
 * It answers through `paseo.agents.ref(id).respondToPermission`. Answers to a question go back
 * as `updatedInput`, the request's own input plus `answers` keyed by header, as Paseo's chat
 * sends them, and `notes` and `note` when given, which Paseo passes through untouched.
 */
import type { PaseoAgentPermissionResponse } from "@getpaseo/client";

import type { WorkQuestion, WorkResponse, WorkRow } from "../../shared/rows.ts";
import type { AgentFeed, WorkAgent, WorkPermissionRequest } from "../agents.ts";
import { errorText, refused, type AttentionSource } from "./types.ts";

export const PASEO_SOURCE = "paseo";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const time = (value: string | null | undefined): number | undefined => {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** A question request's questions, or null when its input holds none Work can show. */
export function readQuestions(input: unknown): WorkQuestion[] | null {
  if (!isRecord(input) || !Array.isArray(input.questions) || !input.questions.length) return null;
  const questions: WorkQuestion[] = [];
  for (const raw of input.questions) {
    if (!isRecord(raw) || typeof raw.question !== "string") return null;
    const options: WorkQuestion["options"] = [];
    for (const option of Array.isArray(raw.options) ? raw.options : []) {
      if (!isRecord(option) || typeof option.label !== "string") continue;
      options.push({
        label: option.label,
        ...(typeof option.description === "string" && option.description
          ? { description: option.description }
          : {}),
      });
    }
    questions.push({
      question: raw.question,
      header: typeof raw.header === "string" && raw.header ? raw.header : raw.question,
      options,
      multiSelect: raw.multiSelect === true,
    });
  }
  return questions;
}

export const permissionKey = (agentId: string, requestId: string) =>
  `${agentId}/permission/${requestId}`;
export const errorKey = (agentId: string) => `${agentId}/error`;

/**
 * One agent's rows. `since(key, fallback)` says when a row was first seen; Paseo's requests
 * carry no time of their own.
 */
export function nativeRows(
  agent: WorkAgent,
  since: (key: string, fallback: number) => number,
): WorkRow[] {
  const rows: WorkRow[] = [];
  const workspaceId = agent.workspaceId ?? "";
  const updated = time(agent.updatedAt) ?? Date.now();
  for (const request of agent.pendingPermissions ?? []) {
    const key = permissionKey(agent.id, request.id);
    const questions = request.kind === "question" ? readQuestions(request.input) : null;
    const base = {
      key,
      agentId: agent.id,
      workspaceId,
      source: PASEO_SOURCE,
      since: since(key, updated),
      blocking: true,
      requestId: request.id,
      capabilities: ["answer" as const],
      ...(request.description ? { reason: request.description } : {}),
    };
    if (questions) {
      rows.push({
        ...base,
        kind: "question",
        title:
          request.title ??
          (questions.length === 1 ? questions[0]!.question : `${questions.length} questions`),
        questions,
      });
    } else {
      rows.push({
        ...base,
        kind: "permission",
        title: request.title ?? request.name,
        actions: (request.actions ?? []).map((action) => ({
          id: action.id,
          label: action.label,
          behavior: action.behavior,
          ...(action.variant ? { variant: action.variant } : {}),
        })),
      });
    }
  }
  if (agent.requiresAttention && agent.attentionReason === "error") {
    const key = errorKey(agent.id);
    rows.push({
      key,
      agentId: agent.id,
      workspaceId,
      source: PASEO_SOURCE,
      kind: "error",
      title: "Stopped on an error",
      ...(agent.lastError ? { reason: agent.lastError } : {}),
      since: time(agent.attentionTimestamp) ?? since(key, updated),
      blocking: false,
      capabilities: [],
    });
  }
  return rows;
}

/** What Paseo sends the provider for `response` to `request`, or a refusal. */
export function permissionResponse(
  row: WorkRow,
  request: WorkPermissionRequest,
  response: WorkResponse,
): PaseoAgentPermissionResponse | string {
  if (response.type === "answers") {
    if (row.kind !== "question") return "Only a question takes answers.";
    const notes = Object.fromEntries(
      Object.entries(response.notes ?? {}).filter(([, text]) => text.trim()),
    );
    const note = response.note?.trim();
    return {
      behavior: "allow",
      updatedInput: {
        ...request.input,
        answers: response.answers,
        ...(Object.keys(notes).length ? { notes } : {}),
        ...(note ? { note } : {}),
      },
    };
  }
  if (response.actionId !== undefined) {
    const action = request.actions?.find((each) => each.id === response.actionId);
    if (!action) return `The request has no action ${response.actionId}.`;
    if (action.behavior !== response.behavior)
      return `${action.label} does not ${response.behavior}.`;
  }
  const selected = response.actionId === undefined ? {} : { selectedActionId: response.actionId };
  return response.behavior === "allow"
    ? { behavior: "allow", ...selected }
    : {
        behavior: "deny",
        ...selected,
        ...(response.message ? { message: response.message } : {}),
      };
}

export function paseoNativeSource(
  feed: AgentFeed,
  options: { now?: () => number } = {},
): AttentionSource {
  const now = options.now ?? Date.now;
  /** When each row was first seen, so a request keeps its age across updates. */
  const firstSeen = new Map<string, number>();
  const rows = (): WorkRow[] => {
    const seen = new Set<string>();
    const since = (key: string, fallback: number) => {
      seen.add(key);
      let at = firstSeen.get(key);
      if (at === undefined) {
        at = Math.min(fallback, now());
        firstSeen.set(key, at);
      }
      return at;
    };
    const all = [...feed.agents().values()].flatMap((agent) => nativeRows(agent, since));
    for (const key of firstSeen.keys()) if (!seen.has(key)) firstSeen.delete(key);
    return all;
  };
  return {
    id: PASEO_SOURCE,
    capabilities: ["answer"],
    watch(listener) {
      listener(rows());
      return feed.listen(() => listener(rows()));
    },
    async answer(row, response) {
      const paseo = feed.paseo();
      if (!paseo) return refused("unavailable", "Work is not connected to Paseo.");
      const request = feed
        .agents()
        .get(row.agentId)
        ?.pendingPermissions?.find((each) => each.id === row.requestId);
      if (!request) return refused("gone", "The agent is no longer waiting on this.");
      const sent = permissionResponse(row, request, response);
      if (typeof sent === "string") return refused("invalid", sent);
      try {
        await paseo.agents
          .ref(row.agentId)
          .respondToPermission({ requestId: request.id, response: sent });
        return { ok: true };
      } catch (error) {
        return refused("failed", errorText(error));
      }
    },
  };
}
