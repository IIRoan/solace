import {
  timezoneEntry,
  timezoneGroupsFor,
  timezoneTitle,
  type TimezoneEntry,
} from "@workspace/calendar-core";

export type TimezoneOption = {
  value: string;
  label: string;
  searchText: string;
};

const TIMEZONE_SEARCH_ALIASES: Partial<Record<string, string[]>> = {
  UTC: ["gmt"],
  "Europe/Amsterdam": ["cest", "cet"],
  "Europe/Berlin": ["cest", "cet"],
  "Europe/Brussels": ["cest", "cet"],
  "Europe/Paris": ["cest", "cet"],
  "Europe/Rome": ["cest", "cet"],
  "Europe/Madrid": ["cest", "cet"],
  "Europe/Vienna": ["cest", "cet"],
  "Europe/Zurich": ["cest", "cet"],
  "Europe/Stockholm": ["cest", "cet"],
  "Europe/Oslo": ["cest", "cet"],
  "Europe/Copenhagen": ["cest", "cet"],
  "Europe/Warsaw": ["cest", "cet"],
  "Europe/Prague": ["cest", "cet"],
  "Europe/Athens": ["eest", "eet"],
  "Europe/Helsinki": ["eest", "eet"],
  "Europe/London": ["bst", "gmt"],
  "Europe/Dublin": ["ist", "gmt"],
  "America/New_York": ["est", "edt"],
  "America/Chicago": ["cst", "cdt"],
  "America/Denver": ["mst", "mdt"],
  "America/Los_Angeles": ["pst", "pdt"],
};

function getTimezoneDisplayParts(
  timezone: string,
  date = new Date(),
): { abbreviation: string; offset: string } {
  try {
    const abbreviation =
      new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        timeZoneName: "short",
      })
        .formatToParts(date)
        .find((part) => part.type === "timeZoneName")?.value ?? "";

    const offsetRaw =
      new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        timeZoneName: "shortOffset",
      })
        .formatToParts(date)
        .find((part) => part.type === "timeZoneName")?.value ?? "";

    return {
      abbreviation,
      offset: offsetRaw.replace(/^GMT/, "UTC"),
    };
  } catch {
    return { abbreviation: "", offset: "" };
  }
}

function buildTimezoneOption(
  entry: TimezoneEntry,
  date = new Date(),
): TimezoneOption {
  const { abbreviation, offset } =
    entry.value === "UTC"
      ? { abbreviation: "", offset: "" }
      : getTimezoneDisplayParts(entry.value, date);
  const label = [timezoneTitle(entry), abbreviation, offset].filter(Boolean).join(" · ");

  return {
    value: entry.value,
    label,
    searchText: [
      entry.value,
      entry.name,
      entry.region,
      abbreviation,
      offset,
      label,
      ...(TIMEZONE_SEARCH_ALIASES[entry.value] ?? []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

/** The zones to pick from, the account's `current` one always among them. */
export function getTimezonePickerGroups(
  current: string,
  date = new Date(),
): [string, TimezoneOption[]][] {
  return Object.entries(timezoneGroupsFor(current)).map(([groupName, entries]) => [
    groupName,
    entries.map((entry) => buildTimezoneOption(entry, date)),
  ]);
}

export function getTimezonePickerLabel(
  timezone: string,
  date = new Date(),
): string {
  return buildTimezoneOption(timezoneEntry(timezone), date).label;
}

export const WORKING_DAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

export type PaletteView =
  | "main"
  | "general"
  | "appearance"
  | "time-region"
  | "timezone"
  | "notifications"
  | "privacy"
  | "calendar"
  | "calendar-defaults"
  | "special"
  | "riftbound"
  | "account"
  | "security"
  | "passkeys"
  | "calendars"
  | "calendar-create"
  | "calendar-edit"
  | "categories"
  | "category-create"
  | "category-edit"
  | "trash"
  | "subscriptions"
  | "subscriptions-add-feed"
  | "subscriptions-holidays"
  | "subscriptions-import-ics"
  | "subscriptions-edit"
  | "event-editor"
  | "invites"
  | "mail-writing"
  | "mail-signatures"
  | "mail-templates"
  | "mail-reading"
  | "mail-trusted-senders"
  | "mail-senders"
  | "mail-rules"
  | "mail-auto-reply"
  | "mail-masked-addresses"
  | "lists"
  | "lists-sharing";
