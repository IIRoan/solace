import { describe, expect, it } from "@jest/globals";
import { resolveReplyFrom } from "@workspace/calendar-core";
import type { JmapIdentity } from "@/lib/mail/types";

const identities: JmapIdentity[] = [
  { id: "primary", email: "avery@primary.solace.test", name: "Avery" },
  { id: "secondary", email: "avery@secondary.solace.test", name: "Avery Secondary" },
];

describe("resolveReplyFrom", () => {
  it("matches an exact recipient identity", () => {
    expect(
      resolveReplyFrom(identities, { to: [{ email: "avery@secondary.solace.test" }] }),
    ).toEqual({ identityId: "secondary" });
  });

  it("matches plus-addressed recipients to the base identity", () => {
    expect(
      resolveReplyFrom(identities, { to: [{ email: "avery+news@primary.solace.test" }] }),
    ).toEqual({ identityId: "primary" });
  });

  it("never sends from another address on the account's domain", () => {
    expect(resolveReplyFrom(identities, { to: [{ email: "catchall@primary.solace.test", name: "Catch" }] })).toBeNull();
  });

  it("returns null when no identity matches", () => {
    expect(
      resolveReplyFrom(identities, { to: [{ email: "nobody@elsewhere.com" }] }),
    ).toBeNull();
  });
});
