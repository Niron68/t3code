# Plugins

Plugins add features to T3 Code or change its interface. A plugin can add command palette entries, replace or wrap almost any part of the interface, add CSS, react to events such as a thread settling, and run code on the server that its interface can call.

> **Only install plugins you trust.** A plugin's server code runs with the same access as your T3 Code server. Its interface code runs in your T3 Code window, where it can read your conversations and act as you.

## Install a plugin

1. Put the plugin's folder in `~/.t3/plugins/` on the machine that runs the server. The folder name must match the plugin's `id`. To use another folder, set `T3CODE_PLUGINS`.
2. The server loads it on its next start, or as soon as **Settings → Plugins** is opened or refreshed. It reloads a plugin whenever its files change.
3. In **Settings → Plugins**, turn the plugin on, then choose **Reload to apply**.

Each device enables a plugin's interface code on its own. A device runs the exact version it enabled. When the server has a newer version, the page offers **Update**. Turn on **Auto-update** to take new versions without asking; they apply on the next reload.

Plugins currently load from this device's own server. Mobile apps don't run plugins yet.

## Write a plugin

A plugin is a folder with a `t3-plugin.json`:

```json
{
  "id": "hello-plugin",
  "name": "Hello Plugin",
  "version": "0.1.0",
  "description": "What it does.",
  "apiVersion": 1,
  "server": "server.mjs",
  "web": "web.js"
}
```

`server` and `web` are both optional. [`examples/plugins/hello-plugin`](../../examples/plugins/hello-plugin) uses every feature below.

### Server code

The server module's default export is `{ setup(ctx) }` or a `setup` function. Setup has 20 seconds to finish.

```js
export default {
  setup(ctx) {
    ctx.rpc.handle("ping", (input) => ({ pong: true, input }));
    ctx.on("thread.run_settled", (event) => ctx.log.info("settled", event.threadId));
    ctx.onDispose(() => {
      /* close what you opened */
    });
  },
};
```

| `ctx`                    |                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `dir`              | The plugin's id and folder.                                                                                                                                                                    |
| `dataDir`                | A folder for the plugin's own files. It is kept across updates.                                                                                                                                |
| `rpc.handle(method, fn)` | A method the plugin's interface code can call. `fn` may be async; its result must be JSON.                                                                                                     |
| `on(type, fn)`           | Runs `fn` for each milestone of that type, or for all of them with `"*"`. Types include `thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, `pr.watch_wake` and `workflow.*`. |
| `onDispose(fn)`          | Runs when the plugin unloads: on edit, removal or server shutdown.                                                                                                                             |
| `log.info/warn/error`    | Writes to the server's log.                                                                                                                                                                    |

Call `rpc.handle` and `on` during setup. A helper file the server module imports keeps its first version until the server restarts; edits to the entry file reload right away.

### Interface code

`web` names one JavaScript file that runs as a classic script, not a module. Bundle your code into that one file, and take React from the app rather than bundling your own:

```js
T3.definePlugin({
  activate(api) {
    const h = api.React.createElement;

    api.commands.register({
      id: "ping",
      title: "Hello Plugin: ping",
      run: async () => {
        const result = await api.server.call("ping", { from: "palette" });
        api.notify({ title: "Pong", description: JSON.stringify(result) });
      },
    });

    api.components.override(
      "components/AppSidebarLayout#AppSidebarLayout",
      (Original) =>
        function WithBadge(props) {
          return h(api.React.Fragment, null, h(Original, props), h("div", null, "Hi"));
        },
    );

    api.styles.add(`[data-slot="settings-group"] { border-style: dashed; }`);
  },
});
```

When bundling with Vite, esbuild or Rollup, map `react` to `T3.React`, `react-dom` to `T3.ReactDOM` and `react/jsx-runtime` to `T3.jsxRuntime`, and output an IIFE.

| `api`                                                            |                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `components.override(id, factory)`                               | Replaces an interface component. `factory` gets the current implementation and returns the new one. Call it during `activate`; overrides apply from the next render on and stay for the session. |
| `components.rendered()`                                          | The ids of components that have rendered so far, to find what to override.                                                                                                                       |
| `commands.register({ id, title, description?, keywords?, run })` | Adds a command palette entry. Returns a function that removes it.                                                                                                                                |
| `styles.add(css)`                                                | Adds a stylesheet. Returns a function that removes it.                                                                                                                                           |
| `server.call(method, input?)`                                    | Calls a method from the plugin's server code.                                                                                                                                                    |
| `notify({ title, description?, type? })`                         | Shows a toast.                                                                                                                                                                                   |
| `React`, `environmentId`, `log`                                  |                                                                                                                                                                                                  |

### Component ids

Every top-level component function in `apps/web/src` can be overridden. Its id is its file path under `apps/web/src`, without the extension, then `#` and the function name: `components/chat/ChatHeader#ChatHeader`. `api.components.rendered()` lists the ids of what is on screen.

Components defined as `const X = memo(...)` or arrow functions can't be overridden directly; override the component that renders them.

Overrides depend on T3 Code's internal components, which change between versions. Wrapping the original (render `Original` and add to it) survives updates better than replacing it.
