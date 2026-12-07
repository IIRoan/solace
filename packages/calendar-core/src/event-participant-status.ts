import type { EventParticipantStatus } from "./route-schemas";

/** Guest reply copy; matches the Going / Maybe / No answer buttons. */
export function formatParticipantStatus(status: EventParticipantStatus | undefined): string {
  switch (status) {
    case "accepted":
      return "Going";
    case "declined":
      return "Not going";
    case "tentative":
      return "Maybe";
    default:
      return "No reply";
  }
}
