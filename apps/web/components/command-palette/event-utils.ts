import { isBefore } from "date-fns";
import {
  pickerDateAndTimeToUtc,
  pickerDateToAllDayUtcRange,
  resolveTimezone,
} from "@workspace/calendar-core";
export const validateEventForm = (
  eventTitle: string,
  eventCalendarId: string,
  eventStartDate: Date,
  eventEndDate: Date,
  eventAllDay: boolean,
  eventStartTime: string,
  eventEndTime: string,
  timezone?: string,
) => {
  if (!eventTitle.trim()) return "Add a title to save this event.";
  if (!eventCalendarId) return "Choose a calendar to save this event.";

  const resolvedTimezone = resolveTimezone(timezone);
  let start: Date;
  let end: Date;

  if (!eventAllDay) {
    start = pickerDateAndTimeToUtc(
      eventStartDate,
      eventStartTime,
      resolvedTimezone,
    );
    end = pickerDateAndTimeToUtc(eventEndDate, eventEndTime, resolvedTimezone);
  } else {
    ({ start, end } = pickerDateToAllDayUtcRange(
      eventStartDate,
      eventEndDate,
      resolvedTimezone,
    ));
  }

  if (isBefore(end, start)) {
    return "End date cannot be before start date";
  }

  return null;
};
