import { describe, expect, it } from "@jest/globals";
import {
  getSettingsHubItems,
  getSettingsMailItems,
  getSettingsNavItem,
  SETTINGS_HOME_PATH,
  settingsSectionPath,
} from "../settings-navigation";

describe("settings navigation catalog", () => {
  it("keeps the same hub order on both platforms, with App only on native", () => {
    expect(getSettingsHubItems("web").map((item) => item.id)).toEqual([
      "account",
      "appearance",
      "calendar",
      "mail",
      "time-region",
      "notifications",
      "security",
      "invites",
    ]);
    expect(getSettingsHubItems("native").map((item) => item.id)).toEqual([
      "account",
      "appearance",
      "calendar",
      "mail",
      "time-region",
      "notifications",
      "security",
      "invites",
      "app",
    ]);
  });

  it("ships message list settings on native alongside the shared mail sections", () => {
    expect(getSettingsMailItems("native").map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "mailboxes",
        "labels",
        "contacts",
        "composing",
        "templates",
        "signatures",
        "mail-display",
        "mail-list",
        "mail-senders",
        "mail-rules",
        "auto-reply",
        "masked-addresses",
      ]),
    );
    expect(getSettingsMailItems("web").map((item) => item.id)).toEqual([
      "mailboxes",
      "labels",
      "contacts",
      "composing",
      "templates",
      "signatures",
      "mail-display",
      "mail-list",
      "mail-senders",
      "mail-rules",
      "auto-reply",
      "masked-addresses",
    ]);
  });

  it("builds settings paths from section ids", () => {
    expect(settingsSectionPath()).toBe(SETTINGS_HOME_PATH);
    expect(settingsSectionPath("mail")).toBe("/settings/mail");
    expect(settingsSectionPath("mailboxes")).toBe("/settings/mailboxes");
    expect(getSettingsNavItem("security")?.label).toBe("Security");
  });
});
