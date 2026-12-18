import type { AppRouter } from "../router";
import { lockComponentOverrides } from "./overrides";
import { readStoredPlugins } from "./storage";

/**
 * Runs the plugins this device enabled, before the app's first render. The runtime reaches most
 * of the app, so it loads as its own chunk and only when a plugin is enabled.
 */
export async function bootPlugins(router: AppRouter): Promise<void> {
  try {
    if (!(await readStoredPlugins()).some((plugin) => plugin.enabled)) return;
    const runtime = await import("./runtime");
    await runtime.bootPlugins(router);
  } catch (error) {
    console.error("[plugins] Could not load plugins; starting without them.", error);
  } finally {
    lockComponentOverrides();
  }
}
