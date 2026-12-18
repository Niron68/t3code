import { createFileRoute } from "@tanstack/react-router";

import { PluginPageView } from "../plugins/PluginHosts";

function PluginPageRoute() {
  const { pluginId, pageId } = Route.useParams();
  return <PluginPageView pluginId={pluginId} pageId={pageId} />;
}

export const Route = createFileRoute("/_chat/plugins/$pluginId/$pageId")({
  component: PluginPageRoute,
});
