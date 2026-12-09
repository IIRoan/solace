import { describe, expect, it } from "@jest/globals";

import {
  senderEmailDomain,
  senderInitial,
  senderKind,
  senderStamp,
  verifiedSenderLogoDomain,
} from "../sender-identity";

const AR = "header:Authentication-Results:asText:all";
const ours = (dmarc: string) =>
  `mx.solace.test; dkim=pass header.d=bank.example; spf=pass smtp.mailfrom=bank.example; ${dmarc}`;
const message = (from: string, headers: string[], extra: Record<string, string> = {}) => ({
  from: [{ email: from }],
  [AR]: headers,
  ...extra,
});

describe("verifiedSenderLogoDomain", () => {
  it("accepts an enforced DMARC pass for exactly the From domain", () => {
    const passed = message("noreply@Bank.example", [
      ours("dmarc=pass header.from=bank.example policy.dmarc=reject"),
    ]);
    expect(verifiedSenderLogoDomain(passed)).toBe("bank.example");
    const quarantine = message("a@bank.example", [
      ours("dmarc=pass header.from=bank.example policy.dmarc=quarantine"),
    ]);
    expect(verifiedSenderLogoDomain(quarantine)).toBe("bank.example");
  });

  it("refuses a none policy, a best guess, another domain or a failed check", () => {
    for (const dmarc of [
      "dmarc=pass header.from=bank.example policy.dmarc=none",
      "dmarc=bestguesspass header.from=bank.example policy.dmarc=reject",
      "dmarc=pass header.from=mail.bank.example policy.dmarc=reject",
      "dmarc=fail header.from=bank.example policy.dmarc=reject",
      "dmarc=pass header.from=bank.example",
    ]) {
      expect(verifiedSenderLogoDomain(message("a@bank.example", [ours(dmarc)]))).toBeNull();
    }
  });

  it("trusts only the topmost header, which our server added", () => {
    const forged = message("a@bank.example", [
      ours("dmarc=fail header.from=bank.example policy.dmarc=reject"),
      ours("dmarc=pass header.from=bank.example policy.dmarc=reject"),
    ]);
    expect(verifiedSenderLogoDomain(forged)).toBeNull();
  });

  it("refuses SimpleLogin forwards and messages without exactly one sender", () => {
    const pass = [ours("dmarc=pass header.from=bank.example policy.dmarc=reject")];
    expect(
      verifiedSenderLogoDomain(
        message("a@bank.example", pass, { "header:X-Solace-SimpleLogin:asText": "forward" }),
      ),
    ).toBeNull();
    expect(verifiedSenderLogoDomain({ from: [], [AR]: pass })).toBeNull();
    expect(
      verifiedSenderLogoDomain({
        from: [{ email: "a@bank.example" }, { email: "b@bank.example" }],
        [AR]: pass,
      }),
    ).toBeNull();
  });
});

describe("sender identity", () => {
  it("reads the domain, kind and initial", () => {
    expect(senderEmailDomain("Ana <x>@Mail.Example.COM")).toBe("mail.example.com");
    expect(senderEmailDomain("not-an-address")).toBeNull();
    expect(senderKind("no-reply@shop.example")).toBe("organization");
    expect(senderKind("ana.ferreira@shop.example")).toBe("person");
    expect(senderInitial("  élan", "x@y.example")).toBe("É");
    expect(senderInitial("", "maya@y.example")).toBe("M");
  });

  it("draws the same stamp for the same address, whatever its case", () => {
    expect(senderStamp("Ana@Example.com ")).toEqual(senderStamp("ana@example.com"));
    expect(senderStamp("ana@example.com").rotation % 90).toBe(0);
  });
});
