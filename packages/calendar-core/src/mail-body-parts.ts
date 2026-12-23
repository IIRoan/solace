import { replaceHtmlTags } from "./html-text";
import { decodeMailHtmlEntities } from "./mail-html-entities";
import { signatureTextToHtml } from "./mail-signature";

const BLOCK_TAGS = new Set(["p", "div", "table", "tr", "td", "th"]);
const INLINE_TAGS = new Set(["span", "em", "i", "strong", "b", "u", "a"]);
const LIST_ITEM = "\u0002";

/** One HTML part as text for a message that also has plain parts: link targets, list bullets and rules stay readable. */
export function htmlPartToText(html: string): string {
  // Each pattern ends at the end of input, so an unclosed comment, element or tag is one match and hostile mail stays linear.
  const marked = html
    .replace(/\r?\n/g, "\u0001")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const text = replaceHtmlTags(marked, (tag) => {
    const name = (/^<\/?([a-z][a-z0-9]*)/i.exec(tag)?.[1] ?? "").toLowerCase();
    const closing = tag.charAt(1) === "/";
    if (name === "br") return "\n";
    if (BLOCK_TAGS.has(name)) return "\n\n";
    if (name === "hr") return "\n-------------\n";
    if (name === "li" && !closing) return LIST_ITEM;
    const href =
      name === "a" && !closing
        ? /\bhref\s*=\s*["']?([^\s"'>]+)/i.exec(tag)?.[1]
        : undefined;
    if (href) return ` (${href}) `;
    return INLINE_TAGS.has(name) ? "" : " ";
  })
    .replace(/\u0002[\u0001\s]*/g, "* ")
    .replace(/\u0001/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/^[ \t]+$/gm, "")
    .replace(/\n\n+/g, "\n\n")
    .replace(/^\n+/, "\n")
    .replace(/\n+$/, "\n");
  return decodeMailHtmlEntities(text);
}

/** One plain part, escaped, for a message that also has HTML parts. */
export function plainPartToHtml(text: string): string {
  return `<div>${signatureTextToHtml(text.trim())}</div>`;
}
