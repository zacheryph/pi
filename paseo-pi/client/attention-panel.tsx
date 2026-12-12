/**
 * The Attention panel: what one Personal Pi agent needs from you, beside its chat, one item at a
 * time in a reading pane (`attention-pane.tsx`), with Previous and Next to move between the
 * agent's items. Reply, dismiss, answers, loaded details and links go through `actions.run` and
 * `forms.answer`, by agent id.
 *
 * The `item` parameter names the item to open: a row key
 * (`<agentId>/<viewId>/<itemId>`), `<viewId>/<itemId>`, or the item id alone. That is how another
 * plugin opens an item it cannot reply to or dismiss itself:
 *
 *     workspaceLayout(workspaceId).open({
 *       panelId: "personal-pi/attention",
 *       params: { agentId, item },
 *     });
 *
 * Each open panel holds its own `attention.agent` subscription for its agent, live views and
 * saved files merged on the server, so a stopped agent's owed items show; `attention-model.ts`
 * picks the agent's rows and the selection.
 */
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";

import {
  agentList,
  type AttentionEvent,
  findItem,
  panelItem,
  panelSelection,
  stepSelection,
} from "./attention-model.js";
import { AttentionPane, PANE_WIDTH, type AttentionActions } from "./attention-pane.js";
import { createAttentionStore, type AttentionStore } from "./attention-store.js";
import type { LiveSubscription } from "./live.js";
import { Message, panelLook, useNotPersonalPi, type Look } from "./panel.js";

/** The panel's id: `personal-pi/attention` from another plugin. */
export const ATTENTION_PANEL = "attention";

/**
 * The params the panel takes beside `agentId`: `addAgentPanel({ params })`. With no `identity`,
 * an agent has one Attention tab, and opening it again with another `item` moves that tab to it.
 */
export const attentionPanelParams = z.object({ item: z.string().optional() });
export type AttentionPanelParams = z.output<typeof attentionPanelParams>;

/** Subscribe to one agent's `attention.agent` events. */
export type SubscribeAgent = (
  agentId: string,
  onEvent: (event: AttentionEvent) => void,
  onClosed: (error?: Error) => void,
) => LiveSubscription;

/** The panel `addAgentPanel` registers as `attention`. */
export function createAttentionPanel(subscribe: SubscribeAgent, actions: AttentionActions) {
  return function AttentionPanel(props: PluginAgentPanelProps<AttentionPanelParams>) {
    const look = panelLook(props);
    const elsewhere = useNotPersonalPi(props.params.agentId, "The Attention panel", look);
    if (elsewhere) return elsewhere;
    const navigation = props.navigation;
    return (
      <AgentAttention
        look={look}
        agentId={props.params.agentId}
        item={panelItem(props.params.item)}
        revision={props.revision}
        subscribe={subscribe}
        actions={actions}
        onOpenAgent={navigation ? (agentId) => navigation.openAgent({ agentId }) : undefined}
      />
    );
  };
}

/** Holds the agent's subscription while the panel is open, then draws what it hears. */
function AgentAttention(props: {
  look: Look;
  agentId: string;
  item: string | null;
  revision: number;
  subscribe: SubscribeAgent;
  actions: AttentionActions;
  onOpenAgent: ((agentId: string) => void) | undefined;
}) {
  const { subscribe, agentId } = props;
  const [store, setStore] = useState<AttentionStore | null>(null);
  useEffect(() => {
    const held = createAttentionStore((onEvent, onClosed) => subscribe(agentId, onEvent, onClosed));
    setStore(held);
    return () => {
      setStore(null);
      held.stop();
    };
  }, [subscribe, agentId]);
  const { colors } = props.look;
  if (!store)
    return (
      <View
        style={{ flex: 1, padding: props.look.inset, backgroundColor: colors.surface0 }}
        testID="personal-pi-attention-panel"
      >
        <Message look={props.look} text="Loading…" />
      </View>
    );
  return <AgentItems {...props} store={store} />;
}

