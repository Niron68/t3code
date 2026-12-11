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
  /** `mod+shift+k`: `mod` is ⌘ on macOS and Ctrl elsewhere. */
  readonly shortcut?: string | undefined;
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

export function createStore<T>(initial: T) {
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

type AnyComponent = (props: any) => unknown;

export interface PluginSlotEntry {
  /** Unique for the session, as a React key. */
  readonly key: number;
  readonly pluginId: string;
  readonly slot: string;
  readonly component: AnyComponent;
}

export interface PluginPage {
  readonly pluginId: string;
  readonly id: string;
  readonly title: string;
  readonly component: AnyComponent;
}

export const pluginSlotsStore = createStore<ReadonlyArray<PluginSlotEntry>>([]);
export const pluginPagesStore = createStore<ReadonlyArray<PluginPage>>([]);
/** A page a plugin asked to open; the app's navigation host consumes it. */
export const pendingPluginNavigationStore = createStore<{
  readonly pluginId: string;
  readonly pageId: string;
} | null>(null);

let nextSlotKey = 0;

export function addPluginSlot(input: Omit<PluginSlotEntry, "key">): () => void {
  const entry: PluginSlotEntry = { ...input, key: nextSlotKey++ };
  pluginSlotsStore.set([...pluginSlotsStore.get(), entry]);
  return () =>
    pluginSlotsStore.set(pluginSlotsStore.get().filter((existing) => existing !== entry));
}

export function addPluginPage(page: PluginPage): () => void {
  pluginPagesStore.set([
    ...pluginPagesStore
      .get()
      .filter((existing) => !(existing.pluginId === page.pluginId && existing.id === page.id)),
    page,
  ]);
  return () => pluginPagesStore.set(pluginPagesStore.get().filter((existing) => existing !== page));
}
