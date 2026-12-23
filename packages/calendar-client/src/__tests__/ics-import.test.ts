import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";
import {
  MAX_EVENT_CONTENT_LENGTH,
  type CreateEventRequest,
  type UpdateEventRequest,
} from "@workspace/calendar-core";
import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

const icsContent =
  "BEGIN:VCALENDAR\nVERSION:2.0\nX-WR-CALNAME:Private calendar\nBEGIN:VEVENT\nUID:private@example.com\nDTSTART:20260601T090000Z\nDTEND:20260601T100000Z\nSUMMARY:Secret title\nDESCRIPTION:Secret notes\nLOCATION:Secret place\nORGANIZER;CN=Secret Boss:mailto:boss@secret.example\nATTENDEE:mailto:private@example.com\nEND:VEVENT\nEND:VCALENDAR";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

class EncryptingProvider extends NoopE2eeProvider {
  async hasActiveSession() {
    return true;
  }
  async createBlindIndexTokens() {
    return ["opaque-import-id"];
  }
  async attachEventEncryptionShadow<
    T extends CreateEventRequest | UpdateEventRequest,
  >(request: T, eventId: string) {
    const { title, description, location, attendees: _attendees, ...rest } = request;
    return {
      ...rest,
      encryptedContent: `ciphertext:${eventId}`,
      blindIndexTokens: [],
      encryptionKeyVersion: 1,
      invitationContent: {
        title: title ?? "",
        description: description ?? "",
        location: location ?? "",
      },
    };
  }
}

describe("encrypted ICS import", () => {
  it("sends only encrypted event content and opaque identifiers", async () => {
    const fetcher = jest.fn(
      async () =>
        new Response(
          JSON.stringify({ success: true, eventsCreated: 1, eventsTotal: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    globalThis.fetch = fetcher as typeof fetch;
    const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
    const post = spyOnRequests(client, "post");
    const service = new CalendarApiService(client, new EncryptingProvider());
    const result = await service.importICS({
      calendarId: "cal",
      icsContent,
      fileName: "private.ics",
      timezone: "UTC",
    });
    const payload = post.mock.calls[0]?.[1] as { encryptedEvents: Array<{ id: string; encryptedContent: string }> };
    expect(payload).toMatchObject({
      calendarId: "cal",
      encryptedEvents: [{ externalId: "opaque-import-id" }],
    });
    const [entry] = payload.encryptedEvents;
    expect(entry?.id).toMatch(/^[0-9a-f]{32}$/);
    expect(entry?.encryptedContent).toBe(`ciphertext:${entry?.id}`);
    for (const secret of [
      "Secret",
      "secret",
      "private",
      "icsContent",
      "invitationContent",
    ])
      expect(JSON.stringify(payload)).not.toContain(secret);
    expect(result).toMatchObject({
      eventsCreated: 1,
      calendarName: "Private calendar",
      fileName: "private.ics",
    });
  });

  it("keys the series once across three overrides", async () => {
    const provider = new EncryptingProvider();
    const tokens = jest.spyOn(provider, "createBlindIndexTokens");
    const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
    const post = spyOnRequests(client, "post").mockResolvedValue({ eventsCreated: 4 } as never);
    const overrides = ["02", "03", "04"].map((day) =>
      `BEGIN:VEVENT\nUID:private@example.com\nRECURRENCE-ID:202606${day}T090000Z\nDTSTART:202606${day}T110000Z\nDTEND:202606${day}T120000Z\nSUMMARY:Moved\nEND:VEVENT`,
    );
    const file = icsContent.replace("END:VEVENT", ["RRULE:FREQ=DAILY;COUNT=4", "END:VEVENT", ...overrides].join("\n"));
    await new CalendarApiService(client, provider).importICS({ calendarId: "cal", icsContent: file, timezone: "UTC" });
    expect(tokens).toHaveBeenCalledTimes(4);
    expect(post.mock.calls[0]?.[1]).toMatchObject({ encryptedEvents: [{}, ...overrides.map(() => ({ seriesExternalId: "opaque-import-id" }))] });
  });

  it("does not upload ciphertext after the import scope expires during encryption", async () => {
    let current = true;
    class CancellingProvider extends EncryptingProvider {
      async attachEventEncryptionShadow<T extends CreateEventRequest | UpdateEventRequest>(request: T, eventId: string) {
        const result = await super.attachEventEncryptionShadow(request, eventId);
        current = false;
        return result;
      }
    }
    const fetcher = jest.fn<typeof fetch>();
    globalThis.fetch = fetcher;
    const service = new CalendarApiService(new HttpClient({ baseURL: "https://api.test", retries: 0 }), new CancellingProvider());
    await expect(service.importICS({ calendarId: "cal", icsContent, timezone: "UTC" }, () => current)).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("skips an event whose ciphertext is longer than the API takes and imports the rest", async () => {
    class LongNotesProvider extends EncryptingProvider {
      async attachEventEncryptionShadow<T extends CreateEventRequest | UpdateEventRequest>(request: T, eventId: string) {
        const result = await super.attachEventEncryptionShadow(request, eventId);
        const tooLong = request.title === "Long notes" ? "x".repeat(MAX_EVENT_CONTENT_LENGTH + 1) : null;
        return tooLong ? { ...result, encryptedContent: tooLong } : result;
      }
    }
    globalThis.fetch = jest.fn(
      async () =>
        new Response(
          JSON.stringify({ success: true, eventsCreated: 1, eventsTotal: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;
    const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
    const post = spyOnRequests(client, "post");
    const service = new CalendarApiService(client, new LongNotesProvider());
    const twoEvents = icsContent.replace(
      "END:VCALENDAR",
      "BEGIN:VEVENT\nUID:long@example.com\nDTSTART:20260602T090000Z\nDTEND:20260602T100000Z\nSUMMARY:Long notes\nEND:VEVENT\nEND:VCALENDAR",
    );
    const result = await service.importICS({ calendarId: "cal", icsContent: twoEvents, timezone: "UTC" });
    const payload = post.mock.calls[0]?.[1] as { encryptedEvents: unknown[] };
    expect(post).toHaveBeenCalledTimes(1);
    expect(payload.encryptedEvents).toHaveLength(1);
    expect(result).toMatchObject({
      eventsCreated: 1,
      errors: ["An event is too long to import and was skipped."],
    });
  });

  it("fails before uploading when the account key is unavailable", async () => {
    const fetcher = jest.fn<typeof fetch>();
    globalThis.fetch = fetcher;
    const service = new CalendarApiService(
      new HttpClient({ baseURL: "https://api.test", retries: 0 }),
    );
    await expect(
      service.importICS({ calendarId: "cal", icsContent }),
    ).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
