import { eventFormRequest } from "./event-form-options";
import { initialFields } from "./use-event-form-state";

it("names the zone its days were picked in, unless the rule names another", () => {
  const timezone = "Europe/Amsterdam";
  const rule = { frequency: "weekly" as const, interval: 1, byWeekDay: [1, 2, 3, 4, 5] };
  const sent = (recurrenceRule: typeof rule & { timezone?: string }) => {
    const fields = { ...initialFields({ timezone }), title: "Shift", allDay: true, recurrenceRule };
    return JSON.parse(eventFormRequest(fields, { calendarId: "calendar", timezone }).recurrence ?? "null");
  };
  expect(sent(rule)).toEqual({ ...rule, timezone });
  expect(sent({ ...rule, timezone: "UTC" })).toEqual({ ...rule, timezone: "UTC" });
});
