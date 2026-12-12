import { describe, expect, it } from "@jest/globals";

import { buildMailPreviewSnippet } from "../../lib/mail/mail-preview";
import type { JmapEmailMessage } from "../../lib/mail/types";

function message(partial: Partial<JmapEmailMessage>): JmapEmailMessage {
  return {
    id: "m1",
    ...partial,
  };
}

describe("buildMailPreviewSnippet", () => {
  it("reads the HTML when the decrypted text is the raw MIME source", () => {
    expect(
      buildMailPreviewSnippet(message({}), {
        text: 'Content-Type: text/html; charset="utf-8"\r\n\r\n<p>Fish &amp; chips</p>',
        html: "<style>p { color: red }</style><p>Fish &amp; chips</p>",
      }),
    ).toBe("Fish & chips");
  });

  it("keeps decrypted text that only looks like MIME when there is no HTML", () => {
    expect(
      buildMailPreviewSnippet(message({}), {
        text: "Content-Type: text/plain\n\nThis is what I wrote",
      }),
    ).toBe("Content-Type: text/plain This is what I wrote");
  });
});
