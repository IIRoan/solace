import type { ComponentProps, ReactNode } from "react";
import type { EventCategory } from "@workspace/calendar-core";
import type { Calendar } from "@workspace/ui/components/calendar";
import { EncryptionStatusBadge } from "@workspace/ui/components/calendar";

import { useEventForm } from "@/hooks/use-event-form";
import type { UserSettings } from "@/lib/types/calendar";

export type EventEditorFormState = ReturnType<typeof useEventForm>;
export type EventEditorBadgeItem = ComponentProps<
  typeof EncryptionStatusBadge
>["item"];
export type EventEditorInvitationResponseStatus =
  | "accepted"
  | "declined"
  | "tentative";

export type EventEditorBodyProps = {
  /** The invitation answer, shown under the read view's date. */
  answer?: ReactNode;
  calendars: Calendar[];
  categories: EventCategory[];
  desktop?: boolean;
  eventForm: EventEditorFormState;
  isViewMode: boolean;
  localSettings: UserSettings | null | undefined;
  onSubmit: () => void;
};

export type EventEditorFooterProps = {
  canEditEvent: boolean;
  desktop?: boolean;
  eventForm: EventEditorFormState;
  handleEventSave: () => void;
  onCancel: () => void;
};

export type EventEditorFormHeaderProps = {
  desktop: boolean;
  badgeItem: EventEditorBadgeItem;
  dialogTitle: string;
  leadingSlot: ReactNode;
  onClose?: () => void;
};

export type EventEditorViewLayout =
  | "mobile"
  | "popover"
  | "embedded"
  | "panel";

export type EventEditorViewFlags = {
  canEdit: boolean;
  isRecurring: boolean;
  isViewMode: boolean;
};

export type EventEditorViewProps = {
  anchorPosition: { x: number; y: number } | null;
  badgeItem: EventEditorBadgeItem;
  calendars: Calendar[];
  categories: EventCategory[];
  confirmsDiscard: boolean;
  dialogTitle: string;
  eventForm: EventEditorFormState;
  flags: EventEditorViewFlags;
  handleEventDelete: () => void;
  handleEventDownloadIcs: () => void;
  handleEventSave: () => void;
  handleInvitationResponse: (
    status: EventEditorInvitationResponseStatus,
  ) => void;
  invitationResponsePending: EventEditorInvitationResponseStatus | null;
  invitationStatus: EventEditorInvitationResponseStatus | null;
  /** False while another surface, such as the palette, has the keyboard. */
  keyboardActive: boolean;
  layout: EventEditorViewLayout;
  localSettings: UserSettings;
  onBack: () => void;
  onCancelEdit: () => void;
  onLeaveThen: (run: () => void) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  recurringModal: ReactNode;
};
