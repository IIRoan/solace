import { KIT_COMPACT_HOUR_HEIGHT } from "./calendar-kit-adapter";
import {
  resolveTimelineEventDensity,
  TIMELINE_MIN_EVENT_HEIGHT_PX,
  timelineDisplayMinutes,
  timelineEventHeight,
  timelineEventTitleLines,
  timelineMinEventMinutes,
  wideTimelineEventLayout,
} from "./timeline-event-content";

describe("resolveTimelineEventDensity", () => {
  it("stacks hour-long timed events so the title can use the block", () => {
    expect(resolveTimelineEventDensity({ durationMinutes: 60 })).toBe(
      "stacked",
    );
  });

  it("uses stacked density for 30-minute events at the kit hour height", () => {
    expect(resolveTimelineEventDensity({ durationMinutes: 30 })).toBe(
      "stacked",
    );
  });

  it("uses compact chips for short events", () => {
    expect(resolveTimelineEventDensity({ durationMinutes: 15 })).toBe(
      "compact",
    );
  });

  it("treats all-day events as compact header chips", () => {
    expect(
      resolveTimelineEventDensity({ durationMinutes: 1440, allDay: true }),
    ).toBe("compact");
  });
});

describe("timelineEventHeight", () => {
  it("maps 60 minutes to the kit hour height", () => {
    expect(timelineEventHeight(60, 72)).toBe(72);
    expect(timelineEventHeight(30, 72)).toBe(36);
  });
});

describe("timelineEventTitleLines", () => {
  it("keeps short chips to a single line", () => {
    expect(timelineEventTitleLines("compact", 15)).toBe(1);
    expect(timelineEventTitleLines("small", 20)).toBe(1);
  });

  it("lets a 45-minute event wrap instead of ellipsizing immediately", () => {
    expect(timelineEventTitleLines("stacked", 45)).toBeGreaterThanOrEqual(3);
  });
});

describe("wideTimelineEventLayout", () => {
  it("keeps half-hour blocks to the title alone", () => {
    expect(wideTimelineEventLayout(30)).toEqual({
      showTime: false,
      titleLines: 1,
    });
  });

  it("puts the start time under a one-line title for an hour", () => {
    expect(wideTimelineEventLayout(60)).toEqual({
      showTime: true,
      titleLines: 1,
    });
  });

  it("wraps the title in long blocks without growing forever", () => {
    expect(wideTimelineEventLayout(90)).toEqual({
      showTime: true,
      titleLines: 3,
    });
    expect(wideTimelineEventLayout(600).titleLines).toBe(4);
  });
});

describe("compact hours", () => {
  it("keeps an hour tall enough to tap and to show its title and start time", () => {
    expect(timelineEventHeight(60, KIT_COMPACT_HOUR_HEIGHT)).toBeGreaterThanOrEqual(44);
    expect(wideTimelineEventLayout(60, KIT_COMPACT_HOUR_HEIGHT)).toEqual({
      showTime: true,
      titleLines: 1,
    });
  });

  it("does not make short events smaller than in the regular view", () => {
    const minutes = timelineDisplayMinutes(15, KIT_COMPACT_HOUR_HEIGHT);
    expect(timelineEventHeight(minutes, KIT_COMPACT_HOUR_HEIGHT)).toBeGreaterThanOrEqual(
      TIMELINE_MIN_EVENT_HEIGHT_PX,
    );
  });
});

describe("timeline minimum event height", () => {
  it("lays out short events tall enough to tap", () => {
    const minutes = timelineMinEventMinutes(72);
    expect(timelineEventHeight(minutes, 72)).toBeGreaterThanOrEqual(
      TIMELINE_MIN_EVENT_HEIGHT_PX,
    );
  });

  it("pads a 5-minute event to the minimum but keeps longer events intact", () => {
    expect(timelineDisplayMinutes(5, 72)).toBe(timelineMinEventMinutes(72));
    expect(timelineDisplayMinutes(60, 72)).toBe(60);
  });

  it("gives a padded 5-minute event a readable stacked title", () => {
    const durationMinutes = timelineDisplayMinutes(5);
    const density = resolveTimelineEventDensity({ durationMinutes });
    expect(density).toBe("stacked");
    expect(
      timelineEventTitleLines(density, durationMinutes),
    ).toBeGreaterThanOrEqual(2);
  });
});
