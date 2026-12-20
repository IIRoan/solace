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

const saturday = (panel: Locator) => panel.getByRole("button", { name: "Saturday" });
const shortcutsSwitch = (panel: Locator) => panel.getByRole("switch", { name: /^Keyboard shortcuts/ });

test("settings persist sealed across a reload; the shortcuts switch turns single keys off", async ({ page }) => {
  const { email, password } = readFixture();
  await signIn(page, email, password);
  const general = await openSettingsPage(page, /^General$/);
  await expect(general).toHaveAttribute("data-variant", "fullscreen");
  for (const name of ["Dark", "Light", "System"]) {
    const option = general.getByRole("radio", { name, exact: true });
    await general.getByText(name, { exact: true }).click();
    await expect(option).toBeChecked();
  }
  for (const name of [/^Show week numbers/, /^Compact view/]) {
    const control = general.getByRole("switch", { name });
    const saved = page.waitForResponse(
      (response) => response.url().endsWith("/api/settings") && response.request().method() === "PUT" && response.ok(),
    );
    await control.click();
    await saved;
    await expect(control).toHaveAttribute("aria-checked", "true");
  }
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await waitForWorkspace(page);
  const mobileList = await openSettingsPage(page, /^General$/);
  const mobileGeneral = page.getByRole("dialog", { name: "General", exact: true });
  for (const name of [/^Show week numbers/, /^Compact view/]) {
    await expect(mobileGeneral.getByRole("switch", { name })).toHaveAttribute("aria-checked", "true");
  }
  await expectNoSeriousViolations(page, "settings-mobile-appearance");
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
