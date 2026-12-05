import { expect, test, type BrowserContext } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { API_URL, APP_URL, readFixture } from "../support/fixture";
import { openSettingsPage, signIn, signOut, waitForWorkspace } from "../support/session";

/** The loopback harness shares one socket address; proxy metadata gives this journey its own real auth budget. */
async function independentClient(context: BrowserContext) {
  await context.route(`${API_URL}/api/**`, (route) =>
    route.continue({
      headers: {
        ...route.request().headers(),
        "x-forwarded-for": "192.0.2.209",
      },
    }),
  );
}

test("a 256-bit recovery kit unlocks the existing account on a fresh browser", async ({
  page,
  browser,
}) => {
  const { inviteEmail, invitePassword } = readFixture();
  await independentClient(page.context());
  await signIn(page, inviteEmail, invitePassword);
  const eventTitle = "Playwright recovered event";
  await page.getByRole("button", { name: "New event" }).click();
  const editor = page.getByRole("complementary", { name: "Create event" });
  await editor.getByLabel("Event title").fill(eventTitle);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  const eventName = new RegExp(`^${eventTitle},`);
  await expect(
    page.getByRole("main").getByRole("button", { name: eventName }),
  ).toBeVisible();
  const settings = await openSettingsPage(page, /^Account/);
  await settings.getByRole("button", { name: /^Security/ }).click();
  const security = page.getByRole("dialog", { name: "Security", exact: true });
  await security.getByRole("button", { name: /^Recovery kit/ }).click();
  await security.getByLabel("Current password").fill(invitePassword);
  await security
    .getByRole("button", { name: "Create recovery kit", exact: true })
    .click();
  const shown = security.getByLabel("Recovery key", { exact: true });
  await expect(shown).toBeVisible();
  const recoveryKey = (await shown.textContent())?.trim() ?? "";
  expect(recoveryKey.startsWith("SR2-")).toBe(true);
  expect(recoveryKey.slice(4).replaceAll("-", "")).toHaveLength(58);
  await expectNoSeriousViolations(page, "security-recovery-kit");
  await security
    .getByRole("checkbox", { name: "I saved my recovery key" })
    .check();
  await security.getByRole("button", { name: "Done", exact: true }).click();
  await expect(shown).toBeHidden();
  await page.keyboard.press("Escape");
  await signOut(page);

  const fresh = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(fresh);
    const recovering = await fresh.newPage();
    await recovering.goto("/login?next=%2Fcalendar");
    await recovering
      .getByRole("button", { name: "Forgot password?", exact: true })
      .click();
    const dialog = recovering.getByRole("dialog", {
      name: "Reset your password",
    });
    const newPassword = "Solace-test-recovered-1";
    await dialog.getByLabel("Account email", { exact: true }).fill(inviteEmail);
    await dialog.getByLabel("Recovery key", { exact: true }).fill(recoveryKey);
    await dialog.getByLabel("New password", { exact: true }).fill(newPassword);
    await dialog
      .getByLabel("Confirm new password", { exact: true })
      .fill(newPassword);
    const reset = recovering.waitForResponse(
      (response) =>
        response.url() === `${API_URL}/api/auth/recovery/complete` &&
        response.request().method() === "POST",
      { timeout: 60_000 },
    );
    await dialog
      .getByRole("button", { name: "Reset password", exact: true })
      .click();
    expect((await reset).ok()).toBe(true);
    await recovering.waitForURL((url) => url.pathname === "/calendar", {
      timeout: 60_000,
    });
    await expect(dialog).toBeHidden();
    await waitForWorkspace(recovering);
    await expect(
      recovering.getByRole("main").getByRole("button", { name: eventName }),
    ).toBeVisible();
    await recovering.reload();
    await waitForWorkspace(recovering);
    await expect(
      recovering.getByRole("main").getByRole("button", { name: eventName }),
    ).toBeVisible();
  } finally {
    await fresh.close();
  }
});
