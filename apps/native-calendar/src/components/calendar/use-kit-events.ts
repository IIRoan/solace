import { useMemo } from "react";
import type { EventItem } from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { toKitEvent } from "./calendar-kit-adapter";
import { TIMELINE_EVENT_INSET, TIMELINE_EVENT_RADIUS } from "./calendar-kit-theme";

/** The events as the timeline kit takes them, in their colours. */
export function useKitEvents(
  events: readonly DecoratedCalendarEvent[],
  timezone: string,
): EventItem[] {
  const { theme } = useTheme();
  return useMemo<EventItem[]>(
    () =>
      events.map((event) => {
        const colors = resolveEventBlockColor(event.color, theme);
        const kitEvent = toKitEvent(event, timezone, {
          color: colors.bg,
          titleColor: colors.fg,
        });
        return {
          ...kitEvent,
          containerStyle:
            "date" in kitEvent.start
              ? {
                  borderRadius: TIMELINE_EVENT_RADIUS,
                  marginTop: theme.spacing["1"],
                  left: TIMELINE_EVENT_INSET,
                  right: -TIMELINE_EVENT_INSET,
                  paddingHorizontal: 0,
                  paddingVertical: 0,
                }
              : undefined,
        };
      }),
    [events, timezone, theme],
  );
}
