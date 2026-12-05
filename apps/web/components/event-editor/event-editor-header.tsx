import { EncryptionStatusBadge } from "@workspace/ui/components/calendar";
import { X } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";

import type { EventEditorFormHeaderProps } from "./types";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";

export function EventEditorFormHeader({
  badgeItem,
  desktop,
  dialogTitle,
  leadingSlot,
  onClose,
}: EventEditorFormHeaderProps) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1.5 pl-4 text-muted-foreground",
        desktop ? "h-12 pr-2" : "h-14 pr-2",
      )}
    >
      {leadingSlot}
      <h2 className={cn("font-medium", desktop ? "text-[13.5px]" : "text-base")}>{dialogTitle}</h2>
      <EncryptionStatusBadge item={badgeItem} hidePlaintext={false} iconSize="sm" />
      {onClose && (
        <SimpleTooltip content="Close (Esc)">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={cn(
              "ml-auto flex cursor-pointer items-center justify-center rounded-[10px] transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              desktop ? "size-9" : "size-11",
            )}
          >
            <X className="size-[19px]" />
          </button>
        </SimpleTooltip>
      )}
    </div>
  );
}
