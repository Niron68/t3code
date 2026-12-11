import { describe, expect, it } from "vite-plus/test";

import { pluginActionId, withPluginThreadActions } from "./threadActions";

const thread = { id: "t1" } as never;
const base = [
  { id: "find", label: "Find" },
  { id: "rename", label: "Rename" },
  { id: "archive", label: "Archive", destructive: true },
  { id: "delete", label: "Delete", destructive: true },
];

describe("withPluginThreadActions", () => {
  it("puts plugin actions before the destructive ones, only when they apply", () => {
    const items = withPluginThreadActions(
      base,
      [
        {
          pluginId: "vitiproject",
          id: "request-review",
          label: "Request review",
          when: () => true,
          run: () => {},
        },
        { pluginId: "other", id: "never", label: "Never", when: () => false, run: () => {} },
      ],
      thread,
    );
    expect(items.map((item) => item.id)).toEqual([
      "find",
      "rename",
      pluginActionId("vitiproject", "request-review"),
      "archive",
      "delete",
    ]);
  });

  it("keeps the menu as is without plugin actions", () => {
    expect(withPluginThreadActions(base, [], thread)).toEqual(base);
  });

  it("skips an action whose when throws", () => {
    const items = withPluginThreadActions(
      base,
      [
        {
          pluginId: "p",
          id: "x",
          label: "X",
          when: () => {
            throw new Error("boom");
          },
          run: () => {},
        },
      ],
      thread,
    );
    expect(items).toEqual(base);
  });
});
