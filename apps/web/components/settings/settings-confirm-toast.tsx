"use client";

import { useEffect, useState } from "react";
import { ConfirmationDialogContent, Dialog } from "@workspace/ui/components/ui/dialog";
import { PaletteButton } from "@/components/command-palette/palette-ui";

export type ConfirmActionToastOptions = {
  id: string;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
};

type ConfirmRequest = {
  options: ConfirmActionToastOptions;
  opener: HTMLElement | null;
  surface: HTMLElement | null;
};

let openPrompt: ((request: ConfirmRequest) => void) | null = null;

/** Asks in a dialog over whatever is open, Settings included, whose focus trap keeps the keyboard out of the toaster. */
export function confirmActionToast(options: ConfirmActionToastOptions): void {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  openPrompt?.({ options, opener, surface: opener?.closest<HTMLElement>('[role="dialog"]') ?? null });
}

/** Shows what `confirmActionToast` asks; mounted once for the signed-in app. */
export function ConfirmActionHost() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    openPrompt = (next) => {
      setRequest(next);
      setOpen(true);
    };
    return () => {
      openPrompt = null;
    };
  }, []);

  if (!request) return null;
  const { options, opener, surface } = request;

  const cancel = () => {
    if (pending) return;
    setOpen(false);
    options.onCancel?.();
  };

  const confirm = () => {
    setPending(true);
    Promise.resolve()
      .then(() => options.onConfirm())
      .catch(() => {
        // Callers surface domain errors in their own toasts.
      })
      .finally(() => {
        setPending(false);
        setOpen(false);
      });
  };

  return (
    <Dialog open={open} onOpenChange={cancel}>
      <ConfirmationDialogContent
        title={options.title}
        description={options.description}
        onCloseAutoFocus={() => {
          opener?.focus();
          // The action may have removed or disabled that button; the keyboard then stays in the dialog it was in.
          if (document.activeElement === document.body) surface?.focus();
        }}
      >
        <PaletteButton disabled={pending} onClick={cancel}>
          {options.cancelLabel ?? "Cancel"}
        </PaletteButton>
        <PaletteButton
          variant={(options.destructive ?? true) ? "destructive" : "primary"}
          loading={pending}
          onClick={confirm}
        >
          {options.confirmLabel}
        </PaletteButton>
      </ConfirmationDialogContent>
    </Dialog>
  );
}
