/** Web E2EE modules wrapped for the platform-agnostic E2eeProvider interface from @workspace/calendar-client. */
import type { E2eeProvider } from "@workspace/calendar-client";
import { getActiveE2eeSession } from "./e2ee-session";
import type {
  CalendarEvent,
  EventCategory,
  EventWireRequest,
  NameWireRequest,
  CreateCalendarRequest,
  UpdateCalendarRequest,
  CreateCategoryRequest,
  UpdateCategoryRequest,
  CreateEventRequest,
  UpdateEventRequest,
} from "@workspace/calendar-core";
import {
  getLegacyAccountKeys,
  hydrateEncryptedName,
  openEncryptedEvent,
  openEncryptedEvents,
  type EncryptedNameRecord,
} from "@workspace/e2ee";
import {
  createBlindIndexTokens,
  decryptJsonPayload,
  encryptJsonPayload,
  generateSharedKey,
  importSharedKey,
  parseEncryptedJsonPayload,
} from "./e2ee-crypto";
import {
  encryptReminderLead,
  encryptReminderTitle,
  resealReminderValue,
} from "./e2ee-notification-title";
import {
  getStoredE2eeDevice,
  markStoredEventContentBound,
  compareAndReplaceStoredRetainedProgress,
} from "./e2ee-storage";
import {
  attachCalendarEncryptionShadow,
  attachCategoryEncryptionShadow,
  attachEventEncryptionShadow,
  getEncryptionSession as getE2eeSession,
} from "./e2ee-payloads";

const contentDecrypter = { decryptJsonPayload };

export class WebE2eeProvider implements E2eeProvider {
  private boundSessions = new WeakMap<
    NonNullable<Awaited<ReturnType<typeof getE2eeSession>>>,
    Promise<boolean>
  >();

  async attachEventEncryptionShadow<
    T extends CreateEventRequest | UpdateEventRequest,
  >(request: T, eventId: string): Promise<EventWireRequest<T>> {
    return attachEventEncryptionShadow(request, eventId);
  }

  async attachCalendarEncryptionShadow<
    T extends CreateCalendarRequest | UpdateCalendarRequest,
  >(request: T): Promise<NameWireRequest<T>> {
    return attachCalendarEncryptionShadow(request);
  }

  async attachCategoryEncryptionShadow<
    T extends CreateCategoryRequest | UpdateCategoryRequest,
  >(request: T): Promise<NameWireRequest<T>> {
    return attachCategoryEncryptionShadow(request);
  }

  async hydrateEncryptedCalendar<T extends EncryptedNameRecord>(
    calendar: T,
  ): Promise<T> {
    const session = calendar.encryptedName ? await getE2eeSession() : null;
    return hydrateEncryptedName(
      session ? contentDecrypter : null,
      session,
      "calendar",
      calendar,
    );
  }

  async hydrateEncryptedCategory(
    category: EventCategory,
  ): Promise<EventCategory> {
    const session = category.encryptedName ? await getE2eeSession() : null;
    return hydrateEncryptedName(
      session ? contentDecrypter : null,
      session,
      "category",
      category,
    );
  }

  async hasActiveSession(): Promise<boolean> {
    return (await getE2eeSession()) !== null;
  }

  async captureSessionGuard(): Promise<() => boolean> {
    const session = await getE2eeSession();
    return () => session !== null && getActiveE2eeSession() === session;
  }

  async holdsRetiredKey(): Promise<boolean> {
    const session = await getE2eeSession();
    return session !== null && getLegacyAccountKeys(session.accountKey).length > 0;
  }

  async readRetainedContentProgress(
    isCurrent: () => boolean,
  ): Promise<string | null> {
    const session = await getE2eeSession();
    if (!session || !isCurrent() || getActiveE2eeSession() !== session)
      throw new Error("Account session changed.");
    const record = await getStoredE2eeDevice(session.userId);
    if (!isCurrent() || getActiveE2eeSession() !== session)
      throw new Error("Account session changed.");
    return record?.userId === session.userId &&
      record.deviceId === session.deviceId &&
      typeof record.retainedContentProgress === "string"
      ? record.retainedContentProgress
      : null;
  }

