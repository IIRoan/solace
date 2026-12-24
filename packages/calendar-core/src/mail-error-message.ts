import { isApiError, isForeignAnswer } from "./api-error";
import { getErrorMessage, isConnectionFailure } from "./calendar-helpers";
import { MailServerError } from "./mail-jmap-validation";
import * as z from "./zod";

/** The refusals a person can act on, by JMAP error type; what the server wrote beside them is never shown. */
const REFUSALS = new Map([
  ["overQuota", "Your mailbox is full. Delete some mail and try again."],
  ["noRecipients", "The mail server found no one to send this to. Check the recipients."],
  ["invalidRecipients", "The mail server refused a recipient's address. Check the recipients."],
  ["tooManyRecipients", "This message has too many recipients."],
  ["forbiddenToSend", "Your account isn't allowed to send this message."],
  ["forbiddenFrom", "Your account can't send from this address."],
  ["forbiddenMailFrom", "Your account can't send from this address."],
  ["tooLarge", "This message is too large for the mail server."],
  ["requestTooLarge", "This message is too large for the mail server."],
]);

/** How OpenPGP.js words a failed operation, also behind the name of the step that failed; its errors have no class of their own. */
const OPENPGP_FAILURE = /(?:^|: )(?:Error \w+ing|Misformed armored text)\b/;

function isTechnical(error: unknown): boolean {
  return (
    error instanceof MailServerError ||
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    error instanceof z.ZodError ||
    (typeof DOMException !== "undefined" && error instanceof DOMException) ||
    (error instanceof Error && OPENPGP_FAILURE.test(error.message)) ||
    isForeignAnswer(error) ||
    // The API passes on what the mail server told it under this code.
    (isApiError(error) && error.code === "UPSTREAM_SERVICE")
  );
}

/** A reason written for people when there is one; what a server, the network or a parser said gives way to `fallback`. */
export function mailErrorMessage(error: unknown, fallback: string): string {
  const refusal = error instanceof MailServerError && error.type ? REFUSALS.get(error.type) : undefined;
  if (refusal) return refusal;
  return isTechnical(error) && !isConnectionFailure(error) ? fallback : getErrorMessage(error, fallback);
}
