import type { Schema } from "@workspace/api-contracts";
import type {
  CalendarKind,
  CalendarSubscriptionSummary,
  CalendarSubscriptionSyncResponse,
  CreateCalendarSubscriptionRequest,
  DeleteCalendarSubscriptionResponse,
  ImportIcsRequest,
  ImportIcsResponse,
  UpdateCalendarSubscriptionRequest,
} from "@workspace/calendar-ics";
import type { RecurrenceRule as SharedRecurrenceRule } from "@workspace/calendar-ics/recurrence";

/** Defined here so calendar-core has no dependency on the web-only @workspace/ui package. */
export type CalendarView = "month" | "week" | "3day" | "day" | "agenda";

export const CALENDAR_VIEWS: readonly CalendarView[] = [
  "month",
  "week",
  "3day",
  "day",
  "agenda",
];

export const AgendaDaysToShow = 30;

export interface EventSearchCorpusResult {
  events: CalendarEvent[];
  total: number;
  nextOffset: number | null;
}

export interface EventSearchCorpusParams {
  limit?: number;
  offset?: number;
  readableInvitations?: boolean;
  /** Series carry `recurrenceExceptions`, which a calendar export needs. */
  includeExceptions?: boolean;
}

export type EventColor =
  | "blue"
  | "orange"
  | "violet"
  | "rose"
  | "emerald"
  | "red"
  | "cyan"
  | "lime"
  | "amber"
  | "indigo"
  | "pink"
  | "teal"
  | string;

import type {
  EncryptionState,
  EventParticipantInput,
  EventParticipantRole,
  EventParticipantStatus,
} from "./route-schemas";
import type { TimeFormat } from "./time-format";

export type {
  EncryptionState,
  EventParticipantRole,
  EventParticipantStatus,
  EventParticipantInput,
} from "./route-schemas";

export interface NameEncryptionShadowRequest {
  encryptedName?: string;
  encryptionKeyVersion?: number;
}

export interface EventContentEncryptionShadowRequest {
  encryptedContent?: string;
  encryptionKeyVersion?: number;
  /** Colour and category travel inside `encryptedContent`, so the server clears its plaintext copies. */
  attributesEncrypted?: boolean;
}

export interface Calendar {
  id: string;
  name: string;
  encryptedName?: string | null;
  blindIndexTokens?: string[] | null;
  encryptionState?: EncryptionState;
  encryptionKeyVersion?: number;
  color: EventColor;
  kind: CalendarKind;
  isPublic: boolean;
  isVisible: boolean;
  isDefault: boolean;
  isSyncOnly: boolean;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string | null;
  encryptedContent?: string | null;
  blindIndexTokens?: string[] | null;
  encryptionState?: EncryptionState;
  encryptionKeyVersion?: number;
  /** Client-only: the content did not open on this device, so the event is read-only here. */
  contentUnavailable?: boolean;
  start: Date;
  end: Date;
  timezone?: string | null;
  allDay?: boolean;
  location?: string | null;
  color?: string | null;
  calendarId: string;
  calendar?: Calendar | null;
  categoryId?: string | null;
  category?: EventCategory | null;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
  reminder?: number | null;
  recurrence?: string | null;
  parentEventId?: string | null;
  isCancelled?: boolean;
  isRecurringInstance?: boolean;
  isSynced?: boolean;
  externalId?: string | null;
  subscriptionId?: string | null;
  syncedAt?: Date | null;
  stalwartAccountId?: string | null;
  stalwartCalendarId?: string | null;
  stalwartEventId?: string | null;
  stalwartUid?: string | null;
  stalwartSyncedAt?: string | null;
  participants?: EventParticipant[];
  /** Client-only, opened from the sealed content: addresses invited from this account, which the server cannot add to. */
  invited?: string[];
  /** Client-only, opened from the sealed content: people an imported calendar file names, whom the server never sees. */
  attendees?: EventParticipantInput[];
  recurrenceExceptions?: Array<{
    exceptionDate: string;
    modifiedEventId: string | null;
    type: string;
  }>;
}

export interface EventParticipant {
  id: string;
  eventId: string;
  userId?: string | null;
  email: string;
  displayName?: string | null;
  image?: string | null;
  role: EventParticipantRole;
  status: EventParticipantStatus;
  createdAt?: Date;
  updatedAt?: Date;
}

