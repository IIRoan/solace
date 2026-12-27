import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";
import { DEFAULT_RIFTBOUND_PREFERENCES } from "@workspace/calendar-core/riftbound-settings";

class SealingProvider extends NoopE2eeProvider {
  constructor(private readonly opens = true) {
    super();
  }
  async hasActiveSession() {
    return true;
  }
  async captureSessionGuard() {
    return () => true;
  }
  async encryptJson(value: unknown, aad: string) {
    return `sealed(${aad}):${JSON.stringify(value)}`;
  }
  async decryptJson(encrypted: string, aad: string) {
    const prefix = `sealed(${aad}):`;
    return this.opens && encrypted.startsWith(prefix)
      ? (JSON.parse(encrypted.slice(prefix.length)) as unknown)
      : null;
  }
}

const serverDefaults = {
  id: "settings-1",
  userId: "user-1",
  theme: "light",
  defaultView: "week",
  weekStartDay: 1,
  timezone: "Europe/Amsterdam",
  timeFormat: "24h",
  workingHoursStart: 540,
  workingHoursEnd: 1020,
  workingDays: "[1,2,3,4,5]",
  emailNotifications: true,
  pushNotifications: true,
  browserNotifications: true,
  reminderSound: true,
  defaultEventDuration: 60,
  defaultCalendarId: null,
  compactView: false,
  showWeekNumbers: false,
  showDeclinedEvents: false,
  encryptedPreferences: null as string | null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

function sealed(preferences: object) {
  return `sealed(user-settings:v1):${JSON.stringify(preferences)}`;
}

function setup(stored: Partial<typeof serverDefaults>, e2ee = new SealingProvider()) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const row = { ...serverDefaults, ...stored };
  const get = spyOnRequests(client, "get").mockResolvedValue(row as never);
  const put = spyOnRequests(client, "put").mockImplementation(
    async (_path: string, body: unknown) =>
      ({ ...row, ...(body as object) }) as never,
  );
  return { get, put, service: new CalendarApiService(client, e2ee) };
}

