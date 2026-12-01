// Ideas frontend: the two capture commands, the capture form as an app-wide
// overlay, and the Ideas page in the sidebar. docs/roadmaps/2026-11-29-bb-ideas.md
// has the plan this follows.
import { definePluginApp, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { CaptureOverlay } from "./ui/capture.tsx";
import { captureCommands, captureState } from "./ui/capture-state.ts";
import { IDEAS_PATH, IdeasPage } from "./ui/ideas-page.tsx";

export default definePluginApp((app) => {
  // One capture state per app load, shared by the commands, overlay and page.
  const capture = captureState();

  for (const command of captureCommands(capture)) app.commands.register(command);

  app.slots.experimental_appOverlay({
    id: "capture",
    component: () => <CaptureOverlay state={capture} />,
  });

  app.slots.navPanel({
    id: "ideas",
    title: "Ideas",
    icon: "Brain",
    path: IDEAS_PATH,
    component: (props: PluginNavPanelProps) => (
      <IdeasPage {...props} onNewIdea={() => capture.open(null)} />
    ),
  });
});
