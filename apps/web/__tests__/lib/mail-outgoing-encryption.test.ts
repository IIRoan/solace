import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  isStalwartEncryptOnAppendEnabled,
  shouldEncryptOutgoingMail,
  UntrustedMailDomainError,
} from "@workspace/calendar-core";
import { mailDemoApiService } from "@/lib/mail/api-service";

jest.mock("@/lib/api-url", () => ({
  ...jest.requireActual<typeof import("@/lib/api-url")>("@/lib/api-url"),
  getApiBaseUrl: () => "https://api.solace.onl",
}));

afterEach(() => {
  jest.restoreAllMocks();
});

function serveConfig(defaultDomain: string) {
  return jest.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      defaultDomain,
      discoveryBaseUrl: "https://mail.solace.onl",
      signupEnabled: true,
      oauth: { mailTokenEndpoint: "https://api.solace.onl/api/mail/oauth/access-token" },
      serverLimits: null,
    }),
  );
}

describe("web mail domain pin", () => {
  it("opens Mail on the production domain", async () => {
    const fetch = serveConfig("solace.onl");
    await expect(mailDemoApiService.getConfig()).resolves.toMatchObject({
      defaultDomain: "solace.onl",
    });
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.solace.onl/api/mail/config");
  });

  it.each(["evil.example", "", "solace.test"])(
    "refuses %j from the production API before any mail is sent",
    async (domain) => {
      serveConfig(domain);
      await expect(mailDemoApiService.getConfig()).rejects.toThrow(UntrustedMailDomainError);
    },
  );
});

describe("web outgoing send policy", () => {
  const domain = "solace.onl";

  it("never encrypts gmail recipients", () => {
    expect(shouldEncryptOutgoingMail(["friend@example.com"], domain)).toBe(false);
    expect(
      shouldEncryptOutgoingMail(["Alice <friend@example.com>"], domain),
    ).toBe(false);
  });

  it("encrypts only all-solace recipient sets", () => {
    expect(shouldEncryptOutgoingMail(["bob@solace.onl"], domain)).toBe(true);
    expect(
      shouldEncryptOutgoingMail(["bob@solace.onl", "friend@example.com"], domain),
    ).toBe(false);
  });

  it("detects when Stalwart encryptOnAppend would break external delivery", () => {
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
});
