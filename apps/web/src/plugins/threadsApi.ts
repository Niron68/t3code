import type {
  PluginProject,
  PluginThread,
  PluginThreadCreateInput,
  PluginThreadStatus,
} from "@t3tools/plugin-sdk/web";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  type MessageId,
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
import {
  readProjects,
  readThreadShells,
  subscribeProjects,
  useProjects,
  useThreadShells,
} from "../state/entities";
import { newMessageId, newThreadId } from "../lib/utils";
import { resolveNewThreadModelSelectionFor } from "../lib/seedDraftModelSelection";
import { readEnvironment } from "../state/environments";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { hasLiveOperateGrant } from "../state/use-orchestration-command";
import { markInPlaceReveal } from "./inPlaceReveal";
import { buildThreadRouteParams } from "../threadRoutes";

export function toPluginThread(shell: EnvironmentThreadShell): PluginThread {
  return {
    environmentId: shell.environmentId,
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    branch: shell.branch ?? null,
    worktreePath: shell.worktreePath ?? null,
    status: resolveThreadListRowStatus(shell) as PluginThreadStatus,
    archived: shell.archivedAt != null || shell.deletedAt != null,
    settled:
      shell.settledOverride === "settled" ||
      (shell.settledOverride == null && shell.settledAt != null),
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
  };
}

export function toPluginProject(project: EnvironmentProject): PluginProject {
  return {
    environmentId: project.environmentId,
    id: project.id,
    title: project.title,
    workspaceRoot: project.workspaceRoot,
  };
}

export function listPluginThreads(): PluginThread[] {
  return readThreadShells().map(toPluginThread);
}

export function subscribePluginThreads(listener: (threads: PluginThread[]) => void): () => void {
  return appAtomRegistry.subscribe(environmentThreadShells.threadShellsAtom, (shells) =>
    listener(shells.map(toPluginThread)),
  );
}

export function usePluginThreads(): PluginThread[] {
  return useThreadShells().map(toPluginThread);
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
export const DEFAULT_PLUGIN_WORKTREE_BASE = "origin/HEAD";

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

/** Creates a thread and sends its first message; the caller opens it. */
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
