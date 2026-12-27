import { describe, expect, it } from "@jest/globals";
import {
  assessMailLink,
  describeMailLink,
  getLinkHost,
  limitTextLinks,
  shouldConfirmMailLink,
  splitTextLinks,
  TEXT_LINK_LIMIT,
  stripTrackingParams,
} from "../mail-links";

describe("getLinkHost", () => {
  it("reads the host of absolute http(s) URLs", () => {
    expect(getLinkHost("https://user:pw@Example.COM:8443/path")).toBe("example.com");
    expect(getLinkHost("http://[2001:db8::1]:80/")).toBe("[2001:db8::1]");
    expect(getLinkHost("https://example.com./x")).toBe("example.com");
    expect(getLinkHost("https://good.example\\@evil.test/")).toBe("good.example");
    expect(getLinkHost("HTTPS://EXAMPLE.ORG")).toBe("example.org");
  });

  it("refuses other schemes and relative URLs", () => {
    expect(getLinkHost("mailto:a@example.com")).toBeNull();
    expect(getLinkHost("javascript:alert(1)")).toBeNull();
    expect(getLinkHost("//example.com/x")).toBeNull();
    expect(getLinkHost("https:///path")).toBeNull();
  });
});

describe("stripTrackingParams", () => {
  it("drops tracker keys and keeps other pairs, their order and the fragment", () => {
    expect(
      stripTrackingParams("https://shop.example/p?id=7&utm_source=mail&UTM_Medium=x&fbclid=abc&ref=nav&%67clid=1#reviews"),
    ).toBe("https://shop.example/p?id=7&ref=nav#reviews");
    expect(stripTrackingParams("https://shop.example/?utm_campaign=x&mc_eid=1")).toBe("https://shop.example/");
  });

  it("leaves untouched links byte-for-byte and is idempotent", () => {
    const untouched = "https://example.com/?a=1&&b=%20&source=x&trk=y#f?utm_source=z";
    expect(stripTrackingParams(untouched)).toBe(untouched);
    const once = stripTrackingParams("https://example.com/?gclid=1&q=a+b");
    expect(stripTrackingParams(once)).toBe(once);
    expect(stripTrackingParams("mailto:a@example.com?utm_source=x")).toBe("mailto:a@example.com?utm_source=x");
  });
});

describe("assessMailLink", () => {
  it("warns on every international host", () => {
    expect(assessMailLink("https://xn--pple-43d.com/", "Apple").warnings).toEqual(["international-host"]);
    expect(assessMailLink("https://login.xn--80ak6aa92e.com/", "").warnings).toEqual(["international-host"]);
    expect(assessMailLink("https://аpple.com/", "").warnings).toEqual(["international-host"]);
    expect(assessMailLink("https://apple.com/", "").warnings).toEqual([]);
  });

  it("flags link text that names another site", () => {
    expect(assessMailLink("https://paypal.com.evil.test/login", "paypal.com")).toEqual({
      host: "paypal.com.evil.test",
      textHost: "paypal.com",
      warnings: ["text-mismatch"],
    });
    expect(assessMailLink("https://www.example.com/a", "example.com").warnings).toEqual([]);
    expect(assessMailLink("https://example.com/a", "https://www.example.com/a").warnings).toEqual([]);
    expect(assessMailLink("https://mail.example.com/", "example.com").warnings).toEqual([]);
    expect(assessMailLink("https://example.com/", "<https://mail.example.com/x?y=1>").warnings).toEqual([]);
    expect(assessMailLink("https://example.com/", "Read the full story").textHost).toBeNull();
  });

  it("reads look-alike, hidden and dotted hosts in the text, so they always ask", () => {
    for (const text of [
      "pаypal.com",
      "pay​pal.com",
      "paypal.com.",
      "https://paypal.com./login",
      "ｐａｙｐａｌ．ｃｏｍ",
      "‮moc.lapyap",
    ]) {
      const assessment = assessMailLink("https://evil.example/", text);
      expect(assessment.warnings).toEqual(["text-mismatch"]);
      expect(shouldConfirmMailLink(assessment, false)).toBe(true);
    }
    expect(assessMailLink("https://paypal.com/", "pay­pal.com.﻿").warnings).toEqual([]);
    for (const text of ["Click here", "e.g.", "v1.2", "詳細はこちら", "Lees meer…"]) {
      expect(assessMailLink("https://example.com/", text).textHost).toBeNull();
    }
  });
});

describe("assessMailLink file names", () => {
  it.each(["invoice.pdf", "README.md", "Photos.zip", "report.v2.docx"])("reads %s as a file, not as a website", (text) => {
    expect(assessMailLink("https://drive.example.com/x", text)).toEqual({ host: "drive.example.com", textHost: null, warnings: [] });
  });

  it.each(["https://update.zip", "www.noi.md", "noi.md/login"])("still reads %s as a website", (text) => {
    expect(assessMailLink("https://evil.example/", text).warnings).toEqual(["text-mismatch"]);
  });
});

