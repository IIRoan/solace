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
import { hydrateEncryptedEventWithoutSession } from "./hydration";
import {
  hydrateEncryptedNameWithoutSession,
  withoutPlaintextEventContent,
  withoutPlaintextName,
  type EncryptedNameRecord,
} from "./payloads";

/** Platform-agnostic interface for E2EE operations; web and native each supply their own crypto backend. */
export interface E2eeProvider {
  /** Swaps the content for ciphertext bound to the stored row `eventId`; throws instead of sending plaintext when no session is active. */
  attachEventEncryptionShadow<
    T extends CreateEventRequest | UpdateEventRequest,
  >(
    request: T,
    eventId: string,
  ): Promise<EventWireRequest<T>>;

  /** Swaps the calendar name for ciphertext; a rename throws when no session is active. */
  attachCalendarEncryptionShadow<
    T extends CreateCalendarRequest | UpdateCalendarRequest,
  >(
    request: T,
  ): Promise<NameWireRequest<T>>;

  /** Swaps the category name for ciphertext; a rename throws when no session is active. */
  attachCategoryEncryptionShadow<
    T extends CreateCategoryRequest | UpdateCategoryRequest,
  >(
    request: T,
  ): Promise<NameWireRequest<T>>;

  /** Returns a placeholder name when this device cannot decrypt it. */
  hydrateEncryptedCalendar<T extends EncryptedNameRecord>(
    calendar: T,
  ): Promise<T>;

  hydrateEncryptedCategory(category: EventCategory): Promise<EventCategory>;

  /** Resolves once any pending bootstrap settles. */
  hasActiveSession(): Promise<boolean>;

  /** Captures this unlock instance; false after sign-out, account switch or replacement keys. */
  captureSessionGuard(): Promise<() => boolean>;

  /** True when the account replaced its key before, so stored content may still need the earlier one. */
  holdsRetiredKey(): Promise<boolean>;

  /** Opaque encrypted migration cursor, scoped to this device/account; never user preferences. */
  readRetainedContentProgress(isCurrent: () => boolean): Promise<string | null>;
  compareAndReplaceRetainedContentProgress(
    expected: string | null,
    encrypted: string,
    isCurrent: () => boolean,
  ): Promise<boolean>;

  /** Refuses unbound event content and feed URLs on this device from now on, also after a restart, until sign-out. */
  markEventContentBound(): Promise<void>;

  /** True once this device refuses unbound content for the signed-in account. */
  refusesUnboundContent(): Promise<boolean>;

  /** Decrypt a single encrypted event for display, or a read-only placeholder when it does not open here. */
  hydrateEncryptedEvent(event: CalendarEvent): Promise<CalendarEvent>;

  /** `hydrateEncryptedEvent` for a list, opening each distinct ciphertext once; an event that fails alone gets the placeholder. */
  hydrateEncryptedEvents(events: CalendarEvent[]): Promise<CalendarEvent[]>;

  /** Keyed tokens of a value, used for ICS import ids; empty when no E2EE session is active. */
  createBlindIndexTokens(value: string): Promise<string[]>;

  /** Seals a JSON value with the account key; throws instead of sending plaintext when no session is active. */
  encryptJson(value: unknown, aad: string): Promise<string>;

  /** Opens a value `encryptJson` sealed; null without a session or when it does not open. */
  decryptJson(encrypted: string, aad: string): Promise<unknown>;

  /** A fresh key outside the account keyring (a shared list's key or an invite secret); throws when the crypto module is unavailable. */
  createSharedKey(): Promise<Uint8Array>;

  /** Seals a JSON value with a key from `createSharedKey`. */
  encryptJsonWithKey(
    key: Uint8Array,
    value: unknown,
    aad: string,
  ): Promise<string>;

  /** Opens a value `encryptJsonWithKey` sealed; null when it does not open. */
  decryptJsonWithKey(
    key: Uint8Array,
    encrypted: string,
    aad: string,
  ): Promise<unknown>;

  /** Returns authenticated current ciphertext unchanged, reseals a retired-key value, or null if unavailable. */
  resealNotificationValue(
    eventId: string,
    kind: "title" | "lead",
    encrypted: string,
  ): Promise<string | null>;

