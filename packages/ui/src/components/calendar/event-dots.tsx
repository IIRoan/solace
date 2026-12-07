"use client";

import React, { useState, useEffect } from "react";
import { isCancelledCalendarEvent, type TimeFormat } from "@workspace/calendar-core";
import { CalendarEvent, type CalendarView } from "./types";
import { EventItem } from "./event-item";
import { cn } from "../../lib/utils";
import { ChevronDown, ChevronRight } from "lucide-react";
import { getEventColorStyles } from "./utils";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useNumberedShortcuts } from "../../hooks/use-keyboard-shortcuts";
import {
  formatShortcut,
  useIsApplePlatform,
} from "../../hooks/use-shortcut-label";
import { SimpleTooltip } from "../ui/tooltip";

interface EventDotsProps {
  events: CalendarEvent[];
  view: CalendarView;
  onClick?: (event: CalendarEvent) => void;
  showTime?: boolean;
  timeFormat: TimeFormat;
  className?: string;
  style?: React.CSSProperties;
  timezone?: string;
}

export function EventDots({
  events,
  view,
  onClick,
  showTime,
  timeFormat,
  className,
  style,
  timezone,
}: EventDotsProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isApplePlatform = useIsApplePlatform();

  // Must run before any early return (rules of hooks).
  useNumberedShortcuts(
    events.map((event) => () => {
      setIsExpanded(false);
      onClick?.(event);
    }),
    isExpanded,
  );

  if (events.length === 0) return null;

  if (events.length === 1 && events[0]) {
    const singleEvent = events[0];
    return (
      <div className={className} style={style}>
        <EventItem
          event={singleEvent}
          view={view}
          onClick={(e) => {
            e.stopPropagation();
            onClick?.(singleEvent);
          }}
          showTime={showTime}
          timeFormat={timeFormat}
          timezone={timezone}
        />
      </div>
    );
  }

  const primaryEvent = events[0];

  if (!primaryEvent) {
    return null;
  }
  const remainingCount = events.length - 1;

  return (
    <div className={cn("relative", className)} style={style}>
      <DropdownMenu open={isExpanded} onOpenChange={setIsExpanded}>
        <SimpleTooltip content={`${events.length} events at the same time`}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                "group/evdots focus-visible:border-ring focus-visible:ring-ring relative flex h-full w-full cursor-pointer overflow-hidden text-left font-medium transition-[box-shadow,filter,z-index] duration-200 ease-out outline-none select-none focus-visible:ring-[3px] hover:brightness-[1.07] hover:shadow-md hover:z-10 rounded shadow-sm",
                "min-h-[20px] sm:min-h-[24px]",
              )}
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              <div className="flex h-full w-full min-w-0 items-stretch">
                {events.slice(0, 2).map((event, index) => (
                  <div
                    key={event.id || index}
                    className={cn(
                      "flex-1 min-w-0 flex items-center px-1.5 border-r border-background/10 last:border-r-0",
                      "text-[11px] sm:text-xs",
                      "leading-tight",
                      index === 0 && "rounded-l",
                      index === 1 && "rounded-r",
                      "event-chip",
                    )}
                    style={getEventColorStyles(event.color)}
                  >
                    <span className="flex items-center gap-1 min-w-0 truncate">
                      <span
                        className={cn(
                          "truncate",
                          isCancelledCalendarEvent(event) &&
                            "line-through opacity-70",
                        )}
                      >
                        {event.title}
                      </span>
                    </span>
                  </div>
                ))}

                {events.length > 2 && (
                  <div
                    className={cn(
                      "flex items-center justify-center min-w-[30px] rounded-r",
                      "text-[11px] font-semibold tabular-nums",
                      "px-1.5",
                      "bg-muted/20 hover:bg-muted/30",
                      "text-foreground",
                      style?.height && parseInt(style.height as string) < 30
                        ? "py-0.5"
                        : "py-1",
                    )}
                  >
                    +{events.length - 2}
                  </div>
                )}
              </div>
            </button>
          </DropdownMenuTrigger>
        </SimpleTooltip>

        <DropdownMenuContent
          className="w-72"
          align="start"
          side="bottom"
          onCloseAutoFocus={(e) => {
            // Prevent the dropdown from stealing focus when closing
            e.preventDefault();
          }}
        >
          {events.map((event, index) => {
            const showShortcut = index < 9;
            const shortcutNumber = index + 1;

            return (
              <DropdownMenuItem
                key={event.id || index}
                className="cursor-pointer focus:bg-muted"
                onClick={(e) => {
                  e.stopPropagation();
                  onClick?.(event);
                }}
              >
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm flex items-center gap-1.5 min-w-0">
                    <span
                      className={cn(
                        "truncate",
                        isCancelledCalendarEvent(event) &&
                          "line-through opacity-70",
                      )}
                    >
                      {event.title}
                    </span>
                  </div>
                  {event.location && (
                    <div className="text-xs text-muted-foreground truncate mt-0.5">
                      {event.location}
                    </div>
                  )}
                </div>
                {showShortcut && (
                  <DropdownMenuShortcut>
                    {formatShortcut(String(shortcutNumber), isApplePlatform)}
                  </DropdownMenuShortcut>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
