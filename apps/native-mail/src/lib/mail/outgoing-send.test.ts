import { HttpClient, MailApiService } from "@workspace/calendar-client";
import {
  shouldEncryptOutgoingMail,
  UntrustedMailDomainError,
} from "@workspace/calendar-core";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function configFrom(apiBaseUrl: string, defaultDomain: string) {
  global.fetch = jest.fn(async () =>
    Response.json({
      defaultDomain,
      discoveryBaseUrl: "https://mail.solace.test",
      signupEnabled: true,
      oauth: { mailTokenEndpoint: `${apiBaseUrl}/api/mail/oauth/access-token` },
      serverLimits: null,
    }),
  );
  return new MailApiService(new HttpClient({ baseURL: apiBaseUrl })).getConfig();
}

describe("native mail domain pin", () => {
  it.each(["evil.example", "", "solace.test"])(
    "refuses %j from the production API, so the mail runtime never starts",
    async (domain) => {
      await expect(configFrom("https://api.solace.onl", domain)).rejects.toThrow(
        UntrustedMailDomainError,
      );
    },
  );

  it("accepts the test domain from a development API on the local network", async () => {
    await expect(configFrom("http://192.168.1.20:4001", "solace.test")).resolves.toMatchObject({
      defaultDomain: "solace.test",
    });
    await expect(configFrom("http://192.168.1.20:4001", "evil.example")).rejects.toThrow(
      UntrustedMailDomainError,
    );
  });
});

describe("native outgoing send policy", () => {
  const domain = "solace.onl";

  it("identifies external gmail recipients as non-encryptable", () => {
    expect(shouldEncryptOutgoingMail(["friend@example.com"], domain)).toBe(false);
  });

  it("requires all recipients on the configured domain before encrypting", () => {
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "bob@solace.onl"],
        domain,
      ),
    ).toBe(true);
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "friend@example.com"],
        domain,
      ),
    ).toBe(false);
  });
});
