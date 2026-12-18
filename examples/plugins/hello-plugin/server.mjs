// Runs inside the T3 Code server process, with the same access as the server.
export default {
  setup(ctx) {
    let settledRuns = 0;

    ctx.on("thread.run_settled", (event) => {
      settledRuns += 1;
      ctx.log.info(`A run settled in thread ${event.threadId} (${settledRuns} so far).`);
    });

    // Called from the plugin's interface code with api.server.call("ping", input).
    ctx.rpc.handle("ping", (input) => ({
      greeting: ctx.settings.get().greeting,
      echo: input ?? null,
      settledRuns,
      at: new Date().toISOString(),
    }));

    // Agents see this through t3_plugin_tools_list and call it with t3_plugin_tool_call.
    ctx.tools.add({
      name: "settled_run_count",
      description: "How many agent runs settled since the Hello Plugin loaded.",
      inputSchema: { type: "object", properties: {} },
      handler: () => ({ settledRuns }),
    });

    ctx.settings.onChange((values) => ctx.log.info("Settings changed:", values));
    ctx.onDispose(() => ctx.log.info("Unloaded."));
    ctx.log.info("Loaded. Data folder:", ctx.dataDir);
  },
};
