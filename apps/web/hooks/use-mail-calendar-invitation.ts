import { useMailInvitationEvent } from "@workspace/calendar-client/use-mail-invitation-event";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@workspace/ui/lib/toast";
import {
  type CalendarEvent,
  type InvitationResponseStatus,
  getErrorMessage,
  invitationByExternalIdQueryKey,
  EVENTS_QUERY_KEY,
} from "@workspace/calendar-core";
import {
  respondToMailInvitation,
} from "@workspace/calendar-client";
import {
  extractMailCalendarInvite,
  hasCalendarInvitationMetadata,
  type MailCalendarInvite,
} from "@workspace/calendar-core";
import { calendarApiService } from "@/lib/calendar-api-service";
import type { JmapEmailMessage, MailAttachment } from "@/lib/mail/types";


type CalendarInviteEventState = {
  eventId: string;
  event: CalendarEvent | null;
  loading: boolean;
  error: string | null;
};

type UseMailCalendarInvitationInput = {
  message?: JmapEmailMessage | null;
  plaintext?: string | null;
  attachments?: MailAttachment[] | null;
  enabled?: boolean;
  /** Spam that must not change the calendar by being opened. */
  unwanted: boolean;
};

export function useMailCalendarInvitation({
  message,
  plaintext,
  attachments,
  enabled = true,
  unwanted,
}: UseMailCalendarInvitationInput) {
  const queryClient = useQueryClient();
  const [calendarInviteEvent, setCalendarInviteEvent] =
    useState<CalendarInviteEventState | null>(null);
  const [inviteResponsePending, setInviteResponsePending] =
    useState<InvitationResponseStatus | null>(null);
  const [inviteDeclined, setInviteDeclined] = useState(false);
  const [inviteCancelled, setInviteCancelled] = useState(false);
  const [cancelProcessPending, setCancelProcessPending] = useState(false);

  const hasCalendarInvitationHint = (message ? hasCalendarInvitationMetadata(message) : false);

  const mailCalendarInvite = extractMailCalendarInvite({
    message,
    plaintext,
    attachments,
  });

  const mailCalendarInviteUid = mailCalendarInvite?.uid ?? null;

  const messageId = message?.id;
  const [inviteMessageId, setInviteMessageId] = useState(messageId);
  if (messageId !== inviteMessageId) {
    setInviteMessageId(messageId);
    setInviteDeclined(false);
    setInviteCancelled(false);
    setCancelProcessPending(false);
  }

  useMailInvitationEvent(calendarApiService, {
    enabled,
    unwanted,
    messageId: message?.id,
    uid: mailCalendarInviteUid,
    method: mailCalendarInvite?.method,
    icsContent: mailCalendarInvite?.icsContent,
    declined: inviteDeclined,
    notLoadedError: "Invitation saved but not loaded. Reopen this message to try again.",
    lookupError: "Invitation not loaded. Check your connection and reopen this message.",
    onResult(eventId, lookup, failed) {
      if (!failed && mailCalendarInvite?.method === "CANCEL") setInviteCancelled(false);
      if (lookup.declined !== undefined) setInviteDeclined(lookup.declined);
      setCalendarInviteEvent({ eventId, event: lookup.event, loading: false, error: lookup.error });
    },
  });

  const currentCalendarInviteEvent = !mailCalendarInviteUid
    ? null
    : calendarInviteEvent?.eventId === mailCalendarInviteUid
      ? calendarInviteEvent
      : {
        eventId: mailCalendarInviteUid,
        event: null,
        loading: true,
        error: null,
      };

  const invalidateInvitationLookup = async () => {
    if (!mailCalendarInviteUid) {
      return;
    }

    await queryClient.invalidateQueries({
      queryKey: invitationByExternalIdQueryKey(mailCalendarInviteUid),
    });
  };

  const handleInvitationResponse = async (status: InvitationResponseStatus) => {
    if (!mailCalendarInviteUid) return;

    setInviteResponsePending(status);
    await respondToMailInvitation(calendarApiService, {
      status,
      inviteUid: mailCalendarInviteUid,
      icsContent: mailCalendarInvite?.icsContent,
      event: currentCalendarInviteEvent?.event,
    })
      .then(async (outcome) => {
        void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        await invalidateInvitationLookup();
        setInviteDeclined(outcome.declined);
        setCalendarInviteEvent({
          eventId: mailCalendarInviteUid,
          event: outcome.event,
          loading: false,
          error: null,
        });
        toast.success(outcome.message);
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Response not sent. Check your connection and try again.",
        );
      });
    setInviteResponsePending(null);
  };

  const handleCancelRemove = async () => {
    const calendarCancellationEventId =
      currentCalendarInviteEvent?.event?.id ?? null;
    if (!calendarCancellationEventId || !mailCalendarInviteUid) return;

    setCancelProcessPending(true);
    try {
      await calendarApiService.deleteEvent(calendarCancellationEventId);
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
      await invalidateInvitationLookup();
      setInviteCancelled(true);
      setCalendarInviteEvent({
        eventId: mailCalendarInviteUid,
        event: null,
        loading: false,
        error: null,
      });
      toast.success("Cancelled event removed from your calendar.");
    } catch (error) {
      toast.error(getErrorMessage(error, "Event not removed. Check your connection and try again."));
    }
    setCancelProcessPending(false);
  };

  return {
    hasCalendarInvitationHint,
    mailCalendarInvite,
    currentCalendarInviteEvent,
    inviteDeclined,
    inviteCancelled,
    inviteResponsePending,
    cancelProcessPending,
    handleInvitationResponse,
    handleCancelRemove,
  };
}

export type { MailCalendarInvite, InvitationResponseStatus };
