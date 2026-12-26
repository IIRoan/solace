import { describe, expect, it } from "@jest/globals";

import {
  extractLinkedCalendarEventId,
  extractReminderLeadMinutes,
  isSolaceEventInvitationEmail,
  isSolaceEventReminderEmail,
} from "../calendar-event-link";

describe("calendar-event-link", () => {
  it("extracts event ids from reminder bodies and links", () => {
    expect(
      extractLinkedCalendarEventId({
        subject: "Encrypted event in 15 minutes",
        bodies: [
          "Event ID: cmpvub2pu0015tu98rvydw8is",
          "Open event: https://solace.onl/calendar?eventId=cmpvub2pu0015tu98rvydw8is",
        ],
      }),
    ).toBe("cmpvub2pu0015tu98rvydw8is");
  });

  it("detects Solace reminder emails", () => {
    const source = {
      subject: "Encrypted event in 15 minutes",
      bodies: [
        "Encrypted event",
        "Event ID: event-1",
        "Open event: https://solace.onl/calendar?eventId=event-1",
      ],
    };

    expect(isSolaceEventReminderEmail(source)).toBe(true);
    expect(extractReminderLeadMinutes(source)).toBe(15);
  });

  it("detects titled reminder emails", () => {
    const source = {
      subject: "Lunch with Sam in 15 minutes",
      bodies: [
        "Lunch with Sam",
        "Event ID: event-1",
        "Open event: https://solace.onl/calendar?eventId=event-1",
      ],
    };

    expect(isSolaceEventReminderEmail(source)).toBe(true);
    expect(extractReminderLeadMinutes(source)).toBe(15);
  });

  it.each([
    ["Your event is starting now", 0],
    ["Your event starts in 1 minute", 1],
    ["Your event starts in 1 hour", 60],
    ["Your event starts in 1h 30m", 90],
    ["Your event starts in 24 hours", 1440],
    ["Your event has started", null],
  ])("reads the lead of %j", (headline, minutes) => {
    const text = `${headline}\n\nYou have an event at 14:30. Open Solace to view the details.\n\nDetails:\nDate: Wednesday, Jul 15\nTime: 14:30\nDuration: 1h 15m\nEvent ID: event-1\n`;
    expect(extractReminderLeadMinutes({ subject: "Event reminder", bodies: [text] })).toBe(minutes);
  });

  it("does not classify Solace invitation emails as reminders", () => {
    const source = {
      subject: "Bob invited you to Planning sync",
      bodies: [
        "Bob invited you to Planning sync on Solace.",
        "Open event: https://solace.onl/calendar?eventId=organizer-event-1",
      ],
    };

    expect(isSolaceEventInvitationEmail(source)).toBe(true);
    expect(isSolaceEventReminderEmail(source)).toBe(false);
  });
});

it("keeps punctuation inside event ids without retrying every suffix", () => {
  const id = `event${")".repeat(100_000)}x`;
  const start = performance.now();
  expect(extractLinkedCalendarEventId({ bodies: [`?eventId=${id}`] })).toBe(id);
  expect(performance.now() - start).toBeLessThan(1_000);
  expect(extractLinkedCalendarEventId({ bodies: ["?eventId=event).,;]"] })).toBe("event");
});
