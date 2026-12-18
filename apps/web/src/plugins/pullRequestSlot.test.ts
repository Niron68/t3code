import { describe, expect, it } from "vite-plus/test";

import { pullRequestSlotProps } from "./pullRequestSlot";

describe("pullRequestSlotProps", () => {
  it("gives the thread and the merge request shown in the thread details", () => {
    expect(
      pullRequestSlotProps(
        { environmentId: "env-1", threadId: "thread-1" } as never,
        911,
        "https://git.example/g/p/-/merge_requests/911",
        {
          title: "Move the organization changes",
          state: "open",
          isDraft: true,
          headRef: "feature/step-928-x",
        } as never,
      ),
    ).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
      number: 911,
      url: "https://git.example/g/p/-/merge_requests/911",
      title: "Move the organization changes",
      state: "open",
      isDraft: true,
      branch: "feature/step-928-x",
    });
  });

  it("works before the merge request details load", () => {
    expect(
      pullRequestSlotProps({ environmentId: "e", threadId: "t" } as never, 5, "u", null),
    ).toEqual({
      environmentId: "e",
      threadId: "t",
      number: 5,
      url: "u",
      title: null,
      state: null,
      isDraft: false,
      branch: null,
    });
  });
});
