import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import { API_URL, APP_URL, readFixture } from "../support/fixture";
import { OLD, OlderAccount } from "../support/older-keys";
import { independentClient, openSettingsPage, signIn, waitForWorkspace } from "../support/session";

const RESEAL = `${API_URL}/api/e2ee/retained-content`;
const CONTACT = "playwright-contact@solace.test";
const oldEvent = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: new RegExp(`^${OLD.event},`) });

test.describe.configure({ mode: "serial" });

let account: OlderAccount;
let written: Awaited<ReturnType<OlderAccount["writeOldData"]>>;
let contactKey: string;

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** The rows a sweep writes, without the mail keys only Mail re-seals. */
async function leftForSweep() {
  const { mailTrustDirectory: _directory, mailTrustRecords: _records, ...left } = await account.generationOne();
  return left;
}

/** The row a re-seal names. */
function rowOf(request: Request): string {
  const { kind, id } = request.postDataJSON() as { kind: string; id: string };
  return `${kind} ${id}`;
}

async function sendToSelf(page: Page, email: string, subject: string) {
  await page.getByRole("button", { name: "Compose" }).click();
  const compose = page.getByRole("dialog", { name: "New mail" });
  await compose.getByRole("combobox", { name: "To" }).fill(email);
  await compose.getByRole("combobox", { name: "To" }).press("Enter");
  await compose.getByRole("textbox", { name: "Subject" }).fill(subject);
  await compose.getByRole("textbox", { name: "Message body" }).fill(`${subject} body`);
  await compose.getByRole("button", { name: "Send", exact: true }).click();
  await expect(compose).toBeHidden();
  // The editor closes before submission. Wait for confirmation before reloading Mail.
  await expect(page.getByText("Encrypted message sent.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await openMessage(page, subject);
}

async function openMessage(page: Page, subject: string) {
  await page.goto("/mail");
  await waitForWorkspace(page);
  const row = page.getByRole("main").getByRole("button", { name: new RegExp(subject) }).first();
  await expect(async () => {
    await page.getByRole("button", { name: "Filter and actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh" }).click();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  // Mail to yourself is a thread, whose counter covers the middle of the row.
  await row.press("Enter");
  await expect(page.frameLocator('iframe[title="Email body"]').getByText(`${subject} body`)).toBeVisible();
}

test("an interrupted re-seal of old data finishes on two devices at once without losing or changing any of it", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { olderEmail, olderPassword } = readFixture();
  account = await OlderAccount.enrol(olderEmail, olderPassword);
  written = await account.writeOldData();
  contactKey = await account.saveOldContact(CONTACT);
  await expect(account.readWithCurrentKey(written)).rejects.toThrow("not sealed with the current key");

  const before = await leftForSweep();
  const stored: string[] = [];
  const recordStored = (device: Page) =>
    device.on("response", (response) => {
      const request = response.request();
      if (response.url() === RESEAL && request.method() === "PUT" && response.ok()) stored.push(rowOf(request));
    });
  recordStored(page);
  const loaded = gate();
  let writes = 0;
  let beforeReseal = async (context: BrowserContext) => {
    writes += 1;
    if (writes < 3) return;
    await loaded.opened;
    await context.setOffline(true);
  };
  await independentClient(page.context(), "192.0.2.221", async (request) => {
    if (request.url() === RESEAL && request.method() === "PUT") await beforeReseal(page.context());
  });
  const cut = page.waitForEvent("requestfailed", (request) => request.url() === RESEAL && request.method() === "PUT");
  await signIn(page, olderEmail, olderPassword);
  await expect(oldEvent(page)).toBeVisible();
  loaded.open();
  await cut;
  // Exactly the writes that were answered count as done; the one cut off and everything after it are still to do.
  expect(stored).toHaveLength(2);
  const interrupted = await leftForSweep();
  expect(interrupted).toMatchObject({ listItems: written.ideas.length });
  const left = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0);
  // The events are re-sealed by their own route before these rows.
  expect(left({ ...before, liveEvents: 0 }) - left(interrupted)).toBe(2);

  // The first device picks up again while a new one has already read the same rows.
  const other = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(other, "192.0.2.222");
    const second = await other.newPage();
    recordStored(second);
    const finished = gate();
    const resumed = gate();
    beforeReseal = () => {
      resumed.open();
      return finished.opened;
    };
    await page.context().setOffline(false);
    const conflict = page.waitForResponse((response) => response.url() === RESEAL && response.status() === 409, {
      timeout: 120_000,
    });
    await page.reload();
    await resumed.opened;
    await signIn(second, olderEmail, olderPassword);
    await expect.poll(leftForSweep, { timeout: 60_000 }).toEqual({});
    finished.open();
    await conflict;
    expect(await account.readWithCurrentKey(written)).toEqual(written);
    expect(new Set(stored).size, "no row is replaced twice").toBe(stored.length);

    for (const device of [page, second]) {
      await device.reload();
      await waitForWorkspace(device);
      await expect(oldEvent(device)).toBeVisible();
      await device.goto("/lists");
      await waitForWorkspace(device);
      const board = device.getByRole("region", { name: "Lists board" });
      for (const { content } of written.ideas)
        await expect(board.getByText(content.title, { exact: true })).toBeVisible();
    }
    expect(await account.readWithCurrentKey(written)).toEqual(written);
  } finally {
    await other.close();
  }
});

test("mail under a replaced key opens on a fresh device by password and by recovery kit, and is counted there", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const { olderEmail, olderPassword } = readFixture();
  await independentClient(page.context(), "192.0.2.223");
  await signIn(page, olderEmail, olderPassword, "/mail");
  await sendToSelf(page, olderEmail, "Playwright older mail");
  await expect.poll(() => account.generationOne(), { timeout: 60_000 }).toEqual({});
  expect(await account.savedContact(CONTACT)).toBe(contactKey);
  await account.replaceMailKey();

  const fresh = await browser.newContext({ baseURL: APP_URL });
  const recovering = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(fresh, "192.0.2.224");
    const device = await fresh.newPage();
    await signIn(device, olderEmail, olderPassword, "/mail");
    await openMessage(device, "Playwright older mail");
    await sendToSelf(device, olderEmail, "Playwright newer mail");

    const security = await openSettingsPage(device, /^Privacy and security/);
    const check = security.getByRole("button", { name: "Check", exact: true });
    await check.click();
    // The first message and its Sent copy need the replaced key; everything written since does not.
    await expect(security.getByText(/^Still need an earlier key: 2 messages\. Checked 4 messages, /)).toBeVisible({
      timeout: 60_000,
    });
    await expectNoSeriousViolations(device, "mail-older-keys");

    await security.getByRole("button", { name: "Create kit", exact: true }).click();
    const kit = device.getByRole("dialog", { name: "Recovery kit", exact: true });
    await kit.getByLabel("Current password").fill(olderPassword);
    await kit.getByRole("button", { name: "Create recovery kit", exact: true }).click();
    // Written after this browser's sweep, so only a kit that also holds the earlier account key can open it.
    const { content: lateIdea } = await account.addOldIdea("Playwright late idea");
    const recoveryKey = (await kit.getByLabel("Recovery key", { exact: true }).textContent())?.trim() ?? "";
    await kit.getByRole("checkbox", { name: "I saved my recovery key" }).check();
    await kit.getByRole("button", { name: "Done", exact: true }).click();

    await independentClient(recovering, "192.0.2.225");
    const recovered = await recovering.newPage();
    await recovered.goto("/login?next=%2Fmail");
    await recovered.getByRole("button", { name: "Forgot password?", exact: true }).click();
    const dialog = recovered.getByRole("dialog", { name: "Reset your password" });
    const newPassword = "Solace-test-recovered-2";
    await dialog.getByLabel("Account email", { exact: true }).fill(olderEmail);
    await dialog.getByLabel("Recovery key", { exact: true }).fill(recoveryKey);
    await dialog.getByLabel("New password", { exact: true }).fill(newPassword);
    await dialog.getByLabel("Confirm new password", { exact: true }).fill(newPassword);
    await dialog.getByRole("button", { name: "Reset password", exact: true }).click();
    await recovered.waitForURL((url) => url.pathname === "/mail", { timeout: 60_000 });
    for (const subject of ["Playwright older mail", "Playwright newer mail"]) await openMessage(recovered, subject);
    await recovered.goto("/calendar");
    await waitForWorkspace(recovered);
    await expect(oldEvent(recovered)).toBeVisible();
    await recovered.goto("/lists");
    await waitForWorkspace(recovered);
    const board = recovered.getByRole("region", { name: "Lists board" });
    await expect(board.getByText(lateIdea.title, { exact: true })).toBeVisible();
    await account.signInAgain(newPassword);
    await expect.poll(() => account.generationOne(), { timeout: 60_000 }).toEqual({});
  } finally {
    await fresh.close();
    await recovering.close();
  }
});
