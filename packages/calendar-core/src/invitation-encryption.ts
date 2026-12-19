import type { CalendarEvent } from "./types";

export type InvitationImportEncryptionPayload = {
  externalId: string;
  /** The row id the content is bound to. */
  eventId: string;
  encryptedContent: string;
  encryptionKeyVersion?: number;
};

export function isImportedExternalInvitationEvent(
  event: Pick<CalendarEvent, "externalId" | "isSynced" | "subscriptionId">,
): boolean {
  return (
    Boolean(event.externalId?.trim()) &&
    !event.isSynced &&
    !event.subscriptionId
  );
}

export function shouldSealImportedInvitationEncryption(
  event: Pick<
    CalendarEvent,
    | "externalId"
    | "isSynced"
    | "subscriptionId"
    | "encryptionState"
    | "encryptedContent"
  >,
): boolean {
  if (!isImportedExternalInvitationEvent(event)) {
    return false;
  }

  if (event.encryptionState === "encrypted") {
    return false;
  }

  if (event.encryptedContent?.trim()) {
    return false;
  }

  return true;
}
