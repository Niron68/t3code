import type { ScopedThreadRef, VcsStatusResult } from "@t3tools/contracts";

/** Props of the `thread.pullRequest` slot, under the merge request row of a thread's details. */
export type PullRequestSlotProps = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly number: number;
  readonly url: string;
  readonly title: string | null;
  readonly state: string | null;
  readonly isDraft: boolean;
  readonly branch: string | null;
};

export function pullRequestSlotProps(
  threadRef: ScopedThreadRef,
  number: number,
  url: string,
  pr: VcsStatusResult["pr"] | null | undefined,
): PullRequestSlotProps {
  return {
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    number,
    url,
    title: pr?.title ?? null,
    state: pr?.state ?? null,
    isDraft: pr?.isDraft === true,
    branch: pr?.headRef ?? null,
  };
}
