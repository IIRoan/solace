import {
  AUTH_RESULTS_JMAP_PROPERTY,
  SYSTEM_SENDER_JMAP_PROPERTY,
  getTrustedAuthResultsHeader,
  type MailAuthResultsFields,
} from "./mail-auth-results";
import { getEmailDomain, normalizeEmailAddress } from "./mail-addresses";
import product from "./product-info.json";
import type { MailSimpleLoginFields } from "./mail-simplelogin";

/** The headers a list row needs to decide on a sender logo, cheap enough to fetch with every row. */
export const SENDER_LOGO_JMAP_PROPERTIES = [
  AUTH_RESULTS_JMAP_PROPERTY,
  SYSTEM_SENDER_JMAP_PROPERTY,
  "header:X-Solace-SimpleLogin:asText",
] as const;

export type SenderLogoFields = MailAuthResultsFields &
  Pick<MailSimpleLoginFields, "header:X-Solace-SimpleLogin:asText"> & {
    from?: readonly { email?: string | null }[] | null;
  };

export type SenderStamp = {
  ground: string;
  ink: string;
  path: string;
  rotation: number;
};

const ROLE_LOCAL_PART =
  /^(no-?reply|do-?not-?reply|notifications?|notify|alerts?|hello|info|support|help|team|news(letter)?|updates?|billing|invoices?|orders?|accounts?|security|service|mailer-daemon|postmaster)$/;

/** Earthy two-tone pairs that sit beside Solace's brown accent; hex because native SVG has no oklch. */
const STAMP_PALETTES = [
  ["#efd7b7", "#985535"],
  ["#cb7a5d", "#f9edd9"],
  ["#b1cdb1", "#3a5c41"],
  ["#a4c2d8", "#324e73"],
  ["#e5be77", "#71462e"],
  ["#e7c0bc", "#7b445a"],
  ["#7f8554", "#f5efd8"],
  ["#5f4739", "#ebc29b"],
] as const;

/** One bold shape on a 40×40 ground, drawn the same on web and native. */
const STAMP_SHAPES = [
  "M4 40a16 16 0 0 1 32 0z",
  "M4 40a16 16 0 0 1 32 0h-9a7 7 0 0 0-14 0z",
  "M0 15a25 25 0 0 1 25 25H0z",
  "M0 0h20v40H0z",
  "M20 9a11 11 0 1 0 0 22a8 11 0 0 1 0-22z",
  "M20 6a6 6 0 0 1 6 6v16a6 6 0 0 1-12 0V12a6 6 0 0 1 6-6z",
  "M0 40V26h14V13h13V0h13v40z",
  "M20 7l13 13l-13 13l-13-13z",
  "M0 40L40 0v40z",
  "M11 20a9 9 0 1 0 18 0a9 9 0 1 0-18 0z",
] as const;

function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    h = Math.imul(h ^ value.charCodeAt(index), 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Role addresses (no-reply, support, …) get a letter tile instead of a person's stamp. */
export function isRoleAddress(email: string | null | undefined): boolean {
  const local = email?.slice(0, email.lastIndexOf("@")).trim().toLowerCase() ?? "";
  return ROLE_LOCAL_PART.test(local);
}

export function senderInitial(
  name: string | null | undefined,
  email: string | null | undefined,
): string {
  const source = name?.trim() || email?.trim() || "";
  const letter = Array.from(source).find((character) => /\p{L}|\p{N}/u.test(character));
  return letter?.toUpperCase() ?? "?";
}

/** A person's mark: the same address always draws the same stamp. */
export function senderStamp(seed: string | null | undefined): SenderStamp {
  const h = hash((seed ?? "").trim().toLowerCase());
  const [ground, ink] = STAMP_PALETTES[h % STAMP_PALETTES.length] ?? STAMP_PALETTES[0];
  return {
    ground,
    ink,
    path: STAMP_SHAPES[(h >>> 4) % STAMP_SHAPES.length] ?? STAMP_SHAPES[0],
    rotation: ((h >>> 10) % 4) * 90,
  };
}

const SYSTEM_ADDRESS = `noreply@${product.mailDomain}`;

/** External mail requires an enforcing DMARC pass. Only Stalwart can mark an internal noreply submission. */
export function verifiedSenderLogoDomain(message: SenderLogoFields): string | null {
  if (message.from?.length !== 1) return null;
  if (message["header:X-Solace-SimpleLogin:asText"]?.trim().toLowerCase() === "forward") return null;
  const from = normalizeEmailAddress(message.from[0]?.email ?? "");
  const domain = getEmailDomain(from);
  if (!domain || (domain === product.mailDomain && from !== SYSTEM_ADDRESS)) return null;
  const header = getTrustedAuthResultsHeader(message);
  if (!header) {
    // Internal JMAP delivery has no MX result. A marker must never override one.
    const marker = message[SYSTEM_SENDER_JMAP_PROPERTY];
    if (from !== SYSTEM_ADDRESS || message[AUTH_RESULTS_JMAP_PROPERTY]?.length) return null;
    return marker?.length === 1 && marker[0] === "noreply" ? domain : null;
  }
  const dmarc = header
    .toLowerCase()
    .split(";")
    .map((clause) => clause.trim())
    .find((clause) => clause.startsWith("dmarc="));
  if (!dmarc || !/^dmarc=pass\b/.test(dmarc)) return null;
  const headerFrom = /\bheader\.from=([^\s;]+)/.exec(dmarc)?.[1];
  const policy = /\bpolicy\.dmarc=([a-z]+)/.exec(dmarc)?.[1];
  if (headerFrom !== domain) return null;
  return policy === "quarantine" || policy === "reject" ? domain : null;
}

export const senderLogoQueryKey = (domain: string | null | undefined) =>
  ["mail-sender-logo", domain ?? ""] as const;

/** The logo domain for this address in this mail, so a participant from another domain never takes the sender's logo. */
export function senderLogoDomainFor(
  email: string | null | undefined,
  message: SenderLogoFields | null | undefined,
): string | null {
  const domain = message ? verifiedSenderLogoDomain(message) : null;
  if (!domain || !email || getEmailDomain(email) !== domain) return null;
  if (domain === product.mailDomain && normalizeEmailAddress(email) !== SYSTEM_ADDRESS) return null;
  return domain;
}
