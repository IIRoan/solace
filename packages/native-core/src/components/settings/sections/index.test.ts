import { SHARED_SETTINGS_SHEET_PAGES, settingsSheetPageTitle } from "./index";

jest.mock("./AccountSettingsContent", () => ({ AccountSettingsContent: "account" }));
jest.mock("./AppearanceSettingsContent", () => ({ AppearanceSettingsContent: "appearance" }));
jest.mock("./AppSettingsContent", () => ({ AppSettingsContent: "app" }));
jest.mock("./DeleteAccountContent", () => ({ DeleteAccountContent: "delete-account" }));
jest.mock("./InvitesSettingsContent", () => ({ InvitesSettingsContent: "invites" }));
jest.mock("./LicensesSettingsContent", () => ({ LicensesSettingsContent: "licenses" }));
jest.mock("./NotificationsSettingsContent", () => ({ NotificationsSettingsContent: "notifications" }));
jest.mock("./SecuritySettingsContent", () => ({ SecuritySettingsContent: "security" }));
jest.mock("./TimeRegionSettingsContent", () => ({ TimeRegionSettingsContent: "time-region" }));
jest.mock("./TimezoneSettingsContent", () => ({ TimezoneSettingsContent: "timezone" }));

it("gives the drawer a page for the Delete account row", () => {
  expect(SHARED_SETTINGS_SHEET_PAGES["delete-account"]).toBe("delete-account");
  expect(settingsSheetPageTitle("delete-account")).toBe("Delete account");
});
