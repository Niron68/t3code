import {
  Component,
  createElement,
  type ErrorInfo,
  type ReactNode,
  useSyncExternalStore,
} from "react";

import { pluginSlotsStore } from "./registry";

/**
 * Named places plugins add interface to; the names are plugin API, so keep them when code moves.
 * `app.overlay` is always mounted; `chat.header` gets `environmentId`, `threadId` and `title`;
 * `sidebar.sections` sits above the threads list; `thread.pullRequest` sits under the merge request
 * row of a thread's details and gets `PullRequestSlotProps`.
 */
export type PluginSlotName =
  | "app.overlay"
  | "sidebar.footer"
  | "sidebar.sections"
  | "chat.header"
  | "thread.pullRequest";

/** Keeps one plugin's failure from taking down the app around it. */
export class PluginErrorBoundary extends Component<
  { readonly pluginId: string; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[plugin:${this.props.pluginId}] render failed.`, error, info.componentStack);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Whether any plugin renders into `name`. */
export function usePluginSlotPresent(name: PluginSlotName): boolean {
  const entries = useSyncExternalStore(pluginSlotsStore.subscribe, pluginSlotsStore.get);
  return entries.some((entry) => entry.slot === name);
}

export function PluginSlot({
  name,
  props,
}: {
  readonly name: PluginSlotName;
  readonly props?: Readonly<Record<string, unknown>>;
}) {
  const entries = useSyncExternalStore(pluginSlotsStore.subscribe, pluginSlotsStore.get);
  const matching = entries.filter((entry) => entry.slot === name);
  if (matching.length === 0) return null;
  return matching.map((entry) => (
    <PluginErrorBoundary key={entry.key} pluginId={entry.pluginId}>
      {createElement(entry.component as (props: object) => ReactNode, props ?? {})}
    </PluginErrorBoundary>
  ));
}
