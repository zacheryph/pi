/**
 * The Attention screen: what every agent needs from you, as a list beside a reading pane. On a
 * phone the list comes first and the pane takes its place, with Back. It only shows things and
 * takes you to them: you answer in the agent, or on the item's page. `model.ts` decides what each
 * row is; this file draws it, with Paseo's theme.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";

import {
  ago,
  categoryIcon,
  categoryLabel,
  nextSelection,
  stateText,
  type AttentionRow,
} from "./model.ts";
import type { AttentionSnapshot, AttentionStore } from "./store.ts";

/** The screen's id: `openScreen({ screenId: "attention", params: { item } })`. */
export const ATTENTION_SCREEN = "attention";

/** The list's width beside the pane. */
const LIST_WIDTH = 360;
/** The pane's widest content: Paseo's chat column. */
const PANE_WIDTH = 760;

interface Look {
  colors: PluginScreenProps["theme"]["colors"];
  /** The inset from the screen's edges, as Paseo's chat has. */
  inset: number;
}

export function createAttentionScreen(
  store: AttentionStore,
  actions: { openUrl: (url: string) => void },
) {
  return function AttentionScreen(props: PluginScreenProps) {
    const snapshot = useSyncExternalStore(store.listen, store.get);
    const compact = props.layout.compact;
    const look: Look = { colors: props.theme.colors, inset: compact ? 16 : 24 };
    const { rows } = snapshot.list;
    const [selected, setSelected] = useState<string | null>(props.params.item ?? null);
    const requested = useRef<string | null>(props.params.item ?? null);
    // A pill pressed while the screen is open names another item.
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
      // Found, or every agent is read and it is not there: stop waiting for it.
      if (snapshot.status === "ready" || rows.some((row) => row.key === requested.current))
        requested.current = null;
      if (current !== selected) setSelected(current);
    }, [rows, current, selected, snapshot.status]);
    const select = (key: string | null) => {
      requested.current = null;
      setSelected(key);
    };
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 30_000);
      return () => clearInterval(timer);
    }, []);
    const row = rows.find((each) => each.key === current);
    const { navigation } = props;

    return (
      <View
        style={{ flex: 1, flexDirection: "row", backgroundColor: look.colors.surface0 }}
        testID="attention"
      >
        <View
          style={{
            display: compact && row ? "none" : "flex",
            flex: compact ? 1 : undefined,
            width: compact ? undefined : LIST_WIDTH,
            borderRightWidth: compact ? 0 : 1,
            borderRightColor: look.colors.border,
          }}
        >
          <Inbox
            look={look}
            snapshot={snapshot}
            selected={compact ? null : current}
            onSelect={select}
          />
        </View>
        <View style={{ display: compact && !row ? "none" : "flex", flex: 1, minWidth: 0 }}>
          {row ? (
            <Pane
              key={row.key}
              look={look}
              row={row}
              now={now}
              openUrl={actions.openUrl}
              onOpenAgent={
                navigation ? () => navigation.openAgent({ agentId: row.agentId }) : undefined
              }
              onBack={compact ? () => select(null) : undefined}
            />
          ) : null}
        </View>
      </View>
    );
  };
}

