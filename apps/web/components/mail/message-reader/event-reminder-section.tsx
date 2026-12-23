import { Bell } from "lucide-react";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { describeReminder, type EventReminderState } from "./describe-message";
import { MAIL_PAGE_BUTTON_CLASS, MailPageDateTile, MailPageSection } from "./mail-page";

type EventReminderSectionProps = EventReminderState & { eventId: string; onRetry?: () => void };

/** The event a reminder mail is about, while its details load or when they are gone. */
export function EventReminderSection(props: EventReminderSectionProps) {
  const { eventId, loading, deleted, onRetry } = props;
  const { title, details } = describeReminder(props);

  return (
    <MailPageSection
      label="Event reminder"
      leading={
        <MailPageDateTile icon={<Bell className="size-5" />} style={getEventColorStyles(undefined)} faded={deleted} />
      }
      title={title}
      details={details}
      action={
        // Calendar is the way forward when the details fail to load, so the link stays on error.
        loading || deleted ? null : (
          <>
            {onRetry ? (
              <Button variant="secondary" className={MAIL_PAGE_BUTTON_CLASS} onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            <Button asChild variant="secondary" className={MAIL_PAGE_BUTTON_CLASS}>
              <a href={`/calendar?eventId=${encodeURIComponent(eventId)}`}>Open event</a>
            </Button>
          </>
        )
      }
    />
  );
}
