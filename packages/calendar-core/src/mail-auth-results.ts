import type { MailSignatureNoticeInput } from "./encryption-notices";
import { getEmailDomain } from "./mail-addresses";
import {
  getTrustedAuthResultsHeader,
  parseAuthResults,
  type MailAuthResult,
  type MailAuthResultsFields,
} from "./mail-auth-header";
import { getSimpleLoginForward, SIMPLELOGIN_REVERSE_ALIAS_DOMAIN, type MailSimpleLoginFields } from "./mail-simplelogin";

export function hasAuthResults(results: MailAuthResult): boolean {
  return results.spf !== "none" || results.dkim !== "none" || results.dmarc !== "none";
}

export type MailAuthBadgeTone = "pass" | "fail" | "neutral";

const MAIL_AUTH_LABELS: Record<MailAuthBadgeTone, string> = {
  pass: "Validation passed",
  fail: "Validation failed",
  neutral: "Validation incomplete",
};

/** Passed only when DMARC passed for `fromDomain`; without a DMARC record nothing vouches for the sender shown. */
export function resolveAuthBadgeTone(results: MailAuthResult, fromDomain: string | null): MailAuthBadgeTone {
  const { spf, dkim, dmarc, dmarcDomain } = results;
  if (spf === "fail" || dkim === "fail" || dmarc === "fail") return "fail";
  // Local delivery has no SMTP peer for SPF. An aligned DKIM signature can pass DMARC on its own.
  const checked = dkim === "pass" && (spf === "pass" || spf === "none");
  return checked && dmarc === "pass" && dmarcDomain && dmarcDomain === fromDomain ? "pass" : "neutral";
}

export function formatAuthResultsSummary(
  results: MailAuthResult,
  options: { simpleLoginForward?: boolean } = {},
): string[] {
  const lines: string[] = [];
  if (results.spf !== "none") lines.push(`SPF: ${results.spf}`);
  if (results.dkim !== "none") lines.push(`DKIM: ${results.dkim}`);
  if (results.dmarc !== "none") lines.push(`DMARC: ${results.dmarc}`);
  // The rewritten From was never checked; the checks above are for SimpleLogin's relay.
  if (options.simpleLoginForward && lines.length > 0) {
    lines.push("Signed by SimpleLogin (simplelogin.co)");
  }
  return lines;
}

/** A verified PGP signature never supplies a missing mail server result. */
export function getMailAuthNotice(
  message: MailAuthResultsFields & MailSimpleLoginFields & { from?: readonly { email?: string | null }[] | null },
  security?: MailSignatureNoticeInput,
) {
  const results = parseAuthResults(getTrustedAuthResultsHeader(message));
  const verifiedSender =
    security?.readState === "decrypted" &&
    security.signatureVerificationState === "verified" &&
    security.senderKeyTrustState?.kind === "pinned";
  const available = hasAuthResults(results);
  if (!available && !verifiedSender) return null;

  const simpleLoginForward = getSimpleLoginForward(message) !== null;
  const [sender, ...others] = message.from ?? [];
  const fromDomain = others.length > 0 ? null : getEmailDomain(sender?.email ?? "");
  // A forward shows the original sender, while SimpleLogin's own From was checked.
  const tone = resolveAuthBadgeTone(results, simpleLoginForward ? SIMPLELOGIN_REVERSE_ALIAS_DOMAIN : fromDomain);
  const summary = formatAuthResultsSummary(results, { simpleLoginForward });
  if (verifiedSender && results.dkim === "none") summary.push("DKIM: unavailable");
  return { tone, label: available ? MAIL_AUTH_LABELS[tone] : "Validation unavailable", summary };
}
