/** Settings > Plugins > Workspaces: where Homebase is on this host. */
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View } from "react-native";

import { DEFAULT_HOMEBASE, workspacesSettings } from "../shared/settings.ts";
import type { HomebaseStore } from "./homebase.ts";
import { Note } from "./look.tsx";

export function createSettings(homebase: HomebaseStore) {
  return function WorkspacesSettings({ theme }: PluginSurfaceProps) {
    const settings = useSettings(workspacesSettings);
    const [typed, setTyped] = useState<string>();
    if (settings.status === "loading") return <Loading />;
    if (settings.status !== "ready")
      return (
        <View style={{ padding: 16 }}>
          <Note colors={theme.colors} error text={settings.error ?? "Settings are unavailable"} />
        </View>
      );
    const { values, revision } = settings;
    const path = (typed ?? values.homebase).trim();
    return (
      <SettingsSection title="Homebase">
        <SettingsCard>
          <SettingsInput
            label="Directory"
            hint="Holds your projects. An absolute path on this host, or one under ~/."
            initialValue={values.homebase}
            placeholder={DEFAULT_HOMEBASE}
            onChangeText={setTyped}
            disabled={settings.saving}
            error={settings.saveError}
          />
          <SettingsAction
            label="Use this directory"
            hint="What is in the old one stays where it is."
            actionLabel="Save"
            disabled={settings.saving || !path || path === values.homebase}
            onPress={() =>
              void settings
                .save({ ...values, homebase: path }, revision)
                .then((saved) => (saved ? homebase.refresh() : undefined))
            }
          />
        </SettingsCard>
      </SettingsSection>
    );
  };
}
