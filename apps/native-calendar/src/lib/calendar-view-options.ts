import type { Feather } from "@expo/vector-icons";
import type { UserSettings } from "@workspace/calendar-core";
import type { NativeCalendarView } from "./calendar-views";

type FeatherIcon = keyof typeof Feather.glyphMap;

export const VIEW_OPTIONS: {
  label: string;
  value: NativeCalendarView;
  icon: FeatherIcon;
}[] = [
  { label: "Week", value: "week", icon: "columns" },
  { label: "Day", value: "day", icon: "square" },
  { label: "3 Days", value: "3day", icon: "sidebar" },
  { label: "Month", value: "month", icon: "grid" },
  { label: "Agenda", value: "agenda", icon: "list" },
];

export const DISPLAY_OPTIONS = [
  {
    key: "showWeekNumbers",
    label: "Show week numbers",
    detail: "Show the week beside each row in Month view",
    icon: "hash",
    keywords: "calendar week number month",
  },
  {
    key: "compactView",
    label: "Compact view",
    detail: "Fit more events in the calendar",
    icon: "minimize-2",
    keywords: "calendar density dense spacing smaller",
  },
] as const satisfies readonly {
  key: keyof UserSettings;
  label: string;
  detail: string;
  icon: FeatherIcon;
  keywords: string;
}[];
