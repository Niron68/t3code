/**
 * Types for a plugin's server module, the file `server` names in `t3-plugin.json`.
 *
 *   import type { PluginServerSetup } from "@t3tools/plugin-sdk/server";
 *   const setup: PluginServerSetup = (ctx) => { ctx.rpc.handle("ping", () => "pong"); };
 *   export default setup;
 */

export type PluginSettingValue = string | number | boolean;
export type PluginSettingsValues = Record<string, PluginSettingValue>;

/** A milestone event; `type` is `thread.run_settled`, `thread.needs_input`, … */
export interface PluginMilestoneEvent {
  readonly type: string;
  readonly id: string;
  readonly occurredAt: string;
  readonly projectId: string | null;
  readonly threadId: string | null;
  readonly [key: string]: unknown;
}

/** Who called a tool: the thread whose agent called it, when the call came from one. */
export interface PluginToolCaller {
  readonly threadId: string | null;
  readonly environmentId: string | null;
}

/** An agent tool; agents reach it through `t3_plugin_tool_call`. */
export interface PluginToolDefinition {
  /** Lowercase letters, digits and underscores. */
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the input, shown to agents. */
  readonly inputSchema?: unknown;
  readonly handler: (input: unknown, caller: PluginToolCaller) => unknown;
}

export interface PluginServerContext {
  readonly id: string;
  /** The plugin's own folder. */
  readonly dir: string;
  /** A folder the plugin may keep state in; it survives updates of the plugin. */
  readonly dataDir: string;
  readonly log: {
    readonly info: (...args: ReadonlyArray<unknown>) => void;
    readonly warn: (...args: ReadonlyArray<unknown>) => void;
    readonly error: (...args: ReadonlyArray<unknown>) => void;
  };
  /** Methods the plugin's web code calls with `api.server.call(method, input)`. */
  readonly rpc: { readonly handle: (method: string, handler: (input: unknown) => unknown) => void };
  /** Milestones by type, or `*` for all of them. */
  readonly on: (type: string, listener: (event: PluginMilestoneEvent) => unknown) => void;
  /** Runs when the plugin is unloaded: on edit, removal or server shutdown. */
  readonly onDispose: (dispose: () => unknown) => void;
  /** The values of the manifest's `settings` form, defaults filled in. */
  readonly settings: {
    readonly get: () => PluginSettingsValues;
    readonly onChange: (listener: (values: PluginSettingsValues) => unknown) => void;
  };
  /** Tools agents can call. Call during setup. */
  readonly tools: { readonly add: (tool: PluginToolDefinition) => void };
}

export type PluginServerSetup = (ctx: PluginServerContext) => unknown;
