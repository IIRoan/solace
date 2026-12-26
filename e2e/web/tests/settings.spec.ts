import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { readFixture } from "../support/fixture";
import { openSettingsPage, signIn, waitForWorkspace } from "../support/session";

async function openCalendarDefaults(page: Page) {
  return openSettingsPage(page, /^Calendar$/);
}

/** Working days and the shortcuts switch are sealed preferences, so a reload proves the encrypted settings round trip. */
async function toggleAcrossReload(
  page: Page,
  control: (panel: Locator) => Locator,
  attribute: "aria-pressed" | "aria-checked",
  expected: "true" | "false",
) {
  const toggle = control(await openCalendarDefaults(page));
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.request().method() === "PUT" && response.ok(),
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute(attribute, expected);
  await saved;
  await page.reload();
  await waitForWorkspace(page);
  const panel = await openCalendarDefaults(page);
  await expect(control(panel)).toHaveAttribute(attribute, expected);
  await page.keyboard.press("Escape");
  // Shortcuts ignore keys pressed inside a dialog, so the next key waits for the palette to close.
  await expect(panel).toBeHidden();
}

async function toggleDisplayPreferences(page: Page, dialog: Locator, expected: "true" | "false") {
  for (const name of [/^Show week numbers/, /^Compact view/]) {
    const control = dialog.getByRole("switch", { name });
    const saved = page.waitForResponse(
      (response) => response.url().endsWith("/api/settings") && response.request().method() === "PUT" && response.ok(),
    );
    await control.click();
    await saved;
    await expect(control).toHaveAttribute("aria-checked", expected);
  }
}

const saturday = (panel: Locator) => panel.getByRole("button", { name: "Saturday" });
const shortcutsSwitch = (panel: Locator) => panel.getByRole("switch", { name: /^Keyboard shortcuts/ });

test("settings persist sealed across a reload; the shortcuts switch turns single keys off", async ({ page }) => {
  const { email, password } = readFixture();
  await signIn(page, email, password);
  const general = await openSettingsPage(page, /^General$/);
  await expect(general).toHaveAttribute("data-variant", "fullscreen");
  const search = general.getByRole("combobox", { name: "Search settings" });
  const selected = general.getByRole("option", { selected: true });
  await search.focus();
  await search.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(/^Notifications/);
  const activeId = await search.getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();
  await expect(selected).toHaveAttribute("id", activeId ?? "");
  await search.press("ArrowUp");
  await expect(selected).toHaveAccessibleName("General");
  await search.fill("notifications");
  await expect(selected).toHaveAccessibleName(/^Notifications/);
  await general.getByRole("button").filter({ hasText: email }).click();
  await expect(search).toHaveValue("");
  await expect(selected).toHaveAccessibleName("General");
  await search.fill("notifications");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("week numbers");
  await expect(selected).toHaveAccessibleName("General");
  await search.press("Enter");
  await expect(general.getByRole("region", { name: "Details" })).toBeFocused();
  for (const name of ["Dark", "Light", "System"]) {
    const option = general.getByRole("radio", { name, exact: true });
    await general.getByText(name, { exact: true }).click();
    await expect(option).toBeChecked();
  }
  await toggleDisplayPreferences(page, general, "true");
  const desktop = page.viewportSize();
  await search.fill("");
  await general.getByRole("option", { name: "Categories" }).click();
  await general.getByText("Create New Category", { exact: true }).click();
  const draft = page.getByRole("textbox", { name: "Category name" });
  await draft.fill("Unsaved category");
  await draft.press("Escape");
  await expect(draft).toHaveValue("Unsaved category");
  for (const width of [1023, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("combobox", { name: "Search settings" })).toHaveCount(width === 1023 ? 0 : 1);
    await expect(draft).toHaveValue("Unsaved category");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await waitForWorkspace(page);
  const mobileList = await openSettingsPage(page, /^General$/);
  const mobileGeneral = page.getByRole("dialog", { name: "General", exact: true });
  for (const name of [/^Show week numbers/, /^Compact view/]) {
    await expect(mobileGeneral.getByRole("switch", { name })).toHaveAttribute("aria-checked", "true");
  }
  const zone = mobileGeneral.getByRole("button", { name: /^Time zone/ });
  await expect(zone.getByText("Time zone", { exact: true })).toBeVisible();
  const panel = mobileGeneral.locator('[data-slot="palette-body"]');
  await expect.poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await expectNoSeriousViolations(page, "settings-mobile-appearance");
  await toggleDisplayPreferences(page, mobileGeneral, "false");
  await mobileGeneral.getByRole("button", { name: "Back to Settings", exact: true }).click();
  await mobileList.getByRole("button", { name: "Calendar", exact: true }).click();
  await expect(mobileList).toBeHidden();
  if (desktop) await page.setViewportSize(desktop);
  await openCalendarDefaults(page);
  await expectNoSeriousViolations(page, "settings-calendar-defaults");
  await page.keyboard.press("Escape");

  await toggleAcrossReload(page, saturday, "aria-pressed", "true");
  await toggleAcrossReload(page, saturday, "aria-pressed", "false");

  const viewButton = (name: string) => page.getByRole("button", { name, exact: true });

  await toggleAcrossReload(page, shortcutsSwitch, "aria-checked", "false");
  await page.keyboard.press("m");
  await expect(viewButton("Week")).toHaveAttribute("aria-pressed", "true");

  await toggleAcrossReload(page, shortcutsSwitch, "aria-checked", "true");
  await page.keyboard.press("m");
  await expect(viewButton("Month")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("w");
  await expect(viewButton("Week")).toHaveAttribute("aria-pressed", "true");
});

test("a mailbox the server cannot take keeps its form open with the typed name and the reason", async ({ page }) => {
  const { email, password } = readFixture();
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  const settings = page.getByRole("dialog", { name: "Mail settings" });
  await settings.getByRole("option", { name: /^Mailboxes/ }).click();
  await settings.getByRole("button", { name: "New mailbox" }).click();
  const name = settings.getByRole("textbox", { name: "Mailbox name" });
  const long = "Playwright mailbox ".repeat(20).trim();
  await name.fill(long);
  await settings.getByRole("button", { name: "Create", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText("characters or fewer");
  await expect(name).toHaveValue(long);
});
