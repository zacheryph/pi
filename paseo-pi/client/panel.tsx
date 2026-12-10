/**
 * The Pi panel: one agent's pi-surface explorer and detail views, live from `views.watch` while
 * the panel is open. The first page lists the views; an explorer opens into its tabs, notices
 * and items, and each item opens in place into its detail. `model.ts` decides what each view
 * reads as; this file only draws it, with Paseo's theme.
 */
import { type PluginAgentPanelProps, useAgent, useTabState } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { z } from "zod";

import { PERSONAL_PI } from "./agents.js";
import type { LiveSubscription } from "./live.js";
import { useLive } from "./live-hook.js";
import {
  applyViewsEvent,
  detailArgs,
  detailBlocks,
  loadedDetail,
  emptyText,
  explorerStatus,
  explorerTabs,
  firstLineNumber,
  initialTab,
  isDetailModel,
  isExplorerModel,
  itemDetail,
  itemLink,
  NO_VIEWS,
  spans,
  stoppable,
  tabItems,
  titleText,
  toneColor,
  viewRows,
  type ActionRef,
  type AgentViews,
  type Block,
  type DetailOutcome,
  type ExplorerItem,
  type LoadedDetail as Loaded,
  type ExplorerModel,
  type Line,
  type PanelView,
  type PanelViewsEvent,
  type ViewRow,
} from "./model.js";
import type { Live } from "./live-hook.js";
import { createStopControl } from "./stop.js";

/**
 * Runs an explorer's `loadDetail` action for one item, as `actions.run` does: it resolves to
 * the item's detail content (`{ ok: true, result }`) or why not.
 */
export type LoadDetail = (input: {
  agentId: string;
  action: string;
  args: Record<string, unknown>;
}) => Promise<DetailOutcome>;

/** Runs an action in the agent's Pi, as `actions.run` does; the panel's Stop runs `subagent.stop`. */
export type RunAction = LoadDetail;
/** Subscribes to `views.watch` for one agent, as `client.subscribe` does. */
export type SubscribeViews = (
  agentId: string,
  onEvent: (event: PanelViewsEvent) => void,
  onClosed: (error?: Error) => void,
) => LiveSubscription;

type Theme = PluginAgentPanelProps["theme"];
type Colors = Theme["colors"];

export interface Look {
  colors: Colors;
  /** The inset from the panel's edges: 16 on phones, as Paseo's chat has, and 24 on desktop, as Paseo's plugin guide has. */
  inset: number;
}

/** The widest the content grows: the width of Paseo's chat column and composer on desktop. */
const MAX_WIDTH = 820;

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

const tabStateSchema = z.object({ view: z.string().nullable() });

/**
 * The panel `addAgentPanel` registers. It watches the agent's views through `subscribeViews`;
 * `loadDetail` opens details on request and `runAction` offers Stop on a running subagent.
 */
export function createPiPanel(options: {
  subscribeViews: SubscribeViews;
  loadDetail?: LoadDetail;
  runAction?: RunAction;
}) {
  return function PiPanel(props: PluginAgentPanelProps) {
    const look = panelLook(props);
    const elsewhere = useNotPersonalPi(props.params.agentId, "The Pi panel", look);
    if (elsewhere) return elsewhere;
    return (
      <LivePanel
        {...props}
        look={look}
        subscribeViews={options.subscribeViews}
        loadDetail={options.loadDetail}
        runAction={options.runAction}
      />
    );
  };
}

/** The panels' colors and inset, from Paseo's theme and layout. */
export const panelLook = (props: Pick<PluginAgentPanelProps, "theme" | "layout">): Look => ({
  colors: props.theme.colors,
  inset: props.layout.compact ? 16 : 24,
});

/**
 * What a panel of Personal Pi's shows in place of itself on an agent it cannot show (another
 * host's, or another provider's), or null on a Personal Pi agent.
 */
export function useNotPersonalPi(agentId: string, panel: string, look: Look): ReactNode | null {
  const provider = useAgent(agentId, (agent) => agent.provider);
  if (provider === PERSONAL_PI) return null;
  return (
    <Notice look={look}>
      {provider === null
        ? "This agent is not on this host."
        : `${panel} shows Personal Pi agents. This agent runs on another provider.`}
    </Notice>
  );
}

