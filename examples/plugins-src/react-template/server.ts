// Loaded by the T3 Code server, which strips the types itself; no build step needed.
import type { PluginServerSetup } from "@t3tools/plugin-sdk/server";

const setup: PluginServerSetup = (ctx) => {
  ctx.rpc.handle("greet", () => `Hello, ${String(ctx.settings.get().name)}!`);
};

export default setup;
