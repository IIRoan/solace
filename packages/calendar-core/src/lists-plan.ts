import { listEventSeed, type ListIdea, type ListItemContent, type ListPlanned } from "./lists";
import { listSharePartner, type ListShareView } from "./lists-share";
import { isMailInvitationStagingCalendar } from "./mail-invitation-staging";
import { formatClockTimeRange, type TimeFormat } from "./time-format";
import { formatInUserTimezone, formatWallClockTime, pickerDateAndTimeToUtc, utcToPickerDate } from "./timezone";
import type { Calendar, CreateEventRequest } from "./types";
import * as z from "./zod";

/** A date idea's day as picked, in the account's time zone, with its times as "19:00". */
export type ListPlanDraft = { day: Date; start: string; end: string };

/** What the day picker opens on: the planned day, else this evening. */
export function listPlanDraft(planned: ListPlanned | undefined, timezone: string, now = new Date()): ListPlanDraft {
  if (!planned) return { day: utcToPickerDate(now, timezone), start: "19:00", end: "21:00" };
  const start = new Date(planned.start);
  return {
    day: utcToPickerDate(start, timezone),
    start: formatWallClockTime(start, timezone),
    end: formatWallClockTime(new Date(planned.end), timezone),
  };
}

/** The instants a draft names; an end at or before the start is on the next day. */
export function listPlanRange(draft: ListPlanDraft, timezone: string): { start: string; end: string } {
  const start = pickerDateAndTimeToUtc(draft.day, draft.start, timezone);
  const nextDay = new Date(draft.day.getFullYear(), draft.day.getMonth(), draft.day.getDate() + 1);
  const end = pickerDateAndTimeToUtc(draft.end > draft.start ? draft.day : nextDay, draft.end, timezone);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** "Sat, Dec 19" and "19:00 – 21:00" in the account's time zone and clock. */
export function listPlanLabel(planned: ListPlanned, timezone: string, timeFormat: TimeFormat) {
  const start = new Date(planned.start);
  return {
    day: formatInUserTimezone(start, timezone, "EEE, MMM d"),
    time: formatClockTimeRange(start, new Date(planned.end), timezone, timeFormat),
  };
}

/** True when a date sits on a list someone has joined, so its day goes in their calendar too. */
export function listDateShared(idea: Pick<ListIdea, "shareId">, share: ListShareView | null | undefined): boolean {
  return idea.shareId !== null && idea.shareId === share?.id && listSharePartner(share) !== null;
}

/** How planning a date is worded, naming both calendars when it is shared. */
export function listPlanWording(shared: boolean) {
  return shared
    ? {
        hint: "Adding it puts it in both your calendars as an event.",
        plannedHint: "In both your calendars. Changes here move both events.",
        add: "Add to both calendars",
        remove: "Remove from both calendars",
        placeholder: "Add to both calendars",
        opens: "Opens its event; the other calendar follows",
        pick: "Pick a day for both calendars",
        change: "Change the day in both calendars",
        added: "Added to both your calendars",
        moved: "Moved in both your calendars",
        removed: "Removed from both your calendars",
      }
    : {
        hint: "Adding it puts it in your calendar as an event.",
        plannedHint: "In your calendar. Changes here move the event.",
        add: "Add to calendar",
        remove: "Remove from calendar",
        placeholder: "Add a day",
        opens: "Opens its event in your calendar",
        pick: "Pick a day for your calendar",
        change: "Change the day in your calendar",
        added: "Added to your calendar",
        moved: "Moved in your calendar",
        removed: "Removed from your calendar",
      };
}

/** The calendar a planned date goes in: the account's default, else its first own calendar. */
export function listPlanCalendarId(calendars: readonly Calendar[], defaultCalendarId: string | null | undefined): string | null {
  const own = calendars.filter(
    (calendar) => calendar.kind === "owned" && !calendar.isSyncOnly && !isMailInvitationStagingCalendar(calendar),
  );
  const chosen = own.find((calendar) => calendar.id === defaultCalendarId) ?? own.find((calendar) => calendar.isDefault) ?? own[0];
  return chosen?.id ?? null;
}

/** The event a planned date puts in the calendar: the idea's title and place at the picked time. */
export function listPlanEvent(
  content: ListItemContent,
  range: { start: string; end: string },
  calendarId: string,
  timezone: string,
): CreateEventRequest {
  return { ...listEventSeed(content), ...range, timezone, calendarId };
}

/** The dates this account's calendar holds its own event for, by planning id, at the day each was last set to. */
export const listDateEventsSchema = z
  .record(z.string().regex(/^[0-9a-f]{32}$/), z.object({ start: z.string().datetime(), end: z.string().datetime() }))
  .refine((held) => Object.keys(held).length <= 1000, "Too many planned dates");
export type ListDateEvents = z.infer<typeof listDateEventsSchema>;

type ListDateRange = { start: string; end: string };

/** What this account's calendar must make, move and remove so its events match the board's planned dates; a date it no longer finds is removed only once every idea opened, so one this device cannot read is never taken for a removed one, and `cleared` names a date just cleared here. */
export function listDateEventChanges(ideas: readonly Pick<ListIdea, "content">[], held: ListDateEvents, cleared?: string) {
  const add: { plan: string; content: ListItemContent; range: ListDateRange }[] = [];
  const move: { plan: string; range: ListDateRange }[] = [];
  const planned = new Set<string>();
  for (const { content } of ideas) {
    const day = content?.planned;
    if (!content || !day?.id || planned.has(day.id)) continue;
    planned.add(day.id);
    const range = { start: day.start, end: day.end };
    const was = held[day.id];
    if (!was) add.push({ plan: day.id, content, range });
    else if (was.start !== range.start || was.end !== range.end) move.push({ plan: day.id, range });
  }
  const gone = Object.keys(held).filter((plan) => !planned.has(plan));
  const opened = ideas.every((idea) => idea.content);
  const remove = gone.filter((plan) => opened || plan === cleared);
  return { add, move, remove };
}

/** A date's content with its day as the calendar holds it, or without one. */
export function withListPlanned(content: ListItemContent, planned: ListPlanned | null): ListItemContent {
  const { planned: _previous, ...rest } = content;
  return planned ? { ...rest, planned } : rest;
}
