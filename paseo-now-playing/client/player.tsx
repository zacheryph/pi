// The Default player: artwork and track, a seek bar, the transport row and
// volume, drawn with Paseo's theme colors.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { Control } from "../shared/player-schema.ts";
import { REPEAT_LABELS, formatTime, playerActions, type ReadyPlayer } from "./controls.ts";
import { Slider } from "./slider.tsx";

type Colors = PluginTheme["colors"];

function Artwork({ url, colors }: { url: string | null; colors: Colors }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return (
    <View
      style={{
        width: 44,
        height: 44,
        borderRadius: 6,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.surface2,
      }}
    >
      {url !== null && !failed ? (
        <Image
          source={{ uri: url }}
          accessibilityIgnoresInvertColors
          onError={() => setFailed(true)}
          style={{ width: 44, height: 44 }}
        />
      ) : (
        <Icon name="Music" size={18} color={colors.foregroundMuted} />
      )}
    </View>
  );
}

function ControlButton(props: {
  label: string;
  icon: string;
  onPress: () => void;
  colors: Colors;
  active?: boolean;
}) {
  const { label, icon, onPress, colors, active } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={active === undefined ? undefined : { selected: active }}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({
        width: 32,
        height: 32,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={active ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}

function Row({ children, gap = 8 }: { children: ReactNode; gap?: number }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap }}>{children}</View>;
}

export function DefaultPlayer(props: {
  player: ReadyPlayer;
  artworkUrl: string | null;
  send: (control: Control) => void;
  colors: Colors;
}) {
  const { player, artworkUrl, send, colors } = props;
  const { appName, track, state, positionSec, volume, shuffling, repeat, repeatModes } = player;
  const actions = useMemo(
    () => playerActions({ shuffling, repeat, repeatModes }, send),
    [send, shuffling, repeat, repeatModes],
  );
  useEffect(() => () => actions.dispose(), [actions]);
  const playing = state === "playing";
  const time = {
    fontSize: 10,
    color: colors.foregroundMuted,
    fontVariant: ["tabular-nums" as const],
  };

  return (
    <View style={{ gap: 10 }}>
      <Row gap={10}>
        <Artwork url={artworkUrl} colors={colors} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ fontSize: 14, fontWeight: "500", color: colors.foreground }}
          >
            {track?.name ?? "Nothing playing"}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {track === null ? `Pick something in ${appName}` : track.artist}
          </Text>
          <Text
            numberOfLines={1}
            style={{ fontSize: 10, color: colors.foregroundMuted, opacity: 0.75 }}
          >
            {appName}
          </Text>
        </View>
      </Row>

      {track === null ? null : (
        <Row>
          <Text style={[time, { width: 32, textAlign: "right" }]}>{formatTime(positionSec)}</Text>
          <Slider
            label="Seek"
            value={positionSec}
            max={track.durationSec}
            step={5}
            valueText={`${formatTime(positionSec)} of ${formatTime(track.durationSec)}`}
            trackColor={colors.surface2}
            fillColor={colors.foreground}
            onCommit={actions.seek}
          />
          <Text style={[time, { width: 32 }]}>{formatTime(track.durationSec)}</Text>
        </Row>
      )}

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <ControlButton
          label={shuffling ? "Turn shuffle off" : "Turn shuffle on"}
          icon="Shuffle"
          active={shuffling}
          onPress={actions.toggleShuffle}
          colors={colors}
        />
        <ControlButton
          label="Previous track"
          icon="SkipBack"
          onPress={actions.previous}
          colors={colors}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={playing ? "Pause" : "Play"}
          onPress={actions.toggle}
          style={({ pressed }) => ({
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.accent,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Icon name={playing ? "Pause" : "Play"} size={16} color={colors.accentForeground} />
        </Pressable>
        <ControlButton
          label="Next track"
          icon="SkipForward"
          onPress={actions.next}
          colors={colors}
        />
        <ControlButton
          label={`${REPEAT_LABELS[repeat]}. Change repeat.`}
          icon={repeat === "one" ? "Repeat1" : "Repeat"}
          active={repeat !== "off"}
          onPress={actions.cycleRepeat}
          colors={colors}
        />
      </View>

      {volume === null ? null : (
        <Row>
          <Icon
            name={volume === 0 ? "VolumeX" : "Volume2"}
            size={14}
            color={colors.foregroundMuted}
          />
          <Slider
            label="Volume"
            value={volume}
            max={100}
            step={5}
            valueText={`${volume}%`}
            trackColor={colors.surface2}
            fillColor={colors.foreground}
            onInput={actions.volumeInput}
            onCommit={actions.volumeCommit}
          />
        </Row>
      )}
    </View>
  );
}
