# Plugins

Plugins add features to T3 Code or change its interface. A plugin can replace or wrap almost any part of the interface, add pages, command palette entries with shortcuts, CSS and settings, give agents new tools, react to events such as a thread settling, and run code on the server that its interface can call.

> **Only install plugins you trust.** A plugin's server code runs with the same access as your T3 Code server. Its interface code runs in your T3 Code window, where it can read your conversations and act as you.

## Install a plugin

1. In **Settings → Plugins → Install a plugin**, enter a git URL (`https://…`, `ssh://…` or `git@host:path`) or the absolute path of a folder on the server, then choose **Install**. You can also put the plugin's folder in `~/.t3/plugins/` yourself; the folder name must match the plugin's `id`. To use another folder, set `T3CODE_PLUGINS`.
2. The server loads it right away. It reloads a plugin whenever its files change. A plugin installed from git has a **Pull** button to update it; **Uninstall** removes its folder but keeps its settings and data.
3. In **Settings → Plugins**, turn the plugin on, then choose **Reload to apply**. A plugin's settings appear under it on the same page.

Each device enables a plugin's interface code on its own. A device runs the exact version it enabled. When the server has a newer version, the page offers **Update**. Turn on **Auto-update** to take new versions without asking; they apply on the next reload.

When this device is connected to several environments, pick one at the top of **Settings → Plugins** to manage its plugins. Mobile apps don't run plugins yet.

Installing, pulling and uninstalling need the **terminal** permission on that server, since a plugin's code runs there.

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
  "web": "web.js",
  "settings": {
    "greeting": { "type": "string", "title": "Greeting", "default": "Hello" },
    "loud": { "type": "boolean", "title": "Shout", "default": false },
    "mode": { "type": "string", "title": "Mode", "enum": ["short", "long"], "default": "short" }
  }
}
```

To start from a TypeScript and React project with a build set up, copy [`examples/plugins-src/react-template`](../../examples/plugins-src/react-template). Types for both halves are in [`packages/plugin-sdk`](../../packages/plugin-sdk): `@t3tools/plugin-sdk/server` and `@t3tools/plugin-sdk/web`.

`server`, `web` and `settings` are all optional. A setting's `type` is `string`, `number` or `boolean`; a string can have `enum` (a picker) or `multiline: true`. The server keeps the values, and both halves of the plugin read them. [`examples/plugins/hello-plugin`](../../examples/plugins/hello-plugin) uses every feature below.

### Server code

The server module (`.mjs`, `.js`, or `.ts`, whose types the server strips) default-exports `{ setup(ctx) }` or a `setup` function. Setup has 20 seconds to finish.

```js
export default {
  setup(ctx) {
    ctx.rpc.handle("ping", (input) => ({ pong: true, input }));
    ctx.on("thread.run_settled", (event) => ctx.log.info("settled", event.threadId));
    ctx.tools.add({
      name: "word_count",
      description: "Counts the words in text.",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      handler: ({ text }) => ({ words: text.split(/\s+/).filter(Boolean).length }),
    });
    ctx.onDispose(() => {
      /* close what you opened */
    });
  },
};
```

| `ctx`                                                     |                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `dir`                                               | The plugin's id and folder.                                                                                                                                                                                                                                                                                 |
| `dataDir`                                                 | A folder for the plugin's own files. It is kept across updates.                                                                                                                                                                                                                                             |
| `rpc.handle(method, fn)`                                  | A method the plugin's interface code can call. `fn` may be async; its result must be JSON.                                                                                                                                                                                                                  |
| `on(type, fn)`                                            | Runs `fn` for each milestone of that type, or for all of them with `"*"`. Types include `thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, `pr.watch_wake` and `workflow.*`.                                                                                                              |
| `tools.add({ name, description, inputSchema?, handler })` | A tool agents can use. Agents list plugin tools with `t3_plugin_tools_list` and call them with `t3_plugin_tool_call`. `name` uses lowercase letters, digits and underscores. `handler(input, caller)` gets `caller.threadId` and `caller.environmentId`: the thread whose agent called the tool, or `null`. |
| `settings.get()`, `settings.onChange(fn)`                 | The current settings, defaults filled in, and a listener for changes made in Settings.                                                                                                                                                                                                                      |
| `onDispose(fn)`                                           | Runs when the plugin unloads: on edit, removal or server shutdown.                                                                                                                                                                                                                                          |
| `log.info/warn/error`                                     | Writes to the server's log.                                                                                                                                                                                                                                                                                 |

Call `rpc.handle`, `on` and `tools.add` during setup. A helper file the server module imports keeps its first version until the server restarts; edits to the entry file reload right away.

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

