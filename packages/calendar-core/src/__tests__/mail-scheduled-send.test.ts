import { describe, expect, it } from "@jest/globals";
import {
  assertMailSendHold,
  firstScheduledSendTime,
  isMailSendHeld,
  formatScheduledSendShortTime,
  getScheduledSendPresets,
  parseScheduledSendInput,
  resolveMailSendHold,
  scheduledSendKeyword,
  scheduledSendLatest,
  suggestScheduledSendTime,
  scheduledSendZoneNotice,
} from "../mail-scheduled-send";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const policy = { maxDelayedSendSeconds: 30 * 86_400 };
const zone = "Europe/Amsterdam";

describe("the picker's starting time", () => {
  const start = (now: string, timezone = zone) => {
    const { day, time } = firstScheduledSendTime(Date.parse(now), timezone);
    return [day.getDate(), time.getHours(), time.getMinutes()];
  };

  it("is the next whole hour in the user's zone, on the next day near midnight", () => {
    expect(start("2026-12-25T10:45:00Z")).toEqual([25, 12, 0]);
    expect(start("2026-12-25T22:30:00Z")).toEqual([26, 0, 0]);
  });

  it("skips an hour that starts too soon to be scheduled", () => {
    expect(start("2026-12-25T10:59:00Z")).toEqual([25, 13, 0]);
  });

  const offered = (now: string, day: Date, external: boolean, timezone = zone) => {
    const at = Date.parse(now);
    const time = suggestScheduledSendTime(day, firstScheduledSendTime(at, timezone).time, scheduledSendLatest(at, policy, external), timezone);
    return [time.getHours(), time.getMinutes()];
  };

  it("stays within the limit on the last day that can be picked", () => {
    expect(offered("2026-12-25T10:45:00Z", new Date(2026, 11, 26), false)).toEqual([12, 0]);
    expect(offered("2026-12-25T10:45:00Z", new Date(2026, 11, 26), true)).toEqual([11, 0]);
    expect(offered("2026-12-25T10:45:00Z", new Date(2027, 0, 1), false)).toEqual([11, 0]);
    expect(offered("2026-12-25T18:40:00Z", new Date(2026, 11, 27), true, "Asia/Kolkata")).toEqual([0, 0]);
  });
});

describe("scheduled send presets", () => {
  it("builds wall-clock presets across the October DST change", () => {
    const saturday = new Date("2026-10-24T18:00:00Z");
    expect(getScheduledSendPresets(saturday, zone, saturday.getTime() + 7 * DAY)).toEqual([
      { label: "Tomorrow morning", sendAt: "2026-10-25T07:00:00Z" },
      { label: "Tomorrow afternoon", sendAt: "2026-10-25T12:00:00Z" },
      { label: "Monday morning", sendAt: "2026-10-26T07:00:00Z" },
    ]);
  });

  it("omits Monday when it is tomorrow and drops presets past the cap", () => {
    const sunday = new Date("2026-11-15T20:00:00Z");
    expect(getScheduledSendPresets(sunday, zone, sunday.getTime() + 13 * HOUR).map((preset) => preset.label)).toEqual([
      "Tomorrow morning",
    ]);
  });

  it("parses a custom day and time in the user's zone", () => {
    expect(parseScheduledSendInput("2026-07-01", "09:30", zone)).toBe("2026-07-01T07:30:00Z");
    expect(parseScheduledSendInput("2026-07-01", "25:00", zone)).toBeNull();
    expect(parseScheduledSendInput("01-07-2026", "09:30", zone)).toBeNull();
  });

  it("names the zone its times are in", () => {
    expect(scheduledSendZoneNotice("UTC")).toBe("Times are in UTC.");
    expect(scheduledSendZoneNotice("America/New_York")).toBe("Times are in America/New York.");
  });
});

