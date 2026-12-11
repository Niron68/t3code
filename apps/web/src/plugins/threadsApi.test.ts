import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { toPluginProject, toPluginThread } from "./threadsApi";

// Only the fields the mapper reads; the rest of a shell does not matter here.
function shell(overrides: Partial<EnvironmentThreadShell>): EnvironmentThreadShell {
  return {
    environmentId: "env-1",
    id: "thread-1",
    projectId: "project-1",
    title: "Plan · #938 Something",
    branch: null,
    worktreePath: null,
    runtime: null,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    createdAt: "2026-12-11T10:00:00.000Z",
    updatedAt: "2026-12-11T11:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("toPluginThread", () => {
  it("maps a running thread to working", () => {
    const thread = toPluginThread(
      shell({ runtime: { status: "running" } as EnvironmentThreadShell["runtime"] }),
    );
    expect(thread.status).toBe("working");
    expect(thread).toMatchObject({
      environmentId: "env-1",
      id: "thread-1",
      projectId: "project-1",
      title: "Plan · #938 Something",
      archived: false,
      settled: false,
    });
  });

  it("maps a thread waiting for an answer to input", () => {
    expect(toPluginThread(shell({ hasPendingUserInput: true })).status).toBe("input");
  });

  it("marks archived", () => {
    expect(toPluginThread(shell({ archivedAt: "2026-12-11T12:00:00.000Z" })).archived).toBe(true);
  });

  it("marks settled", () => {
    expect(toPluginThread(shell({ settledOverride: "settled" })).settled).toBe(true);
  });

  it("keeps branch and worktree", () => {
    const thread = toPluginThread(shell({ branch: "feature/task-938-x", worktreePath: "/w/938" }));
    expect(thread.branch).toBe("feature/task-938-x");
    expect(thread.worktreePath).toBe("/w/938");
  });
});

describe("toPluginProject", () => {
  it("keeps workspaceRoot", () => {
    const project = toPluginProject({
      environmentId: "env-1",
      id: "project-1",
      title: "bakus-controller",
      workspaceRoot: "/home/x/bakus-controller",
    } as unknown as EnvironmentProject);
    expect(project).toEqual({
      environmentId: "env-1",
      id: "project-1",
      title: "bakus-controller",
      workspaceRoot: "/home/x/bakus-controller",
    });
  });
});
