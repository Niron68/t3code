import type { PluginThread } from "@t3tools/plugin-sdk/web";
import type { ContextMenuItem } from "@t3tools/contracts";

import { createStore } from "./registry";

/** An entry a plugin adds to the thread actions menu (the thread header's menu and the row's). */
export interface PluginThreadAction {
  readonly pluginId: string;
  readonly id: string;
  readonly label: string;
  /** Whether the entry shows for this thread; read when the menu opens, so keep it synchronous. */
  readonly when?: (thread: PluginThread) => boolean;
  readonly run: (thread: PluginThread) => unknown;
}

export const pluginThreadActionsStore = createStore<ReadonlyArray<PluginThreadAction>>([]);

export function addPluginThreadAction(action: PluginThreadAction): () => void {
  pluginThreadActionsStore.set([...pluginThreadActionsStore.get(), action]);
  return () =>
    pluginThreadActionsStore.set(
      pluginThreadActionsStore.get().filter((existing) => existing !== action),
    );
}

export const pluginActionId = (pluginId: string, id: string) => `plugin:${pluginId}:${id}`;

const applies = (action: PluginThreadAction, thread: PluginThread): boolean => {
  try {
    return action.when === undefined || action.when(thread) === true;
  } catch (error) {
    console.error(`[plugin:${action.pluginId}] thread action "${action.id}" when() failed.`, error);
    return false;
  }
};

/** The menu with the plugin entries that apply, placed before the destructive entries. */
export function withPluginThreadActions<T extends string>(
  items: ReadonlyArray<ContextMenuItem<T>>,
  actions: ReadonlyArray<PluginThreadAction>,
  thread: PluginThread,
): ReadonlyArray<ContextMenuItem<T>> {
  const added = actions
    .filter((action) => applies(action, thread))
    .map((action) => ({
      id: pluginActionId(action.pluginId, action.id) as T,
      label: action.label,
    }));
  if (added.length === 0) return items;
  const at = items.findIndex((item) => item.destructive === true);
  const index = at === -1 ? items.length : at;
  return [...items.slice(0, index), ...added, ...items.slice(index)];
}

/** Runs the plugin entry `menuId` names; false when it is not a plugin entry. */
export function runPluginThreadAction(menuId: string, thread: PluginThread): boolean {
  const action = pluginThreadActionsStore
    .get()
    .find((entry) => pluginActionId(entry.pluginId, entry.id) === menuId);
  if (action === undefined) return false;
  void Promise.resolve()
    .then(() => action.run(thread))
    .catch((error: unknown) =>
      console.error(`[plugin:${action.pluginId}] thread action "${action.id}" failed.`, error),
    );
  return true;
}
