import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { APP_URL, readFixture } from "../support/fixture";
import { independentClient, signIn, signOut } from "../support/session";

test("a fresh sign-in opens a saved draft and the Sent copy with its attachment", async ({ page, browser }) => {
  const { email, password } = readFixture();
  const subject = "Playwright saved attachment note";
  const body = "Open this draft after signing in again";
  const attachment = Buffer.from("Solace mail attachment round trip.");
  await independentClient(page.context(), "192.0.2.212");
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  await compose.getByRole("combobox", { name: "To" }).fill(email);
  await compose.getByRole("combobox", { name: "To" }).press("Enter");
  await compose.getByRole("textbox", { name: "Subject" }).fill(subject);
  await compose.getByRole("textbox", { name: "Message body" }).fill(body);
  await expect(compose.getByText("Draft saved", { exact: true })).toBeVisible({ timeout: 20_000 });
  await compose.getByRole("button", { name: "Close", exact: true }).click();
  await expect(compose).toBeHidden();
  await signOut(page);

  const fresh = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(fresh, "192.0.2.212");
    const mail = await fresh.newPage();
    await signIn(mail, email, password, "/mail");
    const message = mail.getByRole("main").getByRole("button", { name: new RegExp(subject) }).first();
    await expect(mail.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    const openMailbox = async (name: "Drafts" | "Sent Items") => {
      await mail.getByRole("button", { name: /change mailbox/ }).click();
      const menu = mail.getByRole("navigation", { name: "Mailboxes" });
      await menu.getByRole("button", { name, exact: true }).click();
      await expect(mail.getByRole("heading", { name, level: 1 })).toBeVisible();
    };
    await openMailbox("Drafts");
    await message.click({ timeout: 30_000 });
    // Reopened drafts use the reading pane on desktop.
    const draft = mail.getByRole("main");
    await expect(draft.getByRole("textbox", { name: "Subject" })).toHaveValue(subject);
    await expect(draft.getByRole("textbox", { name: "Message body" })).toContainText(body);
    await draft.locator('input[aria-label="Attach files"]').setInputFiles({
      name: "note.txt", mimeType: "text/plain", buffer: attachment,
    });
    await expect(draft.getByRole("button", { name: "Remove note.txt" })).toBeVisible();
    await draft.getByRole("button", { name: "Send", exact: true }).click();
    await expect(draft.getByRole("textbox", { name: "Subject" })).toBeHidden();
    await openMailbox("Sent Items");
    await expect(async () => {
      await mail.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(message).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 45_000 });
    await mail.reload();
    await message.click({ timeout: 30_000 });
    await expect(mail.frameLocator('iframe[title="Email body"]').getByText(body)).toBeVisible();
    const [file] = await Promise.all([
      mail.waitForEvent("download"),
      mail.getByRole("button", { name: /^Download note\.txt/ }).click(),
    ]);
    expect(file.suggestedFilename()).toBe("note.txt");
    expect(await readFile(await file.path())).toEqual(attachment);
  } finally {
    await fresh.close();
  }
});
