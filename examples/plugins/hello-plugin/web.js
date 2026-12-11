// Runs in the T3 Code window once enabled in Settings → Plugins. No build step needed:
// React comes from the app through the global T3 object.
T3.definePlugin({
  activate(api) {
    const h = api.React.createElement;

    // 1. A command palette entry that calls this plugin's server method.
    api.commands.register({
      id: "ping",
      title: "Hello Plugin: ping the server",
      keywords: ["hello", "example"],
      run: async () => {
        const result = await api.server.call("ping", { from: "palette" });
        api.notify({
          type: "success",
          title: "Pong from the server",
          description: `Runs settled since the plugin loaded: ${result.settledRuns}`,
        });
      },
    });

    // 2. Wrap an app component: keep the original and add a small badge next to it.
    api.components.override(
      "components/AppSidebarLayout#AppSidebarLayout",
      (Original) =>
        function AppSidebarLayoutWithBadge(props) {
          return h(
            api.React.Fragment,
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

    // 3. Plain CSS, scoped by your own class names or the app's data-slot attributes.
    api.styles.add(`
      .hello-plugin-badge {
        position: fixed; right: 12px; bottom: 12px; z-index: 50;
        padding: 2px 8px; border-radius: 9999px; font-size: 11px;
        background: var(--app-theme-accent, #7c3aed); color: white; opacity: .85;
        pointer-events: none;
      }
    `);

    api.log.info("Activated.");
  },
});
