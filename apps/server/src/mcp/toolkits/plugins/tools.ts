import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as PluginHost from "../../../plugins/PluginHost.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PluginHost.PluginHost,
  ],
};

const PluginToolsListTool = Tool.make("t3_plugin_tools_list", {
  ...shared,
  description:
    "List the tools that T3 Code plugins installed on this server add, with each tool's input JSON Schema. Call `t3_plugin_tool_call` to use one.",
  parameters: Schema.Struct({
    plugin: Schema.optionalKey(
      Schema.String.annotate({ description: "Only this plugin's tools." }),
    ),
  }),
  success: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        plugin: Schema.String,
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PluginToolCallTool = Tool.make("t3_plugin_tool_call", {
  ...shared,
  description:
    "Call a tool a T3 Code plugin adds. Find `plugin` and `tool` with `t3_plugin_tools_list`, and give `input` in the shape its schema describes.",
  parameters: Schema.Struct({
    plugin: Schema.String,
    tool: Schema.String,
    input: Schema.optionalKey(Schema.Unknown),
  }),
  success: Schema.Struct({ output: Schema.optionalKey(Schema.Unknown) }),
}).annotate(Tool.Destructive, true);

export const PluginsToolkit = Toolkit.make(PluginToolsListTool, PluginToolCallTool);
