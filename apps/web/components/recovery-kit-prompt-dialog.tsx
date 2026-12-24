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
import { RecoveryKitForm } from "@/components/command-palette/recovery-kit-settings";
import { focusPassword } from "@/lib/focus-password";
import { setNewAccount } from "@/lib/new-account";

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
          <RecoveryKitForm
            cancelLabel="Not now"
            onClose={() => setNewAccount(null)}
            onStageChange={(stage) => setIsCreated(stage === "shown")}
          />
        }
      />
    </Dialog>
  );
}
