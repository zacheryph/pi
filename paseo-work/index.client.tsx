import {
  openExternalUrl,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { countText } from "./client/model.ts";
import type { WorkActions } from "./client/pane.tsx";
import { createWorkScreen, WORK_SCREEN } from "./client/screen.tsx";
import { createWorkStore, type WorkStore } from "./client/store.ts";
import { workAnswer, workWatch } from "./shared/rows.ts";

export default function contribute(client: PluginClientContext) {
  // Every row, for as long as the plugin runs here: the sidebar's count and the screen read it.
  const store = createWorkStore((onEvent, onClosed) =>
    client.subscribe(workWatch, {}, onEvent, { onClosed: ({ error }) => onClosed(error) }),
  );
  const actions: WorkActions = {
    answer: (key, response) => client.rpc(workAnswer, { key, response }),
    openUrl: (url) => void openExternalUrl(url).catch(() => undefined),
    // Another plugin's panel, in the row's workspace: `personal-pi/attention` on the item.
    openDeepLink: (row) => {
      if (row.deepLink && row.workspaceId)
        client.workspaceLayout(row.workspaceId).open({
          panelId: row.deepLink.panelId,
          params: row.deepLink.params,
        });
    },
  };
  const removeScreen = client.addScreen({
    id: WORK_SCREEN,
    title: "Work",
    Component: createWorkScreen(store, actions),
  });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: WORK_SCREEN,
    title: "Work",
    Component: createSidebarItem(store),
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-work",
    title: "Open Work",
    icon: "Inbox",
    keywords: ["work", "attention", "inbox", "questions", "permissions", "waiting", "owed"],
    context: "global",
    onSelect(context) {
      context.openScreen({ screenId: WORK_SCREEN });
    },
  });
  return () => {
    void removeCommand();
    void removeSidebarItem();
    void removeScreen();
    store.stop();
  };
}

/** The sidebar's "Work" row, with how many rows need you: red while an agent waits on you. */
function createSidebarItem(store: WorkStore) {
  return function WorkSidebarItem(props: PluginSidebarItemProps) {
    const { list } = useSyncExternalStore(store.listen, store.get);
    const count = countText(list);
    const { colors } = props.theme;
    const blocking = list.blocking > 0;
    return (
      <SidebarRow
        icon="Inbox"
        label="Work"
        active={props.currentScreen?.screenId === WORK_SCREEN}
        onPress={() => props.openScreen({ screenId: WORK_SCREEN })}
        trailing={
          count ? (
            <View
              testID="work-count"
              style={{
                minWidth: 20,
                paddingHorizontal: 6,
                borderRadius: 999,
                backgroundColor: blocking ? colors.statusDanger : colors.surface2,
                alignItems: "center",
              }}
            >
              <Text
                style={{
                  color: blocking ? colors.accentForeground : colors.foreground,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {count}
              </Text>
            </View>
          ) : null
        }
      />
    );
  };
}
