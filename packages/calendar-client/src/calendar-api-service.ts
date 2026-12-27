import type { Schema } from "@workspace/api-contracts";
import * as z from "@workspace/calendar-core/zod";
import { loadEventSearchCorpus, readCorpusPages } from "./event-search-corpus";
import { countAccountKeyUse, resealRetainedContent } from "./retained-content";
import type { KeyUseCount } from "./mail-key-use";
import {
  readKeptListItems,
  sealedListItem,
  type SealedListStore,
} from "./sealed-list-store";
import {
  HttpClient,
  type ApiResponse,
  type RequestOptions,
} from "./http-client";
import {
  NoopE2eeProvider,
  hydrateEncryptedEventWithoutSession,
  hydrateEncryptedNameWithoutSession,
  parseEncryptedJsonPayload,
  type E2eeProvider,
  type EncryptedNameRecord,
} from "@workspace/e2ee";
import {
  CLIENT_ERROR,
  BOUND_EVENT_CONTENT_VERSION,
  eventContentAad,
  DEFAULT_CALENDARS,
  EVENT_CONTENT_FIELDS,
  UNEXPECTED_ANSWER_MESSAGE,
  chunkArray,
  isAccountNotFoundError,
  isConnectionFailure,
  partitionCalendarsByKind,
  shouldSealImportedInvitationEncryption,
  parseMailCalendarInvitesFromIcs,
  type MailCalendarInvite,
  type InvitationImportEncryptionPayload,
  encryptedIcsImportEventSchema,
  type EncryptedIcsImportEvent,
  MAX_EVENT_CONTENT_LENGTH,
  DEFAULT_READABLE_SETTINGS,
  USER_SETTINGS_PREFERENCES_AAD,
  pickUserSettingsPreferences,
  type ReadableSettings,
  readUserSettingsPreferences,
  splitUserSettingsUpdate,
  withoutUserSettingsChoices,
  STARTING_TIMEZONE,
  getDeviceTimezone,
  storedEventId,
  newClientEntityId,
  EVENT_CONTENT_UNAVAILABLE_MESSAGE,
  subscriptionUrlAad,
  UNBOUND_SUBSCRIPTION_URL_AAD,
  feedSyncUrl,
  isFeedSyncDue,
  LIST_ITEM_ENCRYPTION_KEY_VERSION,
  listItemAad,
  parseListItemContent,
  base64UrlToBytes,
  listInviteLink,
  listKeyPayload,
  listShareInviteAad,
  listShareKeyAad,
  listShareSettingsAad,
  listShareSettingsPayload,
  listWriteShare,
  mergeListSections,
  parseListInvite,
  parseListKeyPayload,
  parseListShareSettings,
  resolveListSections,
  type ListBoard,
  type ListIdea,
  type ListItemContent,
  type ListLinkPreview,
  type ListSection,
  type ListShareInviteView,
  type ListShareKey,
  type ListShareView,
} from "@workspace/calendar-core";
import type {
  CalendarEvent,
  Calendar,
  EventCategory,
  EventsResponse,
  CreateEventRequest,
  UpdateEventRequest,
  OperationWarning,
  WithOperationWarnings,
  CreateCalendarRequest,
  UpdateCalendarRequest,
  CreateCategoryRequest,
  UpdateCategoryRequest,
  DeleteResponse,
  TrashedCalendarEvent,
  ApiError,
  UserSettings,
  UpdateSettingsRequest,
  PutRecentContactsRequest,
  PutMailSettingsRequest,
  EditRecurringEventRequest,
  CalendarDeleteResponse,
  DeleteCalendarAction,
  RecurrenceDeleteScope,
  CreateNotificationRequest,
  CalendarSubscription,
  RegisterPushDeviceRequest,
  PushDeviceRegistrationResult,
  PushDeviceUnregisterResult,
  PushTestNotificationResult,
  CreateSubscriptionRequest,
  UpdateSubscriptionRequest,
  DeleteSubscriptionResponse,
  SyncSubscriptionResponse,
  ImportICSRequest,
  ImportICSResponse,
  EventSearchCorpusResult,
  EventSearchCorpusParams,
  SolaceProfileLookupRequest,
  SolaceProfileLookupResponse,
  UploadProfileAvatarRequest,
  ProfileAvatarResponse,
} from "@workspace/calendar-core";

import {
  buildRiftboundIcs,
  parseRiftboundEventUrl,
} from "@workspace/calendar-core/riftbound";
import {
  riftboundPreferencesSchema,
  riftboundStoreSchema,
  selectRiftboundEvents,
  type RiftboundPreferences,
  type RiftboundPublicEvent,
} from "@workspace/calendar-core/riftbound-settings";

const SETTINGS_WRITE_RETRIES = 2;
const ICS_SEAL_BATCH_SIZE = 8;
/** The mailbox and everything in it go before the answer comes. */
const DELETE_ACCOUNT_TIMEOUT_MS = 60_000;
/** Checked in full, because clients drop a key that may be the only copy once a deletion is confirmed. */
const accountDeletedSchema = z.object({
  success: z.literal(true),
  deletedUserId: z.string(),
});

function hasSealedContent(event: CalendarEvent): boolean {
  return (
    event.encryptionState === "encrypted" &&
    typeof event.encryptedContent === "string" &&
    event.encryptedContent !== ""
  );
}

function listItemVersion(item: {
  id: string;
  updatedAt: Date;
}): Schema<"ListItemVersion"> {
  return { id: item.id, updatedAt: item.updatedAt.toISOString() };
}

function incompleteEventData(): ApiError {
  return {
    error: "Incomplete Data",
    message: "Event data appears incomplete. Please try again in a moment.",
    statusCode: 502,
  };
}

function once<T>(
  memo: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  let value = memo.get(key);
  if (!value) {
    value = load();
    memo.set(key, value);
  }
  return value;
}

/** A list opens each distinct embedded row once; the whole row is the key, so a shared result is the one the event would have opened itself. */
function openRowOnce<T>(
  memo: Map<string, Promise<T>> | undefined,
  row: T,
  open: () => Promise<T>,
): Promise<T> {
  return memo ? once(memo, JSON.stringify(row), open) : open();
}

type RelationNames = {
  calendars: Map<string, Promise<Calendar>>;
  categories: Map<string, Promise<EventCategory>>;
};

/** The API answers 409 when sealed preferences changed since the write read them. */
function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 409
  );
}

/** New ciphertext replaces every content field, so an update that sets only some of them, or invites someone, needs the stored rest. */
function needsStoredContent(request: UpdateEventRequest): boolean {
  const writesContent =
    EVENT_CONTENT_FIELDS.some((field) => request[field] !== undefined) ||
    request.participants?.some((participant) => participant.invite);
  return Boolean(writesContent) && !hasAllContent(request);
}

/** A stored event that did not open here would seal its placeholder over the real content. */
function hasAllContent(request: UpdateEventRequest): boolean {
  return EVENT_CONTENT_FIELDS.every((field) => request[field] !== undefined);
}

function withStoredContent<T extends UpdateEventRequest>(
  request: T,
  stored: CalendarEvent,
): T {
  if (stored.contentUnavailable) {
    throw new Error(EVENT_CONTENT_UNAVAILABLE_MESSAGE);
  }
  return {
    ...request,
    title: request.title ?? stored.title,
    description: request.description ?? stored.description ?? undefined,
    location: request.location ?? stored.location ?? undefined,
    color: request.color ?? stored.color ?? undefined,
    categoryId: request.categoryId ?? stored.categoryId ?? undefined,
    invited: request.invited ?? stored.invited ?? [],
    attendees: request.attendees ?? stored.attendees ?? [],
  };
}

function invitingGuests<T extends UpdateEventRequest>(
  request: T,
  invites: (email: string) => boolean,
): T {
  if (!request.participants) return request;
  return {
    ...request,
    participants: request.participants.map((participant) =>
      invites(participant.email) ? { ...participant, invite: true } : participant,
    ),
  };
}

function guestsNotEmailed(someWere: boolean): OperationWarning {
  return {
    code: "guests_not_emailed",
    message: `${someWere ? "Some guests" : "Guests"} weren’t emailed about this change. To invite them, remove them, save, then add them again.`,
  };
}

/** An occurrence that became an event of its own reaches only invited guests; the rest are named by the server alone. */
function warnOfGuestsLeftOut(
  event: WithOperationWarnings<CalendarEvent>,
  edited: UpdateEventRequest["participants"],
): WithOperationWarnings<CalendarEvent> {
  // A change of only the times names no guests, but the new event still takes over those of the series.
  const guests = (edited ?? event.participants ?? []).filter(
    (guest) => guest.role !== "organizer",
  );
  const emailed = guests.filter((guest) => "invite" in guest && guest.invite);
  return emailed.length < guests.length
    ? {
        ...event,
        warnings: [...(event.warnings ?? []), guestsNotEmailed(emailed.length > 0)],
      }
    : event;
}

function openedFeedUrl(opened: unknown): string | null {
  return typeof opened === "object" &&
    opened !== null &&
    "url" in opened &&
    typeof opened.url === "string"
    ? opened.url
    : null;
}

type UnboundSubscriptionUrl = {
  id: string;
  url: string;
  encryptedUrl: string;
  isCurrent: () => boolean;
};

export class CalendarApiService {
  private client: HttpClient;
  private e2ee: E2eeProvider;
  private providerGeneration = 0;
  private riftboundImport: Promise<{
    eventsCreated: number;
    failedEvents: number;
    events: RiftboundPublicEvent[];
  }> | null = null;
  private defaultCalendarsSeed: Promise<boolean> | null = null;
  private settingsWrites: Promise<unknown> = Promise.resolve();
  private retainedContentRun: {
    isCurrent: () => boolean;
    promise: Promise<void>;
  } | null = null;

  constructor(client: HttpClient, e2eeProvider?: E2eeProvider) {
    this.client = client;
    this.e2ee = e2eeProvider ?? new NoopE2eeProvider();
  }

  /** Replace the E2EE provider at runtime (e.g. after auth bootstrap). */
  setE2eeProvider(provider: E2eeProvider): void {
    this.providerGeneration += 1;
    this.e2ee = provider;
  }

  /** Safe on every launch: resolves true only when it asked the server to create the encrypted default calendars. */
  ensureDefaultCalendars(): Promise<boolean> {
    this.defaultCalendarsSeed ??= this.seedDefaultCalendars().finally(() => {
      this.defaultCalendarsSeed = null;
    });
    return this.defaultCalendarsSeed;
  }

  private async seedDefaultCalendars(): Promise<boolean> {
    if (!(await this.e2ee.hasActiveSession())) {
      return false;
    }

    const existing = await this.client.get("/api/calendars");
    if (
      partitionCalendarsByKind(existing.calendars).ownedCalendars.length > 0
    ) {
      return false;
    }

    const calendars = await Promise.all(
      DEFAULT_CALENDARS.map(async (calendar) => {
        const { encryptedName, ...wire } =
          await this.e2ee.attachCalendarEncryptionShadow(calendar);
        // Never upload a body that still carries a plaintext name (session lost mid-run).
        if (!encryptedName || "name" in wire) {
          throw new Error("Default calendar names were not encrypted");
        }
        return { ...wire, encryptedName };
      }),
    );

    await this.client.post("/api/calendars/defaults", {
      body: {
        calendars,
      },
    });
    return true;
  }

