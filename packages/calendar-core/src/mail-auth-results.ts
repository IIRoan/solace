import type { MailSignatureNoticeInput } from "./encryption-notices";
import { getSimpleLoginForward, type MailSimpleLoginFields } from "./mail-simplelogin";

export type MailAuthStatus = "pass" | "fail" | "none" | "unknown";

export type MailAuthResult = {
  spf: MailAuthStatus;
  dkim: MailAuthStatus;
  dmarc: MailAuthStatus;
};

export const AUTH_RESULTS_JMAP_PROPERTY = "header:Authentication-Results:asText:all";

export type MailAuthResultsFields = {
  [AUTH_RESULTS_JMAP_PROPERTY]?: string[] | null;
};

/** JMAP header:* values are string arrays; some servers return a lone string. */
export function normalizeJmapHeaderValues(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return [];
}

/** Only the topmost Authentication-Results is ours: Stalwart prepends it, anything below came with the message. */
export function getTrustedAuthResultsHeader(
  message: MailAuthResultsFields,
): string | null {
  return normalizeJmapHeaderValues(message[AUTH_RESULTS_JMAP_PROPERTY])[0] ?? null;
}

export function parseAuthResults(header: string | null | undefined): MailAuthResult {
  const result: MailAuthResult = {
    spf: "none",
    dkim: "none",
    dmarc: "none",
  };
  if (!header) return result;

  const value = header.toLowerCase();

  const spfMatch = value.match(
    /spf\s*=\s*(pass|fail|none|softfail|neutral|temperror|permerror)/,
  );
  if (spfMatch) {
    result.spf =
      spfMatch[1] === "softfail" || spfMatch[1] === "neutral"
        ? "fail"
        : (spfMatch[1] as MailAuthStatus);
  }

  const dkimMatch = value.match(/dkim\s*=\s*(pass|fail|none|temperror|permerror)/);
  if (dkimMatch) {
    result.dkim = dkimMatch[1] as MailAuthStatus;
  }

  const dmarcMatch = value.match(
    /dmarc\s*=\s*(pass|fail|none|bestguesspass|temperror|permerror)/,
  );
  if (dmarcMatch) {
    result.dmarc =
      dmarcMatch[1] === "bestguesspass" ? "unknown" : (dmarcMatch[1] as MailAuthStatus);
  }

  return result;
}

export function hasAuthResults(results: MailAuthResult): boolean {
  return results.spf !== "none" || results.dkim !== "none" || results.dmarc !== "none";
}

export type MailAuthBadgeTone = "pass" | "fail" | "neutral";

const MAIL_AUTH_LABELS: Record<MailAuthBadgeTone, string> = {
  pass: "Validation passed",
  fail: "Validation failed",
  neutral: "Validation incomplete",
};

export function resolveAuthBadgeTone(results: MailAuthResult): MailAuthBadgeTone {
  const { spf, dkim, dmarc } = results;
  if (spf === "fail" || dkim === "fail" || dmarc === "fail") return "fail";
  // Local delivery has no SMTP peer for SPF. An aligned DKIM signature can pass DMARC on its own.
  if (spf === "none" && dkim === "pass" && dmarc === "pass") return "pass";
  if (spf === "pass" && dkim === "pass" && (dmarc === "pass" || dmarc === "none")) return "pass";
  return "neutral";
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
  message: MailAuthResultsFields & MailSimpleLoginFields,
  security?: MailSignatureNoticeInput,
) {
  const results = parseAuthResults(getTrustedAuthResultsHeader(message));
  const verifiedSender =
    security?.readState === "decrypted" &&
    security.signatureVerificationState === "verified" &&
    security.senderKeyTrustState?.kind === "pinned";
  const available = hasAuthResults(results);
  if (!available && !verifiedSender) return null;

  const tone = resolveAuthBadgeTone(results);
  const summary = formatAuthResultsSummary(results, {
    simpleLoginForward: getSimpleLoginForward(message) !== null,
  });
  if (verifiedSender && results.dkim === "none") summary.push("DKIM: unavailable");
  return { tone, label: available ? MAIL_AUTH_LABELS[tone] : "Validation unavailable", summary };
}