export type EventGuest = Omit<EventParticipantInput, "displayName" | "invite"> &
  Pick<EventParticipant, "displayName" | "image">;

/** Everyone on an event: the guests the server knows, then the people only an imported file named. */
export function eventGuests(event: {
  participants?: readonly EventGuest[];
  attendees?: readonly EventGuest[];
}): EventGuest[] {
  const known = event.participants ?? [];
  const emails = new Set(known.map((guest) => guest.email));
  return [
    ...known,
    ...(event.attendees ?? []).filter((guest) => !emails.has(guest.email)),
  ];
}

export function getCurrentUserInvitationStatus(
  event: Pick<CalendarEvent, "userId" | "participants">,
): EventParticipantStatus | null {
  const participant = event.participants?.find(
    (entry) => entry.userId === event.userId && entry.role !== "organizer",
  );

  return participant?.status ?? null;
}

export type InvitationResponseStatus = Extract<
  EventParticipantStatus,
  "accepted" | "declined" | "tentative"
>;

/** Status to show in RSVP controls. Organizers and unanswered invites return null. */
export function getInvitationResponseStatus(
  event: Pick<CalendarEvent, "userId" | "participants"> | null | undefined,
  canEdit: boolean,
): InvitationResponseStatus | null {
  if (!event || canEdit) {
    return null;
  }

  const status = getCurrentUserInvitationStatus(event);
  return status === "accepted" ||
    status === "declined" ||
    status === "tentative"
    ? status
    : null;
}

export function shouldShowInvitationActions(
  event:
    | Pick<CalendarEvent, "id" | "userId" | "participants" | "isCancelled">
    | null
    | undefined,
): boolean {
  if (!event?.id) {
    return false;
  }
  if (canCurrentUserEditEvent(event)) {
    return false;
  }
  return !isCancelledCalendarEvent(event);
}

export function isAwaitingUserInvitationResponse(
  event: Pick<CalendarEvent, "userId" | "participants">,
): boolean {
  const status = getCurrentUserInvitationStatus(event);
  return status === "pending" || status === "tentative";
}

export function isUserDeclinedInvitationEvent(
  event: Pick<CalendarEvent, "userId" | "participants">,
): boolean {
  return getCurrentUserInvitationStatus(event) === "declined";
}

export function canCurrentUserEditEvent(
  event: Pick<CalendarEvent, "userId" | "participants">,
): boolean {
  const participant = event.participants?.find(
    (entry) => entry.userId === event.userId,
  );

  if (!participant) {
    return true;
  }

  return participant.role === "organizer";
}

export function canCurrentUserDeleteEvent(
  event: Pick<
    CalendarEvent,
    "isSynced" | "isCancelled" | "externalId" | "participants" | "userId"
  >,
): boolean {
  if (event.isSynced === true) {
    return false;
  }

  if (isAttendeeImportedInvitationEvent(event)) {
    if (isCancelledCalendarEvent(event)) {
      return true;
    }

    return getCurrentUserInvitationStatus(event) === "accepted";
  }

  return true;
}

export function invitationByExternalIdQueryKey(externalId: string) {
  return ["invitations", "by-external-id", externalId] as const;
}

export function isAttendeeImportedInvitationEvent(
  event: Pick<CalendarEvent, "externalId" | "participants" | "userId">,
): boolean {
  return Boolean(event.externalId?.trim()) && !canCurrentUserEditEvent(event);
}

export function isCancelledCalendarEvent(
  event: Pick<CalendarEvent, "isCancelled">,
): boolean {
  return event.isCancelled === true;
}

export function canCurrentUserModifyEvent(
  event: Pick<
    CalendarEvent,
    "id" | "userId" | "participants" | "isSynced" | "isCancelled"
  >,
): boolean {
  if (!event.id) {
    return false;
  }

  if (event.isSynced === true) {
    return false;
  }

  if (isCancelledCalendarEvent(event)) {
    return false;
  }

  return canCurrentUserEditEvent(event);
}