  private async hydrateCalendar<
    T extends EncryptedNameRecord & Pick<Partial<Calendar>, "encryptionState">,
  >(calendar: T): Promise<T> {
    const hydrated = await this.e2ee
      .hydrateEncryptedCalendar(calendar)
      .catch(() => hydrateEncryptedNameWithoutSession("calendar", calendar));

    return {
      ...hydrated,
      encryptionState:
        calendar.encryptionState ??
        (calendar.encryptedName ? "encrypted" : "plaintext"),
      encryptedName: null,
      blindIndexTokens: null,
    };
  }

  private async hydrateCategory(
    category: EventCategory,
  ): Promise<EventCategory> {
    const hydrated = await this.e2ee
      .hydrateEncryptedCategory(category)
      .catch(() => hydrateEncryptedNameWithoutSession("category", category));

    return {
      ...hydrated,
      encryptionState:
        category.encryptionState ??
        (category.encryptedName ? "encrypted" : "plaintext"),
      encryptedName: null,
      blindIndexTokens: null,
    };
  }

  private hydrateCalendars(
    calendars: Calendar[],
    names?: RelationNames,
  ): Promise<Calendar[]> {
    return Promise.all(
      calendars.map((calendar) =>
        openRowOnce(names?.calendars, calendar, () =>
          this.hydrateCalendar(calendar),
        ),
      ),
    );
  }

  private hydrateCategories(
    categories: EventCategory[],
    names?: RelationNames,
  ): Promise<EventCategory[]> {
    return Promise.all(
      categories.map((category) =>
        openRowOnce(names?.categories, category, () =>
          this.hydrateCategory(category),
        ),
      ),
    );
  }

  private normalizeEventForUi(event: CalendarEvent): CalendarEvent {
    return {
      ...event,
      encryptionState:
        event.encryptionState ??
        (event.encryptedContent ? "encrypted" : "plaintext"),
      encryptedContent: null,
      blindIndexTokens: null,
    };
  }

  private async hydrateEncryptedEvent(
    event: CalendarEvent,
  ): Promise<CalendarEvent> {
    return this.hydrateEventRelations(
      await this.hydrateEncryptedEventContent(event),
    );
  }

  private async hydrateEventRelations(
    event: CalendarEvent,
    names?: RelationNames,
  ): Promise<CalendarEvent> {
    const { calendar: sealedCalendar, category: sealedCategory } = event;
    const [calendar, category] = await Promise.all([
      sealedCalendar?.encryptedName
        ? openRowOnce(names?.calendars, sealedCalendar, () =>
            this.hydrateCalendar(sealedCalendar),
          )
        : sealedCalendar,
      sealedCategory?.encryptedName
        ? openRowOnce(names?.categories, sealedCategory, () =>
            this.hydrateCategory(sealedCategory),
          )
        : sealedCategory,
    ]);

    if (calendar === event.calendar && category === event.category) {
      return event;
    }

    return {
      ...event,
      ...(calendar !== undefined ? { calendar } : {}),
      ...(category !== undefined ? { category } : {}),
    };
  }

  private async hydrateEncryptedEventContent(
    event: CalendarEvent,
  ): Promise<CalendarEvent> {
    if (!hasSealedContent(event)) {
      return this.normalizeEventForUi(
        hydrateEncryptedEventWithoutSession(event),
      );
    }

    try {
      return this.normalizeEventForUi(
        await this.e2ee.hydrateEncryptedEvent(event),
      );
    } catch {
      return this.normalizeEventForUi(
        hydrateEncryptedEventWithoutSession(event),
      );
    }
  }

  /** One provider call for the list, so the instances of a series and the events of a calendar are each opened once. */
  private async hydrateEncryptedEvents(
    events: CalendarEvent[],
    names: RelationNames = { calendars: new Map(), categories: new Map() },
  ): Promise<CalendarEvent[]> {
    const sealed = events.filter(hasSealedContent);
    let opened: CalendarEvent[] = [];
    try {
      if (sealed.length > 0) {
        opened = await this.e2ee.hydrateEncryptedEvents(sealed);
      }
    } catch {
      // A provider that fails for the whole list leaves every sealed event its placeholder.
    }
    const openedBySealed = new Map(
      sealed.map((event, index) => [event, opened[index]]),
    );
    return Promise.all(
      events.map((event) =>
        this.hydrateEventRelations(
          this.normalizeEventForUi(
            openedBySealed.get(event) ??
              hydrateEncryptedEventWithoutSession(event),
          ),
          names,
        ),
      ),
    );
  }

