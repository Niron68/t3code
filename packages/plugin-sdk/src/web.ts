/**
 * Types for a plugin's interface code, the file `web` names in `t3-plugin.json`.
 *
 *   import type { PluginWebApi } from "@t3tools/plugin-sdk/web";
 *   T3.definePlugin({ activate(api: PluginWebApi) { … } });
 */
import type * as React from "react";

export type PluginSettingValue = string | number | boolean;

/** Named places in the app plugins can render into. */
export type PluginSlotName =
  | "app.overlay"
  | "sidebar.footer"
  | "sidebar.sections"
  | "chat.header"
  | "thread.pullRequest";

/** A thread's state as its row in the threads list shows it. */
export type PluginThreadStatus =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "approval"
  | "input"
  | "request"
  | "preparing"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

/** A thread as plugins see it. */
export interface PluginThread {
  readonly environmentId: string;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly status: PluginThreadStatus;
  /** Archived or deleted. */
  readonly archived: boolean;
  readonly settled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The driver of the thread's provider (`claudeAgent`, `codex`, …), or null when unknown. */
  readonly provider: string | null;
  /** URLs of the pull and merge requests linked to the thread (not the dismissed ones). */
  readonly pullRequests?: ReadonlyArray<string>;
}

/** A project as plugins see it. */
export interface PluginProject {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

/** Where a new thread works. */
export type PluginWorkspace =
  | { readonly kind: "root" }
  /** A new git worktree from `baseRef` (default `origin/HEAD`), on `branch` when given. */
  | { readonly kind: "worktree"; readonly baseRef?: string; readonly branch?: string }
  /** A worktree that already exists, such as another thread's. */
  | { readonly kind: "existing"; readonly worktreePath: string; readonly branch: string | null };

export interface PluginThreadCreateInput {
  readonly environmentId: string;
  readonly projectId: string;
  readonly title: string;
  /** The first message, sent right away. */
  readonly message: string;
  readonly workspace: PluginWorkspace;
  readonly interactionMode?: "default" | "plan";
  /** `false`: the thread is created idle, with `message` left in its composer as a draft to send. */
  readonly send?: boolean;
}

/** An app component; render it with `React.createElement`. */
export type PluginUiComponent = React.ElementType<any>;

/** The app's own components, so a plugin's interface looks like the app's. */
export interface PluginUi {
  readonly CollapsibleSectionHeader: PluginUiComponent;
  readonly SidebarGroup: PluginUiComponent;
  readonly SidebarMenu: PluginUiComponent;
  readonly SidebarMenuItem: PluginUiComponent;
  readonly SidebarMenuButton: PluginUiComponent;
  readonly SidebarMenuSub: PluginUiComponent;
  readonly SidebarMenuSubItem: PluginUiComponent;
  readonly SidebarMenuSubButton: PluginUiComponent;
  readonly Button: PluginUiComponent;
  /** Props `{ status: PluginThreadStatus }`. */
  readonly ThreadStatusDot: AnyComponent;
  /** The CSS classes of a status dot's color. */
  readonly threadStatusDotClass: (status: PluginThreadStatus) => string;
}

/** Props of the `thread.pullRequest` slot, under the merge request row of a thread's details. */
export interface PullRequestSlotProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly number: number;
  readonly url: string;
  readonly title: string | null;
  readonly state: string | null;
  readonly isDraft: boolean;
  /** The merge request's source branch, once its details have loaded. */
  readonly branch: string | null;
}

export interface ChatHeaderSlotProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

export type AnyComponent = (...args: Array<any>) => unknown;
export type ComponentOverride = (original: AnyComponent) => AnyComponent;

