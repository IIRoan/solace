import { describe, expect, it } from "@jest/globals";

import {
  isRoleAddress,
  senderInitial,
  senderLogoDomainFor,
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

  it("reserves the Solace logo for authenticated system mail, never another mailbox at the same domain", () => {
    const pass = [ours("dmarc=pass header.from=solace.onl policy.dmarc=reject")];
    const system = "noreply@solace.onl";
    const person = "person@solace.onl";
    expect(senderLogoDomainFor(system, message(system, pass))).toBe("solace.onl");
    expect(senderLogoDomainFor(person, message(person, pass))).toBeNull();
    expect(senderLogoDomainFor(system, message(person, pass))).toBeNull();
    expect(senderLogoDomainFor(person, message(system, pass))).toBeNull();
    expect(senderLogoDomainFor(system, message(system, []))).toBeNull();
  });

  it("accepts only a single server marker on internal mail from the exact Solace account", () => {
    const system = "noreply@solace.onl";
    const person = "person@solace.onl";
    const marker = "header:X-Solace-System:asText:all";
    const internal = { ...message(system, []), [marker]: ["noreply"] };
    expect(senderLogoDomainFor(system, internal)).toBe("solace.onl");
    expect(senderLogoDomainFor(system, { ...internal, [AR]: null })).toBe("solace.onl");
    expect(senderLogoDomainFor(person, internal)).toBeNull();
    for (const other of [person, "noreply@solace.onl.example", "noreply@mail.solace.onl"]) {
      const wrong = { ...internal, from: [{ email: other }] };
      expect(senderLogoDomainFor(system, wrong)).toBeNull();
      expect(senderLogoDomainFor(other, wrong)).toBeNull();
    }
    for (const invalid of [
      { ...internal, [marker]: ["other"] },
      { ...internal, [marker]: ["noreply", "noreply"] },
      { ...internal, [AR]: [ours("dmarc=fail header.from=solace.onl policy.dmarc=reject")] },
      { ...internal, [AR]: [ours("dmarc=pass header.from=other.example policy.dmarc=reject")] },
      { ...internal, "header:X-Solace-SimpleLogin:asText": "forward" },
      { ...internal, from: [{ email: system }, { email: person }] },
    ]) {
      expect(senderLogoDomainFor(system, invalid)).toBeNull();
    }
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
  it("reads the role and initial", () => {
    expect(isRoleAddress("no-reply@shop.example")).toBe(true);
    expect(isRoleAddress("ana.ferreira@shop.example")).toBe(false);
    expect(senderInitial("  élan", "x@y.example")).toBe("É");
    expect(senderInitial("", "maya@y.example")).toBe("M");
  });

  it("draws the same stamp for the same address, whatever its case", () => {
    expect(senderStamp("Ana@Example.com ")).toEqual(senderStamp("ana@example.com"));
    expect(senderStamp("ana@example.com").rotation % 90).toBe(0);
  });
});
