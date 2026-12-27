import type { Schema } from "@workspace/api-contracts";
import * as z from "./zod";
import { CALENDAR_COLORS, isValidCalendarColor } from "./color-utils";
import { isReservedSystemEmail } from "./mail-addresses";
import { CLIENT_ENTITY_ID_PATTERN } from "./content-encryption";
import { isRuntimeTimezone } from "./timezone";

const PARTICIPANT_EMAIL_REGEX =
  /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

export const encryptionStateSchema = z.enum(["plaintext", "encrypted"]);
export type EncryptionState = z.infer<typeof encryptionStateSchema>;

export const eventParticipantRoleSchema = z.enum(["organizer", "attendee"]);
export type EventParticipantRole = z.infer<typeof eventParticipantRoleSchema>;

export const eventParticipantStatusSchema = z.enum([
  "pending",
  "accepted",
  "declined",
  "tentative",
]);
export type EventParticipantStatus = z.infer<typeof eventParticipantStatusSchema>;

export const recurrenceFrequencySchema = z.enum([
  "daily",
  "weekly",
  "monthly",
  "yearly",
]);

export const timezoneSchema = z.string().refine(isRuntimeTimezone, {
  error: "Invalid timezone identifier",
});

export const recurrenceRuleObjectSchema = z
  .object({
    frequency: recurrenceFrequencySchema,
    interval: z.number().int().min(1).max(999),
    count: z.number().int().min(1).optional(),
    until: z.string().optional(),
    timezone: timezoneSchema.optional(),
    byWeekDay: z.array(z.number().int().min(0).max(6)).optional(),
    byMonthDay: z.array(z.number().int().min(1).max(31)).optional(),
    byMonth: z.array(z.number().int().min(1).max(12)).optional(),
    weekStart: z.number().int().min(0).max(6).optional(),
  })
  .strict();

export const eventParticipantInputSchema = z
  .object({
    email: z
      .string()
      .min(3)
      .max(320)
      .regex(PARTICIPANT_EMAIL_REGEX)
      .refine(
        (email) => !isReservedSystemEmail(email),
        { error: "Cannot invite system or administrative email addresses" },
      ),
    displayName: z.string().max(120).optional(),
    role: eventParticipantRoleSchema.optional(),
    status: eventParticipantStatusSchema.optional(),
  })
  .strict();

/** The contract half keeps required keys where apps/web's non-strict build would make every inferred key optional. */
export type EventParticipantInput = z.infer<typeof eventParticipantInputSchema> &
  Schema<"ParticipantInput"> & {
    /** Client-only: the user added this guest in this edit, so the save may send them a readable copy; never read from the server. */
    invite?: true;
  };

/** The API's caps on one event's sealed content and participants. */
export const MAX_EVENT_CONTENT_LENGTH = 65_536;
export const MAX_EVENT_PARTICIPANTS = 200;

export const encryptedIcsImportEventSchema = z.object({
  id: z.string().regex(CLIENT_ENTITY_ID_PATTERN),
  externalId: z.string().min(1).max(128),
  seriesExternalId: z.string().min(1).max(128).optional(),
  occurrenceDate: z.iso.datetime().optional(),
  excludedDates: z.array(z.iso.datetime()).max(1000).default([]),
  start: z.iso.datetime(), end: z.iso.datetime(),
  allDay: z.boolean(), timezone: timezoneSchema,
  recurrence: z.string().optional(),
  encryptedContent: z.string().min(1).max(MAX_EVENT_CONTENT_LENGTH),
  encryptionKeyVersion: z.number().int().min(1).optional(),
}).strict().superRefine((event, ctx) => {
  if (Boolean(event.seriesExternalId) !== Boolean(event.occurrenceDate)) ctx.addIssue({ code: "custom", message: "An override requires a series and occurrence date" });
  if (new Date(event.end) <= new Date(event.start)) ctx.addIssue({ code: "custom", message: "End must follow start" });
  if (event.recurrence) {
    try { recurrenceRuleObjectSchema.parse(JSON.parse(event.recurrence)); }
    catch { ctx.addIssue({ code: "custom", message: "Invalid recurrence rule" }); }
  }
});
export type EncryptedIcsImportEvent = z.infer<typeof encryptedIcsImportEventSchema> &
  Schema<"EncryptedIcsEvent">;

/** Wire format "v1.<iv b64url>.<ciphertext+tag b64url>"; the server stores it opaquely. */
export const MAX_ENCRYPTED_NOTIFICATION_TITLE_LENGTH = 1200;
export const encryptedNotificationTitleSchema = z
  .string()
  .max(MAX_ENCRYPTED_NOTIFICATION_TITLE_LENGTH)
  .regex(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,}$/);

export const themeSchema = z.enum(["light", "dark", "system"]);

const calendarColorMessage = `Color must be one of: ${CALENDAR_COLORS.join(", ")} or a valid hex color (e.g., #FF0000)`;

export const calendarColorSchema = z
  .string()
  .refine(isValidCalendarColor, { error: calendarColorMessage });

export type PutRecentContactsRequest = Schema<"PutRecentContactsRequest">;

export type PutMailSettingsRequest = Schema<"PutMailSettingsRequest">;

export type BulkEventRequest = Schema<"BulkEventRequest"> & {
  action: "move" | "delete" | "duplicate";
};
