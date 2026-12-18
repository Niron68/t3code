import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";

import type { PluginWebApi, PluginWebDefinition, T3PluginGlobal } from "@t3tools/plugin-sdk/web";

import {
  lockComponentOverrides,
  registerComponentOverride,
  renderedComponentIds,
} from "./overrides";
import {
  addPluginCommand,
  addPluginPage,
  addPluginSlot,
  pendingPluginNavigationStore,
  setActivePlugin,
} from "./registry";
import type { AppRouter } from "../router";
import { pluginUi } from "./pluginUi";
import { addPluginThreadAction } from "./threadActions";
import {
  createPluginThread,
  sendPluginMessage,
  linkPluginPullRequest,
  settlePluginThread,
  listPluginProjects,
  listPluginThreads,
  makePluginStorage,
  openPluginThread,
  subscribePluginProjects,
  subscribePluginThreads,
  usePluginActiveThread,
  usePluginProjects,
  usePluginThreads,
} from "./threadsApi";
import { readStoredPlugins, type StoredPlugin } from "./storage";

const PLUGIN_WEB_API_VERSION = 1;

declare global {
  interface Window {
    T3?: T3PluginGlobal;
  }
}

// The first render waits this long for a plugin's `activate`; slower work carries on after it.
const ACTIVATE_DEADLINE_MS = 1_500;

let defining: { definition: PluginWebDefinition | undefined } | undefined;

function installGlobal(): void {
  if (window.T3) return;
  window.T3 = {
    apiVersion: PLUGIN_WEB_API_VERSION,
    React,
    ReactDOM,
    jsxRuntime,
    definePlugin: (definition) => {
      if (defining === undefined) {
        throw new Error("T3.definePlugin must be called while the plugin's bundle first runs.");
      }
      defining.definition = definition;
    },
  };
}

function makeApi(plugin: StoredPlugin, router: AppRouter): PluginWebApi {
  const prefix = `[plugin:${plugin.pluginId}]`;
  return {
    id: plugin.pluginId,
    environmentId: plugin.environmentId,
    apiVersion: PLUGIN_WEB_API_VERSION,
    React,
    components: {
      override: registerComponentOverride,
      rendered: renderedComponentIds,
    },
    commands: {
      register: (command) =>
        addPluginCommand({
          pluginId: plugin.pluginId,
          id: command.id,
          title: command.title,
          description: command.description,
          keywords: command.keywords,
          shortcut: command.shortcut,
          run: command.run,
        }),
    },
    ui: pluginUi,
    threads: {
      list: listPluginThreads,
      subscribe: subscribePluginThreads,
      useThreads: usePluginThreads,
      open: (ref, options) => openPluginThread(router, ref, options),
      useActive: usePluginActiveThread,
      create: (input) => createPluginThread(input),
      drafts: true,
      send: (input) => sendPluginMessage(input),
      linkPullRequest: (input) => linkPluginPullRequest(input),
      settle: (input) => settlePluginThread(input),
    },
    projects: {
      list: listPluginProjects,
      subscribe: subscribePluginProjects,
      useProjects: usePluginProjects,
    },
    storage: makePluginStorage(plugin.pluginId),
    threadActions: {
      add: (action) => addPluginThreadAction({ ...action, pluginId: plugin.pluginId }),
    },
    slots: {
      add: (slot, component) => addPluginSlot({ pluginId: plugin.pluginId, slot, component }),
    },
    pages: {
      register: (page) =>
        addPluginPage({
          pluginId: plugin.pluginId,
          id: page.id,
          title: page.title,
          component: page.component,
        }),
      open: (id) => pendingPluginNavigationStore.set({ pluginId: plugin.pluginId, pageId: id }),
    },
    settings: {
      current: plugin.settings ?? {},
      get: async () => {
        const { pluginsList, requestPluginRpc } = await import("./rpc");
        const { plugins } = await requestPluginRpc(pluginsList, plugin.environmentId, {});
        return plugins.find((entry) => entry.id === plugin.pluginId)?.settings ?? {};
      },
      set: async (values) => {
        const { pluginsUpdateSettings, requestPluginRpc } = await import("./rpc");
        const result = await requestPluginRpc(pluginsUpdateSettings, plugin.environmentId, {
          id: plugin.pluginId,
          values,
        });
        return result.plugin.settings;
      },
    },
    styles: {
      add: (css) => {
        const style = document.createElement("style");
        style.dataset.t3Plugin = plugin.pluginId;
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      },
    },
    server: {
      call: async <T>(method: string, input?: unknown) => {
        // Loaded on first use: the RPC runtime is not needed to activate a plugin.
        const { pluginsCall, requestPluginRpc } = await import("./rpc");
        const result = await requestPluginRpc(pluginsCall, plugin.environmentId, {
          id: plugin.pluginId,
          method,
          ...(input === undefined ? {} : { input }),
        });
        return result.output as T;
      },
    },
    notify: (toast) => {
      void import("../components/ui/toast").then(({ toastManager }) =>
        toastManager.add({
          type: toast.type ?? "info",
          title: toast.title,
          description: toast.description,
        }),
      );
    },
    log: {
      info: (...args: Array<unknown>) => console.info(prefix, ...args),
      warn: (...args: Array<unknown>) => console.warn(prefix, ...args),
      error: (...args: Array<unknown>) => console.error(prefix, ...args),
    },
  };
}

