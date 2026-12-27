"use client";

import { useMemo } from "react";
import type { SyntheticListenerMap } from "@dnd-kit/core/dist/hooks/utilities";
import { differenceInMinutes, isPast } from "date-fns";
import { MapPin as MapPinIcon } from "lucide-react";
import {
  getAgendaEventTimes,
  isAwaitingUserInvitationResponse,
  isCancelledCalendarEvent,
  resolveTimezone,
  type TimeFormat,
} from "@workspace/calendar-core";

import {
  getBorderRadiusClasses,
  getEventColorStyles,
  isPreviewEvent,
  resolveInlineColorValue,
} from "./utils";
import { CalendarEvent, type CalendarView } from "./types";
import { cn } from "@workspace/ui/lib/utils";
import { formatEventDescription } from "./event-description-formatter";
import { useIsSelectedEvent } from "./selected-event-context";
import {
  formatEventAccessibleLabel,
  formatChipTime,
} from "./event-time-label";

interface EventWrapperProps {
  event: CalendarEvent;
  label: string;
  isFirstDay?: boolean;
  isLastDay?: boolean;
  isDragging?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  className?: string;
  children: React.ReactNode;
  currentTime?: Date;
  connectAcrossCells?: boolean;
  dndListeners?: SyntheticListenerMap;
  onMouseDown?: (e: React.MouseEvent) => void;
  onTouchStart?: (e: React.TouchEvent) => void;
}

