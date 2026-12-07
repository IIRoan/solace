"use client";

import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";
import { PALETTE_BESIDE_DIALOG_CLASS } from "./palette-styles";

type CommandPaletteDesktopDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  beside: boolean;
  children: ReactNode;
};

export function CommandPaletteDesktopDialog({
  open,
  onOpenChange,
  title,
  beside,
  children,
}: CommandPaletteDesktopDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="spotlight"
        showClose={false}
        aria-describedby={undefined}
        className={
          beside
            ? PALETTE_BESIDE_DIALOG_CLASS
            : "overflow-hidden p-0 bg-popover border-border/50 shadow-2xl flex flex-col"
        }
      >
        <VisuallyHidden>
          <DialogTitle>{title}</DialogTitle>
        </VisuallyHidden>
        {children}
      </DialogContent>
    </Dialog>
  );
}
