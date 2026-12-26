export type MailAuthStatus = "pass" | "fail" | "none" | "temperror" | "permerror" | "unknown";

export type MailAuthResult = {
  spf: MailAuthStatus;
  dkim: MailAuthStatus;
  dmarc: MailAuthStatus;
  /** Domains with a signature that passed. */
  dkimDomains: string[];
  /** The From domain DMARC was checked for, and the policy that domain publishes. */
  dmarcDomain: string | null;
  dmarcPolicy: string | null;
};

/** The header as the server wrote it, without decoding. */
export const AUTH_RESULTS_JMAP_PROPERTY = "header:Authentication-Results:asRaw:all";

export type MailAuthResultsFields = {
  [AUTH_RESULTS_JMAP_PROPERTY]?: string[] | null;
};

/** JMAP header:* values are string arrays; some servers return a lone string. */
export function normalizeJmapHeaderValues(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return [];
}

/** Only the topmost Authentication-Results is ours: Stalwart prepends it, anything below came with the message. */
export function getTrustedAuthResultsHeader(
  message: MailAuthResultsFields,
): string | null {
  return normalizeJmapHeaderValues(message[AUTH_RESULTS_JMAP_PROPERTY])[0] ?? null;
}

type AuthClause = { method: string; result: string; properties: Map<string, string> };

/** White space, a comment, a separator or a word, whose quoted parts may hold any of them. */
const AUTH_TOKEN = /^(?:[ \t\r\n]+|\((?:[^()\\]|\\[\s\S])*\)|;|(?:"(?:[^"\\]|\\[\s\S])*"|[^ \t\r\n();"\\])+)/;

/** The checks of one header (RFC 8601); a header that does not parse to its end says nothing. */
function readAuthClauses(header: string): AuthClause[] {
  const segments: string[][] = [[]];
  let rest = header;
  while (rest) {
    const token = AUTH_TOKEN.exec(rest)?.[0];
    if (!token) return [];
    rest = rest.slice(token.length);
    if (token === ";") segments.push([]);
    else if (!/^[ \t\r\n(]/.test(token)) segments.at(-1)?.push(token);
  }
  // The first segment names the server that did the checks.
  return segments.slice(1).flatMap(([check = "", ...words]) => {
    const [, method, result] = /^([a-z0-9-]+)=([a-z]+)$/i.exec(check) ?? [];
    if (!method || !result) return [];
    const properties = words.map((word): [string, string] => {
      const at = word.indexOf("=");
      const value = word.slice(at + 1).replace(/^"([\s\S]*)"$/, "$1").replace(/\\([\s\S])/g, "$1");
      return [word.slice(0, Math.max(at, 0)).toLowerCase(), value.toLowerCase()];
    });
    return [{ method: method.toLowerCase(), result: result.toLowerCase(), properties: new Map(properties) }];
  });
}

const AUTH_STATUSES: Partial<Record<string, MailAuthStatus>> = {
  pass: "pass",
  fail: "fail",
  temperror: "temperror",
  permerror: "permerror",
};

export function parseAuthResults(header: string | null | undefined): MailAuthResult {
  const clauses = readAuthClauses(header ?? "");
  const checks = (method: string) => clauses.filter((clause) => clause.method === method);
  const [spf] = checks("spf");
  const dkim = checks("dkim");
  // The server writes one DMARC result, so with several none can be told to be its own.
  const [dmarc, ...others] = checks("dmarc");
  const status = (clause: AuthClause | undefined) => AUTH_STATUSES[clause?.result ?? ""] ?? "none";
  return {
    spf: spf?.result === "softfail" || spf?.result === "neutral" ? "fail" : status(spf),
    dkim: status(dkim.find(({ result }) => result !== "neutral") ?? dkim[0]),
    dmarc: others.length > 0 || dmarc?.result === "bestguesspass" ? "unknown" : status(dmarc),
    dkimDomains: dkim.flatMap(({ result, properties }) => {
      const signer = properties.get("header.d") ?? properties.get("header.i");
      return result === "pass" && signer ? [signer.slice(signer.lastIndexOf("@") + 1)] : [];
    }),
    dmarcDomain: dmarc?.properties.get("header.from") ?? null,
    dmarcPolicy: dmarc?.properties.get("policy.dmarc") ?? null,
  };
}
