import { Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore, useState } from "react";
import { Text, View } from "react-native";
import type { CaptureDraftInput } from "../shared/models.ts";
import type { DraftController } from "./draft.ts";
import {
  Button,
  DraftStatus,
  Note,
  WorkspacePicker,
  type Colors,
  type LoadWorkspaces,
  type ResolveWorkspace,
} from "./ui.tsx";

export interface CaptureSession {
  key: string;
  controller: DraftController<CaptureDraftInput>;
}
export function Capture({
  session,
  colors,
  loadWorkspaces,
  resolveWorkspace,
  onClose,
  onSave,
}: {
  session: CaptureSession | null;
  colors: Colors;
  loadWorkspaces: LoadWorkspaces;
  resolveWorkspace: ResolveWorkspace;
  onClose: () => Promise<boolean>;
  onSave: (reviewAfter?: boolean) => Promise<boolean>;
}) {
  return (
    <Modal
      title="New idea"
      open={session !== null}
      onOpenChange={(open) => {
        if (!open) void onClose();
      }}
    >
      <Modal.Content>
        {session ? (
          <CaptureForm
            key={session.key}
            session={session}
            colors={colors}
            loadWorkspaces={loadWorkspaces}
            resolveWorkspace={resolveWorkspace}
            onClose={onClose}
            onSave={onSave}
          />
        ) : null}
      </Modal.Content>
    </Modal>
  );
}
function CaptureForm({
  session,
  colors,
  loadWorkspaces,
  resolveWorkspace,
  onClose,
  onSave,
}: {
  session: CaptureSession;
  colors: Colors;
  loadWorkspaces: LoadWorkspaces;
  resolveWorkspace: ResolveWorkspace;
  onClose: () => Promise<boolean>;
  onSave: (reviewAfter?: boolean) => Promise<boolean>;
}) {
  const { controller } = session;
  const draft = useSyncExternalStore(controller.listen, controller.get);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = async (work: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View testID="ideas-capture" style={{ gap: 16 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Keep a thought for later.</Text>
      <TextInput
        autoFocus
        testID="ideas-capture-text"
        accessibilityLabel="Idea text"
        placeholder="What’s on your mind?"
        placeholderTextColor={colors.foregroundMuted}
        multiline
        maxLength={4000}
        value={draft.value?.text ?? ""}
        editable={!busy && draft.value !== null}
        onChangeText={(text) => draft.value && controller.change({ ...draft.value, text })}
        style={{
          minHeight: 120,
          maxHeight: 280,
          padding: 12,
          fontSize: 15,
          lineHeight: 22,
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 8,
          textAlignVertical: "top",
        }}
      />
      {draft.value ? (
        <WorkspacePicker
          colors={colors}
          placement={draft.value.placement}
          load={loadWorkspaces}
          resolve={resolveWorkspace}
          disabled={busy}
          onChange={(placement) => controller.change({ ...draft.value!, placement })}
        />
      ) : null}
      <DraftStatus colors={colors} controller={controller} />
      {error ? <Note colors={colors} text={error} error testID="ideas-capture-error" /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
        <Button
          colors={colors}
          label="Close"
          testID="ideas-capture-close"
          disabled={busy}
          onPress={() => void action(onClose)}
        />
        <Button
          colors={colors}
          label="Save and review"
          testID="ideas-capture-review"
          disabled={busy || !draft.value?.text.trim() || draft.status === "conflict"}
          onPress={() => void action(() => onSave(true))}
        />
        <Button
          colors={colors}
          primary
          label={busy ? "Saving…" : "Save idea"}
          testID="ideas-capture-save"
          disabled={busy || !draft.value?.text.trim() || draft.status === "conflict"}
          onPress={() => void action(onSave)}
        />
      </View>
    </View>
  );
}
