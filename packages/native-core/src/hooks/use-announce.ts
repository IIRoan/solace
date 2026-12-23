import { useEffect } from "react";
import { AccessibilityInfo, Platform } from "react-native";

/** Speaks a message that appears without focus moving to it; Android reads its live region instead. */
export function announce(message: string): void {
  if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);
}

/** Announces a message each time it changes. */
export function useAnnounce(message: string | null | undefined): void {
  useEffect(() => {
    if (message) announce(message);
  }, [message]);
}
