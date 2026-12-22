import { getErrorMessage, isConnectionFailure, MailServerError } from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";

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

/** A reason written for people when there is one; what a server, the network or a parser said gives way to `fallback`. */
export function mailErrorMessage(error: unknown, fallback: string): string {
  const refusal = error instanceof MailServerError && error.type ? REFUSALS.get(error.type) : undefined;
  if (refusal) return refusal;
  const technical = error instanceof MailServerError || error instanceof TypeError || error instanceof z.ZodError;
  return technical && !isConnectionFailure(error) ? fallback : getErrorMessage(error, fallback);
}