export interface EventCategory {
  id: string;
  name: string;
  encryptedName?: string | null;
  blindIndexTokens?: string[] | null;
  encryptionState?: EncryptionState;
  encryptionKeyVersion?: number;
  color: string;
  isActive: boolean;
  userId: string;
  usageCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface EventsResponse {
  events: CalendarEvent[];
  categories: EventCategory[];
  calendars: Calendar[];
}

/** Client shape before encryption; on the wire `EventWireRequest` carries ciphertext in place of title, description, location, colour and category. */
export interface CreateEventRequest extends EventContentEncryptionShadowRequest {
  title: string;
  description?: string;
  start: string;
  end: string;
  timezone?: string;
  allDay?: boolean;
  location?: string;
  color?: EventColor;
  calendarId: string;
  categoryId?: string;
  reminder?: number;
  recurrence?: string;
  participants?: EventParticipantInput[];
  invited?: string[];
  attendees?: EventParticipantInput[];
}

export interface CreateCalendarRequest extends NameEncryptionShadowRequest {
  name: string;
  color: EventColor;
  isDefault?: boolean;
}

export interface UpdateCalendarRequest extends Partial<CreateCalendarRequest> {
  isVisible?: boolean;
}

export type UpdateEventRequest = Partial<CreateEventRequest>;

export interface CreateCategoryRequest extends NameEncryptionShadowRequest {
  name: string;
  color: EventColor;
}

export type UpdateCategoryRequest = Partial<CreateCategoryRequest>;

export interface DeleteResponse {
  success: boolean;
  message: string;
  deletedEventId?: string;
  /** Set when the event went to the trash, where `restoreTrashedEvent` can bring it back for 30 days. */
  trashId?: string;
}

/** A trash entry with its title opened on this device; `id` is the entry, `eventId` the id a restore keeps. */
export interface TrashedCalendarEvent {
  id: string;
  eventId: string;
  calendarId: string;
  /** The original calendar is gone or read-only, so a restore lands in the default calendar. */
  calendarMissing: boolean;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  timezone: string;
  recurrence: string | null;
  trashedAt: Date;
  purgeAt: Date;
}

export interface ApiError {
  error: string;
  message: string;
  statusCode: number;
  details?: unknown;
}

/** Type guard for API errors thrown by the calendar HTTP client. */
export function isApiError(value: unknown): value is ApiError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ApiError).statusCode === "number" &&
    typeof (value as ApiError).message === "string"
  );
}

/** The API answers a missing or foreign event with 400 and this message, pinned by its suite. */
export const EVENT_NOT_FOUND_MESSAGE = "Event not found or access denied";

export function isEventNotFoundError(value: unknown): boolean {
  return isApiError(value) && value.message === EVENT_NOT_FOUND_MESSAGE;
}

export interface UserSettings {
  id: string;
  userId: string;
  theme: "light" | "dark" | "system";
  defaultView: CalendarView;
  weekStartDay: number;
  timezone: string;
  timeFormat: TimeFormat;
  workingHoursStart: number;
  workingHoursEnd: number;
  workingDays: string;
  emailNotifications: boolean;
  pushNotifications: boolean;
  browserNotifications: boolean;
  reminderSound: boolean;
  defaultEventDuration: number;
  /** Absent means 15 minutes; 0 means new events start without a reminder. */
  defaultReminderMinutes?: number;
  defaultCalendarId?: string | null;
  compactView: boolean;
  showWeekNumbers: boolean;
  showDeclinedEvents: boolean;
  riftbound?: import("./riftbound-settings").RiftboundPreferences;
  riftboundImportedIds?: string[];
  /** Absent means on; off disables every single-key shortcut (WCAG 2.1.4). */
  keyboardShortcuts?: boolean;
  /** Set once every event is bound to its row id; from then on unbound event content is refused. */
  eventContentBound?: boolean;
  lists?: import("./lists-watch").ListsPreferences;
  /** The sections of the account's own Lists board; a shared list keeps its own. */
  listSections?: import("./lists-sections").ListSection[];
  /** The last invite link this account made; shown again while the server still lists that invite as open. */
  listInvite?: string;
  /** The `LIST_PICTURES_VERSION` every idea with a link was last given pictures of. */
  listPicturesVersion?: number;
  /** The planned dates this account's calendar holds its own event for, the other member's of a shared list included. */
  listDateEvents?: import("./lists-plan").ListDateEvents;
  createdAt: Date;
  updatedAt: Date;
}

