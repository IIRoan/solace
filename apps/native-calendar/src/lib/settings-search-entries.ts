import { WEEKDAY_OPTIONS } from "@workspace/native-core/lib/settings-options";
import type { AccountSheetSearchEntry } from "@workspace/native-core/lib/account-sheet-model";
import { DISPLAY_OPTIONS, VIEW_OPTIONS } from "./calendar-view-options";

/** Settings inside the calendar-only pages of the account drawer. */
export const CALENDAR_SETTINGS_SEARCH_ENTRIES: AccountSheetSearchEntry[] = [
  { pageId: "riftbound", label: "Riftbound", location: "Special · Riftbound", keywords: "riot id frequent stores tournaments registered events" },
  ...VIEW_OPTIONS.map((option) => ({
    pageId: "appearance",
    label: option.label,
    location: "Appearance · Default view",
    keywords: "calendar layout",
  })),
  ...DISPLAY_OPTIONS.map((option) => ({
    pageId: "appearance",
    label: option.label,
    location: "Appearance · Calendar",
    keywords: option.keywords,
  })),
  {
    pageId: "calendar",
    label: "Default calendar",
    location: "Calendar settings · Default calendar",
  },
  {
    pageId: "calendar",
    label: "Default event duration",
    location: "Calendar settings · Default event duration",
    keywords: "length new event minutes hour",
  },
  {
    pageId: "calendar",
    label: "Default reminder",
    location: "Calendar settings · Default reminder",
    keywords: "alert notification new event",
  },
  {
    pageId: "calendar",
    label: "Week starts on",
    location: "Calendar settings · Week starts on",
    keywords: "sunday monday first day",
  },
  {
    pageId: "calendar",
    label: "Working days",
    location: "Calendar settings · Working days",
    keywords: "weekdays",
  },
  ...WEEKDAY_OPTIONS.map((day) => ({
    pageId: "calendar",
    label: day.label,
    location: "Calendar settings · Working days",
    keywords: "work week",
  })),
];
