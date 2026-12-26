import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { APP_URL, readFixture } from "../support/fixture";
import { independentClient, signIn } from "../support/session";

const LABEL = "Playwright bookshop";
const NOTE = "Orders and delivery updates";

async function openMessage(page: Page, subject: string) {
  const row = page.getByRole("main").getByRole("button", { name: new RegExp(subject) }).first();
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  // A conversation's row has its own message count button in the middle, where a click would land.
  await row.press("Enter");
  await expect(page.getByRole("heading", { name: subject, level: 2 })).toBeVisible();
}

test("a reply goes out from the plus address the message was sent to", async ({ page, browser }) => {
  const { email, password, peerEmail, peerPassword } = readFixture();
  const plus = email.replace("@", "+orders@");
  const subject = `Playwright order ${Date.now()}`;
  await independentClient(page.context(), "192.0.2.221");

  const other = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(other, "192.0.2.222");
    const peer = await other.newPage();
    await Promise.all([signIn(page, email, password, "/mail"), signIn(peer, peerEmail, peerPassword, "/mail")]);
    await peer.getByRole("button", { name: "Compose" }).click();
    const compose = peer.getByRole("dialog", { name: "New mail" });
    await compose.getByRole("combobox", { name: "To" }).fill(plus);
    await compose.getByRole("combobox", { name: "To" }).press("Enter");
    await compose.getByRole("textbox", { name: "Subject" }).fill(subject);
    await compose.getByRole("textbox", { name: "Message body" }).fill("Your order ships tomorrow.");
    await compose.getByRole("button", { name: "Send", exact: true }).click();
    await expect(compose).toBeHidden();

    await openMessage(page, subject);
    await page.getByRole("button", { name: /^Reply to .*…$/ }).click();
    const reply = page.getByRole("textbox", { name: ` as ${plus}` });
    await expect(reply).toBeVisible();
    await expectNoSeriousViolations(page, "mail-reply-plus-address");
    await reply.fill("Thank you, see you then.");
    await page.getByRole("button", { name: "Send reply" }).click();

    await openMessage(peer, `Re: ${subject}`);
    await expect(peer.getByRole("main").getByText(plus).first()).toBeVisible();
    await expect(peer.getByRole("main").getByRole("button", { name: "PGP verified" }).last()).toBeVisible();
    await expect(peer.getByRole("main").getByText("Thank you, see you then.").last()).toBeVisible();
  } finally {
    await other.close();
  }
});

async function composeOnPhone(page: Page, address: string) {
  const { email, password } = readFixture();
  await independentClient(page.context(), address);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, email, password, "/mail");
  await page.getByRole("button", { name: "Compose" }).click();
  return page.getByRole("dialog", { name: "New mail" });
}

test("the From menu takes taps and typing in the compose drawer of a phone", async ({ page }) => {
  const compose = await composeOnPhone(page, "192.0.2.224");
  const from = compose.getByRole("button", { name: "From" });
  await from.click();
  const tag = page.getByRole("textbox", { name: "Plus address" });
  await tag.click();
  await tag.pressSequentially("phone");
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(from).toContainText(readFixture().email.replace("@", "+phone@"));
});

test("the time drawer of a phone opens above the schedule menu, which then sets the time", async ({ page }) => {
  const compose = await composeOnPhone(page, "192.0.2.225");
  await compose.getByRole("button", { name: "Schedule send" }).click();
  await page.getByRole("button", { name: /^Day,/ }).click();
  await page.getByRole("button", { name: /^Today/ }).press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Time,/ }).click();
  // The menu lets clicks through while the drawer is open, so without this a time it covers would still take one.
  await page.addStyleTag({ content: '[data-slot="popover-content"] { pointer-events: auto !important; }' });
  await page.getByRole("dialog", { name: "Select time" }).getByRole("button", { name: "10:15", exact: true }).click();
  await page.getByRole("button", { name: "Set time" }).click();
  await expect(compose.getByRole("button", { name: /^Scheduled for .* 10:15/ })).toBeVisible();
});

test("a masked address is made, turned off and deleted without its label leaving the browser readable", async ({ page }) => {
  const { email, password } = readFixture();
  const readable: string[] = [];
  page.on("request", (request) => {
    const body = request.postData() ?? "";
    if (body.includes(LABEL) || body.includes(NOTE)) readable.push(new URL(request.url()).pathname);
  });
  await independentClient(page.context(), "192.0.2.223");
  await signIn(page, email, password, "/mail");
  const openPanel = async () => {
    await page.getByRole("button", { name: /^Account menu/ }).click();
    await page.getByRole("menuitem", { name: /^Settings/ }).click();
    const settings = page.getByRole("dialog", { name: "Mail settings" });
    await settings.getByRole("option", { name: "Masked addresses" }).click();
    return settings;
  };

  let settings = await openPanel();
  await settings.getByRole("button", { name: /^New masked address/ }).click();
  await settings.getByRole("textbox", { name: "Label" }).fill(LABEL);
  await settings.getByRole("textbox", { name: "Note" }).fill(NOTE);
  await settings.getByRole("combobox", { name: "Expires" }).click();
  await page.getByRole("option", { name: "In 7 days" }).click();
  await expectNoSeriousViolations(page, "mail-masked-address-new");
  await settings.getByRole("button", { name: "Create address" }).click();
  await expect(settings.getByRole("heading", { name: LABEL })).toBeVisible();
  await expect(settings.getByText(/^On until \d/)).toBeVisible();
  await expect(settings.getByText(/^(?=[a-z]*\d)[a-hjkmnp-z2-9]{4}\.[a-z]{3,6}@solace\.test$/)).toBeVisible();
  const receive = settings.getByRole("switch", { name: /^Receive mail/ });
  await expect(receive).toHaveAttribute("aria-checked", "true");
  await receive.click();
  await expect(receive).toHaveAttribute("aria-checked", "false");
  await expect(settings.getByText("Off", { exact: true }).last()).toBeVisible();
  expect(readable).toEqual([]);

  await page.reload();
  settings = await openPanel();
  const row = settings.getByRole("button", { name: new RegExp(`^${LABEL}.*Off`) });
  await expect(row).toBeVisible();
  await expectNoSeriousViolations(page, "mail-masked-addresses");
  await row.click();
  await expect(settings.getByRole("textbox", { name: "Note" })).toHaveValue(NOTE);
  await settings.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete this address?" });
  await expectNoSeriousViolations(page, "mail-masked-address-delete");
  // The keyboard alone reaches the answer, and settings stay open behind it.
  await page.keyboard.press("Tab");
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(confirmation).toBeHidden();
  await expect(settings.getByRole("button", { name: /^New masked address/ })).toBeVisible();
  await expect(row).toBeHidden();
});
