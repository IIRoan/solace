import { createContext, useContext } from "react";
import { KIT_HOUR_HEIGHT } from "./calendar-kit-adapter";
import { useCalendarTextScale } from "./use-calendar-text-scale";

/** The hour height the timeline around an event is drawn with. */
export const TimelineHourHeightContext = createContext(KIT_HOUR_HEIGHT);

/** Hour height as text sees it: larger text fills the same block sooner, as if the hours were shorter. */
export function useTimelineTextHourHeight(): number {
  return useContext(TimelineHourHeightContext) / useCalendarTextScale();
}
