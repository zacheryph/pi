/**
 * The sidebar: Homebase on top, then every open workspace as one flat list. Projects with nothing
 * open take no room; they are behind Homebase and in the `+` menu.
 */
import { useHosts, useSettings, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ProjectIcon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { ComponentRef } from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, Text, View, type PointerEvent } from "react-native";

import type { ArchivedWorkspace } from "../shared/rpc.ts";
import { homebaseSettings, type Sort } from "../shared/settings.ts";
import { questionOf, type Archiver, type Notice } from "./archiver.ts";
import type { HomebaseStore } from "./homebase.ts";
import {
  Button,
  Hoverable,
  Menu,
  Note,
  selectedColor,
  StateDot,
  toneColor,
  type Colors,
  type MenuItem,
} from "./look.tsx";
import { ageText, badgesOf, plural, sortRows, STATE_TEXT } from "./model.ts";
import { useNow, useRows, type OpenRow } from "./rows.ts";
import { errorText } from "./store.ts";

/** What the sidebar asks of the plugin. */
export interface SidebarActions {
  archiver: Archiver;
  homebase: HomebaseStore;
  ownHost: () => string | null;
  openHomebase: () => void;
  /** Creates a workspace in a project and answers with its id. */
  createWorkspace: (slug: string) => Promise<string>;
  renameWorkspace: (row: OpenRow, title: string) => Promise<void>;
  listArchived: () => Promise<{ workspaces: ArchivedWorkspace[]; more: boolean }>;
}

const SORT_TEXT: Record<Sort, { label: string; hint: string }> = {
  attention: { label: "Attention", hint: "Needs you, working, finished" },
  age: { label: "Age", hint: "Newest activity first" },
};

const EDGE = 8;
/** Paseo floats its own buttons over the end of a phone's sidebar. */
const FLOATING = 88;
type SidebarMenu = "sort" | "new" | { key: string; top: number };

