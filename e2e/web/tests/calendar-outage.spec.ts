import { expect, test, type Page } from "@playwright/test";

import { API_URL, APP_URL, readFixture } from "../support/fixture";
import { independentClient, signIn } from "../support/session";

const eventButton = (page: Page, title: string) =>
  page.getByRole("main").getByRole("button", { name: new RegExp(`^${title},`) });
const eventSheet = (page: Page, name: "Create event" | "Edit event" | "Event details") =>
  page.getByRole("complementary", { name });

test("the calendar reads its events again once the API answers after an outage", async ({ page, browser }) => {
  const { email, password } = readFixture();
  await independentClient(page.context(), "192.0.2.214");
  await signIn(page, email, password);
  await page.getByRole("button", { name: "New event" }).click();
  await eventSheet(page, "Create event").getByLabel("Event title").fill("Playwright outage event");
  await eventSheet(page, "Create event").getByRole("button", { name: "Save" }).click();
  await expect(eventButton(page, "Playwright outage event")).toBeVisible();
  await expect(eventSheet(page, "Create event")).toBeHidden();

  // An unsaved event stays open through the outage.
  await page.getByRole("button", { name: "New event" }).click();
  const draft = eventSheet(page, "Create event").getByLabel("Event title");
  await draft.fill("Playwright unsaved title");

  await page.route(`${API_URL}/api/**`, (route) => route.abort("connectionrefused"));
  // Three months ahead was never loaded, so the mini calendar asks for it.
  for (let step = 0; step < 3; step += 1) {
    await page.getByRole("button", { name: "Next month" }).click();
    await page.waitForTimeout(400);
  }
  const card = page.getByText("Can't reach Solace", { exact: true }).last();
  await expect(card).toBeVisible({ timeout: 30_000 });

  const other = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(other, "192.0.2.215");
    const elsewhere = await other.newPage();
    await signIn(elsewhere, email, password);
    await eventButton(elsewhere, "Playwright outage event").click();
    await eventSheet(elsewhere, "Event details").getByRole("button", { name: "Edit" }).click();
    await eventSheet(elsewhere, "Edit event").getByLabel("Event title").fill("Playwright changed elsewhere");
    await eventSheet(elsewhere, "Edit event").getByRole("button", { name: "Save" }).click();
    await expect(eventButton(elsewhere, "Playwright changed elsewhere")).toBeVisible();
  } finally {
    await other.close();
  }
  await expect(eventButton(page, "Playwright outage event")).toBeVisible();

  await page.unroute(`${API_URL}/api/**`);
  await expect(eventButton(page, "Playwright changed elsewhere")).toBeVisible({ timeout: 30_000 });
  await expect(eventButton(page, "Playwright outage event")).toHaveCount(0);
  await expect(card).toBeHidden();
  await expect(draft).toHaveValue("Playwright unsaved title");
});
