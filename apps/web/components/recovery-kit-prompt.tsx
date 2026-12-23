"use client";

import { useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import {
  getActiveE2eeSession,
  subscribeActiveE2eeSession,
} from "@/lib/e2ee-session";
import { isNewAccount, subscribeNewAccount } from "@/lib/new-account";

const RecoveryKitPromptDialog = dynamic(
  () =>
    import("./recovery-kit-prompt-dialog").then(
      (module) => module.RecoveryKitPromptDialog,
    ),
  { ssr: false },
);

function subscribe(listener: () => void): () => void {
  const unsubscribeAccount = subscribeNewAccount(listener);
  const unsubscribeSession = subscribeActiveE2eeSession(listener);
  return () => {
    unsubscribeAccount();
    unsubscribeSession();
  };
}

/** Offers a recovery kit once, in the first workspace a new account opens, because only its open keys can make one. */
export function RecoveryKitPrompt() {
  const pathname = usePathname();
  const isOffered = useSyncExternalStore(
    subscribe,
    () => isNewAccount(getActiveE2eeSession()?.userId),
    () => false,
  );
  // The login page opens the keys just before it leaves, and would take the prompt with it.
  return isOffered && pathname !== "/login" ? <RecoveryKitPromptDialog /> : null;
}
