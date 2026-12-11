import type { PluginProject, PluginThread, PluginThreadStatus } from "@t3tools/plugin-sdk/web";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readProjects,
  readThreadShells,
  subscribeProjects,
  useProjects,
  useThreadShells,
} from "../state/entities";
import { environmentThreadShells } from "../state/threads";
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
): void {
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams({
      environmentId: EnvironmentId.make(ref.environmentId),
      threadId: ThreadId.make(ref.threadId),
    }),
  });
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
