import type { QueryClient } from "@tanstack/react-query";

export const UNSAVED_MAIL_WORK_KEY = ["mail", "unsaved-work"] as const;

/** Forgotten soon after it ends, because it holds the message's text and files. */
const FORGET_AFTER_MS = 1000;

/** Runs a draft save or a send as a mutation without an observer, so sign-out can count it and it leaves memory even when compose closed first. */
export function runUnsavedMailWork<Result>(queryClient: QueryClient, work: () => Promise<Result>): Promise<Result> {
  return queryClient
    .getMutationCache()
    .build(queryClient, { mutationKey: UNSAVED_MAIL_WORK_KEY, mutationFn: work, gcTime: FORGET_AFTER_MS })
    .execute(undefined);
}

/** Sends and draft saves change no cached mail until the server has answered, so a sync can run beside them. */
export function changesCachedMail(mutation: { options: { mutationKey?: readonly unknown[] } }): boolean {
  return mutation.options.mutationKey !== UNSAVED_MAIL_WORK_KEY;
}
