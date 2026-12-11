import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Plugins live in `~/.t3/plugins/<id>/` on the environment that owns them. A plugin may ship a
 * server module (loaded in the server process, fully trusted like workflows) and a single-file
 * web bundle that a client runs in its own window only after the person trusts that exact hash.
 */
const PLUGIN_API_VERSION = 1 as const;
export const PLUGIN_MANIFEST_FILE = "t3-plugin.json";
/** Web bundles are cached by clients, so keep them bounded. */
export const PLUGIN_WEB_BUNDLE_MAX_BYTES = 4 * 1024 * 1024;

export const PluginId = Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,47})$/));
export type PluginId = typeof PluginId.Type;

/** Plugin RPC method names: `getItems`, `checklist.run`. */
export const PluginMethodName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/),
);
export type PluginMethodName = typeof PluginMethodName.Type;

/** Relative path inside the plugin folder; the loader also rejects anything escaping it. */
const PluginRelativePath = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const PluginManifest = Schema.Struct({
  id: PluginId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  version: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  apiVersion: Schema.Literal(PLUGIN_API_VERSION),
  /** Server entry module (`.ts`, `.mjs` or `.js`) whose default export is `definePlugin(...)`. */
  server: Schema.optional(PluginRelativePath),
  /** Single-file classic script that calls `T3.definePlugin(...)` in the client. */
  web: Schema.optional(PluginRelativePath),
});
export type PluginManifest = typeof PluginManifest.Type;

export const PluginServerStatus = Schema.Literals(["none", "running", "error"]);
export type PluginServerStatus = typeof PluginServerStatus.Type;

export const PluginSummary = Schema.Struct({
  id: PluginId,
  name: Schema.String,
  version: Schema.String,
  description: Schema.optional(Schema.String),
  /** sha256 of the web bundle; a client re-asks for trust whenever it changes. */
  webHash: Schema.NullOr(Schema.String),
  serverStatus: PluginServerStatus,
  /** Why the manifest, server module or web bundle could not be loaded. */
  error: Schema.optional(Schema.String),
  /** Methods the server module registered with `ctx.rpc.handle`. */
  methods: Schema.Array(Schema.String),
});
export type PluginSummary = typeof PluginSummary.Type;

export const PluginsListInput = Schema.Struct({});
export type PluginsListInput = typeof PluginsListInput.Type;
export const PluginsListResult = Schema.Struct({
  plugins: Schema.Array(PluginSummary),
});
export type PluginsListResult = typeof PluginsListResult.Type;

export const PluginsGetWebBundleInput = Schema.Struct({ id: PluginId });
export type PluginsGetWebBundleInput = typeof PluginsGetWebBundleInput.Type;
export const PluginsGetWebBundleResult = Schema.Struct({
  id: PluginId,
  hash: Schema.String,
  code: Schema.String,
});
export type PluginsGetWebBundleResult = typeof PluginsGetWebBundleResult.Type;

export const PluginsCallInput = Schema.Struct({
  id: PluginId,
  method: PluginMethodName,
  input: Schema.optional(Schema.Unknown),
});
export type PluginsCallInput = typeof PluginsCallInput.Type;
export const PluginsCallResult = Schema.Struct({
  output: Schema.optional(Schema.Unknown),
});
export type PluginsCallResult = typeof PluginsCallResult.Type;

export class PluginError extends Schema.TaggedError<PluginError>()("PluginError", {
  pluginId: Schema.String,
  message: Schema.String,
}) {}
