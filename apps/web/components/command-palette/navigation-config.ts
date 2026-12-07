import { Calendar, Star, Tag, Trash2 } from "lucide-react";
import { PRESET_COLOR_OPTIONS } from "@workspace/calendar-core";
import { BASE_SETTINGS_NAVIGATION_ITEMS } from "./base-navigation";

// View labels for breadcrumb display
export const VIEW_LABELS: Record<string, string> = {
  calendars: "Calendar Management",
  categories: "Categories",
  trash: "Trash",
  appearance: "Appearance",
  "time-region": "Time & Region",
  notifications: "Notifications",
  "calendar-defaults": "Calendar Defaults",
  special: "Special",
  riftbound: "Riftbound",
  account: "Account",
  security: "Security",
  passkeys: "Passkeys",
  invites: "Invites",
};

export const NAVIGATION_ITEMS = [
  {
    id: "calendars",
    label: "Calendar Management",
    icon: Calendar,
    description: "Create, edit, and delete calendars",
    targetView: "calendars",
    keywords: ["calendar", "manage calendars", "create calendar", "subscription", "feed", "holidays", "import", "export", "ics"],
    parent: null,
  },
  {
    id: "categories",
    label: "Categories",
    icon: Tag,
    description: "Create, rename, recolor, and delete categories",
    targetView: "categories",
    keywords: ["category", "categories", "tag", "manage categories"],
    parent: null,
  },
  {
    id: "trash",
    label: "Trash",
    icon: Trash2,
    description: "Restore events deleted in the last 30 days",
    targetView: "trash",
    keywords: ["trash", "deleted events", "restore", "undo delete", "bin"],
    parent: null,
  },
  ...BASE_SETTINGS_NAVIGATION_ITEMS.slice(0, 3),
  {
    id: "calendar-defaults",
    label: "Calendar Defaults",
    icon: Calendar,
    description: "Default event settings",
    targetView: "calendar-defaults",
    keywords: ["defaults", "duration", "reminder", "working days", "working hours", "week start", "first day"],
    parent: null,
  },
  {
    id: "special",
    label: "Special",
    icon: Star,
    description: "Riftbound event imports",
    targetView: "special",
    keywords: ["special", "riftbound", "riot", "stores", "tournaments", "integrations"],
    parent: null,
  },
  ...BASE_SETTINGS_NAVIGATION_ITEMS.slice(3),
];

export interface PresetColor {
  value: string;
  label: string;
}

export const PRESET_COLORS: PresetColor[] = [...PRESET_COLOR_OPTIONS];
