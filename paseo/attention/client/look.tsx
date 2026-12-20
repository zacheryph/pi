/** The pieces the screen is drawn from, in Paseo's theme. */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

export interface Look {
  colors: PluginScreenProps["theme"]["colors"];
  /** The inset from the screen's edges, as Paseo's chat has. */
  inset: number;
  /** A phone's width: one column, and choices always one to a line. */
  compact: boolean;
}

export function Button(props: {
  look: Look;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
}) {
  const { colors } = props.look;
  const filled = props.primary && !props.disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: filled ? colors.accent : colors.border,
        backgroundColor: filled
          ? colors.accent
          : pressed || props.disabled
            ? colors.surface2
            : colors.surface1,
      })}
    >
      <Text
        style={{
          color: filled
            ? colors.accentForeground
            : props.disabled
              ? colors.foregroundMuted
              : colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

/** Words that act when pressed: `Change`, `Decline`. */
export function TextButton(props: {
  look: Look;
  label: string;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      hitSlop={8}
    >
      <Text style={{ color: props.look.colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** `AGENT IS STOPPED UNTIL YOU ANSWER` */
export function Heading({ look, text }: { look: Look; text: string }) {
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: look.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "600",
        letterSpacing: 0.4,
        textTransform: "uppercase",
      }}
    >
      {text}
    </Text>
  );
}

export function Card(props: {
  look: Look;
  danger?: boolean;
  testID?: string;
  children: ReactNode;
}) {
  const { colors } = props.look;
  return (
    <View
      testID={props.testID}
      style={{
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: props.danger ? colors.statusDanger : colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      {props.children}
    </View>
  );
}

const LINE = 20;

/** A box that grows with what is typed, up to `maxLines`. */
export function GrowingInput(props: {
  look: Look;
  value: string;
  placeholder: string;
  label: string;
  disabled?: boolean;
  maxLines?: number;
  /** No border of its own, for a box inside another. */
  bare?: boolean;
  testID: string;
  onChange: (text: string) => void;
}) {
  const { colors } = props.look;
  const [content, setContent] = useState(0);
  const max = LINE * (props.maxLines ?? 8);
  const pad = props.bare ? 0 : 8;
  const height = props.value ? Math.min(max, Math.max(LINE, content)) : LINE;
  return (
    <TextInput
      multiline
      accessibilityLabel={props.label}
      value={props.value}
      editable={!props.disabled}
      onChangeText={props.onChange}
      onContentSizeChange={(event) => setContent(event.nativeEvent.contentSize.height - pad * 2)}
      placeholder={props.placeholder}
      placeholderTextColor={colors.foregroundMuted}
      testID={props.testID}
      style={{
        height: height + pad * 2,
        paddingVertical: pad,
        paddingHorizontal: props.bare ? 0 : 12,
        borderRadius: props.bare ? 0 : 8,
        borderWidth: props.bare ? 0 : 1,
        borderColor: colors.border,
        backgroundColor: props.bare ? "transparent" : colors.surface0,
        color: colors.foreground,
        fontSize: 14,
        lineHeight: LINE,
        textAlignVertical: "top",
      }}
    />
  );
}

/** A tick, a dot or neither, in a box (several may be chosen) or a circle (one may). */
export function Mark({ look, on, box }: { look: Look; on: boolean; box: boolean }) {
  const { colors } = look;
  return (
    <View
      style={{
        width: 16,
        height: 16,
        marginTop: 2,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: box ? 4 : 8,
        borderWidth: 1.5,
        borderColor: on ? colors.accent : colors.foregroundMuted,
        backgroundColor: on ? colors.accent : "transparent",
      }}
    >
      {on && box ? <Icon name="Check" size={11} color={colors.accentForeground} /> : null}
      {on && !box ? (
        <View
          style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accentForeground }}
        />
      ) : null}
    </View>
  );
}
