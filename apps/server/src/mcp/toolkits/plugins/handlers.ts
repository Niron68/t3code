import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as PluginHost from "../../../plugins/PluginHost.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PluginsToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(PluginsToolkit, {
  t3_plugin_tools_list: McpToolAccess.reads(({ plugin }) =>
    Effect.gen(function* () {
      const host = yield* PluginHost.PluginHost;
      const tools = yield* host.listTools;
      return {
        tools: plugin === undefined ? tools : tools.filter((tool) => tool.plugin === plugin),
      };
    }),
  ),
  // Plugin code is trusted like the server; a tool may change anything, so callers must be able to.
  t3_plugin_tool_call: McpToolAccess.writes(({ plugin, tool, input }) =>
    Effect.gen(function* () {
      const host = yield* PluginHost.PluginHost;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId ?? null;
      const output = yield* host
        .callTool({
          plugin,
          name: tool,
          input,
          caller: { threadId, environmentId: threadId === null ? null : scope.environmentId },
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      return output === undefined ? {} : { output };
    }),
  ),
});