function LivePanel(
  props: PluginAgentPanelProps & {
    look: Look;
    subscribeViews: SubscribeViews;
    loadDetail: LoadDetail | undefined;
    runAction: RunAction | undefined;
  },
) {
  const { look } = props;
  const agentId = props.params.agentId;
  // Built again from nothing for another agent, and after Paseo closed the subscription.
  const subscription = useLive<PanelViewsEvent, AgentViews>(
    (onEvent, onClosed) => props.subscribeViews(agentId, onEvent, onClosed),
    agentId,
    NO_VIEWS,
    applyViewsEvent,
  );
  const views = subscription.state;
  const [tab, setTab] = useTabState(props.tab, tabStateSchema, { view: null });
  const open = tab.view === null ? undefined : views.views.find((view) => view.id === tab.view);
  const back = () => setTab({ view: null });

  let body: ReactNode;
  if (open) body = <ViewPage {...props} view={open} onBack={back} />;
  else
    body = (
      <ViewList
        look={look}
        rows={viewRows(views.views)}
        live={views.sessionId !== null}
        connecting={subscription.status === "connecting"}
        onOpen={(id) => setTab({ view: id })}
      />
    );
  return (
    <Frame look={look} live={subscription} testID="personal-pi-panel">
      {body}
    </Frame>
  );
}

/**
 * A panel's page: scrolled, inset, no wider than Paseo's chat column and centred like it, with
 * a line while its subscription reconnects.
 */
