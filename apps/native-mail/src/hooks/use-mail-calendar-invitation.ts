import { useMailInvitationEvent } from "@workspace/calendar-client/use-mail-invitation-event";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CalendarEvent,
  InvitationResponseStatus,
} from "@workspace/calendar-core";
import {
  respondToMailInvitation,
} from "@workspace/calendar-client";
import { mailErrorMessage, invitationByExternalIdQueryKey } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  extractMailCalendarInvite,
  hasCalendarInvitationMetadata,
  listCalendarAttachmentCandidates,
} from "@/lib/mail/calendar-invite";
import type { JmapAttachment, JmapEmailMessage } from "@/lib/mail/types";
import type { MailRuntime } from "@/lib/mail/mail-runtime";


type CalendarInviteEventState = {
  eventId: string;
  event: CalendarEvent | null;
  loading: boolean;
  error: string | null;
};

type UseMailCalendarInvitationInput = {
  message: JmapEmailMessage | null;
  attachments: JmapAttachment[];
  runtime: MailRuntime | null | undefined;
  userId: string | null | undefined;
  enabled?: boolean;
  /** Spam that must not change the calendar by being opened. */
  unwanted: boolean;
};

/** Fetches each candidate ICS blob the message did not already carry inline. */
async function loadCalendarAttachments(
  runtime: MailRuntime,
  candidates: ReturnType<typeof listCalendarAttachmentCandidates>,
  inlineAttachments: JmapAttachment[],
): Promise<JmapAttachment[]> {
  return Promise.all(
    candidates.map(async (candidate) => {
      const existing = inlineAttachments.find(
        (attachment) => attachment.blobId === candidate.blobId,
      );
      if (existing?.content) {
        return existing;
      }
      const content = await runtime.client.getBlobAsText(
        runtime.session,
        candidate.blobId,
      );
      return {
        blobId: candidate.blobId,
        name: candidate.name,
        type: candidate.type ?? "text/calendar",
        content,
      } satisfies JmapAttachment;
    }),
  );
}

