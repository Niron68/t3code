import { useNavigate } from "@tanstack/react-router";
import { getMessages, msg, T } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { createElement, type ReactNode, useEffect, useSyncExternalStore } from "react";

import type { CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { toastManager } from "../components/ui/toast";
import { useEnvironments } from "../state/environments";
import { PluginErrorBoundary, PluginSlot } from "./PluginSlot";
import {
  type PluginCommand,
  pendingPluginNavigationStore,
  pluginCommandsStore,
  pluginPagesStore,
} from "./registry";
import { pluginsGetWebBundle, pluginsList, requestPluginRpc } from "./rpc";
import { readStoredPlugins, updateStoredSettings, writeStoredPlugin } from "./storage";

async function runPluginCommand(command: PluginCommand): Promise<void> {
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
}

/** Command palette rows for every plugin command and page. */
export function usePluginPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const navigate = useNavigate();
  const commands = useSyncExternalStore(pluginCommandsStore.subscribe, pluginCommandsStore.get);
  const pages = useSyncExternalStore(pluginPagesStore.subscribe, pluginPagesStore.get);
  const pageItems = pages.map((page): CommandPaletteActionItem => ({
    kind: "action",
    value: `plugin-page:${page.pluginId}:${page.id}`,
    searchTerms: [page.title, page.pluginId],
    title: page.title,
    icon: <PuzzleIcon className="size-4 text-muted-foreground/80" />,
    run: async () => {
      await navigate({
        to: "/plugins/$pluginId/$pageId",
        params: { pluginId: page.pluginId, pageId: page.id },
      });
    },
  }));
  return [
    ...pageItems,
    ...commands.map((command): CommandPaletteActionItem => ({
      kind: "action",
      value: `plugin:${command.pluginId}:${command.id}`,
      searchTerms: [command.title, command.pluginId, ...(command.keywords ?? [])],
      title: command.title,
      description: command.description,
      icon: <PuzzleIcon className="size-4 text-muted-foreground/80" />,
      run: () => runPluginCommand(command),
    })),
  ];
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether `event` is the shortcut `mod+shift+k`; `mod` is ⌘ on macOS and Ctrl elsewhere. */
function matchesShortcut(shortcut: string, event: KeyboardEvent): boolean {
  const parts = shortcut
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.at(-1);
  if (!key) return false;
  const wants = new Set(parts.slice(0, -1));
  const mod = wants.has("mod");
  const ctrl = wants.has("ctrl") || (mod && !IS_MAC);
  const meta = wants.has("meta") || wants.has("cmd") || (mod && IS_MAC);
  return (
    event.key.toLowerCase() === key &&
    event.ctrlKey === ctrl &&
    event.metaKey === meta &&
    event.shiftKey === wants.has("shift") &&
    event.altKey === (wants.has("alt") || wants.has("option"))
  );
}

/**
 * Runs plugin command shortcuts, opens the pages plugins ask for, and mounts the `app.overlay`
 * slot. Mounted once at the app root.
 */
export function PluginRuntimeHost() {
  const navigate = useNavigate();
  const pending = useSyncExternalStore(
    pendingPluginNavigationStore.subscribe,
    pendingPluginNavigationStore.get,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for plugin shortcuts on the window for the life of the app
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const command = pluginCommandsStore
        .get()
        .find((candidate) => candidate.shortcut && matchesShortcut(candidate.shortcut, event));
      if (!command) return;
      event.preventDefault();
      void runPluginCommand(command);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- performs a navigation a plugin requested through api.pages.open
  useEffect(() => {
    if (pending === null) return;
    pendingPluginNavigationStore.set(null);
    void navigate({ to: "/plugins/$pluginId/$pageId", params: pending });
  }, [pending, navigate]);

  return <PluginSlot name="app.overlay" />;
}

/** A full page a plugin registered with `api.pages.register`. */
export function PluginPageView({
  pluginId,
  pageId,
}: {
  readonly pluginId: string;
  readonly pageId: string;
}) {
  const pages = useSyncExternalStore(pluginPagesStore.subscribe, pluginPagesStore.get);
  const page = pages.find((entry) => entry.pluginId === pluginId && entry.id === pageId);
  return (
    <div className="flex-1 overflow-y-auto">
      <WorkspacePageContainer width="wide">
        {page ? (
          <PluginErrorBoundary pluginId={pluginId}>
            {createElement(page.component as () => ReactNode)}
          </PluginErrorBoundary>
        ) : (
          <p className="text-sm text-muted-foreground">
            <T>This plugin page is not available. Enable its plugin in Settings, then reload.</T>
          </p>
        )}
      </WorkspacePageContainer>
    </div>
  );
}

/**
 * Once this device's server connects, records enabled plugins' current settings and fetches newer
 * bundles for those set to update automatically. Both apply on the next reload.
 */
export function PluginAutoUpdateHost() {
  const { environments } = useEnvironments();
  const connected = environments
    .filter((entry) => entry.connection.phase === "connected")
    .map((entry) => entry.environmentId)
    .toSorted()
    .join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks each newly connected environment once for newer bundles and settings of enabled plugins
  useEffect(() => {
    if (connected === "") return;
    let cancelled = false;
    for (const environmentId of connected.split(" ")) {
      void (async () => {
        const enabled = (await readStoredPlugins()).filter(
          (entry) => entry.enabled && entry.environmentId === environmentId,
        );
        if (enabled.length === 0) return;
        const { plugins } = await requestPluginRpc(pluginsList, environmentId, {});
        const updated: Array<string> = [];
        for (const entry of enabled) {
          const current = plugins.find((plugin) => plugin.id === entry.pluginId);
          if (current === undefined || cancelled) continue;
          await updateStoredSettings(entry.key, current.settings);
          if (!entry.autoUpdate || !current.webHash || current.webHash === entry.hash) continue;
          const bundle = await requestPluginRpc(pluginsGetWebBundle, environmentId, {
            id: entry.pluginId,
          });
          await writeStoredPlugin({
            ...entry,
            name: current.name,
            version: current.version,
            hash: bundle.hash,
            code: bundle.code,
            settings: current.settings,
          });
          updated.push(current.name);
        }
        if (updated.length > 0 && !cancelled) {
          const m = await getMessages();
          toastManager.add({
            type: "info",
            title: m(msg("Plugins updated")),
            description: `${updated.join(", ")}. ${m(msg("Reload the window to use the new versions."))}`,
            actionProps: { children: m(msg("Reload")), onClick: () => window.location.reload() },
          });
        }
      })().catch((error: unknown) => console.warn("[plugins] Auto-update check failed.", error));
    }
    return () => {
      cancelled = true;
    };
  }, [connected]);

  return null;
}
