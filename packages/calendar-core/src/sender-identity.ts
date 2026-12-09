import {
  AUTH_RESULTS_JMAP_PROPERTY,
  getTrustedAuthResultsHeader,
  type MailAuthResultsFields,
} from "./mail-auth-results";

const SIMPLELOGIN_MARKER_JMAP_PROPERTY = "header:X-Solace-SimpleLogin:asText";

/** The headers a list row needs to decide on a sender logo, cheap enough to fetch with every row. */
export const SENDER_LOGO_JMAP_PROPERTIES = [
  AUTH_RESULTS_JMAP_PROPERTY,
  SIMPLELOGIN_MARKER_JMAP_PROPERTY,
] as const;

export type SenderLogoFields = MailAuthResultsFields & {
  [SIMPLELOGIN_MARKER_JMAP_PROPERTY]?: string | null;
  from?: readonly { email?: string | null }[] | null;
};

export type SenderKind = "person" | "organization";

export type SenderStamp = {
  ground: string;
  ink: string;
  path: string;
  rotation: number;
};

const ROLE_LOCAL_PART =
  /^(no-?reply|do-?not-?reply|notifications?|notify|alerts?|hello|info|support|help|team|news(letter)?|updates?|billing|invoices?|orders?|accounts?|security|service|mailer-daemon|postmaster)$/;

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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

export function senderEmailDomain(email: string | null | undefined): string | null {
  const at = email?.lastIndexOf("@") ?? -1;
  if (!email || at < 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return DOMAIN.test(domain) ? domain : null;
}

export function senderKind(email: string | null | undefined): SenderKind {
  const local = email?.slice(0, email.lastIndexOf("@")).trim().toLowerCase() ?? "";
  return ROLE_LOCAL_PART.test(local) ? "organization" : "person";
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

/** A logo may show only when our MX saw DMARC pass under an enforcing policy for exactly the From domain. */
export function verifiedSenderLogoDomain(message: SenderLogoFields): string | null {
  if (message.from?.length !== 1) return null;
  if (message[SIMPLELOGIN_MARKER_JMAP_PROPERTY]?.trim().toLowerCase() === "forward") return null;
  const domain = senderEmailDomain(message.from[0]?.email);
  const header = getTrustedAuthResultsHeader(message);
  if (!domain || !header) return null;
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
  return domain && senderEmailDomain(email) === domain ? domain : null;
}
