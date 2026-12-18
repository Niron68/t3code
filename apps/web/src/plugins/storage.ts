/**
 * Plugin web bundles this device trusts, kept in IndexedDB so they can run before the app renders
 * and before any server connects. A bundle only gets here when its person enables it in
 * Settings → Plugins, and it runs exactly as stored: a newer bundle on the server waits for them
 * to accept it, unless they chose automatic updates for that plugin.
 */

export interface StoredPlugin {
  /** `<environmentId>/<pluginId>` */
  readonly key: string;
  readonly environmentId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly version: string;
  readonly hash: string;
  readonly code: string;
  readonly enabled: boolean;
  readonly autoUpdate: boolean;
  /** The plugin's settings as of the last connection, so `activate` has them before one. */
  readonly settings?: Readonly<Record<string, string | number | boolean>>;
}

const DB_NAME = "t3code-plugins";
const STORE = "bundles";

export const storedPluginKey = (environmentId: string, pluginId: string) =>
  `${environmentId}/${pluginId}`;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(STORE, { keyPath: "key" });
    });
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
  } finally {
    db.close();
  }
}

export async function readStoredPlugins(): Promise<ReadonlyArray<StoredPlugin>> {
  try {
    return (await run("readonly", (store) => store.getAll())) as Array<StoredPlugin>;
  } catch (error) {
    // Private windows and blocked storage: run without plugins rather than not at all.
    console.warn("[plugins] Could not read stored plugins.", error);
    return [];
  }
}

export async function writeStoredPlugin(plugin: StoredPlugin): Promise<void> {
  await run("readwrite", (store) => store.put(plugin));
  void reloadSnapshot();
}

export async function deleteStoredPlugin(key: string): Promise<void> {
  await run("readwrite", (store) => store.delete(key));
  void reloadSnapshot();
}

/** Records a plugin's current settings so its next activation starts with them. */
export async function updateStoredSettings(
  key: string,
  settings: Readonly<Record<string, string | number | boolean>>,
): Promise<void> {
  const entry = (await readStoredPlugins()).find((candidate) => candidate.key === key);
  if (entry === undefined || JSON.stringify(entry.settings ?? {}) === JSON.stringify(settings)) {
    return;
  }
  await writeStoredPlugin({ ...entry, settings });
}

// A subscribable copy for the settings page, loaded when someone first subscribes.
let snapshot: ReadonlyArray<StoredPlugin> = [];
let loaded = false;
const listeners = new Set<() => void>();

async function reloadSnapshot(): Promise<void> {
  snapshot = await readStoredPlugins();
  loaded = true;
  for (const listener of listeners) listener();
}

export const storedPluginsStore = {
  get: (): ReadonlyArray<StoredPlugin> => snapshot,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    if (!loaded) void reloadSnapshot();
    return () => listeners.delete(listener);
  },
};
