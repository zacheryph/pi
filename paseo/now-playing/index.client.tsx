// Now Playing for Paseo: a sidebar footer row that opens a small player for
// the music app on the Paseo server's computer.
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { NowPlayingPanel } from "./client/panel.tsx";
import { NowPlayingSettings } from "./client/settings.tsx";

/** A beamed note: the footer row and the settings tab. */
const MUSIC_ICON = {
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M8.2 6.2v9.1A3.5 3.5 0 1 0 10 18.4V9.4l8.2-2v6A3.5 3.5 0 1 0 20 16.4V4a1 1 0 0 0-1.24-.97l-9.8 2.2a1 1 0 0 0-.76.97Z"/></svg>`,
};

function NowPlayingRow(props: PluginSidebarItemProps) {
  return <SidebarRow icon={MUSIC_ICON} onPress={() => props.openPopover(NowPlayingPanel)} />;
}

export default function contribute(client: PluginClientContext) {
  const remove = [
    client.addSidebarFooterItem({ id: "player", title: "Now Playing", Component: NowPlayingRow }),
    client.addSettingsScreen({
      id: "now-playing",
      title: "Now Playing",
      icon: MUSIC_ICON,
      Component: NowPlayingSettings,
    }),
  ];
  return () => {
    for (const stop of remove) void stop();
  };
}