export function Frame(props: {
  look: Look;
  live: Pick<Live<unknown>, "status" | "error">;
  testID: string;
  children: ReactNode;
}) {
  const { look, live } = props;
  return (
    <View style={{ flex: 1, backgroundColor: look.colors.surface0 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: look.inset }}
        testID={props.testID}
      >
        <View style={{ width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center", gap: 16 }}>
          {live.status === "stale" ? (
            <Message
              look={look}
              text={`Lost the connection to Personal Pi${live.error ? ` (${live.error.message})` : ""}; reconnecting…`}
            />
          ) : null}
          {props.children}
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// The list of views
// ---------------------------------------------------------------------------------------------

function ViewList(props: {
  look: Look;
  rows: readonly ViewRow[];
  live: boolean;
  connecting: boolean;
  onOpen(id: string): void;
}) {
  const { look, rows } = props;
  if (props.connecting && !rows.length) return <Message look={look} text="Loading views…" />;
  if (!props.live)
    return (
      <Message
        look={look}
        text="Pi isn't running for this agent. Send it a message or open it again to see its views."
      />
    );
  if (!rows.length) return <Message look={look} text="This session has no views to browse." />;
  return (
    <View style={{ gap: 8 }}>
      <SectionLabel look={look} text="Views" />
      <Rows look={look}>
        {rows.map((row) => (
          <Pressable
            key={row.id}
            accessibilityRole="button"
            accessibilityLabel={`${row.title}, ${row.meta}`}
            testID={`personal-pi-view-${row.id}`}
            onPress={() => props.onOpen(row.id)}
            style={({ pressed }) => rowStyle(look, pressed)}
          >
            <Icon
              name={row.kind === "explorer" ? "List" : "FileText"}
              size={16}
              color={look.colors.foregroundMuted}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: look.colors.foreground, fontSize: 14 }}>
                {row.title}
              </Text>
              <Text
                numberOfLines={1}
                style={{
                  color: row.failed ? look.colors.statusDanger : look.colors.foregroundMuted,
                  fontSize: 12,
                }}
              >
                {row.meta}
              </Text>
            </View>
            <Icon name="ChevronRight" size={16} color={look.colors.foregroundMuted} />
          </Pressable>
        ))}
      </Rows>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// One view
// ---------------------------------------------------------------------------------------------

function ViewPage(
  props: PluginAgentPanelProps & {
    look: Look;
    view: PanelView;
    onBack(): void;
    loadDetail: LoadDetail | undefined;
    runAction: RunAction | undefined;
  },
) {
  const { look, view } = props;
  let content: ReactNode;
  if (view.error !== undefined) content = <Message look={look} tone="error" text={view.error} />;
  else if (view.model === null) content = <Message look={look} text="Nothing to show." />;
  else if (view.kind === "explorer" && isExplorerModel(view.model))
    content = (
      <Explorer
        key={view.id}
        look={look}
        viewId={view.id}
        model={view.model}
        agentId={props.params.agentId}
        loadDetail={props.loadDetail}
        runAction={props.runAction}
      />
    );
  else if (view.kind === "detail" && isDetailModel(view.model))
    content = <Blocks look={look} blocks={detailBlocks(view.model.content)} />;
  else content = <Message look={look} tone="error" text="This view's model can't be read." />;
  const title =
    (view.kind === "explorer" && isExplorerModel(view.model)) ||
    (view.kind === "detail" && isDetailModel(view.model))
      ? titleText(view.model.title)
      : view.title;
  return (
    <View style={{ gap: 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to the views"
        testID="personal-pi-back"
        onPress={props.onBack}
        style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
      >
        <Icon name="ChevronLeft" size={16} color={look.colors.foregroundMuted} />
        <Text style={{ color: look.colors.foregroundMuted, fontSize: 13 }}>Views</Text>
      </Pressable>
      <Text style={{ color: look.colors.foreground, fontSize: 18, fontWeight: "600" }}>
        {title}
      </Text>
      {content}
    </View>
  );
}

/**
 * One explorer: its tabs, notices, count and items. With `openUrl`, an item whose detail has a
 * bare `https:` URL (a pull request's) has **Open** beside its badge.
 */
export function Explorer(props: {
  look: Look;
  viewId: string;
  model: ExplorerModel;
  agentId: string;
  loadDetail: LoadDetail | undefined;
  runAction: RunAction | undefined;
  openUrl?: (url: string) => void;
}) {
  const { look, model } = props;
  const [tab, setTab] = useState(() => initialTab(model));
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const tabs = explorerTabs(model);
  const current = Math.min(tab, tabs.length - 1);
  const items = tabItems(model, current);
  const toggle = (id: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <View style={{ gap: 12 }}>
      {tabs.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {tabs.map((each, index) => {
            const selected = index === current;
            return (
              <Pressable
                key={`${index}-${each.label}`}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => setTab(index)}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 4,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: selected ? look.colors.accent : look.colors.border,
                  backgroundColor: selected ? look.colors.surface2 : "transparent",
                }}
              >
                <Text
                  style={{
                    color: selected ? look.colors.foreground : look.colors.foregroundMuted,
                    fontSize: 13,
                  }}
                >
                  {each.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {(model.notices ?? []).map((notice, index) => (
        <LineText key={index} look={look} line={notice} size={13} muted />
      ))}
      <Text style={{ color: look.colors.foregroundMuted, fontSize: 12 }}>
        {explorerStatus(model, current)}
      </Text>
      {items.length ? (
        <Rows look={look}>
          {items.map((item) => (
            <ItemRow
              key={item.id}
              look={look}
              model={model}
              item={item}
              open={opened.has(item.id)}
              onToggle={() => toggle(item.id)}
              agentId={props.agentId}
              loadDetail={props.loadDetail}
              runAction={stoppable(props.viewId, item) ? props.runAction : undefined}
              openUrl={props.openUrl}
            />
          ))}
        </Rows>
      ) : (
        <Message look={look} text={emptyText(model, current)} />
      )}
    </View>
  );
}

function ItemRow(props: {
  look: Look;
  model: ExplorerModel;
  item: ExplorerItem;
  open: boolean;
  onToggle(): void;
  agentId: string;
  loadDetail: LoadDetail | undefined;
  /** Given for a subagent the panel offers to stop. */
  runAction: RunAction | undefined;
  openUrl: ((url: string) => void) | undefined;
}) {
  const { look, item, openUrl } = props;
  const detail = itemDetail(props.model, item, !!props.loadDetail);
  const link = openUrl ? itemLink(item) : undefined;
  const opens = detail.kind !== "none";
  const stop = useStop(props.agentId, item.id, props.runAction);
  // The label has the row's width; the badge and the item's buttons go on the line beneath, so
  // neither squeezes the label in Paseo's narrow Explorer sidebar.
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {props.model.marker && item.marked ? (
        <Icon name="Flag" size={14} color={look.colors.statusWarning} />
      ) : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <LineText look={look} line={item.label} size={14} />
      </View>
      {opens ? (
        <Icon
          name={props.open ? "ChevronDown" : "ChevronRight"}
          size={16}
          color={look.colors.foregroundMuted}
        />
      ) : null}
    </View>
  );
  const showLink = !!link && !!openUrl;
  const meta =
    item.badge || props.runAction || showLink ? (
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        {item.badge ? (
          <Text
            style={{
              color:
                item.badge.tone && item.badge.tone !== "default"
                  ? toneColor(item.badge.tone, look.colors)
                  : look.colors.foregroundMuted,
              fontSize: 12,
              flexShrink: 1,
            }}
          >
            {item.badge.text}
          </Text>
        ) : null}
        {props.runAction ? <StopButton look={look} id={item.id} stop={stop} /> : null}
        {showLink ? (
          <PillButton
            look={look}
            label="Open"
            accessibilityLabel={`Open ${link}`}
            testID={`personal-pi-open-${item.id}`}
            onPress={() => openUrl!(link!)}
          />
        ) : null}
      </View>
    ) : null;
  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}>
      {opens ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.open }}
          testID={`personal-pi-item-${item.id}`}
          onPress={props.onToggle}
        >
          {header}
        </Pressable>
      ) : (
        header
      )}
      {meta}
      {stop.result && stop.result.kind !== "stopped" ? (
        <Text
          testID={`personal-pi-stop-result-${item.id}`}
          style={{
            color:
              stop.result.kind === "error" ? look.colors.statusDanger : look.colors.foregroundMuted,
            fontSize: 13,
          }}
        >
          {stop.result.text}
        </Text>
      ) : null}
      {props.open && detail.kind === "blocks" ? (
        <Blocks look={look} blocks={detail.blocks} />
      ) : null}
      {props.open && detail.kind === "unavailable" ? (
        <Text style={{ color: look.colors.foregroundMuted, fontSize: 13 }}>
          Pi loads this item's details on request, which the panel can't ask for yet.
        </Text>
      ) : null}
      {props.open && detail.kind === "action" && props.loadDetail ? (
        <LoadedDetail
          look={look}
          agentId={props.agentId}
          action={detail.action}
          id={item.id}
          loadDetail={props.loadDetail}
        />
      ) : null}
    </View>
  );
}

/** A subagent's Stop: runs `subagent.stop` once at a time, and keeps how it ended. */
function useStop(agentId: string, id: string, runAction: RunAction | undefined) {
  const [control] = useState(() => createStopControl({ agentId, id, runAction }));
  useEffect(() => control.setTarget({ agentId, id, runAction }), [control, agentId, id, runAction]);
  const state = useSyncExternalStore(control.subscribe, control.getSnapshot);
  return { ...state, press: control.press };
}

/**
 * Stop, beside a running subagent's badge. Once Pi has stopped it, the explorer's next model
 * shows it stopped and the row loses the button; until then it reads "Stopping…".
 */
function StopButton(props: { look: Look; id: string; stop: ReturnType<typeof useStop> }) {
  const { look, stop } = props;
  const busy = stop.stopping || stop.result?.kind === "stopped";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Stop this subagent"
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      testID={`personal-pi-stop-${props.id}`}
      onPress={stop.press}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: look.colors.border,
        backgroundColor: pressed ? look.colors.surface2 : "transparent",
        opacity: busy ? 0.6 : 1,
      })}
    >
      <Icon name="Square" size={10} color={look.colors.statusDanger} />
      <Text style={{ color: look.colors.foreground, fontSize: 12 }}>
        {busy ? "Stopping…" : "Stop"}
      </Text>
    </Pressable>
  );
}

