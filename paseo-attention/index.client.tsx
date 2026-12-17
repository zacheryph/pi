import {
  openExternalUrl,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { attentionList, countText, pillText } from "./client/model.ts";
import { ATTENTION_SCREEN, createAttentionScreen } from "./client/screen.tsx";
import { createAttentionStore, type AttentionStore } from "./client/store.ts";

/**
 * The plugin is this client code alone: what it shows is already in Paseo's agents, and it has no
 * server part, so reloading it stops no agent.
 */
export default function contribute(client: PluginClientContext) {
  const { agents } = client.paseo;
  const store = createAttentionStore({
    observe: async (limit) => (await agents.list({ subscribe: {}, page: { limit } })).subscription,
    page: (limit, cursor) => agents.list({ page: { limit, cursor } }),
  });
  const removals = [
    client.addScreen({
      id: ATTENTION_SCREEN,
      title: "Attention",
      Component: createAttentionScreen(store, {
        openUrl: (url) => void openExternalUrl(url).catch(() => undefined),
      }),
    }),
    client.addSidebarHeaderItem({
      id: ATTENTION_SCREEN,
      title: "Attention",
      Component: createSidebarItem(store),
    }),
    client.addComposerPillItem({
      id: ATTENTION_SCREEN,
      title: "What this agent needs from you",
      Component: createPill(store),
    }),
    client.addCommandCenterItem({
      id: "open-attention",
      title: "Open Attention",
      icon: "Inbox",
      keywords: ["attention", "inbox", "questions", "waiting", "reviews"],
      context: "global",
      onSelect: (context) => context.openScreen({ screenId: ATTENTION_SCREEN }),
    }),
  ];
  return () => {
    for (const remove of removals.reverse()) void remove();
    store.stop();
  };
}

/** Above an agent's composer while it needs something; opens its first item. */
function createPill(store: AttentionStore) {
  return function AttentionPill(props: PluginComposerPillItemProps) {
    const { entries } = useSyncExternalStore(store.listen, store.get);
    const entry = entries.get(props.agentId);
    const list = attentionList(entry ? [entry] : []);
    const label = pillText(list);
    if (!label) return null;
    const first = list.rows[0];
    return (
      <ComposerPill
        icon="Inbox"
        label={label}
        title="What this agent needs from you"
        onPress={() =>
          props.openScreen({
            screenId: ATTENTION_SCREEN,
            ...(first ? { params: { item: first.key } } : {}),
          })
        }
      />
    );
  };
}

/** The sidebar's "Attention" row, with how many things need you: red while one blocks an agent. */
function createSidebarItem(store: AttentionStore) {
  return function AttentionSidebarItem(props: PluginSidebarItemProps) {
    const { list } = useSyncExternalStore(store.listen, store.get);
    const count = countText(list);
    const { colors } = props.theme;
    return (
      <SidebarRow
        icon="Inbox"
        label="Attention"
        active={props.currentScreen?.screenId === ATTENTION_SCREEN}
        onPress={() => props.openScreen({ screenId: ATTENTION_SCREEN })}
        trailing={
          count ? (
            <View
              testID="attention-count"
              style={{
                minWidth: 20,
                paddingHorizontal: 6,
                borderRadius: 999,
                backgroundColor: list.blocking ? colors.statusDanger : colors.surface2,
                alignItems: "center",
              }}
            >
              <Text
                style={{
                  color: list.blocking ? colors.accentForeground : colors.foreground,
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
