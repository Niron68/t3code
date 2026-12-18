import type { PluginProject, PluginThread, PluginThreadCreateInput } from "@t3tools/plugin-sdk/web";
import type {
  LaunchIdleThreadInput,
  StartThreadTurnInput,
} from "@t3tools/client-runtime/operations";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { planThreadPullRequestMutation } from "@t3tools/client-runtime/thread-pull-request-compatibility";
import {
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  type MessageId,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ModelSelection,
  type RuntimeMode,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import { useParams } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";

import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, readThreadShells, subscribeProjects, useProjects } from "../state/entities";
import { newMessageId, newThreadId } from "../lib/utils";
import { resolveNewThreadModelSelectionFor } from "../lib/seedDraftModelSelection";
import { readEnvironment } from "../state/environments";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { hasLiveOperateGrant, threadTriagePermitted } from "../state/use-orchestration-command";
import { useComposerDraftStore } from "../composerDraftStore";
import { markInPlaceReveal } from "./inPlaceReveal";
import { buildThreadRouteParams } from "../threadRoutes";
import { liveDriverOf, toPluginThread } from "./pluginThread";

const toLivePluginThread = (shell: EnvironmentThreadShell) =>
  toPluginThread(shell, liveDriverOf(shell.environmentId));

export function toPluginProject(project: EnvironmentProject): PluginProject {
  return {
    environmentId: project.environmentId,
    id: project.id,
    title: project.title,
    workspaceRoot: project.workspaceRoot,
  };
}

export function listPluginThreads(): PluginThread[] {
  return readThreadShells().map(toLivePluginThread);
}

export function subscribePluginThreads(listener: (threads: PluginThread[]) => void): () => void {
  return appAtomRegistry.subscribe(environmentThreadShells.threadShellsAtom, (shells) =>
    listener(shells.map(toLivePluginThread)),
  );
}

export function usePluginThreads(): PluginThread[] {
  return useAtomValue(environmentThreadShells.threadShellsAtom).map(toLivePluginThread);
}

export function listPluginProjects(): PluginProject[] {
  return readProjects().map(toPluginProject);
}

export function subscribePluginProjects(listener: (projects: PluginProject[]) => void): () => void {
  return subscribeProjects((projects) => listener(projects.map(toPluginProject)));
}

export function usePluginProjects(): PluginProject[] {
  return useProjects().map(toPluginProject);
}

export function openPluginThread(
  router: AppRouter,
  ref: { readonly environmentId: string; readonly threadId: string },
  options?: { readonly reveal?: boolean },
): void {
  const threadRef = scopeThreadRef(
    EnvironmentId.make(ref.environmentId),
    ThreadId.make(ref.threadId),
  );
  // Opened from the plugin's own list: the threads list stays where it is.
  if (options?.reveal === false) markInPlaceReveal(scopedThreadKey(threadRef));
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

/** The thread the app shows, or null on any other page. */
export function usePluginActiveThread(): { environmentId: string; threadId: string } | null {
  const params = useParams({ strict: false }) as {
    readonly environmentId?: string;
    readonly threadId?: string;
  };
  return params.environmentId && params.threadId
    ? { environmentId: params.environmentId, threadId: params.threadId }
    : null;
}

/** Per-device values a plugin keeps for itself, such as which of its sections are open. */
export function makePluginStorage(pluginId: string) {
  const key = (name: string) => `t3-plugin:${pluginId}:${name}`;
  return {
    get: <T>(name: string): T | undefined => {
      try {
        const raw = localStorage.getItem(key(name));
        return raw === null ? undefined : (JSON.parse(raw) as T);
      } catch {
        return undefined;
      }
    },
    set: (name: string, value: unknown): void => {
      try {
        if (value === undefined) localStorage.removeItem(key(name));
        else localStorage.setItem(key(name), JSON.stringify(value));
      } catch {
        // Storage can be full or blocked; the plugin keeps working without it.
      }
    },
  };
}

/** Base of a new worktree when the plugin names none: the remote's default branch. */
const DEFAULT_PLUGIN_WORKTREE_BASE = "origin/HEAD";

export function toStartTurnInput(
  input: PluginThreadCreateInput,
  ctx: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly workspaceRoot: string;
    readonly now: string;
  },
): StartThreadTurnInput {
  const interactionMode = input.interactionMode ?? "default";
  const workspace = input.workspace;
  const existing = workspace.kind === "existing" ? workspace : null;
  return {
    threadId: ctx.threadId,
    message: { messageId: ctx.messageId, role: "user", text: input.message, attachments: [] },
    modelSelection: ctx.modelSelection,
    runtimeMode: ctx.runtimeMode,
    interactionMode,
    dispatchMode: "start",
    createdAt: ctx.now,
    bootstrap: {
      createThread: {
        projectId: ProjectId.make(input.projectId),
        title: input.title,
        modelSelection: ctx.modelSelection,
        runtimeMode: ctx.runtimeMode,
        interactionMode,
        branch: existing?.branch ?? null,
        worktreePath: existing?.worktreePath ?? null,
        createdAt: ctx.now,
      },
      ...(workspace.kind === "worktree"
        ? {
            prepareWorktree: {
              projectCwd: ctx.workspaceRoot,
              baseBranch: workspace.baseRef ?? DEFAULT_PLUGIN_WORKTREE_BASE,
              ...(workspace.branch === undefined ? {} : { branch: workspace.branch }),
            },
            runSetupScript: true,
          }
        : {}),
    },
  };
}

