import { describe, expect, it } from "@jest/globals";

import {
  formatAuthResultsSummary,
  getMailAuthNotice,
  getTrustedAuthResultsHeader,
  hasAuthResults,
  normalizeJmapHeaderValues,
  parseAuthResults,
  resolveAuthBadgeTone,
} from "../mail-auth-results";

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
      "header:Authentication-Results:asText:all": [
        "mx.solace.onl; dkim=fail; spf=fail",
        "forged.example; dkim=pass; spf=pass; dmarc=pass",
      ],
    });
    expect(header).toBe("mx.solace.onl; dkim=fail; spf=fail");
    expect(parseAuthResults(header)).toEqual({ spf: "fail", dkim: "fail", dmarc: "none" });
    expect(getTrustedAuthResultsHeader({})).toBeNull();
  });

  it("parses SPF, DKIM, and DMARC from one header", () => {
    const results = parseAuthResults(
      "mx.solace.onl; dkim=pass header.d=simplelogin.co; spf=softfail; dmarc=pass",
    );
    expect(results).toEqual({ spf: "fail", dkim: "pass", dmarc: "pass" });
    expect(resolveAuthBadgeTone(results)).toBe("fail");
    expect(hasAuthResults(parseAuthResults(null))).toBe(false);
  });

  it("never reports a pass over a failed or inconclusive check", () => {
    const tone = (header: string) => resolveAuthBadgeTone(parseAuthResults(header));
    expect(tone("spf=pass; dkim=pass; dmarc=fail")).toBe("fail");
    expect(tone("spf=pass; dkim=pass; dmarc=temperror")).toBe("neutral");
    expect(tone("dkim=pass")).toBe("neutral");
    expect(tone("spf=pass; dkim=pass")).toBe("pass");
  });

  it("accepts verified DKIM and DMARC without inventing an SPF result for local mail", () => {
    const header = "mx.solace.onl; dkim=pass header.d=solace.onl; dmarc=pass header.from=solace.onl policy.dmarc=reject";
    expect(getMailAuthNotice({ "header:Authentication-Results:asText:all": [header] })).toMatchObject({
      label: "Validation passed",
      summary: ["DKIM: pass", "DMARC: pass"],
    });
    const tone = (value: string) => resolveAuthBadgeTone(parseAuthResults(value));
    expect(tone("dkim=pass; dmarc=bestguesspass")).toBe("neutral");
    expect(tone("dkim=pass; dmarc=fail")).toBe("fail");
    expect(tone("dkim=fail; dmarc=pass")).toBe("fail");
    expect(tone("dkim=pass; dmarc=pass; spf=temperror")).toBe("neutral");
    expect(tone("dkim=pass; dmarc=pass; spf=fail")).toBe("fail");
  });

  it("keeps a failed or missing DKIM check visible for verified senders", () => {
    const sender = {
      readState: "decrypted",
      signatureVerificationState: "verified",
      senderKeyTrustState: { kind: "pinned" },
    } as const;
    const notice = (header: string) =>
      getMailAuthNotice({ "header:Authentication-Results:asText:all": [header] }, sender);
    expect(notice("mx.solace.onl; spf=pass; dkim=fail")).toMatchObject({
      tone: "fail",
      summary: ["SPF: pass", "DKIM: fail"],
    });
    expect(notice("mx.solace.onl; spf=pass")).toMatchObject({
      tone: "neutral",
      summary: ["SPF: pass", "DKIM: unavailable"],
    });
  });

  it("names SimpleLogin as the signer for marked forwards", () => {
    const results = { spf: "pass", dkim: "pass", dmarc: "pass" } as const;
    expect(resolveAuthBadgeTone(results)).toBe("pass");
    expect(formatAuthResultsSummary(results, { simpleLoginForward: true })).toEqual([
      "SPF: pass",
      "DKIM: pass",
      "DMARC: pass",
      "Signed by SimpleLogin (simplelogin.co)",
    ]);
    expect(formatAuthResultsSummary({ spf: "pass", dkim: "fail", dmarc: "none" })).toEqual([
      "SPF: pass",
      "DKIM: fail",
    ]);
  });
});
