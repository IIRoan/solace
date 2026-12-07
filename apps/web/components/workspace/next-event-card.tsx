"use client";

import {
  formatClockTime,
  formatEventCountdown,
  formatInUserTimezone,
  resolveTimezone,
  type CalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { NextCard } from "@workspace/ui/components/layout";
import { useNextEvent } from "@/hooks/use-next-event";
import { useNow } from "@/hooks/use-now";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { CALENDAR_HOME_PATH } from "@/lib/app-routes";

function describeStart(event: CalendarEvent, now: Date, timezone: string, timeFormat: TimeFormat): string {
  const countdown = formatEventCountdown(event.start, event.end, now);
  if (countdown === "now") return `Until ${formatClockTime(event.end, timezone, timeFormat)}`;
  const time = formatClockTime(event.start, timezone, timeFormat);
  return countdown ? `${time}, ${countdown}` : `${formatInUserTimezone(event.start, timezone, "EEEE")} ${time}`;
}

/** The next event, at the foot of Mail; nothing while the week ahead is free. */
export function NextEventCard({ className }: { className?: string }) {
  const now = useNow();
  const next = useNextEvent(now);
  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();
  if (!next) return null;
  const { event, calendar } = next;
  const timezone = resolveTimezone(settings?.timezone);
  const color = event.color ?? calendar?.color;
  return (
    <NextCard
      className={className}
      href={`${CALENDAR_HOME_PATH}?eventId=${encodeURIComponent(event.id)}`}
      label="Next event"
      leading={
        <span
          className="event-chip flex size-[46px] shrink-0 flex-col items-center justify-center rounded-xl"
          style={getEventColorStyles(color)}
        >
          <span className="text-xs leading-4 font-medium">{formatInUserTimezone(event.start, timezone, "EEE")}</span>
          <span className="text-base leading-[18px] font-[650] tabular-nums">
            {formatInUserTimezone(event.start, timezone, "d")}
          </span>
        </span>
      }
      title={event.title || "Untitled event"}
      detail={describeStart(event, now, timezone, timeFormat)}
    />
  );
}
