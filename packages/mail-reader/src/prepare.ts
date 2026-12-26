import { resolveMailRendersDark } from "@workspace/calendar-core/mail-display-settings";
import { adaptEmailColors, cssHasRemoteUrl, isRemoteUrl, stripCssTrackers } from "@workspace/calendar-core/mail-html";
import { getLinkHost, splitTextLinks, stripTrackingParams, TEXT_LINK_LIMIT } from "@workspace/calendar-core/mail-links";
import { matchKnownTracker, normalizeMailImageUrl } from "@workspace/calendar-core/mail-trackers";
import { isDangerousCss, sanitizeUntrustedEmailHtml } from "@workspace/calendar-core/sanitize-email-html";

import { isDesignedMail } from "./design";
import { fixMailLayout } from "./layout";
import { markBlockedImage, paintBlockedImages } from "./placeholders";
import type { MailReaderAnalysis, MailReaderInput } from "./protocol";
import { markQuotedHistory } from "./quotes";

export type MailLinkRewrite = (link: { href: string; text: string }) => string | null;

export type PreparedMailReader = {
  /** Sanitized body markup for the reader frame. */
  html: string;
  blockRemoteImages: boolean;
  analysis: MailReaderAnalysis;
};

export const MAIL_ROOT_ATTRIBUTE = "data-solace-mail";

const RESERVED_ATTRIBUTE = /^data-solace-/i;
const COLOR_VALUE = /^(?:#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;
const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i;
const UNLINKED_TEXT = "a, button, option, script, select, style, textarea, title";
const LINK_TEXT_MAX_LENGTH = 512;
const LINK_TITLE_MAX_LENGTH = 200;

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

/** An explicit body start keeps leading `<style>` elements in the body instead of the head. */
function parseBody(html: string): Document {
  return parse(`<!DOCTYPE html><body>${html}`);
}

function pixelSize(img: Element, property: "width" | "height"): number | null {
  const attribute = Number.parseFloat(img.getAttribute(property) ?? "");
  if (Number.isFinite(attribute)) return attribute;
  const style = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([0-9.]+)\\s*(?:px)?\\s*(?:;|$)`, "i").exec(img.getAttribute("style") ?? "");
  const value = Number.parseFloat(style?.[1] ?? "");
  return Number.isFinite(value) ? value : null;
}

const SPACER_FILE = /\/(?:spacer|blank|clear|transparent|shim|1x1)[\w-]{0,12}\.(?:gif|png)$/i;

/** A spacer file with no query string only pads a layout (YouTube sends dozens), so it is neither removed nor counted. */
function isStaticSpacer(src: string): boolean {
  try {
    const url = new URL(src);
    return !url.search && SPACER_FILE.test(url.pathname);
  } catch {
    return false;
  }
}

function isTrackingPixel(img: Element, src: string): boolean {
  const sizes = [pixelSize(img, "width"), pixelSize(img, "height")];
  const tiny = sizes.some((size) => size !== null && size > 0 && size <= 2);
  // A hidden or zero-size picture with a class or id can be one a media query shows on phones.
  const hidden = (sizes.includes(0) || HIDDEN_STYLE.test(img.getAttribute("style") ?? "")) && !img.className && !img.id && isRemoteUrl(src);
  return (tiny || hidden) && !isStaticSpacer(src);
}

/** Reads the raw message only for what sanitizing would lose: head styles, the body's own look and the color-scheme meta. */
function readSource(html: string) {
  const source = parse(html);
  for (const anchor of source.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href")?.trim() ?? "";
    if (/^www\.[^\s/]+\.[a-z]/i.test(href)) anchor.setAttribute("href", `https://${href}`);
  }
  const headStyles = Array.from(source.head.querySelectorAll("style"), (style) => style.outerHTML).join("");
  const body = source.body;
  const scheme = source.querySelector('meta[name="color-scheme" i]')?.getAttribute("content") ?? "";
  const style = body.getAttribute("style") ?? "";
  const bgcolor = body.getAttribute("bgcolor")?.trim() ?? "";
  const text = body.getAttribute("text")?.trim() ?? "";
  return {
    markup: headStyles + body.innerHTML,
    bodyStyle: style && !isDangerousCss(style) ? style : "",
    bodyBackground: COLOR_VALUE.test(bgcolor) ? bgcolor : null,
    bodyText: COLOR_VALUE.test(text) ? text : null,
    lightOnly: /\bonly\b/i.test(scheme) && /\blight\b/i.test(scheme) && !/\bdark\b/i.test(scheme),
  };
}

function linkify(document: Document, root: Element): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement?.closest(UNLINKED_TEXT)) runs.push(node);
  }
  let budget = TEXT_LINK_LIMIT;
  for (const node of runs) {
    if (budget <= 0) break;
    const parts = splitTextLinks(node.data, budget);
    if (!parts.some((part) => part.href)) continue;
    const fragment = document.createDocumentFragment();
    for (const { text, href } of parts) {
      if (!href) {
        fragment.append(text);
        continue;
      }
      budget -= 1;
      const anchor = document.createElement("a");
      anchor.setAttribute("href", href);
      anchor.textContent = text;
      fragment.append(anchor);
    }
    node.replaceWith(fragment);
  }
}

