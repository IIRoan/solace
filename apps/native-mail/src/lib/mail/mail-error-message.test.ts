import { MailServerError } from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import { MailApiError } from "./mail-api";
import { mailErrorMessage } from "./mail-error-message";

jest.mock("@workspace/native-core/lib/constants", () => ({ API_BASE_URL: "https://api.example.com" }));
jest.mock("@workspace/native-core/lib/api", () => ({}));
jest.mock("@workspace/native-core/lib/session-cookie", () => ({}));

const FALLBACK = "Failed to move the message.";

describe("mailErrorMessage", () => {
  it("shows a reason written for people", () => {
    expect(mailErrorMessage(new Error("Review this person's new key first."), FALLBACK)).toBe("Review this person's new key first.");
  });

  it.each([
    ["overQuota", "Your mailbox is full. Delete some mail and try again."],
    ["invalidRecipients", "The mail server refused a recipient's address. Check the recipients."],
    ["forbiddenToSend", "Your account isn't allowed to send this message."],
    ["tooLarge", "This message is too large for the mail server."],
  ])("explains %s in fixed words, without the server's", (type, expected) => {
    expect(mailErrorMessage(new MailServerError(`peer@solace.test [${type}]`, type), FALLBACK)).toBe(expected);
  });

  it.each([
    ["a JMAP refusal", new MailServerError("Email/set: forbidden (peer@solace.test)", "forbidden")],
    ["a transport status", new MailApiError("<html>Bad gateway</html>", 502)],
    ["the network layer", new TypeError("Network request failed")],
    ["a response that did not parse", new z.ZodError([])],
    ["nothing readable", undefined],
  ])("never shows what came from %s", (_source, error) => {
    expect(mailErrorMessage(error, FALLBACK)).toBe(FALLBACK);
  });
});
