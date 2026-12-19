import { Check, Settings2 } from "lucide-react";
import { partitionCalendarsByKind } from "@workspace/calendar-core";

import { cn } from "@workspace/ui/lib/utils";
import { useCalendarContext } from "@workspace/ui/components/calendar/calendar-context";
import type { Calendar } from "@workspace/ui/components/calendar/types";
import { getColorSwatchBorderValue, getEventColorStyles } from "@workspace/ui/components/calendar/utils";
import { Button } from "@workspace/ui/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/ui/tooltip";

function CalendarToggle({ calendar }: { calendar: Calendar }) {
  const { isCalendarVisible, toggleCalendarVisibility } = useCalendarContext();
  const visible = isCalendarVisible(calendar.id);
  const color = calendar.color || "blue";
  return (
    <button
      type="button"
      aria-pressed={visible}
      onClick={() => toggleCalendarVisibility(calendar.id)}
      className={cn(
        "flex h-9 min-w-0 cursor-pointer items-center gap-3 rounded-[10px] px-3.5 text-left text-[15px] transition-colors duration-150 outline-none hover:bg-hover/60 focus-visible:ring-2 focus-visible:ring-ring max-md:h-11",
        visible ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        data-selected={visible || undefined}
        className={cn(
          "flex size-[19px] shrink-0 items-center justify-center rounded-md",
          visible ? "event-chip" : "border-[1.5px]",
        )}
        style={
          visible ? getEventColorStyles(color) : { borderColor: getColorSwatchBorderValue(color) }
        }
      >
        {visible ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
      <span className="truncate" title={calendar.name}>
        {calendar.name}
      </span>
    </button>
  );
}

/** The calendars to show, each a filled square when it is on the grid and an outline when it is not. */
export function CalendarList({
  calendars,
  onManage,
  className,
}: {
  calendars: Calendar[];
  onManage?: () => void;
  className?: string;
}) {
  const { ownedCalendars, publicCalendars, subscribedCalendars } =
    partitionCalendarsByKind(calendars);
  const groups = [
    { label: "Calendars", entries: ownedCalendars },
    { label: "Public", entries: publicCalendars },
    { label: "Subscribed", entries: subscribedCalendars },
  ].filter((group, index) => index === 0 || group.entries.length > 0);

  return (
    <div className={className}>
      {groups.map((group, index) => (
        <section key={group.label} aria-label={group.label}>
          <div className="flex h-9 items-center justify-between pr-1 pl-3.5">
            <h3 className="text-[13.5px] font-medium text-muted-foreground">{group.label}</h3>
            {index === 0 && onManage ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="tap-target rounded-[10px] text-muted-foreground"
                    onClick={onManage}
                    aria-label="Manage calendars"
                  >
                    <Settings2 className="size-4" aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">Manage calendars</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          <div className="grid grid-cols-2">
            {group.entries.map((calendar) => (
              <CalendarToggle key={calendar.id} calendar={calendar} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
