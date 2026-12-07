import { useSyncExternalStore } from "react";
import { useSession } from "@/lib/auth-client";
import { getActiveE2eeSession, subscribeActiveE2eeSession } from "@/lib/e2ee-session";

/** The signed-in user's id once their keys are unlocked, else null. */
export function useUnlockedUserId(): string | null {
  const { data: session } = useSession();
  const encryption = useSyncExternalStore(
    subscribeActiveE2eeSession,
    getActiveE2eeSession,
    () => null,
  );
  const userId = session?.user?.id ?? null;
  return userId !== null && encryption?.userId === userId ? userId : null;
}
