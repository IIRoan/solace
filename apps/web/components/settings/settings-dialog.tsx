"use client";

import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@workspace/ui/components/ui/dialog";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";

export function SettingsBackButton({
  app,
  onClose,
}: {
  app: "Calendar" | "Mail";
  onClose: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClose}
      className="-ml-2 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-lg pr-3 pl-1 text-sm font-medium text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronLeft className="size-4" aria-hidden />
      {app}
    </button>
  );
}

export function SettingsDialog({
  open,
  onOpenChange,
  title,
  onEscapeKeyDown,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onEscapeKeyDown={onEscapeKeyDown} variant="fullscreen" showClose={false} aria-describedby={undefined}>
        <VisuallyHidden>
          <DialogTitle>{title}</DialogTitle>
        </VisuallyHidden>
        {children}
      </DialogContent>
    </Dialog>
  );
}