export function createSidebar(actions: SidebarActions) {
  const { archiver, homebase } = actions;

  return function HomebaseSidebar(props: PluginSidebarViewProps) {
    const { theme, layout, active, navigation } = props;
    const { colors } = theme;
    const rows = useRows();
    const now = useNow();
    const hosts = useHosts();
    const settings = useSettings(homebaseSettings);
    const archive = useSyncExternalStore(archiver.listen, archiver.get);
    const base = useSyncExternalStore(homebase.listen, homebase.get).homebase;
    const sidebar = useRef<ComponentRef<typeof View>>(null);
    const [menu, setMenu] = useState<SidebarMenu | null>(null);
    const [archived, setArchived] = useState(false);
    const [renaming, setRenaming] = useState<OpenRow | null>(null);
    const [created, setCreated] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState<string | null>(null);

    /** Room below the last row, so a notice never hides it. */
    const end = 64 + (layout.compact ? FLOATING : EDGE);
    const sort = settings.status === "ready" ? settings.values.sort : "attention";
    const sorted = useMemo(() => sortRows(rows, sort), [rows, sort]);
    const rowMenu = menu && typeof menu !== "string" ? menu : null;
    const menuRow = rowMenu && sorted.find((row) => row.key === rowMenu.key);
    const labels = useMemo(
      () => new Map(hosts.map((each) => [each.serverId, each.label])),
      [hosts],
    );
    const open = useCallback(
      (row: OpenRow) => {
        navigation.openWorkspace(row.ref);
        if (layout.compact) props.dismiss();
      },
      [navigation, layout.compact, props],
    );
    // Agents change Homebase's files, most likely the one in the workspace just left or entered.
    const activeKey = active.workspace?.key;
    useEffect(() => void homebase.refresh(), [activeKey]);
    // A new workspace opens once Paseo has told this client of it.
    useEffect(() => {
      const row = created ? rows.find((each) => each.id === created) : undefined;
      if (!row) return;
      setCreated(null);
      open(row);
    }, [created, rows, open]);

    const create = async (slug: string) => {
      setMenu(null);
      setError(null);
      setCreating(true);
      try {
        setCreated(await actions.createWorkspace(slug));
      } catch (failure) {
        setError(`Could not open a workspace: ${errorText(failure)}`);
      } finally {
        setCreating(false);
      }
    };
    const openHomebase = () => {
      setMenu(null);
      actions.openHomebase();
      if (layout.compact) props.dismiss();
    };
    const openRowMenu = (row: OpenRow, pageY: number) => {
      sidebar.current?.measureInWindow((_x, y, _width, height) => {
        // Keep both menu items visible even on the last workspace in the list.
        setMenu({ key: row.key, top: Math.max(EDGE, Math.min(pageY - y, height - 90)) });
      });
    };
    const projects = base?.projects.filter((project) => !project.parked) ?? [];
    const items: MenuItem[] =
      menu === "new"
        ? [
            ...projects.map((project) => ({
              id: `project-${project.slug}`,
              label: project.name,
              onPress: () => void create(project.slug),
            })),
            {
              id: "projects",
              label: "Projects…",
              icon: "House",
              divided: projects.length > 0,
              onPress: openHomebase,
            },
          ]
        : [
            ...(Object.keys(SORT_TEXT) as Sort[]).map((each) => ({
              id: each,
              ...SORT_TEXT[each],
              checked: sort === each,
              disabled: settings.status !== "ready" || settings.saving,
              onPress: () => {
                setMenu(null);
                if (settings.status === "ready" && each !== sort)
                  void settings.save({ ...settings.values, sort: each }, settings.revision);
              },
            })),
            {
              id: "archived",
              label: "Archived",
              icon: "Archive",
              divided: true,
              onPress: () => {
                setMenu(null);
                setArchived(true);
              },
            },
          ];

    return (
      <View ref={sidebar} testID="workspaces-sidebar" style={{ flex: 1, minHeight: 0 }}>
        {archived ? (
          <Archived
            colors={colors}
            now={now}
            end={end}
            host={labels.get(actions.ownHost() ?? "") ?? ""}
            list={actions.listArchived}
            restore={archiver.restore}
            onBack={() => setArchived(false)}
          />
        ) : (
          <>
            <Hoverable
              colors={colors}
              label="Homebase"
              testID="workspaces-homebase"
              onPress={openHomebase}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                margin: EDGE,
                marginBottom: 4,
                paddingHorizontal: EDGE,
                paddingVertical: 8,
                backgroundColor: colors.surface1,
              }}
            >
              <View style={{ width: 14, alignItems: "center" }}>
                <Icon name="House" size={15} color={colors.foreground} />
              </View>
              <Text style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: "500" }}>
                Homebase
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {!base ? "" : base.ready ? plural(projects.length, "project") : "Set up"}
              </Text>
            </Hoverable>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                height: 34,
                paddingLeft: EDGE * 2,
                paddingRight: EDGE,
                zIndex: 2,
              }}
            >
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                Workspaces {sorted.length}
              </Text>
              <View style={{ flex: 1 }} />
              <Hoverable
                colors={colors}
                label={`Sorted by ${SORT_TEXT[sort].label}`}
                testID="workspaces-sort"
                expanded={menu === "sort"}
                on={menu === "sort"}
                onPress={() => setMenu(menu === "sort" ? null : "sort")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  height: 26,
                  paddingHorizontal: 8,
                }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {SORT_TEXT[sort].label}
                </Text>
                <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
              </Hoverable>
              <Hoverable
                colors={colors}
                label="New workspace in a project"
                testID="workspaces-new"
                expanded={menu === "new"}
                on={menu === "new"}
                disabled={creating}
                onPress={() => {
                  if (!base?.ready) return openHomebase();
                  void homebase.refresh();
                  setMenu(menu === "new" ? null : "new");
                }}
                style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}
              >
                <Icon name="Plus" size={15} color={colors.foregroundMuted} />
              </Hoverable>
              {typeof menu === "string" ? (
                <View style={{ position: "absolute", top: 34, right: EDGE, width: 240 }}>
                  <Menu colors={colors} items={items} />
                </View>
              ) : null}
            </View>
            {error ? (
              <View style={{ paddingHorizontal: EDGE * 2, paddingBottom: 8 }}>
                <Note colors={colors} error text={error} />
              </View>
            ) : null}
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingHorizontal: EDGE, paddingBottom: end, gap: 2 }}
            >
              {sorted.map((row) => (
                <WorkspaceRow
                  key={row.key}
                  colors={colors}
                  row={row}
                  age={ageText(row.at, now)}
                  host={labels.get(row.host) ?? ""}
                  active={row.key === activeKey}
                  busy={archive.busy.has(row.key)}
                  menuOpen={rowMenu?.key === row.key}
                  question={
                    archive.asking === row.key ? questionOf(row, actions.ownHost()) : undefined
                  }
                  onOpen={() => open(row)}
                  onMenu={(pageY) => openRowMenu(row, pageY)}
                  onArchive={() => {
                    setMenu(null);
                    void archiver.press(row);
                  }}
                  onConfirm={() => void archiver.confirm(row)}
                  onCancel={archiver.cancel}
                />
              ))}
              {sorted.length ? null : (
                <View style={{ padding: EDGE }}>
                  <Note
                    colors={colors}
                    text="No open workspaces. Start one from Homebase or with New workspace."
                  />
                </View>
              )}
            </ScrollView>
            {typeof menu === "string" || menuRow ? (
              <Pressable
                accessibilityLabel="Close menu"
                testID="workspaces-menu-backdrop"
                onPress={() => setMenu(null)}
                {...(Platform.OS === "web" && {
                  onContextMenu: (event: PointerEvent) => {
                    event.preventDefault();
                    setMenu(null);
                  },
                })}
                style={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bottom: 0,
                  left: 0,
                  zIndex: menuRow ? 3 : 1,
                }}
              />
            ) : null}
            {rowMenu && menuRow ? (
              <View
                style={{
                  position: "absolute",
                  top: rowMenu.top,
                  right: EDGE,
                  width: 200,
                  zIndex: 4,
                }}
              >
                <Menu
                  colors={colors}
                  items={[
                    {
                      id: "rename",
                      label: "Rename workspace",
                      icon: "Pencil",
                      disabled: archive.busy.has(menuRow.key),
                      onPress: () => {
                        setMenu(null);
                        setRenaming(menuRow);
                      },
                    },
                    {
                      id: "archive",
                      label: "Archive",
                      icon: "Archive",
                      disabled: archive.busy.has(menuRow.key) || archive.asking === menuRow.key,
                      onPress: () => {
                        setMenu(null);
                        void archiver.press(menuRow);
                      },
                    },
                  ]}
                />
              </View>
            ) : null}
          </>
        )}
        {archive.notice ? (
          <NoticeBar
            colors={colors}
            notice={archive.notice}
            bottom={layout.compact ? FLOATING : EDGE}
            onUndo={() => void archiver.undo()}
          />
        ) : null}
        {renaming ? (
          <RenameWorkspace
            key={renaming.key}
            colors={colors}
            row={renaming}
            rename={actions.renameWorkspace}
            onClose={() => setRenaming(null)}
          />
        ) : null}
      </View>
    );
  };
}

