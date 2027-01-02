import { expect, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { API_URL, readFixture } from "../support/fixture";
import { independentClient, signIn } from "../support/session";

test("recover a lost send response, then receive and decrypt the single submission", async ({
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
  // Let Stalwart accept the submission, then lose the response on the way back.
  let submissions = 0;
  await page.route("**/jmap/**", async (route) => {
    if (!route.request().postData()?.includes('"EmailSubmission/set"')) return route.fallback();
    submissions += 1;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await compose.getByRole("button", { name: "Send", exact: true }).click();
  await expect(compose).toBeHidden();
  await expect(page.getByText("Encrypted message sent.", { exact: true })).toBeVisible({ timeout: 45_000 });
  expect(submissions).toBe(1);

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

test("ask before opening a link in a mail, in the mail and in a tab of its own", async ({ page }) => {
  const { email, password } = readFixture();
  const destination = "https://www.example.com/playwright-link";
  await independentClient(page.context(), "192.0.2.214");
  await page.context().route("https://www.example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Playwright destination</title>" }),
  );
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  await compose.getByRole("combobox", { name: "To" }).fill(email);
  await compose.getByRole("combobox", { name: "To" }).press("Enter");
  await compose.getByRole("textbox", { name: "Subject" }).fill("Playwright link");
  await compose.getByRole("textbox", { name: "Message body" }).fill(`Read ${destination} today`);
  await compose.getByRole("button", { name: "Send", exact: true }).click();
  await expect(compose).toBeHidden();
  const row = page.getByRole("main").getByRole("button", { name: /Playwright link/ }).first();
  await expect(async () => {
    await page.getByRole("button", { name: "Filter and actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh" }).click();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  // By keyboard, because a conversation's message count can take the middle of its row.
  await row.press("Enter");

  const link = page.frameLocator('iframe[title="Email body"]').getByRole("link", { name: destination });
  const dialog = page.getByRole("dialog", { name: "Open this link?" });
  await link.click();
  await expect(dialog).toContainText(destination);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoSeriousViolations(page, `mail-link-dialog-${colorScheme}`);
  }
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(page.context().pages()).toHaveLength(1);

  await link.click();
  const opened = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Open link" }).click();
  await expect(await opened).toHaveURL(destination);
  await expect(dialog).toBeHidden();

  // Signed in, the page's session check used to mount it twice, and the second time had no link left to ask about.
  const checked = page.context().waitForEvent("page");
  await link.click({ modifiers: ["ControlOrMeta"] });
  const tab = await checked;
  await expect(tab.getByRole("heading", { name: "Open this link?" })).toBeVisible();
  await expect(tab).toHaveURL(/\/mail\/link$/);
  await expectNoSeriousViolations(tab, "mail-link-page");
  await tab.getByRole("button", { name: "Open link" }).click();
  await expect(tab).toHaveURL(destination);
});

test("say who the mail server refused, and keep a message nobody would get", async ({ page }) => {
  const { email, password } = readFixture();
  const refused = "robin@refused.example.com";
  await independentClient(page.context(), "192.0.2.213");
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  const to = compose.getByRole("combobox", { name: "To" });
  const send = compose.getByRole("button", { name: "Send", exact: true });
  await to.fill(refused);
  await to.press("Enter");
  await compose.getByRole("textbox", { name: "Subject" }).fill("Playwright refused message");
  await compose.getByRole("textbox", { name: "Message body" }).fill("Nobody has this address");
  await send.click();
  await expect(compose).toBeHidden();
  await expect(page.getByText(`Not sent: the mail server refused ${refused}.`)).toBeVisible();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(compose.getByRole("textbox", { name: "Message body" })).toContainText("Nobody has this address");

  await to.fill(email);
  await to.press("Enter");
  await send.click();
  await expect(compose).toBeHidden();
  await expect(page.getByText(`${refused} won't get this message`)).toBeVisible();
});
