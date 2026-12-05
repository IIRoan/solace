import { canCurrentUserDeleteEvent, isCancelledCalendarEvent } from "@workspace/calendar-core";
import { EncryptionStatusBadge, getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/ui/dropdown-menu";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import { Copy, Download, Ellipsis, Pencil, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";

import { isRecurringEventDeleteCandidate } from "@/lib/event-editor-view-model";
import type { EventEditorBadgeItem, EventEditorFormState } from "./types";

function HeaderAction({
  children,
  label,
  onClick,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <SimpleTooltip content={label}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        onClick={onClick}
        className="rounded-[10px] text-muted-foreground max-md:size-11"
      >
        {children}
      </Button>
    </SimpleTooltip>
  );
}

/** The opened event's calendar and everything that can be done with it. */
export function EventEditorReadHeader({
  badgeItem,
  calendar,
  canEditEvent,
  eventForm,
  onClose,
  onDelete,
  onDownloadIcs,
}: {
  badgeItem: EventEditorBadgeItem;
  calendar?: { color: string; name: string } | null;
  canEditEvent: boolean;
  eventForm: EventEditorFormState;
  onClose: () => void;
  onDelete: () => void;
  onDownloadIcs: () => void;
}) {
  const event = eventForm.selectedEvent;
  const isCancelled = event ? isCancelledCalendarEvent(event) : false;
  const canOpenEditor =
    Boolean(event?.id) &&
    !event?.isSynced &&
    !event?.contentUnavailable &&
    canEditEvent &&
    !isCancelled;
  const canDelete = event?.id ? canCurrentUserDeleteEvent(event) : false;

  const requestDelete = () => {
    if (!isCancelled && isRecurringEventDeleteCandidate(event)) {
      eventForm.setShowRecurringDeleteModal(true);
      return;
    }
    onDelete();
  };

  return (
    <div className="flex h-[58px] shrink-0 items-center gap-0.5 pt-1 pr-4 pl-[26px] max-md:h-14 max-md:pr-2 max-md:pl-[22px]">
      <span
        aria-hidden
        className="mr-2 size-3 shrink-0 rounded-[4px]"
        style={{ backgroundColor: getColorSwatchValue(calendar?.color || "blue") }}
      />
      <span className="min-w-0 truncate text-[14.5px] text-muted-foreground max-md:text-base">
        {calendar?.name || "Unknown calendar"}
      </span>
      <span className="mr-auto ml-1.5 flex">
        <EncryptionStatusBadge item={badgeItem} hidePlaintext={false} iconSize="sm" />
      </span>
      {canOpenEditor ? (
        <HeaderAction label="Edit" onClick={() => eventForm.setEventViewMode("edit")}>
          <Pencil className="size-[17px]" />
        </HeaderAction>
      ) : null}
      {canDelete ? (
        <HeaderAction
          label={!canEditEvent && isCancelled ? "Remove from calendar" : "Delete"}
          onClick={requestDelete}
        >
          <Trash2 className="size-[17px]" />
        </HeaderAction>
      ) : null}
      {event?.id ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="More actions"
              className="rounded-[10px] text-muted-foreground max-md:size-11"
            >
              <Ellipsis className="size-[18px]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {eventForm.canDuplicate ? (
              <DropdownMenuItem onSelect={() => eventForm.duplicateEvent(event)}>
                <Copy aria-hidden className="size-4" /> Duplicate
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={onDownloadIcs}>
              <Download aria-hidden className="size-4" /> Export .ics
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <HeaderAction label="Close" onClick={onClose}>
        <X className="size-[19px]" />
      </HeaderAction>
    </div>
  );
}
