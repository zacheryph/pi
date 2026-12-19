/** The Homebase screen: every project, what is open in it, and where new ones are made. */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import type { Project } from "../shared/rpc.ts";
import type { HomebaseStore } from "./homebase.ts";
import { Button, Hoverable, Note, StateDot, type Colors } from "./look.tsx";
import { ageText, rowsIn, sortRows } from "./model.ts";
import { useNow, useRows, type OpenRow } from "./rows.ts";
import { errorText } from "./store.ts";

export const HOMEBASE_SCREEN = "homebase";

/** Opens a new workspace in a project, or in Homebase itself with null; answers with its id. */
export type CreateWorkspace = (slug: string | null) => Promise<string>;

export function createHomebaseScreen(store: HomebaseStore, createWorkspace: CreateWorkspace) {
  return function HomebaseScreen({ theme, layout, host, navigation }: PluginScreenProps) {
    const { colors } = theme;
    const { homebase, error } = useSyncExternalStore(store.listen, store.get);
    const rows = useRows();
    const now = useNow();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    useEffect(() => void store.refresh(), []);

    const run = async (work: () => Promise<unknown>) => {
      setBusy(true);
      setFailure(null);
      try {
        await work();
        return true;
      } catch (reason) {
        setFailure(errorText(reason));
        return false;
      } finally {
        setBusy(false);
      }
    };
    const open = (workspaceId: string) =>
      navigation?.openWorkspace({ workspaceId, serverId: host.id });
    const start = (slug: string | null) => run(async () => open(await createWorkspace(slug)));

    if (!homebase)
      return error ? (
        <View style={{ padding: 24, gap: 12, alignItems: "flex-start" }}>
          <Note colors={colors} error text={`Could not read Homebase: ${error}`} />
          <Button
            colors={colors}
            label="Try again"
            testID="homebase-retry"
            onPress={() => void store.refresh()}
          />
        </View>
      ) : (
        <Loading />
      );

    const own = sortRows(
      rows.filter((row) => row.host === host.id),
      "age",
    );
    const root = own.find((row) => row.directory === homebase.directory);
    const active = homebase.projects.filter((project) => !project.parked);
    const parked = homebase.projects.filter((project) => project.parked);
    const cards = (projects: readonly Project[]) =>
      projects.map((project) => (
        <ProjectCard
          key={project.slug}
          colors={colors}
          project={project}
          rows={rowsIn(own, host.id, project.directory)}
          now={now}
          busy={busy}
          onOpen={open}
          onStart={() => void start(project.slug)}
        />
      ));
    return (
      <ScrollView
        testID="homebase-screen"
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{
          width: "100%",
          maxWidth: 820,
          alignSelf: "center",
          padding: layout.compact ? 16 : 24,
          gap: 16,
        }}
      >
        {failure || error ? (
          <Note colors={colors} error text={failure ?? error!} testID="homebase-error" />
        ) : null}
        {!homebase.ready ? (
          <View style={{ gap: 12, alignItems: "flex-start" }}>
            <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>
              One place for your projects
            </Text>
            <Note
              colors={colors}
              text="Homebase is a directory with a directory for each project. A project has its own AGENTS.md and skills, and can work in as many repositories as it needs; their code stays where it is."
            />
            <Note
              colors={colors}
              text={`This creates ${homebase.directory} with a projects directory and an AGENTS.md that tells agents how to create and manage projects. Choose another directory in Settings > Plugins > Workspaces.`}
            />
            <Button
              colors={colors}
              primary
              label="Set up Homebase"
              disabled={busy}
              testID="homebase-set-up"
              onPress={() => void run(store.setUp)}
            />
          </View>
        ) : (
          <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Text
                numberOfLines={1}
                style={{ flex: 1, minWidth: 120, color: colors.foregroundMuted, fontSize: 13 }}
              >
                {homebase.directory}
              </Text>
              <Button
                colors={colors}
                label="Ask Homebase"
                hint="Open a session that manages projects"
                disabled={busy}
                testID="homebase-ask"
                onPress={() => void (root ? open(root.id) : start(null))}
              />
              <Button
                colors={colors}
                primary
                label="New project"
                disabled={busy || adding}
                testID="homebase-new-project"
                onPress={() => setAdding(true)}
              />
            </View>
            {adding ? (
              <NewProject
                colors={colors}
                busy={busy}
                onCancel={() => setAdding(false)}
                onCreate={(input) =>
                  void run(() => store.create(input)).then((done) => done && setAdding(false))
                }
              />
            ) : null}
            {active.length || adding ? (
              cards(active)
            ) : (
              <Note
                colors={colors}
                text="No active projects yet. Create one here, or ask Homebase to."
              />
            )}
            {parked.length ? (
              <>
                <Text
                  accessibilityRole="header"
                  style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 8 }}
                >
                  Parked
                </Text>
                {cards(parked)}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    );
  };
}

function ProjectCard(props: {
  colors: Colors;
  project: Project;
  rows: readonly OpenRow[];
  now: number;
  busy: boolean;
  onOpen: (workspaceId: string) => void;
  onStart: () => void;
}) {
  const { colors, project, rows } = props;
  return (
    <View
      testID={`homebase-project-${project.slug}`}
      style={{
        gap: 8,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        opacity: project.parked ? 0.7 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {project.name}
          </Text>
          {project.purpose ? <Note colors={colors} text={project.purpose} /> : null}
          {project.repos.length ? (
            <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {project.repos.join("  ·  ")}
            </Text>
          ) : null}
        </View>
        <Button
          colors={colors}
          label="New workspace"
          hint={`New workspace in ${project.name}`}
          disabled={props.busy}
          testID={`homebase-start-${project.slug}`}
          onPress={props.onStart}
        />
      </View>
      {rows.length ? (
        <View style={{ marginHorizontal: -6 }}>
          {rows.map((row) => (
            <Hoverable
              key={row.key}
              colors={colors}
              label={`Open ${row.title}`}
              testID={`homebase-open-${row.id}`}
              onPress={() => props.onOpen(row.id)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 6,
                paddingVertical: 4,
              }}
            >
              <StateDot colors={colors} state={row.state} />
              <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>
                {row.title}
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {ageText(row.at, props.now)}
              </Text>
            </Hoverable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function NewProject(props: {
  colors: Colors;
  busy: boolean;
  onCancel: () => void;
  onCreate: (input: { name: string; purpose: string }) => void;
}) {
  const { colors } = props;
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const field = (label: string, value: string, onChange: (text: string) => void, max: number) => (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={colors.foregroundMuted}
      value={value}
      maxLength={max}
      onChangeText={onChange}
      testID={`homebase-project-${label === "Name" ? "name" : "purpose"}`}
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
  );
  return (
    <View
      style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}
    >
      {field("Name", name, setName, 80)}
      {field("What it is for", purpose, setPurpose, 400)}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button
          colors={colors}
          label="Cancel"
          testID="homebase-project-cancel"
          onPress={props.onCancel}
        />
        <Button
          colors={colors}
          primary
          label="Create project"
          disabled={props.busy || !name.trim()}
          testID="homebase-project-create"
          onPress={() => props.onCreate({ name, purpose })}
        />
      </View>
    </View>
  );
}
