import type { MouseEvent } from "react";

import type { CalendarEvent } from "./types";

export type WeekEventHandlers = {
  onEventClick: (event: CalendarEvent, event_: MouseEvent) => void;
  onEventCreate: (
    startTime: Date,
    endTime?: Date,
    anchor?: { x: number; y: number },
  ) => void;
};
