import { useSyncExternalStore } from "react";
import {
  formatInstantCalendarDayKey,
  resolveTimezone,
  wallClockFromCalendarDayKey,
} from "@workspace/calendar-core";

function subscribeToClock(check: () => void) {
  const timer = setInterval(check, 60_000);
  return () => clearInterval(timer);
}

/** Today's day key in the zone, read through a store snapshot because the compiler caches a clock read made during render. */
export function useZonedDayKey(timezone?: string): string {
  return useSyncExternalStore(subscribeToClock, () =>
    formatInstantCalendarDayKey(new Date(), timezone),
  );
}

/** An instant inside the keyed day for day math that takes "now". */
export function zonedDayKeyInstant(dayKey: string, timezone?: string): Date {
  return (
    wallClockFromCalendarDayKey(dayKey, 12, 0, resolveTimezone(timezone)) ??
    new Date()
  );
}
