import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CalendarApiService, type E2eeProvider } from "@workspace/calendar-client";

describe("CalendarApiService encryption wrappers", () => {
  let client: {
    get: jest.Mock;
    post: jest.Mock;
    put: jest.Mock;
    delete: jest.Mock;
  };
  let mockE2ee: {
    attachEventEncryptionShadow: jest.Mock<(req: any, eventId?: string) => Promise<any>>;
    attachCalendarEncryptionShadow: jest.Mock<(req: any) => Promise<any>>;
    attachCategoryEncryptionShadow: jest.Mock<(req: any) => Promise<any>>;
    hydrateEncryptedEvent: jest.Mock<(event: any) => Promise<any>>;
    hydrateEncryptedEvents: jest.Mock<(events: any[]) => Promise<any[]>>;
    createBlindIndexTokens: jest.Mock<(value: string) => Promise<string[]>>;
    hydrateEncryptedCalendar: jest.Mock<(calendar: any) => Promise<any>>;
    hydrateEncryptedCategory: jest.Mock<(category: any) => Promise<any>>;
    hasActiveSession: jest.Mock<() => Promise<boolean>>;
  };
  let service: CalendarApiService;

  beforeEach(() => {
    jest.clearAllMocks();
    client = {
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    };
    mockE2ee = {
      attachEventEncryptionShadow: jest.fn((req: any, _eventId?: string) => Promise.resolve(req)),
      attachCalendarEncryptionShadow: jest.fn((req: any) =>
        Promise.resolve(req),
      ),
      attachCategoryEncryptionShadow: jest.fn((req: any) =>
        Promise.resolve(req),
      ),
      hydrateEncryptedEvent: jest.fn((event: any) =>
        Promise.resolve({
          ...event,
          title: "Decrypted event",
          description: "Hidden agenda",
          location: "Room 7",
        }),
      ),
      hydrateEncryptedEvents: jest.fn((events: any[]) =>
        Promise.all(events.map((e: any) => mockE2ee.hydrateEncryptedEvent(e))),
      ),
      createBlindIndexTokens: jest.fn(() =>
        Promise.resolve(["idx-1", "idx-2"]),
      ),
      hydrateEncryptedCalendar: jest.fn((calendar: any) =>
        Promise.resolve({ ...calendar, name: "Decrypted calendar" }),
      ),
      hydrateEncryptedCategory: jest.fn((category: any) =>
        Promise.resolve({ ...category, name: "Decrypted category" }),
      ),
      hasActiveSession: jest.fn(() => Promise.resolve(true)),
    };
    service = new CalendarApiService(
      client as any,
      mockE2ee as unknown as E2eeProvider,
    );
  });

  it("posts attached event payloads on create", async () => {
    const request = {
      title: "Event",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
    };
    const payload = {
      start: request.start,
      end: request.end,
      calendarId: request.calendarId,
      encryptedContent: "ciphertext",
    };
    mockE2ee.attachEventEncryptionShadow.mockResolvedValue(payload);
    client.post.mockResolvedValue({ id: "event-1" } as never);

    await service.createEvent(request as any);

    const id = mockE2ee.attachEventEncryptionShadow.mock.calls[0]?.[1];
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(mockE2ee.attachEventEncryptionShadow).toHaveBeenCalledWith(request, id);
    expect(client.post).toHaveBeenCalledWith("/api/events", { body: { ...payload, id } });
  });

  it("puts attached event payloads on update", async () => {
    const request = {
      title: "Event",
      description: "",
      location: "",
      color: "blue",
      categoryId: "",
      invited: [],
      attendees: [],
    };
    const payload = { ...request, encryptedContent: "ciphertext" };
    mockE2ee.attachEventEncryptionShadow.mockResolvedValue(payload);
    client.put.mockResolvedValue({ id: "event-1" } as never);

    await service.updateEvent("event-1", request as any);

    expect(mockE2ee.attachEventEncryptionShadow).toHaveBeenCalledWith(request, "event-1");
    expect(client.put).toHaveBeenCalledWith("/api/events/{id}", { path: { id: "event-1" }, body: payload });
  });

  it("decrypts encrypted events on reads", async () => {
    client.get.mockResolvedValue({
      id: "event-1",
      title: "",
      encryptedContent: JSON.stringify({ iv: "iv", ciphertext: "ciphertext" }),
      blindIndexTokens: ["idx-1"],
      encryptionState: "encrypted",
      start: new Date("2026-05-01T10:00:00.000Z"),
      end: new Date("2026-05-01T11:00:00.000Z"),
      calendarId: "cal-1",
      userId: "user-1",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    } as never);

    const result = await service.getEvent("event-1");

    expect(mockE2ee.hydrateEncryptedEvent).toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        title: "Decrypted event",
        encryptedContent: null,
        blindIndexTokens: null,
      }),
    );
  });

  it("normalizes encrypted events when no session is available", async () => {
    // E2EE provider returns placeholder when no session
    mockE2ee.hydrateEncryptedEvent.mockImplementation((event: any) =>
      Promise.resolve({
        ...event,
        title: "Encrypted event",
        description: null,
        location: null,
        encryptionState: "encrypted",
      }),
    );
    client.get.mockResolvedValue({
      id: "event-1",
      title: "",
      encryptedContent: JSON.stringify({ iv: "iv", ciphertext: "ciphertext" }),
      blindIndexTokens: ["idx-1"],
      encryptionState: "encrypted",
      start: new Date("2026-05-01T10:00:00.000Z"),
      end: new Date("2026-05-01T11:00:00.000Z"),
      calendarId: "cal-1",
      userId: "user-1",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    } as never);

    const result = await service.getEvent("event-1");

    expect(result).toEqual(
      expect.objectContaining({
        title: "Encrypted event",
        encryptionState: "encrypted",
        encryptedContent: null,
        blindIndexTokens: null,
        description: null,
        location: null,
      }),
    );
  });

  it("normalizes encrypted events when decryption fails", async () => {
    mockE2ee.hydrateEncryptedEvent.mockRejectedValueOnce(
      new Error("decrypt failed"),
    );
    client.get.mockResolvedValue({
      id: "event-1",
      title: "",
      encryptedContent: JSON.stringify({ iv: "iv", ciphertext: "ciphertext" }),
      blindIndexTokens: ["idx-1"],
      encryptionState: "encrypted",
      start: new Date("2026-05-01T10:00:00.000Z"),
      end: new Date("2026-05-01T11:00:00.000Z"),
      calendarId: "cal-1",
      userId: "user-1",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    } as never);

    const result = await service.getEvent("event-1");

    expect(result).toEqual(
      expect.objectContaining({
        title: "Encrypted event",
        encryptionState: "encrypted",
        encryptedContent: null,
        blindIndexTokens: null,
      }),
    );
  });

  it("seals an invitation copy answered from the calendar, as the mail card does", async () => {
    const staged = {
      id: "event-1",
      title: "Planning",
      externalId: "uid-1",
      isSynced: false,
      subscriptionId: null,
      encryptionState: "plaintext",
      encryptedContent: null,
      start: new Date("2026-05-01T10:00:00.000Z"),
      end: new Date("2026-05-01T11:00:00.000Z"),
      calendarId: "cal-1",
      userId: "user-1",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    };
    client.post
      .mockResolvedValueOnce(staged as never)
      .mockResolvedValueOnce({
        ...staged,
        title: "",
        encryptionState: "encrypted",
        encryptedContent: "sealed",
      } as never);
    mockE2ee.attachEventEncryptionShadow.mockResolvedValueOnce({
      encryptedContent: "sealed",
    });

    await service.respondToInvitation("event-1", "accepted");

    expect(client.post).toHaveBeenNthCalledWith(
      2,
      "/api/events/{id}/seal-encryption",
      { path: { id: "event-1" }, body: { encryptedContent: "sealed" } },
    );
  });

  it("lists readable invitation copies through the corpus with no search words", async () => {
    client.get.mockResolvedValue({ events: [], total: 0, nextOffset: null } as never);

    await service.getEventSearchCorpus({ readableInvitations: true, limit: 100 });

    expect(client.get).toHaveBeenCalledWith(
      "/api/events/search-corpus",
      { query: { limit: 100, readableInvitations: true }, signal: undefined },
    );
  });

  it("normalizes legacy events with ciphertext for UI renders", async () => {
    // For non-encrypted events, hydrateEncryptedEvent should not be called
    // because encryptionState is not "encrypted"
    client.get.mockResolvedValue({
      id: "event-1",
      title: "Visible title",
      encryptedContent: JSON.stringify({ iv: "iv", ciphertext: "ciphertext" }),
      blindIndexTokens: ["idx-1"],
      start: new Date("2026-05-01T10:00:00.000Z"),
      end: new Date("2026-05-01T11:00:00.000Z"),
      calendarId: "cal-1",
      userId: "user-1",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    } as never);

    const result = await service.getEvent("event-1");

    expect(result).toEqual(
      expect.objectContaining({
        title: "Visible title",
        encryptionState: "encrypted",
        encryptedContent: null,
        blindIndexTokens: null,
      }),
    );
  });

  it("posts attached calendar payloads on create", async () => {
    const request = { name: "Work", color: "blue" };
    const payload = { encryptedName: "ciphertext" };
    mockE2ee.attachCalendarEncryptionShadow.mockResolvedValue(payload);
    client.post.mockResolvedValue({ id: "cal-1" } as never);

    await service.createCalendar(request as any);

    expect(mockE2ee.attachCalendarEncryptionShadow).toHaveBeenCalledWith(
      request,
    );
    expect(client.post).toHaveBeenCalledWith("/api/calendars", { body: payload });
  });

  it("puts attached calendar payloads on update", async () => {
    const request = { name: "Work" };
    const payload = { encryptedName: "ciphertext" };
    mockE2ee.attachCalendarEncryptionShadow.mockResolvedValue(payload);
    client.put.mockResolvedValue({ id: "cal-1" } as never);

    await service.updateCalendar("cal-1", request as any);

    expect(mockE2ee.attachCalendarEncryptionShadow).toHaveBeenCalledWith(
      request,
    );
    expect(client.put).toHaveBeenCalledWith("/api/calendars/{id}", { path: { id: "cal-1" }, body: payload });
  });

  it("posts attached category payloads on create", async () => {
    const request = { name: "Personal", color: "emerald" };
    const payload = { encryptedName: "ciphertext" };
    mockE2ee.attachCategoryEncryptionShadow.mockResolvedValue(payload);
    client.post.mockResolvedValue({ id: "cat-1" } as never);

    await service.createCategory(request as any);

    expect(mockE2ee.attachCategoryEncryptionShadow).toHaveBeenCalledWith(
      request,
    );
    expect(client.post).toHaveBeenCalledWith("/api/categories", { body: payload });
  });

  it("puts attached category payloads on update", async () => {
    const request = { name: "Personal" };
    const payload = { encryptedName: "ciphertext" };
    mockE2ee.attachCategoryEncryptionShadow.mockResolvedValue(payload);
    client.put.mockResolvedValue({ id: "cat-1" } as never);

    await service.updateCategory("cat-1", request as any);

    expect(mockE2ee.attachCategoryEncryptionShadow).toHaveBeenCalledWith(
      request,
    );
    expect(client.put).toHaveBeenCalledWith("/api/categories/{id}", { path: { id: "cat-1" }, body: payload });
  });

  it("normalizes calendars for UI renders", async () => {
    client.get.mockResolvedValue({
      calendars: [
        {
          id: "cal-1",
          name: "Work",
          encryptedName: "ciphertext",
          blindIndexTokens: ["idx-1"],
          color: "blue",
          kind: "owned",
          isPublic: false,
          isVisible: true,
          isDefault: false,
          isSyncOnly: false,
          userId: "user-1",
          createdAt: new Date("2026-04-01T10:00:00.000Z"),
          updatedAt: new Date("2026-04-01T10:00:00.000Z"),
        },
      ],
    } as never);

    const result = await service.getCalendars();

    expect(result).toEqual([
      expect.objectContaining({
        id: "cal-1",
        name: "Decrypted calendar",
        encryptionState: "encrypted",
        encryptedName: null,
        blindIndexTokens: null,
      }),
    ]);
  });

  it("normalizes categories for UI renders", async () => {
    client.get.mockResolvedValue({
      categories: [
        {
          id: "cat-1",
          name: "Personal",
          encryptedName: "ciphertext",
          blindIndexTokens: ["idx-1"],
          color: "emerald",
          isActive: true,
          userId: "user-1",
          createdAt: new Date("2026-04-01T10:00:00.000Z"),
          updatedAt: new Date("2026-04-01T10:00:00.000Z"),
        },
      ],
    } as never);

    const result = await service.getCategories();

    expect(result).toEqual([
      expect.objectContaining({
        id: "cat-1",
        name: "Decrypted category",
        encryptionState: "encrypted",
        encryptedName: null,
        blindIndexTokens: null,
      }),
    ]);
  });
});
