import { useWorkspace, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore, useState, useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import type { IdeaListState } from "../shared/models.ts";
import type { IdeaSummary, IdeaDetail } from "../shared/rpc.ts";
import type { IdeasList } from "./list.ts";
import { Button, Note, type Colors, type ResolveWorkspace } from "./ui.tsx";

export interface ScreenActions {
  resolveWorkspace: ResolveWorkspace;
  refresh: (id: string) => Promise<IdeaDetail>;
  capture: () => void;
  review: (id: string) => void;
  archive: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
}
const tabs: {
  state: IdeaListState;
  label: string;
  count: "notStarted" | "started" | "archived";
}[] = [
  { state: "not-started", label: "Not started", count: "notStarted" },
  { state: "started", label: "Started", count: "started" },
  { state: "archived", label: "Archived", count: "archived" },
];
export function createIdeasScreen(store: IdeasList, actions: ScreenActions) {
  return function IdeasScreen(props: PluginScreenProps) {
    const snapshot = useSyncExternalStore(store.listen, store.get);
    const colors = props.theme.colors;
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: props.layout.compact ? 16 : 24, alignItems: "center" }}
      >
        <View testID="ideas-screen" style={{ width: "100%", maxWidth: 760, gap: 24 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <View style={{ gap: 4, flex: 1 }}>
              <Text style={{ fontSize: 24, fontWeight: "600", color: colors.foreground }}>
                Ideas
              </Text>
              <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
                A place for what comes next.
              </Text>
            </View>
            <Button
              colors={colors}
              primary
              label="New idea"
              testID="ideas-new"
              onPress={actions.capture}
            />
          </View>
          <View
            accessibilityRole="tablist"
            style={{
              flexDirection: "row",
              gap: 4,
              borderBottomWidth: 1,
              borderColor: colors.border,
            }}
          >
            {tabs.map((tab) => (
              <Pressable
                key={tab.state}
                testID={`ideas-tab-${tab.state}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: snapshot.state === tab.state }}
                onPress={() => store.select(tab.state)}
                style={{
                  paddingVertical: 12,
                  paddingHorizontal: 10,
                  borderBottomWidth: 2,
                  borderBottomColor: snapshot.state === tab.state ? colors.accent : "transparent",
                  flexDirection: "row",
                  gap: 5,
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: snapshot.state === tab.state ? "600" : "400",
                    color:
                      snapshot.state === tab.state ? colors.foreground : colors.foregroundMuted,
                  }}
                >
                  {tab.label}
                </Text>
                {snapshot.value ? (
                  <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                    {snapshot.value.counts[tab.count]}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
          {snapshot.status === "stale" || snapshot.error ? (
            <View style={{ gap: 8 }}>
              <Note
                colors={colors}
                error
                text={snapshot.error ?? "Connection lost. Reconnecting…"}
                testID="ideas-list-error"
              />
              <Button colors={colors} label="Reconnect" onPress={store.retry} />
            </View>
          ) : null}
          {!snapshot.value ? (
            <Note
              colors={colors}
              text={snapshot.status === "stale" ? "Waiting for the server…" : "Loading ideas…"}
            />
          ) : snapshot.value.ideas.length === 0 ? (
            <Note
              colors={colors}
              text={
                snapshot.state === "archived"
                  ? "No archived ideas."
                  : snapshot.state === "started"
                    ? "No ideas started yet."
                    : "No ideas yet. Capture a thought for later."
              }
            />
          ) : (
            <View>
              {snapshot.value.ideas.map((idea) => (
                <IdeaRow
                  key={idea.id}
                  idea={idea}
                  colors={colors}
                  actions={actions}
                  openAgent={
                    props.navigation
                      ? (id) => props.navigation!.openAgent({ agentId: id })
                      : undefined
                  }
                />
              ))}
            </View>
          )}
          {snapshot.value?.nextCursor ? (
            <Button
              colors={colors}
              label={snapshot.loadingMore ? "Loading…" : "Show more"}
              testID="ideas-show-more"
              disabled={snapshot.loadingMore}
              onPress={store.more}
            />
          ) : null}
        </View>
      </ScrollView>
    );
  };
}
function IdeaRow({
  idea,
  colors,
  actions,
  openAgent,
}: {
  idea: IdeaSummary;
  colors: Colors;
  actions: ScreenActions;
  openAgent?: (id: string) => void;
}) {
  const workspaceId = idea.launch?.workspaceId ?? idea.placement.workspaceId;
  const workspace = useWorkspace(workspaceId ?? "");
  const [workspaceLabel, setWorkspaceLabel] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setWorkspaceLabel(null);
    if (workspaceId)
      void actions.resolveWorkspace(workspaceId).then(
        (row) => {
          if (active) setWorkspaceLabel(`${row.projectLabel} · ${row.label}`);
        },
        () => {
          if (active) setWorkspaceLabel("Saved workspace — check availability before starting");
        },
      );
    return () => {
      active = false;
    };
  }, [workspaceId, actions]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const act = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await (idea.archivedAt === null ? actions.archive(idea.id) : actions.restore(idea.id));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const linked = idea.launch?.status === "started";
  const label =
    workspaceLabel ??
    (workspace
      ? `${workspace.projectDisplayName} · ${workspace.title ?? workspace.name}`
      : workspaceId
        ? "Saved workspace — loading details…"
        : idea.placement.projectId
          ? "Project preference — choose a workspace to start"
          : "No workspace");
  return (
    <View
      testID={`ideas-row-${idea.id}`}
      style={{ paddingVertical: 20, borderBottomWidth: 1, borderColor: colors.border, gap: 10 }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {label} · {new Date(idea.archivedAt ?? idea.createdAt).toLocaleDateString()}
      </Text>
      <Text selectable style={{ fontSize: 15, lineHeight: 23, color: colors.foreground }}>
        {idea.text}
      </Text>
      {idea.launch?.status === "pending" || idea.launch?.status === "uncertain" ? (
        <Note
          colors={colors}
          text="Agent launch needs to finish before this idea can be archived."
        />
      ) : idea.launch?.status === "missing" ? (
        <Note colors={colors} text="The linked agent is no longer available." />
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          colors={colors}
          label={idea.archivedAt === null ? "Archive" : "Restore"}
          testID={`ideas-${idea.archivedAt === null ? "archive" : "restore"}-${idea.id}`}
          disabled={
            busy ||
            (idea.archivedAt === null &&
              (idea.launch?.status === "pending" || idea.launch?.status === "uncertain"))
          }
          onPress={() => void act()}
        />
        {idea.archivedAt === null && !linked ? (
          <Button
            colors={colors}
            primary
            label={idea.launch ? "Review launch" : "Start agent"}
            testID={`ideas-review-${idea.id}`}
            onPress={() => actions.review(idea.id)}
          />
        ) : null}
        {linked && openAgent ? (
          <Button
            colors={colors}
            label="Open agent"
            testID={`ideas-open-${idea.id}`}
            onPress={() => {
              if (busy) return;
              setBusy(true);
              setError(null);
              void actions
                .refresh(idea.id)
                .then(
                  (current) => {
                    if (current.launch?.status === "started") openAgent(current.launch.agentId);
                    else
                      setError(
                        current.launch?.status === "missing"
                          ? "The linked agent is no longer available."
                          : "The agent is not ready to open.",
                      );
                  },
                  (error) => setError(error instanceof Error ? error.message : String(error)),
                )
                .finally(() => setBusy(false));
            }}
            disabled={busy}
          />
        ) : null}
      </View>
      {error ? <Note colors={colors} text={error} error /> : null}
    </View>
  );
}
