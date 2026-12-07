import { Button } from "@workspace/ui/components/ui/button";
import { useShortcutLabel } from "@workspace/ui/hooks";
import { Loader2 } from "lucide-react";

import type { EventEditorFooterProps } from "./types";

/** Cancel and Save under the form; the read view's actions sit in its header. */
export function EventEditorFooter({
  canEditEvent,
  desktop,
  eventForm,
  handleEventSave,
  onCancel,
}: EventEditorFooterProps) {
  const saveShortcut = useShortcutLabel("↵");
  const size = desktop ? "sm" : "lg";

  return (
    <div
      className={
        desktop
          ? "flex shrink-0 items-center gap-1.5 px-4 py-3"
          : "flex shrink-0 items-center gap-3 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]"
      }
    >
      {desktop ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <kbd className="rounded bg-hover px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
            {saveShortcut}
          </kbd>
          to save
        </span>
      ) : null}
      <div className="flex-1" />
      <Button
        variant="ghost"
        size={size}
        className={desktop ? undefined : "h-11"}
        onClick={onCancel}
      >
        Cancel
      </Button>
      <Button
        size={size}
        className={desktop ? "shadow-none" : "h-11 shadow-none"}
        onClick={handleEventSave}
        disabled={!canEditEvent}
        aria-disabled={eventForm.eventSaving || undefined}
      >
        {eventForm.eventSaving ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Saving…
          </>
        ) : (
          "Save"
        )}
      </Button>
    </div>
  );
}
