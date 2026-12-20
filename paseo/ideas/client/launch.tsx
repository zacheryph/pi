import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { TextInput, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { LaunchDraftInput } from "../shared/models.ts";
import type { IdeaDetail } from "../shared/rpc.ts";
import {
  loadLaunchChoices,
  launchChoiceKey,
  type LaunchChoices,
  type LoadChoices,
} from "./launch-choices.ts";
import type { LaunchController } from "./launch-state.ts";
import {
  Button,
  DraftStatus,
  Note,
  WorkspacePicker,
  type Colors,
  type LoadWorkspaces,
  type ResolveWorkspace,
} from "./ui.tsx";

export interface LaunchActions {
  controller(id: string): LaunchController;
  choices: LoadChoices;
  loadWorkspaces: LoadWorkspaces;
  resolveWorkspace: ResolveWorkspace;
  back(): void;
}
export function LaunchForm({
  id,
  actions,
  host,
}: {
  id: string;
  actions: LaunchActions;
  host: PluginScreenProps;
}) {
  const controller = actions.controller(id);
  const view = useSyncExternalStore(controller.listen, controller.get);
  const draft = useSyncExternalStore(controller.draft.listen, controller.draft.get);
  const colors = host.theme.colors;
  const [choices, setChoices] = useState<LaunchChoices | null>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const value = draft.value;
  const frozen =
    view.busy || view.checking || !!view.idea?.launch || view.idea?.archivedAt !== null;
  const choiceKey = value ? launchChoiceKey(value) : "";
  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);
  useEffect(() => {
    let active = true;
    const current = controller.draft.get().value;
    setChoices(null);
    setChoiceError(null);
    if (!current || !current.workspaceId || frozen) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadLaunchChoices(current, actions.choices)
      .then(
        (next) => {
          if (!active) return;
          setChoices(next);
          // Only missing host defaults are filled; stale saved selections require a choice.
          if (next?.defaults) {
            const latest = controller.draft.get();
            if (
              latest.value &&
              latest.status !== "conflict" &&
              launchChoiceKey(latest.value) === choiceKey
            )
              controller.draft.change({ ...latest.value, ...next.defaults });
          }
        },
        (error) => {
          if (active) setChoiceError(error instanceof Error ? error.message : String(error));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [actions.choices, controller, choiceKey, frozen, refresh]);
  const update = (patch: Partial<LaunchDraftInput>) => {
    if (value && !frozen) controller.draft.change({ ...value, ...patch });
  };
  const open = (idea: IdeaDetail | null) => {
    if (idea?.launch?.status === "started")
      host.navigation?.openAgent({ agentId: idea.launch.agentId });
  };
  const launch = view.idea?.launch;
  const model = choices?.value.models.find(({ id: modelId }) => modelId === value?.model);
  const field = {
    padding: 12,
    fontSize: 14,
    color: colors.foreground,
    backgroundColor: colors.surface1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
  };
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: host.layout.compact ? 16 : 24, alignItems: "center" }}
    >
      <View testID="ideas-launch" style={{ width: "100%", maxWidth: 760, gap: 20 }}>
        <View style={{ alignItems: "flex-start" }}>
          <Button
            colors={colors}
            label="Back to ideas"
            testID="ideas-launch-back"
            disabled={view.busy}
            onPress={() => {
              void (async () => {
                if (!draft.dirty || (await controller.draft.flush())) actions.back();
              })();
            }}
          />
        </View>
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 24, fontWeight: "600", color: colors.foreground }}>
            Review and start
          </Text>
          <Note colors={colors} text="Shape the prompt, then start an agent when you’re ready." />
        </View>
        {view.idea ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
            {view.idea.text}
          </Text>
        ) : null}
        <View style={{ gap: 8 }}>
          <Label colors={colors} text="Prompt" />
          <TextInput
            testID="ideas-launch-prompt"
            accessibilityLabel="Agent prompt"
            multiline
            maxLength={100000}
            value={value?.prompt ?? ""}
            editable={!!value && !frozen}
            onChangeText={(prompt) => update({ prompt })}
            style={{
              ...field,
              minHeight: 180,
              maxHeight: 420,
              lineHeight: 22,
              textAlignVertical: "top",
            }}
          />
        </View>
        <View style={{ gap: 8 }}>
          <Label colors={colors} text="Title (optional)" />
          <TextInput
            testID="ideas-launch-title"
            accessibilityLabel="Agent title"
            maxLength={200}
            value={value?.title ?? ""}
            editable={!!value && !frozen}
            onChangeText={(title) => update({ title })}
            style={field}
          />
        </View>
        {value ? (
          <WorkspacePicker
            colors={colors}
            placement={{
              workspaceId: value.workspaceId,
              projectId: view.idea?.placement.projectId ?? null,
            }}
            disabled={frozen}
            load={actions.loadWorkspaces}
            resolve={actions.resolveWorkspace}
            onChange={(placement) =>
              update({
                workspaceId: placement.workspaceId,
                provider: null,
                model: null,
                modeId: null,
                thinkingOptionId: null,
                options: {},
              })
            }
          />
        ) : null}
        {!frozen && value && !value.workspaceId ? (
          <Note
            colors={colors}
            text="Choose a workspace before starting. A project preference does not select one."
          />
        ) : null}
        {!frozen && choices ? (
          <View style={{ gap: 16 }}>
            <Choice
              colors={colors}
              label="Provider"
              testID="ideas-launch-provider"
              value={value?.provider ?? null}
              options={choices.value.providers.map((provider) => ({
                id: provider.id,
                label:
                  provider.status === "ready"
                    ? provider.label
                    : `${provider.label} · ${provider.status}`,
                disabled: provider.status !== "ready",
              }))}
              onChange={(provider) =>
                update({ provider, model: null, modeId: null, thinkingOptionId: null, options: {} })
              }
            />
            {choices.value.models.length || value?.model ? (
              <Choice
                colors={colors}
                label="Model"
                testID="ideas-launch-model"
                value={value?.model ?? null}
                options={choices.value.models}
                onChange={(next) => update({ model: next, thinkingOptionId: null, options: {} })}
              />
            ) : null}
            {choices.value.modes.length || value?.modeId ? (
              <Choice
                colors={colors}
                label="Mode"
                testID="ideas-launch-mode"
                value={value?.modeId ?? null}
                options={[{ id: null, label: "Provider default" }, ...choices.value.modes]}
                onChange={(modeId) => update({ modeId, options: {} })}
              />
            ) : null}
            {model?.thinkingOptions.length || value?.thinkingOptionId ? (
              <Choice
                colors={colors}
                label="Thinking"
                testID="ideas-launch-thinking"
                value={value?.thinkingOptionId ?? null}
                options={[{ id: null, label: "Model default" }, ...(model?.thinkingOptions ?? [])]}
                onChange={(thinkingOptionId) => update({ thinkingOptionId, options: {} })}
              />
            ) : null}
            {choices.value.controls.map((control) => (
              <View key={control.key} style={{ gap: 6 }}>
                {control.type === "toggle" ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <Label colors={colors} text={control.label} />
                    <Switch
                      testID={`ideas-launch-option-${control.key}`}
                      accessibilityLabel={control.label}
                      value={value?.options[control.key] === true}
                      onValueChange={(enabled) =>
                        update({ options: { ...value!.options, [control.key]: enabled } })
                      }
                      trackColor={{ true: colors.accent, false: colors.surface2 }}
                    />
                  </View>
                ) : (
                  <Choice
                    colors={colors}
                    label={control.label}
                    testID={`ideas-launch-option-${control.key}`}
                    value={
                      typeof value?.options[control.key] === "string"
                        ? (value.options[control.key] as string)
                        : null
                    }
                    options={control.choices.map((choice) => ({
                      id: choice.value,
                      label: choice.label,
                    }))}
                    onChange={(selected) =>
                      selected !== null &&
                      update({ options: { ...value!.options, [control.key]: selected } })
                    }
                  />
                )}
                {control.description ? <Note colors={colors} text={control.description} /> : null}
              </View>
            ))}
          </View>
        ) : null}
        {frozen && value?.provider ? (
          <View style={{ gap: 6 }}>
            <Label colors={colors} text="Saved agent settings" />
            <Note
              colors={colors}
              text={[value.provider, value.model, value.modeId, value.thinkingOptionId]
                .filter(Boolean)
                .join(" · ")}
            />
            {Object.entries(value.options).map(([key, option]) => (
              <Note
                key={key}
                colors={colors}
                text={`${key}: ${typeof option === "string" ? option : JSON.stringify(option)}`}
              />
            ))}
          </View>
        ) : null}
        {!frozen && loading ? <Note colors={colors} text="Loading host choices…" /> : null}
        {!frozen && (choiceError || choices?.issue) ? (
          <Note
            colors={colors}
            error
            text={choiceError ?? choices!.issue!}
            testID="ideas-launch-choice-error"
          />
        ) : null}
        {!frozen && value?.workspaceId ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              colors={colors}
              label="Refresh choices"
              onPress={() => setRefresh((was) => was + 1)}
            />
            {choices?.issue && Object.keys(value.options).length ? (
              <Button
                colors={colors}
                label="Reset provider options"
                onPress={() => update({ options: {} })}
              />
            ) : null}
          </View>
        ) : null}
        {!launch && !view.checking ? (
          <DraftStatus colors={colors} controller={controller.draft} />
        ) : null}
        {view.error ? (
          <Note colors={colors} error text={view.error} testID="ideas-launch-error" />
        ) : null}
        {view.idea?.archivedAt !== null && view.idea ? (
          <Note
            colors={colors}
            text="This idea is archived. Restore it from Ideas before continuing."
          />
        ) : view.busy || view.checking ? (
          <View style={{ gap: 10 }}>
            <Note
              colors={colors}
              text={
                view.busy
                  ? "Starting… Your saved launch stays reserved until confirmed."
                  : "Checking the saved launch. Your edits are preserved; no new launch can start."
              }
              testID="ideas-launch-starting"
            />
            {!view.busy ? (
              <Button
                colors={colors}
                label="Check launch status"
                onPress={() => void controller.refresh()}
              />
            ) : null}
          </View>
        ) : launch?.status === "started" ? (
          <View style={{ gap: 10 }}>
            <Note colors={colors} text="Agent started. This idea stays linked to the same agent." />
            {host.navigation ? (
              <Button
                colors={colors}
                primary
                label="Open agent"
                testID="ideas-launch-open"
                onPress={() =>
                  void controller.refresh().then((ok) => ok && open(controller.get().idea))
                }
              />
            ) : null}
          </View>
        ) : launch?.status === "missing" ? (
          <Note
            colors={colors}
            text="The linked agent is no longer available. This idea cannot create a replacement agent."
          />
        ) : launch ? (
          <View style={{ gap: 10 }}>
            <Note
              colors={colors}
              text={
                launch.error ?? "This saved launch needs recovery. Its agent identity is preserved."
              }
            />
            <Button
              colors={colors}
              primary
              label="Recover saved launch"
              testID="ideas-launch-recover"
              onPress={() => void controller.recover().then(open)}
            />
          </View>
        ) : (
          <View style={{ alignItems: "flex-start" }}>
            <Button
              colors={colors}
              primary
              label="Start agent"
              testID="ideas-launch-submit"
              disabled={
                !view.idea ||
                !value?.prompt.trim() ||
                !value.workspaceId ||
                !value.provider ||
                !value.model ||
                loading ||
                !choices ||
                !!choiceError ||
                !!choices.issue ||
                draft.status === "conflict" ||
                draft.status === "loading"
              }
              onPress={() => void controller.submit().then(open)}
            />
          </View>
        )}
      </View>
    </ScrollView>
  );
}
function Label({ colors, text }: { colors: Colors; text: string }) {
  return <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{text}</Text>;
}
function Choice({
  colors,
  label,
  testID,
  value,
  options,
  onChange,
}: {
  colors: Colors;
  label: string;
  testID: string;
  value: string | null;
  options: { id: string | null; label: string; disabled?: boolean }[];
  onChange: (value: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const chosen = options.find(({ id }) => id === value);
  return (
    <View style={{ gap: 8 }}>
      <Label colors={colors} text={label} />
      <Button
        colors={colors}
        label={
          chosen?.label ?? (value ? `${value} · unavailable` : `Choose ${label.toLowerCase()}`)
        }
        testID={testID}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 7,
            overflow: "hidden",
          }}
        >
          <ScrollView style={{ maxHeight: 240 }}>
            {options.map((option) => (
              <Pressable
                key={option.id ?? "default"}
                testID={`${testID}-${option.id ?? "default"}`}
                accessibilityRole="button"
                accessibilityState={{ selected: option.id === value, disabled: !!option.disabled }}
                disabled={option.disabled}
                onPress={() => {
                  onChange(option.id);
                  setExpanded(false);
                }}
                style={{
                  padding: 12,
                  minHeight: 44,
                  backgroundColor: option.id === value ? colors.surface2 : colors.surface1,
                  opacity: option.disabled ? 0.45 : 1,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 13 }}>{option.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
