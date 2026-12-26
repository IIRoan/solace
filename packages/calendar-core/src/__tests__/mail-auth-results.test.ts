import {
  getTrustedAuthResultsHeader,
  normalizeJmapHeaderValues,
  parseAuthResults,
} from "../mail-auth-header";
import {
  formatAuthResultsSummary,
  getMailAuthNotice,
  hasAuthResults,
  resolveAuthBadgeTone,
} from "../mail-auth-results";

const DMARC_PASS = "dmarc=pass header.from=shop.example policy.dmarc=reject";
const tone = (checks: string, fromDomain = "shop.example") =>
  resolveAuthBadgeTone(parseAuthResults(`mx.solace.test; ${checks}`), fromDomain);

describe("mail auth results", () => {
  it("normalizes JMAP header values", () => {
    expect(normalizeJmapHeaderValues("spf=pass")).toEqual(["spf=pass"]);
    expect(normalizeJmapHeaderValues(["spf=pass", "dkim=fail"])).toEqual([
      "spf=pass",
      "dkim=fail",
    ]);
    expect(normalizeJmapHeaderValues(null)).toEqual([]);
    expect(normalizeJmapHeaderValues(42)).toEqual([]);
    expect(normalizeJmapHeaderValues(["ok", 1, null])).toEqual(["ok"]);
  });

  it("trusts only the topmost Authentication-Results instance", () => {
    const header = getTrustedAuthResultsHeader({
      "header:Authentication-Results:asRaw:all": [
        "mx.solace.onl; dkim=fail; spf=fail",
        "forged.example; dkim=pass; spf=pass; dmarc=pass",
      ],
    });
    expect(header).toBe("mx.solace.onl; dkim=fail; spf=fail");
    expect(parseAuthResults(header)).toMatchObject({ spf: "fail", dkim: "fail", dmarc: "none" });
    expect(getTrustedAuthResultsHeader({})).toBeNull();
  });

  it("parses SPF, DKIM, and DMARC from one folded header", () => {
    const results = parseAuthResults(
      " mx.solace.test;\r\n\tdkim=pass header.d=shop.example header.s=s1 header.b=AbCdEf;\r\n\tdkim=pass header.i=\"news team@mailer.example\";" +
        "\r\n\tspf=softfail (mx.solace.test: domain of a@shop.example; not listed) smtp.mailfrom=a@shop.example;" +
        "\r\n\tiprev=pass policy.iprev=192.0.2.1;\r\n\tdmarc=pass header.from=Shop.example policy.dmarc=reject\r\n",
    );
    expect(results).toEqual({
      spf: "fail",
      dkim: "pass",
      dmarc: "pass",
      dkimDomains: ["shop.example", "mailer.example"],
      dmarcDomain: "shop.example",
      dmarcPolicy: "reject",
    });
    expect(hasAuthResults(parseAuthResults(null))).toBe(false);
    expect(parseAuthResults("mx.solace.test; spf=constructor")).toMatchObject({ spf: "none" });
  });

  it("reads a quoted value or a comment only as text", () => {
    const failed = "dmarc=fail header.from=shop.example policy.dmarc=reject";
    for (const value of [
      `header.i="x; ${DMARC_PASS}@other.example"`,
      `header.i="x\\"; ${DMARC_PASS}; y=\\"@other.example"`,
      `header.d=other.example (note; ${DMARC_PASS})`,
      `header.d=other.example smtp.mailfrom="${DMARC_PASS}"@other.example`,
    ]) {
      expect(parseAuthResults(`mx.solace.test; dkim=pass ${value}; ${failed}`)).toMatchObject({
        dmarc: "fail",
        dkimDomains: ["other.example"],
      });
    }
  });

  it("separates words only at a space, tab or line break", () => {
    const { dkimDomains } = parseAuthResults("mx.solace.test; dkim=pass header.i=@one.example\u00a0two.example");
    expect(dkimDomains).toEqual(["one.example\u00a0two.example"]);
    expect(parseAuthResults("mx.solace.test;\r\n\tdkim=pass\r\n header.i=@one.example").dkimDomains).toEqual(["one.example"]);
  });

  it("shows a neutral DKIM result only when there is no other", () => {
    expect(parseAuthResults("mx; dkim=neutral header.d=a.example; dkim=pass header.d=b.example").dkim).toBe("pass");
    expect(parseAuthResults("mx; dkim=neutral header.d=a.example").dkim).toBe("none");
  });

  it("says nothing for a header it cannot read to the end, or one with two DMARC results", () => {
    expect(hasAuthResults(parseAuthResults(`mx.solace.test; ${DMARC_PASS}; dkim=pass header.i="x`))).toBe(false);
    expect(hasAuthResults(parseAuthResults(`mx.solace.test; ${DMARC_PASS}; spf=pass (x`))).toBe(false);
    expect(parseAuthResults(`mx.solace.test; ${DMARC_PASS}; ${DMARC_PASS}`).dmarc).toBe("unknown");
    expect(parseAuthResults(DMARC_PASS).dmarc).toBe("none");
  });

  it("passes only when DMARC passed for the sender shown", () => {
    const signed = "spf=pass; dkim=pass header.d=shop.example";
    expect(tone(`${signed}; ${DMARC_PASS}`)).toBe("pass");
    expect(tone(`dkim=pass header.d=shop.example; ${DMARC_PASS}`)).toBe("pass");
    expect(tone(`${signed}; ${DMARC_PASS}`, "bank.example")).toBe("neutral");
    expect(tone(signed)).toBe("neutral");
    expect(tone(`${signed}; dmarc=none header.from=shop.example policy.dmarc=none`)).toBe("neutral");
    expect(tone(`${signed}; dmarc=temperror header.from=shop.example`)).toBe("neutral");
    expect(tone("dkim=pass; dmarc=bestguesspass header.from=shop.example")).toBe("neutral");
    expect(tone(`dkim=pass; ${DMARC_PASS}; spf=temperror`)).toBe("neutral");
    expect(tone(`${signed}; dmarc=fail header.from=shop.example`)).toBe("fail");
    expect(tone(`dkim=fail; ${DMARC_PASS}`)).toBe("fail");
    expect(tone(`dkim=pass; ${DMARC_PASS}; spf=fail`)).toBe("fail");
  });

  it("accepts verified DKIM and DMARC without inventing an SPF result for local mail", () => {
    const header = "mx.solace.onl; dkim=pass header.d=solace.onl; dmarc=pass header.from=solace.onl policy.dmarc=reject";
    const notice = (...from: string[]) =>
      getMailAuthNotice({ "header:Authentication-Results:asRaw:all": [header], from: from.map((email) => ({ email })) });
    expect(notice("alex@solace.onl")).toMatchObject({
      label: "Validation passed",
      summary: ["DKIM: pass", "DMARC: pass"],
    });
    expect(notice("alex@solace.onl", "sam@shop.example")).toMatchObject({ label: "Validation incomplete" });
  });

  it("keeps a failed or missing DKIM check visible for verified senders", () => {
    const sender = {
      readState: "decrypted",
      signatureVerificationState: "verified",
      senderKeyTrustState: { kind: "pinned" },
    } as const;
    const notice = (header: string) =>
      getMailAuthNotice({ "header:Authentication-Results:asRaw:all": [header] }, sender);
    expect(notice("mx.solace.onl; spf=pass; dkim=fail")).toMatchObject({
      tone: "fail",
      summary: ["SPF: pass", "DKIM: fail"],
    });
    expect(notice("mx.solace.onl; spf=pass")).toMatchObject({
      tone: "neutral",
      summary: ["SPF: pass", "DKIM: unavailable"],
    });
  });

  it("checks a SimpleLogin forward against SimpleLogin, not the sender it shows", () => {
    const forward = (domain: string) =>
      getMailAuthNotice({
        from: [{ email: "orders@shop.example" }],
        "header:X-Solace-SimpleLogin:asText": "forward",
        "header:Authentication-Results:asRaw:all": [
          `mx.solace.test; dkim=pass header.d=${domain}; spf=pass; dmarc=pass header.from=${domain} policy.dmarc=reject`,
        ],
      });
    expect(forward("simplelogin.co")).toMatchObject({
      tone: "pass",
      summary: ["SPF: pass", "DKIM: pass", "DMARC: pass", "Signed by SimpleLogin (simplelogin.co)"],
    });
    expect(forward("other.example")).toMatchObject({ tone: "neutral", summary: ["SPF: pass", "DKIM: pass", "DMARC: pass"] });
    expect(formatAuthResultsSummary(parseAuthResults("mx.solace.test; spf=pass; dkim=fail"))).toEqual(["SPF: pass", "DKIM: fail"]);
  });
});
