import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { createElement } from "react";

import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { Button } from "../components/ui/button";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "../components/ui/sidebar";
import { cn } from "../lib/utils";

// The colors of the thread row's status pill (resolveThreadStatusPill in Sidebar.logic.ts).
const DOT_CLASS: Record<ThreadListStatus, string> = {
  approval: "bg-amber-500 dark:bg-amber-300/90",
  input: "bg-indigo-500 dark:bg-indigo-300/90",
  action: "bg-indigo-500 dark:bg-indigo-300/90",
  request: "bg-guest",
  connecting: "bg-sidebar-muted-foreground",
  reconnecting: "bg-sidebar-muted-foreground",
  offline: "bg-sidebar-muted-foreground",
  preparing: "bg-sky-500 dark:bg-sky-300/80",
  working: "bg-sky-500 dark:bg-sky-300/80",
  waiting: "bg-sidebar-muted-foreground",
  failed: "bg-red-500 dark:bg-red-300/90",
  limited: "bg-amber-500 dark:bg-amber-300/90",
  ready: "bg-emerald-500 dark:bg-emerald-300/90",
};

function threadStatusDotClass(status: ThreadListStatus): string {
  return DOT_CLASS[status] ?? "bg-sidebar-muted-foreground";
}

/** The status dot of a thread row, for a plugin listing threads. */
function ThreadStatusDot({ status }: { readonly status: ThreadListStatus }) {
  return createElement("span", {
    "aria-hidden": true,
    "data-status": status,
    className: cn(
      "inline-block size-1.5 shrink-0 rounded-full",
      threadStatusDotClass(status),
      (status === "working" || status === "preparing") && "animate-pulse",
    ),
  });
}

/** App components handed to plugins (`api.ui`), so plugin interface looks like the app's. */
export const pluginUi = {
  CollapsibleSectionHeader,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  Button,
  ThreadStatusDot,
  threadStatusDotClass,
};