export type UpdateSettingsRequest = Partial<
  Omit<UserSettings, "id" | "userId" | "createdAt" | "updatedAt">
>;

export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";

export type RecurrenceRule = SharedRecurrenceRule;

export type RecurrenceEditScope = "this_only" | "this_and_future" | "all";
export type RecurrenceDeleteScope = "this_only" | "this_and_future" | "all";

export interface EditRecurringEventRequest {
  editScope: RecurrenceEditScope;
  occurrenceDate?: string;
  updates: UpdateEventRequest;
  /** The id a detached occurrence or split-off half takes; send the same one again when the answer to an earlier try was lost. */
  newEventId?: string;
}

export interface CalendarDeleteResponse {
  success: boolean;
  message: string;
  deletedCalendarId: string;
  eventsAffected: number;
  action: string;
}

export interface BulkEventResponse {
  success: boolean;
  message: string;
  eventsProcessed: number;
  action: string;
  createdEvents?: CalendarEvent[];
}

export interface EventNotification {
  id?: string;
  eventId?: string;
  notificationType: "browser" | "email";
  minutesBefore: number;
  isEnabled: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CreateNotificationRequest {
  notifications: Array<{
    notificationType: "browser" | "email";
    minutesBefore: number;
    isEnabled: boolean;
  }>;
  /** `encryptNotificationTitle` output from `@workspace/e2ee`; never plaintext. */
  encryptedDisplayTitle?: string | null;
}

export type CalendarSubscription = CalendarSubscriptionSummary &
  Partial<
    Pick<Schema<"CalendarSubscription">, "nameRevision" | "encryptedUrl">
  >;
export type CreateSubscriptionRequest = CreateCalendarSubscriptionRequest;
/** `url` never leaves the device readable: the client sends it sealed as `encryptedUrl`. */
export type UpdateSubscriptionRequest = UpdateCalendarSubscriptionRequest &
  Pick<Schema<"UpdateSubscriptionRequest">, "expectedNameRevision"> & {
    url?: string;
  };
export type DeleteSubscriptionResponse = DeleteCalendarSubscriptionResponse;
export type SyncSubscriptionResponse = CalendarSubscriptionSyncResponse;
export type ImportICSRequest = ImportIcsRequest;
export type ImportICSResponse = ImportIcsResponse;

export function formatIcsImportSummary(result: ImportICSResponse): string {
  return `Imported ${result.eventsCreated} of ${result.eventsTotal} events${
    result.calendarName ? ` into ${result.calendarName}` : ""
  }`;
}

export interface E2eeDeviceRecord {
  id: string;
  userId: string;
  deviceId: string;
  deviceLabel: string | null;
  publicKey: string;
  publicKeyAlgorithm: string;
  wrappedAccountKey: string;
  wrappedSearchKey: string;
  wrapAlgorithm: string;
  keyVersion: number;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface E2eePasswordRecord {
  id: string;
  userId: string;
  kdfAlgorithm: string;
  kdfSalt: string;
  kdfIterations: number;
  kdfMemoryKiB: number | null;
  kdfParallelism: number | null;
  wrappedAccountKey: string;
  wrappedSearchKey: string;
  wrapAlgorithm: string;
  keyVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface E2eeBootstrapCalendar {
  id: string;
  name: string;
  encryptedName: string | null;
  blindIndexTokens: string[];
  encryptionState: EncryptionState;
  encryptionKeyVersion: number;
  color: EventColor;
  kind: CalendarKind;
  isDefault: boolean;
  isVisible: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface E2eeBootstrapResponse {
  recoveryKitRequired?: boolean;
  algorithms: {
    content: "AES-GCM-256";
    blindIndex: "HMAC-SHA-256";
    wrapping: string;
    passwordWrapping: string;
  };
  devices: E2eeDeviceRecord[];
  passwordEnvelope: E2eePasswordRecord | null;
  calendars: E2eeBootstrapCalendar[];
}

export interface UpsertE2eeDeviceRequest {
  deviceId: string;
  deviceLabel?: string;
  publicKey: string;
  publicKeyAlgorithm?: string;
  wrappedAccountKey?: string;
  wrappedSearchKey?: string;
  wrapAlgorithm?: string;
  keyVersion?: number;
}

export type UpsertE2eePasswordRequest = Schema<"PasswordEnvelopeRequest">;
