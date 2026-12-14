import {
  isValidEmailAddress,
  getEmailDomain,
  normalizeEmailAddress,
  parseRecipientString,
} from "./mail-addresses";

export function resolveMailSenderKeySource(input: {
  senderEmail: string | null | undefined;
  ownAddresses: readonly string[];
  internalDomain: string | null | undefined;
}): "self" | "directory" | "none" {
  const email = input.senderEmail
    ? normalizeEmailAddress(parseRecipientString(input.senderEmail).email)
    : "";
  if (!email || !isValidEmailAddress(email)) return "none";
  if (
    input.ownAddresses.some(
      (address) =>
        normalizeEmailAddress(parseRecipientString(address).email) === email,
    )
  ) {
    return "self";
  }
  return input.internalDomain && getEmailDomain(email) === input.internalDomain
    ? "directory"
    : "none";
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