export function toWorkspaceStrategy(
  workspace: PluginThreadCreateInput["workspace"],
  _workspaceRoot: string,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  switch (workspace.kind) {
    case "root":
      return { type: "root" };
    case "worktree":
      return {
        type: "worktree",
        baseRef: workspace.baseRef ?? DEFAULT_PLUGIN_WORKTREE_BASE,
        ...(workspace.branch === undefined ? {} : { branch: workspace.branch }),
      };
    case "existing":
      return {
        type: "existing_worktree",
        worktreePath: workspace.worktreePath,
        ...(workspace.branch === null ? {} : { branch: workspace.branch }),
      };
  }
}

export function toLaunchIdleInput(
  input: PluginThreadCreateInput,
  ctx: {
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly workspaceRoot: string;
  },
): LaunchIdleThreadInput {
  return {
    threadId: ctx.threadId,
    projectId: ProjectId.make(input.projectId),
    title: input.title,
    modelSelection: ctx.modelSelection,
    runtimeMode: ctx.runtimeMode,
    interactionMode: input.interactionMode ?? "default",
    workspaceStrategy: toWorkspaceStrategy(input.workspace, ctx.workspaceRoot),
  };
}

/**
 * Creates a thread and sends its first message, or with `send: false` leaves the message in the
 * new thread's composer as a draft; the caller opens it.
 */
export async function createPluginThread(
  input: PluginThreadCreateInput,
  deps: { readonly permitted?: (environmentId: EnvironmentId) => boolean } = {},
): Promise<{ environmentId: string; threadId: string }> {
  const environmentId = EnvironmentId.make(input.environmentId);
  const permitted = deps.permitted ?? hasLiveOperateGrant;
  if (!permitted(environmentId)) {
    throw new Error("This connection has no permission to start threads.");
  }
  const project = readProjects().find(
    (entry) => entry.environmentId === input.environmentId && entry.id === input.projectId,
  );
  if (project === undefined) throw new Error(`Unknown project ${input.projectId}.`);
  const modelSelection = resolveNewThreadModelSelectionFor({
    environmentId,
    projectId: ProjectId.make(input.projectId),
  });
  if (modelSelection === null) throw new Error("No model is configured for this project.");
  // The project's default runtime mode, as a new thread from the composer gets it.
  const settings = readEnvironment(environmentId)?.serverConfig?.settings;
  const runtimeMode = settings
    ? resolveProjectSettings(settings, ProjectId.make(input.projectId), project).settings
        .defaultRuntimeMode
    : DEFAULT_RUNTIME_MODE;
  const threadId = newThreadId();
  if (input.send === false) {
    const launched = await runAtomCommand(appAtomRegistry, threadEnvironment.launchIdle, {
      environmentId,
      input: toLaunchIdleInput(input, {
        threadId,
        modelSelection,
        runtimeMode,
        workspaceRoot: project.workspaceRoot,
      }),
    });
    if (launched._tag === "Failure") {
      const error = Cause.squash(launched.cause);
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(environmentId, threadId), input.message);
    return { environmentId: input.environmentId, threadId };
  }
  const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
    environmentId,
    input: toStartTurnInput(input, {
      threadId,
      messageId: newMessageId(),
      modelSelection,
      runtimeMode,
      workspaceRoot: project.workspaceRoot,
      now: new Date().toISOString(),
    }),
  });
  if (result._tag === "Failure") {
    const error = Cause.squash(result.cause);
    throw new Error(error instanceof Error ? error.message : String(error));
  }
  return { environmentId: input.environmentId, threadId };
}

