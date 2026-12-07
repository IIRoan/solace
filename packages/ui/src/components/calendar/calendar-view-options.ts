import type { CalendarView } from "./types";

/** The views in the order both the desktop bar and the phone menu list them. */
export const CALENDAR_VIEW_OPTIONS: ReadonlyArray<{
  value: CalendarView;
  label: string;
}> = [
  { value: "day", label: "Day" },
  { value: "3day", label: "3 Days" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "agenda", label: "Agenda" },
];
