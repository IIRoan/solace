import { useEffect, useEffectEvent } from "react";
import { Alert } from "react-native";
import type { QueryClient } from "@tanstack/react-query";

const UNSAVED = "Some changes or messages aren't saved or sent yet.";

/** Asks each open form, or key that is shown once, whether leaving now would lose something. */
const openWork = new Set<() => boolean>();

/** Counts what is on screen as unsaved work for as long as `isUnsaved` says so. */
export function useUnsavedWork(isUnsaved: () => boolean): void {
  const check = useEffectEvent(isUnsaved);
  useEffect(() => {
    const ask = () => check();
    openWork.add(ask);
    return () => {
      openWork.delete(ask);
    };
  }, []);
}

/** A change that is still being saved, or that waits after a failed save, runs as a mutation. */
function hasUnsavedWork(queryClient: QueryClient): boolean {
  return queryClient.isMutating() > 0 || [...openWork].some((isUnsaved) => isUnsaved());
}

/** Asks before signing out, and says so when that would lose unsaved work. */
export function confirmSignOut(queryClient: QueryClient, signOut: () => void): void {
  const detail = hasUnsavedWork(queryClient)
    ? `${UNSAVED} If you sign out now, you may lose them.`
    : "End this session on this device.";
  Alert.alert("Sign out?", detail, [
    { text: "Cancel", style: "cancel" },
    { text: "Sign Out", style: "destructive", onPress: signOut },
  ]);
}

/** Restarts right away, unless that would lose unsaved work. */
export function confirmRestart(
  queryClient: QueryClient,
  restart: () => void,
  onCancel?: () => void,
): void {
  if (!hasUnsavedWork(queryClient)) {
    restart();
    return;
  }
  Alert.alert("Restart now?", `${UNSAVED} If you restart now, you may lose them.`, [
    { text: "Cancel", style: "cancel", onPress: onCancel },
    { text: "Restart", style: "destructive", onPress: restart },
  ]);
}
