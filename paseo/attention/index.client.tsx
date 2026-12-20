import {
  openExternalUrl,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { createDesk } from "./client/desk.ts";
import { countText, pillText } from "./client/model.ts";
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
  const desk = createDesk({
    respond: (agentId, requestId, response) =>
      agents.ref(agentId).respondToPermission({ requestId, response }),
    // Paseo's default for a message is to interrupt the running turn.
    send: (agentId, text) => agents.ref(agentId).send(text, { activeTurnBehavior: "steer" }),
  });
  // Before any component hears of a change, so none draws an answer to what is no longer asked.
  // While agents are still being read, one not listed yet is not gone.
  store.listen(() => {
    const { status, list } = store.get();
    if (status === "ready") desk.keep(list);
  });
  const removals = [
    client.addScreen({
      id: ATTENTION_SCREEN,
      title: "Attention",
      Component: createAttentionScreen(store, desk, {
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

/** Above an agent's composer while it needs something; opens the screen at the agent. */
function createPill(store: AttentionStore) {
  return function AttentionPill(props: PluginComposerPillItemProps) {
    const { list } = useSyncExternalStore(store.listen, store.get);
    const label = pillText(list.sessions.find(({ key }) => key === props.agentId));
    if (!label) return null;
    return (
      <ComposerPill
        icon="Inbox"
        label={label}
        title="What this agent needs from you"
        onPress={() =>
          props.openScreen({ screenId: ATTENTION_SCREEN, params: { agent: props.agentId } })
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