describe("sealed user settings", () => {
  it("shows the opened preferences over the defaults the server keeps", async () => {
    const { service } = setup({
      encryptedPreferences: sealed({ theme: "dark", weekStartDay: 0, unknown: 1, compactView: "yes" }),
    });

    const settings = await service.getUserSettings();

    expect(settings).toMatchObject({ theme: "dark", weekStartDay: 0, compactView: false });
    expect(settings).not.toHaveProperty("encryptedPreferences");
    expect(settings).not.toHaveProperty("unknown");
  });

  it("sends app preferences only sealed, merged onto the current ones", async () => {
    const stored = sealed({ theme: "dark", showWeekNumbers: true });
    const { put, service } = setup({ encryptedPreferences: stored });

    await service.updateUserSettings({ weekStartDay: 0, timezone: "UTC" });

    const body = put.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toEqual({
      timezone: "UTC",
      encryptedPreferences: expect.any(String),
      expectedEncryptedPreferences: stored,
    });
    const blob = JSON.parse(
      String(body.encryptedPreferences).replace("sealed(user-settings:v1):", ""),
    ) as Record<string, unknown>;
    expect(blob).toMatchObject({ theme: "dark", showWeekNumbers: true, weekStartDay: 0 });
  });

  it("keeps preference keys a newer client wrote when it saves its own change", async () => {
    const server = statefulServer({
      encryptedPreferences: sealed({ theme: "dark", futureKey: { nested: true } }),
    });

    await server.service.updateUserSettings({ weekStartDay: 0 });

    expect(server.preferences()).toMatchObject({
      theme: "dark",
      weekStartDay: 0,
      futureKey: { nested: true },
    });
  });

  it("keeps values only a newer client understands, in fields this one knows too", async () => {
    const listSections = [{ id: "1".repeat(32), label: "Hikes", color: "#112233", icon: "icon-from-later" }];
    const lists = { country: "NL", animeSite: "", watchSite: "", hideLater: true };
    const server = statefulServer({ encryptedPreferences: sealed({ listSections, lists }) });

    expect((await server.service.getUserSettings()).lists?.country).toBe("NL");
    await server.service.updateUserSettings({ compactView: true });

    expect(server.preferences()).toMatchObject({ compactView: true, listSections, lists });
  });

  it("resets every choice in one write and keeps what the account holds", async () => {
    const records = {
      riftboundImportedIds: ["event-1"],
      eventContentBound: true,
      listSections: [{ id: "1".repeat(32), label: "Hikes", color: "teal" }],
      listPicturesVersion: 2,
      listDateEvents: { ["2".repeat(32)]: { start: "2027-01-10T18:00:00.000Z", end: "2027-01-10T20:00:00.000Z" } },
      futureKey: 1,
    };
    const lists = { country: "NL", animeSite: "", watchSite: "" };
    const server = statefulServer({
      timeFormat: "12h",
      emailNotifications: false,
      encryptedPreferences: sealed({ theme: "dark", weekStartDay: 0, lists, defaultReminderMinutes: 0, ...records }),
    });

    await server.service.resetUserSettings();

    expect(server.preferences()).toEqual(records);
    expect(server.row).toMatchObject({ timeFormat: "24h", emailNotifications: true, defaultCalendarId: null });
    expect(await server.service.getUserSettings()).toMatchObject({ theme: "light", weekStartDay: 1 });
  });

  it("round-trips the keyboard shortcuts switch sealed", async () => {
    const server = statefulServer({});

    await server.service.updateUserSettings({ keyboardShortcuts: false });

    expect(server.preferences()).toMatchObject({ keyboardShortcuts: false });
    expect(server.row).not.toHaveProperty("keyboardShortcuts");
    expect((await server.service.getUserSettings()).keyboardShortcuts).toBe(false);
  });

  it("keeps week numbers and compact view sealed beside the preferences already there", async () => {
    const server = statefulServer({
      encryptedPreferences: sealed({ theme: "dark", weekStartDay: 0, futureKey: 1 }),
    });

    await server.service.updateUserSettings({ showWeekNumbers: true });
    await server.service.updateUserSettings({ compactView: true });

    expect(server.preferences()).toMatchObject({
      theme: "dark",
      weekStartDay: 0,
      futureKey: 1,
      showWeekNumbers: true,
      compactView: true,
    });
    expect(server.row).toMatchObject({ showWeekNumbers: false, compactView: false });
    expect(await server.service.getUserSettings()).toMatchObject({
      showWeekNumbers: true,
      compactView: true,
    });
  });

  it("keeps Lists settings with the account, sealed, so every device opens the same ones", async () => {
    const lists = { country: "NL", animeSite: "https://anime.example.com/search?q={title}", watchSite: "" };
    const server = statefulServer({});

    await server.service.updateUserSettings({ lists });

    expect(server.preferences()).toMatchObject({ lists });
    expect(server.row).not.toHaveProperty("lists");
    expect((await server.service.getUserSettings()).lists).toEqual(lists);
  });

  it("seals the Riot ID and frequent stores instead of sending readable integration settings", async () => {
    const riftbound = { ...DEFAULT_RIFTBOUND_PREFERENCES, riotId: "Fixture User#EU" };
    const { put, service } = setup({});
    await service.updateUserSettings({ riftbound });
    expect(put.mock.calls[0]?.[1]).not.toHaveProperty("riftbound");
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      encryptedPreferences: expect.stringContaining('"riftbound"'),
    });
    const opened = setup({ encryptedPreferences: sealed({ riftbound }) });
    expect((await opened.service.getUserSettings()).riftbound).toEqual(riftbound);
  });

  it("does not send sealed settings after its account scope expires during encryption", async () => {
    let current = true;
    const provider = new SealingProvider();
    jest.spyOn(provider, "encryptJson").mockImplementation(async () => {
      current = false;
      return "opaque-ciphertext";
    });
    const { put, service } = setup({}, provider);
    await expect(service.updateUserSettings({ riftbound: DEFAULT_RIFTBOUND_PREFERENCES }, () => current)).rejects.toBeDefined();
    expect(put).not.toHaveBeenCalled();
  });

  it("leaves readable-only updates as they were", async () => {
    const { get, put, service } = setup({});

    await service.updateUserSettings({ timeFormat: "12h", defaultCalendarId: null });

    expect(get).not.toHaveBeenCalled();
    expect(put.mock.calls[0]?.[1]).toEqual({ timeFormat: "12h", defaultCalendarId: null });
  });

  it("never overwrites preferences this device cannot open", async () => {
    const { put, service } = setup(
      { encryptedPreferences: sealed({ theme: "dark" }) },
      new SealingProvider(false),
    );

    await expect(service.updateUserSettings({ theme: "system" })).rejects.toMatchObject({
      message: "Your settings could not be unlocked on this device.",
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses app preference writes without an unlocked session", async () => {
    const { put, service } = setup({}, new NoopE2eeProvider() as SealingProvider);

    await expect(service.updateUserSettings({ theme: "dark" })).rejects.toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects values the server used to refuse before sending anything", async () => {
    const { get, put, service } = setup({});

    await expect(service.updateUserSettings({ workingDays: "[9]" })).rejects.toMatchObject({
      message: "Working days must be a JSON array of numbers 0-6",
    });
    await expect(
      service.updateUserSettings({ workingHoursStart: 900, workingHoursEnd: 600 }),
    ).rejects.toMatchObject({
      message: "Working hours start must be before working hours end",
    });
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("seals plaintext preferences once and then leaves them", async () => {
    const plaintext = setup({ theme: "dark", compactView: true });
    await expect(plaintext.service.ensureSealedUserSettings()).resolves.toBe(true);
    expect(plaintext.put.mock.calls[0]?.[1]).toEqual({
      encryptedPreferences: expect.stringContaining('"theme":"dark"'),
      expectedEncryptedPreferences: null,
    });

    const done = setup({ encryptedPreferences: sealed({ theme: "dark" }) });
    await expect(done.service.ensureSealedUserSettings()).resolves.toBe(false);
    expect(done.put).not.toHaveBeenCalled();
  });

  it("sends nothing once another account took over while a request was prepared", async () => {
    const fetched = jest.spyOn(globalThis, "fetch");
    let prepared = 0;
    for (const write of [
      (service: CalendarApiService) => service.ensureSealedUserSettings(),
      (service: CalendarApiService) => service.updateUserSettings({ theme: "dark" }),
    ]) {
      const client = new HttpClient({
        baseURL: "https://api.test",
        retries: 0,
        getHeaders: async () => {
          prepared += 1;
          service.setE2eeProvider(new SealingProvider());
          return {};
        },
      });
      const service = new CalendarApiService(client, new SealingProvider());
      await expect(write(service)).rejects.toBeTruthy();
    }
    expect(prepared).toBe(2);
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it("keeps both of two quick changes, since writes on one device run one at a time", async () => {
    const server = statefulServer({});

    await Promise.all([
      server.service.updateUserSettings({ theme: "dark" }),
      server.service.updateUserSettings({ weekStartDay: 0 }),
    ]);

    expect(server.preferences()).toMatchObject({ theme: "dark", weekStartDay: 0 });
  });

  it("merges onto another device's newer preferences when the server refuses a stale write", async () => {
    const server = statefulServer({ encryptedPreferences: sealed({ theme: "dark" }) });
    server.beforeNextWrite(() => {
      server.row.encryptedPreferences = sealed({ theme: "dark", compactView: true });
    });

    await server.service.updateUserSettings({ weekStartDay: 0 });

    expect(server.preferences()).toMatchObject({ compactView: true, weekStartDay: 0 });
  });
});

describe("the UTC every account starts with", () => {
  const deviceZone = (timeZone: string) =>
    jest
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);
  beforeEach(() => void deviceZone("America/New_York"));
  afterEach(() => void jest.restoreAllMocks());

  it("becomes this device's zone, also long after other settings were saved", async () => {
    const server = statefulServer({
      timezone: "UTC",
      encryptedPreferences: sealed({ theme: "dark" }),
      updatedAt: "2026-11-30T21:11:42.000Z",
    });

    await expect(server.service.adoptDeviceTimezone()).resolves.toBe(true);

    expect(server.row.timezone).toBe("America/New_York");
    expect(server.preferences()).toEqual({ theme: "dark" });
    await expect(server.service.adoptDeviceTimezone()).resolves.toBe(false);
  });

  it("stays when the user picked it", async () => {
    const server = statefulServer({ timezone: "America/New_York" });
    await server.service.updateUserSettings({ timezone: "UTC" });

    await expect(server.service.adoptDeviceTimezone()).resolves.toBe(false);

    expect(server.row.timezone).toBe("UTC");
  });

  it("stays while the preferences that may say it was picked do not open", async () => {
    const { put, service } = setup(
      { timezone: "UTC", encryptedPreferences: sealed({ utcChosen: true }) },
      new SealingProvider(false),
    );

    await expect(service.adoptDeviceTimezone()).resolves.toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it("leaves any other zone alone, and asks nothing on a device that runs on UTC itself", async () => {
    const settled = setup({ timezone: "Asia/Tokyo" });
    await expect(settled.service.adoptDeviceTimezone()).resolves.toBe(false);
    expect(settled.put).not.toHaveBeenCalled();

    deviceZone("UTC");
    const utcDevice = setup({ timezone: "UTC" });
    await expect(utcDevice.service.adoptDeviceTimezone()).resolves.toBe(false);
    expect(utcDevice.get).not.toHaveBeenCalled();
  });

  it("is replaced again after a settings reset", async () => {
    const server = statefulServer({ encryptedPreferences: sealed({ utcChosen: true }) });

    await server.service.resetUserSettings();

    expect(server.row.timezone).toBe("America/New_York");
  });
});

/** A fake /api/settings that refuses a sealed write merged onto preferences it no longer holds, as the API does. */
function statefulServer(stored: Partial<typeof serverDefaults>) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const row = { ...serverDefaults, ...stored };
  let interleave: (() => void) | null = null;
  spyOnRequests(client, "get").mockImplementation(async () => ({ ...row }) as never);
  spyOnRequests(client, "put").mockImplementation(async (_path: string, body: unknown) => {
    const { expectedEncryptedPreferences, ...changes } = body as Record<string, unknown>;
    interleave?.();
    interleave = null;
    if (
      expectedEncryptedPreferences !== undefined &&
      expectedEncryptedPreferences !== row.encryptedPreferences
    ) {
      throw { statusCode: 409, message: "Your settings changed on another device. Try again." };
    }
    Object.assign(row, changes);
    return { ...row } as never;
  });
  return {
    row,
    service: new CalendarApiService(client, new SealingProvider()),
    beforeNextWrite: (run: () => void) => {
      interleave = run;
    },
    preferences: () =>
      JSON.parse(
        String(row.encryptedPreferences).replace("sealed(user-settings:v1):", ""),
      ) as Record<string, unknown>,
  };
}
