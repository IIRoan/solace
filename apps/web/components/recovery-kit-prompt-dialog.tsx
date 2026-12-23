"use client";

import { useState } from "react";
import {
  RECOVERY_KEY_ONCE_NOTICE,
  RECOVERY_KIT_FIRST_RUN_NOTICE_WEB,
} from "@workspace/calendar-core/product-info";
import {
  ConfirmationDialogContent,
  Dialog,
} from "@workspace/ui/components/ui/dialog";
import { RecoveryKitSettings } from "@/components/command-palette/recovery-kit-settings";
import { setNewAccount } from "@/lib/new-account";

function focusPassword(event: Event) {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.querySelector("input")?.focus();
  }
}

/** Closes only from its own buttons, because the recovery key inside is shown once. */
export function RecoveryKitPromptDialog() {
  const [isCreated, setIsCreated] = useState(false);
  return (
    <Dialog open>
      <ConfirmationDialogContent
        title="Save a recovery kit"
        description={
          isCreated ? RECOVERY_KEY_ONCE_NOTICE : RECOVERY_KIT_FIRST_RUN_NOTICE_WEB
        }
        onOpenAutoFocus={focusPassword}
        details={
          <RecoveryKitSettings
            onClose={() => setNewAccount(null)}
            onCreated={() => setIsCreated(true)}
          />
        }
      />
    </Dialog>
  );
}
