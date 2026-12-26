import { useEffect, useEffectEvent } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { isAuthNavigationPending } from "@/lib/auth-navigation";

const unsavedWorkChecks = new Set<() => boolean>();

/** Makes sign-out and leaving the page ask first while a screen holds something that isn't saved or sent yet. */
export function useUnsavedWorkCheck(holdsUnsavedWork: () => boolean) {
  const check = useEffectEvent(holdsUnsavedWork);
  useEffect(() => {
    const readLatest = () => check();
    // Signing out has asked already.
    const askBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (!isAuthNavigationPending() && check()) event.preventDefault();
    };
    unsavedWorkChecks.add(readLatest);
    window.addEventListener("beforeunload", askBeforeLeaving);
    return () => {
      window.removeEventListener("beforeunload", askBeforeLeaving);
      unsavedWorkChecks.delete(readLatest);
    };
  }, []);
}

export function hasUnsavedWork(queryClient: QueryClient): boolean {
  return queryClient.isMutating() > 0 || [...unsavedWorkChecks].some((check) => check());
}
