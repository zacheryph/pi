/**
 * The launch sheet for **Start agent**: the prompt's own text, where the agent runs, provider and
 * model. The state and the rules are in `start.ts`; this draws them. The default prompt itself is
 * built by the server from the settings template when you press Start, so the sheet says so
 * instead of showing a copy that could go stale.
 */
import { Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";

import { Button, Message, type Look } from "./pane.tsx";
import {
  branchPreview,
  startBlocker,
  type Placement,
  type StartSheet,
  type StartSheetState,
} from "./start.ts";

/** What the sheet does once an agent exists: show it. */
export interface StartSheetProps {
  look: Look;
  sheet: StartSheet;
  /** Open the agent that was started. */
  onStarted(agent: { agentId: string; workspaceId: string }): void;
}

export function StartSheetModal(props: StartSheetProps) {
  const { sheet } = props;
  const state = useSyncExternalStore(sheet.listen, sheet.get);
  const { ticket } = state;
  const submit = () => {
    void (async () => {
      const result = await sheet.submit();
      if (result?.ok) {
        sheet.close();
        props.onStarted({ agentId: result.agentId, workspaceId: result.workspaceId });
      }
    })();
  };
  return (
    <Modal
      title={ticket ? `Start an agent on ${ticket.key}` : "Start an agent"}
      open={ticket !== null}
      onOpenChange={(open) => {
        if (!open) sheet.close();
      }}
    >
      <Modal.Content>
        {ticket ? <Body {...props} state={state} onSubmit={submit} /> : null}
      </Modal.Content>
    </Modal>
  );
}

function Body(props: StartSheetProps & { state: StartSheetState; onSubmit: () => void }) {
  const { look, sheet, state } = props;
  const { colors } = look;
  const ticket = state.ticket;
  if (!ticket) return null;
  const blocker = startBlocker(state);
  const provider = state.providers.find((each) => each.id === state.providerId);
  const workspace = state.workspaces.find((each) => each.id === state.workspaceId);
  return (
    <View testID="work-start-sheet" style={{ gap: 14 }}>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 14 }}>
        {ticket.summary}
      </Text>
      <Message
        look={look}
        text="The agent gets the ticket's key, summary, description, link and latest comments, then these instructions. Your text is added after them."
      />
      <Field look={look} label="Your text (optional)">
        <TextInput
          testID="work-start-extra"
          accessibilityLabel="Your text, added to the prompt"
          multiline
          maxLength={20_000}
          value={state.extra}
          editable={!state.starting}
          onChangeText={(value) => sheet.setExtra(value)}
          placeholder="Anything the agent should know or do differently"
          placeholderTextColor={colors.foregroundMuted}
          style={{
            padding: 10,
            minHeight: 90,
            maxHeight: 220,
            fontSize: 14,
            lineHeight: 20,
            color: colors.foreground,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 8,
            textAlignVertical: "top",
          }}
        />
      </Field>
      <Field look={look} label="Where it runs">
        <Chips
          look={look}
          disabled={state.starting}
          selected={state.placement}
          options={[
            { id: "current", label: "Current workspace" },
            { id: "worktree", label: "New worktree" },
          ]}
          testID="work-start-placement"
          onSelect={(id) => sheet.setPlacement(id as Placement)}
        />
        {state.placement === "worktree" ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {`Branch ${branchPreview(ticket)}${workspace ? ` in ${workspace.projectName}` : ""}`}
          </Text>
        ) : null}
      </Field>
      <Field
        look={look}
        label={state.placement === "worktree" ? "Project of this workspace" : "Workspace"}
      >
        {state.workspaces.length ? (
          <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
            <Chips
              look={look}
              disabled={state.starting}
              selected={state.workspaceId}
              options={state.workspaces.map((each) => ({
                id: each.id,
                label: `${each.name} · ${each.projectName}`,
              }))}
              testID="work-start-workspace"
              onSelect={(value) => sheet.setWorkspace(value)}
            />
          </ScrollView>
        ) : (
          <Message look={look} text={state.loading ? "Loading workspaces…" : "No workspace."} />
        )}
      </Field>
      <Field look={look} label="Provider">
        {state.providers.length ? (
          <Chips
            look={look}
            disabled={state.starting}
            selected={state.providerId}
            options={state.providers.map((each) => ({ id: each.id, label: each.label }))}
            testID="work-start-provider"
            onSelect={(value) => sheet.setProvider(value)}
          />
        ) : (
          <Message look={look} text={state.loading ? "Loading providers…" : "None ready."} />
        )}
      </Field>
      {provider ? (
        <Field look={look} label="Model">
          <ScrollView style={{ maxHeight: 130 }} nestedScrollEnabled>
            <Chips
              look={look}
              disabled={state.starting}
              selected={state.modelId}
              options={provider.models.map((each) => ({ id: each.id, label: each.label }))}
              testID="work-start-model"
              onSelect={(value) => sheet.setModel(value)}
            />
          </ScrollView>
        </Field>
      ) : null}
      {state.loadError ? <Message look={look} tone="error" text={state.loadError} /> : null}
      {state.error ? <Message look={look} tone="error" text={state.error.message} /> : null}
      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        <Button
          look={look}
          label="Cancel"
          disabled={state.starting}
          testID="work-start-cancel"
          onPress={() => sheet.close()}
        />
        <Button
          look={look}
          primary
          label={state.starting ? "Starting…" : state.error ? "Try again" : "Start agent"}
          disabled={blocker !== null}
          testID="work-start-submit"
          onPress={props.onSubmit}
        />
      </View>
    </View>
  );
}

function Field(props: { look: Look; label: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: props.look.colors.foreground, fontSize: 13, fontWeight: "600" }}>
        {props.label}
      </Text>
      {props.children}
    </View>
  );
}

function Chips(props: {
  look: Look;
  options: { id: string; label: string }[];
  selected: string | null;
  disabled?: boolean;
  testID: string;
  onSelect(id: string): void;
}) {
  const { colors } = props.look;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityRole="radiogroup">
      {props.options.map((option) => {
        const active = option.id === props.selected;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="radio"
            accessibilityState={{ selected: active, disabled: !!props.disabled }}
            disabled={props.disabled}
            testID={`${props.testID}-${option.id}`}
            onPress={() => props.onSelect(option.id)}
            style={({ pressed }) => ({
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: active ? colors.accent : colors.border,
              backgroundColor: active || pressed ? colors.surface2 : "transparent",
              opacity: props.disabled ? 0.6 : 1,
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                color: active ? colors.foreground : colors.foregroundMuted,
                fontSize: 12,
                fontWeight: active ? "600" : "400",
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
