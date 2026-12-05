import type { EventReminderMailView } from "@workspace/calendar-core";
import { MailPageActions, MailPageButton, MailPageLine, MailPageSection, MailPageTile } from "./MailPage";

/** The event a reminder mail is about, while its details load or when they are gone. */
export function EventReminderSection({
  loading,
  deleted,
  error,
  reminder,
  onOpenEvent,
}: {
  loading: boolean;
  deleted: boolean;
  error: string | null;
  reminder: EventReminderMailView | null;
  onOpenEvent: () => void;
}) {
  return (
    <MailPageSection
      leading={<MailPageTile icon="bell" />}
      title={
        loading
          ? "Loading event details…"
          : deleted
            ? "Event deleted"
            : error
              ? "Couldn't load event"
              : (reminder?.title ?? "Event reminder")
      }
      lines={
        loading ? (
          <MailPageLine busy>Fetching the latest event content from your calendar.</MailPageLine>
        ) : deleted ? (
          <MailPageLine>This event is no longer in your calendar.</MailPageLine>
        ) : error ? (
          <MailPageLine tone="error">{error}</MailPageLine>
        ) : reminder ? (
          <>
            <MailPageLine>{`${reminder.eventDate} · ${reminder.eventTime}`}</MailPageLine>
            {reminder.location ? <MailPageLine>{reminder.location}</MailPageLine> : null}
          </>
        ) : null
      }
    >
      {loading || deleted || error ? null : (
        <MailPageActions>
          <MailPageButton icon="external-link" label="Open event" onPress={onOpenEvent} />
        </MailPageActions>
      )}
    </MailPageSection>
  );
}
