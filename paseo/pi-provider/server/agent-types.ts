/**
 * The types the forked Pi core speaks: the part of Paseo's daemon-internal
 * `agent/agent-sdk-types.ts` (getpaseo/paseo v0.18.2, Apache-2.0) that it still
 * uses. Upstream, the daemon's agent manager consumed them; here
 * `provider.ts` turns them into the plugin SDK's provider events. Shapes the
 * provider protocol already defines are borrowed from the SDK rather than
 * copied.
 */
import type {
  ProviderContent,
  ProviderMetric,
  ProviderNotice,
  ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";

export type AgentProvider = string;

export interface AgentMetadata {
  [key: string]: unknown;
}

export type AgentMetric = ProviderMetric;
export type AgentProviderNotice = ProviderNotice;
export type ProviderOptions = Record<string, unknown>;

export interface McpStdioServerConfig {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  alwaysLoad?: boolean;
}

export interface McpHttpServerConfig {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  alwaysLoad?: boolean;
}

export interface McpSseServerConfig {
  type: "sse";
  url: string;
  headers?: Record<string, string>;
  alwaysLoad?: boolean;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig | McpSseServerConfig;

export interface AgentMode {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  colorTier?: string;
  isUnattended?: boolean;
}

export interface AgentSelectOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
}

export interface AgentModelDefinition {
  provider: AgentProvider;
  id: string;
  aliases?: string[];
  isSelectable?: boolean;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
  contextWindowMaxTokens?: number;
  thinkingOptions?: AgentSelectOption[];
  defaultThinkingOptionId?: string;
}

export interface AgentCapabilityFlags {
  [capability: string]: boolean | undefined;
  supportsStreaming: boolean;
  supportsSessionPersistence: boolean;
  supportsSessionListing?: boolean;
  supportsDynamicModes: boolean;
  supportsMcpServers: boolean;
  supportsNativePaseoTools?: boolean;
  supportsReasoningStream: boolean;
  supportsToolInvocations: boolean;
  supportsRewindConversation?: boolean;
  supportsRewindFiles?: boolean;
  supportsRewindBoth?: boolean;
}

export interface AgentPersistenceHandle {
  provider: AgentProvider;
  sessionId: string;
  /** Pi's session file. */
  nativeHandle?: string;
  metadata?: AgentMetadata;
}

/** Text, images and Paseo's attachments, as the provider protocol carries them. */
export type AgentPromptContentBlock = ProviderContent;

export type AgentPromptInput = string | AgentPromptContentBlock[];

export interface AgentRunOptions {
  outputSchema?: unknown;
  maxThinkingTokens?: number;
  clientMessageId?: string;
}

export interface AgentSteerOptions extends AgentRunOptions {
  /** Deny permissions that block this steer. An accepted steer must honor this contract. */
  clearPendingPermissions?: boolean;
}

export type SteerResult =
  | { status: "accepted"; providerMessageId?: string }
  | { status: "unavailable" };

export interface SteerActiveTurnOptions extends AgentSteerOptions {
  expectedTurnId: string;
}

export interface AgentUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalCostUsd?: number;
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
}

/** A tool call's detail: the provider protocol's, with free-form unknown input and output. */
export type ToolCallDetail =
  | Exclude<Extract<ProviderTimelineItem, { type: "tool_call" }>["detail"], { type: "unknown" }>
  | { type: "unknown"; input: unknown; output: unknown };

