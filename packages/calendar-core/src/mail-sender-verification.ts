import type { MailSenderVerification, MailTrustObservedKey } from "./mail-key-continuity";
import {
  isValidEmailAddress,
  getEmailDomain,
  normalizeEmailAddress,
  parseRecipientString,
  solaceMailboxAddress,
} from "./mail-addresses";

export function resolveMailSenderKeySource(input: {
  senderEmail: string | null | undefined;
  ownAddresses: readonly string[];
  internalDomain: string | null | undefined;
}): "self" | "directory" | "external" | "none" {
  const email = input.senderEmail
    ? normalizeEmailAddress(parseRecipientString(input.senderEmail).email)
    : "";
  if (!email || !isValidEmailAddress(email)) return "none";
  if (
    input.ownAddresses.some(
      (address) =>
        solaceMailboxAddress(parseRecipientString(address).email) === solaceMailboxAddress(email),
    )
  ) {
    return "self";
  }
  if (!input.internalDomain || !input.senderEmail) return "none";
  if (getEmailDomain(email) === input.internalDomain) return "directory";
  return mailSignerAddress([{ email: input.senderEmail }]) ? "external" : "none";
}

/** A key can be associated with only one unambiguous JMAP From mailbox. */
export function mailSignerAddress(from: readonly { email: string }[] | undefined): string | undefined {
  const address = from?.length === 1 ? from[0]?.email : undefined;
  if (typeof address !== "string") return undefined;
  const email = address.trim();
  if (!email || email.length > 320 || /[\s<>,;:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(email) || !isValidEmailAddress(email))
    return undefined;
  return normalizeEmailAddress(email);
}

export function collectOwnMailAddresses(
  values: readonly (string | null | undefined)[],
): string[] {
  return [
    ...new Set(
      values.flatMap((value) =>
        value?.trim()
          ? [normalizeEmailAddress(parseRecipientString(value).email)]
          : [],
      ),
    ),
  ];
}

/** Offer a validated attachment even when the initial lookup timed out. It has no trust until saved. */
export function resolveMailSignerReview(
  verification: MailSenderVerification,
  key?: MailTrustObservedKey,
  replacement?: MailTrustObservedKey,
) {
  const replace = verification.reviewReplacement;
  if (replacement && replace)
    return { senderKeyTrustState: verification.senderKeyTrustState, reviewSigner: () => replace(replacement) };
  const review = verification.reviewAttachedKey;
  if (!review || !key) return { senderKeyTrustState: verification.senderKeyTrustState };
  return {
    senderKeyTrustState: { kind: "not_applicable" as const },
    reviewSigner: () => review(key),
  };
}
