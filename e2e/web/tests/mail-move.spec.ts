import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { readFixture } from "../support/fixture";
import { independentClient, signIn } from "../support/session";

const SUBJECT = "Playwright mail that moves";

const listed = (page: Page) => page.getByRole("main").getByRole("button", { name: new RegExp(SUBJECT) });
/** Clicks the subject line, because the middle of a hovered row can hold its thread button. */
const openMail = (page: Page) => listed(page).click({ position: { x: 100, y: 44 } });
const reader = (page: Page) => page.getByRole("heading", { name: new RegExp(`^${SUBJECT}`), level: 2 });
/** The reader's own buttons; the rows of the list have some of the same name. */
const inReader = (page: Page, name: string) =>
  page.locator("[data-mail-reader-content]:not([inert])").getByRole("button", { name, exact: true });
const toast = (page: Page, text: string) =>
  page.getByRole("region", { name: /^Notifications/ }).getByRole("listitem").filter({ hasText: text });

async function openMailbox(page: Page, name: string) {
  await page.getByRole("button", { name: /change mailbox/ }).click();
  await page.getByRole("navigation", { name: "Mailboxes" }).getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

/** Keeps folder changes from reaching the mail server until released, as a slow connection would. */
async function holdMoves(page: Page) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  await page.route("**/jmap/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes('"Email/set"') && body.includes('"mailboxIds"')) {
      held += 1;
      await released;
    }
    await route.fallback();
  });
  return { release, held: () => held };
}

test("a moved mail leaves at once, Undo brings it back as it was, and only Trash deletes for good", async ({ page }) => {
  const { email, password } = readFixture();
  await independentClient(page.context(), "192.0.2.213");
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  await compose.getByRole("combobox", { name: "To" }).fill(email);
  await compose.getByRole("combobox", { name: "To" }).press("Enter");
  await compose.getByRole("textbox", { name: "Subject" }).fill(SUBJECT);
  await compose.getByRole("textbox", { name: "Message body" }).fill("Playwright body text");
  await compose.getByRole("button", { name: "Send", exact: true }).click();
  await expect(compose).toBeHidden();
  await expect(async () => {
    await page.getByRole("button", { name: "Filter and actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh" }).click();
    await expect(listed(page)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });

  await openMail(page);
  await expect(reader(page)).toBeVisible();
  await inReader(page, "Mark as unread").click();
  await expect(listed(page)).toHaveAccessibleName(/Unread/);

  const moves = await holdMoves(page);
  await inReader(page, "Move to trash").click();
  await expect(reader(page)).toBeHidden();
  await expect(listed(page)).toHaveCount(0);
  await expect.poll(moves.held).toBe(1);
  await expect(toast(page, "Moved to trash")).toBeVisible();
  await expectNoSeriousViolations(page, "mail-move-undo");
  await page.bringToFront();

  // Undo while the move is still under way: back at once, and still there once the server did both.
  await toast(page, "Moved to trash").getByRole("button", { name: "Undo" }).click();
  await expect(listed(page)).toHaveAccessibleName(/Unread/);
  moves.release();
  await expect(toast(page, "Message restored")).toBeVisible();
  await page.goto("/mail");
  await expect(listed(page)).toHaveAccessibleName(/Unread/);

  await openMail(page);
  await expect(reader(page)).toBeVisible();
  const saved = page.waitForResponse((response) => response.request().postData()?.includes('"mailboxIds"') === true && response.request().postData()?.includes('"Email/set"') === true);
  await inReader(page, "Move to trash").click();
  await expect(reader(page)).toBeHidden();
  expect((await saved).ok()).toBe(true);
  await page.goto("/mail");
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await expect(listed(page)).toHaveCount(0);

  await openMailbox(page, "Deleted Items");
  await openMail(page);
  await expect(reader(page)).toBeVisible();
  await inReader(page, "Delete permanently").click();
  await expect(toast(page, "Message deleted.")).toBeVisible();
  await expect(toast(page, "Message deleted.").getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(listed(page)).toHaveCount(0);
});
