import { describe, expect, it } from "@jest/globals";
import {
  buildUnifiedSettingsSearchItems,
  buildUnifiedSettingsSections,
  resolveInitialSettingsSection,
} from "../../components/settings/unified-settings-nav";

describe("unified settings navigation", () => {
  it("groups sections by Solace, Calendar, Mail, and optional Lists with live badges", () => {
    const withoutLists = buildUnifiedSettingsSections({
      calendarCount: 4,
      trashCount: 3,
      hasLists: false,
    });
    expect(withoutLists.map((section) => section.label)).toEqual([
      "Solace",
      "Calendar",
      "Mail",
    ]);
    expect(
      withoutLists[1]?.items.find((item) => item.id === "calendars")?.badge,
    ).toBe(4);
    expect(
      withoutLists[1]?.items.find((item) => item.id === "trash")?.badge,
    ).toBe(3);

    const withLists = buildUnifiedSettingsSections({ hasLists: true });
    expect(withLists.map((section) => section.label)).toEqual([
      "Solace",
      "Calendar",
      "Mail",
      "Lists",
    ]);
  });

  it("resolves section query aliases and exposes nested drill-downs in search", () => {
    expect(resolveInitialSettingsSection("security")).toBe("privacy");
    expect(resolveInitialSettingsSection("writing")).toBe("mail-writing");
    expect(resolveInitialSettingsSection("calendar-defaults")).toBe("calendar");
    expect(resolveInitialSettingsSection(null)).toBe("general");

    const sections = buildUnifiedSettingsSections({ hasLists: true });
    const searchIds = buildUnifiedSettingsSearchItems(sections).map(
      (item) => item.id,
    );
    expect(searchIds).toEqual(
      expect.arrayContaining([
        "passkeys",
        "timezone",
        "invites",
        "riftbound",
        "mail-signatures",
        "mail-templates",
      ]),
    );
  });
});
