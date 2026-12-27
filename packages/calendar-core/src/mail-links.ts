/** Regex only: Hermes has no WHATWG URL, so callers pass canonical URLs (browser `href`, WebView navigation URL). */
const LINK_HOST_PATTERN = /^https?:\/\/(?:[^@/?#\\]*@)?(\[[^\]]*\]|[^:/?#\\]*)/i;

export function getLinkHost(url: string): string | null {
  const host = LINK_HOST_PATTERN.exec(url)?.[1]?.toLowerCase().replace(/\.$/, "");
  return host || null;
}

/** Our own list of unambiguous click-tracking keys; generic names such as `ref` or `source` stay. */
export const TRACKING_QUERY_PARAMS: ReadonlySet<string> = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
  "li_fat_id", "mc_cid", "mc_eid", "igshid", "yclid", "_hsenc", "_hsmi", "__hstc", "__hssc",
  "__hsfp", "mkt_tok", "oly_anon_id", "oly_enc_id", "vero_id", "vero_conv", "ml_subscriber",
  "ml_subscriber_hash", "rb_clickid", "s_cid", "wickedid", "_openstat",
]);

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isTrackingPair(pair: string): boolean {
  const key = decodeKey(pair.split("=", 1)[0] ?? "").toLowerCase();
  return key.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(key);
}

/** Drops tracking pairs from an http(s) query; every other pair stays byte-for-byte and in order. */
export function stripTrackingParams(href: string): string {
  if (!/^https?:/i.test(href)) return href;
  const hashIndex = href.indexOf("#");
  const beforeHash = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const queryIndex = beforeHash.indexOf("?");
  if (queryIndex === -1) return href;
  const pairs = beforeHash.slice(queryIndex + 1).split("&");
  const kept = pairs.filter((pair) => !isTrackingPair(pair));
  if (kept.length === pairs.length) return href;
  const query = kept.join("&");
  return (
    beforeHash.slice(0, queryIndex) +
    (query ? `?${query}` : "") +
    (hashIndex === -1 ? "" : href.slice(hashIndex))
  );
}

export type MailLinkWarning = "international-host" | "text-mismatch" | "userinfo";

export type MailLinkAssessment = {
  host: string;
  textHost: string | null;
  warnings: MailLinkWarning[];
};

