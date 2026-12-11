/**
 * What active plugins contributed, read by the app's UI. Plain stores with
 * `useSyncExternalStore`-shaped subscribe/snapshot pairs; no app imports.
 */

export interface PluginCommand {
  readonly pluginId: string;
  /** Unique within the plugin. */
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly keywords?: ReadonlyArray<string> | undefined;
  readonly run: () => unknown;
}

export interface ActivePlugin {
  readonly key: string;
  readonly environmentId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly hash: string;
  readonly status: "active" | "error";
  readonly error?: string | undefined;
}

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const pluginCommandsStore = createStore<ReadonlyArray<PluginCommand>>([]);
export const activePluginsStore = createStore<ReadonlyArray<ActivePlugin>>([]);

export function addPluginCommand(command: PluginCommand): () => void {
  const key = (candidate: PluginCommand) => `${candidate.pluginId}/${candidate.id}`;
  pluginCommandsStore.set([
    ...pluginCommandsStore.get().filter((existing) => key(existing) !== key(command)),
    command,
  ]);
  return () => {
    pluginCommandsStore.set(pluginCommandsStore.get().filter((existing) => existing !== command));
  };
}

export function setActivePlugin(plugin: ActivePlugin): void {
  activePluginsStore.set([
    ...activePluginsStore.get().filter((existing) => existing.key !== plugin.key),
    plugin,
  ]);
}
