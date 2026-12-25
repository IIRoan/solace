import { describe, expect, it } from "@jest/globals";
import type {
  CalendarEvent,
  EventNotification,
} from "@workspace/ui/components/calendar";

import {
  buildEventEditorEncryptionPreview,
  describeEventSaveError,
  formatReminderMinutes,
  getEnabledEmailReminderMinutes,
  getRecurringRuleSummary,
  isRecurringEventDeleteCandidate,
} from "@/lib/event-editor-view-model";
import type { RecurrenceRule } from "@workspace/calendar-core";

const reminderNotifications: Array<
  Pick<EventNotification, "isEnabled" | "minutesBefore" | "notificationType">
> = [
  {
    isEnabled: true,
    minutesBefore: 60,
    notificationType: "email",
  },
  {
    isEnabled: false,
    minutesBefore: 15,
    notificationType: "email",
  },
  {
    isEnabled: true,
    minutesBefore: 5,
    notificationType: "email",
  },
];

const recurringSeriesRule: RecurrenceRule = {
  byWeekDay: [1, 3, 5],
  count: 10,
  frequency: "weekly",
  interval: 2,
};

const monthlyUntilRule: RecurrenceRule = {
  frequency: "monthly",
  interval: 1,
  until: new Date("2026-05-01T00:00:00.000Z"),
};

type RecurringDeleteCandidate = Pick<
  CalendarEvent,
  "id" | "isRecurringInstance" | "parentEventId" | "recurrence"
>;

describe("event-editor-view-model", () => {
  it("derives the correct encryption preview states", () => {
    expect(
      buildEventEditorEncryptionPreview({
        hasActiveEncryptionSession: false,
      }),
    ).toEqual({ encryptionState: "plaintext" });

    expect(
      buildEventEditorEncryptionPreview({
        hasActiveEncryptionSession: true,
      }),
    ).toEqual({ encryptionState: "encrypted" });
  });

  it("formats reminders and enabled reminder lists consistently", () => {
    expect(formatReminderMinutes(30)).toBe("30 min");
    expect(formatReminderMinutes(120)).toBe("2 hours");
    expect(formatReminderMinutes(2880)).toBe("2 days");
    expect(formatReminderMinutes(20160)).toBe("2 weeks");

    expect(getEnabledEmailReminderMinutes(reminderNotifications)).toEqual([
      5, 60,
    ]);
  });

  it("summarizes recurrence and recurring delete eligibility", () => {
    expect(getRecurringRuleSummary(recurringSeriesRule)).toBe(
      "Every 2 weeks on Mon, Wed, Fri, 10 times",
    );

    expect(getRecurringRuleSummary(monthlyUntilRule)).toBe(
      "Monthly, until May 1, 2026",
    );

    expect(
      isRecurringEventDeleteCandidate({
        id: "parent_2026-04-24",
        recurrence: null,
      } as RecurringDeleteCandidate),
    ).toBe(true);
    expect(
      isRecurringEventDeleteCandidate({
        id: "event-1",
        recurrence: null,
      } as RecurringDeleteCandidate),
    ).toBe(false);
  });
});

describe("describeEventSaveError", () => {
  it.each([
    [
      0,
      undefined,
      "Network error - please check your connection and try again",
    ],
    [
      400,
      "DUPLICATE_REMINDERS",
      "Cannot have multiple notifications for the same time. Please remove duplicate notification times.",
    ],
    [403, "FORBIDDEN", "You don't have permission to save this event"],
    [404, "EVENT_NOT_FOUND", "This event is no longer available."],
    [500, "INTERNAL", "Server error - please try again later"],
    [409, "CONFLICT", "Failed to save event"],
  ])("explains a %i with code %s", (statusCode, code, expected) => {
    expect(
      describeEventSaveError({
        error: "Refused",
        message: "x",
        statusCode,
        code,
      }),
    ).toBe(expected);
  });

  it.each([
    ["a refused field", { field: "end" }, "Invalid event data - please check all fields"],
    ["a deleted calendar", undefined, "Something this belongs to was just deleted."],
  ])("explains %s", (_label, details, expected) => {
    expect(
      describeEventSaveError({
        error: "Validation Error",
        message: "Something this belongs to was just deleted.",
        statusCode: 400,
        code: "VALIDATION",
        details,
      }),
    ).toBe(expected);
  });

  it("falls back for an error that is not the API's", () => {
    expect(describeEventSaveError(new Error("Network"))).toBe(
      "Failed to save event",
    );
  });
});
