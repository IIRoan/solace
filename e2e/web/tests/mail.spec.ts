import { expect, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { API_URL, readFixture } from "../support/fixture";
import { signIn } from "../support/session";

test("send encrypted mail to self, then receive and decrypt it", async ({
  page,
}) => {
  const { email, password } = readFixture();
  await signIn(page, email, password, "/mail");
  await expect(
    page.getByRole("heading", { name: "Inbox", level: 1 }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  const settings = page.getByRole("dialog", { name: "Mail settings" });
  await expect(settings).toHaveAttribute("data-variant", "fullscreen");
  await settings.getByRole("option", { name: "Writing" }).click();
  await settings.getByRole("button", { name: /^Signatures/ }).click();
  await expect(settings.getByRole("button", { name: /^New signature/ })).toBeVisible();
  await settings.getByRole("button", { name: "Mail", exact: true }).click();
  await expect(settings).toBeHidden();

  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  await settings.getByRole("option", { name: "Writing" }).click();
  await settings.getByRole("button", { name: /^Signatures/ }).click();
  await settings.getByRole("button", { name: "Back to Writing" }).click();
  await expect(settings.getByRole("heading", { name: "Writing", exact: true })).toBeVisible();
  await expectNoSeriousViolations(page, "mail-mobile-writing");
  await settings.getByRole("button", { name: "Back to Settings" }).click();
  await settings.getByRole("button", { name: "Mail", exact: true }).click();
  await expect(settings).toBeHidden();
  if (desktop) await page.setViewportSize(desktop);

  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  await expectNoSeriousViolations(page, "mail-compose");
  await compose.getByRole("combobox", { name: "To" }).fill(email);
  await compose.getByRole("combobox", { name: "To" }).press("Enter");
  await compose
    .getByRole("textbox", { name: "Subject" })
    .fill("Playwright message");
  await compose
    .getByRole("textbox", { name: "Message body" })
    .fill("Playwright body text");
  await compose.getByRole("button", { name: "Send", exact: true }).click();
  await expect(compose).toBeHidden();

  const row = page
    .getByRole("main")
    .getByRole("button", { name: /Playwright message/ })
    .first();
  await expect(async () => {
    await page.getByRole("button", { name: "Filter and actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh" }).click();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoSeriousViolations(page, `mail-inbox-${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });

  await row.click();
  await expect(
    page.getByRole("heading", { name: /^Playwright message/, level: 2 }),
  ).toBeVisible();
  await expect(
    page
      .frameLocator('iframe[title="Email body"]')
      .getByText("Playwright body text"),
  ).toBeVisible();
  await expectNoSeriousViolations(page, "mail-reader");
  const headers = {
    "x-solace-encryption-version": "2",
    "x-solace-account-key-version": "2",
  };
  const bootstrap = await page.request.get(`${API_URL}/api/e2ee/bootstrap`, {
    headers,
  });
  expect(bootstrap.ok()).toBe(true);
  expect((await bootstrap.json()).passwordEnvelope.keyVersion).toBe(2);
  const backup = await page.request.get(
    `${API_URL}/api/mail/account/vault-backup`,
    { headers },
  );
  expect(backup.ok()).toBe(true);
  const { vaultVersion, wrapAlgorithm } = await backup.json();
  expect(vaultVersion).toBe(3);
  expect(wrapAlgorithm).toBe("e2ee-account-key-v2");

  // A fresh load of a mail link opens its message, as Calendar's "Open mail" relies on.
  await expect(page).toHaveURL(/[?&]msg=/);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: /^Playwright message/, level: 2 }),
  ).toBeVisible();

  const saved = page.waitForResponse((response) =>
    response.request().postData()?.includes('"keywords/$seen":null') === true,
  );
  await page.getByRole("button", { name: "Mark as unread", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page.goto("/mail");
  await expect(row).toHaveAccessibleName(/Playwright message.*Unread/);
});