  async compareAndReplaceRetainedContentProgress(
    expected: string | null,
    encrypted: string,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const session = await getE2eeSession();
    if (!session) return false;
    return compareAndReplaceStoredRetainedProgress(
      session.userId,
      session.deviceId,
      expected,
      encrypted,
      () => isCurrent() && getActiveE2eeSession() === session,
    );
  }

  private refusesUnboundContentFor(
    session: NonNullable<Awaited<ReturnType<typeof getE2eeSession>>>,
  ): Promise<boolean> {
    let bound = this.boundSessions.get(session);
    if (!bound) {
      bound = getStoredE2eeDevice(session.userId).then(
        (record) => record?.eventContentBound === true,
        (error: unknown) => {
          this.boundSessions.delete(session);
          throw error;
        },
      );
      this.boundSessions.set(session, bound);
    }
    return bound;
  }

  async markEventContentBound(): Promise<void> {
    const session = await getE2eeSession();
    if (!session || (await this.refusesUnboundContentFor(session))) return;
    await markStoredEventContentBound(session.userId);
    this.boundSessions.set(session, Promise.resolve(true));
  }

  async refusesUnboundContent(): Promise<boolean> {
    const session = await getE2eeSession();
    return session ? this.refusesUnboundContentFor(session) : false;
  }

  async hydrateEncryptedEvent(event: CalendarEvent): Promise<CalendarEvent> {
    const session = event.encryptedContent ? await getE2eeSession() : null;
    return openEncryptedEvent(
      session ? contentDecrypter : null,
      session,
      event,
      session ? await this.refusesUnboundContentFor(session) : false,
    );
  }

  async hydrateEncryptedEvents(
    events: CalendarEvent[],
  ): Promise<CalendarEvent[]> {
    const session = events.some((event) => event.encryptedContent) ? await getE2eeSession() : null;
    return openEncryptedEvents(
      session ? contentDecrypter : null,
      session,
      events,
      session ? await this.refusesUnboundContentFor(session) : false,
    );
  }

  async createBlindIndexTokens(value: string): Promise<string[]> {
    const session = await getE2eeSession();
    if (!session) {
      return [];
    }
    return createBlindIndexTokens(session.blindIndexKey, value);
  }

  async encryptJson(value: unknown, aad: string): Promise<string> {
    const session = await getE2eeSession();
    if (!session) {
      throw new Error("Encrypted data is not unlocked on this device.");
    }
    return JSON.stringify(
      await encryptJsonPayload(session.accountKey, value, aad),
    );
  }

  async decryptJson(encrypted: string, aad: string): Promise<unknown> {
    const session = await getE2eeSession();
    const payload = parseEncryptedJsonPayload(encrypted);
    if (!session || !payload) {
      return null;
    }
    return decryptJsonPayload<unknown>(session.accountKey, payload, aad).catch(
      () => null,
    );
  }

  async createSharedKey(): Promise<Uint8Array> {
    return generateSharedKey();
  }

  async encryptJsonWithKey(
    key: Uint8Array,
    value: unknown,
    aad: string,
  ): Promise<string> {
    return JSON.stringify(
      await encryptJsonPayload(await importSharedKey(key), value, aad),
    );
  }

  async decryptJsonWithKey(
    key: Uint8Array,
    encrypted: string,
    aad: string,
  ): Promise<unknown> {
    const payload = parseEncryptedJsonPayload(encrypted);
    if (!payload) return null;
    return importSharedKey(key)
      .then((shared) => decryptJsonPayload<unknown>(shared, payload, aad))
      .catch(() => null);
  }
  async resealNotificationValue(
    eventId: string,
    kind: "title" | "lead",
    encrypted: string,
  ): Promise<string | null> {
    return resealReminderValue(eventId, kind, encrypted);
  }

  async encryptNotificationLead(
    eventId: string,
    minutesBefore: number,
  ): Promise<string | undefined> {
    return encryptReminderLead(eventId, minutesBefore);
  }

  async encryptNotificationTitle(
    eventId: string,
    title: string,
  ): Promise<string | undefined> {
    return (await encryptReminderTitle(eventId, title)) ?? undefined;
  }
}