/** Tracking parameters always go; a rewrite also moves the original into `title`, since hovering shows only the replacement. */
function rewriteAnchors(root: Element, rewriteLink: MailLinkRewrite | undefined): void {
  for (const anchor of root.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#")) continue;
    const stripped = stripTrackingParams(href);
    const text = (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, LINK_TEXT_MAX_LENGTH);
    const replacement = rewriteLink?.({ href: stripped, text }) ?? null;
    anchor.setAttribute("href", replacement ?? stripped);
    if (replacement !== null) anchor.setAttribute("title", stripped.slice(0, LINK_TITLE_MAX_LENGTH));
  }
}

/** One DOM pass over a decrypted message: sanitize, block, link, fix layout, classify, mark quotes and recolor, then sanitize again. */
export function prepareMailReader(input: MailReaderInput & { rewriteLink?: MailLinkRewrite }): PreparedMailReader {
  const { blockRemoteImages, blockTrackingPixels } = input;
  if (!input.html.trim()) {
    const renderedDark = resolveMailRendersDark({ ...input, designed: false });
    const analysis = { hasRemoteContent: false, trackers: { count: 0, hosts: [] }, hasQuote: false, designed: false, renderedDark };
    return { html: "", blockRemoteImages, analysis };
  }

  const source = readSource(input.html);
  const document = parseBody(sanitizeUntrustedEmailHtml(source.markup, { profile: "reader" }));
  const root = document.body;
  const hosts: string[] = [];
  const onTracker = (host: string) => hosts.push(host);
  let hasRemoteContent = false;
  let hasBlockedImages = false;

  for (const element of root.querySelectorAll("*")) {
    for (const name of element.getAttributeNames()) {
      if (RESERVED_ATTRIBUTE.test(name)) element.removeAttribute(name);
    }
  }

  for (const img of root.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (blockTrackingPixels) {
      const knownHost = matchKnownTracker(src);
      if (knownHost || isTrackingPixel(img, src)) {
        const host = knownHost ?? (isRemoteUrl(src) ? getLinkHost(normalizeMailImageUrl(src)) : null);
        if (host) onTracker(host);
        img.remove();
        continue;
      }
    }
    if (!isRemoteUrl(src)) continue;
    hasRemoteContent = true;
    if (blockRemoteImages) {
      markBlockedImage(img);
      hasBlockedImages = true;
    }
  }

  for (const element of root.querySelectorAll("[background]")) {
    const value = element.getAttribute("background") ?? "";
    const knownHost = blockTrackingPixels ? matchKnownTracker(value) : null;
    if (knownHost) {
      onTracker(knownHost);
      element.removeAttribute("background");
    } else if (isRemoteUrl(value)) {
      hasRemoteContent = true;
      if (blockRemoteImages) element.removeAttribute("background");
    }
  }

  for (const element of root.querySelectorAll("[style]")) {
    const style = element.getAttribute("style") ?? "";
    const kept = blockTrackingPixels ? stripCssTrackers(style, onTracker) : style;
    if (kept !== style) element.setAttribute("style", kept);
    if (cssHasRemoteUrl(kept)) hasRemoteContent = true;
  }

  let css = "";
  for (const sheet of root.querySelectorAll("style")) {
    const text = sheet.textContent ?? "";
    const kept = blockTrackingPixels ? stripCssTrackers(text, onTracker) : text;
    if (kept !== text) sheet.textContent = kept;
    if (cssHasRemoteUrl(kept)) hasRemoteContent = true;
    css += kept;
  }

  linkify(document, root);
  rewriteAnchors(root, input.rewriteLink);
  fixMailLayout(root);

  const designed = isDesignedMail(root, { bodyBackground: source.bodyBackground, css, lightOnly: source.lightOnly });
  const hasQuote = markQuotedHistory(root);
  const renderedDark = resolveMailRendersDark({
    appIsDark: input.appIsDark,
    emailAppearance: input.emailAppearance,
    designed,
    flipped: input.flipped,
  });

  const wrapper = document.createElement("div");
  wrapper.setAttribute(MAIL_ROOT_ATTRIBUTE, "");
  const look = [
    source.bodyStyle,
    source.bodyBackground ? `background-color:${source.bodyBackground}` : "",
    source.bodyText ? `color:${source.bodyText}` : "",
  ].filter(Boolean).join(";");
  if (look) wrapper.setAttribute("style", look);
  wrapper.append(...Array.from(root.childNodes));
  root.append(wrapper);

  const colored = adaptEmailColors(root.innerHTML, { isDark: renderedDark, canvasColor: input.darkCanvas });
  // Only blocked images need another DOM pass to paint the reader's placeholders.
  let html = sanitizeUntrustedEmailHtml(colored, { profile: "reader" });
  if (hasBlockedImages) {
    const final = parseBody(html);
    paintBlockedImages(final.body, renderedDark);
    html = final.body.innerHTML;
  }

  return {
    html,
    blockRemoteImages,
    analysis: {
      hasRemoteContent,
      trackers: { count: hosts.length, hosts: [...new Set(hosts)].sort() },
      hasQuote,
      designed,
      renderedDark,
    },
  };
}
