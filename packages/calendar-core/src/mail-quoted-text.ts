import { decodeHtmlEntities, stripHtmlTags } from "./html-text";
import { attributeValueOf, readHtmlTree, type HtmlElement } from "./mail-html-tree";

export type QuoteSplit = {
  body: string;
  quote: string | null;
};

/** Quote-start patterns ordered most-specific first; the first match wins. */
const PLAINTEXT_QUOTE_STARTERS: RegExp[] = [
  // App-generated separator: "\n\n---\nOn <date>, <email> wrote:"
  // Handles optional trailing whitespace on the --- line and optional extra blank lines
  /\n\n---[ \t]*\n(?:[ \t]*\n)*(?=On .+?wrote:)/,
  // ISO-date style: "On DD/MM/YYYY, HH:MM:SS, email wrote:" (flexible separators)
  /\n\n(?=On \d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}.+?wrote:)/,
  // Gmail standard long form: "On Mon, 1 Jan 2026 at 12:00, Name <email> wrote:"
  /\n\n(?=On (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w*,?\s.+?wrote:\s*\n)/,
  // Generic "On ... wrote:" (loose match covering locale-format dates)
  /\n\n(?=On .{5,120}wrote:\s*\n)/,
  // Dash separator (2+ dashes, optional trailing whitespace) followed by attribution
  /\n[-—]{2,}[ \t]*\n(?:[ \t]*\n)*(?=On .+?wrote:)/,
  // Classic Outlook "---- Original Message ----" separator
  /\n[-]{3,}\s*(?:Original|Forwarded) Message\s*[-]{3,}\n/i,
  // Outlook-style From/Sent/To header block
  /\nFrom:\s*.{1,200}\n(?:Sent|Date):\s*.{1,200}\nTo:\s*.{1,200}\n/,
];

/** Split a plaintext body from its quoted chain; `quote` is null when no quote is detected. */
export function splitPlaintextQuote(text: string): QuoteSplit {
  if (!text) return { body: text, quote: null };

  // Normalise CRLF → LF and bare CR → LF so patterns work regardless of email line-ending style (JMAP spec §4.1.4 requires CRLF in bodyValues)
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (const pattern of PLAINTEXT_QUOTE_STARTERS) {
    const match = normalized.match(pattern);
    if (match && match.index !== undefined && match.index > 0) {
      const body = normalized.slice(0, match.index).trimEnd();
      const quote = normalized.slice(match.index).trimStart();
      if (body.length > 0 && quote.length > 0) {
        return { body, quote };
      }
    }
  }

  return { body: normalized, quote: null };
}

/** Longer mail is shown whole rather than read twice. */
const MAX_QUOTE_HTML_CHARACTERS = 2_000_000;
const ATTRIBUTION_SCAN_CHARACTERS = 1_000;
const QUOTE_HINT = /gmail_quote|gmail_extra|apple_content_edited|<blockquote|<hr|data-quoted-html/i;
const QUOTE_CLASSES = ["gmail_quote", "gmail_extra", "apple_content_edited"];
const ATTRIBUTION = /wrote:\s*$|-{3,}\s*Forwarded message|Forwarded message from/i;
const QUOTE_HEADER = /^\s*(?:On\b[\s\S]{1,200}wrote:|-*\s*(?:Original|Forwarded) message\b|From:)/i;

function textOf(html: string, element: HtmlElement, part: "head" | "tail"): string {
  const { start, end } = element;
  const from = part === "tail" ? Math.max(start, end - ATTRIBUTION_SCAN_CHARACTERS) : start;
  const to = part === "head" ? Math.min(end, start + ATTRIBUTION_SCAN_CHARACTERS) : end;
  return decodeHtmlEntities(stripHtmlTags(html.slice(from, to), ""));
}

/** A ruled line is a quote's start only when the quoted mail's header is right under it. */
function isQuoteRule(html: string, rule: HtmlElement, next: HtmlElement | undefined): boolean {
  if (rule.name !== "hr") return false;
  if (attributeValueOf(rule.attributes, "id") === "stopSpelling") return true;
  return (
    next !== undefined &&
    (attributeValueOf(next.attributes, "id") === "divRplyFwdMsg" || QUOTE_HEADER.test(textOf(html, next, "head")))
  );
}

function isMarkedQuote(element: HtmlElement): boolean {
  if (element.name === "blockquote" && attributeValueOf(element.attributes, "type").toLowerCase() === "cite") return true;
  if (/\sdata-quoted-html\b/i.test(element.attributes)) return true;
  const classes = attributeValueOf(element.attributes, "class").split(/\s+/);
  return QUOTE_CLASSES.some((name) => classes.includes(name));
}

type SourceRange = { start: number; end: number };

/** The outermost quotes in source order, and whether anything readable stands outside them. */
function findQuotes(html: string): { quotes: SourceRange[]; hasBody: boolean } {
  const quotes: SourceRange[] = [];
  const pending = [readHtmlTree(html)];
  let hasBody = false;
  for (let parent = pending.pop(); parent; parent = pending.pop()) {
    if (parent.hasText) hasBody = true;
    const kept: HtmlElement[] = [];
    let previousIndex = -1;
    for (const [index, child] of parent.children.entries()) {
      if (isQuoteRule(html, child, parent.children[index + 1])) {
        quotes.push({ start: child.start, end: parent.contentEnd });
        break;
      }
      const marked = isMarkedQuote(child);
      const previous = marked || child.name === "blockquote" ? kept[previousIndex] : undefined;
      const attributed = previous !== undefined && ATTRIBUTION.test(textOf(html, previous, "tail"));
      if (!marked && !attributed) {
        if (child.name !== "br") previousIndex = kept.length;
        kept.push(child);
        continue;
      }
      // Only a line that is nothing but the attribution goes with its quote; a reply may end in one.
      const header = attributed && QUOTE_HEADER.test(textOf(html, previous, "head")) ? previous : null;
      if (header) {
        kept.length = previousIndex;
        previousIndex = -1;
      }
      quotes.push({ start: header?.start ?? child.start, end: child.end });
    }
    for (const child of kept) pending.push(child);
  }
  return { quotes: quotes.sort((left, right) => left.start - right.start), hasBody };
}

/** A mail's HTML without its quoted reply chain; unchanged when it has none or is nothing but a quote. */
export function splitHtmlQuote(html: string): { html: string; hasQuote: boolean } {
  if (html.length > MAX_QUOTE_HTML_CHARACTERS || !QUOTE_HINT.test(html)) return { html, hasQuote: false };
  const { quotes, hasBody } = findQuotes(html);
  if (quotes.length === 0 || !hasBody) return { html, hasQuote: false };

  let out = "";
  let last = 0;
  for (const quote of quotes) {
    out += html.slice(last, quote.start);
    last = quote.end;
  }
  return { html: (out + html.slice(last)).trim(), hasQuote: true };
}
