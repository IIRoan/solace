import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { getReachability, MailServerError, reportReachability, setEncryptionAccountVersion } from "@workspace/calendar-core";
import { createMailOAuthTokenManager } from "@/lib/mail/oauth-client";

describe("mail token invalidation", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setEncryptionAccountVersion(0);
  });

  it("rejects a late token after clear and preserves the new in-flight request", async () => {
    let completeOld: (response: Response) => void = () => {};
    let completeNew: (response: Response) => void = () => {};
    const fetcher = jest
      .fn<() => Promise<Response>>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            completeOld = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            completeNew = resolve;
          }),
      );
    globalThis.fetch = Object.assign(fetcher, {
      preconnect: originalFetch.preconnect,
    });
    const manager = createMailOAuthTokenManager({
      mailTokenEndpoint: "https://fixture.test/mail-token",
    });
    const oldRequest = manager.getAccessToken();
    const rejectedOld = expect(oldRequest).rejects.toThrow(
      "authorization changed",
    );
    manager.clear();
    const newRequest = manager.getAccessToken();
    completeOld(Response.json({ access_token: "old-token", expires_in: 3600 }));
    await rejectedOld;
    const concurrentRequest = manager.getAccessToken();
    expect(fetcher).toHaveBeenCalledTimes(2);
    completeNew(Response.json({ access_token: "new-token", expires_in: 3600 }));
    await expect(newRequest).resolves.toBe("new-token");
    await expect(concurrentRequest).resolves.toBe("new-token");
    await expect(manager.getAccessToken()).resolves.toBe("new-token");
  });

  it.each([503, 200])("marks a refusal with status %s as the server's text", async (status) => {
    globalThis.fetch = Object.assign(
      jest.fn(async () => Response.json({ error_description: "upstream refused" }, { status })),
      { preconnect: originalFetch.preconnect },
    );
    const manager = createMailOAuthTokenManager({ mailTokenEndpoint: "https://fixture.test/mail-token" });
    await expect(manager.getAccessToken()).rejects.toBeInstanceOf(MailServerError);
  });

  it("asks for a token as an app that reads the current account key", async () => {
    setEncryptionAccountVersion(2);
    const fetcher = jest
      .fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValue(Response.json({ access_token: "token", expires_in: 3600 }));
    globalThis.fetch = Object.assign(fetcher, {
      preconnect: originalFetch.preconnect,
    });
    const manager = createMailOAuthTokenManager({
      mailTokenEndpoint: "https://fixture.test/mail-token",
    });
    await expect(manager.getAccessToken()).resolves.toBe("token");
    expect(fetcher).toHaveBeenCalledWith("https://fixture.test/mail-token", {
      method: "GET",
      credentials: "include",
      headers: {
        "x-solace-encryption-version": "2",
        "x-solace-account-key-version": "2",
      },
    });
  });

  it("counts a token the API could not reach the mail server for as an outage", async () => {
    globalThis.fetch = Object.assign(async () => Response.json({ message: "Down" }, { status: 503 }), { preconnect: originalFetch.preconnect });
    const manager = createMailOAuthTokenManager({ mailTokenEndpoint: "https://fixture.test/mail-token" });
    await expect(manager.getAccessToken()).rejects.toThrow("Down");
    expect(getReachability().unreachable).toEqual(["mail"]);
    reportReachability("mail", true);
  });
});