export interface PluginWebApi {
  readonly id: string;
  readonly environmentId: string;
  readonly apiVersion: number;
  readonly React: typeof React;
  readonly ui: PluginUi;
  readonly threads: {
    /** Every thread of every connected environment, archived ones included. */
    readonly list: () => ReadonlyArray<PluginThread>;
    readonly subscribe: (listener: (threads: ReadonlyArray<PluginThread>) => void) => () => void;
    /** A hook: the threads, re-rendering when they change. */
    readonly useThreads: () => ReadonlyArray<PluginThread>;
    /**
     * Shows a thread. `reveal: false` keeps the threads list where it is, for a thread opened from
     * the plugin's own list.
     */
    readonly open: (
      ref: { readonly environmentId: string; readonly threadId: string },
      options?: { readonly reveal?: boolean },
    ) => void;
    /** A hook: the thread the app shows, or null on any other page. */
    readonly useActive: () => { readonly environmentId: string; readonly threadId: string } | null;
    /**
     * Creates a thread with the project's default model and runtime mode, and sends its first message. Rejects
     * when this connection may not start threads. Does not open it.
     */
    readonly create: (
      input: PluginThreadCreateInput,
    ) => Promise<{ readonly environmentId: string; readonly threadId: string }>;
    /** True when `create` supports `send: false`; older builds would send the message instead. */
    readonly drafts?: boolean;
    /**
     * Sends a message to a thread as the user would: right away when it is idle, after the running
     * turn otherwise.
     */
    readonly send?: (input: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly message: string;
    }) => Promise<void>;
    /**
     * Links a pull or merge request to a thread, as the thread's Link pull request dialog does. Resolves at
     * once when it is already linked; rejects when the environment cannot link that URL.
     */
    readonly linkPullRequest?: (input: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly url: string;
    }) => Promise<void>;
    /**
     * Settles a thread, as its Settle action does: it leaves the active list until new activity wakes it.
     * Resolves at once when it is already settled.
     */
    readonly settle?: (input: {
      readonly environmentId: string;
      readonly threadId: string;
    }) => Promise<void>;
  };
  readonly projects: {
    readonly list: () => ReadonlyArray<PluginProject>;
    readonly subscribe: (listener: (projects: ReadonlyArray<PluginProject>) => void) => () => void;
    readonly useProjects: () => ReadonlyArray<PluginProject>;
  };
  /** Entries in a thread's actions menu (its header menu and its row's right-click menu). */
  readonly threadActions?: {
    /** `when` decides per thread, synchronously, when the menu opens. Returns a function that removes it. */
    readonly add: (action: {
      readonly id: string;
      readonly label: string;
      readonly when?: (thread: PluginThread) => boolean;
      readonly run: (thread: PluginThread) => unknown;
    }) => () => void;
  };
  /** Values kept on this device for this plugin (JSON, in localStorage). */
  readonly storage: {
    readonly get: <T = unknown>(key: string) => T | undefined;
    /** `undefined` removes the value. */
    readonly set: (key: string, value: unknown) => void;
  };
  readonly components: {
    /**
     * Replace or wrap an app component by `<path under apps/web/src>#<Name>`, such as
     * `components/chat/ChatHeader#ChatHeader`. Call it during `activate`.
     */
    readonly override: (id: string, factory: ComponentOverride) => void;
    /** Component ids that have rendered so far this session. */
    readonly rendered: () => ReadonlyArray<string>;
  };
  readonly commands: {
    /** Adds an entry to the command palette. Returns a function that removes it. */
    readonly register: (command: {
      readonly id: string;
      readonly title: string;
      readonly description?: string;
      readonly keywords?: ReadonlyArray<string>;
      /** `mod+shift+k`: `mod` is ⌘ on macOS and Ctrl elsewhere. */
      readonly shortcut?: string;
      readonly run: () => unknown;
    }) => () => void;
  };
  readonly slots: {
    /** Renders `component` in a named place. Returns a function that removes it. */
    readonly add: (slot: PluginSlotName, component: (props: any) => unknown) => () => void;
  };
  readonly pages: {
    /** A full page at `/plugins/<plugin id>/<id>`, also listed in the command palette. */
    readonly register: (page: {
      readonly id: string;
      readonly title: string;
      readonly component: () => unknown;
    }) => () => void;
    readonly open: (id: string) => void;
  };
  readonly styles: {
    /** Adds a stylesheet to the app. Returns a function that removes it. */
    readonly add: (css: string) => () => void;
  };
  readonly server: {
    /** Calls a method the plugin's server module registered with `ctx.rpc.handle`. */
    readonly call: <T = unknown>(method: string, input?: unknown) => Promise<T>;
  };
  /** The values of the manifest's `settings` form, kept by the server. */
  readonly settings: {
    /** The values as of this device's last connection to the server, for use during `activate`. */
    readonly current: Readonly<Record<string, PluginSettingValue>>;
    readonly get: () => Promise<Readonly<Record<string, PluginSettingValue>>>;
    /** Changes some values; `null` resets one to its default. */
    readonly set: (
      values: Readonly<Record<string, PluginSettingValue | null>>,
    ) => Promise<Readonly<Record<string, PluginSettingValue>>>;
  };
  /** Shows a toast. */
  readonly notify: (toast: {
    readonly title: string;
    readonly description?: string;
    readonly type?: "info" | "success" | "warning" | "error";
  }) => void;
  readonly log: Pick<Console, "info" | "warn" | "error">;
}

export interface PluginWebDefinition {
  readonly activate: (api: PluginWebApi) => unknown;
}

/** The global a plugin's bundle finds at `window.T3`. */
export interface T3PluginGlobal {
  readonly apiVersion: number;
  readonly React: typeof React;
  readonly ReactDOM: unknown;
  readonly jsxRuntime: unknown;
  readonly definePlugin: (definition: PluginWebDefinition) => void;
}
