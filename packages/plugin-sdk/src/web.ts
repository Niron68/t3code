/**
 * Types for a plugin's interface code, the file `web` names in `t3-plugin.json`.
 *
 *   import type { PluginWebApi } from "@t3tools/plugin-sdk/web";
 *   T3.definePlugin({ activate(api: PluginWebApi) { … } });
 */
import type * as React from "react";

export type PluginSettingValue = string | number | boolean;

/** Named places in the app plugins can render into. */
export type PluginSlotName = "app.overlay" | "sidebar.footer" | "chat.header";

export interface ChatHeaderSlotProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

export type AnyComponent = (...args: Array<any>) => unknown;
export type ComponentOverride = (original: AnyComponent) => AnyComponent;

export interface PluginWebApi {
  readonly id: string;
  readonly environmentId: string;
  readonly apiVersion: number;
  readonly React: typeof React;
  readonly components: {
    /**
     * Replace or wrap an app component by `<path under apps/web/src>#<Name>`, such as
     * `components/chat/ChatHeader#ChatHeader`. Call it during `activate`.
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
      /** `mod+shift+k`: `mod` is ⌘ on macOS and Ctrl elsewhere. */
      readonly shortcut?: string;
      readonly run: () => unknown;
    }) => () => void;
  };
  readonly slots: {
    /** Renders `component` in a named place. Returns a function that removes it. */
    readonly add: (slot: PluginSlotName, component: (props: any) => unknown) => () => void;
  };
  readonly pages: {
    /** A full page at `/plugins/<plugin id>/<id>`, also listed in the command palette. */
    readonly register: (page: {
      readonly id: string;
      readonly title: string;
      readonly component: () => unknown;
    }) => () => void;
    readonly open: (id: string) => void;
  };
  readonly styles: {
    /** Adds a stylesheet to the app. Returns a function that removes it. */
    readonly add: (css: string) => () => void;
  };
  readonly server: {
    /** Calls a method the plugin's server module registered with `ctx.rpc.handle`. */
    readonly call: <T = unknown>(method: string, input?: unknown) => Promise<T>;
  };
  /** The values of the manifest's `settings` form, kept by the server. */
  readonly settings: {
    /** The values as of this device's last connection to the server, for use during `activate`. */
    readonly current: Readonly<Record<string, PluginSettingValue>>;
    readonly get: () => Promise<Readonly<Record<string, PluginSettingValue>>>;
    /** Changes some values; `null` resets one to its default. */
    readonly set: (
      values: Readonly<Record<string, PluginSettingValue | null>>,
    ) => Promise<Readonly<Record<string, PluginSettingValue>>>;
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

/** The global a plugin's bundle finds at `window.T3`. */
export interface T3PluginGlobal {
  readonly apiVersion: number;
  readonly React: typeof React;
  readonly ReactDOM: unknown;
  readonly jsxRuntime: unknown;
  readonly definePlugin: (definition: PluginWebDefinition) => void;
}
