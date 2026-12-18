import type { PluginThread, PluginThreadStatus } from "@t3tools/plugin-sdk/web";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import { EnvironmentId } from "@t3tools/contracts";

import { readEnvironmentProviders } from "../state/environments";

/** The driver (`claudeAgent`, `codex`, …) of an environment's provider instance, or null. */
export type DriverOf = (instanceId: string) => string | null;

/** Reads each environment's providers at call time: their list changes as servers report. */
export const liveDriverOf =
  (environmentId: string): DriverOf =>
  (instanceId) =>
    readEnvironmentProviders(EnvironmentId.make(environmentId))?.find(
      (provider) => provider.instanceId === instanceId,
    )?.driver ?? null;

export function toPluginThread(
  shell: EnvironmentThreadShell,
  driverOf: DriverOf = () => null,
): PluginThread {
  const instanceId = shell.modelSelection?.instanceId ?? null;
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
    provider: instanceId === null ? null : driverOf(instanceId),
    pullRequests: visibleThreadPullRequests(shell.pullRequests ?? []).map((link) => link.url),
  };
}