  /** A reminder's lead sealed for the iPhone extension; undefined without a session, so a stored one is kept. */
  encryptNotificationLead(
    eventId: string,
    minutesBefore: number,
  ): Promise<string | undefined>;

  /** An event title sealed for the iPhone extension; undefined without a session or a title. */
  encryptNotificationTitle(
    eventId: string,
    title: string,
  ): Promise<string | undefined>;
}

/** Pre-session provider: content-free writes pass, plaintext content throws instead of leaving the device. */
export class NoopE2eeProvider implements E2eeProvider {
  async attachEventEncryptionShadow<
    T extends CreateEventRequest | UpdateEventRequest,
  >(request: T, _eventId: string): Promise<EventWireRequest<T>> {
    return withoutPlaintextEventContent(request);
  }

  async attachCalendarEncryptionShadow<
    T extends CreateCalendarRequest | UpdateCalendarRequest,
  >(request: T): Promise<NameWireRequest<T>> {
    return withoutPlaintextName(request);
  }

  async attachCategoryEncryptionShadow<
    T extends CreateCategoryRequest | UpdateCategoryRequest,
  >(request: T): Promise<NameWireRequest<T>> {
    return withoutPlaintextName(request);
  }

  async hydrateEncryptedCalendar<T extends EncryptedNameRecord>(
    calendar: T,
  ): Promise<T> {
    return hydrateEncryptedNameWithoutSession("calendar", calendar);
  }

  async hydrateEncryptedCategory(
    category: EventCategory,
  ): Promise<EventCategory> {
    return hydrateEncryptedNameWithoutSession("category", category);
  }

  async hasActiveSession(): Promise<boolean> {
    return false;
  }

  async captureSessionGuard(): Promise<() => boolean> {
    return () => false;
  }

  async holdsRetiredKey(): Promise<boolean> {
    return false;
  }

  async readRetainedContentProgress(
    _isCurrent: () => boolean,
  ): Promise<string | null> {
    return null;
  }

  async compareAndReplaceRetainedContentProgress(
    _expected: string | null,
    _encrypted: string,
    _isCurrent: () => boolean,
  ): Promise<boolean> {
    return false;
  }

  async markEventContentBound(): Promise<void> {}

  async refusesUnboundContent(): Promise<boolean> {
    return false;
  }

  async hydrateEncryptedEvent(event: CalendarEvent): Promise<CalendarEvent> {
    return event;
  }

  async hydrateEncryptedEvents(
    events: CalendarEvent[],
  ): Promise<CalendarEvent[]> {
    return Promise.all(
      events.map((event) =>
        this.hydrateEncryptedEvent(event).catch(() =>
          hydrateEncryptedEventWithoutSession(event),
        ),
      ),
    );
  }

  async createBlindIndexTokens(_value: string): Promise<string[]> {
    return [];
  }

  async encryptJson(_value: unknown, _aad: string): Promise<string> {
    throw new Error("Encrypted data is not unlocked on this device.");
  }

  async decryptJson(_encrypted: string, _aad: string): Promise<unknown> {
    return null;
  }

  async createSharedKey(): Promise<Uint8Array> {
    throw new Error("Encrypted data is not unlocked on this device.");
  }

  async encryptJsonWithKey(
    _key: Uint8Array,
    _value: unknown,
    _aad: string,
  ): Promise<string> {
    throw new Error("Encrypted data is not unlocked on this device.");
  }

  async decryptJsonWithKey(
    _key: Uint8Array,
    _encrypted: string,
    _aad: string,
  ): Promise<unknown> {
    return null;
  }

  async resealNotificationValue(
    _eventId: string,
    _kind: "title" | "lead",
    _encrypted: string,
  ): Promise<string | null> {
    return null;
  }

  async encryptNotificationLead(
    _eventId: string,
    _minutesBefore: number,
  ): Promise<string | undefined> {
    return undefined;
  }

  async encryptNotificationTitle(
    _eventId: string,
    _title: string,
  ): Promise<string | undefined> {
    return undefined;
  }
}
