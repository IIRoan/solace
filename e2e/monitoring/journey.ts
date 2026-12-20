import {
  after,
  expect,
  journey,
  run,
  step,
  type Page,
} from "@elastic/synthetics";
import { samplesOf } from "./results.ts";

type Account = { email: string; password: string };
type Fixture = { query: string; event: string; subject: string; body: string };

const wait = { timeout: 15_000 };

async function workspace(page: Page) {
  await expect(page.locator("[data-page-loading-overlay]")).toHaveCount(
    0,
    wait,
  );
}

export async function probe(
  origin: string,
  account: Account,
  fixture: Fixture,
) {
  let submitted = false;
  let cleanup = true;
  journey("Solace", ({ page }) => {
    step("sign-in", async () => {
      await page.goto(origin + "/login?next=%2Fcalendar");
      await expect(page).toHaveURL(
        (url) => url.origin === origin && url.pathname === "/login",
      );
      await page.getByLabel("Account email").fill(account.email);
      await page.getByLabel("Password", { exact: true }).fill(account.password);
      submitted = true;
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(
        (url) => url.origin === origin && url.pathname === "/calendar",
        { timeout: 30_000 },
      );
      await workspace(page);
    });

    step.soft("calendar", async () => {
      const events = page
        .getByRole("main")
        .getByRole("button", { name: fixture.event + "," });
      await events.first().click();
      await expect(
        page.getByRole("complementary", { name: "Event details" }),
      ).toContainText(fixture.event, wait);
    });

    step.soft("search", async () => {
      await page.goto(origin + "/calendar");
      await workspace(page);
      await page.getByRole("button", { name: "Search" }).click();
      await page
        .getByRole("combobox", { name: "Search events and mail" })
        .fill(fixture.query);
      await page
        .getByRole("dialog", { name: "Enable on-device search?" })
        .getByRole("button", { name: "Not now" })
        .click();
      for (const name of [fixture.event, fixture.subject]) {
        await expect(page.getByRole("option", { name }).first()).toBeVisible(
          wait,
        );
      }
    });

    const message = page
      .getByRole("main")
      .getByRole("button", { name: ", " + fixture.subject + "," });
    step("inbox", async () => {
      await page.goto(origin + "/mail");
      await expect(
        page.getByRole("heading", { name: "Inbox", level: 1 }),
      ).toBeVisible(wait);
      await expect(message).toBeVisible(wait);
    });

    step("reader", async () => {
      await expect(message).not.toHaveAccessibleName(/, Unread$/);
      await message.press("Enter");
      await expect(
        page.getByRole("heading", { name: fixture.subject, level: 2 }),
      ).toBeVisible(wait);
      const frame = page.locator('iframe[title="Email body"]');
      await expect(frame).toHaveCSS("opacity", "1", wait);
      await expect(
        frame.contentFrame().getByText(fixture.body, { exact: true }),
      ).toBeVisible(wait);
    });

    after(async () => {
      if (!submitted) return;
      cleanup = false;
      await page.goto(origin + "/home");
      await workspace(page);
      if (new URL(page.url()).pathname !== "/login") {
        await page.getByRole("button", { name: /^Account menu/ }).click();
        await page.getByRole("menuitem", { name: /^Sign out\b/ }).click();
        await page.waitForURL(
          (url) => url.origin === origin && url.pathname === "/login",
        );
      }
      cleanup = true;
    });
  });

  const { Solace } = await run({
    reporter: class {},
    screenshots: "off",
    trace: false,
    filmstrips: false,
    network: false,
    metrics: false,
    playwrightOptions: {
      // Ubuntu's hosted runner permits the installed Chrome sandbox but blocks the downloaded headless shell.
      channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
      chromiumSandbox: true,
      actionTimeout: 15_000,
      navigationTimeout: 25_000,
      timezoneId: "Europe/Amsterdam",
      locale: "en-US",
    },
  });
  const samples = samplesOf(Solace?.steps);
  const passed =
    cleanup &&
    Solace?.status === "succeeded" &&
    samples.every((s) => s.status === "succeeded");
  return { samples, cleanup, passed };
}
