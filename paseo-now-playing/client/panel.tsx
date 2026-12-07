// The popover the sidebar footer row opens: watches the player while it is
// open and shows the Default player, or what keeps it from showing.
import type { PluginPopoverProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { APP_NAMES } from "../shared/player-schema.ts";
import type { Control, Player, Track } from "../shared/player-schema.ts";
import { playerArtwork, playerControl, playerWatch } from "../shared/rpc.ts";
import { notice } from "./controls.ts";
import { DefaultPlayer } from "./player.tsx";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Web artwork is a URL. Other artwork loads once per track over RPC. */
function useArtworkUrl(artwork: Track["artwork"] | undefined): string | null {
  const load = useRpc(playerArtwork);
  const loadRef = useRef(load);
  loadRef.current = load;
  const key = artwork == null || artwork.kind === "url" ? null : artwork.key;
  const [loaded, setLoaded] = useState<{ key: string; url: string | null } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    loadRef.current({ key }).then(
      ({ url }) => {
        if (!cancelled) setLoaded({ key, url });
      },
      () => {
        if (!cancelled) setLoaded({ key, url: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);
  if (artwork == null) return null;
  if (artwork.kind === "url") return artwork.url === "" ? null : artwork.url;
  return loaded?.key === artwork.key ? loaded.url : null;
}

export function NowPlayingPanel({ theme, layout }: PluginPopoverProps) {
  const { colors } = theme;
  const [player, setPlayer] = useState<Player | null>(null);
  const [error, setError] = useState<string | null>(null);
  const control = useRpc(playerControl);
  const controlRef = useRef(control);
  controlRef.current = control;
  const watch = useSubscription(playerWatch, {}, (event) => {
    if (event.type === "player") {
      setPlayer(event.player);
      setError(null);
    } else {
      setError(event.message);
    }
  });
  // The server pushes the state after a control to every open panel, this one included.
  const send = useCallback((action: Control) => {
    controlRef.current(action).then(
      () => setError(null),
      (cause: unknown) => setError(messageOf(cause)),
    );
  }, []);
  const artworkUrl = useArtworkUrl(player?.status === "ready" ? player.track?.artwork : undefined);

  let body: ReactNode;
  if (player === null) {
    body =
      error === null && watch.status !== "error" ? (
        <Notice text="Connecting…" colors={colors} />
      ) : null;
  } else if (player.status === "ready") {
    body = <DefaultPlayer player={player} artworkUrl={artworkUrl} send={send} colors={colors} />;
  } else {
    const launchApp = player.status === "not-running" ? player.launchApp : null;
    body = (
      <Notice text={notice(player)} colors={colors}>
        {launchApp === null ? null : (
          <Pressable
            accessibilityRole="button"
            onPress={() => send({ action: "play" })}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              alignSelf: "flex-start",
              gap: 6,
              marginTop: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: colors.accent,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Icon name="Play" size={14} color={colors.accentForeground} />
            <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accentForeground }}>
              Open {APP_NAMES[launchApp]}
            </Text>
          </Pressable>
        )}
      </Notice>
    );
  }
  const problem = error ?? (watch.status === "error" ? watch.error.message : null);

  return (
    <View
      testID="now-playing-panel"
      // The popover draws the frame and padding; the panel only sets a width on wide layouts.
      style={{ width: layout.compact ? undefined : 260 }}
    >
      {body}
      {problem === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ marginTop: body === null ? 0 : 8, fontSize: 12, color: colors.statusDanger }}
        >
          {problem}
        </Text>
      )}
    </View>
  );
}

function Notice(props: {
  text: string | null;
  colors: PluginPopoverProps["theme"]["colors"];
  /** An action under the text. */
  children?: ReactNode;
}) {
  return (
    <View accessibilityRole="summary" style={{ paddingVertical: 4 }}>
      <Text style={{ fontSize: 12, color: props.colors.foregroundMuted }}>{props.text}</Text>
      {props.children}
    </View>
  );
}
