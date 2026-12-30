/** @jest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { expect, it, jest } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server.node";
import LicensesPage from "@/app/licenses/page";
import PrivacyPage from "@/app/privacy/page";
import SupportPage from "@/app/support/page";
import { AccountMoreLinks } from "@/components/command-palette/account-settings-more-links";

jest.mock(
  "../../app/licenses/server-notices.json",
  () => ({ release: "stalwart-test", crates: { "axum@0.8.9": "MIT" } }),
  { virtual: true },
);

jest.mock("lucide-react", () => ({
  ArrowLeft: () => <svg aria-hidden="true" />,
  FileText: () => <svg aria-hidden="true" />,
  HelpCircle: () => <svg aria-hidden="true" />,
  Shield: () => <svg aria-hidden="true" />,
  Users: () => <svg aria-hidden="true" />,
}));
jest.mock("@workspace/ui/components/layout/logo-mark", () => ({
  LogoMark: () => <span>Solace</span>,
}));
jest.mock("@workspace/ui/components/layout/theme-toggle", () => ({
  ThemeToggle: () => <button aria-label="Toggle theme" />,
}));
jest.mock("@/components/command-palette/palette-ui", () => ({
  PaletteSection: ({
    label,
    children,
  }: {
    label: string;
    children: React.ReactNode;
  }) => <section aria-label={label}>{children}</section>,
  PaletteNavRow: () => <button />,
  PaletteIconBox: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

function render(element: React.ReactNode) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(element);
  return container;
}

it.each([PrivacyPage, SupportPage, LicensesPage])(
  "renders public information without an authenticated session",
  (Page) => {
    const page = render(<Page />);
    expect(page.querySelector("h1")?.textContent).toBeTruthy();
    expect(page.querySelector('a[href="/support"]')).not.toBeNull();
    expect(page.querySelector('a[href="/privacy"]')).not.toBeNull();
    expect(page.querySelector('a[href="/licenses"]')).not.toBeNull();
    expect(page.querySelector('a[href="/"]')).not.toBeNull();
  },
);

it("keeps the wallpaper one viewport tall however long the page is", () => {
  const page = render(<PrivacyPage />);
  expect(page.querySelector(".sticky.top-0.h-dvh")).not.toBeNull();
});

it.each([
  [PrivacyPage, "overgrown"],
  [SupportPage, "support"],
  [LicensesPage, "forest"],
] as const)("offers each information wallpaper only on desktop", (Page, name) => {
  const page = render(<Page />);
  const source = page.querySelector("picture source");
  expect(source?.getAttribute("media")).toBe("(width >= 64rem)");
  expect(source?.getAttribute("srcset")).toContain(`/wallpapers/${name}-`);
  expect(source?.getAttribute("srcset")).toMatch(/\.webp \d+w, /);
  expect(page.querySelector("picture img")?.getAttribute("src")).toMatch(/^data:/);
});

it("describes sealed feed names and encrypted mail attachments without speculative copy", () => {
  const page = render(<PrivacyPage />);
  const text = page.textContent?.replace(/\s+/g, " ");
  expect(text).toContain(
    "Names you give subscribed calendars are encrypted on your device",
  );
  expect(text).not.toContain("feed names, URLs and event details are readable");
  expect(text).not.toMatch(/\bmay\b/i);
  expect(page.querySelector("#mail-encryption")?.textContent).toContain(
    "Drafts and the copies of mail you send are encrypted",
  );
});

it("publishes the AGPL notice, the source, artwork credits and the bundled packages' licenses", () => {
  const page = render(<LicensesPage />);
  expect(page.textContent).toContain("GNU Affero General Public License");
  expect(
    page.querySelector('a[href="https://github.com/IIRoan/solace"]'),
  ).not.toBeNull();
  const gracileLink = page.querySelector('a[href="https://www.gracile.jp/gallery"]');
  expect(gracileLink?.textContent).toBe("Gracile");
  expect(gracileLink?.getAttribute("rel")).toContain("noopener");
  expect(page.textContent).toContain("non-commercial project built for private");
  expect(page.textContent).toContain("not covered by Solace's AGPL-3.0 license");
  expect(page.textContent).toContain("Apple Maps and Google Maps");
  const apps = page.querySelector("#licenses-third-party")?.parentElement;
  for (const name of ["OpenSSL", "Boost", "Hermes", "Folly", "openpgp"]) {
    expect(apps?.textContent).toContain(name);
  }
  const server = page.querySelector('section[aria-labelledby="licenses-server"]');
  expect(server).not.toBeNull();
  expect(server?.querySelector('a[href*="/releases/tag/stalwart-"]')).toBeTruthy();
  expect(server?.querySelector('a[href^="https://docs.rs/crate/axum/"]')).toBeTruthy();
  expect(page.textContent).toContain("Permission is hereby granted");
  expect(page.textContent).not.toContain("gsap");
});

it("explains actual retention windows and the limits of account deletion", () => {
  const page = render(<PrivacyPage />);
  expect(page.textContent).toContain("30 days");
  expect(page.textContent).toContain("180 days");
  expect(page.textContent).toContain("recipients retain messages");
  expect(page.querySelector("#retention")?.textContent).toContain("14-day recovery window");
  expect(page.querySelector("#calendar-encryption")).not.toBeNull();
});

it("states the mail retention periods the mail server's settings apply", () => {
  const plan = readFileSync(
    join(__dirname, "../../../../.zeabur/solace-mail/stalwart-config/plan.ndjson"),
    "utf8",
  );
  const { value } = plan
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find(({ object }) => object === "DataRetention");
  const days = (milliseconds: number) => `${milliseconds / 86_400_000} days`;
  const text = render(<PrivacyPage />)
    .querySelector("#retention")
    ?.textContent?.replace(/\s+/g, " ");
  expect(text).toContain(
    `deleted after ${days(value.expungeTrashAfter)} in Trash or Spam`,
  );
  expect(text).toContain(
    `for ${days(value.holdTracesFor)} and records of sent messages for ${days(value.expungeSubmissionsAfter)}`,
  );
});

it("names the providers that host, route and back up Solace data", () => {
  const page = render(<PrivacyPage />);
  const rows = Array.from(page.querySelectorAll("#providers tbody tr"));
  const role = (name: string) =>
    rows.find((row) => row.querySelector("th")?.textContent?.includes(name))
      ?.querySelector("td")?.textContent;
  expect(role("Webdock")).toContain("Hosts the website");
  expect(role("Servury")).toContain("Hosts the same services");
  expect(role("bunny.net")).toContain("cannot read what you send");
  expect(role("Cloudflare")).toContain("HTTPS");
  expect(role("Cloudflare")).toContain("IP address");
  expect(role("Storj")).toContain("encrypts the backups before uploading");
  expect(role("Expo")).toContain("app updates");
  expect(page.textContent).not.toContain("Vercel");
});

it("provides recovery and deletion help and keeps private data out of public reports", () => {
  const page = render(<SupportPage />);
  expect(page.textContent).toContain(
    "enter your recovery kit to set a new one",
  );
  expect(page.textContent).toContain("Delete account");
  expect(page.textContent).toContain("Reports are public");
  expect(
    page.querySelector('nav a[aria-current="page"]')?.getAttribute("href"),
  ).toBe("/support");
});

it("keeps help links available in web account settings when optional actions are absent", () => {
  const page = render(<AccountMoreLinks isBusy={false} />);
  expect(page.querySelector('section[aria-label="More"]')).toBeNull();
  expect(
    page.querySelector('a[href="/privacy"]')?.getAttribute("rel"),
  ).toContain("noopener");
  expect(page.querySelector('a[href="/support"]')).not.toBeNull();
  expect(page.querySelector('a[href="/licenses"]')).not.toBeNull();
});
