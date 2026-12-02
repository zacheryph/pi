/**
 * Turns the forked core's stream events (what Paseo's daemon consumed from its
 * built-in Pi provider) into the plugin SDK's provider events, for one
 * session: the inverse of the daemon's own `PluginAgentSession`.
 *
 * Paseo reads an assistant message or a reasoning block as a growing snapshot
 * under one timeline id, so the mapper accumulates the core's text chunks and
 * sends the whole text so far each time.
 */
import { randomUUID } from "node:crypto";
import type {
  ProviderEvent,
  ProviderPermissionRequest,
  ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEvent, AgentTimelineItem } from "./agent-types.js";

/** A JSON copy of `value`: what survives `JSON.stringify`, with `undefined` as `null`. */
export function toJson<T = unknown>(value: unknown): T {
  const encoded = JSON.stringify(value);
  return (encoded === undefined ? null : JSON.parse(encoded)) as T;
}

/** The parts of a session's state the provider reports in `session.config`. */
export interface SessionConfigState {
  model?: string;
  thinkingOption?: string;
}

export class SessionEventMapper {
  private readonly assistantText = new Map<string, string>();
  private reasoning: { id: string; text: string } | null = null;
  private compactionId: string | null = null;
  private currentTurnId: string | null = null;
  private readonly config: SessionConfigState;

  constructor(
    private readonly sessionId: string,
    config: SessionConfigState = {},
  ) {
    this.config = { ...config };
  }

  /** The `session.config` event for the session's current model and thinking option. */
  configEvent(): ProviderEvent {
    return {
      type: "session.config",
      sessionId: this.sessionId,
      config: {
        ...(this.config.model ? { model: this.config.model } : {}),
        ...(this.config.thinkingOption ? { thinkingOption: this.config.thinkingOption } : {}),
        models: [],
        modes: [],
        thinkingOptions: [],
      },
    };
  }

  /** The provider events for one live event. */
  map(event: AgentStreamEvent): ProviderEvent[] {
    const sessionId = this.sessionId;
    switch (event.type) {
      case "turn_started": {
        const turnId = event.turnId ?? randomUUID();
        this.currentTurnId = turnId;
        return [{ type: "session.turn", sessionId, turnId, state: "started" }];
      }
      case "turn_completed": {
        const turnId = this.endTurn(event.turnId);
        if (!turnId) return [];
        return [
          ...(event.usage
            ? [{ type: "session.usage" as const, sessionId, turnId, usage: event.usage }]
            : []),
          {
            type: "session.turn",
            sessionId,
            turnId,
            state: "completed",
            ...(event.metrics?.length ? { metrics: event.metrics } : {}),
          },
        ];
      }
      case "turn_failed": {
        const error = {
          message: event.error,
          ...(event.code ? { code: event.code } : {}),
          ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
        };
        const turnId = this.endTurn(event.turnId);
        if (!turnId) {
          return [
            this.timelineEvent({
              type: "error",
              id: `error:${randomUUID()}`,
              message: event.error,
            }),
          ];
        }
        return [{ type: "session.turn", sessionId, turnId, state: "failed", error }];
      }
      case "turn_canceled": {
        const turnId = this.endTurn(event.turnId);
        if (!turnId) return [];
        return [
          {
            type: "session.turn",
            sessionId,
            turnId,
            state: "canceled",
            error: { message: event.reason },
          },
        ];
      }
      case "usage_updated":
        return [
          {
            type: "session.usage",
            sessionId,
            ...(event.turnId ? { turnId: event.turnId } : {}),
            usage: event.usage,
          },
        ];
      case "timeline": {
        const item = this.timelineItem(event.item);
        return item ? [this.timelineEvent(item, event.timestamp)] : [];
      }
      case "permission_requested": {
        const { provider: _provider, ...request } = event.request;
        return [
          {
            type: "session.permission",
            sessionId,
            request: toJson<ProviderPermissionRequest>(request),
          },
        ];
      }
      case "permission_resolved":
        return [{ type: "session.permission_resolved", sessionId, permissionId: event.requestId }];
      case "model_changed":
        this.config.model = event.runtimeInfo.model ?? undefined;
        this.config.thinkingOption = event.runtimeInfo.thinkingOptionId ?? undefined;
        return [this.configEvent()];
      case "thinking_option_changed":
        this.config.thinkingOption = event.thinkingOptionId ?? undefined;
        return [this.configEvent()];
      // Pi's own session start, and session metrics (which need `session.metrics`, part of
      // reaching parity), have no provider event yet.
      case "thread_started":
      case "session_metrics_updated":
        return [];
    }
  }

  /** The provider events that replay one history event: its timeline rows only. */
  mapHistory(event: AgentStreamEvent): ProviderEvent[] {
    if (event.type !== "timeline") return [];
    return this.map(event);
  }

  private endTurn(turnId: string | undefined): string | null {
    const ended = turnId ?? this.currentTurnId;
    if (ended === this.currentTurnId) this.currentTurnId = null;
    this.endReasoning();
    // A finished turn's messages take no more text, so their snapshots can go.
    this.assistantText.clear();
    return ended;
  }

  private endReasoning(): void {
    this.reasoning = null;
  }

  private timelineEvent(item: ProviderTimelineItem, timestamp?: string): ProviderEvent {
    return {
      type: "timeline.item",
      sessionId: this.sessionId,
      item,
      ...(timestamp ? { timestamp } : {}),
    };
  }

  private timelineItem(item: AgentTimelineItem): ProviderTimelineItem | null {
    if (item.type !== "reasoning") this.endReasoning();
    switch (item.type) {
      case "assistant_message": {
        const messageId = item.messageId ?? randomUUID();
        const text = (this.assistantText.get(messageId) ?? "") + item.text;
        this.assistantText.set(messageId, text);
        return { type: "assistant_message", id: `assistant:${messageId}`, text, messageId };
      }
      case "reasoning": {
        this.reasoning ??= { id: `reasoning:${randomUUID()}`, text: "" };
        this.reasoning.text += item.text;
        return { type: "reasoning", id: this.reasoning.id, text: this.reasoning.text };
      }
      case "user_message":
        return {
          type: "user_message",
          id: `user:${item.messageId ?? item.clientMessageId ?? randomUUID()}`,
          text: item.text,
          ...(item.messageId ? { messageId: item.messageId } : {}),
          ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
        };
      case "tool_call": {
        const base = {
          type: "tool_call" as const,
          id: `tool:${item.callId}`,
          callId: item.callId,
          name: item.name,
          detail: toJson<Extract<ProviderTimelineItem, { type: "tool_call" }>["detail"]>(
            item.detail,
          ),
          ...(item.metadata ? { metadata: toJson<Record<string, JsonValue>>(item.metadata) } : {}),
        };
        return item.status === "failed"
          ? { ...base, status: "failed", error: toJson(item.error ?? null) }
          : { ...base, status: item.status, error: null };
      }
      case "compaction": {
        if (item.status === "loading" || !this.compactionId) {
          this.compactionId = `compaction:${randomUUID()}`;
        }
        const id = this.compactionId;
        if (item.status === "completed") this.compactionId = null;
        return {
          type: "compaction",
          id,
          status: item.status,
          ...(item.trigger ? { trigger: item.trigger } : {}),
          ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
        };
      }
      case "todo":
        return { type: "todo", id: `todo:${randomUUID()}`, items: item.items };
      case "error":
        return { type: "error", id: `error:${randomUUID()}`, message: item.message };
      case "notification":
        return {
          type: "notification",
          id: `notification:${randomUUID()}`,
          level: item.level,
          message: item.message,
        };
    }
  }
}
