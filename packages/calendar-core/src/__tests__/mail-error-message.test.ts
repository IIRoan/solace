import { mailErrorMessage } from "../mail-error-message";
import { JmapHttpStatusError } from "../mail-jmap-email-set";
import { MailServerError, parseJmapBlobUploadResponse } from "../mail-jmap-validation";
import { assertVacationResponseSet } from "../mail-vacation-response";
import * as z from "../zod";

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown");
}

const FALLBACK = "Failed to move the message.";

describe("mailErrorMessage", () => {
  it("shows a reason written for people", () => {
    expect(mailErrorMessage(new Error("Review this person's new key first."), FALLBACK)).toBe("Review this person's new key first.");
    const refused = { error: "Conflict", code: "CONFLICT", message: "That mailbox name is taken.", statusCode: 409 };
    expect(mailErrorMessage(refused, FALLBACK)).toBe("That mailbox name is taken.");
    const own = { error: "Unknown Error", message: "Sign in again to answer this invitation.", statusCode: 500 };
    expect(mailErrorMessage(own, FALLBACK)).toBe(own.message);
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
    ["a transport status", new JmapHttpStatusError(502, "<html>Bad gateway</html>")],
    ["a bug", new TypeError("undefined is not a function")],
    ["a response that did not parse", new z.ZodError([])],
    ["an HTML page read as JSON", thrownBy(() => JSON.parse("<html>Bad gateway</html>"))],
    ["an upload answer without its fields", thrownBy(() => parseJmapBlobUploadResponse({ blobId: "b1", size: "12" }, 12))],
    [
      "a refused auto-reply",
      thrownBy(() => assertVacationResponseSet({ notUpdated: { singleton: { description: "Field could not be set." } } })),
    ],
    ["the browser", new DOMException("The operation failed for an operation-specific reason", "OperationError")],
    ["OpenPGP", new Error("Error decrypting message: Session key decryption failed.")],
    ["OpenPGP behind a step's name", new Error("Failed to parse PGP private key from vault: Misformed armored text")],
    [
      "the mail server through the API",
      { error: "Upstream Service Error", code: "UPSTREAM_SERVICE", message: "Stalwart request failed.", statusCode: 503 },
    ],
    ["a gateway in front of the API", { error: "HTTP Error", message: "upstream connect error, reset reason: 111", statusCode: 503 }],
    ["nothing readable", undefined],
  ])("never shows what came from %s", (_source, error) => {
    expect(mailErrorMessage(error, FALLBACK)).toBe(FALLBACK);
  });

  it("points at the connection when no answer came, without what the platform said", () => {
    const refused = new Error("fetch failed: java.net.ConnectException: Failed to connect to localhost/127.0.0.1:4001");
    expect(mailErrorMessage(refused, FALLBACK)).toBe(`${FALLBACK} Check your connection and try again.`);
    expect(mailErrorMessage(new TypeError("Network request failed"), FALLBACK)).toBe(`${FALLBACK} Check your connection and try again.`);
  });
});
