import { describe, expect, it, jest } from "@jest/globals";
import type { CalendarEvent, UpdateEventRequest } from "@workspace/calendar-core";
import { NoopE2eeProvider, withDecryptedEventContent } from "@workspace/e2ee";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

class OpeningProvider extends NoopE2eeProvider {
  async hydrateEncryptedEvent(event: CalendarEvent) {
    if (!String(event.encryptedContent).startsWith("sealed:")) {
      throw new Error("cannot open");
    }
    return withDecryptedEventContent(
      event,
      JSON.parse(String(event.encryptedContent).slice("sealed:".length)),
    );
  }
  async attachEventEncryptionShadow<T>(request: T) {
    return request as never;
  }
}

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

function setup(pages: ReturnType<typeof row>[][]) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const calls: string[] = [];
  spyOnRequests(client, "get").mockImplementation(async (path: string) => {
    const afterId = new URL(path, "https://api.test").searchParams.get("afterId");
    const index = pages.findIndex((page) => page.at(-1)?.id === afterId) + 1;
    return {
      events: pages[index] ?? [],
      nextAfterId: index + 1 < pages.length ? pages[index]?.at(-1)?.id : null,
    } as never;
  });
  const put = spyOnRequests(client, "put").mockImplementation(async (path: string, body: unknown) => {
    calls.push(`put ${path}`);
    return { ...row(path.split("/").pop() ?? "", ""), ...(body as object) } as never;
  });
  spyOnRequests(client, "delete").mockImplementation(async (path: string) => {
    calls.push(`delete ${path}`);
    return { success: true } as never;
  });
  return { calls, put, service: new CalendarApiService(client, new OpeningProvider()) };
}

describe("deleteCategory", () => {
  it("re-seals every event that carries the category before deleting it", async () => {
    const { calls, put, service } = setup([
      [
        row("a", `sealed:${JSON.stringify({ title: "Gym", description: "Legs", categoryId: "cat-1", color: "green", invited: ["guest@example.com"] })}`),
        row("b", `sealed:${JSON.stringify({ title: "Lunch", categoryId: "cat-2" })}`),
      ],
      [row("c", `sealed:${JSON.stringify({ title: "Run", categoryId: "cat-1" })}`)],
    ]);

    await service.deleteCategory("cat-1");

    expect(calls).toEqual(["put /api/events/a", "put /api/events/c", "delete /api/categories/cat-1"]);
    expect(put.mock.calls[0]?.[1] as UpdateEventRequest).toEqual({
      title: "Gym",
      description: "Legs",
      location: "",
      color: "green",
      categoryId: "",
      invited: ["guest@example.com"],
      attendees: [],
    });
  });

  it("stops before writing the next event or deleting the category if a write fails", async () => {
    const { service, put, calls } = setup([["a", "b"].map((id) =>
      row(id, `sealed:${JSON.stringify({ title: id, categoryId: "cat-1" })}`),
    )]);
    put.mockRejectedValueOnce(new Error("offline"));
    await expect(service.deleteCategory("cat-1")).rejects.toBeDefined();
    expect(put).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("leaves an event it cannot open alone, so its title is never overwritten", async () => {
    const { calls, service } = setup([[row("a", "unreadable", "cat-1")]]);

    await service.deleteCategory("cat-1");

    expect(calls).toEqual(["delete /api/categories/cat-1"]);
  });
});