function EventWrapper({
  event,
  label,
  isFirstDay = true,
  isLastDay = true,
  isDragging,
  onClick,
  className,
  children,
  currentTime,
  connectAcrossCells = true,
  dndListeners,
  onMouseDown,
  onTouchStart,
}: EventWrapperProps) {
  const displayEnd = currentTime
    ? new Date(
        new Date(currentTime).getTime() +
          (new Date(event.end).getTime() - new Date(event.start).getTime()),
      )
    : new Date(event.end);

  const isEventInPast = isPast(displayEnd);
  const isPreview = isPreviewEvent(event);
  const isInvitationGhost = isAwaitingUserInvitationResponse(event);
  const isSelected = useIsSelectedEvent(event.id);

  if (isPreview) {
    return (
      <div
        className={cn(
          "event-chip flex h-full w-full overflow-hidden text-left font-medium select-none",
          "px-[2px] sm:px-2",
          "rounded-[9px] border-2 border-dashed border-current/60",
          "animate-in fade-in-0 duration-300",
          className,
        )}
        style={getEventColorStyles(event.color)}
        data-preview-event="true"
        data-event-id={event.id}
      >
        {children}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={cn(
        "event-chip group/ev @container/chip relative flex h-full w-full overflow-hidden text-left transition-[color,background-color,border-color,box-shadow,opacity,filter] duration-150 ease-out outline-none select-none",
        "focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]",
        "cursor-pointer",
        "data-dragging:cursor-grabbing data-dragging:shadow-lg data-dragging:z-20",
        // Desaturating instead of fading keeps chip text at 4.5:1; any opacity drops dark chips below it.
        "data-past-event:not-data-selected:saturate-[.4]",
        "data-invitation-ghost:border data-invitation-ghost:border-dashed data-invitation-ghost:border-current/60 data-invitation-ghost:bg-transparent data-invitation-ghost:opacity-75",
        "hover:z-10 hover:brightness-[1.04] dark:hover:brightness-110",
        "touch-manipulation",
        // A chip is as tall as its event lasts and as wide as its column, also on phones, where buttons are at least 44px.
        "min-h-0 min-w-0",
        "px-[clamp(2px,12cqw-3px,6px)] sm:px-[clamp(2px,12cqw-3px,9px)]",
        getBorderRadiusClasses(isFirstDay, isLastDay, { connectAcrossCells }),
        className,
      )}
      style={getEventColorStyles(event.color)}
      data-dragging={isDragging || undefined}
      data-past-event={isEventInPast || undefined}
      data-invitation-ghost={isInvitationGhost || undefined}
      data-selected={isSelected || undefined}
      onClick={onClick}
      onMouseDown={onMouseDown}
      onTouchStart={onTouchStart}
      data-event-id={event.id}
      {...dndListeners}
    >
      <span className="sr-only">{label}</span>
      <span aria-hidden className="contents">
        {children}
      </span>
    </button>
  );
}

interface EventItemProps {
  event: CalendarEvent;
  view: CalendarView;
  dragging?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  showTime?: boolean;
  height?: number;
  currentTime?: Date; // For updating time during drag
  isFirstDay?: boolean;
  isLastDay?: boolean;
  children?: React.ReactNode;
  className?: string;
  connectAcrossCells?: boolean;
  dndListeners?: SyntheticListenerMap;
  onMouseDown?: (e: React.MouseEvent) => void;
  onTouchStart?: (e: React.TouchEvent) => void;
  timeFormat: TimeFormat;
  timezone?: string;
  /** The day an agenda row is listed under. */
  agendaDay?: Date;
}

export function EventItem({
  event,
  view,
  dragging,
  onClick,
  showTime,
  height,
  currentTime,
  isFirstDay = true,
  isLastDay = true,
  children,
  className,
  connectAcrossCells = true,
  dndListeners,
  onMouseDown,
  onTouchStart,
  timeFormat,
  timezone,
  agendaDay,
}: EventItemProps) {
  const eventColor = event.color;
  const isSelected = useIsSelectedEvent(event.id);
  const label = formatEventAccessibleLabel(event, timeFormat, timezone);

  const displayStart = useMemo(() => {
    return currentTime || new Date(event.start);
  }, [currentTime, event.start]);

  const displayEnd = useMemo(() => {
    return currentTime
      ? new Date(
          new Date(currentTime).getTime() +
            (new Date(event.end).getTime() - new Date(event.start).getTime()),
        )
      : new Date(event.end);
  }, [currentTime, event.start, event.end]);

  const durationMinutes = useMemo(() => {
    return differenceInMinutes(displayEnd, displayStart);
  }, [displayStart, displayEnd]);

  const renderEventContent = () => {
    if (view === "month") {
      return (
        <EventWrapper
          event={event}
          label={label}
          isFirstDay={isFirstDay}
          isLastDay={isLastDay}
          isDragging={dragging}
          onClick={onClick}
          className={cn(
            "mt-[var(--event-gap)] h-[var(--event-height)] items-center text-[11px] font-medium sm:text-[12.5px]",
            className,
          )}
          currentTime={currentTime}
          connectAcrossCells={connectAcrossCells}
          dndListeners={dndListeners}
          onMouseDown={onMouseDown}
          onTouchStart={onTouchStart}
        >
          {children || (
            <span className="truncate flex items-center gap-1">
              <span
                className={cn(
                  "truncate",
                  isCancelledCalendarEvent(event) && "line-through",
                )}
              >
                {event.title}
              </span>
            </span>
          )}
        </EventWrapper>
      );
    }

    if (view === "week" || view === "day") {
      const isCompact = height != null && height < 22;
      const isSmall = height != null && height < 32;
      const showStacked =
        !isCompact &&
        !isSmall &&
        durationMinutes >= 45 &&
        showTime &&
        !event.allDay;

      const startLabel = formatChipTime(
        displayStart,
        timeFormat,
        timezone,
      );
      const endLabel = formatChipTime(
        displayEnd,
        timeFormat,
        timezone,
      );

      return (
        <EventWrapper
          event={event}
          label={label}
          isFirstDay={isFirstDay}
          isLastDay={isLastDay}
          isDragging={dragging}
          onClick={onClick}
          className={cn(
            isCompact ? "" : isSmall ? "py-px" : "py-[clamp(3px,6cqw,4px)] sm:py-[clamp(3px,6cqw,7px)]",
            isCompact || isSmall
              ? "items-center"
              : showStacked
                ? "flex-col justify-start"
                : "items-center",
            isCompact
              ? "text-[11px] leading-none"
              : isSmall
                ? "text-[11px] leading-tight"
                : "text-[11px] leading-tight sm:text-[13px] sm:leading-[1.35]",
            className,
          )}
          currentTime={currentTime}
          dndListeners={dndListeners}
          onMouseDown={onMouseDown}
          onTouchStart={onTouchStart}
        >
          {showStacked ? (
            <>
              <div className="flex w-full min-w-0 items-center gap-1 @max-[30px]/chip:h-full">
                <span
                  className={cn(
                    "min-w-0 flex-1 font-semibold",
                    height != null && height >= 84 ? "line-clamp-2" : "truncate",
                    // A chip squeezed by overlapping events spends its height on the name instead of dots.
                    "@max-[60px]/chip:line-clamp-(--chip-lines) @max-[60px]/chip:text-[11px] @max-[60px]/chip:leading-[13px] @max-[60px]/chip:font-medium @max-[60px]/chip:wrap-anywhere @max-[60px]/chip:whitespace-normal",
                    // Too narrow for a few letters a line, the name runs down the chip.
                    "@max-[30px]/chip:block @max-[30px]/chip:h-full @max-[30px]/chip:text-clip @max-[30px]/chip:whitespace-nowrap @max-[30px]/chip:[writing-mode:vertical-rl]",
                    isCancelledCalendarEvent(event) && "line-through",
                  )}
                  style={{ "--chip-lines": Math.floor(((height ?? 0) - 9) / 13) } as React.CSSProperties}
                  title={event.title}
                >
                  {event.title}
                </span>
              </div>
              <div className="flex items-center w-full min-w-0 @max-[60px]/chip:hidden">
                <span className="event-chip-time truncate tabular-nums">
                  {startLabel}
                  <span className="hidden @min-[84px]/chip:inline"> – {endLabel}</span>
                </span>
              </div>
            </>
          ) : (
            <div className="flex items-baseline gap-1.5 w-full min-w-0 overflow-hidden">
              <span
                className={cn(
                  "flex-1 min-w-0 truncate whitespace-nowrap @max-[60px]/chip:text-clip",
                  isCompact ? "font-medium" : "font-semibold",
                  isCancelledCalendarEvent(event) && "line-through",
                )}
                title={event.title}
              >
                {event.title}
              </span>
              {showTime && !event.allDay && (
                <span className="event-chip-time hidden shrink-0 text-[11px] whitespace-nowrap tabular-nums @min-[104px]/chip:inline">
                  {startLabel}
                </span>
              )}
            </div>
          )}
        </EventWrapper>
      );
    }

    const agendaTime = getAgendaEventTimes(
      event,
      agendaDay ?? displayStart,
      resolveTimezone(timezone),
      (instant) => formatChipTime(instant, timeFormat, timezone),
    );
    const accentColor = resolveInlineColorValue(eventColor);
    const isInvitationGhost = isAwaitingUserInvitationResponse(event);

    return (
      <button
        type="button"
        className={cn(
          "group/ev relative isolate w-full rounded-xl text-left transition-colors duration-150 ease-out outline-none",
          "hover:bg-hover/60 data-selected:bg-hover",
          "focus-visible:ring-ring focus-visible:ring-[3px]",
          "data-invitation-ghost:border data-invitation-ghost:border-dashed data-invitation-ghost:border-current/60 data-invitation-ghost:bg-muted/20 data-invitation-ghost:opacity-75",
          className,
        )}
        style={{ "--ev-accent": accentColor } as React.CSSProperties}
        data-past-event={isPast(new Date(event.end)) || undefined}
        data-invitation-ghost={isInvitationGhost || undefined}
        data-selected={isSelected || undefined}
        data-event-id={event.id}
        onClick={onClick}
        onMouseDown={onMouseDown}
        onTouchStart={onTouchStart}
        {...dndListeners}
      >
        <span className="sr-only">{event.location ? `${label}, ${event.location}` : label}</span>
        <div aria-hidden className="flex items-start gap-3.5 px-3.5 py-3">
          <div className="flex w-[68px] shrink-0 flex-col items-start pt-px tabular-nums">
            <span
              className={cn(
                "text-[15px] leading-snug",
                agendaTime.start === "All day" || agendaTime.start === "Until"
                  ? "text-muted-foreground"
                  : "text-foreground",
              )}
            >
              {agendaTime.start}
            </span>
            {agendaTime.end ? (
              <span className="text-[13px] leading-tight text-muted-foreground">
                {agendaTime.end}
              </span>
            ) : null}
          </div>

          <span
            aria-hidden
            className="mt-[5px] size-[11px] shrink-0 rounded-[4px]"
            style={{ backgroundColor: "var(--ev-accent)" }}
          />

          <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={cn(
                  "truncate text-[15px] font-[550] leading-snug text-foreground group-data-past-event/ev:text-muted-foreground",
                  isCancelledCalendarEvent(event) && "line-through",
                )}
              >
                {event.title}
              </span>
            </div>
            {event.location && (
              <div className="flex items-center gap-1 text-[13px] text-muted-foreground min-w-0">
                <MapPinIcon
                  size={12}
                  className="shrink-0 opacity-70"
                />
                <span className="truncate">{event.location}</span>
              </div>
            )}
            {event.description && (
              <div className="mt-0.5 text-[13px] leading-snug text-muted-foreground line-clamp-2">
                {formatEventDescription(event.description, { links: false })}
              </div>
            )}
          </div>
        </div>
      </button>
    );
  };

  return renderEventContent();
}
