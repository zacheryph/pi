/** The pieces the sidebar and the Homebase screen are drawn from, in Paseo's theme. */
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { STATE_TEXT, type State, type Tone } from "./model.ts";

export type Colors = PluginTheme["colors"];

function isLight(colors: Colors): boolean {
  const [, hex] = /^#([0-9a-f]{6})/i.exec(colors.surface0) ?? [];
  return hex !== undefined && Number.parseInt(hex.slice(2, 4), 16) > 127;
}

/** Paseo's theme has no color for work in progress: these are the blues of its own sidebar. */
const runningColor = (colors: Colors) => (isLight(colors) ? "#268ae0" : "#5caaf6");

/** What is open or under the pointer. A light sidebar is drawn in `surface2` itself. */
export const selectedColor = (colors: Colors) =>
  isLight(colors) ? colors.border : colors.surface2;

export const toneColor = (colors: Colors, tone: Tone) =>
  tone === "need"
    ? colors.statusWarning
    : tone === "run"
      ? runningColor(colors)
      : colors.foregroundMuted;

const DOT = 8;

/** A workspace's state: filled when it is news, a ring while it works, small once it is read. */
export function StateDot({ colors, state }: { colors: Colors; state: State }) {
  const color = {
    failed: colors.statusDanger,
    "needs-you": colors.statusWarning,
    working: runningColor(colors),
    waiting: runningColor(colors),
    unread: colors.statusSuccess,
    idle: colors.foregroundMuted,
  }[state];
  const dot = (size: number, filled: boolean) => (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: filled ? color : "transparent",
        borderWidth: filled ? 0 : 1.5,
        borderColor: color,
      }}
    />
  );
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={STATE_TEXT[state]}
      style={{ width: 14, height: 20, alignItems: "center", justifyContent: "center" }}
    >
      {state === "working" ? (
        <View
          style={{
            width: 14,
            height: 14,
            borderRadius: 7,
            borderWidth: 1.5,
            borderColor: color,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {dot(DOT - 1, true)}
        </View>
      ) : state === "idle" ? (
        <View style={{ opacity: 0.5 }}>{dot(5, true)}</View>
      ) : (
        dot(DOT, state !== "waiting")
      )}
    </View>
  );
}

export function Button(props: {
  colors: Colors;
  label: string;
  /** Says more than `label` does, to a screen reader. */
  hint?: string;
  primary?: boolean;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
}) {
  const { colors } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.hint ?? props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: props.primary ? colors.accent : colors.border,
        backgroundColor: props.primary
          ? colors.accent
          : pressed
            ? colors.surface2
            : colors.surface1,
        opacity: props.disabled ? 0.45 : 1,
      })}
    >
      <Text
        numberOfLines={1}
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

/** A pressable that shows the pointer is over it. */
export function Hoverable(props: {
  colors: Colors;
  label: string;
  testID: string;
  role?: "button" | "menuitem" | "radio";
  checked?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  on?: boolean;
  style?: object;
  onPress: () => void;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole={props.role ?? "button"}
      accessibilityLabel={props.label}
      accessibilityState={{
        ...(props.checked === undefined ? {} : { checked: props.checked }),
        ...(props.expanded === undefined ? {} : { expanded: props.expanded }),
        ...(props.disabled === undefined ? {} : { disabled: props.disabled }),
      }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        borderRadius: 6,
        ...props.style,
        ...(hovered || pressed || props.on ? { backgroundColor: selectedColor(props.colors) } : {}),
      })}
    >
      {props.children}
    </Pressable>
  );
}

export function Note(props: { colors: Colors; text: string; error?: boolean; testID?: string }) {
  return (
    <Text
      testID={props.testID}
      accessibilityLiveRegion="polite"
      style={{
        color: props.error ? props.colors.statusDanger : props.colors.foregroundMuted,
        fontSize: 13,
        lineHeight: 19,
      }}
    >
      {props.text}
    </Text>
  );
}

export interface MenuItem {
  id: string;
  label: string;
  hint?: string;
  icon?: string;
  /** One of several choices: true for the current one. */
  checked?: boolean;
  disabled?: boolean;
  /** Starts a new group. */
  divided?: boolean;
  onPress: () => void;
}

/** A menu below what opened it; its parent places it and closes it. */
export function Menu({ colors, items }: { colors: Colors; items: readonly MenuItem[] }) {
  return (
    <View
      accessibilityRole="menu"
      testID="workspaces-menu"
      style={{
        padding: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
      }}
    >
      {items.map((item) => (
        <View key={item.id}>
          {item.divided ? (
            <View style={{ height: 1, margin: 4, backgroundColor: colors.border }} />
          ) : null}
          <Hoverable
            colors={colors}
            label={item.label}
            testID={`workspaces-menu-${item.id}`}
            role={item.checked === undefined ? "menuitem" : "radio"}
            checked={item.checked}
            disabled={item.disabled}
            onPress={item.onPress}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 8,
              paddingVertical: 7,
            }}
          >
            <View style={{ width: 16 }}>
              {item.checked || item.icon ? (
                <Icon
                  name={item.checked ? "Check" : item.icon!}
                  size={15}
                  color={item.checked ? colors.foreground : colors.foregroundMuted}
                />
              ) : null}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>
                {item.label}
              </Text>
              {item.hint ? (
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {item.hint}
                </Text>
              ) : null}
            </View>
          </Hoverable>
        </View>
      ))}
    </View>
  );
}
