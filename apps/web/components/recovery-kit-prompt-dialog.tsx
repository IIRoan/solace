"use client";

import { useState } from "react";
import { RECOVERY_KIT_FIRST_RUN_NOTICE } from "@workspace/calendar-core/product-info";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { RecoveryKitSettings } from "@/components/command-palette/recovery-kit-settings";
import { setNewAccount } from "@/lib/new-account";

/** Closes only from its own buttons, because the recovery key inside is shown once. */
export function RecoveryKitPromptDialog() {
  const [isCreated, setIsCreated] = useState(false);
  return (
    <Dialog open>
      <DialogContent
        showClose={false}
        className="w-[calc(100dvw-1rem)] sm:w-auto sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>Save a recovery kit</DialogTitle>
          <DialogDescription>
            {isCreated
              ? "This is the only time the key is shown, so save it before you continue."
              : RECOVERY_KIT_FIRST_RUN_NOTICE}
          </DialogDescription>
        </DialogHeader>
        <div className="px-5 pb-5">
          <RecoveryKitSettings
            onClose={() => setNewAccount(null)}
            onCreated={() => setIsCreated(true)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
