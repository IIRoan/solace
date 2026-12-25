import { describe, expect, it } from "@jest/globals";

import { stripHtmlTags } from "../html-text";
import type { JmapEmailMessage } from "../mail-jmap-types";
import {
  buildMailPreviewSnippet,
  ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER,
  messageNeedsDecryptedPreview,
  type DecryptedMailPreviewContent,
} from "../mail-preview";

function message(partial: Partial<JmapEmailMessage>): JmapEmailMessage {
  return {
    id: "m1",
    ...partial,
  };
}

function snippet(
  input: JmapEmailMessage,
  decrypted?: DecryptedMailPreviewContent | null,
): string {
  return buildMailPreviewSnippet(input, decrypted, stripHtmlTags);
}

const ARMORED = "-----BEGIN PGP MESSAGE-----\nciphertext\n-----END PGP MESSAGE-----";

describe("buildMailPreviewSnippet", () => {
  it("returns plaintext body preview", () => {
    expect(
      snippet(
        message({
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello there\n\nnext line" } },
        }),
      ),
    ).toBe("Hello there next line");
  });

  it("never returns raw PGP armor", () => {
    expect(
      snippet(
        message({
          textBody: [{ partId: "text" }],
          bodyValues: {
            text: {
              value:
                "-----BEGIN PGP MESSAGE-----\nVersion: OpenPGP\n\nciphertext\n-----END PGP MESSAGE-----",
            },
          },
        }),
      ),
    ).toBe(ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER);
  });

  it("shows the readable text of a mail that quotes or ends in armor", () => {
    const plain = (value: string) => message({ textBody: [{ partId: "text" }], bodyValues: { text: { value } }, preview: value });
    expect(snippet(plain(`Can you open this?\n\n${ARMORED}`))).toBe("Can you open this?");
    expect(messageNeedsDecryptedPreview(plain(`Can you open this?\n\n${ARMORED}`))).toBe(false);
    expect(messageNeedsDecryptedPreview(message({ preview: ARMORED.slice(0, 40) }))).toBe(true);
  });

  it("uses decrypted content when provided", () => {
    expect(
      snippet(
        message({
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: ARMORED } },
        }),
        { text: "Secret hello" },
      ),
    ).toBe("Secret hello");
  });

  it("strips quoted reply chains from decrypted previews", () => {
    expect(
      snippet(
        message({
          textBody: [{ partId: "text" }],
          bodyValues: {
            text: {
              value:
                "Let's meet Thursday.\n\nOn Mon, 1 Jan 2026 at 12:00, Ada wrote:\n> earlier",
            },
          },
        }),
      ),
    ).toBe("Let's meet Thursday.");
  });

  it("prefers plaintext body over armored preview metadata", () => {
    expect(
      snippet(
        message({
          preview: "-----BEGIN PGP MESSAGE-----\nwV4DLkWi",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello from the full body" } },
        }),
      ),
    ).toBe("Hello from the full body");
  });

  it("reads the HTML part when the decrypted text is undecoded MIME source", () => {
    const source = "Content-Type: text/html\r\n\r\n<p>Lunch at noon</p>";
    expect(
      snippet(message({}), {
        text: source,
        html: "<p>Lunch at noon</p>",
        rawMimeFallback: true,
      }),
    ).toBe("Lunch at noon");
    expect(
      snippet(message({}), {
        text: source,
        html: null,
        rawMimeFallback: true,
      }),
    ).toBe("");
  });

  it("turns HTML into text with the caller's converter", () => {
    const toText = (html: string) => `text of ${html.length} chars`;
    expect(
      buildMailPreviewSnippet(
        message({
          htmlBody: [{ partId: "html" }],
          bodyValues: { html: { value: "<p>Hi</p>" } },
        }),
        null,
        toText,
      ),
    ).toBe("text of 9 chars");
    expect(
      buildMailPreviewSnippet(message({}), { html: "<b>Hi</b>" }, toText),
    ).toBe("text of 9 chars");
  });
});

describe("messageNeedsDecryptedPreview", () => {
  it("treats PGP preview metadata as needing decryption", () => {
    expect(
      messageNeedsDecryptedPreview(
        message({
          preview: "-----BEGIN PGP MESSAGE-----\nwV4DLkWi",
        }),
      ),
    ).toBe(true);
  });

  it("does not ask to decrypt plain mail", () => {
    expect(
      messageNeedsDecryptedPreview(
        message({
          preview: "Hello",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello" } },
        }),
      ),
    ).toBe(false);
  });
});