  async getEvents(
    start: Date,
    end: Date,
    signal?: AbortSignal,
  ): Promise<EventsResponse> {
    try {
      const startISO = start.toISOString();
      const endISO = end.toISOString();

      const response = await this.client.get("/api/events", {
        query: { start: startISO, end: endISO },
        signal,
      });

      if (!response || !Array.isArray(response.events)) {
        throw incompleteEventData();
      }

      const events = response.events.map((event) => {
        if (!event) {
          throw incompleteEventData();
        }

        const start =
          event.start instanceof Date
            ? event.start
            : event.start != null
              ? new Date(event.start)
              : new Date(NaN);
        const end =
          event.end instanceof Date
            ? event.end
            : event.end != null
              ? new Date(event.end)
              : new Date(NaN);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
          throw incompleteEventData();
        }
        return { ...event, start, end };
      });

      // The list's own rows are the ones its events embed, so both read one memo.
      const names: RelationNames = {
        calendars: new Map(),
        categories: new Map(),
      };
      const [hydratedEvents, calendars, categories] = await Promise.all([
        this.hydrateEncryptedEvents(events, names),
        this.hydrateCalendars(response.calendars, names),
        this.hydrateCategories(response.categories, names),
      ]);

      return {
        ...response,
        events: hydratedEvents,
        calendars,
        categories,
      };
    } catch (error) {
      throw this.transformError(error, "Failed to fetch events");
    }
  }

  async getEvent(id: string): Promise<CalendarEvent> {
    try {
      const response = await this.client.get("/api/events/{id}", {
        path: { id },
      });
      return await this.hydrateEncryptedEvent(response);
    } catch (error) {
      throw this.transformError(error, "Failed to fetch event");
    }
  }

  async getInvitationByExternalId(
    externalId: string,
    options: { syncRemote?: boolean } = {},
  ): Promise<CalendarEvent | null> {
    try {
      const response = await this.client.get(
        "/api/events/invitations/by-external-id",
        {
          query: {
            externalId,
            ...(options.syncRemote === false ? { syncRemote: false } : {}),
          },
        },
      );
      return response.event
        ? await this.hydrateEncryptedEvent(response.event)
        : null;
    } catch (error) {
      throw this.transformError(error, "Failed to fetch calendar invitation");
    }
  }

  async importInvitationIcs(
    icsContent: string,
    options: {
      status?: "accepted" | "tentative";
      calendarId?: string;
    } = {},
  ): Promise<Schema<"InvitationImportSummary">> {
    try {
      const encryption = await this.buildInvitationImportEncryption(icsContent);

      return await this.client.post("/api/events/invitations/import-ics", {
        body: {
          icsContent,
          ...(options.status ? { status: options.status } : {}),
          ...(options.calendarId ? { calendarId: options.calendarId } : {}),
          ...(encryption ? { encryption } : {}),
        },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to import calendar invitation");
    }
  }

  private async buildInvitationImportEncryption(
    icsContent: string,
  ): Promise<InvitationImportEncryptionPayload[] | undefined> {
    const parsed = parseMailCalendarInvitesFromIcs(icsContent);
    if (!parsed.length || !(await this.e2ee.hasActiveSession())) {
      return undefined;
    }
    // Each date moved in a series has a copy of its own, and the last one named twice counts.
    const invites = [...new Map(parsed.map((invite) => [invite.uid, invite])).values()];
    const sealed = await Promise.all(invites.map((invite) => this.sealInvitation(invite)));
    return sealed.every((entry) => entry !== undefined) ? sealed : undefined;
  }

  private async sealInvitation(
    parsed: MailCalendarInvite,
  ): Promise<InvitationImportEncryptionPayload | undefined> {
    // An existing copy is sealed only with content bound to its id; a new one takes the id proposed here.
    const existing = await this.getInvitationByExternalId(parsed.uid, {
      syncRemote: false,
    }).catch(() => null);
    const eventId = existing?.id ?? newClientEntityId();
    const shadow = await this.e2ee.attachEventEncryptionShadow(
      {
        title: parsed.title,
        description: parsed.description,
        location: parsed.location,
        // The mail's text replaces the copy's sealed content, which holds these choices of the reader too.
        color: existing?.color ?? undefined,
        categoryId: existing?.categoryId ?? undefined,
      },
      eventId,
    );

    // Content longer than the API takes is staged readable, as server-side ingestion stages it.
    if (
      !shadow.encryptedContent ||
      shadow.encryptedContent.length > MAX_EVENT_CONTENT_LENGTH
    ) {
      return undefined;
    }

    return {
      externalId: parsed.uid,
      eventId,
      encryptedContent: shadow.encryptedContent,
      ...(shadow.encryptionKeyVersion
        ? { encryptionKeyVersion: shadow.encryptionKeyVersion }
        : {}),
    };
  }

  async declineInvitationIcs(
    icsContent: string,
  ): Promise<Schema<"InvitationDeclined">> {
    try {
      return await this.client.post("/api/events/invitations/decline-ics", {
        body: { icsContent },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to decline calendar invitation");
    }
  }

  async sealEventEncryption(
    event: Pick<
      CalendarEvent,
      | "id"
      | "title"
      | "description"
      | "location"
      | "externalId"
      | "isSynced"
      | "subscriptionId"
      | "encryptionState"
      | "encryptedContent"
    >,
  ): Promise<CalendarEvent | null> {
    if (
      !shouldSealImportedInvitationEncryption(event) ||
      !(await this.e2ee.hasActiveSession())
    ) {
      return null;
    }

    const shadow = await this.e2ee.attachEventEncryptionShadow(
      {
        title: event.title,
        description: event.description ?? undefined,
        location: event.location ?? undefined,
      },
      event.id,
    );

    if (
      !shadow.encryptedContent ||
      shadow.encryptedContent.length > MAX_EVENT_CONTENT_LENGTH
    ) {
      return null;
    }

    try {
      const response = await this.client.post(
        "/api/events/{id}/seal-encryption",
        {
          path: { id: event.id },
          body: {
            encryptedContent: shadow.encryptedContent,
            ...(shadow.encryptionKeyVersion
              ? { encryptionKeyVersion: shadow.encryptionKeyVersion }
              : {}),
          },
        },
      );
      return await this.hydrateEncryptedEvent(response);
    } catch (error) {
      throw this.transformError(error, "Failed to seal event encryption");
    }
  }

  async sealImportedInvitationIfNeeded(
    event: CalendarEvent,
  ): Promise<CalendarEvent> {
    try {
      const sealed = await this.sealEventEncryption(event);
      return sealed ?? event;
    } catch {
      return event;
    }
  }

  /** Ids of what this account still stores in an older form, for `upgradeStoredEncryption`. */
  async getEncryptionUpgrades(): Promise<ApiResponse<"EncryptionUpgrades">> {
    try {
      return await this.client.get("/api/e2ee/upgrades");
    } catch (error) {
      throw this.transformError(error, "Failed to load encryption upgrades");
    }
  }

  /** Turns false once this unlock ended or another account's provider took over. */
  async captureSessionGuard(): Promise<() => boolean> {
    const generation = this.providerGeneration;
    const sessionCurrent = await this.e2ee.captureSessionGuard();
    return () => generation === this.providerGeneration && sessionCurrent();
  }

  /** Re-seals historical names and settings without crossing an unlock or provider change. */
  async resealRetainedContent(): Promise<void> {
    const provider = this.e2ee;
    const isCurrent = await this.captureSessionGuard();
    if (!isCurrent()) return;
    if (this.retainedContentRun?.isCurrent())
      return this.retainedContentRun.promise;
    const entry = { isCurrent, promise: Promise.resolve() };
    entry.promise = resealRetainedContent(
      this.client,
      provider,
      isCurrent,
    ).finally(() => {
      if (this.retainedContentRun === entry) this.retainedContentRun = null;
    });
    this.retainedContentRun = entry;
    return entry.promise;
  }

  /** Totals of what still needs the earlier account key, for `checkOlderKeyUse`. */
  countAccountKeyUse(signal: AbortSignal): Promise<KeyUseCount> {
    return countAccountKeyUse(this.client, this.e2ee, signal);
  }

  /** The stored content opened, or null when it does not open on this device. */
  private async openStoredEvent(
    stored: CalendarEvent,
  ): Promise<CalendarEvent | null> {
    const opened = await this.e2ee
      .hydrateEncryptedEvent(stored)
      .catch(() => null);
    return opened && !opened.contentUnavailable ? opened : null;
  }

  /** Records that every event is bound to its id, so this and the account's other devices refuse unbound content. */
  async markEventContentBound(isCurrent: () => boolean): Promise<void> {
    if (!isCurrent()) return;
    await this.e2ee.markEventContentBound();
    if (!(await this.getUserSettings()).eventContentBound) {
      await this.updateUserSettings({ eventContentBound: true }, isCurrent);
    }
  }

  /** Re-seals an event bound to its id, moving a readable colour and category inside and dropping `withoutCategory`; false when it cannot be opened here. */
  async resealEventAttributes(id: string, withoutCategory?: string): Promise<boolean> {
    const isCurrent = await this.captureSessionGuard();
    if (!isCurrent()) return false;
    const stored = await this.client.get("/api/events/{id}", {
      path: { id },
      isCurrent,
    });
    if (typeof stored.encryptedContent !== "string") return false;
    const version = stored.encryptionKeyVersion ?? 1;
    if (
      version < BOUND_EVENT_CONTENT_VERSION &&
      (await this.e2ee.refusesUnboundContent())
    )
      return false;
    // An event this device cannot open is left as it is, so its title is never overwritten.
    const content = await this.e2ee.decryptJson(
      stored.encryptedContent,
      eventContentAad(version, id),
    );
    if (
      typeof content !== "object" ||
      content === null ||
      !("title" in content) ||
      typeof content.title !== "string" ||
      !content.title.trim()
    )
      return false;
    // The whole value is kept, fields this client does not know included; only a readable colour or category moves in.
    const next: Record<string, unknown> = {
      ...content,
      ...(stored.color ? { color: stored.color } : {}),
      ...(stored.categoryId ? { categoryId: stored.categoryId } : {}),
    };
    if (withoutCategory && next.categoryId === withoutCategory) delete next.categoryId;
    const encryptedContent = await this.e2ee.encryptJson(
      next,
      eventContentAad(BOUND_EVENT_CONTENT_VERSION, id),
    );
    // The server stores it only over the ciphertext read here, so an edit made meanwhile wins.
    await this.client.post("/api/events/{id}/seal-encryption", {
      path: { id },
      body: {
        encryptedContent,
        encryptionKeyVersion: BOUND_EVENT_CONTENT_VERSION,
        expectedEncryptedContent: stored.encryptedContent,
      },
      isCurrent,
    });
    return true;
  }

  async respondToInvitation(
    id: string,
    status: "accepted" | "declined" | "tentative",
  ): Promise<CalendarEvent | { deleted: true }> {
    try {
      const response = await this.client.post("/api/events/{id}/rsvp", {
        path: { id },
        body: { status },
      });
      if ("deleted" in response) {
        return response;
      }
      // Answering keeps the copy, so it is sealed here for every caller, as the mail card does.
      return await this.sealImportedInvitationIfNeeded(
        await this.hydrateEncryptedEvent(response),
      );
    } catch (error) {
      throw this.transformError(error, "Failed to respond to invitation");
    }
  }

  private fetchEventSearchCorpus(
    params: EventSearchCorpusParams,
    signal?: AbortSignal,
  ) {
    return this.client.get("/api/events/search-corpus", {
      query: params,
      signal,
    });
  }

  async getEventSearchCorpus(
    params: EventSearchCorpusParams = {},
    signal?: AbortSignal,
  ): Promise<EventSearchCorpusResult> {
    try {
      const response = await this.fetchEventSearchCorpus(params, signal);

      return {
        ...response,
        events: await this.hydrateEncryptedEvents(response.events),
      };
    } catch (error) {
      throw this.transformError(error, "Failed to load event search corpus");
    }
  }

  /** Events per category id, counted on this device because the category travels inside the ciphertext. */
  async getCategoryUsageCounts(
    signal?: AbortSignal,
  ): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const { categoryId } of await loadEventSearchCorpus(this, {}, signal)) {
      if (categoryId) counts[categoryId] = (counts[categoryId] ?? 0) + 1;
    }
    return counts;
  }

  /** `id` is proposed by the caller only where it must be known ahead, like a list date's keyed event. */
  async createEvent(
    event: CreateEventRequest,
    id = newClientEntityId(),
  ): Promise<WithOperationWarnings<CalendarEvent>> {
    try {
      const { encryptedContent, ...payload } =
        await this.e2ee.attachEventEncryptionShadow(
          // A new event has no stored guests, so everyone on it was put there on this device.
          invitingGuests(event, () => true),
          id,
        );
      if (!encryptedContent) throw new Error("Event title is required");
      const response = await this.client.post("/api/events", {
        body: {
          ...payload,
          id,
          encryptedContent,
        },
      });
      return await this.hydrateEncryptedEvent(response);
    } catch (error) {
      throw this.transformError(error, "Failed to create event");
    }
  }

  async updateEvent(
    id: string,
    event: UpdateEventRequest,
  ): Promise<WithOperationWarnings<CalendarEvent>> {
    try {
      const payload = await this.e2ee.attachEventEncryptionShadow(
        needsStoredContent(event)
          ? withStoredContent(event, await this.getEvent(id))
          : event,
        storedEventId(id),
      );
      const response = await this.client.put("/api/events/{id}", {
        path: { id },
        body: payload,
      });
      return await this.hydrateEncryptedEvent(response);
    } catch (error) {
      throw this.transformError(error, "Failed to update event");
    }
  }

  /** An event the caller owns goes to the trash (`trashId`); an invitation copy is declined or removed for good. */
  async deleteEvent(id: string): Promise<DeleteResponse> {
    try {
      return await this.client.delete("/api/events/{id}", { path: { id } });
    } catch (error) {
      throw this.transformError(error, "Failed to delete event");
    }
  }

  /** Deleted events of the last 30 days, newest first, with titles opened on this device. */
  async listTrashedEvents(): Promise<TrashedCalendarEvent[]> {
    try {
      const { events } = await this.client.get("/api/events/trash");
      return await Promise.all(
        events.map((entry) => this.hydrateTrashedEvent(entry)),
      );
    } catch (error) {
      throw this.transformError(error, "Failed to load deleted events");
    }
  }

  private async hydrateTrashedEvent(
    entry: ApiResponse<"TrashedEvent">,
  ): Promise<TrashedCalendarEvent> {
    const start = new Date(entry.start);
    const end = new Date(entry.end);
    const trashedAt = new Date(entry.trashedAt);
    const { title } = await this.hydrateEncryptedEventContent({
      ...entry,
      id: entry.eventId,
      encryptionState: entry.encryptionState,
      start,
      end,
      userId: "",
      createdAt: trashedAt,
      updatedAt: trashedAt,
    });
    return {
      id: entry.id,
      eventId: entry.eventId,
      calendarId: entry.calendarId,
      calendarMissing: entry.calendarMissing,
      title,
      start,
      end,
      allDay: entry.allDay,
      timezone: entry.timezone,
      recurrence: entry.recurrence,
      trashedAt,
      purgeAt: new Date(entry.purgeAt),
    };
  }

  /** Restores under the same id and ciphertext; a `calendarId` other than the entry's means its calendar was gone. */
  async restoreTrashedEvent(id: string): Promise<CalendarEvent> {
    try {
      const response = await this.client.post(
        "/api/events/trash/{id}/restore",
        { path: { id } },
      );
      return await this.hydrateEncryptedEvent(response);
    } catch (error) {
      throw this.transformError(error, "Failed to restore event");
    }
  }

  async deleteTrashedEvent(id: string): Promise<Schema<"SuccessMessage">> {
    try {
      return await this.client.delete("/api/events/trash/{id}", {
        path: { id },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to delete event permanently");
    }
  }

  async emptyEventTrash(): Promise<Schema<"SuccessMessage">> {
    try {
      return await this.client.delete("/api/events/trash");
    } catch (error) {
      throw this.transformError(error, "Failed to empty the trash");
    }
  }

  async getCalendars(): Promise<Calendar[]> {
    try {
      const response = await this.client.get("/api/calendars");
      return await this.hydrateCalendars(response.calendars);
    } catch (error) {
      throw this.transformError(error, "Failed to fetch calendars");
    }
  }

  async createCalendar(calendar: CreateCalendarRequest): Promise<Calendar> {
    try {
      const { encryptedName, ...payload } =
        await this.e2ee.attachCalendarEncryptionShadow(calendar);
      if (!encryptedName) throw new Error("Calendar name is required");
      const response = await this.client.post("/api/calendars", {
        body: { ...payload, encryptedName },
      });
      return await this.hydrateCalendar(response);
    } catch (error) {
      throw this.transformError(error, "Failed to create calendar");
    }
  }

  async updateCalendar(
    id: string,
    calendar: UpdateCalendarRequest,
  ): Promise<Calendar> {
    try {
      const payload = await this.e2ee.attachCalendarEncryptionShadow(calendar);
      const response = await this.client.put("/api/calendars/{id}", {
        path: { id },
        body: payload,
      });
      return await this.hydrateCalendar(response);
    } catch (error) {
      throw this.transformError(error, "Failed to update calendar");
    }
  }

  async deleteCalendar(id: string): Promise<DeleteResponse> {
    try {
      return await this.client.delete("/api/calendars/{id}", { path: { id } });
    } catch (error) {
      throw this.transformError(error, "Failed to delete calendar");
    }
  }

  async deleteCalendarAdvanced(
    id: string,
    action?: DeleteCalendarAction,
    targetCalendarId?: string,
  ): Promise<CalendarDeleteResponse> {
    try {
      return await this.client.delete("/api/calendars/{id}", {
        path: { id },
        query: { action, targetCalendarId },
        retries: 0,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to delete calendar");
    }
  }

  async getCategories(): Promise<EventCategory[]> {
    try {
      const response = await this.client.get("/api/categories");
      return await this.hydrateCategories(response.categories);
    } catch (error) {
      throw this.transformError(error, "Failed to fetch categories");
    }
  }

  async createCategory(
    category: CreateCategoryRequest,
  ): Promise<EventCategory> {
    try {
      const { encryptedName, ...payload } =
        await this.e2ee.attachCategoryEncryptionShadow(category);
      if (!encryptedName) throw new Error("Category name is required");
      const response = await this.client.post("/api/categories", {
        body: { ...payload, encryptedName },
      });
      return await this.hydrateCategory(response);
    } catch (error) {
      throw this.transformError(error, "Failed to create category");
    }
  }

  async updateCategory(
    id: string,
    category: UpdateCategoryRequest,
  ): Promise<EventCategory> {
    try {
      const payload = await this.e2ee.attachCategoryEncryptionShadow(category);
      const response = await this.client.put("/api/categories/{id}", {
        path: { id },
        body: payload,
      });
      return await this.hydrateCategory(response);
    } catch (error) {
      throw this.transformError(error, "Failed to update category");
    }
  }

  /** The server clears only its own column, so the events that seal this category are re-sealed without it before it goes. */
  private async removeSealedCategory(id: string): Promise<void> {
    const assigned = await readCorpusPages(async (params) => {
      const page = await this.fetchEventSearchCorpus(params);
      // Without the column the category read back is the sealed one, and an event that does not open is left as it is.
      const opened = await Promise.all(
        page.events.map((event) =>
          event.encryptionState === "encrypted"
            ? this.openStoredEvent({ ...event, categoryId: null })
            : null,
        ),
      );
      return {
        events: opened.flatMap((event) => (event?.categoryId === id ? [event] : [])),
        nextAfterId: page.nextAfterId,
      };
    });
    // Stop at the first failed write so later events stay untouched on a partial failure.
    for (const event of assigned) await this.removeEventCategory(event.id, id);
  }

  private async removeEventCategory(
    eventId: string,
    categoryId: string,
    attempt = 0,
  ): Promise<void> {
    try {
      await this.resealEventAttributes(eventId, categoryId);
    } catch (error) {
      if (attempt >= SETTINGS_WRITE_RETRIES || !isConflict(error)) throw error;
      // Another device changed the event first, so the category leaves its newer content instead.
      await this.removeEventCategory(eventId, categoryId, attempt + 1);
    }
  }

  async deleteCategory(id: string): Promise<DeleteResponse> {
    try {
      await this.removeSealedCategory(id);
      return await this.client.delete("/api/categories/{id}", { path: { id } });
    } catch (error) {
      throw this.transformError(error, "Failed to delete category");
    }
  }

  async getUserSettings(): Promise<UserSettings> {
    try {
      const isCurrent = await this.captureSessionGuard();
      return await this.openUserSettings(
        await this.client.get("/api/settings"),
        isCurrent,
      );
    } catch (error) {
      throw this.transformError(error, "Failed to fetch user settings");
    }
  }

  async updateUserSettings(
    settings: UpdateSettingsRequest,
    isCurrent: () => boolean = () => true,
  ): Promise<UserSettings> {
    const generation = this.providerGeneration;
    const current = () => isCurrent() && generation === this.providerGeneration;
    return this.queueSettingsWrite(() =>
      this.writeUserSettings(settings, current),
    );
  }

  /** One write at a time on this device, so two quick changes never merge onto the same preferences. */
  private queueSettingsWrite<T>(write: () => Promise<T>): Promise<T> {
    const run = this.settingsWrites.then(write);
    this.settingsWrites = run.catch(() => undefined);
    return run;
  }

  private async writeUserSettings(
    settings: UpdateSettingsRequest,
    isCurrent: () => boolean,
  ): Promise<UserSettings> {
    try {
      const sessionCurrent = await this.captureSessionGuard();
      if (!isCurrent()) throw new Error("Settings update was cancelled.");
      const { readable, preferences } = splitUserSettingsUpdate(settings);
      const stored = preferences
        ? await this.replaceSealedSettings(
            readable,
            (opened) => ({ ...opened, ...preferences }),
            { isCurrent },
          )
        : await this.client.put("/api/settings", { body: readable, isCurrent });
      return await this.openUserSettings(stored, sessionCurrent);
    } catch (error) {
      throw this.transformError(error, "Failed to update user settings");
    }
  }

  private async replaceSealedSettings(
    readable: ReadableSettings,
    change: (opened: Record<string, unknown>) => Record<string, unknown>,
    request: { isCurrent: () => boolean; retries?: number },
    attempt = 0,
  ): Promise<ApiResponse<"UserSettings">> {
    const current = await this.client.get("/api/settings", request);
    const encryptedPreferences = await this.sealUserSettings(current, change);
    if (!request.isCurrent()) throw new Error("Settings update was cancelled.");
    try {
      return await this.client.put("/api/settings", {
        body: {
          ...readable,
          encryptedPreferences,
          expectedEncryptedPreferences: current.encryptedPreferences ?? null,
        },
        ...request,
      });
    } catch (error) {
      if (attempt >= SETTINGS_WRITE_RETRIES || !isConflict(error)) throw error;
      // Another device replaced the preferences first, so the change is made again over its version.
      return this.replaceSealedSettings(readable, change, request, attempt + 1);
    }
  }

  /** Seals preferences a server still holds in plaintext; true when it moved them. */
  async ensureSealedUserSettings(): Promise<boolean> {
    const isCurrent = await this.captureSessionGuard();
    return this.queueSettingsWrite(() =>
      this.sealPlaintextUserSettings(isCurrent),
    );
  }

  /** Moves an account off the UTC every account starts with to this device's zone, unless UTC was picked; true when it did. */
  async adoptDeviceTimezone(): Promise<boolean> {
    const isCurrent = await this.captureSessionGuard();
    return this.queueSettingsWrite(() => this.replaceStartingTimezone(isCurrent));
  }

  private async replaceStartingTimezone(
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const timezone = getDeviceTimezone();
    if (timezone === STARTING_TIMEZONE || !isCurrent()) return false;
    const stored = await this.client.get("/api/settings", { isCurrent });
    if (stored.timezone !== STARTING_TIMEZONE) return false;
    const opened = stored.encryptedPreferences
      ? await this.e2ee.decryptJson(
          stored.encryptedPreferences,
          USER_SETTINGS_PREFERENCES_AAD,
        )
      : {};
    // Preferences that do not open may say that UTC was picked.
    if (opened === null || readUserSettingsPreferences(opened).utcChosen) {
      return false;
    }
    await this.client.put("/api/settings", { body: { timezone }, isCurrent });
    return true;
  }

  private async sealPlaintextUserSettings(
    isCurrent: () => boolean,
  ): Promise<boolean> {
    if (!isCurrent()) return false;
    const settings = await this.client.get("/api/settings", { isCurrent });
    if (settings.encryptedPreferences) {
      return false;
    }
    // A device that sealed them first wins; its preferences are the newer ones.
    return this.client
      .put("/api/settings", {
        body: {
          encryptedPreferences: await this.e2ee.encryptJson(
            pickUserSettingsPreferences(settings),
            USER_SETTINGS_PREFERENCES_AAD,
          ),
          expectedEncryptedPreferences: null,
        },
        isCurrent,
      })
      .then(
        () => true,
        (error: unknown) => {
          if (isConflict(error)) return false;
          throw error;
        },
      );
  }

  private async openUserSettings(
    { encryptedPreferences, ...settings }: ApiResponse<"UserSettings">,
    isCurrent: () => boolean,
  ): Promise<UserSettings> {
    const opened = encryptedPreferences
      ? await this.e2ee.decryptJson(
          encryptedPreferences,
          USER_SETTINGS_PREFERENCES_AAD,
        )
      : null;
    const preferences = readUserSettingsPreferences(opened);
    // Another device finished binding every event, so this one refuses unbound content too; an account that took over meanwhile has its own settings.
    if (preferences.eventContentBound && isCurrent()) {
      await this.e2ee.markEventContentBound();
    }
    return { ...settings, ...preferences };
  }

  /** The whole blob is replaced, so `change` gets everything in it; one that cannot be opened is never overwritten. */
  private async sealUserSettings(
    current: ApiResponse<"UserSettings">,
    change: (opened: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<string> {
    const opened = current.encryptedPreferences
      ? await this.e2ee.decryptJson(
          current.encryptedPreferences,
          USER_SETTINGS_PREFERENCES_AAD,
        )
      : {};
    if (opened === null) {
      throw new Error("Your settings could not be unlocked on this device.");
    }
    return this.e2ee.encryptJson(
      change({
        ...pickUserSettingsPreferences(current),
        // Keys and values this build does not know stay, so a newer client's preferences survive this write.
        ...(typeof opened === "object" && !Array.isArray(opened) ? opened : {}),
      }),
      USER_SETTINGS_PREFERENCES_AAD,
    );
  }

  /** Puts every choice back to its default; what the account holds, like its Lists sections and planned dates, stays. */
  async resetUserSettings(): Promise<void> {
    try {
      const isCurrent = await this.captureSessionGuard();
      await this.queueSettingsWrite(() =>
        this.replaceSealedSettings(
          DEFAULT_READABLE_SETTINGS,
          withoutUserSettingsChoices,
          { isCurrent, retries: 0 },
        ),
      );
      await this.adoptDeviceTimezone().catch(() => undefined);
    } catch (error) {
      throw this.transformError(error, "Failed to reset user settings");
    }
  }

  async getListsAccess(): Promise<boolean> {
    try {
      const { enabled } = await this.client.get("/api/lists/access");
      return enabled;
    } catch (error) {
      throw this.transformError(error, "Failed to check access to Lists");
    }
  }

  /** Every idea this account sees, opened on this device; ideas `cached`, or on a cold start `store`, holds at their current version are not downloaded again. */
  async listListIdeas(
    cached?: ListBoard,
    store?: SealedListStore,
  ): Promise<ListBoard> {
    try {
      const board = await this.loadListBoard(cached, store);
      const share = board.share;
      if (share?.ended && share.key)
        return await this.leaveEndedListShare(board).catch(() => board);
      const target = listWriteShare(share);
      if (
        !target ||
        !board.ideas.some((idea) => idea.shareId === null && idea.content)
      )
        return board;
      const carried = await this.carryOwnListSections(board).catch(() => board);
      return await this.moveIdeasIntoShare(carried, target);
    } catch (error) {
      throw this.transformError(error, "Failed to load your lists");
    }
  }

  private async loadListBoard(
    cached: ListBoard | undefined,
    store: SealedListStore | undefined,
  ): Promise<ListBoard> {
    const held = new Map(
      (cached?.ideas ?? []).flatMap((idea) =>
        idea.content ? [[idea.id, idea] as const] : [],
      ),
    );
    // A cold start opens the sealed ideas this device kept instead of downloading them again.
    const kept =
      store && !cached
        ? await readKeptListItems(store)
        : new Map<string, ApiResponse<"ListItem">>();
    const { ids, items, share } = await this.syncListItems([
      ...held.values(),
      ...kept.values(),
    ]);
    // Saving runs beside opening; a failed save only means those ideas are downloaded next launch.
    store?.keep(ids, items.map(sealedListItem)).catch(() => undefined);
    const sent = new Set(items.map((item) => item.id));
    const sealed = [
      ...items,
      ...ids.flatMap((id) => (sent.has(id) ? [] : (kept.get(id) ?? []))),
    ];
    const view = share ? await this.openListShare(share) : null;
    const opened = await Promise.all(
      sealed.map((item) => this.openListIdea(item, view)),
    );
    const fresh = new Map(opened.map((idea) => [idea.id, idea]));
    return {
      ideas: ids.flatMap((id) => fresh.get(id) ?? held.get(id) ?? []),
      share: view,
    };
  }

  /** The board beyond what the device holds; a large one comes in parts, each named as held in the next request. */
  private async syncListItems(
    held: readonly { id: string; updatedAt: Date }[],
  ): Promise<ApiResponse<"ListItemList"> & { ids: string[] }> {
    const known = new Map(held.map((item) => [item.id, listItemVersion(item)]));
    const received = new Map<string, ApiResponse<"ListItem">>();
    for (;;) {
      const { ids, items, share } = await this.client.post("/api/lists/sync", {
        body: { known: [...known.values()] },
      });
      for (const item of items) {
        received.set(item.id, item);
        known.set(item.id, listItemVersion(item));
      }
      if (ids) return { ids, items: [...received.values()], share };
    }
  }

  private async openListShare(
    share: ApiResponse<"ListShare">,
  ): Promise<ListShareView> {
    const inviteLink = share.openInviteId
      ? this.openListInviteLink(share.openInviteId)
      : null;
    const opened = await this.e2ee
      .decryptJson(share.encryptedKey, listShareKeyAad(share.id))
      .catch(() => null);
    const key = parseListKeyPayload(opened);
    const encryptedSettings = share.encryptedSettings ?? null;
    const settings =
      key && encryptedSettings
        ? await this.e2ee.decryptJsonWithKey(
            key,
            encryptedSettings,
            listShareSettingsAad(share.id),
          )
        : null;
    return {
      id: share.id,
      ended: share.ended,
      members: share.members,
      key,
      sections: parseListShareSettings(settings),
      encryptedSettings,
      inviteLink: await inviteLink,
    };
  }

  /** The link this account saved for the invite still open; null once it was replaced, used or expired. */
  private async openListInviteLink(inviteId: string): Promise<string | null> {
    const link = (await this.getUserSettings().catch(() => null))?.listInvite;
    return link && parseListInvite(link)?.inviteId === inviteId ? link : null;
  }

  /** Saves the shared list's sections made by `change`; when the partner saved first, `change` is made again over theirs, and naming the `held` ideas keeps that read from downloading them. */
  async saveListSections(
    share: ListShareView,
    change: (sections: ListSection[]) => ListSection[],
    held: readonly Pick<ListIdea, "id" | "updatedAt">[] = [],
  ): Promise<ListShareView> {
    try {
      return await this.writeListSections(share, change, held, 0);
    } catch (error) {
      throw this.transformError(error, "The sections could not be saved");
    }
  }

  private async writeListSections(
    share: ListShareView,
    change: (sections: ListSection[]) => ListSection[],
    held: readonly Pick<ListIdea, "id" | "updatedAt">[],
    attempt: number,
  ): Promise<ListShareView> {
    const target = listWriteShare(share);
    if (!target) throw new Error("This shared list has ended.");
    // Sections a newer app wrote would be replaced by the defaults shown here.
    if (share.encryptedSettings && !share.sections)
      throw new Error("These sections were saved by a newer Solace. Update to change them.");
    const sections = change(resolveListSections(share.sections));
    const encryptedSettings = await this.sealListSections(target, sections);
    try {
      await this.client.put("/api/lists/share/settings", {
        body: {
          encryptedSettings,
          expectedEncryptedSettings: share.encryptedSettings,
        },
      });
      return { ...share, sections, encryptedSettings };
    } catch (error) {
      if (attempt >= SETTINGS_WRITE_RETRIES || !isConflict(error)) throw error;
      const { share: fresh } = await this.syncListItems(
        held.slice(0, 10_000),
      );
      if (fresh?.id !== target.id) throw error;
      return this.writeListSections(
        await this.openListShare(fresh),
        change,
        held,
        attempt + 1,
      );
    }
  }

  private sealListSections(
    share: ListShareKey,
    sections: readonly ListSection[],
  ): Promise<string> {
    return this.e2ee.encryptJsonWithKey(
      share.key,
      listShareSettingsPayload(sections),
      listShareSettingsAad(share.id),
    );
  }

  /** The account's own sections join the shared list's before its ideas do, so none of them lands in Dates. */
  private async carryOwnListSections(board: ListBoard): Promise<ListBoard> {
    const share = board.share;
    const own = (await this.getUserSettings()).listSections;
    if (!share || !own) return board;
    const shared = resolveListSections(share.sections);
    if (
      share.sections &&
      mergeListSections(shared, own).length === shared.length
    )
      return board;
    const saved = await this.saveListSections(
      share,
      (current) =>
        share.sections
          ? mergeListSections(current, own)
          : mergeListSections(own, current),
      board.ideas,
    );
    return { ...board, share: saved };
  }

  private async openListIdea(
    item: ApiResponse<"ListItem">,
    share: ListShareView | null,
  ): Promise<ListIdea> {
    const shareId = item.shareId ?? null;
    const key = shareId !== null && share?.id === shareId ? share.key : null;
    const aad = listItemAad(item.id);
    let opened: unknown = null;
    if (shareId === null)
      opened = await this.e2ee
        .decryptJson(item.encryptedContent, aad)
        .catch(() => null);
    else if (key)
      opened = await this.e2ee.decryptJsonWithKey(
        key,
        item.encryptedContent,
        aad,
      );
    return {
      id: item.id,
      shareId,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      content: parseListItemContent(opened),
    };
  }

  /** A shared idea is sealed with the shared list's key, any other with the account key; both bind it to `id`. */
  private async sealListIdea(
    id: string,
    content: ListItemContent,
    share: ListShareKey | null,
  ) {
    const aad = listItemAad(id);
    return {
      encryptedContent: share
        ? await this.e2ee.encryptJsonWithKey(share.key, content, aad)
        : await this.e2ee.encryptJson(content, aad),
      encryptionKeyVersion: LIST_ITEM_ENCRYPTION_KEY_VERSION,
      shareId: share?.id ?? null,
    };
  }

  private listIdeaFrom(
    item: ApiResponse<"ListItem">,
    content: ListItemContent,
  ): ListIdea {
    return {
      id: item.id,
      shareId: item.shareId ?? null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      content,
    };
  }

  /** `id` comes from `newClientEntityId`, so the cache can hold the idea before the server answers; `share` is where it goes. */
  async createListIdea(
    id: string,
    content: ListItemContent,
    share: ListShareKey | null,
  ): Promise<ListIdea> {
    try {
      const item = await this.client.post("/api/lists/items", {
        body: {
          id,
          ...(await this.sealListIdea(id, content, share)),
        },
      });
      return this.listIdeaFrom(item, content);
    } catch (error) {
      throw this.transformError(error, "Failed to save the idea");
    }
  }

  async updateListIdea(
    id: string,
    content: ListItemContent,
    share: ListShareKey | null,
    expectedUpdatedAt: Date,
  ): Promise<ListIdea> {
    try {
      const item = await this.client.put("/api/lists/items/{id}", {
        path: { id },
        body: {
          ...(await this.sealListIdea(id, content, share)),
          expectedUpdatedAt: expectedUpdatedAt.toISOString(),
        },
      });
      return this.listIdeaFrom(item, content);
    } catch (error) {
      throw this.transformError(error, "Failed to save the idea");
    }
  }

  /** The account's own ideas join the shared list; one that fails stays put until the next load. */
  private async moveIdeasIntoShare(
    board: ListBoard,
    share: ListShareKey,
  ): Promise<ListBoard> {
    const ideas = await Promise.all(
      board.ideas.map((idea) => {
        const content = idea.content;
        if (idea.shareId !== null || !content) return idea;
        return this.updateListIdea(
          idea.id,
          content,
          share,
          idea.updatedAt,
        ).catch(() => idea);
      }),
    );
    return { ...board, ideas };
  }

  /** Copies every idea of an ended shared list into the account's own before leaving it, so neither account loses one. */
  private async leaveEndedListShare(board: ListBoard): Promise<ListBoard> {
    if (
      board.ideas.some((idea) => idea.shareId !== null && idea.content === null)
    ) {
      throw new Error(
        "Open every idea on this device before leaving the shared list.",
      );
    }
    if (board.share?.encryptedSettings && !board.share.sections)
      throw new Error("Open the sections on this device before leaving the shared list.");
    const own = board.ideas.filter((idea) => idea.shareId === null);
    const ownById = new Map(own.map((idea) => [idea.id, idea]));
    const copies = await Promise.all(
      board.ideas.map(async (idea) => {
        const content = idea.content;
        if (idea.shareId === null || !content) return null;
        const id = await this.listCopyId(idea.id);
        const existing = ownById.get(id);
        if (existing && !existing.content)
          throw new Error(
            "Open the saved copy before leaving the shared list.",
          );
        return existing ? null : this.createListIdea(id, content, null);
      }),
    );
    const shared = board.share?.sections;
    if (shared) {
      const ownSections = (await this.getUserSettings()).listSections;
      await this.updateUserSettings({
        listSections: mergeListSections(
          shared,
          resolveListSections(ownSections),
        ),
      });
    }
    await this.client.delete("/api/lists/share");
    return {
      ideas: [...own, ...copies.filter((copy) => copy !== null)],
      share: null,
      leftShare: true,
    };
  }

  /** Keyed by the account, so a retried copy lands on the same id and the other member's copy on another. */
  private listCopyId(ideaId: string): Promise<string> {
    return this.listKeyedId(
      `listcopy${ideaId}`,
      "Unlock your account to keep the shared ideas",
    );
  }

  /** The id this account's own event for a planned date takes, keyed by the account, so each member's lands on its own and every device of one account on the same. */
  listDateEventId(planId: string): Promise<string> {
    return this.listKeyedId(
      `listdate${planId}`,
      "Unlock your account to plan dates",
    );
  }

  private async listKeyedId(value: string, locked: string): Promise<string> {
    const [token] = await this.e2ee.createBlindIndexTokens(value);
    if (!token) throw new Error(locked);
    return Array.from(base64UrlToBytes(token).subarray(0, 16), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }

  /** Starts a shared list for this account's ideas and sections; its new key is sealed with the account key. */
  async createListShare(): Promise<ListShareKey> {
    try {
      const id = newClientEntityId();
      const key = await this.e2ee.createSharedKey();
      const sections = (await this.getUserSettings()).listSections;
      await this.client.post("/api/lists/share", {
        body: {
          id,
          encryptedKey: await this.e2ee.encryptJson(
            listKeyPayload(key),
            listShareKeyAad(id),
          ),
          encryptionKeyVersion: LIST_ITEM_ENCRYPTION_KEY_VERSION,
          ...(sections
            ? {
                encryptedSettings: await this.sealListSections(
                  { id, key },
                  sections,
                ),
              }
            : {}),
        },
      });
      return { id, key };
    } catch (error) {
      throw this.transformError(error, "Sharing could not be started");
    }
  }

  /** An invite link carrying the list key sealed with a secret that exists only in the link's fragment. */
  async createListShareInvite(
    share: ListShareKey,
    origin: string,
  ): Promise<string> {
    try {
      const id = newClientEntityId();
      const secret = await this.e2ee.createSharedKey();
      await this.client.post("/api/lists/share/invites", {
        body: {
          id,
          sealedKey: await this.e2ee.encryptJsonWithKey(
            secret,
            listKeyPayload(share.key),
            listShareInviteAad(share.id, id),
          ),
        },
      });
      const link = listInviteLink(origin, id, secret);
      // The secret exists only in the link, so this account keeps it sealed to show it again later.
      await this.updateUserSettings({ listInvite: link }).catch(
        () => undefined,
      );
      return link;
    } catch (error) {
      throw this.transformError(error, "The invite could not be made");
    }
  }

  /** Reads a pasted invite; one whose secret does not open the list key is refused. */
  async openListShareInvite(text: string): Promise<ListShareInviteView> {
    try {
      const parsed = parseListInvite(text);
      if (!parsed) throw new Error("Paste the whole invite link.");
      const invite = await this.client.get("/api/lists/invites/{id}", {
        path: { id: parsed.inviteId },
      });
      const opened = await this.e2ee.decryptJsonWithKey(
        parsed.secret,
        invite.sealedKey,
        listShareInviteAad(invite.shareId, invite.id),
      );
      const key = parseListKeyPayload(opened);
      if (!key) throw new Error("This invite link is not complete.");
      return {
        id: invite.id,
        shareId: invite.shareId,
        key,
        inviterName: invite.inviterName,
        inviterEmail: invite.inviterEmail,
        expiresAt: new Date(invite.expiresAt),
      };
    } catch (error) {
      throw this.transformError(error, "This invite could not be read");
    }
  }

  /** Joins with the list key sealed again under this account's own key, so it opens without the invite. */
  async joinListShare(invite: ListShareInviteView): Promise<void> {
    try {
      await this.client.post("/api/lists/invites/{id}/accept", {
        path: { id: invite.id },
        body: {
          encryptedKey: await this.e2ee.encryptJson(
            listKeyPayload(invite.key),
            listShareKeyAad(invite.shareId),
          ),
          encryptionKeyVersion: LIST_ITEM_ENCRYPTION_KEY_VERSION,
        },
      });
    } catch (error) {
      throw this.transformError(error, "The shared list could not be joined");
    }
  }

  /** Ends sharing for both accounts; each keeps a copy of every idea when its Lists next load. */
  async endListShare(): Promise<void> {
    try {
      await this.client.post("/api/lists/share/end");
    } catch (error) {
      throw this.transformError(error, "Sharing could not be stopped");
    }
  }

  async deleteListIdea(id: string): Promise<void> {
    try {
      await this.client.delete("/api/lists/items/{id}", { path: { id } });
    } catch (error) {
      throw this.transformError(error, "Failed to delete the idea");
    }
  }

  /** The API reads the link and its picture; the link is not stored there. */
  async previewListLink(url: string): Promise<ListLinkPreview> {
    try {
      return await this.client.post("/api/lists/link-preview", {
        body: {
          url,
        },
      });
    } catch (error) {
      throw this.transformError(error, "That link could not be read");
    }
  }

  /** A verified BIMI logo for a DMARC-passing From domain; the API neither stores nor logs the domain. */
  async getMailSenderLogo(domain: string): Promise<string | null> {
    const answer = await this.client.post("/api/mail/sender-logo", {
      body: { domain },
      retries: 0,
    });
    return answer.logo;
  }

  /** One site's films, series, anime or games matching a typed title; the API neither stores nor logs the query. */
  async searchListTitles(
    query: string,
    source: Schema<"ListSearchSource">,
    signal?: AbortSignal,
  ): Promise<Schema<"ListSearchResult">[]> {
    try {
      const answer = await this.client.post("/api/lists/search", {
        signal,
        body: {
          query,
          source,
        },
      });
      return answer.results;
    } catch (error) {
      throw this.transformError(error, "Search is not available right now");
    }
  }

  /** Places Apple Maps suggests for a typed place, measured from the account's time zone city; the API neither stores nor logs the query. */
  async searchListPlaces(
    query: string,
  ): Promise<Schema<"ListPlaceSearchResults">> {
    try {
      return await this.client.post("/api/lists/places", {
        body: { query },
        retries: 0,
      });
    } catch (error) {
      throw this.transformError(
        error,
        "Place search is not available right now",
      );
    }
  }

  /** Apple's map around a found place as a WebP `data:` URL, fetched by the API so the device never contacts Apple. */
  async getListPlaceMap(
    request: Schema<"ListPlaceMapRequest">,
  ): Promise<string> {
    try {
      const answer = await this.client.post("/api/lists/places/map", {
        body: request,
        retries: 0,
      });
      return answer.image;
    } catch (error) {
      throw this.transformError(error, "The map is not available right now");
    }
  }

  /** Which of Netflix, Prime Video and Crunchyroll carry a title in a country; the API neither stores nor logs the request. */
  async listWhereToWatch(
    request: Schema<"ListWhereToWatchRequest">,
  ): Promise<Schema<"ListStreamingService">[]> {
    try {
      const answer = await this.client.post("/api/lists/where-to-watch", {
        body: request,
      });
      return answer.services;
    } catch (error) {
      throw this.transformError(error, "Where it streams could not be checked");
    }
  }

  async getRecentContacts(): Promise<ApiResponse<"RecentContacts"> | null> {
    try {
      return await this.client.get("/api/recent-contacts");
    } catch (error) {
      throw this.transformError(error, "Failed to fetch recent contacts");
    }
  }

  async putRecentContacts(
    request: PutRecentContactsRequest,
  ): Promise<ApiResponse<"RecentContacts">> {
    try {
      return await this.client.put("/api/recent-contacts", { body: request });
    } catch (error) {
      throw this.transformError(error, "Failed to save recent contacts");
    }
  }

  async getMailSettings(): Promise<ApiResponse<"MailSettings"> | null> {
    try {
      return await this.client.get("/api/mail-settings");
    } catch (error) {
      throw this.transformError(error, "Failed to fetch mail settings");
    }
  }

  async putMailSettings(
    request: PutMailSettingsRequest,
  ): Promise<ApiResponse<"MailSettings">> {
    try {
      return await this.client.put("/api/mail-settings", { body: request });
    } catch (error) {
      throw this.transformError(error, "Failed to save mail settings");
    }
  }

  async lookupSolaceProfiles(
    request: SolaceProfileLookupRequest,
  ): Promise<SolaceProfileLookupResponse> {
    try {
      return await this.client.post("/api/profiles/lookup", { body: request });
    } catch (error) {
      throw this.transformError(error, "Failed to look up profile pictures");
    }
  }

  async uploadProfileAvatar(
    request: UploadProfileAvatarRequest,
  ): Promise<ProfileAvatarResponse> {
    try {
      return await this.client.put("/api/profiles/me/avatar", {
        body: request,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to upload profile picture");
    }
  }

  async removeProfileAvatar(): Promise<ProfileAvatarResponse> {
    try {
      return await this.client.delete("/api/profiles/me/avatar");
    } catch (error) {
      throw this.transformError(error, "Failed to remove profile picture");
    }
  }

  /** `currentPassword` is the derived auth key; each attempt counts against a small budget, so nothing is retried. */
  async deleteAccount(
    userId: string,
    request: Schema<"DeleteAccountRequest">,
  ): Promise<{ confirmed: boolean }> {
    try {
      const answer = accountDeletedSchema.safeParse(
        await this.client.delete("/api/account", {
          body: request,
          retries: 0,
          timeout: DELETE_ACCOUNT_TIMEOUT_MS,
        }),
      );
      if (answer.data?.deletedUserId !== userId) {
        throw new Error(UNEXPECTED_ANSWER_MESSAGE);
      }
      return { confirmed: true };
    } catch (error) {
      const failure = this.transformError(error, "Failed to delete account");
      // The session ends with the account, so this is what a retry hears after a lost answer, or an expired session.
      if (failure.statusCode === 401) return { confirmed: false };
      // Another request already deleted it, which is what this one asked for.
      if (isAccountNotFoundError(failure)) return { confirmed: true };
      throw failure;
    }
  }

  /** Removes this device's E2EE row once sign-out has deleted its private key. */
  async deleteE2eeDevice(
    deviceId: string,
    headers?: Record<string, string>,
  ): Promise<Schema<"SuccessMessage">> {
    try {
      return await this.client.delete("/api/e2ee/devices/{deviceId}", {
        path: { deviceId },
        headers,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to remove encryption device");
    }
  }

  async validateRecurrence(
    rule: string,
  ): Promise<Schema<"RecurrenceValidation">> {
    try {
      return await this.client.post("/api/recurring/validate", {
        body: { rule },
        idempotent: true,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to validate recurrence rule");
    }
  }

  async editRecurringEvent(
    id: string,
    request: EditRecurringEventRequest,
  ): Promise<WithOperationWarnings<CalendarEvent>> {
    // A detached occurrence gets its own id and ciphertext bound to it, since series content opens only under the series id.
    const newEventId =
      request.editScope === "all"
        ? undefined
        : (request.newEventId ?? newClientEntityId());
    try {
      const fillContent = newEventId
        ? !hasAllContent(request.updates)
        : needsStoredContent(request.updates);
      const filled = fillContent
        ? withStoredContent(request.updates, await this.getEvent(request.detachedEventId ?? id))
        : request.updates;
      // A detached occurrence is a new event to its guests, so those invited to the series are invited to it as well.
      const inviting = newEventId
        ? invitingGuests(filled, (email) => Boolean(filled.invited?.includes(email)))
        : filled;
      const updates = await this.e2ee.attachEventEncryptionShadow(
        inviting,
        newEventId ?? storedEventId(id),
      );
      const response = await this.client.put("/api/recurring/event/{id}", {
        path: { id },
        body: {
          ...request,
          ...(newEventId ? { newEventId } : {}),
          updates,
        },
      });
      const edited = await this.hydrateEncryptedEvent(response);
      return newEventId ? warnOfGuestsLeftOut(edited, inviting.participants) : edited;
    } catch (error) {
      const failure = this.transformError(error, "Failed to edit recurring event");
      // The id is this device's own, so a row under it means an earlier try was stored and only its answer was lost.
      const stored =
        newEventId && (failure.statusCode === 409 || request.detachedEventId)
          ? await this.getEvent(newEventId).catch(() => null)
          : null;
      if (!newEventId || !stored) throw failure;
      // That try can have ended before its guests were stored; the server mails only those it did not have yet.
      const invited = request.updates.invited ?? stored.invited;
      const { recurrence: _rule, ...content } = request.updates;
      // The server never repeats a single occurrence, but it would repeat the event that occurrence has become.
      const updates = request.editScope === "this_only" ? content : request.updates;
      const inviting = invitingGuests(updates, (email) => Boolean(invited?.includes(email)));
      return warnOfGuestsLeftOut(
        await this.updateEvent(newEventId, inviting),
        inviting.participants,
      );
    }
  }

  async deleteRecurringEvent(
    id: string,
    deleteScope: RecurrenceDeleteScope,
    occurrenceDate?: string,
    /** The row an edit gave this occurrence: with its version, deleting that puts the one occurrence back in the series. */
    detached?: { detachedEventId: string; expectedUpdatedAt?: string },
  ): Promise<Schema<"RecurringDeleted">> {
    try {
      return await this.client.delete("/api/recurring/event/{id}", {
        path: { id },
        query: { deleteScope, occurrenceDate, ...detached },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to delete recurring event");
    }
  }

  async importICS(
    request: ImportICSRequest,
    isCurrent: () => boolean = () => true,
    skipExisting = false,
  ): Promise<ImportICSResponse> {
    const generation = this.providerGeneration;
    const checkCurrent = () => {
      if (!isCurrent() || generation !== this.providerGeneration)
        throw new Error("Calendar import was cancelled.");
    };
    try {
      checkCurrent();
      if (!(await this.e2ee.hasActiveSession()))
        throw new Error("Unlock your account before importing a calendar");
      if (request.icsContent.length > 15 * 1024 * 1024)
        throw new Error("Calendar file is too large");
      const { parseIcsImport } =
        await import("@workspace/calendar-core/ics-import");
      const timezone =
        request.timezone ?? (await this.getUserSettings()).timezone;
      const parsed = parseIcsImport(request.icsContent, timezone);
      if (!parsed.events.length)
        throw new Error("No supported events found in calendar file");
      const encryptedEvents: EncryptedIcsImportEvent[] = [];
      const errors = [...parsed.errors];
      // A series and each of its overrides name the same series id, so it is keyed once.
      const importIds = new Map<string, Promise<string>>();
      const importId = (sourceUid: string, occurrenceDate: string | null) => {
        const value = JSON.stringify([sourceUid, occurrenceDate]);
        return once(importIds, value, () => this.icsImportId(value));
      };
      for (const batch of chunkArray(parsed.events, ICS_SEAL_BATCH_SIZE)) {
        const sealed = await Promise.all(
          batch.map(async (event) => {
            checkCurrent();
            const { sourceUid, occurrenceDate, excludedDates, ...content } =
              event;
            const id = newClientEntityId();
            const payload = await this.e2ee.attachEventEncryptionShadow(
              { ...content, calendarId: request.calendarId },
              id,
            );
            checkCurrent();
            if (
              (payload.encryptedContent?.length ?? 0) > MAX_EVENT_CONTENT_LENGTH
            ) {
              return null;
            }
            const externalId = await importId(
              sourceUid,
              occurrenceDate ?? null,
            );
            return encryptedIcsImportEventSchema.parse({
              id,
              externalId,
              seriesExternalId: occurrenceDate
                ? await importId(sourceUid, null)
                : undefined,
              occurrenceDate,
              excludedDates,
              start: content.start,
              end: content.end,
              allDay: Boolean(content.allDay),
              timezone: content.timezone,
              recurrence: content.recurrence,
              encryptedContent: payload.encryptedContent,
              encryptionKeyVersion: payload.encryptionKeyVersion,
            });
          }),
        );
        for (const event of sealed) {
          if (event) encryptedEvents.push(event);
          else errors.push("An event is too long to import and was skipped.");
        }
      }
      encryptedEvents.sort(
        (left, right) =>
          Number(Boolean(left.seriesExternalId)) -
          Number(Boolean(right.seriesExternalId)),
      );
      let eventsCreated = 0;
      for (let offset = 0; offset < encryptedEvents.length; offset += 100) {
        checkCurrent();
        const result = await this.client.post("/api/subscriptions/import-ics", {
          body: {
            calendarId: request.calendarId,
            encryptedEvents: encryptedEvents.slice(offset, offset + 100),
            ...(skipExisting ? { skipExisting: true } : {}),
          },
        });
        eventsCreated += result.eventsCreated;
        errors.push(...(result.errors ?? []));
      }
      return {
        success: true,
        eventsCreated,
        eventsTotal: parsed.eventsTotal,
        calendarName: parsed.calendarName,
        fileName: request.fileName,
        ...(errors.length ? { errors } : {}),
      };
    } catch (error) {
      throw this.transformError(error, "Failed to import ICS file");
    }
  }

  async resolveRiftboundStore(
    eventUrl: string,
  ): Promise<Schema<"RiftboundStore">> {
    const eventId = parseRiftboundEventUrl(eventUrl);
    const result = await this.client.post("/api/riftbound/stores/resolve", {
      body: { eventId },
      timeout: 45_000,
    });
    return riftboundStoreSchema.parse(result);
  }

  async syncRiftboundEvents(
    preferences: RiftboundPreferences,
    identityHash: string,
    isCurrent: () => boolean = () => true,
  ): Promise<{
    eventsCreated: number;
    failedEvents: number;
    events: RiftboundPublicEvent[];
  }> {
    const generation = this.providerGeneration;
    const current = () => isCurrent() && generation === this.providerGeneration;
    const previous = this.riftboundImport;
    const run = async () => {
      if (previous) await previous.catch(() => {});
      const config = riftboundPreferencesSchema.parse(preferences);
      if (!config.enabled)
        return { eventsCreated: 0, failedEvents: 0, events: [] };
      if (!current() || !(await this.e2ee.hasActiveSession()))
        throw new Error("Unlock your account before syncing Riftbound.");
      const data = await this.client.post("/api/riftbound/events", {
        body: {
          storeIds: config.stores.map((store) => store.id),
          includeRegistrations: config.registeredOnly,
        },
        timeout: 65_000,
      });
      if (!current()) throw new Error("Riftbound sync was cancelled.");
      const events = selectRiftboundEvents(
        data.map(({ start, ...event }) => {
          const at = new Date(start);
          return {
            ...event,
            start: Number.isNaN(at.getTime()) ? "" : at.toISOString(),
          };
        }),
        config,
        identityHash,
      );
      const settings = await this.getUserSettings();
      const recorded = new Set(settings.riftboundImportedIds ?? []);
      const fresh = events.filter((event) => !recorded.has(event.id));
      const imported = fresh.length
        ? await this.importICS(
            {
              calendarId: config.calendarId,
              timezone: settings.timezone,
              icsContent: buildRiftboundIcs(
                fresh.map(({ id, title, start, location }) => ({
                  id,
                  title,
                  start,
                  location,
                })),
                config.durationMinutes,
              ),
            },
            current,
            true,
          )
        : null;
      const failedEvents = imported?.errors?.length ?? 0;
      // Oldest IDs drop first past 200; after a partial failure or lost write the server's duplicate check still applies.
      if (fresh.length && !failedEvents) {
        await this.updateUserSettings(
          {
            riftboundImportedIds: [
              ...recorded,
              ...fresh.map((event) => event.id),
            ].slice(-200),
          },
          current,
        ).catch(() => undefined);
      }
      return {
        eventsCreated: imported?.eventsCreated ?? 0,
        failedEvents,
        events,
      };
    };
    const promise = run();
    this.riftboundImport = promise;
    try {
      return await promise;
    } finally {
      if (this.riftboundImport === promise) this.riftboundImport = null;
    }
  }

  private async icsImportId(value: string): Promise<string> {
    // Fixed-width hex preserves the entire UID as one keyed token without exposing it to the server.
    const encoded = Array.from(
      value,
      (character) =>
        character.codePointAt(0)?.toString(16).padStart(6, "0") ?? "",
    ).join("");
    const [token] = await this.e2ee.createBlindIndexTokens(
      `icsimport${encoded}`,
    );
    if (!token)
      throw new Error("Unlock your account before importing a calendar");
    return token;
  }

  /** A feed's name is sealed as its mirrored calendar's name, so both are opened from there; a sealed URL that does not open keeps its placeholder and is never synced. */
  private async hydrateSubscription<
    T extends CalendarSubscription,
  >(subscription: T): Promise<T> {
    const [calendar, sealed] = await Promise.all([
      this.hydrateCalendar(subscription.calendar),
      this.openSealedUrl(subscription),
    ]);
    const url = sealed?.url ?? subscription.url;
    return {
      ...subscription,
      name: calendar.name,
      url,
      calendar: { ...subscription.calendar, ...calendar },
    };
  }

  /** The sealed URL and whether it is bound to its feed; one sealed before binding opens only until this device refuses unbound content. */
  private async openSealedUrl(
    subscription: Pick<CalendarSubscription, "id" | "encryptedUrl">,
  ): Promise<{ url: string; bound: boolean } | null> {
    const { encryptedUrl } = subscription;
    if (!encryptedUrl) return null;
    const open = async (aad: string) =>
      openedFeedUrl(
        await this.e2ee.decryptJson(encryptedUrl, aad).catch(() => null),
      );
    const bound = await open(subscriptionUrlAad(subscription.id));
    if (bound) return { url: bound, bound: true };
    if (await this.e2ee.refusesUnboundContent()) return null;
    const unbound = await open(UNBOUND_SUBSCRIPTION_URL_AAD);
    return unbound ? { url: unbound, bound: false } : null;
  }

  /** Throws instead of sending a feed URL readable when no session is active. */
  private sealSubscriptionUrl(
    url: string,
    subscriptionId: string,
  ): Promise<string> {
    return this.e2ee.encryptJson({ url }, subscriptionUrlAad(subscriptionId));
  }

  /** Feeds whose URL was sealed before it was bound to the feed, with the URL opened here; none once this device refuses unbound content. */
  async getUnboundSubscriptionUrls(): Promise<UnboundSubscriptionUrl[]> {
    const provider = this.e2ee;
    const isCurrent = await this.captureSessionGuard();
    if (!isCurrent()) throw new Error("Account session changed.");
    const refusesUnbound = await provider.refusesUnboundContent();
    if (!isCurrent()) throw new Error("Account session changed.");
    if (refusesUnbound) return [];
    const subscriptions = await this.client.get("/api/subscriptions", {
      isCurrent,
    });
    const inspected = await Promise.all(
      subscriptions.map(
        async ({
          id,
          encryptedUrl,
        }): Promise<UnboundSubscriptionUrl | null> => {
          if (!isCurrent()) throw new Error("Account session changed.");
          if (!encryptedUrl) return null;
          const bound = await provider
            .decryptJson(encryptedUrl, subscriptionUrlAad(id))
            .catch(() => null);
          if (!isCurrent()) throw new Error("Account session changed.");
          if (openedFeedUrl(bound) !== null) return null;
          const opened = await provider
            .decryptJson(encryptedUrl, UNBOUND_SUBSCRIPTION_URL_AAD)
            .catch(() => null);
          if (!isCurrent()) throw new Error("Account session changed.");
          const url = openedFeedUrl(opened);
          if (url === null) {
            throw new Error("A sealed feed URL could not be authenticated.");
          }
          return { id, url, encryptedUrl, isCurrent };
        },
      ),
    );
    if (!isCurrent()) throw new Error("Account session changed.");
    return inspected.filter(
      (record): record is UnboundSubscriptionUrl => record !== null,
    );
  }

  /** Binding changes only AAD over the exact ciphertext read, never a newer foreground URL edit. */
  async bindSubscriptionUrl(record: UnboundSubscriptionUrl): Promise<void> {
    const provider = this.e2ee;
    const sessionCurrent = await this.captureSessionGuard();
    const isCurrent = () => record.isCurrent() && sessionCurrent();
    if (!isCurrent()) throw new Error("Account session changed.");
    const opened = await provider.decryptJson(
      record.encryptedUrl,
      UNBOUND_SUBSCRIPTION_URL_AAD,
    );
    if (!isCurrent()) throw new Error("Account session changed.");
    if (openedFeedUrl(opened) === null)
      throw new Error("A sealed feed URL could not be authenticated.");
    const sealed = await provider.encryptJson(
      opened,
      subscriptionUrlAad(record.id),
    );
    if (!isCurrent()) throw new Error("Account session changed.");
    const envelope = parseEncryptedJsonPayload(sealed);
    if (envelope?.version !== 2)
      throw new Error("A current account key is required to bind feed URLs.");
    await this.client.put("/api/e2ee/retained-content", {
      body: {
        kind: "subscriptionUrl",
        id: record.id,
        encryptionKeyVersion: 1,
        expectedEncryptedContent: record.encryptedUrl,
        encryptedContent: {
          version: envelope.version,
          algorithm: envelope.algorithm,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
        },
      },
      isCurrent,
    });
    if (!isCurrent()) throw new Error("Account session changed.");
  }

  /** Seals a feed name as a calendar name; throws instead of sending it readable when no session is active. */
  private async sealSubscriptionName(
    name: string,
  ): Promise<
    Pick<
      Schema<"CreateSubscriptionRequest">,
      "encryptedName" | "encryptionKeyVersion"
    >
  > {
    const { encryptedName, encryptionKeyVersion } =
      await this.e2ee.attachCalendarEncryptionShadow({ name });
    if (!encryptedName || encryptionKeyVersion === undefined)
      throw new Error("Calendar name is required");
    return { encryptedName, encryptionKeyVersion };
  }

  async getSubscriptions(): Promise<CalendarSubscription[]> {
    try {
      const subscriptions = await this.client.get("/api/subscriptions");
      return await Promise.all(
        subscriptions.map((subscription) =>
          this.hydrateSubscription(subscription),
        ),
      );
    } catch (error) {
      throw this.transformError(error, "Failed to load subscriptions");
    }
  }

  /** The server cannot compare sealed URLs, so duplicates are found in the decrypted list. */
  async createSubscription(
    request: CreateSubscriptionRequest,
  ): Promise<CalendarSubscription> {
    try {
      const { name, ...rest } = request;
      const id = newClientEntityId();
      const sealed = {
        ...(await this.sealSubscriptionName(name)),
        encryptedUrl: await this.sealSubscriptionUrl(request.url, id),
      };
      const url = request.url.trim();
      if (
        (await this.getSubscriptions()).some(
          (subscription) => subscription.url.trim() === url,
        )
      ) {
        throw new Error("You are already subscribed to this calendar URL");
      }
      const created = await this.client.post("/api/subscriptions", {
        body: {
          ...rest,
          id,
          ...sealed,
        },
      });
      return await this.hydrateSubscription(created);
    } catch (error) {
      throw this.transformError(error, "Failed to create subscription");
    }
  }

  async updateSubscription(
    id: string,
    request: UpdateSubscriptionRequest,
  ): Promise<CalendarSubscription> {
    try {
      const { name, url, ...rest } = request;
      const updated = await this.client.put("/api/subscriptions/{id}", {
        path: { id },
        body: {
          ...rest,
          ...(name === undefined ? {} : await this.sealSubscriptionName(name)),
          ...(url === undefined
            ? {}
            : { encryptedUrl: await this.sealSubscriptionUrl(url, id) }),
        },
      });
      return await this.hydrateSubscription(updated);
    } catch (error) {
      throw this.transformError(error, "Failed to update subscription");
    }
  }

  /** Both apps promise the feed's events go with it; kept events would turn the feed into a writable calendar of plaintext. */
  async deleteSubscription(id: string): Promise<DeleteSubscriptionResponse> {
    try {
      return await this.client.delete("/api/subscriptions/{id}", {
        path: { id },
        query: { deleteEvents: true },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to delete subscription");
    }
  }

  /** A feed syncs only from its URL as opened on this device (`feedSyncUrl`); the server never stores it. */
  async syncSubscription(
    subscription: Pick<CalendarSubscription, "id" | "url">,
  ): Promise<SyncSubscriptionResponse> {
    try {
      const url = feedSyncUrl(subscription);
      if (!url) throw new Error("This calendar's address could not be opened on this device.");
      return await this.client.post("/api/subscriptions/{id}/sync", {
        path: { id: subscription.id },
        body: { url },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to sync subscription");
    }
  }

  /** Syncs the sealed feeds whose interval has passed, one at a time; resolves to how many it tried and how many events changed. */
  async syncDueSubscriptions(
    now: number = Date.now(),
  ): Promise<{ attempted: number; changed: number }> {
    if (!(await this.e2ee.hasActiveSession()))
      return { attempted: 0, changed: 0 };
    const due = (await this.getSubscriptions()).filter((subscription) =>
      isFeedSyncDue(subscription, now),
    );
    let changed = 0;
    for (const subscription of due) {
      // A failed fetch is recorded on the feed, so one bad feed never stops the rest.
      const result = await this.syncSubscription(subscription).catch(() => undefined);
      changed +=
        (result?.eventsAdded ?? 0) +
        (result?.eventsUpdated ?? 0) +
        (result?.eventsDeleted ?? 0);
    }
    return { attempted: due.length, changed };
  }

  async getEventNotifications(
    eventId: string,
  ): Promise<ApiResponse<"EventNotifications">> {
    try {
      // A generated occurrence has no reminders of its own, and an editor saving its series writes back what this returns.
      return await this.client.get("/api/notifications/event/{eventId}", {
        path: { eventId: storedEventId(eventId) },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to get event notifications");
    }
  }

  async updateEventNotifications(
    eventId: string,
    notifications: CreateNotificationRequest["notifications"],
    options?: Pick<CreateNotificationRequest, "encryptedDisplayTitle">,
  ): Promise<Schema<"NotificationUpdateResult">> {
    try {
      // Sealed here so every caller's reminders can show their start on iPhone without the push carrying it.
      const sealed = await Promise.all(
        notifications.map(async (setting) => {
          const encryptedLead = await this.e2ee
            .encryptNotificationLead(eventId, setting.minutesBefore)
            .catch(() => undefined);
          return encryptedLead === undefined
            ? setting
            : { ...setting, encryptedLead };
        }),
      );
      return await this.client.put("/api/notifications/event/{eventId}", {
        path: { eventId },
        body: {
          notifications: sealed,
          ...(options?.encryptedDisplayTitle !== undefined
            ? { encryptedDisplayTitle: options.encryptedDisplayTitle }
            : {}),
        },
      });
    } catch (error) {
      throw this.transformError(error, "Failed to update event notifications");
    }
  }

  /** Seals the title and leads an event's pending reminders lack, without rescheduling them; false when nothing could be sealed. */
  async sealPendingReminders(eventId: string): Promise<boolean> {
    if (!(await this.e2ee.hasActiveSession())) return false;
    const [{ data }, stored] = await Promise.all([
      this.getEventNotifications(eventId),
      this.client.get("/api/events/{id}", { path: { id: eventId } }),
    ]);
    const opened = await this.openStoredEvent(stored);
    const pending = [
      ...new Set(
        data.notifications
          .filter((notification) => !notification.isSent)
          .map((notification) => notification.minutesBefore),
      ),
    ];
    const leads = (
      await Promise.all(
        pending.map(async (minutesBefore) => {
          const encryptedLead = await this.e2ee.encryptNotificationLead(
            eventId,
            minutesBefore,
          );
          return encryptedLead ? { minutesBefore, encryptedLead } : null;
        }),
      )
    ).filter((lead) => lead !== null);
    const title = opened?.title.trim();
    const encryptedDisplayTitle = title
      ? await this.e2ee.encryptNotificationTitle(eventId, title)
      : undefined;
    if (leads.length === 0 && !encryptedDisplayTitle) return false;
    await this.client.put("/api/notifications/event/{eventId}/sealed", {
      path: { eventId },
      body: {
        leads,
        ...(encryptedDisplayTitle ? { encryptedDisplayTitle } : {}),
      },
    });
    return true;
  }

  async registerPushDevice(
    input: RegisterPushDeviceRequest,
    options?: RequestOptions,
  ): Promise<PushDeviceRegistrationResult> {
    try {
      return await this.client.put("/api/push/devices", {
        body: input,
        ...options,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to register push device");
    }
  }

  async listPushDevices(): Promise<ApiResponse<"PushDeviceList">> {
    try {
      return await this.client.get("/api/push/devices");
    } catch (error) {
      throw this.transformError(error, "Failed to list push devices");
    }
  }

  async authorizeMailNotificationPreview(
    token: string,
    isCurrent: () => boolean,
  ): Promise<ApiResponse<"NotificationPreviewAuthorization">> {
    return this.client.post("/api/push/mail-preview-authorization", {
      body: { token },
      isCurrent,
      retries: 0,
      cache: "no-store",
    });
  }

  async unregisterPushDevice(
    token?: string,
    headers?: Record<string, string>,
    options?: RequestOptions,
  ): Promise<PushDeviceUnregisterResult> {
    try {
      return await this.client.delete("/api/push/devices", {
        ...options,
        body: { token },
        headers,
      });
    } catch (error) {
      throw this.transformError(error, "Failed to unregister push device");
    }
  }

  async sendTestPushNotification(): Promise<PushTestNotificationResult> {
    try {
      return await this.client.post("/api/push/test");
    } catch (error) {
      throw this.transformError(error, "Failed to send test notification");
    }
  }

  private transformError(error: unknown, defaultMessage: string): ApiError {
    if (
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      "error" in error &&
      "message" in error
    ) {
      return error as ApiError;
    }

    if (error instanceof Error && error.name === "AbortError") {
      return {
        error: "Timeout Error",
        message: "The request took too long to complete. Please try again.",
        statusCode: 0,
      };
    }

    // A browser throws a TypeError; Expo's fetch throws a plain error of its own.
    if (
      isConnectionFailure(error) ||
      (error instanceof Error && error.name === "TypeError")
    ) {
      return {
        error: "Network Error",
        message: "Couldn't reach Solace. Check your connection and try again.",
        statusCode: 0,
      };
    }

    return {
      error: CLIENT_ERROR,
      message:
        error instanceof Error && error.message
          ? error.message
          : defaultMessage,
      statusCode:
        error &&
        typeof error === "object" &&
        "status" in error &&
        typeof (error as { status?: unknown }).status === "number"
          ? ((error as { status: number }).status ?? 500)
          : 500,
    };
  }
}
