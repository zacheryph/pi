/**
 * The Attention screen: what every Personal Pi agent needs from you, live or saved, as a list
 * beside a reading pane, the way bb's Attention page reads (a two-line preview per row; the
 * selected row in full with its actions, and the reply box under it). On a phone the list comes
 * first and the pane takes its place, with Back. `attention-model.ts` decides what each row is
 * and offers; `attention-pane.tsx` draws the pane and the rows, which the agent panel
 * (`attention-panel.tsx`) shares.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { nextSelection, type AttentionRow } from "./attention-model.js";
import { AttentionPane, InboxRow, type AttentionActions } from "./attention-pane.js";
import type { AttentionStore } from "./attention-store.js";
import { Message, type Look } from "./panel.js";

export type { AttentionActions } from "./attention-pane.js";

/** The screen's id: `openScreen({ screenId: "attention", params: { item } })`. */
export const ATTENTION_SCREEN = "attention";

/** The list's width beside the pane. */
const LIST_WIDTH = 360;

export function createAttentionScreen(store: AttentionStore, actions: AttentionActions) {
  return function AttentionScreen(props: PluginScreenProps) {
    const snapshot = useSyncExternalStore(store.listen, store.get);
    const compact = props.layout.compact;
    const look: Look = { colors: props.theme.colors, inset: compact ? 16 : 24 };
    const rows = snapshot.list.rows;
    const [selected, setSelected] = useState<string | null>(props.params.item ?? null);
    const requested = useRef<string | null>(props.params.item ?? null);
    // A notification tapped while the screen is open names another item.
    useEffect(() => {
      if (props.params.item) {
        requested.current = props.params.item;
        setSelected(props.params.item);
      }
    }, [props.params.item]);
    const before = useRef<readonly AttentionRow[]>(rows);
    const current = nextSelection(before.current, rows, selected, !compact, requested.current);
    useEffect(() => {
      before.current = rows;
      if (rows.some((row) => row.key === requested.current)) requested.current = null;
      if (current !== selected) setSelected(current);
    }, [rows, current, selected]);
    const select = (key: string | null) => {
      requested.current = null;
      setSelected(key);
    };
    const row = rows.find((each) => each.key === current);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 30_000);
      return () => clearInterval(timer);
    }, []);
    const openAgent = (agentId: string) => props.navigation?.openAgent({ agentId });

    const list = (
      <AttentionInbox
        look={look}
        rows={rows}
        selected={compact ? null : (current ?? null)}
        status={snapshot.status}
        error={snapshot.error}
        blocking={snapshot.list.blocking}
        owed={snapshot.list.owed}
        more={snapshot.list.more}
        failed={snapshot.list.failed.length}
        now={now}
        onSelect={select}
      />
    );
    const pane = row ? (
      <AttentionPane
        key={row.key}
        look={look}
        row={row}
        now={now}
        actions={actions}
        onOpenAgent={props.navigation ? openAgent : undefined}
        onBack={compact ? () => select(null) : undefined}
      />
    ) : null;

    // Keep the pane in the same place in the React tree when the layout changes, so a
    // questionnaire's answers and an attention item's reply survive a resize or rotation.
    return (
      <View
        style={{ flex: 1, flexDirection: "row", backgroundColor: look.colors.surface0 }}
        testID="personal-pi-attention"
      >
        <View
          style={{
            display: compact && pane ? "none" : "flex",
            flex: compact ? 1 : undefined,
            width: compact ? undefined : LIST_WIDTH,
            borderRightWidth: compact ? 0 : 1,
            borderRightColor: look.colors.border,
          }}
        >
          {list}
        </View>
        <View style={{ display: compact && !pane ? "none" : "flex", flex: 1, minWidth: 0 }}>
          {pane ?? (
            <View style={{ padding: look.inset }}>
              <Message look={look} text={rows.length ? "Choose an item." : ""} />
            </View>
          )}
        </View>
      </View>
    );
  };
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

function AttentionInbox(props: {
  look: Look;
  rows: readonly AttentionRow[];
  selected: string | null;
  status: string;
  error: Error | undefined;
  blocking: number;
  owed: number;
  more: number;
  failed: number;
  now: number;
  onSelect(key: string): void;
}) {
  const { look, rows } = props;
  const { colors } = look;
  const parts: string[] = [];
  if (props.blocking) parts.push(`${props.blocking} blocking`);
  if (props.owed) parts.push(`${props.owed} owed`);
  if (props.more) parts.push(`${props.more} not listed`);
  let empty: string | null = null;
  if (!rows.length)
    empty =
      props.status === "connecting"
        ? "Loading…"
        : props.status === "stale"
          ? "Can't reach Personal Pi right now."
          : "Nothing needs you.";
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingVertical: look.inset, gap: 12 }}
      testID="personal-pi-attention-list"
    >
      <View style={{ paddingHorizontal: look.inset, gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {parts.length ? parts.join(" · ") : "Every Personal Pi agent"}
        </Text>
        {props.status === "stale" ? (
          <Message
            look={look}
            text={`Lost the connection to Personal Pi${props.error ? ` (${props.error.message})` : ""}; reconnecting…`}
          />
        ) : null}
        {props.failed ? (
          <Message
            look={look}
            tone="error"
            text={`${props.failed} view${props.failed === 1 ? "" : "s"} could not be read; what they hold is missing.`}
          />
        ) : null}
      </View>
      {empty !== null ? (
        <View style={{ paddingHorizontal: look.inset }}>
          <Message look={look} text={empty} />
        </View>
      ) : (
        <View>
          {rows.map((row) => (
            <InboxRow
              key={row.key}
              look={look}
              row={row}
              now={props.now}
              selected={row.key === props.selected}
              onPress={() => props.onSelect(row.key)}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}
