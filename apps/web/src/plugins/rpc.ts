import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

/** The server's installed plugins, for Settings → Plugins. */
export const pluginsListQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "plugins:list-query",
  tag: WS_METHODS.pluginsList,
  staleTimeMs: 0,
});

export const pluginsList = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:list",
  tag: WS_METHODS.pluginsList,
});

export const pluginsGetWebBundle = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:get-web-bundle",
  tag: WS_METHODS.pluginsGetWebBundle,
});

export const pluginsUpdateSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:update-settings",
  tag: WS_METHODS.pluginsUpdateSettings,
});

export const pluginsInstall = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:install",
  tag: WS_METHODS.pluginsInstall,
});

export const pluginsUninstall = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:uninstall",
  tag: WS_METHODS.pluginsUninstall,
});

export const pluginsPull = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:pull",
  tag: WS_METHODS.pluginsPull,
});

export const pluginsCall = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "plugins:call",
  tag: WS_METHODS.pluginsCall,
});

const failureMessage = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
};

/** Runs a plugin RPC on one environment as a promise, for plugin code that has no Effect. */
export async function requestPluginRpc<I, A, E>(
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: I }, A, E>,
  environmentId: string,
  input: I,
): Promise<A> {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId: environmentId as EnvironmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Success") return result.value;
  throw new Error(failureMessage(result.cause));
}