describe("send hold caps", () => {
  const now = Date.parse("2026-11-15T10:00:00Z");

  it("caps sealed holds at 7 days, external at 24 hours and both at the server maximum", () => {
    expect(scheduledSendLatest(now, policy, false)).toBe(now + 7 * DAY);
    expect(scheduledSendLatest(now, policy, true)).toBe(now + DAY);
    expect(scheduledSendLatest(now, { maxDelayedSendSeconds: 3600 }, false)).toBe(now + HOUR);
  });

  it("resolves an undo window, a schedule and the refusals", () => {
    const base = { undoSendSeconds: 5, policy, hasExternalRecipients: false, now };
    expect(resolveMailSendHold(base)).toEqual({ hold: { forSeconds: 5 } });
    expect(resolveMailSendHold({ ...base, undoSendSeconds: 0 })).toEqual({});
    expect(resolveMailSendHold({ ...base, sendAt: "2026-11-20T10:00:00Z" })).toEqual({ hold: { until: "2026-11-20T10:00:00Z" } });
    expect(resolveMailSendHold({ ...base, sendAt: "2026-11-15T10:01:00Z" }).error).toMatch("2 minutes");
    expect(resolveMailSendHold({ ...base, sendAt: "2026-11-23T10:00:00Z" }).error).toMatch("7 days");
    expect(resolveMailSendHold({ ...base, hasExternalRecipients: true, sendAt: "2026-11-17T10:00:00Z" }).error).toMatch("24 hours");
    expect(resolveMailSendHold({ ...base, sendAt: "tomorrow" }).error).toBe("Invalid send time.");
    expect(resolveMailSendHold({ ...base, sendAt: "2026-11-15T09:00:00Z", unanswered: true })).toEqual({ hold: { until: "2026-11-15T09:00:00Z" } });
  });

  it("sends immediately without a schedule when the server has no delayed sending", () => {
    const base = { undoSendSeconds: 5, policy: { maxDelayedSendSeconds: 0 }, hasExternalRecipients: false, now };
    expect(resolveMailSendHold(base)).toEqual({});
    expect(resolveMailSendHold({ ...base, sendAt: "2026-11-16T10:00:00Z" }).error).toBeDefined();
  });

  it("tells a message that still waits from one whose time has come", () => {
    expect(isMailSendHeld({ until: "2026-11-15T10:05:00Z" }, now)).toBe(true);
    expect(isMailSendHeld({ until: "2026-11-15T09:00:00Z" }, now)).toBe(false);
    expect(isMailSendHeld({ forSeconds: 5 }, now)).toBe(true);
    expect(isMailSendHeld(undefined, now)).toBe(false);
  });

  it("refuses a plaintext hold past 24 hours", () => {
    const sealed = { blobId: "b", size: 1 };
    expect(() => assertMailSendHold({ hold: { until: "2026-11-17T10:00:00Z" }, sentCopyCiphertext: sealed }, now)).toThrow("Invalid send time.");
    expect(() => assertMailSendHold({ hold: { until: "2026-11-17T10:00:00Z" }, sentCopyCiphertext: null }, now)).not.toThrow();
    expect(() => assertMailSendHold({ hold: { forSeconds: 30 }, sentCopyCiphertext: sealed }, now)).not.toThrow();
  });

  it("keys the copy by the submission token", () => {
    expect(scheduledSendKeyword("a".repeat(32))).toBe(`$solace-scheduled-${"a".repeat(32)}`);
    expect(() => scheduledSendKeyword("nope")).toThrow();
  });
});

describe("formatScheduledSendShortTime", () => {
  it("names the day and clock time in the account's zone and format, without the year", () => {
    const sendAt = "2026-11-27T12:00:00Z";
    expect(formatScheduledSendShortTime(sendAt, zone, "24h")).toBe("Nov 27, 13:00");
    expect(formatScheduledSendShortTime(sendAt, zone, "12h")).toBe("Nov 27, 1:00 PM");
    expect(formatScheduledSendShortTime("2026-11-27T23:30:00Z", zone, "24h")).toBe("Nov 28, 00:30");
  });
});