/** Runs the bundle as a classic inline script, which the desktop CSP allows and `eval` is not. */
function evaluateBundle(plugin: StoredPlugin): PluginWebDefinition | undefined {
  defining = { definition: undefined };
  const script = document.createElement("script");
  script.dataset.t3Plugin = plugin.pluginId;
  script.textContent = `${plugin.code}\n//# sourceURL=t3-plugin://${plugin.environmentId}/${plugin.pluginId}.js`;
  try {
    document.head.append(script);
    return defining.definition;
  } finally {
    script.remove();
    defining = undefined;
  }
}

async function activate(plugin: StoredPlugin, router: AppRouter): Promise<void> {
  const report = (status: "active" | "error", error?: string) =>
    setActivePlugin({
      key: plugin.key,
      environmentId: plugin.environmentId,
      pluginId: plugin.pluginId,
      name: plugin.name,
      hash: plugin.hash,
      status,
      error,
    });
  const definition = evaluateBundle(plugin);
  if (typeof definition?.activate !== "function") {
    report(
      "error",
      "The bundle did not call T3.definePlugin({ activate }). Check the console for a syntax error.",
    );
    return;
  }
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const activation = Promise.resolve(definition.activate(makeApi(plugin, router)));
    const finished = await Promise.race([
      activation.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ACTIVATE_DEADLINE_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    report("active");
    if (!finished) {
      console.warn(
        `[plugin:${plugin.pluginId}] activate() is still running; the app rendered without waiting. Component overrides it registers from now on are refused.`,
      );
      activation.catch((error: unknown) => {
        console.error(`[plugin:${plugin.pluginId}] activate failed.`, error);
        report("error", error instanceof Error ? error.message : String(error));
      });
    }
  } catch (error) {
    console.error(`[plugin:${plugin.pluginId}] activate failed.`, error);
    report("error", error instanceof Error ? error.message : String(error));
  }
}

let booted: Promise<void> | undefined;

/** Runs every enabled plugin this device stored, before the app's first render. */
export function bootPlugins(router: AppRouter): Promise<void> {
  booted ??= (async () => {
    installGlobal();
    try {
      const plugins = (await readStoredPlugins()).filter((plugin) => plugin.enabled);
      for (const plugin of plugins.toSorted((a, b) => a.key.localeCompare(b.key))) {
        await activate(plugin, router);
      }
    } catch (error) {
      console.error("[plugins] Boot failed; starting without plugins.", error);
    } finally {
      lockComponentOverrides();
    }
  })();
  return booted;
}
