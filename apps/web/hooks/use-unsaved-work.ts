import { useEffect, useEffectEvent } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { isAuthNavigationPending } from "@/lib/auth-navigation";

const unsavedWorkChecks = new Set<() => boolean>();

/** Background work can outlive the page that started it. */
export function registerUnsavedWorkCheck(check: () => boolean) {
  unsavedWorkChecks.add(check);
  return () => { unsavedWorkChecks.delete(check); };
}

/** Makes sign-out and leaving the page ask first while a screen holds something that isn't saved or sent yet. */
export function useUnsavedWorkCheck(holdsUnsavedWork: () => boolean) {
  const check = useEffectEvent(holdsUnsavedWork);
  useEffect(() => {
    const readLatest = () => check();
    // Signing out has asked already.
    const askBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (!isAuthNavigationPending() && check()) event.preventDefault();
    };
    const unregister = registerUnsavedWorkCheck(readLatest);
    window.addEventListener("beforeunload", askBeforeLeaving);
    return () => {
      window.removeEventListener("beforeunload", askBeforeLeaving);
      unregister();
    };
  }, []);
}

export function hasUnsavedWork(queryClient: QueryClient): boolean {
  return queryClient.isMutating() > 0 || [...unsavedWorkChecks].some((check) => check());
}
