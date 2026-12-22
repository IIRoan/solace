import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";

import { sanitizeUntrustedEmailHtml } from "../sanitize-email-html";
import { hostileHtmlArb } from "./property-test-arbitraries";
import { unsafeMarkupReasons } from "./sanitize-email-html.oracle";

const PROFILES = ["reader", "compose"] as const;

describe.each(PROFILES)("sanitizeUntrustedEmailHtml without a DOM (%s)", (profile) => {
  const sanitize = (html: string) => sanitizeUntrustedEmailHtml(html, { profile });

  it("never throws and is idempotent", () => {
    fc.assert(
      fc.property(hostileHtmlArb, (html) => {
        const once = sanitize(html);
        expect(sanitize(once)).toBe(once);
      }),
      { numRuns: 300 },
    );
  });

  it("emits only safe tags, attributes, URLs and CSS", () => {
    fc.assert(
      fc.property(hostileHtmlArb, (html) => {
        expect(unsafeMarkupReasons(sanitize(html), profile)).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});