describe("describeMailLink", () => {
  it("names the real host and every warning", () => {
    expect(describeMailLink(assessMailLink("https://example.com/", "Hi"))).toEqual({
      title: "Open this link?",
      lines: ["Opens example.com."],
    });
    expect(describeMailLink(assessMailLink("https://xn--pple-43d.com/", "apple.com")).lines).toEqual([
      "Opens xn--pple-43d.com.",
      "This address uses international or look-alike characters. Check that it's the site you expect.",
      "The link text shows apple.com, but it opens xn--pple-43d.com.",
    ]);
  });

  it("always confirms a warned link", () => {
    expect(shouldConfirmMailLink(assessMailLink("https://example.com/", ""), false)).toBe(false);
    expect(shouldConfirmMailLink(assessMailLink("https://example.com/", ""), true)).toBe(true);
    expect(shouldConfirmMailLink(assessMailLink("https://evil.test/", "bank.example"), false)).toBe(true);
  });
});

describe("splitTextLinks", () => {
  const links = (text: string) => splitTextLinks(text).filter((part) => part.href).map(({ text, href }) => [text, href]);

  it("finds web and mail addresses written as plain text", () => {
    expect(links("See https://example.com/a?b=1&c=2 or www.example.org, mail team@example.co.uk.")).toEqual([
      ["https://example.com/a?b=1&c=2", "https://example.com/a?b=1&c=2"],
      ["www.example.org", "https://www.example.org"],
      ["team@example.co.uk", "mailto:team@example.co.uk"],
    ]);
  });

  it("leaves sentence punctuation and unopened brackets outside the link", () => {
    expect(links("(see https://en.wikipedia.org/wiki/Foo_(bar)).")).toEqual([
      ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
    ]);
    expect(links("Go to https://example.com!")).toEqual([["https://example.com", "https://example.com"]]);
  });

  it("keeps every character of the text in order", () => {
    const text = "a https://x.example/p, b@c.example; www.d.example. https:// end";
    expect(splitTextLinks(text).map((part) => part.text).join("")).toBe(text);
    expect(splitTextLinks(text).every((part) => text.startsWith(part.text, part.start))).toBe(true);
  });

  it("skips bare schemes and drops tracking parameters from the href only", () => {
    expect(links("https:// nothing")).toEqual([]);
    expect(links("https://shop.example/p?id=1&utm_source=mail")).toEqual([
      ["https://shop.example/p?id=1&utm_source=mail", "https://shop.example/p?id=1"],
    ]);
  });

  it("stays fast on long runs without a link", () => {
    const started = Date.now();
    splitTextLinks(`${"a".repeat(200_000)} ${"a.".repeat(100_000)}@ ${")".repeat(100_000)}https://x.example/${")".repeat(100_000)}`);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("splitTextLinks address boundaries", () => {
  const links = (text: string) => splitTextLinks(text).filter((part) => part.href).map(({ text, href }) => [text, href]);

  it("links a whole address or none of it, so compose never opens to someone else", () => {
    expect(links("o'connor@example.org")).toEqual([["o'connor@example.org", "mailto:o'connor@example.org"]]);
    expect(links("team@example.xn--p1ai.")).toEqual([["team@example.xn--p1ai", "mailto:team@example.xn--p1ai"]]);
    expect(links("www.team@example.org")).toEqual([["www.team@example.org", "mailto:www.team@example.org"]]);
    expect(links("ops%41@example.org a%2Cv@example.org")).toEqual([]);
    expect(links("'quoted@example.org'")).toEqual([["quoted@example.org", "mailto:quoted@example.org"]]);
  });

  it("ends a web address at characters a URL cannot hold", () => {
    expect(links("https://bank.example\\@other.example/login")).toEqual([["https://bank.example", "https://bank.example"]]);
    expect(links("https://a.example/x|y")).toEqual([["https://a.example/x", "https://a.example/x"]]);
  });

  it("keeps a trailing underscore and drops a trailing ellipsis", () => {
    expect(links("https://example.org/dir_name_")).toEqual([["https://example.org/dir_name_", "https://example.org/dir_name_"]]);
    expect(links("https://example.org/path\u2026")).toEqual([["https://example.org/path", "https://example.org/path"]]);
  });

  it("links at most the given number of addresses and leaves the rest as text", () => {
    const text = Array.from({ length: TEXT_LINK_LIMIT + 5 }, (_, index) => `a${index}@example.org`).join(" ");
    const parts = splitTextLinks(text);
    expect(parts.filter((part) => part.href)).toHaveLength(TEXT_LINK_LIMIT);
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(splitTextLinks("a@example.org b@example.org", 1).filter((part) => part.href)).toHaveLength(1);
  });
});

describe("limitTextLinks", () => {
  it("cuts at the limit and leaves a link that would be cut as plain text", () => {
    const parts = splitTextLinks("see https://example.org/long/path and more");
    expect(limitTextLinks(parts, 15)).toEqual([
      { text: "see ", start: 0 },
      { text: "https://exa", start: 4 },
    ]);
    expect(limitTextLinks(parts, 100)).toEqual(parts);
  });
});

describe("assessMailLink hidden hosts", () => {
  it("warns when text before an @ disguises the host", () => {
    const assessment = assessMailLink("https://bank.example@evil.example/login", "https://bank.example@evil.example/login");
    expect(assessment.host).toBe("evil.example");
    expect(assessment.warnings).toEqual(["userinfo"]);
    expect(describeMailLink(assessment).lines).toHaveLength(2);
    expect(shouldConfirmMailLink(assessment, false)).toBe(true);
  });

  it("warns on a percent-encoded host, which opens as whatever it decodes to", () => {
    expect(assessMailLink("https://p%D0%B0ypal.example/", "https://p%D0%B0ypal.example/").warnings).toEqual(["international-host"]);
  });
});