function WorkspaceRow(props: {
  colors: Colors;
  row: OpenRow;
  age: string;
  host: string;
  active: boolean;
  busy: boolean;
  menuOpen: boolean;
  question: string | undefined;
  onOpen: () => void;
  onMenu: (pageY: number) => void;
  onArchive: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { colors, row, question } = props;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const acting = !props.busy && (hovered || focused || props.menuOpen || !!question);
  const badges = badgesOf(row.counts);
  const quiet = row.state === "idle" && !props.active;
  const small = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  return (
    <View
      testID={`workspaces-row-${row.id}`}
      {...(Platform.OS === "web" && {
        onContextMenu: (event: PointerEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!props.busy) props.onMenu(event.nativeEvent.clientY);
        },
      })}
      onPointerEnter={(event) => {
        // A tap also enters; a finger opens the menu by holding the row.
        if (event.nativeEvent.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      style={{
        borderRadius: 8,
        backgroundColor: props.active
          ? selectedColor(colors)
          : acting
            ? colors.surface1
            : "transparent",
        opacity: props.busy ? 0.5 : 1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          row.title,
          STATE_TEXT[row.state],
          row.project,
          ...badges.map(({ label }) => label),
        ].join(", ")}
        accessibilityState={{ selected: props.active, busy: props.busy }}
        disabled={props.busy}
        onPress={props.onOpen}
        onLongPress={(event) => props.onMenu(event.nativeEvent.pageY)}
        style={{ flexDirection: "row", gap: 8, paddingHorizontal: EDGE, paddingVertical: 8 }}
      >
        <StateDot colors={colors} state={row.state} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                color: quiet ? colors.foregroundMuted : colors.foreground,
                fontSize: 14,
                lineHeight: 20,
              }}
            >
              {row.title}
            </Text>
            <Text
              style={{
                ...small,
                lineHeight: 20,
                minWidth: 24,
                textAlign: "right",
                opacity: acting ? 0 : 1,
              }}
            >
              {props.age}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <ProjectIcon project={row.projectRef} size={14} displayName={row.project} />
            <Text numberOfLines={1} style={{ ...small, flex: 1, minWidth: 0 }}>
              {row.project}
            </Text>
            <Text numberOfLines={1} style={{ ...small, maxWidth: "50%", textAlign: "right" }}>
              {props.host}
            </Text>
          </View>
          {badges.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12 }}>
              {badges.map((badge) => {
                const color = toneColor(colors, badge.tone);
                return (
                  <View
                    key={badge.id}
                    testID={`workspaces-badge-${badge.id}`}
                    accessible
                    accessibilityLabel={badge.label}
                    style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                  >
                    <Icon name={badge.icon} size={13} color={color} />
                    <Text style={{ ...small, color }}>{badge.text}</Text>
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      </Pressable>
      <View
        pointerEvents={acting ? "auto" : "none"}
        style={{ position: "absolute", top: 5, right: 4, opacity: acting ? 1 : 0 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Archive ${row.title}`}
          testID={`workspaces-archive-${row.id}`}
          disabled={props.busy || !!question}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPress={props.onArchive}
          hitSlop={6}
          style={({ pressed }) => ({
            width: 26,
            height: 26,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 6,
            backgroundColor: pressed ? colors.border : selectedColor(colors),
          })}
        >
          <Icon name="Archive" size={14} color={colors.foreground} />
        </Pressable>
      </View>
      {question ? (
        <View
          testID="workspaces-archive-question"
          style={{
            gap: 8,
            marginHorizontal: EDGE,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Note colors={colors} text={question} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Button
              colors={colors}
              label="Cancel"
              testID="workspaces-archive-cancel"
              onPress={props.onCancel}
            />
            <Button
              colors={colors}
              primary
              label="Archive"
              testID="workspaces-archive-confirm"
              onPress={props.onConfirm}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function RenameWorkspace(props: {
  colors: Colors;
  row: OpenRow;
  rename: SidebarActions["renameWorkspace"];
  onClose: () => void;
}) {
  const { colors, row } = props;
  const [title, setTitle] = useState(row.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const next = title.trim();
    if (busy || !next) return;
    setBusy(true);
    setError(null);
    try {
      if (next !== row.title) await props.rename(row, next);
      props.onClose();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Rename workspace"
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <Modal.Content>
        <TextInput
          autoFocus
          selectTextOnFocus
          accessibilityLabel="Workspace name"
          testID="workspaces-rename-title"
          value={title}
          onChangeText={setTitle}
          onSubmitEditing={() => void save()}
          editable={!busy}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
            color: colors.foreground,
            fontSize: 14,
          }}
        />
        {error ? <Note colors={colors} text={error} error /> : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button
            colors={colors}
            label="Cancel"
            testID="workspaces-rename-cancel"
            disabled={busy}
            onPress={props.onClose}
          />
          <Button
            colors={colors}
            primary
            label={busy ? "Renaming…" : "Rename"}
            testID="workspaces-rename-save"
            disabled={busy || !title.trim()}
            onPress={() => void save()}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}

function NoticeBar(props: { colors: Colors; notice: Notice; bottom: number; onUndo: () => void }) {
  const { colors, notice } = props;
  return (
    <View
      testID="workspaces-notice"
      accessibilityLiveRegion="polite"
      style={{
        position: "absolute",
        right: EDGE,
        bottom: props.bottom,
        left: EDGE,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: notice.error ? colors.statusDanger : colors.border,
        backgroundColor: colors.surface1,
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>
          {notice.text}
        </Text>
        {notice.detail ? (
          <Text numberOfLines={3} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {notice.detail}
          </Text>
        ) : null}
      </View>
      {notice.undo ? (
        <Button colors={colors} label="Undo" testID="workspaces-undo" onPress={props.onUndo} />
      ) : null}
    </View>
  );
}

function Archived(props: {
  colors: Colors;
  now: number;
  end: number;
  host: string;
  list: SidebarActions["listArchived"];
  restore: Archiver["restore"];
  onBack: () => void;
}) {
  const { colors, list } = props;
  const [found, setFound] = useState<{ workspaces: ArchivedWorkspace[]; more: boolean }>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    list().then(
      (value) => {
        if (mounted) setFound(value);
      },
      (failure: unknown) => {
        if (mounted) setError(errorText(failure));
      },
    );
    return () => {
      mounted = false;
    };
  }, [list]);
  const restore = async ({ id, title }: ArchivedWorkspace) => {
    setBusy(id);
    const restored = await props.restore(id, title);
    setBusy(null);
    if (restored)
      setFound(
        (was) => was && { ...was, workspaces: was.workspaces.filter((each) => each.id !== id) },
      );
  };
  const small = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  return (
    <>
      <View style={{ flexDirection: "row", margin: EDGE, marginBottom: 4 }}>
        <Hoverable
          colors={colors}
          label="Back to workspaces"
          testID="workspaces-archived-back"
          onPress={props.onBack}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            height: 30,
            paddingHorizontal: 6,
          }}
        >
          <Icon name="ChevronLeft" size={15} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 13 }}>Archived</Text>
        </Hoverable>
      </View>
      <ScrollView
        testID="workspaces-archived"
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: EDGE * 2, paddingBottom: props.end, gap: 14 }}
      >
        {found?.workspaces.map((workspace) => (
          <View key={workspace.id} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{ color: colors.foreground, fontSize: 14, lineHeight: 20 }}
              >
                {workspace.title}
              </Text>
              <Text numberOfLines={1} style={small}>
                {[workspace.project, ageText(Date.parse(workspace.archivedAt), props.now)].join(
                  " · ",
                )}
              </Text>
            </View>
            <Button
              colors={colors}
              label="Restore"
              hint={`Restore ${workspace.title}`}
              disabled={busy !== null}
              testID={`workspaces-restore-${workspace.id}`}
              onPress={() => void restore(workspace)}
            />
          </View>
        ))}
        <Note
          colors={colors}
          error={!!error}
          text={
            error
              ? `Could not list archived workspaces: ${error}`
              : !found
                ? "Loading…"
                : !found.workspaces.length
                  ? "Nothing is archived."
                  : [
                      found.more ? "Only the latest are shown." : "",
                      props.host ? `Archived on ${props.host}.` : "",
                    ]
                      .filter(Boolean)
                      .join(" ")
          }
        />
      </ScrollView>
    </>
  );
}
