import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: jest.fn(),
}));

jest.mock("@/lib/e2ee-bootstrap", () => ({
  waitForPendingE2eeBootstrap: jest.fn(),
}));

jest.mock("@/lib/e2ee-crypto", () => ({
  encryptJsonPayload: jest.fn(),
}));

import { waitForPendingE2eeBootstrap } from "@/lib/e2ee-bootstrap";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import { encryptJsonPayload } from "@/lib/e2ee-crypto";
import {
  attachCalendarEncryptionShadow,
  attachCategoryEncryptionShadow,
  attachEventEncryptionShadow,
} from "@/lib/e2ee-payloads";

const mockGetActiveE2eeSession = getActiveE2eeSession as jest.MockedFunction<
  typeof getActiveE2eeSession
>;
const mockWaitForPendingE2eeBootstrap =
  waitForPendingE2eeBootstrap as jest.MockedFunction<
    typeof waitForPendingE2eeBootstrap
  >;
const mockEncryptJsonPayload = encryptJsonPayload as jest.MockedFunction<
  typeof encryptJsonPayload
>;

const activeSession = {
  userId: "user-1",
  deviceId: "device-1",
  accountKey: {} as CryptoKey,
  blindIndexKey: {} as CryptoKey,
  activatedAt: new Date("2026-04-22T10:00:00.000Z"),
};

describe("e2ee payload helpers", () => {
  beforeEach(() => {
    mockWaitForPendingE2eeBootstrap.mockReturnValue(null);
    mockGetActiveE2eeSession.mockReturnValue(activeSession);
    mockEncryptJsonPayload.mockResolvedValue({
      version: 1,
      algorithm: "AES-GCM",
      iv: "iv",
      ciphertext: "ciphertext",
    });
  });

  it("refuses to send plaintext content when no active session exists", async () => {
    mockGetActiveE2eeSession.mockReturnValue(null);
    const request = {
      title: "Secret event",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
    };

    await expect(attachEventEncryptionShadow(request, "event-1")).rejects.toThrow(
      "Encryption is not ready",
    );
    await expect(
      attachCalendarEncryptionShadow({ name: "Therapy", color: "blue" }),
    ).rejects.toThrow("Encryption is not ready");
    await expect(
      attachEventEncryptionShadow({ start: request.start, end: request.end }, "event-1"),
    ).resolves.toEqual({ start: request.start, end: request.end });
    await expect(
      attachCalendarEncryptionShadow({ isVisible: false }),
    ).resolves.toEqual({ isVisible: false });
    expect(mockEncryptJsonPayload).not.toHaveBeenCalled();
  });

  it("skips event encryption and drops the blank title", async () => {
    const request = {
      title: "   ",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
    };

    await expect(attachEventEncryptionShadow(request, "event-1")).resolves.toEqual({
      start: request.start,
      end: request.end,
      calendarId: request.calendarId,
    });
    expect(mockEncryptJsonPayload).not.toHaveBeenCalled();
  });

  it("waits for bootstrap before encrypting event payloads", async () => {
    mockGetActiveE2eeSession
      .mockReturnValueOnce(null)
      .mockReturnValue(activeSession);
    mockWaitForPendingE2eeBootstrap.mockReturnValue(
      Promise.resolve(true) as Promise<boolean>,
    );

    const request = {
      title: "Secret event",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
    };

    const result = (await attachEventEncryptionShadow(
      request,
      "event-1",
    )) as typeof request & {
      encryptedContent?: string;
    };

    expect(mockWaitForPendingE2eeBootstrap).toHaveBeenCalled();
    expect(mockEncryptJsonPayload).toHaveBeenCalled();
    expect(result.encryptedContent).toBeDefined();
  });

  it("sends event ciphertext without plaintext content when a session is active", async () => {
    const request = {
      title: "  Secret event  ",
      description: "  hidden agenda  ",
      location: "  Room 7  ",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
    };

    const result = await attachEventEncryptionShadow(request, "event-1");

    expect(mockEncryptJsonPayload).toHaveBeenCalledWith(
      activeSession.accountKey,
      {
        title: "Secret event",
        description: "hidden agenda",
        location: "Room 7",
        color: null,
        categoryId: null,
      },
      "event-content:v2:event-1",
    );
    expect(result).toEqual({
      start: request.start,
      end: request.end,
      calendarId: request.calendarId,
      encryptedContent: JSON.stringify({
        version: 1,
        algorithm: "AES-GCM",
        iv: "iv",
        ciphertext: "ciphertext",
      }),
      encryptionKeyVersion: 2,
      attributesEncrypted: true,
    });
  });

  it("sends calendar name ciphertext without the plaintext name", async () => {
    const request = { name: "  Work  ", color: "blue" };

    const result = await attachCalendarEncryptionShadow(request);

    expect(mockEncryptJsonPayload).toHaveBeenCalledWith(
      activeSession.accountKey,
      { name: "Work" },
      "calendar-name:v1",
    );
    expect(result).toEqual({
      color: request.color,
      encryptedName: JSON.stringify({
        version: 1,
        algorithm: "AES-GCM",
        iv: "iv",
        ciphertext: "ciphertext",
      }),
      encryptionKeyVersion: 1,
    });
    expect(result).not.toHaveProperty("name");
  });

  it("sends category name ciphertext without the plaintext name", async () => {
    const request = { name: "  Personal  ", color: "emerald" };

    const result = await attachCategoryEncryptionShadow(request);

    expect(mockEncryptJsonPayload).toHaveBeenCalledWith(
      activeSession.accountKey,
      { name: "Personal" },
      "category-name:v1",
    );
    expect(result).toEqual({
      color: request.color,
      encryptedName: JSON.stringify({
        version: 1,
        algorithm: "AES-GCM",
        iv: "iv",
        ciphertext: "ciphertext",
      }),
      encryptionKeyVersion: 1,
    });
    expect(result).not.toHaveProperty("name");
  });

  it("adds a transient invitation copy only for a guest the user just added", async () => {
    const result = await attachEventEncryptionShadow({
      title: "Planning",
      start: "2026-05-01T10:00:00.000Z",
      end: "2026-05-01T11:00:00.000Z",
      calendarId: "cal-1",
      participants: [{ email: "guest@example.com", role: "attendee", invite: true }],
    }, "event-1");

    expect(result).not.toHaveProperty("title");
    expect(result.invitationContent).toEqual({ invitees: ["guest@example.com"], title: "Planning" });
    expect(result.participants).toEqual([{ email: "guest@example.com", role: "attendee" }]);
  });
});
