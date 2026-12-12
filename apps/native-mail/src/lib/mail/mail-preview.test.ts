import { buildMailPreviewSnippet, listPreviewSnippet } from "./mail-preview";
import type { JmapEmailMessage } from "./types";

function message(partial: Partial<JmapEmailMessage>): JmapEmailMessage {
  return {
    id: "m1",
    ...partial,
  };
}

const ARMORED_BODY = {
  textBody: [{ partId: "text" }],
  bodyValues: {
    text: {
      value:
        "-----BEGIN PGP MESSAGE-----\nciphertext\n-----END PGP MESSAGE-----",
    },
  },
};

describe("buildMailPreviewSnippet", () => {
  it("reads the HTML part when the decrypted text is undecoded MIME source", () => {
    expect(
      buildMailPreviewSnippet(message({}), {
        text: "Content-Type: text/html\r\n\r\n<p>Lunch at noon</p>",
        html: "<p>Lunch at noon</p>",
        rawMimeFallback: true,
      }),
    ).toBe("Lunch at noon");
  });
});

describe("listPreviewSnippet", () => {
  it("hides the encrypted placeholder in list snippets", () => {
    expect(listPreviewSnippet(message(ARMORED_BODY))).toBe("");
    expect(
      listPreviewSnippet(message(ARMORED_BODY), { text: "Lunch at noon" }),
    ).toBe("Lunch at noon");
  });
});
