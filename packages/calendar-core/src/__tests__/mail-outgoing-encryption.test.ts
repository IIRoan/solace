import { describe, expect, it } from "@jest/globals";

import {
  isStalwartEncryptOnAppendEnabled,
  pinSolaceMailDomain,
  shouldEncryptOutgoingMail,
  UntrustedMailDomainError,
} from "../mail-addresses";

describe("pinSolaceMailDomain", () => {
  const production = "https://api.solace.onl";
  const local = "http://localhost:4001";

  it("accepts only solace.onl, trimmed and lowercased, from a solace.onl API", () => {
    expect(pinSolaceMailDomain("  Solace.Onl ", production)).toBe("solace.onl");
    expect(pinSolaceMailDomain("solace.onl", "https://solace.onl.")).toBe(
      "solace.onl",
    );
  });

  it.each(["evil.example", "", "   ", "solace.test", "mail.solace.onl"])(
    "refuses %j from a solace.onl API",
    (domain) => {
      expect(() => pinSolaceMailDomain(domain, production)).toThrow(
        UntrustedMailDomainError,
      );
    },
  );

  it("accepts the test domain only from an API outside solace.onl", () => {
    expect(pinSolaceMailDomain("solace.test", local)).toBe("solace.test");
    expect(pinSolaceMailDomain("solace.onl", local)).toBe("solace.onl");
    expect(() => pinSolaceMailDomain("evil.example", local)).toThrow(
      UntrustedMailDomainError,
    );
    expect(() => pinSolaceMailDomain("", local)).toThrow(
      UntrustedMailDomainError,
    );
  });

  it("treats an API origin it cannot read as production", () => {
    for (const origin of ["", "not a url", "https://evil.example@solace.onl"])
      expect(() => pinSolaceMailDomain("solace.test", origin)).toThrow(
        UntrustedMailDomainError,
      );
  });
});

describe("shouldEncryptOutgoingMail", () => {
  const domain = "solace.onl";

  it("encrypts only when every recipient is on the configured domain", () => {
    expect(shouldEncryptOutgoingMail(["alice@solace.onl"], domain)).toBe(true);
    expect(shouldEncryptOutgoingMail(["friend@example.com"], domain)).toBe(false);
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "friend@example.com"],
        domain,
      ),
    ).toBe(false);
  });

  it("treats display-name recipients as internal when the email domain matches", () => {
    expect(
      shouldEncryptOutgoingMail(["Alice <alice@solace.onl>"], domain),
    ).toBe(true);
    expect(
      shouldEncryptOutgoingMail(["Friend <friend@example.com>"], domain),
    ).toBe(false);
  });

  it("normalizes recipient casing before comparing domains", () => {
    expect(
      shouldEncryptOutgoingMail(["Alice@Solace.Onl", "BOB@solace.onl"], domain),
    ).toBe(true);
    expect(
      shouldEncryptOutgoingMail(["User <Gmail@Example.COM>"], domain),
    ).toBe(false);
  });

  it("requires every to, cc, and bcc recipient to be internal", () => {
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "bob@solace.onl", "cc@example.com"],
        domain,
      ),
    ).toBe(false);
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "bob@solace.onl", "watch@solace.onl"],
        domain,
      ),
    ).toBe(true);
  });

  it("rejects encryption when the configured domain is missing", () => {
    expect(shouldEncryptOutgoingMail(["alice@solace.onl"], null)).toBe(false);
    expect(shouldEncryptOutgoingMail(["alice@solace.onl"], "")).toBe(false);
  });

  it("rejects encryption when there are no recipients", () => {
    expect(shouldEncryptOutgoingMail([], domain)).toBe(false);
  });

  it("does not treat subdomains or sibling domains as internal", () => {
    expect(shouldEncryptOutgoingMail(["user@mail.solace.onl"], domain)).toBe(
      false,
    );
    expect(shouldEncryptOutgoingMail(["user@notsolace.onl"], domain)).toBe(
      false,
    );
  });
});

describe("isStalwartEncryptOnAppendEnabled", () => {
  it("returns true only when encryptOnAppend is explicitly enabled", () => {
    expect(
      isStalwartEncryptOnAppendEnabled({
        encryptionAtRest: {
          "@type": "Aes256",
          publicKey: "pk-1",
          encryptOnAppend: true,
        },
      }),
    ).toBe(true);
  });

  it("returns false when encryptOnAppend is disabled or absent", () => {
    expect(
      isStalwartEncryptOnAppendEnabled({
        encryptionAtRest: {
          "@type": "Aes256",
          publicKey: "pk-1",
          encryptOnAppend: false,
        },
      }),
    ).toBe(false);

    expect(
      isStalwartEncryptOnAppendEnabled({
        encryptionAtRest: { "@type": "Aes256", publicKey: "pk-1" },
      }),
    ).toBe(false);

    expect(
      isStalwartEncryptOnAppendEnabled({
        encryptionAtRest: { "@type": "Disabled" },
      }),
    ).toBe(false);
  });

  it("returns false for missing or malformed account settings", () => {
    expect(isStalwartEncryptOnAppendEnabled(null)).toBe(false);
    expect(isStalwartEncryptOnAppendEnabled(undefined)).toBe(false);
    expect(isStalwartEncryptOnAppendEnabled({})).toBe(false);
    expect(
      isStalwartEncryptOnAppendEnabled({ encryptionAtRest: "invalid" }),
    ).toBe(false);
  });
});
