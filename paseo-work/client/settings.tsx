// Settings > Plugins > Work: whether Jira is read, and how.
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Text, View } from "react-native";

import { jiraSettings } from "../shared/jira.ts";
import { draftOf, settingsOf, type JiraDraft } from "./settings-model.ts";

export function WorkSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(jiraSettings);
  const draft = useRef<JiraDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      </View>
    );
  }
  const { values, revision } = settings;
  // Edits are kept in a draft and saved together; it starts from what is saved.
  const current = (draft.current ??= draftOf(values));
  const edit = (change: Partial<JiraDraft>) => {
    // Typing does not re-render, so build on the latest draft, not this render's copy.
    draft.current = { ...(draft.current ?? current), ...change };
    setProblem(null);
  };
  const save = async () => {
    const result = settingsOf(draft.current ?? current, values.enabled);
    if (!result.ok) return setProblem(result.error);
    if (await settings.save(result.values, revision)) draft.current = null;
  };
  return (
    <SettingsSection title="Work">
      <SettingsCard>
        <SettingsSwitch
          label="Read my Jira tickets"
          hint="Through twg, which must be installed and signed in (twg login). Nothing is stored here."
          value={values.enabled}
          disabled={settings.saving}
          onValueChange={(enabled) => void settings.save({ ...values, enabled }, revision)}
        />
        <SettingsInput
          label="Jira site"
          hint="Such as team.atlassian.net. Empty uses twg's profile."
          initialValue={current.site}
          onChangeText={(site) => edit({ site })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Project keys"
          hint="Only tickets in these projects, separated by commas. Empty means every project."
          initialValue={current.projectKeys}
          onChangeText={(projectKeys) => edit({ projectKeys })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Refresh every (minutes)"
          hint="While Work's Tickets are open: 1 to 120."
          initialValue={current.refreshMinutes}
          onChangeText={(refreshMinutes) => edit({ refreshMinutes })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Sprint field"
          hint="Such as customfield_10020. Empty finds it by itself."
          initialValue={current.sprintField}
          onChangeText={(sprintField) => edit({ sprintField })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Agent prompt"
          hint="Used when starting an agent from a ticket: {{key}}, {{summary}}, {{url}}, {{description}}, {{comments}}."
          initialValue={current.promptTemplate}
          onChangeText={(promptTemplate) => edit({ promptTemplate })}
          disabled={settings.saving}
        />
        <SettingsAction
          label="Save"
          actionLabel="Save"
          onPress={() => void save()}
          disabled={settings.saving}
        />
        {problem === null && settings.saveError === null ? null : (
          <SettingsRow label="Not saved" error={problem ?? settings.saveError} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
