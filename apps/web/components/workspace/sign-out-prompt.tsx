"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@workspace/ui/components/ui/button";
import { ConfirmationDialogContent, Dialog } from "@workspace/ui/components/ui/dialog";

import { hasUnsavedWork } from "@/hooks/use-unsaved-work";

/** Signs out at once, or asks first while a change or message would be lost with the session. */
export function useSignOutPrompt(signOut: () => void) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  return {
    requestSignOut: () => {
      if (hasUnsavedWork(queryClient)) setOpen(true);
      else signOut();
    },
    signOutPrompt: { open, onOpenChange: setOpen, onConfirm: signOut },
  };
}

export function SignOutPrompt({
  open,
  onOpenChange,
  onConfirm,
}: ReturnType<typeof useSignOutPrompt>["signOutPrompt"]) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ConfirmationDialogContent
        title="Sign out?"
        description="Some changes or messages aren't saved or sent yet. If you sign out now, you may lose them."
      >
        <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => {
            onOpenChange(false);
            onConfirm();
          }}
        >
          Sign out
        </Button>
      </ConfirmationDialogContent>
    </Dialog>
  );
}
