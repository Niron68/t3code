# Plugins

How the plugin system fits the architecture, and the traps in it. The user guide is [docs/user/plugins.md](../user/plugins.md).

## Trust follows the code's location

A plugin lives on a server (`~/.t3/plugins/<id>`). Its server module runs in the server process with no sandbox, like a workflow, so installing, pulling and uninstalling need `terminal:operate`. Its web bundle runs in a client's window, where it can read every connected environment's credentials, so a client runs only a bundle hash its person enabled on that device ([storage.ts](../../apps/web/src/plugins/storage.ts)), never whatever a server currently serves. Auto-update is a per-device opt-in that relaxes exactly that.

## Plugins run before the first render

[boot.ts](../../apps/web/src/plugins/boot.ts) activates stored bundles from IndexedDB inside `main.tsx`'s startup, loading [runtime.ts](../../apps/web/src/plugins/runtime.ts) only when one is enabled, before any server connects, and the app waits for that at most 1.5 seconds. Anything a plugin needs during `activate` must come from the stored entry (hence the settings snapshot), not from an RPC. Bundles run as inline classic scripts because the desktop CSP allows `'unsafe-inline'` but not `eval` or `blob:` scripts.

## Component overrides

[pluginOverrides.ts](../../apps/web/vite/pluginOverrides.ts) rewrites every top-level PascalCase function in `apps/web/src/**/*.tsx` into a hoisted wrapper that calls `__t3c`, and wraps `const X = memo(...)`/`forwardRef(...)` results with `__t3m`, which swaps the inner function in place. Both keep the original function where React Compiler finds it and add no React element. Overrides are locked once plugins have activated, since swapping an implementation mid-session would change the hooks a fiber runs. Override ids are file paths and names, so renaming or moving a component breaks the plugins that target it; slots ([PluginSlot.tsx](../../apps/web/src/plugins/PluginSlot.tsx)) are the stable alternative and their names are API.

## Server side

[PluginHost.ts](../../apps/server/src/plugins/PluginHost.ts) reloads every plugin when a size or mtime under the folder changes, checked on each plugin RPC rather than by a watcher. Node caches modules by URL, so the entry is imported with a fresh `?v=` and files it imports keep their first version until restart. Plugin settings live in `userdata/plugin-settings/<id>.json`, outside the plugin folder, so reinstalling a plugin keeps them. Hooks subscribe to the `MilestoneHub`, never to orchestration events, so a plugin cannot depend on the event log's internal shape.
