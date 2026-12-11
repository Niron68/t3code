import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

import type { CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { m } from "../i18n/messages";
import { toastManager } from "../components/ui/toast";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { pluginCommandsStore } from "./registry";
import { pluginsGetWebBundle, pluginsList, requestPluginRpc } from "./rpc";
import { readStoredPlugins, writeStoredPlugin } from "./storage";

/** Command palette rows for every command an active plugin registered. */
export function usePluginPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const commands = useSyncExternalStore(pluginCommandsStore.subscribe, pluginCommandsStore.get);
  return commands.map((command) => ({
    kind: "action",
    value: `plugin:${command.pluginId}:${command.id}`,
    searchTerms: [command.title, command.pluginId, ...(command.keywords ?? [])],
    title: command.title,
    description: command.description,
    icon: <PuzzleIcon className="size-4 text-muted-foreground/80" />,
    run: async () => {
      try {
        await command.run();
      } catch (error) {
        console.error(`[plugin:${command.pluginId}] command ${command.id} failed.`, error);
        toastManager.add({
          type: "error",
          title: command.title,
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
  }));
}

/**
 * Once this device's server connects, fetches newer bundles for enabled plugins the person set to
 * update automatically. They apply on the next reload, like every plugin change.
 */
export function PluginAutoUpdateHost() {
  const environmentId = useAtomValue(localEnvironmentIdAtom);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks the server once per connected environment for newer bundles of auto-updating plugins
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void (async () => {
      const due = (await readStoredPlugins()).filter(
        (entry) => entry.enabled && entry.autoUpdate && entry.environmentId === environmentId,
      );
      if (due.length === 0) return;
      const { plugins } = await requestPluginRpc(pluginsList, environmentId, {});
      const updated: Array<string> = [];
      for (const entry of due) {
        const current = plugins.find((plugin) => plugin.id === entry.pluginId);
        if (!current?.webHash || current.webHash === entry.hash || cancelled) continue;
        const bundle = await requestPluginRpc(pluginsGetWebBundle, environmentId, {
          id: entry.pluginId,
        });
        await writeStoredPlugin({
          ...entry,
          name: current.name,
          version: current.version,
          hash: bundle.hash,
          code: bundle.code,
        });
        updated.push(current.name);
      }
      if (updated.length > 0 && !cancelled) {
        toastManager.add({
          type: "info",
          title: m(msg("Plugins updated")),
          description: `${updated.join(", ")}. ${m(msg("Reload the window to use the new versions."))}`,
          actionProps: { children: m(msg("Reload")), onClick: () => window.location.reload() },
        });
      }
    })().catch((error: unknown) => console.warn("[plugins] Auto-update check failed.", error));
    return () => {
      cancelled = true;
    };
  }, [environmentId]);

  return null;
}
