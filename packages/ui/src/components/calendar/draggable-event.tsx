"use client";

import type { TimeFormat } from "@workspace/calendar-core";
import { useRef, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";

import { CalendarEvent, type CalendarView } from "./types";
import { EventItem } from "./event-item";
import { isPreviewEvent } from "./utils";
import { useCalendarDnd } from "./calendar-dnd-context";

interface DraggableEventProps {
  event: CalendarEvent;
  view: CalendarView;
  showTime?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  height?: number;
  isFirstDay?: boolean;
  isLastDay?: boolean;
  timeFormat: TimeFormat;
  timezone?: string;
}

export function DraggableEvent({
  event,
  view,
  showTime,
  onClick,
  height,
  isFirstDay = true,
  isLastDay = true,
  timeFormat,
  timezone,
}: DraggableEventProps) {
  const { activeId } = useCalendarDnd();
  const elementRef = useRef<HTMLDivElement>(null);
  const [dragHandlePosition, setDragHandlePosition] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const isPreview = isPreviewEvent(event);

  // dnd-kit's attributes are left off: without a KeyboardSensor its "press space to pick up" description is false; the editor moves events by keyboard.
  const { listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: `${event.id}-${view}`,
      data: {
        event,
        view,
        height: height || elementRef.current?.offsetHeight || null,
        dragHandlePosition,
        isFirstDay,
        isLastDay,
      },
      disabled: isPreview,
    });

  const handleMouseDown = (e: React.MouseEvent) => {
    if (elementRef.current) {
      const rect = elementRef.current.getBoundingClientRect();
      setDragHandlePosition({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
    }
  };

  if (isDragging || activeId === `${event.id}-${view}`) {
    return (
      <div
        ref={setNodeRef}
        className="opacity-0"
        style={{ height: height || "auto" }}
      />
    );
  }

  const style = transform
    ? {
        transform: CSS.Translate.toString(transform),
        height: height || "auto",
      }
    : {
        height: height || "auto",
      };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (elementRef.current) {
      const rect = elementRef.current.getBoundingClientRect();
      const touch = e.touches[0];
      if (touch) {
        setDragHandlePosition({
          x: touch.clientX - rect.left,
          y: touch.clientY - rect.top,
        });
      }
    }
  };

  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        if (elementRef) elementRef.current = node;
      }}
      style={style}
      className="touch-none"
    >
      <EventItem
        event={event}
        view={view}
        showTime={showTime}
        height={height}
        isFirstDay={isFirstDay}
        isLastDay={isLastDay}
        dragging={isDragging}
        onClick={isPreview ? undefined : onClick}
        onMouseDown={isPreview ? undefined : handleMouseDown}
        onTouchStart={isPreview ? undefined : handleTouchStart}
        dndListeners={isPreview ? undefined : listeners}
        timeFormat={timeFormat}
        timezone={timezone}
      />
    </div>
  );
}
