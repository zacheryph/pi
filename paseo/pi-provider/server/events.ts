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
  ProviderCatalog,
  ProviderCommand,
  ProviderEvent,
  ProviderMetric,
  ProviderOptionControl,
  ProviderPermissionRequest,
  ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AgentModelDefinition, AgentStreamEvent, AgentTimelineItem } from "./agent-types.js";
import type { ProviderTodo } from "./displays.js";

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

type ProviderModel = ProviderCatalog["models"][number];

/** A core model definition as the plugin protocol lists it: without its provider. */
export function toProviderModel({ provider: _provider, ...model }: AgentModelDefinition) {
  return toJson<ProviderModel>(model);
}

export class SessionEventMapper {
  private readonly assistantText = new Map<string, string>();
  private reasoning: { id: string; text: string } | null = null;
  private compactionId: string | null = null;
  private currentTurnId: string | null = null;
  private readonly config: SessionConfigState;
  private models: ProviderModel[] = [];
  private profileControls: readonly ProviderOptionControl[] = [];
  // Unknown until Pi sends its summary: null would reset a requested startup profile.
  private profile: string | null | undefined;
  // `session.metrics` replaces the whole list: Pi's usage metrics, then the bundle's counts.
  private usageMetrics: readonly ProviderMetric[] = [];
  private countMetrics: readonly ProviderMetric[] = [];
  private commands: string | null = null;

  constructor(
    private readonly sessionId: string,
    config: SessionConfigState = {},
  ) {
    this.config = { ...config };
  }

  /** Pi's models for the session, which `session.config` lists. */
  setModels(models: readonly AgentModelDefinition[]): void {
    this.models = models.map(toProviderModel);
  }

  /** Take the session's model and thinking option as Pi reports them now. */
  setConfig(config: SessionConfigState): void {
    this.config.model = config.model;
    this.config.thinkingOption = config.thinkingOption;
  }

  /** The profile choices and actual running profile, as reported by Pi. */
  setProfiles(
    controls: readonly ProviderOptionControl[],
    profile: string | null | undefined,
  ): ProviderEvent {
    this.profileControls = controls;
    // A disconnected/starting channel says nothing new about the last applied profile.
    if (profile !== undefined) this.profile = profile;
    return this.configEvent();
  }

  /**
   * The `session.config` event for the session's model and thinking option, with Pi's models
   * and the thinking options of the current one. Pi has no modes.
   */
  configEvent(): ProviderEvent {
    const current = this.models.find((model) => model.id === this.config.model);
    return {
      type: "session.config",
      sessionId: this.sessionId,
      config: {
        ...(this.config.model ? { model: this.config.model } : {}),
        ...(this.config.thinkingOption ? { thinkingOption: this.config.thinkingOption } : {}),
        models: this.models,
        modes: [],
        thinkingOptions: current?.thinkingOptions ?? [],
        controls: this.profileControls,
        providerOptions: this.profile === undefined ? {} : { profile: this.profile },
      },
    };
  }

  /** `session.metrics` with the bundle's count rows after Pi's usage metrics. */
  setCounts(metrics: readonly ProviderMetric[]): ProviderEvent {
    this.countMetrics = [...metrics];
    return this.metricsEvent();
  }

  /** Paseo's todo item for the session's tasks: one id, re-sent with each change. */
  todoEvent(items: readonly ProviderTodo[]): ProviderEvent {
    return this.timelineEvent({ type: "todo", id: `todo:${this.sessionId}`, items: [...items] });
  }

  /** `session.commands` for these commands, or null when Paseo already has exactly them. */
  commandsEvent(commands: ProviderCommand[]): ProviderEvent | null {
    const key = JSON.stringify(commands);
    if (key === this.commands) return null;
    this.commands = key;
    return { type: "session.commands", sessionId: this.sessionId, commands };
  }

  private metricsEvent(): ProviderEvent {
    return {
      type: "session.metrics",
      sessionId: this.sessionId,
      metrics: [...this.usageMetrics, ...this.countMetrics],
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
        // Pi completes a run with no turn open when an extension shows a message by itself.
        // Paseo's built-in Pi passes that on without an id and Paseo closes a display turn
        // there; a provider event needs an id, so it gets one of its own.
        const turnId = this.endTurn(event.turnId) ?? `autonomous-${randomUUID()}`;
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
      case "session_metrics_updated":
        this.usageMetrics = event.metrics;
        return [this.metricsEvent()];
      // Pi's own session start and its name have no provider event (`workspace-title.ts`).
      case "thread_started":
      case "session_renamed":
        return [];
    }
  }

  /**
   * The provider events that replay one history event: its timeline rows, each finished turn's
   * metrics and the session's metrics, which Paseo puts on the rows it already wrote and on the
   * agent, as it does for its built-in Pi.
   */
  mapHistory(event: AgentStreamEvent): ProviderEvent[] {
    switch (event.type) {
      case "timeline":
      case "session_metrics_updated":
        return this.map(event);
      case "turn_completed":
        // A replayed turn has no id of its own: its metrics need one to travel as a turn.
        return event.metrics?.length
          ? [
              {
                type: "session.turn",
                sessionId: this.sessionId,
                turnId: `history:${randomUUID()}`,
                state: "completed",
                metrics: event.metrics,
              },
            ]
          : [];
      default:
        return [];
    }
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
