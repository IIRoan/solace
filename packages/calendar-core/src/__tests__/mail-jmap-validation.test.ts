import { describe, expect, it } from "@jest/globals";
import {
  findJmapResponseError,
  MailServerError,
  parseJmapBlobUploadResponse,
} from "../../src/mail-jmap-validation";

describe("mail JMAP zod validation", () => {
  it("parses blob upload responses with expected size", () => {
    expect(
      parseJmapBlobUploadResponse(
        { blobId: "blob-1", size: 12, type: "text/plain" },
        12,
        "note.txt",
      ),
    ).toEqual({
      blobId: "blob-1",
      size: 12,
      type: "text/plain",
    });
  });

  it("rejects blob upload responses without a blob id", () => {
    expect(() =>
      parseJmapBlobUploadResponse({ size: 12 }, 12, "note.txt"),
    ).toThrow("note.txt did not return a blob id");
  });

  it.each<[string, [string, Record<string, unknown>, string][]]>([
    ["a method error", [["error", { type: "requestTooLarge" }, "0"]]],
    ["a refused item", [["EmailSubmission/set", { notCreated: { s1: { type: "invalidRecipients" } } }, "0"]]],
  ])("names the type of %s, so clients can word it", (_case, methodResponses) => {
    expect(findJmapResponseError({ methodResponses }, "Send message")).toHaveProperty(
      "type",
      expect.stringMatching(/^(requestTooLarge|invalidRecipients)$/),
    );
  });

  it.each<[string, [string, Record<string, unknown>, string][]]>([
    ["a method error", [["error", { type: "serverFail", description: "Query failed" }, "0"]]],
    ["a refused item", [["Email/set", { notUpdated: { m1: { type: "forbidden" } } }, "0"]]],
    ["an empty answer", []],
  ])("marks %s as the server's words, so clients never show it", (_case, methodResponses) => {
    expect(findJmapResponseError({ methodResponses }, "Mail move")).toBeInstanceOf(MailServerError);
  });
});
