import { useEffect, useEffectEvent } from "react";
import type { QueryClient } from "@tanstack/react-query";

const unsavedWorkChecks = new Set<() => boolean>();

/** Makes sign-out ask first while a screen holds something that isn't saved or sent yet. */
export function useUnsavedWorkCheck(holdsUnsavedWork: () => boolean) {
  const check = useEffectEvent(holdsUnsavedWork);
  useEffect(() => {
    const readLatest = () => check();
    unsavedWorkChecks.add(readLatest);
    return () => {
      unsavedWorkChecks.delete(readLatest);
    };
  }, []);
}

export function hasUnsavedWork(queryClient: QueryClient): boolean {
  return queryClient.isMutating() > 0 || [...unsavedWorkChecks].some((check) => check());
}
