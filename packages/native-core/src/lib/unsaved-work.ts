import { Alert } from "react-native";
import type { QueryClient } from "@tanstack/react-query";

const UNSAVED = "Some changes or messages aren't saved or sent yet.";

/** A change that is still being saved, or that waits after a failed save, runs as a mutation. */
function hasUnsavedWork(queryClient: QueryClient): boolean {
  return queryClient.isMutating() > 0;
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
export function confirmRestart(queryClient: QueryClient, restart: () => void): void {
  if (!hasUnsavedWork(queryClient)) {
    restart();
    return;
  }
  Alert.alert("Restart now?", `${UNSAVED} If you restart now, you may lose them.`, [
    { text: "Cancel", style: "cancel" },
    { text: "Restart", style: "destructive", onPress: restart },
  ]);
}
