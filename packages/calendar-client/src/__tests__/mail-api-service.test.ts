import { afterEach, expect, it, jest } from "@jest/globals";
import { HttpClient } from "../http-client";
import { MailApiService } from "../mail-api-service";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
});

function respond(body: unknown, status = 200) {
  const fetch = jest.fn(async () => Response.json(body, { status }));
  globalThis.fetch = fetch;
  return fetch;
}

function service(baseURL: string) {
  return new MailApiService(new HttpClient({ baseURL }));
}

const config = (defaultDomain: string) => ({
  defaultDomain,
  discoveryBaseUrl: "https://mail.solace.test",
  signupEnabled: true,
  oauth: { mailTokenEndpoint: "https://api.solace.test/api/mail/oauth/access-token" },
  serverLimits: {
    maxAttachmentSizeBytes: null,
    maxMessageSizeBytes: 1000,
    maxMailboxes: null,
  },
});

it("returns the config with unset limits read as undefined", async () => {
  respond(config("solace.onl"));
  const read = await service("https://api.solace.onl").getConfig();
  expect(read.defaultDomain).toBe("solace.onl");
  expect(read.serverLimits?.maxMailboxes).toBeUndefined();
});

it("refuses an answer that does not match the contract", async () => {
  respond({ defaultDomain: "solace.onl" });
  await expect(service("https://api.solace.onl").getConfig()).rejects.toThrow(
    "The mail service sent an answer Solace could not read.",
  );
});

it("keeps a key lookup's status for callers and logs neither the address nor the server's message", async () => {
  const output = [
    jest.spyOn(console, "warn").mockImplementation(() => undefined),
    jest.spyOn(console, "error").mockImplementation(() => undefined),
  ];
  respond({ error: "Not Found", message: "No key for bob@solace.test", statusCode: 404 }, 404);
  await expect(
    service("https://api.solace.onl").getRecipientKey("bob@solace.test"),
  ).rejects.toMatchObject({ statusCode: 404 });
  const logged = JSON.stringify(output.flatMap((spy) => spy.mock.calls));
  expect(logged).toContain("404");
  expect(logged).not.toContain("bob");
});

it("never repeats a vault write whose answer was lost", async () => {
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  const fetch = respond({ error: "Unavailable", message: "Try again", statusCode: 503 }, 503);
  await expect(
    service("https://api.solace.onl").upsertAccountVaultBackup({
      vaultVersion: 3,
      encryptedVaultB64: "c2VhbGVk",
      kdf: "argon2id",
      kdfParams: { saltB64: "c2FsdA", memoryKiB: 65536, iterations: 3, parallelism: 1 },
      wrappedSecret: "sealed",
      wrapAlgorithm: "e2ee-account-key-v2",
      expectedEncryptedVaultB64: "b2xk",
    }),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(fetch).toHaveBeenCalledTimes(1);
});
