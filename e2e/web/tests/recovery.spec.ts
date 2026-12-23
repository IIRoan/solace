import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { API_URL, APP_URL, readFixture } from "../support/fixture";
import { independentClient, openSettingsPage, signIn, signOut, waitForWorkspace } from "../support/session";

const newPassword = "Solace-test-recovered-1";

/** What this browser keeps of an account: its device keys, private databases and mail settings. */
function localAccountState(page: Page) {
  return page.evaluate(async () => {
    const names = (await indexedDB.databases()).flatMap(({ name }) => name ?? []);
    const devices = names.includes("solace-e2ee")
      ? await new Promise<number>((resolve, reject) => {
          const opening = indexedDB.open("solace-e2ee");
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const counting = opening.result
              .transaction("device-bootstrap")
              .objectStore("device-bootstrap")
              .count();
            counting.onerror = () => reject(counting.error);
            counting.onsuccess = () => {
              opening.result.close();
              resolve(counting.result);
            };
          };
        })
      : 0;
    return {
      devices,
      databases: names.filter((name) => name.startsWith("solace-") && name !== "solace-e2ee"),
      mailSettings: Object.keys(localStorage).filter((key) => key.startsWith("mail:")),
    };
  });
}

async function saveKit(security: Locator, action: string, invitePassword: string) {
  await security.getByRole("button", { name: action, exact: true }).click();
  const kit = security.page().getByRole("dialog", { name: "Recovery kit", exact: true });
  await kit.getByLabel("Current password").fill(invitePassword);
  await kit
    .getByRole("button", { name: "Create recovery kit", exact: true })
    .click();
  const shown = kit.getByLabel("Recovery key", { exact: true });
  await expect(shown).toBeVisible();
  const recoveryKey = (await shown.textContent())?.trim() ?? "";
  expect(recoveryKey.startsWith("SR2-")).toBe(true);
  expect(recoveryKey.slice(4).replaceAll("-", "")).toHaveLength(58);
  // The key wraps between its groups, and selecting it still gives one string.
  await shown.click();
  expect(await security.page().evaluate(() => getSelection()?.toString())).toBe(recoveryKey);
  if (action === "New recovery kit") {
    await expectNoSeriousViolations(security.page(), "security-recovery-kit");
  }
  await security.page().keyboard.press("Escape");
  await expect(shown).toBeVisible();
  await kit.getByRole("checkbox", { name: "I saved my recovery key" }).check();
  await kit.getByRole("button", { name: "Done", exact: true }).click();
  await expect(shown).toBeHidden();
  return recoveryKey;
}

test("a replacement 256-bit recovery kit unlocks the existing account on a fresh browser", async ({
  page,
  browser,
}) => {
  const { inviteEmail, invitePassword } = readFixture();
  await independentClient(page.context(), "192.0.2.209");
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
  const security = await openSettingsPage(page, /^Privacy and security/);
  const firstKey = await saveKit(security, "Recovery kit", invitePassword);
  const recoveryKey = await saveKit(security, "New recovery kit", invitePassword);
  expect(firstKey !== recoveryKey).toBe(true);
  await page.keyboard.press("Escape");
  await signOut(page);

  const fresh = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(fresh, "192.0.2.209");
    const recovering = await fresh.newPage();
    await recovering.goto("/login?next=%2Fcalendar");
    await recovering
      .getByRole("button", { name: "Forgot password?", exact: true })
      .click();
    const dialog = recovering.getByRole("dialog", {
      name: "Reset your password",
    });
    await dialog.getByLabel("Account email", { exact: true }).fill(inviteEmail);
    const key = dialog.getByLabel("Recovery key", { exact: true });
    await key.fill(firstKey);
    await dialog.getByLabel("New password", { exact: true }).fill(newPassword);
    await dialog
      .getByLabel("Confirm new password", { exact: true })
      .fill(newPassword);
    const submit = dialog.getByRole("button", { name: "Reset password", exact: true });
    await submit.click();
    await expect(dialog.getByRole("alert")).toHaveText("Email or recovery key is incorrect.");
    await key.fill(recoveryKey);
    const reset = recovering.waitForResponse(
      (response) =>
        response.url() === `${API_URL}/api/auth/recovery/complete` &&
        response.request().method() === "POST",
      { timeout: 60_000 },
    );
    await submit.click();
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

test("a session that ended before a deletion never looks like a deleted account", async ({ page }) => {
  const { inviteEmail } = readFixture();
  await independentClient(page.context(), "192.0.2.211");
  await signIn(page, inviteEmail, newPassword);
  const settings = await openSettingsPage(page, /^Privacy and security/);
  await settings.getByRole("button", { name: "Delete account", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "Delete your account?" });
  await prompt.getByLabel("Current password", { exact: true }).fill(newPassword);
  await page.context().clearCookies();
  await prompt.getByRole("button", { name: "Delete account", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/login" && url.search === "", { timeout: 60_000 });
  await expect(
    page.getByText("Your session ended before Solace could confirm the deletion. Sign in to check."),
  ).toBeVisible();
  await signIn(page, inviteEmail, newPassword);
});

test("deleting an account asks for its password and removes the account", async ({ page }) => {
  const { inviteEmail } = readFixture();
  await independentClient(page.context(), "192.0.2.210");
  await signIn(page, inviteEmail, newPassword);
  expect((await localAccountState(page)).devices).toBe(1);
  const settings = await openSettingsPage(page, /^Privacy and security/);
  await settings.getByRole("button", { name: "Delete account", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "Delete your account?" });
  const password = prompt.getByLabel("Current password", { exact: true });
  await expect(password).toBeFocused();
  await expectNoSeriousViolations(page, "delete-account");
  const confirm = prompt.getByRole("button", { name: "Delete account", exact: true });
  await password.fill("not the password");
  await confirm.click();
  await expect(prompt.getByRole("alert")).toHaveText("Incorrect password");
  await expect(password).toBeFocused();
  await password.fill(newPassword);
  await confirm.click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 60_000 });
  await expect(page.getByText("Your account is deleted.", { exact: true })).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByRole("button", { name: "Close toast" })).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect
    .poll(() => localAccountState(page))
    .toEqual({ devices: 0, databases: [], mailSettings: [] });

  await page.goto("/login?next=%2Fcalendar");
  await page.getByLabel("Account email").fill(inviteEmail);
  await page.getByLabel("Password", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("#login-error")).toContainText(/invalid email or password/i);
});