/** Any script counts, so a look-alike such as "pаypal.com" is read as a host and never equals the ASCII one. */
const TEXT_HOST_PATTERN =
  /^<?(?:https?:\/\/)?((?:[\p{L}\p{N}\p{M}-]+\.)+\p{L}[\p{L}\p{M}]{1,62})\.?(?::\d+)?(?:[/?#]\S*)?>?$/iu;

/** Endings such as .pdf are no domain, and .md or .zip without a scheme, www or path names a file far more often than a site. */
const FILE_NAME_PATTERN =
  /^(?!www\.)[^/:?#]+\.(?:avif|bmp|csv|docx?|eml|epub|gif|gz|heic|html?|ics|jpe?g|json|key|md|mp[34]|numbers|od[pst]|pages|pdf|png|pptx?|rar|rtf|svg|tar|txt|vcf|webp|xlsx?|xml|zip)$/i;

/** Format characters (zero-width, soft hyphen, bidi controls) are invisible, so they must not hide a host. */
function readTextHost(text: string): string | null {
  const visible = text.replace(/\p{Cf}/gu, "").normalize("NFKC").trim();
  if (FILE_NAME_PATTERN.test(visible)) return null;
  return TEXT_HOST_PATTERN.exec(visible)?.[1]?.toLowerCase() ?? null;
}

function withoutWww(host: string): string {
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** Without the public suffix list on purpose: a redirector on another domain is flagged too, which is true. */
function isSameSite(first: string, second: string): boolean {
  const a = withoutWww(first);
  const b = withoutWww(second);
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Every IDN host warns: telling look-alikes from real scripts needs Unicode data Hermes lacks. */
export function assessMailLink(canonicalUrl: string, text: string): MailLinkAssessment {
  const host = getLinkHost(canonicalUrl) ?? "";
  const textHost = readTextHost(text);
  const warnings: MailLinkWarning[] = [];
  // A percent-encoded host opens as whatever it decodes to, so it warns like an international one.
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]|%/.test(host) || /(?:^|\.)xn--/.test(host)) warnings.push("international-host");
  if (/^https?:\/\/[^/?#]*@/i.test(canonicalUrl)) warnings.push("userinfo");
  if (textHost && !isSameSite(host, textHost)) warnings.push("text-mismatch");
  return { host, textHost, warnings };
}

export function describeMailLink(assessment: MailLinkAssessment): { title: string; lines: string[] } {
  const lines = [`Opens ${assessment.host}.`];
  if (assessment.warnings.includes("international-host")) {
    lines.push(
      "This address uses international or look-alike characters. Check that it's the site you expect.",
    );
  }
  if (assessment.warnings.includes("userinfo")) {
    lines.push("The text before the @ in this address can make it look like a different site.");
  }
  if (assessment.warnings.includes("text-mismatch")) {
    lines.push(`The link text shows ${assessment.textHost}, but it opens ${assessment.host}.`);
  }
  return { title: "Open this link?", lines };
}

/** Confirmation is the user's choice, except that a warned link always asks. */
export function shouldConfirmMailLink(
  assessment: MailLinkAssessment,
  confirmExternalLinks: boolean,
): boolean {
  return confirmExternalLinks || assessment.warnings.length > 0;
}

export type TextLinkPart = { text: string; start: number; href?: string };

/** Addresses are tried first and each match starts only at the start of a word with a capped local part, so long runs stay linear. */
const TEXT_LINK_PATTERN =
  /(?<![\p{L}\p{N}._%+@/-])([\p{L}\p{N}][\p{L}\p{N}._+'-]{0,63}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:\p{L}{2,63}|xn--[\p{L}\p{N}-]{1,59}))(?![\p{L}\p{N}-])|(?<![\p{L}\p{N}.@/])(?:https?:\/\/|www\.)[^\s<>"\\^`{|}]+/giu;
const TRAILING_LINK_PUNCTUATION = ".,;:!?'\"*\u2026";
/** Enough for any real message, and well under the web reader's 2,000-link registry, so one mail cannot evict another's links. */
export const TEXT_LINK_LIMIT = 1_000;
const LINK_BRACKETS: Record<string, string> = { ")": "(", "]": "[" };

/** Sentence punctuation and a closing bracket the link never opened end the link, as in "(see https://a.example/x)." */
function trimLinkEnd(raw: string): string {
  const counts = new Map<string, number>();
  for (const char of raw) if ("()[]".includes(char)) counts.set(char, (counts.get(char) ?? 0) + 1);
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1] ?? "";
    const opener = LINK_BRACKETS[last];
    const unbalanced = opener !== undefined && (counts.get(last) ?? 0) > (counts.get(opener) ?? 0);
    if (!TRAILING_LINK_PUNCTUATION.includes(last) && !unbalanced) break;
    if (opener !== undefined) counts.set(last, (counts.get(last) ?? 0) - 1);
    end -= 1;
  }
  return raw.slice(0, end);
}

/** Splits plain text into text and at most `maxLinks` web and mail addresses written in it; hrefs lose tracking parameters like sender links do. */
export function splitTextLinks(text: string, maxLinks = TEXT_LINK_LIMIT): TextLinkPart[] {
  const parts: TextLinkPart[] = [];
  let last = 0;
  let links = 0;
  for (const match of text.matchAll(TEXT_LINK_PATTERN)) {
    if (links >= maxLinks) break;
    const isEmail = match[1] !== undefined;
    const linkText = isEmail ? match[0] : trimLinkEnd(match[0]);
    if (!isEmail && !/^(?:https?:\/\/|www\.)[\p{L}\p{N}[]/iu.test(linkText)) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index), start: last });
    const href = isEmail
      ? `mailto:${linkText}`
      : stripTrackingParams(/^www\./i.test(linkText) ? `https://${linkText}` : linkText);
    parts.push({ text: linkText, start: match.index, href });
    last = match.index + linkText.length;
    links += 1;
  }
  if (last < text.length) parts.push({ text: text.slice(last), start: last });
  return parts;
}

/** Cuts split text at `length`; a link that would be cut stays plain text, so a partial address never opens. */
export function limitTextLinks(parts: readonly TextLinkPart[], length: number): TextLinkPart[] {
  return parts.flatMap((part) => {
    if (part.start >= length) return [];
    if (part.start + part.text.length <= length) return [part];
    return [{ text: part.text.slice(0, length - part.start), start: part.start }];
  });
}
