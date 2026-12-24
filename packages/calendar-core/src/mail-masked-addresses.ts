import type { Schema } from "@workspace/api-contracts";
import { isApiError } from "./api-error";
import type { MailboxNameCipher } from "./mail-mailbox-names";
import { formatInUserTimezone } from "./timezone";
import * as z from "./zod";

export const MASKED_ADDRESS_DETAILS_AAD = "mail-masked-address:v1";
export const MASKED_ADDRESS_LIMITS = { label: 80, note: 500 } as const;
export const MASKED_ADDRESSES_DESCRIPTION =
  "Give each website its own address. Mail still reaches your inbox, and you can turn off an address that gets spam. Labels and notes are encrypted.";
export const MASKED_ADDRESSES_RECEIVE_ONLY =
  "Masked addresses only receive. If you reply, people see your real address.";
export const MASKED_ADDRESS_LABELS = {
  title: "Masked addresses",
  create: "New masked address",
  empty: "No masked addresses yet.",
  loading: "Loading masked addresses…",
  loadFailed: "Couldn't load your masked addresses",
  receive: "Receive mail",
  receiveDetail: "When this is off, mail to this address is refused.",
  expiredDetail: "This address has expired, so mail to it is refused.",
  label: "Label",
  labelPlaceholder: "Bookshop",
  note: "Note",
  notePlaceholder: "What you use it for",
  expires: "Expires",
  expiresDetail: "Mail is refused after it expires. You can't change this later.",
  unreadable: "This label can't be opened on this device, so it can't be changed here.",
  locked: "Unlock your encrypted data to label addresses.",
  changedElsewhere: "This label changed on another device and can't be opened here, so it wasn't saved.",
  deletedElsewhere: "This address was deleted on another device, so it can't be changed.",
  missing: "This address isn't in your list.",
  createdNotLoaded: "Your address was created, but it couldn't be loaded",
  copied: "Address copied",
  copyFailed: "Couldn't copy the address.",
  createFailed: "Couldn't create the address. Try again.",
  saveFailed: "Couldn't save the change. Try again.",
  deleteTitle: "Delete this address?",
  deleteDetail: "Mail to it is refused from now on, and you can't get the same address back.",
  deleteFailed: "Couldn't delete the address. Try again.",
} as const;

const DAY_MS = 86_400_000;
/** The API fixes the expiry when it makes the address, so nothing here changes it later. */
export const MASKED_ADDRESS_EXPIRY_OPTIONS = [
  { value: "never", label: "Never", days: null },
  { value: "day", label: "In 1 day", days: 1 },
  { value: "week", label: "In 7 days", days: 7 },
  { value: "month", label: "In 30 days", days: 30 },
  { value: "year", label: "In 1 year", days: 365 },
] as const;
export type MaskedAddressExpiry = (typeof MASKED_ADDRESS_EXPIRY_OPTIONS)[number]["value"];

const maskedAddressDetailsSchema = z.looseObject({
  label: z.string().catch(""),
  note: z.string().catch(""),
});

/** Keeps keys this build does not know, so a newer client's details survive an edit here. */
export type MaskedAddressDetails = z.infer<typeof maskedAddressDetailsSchema>;
export type MaskedAddressDraft = { label: string; note: string };

export type MaskedAddress = {
  id: string;
  email: string;
  enabled: boolean;
  expiresAt: string | null;
  /** Null when this device can't open what is stored, which an edit must then leave alone. */
  details: MaskedAddressDetails | null;
};

export type MaskedAddressStatus = "on" | "off" | "expired";

export function maskedAddressStatus(address: MaskedAddress, now: number): MaskedAddressStatus {
  if (address.expiresAt && Date.parse(address.expiresAt) <= now) return "expired";
  return address.enabled ? "on" : "off";
}

export function maskedAddressStatusLabel(address: MaskedAddress, now: number, timezone: string): string {
  const expiry = address.expiresAt && formatInUserTimezone(new Date(address.expiresAt), timezone, "d MMM yyyy");
  const status = maskedAddressStatus(address, now);
  if (status === "expired") return `Expired ${expiry}`;
  if (status === "off") return "Off";
  return expiry ? `On until ${expiry}` : "On";
}

export function maskedAddressTitle(address: MaskedAddress): string {
  if (!address.details) return "Label can't be opened";
  return address.details.label || "No label";
}

export function validateMaskedAddressDraft(
  draft: MaskedAddressDraft,
): Partial<Record<keyof MaskedAddressDraft, string>> {
  return {
    ...(draft.label.trim().length > MASKED_ADDRESS_LIMITS.label
      ? { label: `Use ${MASKED_ADDRESS_LIMITS.label} characters or fewer.` }
      : {}),
    ...(draft.note.trim().length > MASKED_ADDRESS_LIMITS.note
      ? { note: `Use ${MASKED_ADDRESS_LIMITS.note} characters or fewer.` }
      : {}),
  };
}

/** Lays only the fields edited here over what is stored now, so an edit made meanwhile on another device survives. */
export function mergeMaskedAddressDraft(
  stored: MaskedAddressDraft,
  opened: MaskedAddressDraft,
  draft: MaskedAddressDraft,
): MaskedAddressDraft {
  const merge = (field: keyof MaskedAddressDraft) =>
    draft[field].trim() === opened[field] ? stored[field] : draft[field];
  return { label: merge("label"), note: merge("note") };
}

/** How long until the next address in the list expires, at most a day; false when none will. */
export function nextMaskedAddressExpiry(addresses: readonly MaskedAddress[], now: number): number | false {
  const waits = addresses.flatMap(({ expiresAt }) => (expiresAt ? [Date.parse(expiresAt) - now] : [])).filter((wait) => wait > 0);
  return waits.length > 0 && Math.min(DAY_MS, Math.max(1_000, Math.min(...waits)));
}

export async function sealMaskedAddressDetails(
  draft: MaskedAddressDraft,
  previous: MaskedAddressDetails | null,
  cipher: MailboxNameCipher,
): Promise<string> {
  return cipher.seal(JSON.stringify({ ...previous, label: draft.label.trim(), note: draft.note.trim() }));
}

async function openMaskedAddressDetails(
  sealed: string | null | undefined,
  cipher: MailboxNameCipher | null,
): Promise<MaskedAddressDetails | null> {
  if (!sealed) return { label: "", note: "" };
  const opened = await cipher?.inspect(sealed);
  // Text the server could have written itself is never shown as the user's own label.
  if (!opened || opened.kind === "unreadable" || opened.kind === "plaintext") return null;
  try {
    return maskedAddressDetailsSchema.parse(JSON.parse(opened.name));
  } catch {
    return null;
  }
}

export async function openMaskedAddress(
  { encryptedDetails, ...address }: Schema<"MailMaskedAddress">,
  cipher: MailboxNameCipher | null,
): Promise<MaskedAddress> {
  return { ...address, details: await openMaskedAddressDetails(encryptedDetails, cipher) };
}

/** A refusal by Solace itself, worded for people. */
export class MaskedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaskedAddressError";
  }
}

/** What to tell someone whose change was refused. */
export function maskedAddressErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof MaskedAddressError) return error.message;
  switch (isApiError(error) ? error.code : undefined) {
    case "MASKED_ADDRESS_LIMIT":
      return "You've reached the limit for masked addresses. Delete one you no longer use to make another.";
    case "RATE_LIMITED":
      return "That's a lot of changes in a short time. Try again later.";
    case "NOT_FOUND":
      return MASKED_ADDRESS_LABELS.deletedElsewhere;
    default:
      return fallback;
  }
}
