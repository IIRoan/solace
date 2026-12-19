"use client";

import { useDroppable } from "@dnd-kit/core";
import { formatCalendarDayKey } from "@workspace/calendar-core";

import { cn } from "@workspace/ui/lib/utils";
import { useCalendarDnd } from "./calendar-dnd-context";

interface DroppableCellProps {
  id: string;
  date: Date;
  time?: number; // For week/day views, represents hours (e.g., 9.25 for 9:15)
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onClick?: () => void;
}

export function DroppableCell({
  id,
  date,
  time,
  children,
  className,
  style,
  onClick,
}: DroppableCellProps) {
  const { activeEvent } = useCalendarDnd();

  const { setNodeRef, isOver } = useDroppable({
    id,
    data: {
      date,
      time,
    },
  });

  // Format time for display in tooltip (only for debugging)
  const formattedTime =
    time !== undefined
      ? `${Math.floor(time)}:${Math.round((time - Math.floor(time)) * 60)
          .toString()
          .padStart(2, "0")}`
      : null;

  return (
    // repo-rules-allow wcag-keyboard-access: dense drag-drop grid cell; keyboard event creation uses the create button and shortcuts, not one tab stop per cell
    <div
      ref={setNodeRef}
      onClick={onClick}
      className={cn(
        "data-dragging:bg-hover flex h-full flex-col px-0.5 py-1 sm:px-1",
        className,
      )}
      style={style}
      title={formattedTime ? `${formattedTime}` : undefined}
      data-dragging={isOver && activeEvent ? true : undefined}
      data-calendar-cell="true"
      data-cell-date={formatCalendarDayKey(date)}
      data-cell-time={time ?? ""}
    >
      {children}
    </div>
  );
}
