import {
  formatCalendarDayKey,
  isTodayInTimezone,
} from "@workspace/calendar-core";
import { format } from "date-fns";
import { formatInTimeZone } from "date-fns-tz";

import { cn } from "@workspace/ui/lib/utils";

export function WeekViewDayHeaders({
  currentDate,
  days,
  timezone,
}: {
  currentDate: Date;
  days: Date[];
  timezone: string;
}) {
  return (
    <div className="shrink-0">
      <div
        className="@container z-40 grid h-[62px] w-full shrink-0 items-center overflow-hidden bg-card pe-[var(--calendar-room,0px)] [grid-template-columns:var(--calendar-hours-width)_repeat(var(--day-count),minmax(0,1fr))] [scrollbar-gutter:stable]"
        style={{ "--day-count": days.length } as React.CSSProperties}
      >
        <div className="pe-1.5 text-right text-[10.5px] text-muted-foreground sm:pe-3 sm:text-xs">
          {formatInTimeZone(currentDate, timezone, "zzz")}
        </div>
        {days.map((day) => {
          const today = isTodayInTimezone(day, timezone);
          return (
            <div
              key={formatCalendarDayKey(day)}
              aria-current={today ? "date" : undefined}
              className={cn(
                "flex w-full min-w-0 items-center justify-center text-sm tabular-nums",
                days.length > 3 ? "flex-col @3xl:flex-row @3xl:gap-2" : "gap-2",
                today ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {today && <span className="sr-only">Today, </span>}
              <span className="truncate">{format(day, "EEE")}</span>
              <span
                className={cn(
                  "flex items-center justify-center text-[17px] leading-6",
                  days.length > 3
                    ? "h-[26px] min-w-[26px] rounded-lg @3xl:h-[34px] @3xl:min-w-[34px] @3xl:rounded-[10px]"
                    : "h-[34px] min-w-[34px] rounded-[10px]",
                  today
                    ? "bg-accent font-[650] text-accent-foreground"
                    : "font-[550] text-foreground/85",
                )}
              >
                {format(day, "d")}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
