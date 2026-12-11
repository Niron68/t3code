import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";

import {
  type ComponentOverride,
  lockComponentOverrides,
  registerComponentOverride,
  renderedComponentIds,
} from "./overrides";
import { addPluginCommand, setActivePlugin } from "./registry";
import { readStoredPlugins, type StoredPlugin } from "./storage";

const PLUGIN_WEB_API_VERSION = 1;

/** What a plugin's `activate(api)` receives. */
export interface PluginWebApi {
  readonly id: string;
  readonly environmentId: string;
  readonly apiVersion: number;
  readonly React: typeof React;
  readonly components: {
    /**
     * Replace or wrap any app component by `<path under apps/web/src>#<Name>`, for example
     * `components/chat/ChatHeader#ChatHeader`. `factory` gets the current implementation (the
     * original, or another plugin's override) and returns the new one. Call it during `activate`.
     */
    readonly override: (id: string, factory: ComponentOverride) => void;
    /** Component ids that have rendered so far this session. */
    readonly rendered: () => ReadonlyArray<string>;
  };
  readonly commands: {
    /** Adds an entry to the command palette. Returns a function that removes it. */
    readonly register: (command: {
      readonly id: string;
      readonly title: string;
      readonly description?: string;
      readonly keywords?: ReadonlyArray<string>;
      readonly run: () => unknown;
    }) => () => void;
  };
  readonly styles: {
    /** Adds a stylesheet to the app. Returns a function that removes it. */
    readonly add: (css: string) => () => void;
  };
  readonly server: {
    /** Calls a method the plugin's server module registered with `ctx.rpc.handle`. */
    readonly call: <T = unknown>(method: string, input?: unknown) => Promise<T>;
  };
  /** Shows a toast. */
  readonly notify: (toast: {
    readonly title: string;
    readonly description?: string;
    readonly type?: "info" | "success" | "warning" | "error";
  }) => void;
  readonly log: Pick<Console, "info" | "warn" | "error">;
}

export interface PluginWebDefinition {
  readonly activate: (api: PluginWebApi) => unknown;
}

declare global {
  interface Window {
    T3?: {
      readonly apiVersion: number;
      readonly React: typeof React;
      readonly ReactDOM: typeof ReactDOM;
      readonly jsxRuntime: typeof jsxRuntime;
      readonly definePlugin: (definition: PluginWebDefinition) => void;
    };
  }
}

const ACTIVATE_DEADLINE_MS = 5_000;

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

function makeApi(plugin: StoredPlugin): PluginWebApi {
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
          run: command.run,
        }),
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

async function activate(plugin: StoredPlugin): Promise<void> {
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
    await Promise.race([
      Promise.resolve(definition.activate(makeApi(plugin))),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`activate() took longer than ${ACTIVATE_DEADLINE_MS / 1000}s.`)),
          ACTIVATE_DEADLINE_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    report("active");
  } catch (error) {
    console.error(`[plugin:${plugin.pluginId}] activate failed.`, error);
    report("error", error instanceof Error ? error.message : String(error));
  }
}

let booted: Promise<void> | undefined;

/** Runs every enabled plugin this device stored, before the app's first render. */
export function bootPlugins(): Promise<void> {
  booted ??= (async () => {
    installGlobal();
    try {
      const plugins = (await readStoredPlugins()).filter((plugin) => plugin.enabled);
      for (const plugin of plugins.toSorted((a, b) => a.key.localeCompare(b.key))) {
        await activate(plugin);
      }
    } catch (error) {
      console.error("[plugins] Boot failed; starting without plugins.", error);
    } finally {
      lockComponentOverrides();
    }
  })();
  return booted;
}