function Inbox(props: {
  look: Look;
  snapshot: AttentionSnapshot;
  selected: string | null;
  onSelect(key: string): void;
}) {
  const { look, snapshot } = props;
  const { rows, blocking, owed, more } = snapshot.list;
  const muted = { color: look.colors.foregroundMuted, fontSize: 12 };
  const counts = [
    blocking ? `${blocking} blocking` : "",
    owed ? `${owed} owed` : "",
    more ? `${more} not listed` : "",
  ].filter(Boolean);
  const summary = counts.length
    ? counts.join(" · ")
    : snapshot.status === "ready"
      ? "Nothing needs you."
      : snapshot.status === "loading"
        ? "Loading…"
        : "";
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingVertical: look.inset, gap: 12 }}
      testID="attention-list"
    >
      <View style={{ paddingHorizontal: look.inset, gap: 4 }}>
        {summary ? <Text style={muted}>{summary}</Text> : null}
        {snapshot.status === "error" ? (
          <Text style={{ ...muted, color: look.colors.statusDanger }}>
            {`Can't read the agents: ${snapshot.error}. Trying again…`}
          </Text>
        ) : null}
      </View>
      <View>
        {rows.map((row) => (
          <InboxRow
            key={row.key}
            look={look}
            row={row}
            selected={row.key === props.selected}
            onPress={() => props.onSelect(row.key)}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function InboxRow(props: {
  look: Look;
  row: AttentionRow;
  selected: boolean;
  onPress: () => void;
}) {
  const { look, row } = props;
  const { colors } = look;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      testID={`attention-row-${row.key}`}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: look.inset,
        paddingVertical: 10,
        backgroundColor: props.selected || pressed ? colors.surface2 : "transparent",
        borderLeftWidth: 3,
        borderLeftColor: props.selected ? colors.accent : "transparent",
      })}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon
          name={categoryIcon(row.category)}
          size={16}
          color={row.kind === "blocking" ? colors.statusDanger : colors.foregroundMuted}
        />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>
            {row.title}
          </Text>
          <StatePill look={look} row={row} />
        </View>
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {[row.agent, row.reason].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </Pressable>
  );
}

function StatePill({ look, row }: { look: Look; row: AttentionRow }) {
  const { colors } = look;
  const text = stateText(row);
  const color = {
    Blocking: colors.statusDanger,
    Ready: colors.statusWarning,
    Stale: colors.foregroundMuted,
  }[text];
  return (
    <View
      style={{
        paddingHorizontal: 6,
        borderRadius: 4,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Text style={{ color, fontSize: 11, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}

function Pane(props: {
  look: Look;
  row: AttentionRow;
  now: number;
  openUrl: (url: string) => void;
  onOpenAgent: (() => void) | undefined;
  onBack: (() => void) | undefined;
}) {
  const { look, row } = props;
  const { colors } = look;
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const meta = [
    row.since === undefined ? "" : `Raised ${ago(row.since, props.now)}`,
    row.stopped ? "Agent stopped" : "",
  ].filter(Boolean);
  const body = row.detail ?? row.reason;
  const { link } = row;
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: look.inset }}
      testID="attention-pane"
    >
      <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 12 }}>
        {props.onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to the list"
            testID="attention-back"
            onPress={props.onBack}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
          >
            <Icon name="ChevronLeft" size={16} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Attention</Text>
          </Pressable>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Icon name={categoryIcon(row.category)} size={14} color={colors.foregroundMuted} />
          <Text style={muted}>{`${categoryLabel(row.category)} · ${row.agent}`}</Text>
          <StatePill look={look} row={row} />
        </View>
        <Text style={{ color: colors.foreground, fontSize: 17 }}>{row.title}</Text>
        {meta.length ? <Text style={muted}>{meta.join(" · ")}</Text> : null}
        {body ? (
          <Text selectable style={{ color: colors.foreground, fontSize: 14, lineHeight: 20 }}>
            {body}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {props.onOpenAgent ? (
            <Button
              look={look}
              primary={!link}
              label={row.kind === "blocking" ? "Answer in the agent" : "Open agent"}
              testID="attention-open-agent"
              onPress={props.onOpenAgent}
            />
          ) : null}
          {link ? (
            <Button
              look={look}
              primary
              label={`Open ${link.label}`}
              testID="attention-open-link"
              onPress={() => props.openUrl(link.url)}
            />
          ) : null}
        </View>
      </View>
    </ScrollView>
  );
}

function Button(props: {
  look: Look;
  label: string;
  primary?: boolean;
  testID: string;
  onPress: () => void;
}) {
  const { colors } = props.look;
  return (
    <Pressable
      accessibilityRole="button"
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: props.primary ? colors.accent : colors.border,
        backgroundColor: props.primary
          ? colors.accent
          : pressed
            ? colors.surface2
            : colors.surface1,
      })}
    >
      <Text
        style={{
          color: props.primary ? colors.accentForeground : colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
