import { describe, expect, it } from "@jest/globals";
import type { CalendarEvent } from "@workspace/calendar-core";
import { NoopE2eeProvider, withDecryptedEventContent } from "@workspace/e2ee";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

class OpeningProvider extends NoopE2eeProvider {
  async captureSessionGuard() {
    return () => true;
  }
  async hydrateEncryptedEvent(event: CalendarEvent) {
    const content = await this.decryptJson(String(event.encryptedContent));
    if (!content) throw new Error("cannot open");
    return withDecryptedEventContent(event, content);
  }
  async decryptJson(encrypted: string) {
    return encrypted.startsWith("sealed:") ? JSON.parse(encrypted.slice("sealed:".length)) : null;
  }
  async encryptJson(value: unknown) {
    return `sealed:${JSON.stringify(value)}`;
  }
}

const sealed = (content: object) => `sealed:${JSON.stringify(content)}`;

const row = (id: string, encryptedContent: string, categoryId: string | null = null) => ({
  id,
  title: "",
  encryptedContent,
  encryptionState: "encrypted",
  categoryId,
  calendarId: "cal-1",
  userId: "user-1",
  start: "2026-11-02T09:00:00.000Z",
  end: "2026-11-02T10:00:00.000Z",
});

/** A fake API that stores a re-seal only over the ciphertext it still holds. */
function setup(pages: ReturnType<typeof row>[][]) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const calls: string[] = [];
  const stored = new Map(pages.flat().map((event) => [event.id, event]));
  spyOnRequests(client, "get").mockImplementation(async (path: string) => {
    const url = new URL(path, "https://api.test");
    if (!url.pathname.endsWith("/search-corpus")) return { ...stored.get(url.pathname.split("/").pop() ?? "") } as never;
    const index = pages.findIndex((page) => page.at(-1)?.id === url.searchParams.get("afterId")) + 1;
    return {
      events: pages[index] ?? [],
      nextAfterId: index + 1 < pages.length ? pages[index]?.at(-1)?.id : null,
    } as never;
  });
  const post = spyOnRequests(client, "post").mockImplementation(async (path: string, body: unknown) => {
    const id = path.split("/").at(-2) ?? "";
    const { encryptedContent, expectedEncryptedContent } = body as Record<string, string>;
    if (stored.get(id)?.encryptedContent !== expectedEncryptedContent) throw { statusCode: 409, error: "Conflict", message: "changed" };
    calls.push(`seal ${id}`);
    stored.set(id, row(id, encryptedContent ?? ""));
    return {} as never;
  });
  spyOnRequests(client, "delete").mockImplementation(async (path: string) => {
    calls.push(`delete ${path}`);
    return { success: true } as never;
  });
  const content = (id: string) => JSON.parse(String(stored.get(id)?.encryptedContent).slice("sealed:".length)) as unknown;
  return { calls, post, stored, content, service: new CalendarApiService(client, new OpeningProvider()) };
}

describe("deleteCategory", () => {
  it("takes the category out of every event that carries it before deleting it", async () => {
    const gym = { title: "Gym", description: "Legs", color: "green", invited: ["guest@example.com"], laterField: 1 };
    const { calls, content, service } = setup([
      [
        row("a", sealed({ ...gym, categoryId: "cat-1" })),
        row("b", sealed({ title: "Lunch", categoryId: "cat-2" })),
      ],
      [row("c", sealed({ title: "Run", categoryId: "cat-1" }))],
    ]);

    await service.deleteCategory("cat-1");

    expect(calls).toEqual(["seal a", "seal c", "delete /api/categories/cat-1"]);
    expect(content("a")).toEqual(gym);
    expect(content("c")).toEqual({ title: "Run" });
  });

  it("keeps what another device saved while the category was being deleted", async () => {
    const newer = { title: "Dentist", location: "New street 99", description: "Bring the card" };
    const { content, post, stored, service } = setup([[row("a", sealed({ title: "Dentist", location: "Old street 1", categoryId: "cat-1" }))]]);
    const seal = post.getMockImplementation();
    post.mockImplementationOnce(async (...request) => {
      stored.set("a", row("a", sealed({ ...newer, categoryId: "cat-1" })));
      return seal?.(...request) as never;
    });

    await service.deleteCategory("cat-1");

    expect(content("a")).toEqual(newer);
  });

  it("stops before writing the next event or deleting the category if a write fails", async () => {
    const { service, post, calls } = setup([["a", "b"].map((id) =>
      row(id, sealed({ title: id, categoryId: "cat-1" })),
    )]);
    post.mockRejectedValueOnce(new Error("offline"));
    await expect(service.deleteCategory("cat-1")).rejects.toBeDefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("leaves an event it cannot open alone, so its title is never overwritten", async () => {
    const { calls, service } = setup([[row("a", "unreadable", "cat-1")]]);

    await service.deleteCategory("cat-1");

    expect(calls).toEqual(["delete /api/categories/cat-1"]);
  });
});
