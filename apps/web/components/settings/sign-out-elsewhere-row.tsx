"use client";

import { useState } from "react";
import {
  SIGN_OUT_ELSEWHERE_LABEL,
  SIGN_OUT_ELSEWHERE_NOTICE,
} from "@workspace/calendar-core/product-info";
import {
  ConfirmationDialogContent,
  Dialog,
  DialogTrigger,
} from "@workspace/ui/components/ui/dialog";
import {
  PaletteButton,
  PaletteSettingRow,
} from "@/components/command-palette/palette-ui";
import { useSignOutElsewhere } from "@/hooks/use-sign-out-elsewhere";

export function SignOutElsewhereRow() {
  const [open, setOpen] = useState(false);
  const { mutate, isPending } = useSignOutElsewhere();

  return (
    <PaletteSettingRow
      label={SIGN_OUT_ELSEWHERE_LABEL}
      description="For a lost phone or a shared computer. This browser stays signed in."
    >
      <Dialog open={open} onOpenChange={(next) => setOpen(next || isPending)}>
        <DialogTrigger asChild>
          <PaletteButton aria-label={SIGN_OUT_ELSEWHERE_LABEL}>
            Sign out
          </PaletteButton>
        </DialogTrigger>
        <ConfirmationDialogContent
          title={`${SIGN_OUT_ELSEWHERE_LABEL}?`}
          description={SIGN_OUT_ELSEWHERE_NOTICE}
        >
          <PaletteButton disabled={isPending} onClick={() => setOpen(false)}>
            Cancel
          </PaletteButton>
          <PaletteButton
            variant="destructive"
            loading={isPending}
            onClick={() => mutate(undefined, { onSettled: () => setOpen(false) })}
          >
            Sign out
          </PaletteButton>
        </ConfirmationDialogContent>
      </Dialog>
    </PaletteSettingRow>
  );
}
