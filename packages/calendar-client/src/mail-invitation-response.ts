import type { QueryClient } from "@tanstack/react-query";
import {
  EVENTS_QUERY_KEY,
  invitationByExternalIdQueryKey,
  isUserDeclinedInvitationEvent,
  type CalendarEvent,
  type InvitationResponseStatus,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

type InvitationResponseApi = Pick<
  CalendarApiService,
  | "declineInvitationIcs"
  | "deleteEvent"
  | "getInvitationByExternalId"
  | "importInvitationIcs"
  | "respondToInvitation"
  | "sealImportedInvitationIfNeeded"
>;

export interface MailInvitationResponseInput {
  status: InvitationResponseStatus;
  /** The invitation's ICS UID, which keys its local copy. */
  inviteUid: string;
  icsContent: string | null | undefined;
  /** The local copy of the invitation, when one was imported. */
  event: CalendarEvent | null | undefined;
}

export interface MailInvitationResponse {
  /** The local copy after answering; null once a decline removed it. */
  event: CalendarEvent | null;
  declined: boolean;
  message: string;
}

function answeredMessage(status: InvitationResponseStatus): string {
  return status === "accepted" ? "Invitation accepted." : "Marked as tentative.";
}

/** Answers a mailed invitation over ICS unless its local copy syncs with the mail server, where the API sends the reply. */
export async function respondToMailInvitation(
  api: InvitationResponseApi,
  { status, inviteUid, icsContent, event }: MailInvitationResponseInput,
): Promise<MailInvitationResponse> {
  const eventId = event?.id ?? null;

  if (!eventId || !event?.stalwartEventId) {
    if (!icsContent) {
      throw new Error("Invitation details are unavailable.");
    }
    if (status === "declined") {
      await api.declineInvitationIcs(icsContent);
      if (eventId) {
        await api.deleteEvent(eventId);
      }
      return { event: null, declined: true, message: "Invitation declined." };
    }

    const importSummary = await api.importInvitationIcs(icsContent, { status });
    if (importSummary.errors.length > 0) {
      throw new Error(
        importSummary.errors[0] ??
          "Unable to add this invitation to your calendar.",
      );
    }
    const imported = await api.getInvitationByExternalId(inviteUid, {
      syncRemote: false,
    });
    if (!imported) {
      throw new Error("Invitation was accepted but could not be loaded.");
    }
    return {
      event: await api.sealImportedInvitationIfNeeded(imported),
      declined: false,
      message: answeredMessage(status),
    };
  }

  const result = await api.respondToInvitation(eventId, status);
  if ("deleted" in result && result.deleted) {
    return {
      event: null,
      declined: true,
      message: "Invitation declined and removed from your calendar.",
    };
  }
  return {
    event: result as CalendarEvent,
    declined: false,
    message: answeredMessage(status),
  };
}

export interface MailInvitationEventInput {
  inviteUid: string;
  method: string | null | undefined;
  icsContent: string | null | undefined;
  /** The local copy the invitation query found. */
  existing: CalendarEvent | null;
  /** The user declined the invitation while the message was open. */
  declined: boolean;
  /** Shown when an imported copy cannot be read back; null shows nothing. */
  notLoadedError: string | null;
  /** True once the message changed; the lookup then stops before its next request. */
  isCancelled: () => boolean;
}

export interface MailInvitationEvent {
  event: CalendarEvent | null;
  error: string | null;
  /** Whether the user declined the invitation, when the lookup learned it. */
  declined?: boolean;
}

/** Finds, imports or cancels a mailed invitation's local copy; null when the message changed first. */
export async function loadMailInvitationEvent(
  api: Pick<
    InvitationResponseApi,
    "getInvitationByExternalId" | "importInvitationIcs" | "sealImportedInvitationIfNeeded"
  >,
  queryClient: QueryClient,
  input: MailInvitationEventInput,
): Promise<MailInvitationEvent | null> {
  const { inviteUid, icsContent, isCancelled } = input;
  const invalidateEvents = () => {
    void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
  };

  if (input.method === "CANCEL") {
    const importSummary = icsContent
      ? await api.importInvitationIcs(icsContent)
      : null;
    if (isCancelled()) return null;

    invalidateEvents();
    const event = await api.getInvitationByExternalId(inviteUid, {
      syncRemote: false,
    });
    if (isCancelled()) return null;

    queryClient.setQueryData(invitationByExternalIdQueryKey(inviteUid), event);
    return {
      event,
      error:
        !event && importSummary && importSummary.errors.length > 0
          ? (importSummary.errors[0] ??
            "Cancellation not applied. Check your connection and reopen this message.")
          : null,
    };
  }

  if (input.declined) {
    return { event: null, error: null };
  }

  if (input.existing) {
    if (isUserDeclinedInvitationEvent(input.existing)) {
      return { event: null, error: null, declined: true };
    }
    const sealed = await api.sealImportedInvitationIfNeeded(input.existing);
    if (sealed !== input.existing) invalidateEvents();
    if (isCancelled()) return null;
    return { event: sealed, error: null, declined: false };
  }

  const importSummary = icsContent
    ? await api.importInvitationIcs(icsContent)
    : null;
  if (isCancelled()) return null;

  if (importSummary && importSummary.errors.length > 0) {
    return {
      event: null,
      error:
        importSummary.errors[0] ??
        "Invitation not added. Check your connection and reopen this message.",
    };
  }

  const event = await api.getInvitationByExternalId(inviteUid, {
    syncRemote: false,
  });
  if (isCancelled()) return null;

  const sealed = event ? await api.sealImportedInvitationIfNeeded(event) : null;
  invalidateEvents();
  if (isCancelled()) return null;
  queryClient.setQueryData(invitationByExternalIdQueryKey(inviteUid), sealed);
  return {
    event: sealed,
    error: sealed ? null : input.notLoadedError,
    declined: false,
  };
}
