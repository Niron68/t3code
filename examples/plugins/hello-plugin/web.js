// Runs in the T3 Code window once enabled in Settings → Plugins. No build step needed:
// React comes from the app through the global T3 object.
T3.definePlugin({
  activate(api) {
    const React = api.React;
    const h = React.createElement;
    // Settings as of the last connection; activate runs before the app connects.
    const settings = api.settings.current;

    // 1. A command palette entry with a keyboard shortcut, calling this plugin's server method.
    api.commands.register({
      id: "ping",
      title: "Hello Plugin: ping the server",
      keywords: ["hello", "example"],
      shortcut: "mod+shift+y",
      run: async () => {
        const result = await api.server.call("ping", { from: "palette" });
        api.notify({
          type: "success",
          title: result.greeting,
          description: `Runs settled since the plugin loaded: ${result.settledRuns}`,
        });
      },
    });

    // 2. A full page, listed in the command palette as "Hello Plugin".
    api.pages.register({
      id: "home",
      title: "Hello Plugin",
      component: function HelloPage() {
        const [result, setResult] = React.useState(null);
        return h(
          "div",
          { className: "flex flex-col gap-3" },
          h("h1", { className: "text-xl font-semibold" }, "Hello Plugin"),
          h("p", { className: "text-sm text-muted-foreground" }, "A page added by a plugin."),
          h(
            "button",
            {
              className: "w-fit rounded-md border px-3 py-1 text-sm",
              onClick: async () => setResult(await api.server.call("ping", { from: "page" })),
            },
            "Ping the server",
          ),
          result
            ? h(
                "pre",
                { className: "text-xs", "data-hello-result": "" },
                JSON.stringify(result, null, 2),
              )
            : null,
        );
      },
    });

    // 3. Named slots: a link in the sidebar footer and a label in every thread header.
    api.slots.add("sidebar.footer", function HelloSidebarLink() {
      return h(
        "button",
        { className: "hello-plugin-link", onClick: () => api.pages.open("home") },
        "Hello Plugin",
      );
    });
    api.slots.add("chat.header", function HelloThreadLabel(props) {
      return h(
        "span",
        { className: "text-xs text-muted-foreground" },
        `#${String(props.threadId).slice(0, 6)}`,
      );
    });

    // 4. Wrap an app component: keep the original and add a badge next to it.
    if (settings.showBadge) {
      api.components.override(
        "components/AppSidebarLayout#AppSidebarLayout",
        (Original) =>
          function AppSidebarLayoutWithBadge(props) {
            return h(
              React.Fragment,
              null,
              h(Original, props),
              h(
                "div",
                { className: "hello-plugin-badge", title: "Hello Plugin is active" },
                "plugin",
              ),
            );
          },
      );
    }

    // 5. Plain CSS, scoped by your own class names or the app's data-slot attributes.
    const colors = {
      accent: "var(--app-theme-accent, #7c3aed)",
      green: "#16a34a",
      orange: "#ea580c",
    };
    api.styles.add(`
      .hello-plugin-badge {
        position: fixed; right: 12px; bottom: 12px; z-index: 50;
        padding: 2px 8px; border-radius: 9999px; font-size: 11px;
        background: ${colors[settings.badgeColor] ?? colors.accent}; color: white; opacity: .85;
        pointer-events: none;
      }
      .hello-plugin-link { font-size: 12px; text-align: left; opacity: .75; }
      .hello-plugin-link:hover { opacity: 1; text-decoration: underline; }
    `);

    api.log.info("Activated with settings", settings);
  },
});
