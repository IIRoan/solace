import { describe, expect, it } from "@jest/globals";

import { getDeviceTimezone } from "../timezone";
import { timezoneGroupsFor, timezoneTitle } from "../timezone-options";

const zonesFor = (current?: string) => Object.values(timezoneGroupsFor(current)).flat().map(({ value }) => value);

describe("time zone options", () => {
  it("lists only zones Intl accepts, each once", () => {
    const zones = zonesFor("UTC");
    for (const timeZone of zones) {
      expect(() => new Intl.DateTimeFormat("en-US", { timeZone })).not.toThrow();
    }
    expect(new Set(zones).size).toBe(zones.length);
  });

  it.each(["Europe/Belgrade", "America/Halifax", "Asia/Calcutta", "Europe/Oslo", undefined])(
    "offers the account's %s and this device's zone",
    (current) => {
      const zones = zonesFor(current);
      expect(zones).toEqual(expect.arrayContaining([current ?? getDeviceTimezone(), getDeviceTimezone()]));
      expect(new Set(zones).size).toBe(zones.length);
    },
  );

  it("names an unlisted zone by its city", () => {
    const [entry] = timezoneGroupsFor("America/Argentina/Rio_Gallegos")["Your time zone"] ?? [];
    expect(entry && timezoneTitle(entry)).toBe("Rio Gallegos");
  });
});