function AgentItems(props: {
  look: Look;
  agentId: string;
  item: string | null;
  revision: number;
  store: AttentionStore;
  actions: AttentionActions;
  onOpenAgent: ((agentId: string) => void) | undefined;
}) {
  const { look, agentId, item, store } = props;
  const { colors } = look;
  const snapshot = useSyncExternalStore(store.listen, store.get);
  const list = useMemo(() => agentList(snapshot.entries, agentId), [snapshot.entries, agentId]);
  const rows = list.rows;
  const settled = snapshot.status !== "connecting";
  const [selected, setSelected] = useState<string | null>(null);
  // The item the panel was opened on, until it is found or the store has every agent. Each open
  // sends it again with a new revision, even the same item, so the panel goes back to it.
  const [requested, setRequested] = useState<string | null>(item);
  useEffect(() => setRequested(item), [item, props.revision]);
  const before = useRef(rows);
  const current = panelSelection(before.current, rows, selected, requested, settled);
  useEffect(() => {
    before.current = rows;
    if (requested !== null && (settled || findItem(rows, requested) !== null)) setRequested(null);
    if (current !== selected) setSelected(current);
  }, [rows, current, selected, requested, settled]);
  const select = (key: string | null) => {
    if (key === null) return;
    setRequested(null);
    setSelected(key);
  };
  const row = rows.find((each) => each.key === current);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const notes = (
    <>
      {snapshot.status === "stale" ? (
        <Message
          look={look}
          text={`Lost the connection to Personal Pi${snapshot.error ? ` (${snapshot.error.message})` : ""}; reconnecting…`}
        />
      ) : null}
      {list.failed.length ? (
        <Message
          look={look}
          tone="error"
          text={`${list.failed.length} view${list.failed.length === 1 ? "" : "s"} could not be read; what they hold is missing.`}
        />
      ) : null}
    </>
  );

  if (!row)
    return (
      <View
        style={{ flex: 1, padding: look.inset, gap: 8, backgroundColor: colors.surface0 }}
        testID="personal-pi-attention-panel"
      >
        {notes}
        <Message
          look={look}
          text={!settled || rows.length ? "Loading…" : "Nothing from this agent needs you."}
        />
      </View>
    );

  const index = rows.indexOf(row);
  const previous = stepSelection(rows, row.key, -1);
  const next = stepSelection(rows, row.key, 1);
  const counted = [`${index + 1} of ${rows.length}`];
  if (list.more) counted.push(`${list.more} not listed`);
  return (
    <View
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      testID="personal-pi-attention-panel"
    >
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          paddingHorizontal: look.inset,
          paddingVertical: 12,
        }}
      >
        <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              numberOfLines={1}
              testID="personal-pi-attention-position"
              style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12 }}
            >
              {counted.join(" · ")}
            </Text>
            <StepButton
              look={look}
              icon="ChevronLeft"
              label="Previous item"
              testID="personal-pi-attention-previous"
              disabled={previous === null}
              onPress={() => select(previous)}
            />
            <StepButton
              look={look}
              icon="ChevronRight"
              label="Next item"
              testID="personal-pi-attention-next"
              disabled={next === null}
              onPress={() => select(next)}
            />
          </View>
          {notes}
        </View>
      </View>
      <AttentionPane
        key={row.key}
        look={look}
        row={row}
        now={now}
        actions={props.actions}
        onOpenAgent={props.onOpenAgent}
        onBack={undefined}
      />
    </View>
  );
}

function StepButton(props: {
  look: Look;
  icon: string;
  label: string;
  testID: string;
  disabled: boolean;
  onPress(): void;
}) {
  const { colors } = props.look;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        padding: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed ? colors.surface2 : colors.surface1,
        opacity: props.disabled ? 0.4 : 1,
      })}
    >
      <Icon name={props.icon} size={16} color={colors.foreground} />
    </Pressable>
  );
}