interface ToolCallBase {
  [key: string]: unknown;
  type: "tool_call";
  callId: string;
  name: string;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

export type ToolCallTimelineItem =
  | (ToolCallBase & { status: "running"; error: null })
  | (ToolCallBase & { status: "completed"; error: null })
  | (ToolCallBase & { status: "failed"; error: unknown })
  | (ToolCallBase & { status: "canceled"; error: null });

export interface CompactionTimelineItem {
  [key: string]: unknown;
  type: "compaction";
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
}

export type AgentTaskItem = Extract<ProviderTimelineItem, { type: "todo" }>["items"][number];

export type AgentTimelineItem =
  | { type: "user_message"; text: string; messageId?: string; clientMessageId?: string }
  | { type: "assistant_message"; text: string; messageId?: string }
  | { type: "reasoning"; text: string }
  | ToolCallTimelineItem
  | { type: "todo"; items: AgentTaskItem[] }
  | { type: "error"; message: string }
  | { type: "notification"; level: "info" | "warning" | "error"; message: string }
  | CompactionTimelineItem;

export type AgentStreamEvent =
  | { type: "thread_started"; sessionId: string | null; provider: AgentProvider }
  | { type: "turn_started"; provider: AgentProvider; turnId?: string }
  | {
      type: "turn_completed";
      provider: AgentProvider;
      usage?: AgentUsage;
      turnId?: string;
      /** Shown on the completed turn's footer. */
      metrics?: AgentMetric[];
    }
  | { type: "usage_updated"; provider: AgentProvider; usage: AgentUsage; turnId?: string }
  /** Full replacement of the metrics shown for the session. An empty list clears them. */
  | { type: "session_metrics_updated"; provider: AgentProvider; metrics: AgentMetric[] }
  | { type: "model_changed"; provider: AgentProvider; runtimeInfo: AgentRuntimeInfo }
  | { type: "thinking_option_changed"; provider: AgentProvider; thinkingOptionId: string | null }
  /** Pi's session got a name (pi-tldr's, say). */
  | { type: "session_renamed"; provider: AgentProvider; name: string }
  | {
      type: "turn_failed";
      provider: AgentProvider;
      error: string;
      code?: string;
      diagnostic?: string;
      turnId?: string;
    }
  | { type: "turn_canceled"; provider: AgentProvider; reason: string; turnId?: string }
  | {
      type: "timeline";
      item: AgentTimelineItem;
      provider: AgentProvider;
      turnId?: string;
      timestamp?: string;
    }
  | {
      type: "permission_requested";
      provider: AgentProvider;
      request: AgentPermissionRequest;
      turnId?: string;
    }
  | {
      type: "permission_resolved";
      provider: AgentProvider;
      requestId: string;
      resolution: AgentPermissionResponse;
      turnId?: string;
    };

export type AgentPermissionRequestKind = "tool" | "plan" | "question" | "mode" | "other";

export interface AgentPermissionAction {
  id: string;
  label: string;
  behavior: "allow" | "deny";
  variant?: "primary" | "secondary" | "danger";
  intent?: "implement" | "implement_resume" | "dismiss";
}

export interface AgentPermissionRequest {
  id: string;
  provider: AgentProvider;
  name: string;
  kind: AgentPermissionRequestKind;
  title?: string;
  description?: string;
  input?: AgentMetadata;
  detail?: ToolCallDetail;
  suggestions?: AgentMetadata[];
  actions?: AgentPermissionAction[];
  metadata?: AgentMetadata;
}

export type AgentPermissionResponse =
  | {
      behavior: "allow";
      selectedActionId?: string;
      updatedInput?: AgentMetadata;
      updatedPermissions?: AgentMetadata[];
    }
  | {
      behavior: "deny";
      selectedActionId?: string;
      message?: string;
      interrupt?: boolean;
    };

export interface AgentRuntimeInfo {
  provider: AgentProvider;
  sessionId: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  modeId?: string | null;
  extra?: AgentMetadata;
}

export type AgentSlashCommandKind = "command" | "skill";

export interface AgentSlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  kind?: AgentSlashCommandKind;
}

export interface ListImportableSessionsOptions {
  signal?: AbortSignal;
  providerOptions?: ProviderOptions;
  limit?: number;
  query?: string;
  scanLimit?: number;
  cwd?: string;
}

export interface ImportableProviderSession {
  providerHandleId: string;
  /** Pi's own id for the session, from its file header. */
  sessionId: string;
  cwd: string;
  title: string | null;
  firstPromptPreview: string | null;
  lastPromptPreview: string | null;
  lastActivityAt: Date;
}

export interface AgentSessionConfig {
  provider: AgentProvider;
  cwd: string;
  /** The system prompt Paseo composed for the agent, appended after Pi's own. */
  systemPrompt?: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
  title?: string | null;
  providerOptions?: ProviderOptions;
  mcpServers?: Record<string, McpServerConfig>;
  /** Run Pi without a session file (`--no-session`). */
  internal?: boolean;
}

export interface AgentLaunchContext {
  env?: Record<string, string>;
  /** Spawn Pi as `[...wrap, command, ...args]`. */
  wrap?: readonly [string, ...string[]];
}

/** What a resumed session is for: driving the agent, or reading what it already did. */
export type AgentResumePurpose = "interactive" | "history";

export interface AgentResumeSessionOptions {
  purpose?: AgentResumePurpose;
}

export type FetchCatalogOptions = { providerOptions?: ProviderOptions } & (
  | { scope: "global"; force: boolean }
  | { scope: "workspace"; cwd: string; force: boolean }
);

export interface ProviderRefreshContext {
  readonly signal: AbortSignal;
}

export interface ProviderCatalog {
  models: AgentModelDefinition[];
  modes: AgentMode[];
  defaultModeId?: string | null;
}
