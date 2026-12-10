/**
 * The Git panel: one agent's pull requests, with their statuses, and its worktrees, as bb's Pi
 * Git tab shows them, live from a `views.watch` subscription for pi-git's two explorers alone.
 * The Pi panel lists every other view; this one opens from the agent's Git pill. `git.ts` says
 * what each section holds; the explorer itself is the Pi panel's.
 */
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";

import { GIT_PANEL_VIEWS, isExplorerModel, NO_VIEWS, applyViewsEvent } from "./model.js";
import type { AgentViews, PanelViewsEvent } from "./model.js";
import { gitSections, hasGitViews, type GitSection } from "./git.js";
import type { LiveSubscription } from "./live.js";
import { useLive } from "./live-hook.js";
import {
  Explorer,
  Frame,
  Message,
  panelLook,
  SectionLabel,
  useNotPersonalPi,
  type LoadDetail,
  type Look,
} from "./panel.js";

/** Subscribes to `views.watch` for one agent's Git views, as `client.subscribe` does. */
export type SubscribeGitViews = (
  agentId: string,
  ids: readonly string[],
  onEvent: (event: PanelViewsEvent) => void,
  onClosed: (error?: Error) => void,
) => LiveSubscription;

/** The panel `addAgentPanel` registers as `git`. */
export function createGitPanel(options: {
  subscribeViews: SubscribeGitViews;
  loadDetail?: LoadDetail;
  openUrl?: (url: string) => void;
}) {
  return function GitPanel(props: PluginAgentPanelProps) {
    const look = panelLook(props);
    const elsewhere = useNotPersonalPi(props.params.agentId, "The Git panel", look);
    if (elsewhere) return elsewhere;
    return <LiveGitPanel agentId={props.params.agentId} look={look} {...options} />;
  };
}

function LiveGitPanel(props: {
  agentId: string;
  look: Look;
  subscribeViews: SubscribeGitViews;
  loadDetail?: LoadDetail;
  openUrl?: (url: string) => void;
}) {
  const { agentId, look } = props;
  const subscription = useLive<PanelViewsEvent, AgentViews>(
    (onEvent, onClosed) => props.subscribeViews(agentId, GIT_PANEL_VIEWS, onEvent, onClosed),
    agentId,
    NO_VIEWS,
    applyViewsEvent,
  );
  const { views, sessionId } = subscription.state;
  let body;
  if (subscription.status === "connecting" && sessionId === null)
    body = <Message look={look} text="Loading pull requests and worktrees…" />;
  else if (sessionId === null)
    body = (
      <Message
        look={look}
        text="Pi isn't running for this agent. Send it a message or open it again to see its pull requests and worktrees."
      />
    );
  else if (!hasGitViews(views))
    body = (
      <Message
        look={look}
        text="This session publishes no pull requests or worktrees: pi-git isn't loaded in its Pi."
      />
    );
  else
    body = gitSections(views).map((section) => (
      <Section
        key={section.id}
        look={look}
        section={section}
        agentId={agentId}
        loadDetail={props.loadDetail}
        openUrl={props.openUrl}
      />
    ));
  return (
    <Frame look={look} live={subscription} testID="personal-pi-git-panel">
      {body}
    </Frame>
  );
}

function Section(props: {
  look: Look;
  section: GitSection;
  agentId: string;
  loadDetail: LoadDetail | undefined;
  openUrl: ((url: string) => void) | undefined;
}) {
  const { look, section } = props;
  const { view } = section;
  let content;
  if (!view) content = <Message look={look} text={section.missing} />;
  else if (view.error !== undefined)
    content = <Message look={look} tone="error" text={view.error} />;
  else if (view.model === null || view.model === undefined)
    content = <Message look={look} text={section.missing} />;
  else if (!isExplorerModel(view.model))
    content = <Message look={look} tone="error" text="This view's model can't be read." />;
  else
    content = (
      <Explorer
        look={look}
        viewId={view.id}
        model={view.model}
        agentId={props.agentId}
        loadDetail={props.loadDetail}
        runAction={undefined}
        openUrl={props.openUrl}
      />
    );
  return (
    <View style={{ gap: 8 }} testID={`personal-pi-git-${section.id}`}>
      <View style={{ gap: 2 }}>
        <SectionLabel look={look} text={section.label} />
        {section.note ? (
          <Text
            selectable
            testID={`personal-pi-git-note-${section.id}`}
            style={{ color: look.colors.foregroundMuted, fontSize: 12 }}
          >
            {section.note}
          </Text>
        ) : null}
      </View>
      {content}
    </View>
  );
}
