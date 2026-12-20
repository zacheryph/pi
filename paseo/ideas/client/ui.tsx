import { useWorkspace } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput, ScrollView, Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Placement } from "../shared/models.ts";
import type { WorkspaceChoice } from "../shared/rpc.ts";
import { ClientOperationError, type DraftController } from "./draft.ts";

export type Colors = PluginTheme["colors"];
export function Button(props: {
  colors: Colors;
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      testID={props.testID}
      style={({ pressed }) => ({
        minHeight: 38,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: props.primary ? props.colors.accent : props.colors.border,
        backgroundColor: props.primary
          ? props.colors.accent
          : pressed
            ? props.colors.surface2
            : props.colors.surface1,
        opacity: props.disabled ? 0.45 : 1,
        alignItems: "center",
        justifyContent: "center",
      })}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: "500",
          color: props.primary ? props.colors.accentForeground : props.colors.foreground,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
export function Note({
  colors,
  text,
  error,
  testID,
}: {
  colors: Colors;
  text: string;
  error?: boolean;
  testID?: string;
}) {
  return (
    <Text
      testID={testID}
      accessibilityLiveRegion="polite"
      style={{
        fontSize: 13,
        lineHeight: 19,
        color: error ? colors.statusDanger : colors.foregroundMuted,
      }}
    >
      {text}
    </Text>
  );
}
export function DraftStatus<T>({
  controller,
  colors,
}: {
  controller: DraftController<T>;
  colors: Colors;
}) {
  const state = controller.get();
  return (
    <View style={{ gap: 8 }}>
      <Note
        colors={colors}
        error={state.status === "error" || state.status === "conflict"}
        testID="ideas-draft-status"
        text={
          state.error ??
          (state.status === "saved"
            ? "Draft saved on server"
            : state.status === "saving"
              ? "Saving draft…"
              : state.status === "loading"
                ? "Loading draft…"
                : "Unsaved changes")
        }
      />
      {state.status === "conflict" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            colors={colors}
            label="Reload server draft"
            testID="ideas-draft-reload"
            onPress={() => void controller.reload()}
          />
          <Button
            colors={colors}
            label="Reapply my edits"
            testID="ideas-draft-reapply"
            onPress={() => void controller.reapply()}
          />
        </View>
      ) : state.status === "error" ? (
        <Button
          colors={colors}
          label="Retry saving"
          onPress={() => void (state.value ? controller.flush() : controller.load())}
        />
      ) : null}
    </View>
  );
}
export interface WorkspacePage {
  workspaces: WorkspaceChoice[];
  nextCursor: string | null;
}
export type ResolveWorkspace = (workspaceId: string) => Promise<WorkspaceChoice>;
export type LoadWorkspaces = (input: { cursor?: string; query?: string }) => Promise<WorkspacePage>;
export function WorkspacePicker({
  colors,
  placement,
  onChange,
  load,
  resolve,
  disabled = false,
}: {
  colors: Colors;
  placement: Placement;
  onChange: (value: Placement) => void;
  load: LoadWorkspaces;
  resolve: ResolveWorkspace;
  disabled?: boolean;
}) {
  const hostWorkspace = useWorkspace(placement.workspaceId ?? "");
  const known = useRef(new Map<string, WorkspaceChoice>());
  const [selected, setSelected] = useState<WorkspaceChoice | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    setMissing(false);
    setSelected(null);
    if (placement.workspaceId)
      void resolve(placement.workspaceId).then(
        (row) => {
          if (active) {
            known.current.set(row.id, row);
            setSelected(row);
          }
        },
        (error: unknown) => {
          if (active) {
            setMissing(error instanceof ClientOperationError && error.code === "not_found");
            setError(error instanceof Error ? error.message : String(error));
          }
        },
      );
    return () => {
      active = false;
    };
  }, [resolve, placement.workspaceId]);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<WorkspaceChoice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setBusy(true);
    void load({ query })
      .then(
        (page) => {
          if (active) {
            for (const row of page.workspaces) known.current.set(row.id, row);
            setRows(page.workspaces);
            setCursor(page.nextCursor);
            setError(null);
          }
        },
        (error) => {
          if (active) setError(String(error));
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [load, query]);
  const chosen =
    selected ?? (placement.workspaceId ? known.current.get(placement.workspaceId) : undefined);
  const label = missing
    ? "Workspace unavailable — choose another"
    : hostWorkspace
      ? `${hostWorkspace.projectDisplayName} · ${hostWorkspace.title ?? hostWorkspace.name}`
      : chosen
        ? `${chosen.projectLabel} · ${chosen.label}`
        : placement.workspaceId
          ? `Saved workspace · ${placement.workspaceId.slice(0, 12)}`
          : placement.projectId
            ? "Project preference only — choose a workspace"
            : "No workspace";
  const more = async () => {
    if (!cursor || busy) return;
    setBusy(true);
    try {
      const page = await load({ query, cursor });
      for (const row of page.workspaces) known.current.set(row.id, row);
      setRows((was) => [...was, ...page.workspaces]);
      setCursor(page.nextCursor);
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Workspace</Text>
      <Pressable
        testID="ideas-workspace-picker"
        accessibilityRole="button"
        accessibilityLabel="Choose workspace"
        accessibilityState={{ expanded, disabled }}
        disabled={disabled}
        onPress={() => setExpanded(!expanded)}
        style={{
          minHeight: 42,
          padding: 12,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 7,
          flexDirection: "row",
          gap: 8,
          alignItems: "center",
        }}
      >
        <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{label}</Text>
        <Icon
          name={expanded ? "ChevronUp" : "ChevronDown"}
          size={14}
          color={colors.foregroundMuted}
        />
      </Pressable>
      {expanded ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 7,
            padding: 8,
            gap: 6,
          }}
        >
          <TextInput
            testID="ideas-workspace-search"
            accessibilityLabel="Search workspaces"
            placeholder="Search workspaces…"
            placeholderTextColor={colors.foregroundMuted}
            value={query}
            onChangeText={setQuery}
            style={{
              padding: 10,
              color: colors.foreground,
              borderBottomWidth: 1,
              borderColor: colors.border,
            }}
          />
          <ScrollView style={{ maxHeight: 220 }}>
            <Button
              colors={colors}
              label="No workspace"
              testID="ideas-workspace-none"
              onPress={() => {
                onChange({ projectId: null, workspaceId: null });
                setExpanded(false);
              }}
            />
            {rows.map((row) => (
              <Pressable
                key={row.id}
                testID={`ideas-workspace-${row.id}`}
                accessibilityRole="button"
                onPress={() => {
                  onChange({ projectId: row.projectId, workspaceId: row.id });
                  setExpanded(false);
                }}
                style={{ padding: 12, minHeight: 44, gap: 2 }}
              >
                <Text style={{ color: colors.foreground, fontSize: 13 }}>
                  {row.projectLabel} · {row.label}
                </Text>
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                  {row.directory}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
          {busy ? (
            <Note colors={colors} text="Loading workspaces…" />
          ) : cursor ? (
            <Button colors={colors} label="More workspaces" onPress={() => void more()} />
          ) : null}
          {error ? <Note colors={colors} error text={error} /> : null}
        </View>
      ) : null}
    </View>
  );
}