/** A small bordered button beside an item's badge. */
function PillButton(props: {
  look: Look;
  label: string;
  accessibilityLabel: string;
  testID: string;
  onPress(): void;
}) {
  const { look } = props;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: look.colors.border,
        backgroundColor: pressed ? look.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: look.colors.foreground, fontSize: 12 }}>{props.label}</Text>
    </Pressable>
  );
}

function LoadedDetail(props: {
  look: Look;
  agentId: string;
  action: ActionRef;
  id: string;
  loadDetail: LoadDetail;
}) {
  const { look, agentId, id, loadDetail } = props;
  // The view sends a new model on every change: load again only when the request itself changes.
  const request = JSON.stringify([props.action.action, detailArgs(props.action, id)]);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ kind: "loading" } | Loaded>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    const [action, args] = JSON.parse(request) as [string, Record<string, unknown>];
    setState({ kind: "loading" });
    loadDetail({ agentId, action, args }).then(
      (outcome) => current && setState(loadedDetail(outcome)),
      (error: unknown) =>
        current &&
        setState(
          loadedDetail({
            ok: false,
            code: "failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
    );
    return () => {
      current = false;
    };
  }, [loadDetail, agentId, request, attempt]);
  if (state.kind === "loading")
    return <Text style={{ color: look.colors.foregroundMuted, fontSize: 13 }}>Loading…</Text>;
  if (state.kind === "blocks") return <Blocks look={look} blocks={state.blocks} />;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <Text
        testID={`personal-pi-detail-error-${id}`}
        style={{ color: look.colors.statusDanger, fontSize: 13, flexShrink: 1 }}
      >
        {state.text}
      </Text>
      {state.retry ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAttempt((n) => n + 1)}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 2,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: look.colors.border,
          }}
        >
          <Text style={{ color: look.colors.foreground, fontSize: 12 }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Detail blocks and text
// ---------------------------------------------------------------------------------------------

export function Blocks({ look, blocks }: { look: Look; blocks: readonly Block[] }) {
  if (!blocks.length)
    return <Text style={{ color: look.colors.foregroundMuted, fontSize: 13 }}>No details.</Text>;
  return (
    <View style={{ gap: 8 }}>
      {blocks.map((block, index) => (
        <BlockView key={index} look={look} block={block} />
      ))}
    </View>
  );
}

function BlockView({ look, block }: { look: Look; block: Block }) {
  const { colors } = look;
  if ("heading" in block)
    return (
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {block.heading}
      </Text>
    );
  if ("fields" in block)
    return (
      <View style={{ gap: 4 }}>
        {block.fields.map(([label, value], index) => (
          <View key={index} style={{ flexDirection: "row", gap: 12 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 13, width: 96 }}>{label}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <LineText look={look} line={value} size={13} />
            </View>
          </View>
        ))}
      </View>
    );
  if ("bullets" in block)
    return (
      <View style={{ gap: 2 }}>
        {block.bullets.map((bullet, index) => (
          <Text key={index} style={{ color: colors.foreground, fontSize: 13 }}>
            {`• ${bullet}`}
          </Text>
        ))}
      </View>
    );
  if ("lines" in block) {
    const first = firstLineNumber(block);
    return (
      <View
        style={{
          padding: 8,
          borderRadius: 6,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        {block.lines.map((line, index) => (
          <Text key={index} style={{ color: colors.foreground, fontSize: 12, fontFamily: MONO }}>
            {first === null ? line : `${String(first + index).padStart(4)}  ${line}`}
          </Text>
        ))}
      </View>
    );
  }
  return <Text style={{ color: toneColor(block.tone, colors), fontSize: 13 }}>{block.text}</Text>;
}

export function LineText(props: { look: Look; line: Line; size: number; muted?: boolean }) {
  const { colors } = props.look;
  return (
    <Text
      style={{
        color: props.muted ? colors.foregroundMuted : colors.foreground,
        fontSize: props.size,
      }}
    >
      {spans(props.line).map((span, index) => (
        <Text
          key={index}
          style={{
            ...(span.tone ? { color: toneColor(span.tone, colors) } : {}),
            ...(span.bold ? { fontWeight: "600" as const } : {}),
          }}
        >
          {span.text}
        </Text>
      ))}
    </Text>
  );
}

// ---------------------------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------------------------

function rowStyle(look: Look, pressed: boolean) {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: pressed ? look.colors.surface2 : "transparent",
  };
}

/** A bordered group of rows with lines between them. */
function Rows({ look, children }: { look: Look; children: ReactNode[] }) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: look.colors.border,
        borderRadius: 8,
        backgroundColor: look.colors.surface1,
        overflow: "hidden",
      }}
    >
      {children.map((child, index) => (
        <View
          key={index}
          style={index ? { borderTopWidth: 1, borderTopColor: look.colors.border } : undefined}
        >
          {child}
        </View>
      ))}
    </View>
  );
}

export function SectionLabel({ look, text }: { look: Look; text: string }) {
  return (
    <Text style={{ color: look.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
      {text}
    </Text>
  );
}

export function Message(props: { look: Look; text: string; tone?: "error" }) {
  return (
    <Text
      style={{
        color:
          props.tone === "error"
            ? props.look.colors.statusDanger
            : props.look.colors.foregroundMuted,
        fontSize: 13,
      }}
    >
      {props.text}
    </Text>
  );
}

function Notice({ look, children }: { look: Look; children: ReactNode }) {
  return (
    <View style={{ flex: 1, padding: look.inset, backgroundColor: look.colors.surface0 }}>
      <Text style={{ color: look.colors.foregroundMuted, fontSize: 13 }}>{children}</Text>
    </View>
  );
}
