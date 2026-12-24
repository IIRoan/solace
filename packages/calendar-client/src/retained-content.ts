import type { Schema } from "@workspace/api-contracts";
import {
  USER_SETTINGS_PREFERENCES_AAD,
  MAIL_SYNCED_SETTINGS_AAD,
  encryptedNameAad,
  eventContentAad,
  listItemAad,
  listShareKeyAad,
  subscriptionUrlAad,
  UNBOUND_SUBSCRIPTION_URL_AAD,
} from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import { parseEncryptedJsonPayload, type E2eeProvider } from "@workspace/e2ee";
import type { HttpClient } from "./http-client";
import type { KeyUseCount } from "./mail-key-use";

const textEncoder = new TextEncoder();
const PROGRESS_AAD = "retained-content-progress:v1";
const MAX_PAGES = 4;
const MAX_RECORDS = 128;
const MAX_PAGE_BYTES = 524_288;
const MAX_PASS_BYTES = 2_097_152;
const cursorSchema = z
  .object({
    kind: z.enum([
      "calendarName",
      "categoryName",
      "appSettings",
      "mailSettings",
      "recentContacts",
      "subscriptionUrl",
      "trashEvent",
      "reminderTitle",
      "reminderLead",
      "trashReminderTitle",
      "trashReminderLead",
      "listItem",
      "listShareKey",
    ]),
    id: z.string().min(1).max(128),
  })
  .strict();
const progressSchema = z
  .object({ version: z.literal(1), cursor: cursorSchema.nullable() })
  .strict();

function aad(record: Schema<"RetainedContent">): string | null {
  switch (record.kind) {
    case "calendarName":
      return encryptedNameAad("calendar", record.encryptionKeyVersion);
    case "categoryName":
      return encryptedNameAad("category", record.encryptionKeyVersion);
    case "appSettings":
      return USER_SETTINGS_PREFERENCES_AAD;
    case "mailSettings":
      return MAIL_SYNCED_SETTINGS_AAD;
    case "recentContacts":
      return "recent-contacts:v1";
    case "subscriptionUrl":
      return subscriptionUrlAad(record.id);
    case "trashEvent":
      return record.eventId
        ? eventContentAad(record.encryptionKeyVersion, record.eventId)
        : null;
    case "listItem":
      return listItemAad(record.id);
    case "listShareKey":
      return listShareKeyAad(record.id);
    default:
      return null;
  }
}

function reminderKind(
  kind: Schema<"RetainedContent">["kind"],
): "title" | "lead" | null {
  if (kind === "reminderTitle" || kind === "trashReminderTitle") return "title";
  if (kind === "reminderLead" || kind === "trashReminderLead") return "lead";
  return null;
}

/** Reminders the inventory counts a second time beside their sealed title and lead. */
const COUNTED_TWICE = new Set([
  "pendingReminders",
  "storedReminders",
  "trashedReminders",
]);

const REMINDER_KINDS = new Set([
  "reminderTitle",
  "reminderLead",
  "trashReminderTitle",
  "trashReminderLead",
]);

/** Counts the calendar data, settings and saved keys that still need the earlier account key; writes nothing. */
export async function countAccountKeyUse(
  client: HttpClient,
  provider: E2eeProvider,
  signal: AbortSignal,
): Promise<KeyUseCount> {
  const sessionCurrent = await provider.captureSessionGuard();
  const isCurrent = () => sessionCurrent() && !signal.aborted;
  let cursor: Schema<"RetainedContentCursor"> | null = null;
  let report: Schema<"RetainedContentInventory">;
  const reminders = new Map<string, "current" | "older" | "unreadable">();
  do {
    report = await client.get(
      "/api/e2ee/retained-content",
      {
        query: cursor ? { afterKind: cursor.kind, afterId: cursor.id } : {},
        isCurrent,
      },
    );
    signal.throwIfAborted();
    if (!isCurrent()) throw new Error("Encryption session changed.");
    for (const record of report.batch) {
      const kind = reminderKind(record.kind);
      if (!kind || !record.eventId) continue;
      // One moved to or from the trash meanwhile keeps its id and must not stand in for one never read.
      const id = `${kind}:${record.id.split(":").at(-1)}`;
      if (reminders.has(id)) continue;
      // A stored reminder names no key, so only opening it on the device tells which one it needs.
      const resealed = await provider.resealNotificationValue(
        record.eventId,
        kind,
        record.encryptedContent,
      );
      reminders.set(
        id,
        resealed === null
          ? "unreadable"
          : resealed === record.encryptedContent
            ? "current"
            : "older",
      );
    }
    cursor = report.nextCursor ?? null;
  } while (cursor);
  const remindersThatAre = (use: "older" | "unreadable") =>
    [...reminders.values()].filter((value) => value === use).length;
  const unreadable = remindersThatAre("unreadable");
  const sum = (field: "total" | "generationOne" | "unclassified", ofReminders?: boolean) =>
    report.counts
      .filter(({ kind }) => !COUNTED_TWICE.has(kind))
      .filter(({ kind }) => ofReminders === undefined || REMINDER_KINDS.has(kind) === ofReminders)
      .reduce((total, count) => total + count[field], 0);
  // An account that never replaced its key has no earlier one to depend on.
  if (report.accountKeyVersion < 2)
    return { total: sum("total"), older: 0, unknown: 0 };
  return {
    total: sum("total"),
    older: sum("generationOne") + remindersThatAre("older"),
    // Reminders are settled apart from the rest, so one added meanwhile never hides another unreadable item.
    unknown:
      sum("unclassified", false) +
      Math.max(unreadable, sum("unclassified", true) - reminders.size + unreadable),
  };
}

