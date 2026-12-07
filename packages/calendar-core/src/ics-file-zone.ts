import { findIcsProperty, readIcsComponents } from "./ics-lines";

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** "YYYYMMDDTHHMMSS" of the nth (from the end when negative) such weekday of a month, at the given time. */
function nthWeekdayStamp(year: number, month: number, weekday: number, nth: number, time: string): string {
  const first = new Date(Date.UTC(year, nth > 0 ? month - 1 : month, nth > 0 ? 1 : 0));
  const toWeekday = nth > 0 ? (weekday - first.getUTCDay() + 7) % 7 : -((first.getUTCDay() - weekday + 7) % 7);
  first.setUTCDate(first.getUTCDate() + toWeekday + (nth > 0 ? nth - 1 : nth + 1) * 7);
  return `${first.toISOString().slice(0, 10).replace(/-/g, "")}${time}`;
}

/** When a part of a VTIMEZONE starts applying in a year; only the yearly rules zones are written with are read. */
function onsetIn(year: number, start: string, rule: string): string | null {
  if (!rule) return start;
  const part = (name: string) => rule.match(new RegExp(`(?:^|;)${name}=([^;]*)`, "i"))?.[1]?.toUpperCase() ?? "";
  const month = Number(part("BYMONTH") || start.slice(4, 6));
  const time = start.slice(8);
  const day = part("BYDAY").match(/^([+-]?[1-5])(SU|MO|TU|WE|TH|FR|SA)$/);
  if (part("FREQ") !== "YEARLY" || (part("BYDAY") && !day) || !(month >= 1 && month <= 12)) return null;
  const onset = day
    ? nthWeekdayStamp(year, month, WEEKDAYS.indexOf(day[2] ?? ""), Number(day[1]), time)
    : `${year}${String(month).padStart(2, "0")}${(part("BYMONTHDAY") || start.slice(6, 8)).padStart(2, "0")}${time}`;
  const until = part("UNTIL").slice(0, 15);
  return onset < start || (until && onset > until) ? null : onset;
}

/** The offset ("+05:30") a file's own VTIMEZONE gives this zone at a "YYYYMMDDTHHMMSS" wall time; null without one. */
export function icsFileZoneOffset(lines: readonly string[], tzid: string, wall: string): string | null {
  const zone = readIcsComponents(lines, "VTIMEZONE").find((component) => findIcsProperty(component, "TZID")?.value === tzid);
  if (!zone) return null;
  const year = Number(wall.slice(0, 4));
  let latest: { onset: string; offset: string } | null = null;
  for (const part of [...readIcsComponents(zone, "STANDARD"), ...readIcsComponents(zone, "DAYLIGHT")]) {
    const start = findIcsProperty(part, "DTSTART")?.value.match(/^\d{8}T\d{6}/)?.[0];
    const offset = findIcsProperty(part, "TZOFFSETTO")?.value.match(/^([+-]\d{2})(\d{2})/);
    if (!start || !offset) continue;
    const rule = findIcsProperty(part, "RRULE")?.value ?? "";
    for (const candidate of [year - 1, year]) {
      const onset = onsetIn(candidate, start, rule);
      if (onset && onset <= wall && (!latest || onset >= latest.onset)) latest = { onset, offset: `${offset[1]}:${offset[2]}` };
    }
  }
  return latest?.offset ?? null;
}