export function useMailCalendarInvitation({
  message,
  attachments,
  runtime,
  userId,
  enabled = true,
  unwanted,
}: UseMailCalendarInvitationInput) {
  const queryClient = useQueryClient();
  const [calendarInviteEvent, setCalendarInviteEvent] =
    useState<CalendarInviteEventState | null>(null);
  const [inviteResponsePending, setInviteResponsePending] =
    useState<InvitationResponseStatus | null>(null);
  const [inviteDeclined, setInviteDeclined] = useState(false);

  // Reset during render when the message changes, so a declined invite never sticks to the next one.
  const messageId = message?.id;
  const [renderedMessageId, setRenderedMessageId] = useState(messageId);
  if (renderedMessageId !== messageId) {
    setRenderedMessageId(messageId);
    setInviteResponsePending(null);
    setInviteDeclined(false);
  }
  const openMessageIdRef = useRef(messageId);
  useEffect(() => {
    openMessageIdRef.current = messageId;
  }, [messageId]);
  // An answer that comes late says nothing about the invitation opened meanwhile.
  const ifStillOpen = (apply: () => void) => {
    if (openMessageIdRef.current === messageId) apply();
  };

  const hasCalendarInvitationHint = (message ? hasCalendarInvitationMetadata(message) : false);

  const calendarCandidates =
    enabled && message && runtime ? listCalendarAttachmentCandidates(message) : [];
  const inlineAttachments = attachments.filter((attachment) =>
    Boolean(attachment.content),
  );
  const { data: loadedAttachments, isError: attachmentError } = useQuery({
    queryKey: QUERY_KEYS.mailCalendarAttachments(message?.id ?? ""),
    queryFn: () =>
      runtime
        ? loadCalendarAttachments(runtime, calendarCandidates, inlineAttachments)
        : inlineAttachments,
    enabled: calendarCandidates.length > 0,
    staleTime: Infinity,
  });
  // Attachments whose ICS could not be fetched fall back to the ones the message already carries.
  const loadedCalendarAttachments =
    !enabled || !message || !runtime
      ? null
      : calendarCandidates.length === 0 || attachmentError
        ? attachments.filter((attachment) => Boolean(attachment.content))
        : (loadedAttachments ?? null);

  const mailCalendarInvite = extractMailCalendarInvite({
    message,
    attachments: loadedCalendarAttachments ?? attachments,
  });

  const mailCalendarInviteUid = mailCalendarInvite?.uid ?? null;

  useMailInvitationEvent(calendarApiService, {
    enabled,
    unwanted,
    messageId: message?.id,
    uid: mailCalendarInviteUid,
    method: mailCalendarInvite?.method,
    icsContent: mailCalendarInvite?.icsContent,
    declined: inviteDeclined,
    notLoadedError: null,
    lookupError: "Unable to load invitation details.",
    onResult(eventId, lookup) {
      if (lookup.declined !== undefined) setInviteDeclined(lookup.declined);
      setCalendarInviteEvent({ eventId, event: lookup.event, loading: false, error: lookup.error });
    },
  });

  const currentCalendarInviteEvent: CalendarInviteEventState | null =
    !mailCalendarInviteUid
      ? null
      : calendarInviteEvent?.eventId === mailCalendarInviteUid
        ? calendarInviteEvent
        : { eventId: mailCalendarInviteUid, event: null, loading: true, error: null };

  const invitationStatus =
    currentCalendarInviteEvent?.event && userId
      ? currentCalendarInviteEvent.event.participants?.find(
          (participant) =>
            participant.userId === userId && participant.role !== "organizer",
        )?.status
      : null;

  const invalidateInvitationLookup = async () => {
    if (!mailCalendarInviteUid) {
      return;
    }

    await queryClient.invalidateQueries({
      queryKey: invitationByExternalIdQueryKey(mailCalendarInviteUid),
    });
  };

  const handleInvitationResponse = async (status: InvitationResponseStatus) => {
    if (!mailCalendarInviteUid) {
      return { ok: false as const, error: "Invitation not found." };
    }

    setInviteResponsePending(status);
    const response = await respondToMailInvitation(calendarApiService, {
      status,
      inviteUid: mailCalendarInviteUid,
      icsContent: mailCalendarInvite?.icsContent,
      event: currentCalendarInviteEvent?.event,
    })
      .then(async (outcome) => {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.eventsRoot() });
        await invalidateInvitationLookup();
        ifStillOpen(() => {
          setInviteDeclined(outcome.declined);
          setCalendarInviteEvent({
            eventId: mailCalendarInviteUid,
            event: outcome.event,
            loading: false,
            error: null,
          });
        });
        return { ok: true as const, message: outcome.message };
      })
      .catch((error: unknown) => ({
        ok: false as const,
        error: mailErrorMessage(error, "Failed to update invitation response."),
      }));
    ifStillOpen(() => setInviteResponsePending(null));
    return response;
  };

  const handleCancelRemove = async () => {
    const eventId = currentCalendarInviteEvent?.event?.id;
    if (!eventId || !mailCalendarInviteUid) {
      return { ok: false as const, error: "Event not found." };
    }

    try {
      await calendarApiService.deleteEvent(eventId);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.eventsRoot() });
      await invalidateInvitationLookup();
      ifStillOpen(() =>
        setCalendarInviteEvent({
          eventId: mailCalendarInviteUid,
          event: null,
          loading: false,
          error: null,
        }),
      );
      return { ok: true as const, message: "Cancelled event removed from your calendar." };
    } catch (error) {
      return {
        ok: false as const,
        error: mailErrorMessage(error, "Failed to remove event."),
      };
    }
  };

  return {
    hasCalendarInvitationHint,
    mailCalendarInvite,
    currentCalendarInviteEvent,
    invitationStatus,
    inviteDeclined,
    inviteResponsePending,
    handleInvitationResponse,
    handleCancelRemove,
  };
}
