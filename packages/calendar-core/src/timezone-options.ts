import { getDeviceTimezone } from "./timezone";

export type TimezoneEntry = {
  value: string;
  name: string;
  region?: string;
};

/** The time zones both settings pages list. */
const TIMEZONE_GROUPS: Record<string, TimezoneEntry[]> = {
  Popular: [
    { value: "UTC", name: "Coordinated Universal Time", region: "UTC" },
    {
      value: "Europe/Amsterdam",
      name: "Amsterdam",
      region: "Central European Time",
    },
    { value: "Europe/London", name: "London", region: "UK" },
    {
      value: "America/New_York",
      name: "New York",
      region: "Eastern Time",
    },
    {
      value: "America/Chicago",
      name: "Chicago",
      region: "Central Time",
    },
    {
      value: "America/Denver",
      name: "Denver",
      region: "Mountain Time",
    },
    {
      value: "America/Los_Angeles",
      name: "Los Angeles",
      region: "Pacific Time",
    },
    { value: "Asia/Tokyo", name: "Tokyo", region: "Japan" },
    { value: "Asia/Singapore", name: "Singapore" },
    { value: "Australia/Sydney", name: "Sydney" },
  ],
  Americas: [
    { value: "America/Anchorage", name: "Anchorage", region: "Alaska" },
    { value: "America/Phoenix", name: "Phoenix", region: "Arizona" },
    { value: "America/Toronto", name: "Toronto" },
    { value: "America/Vancouver", name: "Vancouver" },
    { value: "America/Mexico_City", name: "Mexico City" },
    { value: "America/Bogota", name: "Bogotá" },
    { value: "America/Lima", name: "Lima" },
    { value: "America/Caracas", name: "Caracas" },
    { value: "America/Santiago", name: "Santiago" },
    { value: "America/Sao_Paulo", name: "São Paulo" },
    { value: "America/Montevideo", name: "Montevideo" },
    {
      value: "America/Argentina/Buenos_Aires",
      name: "Buenos Aires",
    },
    { value: "America/Havana", name: "Havana" },
    { value: "America/Guatemala", name: "Guatemala City" },
    { value: "Pacific/Honolulu", name: "Honolulu", region: "Hawaii" },
  ],
  "Europe & Africa": [
    { value: "Europe/Dublin", name: "Dublin" },
    { value: "Europe/Lisbon", name: "Lisbon" },
    { value: "Europe/Paris", name: "Paris" },
    { value: "Europe/Brussels", name: "Brussels" },
    { value: "Europe/Berlin", name: "Berlin" },
    { value: "Europe/Rome", name: "Rome" },
    { value: "Europe/Madrid", name: "Madrid" },
    { value: "Europe/Vienna", name: "Vienna" },
    { value: "Europe/Zurich", name: "Zurich" },
    { value: "Europe/Stockholm", name: "Stockholm" },
    { value: "Europe/Oslo", name: "Oslo" },
    { value: "Europe/Copenhagen", name: "Copenhagen" },
    { value: "Europe/Helsinki", name: "Helsinki" },
    { value: "Europe/Warsaw", name: "Warsaw" },
    { value: "Europe/Prague", name: "Prague" },
    { value: "Europe/Athens", name: "Athens" },
    { value: "Europe/Bucharest", name: "Bucharest" },
    { value: "Europe/Istanbul", name: "Istanbul" },
    { value: "Europe/Moscow", name: "Moscow" },
    { value: "Africa/Cairo", name: "Cairo" },
    { value: "Africa/Johannesburg", name: "Johannesburg" },
    { value: "Africa/Lagos", name: "Lagos" },
    { value: "Africa/Nairobi", name: "Nairobi" },
  ],
  "Asia & Pacific": [
    { value: "Asia/Dubai", name: "Dubai" },
    { value: "Asia/Jerusalem", name: "Jerusalem" },
    { value: "Asia/Riyadh", name: "Riyadh" },
    { value: "Asia/Tehran", name: "Tehran" },
    { value: "Asia/Kolkata", name: "Mumbai", region: "India" },
    { value: "Asia/Karachi", name: "Karachi" },
    { value: "Asia/Dhaka", name: "Dhaka" },
    { value: "Asia/Bangkok", name: "Bangkok" },
    { value: "Asia/Jakarta", name: "Jakarta" },
    { value: "Asia/Hong_Kong", name: "Hong Kong" },
    { value: "Asia/Shanghai", name: "Shanghai" },
    { value: "Asia/Taipei", name: "Taipei" },
    { value: "Asia/Seoul", name: "Seoul" },
    { value: "Asia/Kuala_Lumpur", name: "Kuala Lumpur" },
    { value: "Asia/Manila", name: "Manila" },
    { value: "Australia/Perth", name: "Perth" },
    { value: "Australia/Adelaide", name: "Adelaide" },
    { value: "Australia/Brisbane", name: "Brisbane" },
    { value: "Australia/Melbourne", name: "Melbourne" },
    { value: "Pacific/Auckland", name: "Auckland" },
    { value: "Pacific/Fiji", name: "Fiji" },
  ],
};

const LISTED = new Map(Object.values(TIMEZONE_GROUPS).flat().map((entry) => [entry.value, entry]));

/** A zone as the list names it, or by its own city when it is not listed. */
export function timezoneEntry(value: string): TimezoneEntry {
  return LISTED.get(value) ?? { value, name: value.slice(value.lastIndexOf("/") + 1).replaceAll("_", " ") };
}

export function timezoneTitle({ name, region }: TimezoneEntry): string {
  return region ? `${region} (${name})` : name;
}

/** The listed zones, led by the account's and this device's own when the list lacks them. */
export function timezoneGroupsFor(current: string | undefined): Record<string, TimezoneEntry[]> {
  const device = getDeviceTimezone();
  const own = [...new Set([current ?? device, device])].filter((zone) => !LISTED.has(zone));
  return own.length > 0 ? { "Your time zone": own.map(timezoneEntry), ...TIMEZONE_GROUPS } : TIMEZONE_GROUPS;
}