/** A bounded keyset pass checkpoints attempted rows; a later pass retries unreadable ciphertext. Without a retired key there is nothing to re-seal. */
export async function resealRetainedContent(
  client: HttpClient,
  provider: E2eeProvider,
  providerCurrent: () => boolean,
): Promise<void> {
  const sessionCurrent = await provider.captureSessionGuard();
  const isCurrent = () => providerCurrent() && sessionCurrent();
  if (!(await provider.holdsRetiredKey()) || !isCurrent()) return;
  let saved = await provider.readRetainedContentProgress(isCurrent);
  if (!isCurrent()) return;
  const opened =
    saved && saved.length <= 2048
      ? await provider.decryptJson(saved, PROGRESS_AAD).catch(() => null)
      : null;
  if (!isCurrent()) return;
  const progress = progressSchema.safeParse(opened);
  let cursor: Schema<"RetainedContentCursor"> | null = progress.success
    ? progress.data.cursor
    : null;
  let attempts = 0;
  let bytes = 0;
  for (let page = 0; page < MAX_PAGES && isCurrent(); page++) {
    const report = await client.get("/api/e2ee/retained-content", {
      query: cursor ? { afterKind: cursor.kind, afterId: cursor.id } : {},
      isCurrent,
    });
    if (!isCurrent() || report.accountKeyVersion !== 2) return;
    const pageBytes = report.batch.reduce(
      (sum, record) =>
        sum + textEncoder.encode(record.encryptedContent).byteLength,
      0,
    );
    bytes += pageBytes;
    if (
      report.batch.length > 32 ||
      pageBytes > MAX_PAGE_BYTES ||
      bytes > MAX_PASS_BYTES
    )
      return;
    for (const record of report.batch) {
      if (!isCurrent() || attempts === MAX_RECORDS) return;
      const position = cursorSchema.safeParse({
        kind: record.kind,
        id: record.id,
      });
      if (!position.success) return;
      await reseal(record).catch(() => undefined);
      if (!isCurrent()) return;
      attempts++;
      if (!(await checkpoint(position.data))) return;
    }
    if (!report.nextCursor) {
      await checkpoint(null);
      return;
    }
    if (
      !report.batch.length ||
      report.nextCursor.kind !== cursor?.kind ||
      report.nextCursor.id !== cursor.id
    )
      return;
  }

  async function checkpoint(
    position: Schema<"RetainedContentCursor"> | null,
  ): Promise<boolean> {
    if (!isCurrent()) return false;
    const encrypted = await provider.encryptJson(
      { version: 1, cursor: position },
      PROGRESS_AAD,
    );
    if (!isCurrent() || parseEncryptedJsonPayload(encrypted)?.version !== 2)
      return false;
    if (
      !(await provider.compareAndReplaceRetainedContentProgress(
        saved,
        encrypted,
        isCurrent,
      ))
    )
      return false;
    if (!isCurrent()) return false;
    saved = encrypted;
    cursor = position;
    return true;
  }

  async function reseal(record: Schema<"RetainedContent">): Promise<void> {
    const notification = reminderKind(record.kind);
    if (notification) {
      if (!record.eventId) return;
      const encryptedContent = await provider.resealNotificationValue(
        record.eventId,
        notification,
        record.encryptedContent,
      );
      if (
        !encryptedContent ||
        encryptedContent === record.encryptedContent ||
        !isCurrent()
      )
        return;
      await client.put("/api/e2ee/retained-content", {
        body: {
          kind: record.kind,
          id: record.id,
          encryptionKeyVersion: record.encryptionKeyVersion,
          expectedEncryptedContent: record.encryptedContent,
          encryptedContent,
        },
        isCurrent,
      });
      return;
    }
    if (parseEncryptedJsonPayload(record.encryptedContent)?.version !== 1)
      return;
    let context = aad(record);
    if (!context) return;
    let opened = await provider.decryptJson(record.encryptedContent, context);
    if (!isCurrent()) return;
    if (
      opened === null &&
      record.kind === "subscriptionUrl" &&
      !(await provider.refusesUnboundContent())
    ) {
      if (!isCurrent()) return;
      context = UNBOUND_SUBSCRIPTION_URL_AAD;
      opened = await provider.decryptJson(record.encryptedContent, context);
    }
    if (
      record.kind === "trashEvent" &&
      record.encryptionKeyVersion < 2 &&
      (await provider.refusesUnboundContent())
    )
      return;
    if (opened === null || opened === undefined || !isCurrent()) return;
    // Preserve the entire JSON value, including fields this client does not know.
    const sealed = await provider.encryptJson(opened, context);
    const encryptedContent = parseEncryptedJsonPayload(sealed);
    if (!isCurrent() || encryptedContent?.version !== 2) return;
    await client.put("/api/e2ee/retained-content", {
      body: {
        kind: record.kind,
        id: record.id,
        encryptionKeyVersion: record.encryptionKeyVersion,
        expectedEncryptedContent: record.encryptedContent,
        encryptedContent: {
          version: encryptedContent.version,
          algorithm: encryptedContent.algorithm,
          iv: encryptedContent.iv,
          ciphertext: encryptedContent.ciphertext,
        },
      },
      isCurrent,
    });
  }
}
