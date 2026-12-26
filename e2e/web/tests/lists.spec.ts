import { expect, test, type Page, type Response } from "@playwright/test";

import { API_URL, APP_URL, readFixture } from "../support/fixture";
import { independentClient, signIn, waitForWorkspace } from "../support/session";

const settings = `${API_URL}/api/lists/share/settings`;
const sync = `${API_URL}/api/lists/sync`;
const ideas = ["Playwright picnic", "Playwright concert"];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) =>
  page.getByRole("region", { name: "Sections" }).getByRole("button", { name, exact: true });

async function shareBoard(owner: Page, peer: Page) {
  await button(owner, "Lists settings").click();
  await button(owner, "Invite").click();
  const link = await owner.getByLabel("Invite link", { exact: true }).inputValue();
  await button(peer, "Lists settings").click();
  await button(peer, "Join someone’s lists").click();
  await peer.getByLabel("Join someone’s lists").fill(link);
  await button(peer, "Join").click();
  await peer.getByRole("group", { name: /Join Maestro Journey/ }).getByRole("button", { name: "Join" }).click();
  await expect(button(peer, "Stop sharing")).toBeVisible();

  await owner.reload();
  await waitForWorkspace(owner);
  const input = owner.getByLabel("Search or paste a link to add an idea");
  const known: { id: string; updatedAt: string }[] = [];
  for (const title of ideas) {
    await input.fill(title);
    const created = owner.waitForResponse((response) =>
      response.url() === `${API_URL}/api/lists/items` && response.request().method() === "POST",
    );
    await input.press("Shift+Enter");
    const response = await created;
    expect(response.ok()).toBe(true);
    const item: unknown = await response.json();
    if (
      !item || typeof item !== "object" ||
      !("id" in item) || typeof item.id !== "string" ||
      !("updatedAt" in item) || typeof item.updatedAt !== "string"
    ) throw new Error("Missing created idea version");
    known.push({ id: item.id, updatedAt: item.updatedAt });
  }
  return known;
}

async function openPopulatedBoard(page: Page) {
  await page.reload();
  await waitForWorkspace(page);
  const board = page.getByRole("region", { name: "Lists board" });
  for (const title of ideas) await expect(board.getByText(title, { exact: true })).toBeVisible();
  await board.getByRole("button", { name: "Search your lists", exact: true }).click();
  const search = board.getByRole("textbox", { name: "Search your lists", exact: true });
  await search.fill("picnic");
  const found = board.getByRole("list", { name: "Found ideas" }).getByRole("listitem");
  await expect(found).toHaveCount(1);
  await expect(found).toContainText("Playwright picnic");
  await search.press("Escape");
  for (const title of ideas) await expect(board.getByText(title, { exact: true })).toBeVisible();
  await button(page, "Lists settings").click();
  await expect(button(page, "Stop sharing")).toBeVisible();
}

async function rename(page: Page, from: string, to: string) {
  await section(page, from).click();
  const input = page.getByLabel("Section name", { exact: true });
  await input.fill(to);
  await input.press("Enter");
}

test("shared section edits merge after a conflict without downloading unchanged ideas", async ({ page, browser }) => {
  const { email, password, peerEmail, peerPassword } = readFixture();
  const other = await browser.newContext({ baseURL: APP_URL });
  try {
    await independentClient(page.context(), "192.0.2.210");
    let holdNextEdit = false;
    await independentClient(other, "192.0.2.211", async (request) => {
      if (!holdNextEdit || request.url() !== settings || request.method() !== "PUT") return;
      // Let the owner commit against the peer's revision before forwarding the peer's first edit.
      holdNextEdit = false;
      const committed = page.waitForResponse((response) =>
        response.url() === settings && response.request().method() === "PUT",
      );
      await rename(page, "Watch", "Playwright films");
      expect((await committed).status()).toBe(204);
    });
    const peer = await other.newPage();
    await signIn(page, email, password, "/lists");
    await signIn(peer, peerEmail, peerPassword, "/lists");
    const known = await shareBoard(page, peer);
    await openPopulatedBoard(page);
    await openPopulatedBoard(peer);

    holdNextEdit = true;
    const responses: Response[] = [];
    peer.on("response", (response) => {
      if ([settings, sync].includes(response.url()) && response.request().method() !== "OPTIONS") responses.push(response);
    });
    const retried = peer.waitForResponse((response) => response.url() === settings && response.status() === 204);
    await rename(peer, "Cook", "Playwright recipes");
    await retried;
    expect(responses.map((response) => response.status())).toEqual([409, 200, 204]);
    const refresh = responses[1];
    if (!refresh || refresh.url() !== sync) throw new Error("Missing conflict sync");
    expect(refresh.request().postDataJSON()).toEqual({ known });
    expect(await refresh.json()).toMatchObject({ ids: known.map(({ id }) => id), items: [] });

    for (const member of [page, peer]) {
      const reloaded = member.waitForRequest((request) => request.url() === sync && request.method() === "POST");
      await openPopulatedBoard(member);
      const { known: kept } = (await reloaded).postDataJSON() as { known: typeof known };
      expect(kept.map(({ id }) => id).sort()).toEqual(known.map(({ id }) => id).sort());
      await expect(section(member, "Playwright films")).toBeVisible();
      await expect(section(member, "Playwright recipes")).toBeVisible();
    }
  } finally {
    await other.close();
  }
});
