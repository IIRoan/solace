import { Alert } from "react-native";
import type { QueryClient } from "@tanstack/react-query";

/** Asks before signing out, and says so when a change is still being saved. */
export function confirmSignOut(queryClient: QueryClient, signOut: () => void): void {
  const detail =
    queryClient.isMutating() > 0
      ? "Some changes are still being saved. Signing out now loses the ones that aren't saved yet."
      : "End this session on this device.";
  Alert.alert("Sign out?", detail, [
    { text: "Cancel", style: "cancel" },
    { text: "Sign Out", style: "destructive", onPress: signOut },
  ]);
}
