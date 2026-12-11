import { describe, expect, it } from "vite-plus/test";

import { pluginUi } from "./pluginUi";

const isComponent = (value: unknown) =>
  typeof value === "function" ||
  (typeof value === "object" && value !== null && "$$typeof" in value);

describe("pluginUi", () => {
  it("exposes every documented component", () => {
    const names = [
      "CollapsibleSectionHeader",
      "SidebarGroup",
      "SidebarMenu",
      "SidebarMenuItem",
      "SidebarMenuButton",
      "SidebarMenuSub",
      "SidebarMenuSubItem",
      "SidebarMenuSubButton",
      "Button",
      "ThreadStatusDot",
    ] as const;
    for (const name of names) {
      expect(isComponent(pluginUi[name]), name).toBe(true);
    }
  });

  it("gives every thread status a dot color", () => {
    for (const status of [
      "connecting",
      "reconnecting",
      "offline",
      "approval",
      "input",
      "request",
      "preparing",
      "working",
      "waiting",
      "failed",
      "limited",
      "ready",
    ] as const) {
      expect(pluginUi.threadStatusDotClass(status), status).toMatch(/^bg-/);
    }
  });
});
