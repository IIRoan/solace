import { expect, type BrowserContext, type Page, type Request } from "@playwright/test";

import { API_URL } from "./fixture";

/** The loopback harness shares one socket address; proxy metadata gives this journey its own real auth budget. */
export async function independentClient(
  context: BrowserContext,
  address: string,
  beforeSend?: (request: Request) => Promise<void>,
) {
  await context.route(`${API_URL}/api/**`, async (route) => {
    await beforeSend?.(route.request());
    await route.continue({
      headers: {
        ...route.request().headers(),
        "x-forwarded-for": address,
      },
    });
  });
}

/** Waits until no route, auth or encryption loading overlay covers the page and every finite animation ended. */
export async function waitForWorkspace(page: Page) {
  await expect(page.locator("[data-page-loading-overlay]")).toHaveCount(0, { timeout: 60_000 });
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Signs in on a fresh page, which unlocks the account key from the password envelope as a new device. */
export async function signIn(page: Page, email: string, password: string, next = "/calendar") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Account email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => url.pathname === next, { timeout: 60_000 });
  await waitForWorkspace(page);
}

/** Shows a settings page from the account menu; on a desktop window it opens on the sheet beside the settings list. */
export async function openSettingsPage(page: Page, name: RegExp) {
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("option", { name }).click();
  return settings;
}

export async function signOut(page: Page) {
  await page.goto("/home");
  await waitForWorkspace(page);
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: /^Sign out\b/ }).click();
  await page.waitForURL((url) => url.pathname === "/login");
  await waitForWorkspace(page);
}
