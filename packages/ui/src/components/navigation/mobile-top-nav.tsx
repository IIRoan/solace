"use client";

import { ChevronDown, Layers, Search } from "lucide-react";
import { resolveTimezone } from "@workspace/calendar-core";

import { cn } from "@workspace/ui/lib/utils";
import { getCalendarViewTitle } from "@workspace/ui/components/calendar/calendar-view-title";
import type { CalendarView } from "@workspace/ui/components/calendar/types";
import { Button } from "@workspace/ui/components/ui/button";

interface MobileTopNavProps {
  currentDate: Date;
  currentView: CalendarView;
  eventsLoading?: boolean;
  weekStartDay?: number;
  timezone?: string | null;
  onToday: () => void;
  onOpenQuickNav: () => void;
  onOpenSearch?: () => void;
  onOpenCalendars: () => void;
  className?: string;
}

/** The phone calendar's row under the app title: the period, Today, search and the calendars to show. */
export function MobileTopNav({
  currentDate,
  currentView,
  eventsLoading,
  weekStartDay = 1,
  timezone,
  onToday,
  onOpenQuickNav,
  onOpenSearch,
  onOpenCalendars,
  className,
}: MobileTopNavProps) {
  const title = getCalendarViewTitle({
    compact: true,
    currentDate,
    timezone: resolveTimezone(timezone),
    view: currentView,
    weekStartDay,
  });

  return (
    <div className={cn("flex h-12 shrink-0 items-center gap-1 pr-2 pl-2", className)}>
      <h2 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpenQuickNav}
          aria-label={`${title}, change date or view`}
          aria-haspopup="dialog"
          className="flex h-11 max-w-full cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-[17px] font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate tabular-nums">{title}</span>
          <ChevronDown aria-hidden className="size-[19px] shrink-0 text-muted-foreground" />
        </button>
      </h2>
      <output className="sr-only">{eventsLoading ? "Loading events…" : ""}</output>
      <Button
        variant="ghost"
        onClick={onToday}
        className="tap-target h-[34px] rounded-xl bg-muted px-[13px] text-[15px] font-[550] hover:bg-muted/70"
      >
        Today
      </Button>
      {onOpenSearch ? (
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenSearch}
          aria-label="Search"
          className="size-11 rounded-[14px] text-foreground/85"
        >
          <Search aria-hidden className="size-5" />
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="icon"
        onClick={onOpenCalendars}
        aria-label="Calendars"
        aria-haspopup="dialog"
        className="size-11 rounded-[14px] text-foreground/85"
      >
        <Layers aria-hidden className="size-5" />
      </Button>
    </div>
  );
}