export function toSendInput(
  message: string,
  ctx: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: "default" | "plan";
  },
): StartThreadTurnInput {
  return {
    threadId: ctx.threadId,
    message: { messageId: ctx.messageId, role: "user", text: message, attachments: [] },
    runtimeMode: ctx.runtimeMode,
    interactionMode: ctx.interactionMode,
    // After the running turn, if any; right away on an idle thread.
    dispatchMode: "queue",
  };
}

/** Sends a message to an existing thread, as the user would from its composer. */
export async function sendPluginMessage(
  input: { readonly environmentId: string; readonly threadId: string; readonly message: string },
  deps: { readonly permitted?: (environmentId: EnvironmentId) => boolean } = {},
): Promise<void> {
  const environmentId = EnvironmentId.make(input.environmentId);
  if (!(deps.permitted ?? hasLiveOperateGrant)(environmentId)) {
    throw new Error("This connection has no permission to send messages.");
  }
  const shell = readThreadShells().find(
    (thread) => thread.environmentId === input.environmentId && thread.id === input.threadId,
  );
  if (shell === undefined) throw new Error(`Unknown thread ${input.threadId}.`);
  const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
    environmentId,
    input: toSendInput(input.message, {
      threadId: shell.id,
      messageId: newMessageId(),
      runtimeMode: shell.runtimeMode,
      interactionMode: shell.interactionMode,
    }),
  });
  if (result._tag === "Failure") {
    const error = Cause.squash(result.cause);
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}

/** Settles a thread, as its Settle action does (without the Undo notice). */
export async function settlePluginThread(
  input: { readonly environmentId: string; readonly threadId: string },
  deps: { readonly permitted?: (environmentId: EnvironmentId) => boolean } = {},
): Promise<void> {
  const environmentId = EnvironmentId.make(input.environmentId);
  if (!(deps.permitted ?? threadTriagePermitted)(environmentId)) {
    throw new Error("This connection has no permission to settle threads.");
  }
  const shell = readThreadShells().find(
    (thread) => thread.environmentId === input.environmentId && thread.id === input.threadId,
  );
  if (shell === undefined) throw new Error(`Unknown thread ${input.threadId}.`);
  if (toPluginThread(shell).settled) return;
  const result = await runAtomCommand(appAtomRegistry, threadEnvironment.settle, {
    environmentId,
    input: { threadId: shell.id },
  });
  if (result._tag === "Failure") {
    const error = Cause.squash(result.cause);
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}

/** Links a pull or merge request to a thread, as the Link pull request dialog does. */
export async function linkPluginPullRequest(
  input: { readonly environmentId: string; readonly threadId: string; readonly url: string },
  deps: { readonly permitted?: (environmentId: EnvironmentId) => boolean } = {},
): Promise<void> {
  const environmentId = EnvironmentId.make(input.environmentId);
  if (!(deps.permitted ?? hasLiveOperateGrant)(environmentId)) {
    throw new Error("This connection has no permission to link pull requests.");
  }
  const shell = readThreadShells().find(
    (thread) => thread.environmentId === input.environmentId && thread.id === input.threadId,
  );
  if (shell === undefined) throw new Error(`Unknown thread ${input.threadId}.`);
  const parsed = sourceControlClients.parseChangeRequestUrl(input.url)?.link;
  if (parsed === undefined) throw new Error(`Not a pull or merge request URL: ${input.url}`);
  if (
    visibleThreadPullRequests(shell.pullRequests ?? []).some((entry) =>
      threadPullRequestKeysEqual(entry, parsed),
    )
  ) {
    return;
  }
  const mutation = planThreadPullRequestMutation({
    capabilities: appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment
      .capabilities,
    threadId: shell.id,
    reference: { ...parsed, url: input.url },
    linked: true,
  });
  if (mutation === null || mutation.type !== "thread.pull-request.link") {
    throw new Error("This environment does not support linking pull requests.");
  }
  const result = await runAtomCommand(appAtomRegistry, threadEnvironment.linkPullRequest, {
    environmentId,
    input: mutation.input,
  });
  if (result._tag === "Failure") {
    const error = Cause.squash(result.cause);
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}
