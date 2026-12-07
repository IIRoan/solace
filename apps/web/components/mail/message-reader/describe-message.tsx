import { Loader2 } from "lucide-react";
import type { EventReminderMailView } from "@workspace/calendar-core";
import { buildMailPreviewSnippet } from "@/lib/mail/mail-preview";
import type { JmapEmailMessage } from "@/lib/mail/types";

export type EventReminderState = {
  loading: boolean;
  deleted: boolean;
  error: string | null;
  reminder: EventReminderMailView | null;
};

export function describeReminder({ loading, deleted, error, reminder }: EventReminderState) {
  if (loading) {
    return {
      title: "Loading event details…",
      details: (
        <p className="flex items-center gap-2">
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          Fetching the latest event content from your calendar.
        </p>
      ),
    };
  }
  if (deleted) {
    return { title: "Event deleted", details: <p>This event is no longer in your calendar.</p> };
  }
  if (error) {
    return { title: "Couldn't load event", details: <p className="text-destructive">{error}</p> };
  }
  if (!reminder) return { title: "Event reminder", details: null };
  return {
    title: reminder.title,
    details: (
      <>
        <p className="tabular-nums">{`${reminder.eventDate} · ${reminder.eventTime}`}</p>
        {reminder.location ? <p>{reminder.location}</p> : null}
      </>
    ),
  };
}

/** What a row about one of the thread's messages says. */
export function describeThreadMessage(
  threadMessage: JmapEmailMessage,
  accountEmail?: string | null,
  previews?: Record<string, string>,
) {
  const email = threadMessage.from?.[0]?.email ?? "";
  const name = threadMessage.from?.[0]?.name ?? undefined;
  const isOwn = Boolean(accountEmail && email.toLowerCase() === accountEmail.toLowerCase());
  return {
    email,
    name,
    label: isOwn ? "You" : name || email || "Unknown",
    isRead: threadMessage.keywords?.["$seen"] === true || isOwn,
    preview: previews?.[threadMessage.id] ?? buildMailPreviewSnippet(threadMessage),
  };
}
