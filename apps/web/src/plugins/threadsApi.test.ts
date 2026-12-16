import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  createPluginThread,
  openPluginThread,
  settlePluginThread,
  toPluginProject,
  toLaunchIdleInput,
  toSendInput,
  toStartTurnInput,
  toWorkspaceStrategy,
} from "./threadsApi";
import { isInPlaceReveal } from "./inPlaceReveal";
import { toPluginThread } from "./pluginThread";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

const keyOf = (environmentId: string, threadId: string) =>
  scopedThreadKey(scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)));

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

describe("toStartTurnInput", () => {
  const ctx = {
    threadId: "thread-9",
    messageId: "message-9",
    modelSelection: { instanceId: "claude", model: "opus" },
    runtimeMode: "approval-required",
    workspaceRoot: "/home/x/repo",
    now: "2026-12-11T12:00:00.000Z",
  } as const;
  const base = {
    environmentId: "env-1",
    projectId: "project-1",
    title: "Build · #938 Something",
    message: "Implement it.",
  } as const;

  it("root uses createThread with no worktree", () => {
    const input = toStartTurnInput({ ...base, workspace: { kind: "root" } }, ctx as never);
    expect(input.bootstrap?.createThread).toMatchObject({
      projectId: "project-1",
      title: "Build · #938 Something",
      branch: null,
      worktreePath: null,
      interactionMode: "default",
    });
    expect(input.bootstrap?.prepareWorktree).toBeUndefined();
    expect(input.titleSeed).toBeUndefined();
    expect(input.message.text).toBe("Implement it.");
  });

  it("worktree sets prepareWorktree with branch", () => {
    const input = toStartTurnInput(
      { ...base, workspace: { kind: "worktree", branch: "feature/task-938-x" } },
      ctx as never,
    );
    expect(input.bootstrap?.prepareWorktree).toEqual({
      projectCwd: "/home/x/repo",
      baseBranch: "origin/HEAD",
      branch: "feature/task-938-x",
    });
    expect(input.bootstrap?.runSetupScript).toBe(true);
  });

  it("worktree keeps a given base ref", () => {
    const input = toStartTurnInput(
      { ...base, workspace: { kind: "worktree", baseRef: "main" } },
      ctx as never,
    );
    expect(input.bootstrap?.prepareWorktree?.baseBranch).toBe("main");
  });

  it("existing sets worktreePath and branch", () => {
    const input = toStartTurnInput(
      {
        ...base,
        workspace: { kind: "existing", worktreePath: "/w/938", branch: "feature/task-938-x" },
      },
      ctx as never,
    );
    expect(input.bootstrap?.createThread).toMatchObject({
      worktreePath: "/w/938",
      branch: "feature/task-938-x",
    });
    expect(input.bootstrap?.prepareWorktree).toBeUndefined();
  });

  it("uses the project's runtime mode", () => {
    const input = toStartTurnInput({ ...base, workspace: { kind: "root" } }, ctx as never);
    expect(input.runtimeMode).toBe("approval-required");
    expect(input.bootstrap?.createThread?.runtimeMode).toBe("approval-required");
  });

  it("sets plan interactionMode", () => {
    const input = toStartTurnInput(
      { ...base, workspace: { kind: "root" }, interactionMode: "plan" },
      ctx as never,
    );
    expect(input.interactionMode).toBe("plan");
    expect(input.bootstrap?.createThread?.interactionMode).toBe("plan");
  });
});

describe("createPluginThread", () => {
  it("rejects without operate permission", async () => {
    await expect(
      createPluginThread(
        {
          environmentId: "env-1",
          projectId: "project-1",
          title: "t",
          message: "m",
          workspace: { kind: "root" },
        },
        { permitted: () => false },
      ),
    ).rejects.toThrow(/permission/);
  });
});

describe("settlePluginThread", () => {
  it("rejects without triage permission", async () => {
    await expect(
      settlePluginThread(
        { environmentId: "env-1", threadId: "thread-1" },
        { permitted: () => false },
      ),
    ).rejects.toThrow(/permission/);
  });
});

describe("openPluginThread", () => {
  const router = { navigate: () => Promise.resolve() } as never;

  it("marks the thread so the sidebar does not reveal it when reveal is false", () => {
    openPluginThread(router, { environmentId: "env-a", threadId: "thread-a" }, { reveal: false });
    expect(isInPlaceReveal(keyOf("env-a", "thread-a"))).toBe(true);
  });

  it("reveals by default", () => {
    openPluginThread(router, { environmentId: "env-b", threadId: "thread-b" });
    expect(isInPlaceReveal(keyOf("env-b", "thread-b"))).toBe(false);
  });
});

describe("toWorkspaceStrategy", () => {
  it("maps root, worktree and existing", () => {
    expect(toWorkspaceStrategy({ kind: "root" }, "/r")).toEqual({ type: "root" });
    expect(toWorkspaceStrategy({ kind: "worktree", branch: "b" }, "/r")).toEqual({
      type: "worktree",
      baseRef: "origin/HEAD",
      branch: "b",
    });
    expect(
      toWorkspaceStrategy({ kind: "existing", worktreePath: "/w", branch: "b" }, "/r"),
    ).toEqual({ type: "existing_worktree", worktreePath: "/w", branch: "b" });
    expect(
      toWorkspaceStrategy({ kind: "existing", worktreePath: "/w", branch: null }, "/r"),
    ).toEqual({ type: "existing_worktree", worktreePath: "/w" });
  });
});

describe("toLaunchIdleInput", () => {
  it("creates the thread with no first message", () => {
    const input = toLaunchIdleInput(
      {
        environmentId: "env-1",
        projectId: "project-1",
        title: "To Fix · #940 x",
        message: "Fix these review threads",
        workspace: { kind: "existing", worktreePath: "/w", branch: "b" },
        send: false,
      },
      {
        threadId: "thread-9",
        modelSelection: { instanceId: "claude", model: "opus" },
        runtimeMode: "approval-required",
        workspaceRoot: "/r",
      } as never,
    );
    expect(input).toMatchObject({
      threadId: "thread-9",
      projectId: "project-1",
      title: "To Fix · #940 x",
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy: { type: "existing_worktree", worktreePath: "/w", branch: "b" },
    });
    expect(input).not.toHaveProperty("initialMessage");
  });
});

describe("toSendInput", () => {
  it("queues the message on the thread with its own modes", () => {
    const input = toSendInput("Request review", {
      threadId: "thread-1",
      messageId: "message-1",
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as never);
    expect(input).toMatchObject({
      threadId: "thread-1",
      message: { messageId: "message-1", role: "user", text: "Request review", attachments: [] },
      runtimeMode: "approval-required",
      interactionMode: "default",
      dispatchMode: "queue",
    });
    expect(input.bootstrap).toBeUndefined();
  });
});

describe("toPluginThread provider", () => {
  it("gives the driver of the thread's provider instance", () => {
    const thread = toPluginThread(
      shell({ modelSelection: { instanceId: "my-claude", model: "opus" } } as never),
      (instanceId) => (instanceId === "my-claude" ? "claudeAgent" : null),
    );
    expect(thread.provider).toBe("claudeAgent");
  });

  it("is null when the instance is unknown", () => {
    expect(toPluginThread(shell({}), () => null).provider).toBeNull();
    expect(toPluginThread(shell({})).provider).toBeNull();
  });
});
