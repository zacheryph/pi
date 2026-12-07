// Settings > Plugins > Now Playing: which player to control and the artwork lookup.
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { AppPreference } from "../shared/player-schema.ts";
import { nowPlayingSettings } from "../shared/rpc.ts";

const APP_OPTIONS: readonly { label: string; value: AppPreference }[] = [
  { label: "Whichever is playing", value: "auto" },
  { label: "Spotify", value: "spotify" },
  { label: "Apple Music", value: "music" },
];

export function NowPlayingSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(nowPlayingSettings);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      </View>
    );
  }
  const { values, revision } = settings;
  return (
    <SettingsSection title="Now Playing">
      <SettingsCard>
        <SettingsSelect
          label="Music player"
          hint="On Linux and Windows, Whichever is playing also controls browsers, VLC and other players."
          value={values.app}
          options={APP_OPTIONS}
          disabled={settings.saving}
          onValueChange={(app) => void settings.save({ ...values, app }, revision)}
        />
        <SettingsSwitch
          label="Find album art for streamed Apple Music tracks"
          hint="Sends the artist and title to Apple's iTunes Search."
          value={values.artworkLookup}
          disabled={settings.saving}
          onValueChange={(artworkLookup) =>
            void settings.save({ ...values, artworkLookup }, revision)
          }
        />
        {settings.saveError === null ? null : (
          <SettingsRow label="Not saved" error={settings.saveError} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