| `api`                                                                                                                                              |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `components.override(id, factory)`                                                                                                                 | Replaces an interface component. `factory` gets the current implementation and returns the new one. Call it during `activate`; overrides apply from the next render on and stay for the session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `components.rendered()`                                                                                                                            | The ids of components that have rendered so far, to find what to override.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `commands.register({ id, title, description?, keywords?, shortcut?, run })`                                                                        | Adds a command palette entry. `shortcut` is like `mod+shift+k`, where `mod` is ⌘ on macOS and Ctrl elsewhere. Returns a function that removes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pages.register({ id, title, component })`, `pages.open(id)`                                                                                       | A full page at `/plugins/<plugin id>/<id>`, also listed in the command palette.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `slots.add(slot, component)`                                                                                                                       | Renders a component in a named place: `app.overlay` (always mounted), `sidebar.sections` (above the threads list), `sidebar.footer`, or `chat.header` (props `environmentId`, `threadId`, `title`). Slots stay put across updates better than overrides.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `settings.current`, `settings.get()`, `settings.set(values)`                                                                                       | `current` is the values as of the last connection, ready during `activate`. `get` and `set` reach the server; `set` takes `null` to reset a value.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ui`                                                                                                                                               | The app's own components, to render with `React.createElement`: `CollapsibleSectionHeader` (props `expanded`, `onClick`, `accessory`), `SidebarGroup`, `SidebarMenu`, `SidebarMenuItem`, `SidebarMenuButton`, `SidebarMenuSub`, `SidebarMenuSubItem`, `SidebarMenuSubButton`, `Button`, and `ThreadStatusDot` (prop `status`). Tailwind classes the app does not use are not in its stylesheet; style your own elements with `styles.add`.                                                                                                                                                                                                                         |
| `threads.list()`, `threads.subscribe(fn)`, `threads.useThreads()`, `threads.open({ environmentId, threadId }, { reveal? })`, `threads.useActive()` | The threads of every connected environment: `environmentId`, `id`, `projectId`, `title`, `branch`, `worktreePath`, `status` (as its row shows it: `working`, `input`, `approval`, `failed`, `ready`, …), `archived`, `settled`, `createdAt`, `updatedAt`. `useThreads` is a hook. `open` shows a thread; `reveal: false` keeps the threads list where it is, for a thread opened from the plugin's own list. `useActive` is a hook giving the shown thread's `{ environmentId, threadId }`, or `null`.                                                                                                                                                             |
| `threads.create({ environmentId, projectId, title, message, workspace, interactionMode? })`                                                        | Starts a thread with the project's default model and runtime mode, and sends `message` right away; resolves to `{ environmentId, threadId }` (open it with `threads.open`). `workspace` is `{ kind: "root" }`, `{ kind: "worktree", baseRef?, branch? }` (a new worktree from `baseRef`, default `origin/HEAD`) or `{ kind: "existing", worktreePath, branch }`. `interactionMode: "plan"` starts in plan mode. `send: false` creates the thread idle and leaves `message` in its composer as a draft for the user to send. Check `threads.drafts` first: builds without it ignore `send` and send the message. Rejects when the connection may not start threads. |
| `threads.send({ environmentId, threadId, message })`                                                                                               | Sends a message to a thread as the user would: right away when it is idle, after the running turn otherwise.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `threadActions.add({ id, label, when?, run })`                                                                                                     | An entry in a thread's actions menu (its header menu and its row's right-click menu), above Archive and Delete. `when(thread)` decides, synchronously, whether it shows; `run(thread)` gets the thread as `threads.list` gives it. Returns a function that removes it.                                                                                                                                                                                                                                                                                                                                                                                             |
| `projects.list()`, `projects.subscribe(fn)`, `projects.useProjects()`                                                                              | Projects: `environmentId`, `id`, `title`, `workspaceRoot`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `storage.get(key)`, `storage.set(key, value)`                                                                                                      | JSON values kept on this device for this plugin; `set(key, undefined)` removes one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `styles.add(css)`                                                                                                                                  | Adds a stylesheet. Returns a function that removes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `server.call(method, input?)`                                                                                                                      | Calls a method from the plugin's server code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `notify({ title, description?, type? })`                                                                                                           | Shows a toast.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `React`, `environmentId`, `log`                                                                                                                    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Component ids

Every top-level component function in `apps/web/src` can be overridden. Its id is its file path under `apps/web/src`, without the extension, then `#` and the function name: `components/chat/ChatHeader#ChatHeader`. `api.components.rendered()` lists the ids of what is on screen.

Components written as `function X()` or `const X = memo(...)` / `forwardRef(...)` can be overridden. Arrow-function components can't; override the component that renders them.

`activate` runs before the app first renders, and the app waits for it at most 1.5 seconds. Register overrides right away, not after awaiting something: once the app has rendered, new overrides are refused.

Overrides depend on T3 Code's internal components, which change between versions. Wrapping the original (render `Original` and add to it) survives updates better than replacing it.
