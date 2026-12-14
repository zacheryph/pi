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
import { changedElsewhere, draftOf, settingsOf, type JiraDraft } from "./settings-model.ts";

export function WorkSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(jiraSettings);
  const draft = useRef<JiraDraft | null>(null);
  /** The revision the draft started from, and whether anything was typed since. */
  const base = useRef<string | null>(null);
  const edited = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Bumped when edits are dropped, so the uncontrolled inputs remount with the saved values. */
  const [resets, setResets] = useState(0);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      </View>
    );
  }
  const { values, revision } = settings;
  // Edits are kept in a draft and saved together; it starts from what is saved, and follows
  // what another client saves until something is typed.
  if (!edited.current) {
    draft.current = null;
    base.current = revision;
  }
  const current = (draft.current ??= draftOf(values));
  base.current ??= revision;
  const stale = changedElsewhere(base.current, revision, edited.current);
  const edit = (change: Partial<JiraDraft>) => {
    // Typing does not re-render, so build on the latest draft, not this render's copy.
    draft.current = { ...(draft.current ?? current), ...change };
    edited.current = true;
    setProblem(null);
  };
  const discard = () => {
    draft.current = null;
    edited.current = false;
    setProblem(null);
    setResets((count) => count + 1);
  };
  const save = async () => {
    const result = settingsOf(draft.current ?? current, values.enabled);
    if (!result.ok) return setProblem(result.error);
    if (await settings.save(result.values, revision)) discard();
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
          key={`site-${revision}-${resets}`}
          initialValue={current.site}
          onChangeText={(site) => edit({ site })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Project keys"
          hint="Only tickets in these projects, separated by commas. Empty means every project."
          key={`projectKeys-${revision}-${resets}`}
          initialValue={current.projectKeys}
          onChangeText={(projectKeys) => edit({ projectKeys })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Refresh every (minutes)"
          hint="While Work's Tickets are open: 1 to 120."
          key={`refreshMinutes-${revision}-${resets}`}
          initialValue={current.refreshMinutes}
          onChangeText={(refreshMinutes) => edit({ refreshMinutes })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Sprint field"
          hint="Such as customfield_10020. Empty finds it by itself."
          key={`sprintField-${revision}-${resets}`}
          initialValue={current.sprintField}
          onChangeText={(sprintField) => edit({ sprintField })}
          disabled={settings.saving}
        />
        <SettingsInput
          label="Agent prompt"
          hint="Used when starting an agent from a ticket: {{key}}, {{summary}}, {{url}}, {{description}}, {{comments}}. Write a line break as \n."
          key={`promptTemplate-${revision}-${resets}`}
          initialValue={current.promptTemplate}
          onChangeText={(promptTemplate) => edit({ promptTemplate })}
          disabled={settings.saving}
        />
        {stale ? (
          <SettingsAction
            label="Changed elsewhere"
            actionLabel="Discard my edits"
            onPress={discard}
            disabled={settings.saving}
          />
        ) : null}
        <SettingsAction
          label="Save"
          actionLabel={stale ? "Replace what was saved" : "Save"}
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
